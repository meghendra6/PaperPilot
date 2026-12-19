import { tr } from "./ui/readerLocale";
import { config } from "../../package.json";
import { getString } from "../utils/locale";
import {
  buildReaderActionQuestion,
  type ReaderActionName,
} from "./readerActionPrompt";
import { getModeForItem } from "./ai/modeStore";
import { clearReaderActionDraft, setReaderActionDraft } from "./readerPane";
import { sessionStore } from "./session/sessionStore";
import {
  buildSelectionPopup,
  ensureSelectionPopupStyles,
} from "./ui/selectionPopup";
import {
  buildDictionaryButton,
  closeDictionaryPopups,
} from "./ui/dictionaryPopup";
import {
  buildFigureExplainButton,
  closeFigureExplainPopups,
  showFigureExplanation,
} from "./ui/figureExplainPopup";
import {
  buildFigureToolButton,
  disarmAllFigureModes,
  type FigureToolReader,
} from "./ui/figureExplainTool";
import { resolveFigureTarget } from "./figureExplain/workflow";
import { isReaderChatBusy } from "./ai/readerBusy";
import { getDiscoveryAvailability } from "./discovery/capabilities";
import { DISCOVERY_ALREADY_RUNNING_MESSAGE } from "./ui/discoveryEntryState";
import {
  isStandaloneReaderWindow,
  STANDALONE_READER_ACTION_MESSAGE,
} from "./ui/pendingReaderAction";

function isDiscoveryRunning(itemID: number): boolean {
  return Boolean(addon.data.relatedRecommendationStates?.get(itemID)?.running);
}

function isReaderActionBusy(itemID: number): boolean {
  // Discovery holds a workspace reservation. Check its own state as well so a
  // second request cannot reach the pane while that search runs.
  return isReaderChatBusy(itemID) || isDiscoveryRunning(itemID);
}

/** Why a popup action cannot run now, or undefined when it can. */
function getSelectionActionBlockReason(
  itemID: number | undefined,
  action: ReaderActionName,
): string | undefined {
  if (!itemID) return undefined;
  if (action === "find-prior-work") {
    if (isDiscoveryRunning(itemID)) return DISCOVERY_ALREADY_RUNNING_MESSAGE;
    const availability = getDiscoveryAvailability(getModeForItem(itemID));
    if (!availability.available) return availability.reason;
  }
  return isReaderActionBusy(itemID)
    ? "Stop the current response in Paper Pilot first."
    : undefined;
}

export {
  activateReaderCapability,
  type ReaderCapabilityAction,
} from "./readerCapabilityBridge";

declare const Zotero: any;
declare const addon: import("../addon").default;

type DraftSource = "selection-popup" | "annotation-menu";

type TextSelectionPopupEvent = {
  doc: Document;
  reader?: { itemID?: number; _item?: { id?: number; parentItemID?: number } };
  params: {
    annotation?: {
      text?: string;
      pageLabel?: string;
      position?: { pageIndex?: number };
    };
  };
  append: (...nodes: Array<Node | string>) => void;
};

type ReaderAttachment = {
  id?: number;
  parentItemID?: number;
  isPDFAttachment?: () => boolean;
  getAnnotations?: () => unknown[];
};

type AnnotationContextMenuEvent = {
  reader?: { itemID?: number; _item?: ReaderAttachment };
  params: { ids?: string[] };
  append: (params: {
    label: string;
    disabled?: boolean;
    onCommand: () => void;
  }) => void;
};

type ToolbarEvent = {
  doc: Document;
  reader?: FigureToolReader;
  append: (...nodes: Array<Node | string>) => void;
};

type SidebarAnnotationHeaderEvent = {
  doc: Document;
  reader?: { itemID?: number; _item?: ReaderAttachment };
  params: { annotation?: { id?: string; key?: string; type?: string } };
  append: (...nodes: Array<Node | string>) => void;
};

function ensureReaderActionSession(itemID: number) {
  const item = Zotero.Items?.get?.(itemID);
  const title = String(item?.getField?.("title") || "");
  return sessionStore.getOrCreate(itemID, getModeForItem(itemID), title)
    .sessionId;
}

function saveDraft(
  params: {
    itemID: number;
    source: DraftSource;
    action: string;
    text?: string;
    annotationIDs?: string[];
    attachmentID?: number;
    pageIndex?: number;
    pageLabel?: string;
  },
  attachToComposer = true,
) {
  setReaderActionDraft(
    {
      ...params,
      sessionId: ensureReaderActionSession(params.itemID),
      updatedAt: new Date().toISOString(),
    },
    { attachToComposer },
  );
}

/** The reader's attachment type; undefined counts as PDF for older APIs. */
function readerType(reader: unknown) {
  return (reader as { _type?: string } | undefined)?._type ?? "pdf";
}

function eventItemID(event: {
  reader?: { itemID?: number; _item?: { id?: number; parentItemID?: number } };
}) {
  return (
    event.reader?._item?.parentItemID ||
    event.reader?._item?.id ||
    event.reader?.itemID
  );
}

function queueReaderAction(
  itemID: number,
  question: string,
  autoSubmit: boolean,
) {
  addon.data.pendingReaderActions?.set(itemID, {
    sessionId: ensureReaderActionSession(itemID),
    question,
    autoSubmit,
    updatedAt: new Date().toISOString(),
  });
  void addon.data.applyReaderActionToPane?.get(itemID)?.();
}

function triggerAction(params: {
  source: DraftSource;
  action: ReaderActionName;
  text?: string;
  annotationIDs?: string[];
  attachmentID?: number;
  pageIndex?: number;
  pageLabel?: string;
  itemID?: number;
}) {
  if (!params.itemID || (!params.text && !params.annotationIDs?.length)) {
    if (params.itemID) clearReaderActionDraft(params.itemID);
    return;
  }

  const blockReason = getSelectionActionBlockReason(
    params.itemID,
    params.action,
  );
  if (blockReason) {
    // A blocked action used to do nothing. Say why in the paper's pane,
    // where its answer would have appeared.
    addon.data.showReaderPaneNotice?.get(params.itemID)?.(blockReason);
    return;
  }

  if (params.action === "find-prior-work" && params.text) {
    addon.data.pendingDiscoveryConcerns?.set(params.itemID, {
      sessionId: ensureReaderActionSession(params.itemID),
      text: params.text,
      origin: "selection",
      updatedAt: new Date().toISOString(),
    });
    void addon.data.applyReaderActionToPane?.get(params.itemID)?.();
    return;
  }

  const prepared = buildReaderActionQuestion(params.action, params.text);
  saveDraft({ ...params, itemID: params.itemID }, !prepared.autoSubmit);
  queueReaderAction(params.itemID, prepared.question, prepared.autoSubmit);
}

function buildSelectionActionButton(params: {
  doc: Document;
  label: string;
  action: ReaderActionName;
  text?: string;
  attachmentID?: number;
  pageIndex?: number;
  pageLabel?: string;
  itemID?: number;
  standaloneWindow?: boolean;
}) {
  const button = params.doc.createElement("button");
  button.type = "button";
  button.textContent = params.label;
  button.className = "pp-btn pp-btn--secondary pp-selection-action";
  // A standalone reader window has no item pane to show the answer in.
  const blockReason = params.standaloneWindow
    ? STANDALONE_READER_ACTION_MESSAGE
    : getSelectionActionBlockReason(params.itemID, params.action);
  button.disabled = Boolean(blockReason);
  if (blockReason) button.title = blockReason;
  button.addEventListener("click", () => {
    triggerAction({
      source: "selection-popup",
      action: params.action,
      text: params.text,
      itemID: params.itemID,
      attachmentID: params.attachmentID,
      pageIndex: params.pageIndex,
      pageLabel: params.pageLabel,
    });
  });
  return button;
}

const ANNOTATION_ACTIONS = [
  {
    label: () => tr(getString("reader-action-annotation-ask"), "질문하기"),
    action: "annotation-ask",
  },
  {
    label: () =>
      tr(getString("reader-action-annotation-summarize"), "주석 요약"),
    action: "annotation-summarize",
  },
  {
    label: () => tr(getString("reader-action-annotation-explain"), "주석 해설"),
    action: "annotation-explain",
  },
] as const;

const renderTextSelectionPopup = (event: TextSelectionPopupEvent) => {
  // Paper Pilot reads PDF attachments only; EPUB and snapshot readers get
  // the dictionary alone.
  const { annotation } = event.params;
  const pdfReader = readerType(event.reader) === "pdf";
  const dictionary = buildDictionaryButton(event.doc, annotation?.text);
  if (!pdfReader && !dictionary) return;
  ensureSelectionPopupStyles(event.doc);
  const standaloneWindow = isStandaloneReaderWindow(event.reader);
  const makeAction = (action: ReaderActionName) =>
    buildSelectionActionButton({
      doc: event.doc,
      label: tr(
        getString(`reader-action-${action}`),
        koreanActionLabels[action] ?? getString(`reader-action-${action}`),
      ),
      action,
      standaloneWindow,
      text: annotation?.text,
      itemID: eventItemID(event),
      attachmentID: event.reader?._item?.id ?? event.reader?.itemID,
      pageIndex: annotation?.position?.pageIndex,
      pageLabel: annotation?.pageLabel,
    });
  event.append(
    buildSelectionPopup({
      doc: event.doc,
      dictionary,
      makeAction: pdfReader ? makeAction : undefined,
      moreLabel: tr(getString("reader-action-more"), "더보기"),
    }),
  );
};

const createAnnotationContextMenu = (event: AnnotationContextMenuEvent) => {
  const figure = resolveFigureTarget(event.reader?._item, event.params.ids);
  if (figure) {
    event.append({
      label: tr(getString("reader-action-explain-figure"), "영역 해설"),
      onCommand: () => showFigureExplanation(figure),
    });
  }
  const standaloneWindow = isStandaloneReaderWindow(event.reader);
  if (readerType(event.reader) !== "pdf") return;
  for (const item of ANNOTATION_ACTIONS) {
    event.append({
      label: item.label(),
      disabled: standaloneWindow,
      onCommand: () => {
        if (standaloneWindow) return;
        triggerAction({
          source: "annotation-menu",
          action: item.action,
          annotationIDs: event.params.ids,
          itemID: eventItemID(event),
          attachmentID: event.reader?._item?.id ?? event.reader?.itemID,
        });
      },
    });
  }
};

// Area annotations get a compact Explain button on their sidebar card.
const renderSidebarAnnotationHeader = (event: SidebarAnnotationHeaderEvent) => {
  const annotation = event.params.annotation;
  const annotationKey = String(annotation?.id || annotation?.key || "");
  const attachmentID = Number(event.reader?._item?.id ?? event.reader?.itemID);
  if (annotation?.type !== "image" || !annotationKey || !attachmentID) return;
  ensureSelectionPopupStyles(event.doc);
  event.append(
    buildFigureExplainButton(event.doc, { attachmentID, annotationKey }),
  );
};

// PDF readers get an "Explain figure" tool: one area selection opens the window.
const renderToolbar = (event: ToolbarEvent) => {
  if (!event.reader || event.reader._type !== "pdf") return;
  event.append(
    buildFigureToolButton(event.doc, event.reader, showFigureExplanation),
  );
};

export function registerReaderActionPlaceholders() {
  Zotero.Reader.registerEventListener(
    "renderTextSelectionPopup",
    renderTextSelectionPopup,
    config.addonID,
  );
  Zotero.Reader.registerEventListener(
    "createAnnotationContextMenu",
    createAnnotationContextMenu,
    config.addonID,
  );
  Zotero.Reader.registerEventListener(
    "renderSidebarAnnotationHeader",
    renderSidebarAnnotationHeader,
    config.addonID,
  );
  Zotero.Reader.registerEventListener(
    "renderToolbar",
    renderToolbar,
    config.addonID,
  );
}

export function unregisterReaderActionPlaceholders() {
  closeDictionaryPopups();
  disarmAllFigureModes();
  closeFigureExplainPopups();
  Zotero.Reader.unregisterEventListener(
    "renderTextSelectionPopup",
    renderTextSelectionPopup,
  );
  Zotero.Reader.unregisterEventListener(
    "createAnnotationContextMenu",
    createAnnotationContextMenu,
  );
  Zotero.Reader.unregisterEventListener(
    "renderSidebarAnnotationHeader",
    renderSidebarAnnotationHeader,
  );
  Zotero.Reader.unregisterEventListener("renderToolbar", renderToolbar);
}

const koreanActionLabels: Partial<Record<ReaderActionName, string>> = {
  "ask-ai": "질문하기",
  explain: "해설",
  summarize: "요약",
  critique: "비평",
  translate: "번역",
  draw: "그림으로 보기",
  "trace-concept": "개념 추적",
  "show-evidence": "근거 확인",
  "find-prior-work": "선행 연구 찾기",
};
