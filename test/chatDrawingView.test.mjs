import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
const { renderMarkdownFragment } = load(
  "../src/modules/components/markdownRenderer",
);
const { clearExpandedChatDrawing } = load(
  "../src/modules/components/chatDrawing",
);
const { renderChatTranscriptWindow } = load(
  "../src/modules/ui/chatTranscriptWindow",
);

test("a new reply preserves the expanded drawing and returns its settings only to the matching figure", () => {
  const { window } = new JSDOM('<main><div id="chat-messages"></div></main>');
  const doc = window.document;
  // jsdom has no native dialog stack. The transcript and controls are real.
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const container = doc.getElementById("chat-messages");
  const block = [
    "```pp-draw",
    "slider r 0 20 1 5 Radius",
    "<svg viewBox='0 0 40 40'><circle r='{r}' cx='20' cy='20'/></svg>",
    "```",
  ].join("\n");
  const items = [block + "\n\n" + block];
  const render = () =>
    renderChatTranscriptWindow({
      container,
      getItems: () => items,
      getKey: (_, i) => String(i),
      renderItem: (text) => {
        const el = doc.createElement("div");
        el.className = "pp-message-wrapper";
        el.append(renderMarkdownFragment(text, doc, { chatDrawings: true }));
        container.append(el);
        return el;
      },
    });
  const expand = () => {
    container.querySelectorAll("figure button")[1].click();
    return doc.querySelector("dialog[open]");
  };
  render();
  const dialog = expand();
  const input = dialog.querySelector("input");
  input.value = "10";
  input.dispatchEvent(new window.Event("input"));
  dialog.querySelector("button").click();
  items.push("The next reply");
  render();
  assert.equal(doc.querySelector("dialog[open]"), dialog);
  assert.equal(
    dialog.querySelector("button").getAttribute("aria-pressed"),
    "true",
  );
  dialog.dispatchEvent(new window.Event("cancel"));
  assert.equal(doc.querySelector("dialog"), null);
  assert.deepEqual(
    Array.from(container.querySelectorAll("input"), (el) => el.value),
    ["5", "10"],
  );
  assert.equal(
    doc.activeElement,
    container.querySelectorAll("figure button")[1],
  );

  const old = expand();
  items[0] = block + "\n\n" + block.replace("Radius", "Different");
  render();
  old.dispatchEvent(new window.Event("cancel"));
  assert.equal(
    container.querySelectorAll("input")[1].getAttribute("aria-label"),
    "Different",
  );
  expand();
  clearExpandedChatDrawing(container);
  assert.equal(doc.querySelector("dialog"), null);
  window.close();
});
