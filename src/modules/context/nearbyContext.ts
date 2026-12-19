const DEFAULT_CONTEXT_RADIUS = 600;
// Include the supplementary-plane Mathematical Alphanumeric Symbols block.
const IDENTIFIER =
  /[\p{Script=Latin}\p{Script=Greek}\p{N}\u{1D400}-\u{1D7FF}_]/u;
const STARTS_IDENTIFIER = new RegExp("^" + IDENTIFIER.source, "u");
const ENDS_IDENTIFIER = new RegExp(IDENTIFIER.source + "$", "u");

function normalizeWithSourceMap(value: string, fold: boolean) {
  let text = "";
  const sourceIndexes: number[] = [];
  let sourceOffset = 0;
  let previousWasWhitespace = false;
  for (const character of value) {
    // Preserve operators such as * and >, even in Markdown extractions.
    const whitespace = /\s/.test(character);
    const normalized = whitespace
      ? previousWasWhitespace
        ? ""
        : " "
      : fold
        ? character.toLowerCase()
        : character;
    previousWasWhitespace = whitespace;
    text += normalized;
    for (let index = 0; index < normalized.length; index += 1) {
      sourceIndexes.push(sourceOffset);
    }
    sourceOffset += character.length;
  }
  sourceIndexes.push(sourceOffset);
  return { text, sourceIndexes };
}

function uniqueOccurrence(content: string, selection: string, fold: boolean) {
  const source = normalizeWithSourceMap(content, fold);
  const needle = normalizeWithSourceMap(selection, fold).text;
  const checkLeft = STARTS_IDENTIFIER.test(needle);
  const checkRight = ENDS_IDENTIFIER.test(needle);
  let start: number | undefined;
  for (let from = 0; from < source.text.length; ) {
    const offset = source.text.indexOf(needle, from);
    if (offset < 0) break;
    from = offset + 1;
    const end = offset + needle.length;
    if (
      (checkLeft &&
        ENDS_IDENTIFIER.test(
          source.text.slice(Math.max(0, offset - 2), offset),
        )) ||
      (checkRight && STARTS_IDENTIFIER.test(source.text.slice(end, end + 2)))
    )
      continue;
    // Without exact coordinates there is no way to attribute nearby text
    // to the right occurrence of a repeated term on the same page.
    if (start !== undefined) return null;
    start = offset;
  }
  if (start === undefined) return undefined;
  return {
    start: source.sourceIndexes[start],
    end: source.sourceIndexes[start + needle.length],
  };
}

export function findNearbyContext(params: {
  fullText: string;
  selectedText?: string;
  radius?: number;
  pageIndex?: number;
}) {
  const selectedText = String(params.selectedText || "").trim();
  if (!params.fullText || !selectedText) return undefined;

  // OpenDataLoader emits numbered separators. Zotero attachment text may
  // use form feeds. Neither separator is part of the visible PDF text.
  const pages = params.fullText.split(/\f|(?=<!-- page \d+ -->)/);
  const findMatch = (fold: boolean) => {
    let found: { content: string; start: number; end: number } | undefined;
    for (const [index, page] of pages.entries()) {
      const marker = page.match(/^<!-- page (\d+) -->/);
      const pageIndex = marker ? Number(marker[1]) - 1 : index;
      if (
        (pages.length > 1 || marker) &&
        params.pageIndex !== undefined &&
        pageIndex !== params.pageIndex
      )
        continue;
      const content = page.slice(marker?.[0].length ?? 0);
      const hit = uniqueOccurrence(content, selectedText, fold);
      if (hit === null || (hit && found)) return null;
      if (hit) found = { content, ...hit };
    }
    return found;
  };
  let match = findMatch(false);
  // A case-only extraction difference is common in prose headings. In math
  // changing case can change the quantity being explained.
  if (
    match === undefined &&
    /^[a-zA-Z ]+$/.test(selectedText) &&
    /[a-zA-Z]{5}/.test(selectedText)
  )
    match = findMatch(true);
  if (!match) return undefined;
  const { content } = match;
  const radius = Math.max(0, params.radius ?? DEFAULT_CONTEXT_RADIUS);
  const before = content
    .slice(Math.max(0, match.start - radius), match.start)
    .trim();
  const after = content.slice(match.end, match.end + radius).trim();
  if (!before && !after) return undefined;

  return [
    before ? `Before selection: ${before}` : undefined,
    after ? `After selection: ${after}` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}
