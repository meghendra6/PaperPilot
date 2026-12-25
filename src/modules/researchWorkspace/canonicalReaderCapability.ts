import type { ResearchWorkspacePaper } from "./paperSource";
import { openReaderFromPane } from "../context/readerContext";
import {
  activateReaderCapability,
  type ReaderCapabilityAction,
} from "../readerCapabilityBridge";

export type CanonicalReaderCapability = ReaderCapabilityAction;

type OpenedReader = { tabID: string } | void;

export interface CanonicalReaderCapabilityDependencies {
  openReader: (attachmentID: number) => OpenedReader | Promise<OpenedReader>;
  activateCapability: (
    itemID: number,
    capability: CanonicalReaderCapability,
    tabID?: string,
  ) => boolean | Promise<boolean>;
}

function defaultDependencies(
  pane?: HTMLElement,
): CanonicalReaderCapabilityDependencies {
  const zotero = (globalThis as typeof globalThis & { Zotero?: any }).Zotero;
  return {
    openReader: async (attachmentID) => {
      if (!zotero?.Reader?.open) {
        throw new Error("Zotero PDF Reader is unavailable.");
      }
      return pane
        ? openReaderFromPane(pane)(attachmentID)
        : zotero.Reader.open(attachmentID, {});
    },
    activateCapability: activateReaderCapability,
  };
}

export async function openCanonicalReaderCapability(params: {
  paper: Pick<ResearchWorkspacePaper, "attachmentID" | "itemID" | "sourceID">;
  capability: CanonicalReaderCapability;
  pane?: HTMLElement;
  dependencies?: CanonicalReaderCapabilityDependencies;
}) {
  if (
    !Number.isInteger(params.paper.attachmentID) ||
    params.paper.attachmentID <= 0
  ) {
    throw new Error("The captured PDF attachment is unavailable.");
  }
  const dependencies = params.dependencies ?? defaultDependencies(params.pane);
  const tabs = (
    params.pane?.ownerDocument.defaultView as _ZoteroTypes.MainWindow | null
  )?.Zotero_Tabs;
  const reader = await dependencies.openReader(params.paper.attachmentID);
  // Restoring an unloaded tab selects it but can return before the reader exists.
  const tabID =
    reader?.tabID ?? tabs?.getTabIDByItemID?.(params.paper.attachmentID);
  const activated =
    tabs && !tabID
      ? false
      : await dependencies.activateCapability(
          params.paper.itemID,
          params.capability,
          tabID,
        );
  return {
    capability: params.capability,
    sourceID: params.paper.sourceID,
    attachmentID: params.paper.attachmentID,
    activated,
  } as const;
}
