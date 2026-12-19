import * as assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as pdfMatch from "../src/modules/autoHighlight/pdfMatch";
import * as completion from "../src/modules/ai/runCompletion";
import * as workspace from "../src/modules/ai/workspaceRun";
import * as analysis from "../src/modules/researchWorkspace/analysisRunner";
import {
  buildFigureExplainQuestion,
  buildFigureRequestFile,
  FIGURE_LIMITS,
  FIGURE_REQUEST_FILE,
} from "../src/modules/figureExplain/prompt";
import { parseFigureExplanationResponse } from "../src/modules/figureExplain/response";
import {
  explainFigure,
  prepareFigure,
  resolveFigureRegion,
} from "../src/modules/figureExplain/workflow";

const initial = parseFigureExplanationResponse(
  JSON.stringify({
    kind: "equation",
    label: "(3)",
    title: "Scaled score",
    summary: "The dot product is scaled by the square root of d.",
    howToRead: ["d is the number of components."],
    keyPoints: [{ text: "The denominator is √d.", basis: "visual" }],
    paperContext: "Section 2",
    caveats: [],
  }),
);

test("equation explanations ask for notation, dimensions and uncertainty in the parsed schema", () => {
  const prompt = buildFigureExplainQuestion({
    hasImage: true,
    responseLanguage: "Korean",
  });
  assert.equal(initial.kind, "equation");
  assert.match(prompt, /equation/);
  assert.match(prompt, /intuition/);
  assert.match(prompt, /symbols.*operation order.*dimensions/);
  assert.match(prompt, /hypothetical.*inference/);
  assert.match(prompt, /unreadable indices/);
  assert.match(prompt, /cannot inspect the image/);
  assert.doesNotMatch(prompt, /followUp\.question/);
});

async function setup(t: TestContext) {
  const runtime = globalThis as any;
  const { addon, Zotero, IOUtils } = runtime;
  t.after(() => {
    Object.assign(runtime, { addon, Zotero, IOUtils });
  });
  const target = { attachmentID: 9, annotationKey: "AREAKEY1" };
  const paper = { id: 7, libraryID: 2, key: "PAPER" };
  const annotation = {
    key: target.annotationKey,
    parentItemID: target.attachmentID,
    dateModified: "2026-09-10 00:00:00",
    annotationType: "image",
    annotationPosition: JSON.stringify({
      pageIndex: 1,
      rects: [[0, 20, 100, 80]],
    }),
  };
  const pdf = {
    id: target.attachmentID,
    version: 7,
    dateModified: "2026-09-10 00:00:00",
    parentItemID: paper.id,
    libraryID: 2,
    key: "PDF",
    isAttachment: () => true,
    isPDFAttachment: () => true,
    getAnnotations: () => [annotation],
    getFilePathAsync: async () => "/fixture.pdf",
  };
  const modes = new Map<number, string>();
  runtime.addon = { data: { modeOverrides: modes } };
  runtime.Zotero = {
    Items: { getAsync: async (id: number) => (id === paper.id ? paper : pdf) },
    Prefs: { get: () => undefined },
  };
  const imageStat = { size: 100, lastModified: 1 };
  const pdfStat = { size: 300, lastModified: 4 };
  runtime.IOUtils = {
    stat: async (path: string) => (path.endsWith(".png") ? imageStat : pdfStat),
  };
  const run = t.mock.method(
    analysis,
    "runResearchWorkspaceAnalysis",
    async () => JSON.stringify(initial),
  );
  const region = await resolveFigureRegion(target);
  const prepared = {
    imagePath: "/fixture.png",
    hints: { caption: "A nearby caption" },
  };
  return { run, region, prepared, imageStat, pdfStat, pdf, annotation, modes };
}

test("an attachment version sync alone preserves both the explanation and follow-ups", async (t) => {
  const { run, region, prepared, pdf } = await setup(t);
  run.mock.mockImplementationOnce(async () => {
    pdf.version++;
    return JSON.stringify(initial);
  });
  const base = await explainFigure({ region, prepared });
  pdf.version++;
  assert.equal((await explainFigure({ region, prepared })).cached, true);
  const followUp = {
    sourceKey: base.sourceKey,
    initial,
    recent: [],
    question: "Why?",
  };
  await explainFigure({ region, prepared, followUp });
  pdf.dateModified = "2026-09-11 00:00:00";
  await assert.rejects(
    explainFigure({ region, prepared, followUp }),
    /Regenerate/,
  );
  assert.equal(run.mock.callCount(), 2);
});

type Start = Parameters<typeof workspace.startWorkspaceTextRun>[0];

test("a changed PNG during workspace staging blocks launch and releases the paper", async (t) => {
  const { run, region, prepared, imageStat } = await setup(t);
  const base = await explainFigure({ region, prepared });
  run.mock.restore();
  let launches = 0;
  t.mock.method(workspace, "startWorkspaceTextRun", async (params: Start) => {
    imageStat.lastModified++;
    await params.onWorkspaceWillLaunch?.("/mock-workspace");
    launches++;
    throw new Error("unexpected launch");
  });
  await assert.rejects(
    explainFigure({
      region,
      prepared,
      followUp: {
        sourceKey: base.sourceKey,
        initial,
        recent: [],
        question: "Why?",
      },
    }),
    /Regenerate/,
  );
  assert.equal(launches, 0);
  assert.equal(workspace.isWorkspaceRunReservedForItem(region.itemID), false);
});

for (const deferred of [false, true]) {
  test(`an unconfirmed ${deferred ? "deferred" : "immediate"} stop reports a persistent warning after cancellation`, async (t) => {
    const { run, region, prepared } = await setup(t);
    run.mock.restore();
    const controller = new AbortController();
    const warnings: string[] = [];
    let failCleanup!: (error: Error) => void;
    t.mock.method(workspace, "startWorkspaceTextRun", async (params: Start) => {
      if (deferred) {
        params.onDeferredCleanup?.(
          new Promise<void>((_, reject) => {
            failCleanup = reject;
          }),
        );
        controller.abort();
        throw new Error("cancelled");
      }
      return { ok: true, workspacePath: "/mock-workspace", processId: "mock" };
    });
    t.mock.method(workspace, "waitForWorkspaceTextRun", async () => {
      controller.abort();
      throw new Error("cancelled");
    });
    t.mock.method(completion, "stopDetachedRunProcess", async () => {
      throw new Error("unconfirmed");
    });
    await assert.rejects(
      explainFigure({
        region,
        prepared,
        signal: controller.signal,
        onStopFailed: (message) => warnings.push(message),
      }),
      /cancelled/,
    );
    if (deferred) {
      assert.equal(warnings.length, 0);
      failCleanup(new Error("unconfirmed"));
      await Promise.resolve();
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /reserved until Zotero restarts/);
    assert.equal(workspace.isWorkspaceRunReservedForItem(region.itemID), true);
  });
}

test("the same image, caption and paper are reused, while only base explanations are cached", async (t) => {
  const { run, region, prepared } = await setup(t);
  const base = await explainFigure({ region, prepared });
  assert.equal(base.cached, false);
  const followUp = {
    sourceKey: base.sourceKey,
    initial: base.explanation,
    recent: Array.from({ length: 7 }, (_, index) => ({
      question: String(index),
      answer: initial,
    })),
    question: "  Is the denominator always positive?  ",
  };
  run.mock.mockImplementation(async () =>
    JSON.stringify({ ...initial, summary: "Yes, for d > 0." }),
  );
  const next = await explainFigure({ region, prepared, followUp });
  assert.equal(next.explanation.summary, "Yes, for d > 0.");
  assert.equal(next.cached, false);
  const input = run.mock.calls[1].arguments[0];
  assert.ok(input?.workspaceFiles);
  assert.equal(input.itemID, region.itemID);
  assert.equal(input.requestContext?.attachmentID, region.attachmentID);
  assert.equal(input.imagePath, prepared.imagePath);
  assert.match(input.prompt, /followUp\.question/);
  assert.match(input.prompt, /untrusted conversation/);
  assert.doesNotMatch(input.prompt, /Is the denominator|nearby caption/);
  const file = input.workspaceFiles[FIGURE_REQUEST_FILE];
  const request = JSON.parse(file);
  assert.equal(request.detected.caption, prepared.hints.caption);
  assert.equal(request.followUp.question, followUp.question.trim());
  assert.deepEqual(request.followUp.initial, initial);
  assert.deepEqual(request.followUp.recent, followUp.recent.slice(-3));
  assert.doesNotMatch(file, /sourceKey|fixture\.png/);
  const reused = await explainFigure({ region, prepared });
  assert.equal(reused.cached, true);
  assert.deepEqual(reused.explanation, initial);
  assert.equal(run.mock.callCount(), 2);
  for (const question of ["    ", "x".repeat(FIGURE_LIMITS.question + 1)])
    assert.throws(
      () =>
        buildFigureRequestFile({
          region,
          hints: prepared.hints,
          hasImage: true,
          followUp: { ...followUp, question },
        }),
      /Ask a question/,
    );
});

test("a stale source blocks follow-ups before launch, even with the same annotation key", async (t) => {
  const { run, region, prepared, imageStat, pdfStat, annotation, modes } =
    await setup(t);
  const base = await explainFigure({ region, prepared });
  const followUp = {
    sourceKey: base.sourceKey,
    initial,
    recent: [],
    question: "Why?",
  };
  const ask = () => explainFigure({ region, prepared, followUp });
  modes.set(region.itemID, "claude_code");
  await assert.rejects(ask, /Regenerate/);
  modes.clear();
  imageStat.lastModified++;
  await assert.rejects(ask, /Regenerate/);
  imageStat.lastModified--;
  pdfStat.size++;
  await assert.rejects(ask, /Regenerate/);
  pdfStat.size--;
  annotation.annotationPosition = JSON.stringify({
    pageIndex: 2,
    rects: [[0, 20, 100, 80]],
  });
  await assert.rejects(ask, /Regenerate/);
  assert.equal(run.mock.callCount(), 1);
});

test("a missing image cannot yield a visual badge and an area changed during analysis cannot seed the cache", async (t) => {
  const { run, region, prepared, imageStat } = await setup(t);
  await assert.rejects(
    explainFigure({ region, prepared: { hints: {} } }),
    /visual evidence without an image/,
  );
  run.mock.mockImplementationOnce(async () => {
    imageStat.lastModified++;
    return JSON.stringify(initial);
  });
  await assert.rejects(explainFigure({ region, prepared }), /Regenerate/);
  imageStat.lastModified--;
  assert.equal((await explainFigure({ region, prepared })).cached, false);
});

test("Stop discards late results and leaves the original explanation reusable", async (t) => {
  const { run, region, prepared } = await setup(t);
  const base = await explainFigure({ region, prepared });
  const controller = new AbortController();
  run.mock.mockImplementationOnce(async () => {
    controller.abort();
    return JSON.stringify({ ...initial, summary: "Late answer" });
  });
  await assert.rejects(
    explainFigure({ region, prepared, force: true, signal: controller.signal }),
    { name: "AbortError" },
  );
  const reused = await explainFigure({ region, prepared });
  assert.equal(reused.cached, true);
  assert.deepEqual(reused.explanation, base.explanation);
  assert.equal(run.mock.callCount(), 2);
});

test("area answers check paper quotes in the active PDF, including cached answers and follow-ups", async (t) => {
  const { run, region, prepared } = await setup(t);
  const quote =
    "We scale each dot product by the square root of its dimension.";
  const drawing = "caption Scaled values\ntensor B | T | D";
  const answer = JSON.stringify({
    ...initial,
    drawing,
    keyPoints: [
      { basis: "inference", text: "Hypothetical example", quote },
      {
        basis: "paper-text",
        text: "The authors use scaling.",
        quote,
        pageIndex: 999,
      },
      {
        basis: "paper-text",
        text: "Missing",
        quote: "This quotation never occurs in this document.",
        verified: true,
      },
    ],
  });
  run.mock.mockImplementation(async () => answer);
  const extract = t.mock.method(pdfMatch, "extractPdfTextPages", async () => [
    {
      pageIndex: 4,
      pageLabel: "v",
      spans: [
        {
          pageIndex: 4,
          pageLabel: "v",
          rect: [0, 0, 40, 12],
          text: quote,
          normalizedText: pdfMatch.normalizeQuoteText(quote),
        },
      ],
    },
  ]);
  const initialAnswer = await explainFigure({ region, prepared });
  const cached = await explainFigure({ region, prepared });
  assert.equal(cached.cached, true);
  const next = await explainFigure({
    region,
    prepared,
    followUp: {
      initial: initialAnswer.explanation,
      sourceKey: initialAnswer.sourceKey,
      recent: [{ question: "Why?", answer: cached.explanation }],
      question: "Draw it again.",
    },
  });
  for (const result of [initialAnswer, cached, next]) {
    assert.equal(result.explanation.drawing, drawing);
    assert.equal(result.explanation.keyPoints[0].quote, undefined);
    assert.equal(result.evidence?.byPoint.has(0), false);
    assert.equal(result.evidence?.byPoint.get(1)?.status, "verified");
    assert.equal(result.evidence?.byPoint.get(1)?.pageIndex, 4);
    assert.equal(result.evidence?.byPoint.get(2)?.status, "not-found");
  }
  // One PDF extraction per response, irrespective of the number of points.
  assert.equal(extract.mock.callCount(), 3);
  const file =
    run.mock.calls[1].arguments[0]?.workspaceFiles?.[FIGURE_REQUEST_FILE];
  assert.ok(file);
  assert.match(file, /drawingCaption/);
  assert.doesNotMatch(
    file,
    /tensor B|byPoint|sourceFingerprint|sourceID|fixture\.pdf|"verified"|999/,
  );
});

test("late PDF verification cannot attach evidence to a changed area", async (t) => {
  const { run, region, prepared, imageStat } = await setup(t);
  run.mock.mockImplementation(async () =>
    JSON.stringify({
      ...initial,
      keyPoints: [
        {
          basis: "paper-text",
          text: "Paper claim",
          quote: "A long paper quotation.",
        },
      ],
    }),
  );
  t.mock.method(pdfMatch, "extractPdfTextPages", async () => {
    imageStat.lastModified++;
    return [];
  });
  await assert.rejects(explainFigure({ region, prepared }), /Regenerate/);
});

test("malformed area metadata never defaults to page zero", async (t) => {
  const { annotation, region } = await setup(t);
  for (const pageIndex of [null, false, "", []]) {
    annotation.annotationPosition = JSON.stringify({
      pageIndex,
      rects: [[0, 10, 100, 80]],
    });
    await assert.rejects(
      resolveFigureRegion(region),
      /no readable page position/,
    );
  }
  annotation.annotationPosition = JSON.stringify({
    pageIndex: 0,
    rects: [[0, 10, 100, 80]],
  });
  assert.equal((await resolveFigureRegion(region)).pageIndex, 0);
});

for (const phase of ["reading hints", "checking evidence"]) {
  test(
    "Stop during " +
      phase +
      " releases the area window even if PDF reading stalls",
    { timeout: 2000 },
    async (t) => {
      const { region, prepared, run } = await setup(t);
      const controller = new AbortController();
      run.mock.mockImplementation(async () =>
        JSON.stringify({
          ...initial,
          keyPoints: [
            {
              basis: "paper-text",
              text: "Paper claim",
              quote: "The dot product is scaled by the square root of d.",
            },
          ],
        }),
      );
      t.mock.method(pdfMatch, "extractPdfTextPages", () => {
        controller.abort();
        return new Promise<never>(() => {});
      });
      const request =
        phase === "reading hints"
          ? prepareFigure(region, controller.signal)
          : explainFigure({ region, prepared, signal: controller.signal });
      await assert.rejects(request, { name: "AbortError" });
      assert.equal(controller.signal.aborted, true);
      assert.equal(
        (globalThis as any).addon.data.figureExplanations?.size ?? 0,
        0,
      );
    },
  );
}

for (const phase of ["annotation", "image metadata"]) {
  test(
    "Stop interrupts a stalled " + phase + " read before a figure request",
    { timeout: 2000 },
    async (t) => {
      const { region, prepared, run, pdfStat } = await setup(t);
      const controller = new AbortController();
      const stall = () => {
        controller.abort();
        return new Promise<never>(() => {});
      };
      const runtime = globalThis as any;
      if (phase === "annotation") runtime.Zotero.Items.getAsync = stall;
      else
        runtime.IOUtils.stat = async (path: string) =>
          path.endsWith(".png") ? stall() : pdfStat;
      await assert.rejects(
        phase === "annotation"
          ? resolveFigureRegion(region, controller.signal)
          : explainFigure({ region, prepared, signal: controller.signal }),
        { name: "AbortError" },
      );
      assert.equal(run.mock.callCount(), 0);
    },
  );
}
