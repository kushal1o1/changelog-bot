import { describe, test, expect } from '@jest/globals';
import {
  compareReleaseVersions,
  normalizeReleaseName,
  parseReleaseTag,
  pickPreviousReleaseTag,
  versionFromRef,
} from '@/utils/version.js';

describe('normalizeReleaseName', () => {
  test('strips a leading v before a numeric version', () => {
    expect(normalizeReleaseName('v1.2.3')).toBe('1.2.3');
  });
  test('preserves explicit HEAD and ordinary labels', () => {
    expect(normalizeReleaseName('HEAD')).toBe('HEAD');
    expect(normalizeReleaseName('version-2026')).toBe('version-2026');
  });
});

describe('versionFromRef', () => {
  test('strips a leading v before a numeric version', () => {
    expect(versionFromRef('v1.2.3')).toBe('1.2.3');
  });
  test('preserves a leading v in an ordinary label', () => {
    expect(versionFromRef('version-2026')).toBe('version-2026');
  });
  test('HEAD maps to dev version', () => {
    expect(versionFromRef('HEAD')).toBe('0.0.0-dev');
  });
  test('passes through other refs', () => {
    expect(versionFromRef('1.2.3')).toBe('1.2.3');
  });
});

describe('parseReleaseTag', () => {
  test('parses full versions with or without v, prerelease and build', () => {
    expect(parseReleaseTag('v0.13.0')).toEqual({
      core: [0, 13, 0],
      prerelease: [],
    });
    expect(parseReleaseTag('1.2.3-rc.1+build.5')).toEqual({
      core: [1, 2, 3],
      prerelease: ['rc', '1'],
    });
  });
  test('rejects floating and partial tags', () => {
    for (const tagName of [
      'v0',
      'v1',
      'v1.2',
      'latest',
      'v01.2.3',
      'v1.2.3-',
      'release-1.2.3',
    ]) {
      expect(parseReleaseTag(tagName)).toBeNull();
    }
  });
});

describe('compareReleaseVersions', () => {
  const ordered = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '1.0.1',
    '1.10.0',
    '2.0.0',
  ];
  test('follows semver precedence, including the spec example', () => {
    for (let index = 1; index < ordered.length; index++) {
      const lower = parseReleaseTag(ordered[index - 1]);
      const higher = parseReleaseTag(ordered[index]);
      expect(compareReleaseVersions(lower, higher)).toBeLessThan(0);
      expect(compareReleaseVersions(higher, lower)).toBeGreaterThan(0);
    }
  });
  test('ignores build metadata', () => {
    expect(
      compareReleaseVersions(
        parseReleaseTag('1.0.0+a'),
        parseReleaseTag('1.0.0+b'),
      ),
    ).toBe(0);
  });
});

describe('pickPreviousReleaseTag', () => {
  const tags = ['v0', 'v0.12.0', 'v0.9.0', 'v0.13.0-rc.1', 'latest', 'v0.10.0'];
  test('ignores floating tags and picks the highest stable version for a stable release', () => {
    expect(pickPreviousReleaseTag(tags, '0.13.0')).toBe('v0.12.0');
  });
  test('counts prereleases for a prerelease or an unparseable version', () => {
    expect(pickPreviousReleaseTag(tags, '0.13.0-rc.2')).toBe('v0.13.0-rc.1');
    expect(pickPreviousReleaseTag(tags, 'HEAD')).toBe('v0.13.0-rc.1');
  });
  test('skips tags at or above the release, so a backport compares from its own line', () => {
    expect(pickPreviousReleaseTag(['v0.12.0', 'v0.13.0'], '0.12.1')).toBe('v0.12.0');
    expect(pickPreviousReleaseTag(['v0.12.0', 'v0.12.1'], '0.12.1')).toBe('v0.12.0');
    expect(pickPreviousReleaseTag(['v0.13.0-rc.1', 'v0.13.0-rc.2'], '0.13.0-rc.2')).toBe(
      'v0.13.0-rc.1',
    );
    expect(pickPreviousReleaseTag(['v0.13.0'], '0.12.1')).toBeNull();
    // An unparseable version has nothing to compare against, so every tag counts.
    expect(pickPreviousReleaseTag(['v0.12.0', 'v0.13.0'], 'HEAD')).toBe('v0.13.0');
  });
  test('returns null when no tag is a full version', () => {
    expect(pickPreviousReleaseTag(['v0', 'v1', 'latest'], '1.0.0')).toBeNull();
    expect(pickPreviousReleaseTag([], '1.0.0')).toBeNull();
  });
});
