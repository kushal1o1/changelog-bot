/** Safe categories shared by HTTP diagnostics and their consumers. */
export type HttpFailureCategory =
  | 'authentication'
  | 'http'
  | 'invalid-request'
  | 'invalid-response'
  | 'network'
  | 'rate-limited'
  | 'timeout';

const categoryMessages: Record<HttpFailureCategory, string> = {
  authentication: 'authentication or permission denied',
  http: 'request failed',
  'invalid-request': 'invalid request',
  'invalid-response': 'invalid response',
  network: 'network request failed',
  'rate-limited': 'rate limit exceeded',
  timeout: 'request timed out',
};

/** HTTP failure safe to display or serialize in user-facing diagnostics. */
export class HttpError extends Error {
  /**
   * Create a diagnostic using only local labels and typed metadata.
   * @param operation Fixed, locally defined provider and operation label.
   * @param category Kind of failure.
   * @param status HTTP status, when a response was received.
   * @param retryAfter Retry hint in seconds, when supplied by the server.
   * @param secondaryRateLimit Whether GitHub explicitly reported a secondary limit.
   */
  constructor(
    readonly operation: string,
    readonly category: HttpFailureCategory,
    readonly status?: number,
    readonly retryAfter?: number,
    readonly secondaryRateLimit?: boolean,
  ) {
    const statusLabel = status === undefined ? '' : ` (HTTP ${status})`;
    super(`${operation}${statusLabel}: ${categoryMessages[category]}`);
    this.name = 'HttpError';
  }
}
