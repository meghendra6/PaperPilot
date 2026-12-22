import { test } from "node:test";
import * as assert from "node:assert/strict";

import { extractResearchWorkspaceCitationContexts } from "../src/modules/researchWorkspace/citationContextExtraction";
import {
  applyResearchWorkspaceContextPlan,
  planResearchWorkspaceContext,
} from "../src/modules/researchWorkspace/contextPlanner";
import {
  buildOpenDataLoaderHybridChunks,
  type ResearchWorkspacePaper,
} from "../src/modules/researchWorkspace/paperSource";

// Field names follow the serializers of the bundled OpenDataLoader JAR. Only
// elements directly on a page have an ID.
const box = [72, 100, 290, 111];
const element = (type: string, page: number, fields: object) => ({
  type,
  "page number": page,
  "bounding box": box,
  ...fields,
});
const heading = (id: number, page: number, content: string) =>
  element("heading", page, { id, "heading level": 1, content });
const paragraph = (page: number, content: string, id?: number) =>
  element("paragraph", page, { ...(id ? { id } : {}), content });
const list = (page: number, items: unknown[], id?: number) =>
  element("list", page, {
    ...(id ? { id } : {}),
    "numbering style": "bullets",
    "number of list items": items.length,
    "list items": items,
  });
const item = (page: number, content: string, kids: unknown[] = []) =>
  element("list item", page, { content, kids });
type Cell = string | { text: string; rows?: number; columns?: number };
const table = (
  id: number,
  page: number,
  columns: number,
  rows: Array<Array<Cell | undefined>>,
  fields: object = {},
) =>
  element("table", page, {
    id,
    "number of rows": rows.length,
    "number of columns": columns,
    ...fields,
    rows: rows.map((row, rowIndex) => ({
      type: "table row",
      "row number": rowIndex + 1,
      // The extractor writes a merged cell once, where it starts.
      cells: row.flatMap((value, column) => {
        if (value === undefined) return [];
        const cell = typeof value === "string" ? { text: value } : value;
        return [
          element("table cell", page, {
            "row number": rowIndex + 1,
            "column number": column + 1,
            "row span": cell.rows ?? 1,
            "column span": cell.columns ?? 1,
            kids: cell.text ? [paragraph(page, cell.text)] : [],
          }),
        ];
      }),
    })),
  });

function structuredPaper(
  kids: unknown[],
  context = "Extractor Markdown.",
): ResearchWorkspacePaper {
  const paperKey = "zotero:1:ITEM:PDF";
  const structuredContent = {
    "file name": "paper.pdf",
    "number of pages": 9,
    kids,
  };
  return {
    sourceID: paperKey,
    paperKey,
    libraryID: 1,
    itemKey: "ITEM",
    itemID: 10,
    attachmentID: 11,
    attachmentKey: "PDF",
    contentFingerprint: {
      algorithm: "zotero-version-mtime-size-v1",
      value: "1:2:3:2026-10-01 10:00:00",
    },
    title: "Structured paper",
    context,
    extractionQuality: "structured",
    structuredContent,
    structuredChunks: buildOpenDataLoaderHybridChunks({
      paperKey,
      attachmentKey: "PDF",
      structuredContent,
    }),
  };
}

function modelText(paper: ResearchWorkspacePaper) {
  const plan = planResearchWorkspaceContext({
    papers: [paper],
    operation: "evidence-matrix",
  });
  return applyResearchWorkspaceContextPlan([paper], plan)[0].context;
}

test("list items and table rows of a structured PDF reach the model with their labels", () => {
  const paper = structuredPaper([
    heading(1, 1, "Introduction"),
    paragraph(1, "Our contributions are as follows.", 2),
    list(
      1,
      [
        item(1, "\u2022 We release the RouteBench dataset.", [
          list(1, [item(1, "\u2013 It has 12,000 documents.")]),
        ]),
        item(1, "\u2022 We cut the training cost."),
      ],
      3,
    ),
    heading(4, 5, "Results"),
    paragraph(5, "Table 2 reports the main results.", 5),
    table(6, 5, 4, [
      [{ text: "Model", rows: 2 }, { text: "BLEU", columns: 2 }, undefined, ""],
      [undefined, "En-De", "En-Fr", "Params"],
      [{ text: "Ours", rows: 2 }, "28.4", "41.0", "213M"],
      [undefined, "27.3", "38.1", "a|b"],
    ]),
  ]);
  const text = modelText(paper);

  assert.match(text, /RouteBench dataset[^]*12,000 documents[^]*training cost/);
  assert.ok(
    text.includes(
      [
        "| Model | BLEU | BLEU |  |",
        "| --- | --- | --- | --- |",
        "| Model | En-De | En-Fr | Params |",
        "| Ours | 28.4 | 41.0 | 213M |",
        "| Ours | 27.3 | 38.1 | a\\|b |",
      ].join("\n"),
    ),
    text,
  );

  const chunks = paper.structuredChunks ?? [];
  assert.equal(new Set(chunks.map((chunk) => chunk.id)).size, chunks.length);
  // Paragraphs keep the ID that saved runs recorded.
  assert.ok(chunks.some((chunk) => chunk.id.endsWith(":PDF:element-5")));
  const results = chunks.find((chunk) => chunk.metadata.elementId === "6");
  assert.equal(results?.pageIndex, 4);
  assert.deepEqual(results?.sectionPath, ["Results"]);
  assert.equal(results?.metadata.elementType, "table");
});

test("every part of a long table repeats the column headings", () => {
  const rows = (from: number) =>
    Array.from({ length: 60 }, (_, index) => [
      `Model ${from + index}`,
      `${from + index}.5`,
    ]);
  const paper = structuredPaper([
    table(1, 3, 2, [["Name", "Accuracy"], ...rows(100)], {
      "next table id": 2,
    }),
    // The second page has no heading row.
    table(2, 4, 2, rows(200), { "previous table id": 1 }),
    table(3, 5, 2, rows(300)),
  ]);
  const chunks = paper.structuredChunks ?? [];
  const onPage = (pageIndex: number) =>
    chunks.filter((chunk) => chunk.pageIndex === pageIndex);

  for (const pageIndex of [2, 3]) {
    assert.ok(onPage(pageIndex).length > 1);
    for (const chunk of onPage(pageIndex)) {
      assert.ok(chunk.text.startsWith("| Name | Accuracy |\n| --- | --- |\n"));
      assert.ok(chunk.text.length <= 900);
    }
  }
  const text = chunks.map((chunk) => chunk.text).join("\n");
  for (const [name, value] of [...rows(100), ...rows(200), ...rows(300)])
    assert.equal(text.split(`| ${name} | ${value} |`).length >= 2, true, name);
  assert.doesNotMatch(onPage(4)[0].text, /Accuracy/);
  assert.equal(new Set(chunks.map((chunk) => chunk.id)).size, chunks.length);
});

test("citation contexts read a bibliography that the extractor stores as a list", () => {
  const references = [
    "[1] A. Vaswani et al. 2017. Attention is all you need. In NeurIPS.",
    "[2] J. Devlin et al. 2019. BERT: Pre-training of deep bidirectional transformers. In NAACL.",
  ];
  const library = [
    { id: 1, title: "Attention Is All You Need", year: 2017 },
    {
      id: 2,
      title: "BERT: Pre-training of Deep Bidirectional Transformers",
      year: 2019,
    },
  ];
  const body = [
    heading(1, 1, "Introduction"),
    paragraph(1, "Transformers [1] replaced recurrent networks.", 2),
    list(1, [item(1, "Pre-training [2] helps every task.")], 3),
    table(4, 2, 2, [
      ["Method", "Score"],
      ["Transformer [1]", "28.4"],
    ]),
  ];
  const markdown = `# Introduction\n\nTransformers [1] replaced recurrent networks.\n\n- Pre-training [2] helps every task.\n\n# References\n\n${references.map((entry) => `- ${entry}`).join("\n")}\n`;

  for (const paper of [
    structuredPaper([
      ...body,
      heading(5, 9, "References"),
      list(
        9,
        references.map((entry) => item(9, entry)),
        6,
      ),
    ]),
    // The heading alone is not a reference; read the Markdown instead.
    structuredPaper([...body, heading(5, 9, "References")], markdown),
    // A page number or the rest of a reference can stand between references.
    structuredPaper([
      ...body,
      heading(5, 9, "References"),
      paragraph(9, references[0], 6),
      paragraph(9, "10", 7),
      paragraph(10, references[1], 8),
    ]),
    // A checklist after the references keeps their section path.
    structuredPaper([
      ...body,
      heading(5, 9, "References"),
      list(
        9,
        references.map((entry) => item(9, entry)),
        6,
      ),
      list(
        10,
        [
          item(10, "1. Do the claims reflect the contributions of the paper?"),
          item(10, "2. Did you describe the limitations of your work?"),
        ],
        7,
      ),
    ]),
  ]) {
    const result = extractResearchWorkspaceCitationContexts({
      papers: [paper],
      libraryCandidates: library,
    });
    assert.deepEqual(
      result.contexts.map((context) => [
        context.exactSentence,
        context.resolution.zoteroItemID,
      ]),
      [
        ["Transformers [1] replaced recurrent networks.", 1],
        ["Pre-training [2] helps every task.", 2],
      ],
    );
  }
});

test("labels that cover a large area of a table do not fill the text limit", () => {
  const label = "Encoder block with multi-head attention and normalisation";
  const text = modelText(
    structuredPaper([
      table(
        1,
        3,
        40,
        Array.from({ length: 40 }, (_, row) =>
          Array.from({ length: 21 }, (_, column) =>
            row % 20 || column % 20
              ? undefined
              : { text: label, rows: 19, columns: 19 },
          ),
        ),
      ),
      paragraph(4, "The body text of the paper.", 2),
    ]),
  );
  assert.equal(text.split(label).length - 1, 4);
  assert.match(text, /The body text of the paper\./);
});
