import {
  CATEGORY_NORMALIZE_MAP,
  SECTION_ORDER,
  UNRELEASED_ANCHOR,
} from '@/constants/changelog.js';
import {
  BULLET_PREFIX_RE,
  LINK_REFERENCE_DEFINITION_RE,
} from '@/constants/markdown.js';
import { FULL_CHANGELOG_RE } from '@/constants/release.js';
import {
  hasMeaningfulMarkdownContent,
  parseMarkdownSectionName,
  renderMarkdownSections,
  type MarkdownSectionBlock,
  type MarkdownSectionDocument,
} from '@/utils/markdown-sections.js';
import { markLinesOutsideFencedCode } from '@/utils/release-markdown.js';

const H2_LINE_RE = /^##\s/;
const TRAILING_CARRIAGE_RETURN_RE = /\r$/;
// A bullet, or an indented line continuing a bullet (e.g. a nested "- Why:").
const LIST_LINE_RE = /^(?:[*-]\s+|\s+\S)/;

const SECTION_ORDER_INDEX = new Map(
  SECTION_ORDER.map((sectionName, index) => [sectionName.toLowerCase(), index]),
);

/** Lines of a block split into content and its trailing reference lines. */
type TrailingReferenceSplit = {
  /** Lines before the trailing reference block. */
  body: string[];
  /** Trailing blank, link-reference, and Full Changelog lines. */
  references: string[];
};

function isUnreleasedAnchorLine(line: string): boolean {
  return (
    line.replace(TRAILING_CARRIAGE_RETURN_RE, '').trimEnd() ===
    UNRELEASED_ANCHOR
  );
}

function trimBlankEdges(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start += 1;
  while (end > start && !lines[end - 1].trim()) end -= 1;
  return lines.slice(start, end);
}

/**
 * Split trailing link-reference and Full Changelog lines off a block.
 * WHY: Compare links sit at the end of a release section (and at the end of
 * the file when Unreleased is the last section). They must stay last, so
 * merged entries are placed above them rather than after them.
 */
function splitTrailingReferences(lines: string[]): TrailingReferenceSplit {
  let referenceStart = lines.length;
  while (referenceStart > 0) {
    const line = lines[referenceStart - 1];
    const isReferenceLine =
      !line.trim() ||
      LINK_REFERENCE_DEFINITION_RE.test(line) ||
      FULL_CHANGELOG_RE.test(line);
    if (!isReferenceLine) break;
    referenceStart -= 1;
  }
  return {
    body: lines.slice(0, referenceStart),
    references: lines.slice(referenceStart),
  };
}

/**
 * Split lines into a preamble and H3 sections, ignoring headings in code.
 * WHY: Handwritten notes may contain fenced examples with `###` lines, which
 * must not start a new category.
 */
function splitSectionsOutsideFences(lines: string[]): MarkdownSectionDocument {
  const outsideFence = markLinesOutsideFencedCode(lines);
  const preamble: string[] = [];
  const sections: MarkdownSectionBlock[] = [];
  let currentSection: MarkdownSectionBlock | undefined;

  lines.forEach((line, lineIndex) => {
    const sectionName = outsideFence[lineIndex]
      ? parseMarkdownSectionName(line)
      : null;
    if (sectionName) {
      currentSection = { headingLine: line, name: sectionName, lines: [] };
      sections.push(currentSection);
      return;
    }
    if (currentSection) {
      currentSection.lines.push(line);
    } else {
      preamble.push(line);
    }
  });

  return { preamble, sections };
}

/**
 * Normalize a category heading so "Fix" and "Fixed" match the same section.
 */
function categoryKey(sectionName: string): string {
  const trimmedName = sectionName.trim();
  const normalizedName =
    CATEGORY_NORMALIZE_MAP[trimmedName.toLowerCase()] ?? trimmedName;
  return normalizedName.toLowerCase();
}

/**
 * Find where a new category belongs among the release's sections.
 * WHY: Known categories follow SECTION_ORDER. Categories the bot never
 * generates (e.g. Security, Removed) go before the generated ones so
 * handwritten notes stay visible instead of landing at the bottom.
 */
function findCategoryInsertIndex(
  sections: MarkdownSectionBlock[],
  sectionName: string,
): number {
  const targetOrder = SECTION_ORDER_INDEX.get(categoryKey(sectionName));
  const sectionOrders = sections.map((section) =>
    SECTION_ORDER_INDEX.get(categoryKey(section.name)),
  );
  const firstKnownIndex = sectionOrders.findIndex(
    (sectionOrder) => sectionOrder !== undefined,
  );
  const fallbackIndex =
    firstKnownIndex === -1 ? sections.length : firstKnownIndex;
  if (targetOrder === undefined) return fallbackIndex;

  let lastPrecedingIndex = -1;
  sectionOrders.forEach((sectionOrder, sectionIndex) => {
    if (sectionOrder !== undefined && sectionOrder <= targetOrder) {
      lastPrecedingIndex = sectionIndex;
    }
  });
  return lastPrecedingIndex === -1 ? fallbackIndex : lastPrecedingIndex + 1;
}

/**
 * Put handwritten lines ahead of the generated lines of a section.
 * WHY: Exact duplicate top-level bullets are skipped so an entry that already
 * appears in the generated section is not listed twice; nothing else is
 * dropped.
 */
function prependHandwrittenLines(
  target: MarkdownSectionBlock,
  handwrittenLines: string[],
): void {
  const generatedLines = trimBlankEdges(target.lines);
  const generatedBullets = new Set(
    generatedLines
      .filter((line) => BULLET_PREFIX_RE.test(line))
      .map((line) => line.trim()),
  );
  const uniqueHandwrittenLines = handwrittenLines.filter(
    (line) =>
      !BULLET_PREFIX_RE.test(line) || !generatedBullets.has(line.trim()),
  );
  if (!uniqueHandwrittenLines.length) return;
  if (!generatedLines.length) {
    target.lines = ['', ...uniqueHandwrittenLines, ''];
    return;
  }

  // WHY: Joining two bullet lists keeps them one list. When the handwritten
  // part ends in anything other than a list line (a code fence, a paragraph),
  // a blank line keeps the generated bullets from running into it.
  const lastHandwrittenLine =
    uniqueHandwrittenLines[uniqueHandwrittenLines.length - 1];
  const joinsAsOneList =
    BULLET_PREFIX_RE.test(uniqueHandwrittenLines[0]) &&
    LIST_LINE_RE.test(lastHandwrittenLine) &&
    BULLET_PREFIX_RE.test(generatedLines[0]);
  target.lines = joinsAsOneList
    ? ['', ...uniqueHandwrittenLines, ...generatedLines, '']
    : ['', ...uniqueHandwrittenLines, '', ...generatedLines, ''];
}

/**
 * Merge handwritten Unreleased content into the generated release section.
 * @param release Parsed generated release section (modified in place).
 * @param unreleased Parsed Unreleased body.
 * @returns Empty Unreleased category headings to keep under Unreleased.
 */
function mergeUnreleasedContent(
  release: MarkdownSectionDocument,
  unreleased: MarkdownSectionDocument,
): MarkdownSectionBlock[] {
  const emptySections: MarkdownSectionBlock[] = [];

  for (const unreleasedSection of unreleased.sections) {
    const handwrittenLines = trimBlankEdges(unreleasedSection.lines);
    if (!hasMeaningfulMarkdownContent(handwrittenLines)) {
      emptySections.push(unreleasedSection);
      continue;
    }

    const targetSection = release.sections.find(
      (section) =>
        categoryKey(section.name) === categoryKey(unreleasedSection.name),
    );
    if (targetSection) {
      prependHandwrittenLines(targetSection, handwrittenLines);
      continue;
    }

    release.sections.splice(
      findCategoryInsertIndex(release.sections, unreleasedSection.name),
      0,
      {
        headingLine: unreleasedSection.headingLine,
        name: unreleasedSection.name,
        lines: ['', ...handwrittenLines, ''],
      },
    );
  }

  // WHY: Text written above the first category heading cannot be assigned to
  // a category. Keep it as release introduction text instead of dropping it.
  const looseLines = trimBlankEdges(unreleased.preamble);
  if (looseLines.length) {
    release.preamble = [
      ...trimBlankEdges(release.preamble),
      '',
      ...looseLines,
      '',
    ];
  }

  return emptySections;
}

/**
 * Insert a release below `## [Unreleased]`, moving handwritten Unreleased
 * entries into the release.
 * Background: Keep a Changelog collects upcoming changes under Unreleased and
 * moves them into the version section at release time.
 * @param changelog Existing changelog text.
 * @param newSection Generated release section, starting with its H2 heading.
 * @returns Updated changelog, or null when there is no Unreleased heading or
 *   it has no content, so the caller keeps its default insertion.
 */
export function insertReleaseBelowUnreleased(
  changelog: string,
  newSection: string,
): string | null {
  const changelogLines = changelog.split('\n');
  const outsideFence = markLinesOutsideFencedCode(changelogLines);
  const anchorIndex = changelogLines.findIndex(
    (line, lineIndex) =>
      outsideFence[lineIndex] && isUnreleasedAnchorLine(line),
  );
  if (anchorIndex === -1) return null;

  let unreleasedEnd = changelogLines.length;
  for (
    let lineIndex = anchorIndex + 1;
    lineIndex < changelogLines.length;
    lineIndex += 1
  ) {
    if (outsideFence[lineIndex] && H2_LINE_RE.test(changelogLines[lineIndex])) {
      unreleasedEnd = lineIndex;
      break;
    }
  }

  const unreleasedSplit = splitTrailingReferences(
    changelogLines.slice(anchorIndex + 1, unreleasedEnd),
  );
  if (!hasMeaningfulMarkdownContent(unreleasedSplit.body)) return null;

  const releaseSplit = splitTrailingReferences(newSection.trim().split('\n'));
  const release = splitSectionsOutsideFences(releaseSplit.body);
  const emptySections = mergeUnreleasedContent(
    release,
    splitSectionsOutsideFences(unreleasedSplit.body),
  );

  const releaseReferences = trimBlankEdges(releaseSplit.references);
  const mergedRelease = [
    renderMarkdownSections(release).trimEnd(),
    ...(releaseReferences.length ? ['', ...releaseReferences] : []),
  ].join('\n');
  const remainingUnreleased = renderMarkdownSections({
    preamble: [],
    sections: emptySections,
  }).trim();
  const afterUnreleased = changelogLines.slice(unreleasedEnd).join('\n');

  const parts = [
    changelogLines.slice(0, anchorIndex + 1).join('\n'),
    remainingUnreleased,
    mergedRelease,
    trimBlankEdges(unreleasedSplit.references).join('\n'),
    afterUnreleased,
  ].filter((part) => part.trim() !== '');
  const updated = parts.join('\n\n');
  return afterUnreleased.trim() ? updated : `${updated}\n`;
}
