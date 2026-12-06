// @ts-nocheck
import {
  describe,
  test,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';

// With ESM + ts-jest, mock modules before importing the SUT using unstable_mockModule.
await jest.unstable_mockModule('@/lib/git.js', () => ({
  commitsFromMerge: jest.fn(() => ['c2', 'c3']),
}));

const { buildPrMapBySha, buildTitleToPr } =
  await import('@/utils/pr-mapping.js');
const { commitsFromMerge } = await import('@/lib/git.js');

const DEFAULT_COMMITS_FROM_MERGE = () => ['c2', 'c3'];

describe('pr-mapping utils', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('buildPrMapBySha uses API pull requests and expands them via merges', () => {
    const commitList = [
      { sha: 'm1', subject: 'merge commit' },
      { sha: 'c1', subject: 'feat: add feature #10' },
      { sha: 'c2', subject: 'fix: bug' },
      { sha: 'c3', subject: 'docs: update' },
    ];
    const prsLog = 'm1 Merge pull request 10 Some title';
    const apiPrMap = {
      // associate the merge commit with PR 10 so expansion can happen
      m1: [{ number: 10 }],
      c2: [{ number: 10 }],
      c3: [{ number: 11 }],
    };

    const out = buildPrMapBySha({
      commitList,
      prsLog,
      repoPath: '.',
      apiPrMap,
    });

    // #10 in the subject is not a confirmed pull request
    expect(out.c1).toBeUndefined();
    // c2 already has 10; expand from merge keeps 10
    expect(out.c2).toContain(10);
    // c3 had 11 from API, gets 10 from merge expansion too
    expect(new Set(out.c3)).toEqual(new Set([11, 10]));
  });

  test('does not treat an issue number in the commit subject as a pull request', () => {
    const commitList = [
      {
        sha: 'c1',
        subject: 'feat(providers): add xAI Grok provider support (#225)',
      },
    ];

    const withoutPullRequest = buildPrMapBySha({
      commitList,
      prsLog: '',
      repoPath: '.',
    });
    const withPullRequest = buildPrMapBySha({
      commitList,
      prsLog: '',
      repoPath: '.',
      apiPrMap: { c1: [{ number: 226 }] },
    });

    expect(withoutPullRequest.c1).toBeUndefined();
    expect(withPullRequest.c1).toEqual([226]);
  });

  test('buildTitleToPr maps normalized titles from commits and merges', () => {
    const commitList = [{ sha: 'a1', subject: 'feat(scope): Add Login' }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prMapBySha = { a1: [42], m2: [100] } as any;
    const prsLog = 'm2 Merge pull request 100 Add Login with tweaks';

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const map = buildTitleToPr(commitList as any, prsLog, prMapBySha);

    expect(map['add login']).toBe(42);
    expect(map['merge pull request 100 add login with tweaks']).toBe(100);
  });
});

describe('buildPrMapBySha repeated and overlapping PR metadata', () => {
  // WHY: These cases pin the exact array contents and order, so a change to the
  // insertion or merge order shows up here instead of staying invisible behind
  // a set comparison.
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    commitsFromMerge.mockImplementation(DEFAULT_COMMITS_FROM_MERGE);
  });

  test('deduplicates PR numbers repeated inside one API entry', () => {
    const out = buildPrMapBySha({
      commitList: [{ sha: 'c1', subject: 'feat: add feature' }],
      prsLog: '',
      repoPath: '.',
      apiPrMap: {
        c1: [{ number: 7 }, { number: 9 }, { number: 7 }],
      },
    });

    expect(out.c1).toEqual([7, 9]);
    expect(commitsFromMerge).not.toHaveBeenCalled();
  });

  test('puts merge-source numbers before numbers already mapped from the API', () => {
    commitsFromMerge.mockImplementation(() => ['c2', 'c3']);

    const out = buildPrMapBySha({
      commitList: [
        { sha: 'm1', subject: 'Merge pull request #10' },
        { sha: 'c2', subject: 'fix: bug' },
        { sha: 'c3', subject: 'docs: update' },
      ],
      prsLog: 'm1 Merge pull request 10 Some title',
      repoPath: '.',
      apiPrMap: {
        m1: [{ number: 10 }],
        c2: [{ number: 10 }],
        c3: [{ number: 11 }],
      },
    });

    expect(out.m1).toEqual([10]);
    // The merge contributes 10, which c2 already carried, so it stays once.
    expect(out.c2).toEqual([10]);
    // The merge-source number is merged in first, ahead of the API number.
    expect(out.c3).toEqual([10, 11]);
  });

  test('deduplicates a commit reached from several merge sources', () => {
    const commitsByMerge = { m1: ['c5'], m2: ['c5'] };
    commitsFromMerge.mockImplementation(
      (mergeSha) => commitsByMerge[mergeSha] ?? [],
    );

    const out = buildPrMapBySha({
      commitList: [
        { sha: 'm1', subject: 'Merge pull request #20' },
        { sha: 'm2', subject: 'Merge pull request #21' },
        { sha: 'c5', subject: 'feat: shared commit' },
      ],
      prsLog: [
        'm1 Merge pull request 20 First',
        'm2 Merge pull request 21 Second',
      ].join('\n'),
      repoPath: '.',
      apiPrMap: {
        m1: [{ number: 20 }],
        m2: [{ number: 21 }],
        c5: [{ number: 20 }],
      },
    });

    expect(out.m1).toEqual([20]);
    expect(out.m2).toEqual([21]);
    // 20 arrives from both the API entry and m1, and is recorded once. The
    // later merge source m2 is merged in ahead of the numbers already mapped.
    expect(out.c5).toEqual([21, 20]);
  });

  test('leaves a commit unmapped when its merge source has no PR metadata', () => {
    commitsFromMerge.mockImplementation(() => ['c9']);

    const out = buildPrMapBySha({
      commitList: [
        { sha: 'm3', subject: 'Merge branch feature' },
        { sha: 'c9', subject: 'fix: resolve crash (#123)' },
      ],
      prsLog: 'm3 Merge branch feature',
      repoPath: '.',
    });

    // #123 in the subject is not authoritative, and the merge commit carries no
    // pull request metadata to expand.
    expect(out.c9).toBeUndefined();
    expect(out.m3).toBeUndefined();
    expect(commitsFromMerge).not.toHaveBeenCalled();
  });
});
