import type { ReaderActionName } from "../readerActionPrompt";

const PRIMARY = ["explain", "translate", "ask-ai"] as const;
const SECONDARY = [
  "summarize",
  "trace-concept",
  "show-evidence",
  "find-prior-work",
] as const;

export function buildSelectionPopup(params: {
  doc: Document;
  dictionary?: HTMLButtonElement;
  makeAction?: (action: ReaderActionName) => HTMLButtonElement;
  moreLabel: string;
}) {
  const { doc, dictionary, makeAction, moreLabel } = params;
  const root = doc.createElement("div");
  root.className = "pp-selection-actions";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Paper Pilot");
  // Zotero's reader tabs between groups and arrows between their buttons.
  root.setAttribute("data-tabstop", "1");
  if (dictionary) {
    dictionary.tabIndex = -1;
    root.append(dictionary);
  }
  if (!makeAction) return root;

  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "pp-selection-action";
  toggle.textContent = "⋯";
  toggle.title = moreLabel;
  toggle.setAttribute("aria-label", moreLabel);
  const panel = doc.createElement("div");
  panel.className = "pp-selection-more";
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", moreLabel);
  const primary = PRIMARY.map(makeAction);
  const secondary = SECONDARY.map(makeAction);
  const firstAvailable = secondary.find((button) => !button.disabled);
  if (!firstAvailable) {
    toggle.disabled = true;
    toggle.title = secondary[0].title || moreLabel;
    if (!dictionary && primary.every((button) => button.disabled))
      root.removeAttribute("data-tabstop");
  }
  for (const button of [...primary, toggle, ...secondary]) button.tabIndex = -1;
  panel.append(...secondary);
  root.append(...primary, toggle, panel);

  function setOpen(open: boolean) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }
  setOpen(false);
  toggle.addEventListener("click", () => {
    setOpen(panel.hidden);
    if (panel.hidden) toggle.focus();
    else firstAvailable?.focus();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || panel.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    toggle.focus();
    // Zotero's capture listener queues a return to the PDF on Escape.
    // Restore this disclosure only if the reader took focus back.
    doc.defaultView?.setTimeout(() => {
      if (
        toggle.isConnected &&
        panel.hidden &&
        doc.activeElement?.localName === "iframe"
      )
        toggle.focus();
    }, 0);
  });
  // Firefox on macOS can blur the focused row on mousedown without
  // focusing the clicked button. Keep it mounted until click dispatches.
  root.addEventListener("mousedown", (event) => {
    if (!panel.hidden && event.button === 0) event.preventDefault();
  });
  root.addEventListener("focusout", (event) => {
    if (!root.contains(event.relatedTarget as Node | null)) setOpen(false);
  });
  root.addEventListener("click", (event) => {
    if (event.target === toggle || panel.hidden) return;
    if (panel.contains(doc.activeElement)) toggle.focus();
    setOpen(false);
  });
  return root;
}

// The PDF reader owns a separate document; pane styles do not reach its popup.
export function ensureSelectionPopupStyles(doc: Document): void {
  if (doc.getElementById("paperpilot-selection-style")) return;
  const style = doc.createElement("style");
  style.id = "paperpilot-selection-style";
  style.textContent = `
    .pp-selection-actions {
      position: relative;
      display: grid;
      grid-template-columns: auto auto auto 24px;
      gap: 3px;
    }
    .pp-selection-actions button.pp-selection-action {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      min-height: 26px;
      min-width: 24px;
      margin: 0;
      padding: 4px 0;
      border: 1px solid var(--fill-tertiary, GrayText);
      border-radius: 6px;
      background: var(--material-button, ButtonFace);
      color: var(--fill-primary, ButtonText);
      font: inherit;
      font-size: 11px;
      font-weight: 400;
      text-align: center;
      line-height: 1.3;
      cursor: pointer;
    }
    .pp-selection-actions > button[aria-haspopup="dialog"] {
      grid-column: 1 / -1;
    }
    .pp-selection-actions > button[aria-expanded] {
      font-size: 14px;
      line-height: 1;
    }
    /* The reader positions its popup once. Grow inward, over the native
       controls, so more actions stay within the view near its lower edge. */
    .pp-selection-more:not([hidden]) {
      position: absolute;
      z-index: 1;
      bottom: calc(100% + 4px);
      inset-inline: -4px;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px;
      padding: 4px;
      background: var(--material-toolbar, Canvas);
      border: 1px solid var(--fill-tertiary, GrayText);
      border-radius: 8px;
      box-shadow: 0 2px 8px rgb(0 0 0 / 16%);
    }
    .pp-selection-actions button.pp-selection-action:hover:not(:disabled),
    .pp-selection-actions button.pp-selection-action[aria-expanded="true"] {
      border-color: Highlight;
      box-shadow: inset 0 0 0 1px Highlight;
    }
    .pp-selection-actions button.pp-selection-action:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .pp-selection-actions button.pp-selection-action:focus-visible {
      outline: 2px solid Highlight;
      outline-offset: 2px;
    }
    .pp-selection-actions button.pp-selection-action:active:not(:disabled) {
      background: Highlight;
      color: HighlightText;
    }
    button.pp-annotation-explain {
      appearance: none;
      flex: none;
      margin: 0 4px;
      padding: 0 6px;
      border: 1px solid GrayText;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 11px;
      line-height: 16px;
      white-space: nowrap;
      cursor: pointer;
    }
    button.pp-annotation-explain:hover {
      border-color: Highlight;
      box-shadow: inset 0 0 0 1px Highlight;
    }
    button.pp-annotation-explain:focus-visible {
      outline: 2px solid Highlight;
      outline-offset: 1px;
    }
    button.pp-annotation-explain:active {
      background: Highlight;
      color: HighlightText;
    }
  `;
  (doc.head || doc.documentElement).appendChild(style);
}
