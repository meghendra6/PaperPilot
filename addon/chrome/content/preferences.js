// Zotero loads pane scripts before inserting the fragment. Capture the
// non-bubbling load event it dispatches to each top-level pane element.
document.addEventListener(
  "load",
  function onPaneLoad(event) {
    if (event.target.id !== "zotero-prefpane-__addonRef__") return;
    document.removeEventListener("load", onPaneLoad, true);
    Zotero.__addonInstance__?.hooks.onPrefsEvent("load", { window });
  },
  true,
);
