import { test } from "node:test";
import * as assert from "node:assert/strict";
import {
  verifyChatCitations,
  openChatCitation,
  type ChatCitationDependencies,
} from "../src/modules/message/chatCitations";
import type { RequestContextSnapshot } from "../src/modules/context/requestContext";
import { describeCitationChip } from "../src/modules/components/ChatMessage";
import type { ChatCitation } from "../src/modules/message/chatTypes";
import { buildChatNotePreview } from "../src/modules/note/chatNote";
import {
  extractPdfTextPagesFromPdfDocument,
  normalizeQuoteText,
} from "../src/modules/autoHighlight/pdfMatch";

const snapshot: RequestContextSnapshot = {
  sourceID: "zotero:1:ITEM:PDF",
  source: {
    libraryID: 1,
    itemKey: "ITEM",
    attachmentKey: "PDF",
    standaloneAttachment: false,
  },
  itemID: 1,
  attachmentID: 2,
  paperTitle: "Paper",
  contentFingerprint: "fingerprint-v1",
  capturedAt: "2026-09-07",
  annotations: [],
  warnings: [],
};
const quote =
  "The proposed method improves retrieval through exact source grounding.";
function dependencies(): ChatCitationDependencies {
  return {
    assertCurrent: async () => {},
    resolveAttachment: async () => ({
      id: 2,
      libraryID: 1,
      key: "PDF",
      getFilePathAsync: async () => "/pdf",
    }),
    extractPages: async () => [
      {
        pageIndex: 0,
        pageLabel: "i",
        spans: [
          {
            pageIndex: 0,
            pageLabel: "i",
            text: quote,
            normalizedText: normalizeQuoteText(quote),
            rect: [0, 0, 40, 12],
          },
        ],
      },
    ],
  };
}
test("chat citations reuse exact local matching and reject invented pages or foreign sources", async () => {
  const verified = await verifyChatCitations(
    [
      { id: "a", sourceID: snapshot.sourceID, quote, pageIndex: 0 },
      { id: "b", sourceID: snapshot.sourceID, quote, pageIndex: 1 },
      { id: "c", sourceID: "zotero:2:ITEM:PDF", quote },
    ],
    snapshot,
    dependencies(),
  );
  assert.deepEqual(
    verified.map((citation) => citation.status),
    ["verified", "not-found"],
  );
  assert.equal(verified[0].reference?.pageLabel, "i");
  assert.equal(verified[0].sourceFingerprint, "fingerprint-v1");
});
test("source drift before or during local verification never yields a navigable citation", async () => {
  let checks = 0;
  const citations = await verifyChatCitations(
    [{ id: "a", sourceID: snapshot.sourceID, quote }],
    snapshot,
    {
      ...dependencies(),
      assertCurrent: async () => {
        if (++checks > 1) throw new Error("changed");
      },
    },
  );
  assert.equal(citations[0].status, "stale");
  assert.equal(citations[0].reference, undefined);
});
test("citation activation rechecks current source and opens only its exact library attachment", async () => {
  const deps = dependencies();
  const [citation] = await verifyChatCitations(
    [{ id: "a", sourceID: snapshot.sourceID, quote }],
    snapshot,
    deps,
  );
  const opened: number[] = [];
  let extractionCount = 0;
  const extractPages = deps.extractPages;
  assert.ok(extractPages);
  await openChatCitation(citation, snapshot, {
    ...deps,
    extractPages: async (path) => {
      extractionCount += 1;
      return extractPages(path);
    },
    navigation: {
      getByLibraryAndKey: (libraryID, key) => {
        assert.equal(libraryID, 1);
        assert.equal(key, "PDF");
        return { id: 2, libraryID: 1, key: "PDF" };
      },
      openReader: (id, options) => {
        opened.push(id);
        assert.equal(options.pageIndex, 0);
        assert.deepEqual(options.position, {
          pageIndex: 0,
          rects: [[0, 0, 40, 12]],
        });
      },
    },
  });
  assert.deepEqual(opened, [2]);
  assert.equal(extractionCount, 1);
  await assert.rejects(
    openChatCitation(citation, snapshot, {
      ...deps,
      assertCurrent: async () => {
        throw new Error("changed");
      },
    }),
    /cannot be verified/,
  );
  assert.deepEqual(opened, [2]);
});

test("a citation that crosses a hyphenated line end is verified, shown joined and opened", async () => {
  const lines = [
    "BERT stands for Bidirectional Encoder Repre-",
    "sentations from Transformers.",
  ];
  const deps: ChatCitationDependencies = {
    ...dependencies(),
    extractPages: async () => [
      {
        pageIndex: 0,
        pageLabel: "1",
        spans: lines.map((text, index) => ({
          pageIndex: 0,
          pageLabel: "1",
          text,
          normalizedText: normalizeQuoteText(text),
          rect: [72, 500 - index * 13, 290, 511 - index * 13],
        })),
      },
    ],
  };
  const extracted =
    "BERT stands for Bidirectional Encoder Representations from Transformers.";
  const [citation] = await verifyChatCitations(
    [{ id: "a", sourceID: snapshot.sourceID, quote: extracted }],
    snapshot,
    deps,
  );
  assert.equal(citation.status, "verified");
  assert.equal(citation.quote, extracted);
  assert.equal(describeCitationChip("0", citation).unavailable, false);

  const opened: number[][][] = [];
  await openChatCitation(citation, snapshot, {
    ...deps,
    navigation: {
      getByLibraryAndKey: () => ({ id: 2, libraryID: 1, key: "PDF" }),
      openReader: (_id, options) => {
        opened.push(options.position.rects);
      },
    },
  });
  assert.deepEqual(opened, [
    [
      [72, 500, 290, 511],
      [72, 487, 290, 498],
    ],
  ]);
});

test("verification preserves scientific notation, standalone operators, and the page found locally", async () => {
  const parts = [
    "The prespecified primary analysis yielded p",
    ">",
    "0.05 with a change of −1.2 mg [0.1, 0.8].",
  ];
  const local = parts.join(" ");
  const input = local.replace(" p > 0.05", " p>\n0.05");
  const variants = [
    input,
    input.replace(">", "<"),
    input.replace(">", ""),
    input.replace("−1.2", "+1.2"),
    input.replace("1.2", "12"),
    input.replace("mg", "Mg"),
    input.replace("0.8", "0.9"),
    "The prespecified primary analysis yielded p > 0.0",
  ];
  const pages = await extractPdfTextPagesFromPdfDocument({
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({
        items: parts.map((str, i) => ({
          str,
          transform: [10, 0, 0, 10, i * 50, 10],
          width: 50,
          height: 10,
        })),
      }),
    }),
  });
  const citations = await verifyChatCitations(
    variants.map((quote, i) => ({
      id: String(i),
      sourceID: snapshot.sourceID,
      quote,
    })),
    snapshot,
    { ...dependencies(), extractPages: async () => pages },
  );
  assert.equal(citations[0].status, "verified");
  assert.equal(citations[0].quote, local);
  assert.equal(citations[0].pageIndex, 0);
  assert.ok(
    citations.slice(1).every((citation) => citation.status === "not-found"),
  );
  const preview = (citation: ChatCitation) =>
    buildChatNotePreview(
      {
        id: "answer",
        role: "assistant",
        text: "Result",
        createdAt: "2026-12-12",
        status: "done",
        sourceMode: "codex_cli",
        citations: [citation],
      },
      { title: "Paper", libraryID: 1, sourceID: snapshot.sourceID },
    );
  assert.ok(preview(citations[0]).includes("PDF page 1\n" + local));
  const legacy = { ...citations[0], quote: variants[1] };
  assert.doesNotMatch(preview(legacy), /PDF location matched/);
  assert.equal(describeCitationChip("0", legacy).unavailable, true);
});

test("long citations must match in full on the specified page", async () => {
  const prefix = "Methods and results. ".repeat(64);
  const text = prefix + "The difference was p > 0.05.";
  const pages = [0, 1].map((pageIndex) => ({
    pageIndex,
    pageLabel: String(pageIndex + 1),
    spans: [
      {
        pageIndex,
        pageLabel: String(pageIndex + 1),
        text,
        normalizedText: normalizeQuoteText(text),
        rect: [0, 0, 100, 10],
      },
    ],
  }));
  const refs = await verifyChatCitations(
    [text, text.replace(">", "<")].map((quote, i) => ({
      id: String(i),
      quote,
      pageIndex: 1,
      sourceID: snapshot.sourceID,
    })),
    snapshot,
    { ...dependencies(), extractPages: async () => pages },
  );
  assert.deepEqual(
    refs.map((ref) => ref.status),
    ["verified", "not-found"],
  );
  assert.equal(refs[0].quote, text);
});
