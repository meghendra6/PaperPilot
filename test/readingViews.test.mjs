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
const { appendReadingFollowUps, renderReadingStart } = load(
  "../src/modules/ui/reading",
);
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
  assert.equal(page.textContent, "p. 1");
  select("Alpha", 0);
  assert.match(
    mount.querySelector("summary").textContent,
    /Selection · p\. 1 · Alpha/,
  );
  assert.doesNotMatch(mount.textContent, /42/);
  byText(mount, "Pin").click();
  select("Beta", 2);
  assert.equal(scope.current().text, "Alpha");
  byText(mount, "Whole PDF").click();
  assert.equal(scope.current().text, "");
  assert.match(
    mount.textContent,
    /Selected passages will be left out of this question/,
  );
  byText(mount, "Follow").click();
  assert.equal(scope.current().text, "Beta");
  updateChatDraft(9, "one", {
    submission: { request: { requestContext: context } },
  });
  scope.render();
  assert.equal(scope.current().text, "First");
  byText(mount, "Follow").click();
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
  // Reading the PDF and syncing Zotero raises only its item version.
  let runs = 0,
    version = 100,
    done;
  const overview = createReadingOverview({
    mount,
    input,
    itemID: 9,
    getContext: async () => ({
      ...context,
      contentFingerprint: `${version++}:1048576:1760000000000:2026-10-01 09:00:00`,
    }),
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
  mount.append(tools.root, tools.bar);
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
test("one disclosure keeps the selected passage shortcuts and the stepwise math prompt", (t) => {
  const { mount } = ui(t);
  let selected;
  appendReadingFollowUps(
    mount,
    buildReaderActionQuestion("explain").question,
    context,
    (q) => (selected = q),
  );
  const menu = mount.querySelector("details.pp-reading-followups");
  assert.equal(menu.open, false);
  assert.equal(menu.querySelector("summary").textContent, "Follow up");
  menu.querySelector("summary").click();
  assert.deepEqual(
    Array.from(
      mount.querySelectorAll(".pp-reading-actions > button"),
      (node) => node.textContent,
    ),
    [
      "Simpler",
      "Example",
      "Math",
      "Evidence",
      "Draw",
      "Trace concept",
      "Quiz me",
    ],
  );
  assert.ok(byText(mount, "Trace concept").closest("details"));
  byText(mount, "Math").click();
  assert.equal(menu.open, false);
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

test("English overview and action controls preserve Korean model text in Korean Zotero", (t) => {
  const { doc, mount, input } = ui(t);
  globalThis.Zotero = { locale: "ko-KR" };
  t.after(() => {
    delete globalThis.Zotero;
  });
  renderReadingStart(
    mount,
    "한국어 논문",
    () => {},
    () => {},
  );
  assert.equal(
    mount.querySelector(".pp-chat-help__title").textContent,
    "한국어 논문",
  );
  assert.equal(
    byText(mount, "Paper overview").title,
    "Read the AI overview for this PDF",
  );
  byText(mount, "Reading map");
  const tools = createChatTools({
    doc,
    input,
    getLength: () => "default",
    onLength() {},
    onAction() {},
    onSearch: async () => [],
    onResult: async () => {},
    onSearchClose() {},
    onStudy() {},
    onSummary: async () => {},
  });
  t.after(() => tools.dispose());
  mount.append(tools.root, tools.bar);
  for (const name of ["/ Actions", "Study", "Search"]) byText(mount, name);
  assert.doesNotMatch(tools.root.textContent, /[가-힣]/);
  const { buildPaperArtifactCardElement } = load(
    "../src/modules/ui/readerWorkbench",
  );
  const card = buildPaperArtifactCardElement(
    doc,
    {
      kind: "research-brief",
      title: "Research brief",
      summary: "연구 내용을 요약합니다.",
      sourceLabel: "PDF",
      sections: [
        { heading: "Methods", evidence: "explicit", items: ["관찰 결과"] },
        {
          heading: "Limitations",
          evidence: "inference",
          items: ["표본이 적습니다."],
        },
      ],
      updatedAt: new Date().toISOString(),
    },
    9,
  );
  assert.equal(
    card.querySelector(".pp-artifact-card__title").textContent,
    "Research brief",
  );
  assert.equal(
    card.querySelector(".pp-artifact-card__summary").textContent,
    "연구 내용을 요약합니다.",
  );
  assert.match(card.textContent, /MethodsPaper-grounded관찰 결과/);
  assert.match(card.textContent, /LimitationsInference표본이 적습니다/);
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

test("chat options keep secondary controls out of the composer and preserve a draft", async (t) => {
  const { window, doc, mount, input } = ui(t);
  const lengths = [];
  const tools = createChatTools({
    doc,
    input,
    getLength: () => "default",
    onLength: (value) => lengths.push(value),
    onAction() {},
    onStudy() {},
    onReading() {},
    onSearch: async () => [],
    onResult: async () => {},
    onSearchClose() {},
    onSummary: async () => {},
  });
  t.after(() => tools.dispose());
  mount.append(tools.root, tools.bar);
  const buttons = [...tools.bar.querySelectorAll("button")];
  assert.deepEqual(
    buttons.map((el) => el.textContent),
    ["/ Actions", "Study", "⋯"],
  );
  const toggle = buttons[2];
  assert.equal(toggle.getAttribute("aria-label"), "Chat options");
  const options = mount.querySelector(".pp-chat-options");
  const length = options.querySelector("select");
  const search = byText(options, "Search");
  const resume = byText(options, "Resume");
  assert.equal(resume.hidden, true);
  tools.setReadingAvailable(true);
  assert.equal(resume.hidden, false);
  input.value = "이어서 쓸 질문";
  assert.ok(options.hidden);
  toggle.click();
  assert.equal(doc.activeElement, length);
  assert.equal(tools.root.dataset.optionsOpen, "true");
  length.value = "detailed";
  length.dispatchEvent(new window.Event("change"));
  assert.deepEqual(lengths, ["detailed"]);
  length.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(doc.activeElement, toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.ok(options.hidden);
  toggle.click();
  search.click();
  assert.ok(options.hidden);
  assert.equal(doc.activeElement, mount.querySelector(".pp-chat-search input"));
  byText(mount, "Return to reading").click();
  await tick();
  assert.equal(doc.activeElement, input);
  toggle.click();
  input.focus();
  assert.equal(tools.root.dataset.optionsOpen, "false");
  assert.equal(input.value, "이어서 쓸 질문");
});

test("a typed paper question offers one collapsed follow-up menu, with dismissal and no automatic request", (t) => {
  const { mount, window, doc } = ui(t);
  const requests = [];
  const original = "Why does the flux double?";
  const paper = { ...context, selectedText: undefined };
  appendReadingFollowUps(mount, original, paper, (next) => requests.push(next));
  const details = mount.querySelector("details");
  const summary = details.querySelector("summary");
  assert.equal(details.open, false);
  summary.click();
  assert.deepEqual(
    [...details.querySelectorAll("button")].map((btn) => btn.textContent),
    ["Simpler", "Example", "Evidence", "Quiz me"],
  );
  byText(details, "Evidence").dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(doc.activeElement, summary);
  assert.ok(!details.open);
  assert.deepEqual(requests, []);
  summary.click();
  byText(details, "Quiz me").click();
  assert.equal(requests.length, 1);
  assert.ok(!details.open);
  const { readingQuestionLabel } = load("../src/modules/ui/reading");
  const { readingQuestionText } = load("../src/modules/session/readingText");
  assert.equal(
    readingQuestionLabel(requests[0], paper),
    "Quiz me · " + original,
  );
  assert.equal(
    readingQuestionText(requests[0], paper),
    "Quiz me · " + original,
  );
  mount.replaceChildren();
  appendReadingFollowUps(mount, requests[0], paper, (next) =>
    requests.push(next),
  );
  assert.deepEqual(
    [...mount.querySelectorAll("button")].map((b) => b.textContent),
    ["Simpler", "Example", "Evidence"],
  );
});
