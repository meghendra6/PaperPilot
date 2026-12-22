import * as assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { normalizeQuoteText } from "../src/modules/autoHighlight/pdfMatch";
import {
  createResearchWorkspaceArtifactView,
  createResearchWorkspaceClaimLedgerMarkdown,
  renderResearchWorkspaceArtifactValue,
} from "../src/modules/researchWorkspace/artifactRenderer";
import { createResearchWorkspaceState } from "../src/modules/researchWorkspace/core/researchWorkspace/state";
import type { ResearchWorkspacePaper } from "../src/modules/researchWorkspace/paperSource";
import { ResearchWorkspaceService } from "../src/modules/researchWorkspace/service";

/** Physical pages per attachment, as the local PDF text layer returns them. */
const PAGES: Record<string, string[]> = {
  PDFA: [
    "We introduce GroupNorm-X, which builds on the method of Paper B and improves accuracy by 2.1 points.",
    "We evaluate on ImageNet and compare against Paper B at identical batch sizes.",
  ],
  PDFB: [
    "We propose BatchNorm-Y and train on ImageNet with a batch size of 256.",
  ],
};

function paper(suffix: string): ResearchWorkspacePaper {
  const sourceID = `zotero:1:ITEM${suffix}:PDF${suffix}`;
  return {
    sourceID,
    paperKey: sourceID,
    libraryID: 1,
    itemKey: `ITEM${suffix}`,
    itemID: suffix.charCodeAt(0),
    attachmentID: suffix.charCodeAt(0) + 100,
    attachmentKey: `PDF${suffix}`,
    contentFingerprint: {
      algorithm: "zotero-version-mtime-size-v1",
      value: `fp-${suffix}`,
    },
    title: `Paper ${suffix}`,
    context: PAGES[`PDF${suffix}`].join("\n"),
    extractionQuality: "zotero_text",
  };
}

const A = paper("A");
const B = paper("B");

function evidence(
  source: ResearchWorkspacePaper,
  pageIndex: number | null,
  quote: string,
) {
  return {
    sourceID: source.sourceID,
    libraryID: 1,
    attachmentKey: source.attachmentKey,
    pageIndex,
    pageLabel: null,
    sectionPath: null,
    elementType: "paragraph",
    quote,
    confidence: 0.9,
  };
}

/** Real parsing and quote checks; only the model and the PDF are replaced. */
function service(reply: unknown) {
  const state = createResearchWorkspaceState();
  const prompts: string[] = [];
  return {
    state,
    prompts,
    value: new ResearchWorkspaceService({
      repository: {
        load: async () => state,
        update: async (mutate) => {
          await mutate(state);
          return state;
        },
      },
      agent: {
        run: async (prompt) => {
          prompts.push(prompt);
          return JSON.stringify(reply);
        },
      },
      evidenceVerification: {
        resolveAttachment: async (source) => ({
          libraryID: source.libraryID,
          key: source.attachmentKey,
          getFilePathAsync: async () => source.attachmentKey,
        }),
        extractPages: async (key) =>
          PAGES[key].map((text, pageIndex) => ({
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
          })) as never,
      },
    }),
  };
}

function rendered(
  value: unknown,
  artifactType: "relationship-graph" | "synthesis" | "claim-ledger",
) {
  const { JSDOM } = createRequire(__filename)("jsdom");
  const { document } = new JSDOM("<!doctype html>").window;
  const root = renderResearchWorkspaceArtifactValue(
    document as unknown as Document,
    value,
    { artifactType, onOpenEvidence: () => undefined },
  );
  const cards = Array.from(root.querySelectorAll("article")) as HTMLElement[];
  const parts = (node: ParentNode, selector: string) =>
    (Array.from(node.querySelectorAll(selector)) as HTMLElement[]).map(
      (entry) => entry.textContent ?? "",
    );
  return {
    root,
    cards,
    text: root.textContent ?? "",
    badges: (card: ParentNode) => parts(card, ".pprw-render-badge"),
    notes: (card: ParentNode) => parts(card, ".pprw-render-note"),
  };
}

const NODES = [
  { id: "pA", kind: "paper", label: "Paper A", paperKey: A.sourceID },
  { id: "pB", kind: "paper", label: "Paper B", paperKey: B.sourceID },
  { id: "mX", kind: "method", label: "GroupNorm-X", paperKey: null },
  { id: "dI", kind: "dataset", label: "ImageNet", paperKey: null },
];

function edge(
  id: string,
  source: string,
  kind: string,
  target: string,
  quotes: ReturnType<typeof evidence>[],
  verified = true,
) {
  return {
    id,
    source,
    target,
    kind,
    label: null,
    confidence: 0.9,
    evidence: quotes,
    bibliographicProvenance: null,
    verified,
  };
}

const BUILDS_ON = evidence(
  A,
  0,
  "which builds on the method of Paper B and improves accuracy by 2.1 points",
);
const COMPARES = evidence(
  A,
  1,
  "compare against Paper B at identical batch sizes",
);
const PARAPHRASED = evidence(
  A,
  0,
  "builds on Paper B's method and improves the accuracy by 2.1 points",
);

test("one imperfect relationship does not discard the rest of a finished graph", async () => {
  const run = service({
    nodes: NODES,
    edges: [
      edge("e1", "pA", "introduces", "mX", [BUILDS_ON]),
      edge("e2", "pA", "extends", "pB", [BUILDS_ON]),
      // A second kind for the same pair.
      edge("e3", "pA", "compares", "pB", [COMPARES]),
      // A kind that must start at a paper.
      edge("e4", "mX", "evaluates_on", "dI", [COMPARES]),
      // The model cannot know that the local quote check will fail.
      edge("e5", "pB", "uses", "dI", [PARAPHRASED]),
      edge("e6", "pA", "supports", "pB", [], false),
    ],
  });
  const graph = await run.value.createLiteratureGraph([A, B]);
  assert.equal(run.prompts.length, 1);
  assert.equal(run.state.graphs.length, 1);
  assert.deepEqual(
    graph.edges.map((entry: any) => [
      entry.id,
      entry.kind,
      entry.type,
      entry.modelKind,
      entry.verified,
      entry.adjustments,
    ]),
    [
      ["e1", "introduces", "introduces", undefined, true, undefined],
      ["e2", "extends", "extends", undefined, true, undefined],
      ["e3", "related", "related", "compares", true, ["second-kind"]],
      ["e4", "related", "related", "evaluates_on", true, ["direction"]],
      ["e5", "uses", "uses", undefined, false, ["quote-not-verified"]],
      ["e6", "related", "related", "supports", false, ["second-kind"]],
    ],
  );
  // The converted edges keep their quotes.
  assert.equal(
    graph.edges[2].evidence[0].exactQuote,
    "compare against Paper B at identical batch sizes",
  );

  const view = rendered(graph, "relationship-graph");
  assert.match(
    view.notes(view.root)[0],
    /^4 of 6 relationships were adjusted: 1 marked not verified .*; 3 saved as “Related”/,
  );
  assert.deepEqual(view.notes(view.cards[2]), [
    "The model also called this pair “Compares”. Paper Pilot keeps one type for each pair.",
  ]);
  assert.deepEqual(view.notes(view.cards[3]), [
    "The model called this “Evaluates on”, which does not fit these two nodes.",
  ]);
  assert.deepEqual(view.notes(view.cards[1]), []);
});

test("a pair keeps the kind whose quote was found in the PDF", async () => {
  const run = service({
    nodes: NODES,
    edges: [
      edge("e1", "pA", "extends", "pB", [PARAPHRASED]),
      edge("e2", "pA", "compares", "pB", [COMPARES]),
      edge("e3", "pA", "related", "pB", [], false),
    ],
  });
  const graph = await run.value.createLiteratureGraph([A, B]);
  assert.deepEqual(
    graph.edges.map((entry: any) => [
      entry.kind,
      entry.modelKind,
      entry.verified,
    ]),
    [
      ["related", "extends", false],
      ["compares", undefined, true],
      ["related", undefined, false],
    ],
  );
});

test("an evidence entry that names its paper wrongly does not discard a finished graph", async () => {
  // Without a quote and a location, the quote check does not look at an entry.
  const unquoted = (sourceID: string | null, attachmentKey: string) =>
    ({
      ...evidence(A, null, ""),
      sourceID,
      attachmentKey,
      quote: null,
    }) as never;
  const run = service({
    nodes: NODES,
    edges: [
      edge("e1", "pA", "extends", "pB", [
        unquoted("Paper A", "PDFA"),
        BUILDS_ON,
      ]),
      edge("e2", "pA", "uses", "dI", [unquoted("Paper A", "PDFA")]),
      edge("e3", "pB", "uses", "dI", [unquoted(A.sourceID, "PDFB")], false),
      edge("e4", "pA", "introduces", "mX", [
        unquoted(null, "PDFA"),
        unquoted(A.sourceID, "PDFA"),
      ]),
      edge("e5", "pB", "related", "mX", [], false),
    ],
  });
  const graph = await run.value.createLiteratureGraph([A, B]);
  assert.equal(run.prompts.length, 1);
  assert.equal(run.state.graphs.length, 1);
  assert.deepEqual(
    graph.edges.map((entry: any) => [
      entry.id,
      entry.evidence.length,
      entry.verified,
      entry.verificationState,
      entry.provenance,
      entry.adjustments,
    ]),
    [
      ["e1", 1, true, "verified", "local-evidence", undefined],
      ["e2", 0, false, "inferred", "inferred", ["source-mismatch"]],
      ["e3", 0, false, "inferred", "inferred", ["source-mismatch"]],
      ["e4", 1, false, "inferred", "inferred", ["quote-not-verified"]],
      ["e5", 0, false, "inferred", "inferred", undefined],
    ],
  );
  const view = rendered(graph, "relationship-graph");
  assert.equal(
    view.notes(view.root)[0],
    "3 of 5 relationships were adjusted: 1 marked not verified because no quote could be matched in the PDF; 2 saved as not verified because the evidence did not name its paper correctly.",
  );
});

test("a graph without corrections, and one saved by an earlier version, has no note", async () => {
  const run = service({
    nodes: NODES,
    edges: [edge("e1", "pA", "extends", "pB", [BUILDS_ON])],
  });
  const graph = await run.value.createLiteratureGraph([A, B]);
  assert.equal("adjustments" in graph.edges[0], false);
  const view = rendered(graph, "relationship-graph");
  assert.deepEqual(view.notes(view.root), []);
});

test("a graph reply with a broken structure is still rejected after one correction run", async () => {
  for (const reply of [
    { nodes: NODES },
    {
      nodes: NODES,
      edges: [edge("e1", "pA", "extends", "missing", [BUILDS_ON])],
    },
    { nodes: NODES, edges: [edge("e1", "pA", "invented", "pB", [BUILDS_ON])] },
    { nodes: [...NODES, NODES[0]], edges: [] },
  ]) {
    const run = service(reply);
    await assert.rejects(
      run.value.createLiteratureGraph([A, B]),
      /returned an answer in the wrong form twice/,
    );
    assert.equal(run.prompts.length, 2);
    assert.equal(run.state.graphs.length, 0);
  }
});

test("the graph prompt states the direction rule and the one-kind rule", async () => {
  const run = service({
    nodes: NODES,
    edges: [edge("e1", "pA", "extends", "pB", [BUILDS_ON])],
  });
  await run.value.createLiteratureGraph([A, B]);
  assert.match(
    run.prompts[0],
    /introduces, uses, and evaluates_on edges must start at a paper node/,
  );
  assert.match(
    run.prompts[0],
    /at most one edge for each ordered source and target pair/,
  );
});

function statement(text: string, support: string, quotes: unknown[]) {
  return {
    statement: text,
    sourceIDs: [A.sourceID],
    evidence: quotes,
    support,
    uncertainty: null,
  };
}

test("a found quote does not raise the synthesis model's own support label", async () => {
  const run = service({
    answer: "Paper A reports a gain. The cost question stays open.",
    claims: [
      statement("Paper A gains 2.1 points.", "verified", [BUILDS_ON]),
      statement("Paper A is cheaper to train.", "insufficient", [COMPARES]),
      statement("Paper A would scale to video.", "inferred", [
        COMPARES,
        PARAPHRASED,
      ]),
      statement("Paper A gains 21 points.", "verified", [PARAPHRASED]),
    ],
    agreements: [],
    contradictions: [],
    unresolvedUncertainty: [],
    freshnessWarnings: [],
  });
  const synthesis = await run.value.createProjectSynthesis([A, B], "Cost?", {});
  assert.deepEqual(
    synthesis.claims.map((entry: any) => [
      entry.support,
      entry.quoteVerified,
      entry.paperSupported,
    ]),
    [
      ["verified", true, true],
      ["insufficient", true, false],
      ["inferred", true, false],
      ["inferred", false, false],
    ],
  );

  const view = rendered(synthesis, "synthesis");
  assert.deepEqual(
    view.cards.map((card) => view.badges(card).slice(0, 2)),
    [
      ["Support: verified", "1 of 1 quote found in the PDF"],
      ["Support: insufficient", "1 of 1 quote found in the PDF"],
      ["Support: inferred", "1 of 2 quotes found in the PDF"],
      ["Support: inferred", "0 of 1 quote found in the PDF"],
    ],
  );
  assert.deepEqual(
    view.cards.map((card) =>
      Boolean(
        card
          .querySelector(".pprw-render-badge")
          ?.classList.contains("pprw-render-badge--success"),
      ),
    ),
    [true, false, false, false],
  );
});

test("a synthesis saved by 1.0.3 does not present its label as the model's judgment", () => {
  const saved = {
    answer: "Saved answer.",
    question: "Cost?",
    claims: [
      {
        ...statement("Paper A is cheaper to train.", "verified", [
          { ...COMPARES, verification: { status: "verified" } },
        ]),
        paperSupported: true,
      },
      {
        ...statement("Paper A would scale to video.", "insufficient", []),
        paperSupported: false,
      },
    ],
    agreements: [],
    contradictions: [],
    unresolvedUncertainty: [],
    freshnessWarnings: [],
    coverage: {},
  };
  const view = rendered(saved, "synthesis");
  assert.deepEqual(
    view.cards.map((card) => view.badges(card).slice(0, 2)),
    [
      ["Support: not recorded", "1 of 1 quote found in the PDF"],
      ["Support: insufficient", "No quote"],
    ],
  );
});

test("a found quote does not raise the claim ledger model's own status", async () => {
  const claim = (
    id: string,
    verificationStatus: string | undefined,
    support: unknown[] = [BUILDS_ON],
  ) => ({
    id,
    text: `Claim ${id}`,
    kind: "author_claim",
    confidence: 0.9,
    support,
    contradictions: [],
    ...(verificationStatus ? { verificationStatus } : {}),
  });
  const run = service({
    claims: [
      claim("verified", "verified"),
      claim("low-confidence", "verified", [{ ...BUILDS_ON, confidence: 0.6 }]),
      claim("omitted", undefined, [{ ...BUILDS_ON, confidence: 0.6 }]),
      claim("partial", "partially_verified"),
      claim("partial-quotes", "partially_verified", [BUILDS_ON, PARAPHRASED]),
      claim("unverified", "unverified"),
      claim("conflicting", "conflicting"),
      claim("no-quote", "verified", [PARAPHRASED]),
    ],
  });
  run.state.papers[A.paperKey] = {} as never;
  const ledger = await run.value.extractClaims(A);
  assert.deepEqual(
    ledger.claims.map((entry: any) => [
      entry.id,
      entry.modelStatus,
      entry.verificationStatus,
    ]),
    [
      ["verified", "verified", "verified"],
      ["low-confidence", "verified", "verified"],
      ["omitted", undefined, "verified"],
      ["partial", "partially_verified", "partially_verified"],
      ["partial-quotes", "partially_verified", "partially_verified"],
      ["unverified", "unverified", "unverified"],
      ["conflicting", "conflicting", "conflicting"],
      ["no-quote", "verified", "unverified"],
    ],
  );

  const view = createResearchWorkspaceArtifactView(ledger, "claim-ledger");
  assert.equal(view.kind, "claim-ledger");
  if (view.kind !== "claim-ledger") return;
  assert.deepEqual(
    view.claims.map((entry) => [entry.reviewStatus, entry.modelDoubt]),
    [
      ["ready", undefined],
      ["ready", undefined],
      ["ready", undefined],
      ["needs-review", "partially_verified"],
      ["needs-review", "partially_verified"],
      ["needs-review", "unverified"],
      ["needs-review", "conflicting"],
      ["needs-review", undefined],
    ],
  );
  assert.equal(view.summary.readyToCite, 3);
  assert.match(
    rendered(ledger, "claim-ledger").text,
    /The quote is in the PDF, but the model judged that it does not establish this claim\./,
  );
  assert.match(
    createResearchWorkspaceClaimLedgerMarkdown(ledger) ?? "",
    /the model judged that it supports only part of this claim/,
  );
  // The prompt defines the labels, since they now decide what is ready to cite.
  assert.match(
    run.prompts[0],
    /unverified when the support does not establish/,
  );
});

test("a claim ledger saved by 1.0.3 keeps its review status", () => {
  const found = { ...BUILDS_ON, verification: { status: "verified" } };
  const missing = { ...PARAPHRASED, verification: { status: "not-found" } };
  const view = createResearchWorkspaceArtifactView(
    {
      claims: [
        ["verified", [found]],
        ["partially_verified", [found, missing]],
        ["unverified", [missing]],
      ].map(([verificationStatus, support], index) => ({
        id: `c${index}`,
        text: `Claim ${index}`,
        kind: "author_claim",
        support,
        contradictions: [],
        verificationStatus,
      })),
    },
    "claim-ledger",
  );
  assert.equal(view.kind, "claim-ledger");
  if (view.kind !== "claim-ledger") return;
  assert.deepEqual(
    view.claims.map((entry) => [entry.reviewStatus, entry.modelDoubt]),
    [
      ["ready", undefined],
      ["ready", undefined],
      ["needs-review", undefined],
    ],
  );
});
