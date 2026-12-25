/** A reader pane can render while another tab or window is active. */
export function readerTabID(node: Element): string | undefined {
  const tab = node.closest?.("item-details[data-tab-id]");
  const win = node.ownerDocument?.defaultView as _ZoteroTypes.MainWindow | null;
  return tab?.getAttribute("data-tab-id") || win?.Zotero_Tabs?.selectedID;
}

export function readerForPane(node: Element) {
  const tabID = readerTabID(node);
  return tabID ? Zotero.Reader?.getByTabID?.(tabID) : undefined;
}

/** Never borrow another tab's PDF while the owning tab is loading. */
export function readerPDFAttachment(node: Element, itemID: number) {
  const reader = readerForPane(node);
  const id = reader?.itemID ?? reader?._item?.id;
  const attachment =
    reader?._item ?? (id ? Zotero.Items?.get?.(id) : undefined);
  if (
    attachment?.isPDFAttachment?.() &&
    (attachment.id === itemID || attachment.parentItemID === itemID)
  )
    return attachment;
  return undefined;
}

/** Zotero 11 defaults to a window with a library, even for a reader-only window. */
export function openReaderFromPane(node: Element) {
  return async (id: number, location: _ZoteroTypes.Reader.Location = {}) => {
    const win = node.ownerDocument.defaultView;
    if (win?.closed) throw new Error("The reader window has closed.");
    if (!win || !("Zotero_Tabs" in win))
      return Zotero.Reader.open(id, location);
    // Reader.open chooses the first matching PDF if the window has duplicates.
    const reader = readerForPane(node);
    if (reader?.itemID === id && reader.navigate) {
      if (Object.keys(location).length) await reader.navigate(location);
      return reader;
    }
    const options: _ZoteroTypes.Reader.OpenOptions & { window: Window } = {
      window: win,
    };
    return Zotero.Reader.open(id, location, options);
  };
}

export async function getCurrentReaderContext() {
  const reader = await ztoolkit.Reader.getReader();
  if (!reader) {
    return {};
  }

  const annotation =
    ztoolkit.Reader.getSelectedAnnotationData?.(reader) ??
    reader._state?.selectedAnnotationIDs?.[0];

  const viewStats = reader._state?.primaryViewStats;
  return {
    selectedText: ztoolkit.Reader.getSelectedText?.(reader) ?? "",
    pageLabel:
      annotation && typeof annotation === "object" && "pageLabel" in annotation
        ? String((annotation as { pageLabel?: string }).pageLabel || "")
        : String(viewStats?.pageLabel || ""),
    pageIndex:
      annotation && typeof annotation === "object" && "position" in annotation
        ? (annotation as { position?: { pageIndex?: number } }).position
            ?.pageIndex
        : viewStats?.pageIndex,
  };
}
