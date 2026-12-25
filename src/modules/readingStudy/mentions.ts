import { parseCaptionLabel } from "../figureExplain/locator";
import type { PaperWorkspaceContent } from "../tools/paperWorkspaceContent";
import {
  appendixHeading,
  extractedPages,
  MAX_TEXT,
  referencesHeading,
  sectionHeadingText,
  type MapEntry,
} from "./map";
import type { StudyAnchor } from "./notes";

const MAX_PASSAGES = 12;
const MAX_EXCERPT = 300;
const labels = {
  figure: /fig(?:ure)?s?\.?|그림|[图圖図]/u,
  table: /tab(?:le)?s?\.?|(?<![가-힣])표|表/u,
  algorithm: /alg(?:orithm)?s?\.?|알고리즘|算法/u,
  equation:
    /eq(?:uation)?s?\.?|(?<![가-힣])(?:방정식|수식|식)|方程式?|公式|式/u,
};

// Preserve character offsets and the original excerpt, including full-width
// punctuation. Do not conflate unrelated mathematical symbols or letter case.
function foldWidth(text: string) {
  return text.replace(/[０-９（）．]/gu, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0xfee0),
  );
}

function reference(target: MapEntry) {
  if (target.kind === "section") return;
  const title = foldWidth(target.title);
  if (target.kind === "equation") {
    const equation = /^\(([A-Za-z0-9.]+)\)$/.exec(title);
    if (equation) return { label: labels.equation, number: equation[1] };
    return;
  }
  const caption = parseCaptionLabel(title);
  if (!caption || caption.kind === "other") return;
  return { label: labels[caption.kind], number: caption.label.split(" ")[1] };
}

// Join wrapped PDF lines only within a paragraph. Never carry context over
// a page break, caption or reference list, even when a label ends a line.
function* prose(text: string, structured: boolean, target: MapEntry) {
  let references = false;
  for (const page of extractedPages(text, structured)) {
    let paragraph = "";
    for (const raw of page.text.split(/\r\n?|\n|\f/)) {
      const line = raw.trim();
      const body = line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\*\*([^*]+)\*\*$/, "$1");
      const plain = sectionHeadingText(body);
      const appendix = appendixHeading(plain, line);
      if (referencesHeading(plain)) references = true;
      if (appendix) references = false;
      if (
        line &&
        !references &&
        !appendix &&
        body === line &&
        !/^(?:!\[|\||<!--)/.test(line) &&
        body !== target.excerpt &&
        body !== target.title &&
        !parseCaptionLabel(body.replace(/^\*\*([^*]{1,60})\*\*/, "$1"))
          ?.punctuated
      ) {
        paragraph += (paragraph ? " " : "") + line;
        continue;
      }
      if (paragraph) yield { paragraph, pageIndex: page.pageIndex };
      paragraph = "";
    }
    if (paragraph) yield { paragraph, pageIndex: page.pageIndex };
  }
}

/** Find explicit references to one numbered item in locally extracted prose. */
export function findMentions(
  content: Pick<
    PaperWorkspaceContent,
    "fullText" | "markdownText" | "extractionMethod"
  >,
  target: MapEntry,
): { passages: StudyAnchor[]; truncated: boolean } {
  const ref = reference(target);
  const passages: StudyAnchor[] = [];
  if (!ref) return { passages, truncated: false };
  const text = content.markdownText || content.fullText;
  const structured = content.extractionMethod === "opendataloader-pdf";
  // Read the whole identifier before comparing. Figure 1 may include panel
  // (a), but must never match Figure 10, 1a or 1.2. Bare (1) is ambiguous.
  const id = /([a-z0-9]+(?:\.[a-z0-9]+)*)/u.source;
  const pattern = new RegExp(
    String.raw`(?<![\p{Script=Latin}\p{N}_])(?:${ref.label.source})\s*(?:\(\s*${id}\s*\)|${id})(?![\p{Script=Latin}\p{N}_])`,
    "giu",
  );
  const seen = new Set<string>();
  for (const { paragraph, pageIndex } of prose(
    text.slice(0, MAX_TEXT),
    structured,
    target,
  )) {
    const source = paragraph.replace(/\s+/g, " ");
    let end = 0;
    for (const match of foldWidth(source).matchAll(pattern)) {
      if (match.index < end || (match[1] || match[2]) !== ref.number) continue;
      if (match[0].length > MAX_EXCERPT) continue;
      const before = Math.min(110, MAX_EXCERPT - match[0].length);
      const start = Math.max(0, match.index - before);
      end = Math.min(start + MAX_EXCERPT, match.index + match[0].length + 160);
      const excerpt = source
        .slice(start, end)
        .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "")
        .trim();
      const key = JSON.stringify([pageIndex, excerpt]);
      if (seen.has(key)) continue;
      if (passages.length === MAX_PASSAGES)
        return { passages, truncated: true };
      seen.add(key);
      passages.push({ excerpt, pageIndex });
    }
  }
  return { passages, truncated: text.length > MAX_TEXT };
}
