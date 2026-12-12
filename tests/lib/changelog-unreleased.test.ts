import { describe, expect, test } from '@jest/globals';
import { computeChangelog, insertSection } from '@/lib/changelog.js';
import { insertReleaseBelowUnreleased } from '@/lib/changelog-unreleased.js';

const COMPARE_LINE =
  '[v1.1.0]: https://github.com/owner/repo/compare/v1.0.0...v1.1.0';
const FULL_CHANGELOG_LINE =
  '**Full Changelog**: https://github.com/owner/repo/compare/v1.0.0...v1.1.0';

const generatedSection = [
  '## [v1.1.0] - 2026-12-09',
  '',
  '### Fixed',
  '',
  '- generated fix',
  '',
  '### Changed',
  '',
  '- generated change',
  '',
  COMPARE_LINE,
  FULL_CHANGELOG_LINE,
].join('\n');

function changelogWithUnreleased(unreleasedBody: string[]): string {
  return [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    ...unreleasedBody,
    '',
    '## [v1.0.0] - 2026-11-01',
    '',
    '### Added',
    '',
    '- old entry',
    '',
  ].join('\n');
}

function computeWithUnreleased(unreleasedBody: string[]): string {
  return computeChangelog(changelogWithUnreleased(unreleasedBody), {
    version: '1.1.0',
    newSection: generatedSection,
  });
}

describe('moving Unreleased entries into the new release', () => {
  test('merges matching categories without duplicating headings', () => {
    const result = computeWithUnreleased([
      '### Added',
      '',
      '- handwritten feature',
      '',
      '### Fixed',
      '',
      '- handwritten fix',
    ]);

    expect(result).toBe(
      [
        '# Changelog',
        '',
        '## [Unreleased]',
        '',
        '## [v1.1.0] - 2026-12-09',
        '',
        '### Added',
        '',
        '- handwritten feature',
        '',
        '### Fixed',
        '',
        '- handwritten fix',
        '- generated fix',
        '',
        '### Changed',
        '',
        '- generated change',
        '',
        COMPARE_LINE,
        FULL_CHANGELOG_LINE,
        '',
        '## [v1.0.0] - 2026-11-01',
        '',
        '### Added',
        '',
        '- old entry',
        '',
      ].join('\n'),
    );
  });

  test('keeps categories the bot does not generate, ahead of generated ones', () => {
    const result = computeWithUnreleased([
      '### Security',
      '',
      '- patched CVE-2026-0001',
      '',
      '### Removed',
      '',
      '- dropped the legacy config format',
    ]);

    const release = result.slice(
      result.indexOf('## [v1.1.0]'),
      result.indexOf('## [v1.0.0]'),
    );
    const headingOrder = release.match(/^### .+$/gm);
    expect(headingOrder).toEqual([
      '### Security',
      '### Removed',
      '### Fixed',
      '### Changed',
    ]);
    expect(release).toContain('- patched CVE-2026-0001');
    expect(release).toContain('- dropped the legacy config format');
    expect(release.trimEnd().endsWith(FULL_CHANGELOG_LINE)).toBe(true);
  });

  test('matches normalized category names such as Fix and Fixed', () => {
    const result = computeWithUnreleased(['### Fix', '', '- handwritten fix']);

    expect(result.match(/^### Fix(ed)?$/gm)).toEqual(['### Fixed']);
    expect(result).toContain('- handwritten fix\n- generated fix');
  });

  test('keeps text outside any category as release introduction', () => {
    const result = computeWithUnreleased([
      'Big release: please read the migration guide.',
      '',
      '### Added',
      '',
      '- handwritten feature',
    ]);

    const release = result.slice(result.indexOf('## [v1.1.0]'));
    expect(release).toMatch(
      /^## \[v1\.1\.0\] - 2026-12-09\n\nBig release: please read the migration guide\.\n\n### Added/,
    );
  });

  test('keeps multi-line entries and fenced code with heading-like lines', () => {
    const result = computeWithUnreleased([
      '### Added',
      '',
      '- new config option',
      '  - Why: users asked for it',
      '',
      '```md',
      '### not a category',
      '```',
    ]);

    expect(result.match(/^### not a category$/gm)).toHaveLength(1);
    expect(result).toContain(
      [
        '### Added',
        '',
        '- new config option',
        '  - Why: users asked for it',
        '',
        '```md',
        '### not a category',
        '```',
        '',
        '### Fixed',
      ].join('\n'),
    );
  });

  test('separates handwritten code blocks from generated bullets', () => {
    const result = computeWithUnreleased([
      '### Fixed',
      '',
      '- new config format:',
      '',
      '```md',
      'key: value',
      '```',
    ]);

    expect(result).toContain('```\n\n- generated fix');
  });

  test('joins handwritten and generated bullets into one list', () => {
    const result = computeWithUnreleased([
      '### Fixed',
      '',
      '- handwritten fix',
      '  - Why: it crashed',
    ]);

    expect(result).toContain(
      '- handwritten fix\n  - Why: it crashed\n- generated fix',
    );
  });

  test('keeps a handwritten bullet and its nested lines together', () => {
    const result = computeWithUnreleased([
      '### Fixed',
      '',
      '- generated fix',
      '  - Why: handwritten context',
    ]);

    expect(result).toContain(
      '- generated fix\n  - Why: handwritten context\n- generated fix',
    );
  });

  test('leaves empty category headings under Unreleased', () => {
    const result = computeWithUnreleased([
      '### Added',
      '',
      '- handwritten feature',
      '',
      '### Deprecated',
      '',
    ]);

    expect(result).toContain(
      '## [Unreleased]\n\n### Deprecated\n\n## [v1.1.0] - 2026-12-09',
    );
    expect(result).toContain('### Added\n\n- handwritten feature');
  });

  test('keeps link definitions at the end when Unreleased is the last section', () => {
    const changelog = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '',
      '- first feature',
      '',
      '[Unreleased]: https://github.com/owner/repo/compare/v1.0.0...HEAD',
      '',
    ].join('\n');

    const result = insertReleaseBelowUnreleased(changelog, generatedSection);

    expect(result).toBe(
      [
        '# Changelog',
        '',
        '## [Unreleased]',
        '',
        '## [v1.1.0] - 2026-12-09',
        '',
        '### Added',
        '',
        '- first feature',
        '',
        '### Fixed',
        '',
        '- generated fix',
        '',
        '### Changed',
        '',
        '- generated change',
        '',
        COMPARE_LINE,
        FULL_CHANGELOG_LINE,
        '',
        '[Unreleased]: https://github.com/owner/repo/compare/v1.0.0...HEAD',
        '',
      ].join('\n'),
    );
  });
});

describe('keeping the existing behavior', () => {
  test('returns null for an empty Unreleased section', () => {
    expect(
      insertReleaseBelowUnreleased(
        changelogWithUnreleased([]),
        generatedSection,
      ),
    ).toBeNull();
  });

  test('returns null when there is no Unreleased section', () => {
    const changelog = '# Changelog\n\n## [v1.0.0]\n\n- old entry\n';
    expect(
      insertReleaseBelowUnreleased(changelog, generatedSection),
    ).toBeNull();
  });

  test('ignores an Unreleased heading inside fenced code', () => {
    const changelog = [
      '# Changelog',
      '',
      '```md',
      '## [Unreleased]',
      '### Added',
      '- example',
      '```',
      '',
      '## [v1.0.0]',
      '',
    ].join('\n');
    expect(
      insertReleaseBelowUnreleased(changelog, generatedSection),
    ).toBeNull();
  });

  test('computeChangelog output is unchanged for an empty Unreleased section', () => {
    const changelog = changelogWithUnreleased([]);
    const result = computeChangelog(changelog, {
      version: '1.1.0',
      newSection: generatedSection,
    });
    expect(result).toBe(
      insertSection(changelog, '## [Unreleased]', generatedSection),
    );
  });

  test('does not merge when the release is inserted below another anchor', () => {
    const changelog = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '',
      '- handwritten feature',
      '',
      '## [v1.0.0]',
      '',
    ].join('\n');

    const result = computeChangelog(changelog, {
      version: '1.1.0',
      newSection: generatedSection,
      insertAfterAnchor: '## [v1.0.0]',
    });

    expect(result).toContain(
      '## [Unreleased]\n\n### Added\n\n- handwritten feature',
    );
  });
});
