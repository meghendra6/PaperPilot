import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
// The native dialog modules import Zotero's browser-only toolkit.
load.cache[load.resolve("../src/modules/ui/dictionaryPopup")] = {
  exports: { closeDictionaryPopups() {} },
};
load.cache[load.resolve("../src/modules/ui/figureExplainPopup")] = {
  exports: {
    closeFigureExplainPopups() {},
    showFigureExplanation() {},
    buildFigureExplainButton(doc) {
      const button = doc.createElement("button");
      button.className = "pp-annotation-explain";
      return button;
    },
  },
};
const { registerReaderActionPlaceholders, unregisterReaderActionPlaceholders } =
  load("../src/modules/readerActions");
const { createGlobalStateRestorer } = load("./helpers/globalState");

test("hot enable restores actions in open PDFs without duplicating another plugin's controls", (t) => {
  t.after(createGlobalStateRestorer(["addon", "Zotero"]));
  const { window } = new JSDOM(`
    <div class="toolbar"><div class="custom-sections">
      <div class="section"><button id="other"></button></div>
      <div class="section"><button class="pp-figure-tool"></button></div>
    </div></div>
    <div data-sidebar-annotation-id="AREA"><div class="custom-sections"></div></div>
    <div data-sidebar-annotation-id="TEXT"><div class="custom-sections"></div></div>
  `);
  t.after(() => window.close());
  const doc = window.document;
  const other = doc.getElementById("other");
  const reader = {
    _type: "pdf",
    _iframeWindow: window,
    _instanceID: "a",
    itemID: 42,
    _item: {
      getAnnotations: () => [
        { key: "AREA", annotationType: "image" },
        { key: "TEXT", annotationType: "highlight" },
      ],
    },
  };
  globalThis.addon = { data: { alive: true } };
  globalThis.Zotero = {
    Reader: {
      _readers: [reader],
      registerEventListener() {},
      unregisterEventListener() {},
    },
    logError: (err) => {
      throw err;
    },
  };

  let old = doc.querySelector(".pp-figure-tool");
  for (let i = 0; i < 2; i++) {
    registerReaderActionPlaceholders();
    assert.equal(doc.querySelectorAll(".pp-figure-tool").length, 1);
    assert.equal(doc.querySelectorAll(".pp-annotation-explain").length, 1);
    assert.ok(
      doc.querySelector(
        '[data-sidebar-annotation-id="AREA"] .pp-annotation-explain',
      ),
    );
    assert.equal(old.isConnected, false);
    old = doc.querySelector(".pp-figure-tool");
    unregisterReaderActionPlaceholders();
    assert.equal(doc.querySelectorAll(".custom-sections > .section").length, 1);
    assert.ok(other.isConnected);
  }
});
