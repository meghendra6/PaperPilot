import {
  activeReaderViewStats,
  buildRequestSelection,
} from "../context/requestContext";
import {
  getChatDraft,
  updateChatDraft,
  type ChatDraftContext,
} from "./chatDraft";
import { tr } from "./readerLocale";

export function liveReaderContext(
  reader: any,
  itemID: number,
  parentID?: number,
): ChatDraftContext | undefined {
  const attachmentID = Number(reader?._item?.id ?? reader?.itemID);
  if (!attachmentID || (attachmentID !== itemID && parentID !== itemID)) return;
  const selection =
    reader._internalReader?._lastView?._selectionPopup?.annotation;
  const stats = activeReaderViewStats(reader);
  const text = typeof selection?.text === "string" ? selection.text.trim() : "";
  const pageIndex =
    (text ? selection?.position?.pageIndex : undefined) ?? stats?.pageIndex;
  const pageLabel =
    (text ? selection?.pageLabel : undefined) ??
    (pageIndex === stats?.pageIndex ? stats?.pageLabel : undefined);
  return { attachmentID, text, pageIndex, pageLabel };
}

export function activeScope(
  recorded?: ChatDraftContext,
  live?: ChatDraftContext,
): ChatDraftContext {
  if (recorded && recorded.origin !== "pane-open") return recorded;
  return live ?? { attachmentID: recorded?.attachmentID, text: "" };
}

/** Scrolling alone does not change an unselected, whole-paper request. */
export function readingSelectionChanged(
  before: ChatDraftContext,
  after: ChatDraftContext,
) {
  if (
    before.attachmentID !== after.attachmentID ||
    (before.text ?? "") !== (after.text ?? "")
  )
    return true;
  const prev = before.annotationIDs ?? [];
  const next = after.annotationIDs ?? [];
  if (prev.length !== next.length || prev.some((id, i) => id !== next[i]))
    return true;
  return (
    Boolean(before.text || prev.length) &&
    (before.pageIndex !== after.pageIndex ||
      before.pageLabel !== after.pageLabel)
  );
}

export function scopePage(context: ChatDraftContext) {
  const value =
    context.pageLabel ||
    (context.pageIndex != null ? String(context.pageIndex + 1) : "");
  return value ? tr("p. " + value, value + "쪽") : "";
}

/** The preview is also the source of the send snapshot. A live sample never writes a draft. */
export function installReadingScope(params: {
  card: HTMLElement;
  page: HTMLElement;
  itemID: number;
  session: () => string;
  clearAction: () => void;
  isCurrent: () => boolean;
}) {
  const { card, page, itemID } = params;
  const doc = card.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw new Error("Reader window is unavailable.");
  let fallback: any;
  let disposed = false;
  let rendered = "";
  let displayed: ChatDraftContext = { text: "" };
  const live = () => {
    try {
      const tabID = (win as any).Zotero_Tabs?.selectedID;
      const reader =
        tabID && Zotero.Reader.getByTabID
          ? Zotero.Reader.getByTabID(tabID)
          : fallback;
      const id = Number(reader?._item?.id ?? reader?.itemID);
      if (!id) return;
      return liveReaderContext(
        reader,
        itemID,
        Number(Zotero.Items.get(id)?.parentItemID),
      );
    } catch {
      return;
    }
  };
  const choose = (context?: ChatDraftContext) => {
    updateChatDraft(itemID, params.session(), {
      context,
      submission: undefined,
    });
    params.clearAction();
    render();
  };
  function render() {
    if (disposed || !params.isCurrent()) return;
    const now = live();
    const draft = getChatDraft(itemID, params.session());
    const retry = draft.submission?.request.requestContext;
    const saved = retry
      ? {
          attachmentID: retry.attachmentID,
          text: buildRequestSelection(retry).selectedText,
          pageIndex: retry.pageIndex,
          pageLabel: retry.pageLabel,
          annotationIDs: retry.annotations.map((a) => a.key),
        }
      : draft.context;
    const fixed = saved && saved.origin !== "pane-open";
    const currentPage = now ? scopePage(now) : "";
    if (page.textContent !== currentPage) page.textContent = currentPage;
    const next = activeScope(saved, now);
    const key = JSON.stringify([fixed, next, now?.attachmentID]);
    if (key === rendered) return;
    rendered = key;
    displayed = next;

    const count = next.annotationIDs?.length;
    const hasQuote = Boolean(count || next.text);
    const label = count
      ? tr(count + " annotations", "주석 " + count + "개")
      : hasQuote
        ? fixed
          ? tr("Pinned passage", "고정 구절")
          : tr("Selection", "현재 선택")
        : fixed
          ? tr("Whole PDF", "논문 전체")
          : tr("PDF · Follow selection", "논문 전체 · 선택 자동 반영");
    const ownPage = scopePage(next);
    const summaryText = [
      label,
      hasQuote && ownPage,
      next.text?.replace(/\s+/g, " "),
    ]
      .filter(Boolean)
      .join(" · ");
    const details = doc.createElement("details");
    const summary = doc.createElement("summary");
    summary.className = "pp-chat-source";
    summary.textContent = summaryText;
    summary.title = summaryText;
    details.append(summary);
    const preview = doc.createElement("div");
    preview.className = "pp-scope-preview";
    const title = next.attachmentID
      ? Zotero.Items.get(next.attachmentID)?.getField?.("title")
      : "";
    preview.textContent = [
      title,
      next.text ||
        (count
          ? tr(
              "Annotations are read when sent.",
              "보낼 때 주석 원문과 메모를 불러옵니다.",
            )
          : fixed
            ? tr(
                "Selected passages will be left out of this question.",
                "이번 질문에는 선택한 구절을 첨부하지 않습니다.",
              )
            : tr(
                "Select text in this PDF to attach it to your next question.",
                "PDF에서 선택한 구절을 다음 질문에 첨부합니다.",
              )),
    ]
      .filter(Boolean)
      .join("\n");
    details.append(preview);
    card.dataset.selection = String(hasQuote);
    card.style.display = "flex";
    card.replaceChildren(details);
    function control(label: string, fn: () => void) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "pp-btn pp-btn--ghost";
      button.textContent = label;
      button.addEventListener("click", fn);
      card.append(button);
    }
    if (fixed) control(tr("Follow", "선택 반영"), () => choose());
    else if (hasQuote) control(tr("Pin", "고정"), () => choose(next));
    if (hasQuote)
      control(tr("Whole PDF", "논문 전체"), () =>
        choose({
          attachmentID: now?.attachmentID ?? next.attachmentID,
          text: "",
        }),
      );
  }
  render();
  void ztoolkit.Reader.getReader()
    .then((reader) => {
      fallback = reader;
      render();
    })
    .catch(() => {});
  const timer = win.setInterval(() => {
    if (card.isConnected && !doc.hidden && card.getClientRects().length)
      render();
  }, 400);
  return {
    render,
    live,
    current: () => displayed,
    dispose() {
      disposed = true;
      win.clearInterval(timer);
      fallback = undefined;
    },
  };
}
