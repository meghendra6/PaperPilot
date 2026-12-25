import * as assert from "node:assert/strict";
import { test } from "node:test";
import { buildPaperMap, MAX_TEXT } from "../src/modules/readingStudy/map";
import { findMentions } from "../src/modules/readingStudy/mentions";

function paper(rows: string[], structured = false) {
  const fullText = rows.join("\n");
  const content = structured
    ? {
        fullText: "Do not mix the fallback and structured text.",
        markdownText: fullText,
        extractionMethod: "opendataloader-pdf" as const,
      }
    : { fullText, extractionMethod: "zotero-attachment-text" as const };
  const { entries } = buildPaperMap(content);
  return (title: string) => {
    const target = entries.find((entry) => entry.title === title);
    assert.ok(target, "Missing map entry: " + title);
    return findMentions(content, target);
  };
}

test("trace explicit figure mentions, including panels and wrapped lines, in page order", () => {
  const trace = paper(
    [
      "<!-- page 1 -->",
      "As Fig.",
      "3(a) shows, the loss plateaus.",
      "<!-- page 3 -->",
      "Figure 3: Learning curves.",
      "**Figure 3:** Learning curves.",
      "## Figure 3 in detail",
      "Table 3: The same data as Figure 3.",
      "Neither Table 3 nor Eq. (3) labels a plot.",
      "<!-- page 5 -->",
      "Figure 3 shows a decline. See also Fig. 3(b).",
      "<!-- page 6 -->",
      "See Figure 30, Figure 3.1, Figure 3a and Figure S3.",
      "Reconfigure 3 networks.",
    ],
    true,
  );
  assert.deepEqual(trace("Figure 3"), {
    passages: [
      { pageIndex: 0, excerpt: "As Fig. 3(a) shows, the loss plateaus." },
      {
        pageIndex: 4,
        excerpt: "Figure 3 shows a decline. See also Fig. 3(b).",
      },
    ],
    truncated: false,
  });
});

test("do not infer equation references from bare numbers, citations or another type of item", () => {
  const trace = paper([
    "A = B (2)",
    "A citation [2], (2), Table 2, Eq. (20), Eq. (2a) and Equation 2.1.",
    "\fWe substitute Eq. (2) into the objective.",
    "\fWe follow the derivation in Equation 2.",
    "\fAB = BA (A.2)",
    "The alternate derivation uses Eq. (A.2).",
  ]);
  assert.deepEqual(trace("(2)").passages, [
    { pageIndex: 1, excerpt: "We substitute Eq. (2) into the objective." },
    { pageIndex: 2, excerpt: "We follow the derivation in Equation 2." },
  ]);
  assert.deepEqual(trace("(A.2)").passages, [
    { pageIndex: 3, excerpt: "The alternate derivation uses Eq. (A.2)." },
  ]);
});

test("Korean, Chinese and Japanese mentions preserve original lettering and units", () => {
  const trace = paper([
    "圖３：效果",
    "표 1: 실험 조건",
    "Q = K (2)",
    "그림 3에서 성능을 비교한다.",
    "\f如图３所示，误差降低。",
    "\f図3に結果を示す。",
    "\f표 1의 수치는 3 mA이다.",
    "\f表1に条件を示す。",
    "\f식 (2)를 다시 쓴다.",
    "\f公式（２）给出了最优解。",
    "\f式(2)から得た。",
    "\f발표 1건과 방식 2개.",
  ]);
  assert.deepEqual(
    trace("圖 ３").passages.map((entry) => entry.pageIndex),
    [0, 1, 2],
  );
  assert.deepEqual(trace("표 1").passages, [
    { pageIndex: 3, excerpt: "표 1의 수치는 3 mA이다." },
    { pageIndex: 4, excerpt: "表1に条件を示す。" },
  ]);
  assert.deepEqual(trace("(2)").passages, [
    { pageIndex: 5, excerpt: "식 (2)를 다시 쓴다." },
    { pageIndex: 6, excerpt: "公式（２）给出了最优解。" },
    { pageIndex: 7, excerpt: "式(2)から得た。" },
  ]);
});

test("skip bibliography entries on subsequent pages and resume in the appendix", () => {
  const trace = paper(
    [
      "<!-- page 3 -->",
      "Table II. Baseline results.",
      "The baseline follows Tab. II.",
      "## 7 References",
      "A. Author. A survey of Table II.",
      "<!-- page 4 -->",
      "B. Author. Another mention of Table II.",
      "## A Additional experiments",
      "Table II uses an independent sample.",
    ],
    true,
  );
  assert.deepEqual(trace("Table II").passages, [
    { pageIndex: 2, excerpt: "The baseline follows Tab. II." },
    { pageIndex: 3, excerpt: "Table II uses an independent sample." },
  ]);
});

test("unpaged prose stays unpaged and repeated identical passages are collapsed", () => {
  const trace = paper([
    "Methods",
    "Algorithm 1: Training",
    "We use Alg. 1 twice.",
    "",
    "We use Alg. 1 twice.",
    "",
    "Algorithm",
    "",
    "1 is unrelated.",
  ]);
  assert.deepEqual(trace("Algorithm 1").passages, [
    { pageIndex: undefined, excerpt: "We use Alg. 1 twice." },
  ]);
  assert.deepEqual(trace("Methods"), { passages: [], truncated: false });
});

test("mention scans bound the excerpts, their count and the input scanned", () => {
  const many = paper([
    "Figure 1: One",
    ...Array.from(
      { length: 13 },
      () => "\f" + "x".repeat(500) + " Figure 1 " + "y".repeat(500),
    ),
  ])("Figure 1");
  assert.equal(many.truncated, true);
  assert.equal(many.passages.length, 12);
  assert(
    many.passages.every(
      ({ excerpt }) => excerpt.length <= 300 && excerpt.includes("Figure 1"),
    ),
  );
  const long = paper(["Figure 1: One", "x".repeat(MAX_TEXT), "See Figure 1."]);
  assert.deepEqual(long("Figure 1"), { passages: [], truncated: true });
});
