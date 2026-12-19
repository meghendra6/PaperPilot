import { test } from "node:test";
import {
  buildReaderActionQuestion,
  readerActionGuidance,
} from "../src/modules/readerActionPrompt";
import * as assert from "node:assert/strict";
import { messageStore } from "../src/modules/message/messageStore";
import {
  buildRequestSelection,
  captureRequestContext,
  readRequestPaperContent,
  assertRequestContextCurrent,
  prepareRunInput,
  matchesRequestContentFingerprint,
} from "../src/modules/context/requestContext";

import {
  captureWorkflowContext,
  prepareWorkflowPaper,
} from "../src/modules/context/workflowSource";
import { buildCriticalReadOrientations } from "../src/modules/criticalRead/orientation";
import { buildCriticalReadStepPrompt } from "../src/modules/criticalRead/prompt";
import {
  buildInitialCriticalReadState,
  startCriticalRead,
} from "../src/modules/criticalRead/workflow";

function install() {
  const runtime = globalThis as any;
  const old = runtime.Zotero;
  const annotation = {
    id: 31,
    key: "NOTE_B",
    parentItemID: 22,
    annotationText: "PDF B selected quote",
    annotationComment: "My concern",
    annotationType: "highlight",
    annotationPageLabel: "iv",
    annotationPosition: JSON.stringify({ pageIndex: 3, rects: [[1, 2, 3, 4]] }),
  };
  const parent = {
    id: 1,
    key: "PAPER",
    libraryID: 1,
    isAttachment: () => false,
    getAttachments: () => [21, 22],
    getField: () => "Actual paper title",
    getCreators: () => [],
  };
  const pdf = (id: number, key: string, text: string) => ({
    id,
    key,
    libraryID: 1,
    parentItemID: 1,
    version: 1,
    getField: () => "",
    isAttachment: () => true,
    attachmentContentType: "application/pdf",
    getFilePathAsync: async () => `/test/${key}.pdf`,
    attachmentText: text,
    getAnnotations: () => (id === 22 ? [annotation] : []),
  });
  const a = pdf(21, "PDF_A", "PDF A text");
  const b = pdf(22, "PDF_B", "PDF B text");
  const items = new Map<number, any>([
    [1, parent],
    [21, a],
    [22, b],
  ]);
  runtime.Zotero = {
    Items: {
      getAsync: async (id: number) => items.get(id),
      get: (id: number) => items.get(id),
    },
    Prefs: { get: () => false },
  };
  return {
    a,
    b,
    annotation,
    restore: () => {
      runtime.Zotero = old;
    },
  };
}

test("request snapshot binds explicit PDF B and real annotations, never parent PDF A", async () => {
  const env = install();
  try {
    const context = await captureRequestContext({
      itemID: 1,
      attachmentID: 22,
      annotationIDs: ["NOTE_B"],
      pageIndex: 3,
      pageLabel: "iv",
    });
    assert.equal(context.sourceID, "zotero:1:PAPER:PDF_B");
    assert.equal(context.paperTitle, "Actual paper title");
    assert.equal(context.annotations[0].quote, "PDF B selected quote");
    assert.equal(context.annotations[0].comment, "My concern");
    assert.equal(context.pageIndex, 3);
    assert.equal(context.pageLabel, "iv");
    const result = await readRequestPaperContent(context);
    assert.equal(result.content.fullText, "PDF B text");
    env.b.version = 2;
    await assert.rejects(() => assertRequestContextCurrent(context), /changed/);
  } finally {
    env.restore();
  }
});

test("an annotation keeps its printed page in chat and workspace even if the live reader is elsewhere", async () => {
  const env = install();
  try {
    const reader = {
      itemID: 22,
      _state: { primaryViewStats: { pageIndex: 8, pageLabel: "9" } },
      _internalReader: {
        _lastView: {
          _selectionPopup: {
            annotation: {
              text: "Unrelated text",
              position: { pageIndex: 7 },
              pageLabel: "8",
            },
          },
        },
      },
    };
    const binding = { itemID: 1, attachmentID: 22, annotationIDs: ["NOTE_B"] };
    for (const context of [
      await captureRequestContext(binding),
      await captureRequestContext({ ...binding, reader }),
    ]) {
      const selection = buildRequestSelection(context);
      assert.equal(selection.pageIndex, 3);
      assert.equal(selection.pageLabel, "iv");
      assert.equal(selection.selectedText, env.annotation.annotationText);
      const { files } = await prepareRunInput({
        itemID: 1,
        sessionId: "selected-annotation",
        question: "Explain",
        requestContext: context,
        settings: { responseLanguage: "Korean" } as never,
        timings: { preparingAt: 0 },
      });
      const captured = JSON.parse(files["selection.json"]);
      assert.equal(captured.pageLabel, "iv");
      assert.equal(captured.pageIndex, 3);
      assert.equal(captured.pageNumber, 4);
      assert.doesNotMatch(files["selection.json"], /Unrelated text/);
      assert.equal(
        buildRequestSelection({ ...context, pageLabel: "" }).pageLabel,
        "iv",
      );
    }
    const whole = await captureRequestContext({
      itemID: 1,
      reader,
      selectedText: "",
    });
    assert.equal(whole.pageIndex, undefined);
    assert.equal(whole.pageLabel, undefined);
    const recorded = await captureRequestContext({
      itemID: 1,
      reader,
      selectedText: "Recorded",
      pageIndex: 3,
    });
    assert.equal(recorded.pageIndex, 3);
    assert.equal(recorded.pageLabel, undefined);
    reader._internalReader._lastView._selectionPopup.annotation.pageLabel = "";
    const live = await captureRequestContext({ itemID: 1, reader });
    assert.equal(live.pageIndex, 7);
    assert.equal(live.pageLabel, undefined);
  } finally {
    env.restore();
  }
});

test("request freshness admits version-only sync drift but rejects changed or unknown PDF metadata", async () => {
  const env = install();
  const runtime = globalThis as any;
  const oldIO = runtime.IOUtils;
  const dateModified = "2026-09-05 15:39:03";
  env.b.getField = () => dateModified;
  let stat = { size: 574982, lastModified: 1788622743528 };
  runtime.IOUtils = { exists: async () => true, stat: async () => stat };
  try {
    const context = await captureRequestContext({
      itemID: 1,
      attachmentID: 22,
    });
    const original = JSON.stringify(context);
    env.b.version += 5;
    await assertRequestContextCurrent(context);
    assert.equal(JSON.stringify(context), original);
    stat = { ...stat, size: stat.size + 1 };
    await assert.rejects(() => assertRequestContextCurrent(context), /changed/);
    stat = { size: 574982, lastModified: 1788622743529 };
    await assert.rejects(() => assertRequestContextCurrent(context), /changed/);
  } finally {
    runtime.IOUtils = oldIO;
    env.restore();
  }
  const saved = `577:574982:1788622743528:${dateModified}`;
  assert(
    matchesRequestContentFingerprint(
      `582:574982:1788622743528:${dateModified}`,
      saved,
    ),
  );
  for (const changed of [
    "582:574982:1788622743528:2026-09-06 15:39:03",
    `582:unknown:1788622743528:${dateModified}`,
    `582:574982:unknown:${dateModified}`,
    "582:574982:1788622743528:unknown",
    "582:574982:1788622743528:",
    `unknown:574982:1788622743528:${dateModified}`,
    `999999999999999999999999:574982:1788622743528:${dateModified}`,
    `582:574982:1788622743528:${dateModified}:extra`,
  ])
    assert.equal(
      matchesRequestContentFingerprint(changed, saved),
      false,
      changed,
    );
});

test("ambiguous parent, wrong paper and unavailable annotations fail before model input", async () => {
  const env = install();
  try {
    await assert.rejects(
      () => captureRequestContext({ itemID: 1, attachmentID: 999 }),
      /explicitly selected PDF/,
    );
    await assert.rejects(
      () => captureRequestContext({ itemID: 1 }),
      /exact PDF/,
    );
    await assert.rejects(
      () =>
        captureRequestContext({
          itemID: 1,
          attachmentID: 22,
          annotationIDs: ["MISSING"],
        }),
      /could not be read/,
    );
    env.b.parentItemID = 9;
    await assert.rejects(
      () => captureRequestContext({ itemID: 1, attachmentID: 22 }),
      /does not belong/,
    );
  } finally {
    env.restore();
  }
});

test("reader guidance reaches only selection chat and keeps the exact PDF, length and language", async () => {
  const env = install();
  try {
    const context = await captureRequestContext({
      itemID: 1,
      attachmentID: 22,
      annotationIDs: ["NOTE_B"],
    });
    const actions = ["explain", "trace-concept", "show-evidence"] as const;
    for (const [index, mode] of (
      ["codex_cli", "agy_cli", "claude_code"] as const
    ).entries()) {
      const question = buildReaderActionQuestion(actions[index]).question;
      const guidance = readerActionGuidance(question);
      assert.ok(guidance);
      const input = {
        itemID: 1,
        sessionId: "reading",
        question,
        requestContext: context,
        settings: { mode, model: "test", responseLanguage: "Korean" as const },
        responseLength: "short" as const,
        timings: { preparingAt: 1 },
      };
      const run = await prepareRunInput(input);
      assert.ok(run.promptPreview.includes(guidance));
      assert.match(run.promptPreview, /paperpilotChatVersion/);
      assert.match(run.promptPreview, /pp-draw/);
      assert.match(run.promptPreview, /Respond in Korean/);
      assert.match(run.promptPreview, /Response length: short/);
      assert.doesNotMatch(run.promptPreview, /PDF B selected quote|My concern/);
      assert.equal(
        JSON.parse(run.files["selection.json"]).selectedText,
        "PDF B selected quote",
      );
      assert.match(run.files["paper.md"], /PDF B text/);
      const silent = await prepareRunInput({
        ...input,
        includeConversation: false,
      });
      assert.ok(!silent.promptPreview.includes(guidance));
      assert.doesNotMatch(silent.promptPreview, /pp-draw/);
      assert.ok(
        !(
          await prepareRunInput({
            ...input,
            requestContext: { ...context, annotations: [] },
          })
        ).promptPreview.includes(guidance),
      );
    }
  } finally {
    env.restore();
  }
});

test("chat workspace continuity excludes sibling PDFs even if their fingerprints match", async () => {
  const env = install();
  const sessionId = "workspace-scope";
  try {
    const context = await captureRequestContext({
      itemID: 1,
      attachmentID: 22,
      annotationIDs: ["NOTE_B"],
    });
    for (const [text, snapshot] of [
      ["Selected", context],
      ["Other PDF", { ...context, sourceID: "zotero:1:PAPER:PDF_A" }],
      ["Earlier version", { ...context, contentFingerprint: "old" }],
    ] as const) {
      const message = {
        sourceMode: "codex_cli" as const,
        status: "done" as const,
        turnId: text,
        requestContext: snapshot,
      };
      messageStore.append(sessionId, { ...message, text, role: "user" });
      messageStore.append(sessionId, {
        ...message,
        text: "History off",
        role: "assistant",
      });
    }
    const result = await prepareRunInput({
      itemID: 1,
      sessionId,
      question: "Next?",
      requestContext: context,
      settings: {
        mode: "codex_cli",
        model: "test",
        responseLanguage: "English",
      },
      timings: { preparingAt: 1 },
    });
    const history = result.files["conversation-context.md"];
    assert.match(history, /Selected.*PDF B selected quote/s);
    assert.doesNotMatch(
      history,
      /Other PDF|Earlier version|My concern|History off/,
    );
  } finally {
    messageStore.clear(sessionId);
    env.restore();
  }
});

test("prebuilt project input cannot consult or inject a parent paper", async () => {
  const runtime = globalThis as any;
  const old = runtime.Zotero;
  runtime.Zotero = {
    Items: {
      getAsync: () => {
        throw new Error("Unexpected parent read");
      },
    },
  };
  try {
    const result = await prepareRunInput({
      itemID: 1,
      sessionId: "project",
      question: "Compare",
      settings: {
        mode: "claude_code",
        model: "sonnet",
        responseLanguage: "English",
      },
      timings: { preparingAt: 1 },
      prebuiltInput: {
        files: { "PROJECT_INDEX.md": "Read B", "papers/B.md": "PDF B only" },
        sourceIDs: ["B"],
        scopeFingerprint: "scope-b",
      },
    });
    assert.equal(
      (result.files as Record<string, string>)["papers/B.md"],
      "PDF B only",
    );
    assert.equal(
      (result.files as Record<string, string>)["paper.md"],
      undefined,
    );
    assert.deepEqual(result.sourceIDs, ["B"]);
    assert.match(result.files["CONTEXT_INDEX.md"], /papers\/B.md/);
  } finally {
    runtime.Zotero = old;
  }
});

test("snapshot ignores a different live reader and freezes selection before source awaits", async () => {
  const env = install();
  try {
    const annotation = {
      text: "submitted quote",
      position: { pageIndex: 2 },
      pageLabel: "iii",
    };
    const reader = {
      _item: { id: 21 },
      _internalReader: { _lastView: { _selectionPopup: { annotation } } },
    };
    const mismatched = await captureRequestContext({
      itemID: 1,
      attachmentID: 22,
      reader,
    });
    assert.equal(mismatched.selectedText, undefined);
    assert.equal(mismatched.pageIndex, undefined);
    reader._item.id = 22;
    const pending = captureRequestContext({
      itemID: 1,
      attachmentID: 22,
      reader,
    });
    annotation.text = "later quote";
    annotation.position.pageIndex = 8;
    const captured = await pending;
    assert.equal(captured.selectedText, "submitted quote");
    assert.equal(captured.pageIndex, 2);
  } finally {
    env.restore();
  }
});

test("removed PDF fails source revalidation even when metadata fingerprint is unchanged", async () => {
  const env = install();
  const runtime = globalThis as any;
  const oldIO = runtime.IOUtils;
  try {
    runtime.IOUtils = { exists: async () => true };
    const context = await captureRequestContext({
      itemID: 1,
      attachmentID: 22,
    });
    runtime.IOUtils.exists = async () => false;
    await assert.rejects(
      () => assertRequestContextCurrent(context),
      /file is unavailable/,
    );
    await assert.rejects(
      () => captureRequestContext({ itemID: 1, attachmentID: 22 }),
      /file is unavailable/,
    );
  } finally {
    runtime.IOUtils = oldIO;
    env.restore();
  }
});

test("a multi-page annotation question keeps all quotes but jumps to its first passage", async () => {
  const env = install();
  try {
    const note = { ...env.annotation, key: "NOTE", annotationText: " " };
    const later = {
      ...env.annotation,
      key: "LATER",
      annotationText: "Second passage",
      annotationPageLabel: "7",
      annotationPosition: JSON.stringify({ pageIndex: 10 }),
    };
    env.b.getAnnotations = () => [later, note, env.annotation];
    const context = await captureRequestContext({
      itemID: 1,
      attachmentID: 22,
      annotationIDs: ["NOTE", "NOTE_B", "LATER"],
    });
    const selection = buildRequestSelection(context);
    assert.deepEqual(selection.sourceTarget, {
      firstOfMany: true,
      selectedText: env.annotation.annotationText,
      pageIndex: 3,
      pageLabel: "iv",
    });
    assert.deepEqual(selection.nearbyQueries, [
      { text: env.annotation.annotationText, pageIndex: 3 },
      { text: later.annotationText, pageIndex: 10 },
    ]);
    const { files } = await prepareRunInput({
      itemID: 1,
      sessionId: "multiple-annotations",
      question: "Compare these passages",
      requestContext: context,
      settings: { responseLanguage: "Korean" } as never,
      timings: { preparingAt: 0 },
    });
    const captured = JSON.parse(files["selection.json"]);
    assert.equal(
      captured.selectedText,
      "PDF B selected quote\n\nSecond passage",
    );
    assert.equal(captured.pageIndex, undefined);
    assert.equal(captured.pageLabel, undefined);
    const explicit = buildRequestSelection({
      ...context,
      selectedText: "Explicit selection",
      pageIndex: 0,
    });
    assert.deepEqual(explicit.sourceTarget, {
      selectedText: "Explicit selection",
      pageIndex: 0,
      pageLabel: undefined,
      firstOfMany: false,
    });
  } finally {
    env.restore();
  }
});

test("annotation comments stay out of the selected text and nearby search", () => {
  const base = {
    sourceID: "zotero:1:ITEM:PDF",
    source: {} as never,
    itemID: 1,
    attachmentID: 2,
    paperTitle: "Paper",
    contentFingerprint: "fp",
    capturedAt: "2026-10-24T00:00:00.000Z",
    warnings: [],
  };
  const annotation = {
    key: "ANNOT1",
    quote: "The proposed gating unit reduces latency by 31% on the benchmark.",
    comment: "Is this measured on GPU or CPU?",
    pageIndex: 2,
    pageLabel: "3",
    sourceID: base.sourceID,
    kind: "highlight",
  };
  const selection = buildRequestSelection({
    ...base,
    annotations: [annotation],
  });
  assert.equal(selection.selectedText, annotation.quote);
  assert.deepEqual(selection.nearbyQueries, [
    { text: annotation.quote, pageIndex: 2 },
  ]);
  assert.equal(selection.pageIndex, 2);
  assert.equal(selection.pageLabel, "3");
  assert.match(selection.retrievalQueryText, /GPU or CPU/);

  const typed = buildRequestSelection({
    ...base,
    selectedText: "A real selection",
    pageIndex: 5,
    annotations: [annotation],
  });
  assert.equal(typed.selectedText, "A real selection");
  assert.deepEqual(typed.nearbyQueries, [
    { text: "A real selection", pageIndex: 5 },
  ]);
});

test("Critical Read uses the same second attachment for orientation, prompts and workspace files", async () => {
  const env = install();
  try {
    env.a.attachmentText = "Figure 1. Only in PDF A, a diagram of trees.";
    env.b.attachmentText =
      "Methods for rivers\nFigure 1. Only in PDF B, a map of rivers.\nResults for rivers";
    env.b.version = 37;
    const { content, sourceSnapshot } = await prepareWorkflowPaper(1, env.b.id);
    const orientations = buildCriticalReadOrientations(content);
    const state = startCriticalRead(buildInitialCriticalReadState());
    state.sourceSnapshot = sourceSnapshot;
    for (const id of [1, 4, 5] as const) {
      state.steps[id - 1].orientation = orientations[id];
    }
    assert.deepEqual(orientations[4]?.sourceLocations, ["Methods for rivers"]);
    assert.match(orientations[5]?.captions[0] ?? "", /Only in PDF B/);
    const question = buildCriticalReadStepPrompt({
      state,
      stepID: 1,
      readerInput: "Check figure 1.",
    });
    const requestContext = await captureWorkflowContext(1, sourceSnapshot);
    assert.equal(requestContext.selectedText, undefined);
    assert.equal(requestContext.pageIndex, undefined);
    assert.deepEqual(requestContext.annotations, []);
    const prepared = await prepareRunInput({
      itemID: 1,
      sessionId: "critical-read",
      question,
      requestContext,
      settings: {
        mode: "codex_cli",
        responseLanguage: "English",
        model: "test",
      },
      timings: { preparingAt: Date.now() },
      includeConversation: false,
    });
    assert.match(prepared.promptPreview, /Only in PDF B/);
    assert.doesNotMatch(prepared.promptPreview, /Only in PDF A/);
    assert.equal(
      JSON.parse(prepared.files["metadata.json"]).attachmentKey,
      "PDF_B",
    );
    assert.match(prepared.files["paper.md"], /Only in PDF B/);
  } finally {
    env.restore();
  }
});

test("Critical Read and Mastery refuse missing, ambiguous or changed workflow sources", async () => {
  const env = install();
  try {
    await assert.rejects(prepareWorkflowPaper(1), /Choose the exact PDF/);
    await assert.rejects(
      captureWorkflowContext(1, { itemID: 1 }),
      /Choose the exact PDF/,
    );
    const { sourceSnapshot } = await prepareWorkflowPaper(1, 22);
    assert.equal(sourceSnapshot.attachmentKey, "PDF_B");
    await assert.rejects(
      captureWorkflowContext(1, { ...sourceSnapshot, attachmentID: 21 }),
      /changed/,
    );
    env.b.version++;
    await assert.rejects(captureWorkflowContext(1, sourceSnapshot), /changed/);
    await assert.rejects(
      captureWorkflowContext(1, { ...sourceSnapshot, attachmentID: 23 }),
      /no longer available/,
    );
  } finally {
    env.restore();
  }
});
