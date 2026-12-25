import { config } from "../../package.json";
import { getString } from "../utils/locale";
import {
  buildReaderActionQuestion,
  type ReaderActionName,
} from "./readerActionPrompt";
import { getModeForItem } from "./ai/modeStore";
import { clearReaderActionDraft, setReaderActionDraft } from "./readerPane";
import { sessionStore } from "./session/sessionStore";
import { getItemBridge } from "./ui/itemBridgeRegistry";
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
  reader?: { tabID?: string; itemID?: number; _item?: ReaderAttachment };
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
  reader?: { tabID?: string; itemID?: number; _item?: ReaderAttachment };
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
  tabID?: string,
) {
  addon.data.pendingReaderActions?.set(itemID, {
    tabID,
    sessionId: ensureReaderActionSession(itemID),
    question,
    autoSubmit,
    updatedAt: new Date().toISOString(),
  });
  void getItemBridge(addon.data.applyReaderActionToPane, itemID, tabID)?.();
}

function triggerAction(params: {
  tabID?: string;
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
    getItemBridge(
      addon.data.showReaderPaneNotice,
      params.itemID,
      params.tabID,
    )?.(blockReason);
    return;
  }

  if (params.action === "find-prior-work" && params.text) {
    addon.data.pendingDiscoveryConcerns?.set(params.itemID, {
      tabID: params.tabID,
      sessionId: ensureReaderActionSession(params.itemID),
      text: params.text,
      origin: "selection",
      updatedAt: new Date().toISOString(),
    });
    void getItemBridge(
      addon.data.applyReaderActionToPane,
      params.itemID,
      params.tabID,
    )?.();
    return;
  }

  const prepared = buildReaderActionQuestion(params.action, params.text);
  saveDraft({ ...params, itemID: params.itemID }, !prepared.autoSubmit);
  queueReaderAction(
    params.itemID,
    prepared.question,
    prepared.autoSubmit,
    params.tabID,
  );
}

function buildSelectionActionButton(params: {
  doc: Document;
  reader?: TextSelectionPopupEvent["reader"];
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
      tabID: params.reader?.tabID,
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
    label: () => getString("reader-action-annotation-ask"),
    action: "annotation-ask",
  },
  {
    label: () => getString("reader-action-annotation-summarize"),
    action: "annotation-summarize",
  },
  {
    label: () => getString("reader-action-annotation-explain"),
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
      reader: event.reader,
      label: getString(`reader-action-${action}`),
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
      moreLabel: getString("reader-action-more"),
    }),
  );
};

const createAnnotationContextMenu = (event: AnnotationContextMenuEvent) => {
  const figure = resolveFigureTarget(event.reader?._item, event.params.ids);
  if (figure) {
    event.append({
      label: getString("reader-action-explain-figure"),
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
          tabID: event.reader?.tabID,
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

// The reader only dispatches renderToolbar and renderSidebarAnnotationHeader
// when those components mount. Enabling a plugin leaves open PDFs mounted.
function syncOpenReaderActions(enabled: boolean) {
  for (const reader of Zotero.Reader._readers ?? []) {
    try {
      const doc: Document | undefined = reader._iframeWindow?.document;
      if (!doc || doc.defaultView?.closed) continue;
      doc
        .querySelectorAll<HTMLElement>(
          ".pp-figure-tool, .pp-annotation-explain, .pp-selection-actions",
        )
        .forEach((control) => {
          const section = control.parentElement;
          control.remove();
          if (section?.matches(".custom-sections > .section:empty"))
            section.remove();
        });
      doc.getElementById("paperpilot-selection-style")?.remove();
      doc.querySelector(".pp-figure-tool-hint")?.remove();
      if (!enabled || reader._type !== "pdf") continue;

      // Match the wrapper that the reader creates for each event.append().
      const appendTo =
        (slot: Element) =>
        (...nodes: Array<Node | string>) => {
          const section = doc.createElement("div");
          section.className = "section";
          section.append(...nodes);
          slot.append(section);
        };
      const toolbar = doc.querySelector(".toolbar .custom-sections");
      if (toolbar) renderToolbar({ doc, reader, append: appendTo(toolbar) });
      const headers = doc.querySelectorAll<HTMLElement>(
        "[data-sidebar-annotation-id] .custom-sections",
      );
      if (!headers.length) continue;
      const images = new Set(
        (reader._item?.getAnnotations?.() ?? [])
          .filter((item: Zotero.Item) => item.annotationType === "image")
          .map((item: Zotero.Item) => item.key),
      );
      headers.forEach((header) => {
        const id = header.closest<HTMLElement>("[data-sidebar-annotation-id]")
          ?.dataset.sidebarAnnotationId;
        if (id && images.has(id))
          renderSidebarAnnotationHeader({
            doc,
            reader,
            params: { annotation: { id, type: "image" } },
            append: appendTo(header),
          });
      });
    } catch (error) {
      // A closing reader must not prevent setup in other windows.
      Zotero.logError?.(error);
    }
  }
}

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
  syncOpenReaderActions(true);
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
  syncOpenReaderActions(false);
}
