import { parseCaptionLabel } from "../figureExplain/locator";
import type { PaperWorkspaceContent } from "../tools/paperWorkspaceContent";
import type { StudyAnchor } from "./notes";

export interface MapEntry extends StudyAnchor {
  kind: "section" | "caption" | "equation";
  title: string;
}

const MAX_TEXT = 3_000_000;
const MAX_PER_KIND = 80;
const MAX_EXCERPT = 420;
const section =
  /^(?:abstract|summary|introduction|background|motivation|problem (?:statement|formulation|definition)|(?:our |proposed )?(?:approach|model|method|architecture|framework)|methods|methodology|materials and methods|related work|preliminaries|experiments?|experimental (?:setup|results)|(?:main )?results?(?: and discussion)?|evaluation|ablation stud(?:y|ies)|analysis|discussion|limitations?(?: and future work)?|conclusions?(?: and future work)?|future work|appendix|초록|요약|서론|연구 배경|연구 방법|관련 연구|제안 방법|실험(?: 결과)?|결과|논의|한계(?:점)?|결론|摘要|引言|方法|实验|结果|讨论|结论|概要|はじめに|実験|結果|結論)$/iu;
const number = /^(?:\d{1,2}(?:\.\d{1,2})*\.?|[IVX]+\.)\s+(?=\p{L})/u;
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
  return { title: "(" + (match[1] || match[2]) + ")", excerpt: body.trim() };
}

const signals = [
  /^(?:in this (?:paper|work),? )?we (?:address|study|investigate|consider)\b/i,
  /^(?:in this (?:paper|work),? )?we (?:propose|introduce|present|develop)\b/i,
  /^(?:we (?:show|find|observe) that|our results (?:show|indicate)|our (?:model|method) (?:achieves|outperforms))\b/i,
  /^(?:(?:one|a|the) (?:key |major )?limitation|our (?:approach|method) (?:is limited|fails))\b/i,
];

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
  let pageIndex: number | undefined =
    !markdown && text.includes("\f") ? 0 : undefined;
  let pending: MapEntry | undefined;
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

  const input = text.slice(0, MAX_TEXT);
  for (const row of input.matchAll(/[^\n\r\f]+|\f/g)) {
    const raw = row[0];
    if (!markdown && raw === "\f") {
      pageIndex = (pageIndex ?? 0) + 1;
      pending = undefined;
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    const marker = markdown && /^<!-- page (\d+) -->$/.exec(line);
    if (marker) {
      const actual = Number(marker[1]);
      pageIndex =
        Number.isSafeInteger(actual) && actual > 0 ? actual - 1 : undefined;
      pending = undefined;
      continue;
    }
    if (/^(?:!\[|\||<!--)/.test(line)) continue;
    const body = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^\*\*([^*]+)\*\*$/, "$1");
    const plain = body.replace(number, "");
    if (/^(?:references|bibliography|참고\s*문헌|参考文献)$/iu.test(plain)) {
      references = true;
      pending = undefined;
      continue;
    }
    if (references) {
      if (
        !/^(?:appendi(?:x|ces)\b|supplementary (?:material|information)\b|부록|附录|附録)/iu.test(
          plain,
        )
      )
        continue;
      references = false;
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
        section.test(plain) ||
        (plain !== body &&
          !/[.!?]$/.test(plain) &&
          plain.split(/\s+/).length <= 12))
    ) {
      pending = append("section", body, excerpt);
      continue;
    }
    if (body.length < 12) continue;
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
  return { entries, truncated };
}
