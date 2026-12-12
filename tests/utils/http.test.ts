import { inspect } from 'node:util';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { HttpError } from '@/types/http.js';
import { classifyGithubError } from '@/utils/github-error.js';
import { getJson, postJson } from '@/utils/http.js';
import {
  diagnosticLeakMarkers,
  unsafeDiagnostic,
} from '../fixtures/http-diagnostics.js';

describe('http utils', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test('parses successful GET and POST responses', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ ok: 1 }))
      .mockResolvedValueOnce(Response.json({ hello: 'world' }));

    await expect(
      postJson('https://api.example.com', { a: 1 }, {}, 'POST'),
    ).resolves.toEqual({ ok: 1 });
    await expect(
      getJson('https://api.example.com', {}, 'GET'),
    ).resolves.toEqual({ hello: 'world' });
  });

  test.each([
    JSON.stringify({ message: unsafeDiagnostic, retry_after: 90 }),
    `{broken ${unsafeDiagnostic}`,
    unsafeDiagnostic.repeat(64_000),
  ])(
    'discards provider error bodies without reading them (%#)',
    async (text) => {
      const response = new Response(text, {
        status: 429,
        statusText: 'synthetic-bearer-secret',
        headers: { 'Retry-After': '12' },
      });
      const readBody = jest.spyOn(response, 'text');
      const getReader = jest.spyOn(response.body!, 'getReader');
      const cancelBody = jest.spyOn(response.body!, 'cancel');
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);

      const failure = postJson(
        'https://api.example.com',
        { unsafeDiagnostic },
        {},
        'Test provider',
      );
      await expect(failure).rejects.toMatchObject({
        message: 'Test provider (HTTP 429): rate limit exceeded',
        category: 'rate-limited',
        status: 429,
        retryAfter: 12,
      });
      const diagnostic = await failure.catch((error: unknown) =>
        inspect(error, { showHidden: true }),
      );
      for (const marker of diagnosticLeakMarkers)
        expect(diagnostic).not.toContain(marker);
      expect(readBody).not.toHaveBeenCalled();
      expect(getReader).not.toHaveBeenCalled();
      expect(cancelBody).toHaveBeenCalledTimes(1);
    },
  );

  test('omits nested transport errors and malformed success JSON', async () => {
    const error = new Error(unsafeDiagnostic, {
      cause: new Error(unsafeDiagnostic),
    });
    jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(new Response(`{malformed ${unsafeDiagnostic}`));

    const transportFailure = getJson(
      'https://api.example.com',
      {},
      'Test provider',
    );
    await expect(transportFailure).rejects.toEqual(
      new HttpError('Test provider', 'network'),
    );
    await expect(transportFailure).rejects.not.toHaveProperty('cause');

    const invalidJson = getJson('https://api.example.com', {}, 'GitHub lookup');
    await expect(invalidJson).rejects.toMatchObject({
      category: 'invalid-response',
      status: 200,
      message: 'GitHub lookup (HTTP 200): invalid response',
    });
    await expect(invalidJson.catch(classifyGithubError)).resolves.toMatchObject(
      {
        status: 'invalid-response',
      },
    );
  });

  test('classifies GitHub secondary rate limits from bounded JSON and retains numeric retry hints', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json(
        {
          message: `You have exceeded a secondary rate limit. ${unsafeDiagnostic}`,
          retry_after: '90',
        },
        { status: 403 },
      ),
    );

    const failure = getJson('https://api.example.com', {}, 'GitHub lookup', {
      githubRateLimits: true,
    });
    await expect(failure).rejects.toMatchObject({
      message: 'GitHub lookup (HTTP 403): rate limit exceeded',
      retryAfter: 90,
    });
    await expect(failure).rejects.not.toHaveProperty('body');
    await expect(failure.catch(classifyGithubError)).resolves.toEqual({
      status: 'rate-limited',
      statusCode: 403,
      message: 'GitHub API rate limit exceeded',
      retryAfter: 90,
    });
  });

  test('a GitHub permission failure stays unauthenticated with Retry-After', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json(
        {
          message: 'Resource not accessible by integration',
          detail: unsafeDiagnostic,
        },
        {
          status: 403,
          headers: { 'Retry-After': '60', 'X-RateLimit-Remaining': '10' },
        },
      ),
    );

    const failure = getJson('https://api.example.com', {}, 'GitHub lookup', {
      githubRateLimits: true,
    });
    await expect(failure).rejects.toMatchObject({
      category: 'authentication',
      status: 403,
      retryAfter: undefined,
    });
    await expect(failure.catch(classifyGithubError)).resolves.toEqual({
      status: 'unauthenticated',
      statusCode: 403,
      message: 'GitHub API forbidden (403)',
    });
  });

  test('uses typed GitHub headers for a primary limit without waiting for its body', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const cancel = jest.fn();
    const response = new Response(new ReadableStream<Uint8Array>({ cancel }), {
      status: 403,
      headers: {
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 60),
      },
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    await expect(
      getJson('https://api.example.com', {}, 'GitHub lookup', {
        githubRateLimits: true,
      }),
    ).rejects.toMatchObject({
      category: 'rate-limited',
      status: 403,
      retryAfter: 60,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test('stops sampling a large GitHub 403 and preserves the permission classification', async () => {
    const encoder = new TextEncoder();
    const cancel = jest.fn();
    let chunks = 0;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          chunks += 1;
          const text = chunks < 6 ? 'x'.repeat(1024) : 'secondary rate limit';
          controller.enqueue(encoder.encode(text));
        },
        cancel,
      }),
      { status: 403 },
    );
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    await expect(
      getJson('https://api.example.com', {}, 'GitHub lookup', {
        githubRateLimits: true,
      }).catch(classifyGithubError),
    ).resolves.toEqual({
      status: 'unauthenticated',
      statusCode: 403,
      message: 'GitHub API forbidden (403)',
    });
    expect(chunks).toBeLessThan(6);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test('a stalled GitHub error stream cannot hide its HTTP status', async () => {
    jest.useFakeTimers();
    const cancel = jest.fn(() => new Promise<void>(() => {}));
    const response = new Response(new ReadableStream<Uint8Array>({ cancel }), {
      status: 429,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    const assertion = expect(
      getJson('https://api.example.com', {}, 'GitHub lookup', {
        githubRateLimits: true,
      }),
    ).rejects.toMatchObject({ category: 'rate-limited', status: 429 });
    await jest.advanceTimersByTimeAsync(1_000);
    await assertion;
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
