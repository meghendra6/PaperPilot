import { readerLabel, tr } from "../ui/readerLocale";
import { buildRequestSelection } from "../context/requestContext";
import { hasReadableSelection } from "../ui/reading";
import { sanitizeAssistantText } from "../message/assistantOutput";
import {
  notifyChatTranscriptAppend,
  prepareChatTranscriptAppend,
  isChatFollowingLatest,
  notifyChatTranscriptUpdate,
} from "../ui/chatTranscriptWindow";
import { renderMarkdownFragment } from "./markdownRenderer";
import type { MessageRecord } from "../message/types";
import type { ChatCitation } from "../message/chatTypes";
import {
  chatCitationLabel,
  citationForDisplay,
  openChatCitation,
} from "../message/chatCitations";
import { redactAbsolutePaths } from "../workspace/redaction";

const messageFooters = new WeakMap<HTMLElement, HTMLElement>();
const messageCopyText = new WeakMap<HTMLElement, string>();
const messageRecords = new WeakMap<HTMLElement, MessageRecord>();
const messageMenus = new WeakMap<HTMLElement, HTMLElement>();
const messageActions = new WeakMap<HTMLElement, ChatMessageActions>();
const citationNotices = new WeakMap<HTMLElement, HTMLElement>();

export interface ChatMessageActions {
  onReviewLater?: (message: MessageRecord) => void;
  onGlossary?: (message: MessageRecord) => void;
  onSource?: (message: MessageRecord) => Promise<void>;
  onEdit?: (message: MessageRecord) => unknown | Promise<unknown>;
  onFork?: (message: MessageRecord) => unknown | Promise<unknown>;
  onSaveNote?: (
    message: MessageRecord,
    bubble: HTMLElement,
  ) => unknown | Promise<unknown>;
  onSendToProject?: (message: MessageRecord) => unknown | Promise<unknown>;
  onPin?: (message: MessageRecord) => unknown | Promise<unknown>;
  /** Whether the message is pinned, so the menu and bubble show the state. */
  isPinned?: (message: MessageRecord) => boolean;
  onCitation?: (
    citation: ChatCitation,
    message: MessageRecord,
  ) => unknown | Promise<unknown>;
}

export interface ChatMessageOptions {
  message?: MessageRecord;
  actions?: ChatMessageActions;
  onCitation?: ChatMessageActions["onCitation"];
  sourceCheck?: Promise<void>;
  renderFollowUps?: (target: HTMLElement) => void;
}

function resolveDocument(node: { ownerDocument?: Document | null }): Document {
  const doc = node.ownerDocument || globalThis.document;
  if (!doc) {
    throw new Error("No document is available to render chat messages.");
  }
  return doc;
}

interface ClipboardHelperComponents {
  classes: Record<
    string,
    {
      getService(interfaceType: unknown): {
        copyString(text: string): void;
      };
    }
  >;
  interfaces: {
    nsIClipboardHelper: unknown;
  };
}

function resolveClipboardComponents(doc: Document) {
  const ownerComponents = (
    doc.defaultView as
      | (Window & { Components?: ClipboardHelperComponents })
      | null
  )?.Components;
  return (
    ownerComponents ||
    (
      globalThis as typeof globalThis & {
        Components?: ClipboardHelperComponents;
      }
    ).Components
  );
}

export async function copyTextToClipboard(text: string, doc: Document) {
  const components = resolveClipboardComponents(doc);
  const clipboardFactory =
    components?.classes["@mozilla.org/widget/clipboardhelper;1"];
  if (clipboardFactory && components?.interfaces.nsIClipboardHelper) {
    clipboardFactory
      .getService(components.interfaces.nsIClipboardHelper)
      .copyString(text);
    return;
  }

  const clipboard = (doc.defaultView?.navigator || globalThis.navigator)
    ?.clipboard;
  if (clipboard?.writeText) {
    await clipboard.writeText(text);
    return;
  }

  const mount = doc.body || doc.documentElement;
  if (!mount) throw new Error("Clipboard access is unavailable.");
  const ta = doc.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  mount.appendChild(ta);
  let copied = false;
  try {
    ta.select();
    copied = doc.execCommand("copy");
  } finally {
    ta.remove();
  }
  if (!copied) throw new Error("Clipboard copy was rejected.");
}

export interface CitationChipState {
  /** The passage cannot be opened. The chip stays focusable and explains. */
  unavailable: boolean;
  /** Accessible name. */
  label: string;
  /** Tooltip text, which is also the accessible description. */
  description: string;
}

const UNAVAILABLE_CITATION_REASONS: Record<
  Exclude<ChatCitation["status"], "verified">,
  string
> = {
  unverified:
    "The quote was not matched in the current PDF, so it cannot be opened.",
  "not-found":
    "The quote was not matched in the current PDF, so it cannot be opened.",
  stale: "The PDF changed after this answer, so the passage cannot be opened.",
  "source-unavailable":
    "The PDF could not be read, so the passage cannot be opened.",
};

export function describeCitationChip(
  id: string,
  citation: ChatCitation | undefined,
  options: { checking?: boolean; failure?: string } = {},
): CitationChipState {
  if (options.checking)
    return {
      unavailable: true,
      label: `Citation ${id}: Checking source`,
      description: "Checking the original PDF source…",
    };
  if (!citation)
    return {
      unavailable: true,
      label: `Citation ${id}: Location unverified`,
      description:
        "Location unverified: no source passage was recorded, so it cannot be opened.",
    };
  citation = citationForDisplay(citation);
  const quote = citation.quote ? ` Quote: ${citation.quote}` : "";
  if (options.failure)
    return {
      unavailable: true,
      label: `Citation ${id}: Location unverified`,
      description: `Location unverified: ${options.failure}${quote}`,
    };
  const status = chatCitationLabel(citation);
  if (citation.status === "verified")
    return {
      unavailable: false,
      label: `Citation ${id}: Open the matched PDF passage`,
      description: `${status} · PDF page ${Number(citation.pageIndex) + 1}: ${citation.quote}`,
    };
  return {
    unavailable: true,
    label: `Citation ${id}: ${status}`,
    description: `${status}: ${UNAVAILABLE_CITATION_REASONS[citation.status]}${quote}`,
  };
}

function applyCitationChipState(button: HTMLElement, state: CitationChipState) {
  button.classList.toggle("pp-citation--unavailable", state.unavailable);
  if (state.unavailable) button.setAttribute("aria-disabled", "true");
  else button.removeAttribute("aria-disabled");
  button.title = state.description;
  button.setAttribute("aria-label", state.label);
}

/**
 * Inline citation chip. The `[id]` text never changes mid-sentence. An
 * unavailable chip keeps keyboard focus and explains instead of opening.
 */
export function createCitationChip(params: {
  doc: Document;
  id: string;
  citation?: ChatCitation;
  open(citation: ChatCitation): unknown;
  explain(text: string): void;
}): HTMLButtonElement {
  const button = params.doc.createElement("button");
  button.type = "button";
  button.className = "pp-btn pp-citation";
  button.setAttribute("data-pp-citation-id", params.id);
  button.textContent = `[${params.id}]`;
  applyCitationChipState(
    button,
    describeCitationChip(params.id, params.citation),
  );
  button.addEventListener("click", async () => {
    const citation = params.citation;
    if (!citation || button.getAttribute("aria-disabled") === "true") {
      params.explain(button.title);
      return;
    }
    try {
      await params.open(citation);
    } catch (error) {
      const failure = redactAbsolutePaths(
        error instanceof Error
          ? error.message
          : "The PDF source could not be opened.",
      );
      applyCitationChipState(
        button,
        describeCitationChip(params.id, citation, { failure }),
      );
      params.explain(button.title);
    }
  });
  return button;
}

/** Shows why a citation cannot open in a status line below the answer. */
function showCitationNotice(messageDiv: HTMLElement, text: string) {
  let notice = citationNotices.get(messageDiv);
  if (!notice) {
    notice = messageDiv.ownerDocument.createElement("div");
    notice.className = "pp-citation-notice";
    notice.setAttribute("role", "status");
    citationNotices.set(messageDiv, notice);
  }
  const footer = messageFooters.get(messageDiv);
  if (footer && notice.parentElement !== footer) footer.prepend(notice);
  else if (!footer && notice.parentElement !== messageDiv)
    messageDiv.appendChild(notice);
  notice.textContent = text;
}

function decorateCitations(messageDiv: HTMLElement) {
  const message = messageRecords.get(messageDiv);
  const doc = messageDiv.ownerDocument;
  if (!message || !doc.createTreeWalker) return;
  const citations = new Map(
    (message.citations ?? []).map((citation) => [citation.id, citation]),
  );
  const walker = doc.createTreeWalker(messageDiv, 4);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    if (
      !node.nodeValue?.includes("[[cite:") ||
      node.parentElement?.closest(
        "pre,code,math,a,.pp-message-footer,.pp-drawing",
      )
    )
      continue;
    const parts = node.nodeValue.split(/(\[\[cite:[A-Za-z0-9_-]{1,64}\]\])/g);
    const fragment = doc.createDocumentFragment();
    for (const part of parts) {
      const id = part.match(/^\[\[cite:([A-Za-z0-9_-]{1,64})\]\]$/)?.[1];
      if (!id) {
        fragment.appendChild(doc.createTextNode(part));
        continue;
      }
      fragment.appendChild(
        createCitationChip({
          doc,
          id,
          citation: citations.get(id),
          open: async (citation) => {
            const action = messageActions.get(messageDiv)?.onCitation;
            if (action) await action(citation, message);
            else if (message.requestContext)
              await openChatCitation(citation, message.requestContext);
          },
          explain: (text) => showCitationNotice(messageDiv, text),
        }),
      );
    }
    node.replaceWith(fragment);
  }
}

export function bindMessageActions(
  messageDiv: HTMLElement,
  message: MessageRecord,
  actions: ChatMessageActions = {},
) {
  messageRecords.set(messageDiv, message);
  messageActions.set(messageDiv, actions);
  messageDiv.setAttribute?.("data-message-id", message.id);
  messageDiv.parentElement?.setAttribute?.("data-message-id", message.id);
  let footer = messageFooters.get(messageDiv);
  if (!footer) {
    footer = messageDiv.ownerDocument.createElement("div");
    footer.className = "pp-message-footer";
    messageFooters.set(messageDiv, footer);
    messageDiv.appendChild(footer);
  }
  messageMenus.get(messageDiv)?.remove();
  const menu = messageDiv.ownerDocument.createElement("details");
  menu.className = "pp-message-actions";
  const summary = messageDiv.ownerDocument.createElement("summary");
  summary.textContent = readerLabel("More");
  menu.appendChild(summary);
  const actionStatus = messageDiv.ownerDocument.createElement("div");
  actionStatus.className = "pp-message-action-status";
  actionStatus.setAttribute("role", "status");
  const pinned = Boolean(actions.onPin && actions.isPinned?.(message));
  renderPinnedMarker(footer, pinned);
  const context = message.request?.requestContext ?? message.requestContext;
  const canStudy =
    hasReadableSelection(context) &&
    (message.role === "user" || message.status === "done");
  messageDiv
    .querySelectorAll?.(".pp-original-page")
    .forEach((el) => el.remove());
  if (canStudy && actions.onSource) {
    const { pageIndex, pageLabel, selectedText, firstOfMany } =
      buildRequestSelection(context).sourceTarget;
    const bars =
      message.role === "user"
        ? [footer]
        : (Array.from(
            messageDiv.querySelectorAll?.(
              "figure.pp-drawing > .pp-drawing-bar",
            ) ?? [],
          ) as HTMLElement[]);
    if (pageIndex !== undefined || selectedText)
      for (const bar of bars) {
        const source = messageDiv.ownerDocument.createElement("button");
        source.type = "button";
        source.className = "pp-btn pp-btn--ghost pp-original-page";
        const page =
          pageLabel || (pageIndex !== undefined ? String(pageIndex + 1) : "");
        const label = page ? tr("p. " + page, page + "쪽") : "";
        source.textContent =
          (firstOfMany
            ? [tr("First source", "첫 원문"), label].filter(Boolean).join(" · ")
            : label || tr("Source", "원문")) + " ↗";
        source.title =
          selectedText || tr("Open original PDF page", "원문 페이지 열기");
        source.addEventListener("click", async () => {
          source.disabled = true;
          try {
            await actions.onSource?.(message);
          } catch (error) {
            showCitationNotice(
              messageDiv,
              error instanceof Error
                ? error.message
                : tr("Source unavailable", "원문을 열 수 없습니다."),
            );
          } finally {
            source.disabled = false;
          }
        });
        bar.appendChild(source);
      }
  }
  const entries: Array<[string, keyof ChatMessageActions]> = [
    ["Review later", "onReviewLater"],
    ["Add to glossary", "onGlossary"],
    ["Edit question", "onEdit"],
    ["New conversation from here", "onFork"],
    ["Save to note", "onSaveNote"],
    ["Send comparison question", "onSendToProject"],
    [pinned ? "Unpin" : "Pin for later questions", "onPin"],
  ];
  const finishedAnswer =
    message.role === "assistant" && message.status === "done";
  for (const [label, key] of entries) {
    const action = actions[key];
    if (
      !action ||
      ((key === "onReviewLater" || key === "onGlossary") && !canStudy) ||
      key === "onCitation" ||
      key === "isPinned" ||
      // Branching and notes need a finished answer, not a question or a
      // failed turn.
      ((key === "onFork" || key === "onSaveNote") && !finishedAnswer)
    )
      continue;
    const button = messageDiv.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "pp-btn pp-btn--ghost";
    button.textContent = readerLabel(label);
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      actionStatus.textContent = "";
      try {
        await (
          action as (record: MessageRecord, bubble: HTMLElement) => unknown
        )(message, messageDiv);
        menu.removeAttribute("open");
        if (menu.contains?.(menu.ownerDocument.activeElement)) summary.focus();
      } catch (error) {
        button.title = redactAbsolutePaths(
          error instanceof Error
            ? error.message
            : "The action could not be completed.",
        );
        actionStatus.textContent = button.title;
      } finally {
        button.disabled = false;
      }
    });
    menu.appendChild(button);
  }
  if (menu.childElementCount > 1) {
    menu.appendChild(actionStatus);
    footer.appendChild(menu);
  }
  messageMenus.set(messageDiv, menu);
  decorateCitations(messageDiv);
}

/** A visible, named "Pinned" marker in the message footer. */
function renderPinnedMarker(footer: HTMLElement, pinned: boolean) {
  const existing = footer.querySelector?.(".pp-message-pin");
  if (!pinned) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const marker = footer.ownerDocument.createElement("span");
  marker.className = "pp-message-pin";
  marker.textContent = readerLabel("Pinned");
  marker.title = "Included in later questions of this conversation.";
  footer.prepend(marker);
}

export function setMessageContent(
  messageDiv: HTMLElement,
  text: string,
  sender: "user" | "ai",
  options: { streaming?: boolean } = {},
) {
  if (sender === "user") {
    messageDiv.textContent = text;
    return;
  }

  // The transcript is a polite live log. A streaming answer stays busy so a
  // screen reader does not re-read it from the start on every poll; the
  // final update clears busy and the answer is announced once.
  if (options.streaming) messageDiv.setAttribute?.("aria-busy", "true");
  else messageDiv.removeAttribute?.("aria-busy");
  const sanitized = sanitizeAssistantText(text);
  if (messageCopyText.get(messageDiv) === sanitized) return;
  const container = messageDiv.parentElement?.parentElement;
  const follow =
    container?.id === "chat-messages" && isChatFollowingLatest(container);
  const footer = messageFooters.get(messageDiv);
  messageDiv.replaceChildren(
    renderMarkdownFragment(sanitized, resolveDocument(messageDiv), {
      chatDrawings: true,
    }),
  );
  messageCopyText.set(messageDiv, sanitized);
  if (footer) messageDiv.appendChild(footer);
  decorateCitations(messageDiv);
  if (container?.id === "chat-messages")
    notifyChatTranscriptUpdate(container, Boolean(follow));
}

export function addMessage(
  container: Element | null,
  text: string,
  sender: "user" | "ai",
  options: ChatMessageOptions = {},
) {
  if (!container) return null;

  prepareChatTranscriptAppend(container);
  const doc = resolveDocument(container);
  const messageDiv = doc.createElement("div");
  messageDiv.className = `pp-message pp-message--${sender}`;
  if (options.message) messageRecords.set(messageDiv, options.message);
  if (options.actions || options.onCitation)
    messageActions.set(messageDiv, {
      ...options.actions,
      ...(options.onCitation ? { onCitation: options.onCitation } : {}),
    });

  setMessageContent(messageDiv, text, sender);

  if (sender === "ai") {
    const footer = doc.createElement("div");
    footer.className = "pp-message-footer";
    const copyBtn = doc.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "pp-btn pp-btn--ghost pp-message-copy";
    copyBtn.textContent = readerLabel("Copy");
    let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
    copyBtn.addEventListener("click", async () => {
      if (copyBtn.disabled) return;
      copyBtn.disabled = true;
      if (copyResetTimer !== undefined) {
        clearTimeout(copyResetTimer);
        copyResetTimer = undefined;
      }
      try {
        await copyTextToClipboard(
          messageCopyText.get(messageDiv) || sanitizeAssistantText(text),
          doc,
        );
        copyBtn.textContent = tr("Copied!", "복사됨");
        copyBtn.dataset.state = "copied";
      } catch {
        copyBtn.textContent = tr("Copy failed", "복사 실패");
        copyBtn.dataset.state = "failed";
      }
      copyBtn.disabled = false;
      copyResetTimer = setTimeout(() => {
        copyBtn.textContent = readerLabel("Copy");
        delete copyBtn.dataset.state;
        copyResetTimer = undefined;
      }, 1500);
    });
    messageFooters.set(messageDiv, footer);
    options.renderFollowUps?.(messageDiv);
    footer.appendChild(copyBtn);
    messageDiv.appendChild(footer);
  }

  const wrapperDiv = doc.createElement("div");
  wrapperDiv.className = `pp-message-wrapper pp-message-wrapper--${sender}`;
  wrapperDiv.appendChild(messageDiv);

  container.appendChild(wrapperDiv);
  notifyChatTranscriptAppend(container, wrapperDiv);
  if (container.id !== "chat-messages")
    container.scrollTop = container.scrollHeight;
  if (options.message)
    bindMessageActions(
      messageDiv,
      options.message,
      messageActions.get(messageDiv),
    );
  if (options.sourceCheck && options.message) {
    const buttons = Array.from(
      messageDiv.querySelectorAll("[data-pp-citation-id]"),
    ) as HTMLButtonElement[];
    const describe = (button: HTMLElement, checking = false) => {
      const id = button.getAttribute("data-pp-citation-id") ?? "";
      const citation = options.message?.citations?.find(
        (entry) => entry.id === id,
      );
      applyCitationChipState(
        button,
        describeCitationChip(id, citation, { checking }),
      );
    };
    for (const button of buttons) describe(button, true);
    const update = () => {
      for (const button of buttons) describe(button);
    };
    void options.sourceCheck.then(update, (error) => {
      for (const citation of options.message?.citations ?? []) {
        if (citation.status === "verified")
          citation.status =
            error instanceof Error && error.message.includes("changed")
              ? "stale"
              : "source-unavailable";
      }
      update();
    });
  }
  return messageDiv;
}
