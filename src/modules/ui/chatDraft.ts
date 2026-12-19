import {
  matchesRequestContentFingerprint,
  type RequestContextSnapshot,
} from "../context/requestContext";
import {
  immutableChatRequest,
  type ChatRequestSnapshot,
  type ChatResponseLength,
} from "../message/chatTypes";

export interface ChatDraftContext {
  text?: string;
  annotationIDs?: string[];
  attachmentID?: number;
  pageIndex?: number;
  pageLabel?: string;
  /** Only a deliberate change of scope can detach an edit from its original PDF. */
  editedSource?: Pick<
    RequestContextSnapshot,
    "sourceID" | "contentFingerprint"
  >;
  /**
   * "pane-open" marks the context the pane records by itself when it renders.
   * Only that context, or none, lets a typed question use the live selection;
   * a context the reader chose or cleared is kept as it is.
   */
  origin?: "pane-open";
}

export function draftForEdit(
  context: RequestContextSnapshot,
): ChatDraftContext {
  return {
    attachmentID: context.attachmentID,
    text: context.selectedText,
    annotationIDs: context.annotations.map((annotation) => annotation.key),
    pageIndex: context.pageIndex,
    pageLabel: context.pageLabel,
    editedSource: {
      sourceID: context.sourceID,
      contentFingerprint: context.contentFingerprint,
    },
  };
}

export function matchesEditedSource(
  draft: ChatDraftContext | undefined,
  current: Pick<
    RequestContextSnapshot,
    "sourceID" | "contentFingerprint" | "attachmentID"
  >,
) {
  const source = draft?.editedSource;
  return (
    !source ||
    (draft.attachmentID === current.attachmentID &&
      source.sourceID === current.sourceID &&
      matchesRequestContentFingerprint(
        current.contentFingerprint,
        source.contentFingerprint,
      ))
  );
}

/**
 * Whether a typed chat question should read the reader's live selection at
 * send time. Hidden workflow runs never do: a leftover highlight must not
 * steer a whole-paper card, quiz, or Critical Read step.
 */
export function shouldReadLiveSelection(params: {
  context?: ChatDraftContext;
  visibleChat: boolean;
}): boolean {
  const { context } = params;
  if (!params.visibleChat) return false;
  if (context?.text || context?.annotationIDs?.length) return false;
  return !context || ("origin" in context && context.origin === "pane-open");
}
/**
 * The recorded context a run may use. A hidden workflow run (Workbench card,
 * Mastery, Compare, Critical Read) covers the whole paper, so it keeps only
 * the bound PDF and never a leftover passage, page, or annotation. A stale
 * annotation ID would otherwise also fail the unrelated whole-paper run.
 */
export function recordedContextForRun(params: {
  context?: ChatDraftContext;
  visibleChat: boolean;
}): ChatDraftContext | undefined {
  const { context } = params;
  if (params.visibleChat || !context) return context;
  return context.attachmentID !== undefined
    ? { attachmentID: context.attachmentID }
    : undefined;
}
export interface ChatDraft {
  revision: number;
  text: string;
  responseLength: ChatResponseLength;
  context?: ChatDraftContext;
  submission?: ChatDraftSubmission;
}
export interface ChatDraftSubmission {
  turnId: string;
  request: ChatRequestSnapshot;
}
let submissionSequence = 0;
export function createChatDraftSubmission(
  request: ChatRequestSnapshot,
): ChatDraftSubmission {
  return {
    turnId: `turn:${Date.now()}:${++submissionSequence}`,
    request: immutableChatRequest(request),
  };
}
const drafts = new Map<string, ChatDraft>();
const key = (itemID: number, sessionId: string) => `${itemID}:${sessionId}`;
const copy = (draft: ChatDraft): ChatDraft => JSON.parse(JSON.stringify(draft));
export function getChatDraft(itemID: number, sessionId: string): ChatDraft {
  return copy(
    drafts.get(key(itemID, sessionId)) ?? {
      revision: 0,
      text: "",
      responseLength: "default",
    },
  );
}
export function updateChatDraft(
  itemID: number,
  sessionId: string,
  patch: Partial<Omit<ChatDraft, "revision">>,
): ChatDraft {
  const current = getChatDraft(itemID, sessionId);
  const next = { ...current, ...patch, revision: current.revision + 1 };
  if (
    ["text", "context", "responseLength"].some(
      (field) =>
        Object.prototype.hasOwnProperty.call(patch, field) &&
        JSON.stringify(patch[field as keyof typeof patch]) !==
          JSON.stringify(current[field as keyof ChatDraft]),
    )
  )
    delete next.submission;
  drafts.set(key(itemID, sessionId), copy(next));
  return copy(next);
}
/** Consume only the admitted revision. Typing a next question cannot be erased. */
export function consumeChatDraft(
  itemID: number,
  sessionId: string,
  revision: number,
): boolean {
  const current = getChatDraft(itemID, sessionId);
  if (current.revision !== revision) return false;
  drafts.set(key(itemID, sessionId), {
    ...current,
    text: "",
    context: undefined,
    submission: undefined,
    revision: revision + 1,
  });
  return true;
}
/** A preparation failure restores A only if the user has not started B. */
export function restoreChatDraft(
  itemID: number,
  sessionId: string,
  admitted: ChatDraft,
  submission?: ChatDraftSubmission,
): boolean {
  const current = getChatDraft(itemID, sessionId);
  // The pane records the open PDF and the length select on its own. Those
  // writes are not the reader starting another question, so they do not
  // block the restore; typed text or an attached selection does.
  const paneOwnedContext =
    !current.context ||
    ("origin" in current.context && current.context.origin === "pane-open");
  if (
    current.revision < admitted.revision + 1 ||
    current.text ||
    !paneOwnedContext
  )
    return false;
  const changedSinceConsume = current.revision > admitted.revision + 1;
  drafts.set(key(itemID, sessionId), {
    ...copy(admitted),
    ...(changedSinceConsume ? { responseLength: current.responseLength } : {}),
    ...(submission ? { submission } : {}),
    revision: current.revision + 1,
  });
  return true;
}
export function clearChatDrafts(): void {
  drafts.clear();
}

/** Names the draft source by title. Internal item IDs stay hidden. */
export function formatDraftSourceLabel(params: {
  paperTitle?: string;
  attachmentTitle?: string;
}): string {
  const paper = params.paperTitle?.trim() || "Current paper";
  const attachment = params.attachmentTitle?.trim();
  return attachment && attachment !== paper
    ? `Paper: ${paper} · ${attachment}`
    : `Paper: ${paper}`;
}

export function formatDraftAnnotationNotice(attachmentTitle?: string): string {
  const title = attachmentTitle?.trim();
  const source = title ? `“${title}”` : "the PDF";
  return `Annotation text, comments and location will be read from ${source} at send time. Missing annotations are excluded with an explanation.`;
}
