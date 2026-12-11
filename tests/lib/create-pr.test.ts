// @ts-nocheck
const {
  describe,
  test,
  expect,
  jest: jestGlobal,
  beforeEach,
} = await import('@jest/globals');

type JestEnvironment = typeof jestGlobal;

// Mocks
const execFileSyncMock = jestGlobal.fn();
type UnstableMockModule = (
  ...args: Parameters<typeof jestGlobal.mock>
) => ReturnType<typeof jestGlobal.mock>;
const unstableMockModule = (
  jestGlobal as JestEnvironment & {
    unstable_mockModule: UnstableMockModule;
  }
).unstable_mockModule;

await unstableMockModule('node:child_process', () => ({
  execFileSync: (...args: unknown[]) => execFileSyncMock(...args),
}));

const pullsCreate = jestGlobal.fn(async () => ({ data: { number: 42 } }));
const addLabels = jestGlobal.fn(async () => ({}));
let octokitFetch: typeof fetch;
await unstableMockModule('octokit', () => ({
  Octokit: class OctokitMock {
    rest = {
      pulls: { create: pullsCreate },
      issues: { addLabels },
    };
    constructor(options: { request: { fetch: typeof fetch } }) {
      octokitFetch = options.request.fetch;
    }
  },
}));

const { createPR } = await import('@/lib/pr.js');

describe('lib/pr.createPR', () => {
  beforeEach(() => {
    execFileSyncMock.mockReset();
    pullsCreate.mockClear();
    addLabels.mockClear();
  });

  test('creates a PR with expected git commands and labels', async () => {
    const prNum = await createPR({
      owner: 'o',
      repo: 'r',
      baseBranch: 'main',
      branchName: 'chore/changelog-v1.0.0',
      title: 'docs(changelog): v1.0.0',
      body: 'body',
      labels: ['changelog'],
      token: 'token',
      changelogEntry: 'CHANGELOG.md',
    });

    expect(execFileSyncMock).toHaveBeenCalledTimes(4);
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      1,
      'git',
      ['checkout', '-b', 'chore/changelog-v1.0.0'],
      { stdio: 'inherit' },
    );
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      2,
      'git',
      ['add', '--', 'CHANGELOG.md'],
      { stdio: 'inherit' },
    );
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      3,
      'git',
      ['commit', '-m', 'docs(changelog): v1.0.0'],
      { stdio: 'inherit' },
    );
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      4,
      'git',
      ['push', 'origin', 'chore/changelog-v1.0.0'],
      { stdio: 'inherit' },
    );
    expect(pullsCreate).toHaveBeenCalledWith({
      owner: 'o',
      repo: 'r',
      base: 'main',
      head: 'chore/changelog-v1.0.0',
      title: 'docs(changelog): v1.0.0',
      body: 'body',
    });
    expect(addLabels).toHaveBeenCalledWith({
      owner: 'o',
      repo: 'r',
      issue_number: 42,
      labels: ['changelog'],
    });

    expect(prNum).toBe(42);
  });

  test('skips labels when none provided', async () => {
    await createPR({
      owner: 'o',
      repo: 'r',
      baseBranch: 'main',
      branchName: 'feat/x',
      title: 'title',
      body: '',
      labels: [],
      token: 't',
      changelogEntry: 'CHANGELOG.md',
    });

    expect(addLabels).not.toHaveBeenCalled();
  });

  test('continues when labels cannot be applied', async () => {
    const warnSpy = jestGlobal
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    addLabels.mockRejectedValueOnce(
      Object.assign(new Error('Authorization: Bearer synthetic-label-secret'), {
        status: 403,
      }),
    );

    try {
      const prNum = await createPR({
        owner: 'o',
        repo: 'r',
        baseBranch: 'main',
        branchName: 'feat/x',
        title: 'title',
        body: '',
        labels: ['changelog'],
        token: 't',
        changelogEntry: 'CHANGELOG.md',
      });

      expect(prNum).toBe(42);
      expect(addLabels).toHaveBeenCalledWith({
        owner: 'o',
        repo: 'r',
        issue_number: 42,
        labels: ['changelog'],
      });
      expect(warnSpy).toHaveBeenCalledWith(
        'Warning: GitHub PR labeling (HTTP 403): authentication or permission denied',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('bounds upstream error bodies before Octokit parses them', async () => {
    const response = new Response('::error::synthetic-secret'.repeat(10_000), {
      status: 422,
    });
    const readBody = jestGlobal.spyOn(response, 'text');
    const fetchMock = jestGlobal
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(response);
    pullsCreate.mockImplementationOnce(async () => {
      const safeResponse = await octokitFetch(
        'https://api.github.com/repos/o/r/pulls',
      );
      throw Object.assign(new Error(await safeResponse.text()), {
        status: safeResponse.status,
      });
    });
    try {
      const creation = createPR({
        owner: 'o',
        repo: 'r',
        baseBranch: 'main',
        branchName: 'chore/changelog',
        title: 'Release notes',
        body: '',
        token: 'synthetic-token',
      });
      await expect(creation).rejects.toMatchObject({
        status: 422,
        message: 'GitHub pull request creation (HTTP 422): request failed',
      });
      expect(readBody).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  test.each([
    ['Too many requests', false],
    ['You have exceeded a secondary rate limit', true],
  ])(
    'forwards only an explicit secondary rate-limit signal for %s',
    async (message, secondaryLimit) => {
      const fetchMock = jestGlobal.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json(
          {
            message: `${message}. Authorization: Bearer synthetic-label-secret`,
          },
          { status: 429, headers: { 'Retry-After': '60' } },
        ),
      );
      try {
        await createPR({
          owner: 'o',
          repo: 'r',
          baseBranch: 'main',
          branchName: 'chore/changelog',
          title: 'Release notes',
          body: '',
          token: 'synthetic-token',
        });
        const response = await octokitFetch(
          'https://api.github.com/repos/o/r/pulls',
        );
        const diagnostic = await response.text();
        expect(response.status).toBe(429);
        expect(response.headers.get('retry-after')).toBe('60');
        expect(/\bsecondary rate\b/i.test(diagnostic)).toBe(secondaryLimit);
        expect(diagnostic).not.toContain('synthetic-label-secret');
      } finally {
        fetchMock.mockRestore();
      }
    },
  );

  test('reports an Octokit-wrapped fetch failure without a fabricated HTTP status', async () => {
    const fetchMock = jestGlobal
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(
        new Error('Authorization: Bearer synthetic-label-secret'),
      );
    pullsCreate.mockImplementationOnce(async () => {
      try {
        await octokitFetch('https://api.github.com/repos/o/r/pulls');
      } catch (cause) {
        throw Object.assign(new Error('request failed', { cause }), {
          status: 500,
        });
      }
      return { data: { number: 42 } };
    });
    try {
      const creation = createPR({
        owner: 'o',
        repo: 'r',
        baseBranch: 'main',
        branchName: 'chore/changelog',
        title: 'Release notes',
        body: '',
        token: 'synthetic-token',
      });
      await expect(creation).rejects.toMatchObject({
        status: undefined,
        message: 'GitHub pull request creation: network request failed',
      });
      await expect(creation).rejects.not.toHaveProperty('cause');
    } finally {
      fetchMock.mockRestore();
    }
  });

  test('passes titles and changelog paths without shell escaping', async () => {
    await createPR({
      owner: 'o',
      repo: 'r',
      baseBranch: 'main',
      branchName: 'feat/release-notes',
      title: 'docs(changelog): "quoted" title',
      body: '',
      labels: [],
      token: 't',
      changelogEntry: 'docs/Release Notes.md',
    });

    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      2,
      'git',
      ['add', '--', 'docs/Release Notes.md'],
      { stdio: 'inherit' },
    );
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      3,
      'git',
      ['commit', '-m', 'docs(changelog): "quoted" title'],
      { stdio: 'inherit' },
    );
  });

  test('treats changelog paths beginning with dash as path arguments', async () => {
    await createPR({
      owner: 'o',
      repo: 'r',
      baseBranch: 'main',
      branchName: 'feat/x',
      title: 'title',
      body: '',
      labels: [],
      token: 't',
      changelogEntry: '--all',
    });

    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      2,
      'git',
      ['add', '--', '--all'],
      { stdio: 'inherit' },
    );
  });

  test('rejects branch names that start with dash before invoking git', async () => {
    await expect(
      createPR({
        owner: 'o',
        repo: 'r',
        baseBranch: 'main',
        branchName: '--force',
        title: 'title',
        body: '',
        labels: [],
        token: 't',
        changelogEntry: 'CHANGELOG.md',
      }),
    ).rejects.toThrow('Invalid branch name');

    expect(execFileSyncMock).not.toHaveBeenCalled();
    expect(pullsCreate).not.toHaveBeenCalled();
  });
});
