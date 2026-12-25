import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
const calls = [];
load.cache[load.resolve("../src/modules/researchWorkspace/window")] = {
  exports: { openResearchWorkspace: async (options) => calls.push(options) },
};
const {
  registerResearchWorkspaceLaunchers,
  unregisterResearchWorkspaceLaunchers,
} = load("../src/modules/researchWorkspace/menu");

test("fallback menus capture their own window's selection at command time", (t) => {
  const { window } = new JSDOM(
    '<div id="menu_ToolsPopup"></div><div id="zotero-itemmenu"></div>',
  );
  globalThis.Zotero = {
    getMainWindows: () => [window],
    getActiveZoteroPane: () => ({ getSelectedItems: () => [{ id: 99 }] }),
  };
  t.after(() => {
    unregisterResearchWorkspaceLaunchers();
    delete globalThis.Zotero;
    window.close();
  });
  registerResearchWorkspaceLaunchers(window);
  window.ZoteroPane = { getSelectedItems: () => [{ id: 7 }] };
  const command = (popup) =>
    window.document
      .querySelector(`#${popup} menuitem`)
      .dispatchEvent(new window.Event("command"));
  command("menu_ToolsPopup");
  window.ZoteroPane = undefined;
  command("zotero-itemmenu");
  assert.deepEqual(calls, [
    { items: [{ id: 7 }], origin: "tools-menu" },
    { items: [], origin: "item-context-menu" },
  ]);
});
