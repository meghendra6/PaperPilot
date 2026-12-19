import {
  assertRequestContextCurrent,
  buildRequestSelection,
  type RequestContextSnapshot,
} from "../context/requestContext";
import type { MessageRecord } from "../message/types";
import { readerLabel, tr } from "./readerLocale";
import {
  matchesConversationSource,
  matchesConversationSummary,
} from "../session/sourceScope";
import {
  buildReaderActionQuestion,
  MATH_WALKTHROUGH,
} from "../readerActionPrompt";
import type { PaperSession } from "../session/types";
import { showChatReviewPanel } from "./chatTools";

const followUps = [
  [
    "Simpler",
    "Explain the selected passage more simply, assuming no specialist background.",
  ],
  [
    "Example",
    "Give one small worked example of the selected passage. Label any illustrative values separately from paper results.",
  ],
  ["Math", MATH_WALKTHROUGH],
  ["Evidence", buildReaderActionQuestion("show-evidence").question],
  [
    "Draw",
    "Draw a visual explanation of the selected passage. Choose the most useful form and add interaction where it helps.",
  ],
] as const;

const readingLabels = new Map<string, string>([
  [buildReaderActionQuestion("explain").question, "Explain"],
  [buildReaderActionQuestion("trace-concept").question, "Trace concept"],
  [buildReaderActionQuestion("draw").question, "Draw"],
  [buildReaderActionQuestion("summarize").question, "Summarize"],
  [buildReaderActionQuestion("critique").question, "Critique"],
  ...followUps.map(([label, text]) => [text, label] as const),
]);

export function readingPreset(question: string) {
  return (
    readingLabels.get(question) ??
    (/^Translate the selected passage into [^\n.]{1,64}\.$/.test(question)
      ? "Translate"
      : undefined)
  );
}
// Saved conversations can contain incomplete annotation data. Keep the
// original chat readable without offering actions on an unusable selection.
export function hasReadableSelection(
  snapshot?: RequestContextSnapshot,
): snapshot is RequestContextSnapshot {
  return Boolean(
    snapshot &&
      typeof snapshot.sourceID === "string" &&
      typeof snapshot.contentFingerprint === "string" &&
      (snapshot.selectedText === undefined ||
        typeof snapshot.selectedText === "string") &&
      Array.isArray(snapshot.annotations) &&
      snapshot.annotations.every(
        (entry) =>
          typeof entry?.quote === "string" && typeof entry.comment === "string",
      ),
  );
}

/** Show the actual passage in the chat bubble. Retain the original question for retry and editing. */
export function readingQuestionLabel(
  question: string,
  snapshot?: RequestContextSnapshot,
) {
  const label = readingPreset(question);
  if (!label || !hasReadableSelection(snapshot)) return question;
  const { selectedText, pageIndex, pageLabel } =
    buildRequestSelection(snapshot);
  if (!selectedText) return question;
  const page =
    pageLabel || (pageIndex === undefined ? "" : String(pageIndex + 1));
  return `${readerLabel(label)}${page ? tr(" · p. " + page, " · " + page + "쪽") : ""}\n“${excerpt(selectedText)}”`;
}

/** A new selection, even on the same paper, must not redirect a follow-up. */
export function readingFollowUps(
  question: string,
  snapshot: RequestContextSnapshot,
) {
  if (
    !readingPreset(question) ||
    !hasReadableSelection(snapshot) ||
    !buildRequestSelection(snapshot).selectedText
  )
    return [];
  return followUps.filter(([, text]) => text !== question);
}

function button(doc: Document, label: string, action: () => void) {
  const node = doc.createElement("button");
  node.type = "button";
  node.className = "pp-btn pp-btn--ghost";
  node.textContent = readerLabel(label);
  node.addEventListener("click", action);
  return node;
}

export function appendReadingFollowUps(
  target: HTMLElement,
  question: string,
  snapshot: RequestContextSnapshot,
  ask: (question: string) => void,
) {
  const actions = readingFollowUps(question, snapshot);
  if (!actions.length) return;
  const row = target.ownerDocument.createElement("div");
  row.className = "pp-reading-actions pp-reading-followups";
  row.setAttribute("role", "group");
  row.setAttribute(
    "aria-label",
    tr("Ask about the same passage", "이 구절에 이어서 질문하기"),
  );
  const more = target.ownerDocument.createElement("details");
  const summary = target.ownerDocument.createElement("summary");
  summary.textContent = readerLabel("More");
  more.append(summary);
  const options = new Map<string, string>(actions);
  const trace = buildReaderActionQuestion("trace-concept").question;
  if (question !== trace) options.set("Trace concept", trace);
  const order = [
    "Simpler",
    "Math",
    "Draw",
    "Example",
    "Evidence",
    "Trace concept",
  ];
  let count = 0;
  for (const label of order) {
    const text = options.get(label);
    if (!text) continue;
    const option = button(target.ownerDocument, label, () => {
      more.open = false;
      ask(text);
    });
    option.title = text;
    (count++ < 3 ? row : more).append(option);
  }
  if (count > 3) row.append(more);
  target.append(row);
}

export function createToolsToggle(
  doc: Document,
  stack: HTMLElement,
  resize: HTMLElement,
) {
  const toggle = button(doc, "Tools", () => setOpen(stack.hidden));
  toggle.classList.add("pp-reading-tools");
  function setOpen(open: boolean) {
    stack.hidden = !open;
    resize.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.title = open
      ? tr("Hide tools to focus on reading", "도구 접기")
      : tr(
          "Show Workbench, Related papers and Past sessions",
          "연구 도구와 이전 대화 열기",
        );
  }
  setOpen(false);
  return { toggle, setOpen };
}

export function renderReadingStart(
  help: HTMLElement,
  title: string,
  onOverview: () => void,
  onMap?: () => void,
) {
  const doc = help.ownerDocument;
  const heading = doc.createElement("div");
  heading.title = title;
  heading.className = "pp-chat-help__title";
  heading.textContent = title || "Start with this paper";
  const body = doc.createElement("div");
  body.className = "pp-chat-help__body";
  body.textContent = tr(
    "Select a passage in the PDF and choose Explain, or ask a question below.",
    "PDF에서 구절을 선택해 해설을 열거나 아래에 질문을 입력하세요.",
  );
  const row = doc.createElement("div");
  row.className = "pp-reading-actions";
  const overview = button(doc, "Paper overview", onOverview);
  overview.className = "pp-btn pp-btn--secondary";
  overview.title = tr(
    "Read the AI overview for this PDF",
    "이 PDF의 AI 개요 보기",
  );
  row.append(overview);
  if (onMap) row.append(button(doc, "Reading map", onMap));
  help.append(heading, body, row);
}

/** A checkpoint describes an interaction. No scroll telemetry or inferred progress. */
export function readingCheckpoint(
  session: PaperSession,
  messages: readonly MessageRecord[],
  includeSummary: boolean,
) {
  const question = messages.filter((message) => message.role === "user").at(-1);
  const snapshot =
    question?.request?.requestContext ?? question?.requestContext;
  if (
    !question ||
    !hasReadableSelection(snapshot) ||
    snapshot.itemID !== session.itemID
  )
    return;
  const selection = buildRequestSelection(snapshot);
  const pageIndex = selection.pageIndex;
  const summary = includeSummary ? session.summary : undefined;
  const answers = messages.filter(
    (message) =>
      message.role === "assistant" &&
      message.status === "done" &&
      matchesConversationSource(message, {
        sourceID: snapshot.sourceID,
        sourceFingerprint: snapshot.contentFingerprint,
      }),
  );
  // A cancelled question has no answer to jump to. Earlier answers on this
  // PDF can still ground a summary of the conversation.
  const last = answers.at(-1);
  const answer = question.turnId
    ? answers.filter((message) => message.turnId === question.turnId).at(-1)
    : undefined;
  return {
    snapshot,
    question: selection.selectedText
      ? (readingPreset(question.text) ?? question.text)
      : question.text,
    passage: selection.selectedText,
    pageIndex:
      pageIndex !== undefined &&
      Number.isSafeInteger(pageIndex) &&
      pageIndex >= 0
        ? pageIndex
        : undefined,
    pageLabel: selection.pageLabel,
    answerID: answer?.id,
    summaryAnswer: hasReadableSelection(last?.requestContext)
      ? last
      : undefined,
    summary:
      summary &&
      matchesConversationSummary(summary, messages, {
        sourceID: snapshot.sourceID,
        sourceFingerprint: snapshot.contentFingerprint,
      }) &&
      answers.some((message) => message.id === summary.basedOnMessageId)
        ? summary.text
        : undefined,
  };
}

type Checkpoint = NonNullable<ReturnType<typeof readingCheckpoint>>;

export async function openReadingPage(
  checkpoint: Checkpoint,
  isCurrent: () => boolean,
  open: (attachmentID: number, pageIndex: number) => Promise<unknown>,
  validate = assertRequestContextCurrent,
) {
  if (checkpoint.pageIndex === undefined) return;
  await validate(checkpoint.snapshot);
  if (isCurrent())
    await open(checkpoint.snapshot.attachmentID, checkpoint.pageIndex);
}

function excerpt(text: string) {
  const plain = text.replace(/\s+/g, " ").trim();
  return plain.length > 200 ? plain.slice(0, 199) + "…" : plain;
}

export function showReadingPanel(params: {
  mount: HTMLElement;
  input: HTMLElement;
  checkpoint: Checkpoint;
  isCurrent: () => boolean;
  onPage: (attachmentID: number, pageIndex: number) => Promise<unknown>;
  onAnswer: (id: string) => void;
  summaryButton?: HTMLButtonElement;
}) {
  const { checkpoint, mount } = params;
  const doc = mount.ownerDocument;
  const fields: HTMLElement[] = [];
  const passage = checkpoint.passage;
  if (passage) {
    const quote = doc.createElement("blockquote");
    quote.className = "pp-reading-passage";
    quote.textContent = excerpt(passage);
    fields.push(quote);
  }
  if (checkpoint.summary) {
    const summary = doc.createElement("div");
    summary.className = "pp-reading-recap";
    summary.textContent =
      tr("Previous AI recap\n", "이전 AI 요약\n") + checkpoint.summary;
    fields.push(summary);
  }
  const row = doc.createElement("div");
  row.className = "pp-reading-actions";
  const notice = doc.createElement("div");
  notice.setAttribute("role", "status");
  const { pageIndex, pageLabel, answerID } = checkpoint;
  if (pageIndex !== undefined) {
    const go = button(
      doc,
      tr(
        `Open p. ${pageLabel || pageIndex + 1}`,
        `${pageLabel || pageIndex + 1}쪽 열기`,
      ),
      async () => {
        go.disabled = true;
        try {
          await openReadingPage(
            checkpoint,
            () => panel.parentElement === mount && params.isCurrent(),
            params.onPage,
          );
        } catch (error) {
          notice.textContent =
            error instanceof Error
              ? error.message
              : "The original PDF is unavailable.";
        } finally {
          go.disabled = false;
        }
      },
    );
    go.title = "Return to the question’s original PDF page";
    row.append(go);
  }
  if (answerID)
    row.append(
      button(doc, "Last answer", () => {
        if (!params.isCurrent()) return;
        panel.remove();
        params.onAnswer(answerID);
      }),
    );
  if (params.summaryButton && checkpoint.summaryAnswer)
    row.append(params.summaryButton);
  const details = doc.createElement("details");
  const label = doc.createElement("summary");
  label.textContent = excerpt(readerLabel(checkpoint.question));
  label.title = label.textContent;
  details.append(label, ...fields);
  fields.splice(0, fields.length, row, notice, details);
  const panel = showChatReviewPanel({
    mount,
    title: tr("Last question", "마지막 질문"),
    body: "",
    fields,
    returnFocus: params.input,
    focus: false,
  });
  panel.classList.add("pp-reading-panel");
  panel.tabIndex = -1;
  panel.focus();
  return panel;
}

export function updateResumeButton(
  container: HTMLElement,
  savedTitle: string | undefined,
  resume: () => void,
) {
  const row = container.querySelector(".pp-chat-help .pp-reading-actions");
  if (!row) return;
  row.querySelector(".pp-resume-reading")?.remove();
  if (!savedTitle) return;
  const open = button(container.ownerDocument, "Resume reading", resume);
  open.classList.add("pp-resume-reading");
  open.title = "Open the latest saved conversation · " + savedTitle;
  row.append(open);
}
