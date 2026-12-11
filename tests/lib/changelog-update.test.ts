// @ts-nocheck
import { test, expect } from '@jest/globals';
import { finalizeChangelogUpdate } from '@/lib/changelog-update.js';
import { parseReleaseNotes, buildSectionFromRelease } from '@/utils/release.js';

test('normalizes a release-note compare URL to the actual range', () => {
  const url =
    'https://github.com/necoz-oss/changelog-bot/compare/v0.12.0...v0.13.0';
  const parsed = parseReleaseNotes(`**Full Changelog:** ${url}`, {
    owner: 'necoz-oss',
    repo: 'changelog-bot',
  });
  const section = buildSectionFromRelease({
    version: '0.13.0',
    date: '2026-01-01',
    changes: [],
    assignments: {},
    fullChangelog: parsed.fullChangelog,
  });
  const result = finalizeChangelogUpdate({
    owner: 'necoz-oss',
    repo: 'changelog-bot',
    version: '0.13.0',
    prevRef: 'v0',
    releaseRef: 'v0.13.0',
    existing: '# Changelog\n\n## [Unreleased]\n',
    titleToPr: {},
    llm: {
      new_section_markdown: section,
      insert_after_anchor: '## [Unreleased]',
      pr_title: 'release',
      pr_body: 'body',
    },
  });
  expect(result.updated.match(/\*\*Full Changelog\*\*:/g)).toHaveLength(1);
  expect(result.updated).toContain(
    '**Full Changelog**: https://github.com/necoz-oss/changelog-bot/compare/v0...v0.13.0',
  );
});

test('replaces stale provider links and preserves unrelated links and fenced examples', () => {
  const result = finalizeChangelogUpdate({
    owner: 'octo',
    repo: 'repo',
    version: '1.1.0',
    prevRef: 'v1.0.0',
    releaseRef: 'abc1234',
    titleToPr: {},
    existing:
      '# Changelog\n\n## [Unreleased]\n\n[v1.0.0]: https://example.com/old\n[Unreleased]: https://example.com/old...HEAD\n',
    llm: {
      new_section_markdown:
        '## [v1.1.0]\n\n[v1.1.0]: https://github.com/octo/repo/compare/v1.0.0...HEAD\n**Full Changelog**: https://github.com/octo/repo/compare/v1.0.0...HEAD\n```md\n[v1.1.0]: example\n```',
      compare_link_line: '[v1.1.0]: https://example.com/stale',
      unreleased_compare_update: '[Unreleased]: https://example.com/stale',
      insert_after_anchor: '## [Unreleased]',
      pr_title: 'release',
      pr_body: '',
    },
  });
  expect(result.updated).toContain(
    '[v1.1.0]: https://github.com/octo/repo/compare/v1.0.0...abc1234',
  );
  expect(result.updated).toContain(
    '**Full Changelog**: https://github.com/octo/repo/compare/v1.0.0...abc1234',
  );
  expect(result.updated).toContain(
    '[Unreleased]: https://github.com/octo/repo/compare/abc1234...HEAD',
  );
  expect(result.updated).toContain('[v1.0.0]: https://example.com/old');
  expect(result.updated).toContain('```md\n[v1.1.0]: example\n```');
  expect(result.updated).not.toContain('...HEAD\n**Full Changelog**');
});

test('finalizes a generated section with compare links and full changelog url', () => {
  const result = finalizeChangelogUpdate({
    owner: 'octo',
    repo: 'repo',
    version: '1.1.0',
    prevRef: 'v1.0.0',
    releaseRef: 'v1.1.0',
    existing: ['# Changelog', '', '## [Unreleased]', ''].join('\n'),
    llm: {
      new_section_markdown: [
        '## [v1.1.0] - 2026-04-10',
        '',
        '### Added',
        '- feature',
      ].join('\n'),
      insert_after_anchor: '## [Unreleased]',
      pr_title: 'docs(changelog): v1.1.0',
      pr_body: 'body',
    },
    titleToPr: {},
  });

  expect(result.llm.new_section_markdown).toContain(
    '[v1.1.0]: https://github.com/octo/repo/compare/v1.0.0...v1.1.0',
  );
  expect(result.llm.new_section_markdown).toContain(
    '**Full Changelog**: https://github.com/octo/repo/compare/v1.0.0...v1.1.0',
  );
  expect(result.updated).toContain('## [v1.1.0] - 2026-04-10');
});

test('adds a full changelog link when the only label is in a code example', () => {
  const result = finalizeChangelogUpdate({
    owner: 'octo',
    repo: 'repo',
    version: '1.1.0',
    prevRef: 'v1.0.0',
    releaseRef: 'v1.1.0',
    existing: '# Changelog\n\n## [Unreleased]\n',
    titleToPr: {},
    llm: {
      new_section_markdown:
        '## [v1.1.0] - 2026-04-10\n\n```md\nFull Changelog: https://example.com\n```',
      insert_after_anchor: '## [Unreleased]',
      pr_title: 'release',
      pr_body: 'body',
    },
  });
  expect(result.updated).toContain(
    '**Full Changelog**: https://github.com/octo/repo/compare/v1.0.0...v1.1.0',
  );
});

test.each([
  '**Full Changelog**: https://github.com/octo/repo/compare/**',
  '**Full Changelog:**',
  'Full Changelog: javascript:alert(1)',
])('replaces an invalid generated full changelog line: %s', (invalidLine) => {
  const result = finalizeChangelogUpdate({
    owner: 'octo',
    repo: 'repo',
    version: '1.1.0',
    prevRef: 'v1.0.0',
    releaseRef: 'v1.1.0',
    existing: '# Changelog\n\n## [Unreleased]\n',
    titleToPr: {},
    llm: {
      new_section_markdown: `## [v1.1.0] - 2026-04-10\n\n${invalidLine}`,
      insert_after_anchor: '## [Unreleased]',
      pr_title: 'release',
      pr_body: 'body',
    },
  });
  expect(result.updated).not.toContain(invalidLine);
  expect(result.updated).toContain(
    '**Full Changelog**: https://github.com/octo/repo/compare/v1.0.0...v1.1.0',
  );
});
