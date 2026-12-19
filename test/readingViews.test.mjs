import { setImmediate } from "node:timers";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
const {
  installReadingScope,
  liveReaderContext,
  activeScope,
  readingSelectionChanged,
} = load("../src/modules/ui/readingScope");
const { clearChatDrafts, getChatDraft, updateChatDraft } = load(
  "../src/modules/ui/chatDraft",
);
const { createReadingOverview } = load("../src/modules/ui/readingOverview");
const { createChatTools } = load("../src/modules/ui/chatTools");
const { appendReadingFollowUps } = load("../src/modules/ui/reading");
const { buildReaderActionQuestion, readerActionGuidance } = load(
  "../src/modules/readerActionPrompt",
);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const context = {
  sourceID: "zotero:1:X:ABC",
  contentFingerprint: "file-A",
  itemID: 9,
  attachmentID: 42,
  pageIndex: 0,
  selectedText: "First",
  annotations: [],
};

function ui(t) {
  const { window } = new JSDOM(
    "<main></main><span></span><textarea></textarea>",
  );
  t.after(() => window.close());
  const doc = window.document;
  return {
    window,
    doc,
    mount: doc.querySelector("main"),
    input: doc.querySelector("textarea"),
    page: doc.querySelector("span"),
  };
}
function byText(el, text) {
  const node = Array.from(el.querySelectorAll("button")).find(
    (btn) => btn.textContent === text,
  );
  assert.ok(node, text);
  return node;
}
test("the active split view provides the page, a different parent cannot supply a selection", () => {
  const reader = {
    itemID: 42,
    _state: {
      primary: false,
      primaryViewStats: { pageIndex: 0 },
      secondaryViewStats: { pageIndex: 14, pageLabel: "xv" },
    },
  };
  assert.equal(liveReaderContext(reader, 9, 17), undefined);
  const live = liveReaderContext(reader, 9, 9);
  assert.equal(live.pageIndex, 14);
  assert.equal(live.pageLabel, "xv");
  assert.equal(
    activeScope({ origin: "pane-open", text: "old" }, live).text,
    "",
  );
  assert.equal(activeScope({ text: "pin" }, live).text, "pin");
});
test("scope follows selection, supports explicit pin and clear, and can abandon a failed submission", async (t) => {
  const { window, mount, page } = ui(t);
  const view = {};
  const reader = {
    itemID: 42,
    _internalReader: { _lastView: view },
    _state: { primaryViewStats: { pageIndex: 0 } },
  };
  window.Zotero_Tabs = { selectedID: "tab" };
  globalThis.Zotero = {
    locale: "ko-KR",
    Reader: { getByTabID: () => reader },
    Items: { get: () => ({ parentItemID: 9, getField: () => "Appendix" }) },
  };
  globalThis.ztoolkit = { Reader: { getReader: async () => reader } };
  const scope = installReadingScope({
    card: mount,
    page,
    itemID: 9,
    session: () => "one",
    isCurrent: () => true,
    clearAction: () => {},
  });
  t.after(() => {
    scope.dispose();
    delete globalThis.Zotero;
    delete globalThis.ztoolkit;
    clearChatDrafts();
  });
  const select = (text, pageIndex) => {
    view._selectionPopup = { annotation: { text, position: { pageIndex } } };
    scope.render();
  };
  assert.equal(page.textContent, "1쪽");
  select("Alpha", 0);
  assert.match(
    mount.querySelector("summary").textContent,
    /현재 선택 · 1쪽 · Alpha/,
  );
  assert.doesNotMatch(mount.textContent, /42/);
  byText(mount, "고정").click();
  select("Beta", 2);
  assert.equal(scope.current().text, "Alpha");
  byText(mount, "논문 전체").click();
  assert.equal(scope.current().text, "");
  assert.match(mount.textContent, /이번 질문에는/);
  byText(mount, "선택 반영").click();
  assert.equal(scope.current().text, "Beta");
  updateChatDraft(9, "one", {
    submission: { request: { requestContext: context } },
  });
  scope.render();
  assert.equal(scope.current().text, "First");
  byText(mount, "선택 반영").click();
  assert.equal(scope.current().text, "Beta");
  assert.equal(getChatDraft(9, "one").submission, undefined);
});
test("overview only accepts the brief bound to its current PDF, even during a pending context read", async (t) => {
  const { mount, input } = ui(t);
  let next = context,
    done;
  const overview = createReadingOverview({
    mount,
    input,
    itemID: 9,
    getContext: async () => next,
    run: async (c, finish) => {
      if (c !== context) return false;
      done = finish;
      return true;
    },
    save: () => assert.fail(),
    workbench: () => assert.fail(),
  });
  overview.show();
  await tick();
  byText(mount, "Back").click();
  let resolve;
  next = new Promise((r) => {
    resolve = r;
  });
  overview.show();
  done({
    kind: "research-brief",
    title: "First card",
    summary: "Stale PDF",
    sourceLabel: "PDF",
    sections: [],
    updatedAt: new Date().toISOString(),
  });
  assert.doesNotMatch(mount.textContent, /Stale PDF/);
  resolve({ ...context, attachmentID: 3, sourceID: "other" });
  await tick();
  assert.doesNotMatch(mount.textContent, /Stale PDF/);
  assert.ok(byText(mount, "Save to note").hidden);
  assert.match(mount.textContent, /try again/);
});
test("same-PDF overview is re-openable in place without firing another provider request", async (t) => {
  const { mount, input } = ui(t);
  let runs = 0,
    done;
  const overview = createReadingOverview({
    mount,
    input,
    itemID: 9,
    getContext: async () => context,
    run: async (c, finish) => {
      runs++;
      done = finish;
      return true;
    },
    save: () => assert.fail(),
    workbench: () => {},
  });
  overview.show();
  await tick();
  byText(mount, "Back").click();
  overview.show();
  await tick();
  done({
    kind: "research-brief",
    title: "First card",
    summary: "Bound PDF",
    sourceLabel: "PDF",
    sections: [],
    updatedAt: new Date().toISOString(),
  });
  assert.equal(runs, 1);
  assert.equal(
    mount.querySelector(".pp-artifact-card__summary").textContent,
    "Bound PDF",
  );
  byText(mount, "Run again").click();
  await tick();
  assert.equal(runs, 2);
  assert.equal(mount.querySelector(".pp-artifact-card"), null);
});
test("a message action suspends search in place, Resume restores the reading position and never overlaps search", async (t) => {
  const { mount, doc, input } = ui(t);
  let returned = 0,
    read = 0;
  const tools = createChatTools({
    doc,
    input,
    getLength: () => "default",
    onLength() {},
    onAction() {},
    onSearch: async () => [],
    onResult: async () => {},
    onSearchClose: () => {
      returned++;
      return true;
    },
    onSummary: async () => {},
    onReading() {
      read++;
      const div = doc.createElement("div");
      div.className = "pp-reading-panel";
      tools.root.append(div);
    },
  });
  t.after(() => tools.dispose());
  mount.append(tools.root);
  tools.setReadingAvailable(true);
  byText(mount, "Search").click();
  assert.ok(tools.suspendSearch());
  assert.equal(returned, 0);
  byText(mount, "Search").click();
  byText(mount, "Resume").click();
  await tick();
  assert.equal(read, 1);
  assert.equal(returned, 1);
  assert.ok(mount.querySelector(".pp-chat-search").hidden);
  byText(mount, "Search").click();
  assert.equal(mount.querySelector(".pp-reading-panel"), null);
});
test("three visible shortcuts retain the original math preset and its stepwise grounding", (t) => {
  const { mount } = ui(t);
  let selected;
  appendReadingFollowUps(
    mount,
    buildReaderActionQuestion("explain").question,
    context,
    (q) => (selected = q),
  );
  assert.deepEqual(
    Array.from(
      mount.querySelectorAll(".pp-reading-actions > button"),
      (node) => node.textContent,
    ),
    ["Simpler", "Math", "Draw"],
  );
  assert.ok(byText(mount, "Trace concept").closest("details"));
  byText(mount, "Math").click();
  const guidance = readerActionGuidance(selected);
  for (const term of [
    "tensor dimensions",
    "intermediate expressions",
    "numerical example",
    "illustrative",
    "unreadable",
  ])
    assert.ok(guidance.includes(term));
});

test("sending checks the page and precise annotation list without treating scrolling as a new selection", () => {
  const a = { attachmentID: 42, pageIndex: 0, pageLabel: "i", text: "T" };
  assert.ok(readingSelectionChanged(a, { ...a, pageIndex: 3 }));
  assert.ok(readingSelectionChanged(a, { ...a, pageLabel: "1" }));
  assert.ok(readingSelectionChanged(a, { ...a, attachmentID: 41 }));
  assert.ok(
    readingSelectionChanged(
      { annotationIDs: ["key"] },
      { annotationIDs: ["another"] },
    ),
  );
  assert.ok(
    !readingSelectionChanged(
      { ...a, text: "" },
      { ...a, text: "", pageIndex: 4 },
    ),
  );
  assert.ok(!readingSelectionChanged(a, { ...a }));
});

test("Korean overview labels distinguish evidence while preserving model text", (t) => {
  const { doc } = ui(t);
  globalThis.Zotero = { locale: "ko-KR" };
  t.after(() => {
    delete globalThis.Zotero;
  });
  const { buildPaperArtifactCardElement } = load(
    "../src/modules/ui/readerWorkbench",
  );
  const card = buildPaperArtifactCardElement(
    doc,
    {
      kind: "research-brief",
      title: "Research brief",
      summary: "Research brief",
      sourceLabel: "PDF",
      sections: [
        { heading: "Methods", evidence: "explicit", items: ["Methods"] },
        {
          heading: "Limitations",
          evidence: "inference",
          items: ["Limitations"],
        },
      ],
      updatedAt: new Date().toISOString(),
    },
    9,
  );
  assert.equal(
    card.querySelector(".pp-artifact-card__title").textContent,
    "논문 요약",
  );
  assert.equal(
    card.querySelector(".pp-artifact-card__summary").textContent,
    "Research brief",
  );
  assert.match(card.textContent, /연구 방법논문에 근거Methods/);
  assert.match(card.textContent, /한계AI 추론Limitations/);
});

test("editing a query retires old buttons and in-flight results before the debounce fires", async (t) => {
  const { window, doc, input, mount } = ui(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish;
  const tools = createChatTools({
    doc,
    input,
    getLength: () => "default",
    onLength() {},
    onAction() {},
    onSummary: async () => {},
    searchDelayMs: 20,
    onSearch: async (query) =>
      query === "second"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : [{ role: "assistant", text: query, title: "A long title" }],
    onResult: async () => assert.fail("stale navigation"),
  });
  t.after(() => tools.dispose());
  mount.append(tools.root);
  byText(mount, "Search").click();
  const query = mount.querySelector(".pp-chat-search input");
  const results = mount.querySelector(".pp-chat-search__results");
  const change = (value) => {
    query.value = value;
    query.dispatchEvent(new window.Event("input"));
  };
  change("first");
  t.mock.timers.tick(20);
  await tick();
  assert.equal(results.textContent, "Answer · first");
  const stale = results.querySelector("button");
  change("second");
  assert.equal(results.textContent, "");
  stale.click();
  t.mock.timers.tick(20);
  change("last");
  finish([{ role: "assistant", text: "stale answer", title: "A title" }]);
  await tick();
  assert.equal(results.textContent, "");
  t.mock.timers.tick(20);
  await tick();
  assert.equal(results.textContent, "Answer · last");
});
