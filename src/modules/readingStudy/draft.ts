import {
  matchesRequestContentFingerprint,
  type RequestContextSnapshot,
} from "../context/requestContext";
import { citationForDisplay } from "../message/chatCitations";
import type { MessageRecord } from "../message/types";
import { compactChatDrawings } from "../session/readingText";
import { limits, type StudyAnchor, type StudyNote } from "./notes";
import { explanationLabel } from "./selfExplanation";
import { chatFollowUpLabel } from "./chatFollowUp";

export function studyContext(
  snapshot: RequestContextSnapshot,
  anchor: StudyAnchor,
): RequestContextSnapshot {
  return {
    ...snapshot,
    annotations: [],
    warnings: [],
    selectedText: anchor.excerpt || undefined,
    pageIndex: anchor.pageIndex,
    pageLabel: anchor.pageLabel,
    capturedAt: new Date().toISOString(),
  };
}

function passages(context: RequestContextSnapshot): StudyAnchor[] {
  const { selectedText, annotations, pageIndex, pageLabel } = context;
  if (!selectedText && annotations.length) {
    return annotations
      .filter((a) => a.sourceID === context.sourceID)
      .map((a) => ({
        excerpt: a.quote.trim().slice(0, limits.excerpt),
        pageIndex: a.pageIndex,
        pageLabel: a.pageLabel,
      }));
  }
  return [
    {
      excerpt: (selectedText || "").trim().slice(0, limits.excerpt),
      pageIndex,
      pageLabel,
    },
  ];
}

function glossaryFields(answer: string, selection: string) {
  // A suggestion for the editable form only. Never parse values out of a
  // drawing, a code block, an equation or an adjacent citation marker.
  const prose = compactChatDrawings(answer)
    .slice(0, 10_000)
    .replace(/^(?:(?:[-*+]|\d+\.)\s+)?\[Illustration(?: · .*)?\]$/gm, "")
    .replace(
      /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm,
      "",
    )
    .replace(/\[\[cite:[A-Za-z0-9_-]+\]\]/g, "")
    .trim();
  const shapeLine =
    /^(?:[-*] +)?(?:\*\*)?(?:shape|dimensions?|차원|크기)(?:\*\*)? *[:：](?:\*\*)? *([^\n]+)/im;
  const shape = shapeLine.exec(prose)?.[1]?.trim() || "";
  const meaning = prose
    .replace(shapeLine, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^#{1,6} .+$/gm, "")
    .trim()
    .split(/\n\s*\n/)[0];
  return {
    term:
      selection.length <= limits.term && !selection.includes("\n")
        ? selection
        : "",
    meaning: meaning.slice(0, limits.meaning).trim(),
    shape: shape.length <= limits.shape ? shape : "",
  };
}

export function studyDraft(params: {
  context: RequestContextSnapshot;
  tab: StudyNote["kind"];
  message?: MessageRecord;
  question?: MessageRecord;
  sessionId: string;
  persistent: boolean;
}) {
  const { context, tab, message, question, sessionId, persistent } = params;
  const user = message?.role === "user" ? message : question;
  const original = message?.request?.requestContext ?? message?.requestContext;
  const asked = user?.request?.requestContext ?? user?.requestContext;
  const source = message ? (asked ?? original) : context;
  if (
    !source ||
    !Array.isArray(source.annotations) ||
    (message &&
      !original &&
      (!message.turnId || user?.turnId !== message.turnId)) ||
    (user?.turnId && message?.turnId && user.turnId !== message.turnId) ||
    [original, asked, message?.requestContext, user?.requestContext].some(
      (other) =>
        other &&
        (other.sourceID !== context.sourceID ||
          other.source?.libraryID !== context.source.libraryID ||
          other.source.itemKey !== context.source.itemKey ||
          other.source.attachmentKey !== context.source.attachmentKey ||
          typeof other.contentFingerprint !== "string" ||
          !matchesRequestContentFingerprint(
            other.contentFingerprint,
            context.contentFingerprint,
          )),
    )
  )
    throw new Error(
      "This message is missing its original PDF or belongs to a different revision.",
    );

  const assistant =
    message?.role === "assistant" && message.status === "done"
      ? message
      : undefined;
  const anchors = passages(source);
  const selection = anchors[0]?.excerpt ?? "";
  for (const citation of assistant?.citations ?? []) {
    const match = citationForDisplay(citation);
    if (
      match.status !== "verified" ||
      match.sourceID !== context.sourceID ||
      match.reference?.libraryID !== context.source.libraryID ||
      match.reference.attachmentKey !== context.source.attachmentKey ||
      typeof match.sourceFingerprint !== "string" ||
      !matchesRequestContentFingerprint(
        match.sourceFingerprint,
        context.contentFingerprint,
      )
    )
      continue;
    const excerpt = match.quote.slice(0, limits.excerpt);
    if (
      !anchors.some(
        (a) => a.pageIndex === match.pageIndex && a.excerpt === excerpt,
      )
    )
      anchors.push({ excerpt, pageIndex: match.pageIndex });
  }
  const base = {
    id: `study-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    anchor: anchors[0] ?? { excerpt: "" },
    ...(persistent && sessionId && assistant
      ? { answer: { sessionId, messageId: assistant.id } }
      : {}),
  };
  const request =
    user?.request?.question ?? user?.text ?? message?.request?.question ?? "";
  const note: StudyNote =
    tab === "glossary"
      ? {
          ...base,
          kind: tab,
          ...glossaryFields(assistant?.text || "", selection),
        }
      : {
          ...base,
          kind: tab,
          question: (
            chatFollowUpLabel(request) ??
            explanationLabel(request) ??
            request
          ).slice(0, limits.question),
          resolved: false,
        };
  return { note, anchors };
}
