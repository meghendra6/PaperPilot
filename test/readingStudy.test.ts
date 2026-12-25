import * as assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import type { RequestContextSnapshot } from "../src/modules/context/requestContext";
import type { MessageRecord } from "../src/modules/message/types";
import type { ChatCitation } from "../src/modules/message/chatTypes";
import { paperWorkspaceContentCache } from "../src/modules/tools/paperWorkspaceContent";
import { studyDraft, studyContext } from "../src/modules/readingStudy/draft";
import {
  studyNotebook,
  type StudyNote,
} from "../src/modules/readingStudy/notes";
import { buildPaperMap } from "../src/modules/readingStudy/map";
import { showStudyPanel } from "../src/modules/readingStudy";
import { MATH_WALKTHROUGH } from "../src/modules/readerActionPrompt";

const context: RequestContextSnapshot = {
  itemID: 42,
  attachmentID: 65,
  sourceID: "zotero:2:PAPER:ATTACH",
  source: {
    libraryID: 2,
    itemKey: "PAPER",
    attachmentKey: "ATTACH",
    standaloneAttachment: false,
  },
  paperTitle: "Example",
  contentFingerprint: "7:45:125:2026-03-02 10:00:00",
  capturedAt: "now",
  pageIndex: 4,
  pageLabel: "iii",
  selectedText: "x",
  annotations: [],
  warnings: [],
};
const question: MessageRecord = {
  role: "user",
  id: "question",
  turnId: "one",
  text: "Why normalize x?",
  createdAt: "now",
  sourceMode: "codex_cli",
  status: "done",
  requestContext: context,
};
const quote = "Here x means the observed input.";
const citation: ChatCitation = {
  id: "source",
  sourceID: context.sourceID,
  sourceFingerprint: context.contentFingerprint,
  quote,
  status: "verified",
  reference: {
    schemaVersion: 2,
    libraryID: 2,
    attachmentKey: "ATTACH",
    sourceID: context.sourceID,
    exactQuote: quote,
    pageIndex: 2,
    verification: { status: "verified", method: "pdf-exact-quote" },
  },
};
const message: MessageRecord = {
  ...question,
  id: "reply",
  role: "assistant",
  citations: [citation],
  text: [
    "```pp-draw",
    "shape: wrong",
    "```",
    "The input. [[cite:source]]",
    "",
    "Shape: B × D",
  ].join("\n"),
};
const shared = {
  context,
  sessionId: "chat",
  question,
  message,
  persistent: true,
};
const active = () => true;

test("glossary drafts are editable suggestions with only same-source exact reference choices", () => {
  const { note, anchors } = studyDraft({
    ...shared,
    tab: "glossary",
    message: {
      ...message,
      citations: [
        citation,
        { ...citation, quote: "unsupported" },
        { ...citation, status: "not-found" },
        { ...citation, sourceFingerprint: "other" },
      ],
    },
  });
  assert.equal(note.kind, "glossary");
  assert.equal(note.term, "x");
  assert.equal(note.meaning, "The input.");
  assert.equal(note.shape, "B × D");
  assert.deepEqual(note.answer, { sessionId: "chat", messageId: "reply" });
  assert.equal(anchors.length, 2);
  assert.equal(anchors[1].pageIndex, 2);
  assert.equal(anchors[1].excerpt, quote);
  assert.deepEqual(note.anchor, {
    excerpt: "x",
    pageIndex: 4,
    pageLabel: "iii",
  });
  const manual = studyDraft({
    context,
    tab: "glossary",
    sessionId: "chat",
    persistent: false,
  });
  assert.equal(manual.note.kind, "glossary");
  assert.equal(manual.note.shape, "");
  assert.equal(manual.note.meaning, "");
  assert.equal(manual.note.answer, undefined);
});

test("saved questions follow the original PDF selection, never the latest reader selection or comments", () => {
  const changed = { ...context, selectedText: "y", pageIndex: 10 };
  const { note } = studyDraft({ ...shared, tab: "review", context: changed });
  assert.equal(note.kind, "review");
  assert.equal(note.question, question.text);
  assert.equal(note.resolved, false);
  assert.equal(note.anchor.excerpt, "x");
  assert.equal(note.anchor.pageIndex, 4);
  assert.equal(
    studyDraft({ ...shared, tab: "review", persistent: false }).note.answer,
    undefined,
  );
  const next = studyContext(
    {
      ...changed,
      annotations: [
        {
          sourceID: context.sourceID,
          kind: "highlight",
          comment: "personal",
          quote: "different passage",
          key: "A",
        },
      ],
    },
    note.anchor,
  );
  assert.equal(next.selectedText, "x");
  assert.equal(next.pageIndex, 4);
  assert.deepEqual(next.annotations, []);
  assert.equal(changed.selectedText, "y");
  for (const requestContext of [
    { ...context, sourceID: "zotero:2:PAPER:OTHER" },
    { ...context, contentFingerprint: "changed" },
  ]) {
    assert.throws(
      () =>
        studyDraft({
          ...shared,
          tab: "review",
          message: { ...message, requestContext },
        }),
      /PDF/,
    );
  }
  assert.throws(
    () =>
      studyDraft({
        ...shared,
        tab: "review",
        message: { ...message, requestContext: undefined },
        question: undefined,
      }),
    /PDF/,
  );
});

const markdownText = [
  "<!-- page 1 -->",
  "## 1 Motivation",
  "We study real input records.",
  "<!-- page 2 -->",
  "## 2 Methods",
  "We propose a local estimator.",
  "Figure 1 shows the method.",
  "Figure 1: The model.",
  "Table II. Evaluation",
  "E = mc² (3)",
  "This is ordinary text (2024)",
  "<!-- page 4 -->",
  "3. 실험 결과",
  "The observed improvement was 2%.",
  "4. Limitations",
  "Our approach is limited by sample size.",
  "## References",
  "1. Ignore this reference.",
].join("\n");

test("reading map ties real excerpts, captions and equations to supplied pages, without inferred locations", () => {
  const { entries, truncated } = buildPaperMap({
    fullText: "fallback",
    markdownText,
    extractionMethod: "opendataloader-pdf",
  });
  assert.equal(truncated, false);
  assert.deepEqual(
    entries.map((entry) => [entry.title, entry.pageIndex]),
    [
      ["1 Motivation", 0],
      ["2 Methods", 1],
      ["Figure 1", 1],
      ["Table II", 1],
      ["(3)", 1],
      ["3. 실험 결과", 3],
      ["4. Limitations", 3],
    ],
  );
  assert.equal(entries[0].excerpt, "We study real input records.");
  assert.equal(entries[1].excerpt, "We propose a local estimator.");
  assert.equal(entries[4].excerpt, "E = mc² (3)");
  assert.equal(entries[6].excerpt, "Our approach is limited by sample size.");
  const fallback = (fullText: string) =>
    buildPaperMap({ fullText, extractionMethod: "zotero-attachment-text" });
  assert.equal(
    fallback("Methods\nWe investigated examples.").entries[0].pageIndex,
    undefined,
  );
  assert.deepEqual(
    fallback("Abstract\fResults").entries.map((entry) => entry.pageIndex),
    [0, 1],
  );
  assert.equal(fallback("Unrecognized text.").entries.length, 0);
  assert.equal(
    fallback("We propose a new method.").entries[0].excerpt,
    "We propose a new method.",
  );
  assert.equal(
    fallback(
      Array.from({ length: 100 }, (_, i) => "Figure " + i + ": example").join(
        "\n",
      ),
    ).truncated,
    true,
  );
});

let profileSerial = 0;
function setup(t: TestContext) {
  const runtime = globalThis as any;
  const { Zotero, IOUtils, PathUtils } = runtime;
  t.after(() => Object.assign(runtime, { Zotero, IOUtils, PathUtils }));
  const parent = { id: 42, key: "PAPER", libraryID: 2 };
  const attachment = {
    id: 65,
    key: "ATTACH",
    libraryID: 2,
    parentItemID: 42,
    version: 7,
    isAttachment: () => true,
    attachmentContentType: "application/pdf",
    getFilePathAsync: async () => "/test.pdf",
    dateModified: "2026-03-02 10:00:00",
  };
  const files = new Map<string, string>();
  const pref = { mode: "full" };
  const stat = { size: 45, lastModified: 125 };
  const pages: number[][] = [];
  runtime.Zotero = {
    locale: "ko-KR",
    Profile: { dir: "/profile" + ++profileSerial },
    Items: {
      getAsync: async (id: number) => (id === 42 ? parent : attachment),
    },
    Reader: {
      open: (id: number, location: { pageIndex: number }) =>
        pages.push([id, location.pageIndex]),
    },
    Prefs: {
      get: (key: string) =>
        key.endsWith("privacySavePromptsOnly")
          ? pref.mode === "prompts-only"
          : pref.mode !== "disabled",
    },
  };
  runtime.PathUtils = { join: (...parts: string[]) => parts.join("/") };
  runtime.IOUtils = {
    stat: async () => stat,
    exists: async (path: string) => path === "/test.pdf" || files.has(path),
    readUTF8: async (path: string) => files.get(path),
    makeDirectory: async () => {},
    writeUTF8: async (
      path: string,
      data: string,
      options: { tmpPath: string },
    ) => {
      assert.equal(options.tmpPath, path + ".tmp");
      files.set(path, data);
    },
  };
  return { files, pref, stat, pages };
}

test("notebooks isolate source and file revisions, merge simultaneous additions, reject stale edits and damaged files", async (t) => {
  const { files, stat } = setup(t);
  const a = studyNotebook(context);
  const b = studyNotebook({
    ...context,
    contentFingerprint: "13:45:125:2026-03-02 10:00:00",
  });
  const x = studyDraft({ ...shared, tab: "glossary" }).note;
  const other: StudyNote = {
    ...x,
    id: "another",
    kind: "glossary",
    term: "x",
    meaning: "coordinate",
    shape: "",
  };
  await Promise.all([
    a.change(undefined, x, active),
    b.change(undefined, other, active),
  ]);
  assert.equal(files.size, 1);
  assert.equal((await a.read()).length, 2);
  assert.deepEqual(
    await studyNotebook({
      ...context,
      sourceID: "zotero:2:PAPER:SECOND",
      source: { ...context.source, attachmentKey: "SECOND" },
    }).read(),
    [],
  );
  assert.deepEqual(
    await studyNotebook({
      ...context,
      contentFingerprint: "7:45:126:2026-03-02 10:00:00",
    }).read(),
    [],
  );
  await a.change(other, { ...other, meaning: "newer meaning" }, active);
  await assert.rejects(b.change(other, undefined, active), /changed/);
  await assert.rejects(
    a.change(x, undefined, () => false),
    /panel changed/,
  );
  stat.size += 1;
  await assert.rejects(a.change(x, undefined, active), /PDF changed/);
  stat.size -= 1;
  await a.change(x, undefined, active);
  assert.equal((await a.read()).length, 1);
  const path = Array.from(files.keys())[0];
  assert.match(path, /^\/profile\d+\/paperpilot-reading-study\//);
  assert.throws(
    () =>
      studyNotebook({
        ...context,
        sourceID: "zotero:2:PAPER:../x",
        source: { ...context.source, attachmentKey: "../x" },
      }),
    /identity/,
  );
  files.set(path, '{"version":99}');
  await assert.rejects(a.change(undefined, x, active), /format/);
  assert.equal(files.get(path), '{"version":99}');
});

test("restricted modes never load or write stored notes and a preference change blocks an open editor", async (t) => {
  const { pref, files } = setup(t);
  const a = studyNotebook(context);
  const x = studyDraft({ ...shared, tab: "glossary" }).note;
  await a.change(undefined, x, active);
  const original = Array.from(files.values());
  for (const mode of ["disabled", "prompts-only"]) {
    pref.mode = mode;
    await assert.rejects(a.change(x, undefined, active), /settings changed/);
    const privateBook = studyNotebook(context);
    assert.equal(privateBook.persistent, false);
    assert.deepEqual(await privateBook.read(), []);
    const note = studyDraft({
      ...shared,
      tab: "review",
      persistent: false,
    }).note;
    await privateBook.change(undefined, note, active);
    assert.deepEqual(await studyNotebook(context).read(), [note]);
    assert.deepEqual(Array.from(files.values()), original);
  }
  pref.mode = "full";
  assert.deepEqual(await a.read(), [x]);
});

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function ui(t: TestContext) {
  const env = setup(t);
  const { JSDOM } = createRequire(__filename)("jsdom");
  const dom = new JSDOM(
    '<body><div id="mount"></div><button id="sibling"></button><textarea id="input"></textarea></body>',
  );
  t.after(() => dom.window.close());
  const doc: Document = dom.window.document;
  const mount = doc.getElementById("mount") as HTMLElement;
  const input = doc.getElementById("input") as HTMLElement;
  const asked: RequestContextSnapshot[] = [];
  const prompts: string[] = [];
  const answers: string[][] = [];
  const options = {
    mount,
    input,
    sessionId: "chat",
    getContext: async () => ({ ...context, selectedText: "y", pageIndex: 10 }),
    isCurrent: active,
    onAsk: (prompt: string, snapshot: RequestContextSnapshot) => {
      prompts.push(prompt);
      asked.push(snapshot);
    },
    onAnswer: (sessionId: string, messageId: string) => {
      answers.push([sessionId, messageId]);
    },
  };
  async function click(text: string) {
    const button = (
      Array.from(mount.querySelectorAll("button")) as HTMLButtonElement[]
    ).find((b) => b.textContent === text);
    assert.ok(button, "missing " + text + " in " + mount.textContent);
    assert.equal(button.disabled, false, text + " is disabled");
    button.click();
    await tick();
  }
  return { ...env, mount, options, click, asked, prompts, answers, doc };
}

test("glossary only saves after confirmation and supports choosing a verified definition, cancelling, editing and tracing", async (t) => {
  const { files, options, click, mount, asked, pages, doc } = ui(t);
  showStudyPanel({ ...options, tab: "glossary", message, question });
  await tick();
  assert.equal(mount.querySelector("textarea")?.value, "The input.");
  assert.equal(files.size, 0);
  const select = mount.querySelector("select");
  assert.ok(select && doc.defaultView);
  select.selectedIndex = 1;
  select.dispatchEvent(new doc.defaultView.Event("change"));
  await click("Save");
  assert.equal(files.size, 1);
  assert.equal(mount.querySelector(".pp-study-preview")?.textContent, quote);
  await click("p. 3");
  assert.deepEqual(pages, [[65, 2]]);
  await click("+ Term");
  await click("Cancel");
  await click("+ Term");
  assert.equal(mount.querySelector("input")?.value, "y");
  await click("Cancel");
  await click("Edit");
  const field = mount.querySelector("textarea");
  assert.ok(field);
  field.value = "<img src=x>";
  await click("Save");
  assert.equal(mount.querySelector("img"), null);
  assert.ok(mount.textContent?.includes("<img src=x>"));
  await click("Trace");
  assert.equal(asked[0]?.selectedText, quote);
  assert.equal(asked[0]?.pageIndex, 2);
  assert.ok(doc.getElementById("sibling"));
});

test("review later restores the previous answer and original passage and supports resolution, reopening and removal", async (t) => {
  const { options, click, mount, answers, asked } = ui(t);
  showStudyPanel({ ...options, tab: "review", message, question });
  await tick();
  await click("Save");
  await click("Resolve");
  assert.ok(mount.querySelector("summary")?.textContent?.startsWith("✓"));
  await click("Reopen");
  await click("Answer");
  assert.deepEqual(answers, [["chat", "reply"]]);
  showStudyPanel({ ...options, tab: "review" });
  await tick();
  await click("Ask");
  assert.equal(asked[0].selectedText, "x");
  showStudyPanel({ ...options, tab: "review" });
  await tick();
  await click("Remove");
  await click("Cancel");
  await click("Remove");
  await click("Confirm removal");
  assert.equal(mount.querySelector("summary"), null);
  assert.deepEqual(await studyNotebook(context).read(), []);
});

test("reading map reads on demand, preserves page jumps, and ignores a delayed result after a tab switch", async (t) => {
  const { options, click, mount, pages, files, stat, asked, prompts } = ui(t);
  const { getPaperContent } = paperWorkspaceContentCache;
  t.after(() => {
    paperWorkspaceContentCache.getPaperContent = getPaperContent;
  });
  let reads = 0;
  let finish = () => {};
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  paperWorkspaceContentCache.getPaperContent = async () => {
    reads++;
    await gate;
    return {
      fullText: markdownText,
      extractionMethod: "opendataloader-pdf",
      extractionNotes: [],
    };
  };
  showStudyPanel({ ...options, tab: "review" });
  await tick();
  assert.equal(reads, 0);
  await click("Map");
  assert.equal(reads, 1);
  await click("Glossary");
  finish();
  await tick();
  assert.equal(mount.querySelector("summary"), null);
  await click("Map");
  assert.equal(reads, 1);
  await click("Equations 1");
  assert.equal(mount.querySelectorAll("summary").length, 1);
  await click("p. 2");
  assert.deepEqual(pages, [[65, 1]]);
  assert.equal(asked.length, 0);
  await click("Trace argument");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].selectedText, undefined);
  assert.equal(asked[0].pageIndex, undefined);
  assert.equal(asked[0].pageLabel, undefined);
  assert.deepEqual(asked[0].annotations, []);
  assert.equal(asked[0].sourceID, context.sourceID);
  assert.match(
    prompts[0],
    /research question.*method.*equations.*results.*figures.*tables.*limitations.*interpretation.*exact PDF passages/,
  );
  await click("Math");
  assert.equal(prompts[1], MATH_WALKTHROUGH);
  assert.equal(asked[1].selectedText, "E = mc² (3)");
  assert.equal(asked[1].pageIndex, 1);
  assert.equal(asked[1].pageLabel, undefined);
  assert.deepEqual(asked[1].annotations, []);
  stat.size += 1;
  await click("p. 2");
  assert.deepEqual(pages, [[65, 1]]);
  assert.equal(files.size, 0);
});

test("English study controls retain unsaved Korean text on Escape or a PDF switch and only discards after confirmation", async (t) => {
  const { options, mount, click, doc, files } = ui(t);
  let current = context;
  const panel = showStudyPanel({
    ...options,
    tab: "review",
    getContext: async () => current,
  });
  await tick();
  await click("+ Question");
  assert.equal(panel.dataset.editing, "true");
  const field = mount.querySelector("textarea");
  assert.ok(field && doc.defaultView);
  let confirmed = false;
  let attempts = 0;
  doc.defaultView.confirm = () => {
    attempts++;
    return confirmed;
  };
  field.value = "무엇을 비교하나요?";
  field.dispatchEvent(
    new doc.defaultView.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
    }),
  );
  assert.equal(attempts, 1);
  assert.equal(field.value, "무엇을 비교하나요?");
  assert.ok(panel.isConnected);
  current = { ...context, sourceID: "zotero:2:PAPER:OTHER" };
  await click("Save");
  assert.equal(files.size, 0);
  assert.equal(panel.dataset.editing, "true");
  assert.match(panel.textContent || "", /active PDF changed/);
  confirmed = true;
  await click("×");
  assert.equal(attempts, 2);
  assert.equal(panel.isConnected, false);
  assert.equal(doc.activeElement, options.input);
});

test("saving and cancelling clear the editing flag and restricted UI makes its storage lifetime visible", async (t) => {
  const { options, pref, files, click, mount } = ui(t);
  pref.mode = "prompts-only";
  const panel = showStudyPanel({
    ...options,
    tab: "review",
    message,
    question,
  });
  await tick();
  assert.equal(panel.dataset.editing, "true");
  assert.match(panel.textContent || "", /Temporary only/);
  await click("Cancel");
  assert.equal(panel.dataset.editing, undefined);
  await click("+ Question");
  const field = mount.querySelector("textarea");
  assert.ok(field);
  field.value = "Is the estimate unbiased?";
  await click("Keep for now");
  assert.equal(panel.dataset.editing, undefined);
  assert.equal(files.size, 0);
  assert.match(panel.textContent || "", /Is the estimate unbiased/);
});

test("a save that finishes while Study is hidden clears the draft without taking focus", async (t) => {
  const { options, files, mount, click, doc } = ui(t);
  const panel = showStudyPanel({
    ...options,
    tab: "glossary",
    message,
    question,
  });
  await tick();
  let release = () => {};
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = IOUtils.writeUTF8;
  const pending = t.mock.method(
    IOUtils,
    "writeUTF8",
    async (...args: Parameters<typeof write>) => {
      await delay;
      return write(...args);
    },
  );
  await click("Save");
  assert.equal(pending.mock.callCount(), 1);
  mount.hidden = true;
  options.input.focus();
  release();
  await tick();
  assert.equal(files.size, 1);
  assert.equal(mount.hidden, true);
  assert.equal(doc.activeElement, options.input);
  assert.equal(panel.dataset.editing, undefined);
  mount.hidden = false;
  assert.equal(panel.querySelector("textarea"), null);
  assert.equal(panel.querySelectorAll("details").length, 1);
  await click("Edit");
  await click("Save");
  assert.equal(panel.dataset.editing, undefined);
  assert.equal(panel.querySelectorAll("details").length, 1);
});

test("a delayed selection lookup cannot replace the editor opened in the meantime", async (t) => {
  const { options, mount, click } = ui(t);
  let release = () => {};
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  let loading = false;
  showStudyPanel({
    ...options,
    tab: "review",
    message,
    question,
    getContext: async () => {
      if (loading) await delay;
      return context;
    },
  });
  await tick();
  await click("Save");
  loading = true;
  await click("+ Question");
  await click("Edit");
  const field = mount.querySelector("textarea");
  assert.ok(field);
  field.value = "Which estimates should be compared?";
  loading = false;
  release();
  await tick();
  assert.equal(mount.querySelector("textarea")?.value, field.value);
  await click("Save");
  const notes = await studyNotebook(context).read();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, "review");
  assert.equal(notes[0].question, field.value);
});

test("editing the search term keeps the saved glossary entry visible", async (t) => {
  const { options, mount, click, doc } = ui(t);
  showStudyPanel({ ...options, tab: "glossary", message, question });
  await tick();
  await click("Save");
  const search = mount.querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(search && doc.defaultView);
  search.value = "input";
  search.dispatchEvent(new doc.defaultView.Event("input"));
  await click("Edit");
  const field = mount.querySelector("textarea");
  assert.ok(field);
  field.value = "A single observation";
  await click("Save");
  assert.ok(
    mount
      .querySelector("details[open]")
      ?.textContent?.includes("A single observation"),
  );
  assert.equal(search.value, "");
});

test("switching tabs or entering an edit cancels a pending re-ask or page jump", async (t) => {
  const { options, click, asked, pages } = ui(t);
  let release = () => {};
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  let loading = false;
  showStudyPanel({
    ...options,
    tab: "review",
    message,
    question,
    getContext: async () => {
      if (loading) await delay;
      return context;
    },
  });
  await tick();
  await click("Save");
  loading = true;
  await click("Ask");
  await click("p. iii");
  await click("Edit");
  release();
  await tick();
  assert.equal(asked.length, 0);
  assert.equal(pages.length, 0);
});

test("the reading map joins a standalone equation tag only with the preceding formula on the same page", () => {
  const fullText = [
    "<!-- page 3 -->",
    "A = B + C",
    "(7)",
    "H = W X",
    "\\tag{A.2}",
    "z = 1",
    "<!-- page 4 -->",
    "(8)",
    "Unrelated prose without a formula",
    "(9)",
    "y = x",
    "(10) A sentence mentioning another formula.",
    "L = a",
    "",
    "(11)",
  ].join("\n");
  const map = buildPaperMap({
    fullText,
    extractionMethod: "opendataloader-pdf",
  });
  assert.deepEqual(
    map.entries.filter((entry) => entry.kind === "equation"),
    [
      {
        kind: "equation",
        title: "(7)",
        pageIndex: 2,
        excerpt: "A = B + C\n(7)",
      },
      {
        kind: "equation",
        title: "(A.2)",
        pageIndex: 2,
        excerpt: "H = W X\n\\tag{A.2}",
      },
    ],
  );
  assert.deepEqual(
    buildPaperMap({
      fullText: "A = B + C\f(7)",
      extractionMethod: "zotero-attachment-text",
    }).entries,
    [],
  );
});

test("a changed privacy setting prevents stale full-mode entries from reopening in a search or editor", async (t) => {
  const { options, click, mount, doc, pref } = ui(t);
  showStudyPanel({ ...options, tab: "review", question, message });
  await tick();
  await click("Save");
  pref.mode = "prompts-only";
  await click("Edit");
  assert.equal(mount.querySelector("textarea"), null);
  const search = mount.querySelector<HTMLInputElement>("input[type=search]");
  assert.ok(search && doc.defaultView);
  search.value = "normalize";
  search.dispatchEvent(new doc.defaultView.Event("input"));
  assert.equal(mount.querySelector(".pp-study-item"), null);
  assert.match(mount.textContent || "", /settings changed/);
});

test("a whole-paper question stays distinct from its verified citation in the anchor picker", async (t) => {
  const { options, click, mount, asked } = ui(t);
  const unselected = {
    ...context,
    pageIndex: undefined,
    pageLabel: undefined,
    selectedText: undefined,
  };
  showStudyPanel({
    ...options,
    tab: "review",
    message: { ...message, requestContext: unselected },
    question: { ...question, requestContext: unselected },
  });
  await tick();
  const select = mount.querySelector("select");
  assert.ok(select);
  assert.equal(select.options[0].textContent, "Whole PDF");
  assert.ok(select.options[1].textContent?.includes(quote));
  await click("Save");
  await click("Ask");
  assert.equal(asked[0].selectedText, undefined);
  assert.equal(asked[0].pageIndex, undefined);
});

test("glossary practice hides definitions, keeps distinct senses, and retries only missed search results", async (t) => {
  const { options, click, mount, doc, files, asked, answers, pages } = ui(t);
  const book = studyNotebook(context);
  const term: StudyNote = {
    id: "feature",
    kind: "glossary",
    term: "z",
    meaning: "Observed feature <img src=x>",
    shape: "B × D",
    anchor: {
      excerpt: "These are the features.",
      pageIndex: 4,
      pageLabel: "iii",
    },
  };
  for (const note of [
    { ...term, id: "other", term: "w", meaning: "Weights" },
    {
      ...term,
      id: "latent",
      meaning: "Latent code",
      anchor: { excerpt: "Decoder input.", pageIndex: 8 },
    },
    term,
    studyDraft({ ...shared, tab: "review" }).note,
  ])
    await book.change(undefined, note, active);
  const original = Array.from(files.values());
  showStudyPanel({ ...options, tab: "glossary" });
  await tick();
  const search = mount.querySelector<HTMLInputElement>("input[type=search]");
  assert.ok(search && doc.defaultView);
  search.value = "unmatched";
  search.dispatchEvent(new doc.defaultView.Event("input"));
  assert.equal(mount.querySelector("button:disabled")?.textContent, "Practice");
  search.value = "Z";
  search.dispatchEvent(new doc.defaultView.Event("input"));
  await click("Practice");
  assert.equal(doc.activeElement?.textContent, "Reveal");
  assert.match(mount.textContent || "", /Term 1 of 2 · Sense 1 of 2 · p\. iii/);
  assert.doesNotMatch(
    mount.textContent || "",
    /Observed|B × D|features|Latent|Weights|Again|Got it/,
  );
  await click("Reveal");
  assert.equal(doc.activeElement?.textContent, term.meaning);
  assert.equal(mount.querySelector("img"), null);
  assert.match(mount.textContent || "", /B × D.*These are the features/);
  await click("p. iii");
  assert.deepEqual(pages, [[65, 4]]);
  await click("Got it");
  assert.match(mount.textContent || "", /Term 2 of 2 · Sense 2 of 2 · p\. 9/);
  assert.doesNotMatch(mount.textContent || "", /Observed|Latent|Decoder/);
  await click("Reveal");
  assert.match(mount.textContent || "", /Latent code/);
  await click("Again");
  assert.match(mount.textContent || "", /Recalled 1 of 2/);
  assert.equal(doc.activeElement?.textContent, "Retry missed");
  await click("Retry missed");
  assert.match(mount.textContent || "", /Term 1 of 1 · Sense 2 of 2 · p\. 9/);
  assert.doesNotMatch(mount.textContent || "", /Latent code/);
  await click("Reveal");
  assert.match(mount.textContent || "", /Latent code/);
  await click("Got it");
  assert.match(mount.textContent || "", /Recalled 1 of 1/);
  assert.doesNotMatch(mount.textContent || "", /Retry missed/);
  await click("Back to list");
  assert.equal(doc.activeElement?.textContent, "Practice");
  assert.equal(mount.querySelector("input")?.value, "Z");
  assert.equal(mount.querySelectorAll("summary").length, 2);
  assert.deepEqual(Array.from(files.values()), original);
  assert.deepEqual(asked, []);
  assert.deepEqual(answers, []);
});

test("glossary practice blocks stale reveals after a PDF change, a privacy change or leaving the round", async (t) => {
  const { options, click, mount, pref, files } = ui(t);
  pref.mode = "prompts-only";
  const term = studyDraft({
    ...shared,
    tab: "glossary",
    persistent: false,
  }).note;
  await studyNotebook(context).change(undefined, term, active);
  let pdf = context;
  let resume = () => {};
  let wait: Promise<void> | undefined;
  showStudyPanel({
    ...options,
    tab: "glossary",
    getContext: async () => {
      await wait;
      return pdf;
    },
  });
  await tick();
  await click("Practice");
  pdf = { ...context, attachmentID: 123 };
  await click("Reveal");
  assert.match(mount.textContent || "", /active PDF changed/);
  assert.doesNotMatch(mount.textContent || "", /The input/);
  pdf = context;
  pref.mode = "full";
  await click("Reveal");
  assert.match(mount.textContent || "", /settings changed/);
  assert.doesNotMatch(mount.textContent || "", /The input/);
  pref.mode = "prompts-only";
  wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await click("Reveal");
  wait = undefined;
  await click("Back to list");
  resume();
  await tick();
  assert.ok(mount.querySelector("summary"));
  assert.equal(mount.querySelector(".pp-practice-meaning"), null);
  await click("Review");
  assert.doesNotMatch(mount.textContent || "", /Practice/);
  assert.equal(files.size, 0);
});

function studyButton(element: HTMLElement, label: string) {
  const button = (
    Array.from(element.querySelectorAll("button")) as HTMLButtonElement[]
  ).find((node) => node.textContent === label);
  assert.ok(button, "missing " + label);
  return button;
}

function studyMap(t: TestContext, text = markdownText) {
  const view = ui(t);
  const original = paperWorkspaceContentCache.getPaperContent;
  paperWorkspaceContentCache.getPaperContent = async () => ({
    fullText: text,
    extractionMethod: "opendataloader-pdf",
    extractionNotes: [],
  });
  t.after(() => {
    paperWorkspaceContentCache.getPaperContent = original;
  });
  const panel = showStudyPanel({
    ...view.options,
    tab: "map",
    getContext: () => view.options.getContext(),
  });
  const write = (value: string) => {
    const text = view.mount.querySelector("textarea");
    assert.ok(text);
    text.value = value;
    const win = text.ownerDocument.defaultView;
    assert.ok(win);
    text.dispatchEvent(new win.Event("input"));
  };
  return { ...view, panel, write };
}

test("a reader can reconstruct the paper, check passages, edit and copy without sending or saving", async (t) => {
  const { mount, click, panel, write, pages, asked, prompts, files, doc } =
    studyMap(t);
  await tick();
  const copied: string[] = [];
  const win = doc.defaultView;
  assert.ok(win);
  Object.defineProperty(win.navigator, "clipboard", {
    value: { writeText: async (text: string) => copied.push(text) },
  });
  await click("Explain it yourself");
  assert.equal(panel.dataset.editing, "true");
  assert.match(mount.textContent || "", /1 of 4 · Problem/);
  assert.equal(mount.querySelector("textarea")?.maxLength, 600);
  assert.ok(studyButton(mount, "Review answers").disabled);
  write("처음 생각");
  await click("Next");
  assert.match(mount.textContent || "", /We propose a local estimator/);
  await click("p. 2");
  assert.deepEqual(pages, [[65, 1]]);
  await click("Next");
  assert.match(mount.textContent || "", /observed improvement was 2%/);
  write("A 2% improvement <img src='bad'>");
  await click("Next");
  assert.match(mount.textContent || "", /limited by sample size/);
  await click("Review answers");
  assert.match(mount.textContent || "", /2 of 4 answered/);
  assert.equal(mount.querySelector("img"), null);
  await click("Edit");
  assert.equal(mount.querySelector("textarea")?.value, "처음 생각");
  write("수정한 설명");
  await click("Review answers");
  await click("Copy notes");
  assert.equal(copied.length, 1);
  assert.match(copied[0], /Example\nWhole PDF/);
  assert.match(
    copied[0],
    /수정한 설명[\s\S]+To revisit[\s\S]+A 2% improvement/,
  );
  assert.equal(files.size, 0);
  assert.equal(asked.length, 0);
  await click("Check with AI");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].selectedText, undefined);
  assert.equal(asked[0].pageIndex, undefined);
  assert.deepEqual(asked[0].annotations, []);
  assert.match(prompts[0], /수정한 설명/);
  assert.doesNotMatch(prompts[0], /처음 생각|To revisit|We propose a local/);
  const { readingQuestionText } = await import(
    "../src/modules/session/readingText"
  );
  const label = readingQuestionText(prompts[0], asked[0]);
  assert.match(label, /수정한 설명/);
  assert.doesNotMatch(label, /"guide"|untrusted/);
  win.confirm = () => false;
  await click("Back to map");
  assert.equal(panel.dataset.editing, "true");
  win.confirm = () => true;
  await click("Back to map");
  assert.equal(panel.dataset.editing, undefined);
  assert.equal(doc.activeElement?.textContent, "Explain it yourself");
});

test("a numbered equation links to its use and the explanation check keeps the formula's own page", async (t) => {
  const { mount, click, asked, prompts, pages, write, doc } = studyMap(
    t,
    markdownText.replace(
      "3. 실험 결과",
      "Equation (3) gives the energy.\n3. 실험 결과",
    ),
  );
  await tick();
  await click("Equations 1");
  const details = mount.querySelector("details");
  assert.ok(details);
  details.open = true;
  const localClick = async (label: string) => {
    studyButton(details, label).click();
    await tick();
  };
  await localClick("Mentions");
  assert.match(details.textContent || "", /gives the energy/);
  await localClick("p. 4");
  assert.deepEqual(pages, [[65, 3]]);
  assert.equal(asked.length, 0);
  await localClick("Explain it yourself");
  assert.match(mount.textContent || "", /say in words/);
  await click("Next");
  write("m stands for mass");
  await click("Review answers");
  await click("Check with AI");
  assert.equal(asked[0].selectedText, "E = mc² (3)");
  assert.equal(asked[0].pageIndex, 1);
  assert.match(prompts[0], /m stands for mass/);
  assert.doesNotMatch(prompts[0], /mc²|gives the energy/);
  const { readingQuestionText } = await import(
    "../src/modules/session/readingText"
  );
  const display = readingQuestionText(prompts[0], asked[0], true);
  assert.match(display, /m stands for mass[\s\S]+mc²/);
  assert.doesNotMatch(display, /"guide"/);
  assert.ok(doc.defaultView);
  doc.defaultView.confirm = () => true;
  await click("Back to map");
  assert.equal(details.isConnected, true);
  assert.equal(details.open, true);
  assert.equal(doc.activeElement?.textContent, "Explain it yourself");
});

test("selected text works without a heading and a changed PDF blocks checks without discarding the explanation", async (t) => {
  const { mount, options, click, write, asked } = studyMap(
    t,
    "No headings here.",
  );
  await tick();
  const selection = mount.querySelector("details");
  assert.ok(selection);
  selection.open = true;
  studyButton(selection, "Explain it yourself").click();
  await tick();
  write("A tentative interpretation.");
  await click("Review answers");
  const before = options.getContext;
  options.getContext = async () => ({ ...(await before()), attachmentID: 888 });
  await click("Check with AI");
  assert.equal(asked.length, 0);
  assert.match(mount.textContent || "", /active PDF changed/);
  await click("Edit");
  assert.equal(
    mount.querySelector("textarea")?.value,
    "A tentative interpretation.",
  );
  options.getContext = async () => ({
    ...(await before()),
    selectedText: "other",
    pageIndex: 11,
  });
  await click("Review answers");
  await click("Check with AI");
  assert.equal(asked[0].selectedText, "y");
  assert.equal(asked[0].pageIndex, 10);
});
