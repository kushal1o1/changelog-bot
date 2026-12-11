import { UNRELEASED_ANCHOR } from '@/constants/changelog.js';
import { ANY_H2_HEADING_RE } from '@/constants/markdown.js';
import { escapeRegExp } from '@/utils/escape.js';
import { isUndefined } from '@/utils/is.js';

/**
 * Resolve the heading a new release section is inserted below.
 * @param anchor Requested anchor line.
 * @returns The anchor when it is an H2 heading, otherwise the Unreleased anchor.
 */
export function resolveInsertAnchor(anchor: string): string {
  return /^##\s/.test(anchor) ? anchor : UNRELEASED_ANCHOR;
}

/**
 * Insert a rendered section below the given anchor heading, or near the top when absent.
 * If `anchor` is not an H2 heading ("## "), it falls back to the conventional
 * Unreleased anchor to avoid placing content under an unintended line.
 * @param changelog Existing changelog text.
 * @param anchor Heading text to insert below (e.g., "## [v1.2.3] - 2025-01-01").
 * @param newSection Section content to insert; outer blank lines are trimmed.
 * @returns Updated changelog with the section inserted at the intended position.
 */
export function insertSection(
  changelog: string,
  anchor: string,
  newSection: string,
): string {
  const safeAnchor = resolveInsertAnchor(anchor);

  // Normalize the new section: trim outer blank lines to avoid piling up
  const normalizedSection = newSection.trim();

  // WHY: Match the anchor as a full line to avoid incidental partial matches
  // within other lines (use multiline flag to anchor with ^ and $).
  // NOTE: Do not consume the trailing newline after the anchor line.
  // Using a lookahead ensures we stop before a line break or end-of-input.
  const anchorRegExp = new RegExp(
    `^${escapeRegExp(safeAnchor)}[^\\S\\r\\n]*(?=\\r?\\n|$)`,
    'm',
  );
  const anchorMatch = changelog.match(anchorRegExp);
  if (anchorMatch && !isUndefined(anchorMatch.index)) {
    const anchorStartIndex = anchorMatch.index;
    const anchorLine = anchorMatch[0];
    const beforeAnchor = changelog.slice(0, anchorStartIndex);
    const afterAnchor = changelog.slice(anchorStartIndex + anchorLine.length);
    // Ensure exactly two newlines after anchor and before/after the inserted section
    const afterAnchorStripped = afterAnchor.replace(/^\n+/, '');
    return `${beforeAnchor}${anchorLine}\n\n${normalizedSection}\n\n${afterAnchorStripped}`;
  }

  // If anchor not found, attempt to preserve a header block (e.g. "# Changelog")
  const existingContent = changelog.replace(/^\n+/, '');

  // Find the first "## " heading which marks the start of changelog sections
  const firstHeadingMatch = existingContent.match(ANY_H2_HEADING_RE);
  if (!isUndefined(firstHeadingMatch?.index)) {
    const firstHeadingIndex = firstHeadingMatch.index;
    if (firstHeadingIndex > 0) {
      // There is a header block before the first section
      const header = existingContent.slice(0, firstHeadingIndex).trimEnd();
      const rest = existingContent.slice(firstHeadingIndex).replace(/^\n+/, '');
      return `${header}\n\n${normalizedSection}\n\n${rest}`;
    }
    // No header block before the first section
    return `${normalizedSection}\n\n${existingContent}`;
  }

  // No "## " sections yet; treat entire existing content as header block if present
  if (existingContent.trim() !== '') {
    return `${existingContent.trimEnd()}\n\n${normalizedSection}\n`;
  }

  // Fallback: prepend at the very top
  return `${normalizedSection}\n\n${existingContent}`;
}

/**
 * Detect duplicate release headings like "## [v1.2.3]" within the content.
 * WHY: Count H2 headings only. The compare-link definition "[v1.2.3]: ..."
 * repeats the label, so counting every label treated a single release as a
 * duplicate and removed it.
 * @param content Changelog text to scan.
 * @param version Semantic version string without leading "v".
 * @returns True when the version heading appears more than once.
 */
export function hasDuplicateVersion(content: string, version: string): boolean {
  const headingRegExp = new RegExp(
    `^##[ \\t]+\\[v${escapeRegExp(version)}\\](?=[ \\t\\r]|$)`,
    'gm',
  );
  return [...content.matchAll(headingRegExp)].length > 1;
}

/**
 * Check if a section heading for a version exists, e.g., "## [v1.2.3]".
 * @param content Changelog text to scan.
 * @param version Semantic version string without leading "v".
 * @returns True when the heading exists.
 */
export function hasSection(content: string, version: string): boolean {
  const regExp = new RegExp(`^##\\s*\\[v${escapeRegExp(version)}\\]`, 'm');
  return regExp.test(content);
}

/**
 * Build the regular expression matching one version section, from its
 * heading line until the next version heading or end of content.
 * @param version Version (no leading "v").
 * @param flags RegExp flags; include "g" to match every occurrence.
 * @returns RegExp matching a single version section per match.
 */
// WHY: The heading line is consumed to avoid zero-width matches that could
// repeatedly match the same position; the body is non-greedy until the next
// heading or EOF. Shared by single-section replacement and global removal,
// which differ only in the flags they pass.
function buildVersionSectionRegExp(version: string, flags: string): RegExp {
  return new RegExp(
    `^##\\s*\\[v${escapeRegExp(
      version,
    )}\\][^\\n]*\\n[\\s\\S]*?(?=^##\\s*\\[|(?![\\s\\S]))`,
    flags,
  );
}

/**
 * Find every section for a version, from its heading to the next version
 * heading or end of content.
 * @param content Changelog text to scan.
 * @param version Version (no leading "v").
 * @returns Matching sections in document order.
 */
export function findVersionSections(
  content: string,
  version: string,
): string[] {
  return content.match(buildVersionSectionRegExp(version, 'gm')) ?? [];
}

/**
 * Replace a specific version section with new content.
 * Section is matched from the heading line until the next version heading or end.
 * @param content Changelog text to modify.
 * @param version Version (no leading "v").
 * @param newSection Replacement section text; outer blank lines are trimmed.
 * @returns Updated changelog with the target section replaced.
 */
export function replaceSection(
  content: string,
  version: string,
  newSection: string,
): string {
  const regExp = buildVersionSectionRegExp(version, 'm');
  if (!regExp.test(content)) return content;
  return content.replace(regExp, (section) => {
    // WHY: The match runs up to the next heading, so it includes the blank
    // lines separating this section from the next one. Keep them, or the
    // replacement runs straight into the following heading.
    const separator = section.slice(section.trimEnd().length);
    return `${newSection.trim()}${separator}`;
  });
}

/**
 * Remove all sections that match the given version.
 * Useful when a version appears multiple times and needs deduplication.
 * @param content Changelog text to modify.
 * @param version Version (no leading "v").
 * @returns Content with all matching sections removed and spacing normalized.
 */
export function removeAllSections(content: string, version: string): string {
  // WHY: Global variant of the shared section match; also collapses runs of
  // blank lines afterwards for cleanliness.
  const regExp = buildVersionSectionRegExp(version, 'gm');
  return content
    .replace(regExp, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimStart();
}
