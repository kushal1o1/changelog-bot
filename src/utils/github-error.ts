import { SHORT_COMMIT_SHA_LENGTH } from '@/constants/git.js';
import type { MetadataLookupFailure } from '@/types/github.js';
import { HttpError } from '@/types/http.js';
import {
  isError,
  isNumber,
  isRecord,
  isSafeInteger,
  isString,
} from '@/utils/is.js';

function extractHttpStatus(errorCandidate: unknown): number | undefined {
  if (!isRecord(errorCandidate)) return undefined;
  if (isSafeInteger(errorCandidate.status)) {
    return errorCandidate.status;
  }
  if (isSafeInteger(errorCandidate.statusCode)) {
    return errorCandidate.statusCode;
  }
  return undefined;
}

function parsePositiveNumber(value: unknown): number | undefined {
  if (isNumber(value) && value >= 0) {
    return value;
  }
  if (isString(value)) {
    const parsed = Number(value);
    if (isNumber(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return undefined;
}

function extractRetryAfterSeconds(errorCandidate: unknown): number | undefined {
  if (!isRecord(errorCandidate)) return undefined;

  // Direct retryAfter / retry_after on the error object
  const directRetryAfter =
    'retryAfter' in errorCandidate
      ? errorCandidate.retryAfter
      : 'retry_after' in errorCandidate
        ? errorCandidate.retry_after
        : undefined;
  const parsedDirect = parsePositiveNumber(directRetryAfter);
  if (parsedDirect !== undefined) return parsedDirect;

  // Body retry_after or retryAfter
  if (isRecord(errorCandidate.body)) {
    const bodyCandidate = errorCandidate.body;
    const bodyRetryAfter =
      bodyCandidate.retry_after ?? bodyCandidate.retryAfter;
    const parsedBody = parsePositiveNumber(bodyRetryAfter);
    if (parsedBody !== undefined) return parsedBody;
  }

  if (isRecord(errorCandidate.response)) {
    const { data, headers } = errorCandidate.response;
    if (isRecord(data) && isNumber(data.retryAfter)) {
      return parsePositiveNumber(data.retryAfter);
    }
    if (isRecord(headers)) {
      return parsePositiveNumber(headers['retry-after']);
    }
  }

  return undefined;
}

function extractErrorMessage(errorCandidate: unknown): string {
  if (isError(errorCandidate)) return errorCandidate.message;
  if (isRecord(errorCandidate)) {
    if (isString(errorCandidate.message)) return errorCandidate.message;
    if (isString(errorCandidate.body)) return errorCandidate.body;
    if (
      isRecord(errorCandidate.body) &&
      isString(errorCandidate.body.message)
    ) {
      return errorCandidate.body.message;
    }
  }
  return String(errorCandidate);
}

/**
 * Classify caught GitHub API, transport, or schema errors into typed metadata lookup failures.
 * WHY: Discriminating error causes allows callers to provide precise diagnostics
 * rather than uniformly treating all failures as missing metadata.
 * @param caughtError Caught error from fetch, JSON parsing, or Zod validation.
 * @param fallbackContext Descriptive context label included in error messages (e.g. "PR #123").
 * @returns Structured metadata lookup failure.
 */
export function classifyGithubError(
  caughtError: unknown,
  fallbackContext = 'GitHub metadata lookup',
): MetadataLookupFailure {
  if (caughtError instanceof HttpError) {
    if (caughtError.category === 'invalid-response') {
      return { status: 'invalid-response', message: caughtError.message };
    }
    if (
      caughtError.category === 'network' ||
      caughtError.category === 'timeout'
    ) {
      return { status: 'network-error', message: caughtError.message };
    }
  }

  const statusCode = extractHttpStatus(caughtError);

  if (statusCode !== undefined) {
    if (statusCode === 404) {
      return {
        status: 'not-found',
        message: `${fallbackContext} not found (404)`,
        statusCode: 404,
      };
    }

    if (statusCode === 401) {
      return {
        status: 'unauthenticated',
        message: 'GitHub token unauthenticated (401)',
        statusCode: 401,
      };
    }

    if (statusCode === 429 || statusCode === 403) {
      const bodyMessage =
        isRecord(caughtError) &&
        isRecord(caughtError.body) &&
        isString(caughtError.body.message)
          ? caughtError.body.message
          : '';
      // The transport classifies real responses. Keep interpreting legacy
      // error objects for callers that supply a status and message themselves.
      const isRateLimit =
        statusCode === 429 ||
        (caughtError instanceof HttpError
          ? caughtError.category === 'rate-limited'
          : /rate limit|secondary rate/i.test(
              extractErrorMessage(caughtError),
            ) || /rate limit|secondary rate/i.test(bodyMessage));

      if (isRateLimit) {
        return {
          status: 'rate-limited',
          message: 'GitHub API rate limit exceeded',
          statusCode,
          retryAfter: extractRetryAfterSeconds(caughtError),
        };
      }
      return {
        status: 'unauthenticated',
        message: 'GitHub API forbidden (403)',
        statusCode: 403,
      };
    }

    return {
      status: 'network-error',
      message: `GitHub API request failed (HTTP ${statusCode})`,
      statusCode,
    };
  }

  const rawMessage = extractErrorMessage(caughtError);
  const isZodError =
    isRecord(caughtError) &&
    'name' in caughtError &&
    caughtError.name === 'ZodError';

  // WHY: Responses that pass HTTP transport but fail shape validation represent
  // API schema violations rather than connectivity drops.
  if (
    isZodError ||
    rawMessage.includes('JSON') ||
    rawMessage.includes('schema') ||
    rawMessage.includes('parse') ||
    rawMessage.includes('validation')
  ) {
    return {
      status: 'invalid-response',
      message: 'Invalid response schema from GitHub API',
    };
  }

  const lowerRawMessage = rawMessage.toLowerCase();
  if (
    lowerRawMessage.includes('rate limit') ||
    lowerRawMessage.includes('secondary rate')
  ) {
    return {
      status: 'rate-limited',
      message: 'GitHub API rate limit exceeded',
      retryAfter: extractRetryAfterSeconds(caughtError),
    };
  }

  return {
    status: 'network-error',
    message: 'GitHub API network request failed',
  };
}

/** Context-specific messages paired with a fallback reason subject. */
type MetadataFallbackReasonMessages = {
  /** Message used when the lookup target does not exist. */
  notFound: string;
  /** Message used when the lookup returns an unexpected payload shape. */
  invalidResponse: string;
  /** Message used when the lookup fails at the transport layer. */
  networkError: string;
};

/**
 * Format a metadata fallback reason for one lookup subject.
 * WHY: Every metadata lookup reports the same five failure statuses; only the
 * subject and three of the messages vary by lookup kind, while the
 * unauthenticated and rate-limited messages are shared verbatim.
 * @param subject Lookup subject label (e.g. "Skipped PR #123").
 * @param failure Typed failure detail.
 * @param messages Context-specific messages for the varying statuses.
 * @returns Formatted reason string.
 */
function formatMetadataFallbackReasonFor(
  subject: string,
  failure: MetadataLookupFailure,
  messages: MetadataFallbackReasonMessages,
): string {
  switch (failure.status) {
    case 'not-found':
      return `${subject}: ${messages.notFound}`;
    case 'unauthenticated':
      return `${subject}: GitHub authentication required or token invalid`;
    case 'rate-limited':
      return `${subject}: GitHub API rate limit reached`;
    case 'invalid-response':
      return `${subject}: ${messages.invalidResponse}`;
    case 'network-error':
      return `${subject}: ${messages.networkError}`;
    default: {
      const exhaustiveStatus: never = failure.status;
      throw new Error(
        `Unsupported metadata lookup failure status: ${String(exhaustiveStatus)}`,
      );
    }
  }
}

/**
 * Format a human-readable fallback reason for WHY extraction.
 * @param prNumber PR number associated with the lookup.
 * @param failure Typed failure detail.
 * @returns Formatted reason string.
 */
export function formatMetadataFallbackReason(
  prNumber: number,
  failure: MetadataLookupFailure,
): string {
  return formatMetadataFallbackReasonFor(`Skipped PR #${prNumber}`, failure, {
    notFound: 'PR not found (404)',
    invalidResponse: 'invalid PR metadata received from GitHub',
    networkError: 'network error fetching PR metadata',
  });
}

/**
 * Format a human-readable fallback reason when commit-to-PR metadata lookups degrade.
 * @param commitSha Commit SHA associated with the failed lookup.
 * @param failure Typed failure detail.
 * @returns Formatted reason string.
 */
export function formatCommitMetadataFallbackReason(
  commitSha: string,
  failure: MetadataLookupFailure,
): string {
  const shortSha = commitSha.slice(0, SHORT_COMMIT_SHA_LENGTH);
  return formatMetadataFallbackReasonFor(`Commit ${shortSha}`, failure, {
    notFound: 'commit pulls not found (404)',
    invalidResponse: 'invalid commit PR metadata received from GitHub',
    networkError: 'network error fetching commit PR metadata',
  });
}

/**
 * Format a human-readable fallback reason when release body metadata lookups degrade.
 * @param releaseTag Release tag associated with the failed lookup.
 * @param failure Typed failure detail.
 * @returns Formatted reason string.
 */
export function formatReleaseMetadataFallbackReason(
  releaseTag: string,
  failure: MetadataLookupFailure,
): string {
  return formatMetadataFallbackReasonFor(`Release ${releaseTag}`, failure, {
    notFound: 'release notes not found (404)',
    invalidResponse: 'invalid release notes metadata received from GitHub',
    networkError: 'network error fetching release notes',
  });
}

/**
 * Format a human-readable fallback reason when branch pull request lookups degrade.
 * @param branchName Branch name associated with the failed lookup.
 * @param failure Typed failure detail.
 * @returns Formatted reason string.
 */
export function formatBranchMetadataFallbackReason(
  branchName: string,
  failure: MetadataLookupFailure,
): string {
  return formatMetadataFallbackReasonFor(`Branch ${branchName}`, failure, {
    notFound: 'branch pull requests not found (404)',
    invalidResponse: 'invalid branch PR metadata received from GitHub',
    networkError: 'network error fetching branch pull requests',
  });
}

/**
 * Format a human-readable fallback reason when issue metadata lookups degrade.
 * @param issueNumber Issue number associated with the failed lookup.
 * @param failure Typed failure detail.
 * @returns Formatted reason string.
 */
export function formatIssueMetadataFallbackReason(
  issueNumber: number,
  failure: MetadataLookupFailure,
): string {
  return formatMetadataFallbackReasonFor(
    `Skipped Issue #${issueNumber}`,
    failure,
    {
      notFound: 'issue not found (404)',
      invalidResponse: 'invalid issue metadata received from GitHub',
      networkError: 'network error fetching issue metadata',
    },
  );
}
