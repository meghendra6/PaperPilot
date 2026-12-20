import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildChatNoteHtml,
  buildChatNotePreview,
} from "../src/modules/note/chatNote";
import type { MessageRecord } from "../src/modules/message/types";
import { buildReaderActionQuestion } from "../src/modules/readerActionPrompt";

test("note preview and saved content retain question, answer, source and local citation status", () => {
  const message: MessageRecord = {
    id: "answer-id",
    role: "assistant",
    text: "An interpretation <script>alert(1)</script> [[cite:one]]",
    status: "done",
    sourceMode: "codex_cli",
    createdAt: "2026-09-07",
    provenance: { sessionId: "original-session", messageId: "original-answer" },
    citations: [
      {
        id: "one",
        sourceID: "zotero:2:PAPER:PDF",
        quote: "A locally located passage.",
        pageIndex: 2,
        sourceFingerprint: "fingerprint",
        status: "verified",
        reference: {
          schemaVersion: 2,
          sourceID: "zotero:2:PAPER:PDF",
          libraryID: 2,
          attachmentKey: "PDF",
          pageIndex: 2,
          exactQuote: "A locally located passage.",
          verification: { status: "verified", method: "pdf-exact-quote" },
        },
      },
    ],
  };
  const context = {
    sessionID: "branch-session",
    question: "What supports this claim?",
  };
  const preview = buildChatNotePreview(
    message,
    { title: "Paper title", libraryID: 2, sourceID: "zotero:2:PAPER:PDF" },
    context,
  );
  for (const expected of [
    "What supports this claim?",
    "An interpretation",
    "zotero:2:PAPER:PDF",
    "PDF location matched",
    "PDF page 3",
    "branch-session",
    "original-session",
    "answer-id",
    "original-answer",
    "not the claim's truth",
  ])
    assert.ok(preview.includes(expected), expected);
  const html = buildChatNoteHtml(message, "Paper title", context);
  assert.ok(html.includes("What supports this claim?"));
  assert.ok(html.includes("PDF location matched"));
  assert.ok(html.includes("original-session"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.equal(html.includes("<script>"), false);
});

test("notes preserve selected passages separately from citations and replace drawing source with readable labels", () => {
  const sourceID = "zotero:2:PAPER:PDF";
  const message: MessageRecord = {
    id: "answer",
    role: "assistant",
    status: "done",
    sourceMode: "codex_cli",
    createdAt: "2026-09-07",
    text: [
      "Before",
      "~~~pp-draw",
      "caption Signal path",
      "flow Input | Output",
      "~~~",
      "After",
      "```pp-draw",
      "caption Plot",
      "<svg><script>unsafe</script></svg>",
      "```",
    ].join("\n"),
    requestContext: {
      sourceID,
      itemID: 2,
      attachmentID: 3,
      contentFingerprint: "v1",
      paperTitle: "Title",
      capturedAt: "2026-09-07",
      source: {
        libraryID: 2,
        itemKey: "PAPER",
        attachmentKey: "PDF",
        standaloneAttachment: false,
      },
      warnings: [],
      annotations: [
        {
          key: "one",
          quote: "A < B & C",
          pageIndex: 0,
          pageLabel: "iv",
          comment: "Personal notes",
          kind: "highlight",
          sourceID,
        },
        {
          key: "two",
          quote: "D > E",
          pageIndex: 2,
          comment: "",
          kind: "highlight",
          sourceID,
        },
      ],
    },
  };
  const context = { question: buildReaderActionQuestion("explain").question };
  const preview = buildChatNotePreview(
    message,
    { title: "Title", libraryID: 2, sourceID },
    context,
  );
  assert.match(preview, /“A < B & C” · p\. iv/);
  assert.match(preview, /“D > E” · p\. 3/);
  assert.match(preview, /Before.*Signal path.*Input → Output.*After.*Plot/s);
  assert.doesNotMatch(
    preview,
    /selected passage in the context|Personal notes|pp-draw|unsafe|PDF location matched/,
  );
  const html = buildChatNoteHtml(message, "Title", context);
  assert.match(html, /A &lt; B &amp; C/);
  assert.doesNotMatch(html, /unsafe|<script>|<svg>/);
  const custom = buildChatNoteHtml(message, "Title", { question: "Why?" });
  assert.match(custom, /Why\?.*D &gt; E/s);
});

test("note preview uses English labels and preserves Korean answers in Korean Zotero", (t) => {
  const runtime = globalThis as any;
  const previous = runtime.Zotero;
  runtime.Zotero = { locale: "ko-KR" };
  t.after(() => {
    runtime.Zotero = previous;
  });
  const message: MessageRecord = {
    id: "answer-id",
    role: "assistant",
    text: "조건은 a < b입니다.",
    status: "done",
    sourceMode: "codex_cli",
    createdAt: "2026-12-20",
  };
  const context = { question: "Why?", sessionID: "session-id" };
  const preview = buildChatNotePreview(
    message,
    { title: "Paper", libraryID: 2, sourceID: "pdf-id" },
    context,
  );
  assert.match(
    preview,
    /Destination.*Paper.*Question\nWhy\?.*Answer\n조건은 a < b입니다.*Source passages.*pdf-id.*session-id.*answer-id/s,
  );
  assert.match(
    buildChatNoteHtml(message, "Paper", context),
    /Paper Pilot conversation.*조건은 a &lt; b입니다/s,
  );
});
