import { parseCaptionLabel } from "../figureExplain/locator";
import type { PaperWorkspaceContent } from "../tools/paperWorkspaceContent";
import { groupsForHeading } from "./sectionGroups";
import type { StudyAnchor } from "./notes";

export interface MapEntry extends StudyAnchor {
  kind: "section" | "caption" | "equation";
  title: string;
}

export const MAX_TEXT = 3_000_000;
const MAX_PER_KIND = 80;
const MAX_EXCERPT = 420;
const number = /^(?:\d{1,2}(?:\.\d{1,2})*\.?|[IVX]+\.)\s+(?=\p{L})/u;
export function sectionHeadingText(title: string) {
  return title.replace(number, "");
}

function knownSection(plain: string) {
  return (
    groupsForHeading(plain).length > 0 ||
    /^(?:related work|preliminaries|analysis|future work|관련 연구)$/iu.test(
      plain,
    )
  );
}

// Structured abstracts often put each label and its text on the same line.
// Keep the label in the passage so a short result can still be located.
function inlineLabel(body: string) {
  const prefix = /^(?:\*\*)?([^:：—–*]{1,100}?)(?:\*\*)?[:：—–](?:\*\*)?/u.exec(
    body,
  );
  if (!prefix) return;
  const title = prefix[1].trim();
  if (!knownSection(sectionHeadingText(title))) return;
  return { title, label: prefix[0] };
}

// Extractors may join the whole structured abstract into one paragraph.
// Split only at sentence boundaries followed by another recognized label.
function* inlineSections(
  body: string,
  first: NonNullable<ReturnType<typeof inlineLabel>>,
) {
  let label = first;
  let start = 0;
  const passage = (end: number) => {
    const text = body.slice(start, Math.min(end, start + MAX_EXCERPT)).trim();
    const hasText = text.length > label.label.length;
    return {
      title: label.title,
      excerpt: hasText
        ? text.replace(/^\*\*([^*]{1,101})\*\*/, "$1")
        : label.title,
      hasText,
    };
  };
  for (const match of body.matchAll(/[.!?]\s+|[。！？]\s*/gu)) {
    const next = match.index + match[0].length;
    const found = inlineLabel(body.slice(next, next + 110));
    if (!found) continue;
    yield passage(next);
    label = found;
    start = next;
  }
  yield passage(body.length);
}

export function referencesHeading(plain: string) {
  return /^(?:references|bibliography|참고\s*문헌|参考文献|參考文獻)[:：]?$/iu.test(
    plain,
  );
}

// Some proceedings place lettered appendices after the bibliography.
// Require an explicit heading and an appendix cue for a bare letter, since
// bibliography entries also start with initials.
export function appendixHeading(plain: string, line: string) {
  return (
    plain.length <= 140 &&
    !/[.!?。]$/.test(plain) &&
    (/^(?:appendi(?:x|ces)\b|supplementary (?:material|information)\b|부록|附[录錄録]|付録)/iu.test(
      plain,
    ) ||
      (/^#{1,6}\s+/.test(line) &&
        /^[A-Z](?:\.\d+)*\.?\s+(?:proofs?|derivations?|additional|supplementary|extended|further)\b/iu.test(
          plain,
        )))
  );
}

const equationNumber =
  /(?:\\tag\{((?:[A-Z]\.?)?\d+(?:\.\d+)*[a-z]?)\}|\(((?:[A-Z]\.?)?\d+(?:\.\d+)*[a-z]?)\))\s*(?:\$\$|\\\])?$/u;
const operator = /[=≈≡≤≥∑∫∝]|\\(?:sum|int|frac)\b/u;

// PDF extraction can place a right-aligned equation number on the next
// line. Accept only an adjacent tag, never a new paragraph or page.
function numberedFormula(body: string, text: string, end: number) {
  if (body.length > MAX_EXCERPT || !operator.test(body)) return;
  let match = equationNumber.exec(body);
  if (!match) {
    const next = /^(?:\r\n?|\n)([^\n\r\f]+)/.exec(
      text.slice(end, end + MAX_EXCERPT + 1),
    );
    if (!next || body.length + next[0].length > MAX_EXCERPT) return;
    match = equationNumber.exec(next[1].trim());
    if (match?.index !== 0) return;
    body += next[0];
  }
  // A sample size or comparison in prose can precede a publication year.
  // An explicit LaTeX tag remains unambiguous.
  if (/^(?:18|19|20)\d\d$/.test(match[2]) && /\p{L}{3,}/u.test(body)) return;
  return { title: "(" + (match[1] || match[2]) + ")", excerpt: body.trim() };
}

const signals = [
  /^(?:in this (?:paper|work),? )?we (?:address|study|investigate|consider)\b/i,
  /^(?:in this (?:paper|work),? )?we (?:propose|introduce|present|develop)\b/i,
  /^(?:we (?:show|find|observe) that|our results (?:show|indicate)|our (?:model|method) (?:achieves|outperforms))\b/i,
  /^(?:(?:one|a|the) (?:key |major )?limitation|our (?:approach|method) (?:is limited|fails))\b/i,
];

// OpenDataLoader emits one marker line before each page. Attachment text
// may use form feeds instead. Leave unpaged text without a page number.
export function* extractedPages(text: string, structured: boolean) {
  let start = 0;
  let pageIndex = !structured && text.includes("\f") ? 0 : undefined;
  const separator = structured
    ? /^[^\S\n\r\f]*<!-- page (\d+) -->[^\S\n\r\f]*$/gm
    : /\f/g;
  for (const match of text.matchAll(separator)) {
    if (match.index > start)
      yield { text: text.slice(start, match.index), pageIndex };
    start = match.index + match[0].length;
    const page = structured ? Number(match[1]) : (pageIndex ?? 0) + 2;
    pageIndex = Number.isSafeInteger(page) && page > 0 ? page - 1 : undefined;
  }
  if (start < text.length) yield { text: text.slice(start), pageIndex };
}

// Match actual headings and representative text, never generate a summary or
// infer a page from section order. OpenDataLoader markers precede each page.
export function buildPaperMap(
  content: Pick<
    PaperWorkspaceContent,
    "fullText" | "markdownText" | "extractionMethod"
  >,
) {
  const text = content.markdownText || content.fullText;
  const markdown = content.extractionMethod === "opendataloader-pdf";
  const entries: MapEntry[] = [];
  const seen = new Set<string>();
  const counts = { section: 0, caption: 0, equation: 0 };
  let truncated = text.length > MAX_TEXT;
  let pageIndex: number | undefined;
  let references = false;
  const append = (kind: MapEntry["kind"], title: string, excerpt: string) => {
    const key = JSON.stringify([kind, title, pageIndex]);
    if (seen.has(key)) return;
    if (counts[kind] >= MAX_PER_KIND) {
      truncated = true;
      return;
    }
    seen.add(key);
    counts[kind]++;
    const entry = { kind, title, excerpt, pageIndex };
    entries.push(entry);
    return entry;
  };

  for (const page of extractedPages(text.slice(0, MAX_TEXT), markdown)) {
    pageIndex = page.pageIndex;
    let pending: MapEntry | undefined;
    const input = page.text;
    for (const row of input.matchAll(/[^\n\r\f]+/g)) {
      const raw = row[0];
      const line = raw.trim();
      if (!line) continue;
      if (/^(?:!\[|\||<!--)/.test(line)) continue;
      const body = line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\*\*([^*]+)\*\*$/, "$1");
      const plain = sectionHeadingText(body);
      if (referencesHeading(plain)) {
        references = true;
        pending = undefined;
        continue;
      }
      const appendix = appendixHeading(plain, line);
      if (references && !appendix) continue;
      references = false;
      const label = inlineLabel(body);
      if (label) {
        for (const part of inlineSections(body, label)) {
          const entry = append("section", part.title, part.excerpt);
          pending = part.hasText ? undefined : entry;
        }
        continue;
      }
      const excerpt = body.slice(0, MAX_EXCERPT).trim();
      const caption = parseCaptionLabel(body);
      if (caption?.punctuated) {
        append("caption", caption.label, excerpt);
        pending = undefined;
        continue;
      }
      const equation = numberedFormula(body, input, row.index + raw.length);
      if (equation) {
        append("equation", equation.title, equation.excerpt);
        pending = undefined;
        continue;
      }
      if (
        body.length <= 140 &&
        !caption &&
        (body !== line ||
          appendix ||
          knownSection(plain) ||
          (plain !== body &&
            !/[.!?]$/.test(plain) &&
            plain.split(/\s+/).length <= 12))
      ) {
        pending = append("section", body, excerpt);
        continue;
      }
      // A complete sentence in a CJK abstract may fit in a few characters.
      if (
        body.length < 12 &&
        !/[\p{Script=Han}\p{Script=Hiragana}가-힣].+[。.]$/u.test(body)
      )
        continue;
      // Keep the first prose on the same page. Named contributions without
      // headings are shown as excerpts, not claims about the paper.
      if (pending) {
        pending.excerpt = excerpt;
        pending = undefined;
      } else {
        const cue = signals.findIndex((pattern) => pattern.test(excerpt));
        if (cue >= 0 && !seen.has("cue" + cue)) {
          seen.add("cue" + cue);
          append("section", excerpt, excerpt);
        }
      }
    }
  }
  return { entries, truncated };
}
