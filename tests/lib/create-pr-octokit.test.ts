import { inspect } from 'node:util';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals';
import { HttpError } from '@/types/http.js';
import {
  diagnosticLeakMarkers,
  unsafeDiagnostic,
} from '../fixtures/http-diagnostics.js';

await jest.unstable_mockModule('node:child_process', () => ({
  execFileSync: jest.fn(),
}));

// Octokit binds its default logger when imported.
const warningLog = jest
  .spyOn(console, 'warn')
  .mockImplementation(() => undefined);
const logs = [
  warningLog,
  ...(['error', 'info', 'log'] as const).map((level) =>
    jest.spyOn(console, level).mockImplementation(() => undefined),
  ),
];
const { Octokit } = await import('octokit');
const { createPR } = await import('@/lib/pr.js');

const upstreamOnlyMarker = 'synthetic-upstream-body-marker';
const syntheticRequestToken = 'synthetic-pr-request-token';
const syntheticPrBody = 'synthetic-pr-body';
const retryWindowMs = 70_000;

describe('PR creation diagnostics through Octokit', () => {
  // Keep the fake clock monotonic across cases because Octokit shares rate limiters.
  beforeAll(() => {
    jest.useFakeTimers();
  });
  afterAll(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test.each([
    {
      name: 'HTTP 401 authentication failure',
      status: 401,
      upstreamMessage: 'Bad credentials',
      category: 'authentication',
      detail: '(HTTP 401): authentication or permission denied',
      attempts: 1,
    },
    {
      name: 'HTTP 422 validation failure',
      status: 422,
      upstreamMessage: 'Validation failed',
      category: 'http',
      detail: '(HTTP 422): request failed',
      attempts: 1,
    },
    {
      name: 'HTTP 429 with Retry-After',
      status: 429,
      upstreamMessage: 'Too many requests',
      category: 'rate-limited',
      detail: '(HTTP 429): rate limit exceeded',
      retryAfterHeader: 60,
      retryAfter: 60,
      attempts: 4,
    },
    {
      name: 'HTTP 403 primary rate limit',
      status: 403,
      upstreamMessage: 'API rate limit exceeded',
      category: 'rate-limited',
      detail: '(HTTP 403): rate limit exceeded',
      resetInSeconds: 10,
      retryAfter: 10,
      attempts: 2,
    },
    {
      name: 'HTTP 403 secondary rate limit',
      status: 403,
      upstreamMessage: 'You have exceeded a secondary rate limit',
      category: 'rate-limited',
      detail: '(HTTP 403): rate limit exceeded',
      retryAfterHeader: 20,
      retryAfter: 20,
      attempts: 2,
    },
    {
      name: 'HTTP 403 with primary headers and an explicit secondary limit',
      status: 403,
      upstreamMessage: 'You have exceeded a secondary rate limit',
      category: 'rate-limited',
      detail: '(HTTP 403): rate limit exceeded',
      resetInSeconds: 10,
      retryAfterHeader: 20,
      retryAfter: 20,
      attempts: 2,
    },
    {
      name: 'HTTP 403 secondary rate limit with a body-only retry hint',
      status: 403,
      upstreamMessage: 'You have exceeded a secondary rate limit',
      category: 'rate-limited',
      detail: '(HTTP 403): rate limit exceeded',
      retryAfterBody: 6,
      retryAfter: 6,
      attempts: 2,
    },
    {
      name: 'HTTP 403 secondary rate limit with an HTTP-date retry hint',
      status: 403,
      upstreamMessage: 'You have exceeded a secondary rate limit',
      category: 'rate-limited',
      detail: '(HTTP 403): rate limit exceeded',
      retryAfterHeader: 20,
      retryAfterHeaderIsDate: true,
      retryAfter: 20,
      attempts: 2,
    },
    {
      name: 'HTTP 403 permission failure with Retry-After',
      status: 403,
      upstreamMessage: 'Resource not accessible by integration',
      category: 'authentication',
      detail: '(HTTP 403): authentication or permission denied',
      retryAfterHeader: 60,
      attempts: 1,
    },
    {
      name: 'network failure',
      category: 'network',
      detail: ': network request failed',
      attempts: 4,
    },
    {
      name: 'aborted request',
      networkErrorName: 'AbortError',
      category: 'network',
      detail: ': network request failed',
      attempts: 1,
    },
  ])('sanitizes $name', async (scenario) => {
    function responseTransport(
      attempts: number[],
      includeUnsafeDetails: boolean,
    ): typeof fetch {
      return async () => {
        attempts.push(Date.now());
        if (scenario.status === undefined) {
          const error = new TypeError(
            includeUnsafeDetails ? unsafeDiagnostic : 'fetch failed',
            {
              cause: includeUnsafeDetails
                ? new Error(upstreamOnlyMarker)
                : undefined,
            },
          );
          if (scenario.networkErrorName) error.name = scenario.networkErrorName;
          throw error;
        }

        const headers = new Headers();
        if (includeUnsafeDetails) {
          headers.set('Deprecation', 'true');
          headers.set('Sunset', upstreamOnlyMarker);
        }
        if (scenario.retryAfterHeader !== undefined) {
          const retryAfter = scenario.retryAfterHeaderIsDate
            ? new Date(
                Date.now() + scenario.retryAfterHeader * 1000,
              ).toUTCString()
            : String(scenario.retryAfterHeader);
          headers.set('Retry-After', retryAfter);
        }
        if (scenario.resetInSeconds !== undefined) {
          headers.set('X-RateLimit-Remaining', '0');
          headers.set(
            'X-RateLimit-Reset',
            String(Math.floor(Date.now() / 1000) + scenario.resetInSeconds),
          );
        }
        return Response.json(
          {
            message: includeUnsafeDetails
              ? `${scenario.upstreamMessage}\n${unsafeDiagnostic}`
              : scenario.upstreamMessage,
            errors: includeUnsafeDetails
              ? [{ message: upstreamOnlyMarker }]
              : undefined,
            retry_after: scenario.retryAfterBody,
          },
          { status: scenario.status, headers },
        );
      };
    }

    const pullRequest = {
      owner: 'octo',
      repo: 'repo',
      base: 'main',
      head: 'chore/changelog',
      title: 'Release notes',
      body: syntheticPrBody,
    };
    const originalAttempts: number[] = [];
    const octokit = new Octokit({
      auth: syntheticRequestToken,
      request: { fetch: responseTransport(originalAttempts, false) },
    });
    const originalOutcome = octokit.rest.pulls
      .create(pullRequest)
      .catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(retryWindowMs);
    expect(originalAttempts).toHaveLength(scenario.attempts);
    expect(await originalOutcome).toBeInstanceOf(Error);
    for (const log of logs) log.mockClear();

    const sanitizedAttempts: number[] = [];
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockReset()
      .mockImplementation(responseTransport(sanitizedAttempts, true));
    const outcome = createPR({
      owner: pullRequest.owner,
      repo: pullRequest.repo,
      baseBranch: pullRequest.base,
      branchName: pullRequest.head,
      title: pullRequest.title,
      body: pullRequest.body,
      token: syntheticRequestToken,
      changelogEntry: 'CHANGELOG.md',
    }).catch((error: unknown) => error);

    await jest.advanceTimersByTimeAsync(retryWindowMs);
    expect(fetchMock).toHaveBeenCalledTimes(scenario.attempts);
    for (const [index, time] of sanitizedAttempts.entries()) {
      // Allow for small scheduling differences in Octokit's fake-clock timer queues.
      const originalDelay = originalAttempts[index] - originalAttempts[0];
      const sanitizedDelay = time - sanitizedAttempts[0];
      expect(Math.abs(sanitizedDelay - originalDelay)).toBeLessThan(100);
    }
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/octo/repo/pulls',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: expect.stringContaining(syntheticRequestToken),
        }),
        body: expect.stringContaining(syntheticPrBody),
      }),
    );

    const failure = await outcome;
    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({
      status: scenario.status,
      category: scenario.category,
      retryAfter: scenario.retryAfter,
      message: `GitHub pull request creation${scenario.status === undefined ? '' : ' '}${scenario.detail}`,
    });
    for (const rawProperty of ['body', 'cause', 'request', 'response']) {
      expect(failure).not.toHaveProperty(rawProperty);
    }
    if (scenario.status === 403 && scenario.category === 'rate-limited') {
      expect(warningLog).toHaveBeenCalled();
    }
    const diagnostics = inspect(
      [failure, ...logs.flatMap((log) => log.mock.calls)],
      { showHidden: true, depth: null },
    );
    for (const marker of [
      ...diagnosticLeakMarkers,
      upstreamOnlyMarker,
      syntheticRequestToken,
      syntheticPrBody,
      '\\x1B',
    ]) {
      expect(diagnostics).not.toContain(marker);
    }
  });
});
