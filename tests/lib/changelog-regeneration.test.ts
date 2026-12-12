import { describe, expect, test } from '@jest/globals';
import { computeChangelogResult } from '@/lib/changelog-compute.js';
import { isEquivalentReleaseSection } from '@/lib/changelog-regeneration.js';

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
  COMPARE_LINE,
  FULL_CHANGELOG_LINE,
].join('\n');

const previousRelease = [
  '## [v1.0.0] - 2026-11-01',
  '',
  '### Added',
  '',
  '- old entry',
  '',
].join('\n');

function changelogWith(...sections: string[]): string {
  return ['# Changelog', '', '## [Unreleased]', '', ...sections].join('\n');
}

describe('regenerating an existing release', () => {
  test('leaves an unchanged release as it is, without duplicate entries', () => {
    const changelog = changelogWith(`${generatedSection}\n`, previousRelease);

    const result = computeChangelogResult(changelog, {
      version: '1.1.0',
      newSection: generatedSection,
    });

    expect(result.status).toBe('unchanged');
    expect(result.changelog).toBe(changelog);
    expect(result.changelog.match(/^- generated fix$/gm)).toHaveLength(1);
  });

  test('rejects regeneration after an Unreleased migration and keeps the file', () => {
    const beforeRelease = changelogWith(
      '### Added',
      '',
      '- handwritten feature',
      '',
      previousRelease,
    );
    const migrated = computeChangelogResult(beforeRelease, {
      version: '1.1.0',
      newSection: generatedSection,
    });
    expect(migrated.status).toBe('inserted');
    expect(migrated.changelog).toContain('- handwritten feature');

    // WHY: The handwritten entry is not part of the generated section, so even
    // an unchanged rerun cannot be told apart from an unsafe one.
    const rerun = computeChangelogResult(migrated.changelog, {
      version: '1.1.0',
      newSection: generatedSection,
    });

    expect(rerun).toEqual({
      status: 'conflict',
      changelog: migrated.changelog,
    });
  });

  test('rejects regeneration of a generated release whose content changed', () => {
    const changelog = changelogWith(`${generatedSection}\n`, previousRelease);
    const regenerated = generatedSection.replace(
      '- generated fix',
      '- generated fix\n- new commit since the last run',
    );

    const result = computeChangelogResult(changelog, {
      version: '1.1.0',
      newSection: regenerated,
    });

    expect(result).toEqual({ status: 'conflict', changelog });
  });

  test('rejects a hand-edited entry', () => {
    const changelog = changelogWith(
      `${generatedSection.replace('- generated fix', '- generated fix (edited)')}\n`,
      previousRelease,
    );

    const result = computeChangelogResult(changelog, {
      version: '1.1.0',
      newSection: generatedSection,
    });

    expect(result).toEqual({ status: 'conflict', changelog });
  });

  test('rejects a bare version heading at the end of the file', () => {
    // WHY: Without a newline the section cannot be matched; inserting would
    // add a second heading for the same version.
    const changelog = changelogWith(previousRelease, '## [v1.1.0]');

    const result = computeChangelogResult(changelog, {
      version: '1.1.0',
      newSection: generatedSection,
    });

    expect(result).toEqual({ status: 'conflict', changelog });
  });

  test('keeps a handwritten trailing link definition when regenerating', () => {
    const existingSection = generatedSection.replace(
      COMPARE_LINE,
      `[CVE-2026-0001]: https://example.com/cve\n${COMPARE_LINE}`,
    );
    const changelog = changelogWith(`${existingSection}\n`, previousRelease);

    const result = computeChangelogResult(changelog, {
      version: '1.1.0',
      newSection: generatedSection,
    });

    expect(result.status).toBe('unchanged');
    expect(result.changelog).toContain(
      '[CVE-2026-0001]: https://example.com/cve',
    );
  });

  test('keeps file-level link definitions when the release is the last section', () => {
    const changelog = changelogWith(
      generatedSection,
      '',
      '[Unreleased]: https://github.com/owner/repo/compare/v1.1.0...HEAD',
      '[v1.0.0]: https://github.com/owner/repo/compare/v0.9.0...v1.0.0',
      '',
    );

    const result = computeChangelogResult(changelog, {
      version: '1.1.0',
      newSection: generatedSection,
    });

    expect(result.status).toBe('unchanged');
    expect(result.changelog).toContain(
      '[Unreleased]: https://github.com/owner/repo/compare/v1.1.0...HEAD',
    );
    expect(result.changelog).toContain(
      '[v1.0.0]: https://github.com/owner/repo/compare/v0.9.0...v1.0.0',
    );
  });
});

describe('isEquivalentReleaseSection', () => {
  test('ignores generated compare links, Full Changelog lines, and CRLF', () => {
    // The existing file has its compare link stripped before generation and
    // may carry an older Full Changelog URL or CRLF endings.
    const existing = [
      '## [v1.1.0] - 2026-12-09',
      '',
      '### Fixed',
      '',
      '- generated fix',
      '',
      '**Full Changelog**: https://github.com/owner/repo/compare/v1.0.0...HEAD',
    ].join('\r\n');

    expect(
      isEquivalentReleaseSection(existing, generatedSection, '1.1.0'),
    ).toBe(true);
  });

  test('ignores blank lines at the section edges', () => {
    const existing = `\n\n${generatedSection}\n\n\n`;

    expect(
      isEquivalentReleaseSection(existing, generatedSection, '1.1.0'),
    ).toBe(true);
  });

  test('treats a blank line inside a list item as content', () => {
    // WHY: The blank line turns a tight list into a loose one.
    const generated = generatedSection.replace(
      '- generated fix',
      '- generated fix\n  more detail',
    );
    const existing = generatedSection.replace(
      '- generated fix',
      '- generated fix\n\n  more detail',
    );

    expect(isEquivalentReleaseSection(existing, generated, '1.1.0')).toBe(
      false,
    );
  });

  test('treats trailing spaces for a hard line break as content', () => {
    const generated = generatedSection.replace(
      '- generated fix',
      '- generated fix\n  more detail',
    );
    const existing = generatedSection.replace(
      '- generated fix',
      '- generated fix  \n  more detail',
    );

    expect(isEquivalentReleaseSection(existing, generated, '1.1.0')).toBe(
      false,
    );
  });

  test('treats an extra internal blank line as content', () => {
    const existing = generatedSection.replace('### Fixed\n', '### Fixed\n\n');

    expect(
      isEquivalentReleaseSection(existing, generatedSection, '1.1.0'),
    ).toBe(false);
  });

  test('treats a link definition between entries as content', () => {
    const existing = generatedSection.replace(
      '- generated fix',
      '[CVE-2026-0001]: https://example.com/cve\n\n- generated fix',
    );

    expect(
      isEquivalentReleaseSection(existing, generatedSection, '1.1.0'),
    ).toBe(false);
  });

  test('treats reordered entries as different content', () => {
    const generated = generatedSection.replace(
      '- generated fix',
      '- first fix\n- second fix',
    );
    const existing = generatedSection.replace(
      '- generated fix',
      '- second fix\n- first fix',
    );

    expect(isEquivalentReleaseSection(existing, generated, '1.1.0')).toBe(
      false,
    );
  });
});
