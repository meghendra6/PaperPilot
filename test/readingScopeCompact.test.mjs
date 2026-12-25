import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
const { installReadingScope } = load("../src/modules/ui/readingScope");
const { clearChatDrafts, getChatDraft, updateChatDraft } = load(
  "../src/modules/ui/chatDraft",
);

async function setup(t) {
  const { window } = new JSDOM(
    '<span></span><div id="paper-pilot-composer"><div id="paper-pilot-draft"></div></div>',
    { pretendToBeVisual: true },
  );
  const doc = window.document;
  const page = doc.querySelector("span");
  const card = doc.getElementById("paper-pilot-draft");
  const composer = card.parentElement;
  // The source card has no layout box while Chat options are closed.
  composer.getClientRects = () => (composer.hidden ? [] : [{}]);
  const view = {};
  const stats = { pageIndex: 0 };
  const reader = {
    itemID: 42,
    _internalReader: { _lastView: view },
    _state: { primaryViewStats: stats },
  };
  window.Zotero_Tabs = { selectedID: "tab" };
  const getReader = t.mock.fn(() => reader);
  globalThis.Zotero = {
    Reader: { getByTabID: getReader },
    Items: { get: () => ({ parentItemID: 9 }) },
  };
  globalThis.ztoolkit = { Reader: { getReader: async () => reader } };
  let poll;
  window.setInterval = (fn) => {
    poll = fn;
    return 1;
  };
  const state = { session: "one", current: true };
  const scope = installReadingScope({
    card,
    page,
    itemID: 9,
    session: () => state.session,
    isCurrent: () => state.current,
    clearAction: () => {},
  });
  t.after(() => {
    scope.dispose();
    window.close();
    delete globalThis.Zotero;
    delete globalThis.ztoolkit;
    clearChatDrafts();
  });
  await Promise.resolve();
  return {
    card,
    page,
    composer,
    doc,
    state,
    view,
    stats,
    poll,
    scope,
    getReader,
  };
}

test("a hidden default scope notices scrolling and selection while fixed scopes stay visible", async (t) => {
  const { card, page, state, view, stats, poll, scope } = await setup(t);
  const click = (label) =>
    Array.from(card.querySelectorAll("button"))
      .find((button) => button.textContent === label)
      .click();
  updateChatDraft(9, "one", {
    text: "My next question",
    context: { origin: "pane-open", attachmentID: 42 },
  });
  assert.equal(card.getClientRects().length, 0);
  assert.equal(card.dataset.passive, "true");
  stats.pageIndex = 3;
  poll();
  assert.equal(page.textContent, "p. 4");
  assert.equal(card.dataset.passive, "true");
  view._selectionPopup = { annotation: { text: "First claim" } };
  poll();
  assert.equal(card.dataset.passive, "false");
  assert.equal(scope.current().text, "First claim");
  click("Pin");
  delete view._selectionPopup;
  poll();
  assert.equal(scope.current().text, "First claim");
  click("Whole PDF");
  assert.equal(card.dataset.selection, "false");
  assert.equal(card.dataset.passive, "false");
  state.session = "two";
  poll();
  assert.equal(card.dataset.passive, "true");
  updateChatDraft(9, "two", { context: { annotationIDs: ["X"] } });
  poll();
  assert.equal(card.dataset.passive, "false");
  state.session = "one";
  poll();
  assert.equal(card.dataset.passive, "false");
  click("Follow");
  assert.equal(card.dataset.passive, "true");
  assert.equal(getChatDraft(9, "one").text, "My next question");
});

test("scope polling skips background, inactive and detached panes", async (t) => {
  const { composer, doc, state, poll, getReader } = await setup(t);
  const reads = getReader.mock.callCount();
  composer.hidden = true;
  poll();
  composer.hidden = false;
  Object.defineProperty(doc, "hidden", { configurable: true, value: true });
  poll();
  delete doc.hidden;
  state.current = false;
  poll();
  state.current = true;
  composer.remove();
  poll();
  assert.equal(getReader.mock.callCount(), reads);
  doc.body.append(composer);
  poll();
  assert.equal(getReader.mock.callCount(), reads + 1);
});
