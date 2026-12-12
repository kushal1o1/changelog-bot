import { inspect } from 'node:util';
import {
  afterAll,
  afterEach,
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

const { createPR } = await import('@/lib/pr.js');

const upstreamOnlyMarker = 'synthetic-upstream-body-marker';
const syntheticRequestToken = 'synthetic-pr-request-token';
const syntheticPrBody = 'synthetic-pr-body';

describe('PR creation diagnostics through Octokit', () => {
  // Keep the fake clock monotonic across cases because Octokit shares rate limiters.
  beforeAll(() => {
    jest.useFakeTimers();
  });
  afterAll(() => {
    jest.useRealTimers();
  });
  afterEach(() => {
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
      retryAfter: 60,
      attempts: 4,
    },
    {
      name: 'HTTP 403 secondary rate limit',
      status: 403,
      upstreamMessage: 'You have exceeded a secondary rate limit',
      category: 'rate-limited',
      detail: '(HTTP 403): rate limit exceeded',
      retryAfter: 20,
      attempts: 2,
    },
    {
      name: 'network failure',
      category: 'network',
      detail: ': network request failed',
      attempts: 4,
    },
  ])('sanitizes $name', async (scenario) => {
    const logs = (['error', 'warn', 'info', 'log'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => undefined),
    );
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => {
        if (scenario.status === undefined) {
          throw new TypeError(unsafeDiagnostic, {
            cause: new Error(upstreamOnlyMarker),
          });
        }

        const headers = new Headers({
          Deprecation: 'true',
          Sunset: upstreamOnlyMarker,
        });
        if (scenario.retryAfter !== undefined) {
          headers.set('Retry-After', String(scenario.retryAfter));
        }
        return Response.json(
          {
            message: `${scenario.upstreamMessage}\n${unsafeDiagnostic}`,
            errors: [{ message: upstreamOnlyMarker }],
          },
          { status: scenario.status, headers },
        );
      });

    const creation = createPR({
      owner: 'octo',
      repo: 'repo',
      baseBranch: 'main',
      branchName: 'chore/changelog',
      title: 'Release notes',
      body: syntheticPrBody,
      token: syntheticRequestToken,
      changelogEntry: 'CHANGELOG.md',
    });
    const outcome = creation.catch((error: unknown) => error);

    if (scenario.status === 403) {
      await jest.advanceTimersByTimeAsync(5_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }

    // The generic retry budget fits in this window. A secondary retry for
    // the bare 429 would exceed it because its Retry-After is 60 seconds.
    await jest.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(scenario.attempts);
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
