import { test } from "node:test";
import * as assert from "node:assert/strict";

import {
  buildNormalizedToOriginalMap,
  buildSortIndex,
  extractPdfTextPages,
  extractPdfTextPagesFromPdfDocument,
  extractPdfTextPagesFromReader,
  extractPdfTextPagesWithFallback,
  extractPdfTextPagesWithOwnedWorker,
  countQuoteOccurrences,
  matchQuoteInPages,
  mergeRectsOnSameLine,
  parsePdfExtractionSubprocessOutput,
  normalizeQuoteText,
  resolvePdfJsModuleSpecifier,
  shouldUsePdfSubprocessFallback,
} from "../src/modules/autoHighlight/pdfMatch";

test("normalizeQuoteText removes punctuation and whitespace", () => {
  assert.equal(normalizeQuoteText(' Z"otero — tool! '), "zoterotool");
});

test("native PDF extraction reads the exact file and owns cleanup across failure boundaries", async () => {
  for (const failure of [
    "none",
    "worker",
    "getDocument",
    "load",
    "text",
    "cleanup",
  ]) {
    const events: string[] = [];
    const bytes = new Uint8Array([1, 2, 3]);
    const port = {
      terminate: () => {
        events.push("terminate");
      },
    };
    const workers: unknown[] = [];
    const pending = extractPdfTextPagesWithOwnedWorker("/exact/pdf-B.pdf", {
      readData: async (path) => {
        assert.equal(path, "/exact/pdf-B.pdf");
        return bytes;
      },
      createWorker: () => port,
      pdfjs: {
        PDFWorker: class {
          constructor(options: { port: unknown }) {
            assert.equal(options.port, port);
            if (failure === "worker") throw new Error(failure);
            workers.push(this);
          }
          destroy() {
            events.push("worker.destroy");
          }
        },
        getDocument(options) {
          assert.equal(options.data, bytes);
          assert.equal(options.worker, workers[0]);
          if (failure === "getDocument") throw new Error(failure);
          return {
            promise:
              failure === "load"
                ? Promise.reject(new Error(failure))
                : Promise.resolve({
                    numPages: 1,
                    getPage: async () => ({
                      getTextContent: async () => {
                        if (failure === "text") throw new Error(failure);
                        return {
                          items: [
                            {
                              str: "Exact PDF B text",
                              transform: [10, 0, 0, 10, 5, 20],
                              width: 40,
                              height: 10,
                            },
                          ],
                        };
                      },
                    }),
                  }),
            async destroy() {
              events.push("task.destroy");
              if (failure === "cleanup") throw new Error(failure);
            },
          };
        },
      },
    });
    if (failure === "none")
      assert.equal((await pending)[0].spans[0].text, "Exact PDF B text");
    else await assert.rejects(pending, new RegExp(failure));
    assert.deepEqual(
      events,
      failure === "worker"
        ? ["terminate"]
        : failure === "getDocument"
          ? ["worker.destroy", "terminate"]
          : ["task.destroy", "worker.destroy", "terminate"],
    );
  }
});

test("extractPdfTextPages and matchQuoteInPages resolve a fixture quote", async () => {
  const pages = await extractPdfTextPages("test/fixtures/test.pdf");
  const match = matchQuoteInPages(
    "collect, organize, cite, and share your research sources.",
    pages,
  );

  assert.ok(match);
  assert.equal(match?.pageIndex, 0);
  assert.ok((match?.rects.length || 0) > 0);
  assert.match(match?.sortIndex || "", /^\d{5}\|\d{6}\|\d{5}$/);
});

test("extractPdfTextPagesFromPdfDocument extracts text spans from a reader-like pdfDocument", async () => {
  const pages = await extractPdfTextPagesFromPdfDocument({
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({
        items: [
          {
            str: "Alpha",
            transform: [10, 0, 0, 10, 5, 20],
            width: 20,
            height: 10,
          },
        ],
      }),
    }),
  });

  assert.equal(pages.length, 1);
  assert.equal(pages[0].spans[0].text, "Alpha");
  assert.deepEqual(pages[0].spans[0].rect, [5, 20, 25, 30]);
});

test("extractPdfTextPagesFromReader supports pageView.pdfPage.getTextContent shape", async () => {
  const pages = await extractPdfTextPagesFromReader({
    _initPromise: Promise.resolve(),
    _internalReader: {
      _primaryView: {
        initializedPromise: Promise.resolve(),
        _iframeWindow: {
          PDFViewerApplication: {
            pagesCount: 1,
            pdfViewer: {
              getPageView: () => ({
                pdfPage: {
                  getTextContent: async () => ({
                    items: [
                      {
                        str: "Beta",
                        transform: [10, 0, 0, 10, 7, 30],
                        width: 20,
                        height: 10,
                      },
                    ],
                  }),
                },
              }),
            },
          },
        },
      },
    },
  });

  assert.equal(pages.length, 1);
  assert.equal(pages[0].spans[0].text, "Beta");
  assert.deepEqual(pages[0].spans[0].rect, [7, 30, 27, 40]);
});

test("shouldUsePdfSubprocessFallback matches known runtime loader failures", () => {
  assert.equal(
    shouldUsePdfSubprocessFallback(
      new Error('No "GlobalWorkerOptions.workerSrc" specified.'),
    ),
    true,
  );
  assert.equal(
    shouldUsePdfSubprocessFallback(
      new Error("No ScriptLoader found for the current context"),
    ),
    true,
  );
});

test("extractPdfTextPagesWithFallback uses subprocess when workerSrc is missing", async () => {
  let subprocessCalled = false;
  const pages = await extractPdfTextPagesWithFallback("dummy.pdf", {
    extractInCurrentContext: async () => {
      throw new Error('No "GlobalWorkerOptions.workerSrc" specified.');
    },
    extractViaSubprocess: async () => {
      subprocessCalled = true;
      return [
        {
          pageIndex: 0,
          pageLabel: "1",
          spans: [
            {
              pageIndex: 0,
              pageLabel: "1",
              text: "Alpha",
              normalizedText: "alpha",
              rect: [1, 1, 2, 2],
            },
          ],
        },
      ];
    },
  });
  assert.equal(subprocessCalled, true);
  assert.equal(pages[0].spans[0].text, "Alpha");
});

test("resolvePdfJsModuleSpecifier prefers absolute file URL from addon root", async () => {
  const specifier = await resolvePdfJsModuleSpecifier({
    rootUri: "file:///Users/me/project/addon/",
    exists: async (path) =>
      path === "/Users/me/project/node_modules/pdfjs-dist/legacy/build/pdf.mjs",
  });
  assert.equal(
    specifier,
    "file:///Users/me/project/node_modules/pdfjs-dist/legacy/build/pdf.mjs",
  );
});

test("resolvePdfJsModuleSpecifier falls back to bare specifier when no file path is found", async () => {
  const specifier = await resolvePdfJsModuleSpecifier({
    rootUri: "chrome://paperpilot/content/",
    exists: async () => false,
  });
  assert.equal(specifier, "pdfjs-dist/legacy/build/pdf.mjs");
});

test("parsePdfExtractionSubprocessOutput reports empty stdout clearly", () => {
  assert.throws(
    () => parsePdfExtractionSubprocessOutput(""),
    /returned no stdout/i,
  );
});

test("parsePdfExtractionSubprocessOutput reports subprocess failure payloads clearly", () => {
  assert.throws(
    () =>
      parsePdfExtractionSubprocessOutput(
        JSON.stringify({ ok: false, error: "module not found" }),
      ),
    /subprocess failed: module not found/i,
  );
});

test("matchQuoteInPages matches across whitespace and punctuation normalization", () => {
  const match = matchQuoteInPages("Alpha beta demonstrates reliable matching", [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "Alpha-",
          normalizedText: normalizeQuoteText("Alpha-"),
          rect: [0, 0, 10, 10],
        },
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "beta demonstrates reliable matching",
          normalizedText: normalizeQuoteText(
            "beta demonstrates reliable matching",
          ),
          rect: [12, 0, 22, 10],
        },
      ],
    },
  ]);

  assert.ok(match);
  assert.deepEqual(match?.rects, [[0, 0, 22, 10]]);
});

test("matchQuoteInPages rejects a quote that appears more than once", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "Alpha method produces",
          normalizedText: normalizeQuoteText("Alpha method produces"),
          rect: [1, 1, 2, 2],
        },
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "reliable outcomes",
          normalizedText: normalizeQuoteText("reliable outcomes"),
          rect: [3, 1, 4, 2],
        },
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "Alpha method produces",
          normalizedText: normalizeQuoteText("Alpha method produces"),
          rect: [5, 1, 6, 2],
        },
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "reliable outcomes",
          normalizedText: normalizeQuoteText("reliable outcomes"),
          rect: [7, 1, 8, 2],
        },
      ],
    },
  ];

  const match = matchQuoteInPages(
    "Alpha method produces reliable outcomes",
    pages,
  );
  assert.equal(match, undefined);
});

test("buildSortIndex follows Zotero's page|charOffset|top format", () => {
  // top is the distance from the page top: 792 - 40 = 752.
  assert.equal(
    buildSortIndex(0, [[10, 20, 30, 40]], { charOffset: 12, pageHeight: 792 }),
    "00000|000012|00752",
  );
  assert.notEqual(
    buildSortIndex(0, [[10, 20, 30, 40]]),
    buildSortIndex(1, [[10, 20, 30, 40]]),
  );
});

test("auto-highlights on one page sort from top to bottom", () => {
  const span = (text: string, y: number) => ({
    pageIndex: 0,
    pageLabel: "1",
    text,
    normalizedText: normalizeQuoteText(text),
    rect: [72, y, 520, y + 10],
  });
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      height: 792,
      spans: [
        span("The top sentence describes the proposed encoder design.", 700),
        span("A bottom sentence reports the final ablation results.", 100),
      ],
    },
  ];
  const top = matchQuoteInPages(
    "The top sentence describes the proposed encoder design.",
    pages,
  );
  const bottom = matchQuoteInPages(
    "A bottom sentence reports the final ablation results.",
    pages,
  );
  assert.ok(top && bottom);
  assert.ok(
    top.sortIndex < bottom.sortIndex,
    `${top.sortIndex} ${bottom.sortIndex}`,
  );
});

test("extracted pages carry the PDF's own page labels and heights", async () => {
  const pages = await extractPdfTextPagesFromPdfDocument({
    numPages: 2,
    getPageLabels: async () => ["iv", ""],
    getPage: async () => ({
      view: [0, 0, 612, 792],
      getTextContent: async () => ({ items: [] }),
    }),
  });
  assert.deepEqual(
    pages.map((page) => [page.pageLabel, page.height]),
    [
      ["iv", 792],
      ["2", 792],
    ],
  );
});

test("matchQuoteInPages calculates sub-span rects for partial span matches", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "The novel approach works reliably across complex datasets",
          normalizedText: normalizeQuoteText(
            "The novel approach works reliably across complex datasets",
          ),
          rect: [0, 10, 100, 20],
        },
      ],
    },
  ];

  const match = matchQuoteInPages("novel approach works reliably", pages);
  assert.ok(match);
  assert.equal(match?.rects.length, 1);
  const rect = match!.rects[0];
  assert.ok(rect[0] > 0, "left edge should not start at span beginning");
  assert.ok(rect[2] < 100, "right edge should not extend to span end");
});

test("matchQuoteInPages returns the exact locally matched span text", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "Prefix novel approach—works reliably across datasets suffix",
          normalizedText: normalizeQuoteText(
            "Prefix novel approach—works reliably across datasets suffix",
          ),
          rect: [0, 10, 240, 20],
        },
      ],
    },
  ];

  const match = matchQuoteInPages(
    "novel approach works reliably across datasets",
    pages,
  );

  assert.ok(match);
  assert.equal(match.quote, "novel approach—works reliably across datasets");
});

/** Text runs as PDF.js returns them: one run per printed line or symbol. */
async function pagesFromRuns(
  runs: Array<{
    str: string;
    y: number;
    x?: number;
    width?: number;
    height?: number;
  }>,
) {
  return extractPdfTextPagesFromPdfDocument({
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({
        items: runs.map(({ str, y, x = 72, width = 218, height = 10 }) => ({
          str,
          dir: "ltr",
          width,
          height,
          transform: [height, 0, 0, height, x, y],
          fontName: "g_d0_f1",
          hasEOL: false,
        })),
      }),
    }),
  });
}

test("evidence quotes match when only a printed line-end hyphen differs", async () => {
  const pages = await pagesFromRuns([
    { str: "Bidirectional Encoder Repre-", y: 500 },
    { str: "sentations beat several state-of-the-", y: 487 },
    { str: "art baselines on 3 of the 152-", y: 474 },
    { str: "layer benchmarks at \u22121.2 points.", y: 461 },
  ]);
  const read = (quote: string) =>
    matchQuoteInPages(quote, pages, "evidence")?.quote;

  // The text extractors delete every hyphen at a line end.
  const extracted =
    "Bidirectional Encoder Representations beat several state-of-theart baselines on 3 of the 152layer benchmarks at \u22121.2 points.";
  assert.equal(read(extracted), extracted);
  // A model may put the hyphen of a real compound back.
  const repaired = extracted
    .replace("theart", "the-art")
    .replace("152layer", "152-layer");
  assert.equal(read(repaired), repaired);
  assert.equal(countQuoteOccurrences(repaired, pages, 2, "evidence"), 1);
  assert.equal(matchQuoteInPages(repaired, pages, "evidence")?.rects.length, 4);

  for (const altered of [
    extracted.replace("on 3 of", "on 4 of"),
    extracted.replace("several ", ""),
    extracted.replace("\u22121.2", "+1.2"),
    extracted.replace("\u22121.2", "1.2"),
    extracted.replace("state-of", "stateof"),
  ]) {
    assert.equal(read(altered), undefined, altered);
    assert.equal(countQuoteOccurrences(altered, pages, 2, "evidence"), 0);
  }
});

test("evidence quotes keep hyphens that carry meaning at a line end", async () => {
  const pages = await pagesFromRuns([
    { str: "We compare our approach with GPT-", y: 500 },
    { str: "3 and with k", y: 487, width: 60 },
    { str: "-", y: 487, x: 132, width: 4 },
    { str: "means on every benchmark we list", y: 474 },
    { str: "Baseline score", y: 461, width: 70 },
    { str: "-", y: 461, x: 200, width: 4 },
    { str: "Another baseline of the same size", y: 448 },
  ]);
  const matches = (quote: string) =>
    Boolean(matchQuoteInPages(quote, pages, "evidence"));

  assert.equal(matches("our approach with GPT-3 and with k-means on"), true);
  assert.equal(matches("our approach with GPT-3 and with kmeans on"), true);
  assert.equal(matches("our approach with GPT3 and with k-means on"), false);
  // A lone dash away from the text before it is a table value.
  assert.equal(matches("Baseline score - Another baseline of"), true);
  assert.equal(matches("Baseline score Another baseline of"), false);
});

test("a raised charge sign inside a line is not a line-end hyphen", async () => {
  const pages = await pagesFromRuns([
    { str: "The electrolyte contained SO4", y: 500, width: 120 },
    { str: "2-", y: 503.6, x: 192, width: 6, height: 7 },
    { str: " ions at a high concentration.", y: 500, x: 198, width: 120 },
  ]);
  const matches = (quote: string) =>
    Boolean(matchQuoteInPages(quote, pages, "evidence"));
  const quote = "The electrolyte contained SO42- ions at a high concentration.";
  assert.equal(matches(quote), true);
  assert.equal(matches(quote.replace("42-", "42")), false);
});

test("a quote that crosses a line-end hyphen twice in the PDF stays ambiguous", async () => {
  const lines = ["The proposed method signifi-", "cantly improves accuracy."];
  const pages = await pagesFromRuns(
    [...lines, ...lines].map((str, index) => ({ str, y: 500 - index * 13 })),
  );
  const quote = "The proposed method significantly improves accuracy.";
  assert.equal(matchQuoteInPages(quote, pages, "evidence"), undefined);
  assert.equal(countQuoteOccurrences(quote, pages, 2, "evidence"), 2);
});

test("highlight text joins a word that the PDF breaks at a line end", async () => {
  const pages = await pagesFromRuns([
    { str: "The proposed method signifi-", y: 500 },
    { str: "cantly improves accuracy.", y: 487 },
  ]);
  const quote = "The proposed method significantly improves accuracy.";
  const match = matchQuoteInPages(quote, pages);
  assert.equal(match?.quote, quote);
  assert.equal(match?.rects.length, 2);
});

test("matchQuoteInPages merges adjacent rects on the same line", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "One reliable",
          normalizedText: normalizeQuoteText("One reliable"),
          rect: [0, 50, 20, 60],
        },
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "method validates",
          normalizedText: normalizeQuoteText("method validates"),
          rect: [22, 50, 42, 60],
        },
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "three outcomes",
          normalizedText: normalizeQuoteText("three outcomes"),
          rect: [44, 50, 70, 60],
        },
      ],
    },
  ];

  const match = matchQuoteInPages(
    "One reliable method validates three outcomes",
    pages,
  );
  assert.ok(match);
  assert.equal(match?.rects.length, 1, "same-line rects should merge into one");
  assert.deepEqual(match?.rects, [[0, 50, 70, 60]]);
});

test("matchQuoteInPages keeps separate rects for different lines", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "End of line one",
          normalizedText: normalizeQuoteText("End of line one"),
          rect: [50, 200, 300, 210],
        },
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "Start of line two",
          normalizedText: normalizeQuoteText("Start of line two"),
          rect: [10, 180, 250, 190],
        },
      ],
    },
  ];

  const match = matchQuoteInPages("End of line one Start of line two", pages);
  assert.ok(match);
  assert.equal(
    match?.rects.length,
    2,
    "rects on different lines should remain separate",
  );
});

test("mergeRectsOnSameLine merges overlapping rects on same y-line", () => {
  const rects = [
    [0, 50, 30, 60],
    [25, 50, 60, 60],
    [55, 50, 80, 60],
  ];
  const merged = mergeRectsOnSameLine(rects);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged, [[0, 50, 80, 60]]);
});

test("mergeRectsOnSameLine preserves rects on different lines", () => {
  const rects = [
    [0, 50, 100, 60],
    [0, 30, 100, 40],
  ];
  const merged = mergeRectsOnSameLine(rects);
  assert.equal(merged.length, 2);
});

test("mergeRectsOnSameLine does not merge same-line rects with large x-gap", () => {
  const rects = [
    [0, 50, 100, 60],
    [300, 50, 400, 60],
  ];
  const merged = mergeRectsOnSameLine(rects);
  assert.equal(
    merged.length,
    2,
    "rects far apart on same line should stay separate",
  );
});

test("matchQuoteInPages uses original text length for sub-span fraction", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "Hello, world! This amazing finding is consistently reproducible after replication",
          normalizedText: normalizeQuoteText(
            "Hello, world! This amazing finding is consistently reproducible after replication",
          ),
          rect: [0, 10, 210, 20],
        },
      ],
    },
  ];

  const match = matchQuoteInPages(
    "amazing finding is consistently reproducible",
    pages,
  );
  assert.ok(match);
  const rect = match!.rects[0];
  assert.ok(rect[0] > 0, "left edge should reflect the unmatched prefix");
  assert.ok(rect[2] < 210, "right edge should exclude trailing text");
});

test("matchQuoteInPages handles bracket-containing text correctly", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "the [1] result is strong across all tested datasets",
          normalizedText: normalizeQuoteText(
            "the [1] result is strong across all tested datasets",
          ),
          rect: [0, 10, 240, 20],
        },
      ],
    },
  ];

  const match = matchQuoteInPages(
    "result is strong across all tested datasets",
    pages,
  );
  assert.ok(match);
  const rect = match!.rects[0];
  // "result" starts at NFKC index 8 out of 24 chars → fraction ≈ 0.333 → x ≈ 80
  assert.ok(rect[0] > 0, `left edge ${rect[0]} should start after the prefix`);
  assert.ok(
    rect[2] <= 240,
    `right edge ${rect[2]} should not exceed span width`,
  );
});

test("matchQuoteInPages rejects short and low-retention candidates", () => {
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: "Theorem 1 and Δ = 0.5",
          normalizedText: normalizeQuoteText("Theorem 1 and Δ = 0.5"),
          rect: [0, 0, 100, 10],
        },
      ],
    },
  ];

  assert.equal(matchQuoteInPages("Theorem 1", pages), undefined);
  assert.equal(matchQuoteInPages("Δ = 0.5", pages), undefined);
  assert.equal(
    matchQuoteInPages("---- ---- ---- ---- ---- ---- ABC ----", pages),
    undefined,
  );
});

test("matchQuoteInPages preserves Greek and CJK letters", () => {
  const greek = "Η μέθοδος επιτυγχάνει αξιόπιστα αποτελέσματα σε κάθε δοκιμή";
  const cjk = "该方法在所有测试数据集上都取得了可靠且一致的结果并显著降低误差";
  const pages = [
    {
      pageIndex: 0,
      pageLabel: "1",
      spans: [
        {
          pageIndex: 0,
          pageLabel: "1",
          text: greek,
          normalizedText: normalizeQuoteText(greek),
          rect: [0, 20, 200, 30],
        },
      ],
    },
    {
      pageIndex: 1,
      pageLabel: "2",
      spans: [
        {
          pageIndex: 1,
          pageLabel: "2",
          text: cjk,
          normalizedText: normalizeQuoteText(cjk),
          rect: [0, 20, 200, 30],
        },
      ],
    },
  ];

  assert.equal(matchQuoteInPages(greek, pages)?.pageIndex, 0);
  assert.equal(matchQuoteInPages(cjk, pages)?.pageIndex, 1);
});

// --- buildNormalizedToOriginalMap direct tests ---

test("buildNormalizedToOriginalMap length matches normalizeQuoteText length (no brackets)", () => {
  const input = "Hello World 123";
  const map = buildNormalizedToOriginalMap(input);
  const normalized = normalizeQuoteText(input);
  assert.equal(
    map.length,
    normalized.length,
    `map length ${map.length} !== normalized length ${normalized.length} for "${input}"`,
  );
});

test("buildNormalizedToOriginalMap length matches normalizeQuoteText length (matched brackets)", () => {
  const input = "the [1] result";
  const map = buildNormalizedToOriginalMap(input);
  const normalized = normalizeQuoteText(input);
  assert.equal(
    map.length,
    normalized.length,
    `map length ${map.length} !== normalized length ${normalized.length} for "${input}"`,
  );
});

test("buildNormalizedToOriginalMap length matches normalizeQuoteText length (unmatched open bracket)", () => {
  const input = "the result [1";
  const map = buildNormalizedToOriginalMap(input);
  const normalized = normalizeQuoteText(input);
  assert.equal(
    map.length,
    normalized.length,
    `map length ${map.length} !== normalized length ${normalized.length} for "${input}"`,
  );
});

test("buildNormalizedToOriginalMap length matches normalizeQuoteText length (nested brackets)", () => {
  const input = "a[[b]]c";
  const map = buildNormalizedToOriginalMap(input);
  const normalized = normalizeQuoteText(input);
  assert.equal(
    map.length,
    normalized.length,
    `map length ${map.length} !== normalized length ${normalized.length} for "${input}"`,
  );
});

test("buildNormalizedToOriginalMap length matches normalizeQuoteText length (empty brackets)", () => {
  const input = "before[]after";
  const map = buildNormalizedToOriginalMap(input);
  const normalized = normalizeQuoteText(input);
  assert.equal(
    map.length,
    normalized.length,
    `map length ${map.length} !== normalized length ${normalized.length} for "${input}"`,
  );
});

test("buildNormalizedToOriginalMap returns empty for empty string", () => {
  assert.deepEqual(buildNormalizedToOriginalMap(""), []);
});

test("buildNormalizedToOriginalMap maps indices correctly for simple text", () => {
  // "ab" after NFKC + strip brackets + alphanumeric filter → "ab" at indices 0 and 1
  const map = buildNormalizedToOriginalMap("ab");
  assert.deepEqual(map, [0, 1]);
});

test("buildNormalizedToOriginalMap maps indices correctly with brackets", () => {
  // "a[1]b" → strip "[1]" → "a" at 0, "b" at 4
  const map = buildNormalizedToOriginalMap("a[1]b");
  assert.deepEqual(map, [0, 4]);
});
