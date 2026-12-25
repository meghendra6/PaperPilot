import * as assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { buildReaderActionQuestion } from "../src/modules/readerActionPrompt";
import * as requestContext from "../src/modules/context/requestContext";
import type { RequestContextSnapshot } from "../src/modules/context/requestContext";
import type { MessageRecord } from "../src/modules/message/types";
import type { PaperSession } from "../src/modules/session/types";
import {
  createToolsToggle,
  followUpSource,
  openReadingPage,
  readingCheckpoint,
  readingFollowUps,
  readingQuestionLabel,
  showReadingPanel,
} from "../src/modules/ui/reading";

const snapshot: RequestContextSnapshot = {
  sourceID: "zotero:1:PAPER:PDFB",
  source: {
    libraryID: 1,
    itemKey: "PAPER",
    attachmentKey: "PDFB",
    standaloneAttachment: false,
  },
  itemID: 1,
  attachmentID: 22,
  paperTitle: "Paper",
  contentFingerprint: "file-B",
  capturedAt: "2026-10-01T00:00:00Z",
  annotations: [
    {
      key: "HIGHLIGHT",
      quote: "A claim",
      comment: "My interpretation",
      kind: "highlight",
      pageIndex: 0,
      pageLabel: "i",
      sourceID: "zotero:1:PAPER:PDFB",
    },
  ],
  warnings: [],
};
const session: PaperSession = {
  itemID: 1,
  sessionId: "session-B",
  threadTitle: "Test",
  mode: "claude_code",
  createdAt: snapshot.capturedAt,
  updatedAt: snapshot.capturedAt,
  summary: {
    author: "model",
    text: "A recap",
    createdAt: snapshot.capturedAt,
    basedOnMessageId: "answer",
    sourceFingerprint: "file-B",
  },
};
const question: MessageRecord = {
  role: "user",
  text: "Why?",
  sourceMode: "claude_code",
  status: "done",
  id: "question",
  turnId: "turn",
  createdAt: snapshot.capturedAt,
  request: {
    question: "Why?",
    responseLength: "short",
    requestContext: snapshot,
  },
};
const answer: MessageRecord = {
  role: "assistant",
  text: "Answer",
  status: "done",
  id: "answer",
  turnId: "turn",
  createdAt: snapshot.capturedAt,
  sourceMode: "claude_code",
  requestContext: snapshot,
};

test("the reader starts compact and reveals both tools and their resize handle", () => {
  class Toggle extends EventTarget {
    classList = { add() {} };
    expanded?: string;
    setAttribute(name: string, value: string) {
      if (name === "aria-expanded") this.expanded = value;
    }
  }
  const node = new Toggle();
  const stack = {} as HTMLElement;
  const resize = {} as HTMLElement;
  const { setOpen } = createToolsToggle(
    { createElement: () => node } as unknown as Document,
    stack,
    resize,
  );
  assert.deepEqual(
    [stack.hidden, resize.hidden, node.expanded],
    [true, true, "false"],
  );
  node.dispatchEvent(new Event("click"));
  assert.deepEqual(
    [stack.hidden, resize.hidden, node.expanded],
    [false, false, "true"],
  );
  setOpen(true);
  assert.equal(stack.hidden, false);
  node.dispatchEvent(new Event("click"));
  assert.equal(stack.hidden, true);
});

test("reading keeps page zero and a real quote, without treating the annotation comment as paper text", async () => {
  const last = readingCheckpoint(session, [question, answer], true);
  assert.ok(last);
  assert.equal(last.passage, "A claim");
  assert.equal(last.pageLabel, "i");
  assert.equal(last.answerID, "answer");
  assert.equal(last.summary, "A recap");
  const opened: number[][] = [];
  const open = async (id: number, index: number) => opened.push([id, index]);
  const validate = async (context: RequestContextSnapshot) => {
    assert.equal(context, snapshot);
  };
  await openReadingPage(last, () => true, open, validate);
  await openReadingPage(last, () => false, open, validate);
  await assert.rejects(
    openReadingPage(
      last,
      () => true,
      open,
      async () => {
        throw new Error("PDF changed");
      },
    ),
    /changed/,
  );
  assert.deepEqual(opened, [[22, 0]]);
});

test("closing Resume cancels a page jump still validating the PDF", async (t) => {
  const { JSDOM } = createRequire(__filename)("jsdom");
  const dom = new JSDOM("<main></main><textarea></textarea>");
  t.after(() => dom.window.close());
  const doc: Document = dom.window.document;
  const mount = doc.querySelector("main");
  const input = doc.querySelector("textarea");
  const checkpoint = readingCheckpoint(session, [question, answer], true);
  assert.ok(mount && input && checkpoint);
  let release = () => {};
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const validate = t.mock.method(
    requestContext,
    "assertRequestContextCurrent",
    () => delay,
  );
  const onPage = t.mock.fn(async () => {});
  const panel = showReadingPanel({
    mount,
    input,
    checkpoint,
    isCurrent: () => true,
    onPage,
    onAnswer: () => {},
  });
  const go = panel.querySelector<HTMLButtonElement>(
    ".pp-reading-actions button",
  );
  const close = panel.querySelector<HTMLButtonElement>(":scope > button");
  assert.ok(go && close);
  go.click();
  assert.equal(validate.mock.callCount(), 1);
  close.click();
  assert.equal(panel.isConnected, false);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(onPage.mock.callCount(), 0);
});

test("a different source, disabled assistant history, a missing turn or a failed answer cannot supply a recap", () => {
  const messages = [question, answer];
  assert.equal(readingCheckpoint(session, messages, false)?.summary, undefined);
  assert.equal(
    readingCheckpoint(session, [question], true)?.summary,
    undefined,
  );
  assert.equal(
    readingCheckpoint({ ...session, itemID: 7 }, messages, true),
    undefined,
  );
  for (const patch of [
    { contentFingerprint: "new" },
    { sourceID: "zotero:1:PAPER:PDFA" },
  ]) {
    const stale = readingCheckpoint(
      session,
      [question, { ...answer, requestContext: { ...snapshot, ...patch } }],
      true,
    );
    assert.equal(stale?.answerID, undefined);
    assert.equal(stale?.summaryAnswer, undefined);
    assert.equal(stale?.summary, undefined);
  }
  const failed = readingCheckpoint(
    session,
    [question, { ...answer, status: "error" }],
    true,
  );
  assert.equal(failed?.answerID, undefined);
  assert.equal(failed?.summaryAnswer, undefined);
  assert.equal(failed?.summary, undefined);
  const noPage = readingCheckpoint(
    session,
    [
      {
        ...question,
        request: undefined,
        requestContext: { ...snapshot, annotations: [], pageIndex: -1 },
      },
    ],
    true,
  );
  assert.equal(noPage?.pageIndex, undefined);
  assert.equal(
    readingCheckpoint(
      session,
      [...messages, { ...question, request: undefined }],
      true,
    ),
    undefined,
  );
});

test("an unanswered or failed turn keeps summarization available only for the same PDF", () => {
  const next = { ...question, id: "next", turnId: "next", text: "How?" };
  const other = {
    ...answer,
    id: "other",
    turnId: "other",
    requestContext: { ...snapshot, sourceID: "zotero:1:PAPER:PDFA" },
  };
  const failed: MessageRecord = {
    ...answer,
    id: "failed",
    turnId: "next",
    status: "error",
  };
  const messages = [question, answer, other, next];
  for (const turns of [messages, [...messages, failed]]) {
    const last = readingCheckpoint(session, turns, true);
    assert.equal(last?.question, "How?");
    assert.equal(last?.answerID, undefined);
    assert.equal(last?.summaryAnswer, answer);
    assert.equal(last?.summary, "A recap");
  }
});

test("malformed saved selections keep the original question without follow-ups or page actions", () => {
  const explain = buildReaderActionQuestion("explain").question;
  for (const patch of [
    { annotations: [null] },
    { annotations: [{ quote: "quote" }] },
    { annotations: [{ quote: 1, comment: "" }] },
    { selectedText: 42 },
  ]) {
    const saved = {
      ...snapshot,
      ...patch,
    } as unknown as RequestContextSnapshot;
    assert.equal(readingQuestionLabel(explain, saved), explain);
    assert.deepEqual(readingFollowUps(explain, saved), []);
    const user = { ...question, request: undefined, requestContext: saved };
    assert.equal(readingCheckpoint(session, [user, answer], true), undefined);
    const invalidAnswer = { ...answer, requestContext: saved };
    assert.equal(
      readingCheckpoint(session, [question, invalidAnswer], true)
        ?.summaryAnswer,
      undefined,
    );
  }
});

test("one-click explanations and their follow-ups require a passage and never repeat the same option", () => {
  const explain = buildReaderActionQuestion("explain").question;
  assert.equal(
    readingQuestionLabel(explain, snapshot),
    "Explain · p. i\n“A claim”",
  );
  assert.equal(readingQuestionLabel("Other", snapshot), "Other");
  assert.equal(
    readingQuestionLabel(explain, { ...snapshot, annotations: [] }),
    explain,
  );
  assert.ok(
    readingQuestionLabel(explain, {
      ...snapshot,
      selectedText: "a".repeat(2048),
    }).length < 230,
  );
  const actions = readingFollowUps(explain, snapshot);
  assert.deepEqual(
    actions.map(([label]) => label),
    ["Simpler", "Example", "Math", "Evidence", "Draw"],
  );
  for (const [, prompt] of actions) {
    assert.equal(readingFollowUps(prompt, snapshot).length, 4);
    assert.ok(
      !readingFollowUps(prompt, snapshot).some(([, text]) => text === prompt),
    );
  }
  assert.deepEqual(readingFollowUps("Custom question", snapshot), []);
  assert.deepEqual(
    readingFollowUps(explain, { ...snapshot, annotations: [] }),
    [],
  );
});

test("follow-ups keep the submitted selection and reject unrelated or unsuccessful exchanges", () => {
  const reply = {
    ...answer,
    requestContext: { ...snapshot, selectedText: "Later selection" },
  };
  assert.deepEqual(followUpSource(question, reply, 1), {
    question: "Why?",
    snapshot,
  });
  assert.equal(followUpSource(question, answer, 2), undefined);
  assert.equal(followUpSource(undefined, answer, 1), undefined);
  assert.equal(
    followUpSource(question, { ...answer, turnId: "other" }, 1),
    undefined,
  );
  assert.equal(
    followUpSource(question, { ...answer, status: "error" }, 1),
    undefined,
  );
  for (const patch of [
    { sourceID: "zotero:2:PAPER:PDFB" },
    { contentFingerprint: "replaced-file" },
    { attachmentID: 23 },
    { itemID: 2 },
    { sourceID: "" },
  ]) {
    const changed = { ...answer, requestContext: { ...snapshot, ...patch } };
    assert.equal(followUpSource(question, changed, 1), undefined);
  }
});
