// @ts-nocheck
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { commitsInRange, firstCommit, tryDetectPrevTag } from '@/lib/git.js';
import { resolveReleasePlan } from '@/lib/release-context.js';
import { finalizeChangelogUpdate } from '@/lib/changelog-update.js';

function executeGit(repositoryPath: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: repositoryPath,
    encoding: 'utf8',
  }).trim();
}

function createRepository(): string {
  const repositoryPath = mkdtempSync(join(tmpdir(), 'changelog-bot-prev-tag-'));
  executeGit(repositoryPath, ['init', '--initial-branch=main']);
  executeGit(repositoryPath, ['config', 'user.name', 'Changelog Bot Test']);
  executeGit(repositoryPath, [
    'config',
    'user.email',
    'changelog-bot@example.com',
  ]);
  executeGit(repositoryPath, ['config', 'commit.gpgsign', 'false']);
  executeGit(repositoryPath, ['config', 'tag.gpgsign', 'false']);
  return repositoryPath;
}

function commit(repositoryPath: string, subject: string): void {
  executeGit(repositoryPath, ['commit', '--allow-empty', '-m', subject]);
}

function tag(repositoryPath: string, tagName: string): void {
  executeGit(repositoryPath, ['tag', '-f', tagName]);
}

function planFor(
  repositoryPath: string,
  releaseTag: string,
  releaseName?: string,
) {
  return resolveReleasePlan(
    {
      repoPath: repositoryPath,
      changelogPath: 'CHANGELOG.md',
      baseBranch: 'main',
      provider: 'openai',
      releaseTag,
      releaseName,
      releaseBody: '',
      dryRun: true,
    },
    'necoz-oss/changelog-bot',
  );
}

function finalize(plan) {
  return finalizeChangelogUpdate({
    owner: plan.owner,
    repo: plan.repo,
    version: plan.version,
    prevRef: plan.prevRef,
    releaseRef: plan.releaseRef,
    existing: ['# Changelog', '', '## [Unreleased]', ''].join('\n'),
    llm: {
      new_section_markdown: [
        `## [v${plan.version}] - 2026-11-29`,
        '',
        '### Added',
        '- feature',
      ].join('\n'),
      insert_after_anchor: '## [Unreleased]',
      pr_title: `docs(changelog): ${plan.version}`,
      pr_body: 'body',
    },
    titleToPr: {},
  });
}

describe('previous release tag with a floating major tag', () => {
  let repositoryPath: string;

  beforeAll(() => {
    repositoryPath = createRepository();
    commit(repositoryPath, 'feat: first release');
    tag(repositoryPath, 'v0.12.0');
    commit(repositoryPath, 'fix: after 0.12.0');
    // The floating major tag sits between two releases, as it does while a
    // release is being prepared.
    tag(repositoryPath, 'v0');
    commit(repositoryPath, 'feat: release candidate');
    tag(repositoryPath, 'v0.13.0-rc.1');
    commit(repositoryPath, 'feat: final change');
    tag(repositoryPath, 'v0.13.0');
  });

  afterAll(() => {
    rmSync(repositoryPath, { recursive: true, force: true });
  });

  test('uses the previous stable version for the range, compare link and full changelog', () => {
    const plan = planFor(repositoryPath, 'v0.13.0');
    expect(plan.prevRef).toBe('v0.12.0');

    const subjects = commitsInRange(
      plan.prevRef,
      plan.releaseRef,
      repositoryPath,
    )
      .map((commitLite) => commitLite.subject)
      .sort();
    expect(subjects).toEqual([
      'feat: final change',
      'feat: release candidate',
      'fix: after 0.12.0',
    ]);

    const result = finalize(plan);
    expect(result.llm.new_section_markdown).toContain(
      '[v0.13.0]: https://github.com/necoz-oss/changelog-bot/compare/v0.12.0...v0.13.0',
    );
    expect(result.llm.new_section_markdown).toContain(
      '**Full Changelog**: https://github.com/necoz-oss/changelog-bot/compare/v0.12.0...v0.13.0',
    );
  });

  test('keeps the same base after the floating tag moves onto or past the release', () => {
    tag(repositoryPath, 'v0');
    expect(planFor(repositoryPath, 'v0.13.0').prevRef).toBe('v0.12.0');

    commit(repositoryPath, 'chore: after 0.13.0');
    tag(repositoryPath, 'v0');
    expect(planFor(repositoryPath, 'v0.13.0').prevRef).toBe('v0.12.0');
  });

  test('a prerelease compares from the newest earlier version, prerelease or not', () => {
    expect(tryDetectPrevTag('v0.13.0-rc.1', repositoryPath)).toBe('v0.12.0');
    expect(tryDetectPrevTag('v0.13.0', repositoryPath, '0.13.0-rc.2')).toBe(
      'v0.13.0-rc.1',
    );
  });

  test('HEAD with an explicit release name uses that version to pick the base', () => {
    executeGit(repositoryPath, ['checkout', '-q', 'v0.13.0']);
    try {
      const plan = planFor(repositoryPath, 'HEAD', '0.13.0');
      expect(plan.prevRef).toBe('v0.12.0');
      expect(plan.compareRef).toBe('v0.13.0');
    } finally {
      executeGit(repositoryPath, ['checkout', '-q', 'main']);
    }
  });
});

describe('stable HEAD comparison endpoint', () => {
  let repositoryPath: string;
  beforeAll(() => {
    repositoryPath = createRepository();
    commit(repositoryPath, 'feat: first');
    tag(repositoryPath, 'v1.0.0');
    commit(repositoryPath, 'feat: release');
  });
  afterAll(() => rmSync(repositoryPath, { recursive: true, force: true }));

  test('uses the captured SHA for missing or mismatched tags, even after another commit', () => {
    const sha = executeGit(repositoryPath, ['rev-parse', 'HEAD']);
    executeGit(repositoryPath, ['tag', 'v1.1.0', 'v1.0.0']);
    const mismatched = planFor(repositoryPath, 'HEAD', '1.1.0');
    const missing = planFor(repositoryPath, 'HEAD', '1.2.0');
    expect(mismatched.compareRef).toBe(sha);
    expect(missing.compareRef).toBe(sha);
    commit(repositoryPath, 'feat: later');
    expect(
      commitsInRange(
        mismatched.prevRef,
        mismatched.compareRef,
        repositoryPath,
      ).map((item) => item.subject),
    ).toEqual(['feat: release']);
  });
});

describe('previous release tag in the shape of #411', () => {
  let repositoryPath: string;

  beforeAll(() => {
    repositoryPath = createRepository();
    commit(repositoryPath, 'feat: 0.12.0');
    // Publishing 0.12.0 moved the floating tag onto the same commit.
    tag(repositoryPath, 'v0.12.0');
    tag(repositoryPath, 'v0');
    commit(repositoryPath, 'feat: 0.13.0');
    tag(repositoryPath, 'v0.13.0');
  });

  afterAll(() => {
    rmSync(repositoryPath, { recursive: true, force: true });
  });

  test('compares from v0.12.0, not from the floating v0 on the same commit', () => {
    const plan = planFor(repositoryPath, 'v0.13.0');
    expect(plan.prevRef).toBe('v0.12.0');
    expect(finalize(plan).llm.new_section_markdown).toContain(
      '[v0.13.0]: https://github.com/necoz-oss/changelog-bot/compare/v0.12.0...v0.13.0',
    );
  });

  test('compares from v0.12.0 when the floating v0 is the nearest tag', () => {
    executeGit(repositoryPath, ['tag', '-f', 'v0', 'v0.13.0^']);
    commit(repositoryPath, 'feat: 0.14.0');
    tag(repositoryPath, 'v0.14.0');
    executeGit(repositoryPath, ['tag', '-f', 'v0', 'v0.14.0^']);
    expect(planFor(repositoryPath, 'v0.14.0').prevRef).toBe('v0.13.0');
  });
});

describe('previous release tag without a qualifying tag', () => {
  let repositoryPath: string;

  beforeAll(() => {
    repositoryPath = createRepository();
    commit(repositoryPath, 'feat: first');
    tag(repositoryPath, 'v0');
    tag(repositoryPath, 'latest');
    commit(repositoryPath, 'feat: second');
    tag(repositoryPath, 'v0.1.0');
  });

  afterAll(() => {
    rmSync(repositoryPath, { recursive: true, force: true });
  });

  test('falls back to the first commit when only floating or non-version tags precede the release', () => {
    expect(tryDetectPrevTag('v0.1.0', repositoryPath)).toBeNull();
    expect(planFor(repositoryPath, 'v0.1.0').prevRef).toBe(
      firstCommit(repositoryPath),
    );
  });

  test('returns null for the first commit, which has no parent', () => {
    executeGit(repositoryPath, ['tag', 'root', firstCommit(repositoryPath)]);
    expect(tryDetectPrevTag('root', repositoryPath)).toBeNull();
  });
});
