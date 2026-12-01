import { HEAD_REF } from '@/constants/git.js';

/**
 * Normalize a release name by stripping a semver-style leading `v`.
 * WHY: Explicit display names must otherwise remain unchanged, including
 * reserved ref names such as `HEAD`.
 * @param releaseName Caller-provided release display name.
 * @returns Normalized release name.
 */
export function normalizeReleaseName(releaseName: string): string {
  return releaseName.replace(/^v(?=\d)/, '');
}

/**
 * Convert a git ref to a version string, stripping a semver-style leading `v`.
 * `HEAD` is mapped to a dev placeholder version.
 * WHY: Strip `v` only before a digit so ordinary labels such as
 * `version-2026` are preserved.
 * @param ref Git ref, e.g., `v1.2.3` or `HEAD`.
 * @returns Bare version string, e.g., `1.2.3` or `0.0.0-dev`.
 */
export function versionFromRef(ref: string): string {
  return ref === HEAD_REF ? '0.0.0-dev' : normalizeReleaseName(ref);
}

/**
 * A release tag: optional `v`, `MAJOR.MINOR.PATCH`, optional prerelease and
 * build metadata. Floating tags such as `v0` or `v1` do not match.
 */
const RELEASE_TAG_PATTERN =
  /^v?(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)(?:-(?<prerelease>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Parsed `MAJOR.MINOR.PATCH[-prerelease]` version of a release tag. */
export type ReleaseTagVersion = {
  /** Numeric `MAJOR.MINOR.PATCH` parts. */
  core: readonly [number, number, number];
  /** Dot-separated prerelease identifiers; empty for a stable release. */
  prerelease: readonly string[];
};

/**
 * Parse a release tag or version string.
 * @param tag Tag or version, e.g. `v0.13.0`, `1.2.3-rc.1`.
 * @returns Parsed version, or null when the tag is not a full release version.
 */
export function parseReleaseTag(tag: string): ReleaseTagVersion | null {
  const match = RELEASE_TAG_PATTERN.exec(tag);
  if (!match?.groups) return null;
  const { major, minor, patch, prerelease } = match.groups;
  return {
    core: [Number(major), Number(minor), Number(patch)],
    prerelease: prerelease ? prerelease.split('.') : [],
  };
}

/**
 * Compare two prerelease identifiers by semver precedence.
 * WHY: Numeric identifiers compare numerically and rank below alphanumeric
 * ones, so `rc.10` sorts after `rc.9` and `1` before `alpha`.
 */
function comparePrereleaseIdentifier(left: string, right: string): number {
  const leftIsNumeric = /^\d+$/.test(left);
  const rightIsNumeric = /^\d+$/.test(right);
  if (leftIsNumeric && rightIsNumeric) return Number(left) - Number(right);
  if (leftIsNumeric) return -1;
  if (rightIsNumeric) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Compare two parsed versions by semver precedence (build metadata ignored).
 * @param left First version.
 * @param right Second version.
 * @returns Negative when `left` is lower, positive when higher, 0 when equal.
 */
export function compareReleaseVersions(
  left: ReleaseTagVersion,
  right: ReleaseTagVersion,
): number {
  for (let index = 0; index < 3; index++) {
    const difference = left.core[index] - right.core[index];
    if (difference !== 0) return difference;
  }
  // WHY: A stable version outranks every prerelease of the same core.
  if (!left.prerelease.length || !right.prerelease.length) {
    return right.prerelease.length - left.prerelease.length;
  }
  const length = Math.min(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index++) {
    const difference = comparePrereleaseIdentifier(
      left.prerelease[index],
      right.prerelease[index],
    );
    if (difference !== 0) return difference;
  }
  return left.prerelease.length - right.prerelease.length;
}

/**
 * Pick the previous release boundary from the tags in a release's history.
 * WHY: The nearest tag can be a floating major tag (`v0`) that moves with every
 * release, which makes compare links and commit ranges drift. Only full
 * versions qualify, and the highest one below the release wins, so the base
 * stays fixed. A backport (`0.12.1` cut after `v0.13.0`) still compares from
 * `v0.12.0`.
 * @param tags Tags reachable from the commit before the release.
 * @param releaseVersion Version being released, e.g. `0.13.0` or `1.0.0-rc.2`.
 * @returns The highest qualifying tag, or null when there is none.
 */
export function pickPreviousReleaseTag(
  tags: readonly string[],
  releaseVersion: string,
): string | null {
  const release = parseReleaseTag(releaseVersion);
  // WHY: A stable release compares from the last stable one, so its changelog
  // covers everything since then rather than only the changes after its last
  // release candidate. A prerelease, or an unparseable version, counts both.
  const includePrereleases = !release || release.prerelease.length > 0;
  let best: { tag: string; version: ReleaseTagVersion } | null = null;
  for (const tag of tags) {
    const version = parseReleaseTag(tag);
    if (!version) continue;
    if (!includePrereleases && version.prerelease.length) continue;
    // WHY: A tag at or above the release is not its predecessor.
    if (release && compareReleaseVersions(version, release) >= 0) continue;
    if (!best || compareReleaseVersions(version, best.version) > 0) {
      best = { tag, version };
    }
  }
  return best?.tag ?? null;
}
