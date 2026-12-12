// @ts-nocheck
import { test, expect } from '@jest/globals';
import { computeChangelog } from '@/lib/changelog.js';
import { computeChangelogResult } from '@/lib/changelog-compute.js';
import { ChangelogConflictError } from '@/lib/errors.js';

test('inserts new version when missing (after Unreleased)', () => {
  const current = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '## [v0.9.0]',
    '- old',
    '',
  ].join('\n');

  const v = '1.0.0';
  const newSection = ['## [v1.0.0]', '- new'].join('\n');

  const out = computeChangelog(current, {
    version: v,
    newSection,
    insertAfterAnchor: '## [Unreleased]',
  });

  const idxNew = out.indexOf('## [v1.0.0]');
  const idxOld = out.indexOf('## [v0.9.0]');
  expect(idxNew).toBeGreaterThan(-1);
  expect(idxOld).toBeGreaterThan(-1);
  expect(idxNew).toBeLessThan(idxOld);
});

test('rejects regenerating an existing version with different content', () => {
  const current = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '## [v1.0.0]',
    '- old',
    '',
  ].join('\n');

  const options = {
    version: '1.0.0',
    newSection: '## [v1.0.0]\n- new',
    insertAfterAnchor: '## [Unreleased]',
  };

  // WHY: Regeneration no longer overwrites differing content; the section
  // may hold handwritten entries that cannot be told apart from generated ones.
  expect(computeChangelogResult(current, options)).toEqual({
    status: 'conflict',
    changelog: current,
  });
  expect(() => computeChangelog(current, options)).toThrow(
    ChangelogConflictError,
  );
});

// WHY: Each copy may hold handwritten content the equivalence check ignores,
// such as trailing link definitions, so duplicates are never collapsed.
test('rejects equivalent duplicate sections and keeps their handwritten definitions', () => {
  const v = '2.0.0';
  const dupSection = `## [v${v}]\n- only once`;
  const current = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    dupSection,
    '',
    '[Security-Notice]: https://example.com/security',
    '',
    dupSection,
    '',
  ].join('\n');

  const result = computeChangelogResult(current, {
    version: v,
    newSection: `## [v${v}]\n- only once`,
    insertAfterAnchor: '## [Unreleased]',
  });

  expect(result).toEqual({ status: 'conflict', changelog: current });
  expect(result.changelog).toContain(
    '[Security-Notice]: https://example.com/security',
  );
  expect(() =>
    computeChangelog(current, {
      version: v,
      newSection: `## [v${v}]\n- only once`,
    }),
  ).toThrow(ChangelogConflictError);
});

test('regenerating an older version with a compare link keeps its position', () => {
  const current = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '## [v1.2.0] - 2026-12-01',
    '- newer',
    '',
    '## [v1.1.0] - 2026-11-01',
    '- older',
    '',
    '[v1.1.0]: https://github.com/owner/repo/compare/v1.0.0...v1.1.0',
    '',
  ].join('\n');

  const out = computeChangelog(current, {
    version: '1.1.0',
    newSection: '## [v1.1.0] - 2026-11-01\n- older',
    insertAfterAnchor: '## [Unreleased]',
  });

  expect(out.match(/^## .+$/gm)).toEqual([
    '## [Unreleased]',
    '## [v1.2.0] - 2026-12-01',
    '## [v1.1.0] - 2026-11-01',
  ]);
  expect(out.match(/^- older$/gm)).toHaveLength(1);
});

test('compare link append and unreleased update', () => {
  const current = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '## [v1.0.0]',
    '- x',
    '',
    '[Unreleased]: https://example.com/old',
    '',
  ].join('\n');

  const compare = '[v1.1.0]: https://example.com/compare/v1.0.0...v1.1.0';
  const unreleased = '[Unreleased]: https://example.com/compare/v1.1.0...HEAD';

  const out = computeChangelog(current, {
    version: '1.1.0',
    newSection: '## [v1.1.0]\n- y',
    insertAfterAnchor: '## [Unreleased]',
    compareLine: compare,
    unreleasedLine: unreleased,
  });

  // Compare appended once
  const compareMatches = out.match(/^\[v1\.1\.0\]: .+$/gm) || [];
  expect(compareMatches.length).toBe(1);
  expect(out.includes(compare)).toBe(true);

  // Unreleased replaced
  expect(out.includes(unreleased)).toBe(true);
  expect(out.includes('https://example.com/old')).toBe(false);

  // Idempotent on re-run
  const again = computeChangelog(out, {
    version: '1.1.0',
    newSection: '## [v1.1.0]\n- y',
    insertAfterAnchor: '## [Unreleased]',
    compareLine: compare,
    unreleasedLine: unreleased,
  });
  const compareMatches2 = again.match(/^\[v1\.1\.0\]: .+$/gm) || [];
  expect(compareMatches2.length).toBe(1);
});

test('preserves header block and exact spacing when anchor is missing', () => {
  const current = [
    '# Changelog',
    '',
    'Release history for the project.',
    '',
    '## [v0.9.0]',
    '- old',
    '',
  ].join('\n');

  const out = computeChangelog(current, {
    version: '1.0.0',
    newSection: ['## [v1.0.0]', '', '### Added', '- new'].join('\n'),
    insertAfterAnchor: 'not-a-heading',
  });

  expect(out).toBe(
    [
      '# Changelog',
      '',
      'Release history for the project.',
      '',
      '## [v1.0.0]',
      '',
      '### Added',
      '- new',
      '',
      '## [v0.9.0]',
      '- old',
      '',
    ].join('\n'),
  );
});

test('rejects duplicate sections when any copy differs', () => {
  const v = '2.0.0';
  const current = [
    '## [Unreleased]',
    '',
    `## [v${v}]\n- generated`,
    '',
    `## [v${v}]\n- generated\n- handwritten`,
    '',
  ].join('\n');

  const result = computeChangelogResult(current, {
    version: v,
    newSection: `## [v${v}]\n- generated`,
  });

  expect(result).toEqual({ status: 'conflict', changelog: current });
});
