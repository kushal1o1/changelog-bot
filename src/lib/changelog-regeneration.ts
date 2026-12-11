import { FULL_CHANGELOG_RE } from '@/constants/release.js';
import { escapeRegExp } from '@/utils/escape.js';
import { splitTrailingReferences } from '@/utils/markdown-lines.js';
import { filterOutsideFencedCode } from '@/utils/release-markdown.js';

const TRAILING_CARRIAGE_RETURN_RE = /\r$/;

function buildCompareReferenceRegExp(version: string): RegExp {
  return new RegExp(`^\\s*\\[v${escapeRegExp(version)}\\]:`);
}

/**
 * Check whether a line is reference metadata the generator rewrites on every
 * run: the version's compare-link definition or a Full Changelog line.
 */
function isGeneratedReferenceLine(
  line: string,
  compareReferenceRegExp: RegExp,
): boolean {
  return compareReferenceRegExp.test(line) || FULL_CHANGELOG_RE.test(line);
}

/**
 * Reduce a release section to the content that regeneration must not change.
 * WHY: Generated reference metadata is rewritten on every run, and the
 * existing file has the version's compare link stripped before generation.
 * Trailing link definitions belong to the file when the section is last.
 * Blank lines, trailing spaces, and CRLF endings carry no release content.
 */
function normalizeReleaseContent(section: string, version: string): string[] {
  const compareReferenceRegExp = buildCompareReferenceRegExp(version);
  const lines = section
    .split('\n')
    .map((line) => line.replace(TRAILING_CARRIAGE_RETURN_RE, ''));
  return filterOutsideFencedCode(
    splitTrailingReferences(lines).body,
    (line) => !isGeneratedReferenceLine(line, compareReferenceRegExp),
  )
    .map((line) => line.trimEnd())
    .filter((line) => line !== '');
}

/**
 * Check whether an existing release section has the same content as a newly
 * generated one, ignoring generated reference metadata and whitespace.
 * Background: Without provenance markers, handwritten and generated entries
 * cannot be told apart, so any substantive difference is unsafe to overwrite.
 * @param existingSection Section currently in the changelog.
 * @param generatedSection Newly generated section for the same version.
 * @param version Release version without the leading `v`.
 * @returns True when replacing the existing section loses no content.
 */
export function isEquivalentReleaseSection(
  existingSection: string,
  generatedSection: string,
  version: string,
): boolean {
  const existingContent = normalizeReleaseContent(existingSection, version);
  const generatedContent = normalizeReleaseContent(generatedSection, version);
  return (
    existingContent.length === generatedContent.length &&
    existingContent.every(
      (line, lineIndex) => line === generatedContent[lineIndex],
    )
  );
}

/**
 * Carry an existing section's trailing link definitions over to the section
 * that replaces it.
 * WHY: When the release is the last section, its match runs to the end of the
 * file and includes file-level definitions such as `[Unreleased]: ...`.
 * Replacing it must keep them; only generated reference lines are rewritten.
 * @param generatedSection Newly generated section.
 * @param existingSection Section being replaced.
 * @param version Release version without the leading `v`.
 * @returns Generated section followed by the preserved definitions.
 */
export function keepTrailingReferences(
  generatedSection: string,
  existingSection: string,
  version: string,
): string {
  const compareReferenceRegExp = buildCompareReferenceRegExp(version);
  const keptReferences = splitTrailingReferences(
    existingSection.split('\n'),
  ).references.filter(
    (line) =>
      line.trim() && !isGeneratedReferenceLine(line, compareReferenceRegExp),
  );
  if (!keptReferences.length) return generatedSection;
  return `${generatedSection.trimEnd()}\n\n${keptReferences.join('\n')}\n`;
}
