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

test("the question and drawing each show only the first source when multiple annotations were selected", () => {
  const { bindMessageActions } = load("../src/modules/components/ChatMessage");
  const { window } = new JSDOM(
    "<main><article></article><article></article></main>",
  );
  const doc = window.document;
  const [question, answer] = doc.querySelectorAll("article");
  answer.append(
    renderMarkdownFragment(
      "~~~pp-draw\ncaption Shapes\ntensor B | T | D\n~~~",
      doc,
      {
        chatDrawings: true,
      },
    ),
  );
  const requestContext = {
    sourceID: "zotero:1:PAPER:PDF",
    contentFingerprint: "fp",
    annotations: [
      { quote: "", comment: "A personal note", pageIndex: 0 },
      { quote: "First passage", comment: "", pageIndex: 3, pageLabel: "iv" },
      { quote: "Other passage", comment: "", pageIndex: 8 },
    ],
  };
  const actions = { onSource: async () => {} };
  for (const [node, message] of [
    [question, { role: "user", request: { requestContext } }],
    [answer, { role: "assistant", status: "done", requestContext }],
  ]) {
    bindMessageActions(node, message, actions);
    bindMessageActions(node, message, actions);
    const buttons = node.querySelectorAll(".pp-original-page");
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].textContent, "First source · p. iv ↗");
    assert.equal(buttons[0].title, "First passage");
    bindMessageActions(node, message, {});
    assert.equal(node.querySelector(".pp-original-page"), null);
  }
  window.close();
});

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

test("the modeless drawing moves by keyboard, exports its current control and returns it on Escape", async () => {
  const { window } = new JSDOM(
    '<div id="root"><main id="chat-messages"><article data-pp-transcript-key="m1"></article></main></div>',
  );
  const { chatDrawingSnapshots } = load(
    "../src/modules/components/chatDrawing",
  );
  const doc = window.document;
  window.HTMLDialogElement.prototype.show = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const message = doc.querySelector("article");
  const block = [
    "```pp-draw",
    "caption Radius vs area",
    "slider r 1 15 1 2 Radius",
    "<svg viewBox='0 0 40 20'><circle cx='20' cy='10' r='{r}'/></svg>",
    "```",
  ].join("\n");
  message.append(renderMarkdownFragment(block, doc, { chatDrawings: true }));
  message.querySelector("button").click();
  const dialog = doc.querySelector("dialog");
  assert.ok(dialog.classList.contains("pp-drawing-floating"));
  message.querySelector("button").click();
  assert.equal(doc.querySelectorAll("dialog").length, 1);
  assert.equal(message.querySelector("input").disabled, true);
  const title = dialog.querySelector(".pp-drawing-bar span");
  title.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
  );
  assert.equal(dialog.style.left, "25px");
  const slider = dialog.querySelector("input");
  slider.value = "7";
  slider.dispatchEvent(new window.Event("input"));
  const svg = dialog.querySelector(".pp-drawing-stage svg");
  svg.getScreenCTM = () => ({ inverse: () => ({}) });
  svg.createSVGPoint = () => ({ matrixTransform: () => ({ x: 22, y: 17 }) });
  svg.setPointerCapture = () => {};
  Array.from(dialog.querySelectorAll("button"))
    .find((b) => b.textContent === "Pen")
    .click();
  svg.dispatchEvent(
    Object.assign(new window.Event("pointerdown"), {
      isPrimary: true,
      button: 0,
      pointerId: 1,
    }),
  );
  assert.ok(svg.querySelector("[data-pp-pen]"));
  const [view] = chatDrawingSnapshots(message);
  let xml;
  window.Image = class {
    set src(value) {
      xml = decodeURIComponent(value);
      this.onerror();
    }
  };
  await assert.rejects(view.png(), /Could not render/);
  assert.match(xml, /r="7"/);
  assert.doesNotMatch(xml, /data-pp-pen|<path/);
  assert.ok(svg.querySelector("[data-pp-pen]"));
  Array.from(dialog.querySelectorAll("button"))
    .find((b) => b.textContent === "Clear")
    .click();
  Array.from(dialog.querySelectorAll("button"))
    .find((b) => b.textContent === "Pen")
    .click();
  assert.equal(view.caption, "Radius vs area · Radius = 7");
  assert.equal(view.width, 1280);
  assert.equal(view.height, 640);
  slider.value = "9";
  slider.dispatchEvent(new window.Event("input"));
  dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(doc.querySelector("dialog"), null);
  assert.match(view.caption, /Radius = 7/);
  assert.equal(message.querySelector("input").disabled, false);
  assert.match(chatDrawingSnapshots(message)[0].caption, /Radius = 9/);
  window.close();
});

test("saving a live answer before transcript indexing captures only its own expanded view", () => {
  const { window } = new JSDOM(
    '<div><main id="chat-messages"><article></article><article></article></main></div>',
  );
  const { chatDrawingSnapshots } = load(
    "../src/modules/components/chatDrawing",
  );
  const doc = window.document;
  window.HTMLDialogElement.prototype.show = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const [first, second] = doc.querySelectorAll("article");
  const block = [
    "~~~pp-draw",
    "caption Radius",
    "slider r 1 15 1 2 Radius",
    "<svg viewBox='0 0 40 20'><circle cx='20' cy='10' r='{r}'/></svg>",
    "~~~",
  ].join("\n");
  for (const message of [first, second])
    message.append(renderMarkdownFragment(block, doc, { chatDrawings: true }));
  first.querySelector("button").click();
  const slider = doc.querySelector("dialog input");
  slider.value = "9";
  slider.dispatchEvent(new window.Event("input"));
  assert.match(chatDrawingSnapshots(second)[0].caption, /Radius = 2/);
  assert.match(chatDrawingSnapshots(first)[0].caption, /Radius = 9/);
  clearExpandedChatDrawing(doc.querySelector("main"));
  window.close();
});
