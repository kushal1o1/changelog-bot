import { HttpError } from '@/types/http.js';
import { isRecord } from '@/utils/is.js';
import { safeJsonParse } from '@/utils/json.js';

const GITHUB_ERROR_SAMPLE_BYTES = 4_096;
const GITHUB_ERROR_SAMPLE_TIMEOUT_MS = 1_000;
const MILLISECONDS_PER_SECOND = 1_000;
const RATE_LIMIT_TEXT = /rate limit|secondary rate/i;
const SECONDARY_RATE_LIMIT_TEXT = /\bsecondary rate\b/i;

/** Options for interpreting failed JSON requests. */
type JsonRequestOptions = {
  /** Recognize GitHub's 403 rate-limit responses and legacy retry metadata. */
  githubRateLimits?: boolean;
  /** Check for a secondary limit even when the primary-limit headers suffice. */
  inspectSecondaryRateLimit?: boolean;
};

function retrySeconds(value: unknown): number | undefined {
  const seconds =
    typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())
      ? Number(value)
      : value;
  return typeof seconds === 'number' &&
    seconds >= 0 &&
    seconds <= Number.MAX_SAFE_INTEGER
    ? seconds
    : undefined;
}

function retryAfterHeader(value: string | null): number | undefined {
  const seconds = retrySeconds(value);
  if (seconds !== undefined) return seconds;
  if (!value || !/^[A-Za-z]{3}, /.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date)
    ? Math.max(0, Math.ceil((date - Date.now()) / MILLISECONDS_PER_SECOND))
    : undefined;
}

function discardBody(body: Response['body']): void {
  // Cancellation can depend on the peer or another consumer of a tee.
  void body?.cancel().catch(() => undefined);
}

async function sampleGithubErrorBody(body: NonNullable<Response['body']>) {
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  const timeout = setTimeout(cancel, GITHUB_ERROR_SAMPLE_TIMEOUT_MS);
  const decoder = new TextDecoder();
  let remainingBytes = GITHUB_ERROR_SAMPLE_BYTES;
  let text = '';
  try {
    while (remainingBytes > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      const sample = value.subarray(0, remainingBytes);
      text += decoder.decode(sample, { stream: true });
      remainingBytes -= sample.byteLength;
    }
    return text + decoder.decode();
  } catch {
    // A broken stream must preserve the original HTTP status.
    return text;
  } finally {
    clearTimeout(timeout);
    cancel();
    reader.releaseLock();
  }
}

/**
 * Reduce an HTTP response to a safe error and release its body stream.
 * @param response Failed HTTP response.
 * @param operation Fixed, locally defined provider and operation label.
 * @param options Enables GitHub-specific rate-limit detection.
 * @returns Error containing the operation, category, status, and typed rate-limit metadata.
 */
export async function buildHttpError(
  response: Response,
  operation: string,
  options: JsonRequestOptions = {},
): Promise<HttpError> {
  const { status, body, headers } = response;
  let retryAfter = retryAfterHeader(headers?.get('retry-after') ?? null);
  let rateLimited = status === 429;
  let secondaryRateLimit: boolean | undefined;

  if (options.githubRateLimits && (status === 403 || status === 429)) {
    const primaryLimitReached = headers?.get('x-ratelimit-remaining') === '0';
    // Retry-After supplies timing. A 403 still needs a rate-limit signal.
    rateLimited ||= primaryLimitReached;
    if (primaryLimitReached && retryAfter === undefined) {
      const reset = retrySeconds(headers.get('x-ratelimit-reset'));
      if (reset !== undefined) {
        retryAfter = Math.max(
          0,
          Math.ceil(reset - Date.now() / MILLISECONDS_PER_SECOND),
        );
      }
    }
    if (
      body &&
      !body.locked &&
      (options.inspectSecondaryRateLimit ||
        !primaryLimitReached ||
        retryAfter === undefined)
    ) {
      // Some GitHub responses report secondary limits or retry hints only in
      // the body. Project the bounded sample to a boolean and a number.
      const sample = await sampleGithubErrorBody(body);
      const parsed = safeJsonParse<unknown>(sample);
      const message = isRecord(parsed) ? parsed.message : sample;
      if (
        typeof message === 'string' &&
        SECONDARY_RATE_LIMIT_TEXT.test(message)
      ) {
        secondaryRateLimit = true;
      }
      rateLimited ||=
        typeof message === 'string' && RATE_LIMIT_TEXT.test(message);
      if (rateLimited && retryAfter === undefined && isRecord(parsed)) {
        retryAfter = retrySeconds(parsed.retry_after ?? parsed.retryAfter);
      }
    } else {
      discardBody(body);
    }
  } else {
    discardBody(body);
  }

  if (rateLimited)
    return new HttpError(
      operation,
      'rate-limited',
      status,
      retryAfter,
      secondaryRateLimit,
    );
  const category = status === 401 || status === 403 ? 'authentication' : 'http';
  return new HttpError(
    operation,
    category,
    status,
    status === 403 && options.githubRateLimits ? undefined : retryAfter,
  );
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  operation: string,
  options?: JsonRequestOptions,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    // Fetch errors can retain the request URL and credentials in nested causes.
    throw new HttpError(operation, 'network');
  }
  if (!response.ok) throw await buildHttpError(response, operation, options);

  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new HttpError(operation, 'network', response.status);
  }
  const data = safeJsonParse<T>(text);
  if (data === undefined) {
    throw new HttpError(operation, 'invalid-response', response.status);
  }
  return data;
}

/**
 * POST JSON and parse the success response.
 * @param url Target endpoint.
 * @param payload Serializable request body.
 * @param headers Headers to merge with `Content-Type: application/json`.
 * @param operation Fixed, locally defined provider and operation label.
 * @param options Options for classifying HTTP failures.
 * @returns Parsed JSON payload.
 */
export async function postJson<T>(
  url: string,
  payload: unknown,
  headers: Record<string, string>,
  operation: string,
  options?: JsonRequestOptions,
): Promise<T> {
  let body: string | undefined;
  try {
    body = JSON.stringify(payload);
  } catch {
    throw new HttpError(operation, 'invalid-request');
  }
  return requestJson<T>(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body,
    },
    operation,
    options,
  );
}

/**
 * GET JSON and parse the success response.
 * @param url Target endpoint.
 * @param headers Request headers.
 * @param operation Fixed, locally defined provider and operation label.
 * @param options Options for classifying HTTP failures.
 * @returns Parsed JSON payload.
 */
export async function getJson<T>(
  url: string,
  headers: Record<string, string>,
  operation: string,
  options?: JsonRequestOptions,
): Promise<T> {
  return requestJson<T>(url, { headers }, operation, options);
}
