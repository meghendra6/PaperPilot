import {
  buildRequestSelection,
  type RequestContextSnapshot,
} from "../context/requestContext";
import type { MessageRecord } from "../message/types";
import { boundedSelectionIndex } from "../context/nearbyContext";
import { hasReadableSelection, readingQuestionLabel } from "../ui/reading";
import { explanationLabel } from "../readingStudy/selfExplanation";
import { chatFollowUpLabel } from "../readingStudy/chatFollowUp";

function pageSuffix(page: { pageIndex?: number; pageLabel?: string }) {
  const label =
    page.pageLabel ||
    (page.pageIndex === undefined ? "" : String(page.pageIndex + 1));
  return label ? ` · p. ${label}` : "";
}

/** A display copy only. The original submitted question stays intact for retry. */
export function readingQuestionText(
  question: string,
  snapshot?: RequestContextSnapshot,
  fullSelection = false,
) {
  const explanation = chatFollowUpLabel(question) ?? explanationLabel(question);
  if (explanation) question = explanation;
  if (!hasReadableSelection(snapshot)) return question;
  const selection = buildRequestSelection(snapshot);
  if (!selection.selectedText?.trim()) return question;
  const label = readingQuestionLabel(question, snapshot);
  const heading =
    label === question
      ? question + pageSuffix(selection)
      : label.split("\n", 1)[0];
  if (
    fullSelection &&
    !snapshot.selectedText &&
    snapshot.annotations.length > 1
  ) {
    const quotes = snapshot.annotations
      .filter((entry) => entry.quote.trim())
      .map((entry) => `“${entry.quote}”${pageSuffix(entry)}`);
    return [heading, ...quotes].join("\n");
  }
  if (fullSelection) return `${heading}\n“${selection.selectedText}”`;
  if (label !== question) return label;
  const text = selection.selectedText.replace(/\s+/g, " ").trim();
  return `${heading}\n“${text.length > 200 ? text.slice(0, 199) + "…" : text}”`;
}

// History search can visit many saved answers. Read just the visible headers
// without constructing SVG scene graphs or evaluating any expressions.
function illustrationText(
  lines: string[],
  start: number,
  end: number,
  label: string,
) {
  const parts: string[] = [];
  for (let index = start; index < end && index < start + 10; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    const caption = line.match(/^caption\s+(.+)/);
    const shape = line.match(/^(flow|tensor)\s+(.+)/);
    const slider = line.match(
      /^slider\s+(\S+)\s+\S+\s+\S+\s+\S+\s+\S+(?:\s+(.+))?$/,
    );
    const steps = line.match(/^steps\s+(\S+)\s+(.+)/);
    if (caption) parts.push(caption[1]);
    else if (shape)
      parts.push(
        shape[2]
          .split("|")
          .map((name) => name.trim())
          .join(shape[1] === "tensor" ? " × " : " → "),
      );
    else if (slider) parts.push(slider[2] || slider[1]);
    else if (steps) parts.push(`${steps[1]} · ${steps[2]}`);
    else break;
  }
  const description = parts.join(" · ");
  if (!description) return `[${label}]`;
  return `[${label} · ${description.length > 600 ? description.slice(0, 599) + "…" : description}]`;
}

/** Keep the prose on either side of a drawing, even if its SVG is larger
 * than the entire context budget. Literal examples inside code stay literal. */
export function compactChatDrawings(text: string, label = "Illustration") {
  if (!/pp-draw/i.test(text)) return text;
  const lines = text.split(/\r?\n/);
  const result: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const open = lines[index]
      .trim()
      .match(/^((?:[-*+]|\d+\.)\s+)?(`{3,}|~{3,})(?:\s*([A-Za-z0-9_+.-]+))?$/);
    if (!open) {
      result.push(lines[index]);
      continue;
    }
    const start = index++;
    for (; index < lines.length; index++) {
      const close = lines[index].trim();
      if (close.startsWith(open[2]) && /^(`+|~+)$/.test(close)) break;
    }
    if (open[3]?.toLowerCase() === "pp-draw")
      result.push(
        (open[1] || "") + illustrationText(lines, start + 1, index, label),
      );
    else result.push(lines.slice(start, index + 1).join("\n"));
  }
  return result.join("\n");
}

export function readingMessageText(
  message: MessageRecord,
  fullSelection = false,
) {
  return message.role === "user"
    ? readingQuestionText(
        message.text,
        message.request?.requestContext ?? message.requestContext,
        fullSelection,
      )
    : compactChatDrawings(message.text);
}

/** Find by normalized text, but preserve the original symbols in the result. */
export function readingSearchExcerpt(text: string, normalizedQuery: string) {
  const plain = text.replace(/\s+/g, " ").trim();
  const symbol = /^[\p{Script=Latin}\p{Script=Greek}<>=]$/u.test(
    normalizedQuery,
  );
  const normalize = (value: string) =>
    symbol
      ? value.normalize("NFKC")
      : value.normalize("NFKC").toLocaleLowerCase();
  const normalized = normalize(plain);
  const match = symbol
    ? boundedSelectionIndex(normalized, normalizedQuery)
    : normalized.indexOf(normalizedQuery.toLocaleLowerCase());
  if (match < 0) return;
  if (plain.length <= 160) return plain;
  // Ligatures and combined characters can shift a match far into the text.
  let at = match;
  if (match && normalized.length !== plain.length) {
    let low = 0;
    let high = plain.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (normalize(plain.slice(0, mid)).length < match) low = mid + 1;
      else high = mid;
    }
    at = low;
  }
  const before = Math.max(0, Math.floor((158 - normalizedQuery.length) / 2));
  const start = Math.max(0, Math.min(at - before, plain.length - 158));
  const end = start + 158;
  return (
    (start ? "…" : "") +
    plain.slice(start, end) +
    (end < plain.length ? "…" : "")
  );
}
