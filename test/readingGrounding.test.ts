import * as assert from "node:assert/strict";
import { test } from "node:test";
import { selectRelevantChunksFromChunks } from "../src/modules/context/retriever";
import { parseCaptionLabel } from "../src/modules/figureExplain/locator";
import {
  buildPaperMap,
  sectionHeadingText,
} from "../src/modules/readingStudy/map";
import {
  buildHybridIndex,
  searchHybridIndex,
} from "../src/modules/researchWorkspace/core/context/hybrid/indexExports";

test("mixed-script queries retrieve English terms in chat and project papers", () => {
  const chunks = ["GPU throughput", "BERT embeddings", "GPT decoder"];
  const index = buildHybridIndex({
    chunks: chunks.map((text) => ({ id: text, text })),
  });
  for (const [i, query] of ["GPU의", "BERT模型", "GPTモデル"].entries()) {
    assert.deepEqual(selectRelevantChunksFromChunks(chunks, query, 1), [
      chunks[i],
    ]);
    const [result] = searchHybridIndex(index, query, { topK: 1 });
    assert.equal(result.chunk.text, chunks[i]);
    assert.deepEqual(result.matchedTerms, [
      chunks[i].split(" ")[0].toLowerCase(),
    ]);
  }
});

test("mixed-script source text keeps identifiers and neighboring words searchable", () => {
  const text = "이전qk_scale는 가중치에 적용된다. BERT注意机制";
  const index = buildHybridIndex({ chunks: [{ id: "mixed", text }] });
  for (const term of ["qk_scale", "qk-scale", "bert", "注意"]) {
    assert.deepEqual(selectRelevantChunksFromChunks([text], term, 1), [text]);
    assert(searchHybridIndex(index, term)[0].matchedTerms.includes(term));
  }
  assert.deepEqual(selectRelevantChunksFromChunks([text], "BE", 1), []);
});

test("structured abstract labels keep their original excerpts and PDF pages", () => {
  const fullText = [
    "<!-- page 2 -->",
    "Abstract—We investigated two alternatives.",
    "**Methods:** We compared two models.",
    "## 3.2 Results: Only 20 passed.",
    "An additional line should not overwrite this result.",
    "Other detail: This is ordinary prose.",
    "Limitations:",
    "<!-- page 5 -->",
    "Do not use this passage on the previous page.",
    "Conclusions:",
    "Only one method was supported.",
  ].join("\n");
  const { entries } = buildPaperMap({
    fullText,
    extractionMethod: "opendataloader-pdf",
  });
  assert.deepEqual(
    entries.map(({ title, excerpt, pageIndex }) => [title, excerpt, pageIndex]),
    [
      ["Abstract", "Abstract—We investigated two alternatives.", 1],
      ["Methods", "Methods: We compared two models.", 1],
      ["3.2 Results", "3.2 Results: Only 20 passed.", 1],
      ["Limitations", "Limitations", 1],
      ["Conclusions", "Only one method was supported.", 4],
    ],
  );
  assert.equal(sectionHeadingText(entries[2].title), "Results");
});

test("CJK labels and figure numbering survive attachment text extraction", () => {
  const fullText = [
    "연구 방법: 사례를 조사하였다.",
    "结果：风险下降。",
    "图1：研究思路",
    "表2．結果",
    "\f討論：尚待驗證。",
    "圖３：研究流程",
    "図4。実験結果",
    "図4に示したように、次の段階に移る。",
    "限界：標本が小さい。",
    "結論：",
    "暫定的な結果である。",
  ].join("\n");
  const { entries } = buildPaperMap({
    fullText,
    extractionMethod: "zotero-attachment-text",
  });
  assert.deepEqual(
    entries.map(({ title, pageIndex }) => [title, pageIndex]),
    [
      ["연구 방법", 0],
      ["结果", 0],
      ["图 1", 0],
      ["表 2", 0],
      ["討論", 1],
      ["圖 ３", 1],
      ["図 4", 1],
      ["限界", 1],
      ["結論", 1],
    ],
  );
  assert.equal(entries[4].excerpt, "討論：尚待驗證。");
  assert.equal(entries[8].excerpt, "暫定的な結果である。");
  assert.equal(parseCaptionLabel("圖３：研究流程")?.kind, "figure");
  assert.equal(parseCaptionLabel("図4。実験結果")?.kind, "figure");
});

test("explicit appendices reopen the map after references without indexing the bibliography", () => {
  const fullText = [
    "## References",
    "## A. Author",
    "A Proofs",
    "Figure 9: A cited title.",
    "<!-- page 9 -->",
    "## A Proofs",
    "T = Q/K (A.1)",
    "參考文獻：",
    "表3：文獻",
    "附錄 A",
    "圖1：附例",
  ].join("\n");
  const { entries } = buildPaperMap({
    fullText,
    extractionMethod: "opendataloader-pdf",
  });
  assert.deepEqual(
    entries.map((entry) => entry.title),
    ["A Proofs", "(A.1)", "附錄 A", "圖 1"],
  );
  assert(entries.every((entry) => entry.pageIndex === 8));
});

test("prose with a sample size and year does not become a numbered equation", () => {
  const fullText = [
    "Methods",
    "We studied n=45 patients (2024)",
    "Y = X + 1 (12)",
    "score = X \\tag{2024}",
  ].join("\n");
  const { entries } = buildPaperMap({
    fullText,
    extractionMethod: "zotero-attachment-text",
  });
  assert.equal(entries[0].excerpt, "We studied n=45 patients (2024)");
  assert.deepEqual(
    entries.map((entry) => entry.title),
    ["Methods", "(12)", "(2024)"],
  );
});
