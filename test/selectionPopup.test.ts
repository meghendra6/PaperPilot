import { test } from "node:test";
import * as assert from "node:assert/strict";
import { buildSelectionPopup } from "../src/modules/ui/selectionPopup";

// Interaction fixture. Actual positioning and Zotero's reader tab loop need QA.
function popup({ pdf = true, dictionary = false, blocked = false } = {}) {
  class Control extends EventTarget {
    isConnected = true;
    localName = "button";
    children: Control[] = [];
    attrs = new Map<string, string>();
    disabled = false;
    title = "";
    textContent = "";
    hidden = false;
    tabIndex = 0;
    append(...children: Control[]) {
      this.children.push(...children);
    }
    setAttribute(key: string, value: string) {
      this.attrs.set(key, value);
    }
    removeAttribute(key: string) {
      this.attrs.delete(key);
    }
    focus() {
      doc.activeElement = this;
    }
    click() {
      if (!this.disabled) this.dispatchEvent(new Event("click"));
    }
    contains(node: Control): boolean {
      return (
        this === node || this.children.some((child) => child.contains(node))
      );
    }
  }
  const makeButton = (action: string) => {
    const button = new Control();
    button.textContent = action;
    button.disabled =
      action !== "dictionary" && (blocked || action === "summarize");
    if (button.disabled) button.title = "Unavailable";
    return button as unknown as HTMLButtonElement;
  };
  const doc = {
    defaultView: { setTimeout },
    createElement: () => new Control(),
    activeElement: undefined as Control | undefined,
  };
  const root = buildSelectionPopup({
    doc: doc as unknown as Document,
    dictionary: dictionary ? makeButton("dictionary") : undefined,
    makeAction: pdf ? makeButton : undefined,
    moreLabel: "More actions",
  }) as unknown as Control;
  const frame = new Control();
  frame.localName = "iframe";
  return { root, frame, focused: () => doc.activeElement };
}

test("closing More returns focus after a second click or Zotero's deferred Escape handler", async () => {
  const { root, frame, focused } = popup();
  const [explain, , , toggle, panel] = root.children;
  toggle.click();
  toggle.click();
  assert.equal(panel.hidden, true);
  assert.equal(focused(), toggle);
  const escape = async (readerFocus: () => void) => {
    toggle.click();
    const event = new Event("keydown", { cancelable: true });
    Object.defineProperty(event, "key", { value: "Escape" });
    setTimeout(readerFocus, 0);
    root.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  await escape(() => frame.focus());
  assert.equal(focused(), toggle);
  await escape(() => explain.focus());
  assert.equal(focused(), explain);
  await escape(() => {
    toggle.isConnected = false;
    frame.focus();
  });
  assert.equal(focused(), frame);
});

test("selection exposes three primary actions and an accessible disclosure", () => {
  const { root, focused } = popup();
  const [explain, translate, ask, toggle, panel] = root.children;
  assert.deepEqual(
    [explain, translate, ask].map((b) => b.textContent),
    ["explain", "translate", "ask-ai"],
  );
  assert.equal(root.attrs.get("data-tabstop"), "1");
  assert.equal(toggle.attrs.get("aria-label"), "More actions");
  assert.equal(toggle.attrs.get("aria-expanded"), "false");
  assert.equal(panel.hidden, true);
  assert.deepEqual(
    panel.children.map((b) => b.textContent),
    ["summarize", "trace-concept", "show-evidence", "find-prior-work"],
  );
  toggle.click();
  assert.equal(panel.hidden, false);
  assert.equal(toggle.attrs.get("aria-expanded"), "true");
  assert.equal(focused(), panel.children[1], "skip disabled Summarize");
  const mouse = new Event("mousedown", { cancelable: true });
  Object.defineProperty(mouse, "button", { value: 0 });
  root.dispatchEvent(mouse);
  assert.ok(mouse.defaultPrevented);
  assert.equal(panel.hidden, false);
  const escape = new Event("keydown", { cancelable: true });
  Object.defineProperty(escape, "key", { value: "Escape" });
  root.dispatchEvent(escape);
  assert.ok(escape.defaultPrevented);
  assert.equal(focused(), toggle);
  assert.equal(panel.hidden, true);
  toggle.click();
  root.dispatchEvent(new Event("focusout"));
  assert.equal(panel.hidden, true);
});

test("a dictionary remains available independently of PDF chat actions", () => {
  const { root } = popup({ dictionary: true, blocked: true });
  const [dictionary, ...actions] = root.children;
  assert.equal(dictionary.disabled, false);
  const [toggle, panel] = actions.slice(-2);
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.title, "Unavailable");
  toggle.click();
  assert.equal(panel.hidden, true);
  const nonPdf = popup({ dictionary: true, pdf: false });
  assert.deepEqual(
    nonPdf.root.children.map((b) => b.textContent),
    ["dictionary"],
  );
});
