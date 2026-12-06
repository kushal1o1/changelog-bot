import { DEFAULT_AUDIENCE, type Audience } from '@/constants/audience.js';
import {
  SECTION_BREAKING_CHANGES,
  SECTION_ADDED,
  SECTION_FIXED,
  SECTION_CHANGED,
} from '@/constants/changelog.js';
import type { CategoryAssignments } from '@/types/changelog.js';
import type {
  ExcludedReleaseChange,
  ReleaseChange,
  ReleaseDraft,
} from '@/types/release.js';
import { validateReleaseResult } from '@/utils/release-validation.js';

/** Exclusion detail recorded on changes the `user` audience leaves out. */
export const AUDIENCE_USER_EXCLUSION_DETAIL = 'audience:user';

const USER_VISIBLE_CATEGORIES = new Set<string>([
  SECTION_BREAKING_CHANGES,
  SECTION_ADDED,
  SECTION_FIXED,
  SECTION_CHANGED,
]);

/**
 * Filter a release draft according to the selected audience.
 *
 * Changes excluded by the audience policy remain tracked in
 * excludedChanges so release completeness validation still passes.
 */
export function filterReleaseDraftByAudience(
  draft: ReleaseDraft,
  audience: Audience = DEFAULT_AUDIENCE,
): ReleaseDraft {
  // Validate the complete draft before filtering so invalid or unknown
  // assignments cannot be silently hidden by the audience policy.
  validateReleaseResult(draft);

  if (audience === 'all') {
    return draft;
  }

  // WHY: One pass keeps the audience check in a single place, so the included
  // and excluded lists cannot drift apart as the policy changes.
  const includedChanges: ReleaseChange[] = [];
  const filteredExclusions: ExcludedReleaseChange[] = [];
  const assignments = {} as CategoryAssignments;

  for (const change of draft.changes) {
    const category = draft.assignments[change.id];
    if (USER_VISIBLE_CATEGORIES.has(category)) {
      includedChanges.push(change);
      assignments[change.id] = category;
      continue;
    }
    filteredExclusions.push({
      change,
      reason: 'filtered',
      detail: AUDIENCE_USER_EXCLUSION_DETAIL,
    });
  }

  return {
    ...draft,
    changes: includedChanges,
    assignments,
    excludedChanges: [...draft.excludedChanges, ...filteredExclusions],
  };
}

/**
 * Count the changes that the `user` audience left out of a release.
 * @param excludedChanges Exclusions recorded on the release outcome.
 * @returns Number of changes excluded by the audience policy.
 */
export function countAudienceExclusions(
  excludedChanges: readonly ExcludedReleaseChange[],
): number {
  return excludedChanges.filter(
    (excluded) =>
      excluded.reason === 'filtered' &&
      excluded.detail === AUDIENCE_USER_EXCLUSION_DETAIL,
  ).length;
}

/**
 * Describe a release that has nothing to render.
 * WHY: `--audience user` can leave out every change in a range. "No changes
 * found" then reads as an empty range, so the message counts what the audience
 * policy left out instead.
 * @param excludedChanges Exclusions recorded on the no-changes outcome.
 * @param scope Where nothing was found, e.g. `for release v1.2.3`.
 * @returns The sentence to log, without trailing punctuation.
 */
export function describeNoChanges(
  excludedChanges: readonly ExcludedReleaseChange[],
  scope: string,
): string {
  const audienceExclusions = countAudienceExclusions(excludedChanges);
  if (audienceExclusions === 0) {
    return `No changes found ${scope}`;
  }
  const leftOut =
    audienceExclusions === 1
      ? '1 change was'
      : `${audienceExclusions} changes were`;
  return `No user-facing changes found ${scope}: ${leftOut} left out by --audience user`;
}
