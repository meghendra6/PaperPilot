import { test } from "node:test";
import * as assert from "node:assert/strict";

import {
  applyContradictionGapReview,
  buildContradictionGapDashboard,
  carryForwardContradictionGapReviews,
  classifyMetricDirection,
} from "../src/modules/researchWorkspace/contradictionGap";
import { EVIDENCE_VERIFIER_VERSION } from "../src/modules/researchWorkspace/evidenceVerification";
import { createResearchWorkspaceArtifactView } from "../src/modules/researchWorkspace/artifactRenderer";
import type {
  ResearchWorkspaceArtifact,
  ResearchWorkspaceSourceRecord,
} from "../src/modules/researchWorkspace/persistence/contracts";
import type { ResearchWorkspaceProjectDetails } from "../src/modules/researchWorkspace/projectController";
import { referencePassages } from "../src/modules/studio/referenceEvidence";

const NOW = "2026-08-30T12:00:00.000Z";

test("Studio citation passages reuse current workspace evidence and cannot cross citation source scope", () => {
  const details = fixture();
  const passages = referencePassages(details, "pp_1_ITEM-A");
  assert.ok(passages.length > 0);
  assert.ok(
    passages.every(
      (passage) => passage.reference.sourceID === "zotero:1:ITEM-A:PDF-A",
    ),
  );
  assert.ok(
    passages.every((passage) => passage.quote === "Evidence from Paper A"),
  );
  assert.deepEqual(referencePassages(details, "unrelated-key"), []);
  details.sources[0].contentFingerprint!.value = "changed-pdf";
  assert.deepEqual(referencePassages(details, "pp_1_ITEM-A"), []);
});

test("metric direction handles negation, metric polarity, and bare values", () => {
  assert.equal(
    classifyMetricDirection("no improvement", "accuracy"),
    "neutral",
  );
  assert.equal(
    classifyMetricDirection("did not outperform", "F1 score"),
    "neutral",
  );
  assert.equal(
    classifyMetricDirection("higher latency", "latency"),
    "negative",
  );
  assert.equal(
    classifyMetricDirection("reduced error", "error rate"),
    "positive",
  );
  assert.equal(classifyMetricDirection(12, "accuracy"), undefined);
  assert.equal(classifyMetricDirection(-2, "error delta"), "positive");
});

function source(suffix: string): ResearchWorkspaceSourceRecord {
  return {
    sourceID: `zotero:1:ITEM-${suffix}:PDF-${suffix}`,
    identity: {
      libraryID: 1,
      itemKey: `ITEM-${suffix}`,
      attachmentKey: `PDF-${suffix}`,
      standaloneAttachment: false,
    },
    title: `Paper ${suffix}`,
    contentFingerprint: {
      algorithm: "zotero-version-mtime-size-v1",
      value: `fingerprint-${suffix}`,
    },
    extractionQuality: "structured",
    extractionNotes: [],
    availability: "ready",
    lastResolvedAt: NOW,
    lastExtractedAt: NOW,
  };
}

function evidence(entry: ResearchWorkspaceSourceRecord, verified = true) {
  return {
    sourceID: entry.sourceID,
    libraryID: entry.identity.libraryID,
    itemKey: entry.identity.itemKey,
    attachmentKey: entry.identity.attachmentKey,
    pageIndex: 1,
    exactQuote: `Evidence from ${entry.title}`,
    schemaVersion: 2,
    verification: {
      status: verified ? "verified" : "not-found",
      method: "pdf-exact-quote",
      ...(verified ? { verifiedAt: NOW } : {}),
      verifierVersion: EVIDENCE_VERIFIER_VERSION,
    },
  };
}

function artifact(params: {
  artifactID: string;
  type: ResearchWorkspaceArtifact["type"];
  sources: ResearchWorkspaceSourceRecord[];
  payload: unknown;
  status?: ResearchWorkspaceArtifact["status"];
  fingerprints?: string[];
}): ResearchWorkspaceArtifact {
  return {
    artifactID: params.artifactID,
    projectID: "project-gap",
    type: params.type,
    title: params.artifactID,
    version: 1,
    status: params.status ?? "complete",
    sourceIDs: params.sources.map((entry) => entry.sourceID),
    lineage: {
      inputs: params.sources.map((entry, index) => ({
        sourceID: entry.sourceID,
        contentFingerprint:
          params.fingerprints?.[index] ?? entry.contentFingerprint!.value,
        contextProjectionFingerprint: `projection-${entry.identity.itemKey}`,
      })),
      operation: params.type,
      operationVersion: `${params.type}-v1`,
      promptVersion: `${params.type}-prompt-v1`,
      parserVersion: `${params.type}-parser-v1`,
      evidenceVerifierVersion: EVIDENCE_VERIFIER_VERSION,
      providerMode: "codex_cli",
      runID: `run-${params.artifactID}`,
    },
    payload: params.payload,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: NOW,
  };
}

function fixture(): ResearchWorkspaceProjectDetails {
  const one = source("A");
  const two = source("B");
  const three = source("C");
  const matrixCells: unknown[] = [];
  const addCell = (
    paper: ResearchWorkspaceSourceRecord,
    columnId: string,
    value: string,
  ) => {
    matrixCells.push({
      paperKey: paper.sourceID,
      columnId,
      value,
      displayValue: value,
      status: "extracted",
      evidence: [evidence(paper)],
    });
  };
  for (const paper of [one, two, three]) {
    addCell(paper, "method", "randomized");
    addCell(paper, "dataset", "D1");
  }
  addCell(one, "population", "adults");
  addCell(two, "population", "adults");
  addCell(three, "population", "children");
  addCell(one, "mortality-rate", "increased");
  addCell(two, "mortality-rate", "decreased");
  addCell(three, "mortality-rate", "decreased");

  const artifacts = [
    artifact({
      artifactID: "artifact-matrix",
      type: "evidence-matrix",
      sources: [one, two, three],
      payload: {
        matrix: {
          columns: [
            { id: "method", label: "Method" },
            { id: "dataset", label: "Dataset" },
            { id: "population", label: "Population" },
            { id: "mortality-rate", label: "Mortality rate" },
          ],
          cells: matrixCells,
        },
      },
    }),
    artifact({
      artifactID: "artifact-synthesis",
      type: "synthesis",
      sources: [one, three],
      payload: {
        claims: [
          {
            statement: "Shared finding",
            evidence: [evidence(one), evidence(three)],
          },
        ],
        agreements: [],
        contradictions: [
          {
            statement: "Upstream contrast without comparable design",
            paperSupported: true,
            evidence: [evidence(one), evidence(three)],
          },
        ],
      },
    }),
    artifact({
      artifactID: "artifact-ledger",
      type: "claim-ledger",
      sources: [one],
      payload: {
        claims: [
          {
            text: "Unverified summary must not become a fact",
            verificationStatus: "verified",
            support: [evidence(one, false)],
          },
          {
            text: "Foreign scoped evidence must not become a fact",
            verificationStatus: "verified",
            support: [evidence(three)],
          },
          {
            text: "Single-source verified claim",
            support: [evidence(one)],
          },
        ],
      },
    }),
    artifact({
      artifactID: "artifact-stale",
      type: "synthesis",
      sources: [one, two],
      status: "stale",
      payload: {
        claims: [],
        agreements: [],
        contradictions: [
          {
            statement: "Dramatic stale contrast",
            evidence: [evidence(one), evidence(two)],
          },
        ],
      },
    }),
    artifact({
      artifactID: "artifact-old-fingerprint",
      type: "claim-ledger",
      sources: [two],
      fingerprints: ["old-fingerprint"],
      payload: {
        claims: [
          {
            text: "Fingerprint mismatch",
            support: [evidence(two)],
          },
        ],
      },
    }),
  ];
  return {
    project: {
      projectID: "project-gap",
      name: "Gap project",
      artifactIDs: artifacts.map((entry) => entry.artifactID),
      runIDs: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
    projectRevision: 2,
    members: [one, two, three].map((entry) => ({
      sourceID: entry.sourceID,
      role: "candidate" as const,
      reviewStatus: "unreviewed" as const,
      addedAt: NOW,
      updatedAt: NOW,
    })),
    membersRevision: 3,
    sources: [one, two, three],
    artifacts,
    warnings: [],
  };
}

test("dashboard admits only current, exact, individually verified evidence", () => {
  const dashboard = buildContradictionGapDashboard({
    details: fixture(),
    generatedAt: NOW,
  });
  assert.equal(dashboard.coverage.includedSources, 3);
  assert.equal(dashboard.coverage.admittedArtifacts, 3);
  assert.equal(dashboard.coverage.excludedArtifacts, 2);
  assert.equal(dashboard.coverage.directContradictions, 1);
  assert.equal(dashboard.coverage.nonComparable, 1);
  assert.equal(dashboard.coverage.uncertain, 1);
  assert.equal(dashboard.coverage.multiSourceSupport, 2);
  assert(
    dashboard.relationships.some(
      (entry) => entry.classification === "direct-contradiction",
    ),
  );
  assert(
    dashboard.relationships.some(
      (entry) => entry.classification === "non-comparable",
    ),
  );
  assert(
    dashboard.relationships.some(
      (entry) => entry.classification === "uncertain",
    ),
  );
  const statements = dashboard.atoms.map((entry) => entry.statement).join("\n");
  assert.doesNotMatch(statements, /Unverified summary/);
  assert.doesNotMatch(statements, /Foreign scoped evidence/);
  assert.doesNotMatch(statements, /Dramatic stale contrast/);
  assert.doesNotMatch(statements, /Fingerprint mismatch/);
  assert(
    dashboard.gaps.some(
      (entry) =>
        entry.kind === "missing-verified-evidence" &&
        entry.statement.includes("Unverified summary"),
    ),
  );
  assert(
    dashboard.gaps.some(
      (entry) =>
        entry.kind === "single-source" &&
        entry.statement.includes("Single-source verified claim"),
    ),
  );
  assert(
    dashboard.gaps.every(
      (entry) => entry.scopeLabel === "current-project-snapshot",
    ),
  );
});

test("a found quote does not turn a statement the model doubts into support", () => {
  const details = fixture();
  const [one, , three] = details.sources;
  const synthesis = details.artifacts.find(
    (entry) => entry.artifactID === "artifact-synthesis",
  )!;
  const ledger = details.artifacts.find(
    (entry) => entry.artifactID === "artifact-ledger",
  )!;
  const quotes = [evidence(one), evidence(three)];
  synthesis.payload = {
    claims: [
      {
        statement: "Stated finding",
        support: "verified",
        quoteVerified: true,
        evidence: quotes,
      },
      {
        statement: "Unsettled finding",
        support: "insufficient",
        quoteVerified: true,
        evidence: quotes,
      },
      // 1.0.3 saved no separate result of the quote check.
      { statement: "Older finding", support: "verified", evidence: quotes },
    ],
    agreements: [
      {
        statement: "Concluded agreement",
        support: "inferred",
        quoteVerified: true,
        evidence: quotes,
      },
    ],
    contradictions: [
      {
        statement: "Concluded contrast",
        support: "inferred",
        quoteVerified: true,
        evidence: quotes,
      },
    ],
  };
  ledger.payload = {
    claims: ["verified", "unverified", "conflicting"].map((modelStatus) => ({
      text: `Claim called ${modelStatus}`,
      modelStatus,
      verificationStatus: modelStatus,
      support: [evidence(one)],
      contradictions: [],
    })),
  };
  const dashboard = buildContradictionGapDashboard({
    details,
    generatedAt: NOW,
  });
  const statements = dashboard.atoms.map((entry) => entry.statement).join("\n");
  for (const supported of [
    "Stated finding",
    "Older finding",
    "Concluded contrast",
    "Claim called verified",
  ])
    assert.ok(statements.includes(supported), supported);
  for (const doubted of [
    "Unsettled finding",
    "Concluded agreement",
    "Claim called unverified",
    "Claim called conflicting",
  ]) {
    assert.ok(!statements.includes(doubted), doubted);
    assert.ok(
      dashboard.gaps.some(
        (entry) =>
          entry.kind === "missing-verified-evidence" &&
          entry.statement.includes(doubted),
      ),
      doubted,
    );
  }
});

test("a ledger claim in doubt is no support, whatever became of the quote against it", () => {
  const details = fixture();
  const [one] = details.sources;
  const ledger = details.artifacts.find(
    (entry) => entry.artifactID === "artifact-ledger",
  )!;
  const found = [evidence(one)];
  const missing = [evidence(one, false)];
  const claim = (
    text: string,
    modelStatus: string | undefined,
    verificationStatus: string,
    contradictions: unknown[] = [],
    support: unknown[] = found,
  ) => ({ text, modelStatus, verificationStatus, support, contradictions });
  ledger.payload = {
    claims: [
      claim("Accepted claim", "verified", "verified"),
      claim("Partial claim", "partially_verified", "partially_verified"),
      claim("Doubted claim", "unverified", "unverified", missing),
      claim("Disputed claim", "conflicting", "conflicting", missing),
      claim("Contradicted claim", "conflicting", "conflicting", found),
      claim("Quoted against", "verified", "conflicting", found),
      // 1.0.3 kept no model label.
      claim(
        "Older claim",
        undefined,
        "partially_verified",
        [],
        [...found, ...missing],
      ),
      claim("Older contradicted claim", undefined, "conflicting", found),
      claim("Older disputed claim", undefined, "partially_verified", missing),
      claim("Unquoted claim", "conflicting", "unverified", [], missing),
    ],
  };
  const dashboard = buildContradictionGapDashboard({
    details,
    generatedAt: NOW,
  });
  const listed = [
    "Accepted claim",
    "Contrary evidence for: Contradicted claim",
    "Contrary evidence for: Older contradicted claim",
    "Contrary evidence for: Quoted against",
    "Older claim",
  ];
  assert.deepEqual(
    dashboard.atoms
      .filter((atom) => atom.sourceArtifactID === "artifact-ledger")
      .map((atom) => atom.statement)
      .sort(),
    listed,
  );
  const gaps = dashboard.gaps
    .filter((gap) => gap.kind === "missing-verified-evidence")
    .map((gap) => gap.statement);
  for (const [text, label] of [
    ["Partial claim", "partially verified"],
    ["Doubted claim", "unverified"],
    ["Disputed claim", "conflicting"],
    ["Contradicted claim", "conflicting"],
    ["Quoted against", "conflicting"],
    ["Older contradicted claim", "conflicting"],
    ["Older disputed claim", "conflicting"],
  ])
    assert.ok(
      gaps.includes(
        `The current claim ledger quotes the paper for “${text}” but calls the claim ${label}.`,
      ),
      text,
    );
  assert.ok(
    gaps.includes(
      "The current claim ledger contains “Unquoted claim” without a locally verified evidence locator.",
    ),
  );
  assert.equal(gaps.length, 8);
  // Studio lists the same statements as passages.
  details.artifacts = [ledger];
  assert.deepEqual(
    referencePassages(details, "pp_1_ITEM-A")
      .map((passage) => passage.statement)
      .sort(),
    listed,
  );
});

test("a contrast between papers is a comparison, not multi-source support", () => {
  const details = fixture();
  const [one, , three] = details.sources;
  const synthesis = details.artifacts.find(
    (entry) => entry.artifactID === "artifact-synthesis",
  )!;
  details.artifacts = [synthesis];
  const both = [evidence(one), evidence(three)];
  const build = (payload: unknown) => {
    synthesis.payload = payload;
    return buildContradictionGapDashboard({ details, generatedAt: NOW });
  };
  for (const support of ["insufficient", "inferred", "verified", undefined]) {
    const dashboard = build({
      claims: [{ statement: "Shared", support: "verified", evidence: both }],
      agreements: [],
      contradictions: [{ statement: "They disagree", support, evidence: both }],
    });
    assert.deepEqual(
      dashboard.supportGroups.map((group) => group.statement),
      ["Shared"],
    );
    assert.equal(dashboard.coverage.multiSourceSupport, 1);
    assert.deepEqual(
      dashboard.relationships.map((entry) => [
        entry.topic,
        entry.classification,
      ]),
      [["They disagree", "uncertain"]],
    );
    // Studio shows one side's quote, so it names the statement a comparison.
    assert.deepEqual(
      referencePassages(details, "pp_1_ITEM-A")
        .map((passage) => passage.statement)
        .sort(),
      ["Shared", "Uncertain comparison: They disagree"],
    );
  }

  // The quote behind a contrast does not raise a claim with the same words.
  const mixed = build({
    claims: [
      { statement: "Same words", support: "verified", evidence: [both[0]] },
    ],
    agreements: [],
    contradictions: [
      { statement: "Same words", support: "verified", evidence: both },
    ],
  });
  assert.deepEqual(mixed.supportGroups, []);
  assert.equal(mixed.relationships.length, 1);

  // A contrast with one found quote stays visible as a gap.
  const oneSided = build({
    claims: [],
    agreements: [],
    contradictions: [
      { statement: "They disagree", support: "verified", evidence: [both[0]] },
    ],
  });
  assert.deepEqual(
    oneSided.gaps
      .filter((gap) => gap.kind === "single-source")
      .map((gap) => gap.statement),
    ["They disagree"],
  );
});

test("a matrix from the punctuation-insensitive verifier cannot establish contradictions", () => {
  const details = fixture();
  const matrix = details.artifacts.find(
    (entry) => entry.artifactID === "artifact-matrix",
  );
  assert.ok(matrix);
  matrix.lineage.evidenceVerifierVersion = "paperpilot-evidence-v2";
  const dashboard = buildContradictionGapDashboard({
    details,
    generatedAt: NOW,
  });
  assert.equal(dashboard.coverage.admittedArtifacts, 2);
  assert.equal(dashboard.coverage.directContradictions, 0);
});

test("dashboard IDs and ordering are stable when project arrays are reversed", () => {
  const details = fixture();
  const reversed = {
    ...details,
    members: [...details.members].reverse(),
    sources: [...details.sources].reverse(),
    artifacts: [...details.artifacts].reverse(),
  };
  const left = buildContradictionGapDashboard({ details, generatedAt: NOW });
  const right = buildContradictionGapDashboard({
    details: reversed,
    generatedAt: NOW,
  });
  assert.deepEqual(right, left);
});

test("generic result columns cannot turn unrelated direction words into a direct contradiction", () => {
  const details = fixture();
  const matrix = details.artifacts.find(
    (entry) => entry.artifactID === "artifact-matrix",
  )!;
  const payload = matrix.payload as {
    matrix: {
      columns: Array<{ id: string; label: string }>;
      cells: Array<{
        columnId: string;
        paperKey: string;
        value: string;
        displayValue: string;
      }>;
    };
  };
  const column = payload.matrix.columns.find(
    (entry) => entry.id === "mortality-rate",
  )!;
  column.id = "col-4";
  column.label = "Primary result";
  const resultCells = payload.matrix.cells.filter(
    (entry) => entry.columnId === "mortality-rate",
  );
  for (const [index, cell] of resultCells.entries()) {
    cell.columnId = "col-4";
    cell.value = index === 0 ? "lower latency" : "higher throughput";
    cell.displayValue = cell.value;
  }
  const dashboard = buildContradictionGapDashboard({
    details,
    generatedAt: NOW,
  });
  const generic = dashboard.relationships.filter((entry) =>
    entry.topic.startsWith("col-4:"),
  );
  assert(generic.length > 0);
  assert(generic.every((entry) => entry.classification === "uncertain"));
  assert(
    generic.every((entry) =>
      entry.limitations.some((limitation) =>
        limitation.includes("concrete shared outcome or metric"),
      ),
    ),
  );
});

test("forged verified-only evidence is not admitted", () => {
  const details = fixture();
  const ledger = details.artifacts.find(
    (entry) => entry.artifactID === "artifact-ledger",
  )!;
  const sourceEntry = details.sources[0];
  const payload = ledger.payload as {
    claims: Array<{ text: string; support: unknown[] }>;
  };
  payload.claims.push({
    text: "Forged verifier status",
    support: [
      {
        sourceID: sourceEntry.sourceID,
        libraryID: sourceEntry.identity.libraryID,
        itemKey: sourceEntry.identity.itemKey,
        attachmentKey: sourceEntry.identity.attachmentKey,
        pageIndex: 1,
        exactQuote: "This object did not come from the verifier.",
        verification: { status: "verified" },
      },
    ],
  });
  const dashboard = buildContradictionGapDashboard({
    details,
    generatedAt: NOW,
  });
  assert.doesNotMatch(
    dashboard.atoms.map((entry) => entry.statement).join("\n"),
    /Forged verifier status/,
  );
});

test("dashboard reviews are append-only, revision guarded, and idempotent", () => {
  const dashboard = buildContradictionGapDashboard({
    details: fixture(),
    generatedAt: NOW,
  });
  const relationship = dashboard.relationships[0];
  const first = applyContradictionGapReview({
    dashboard,
    input: {
      relationshipID: relationship.relationshipID,
      action: "reclassify",
      toClassification: "uncertain",
      reason: "Design detail needs manual review.",
      submissionID: "submission-1",
      expectedDashboardRevision: 0,
    },
    eventID: "event-1",
    reviewedAt: NOW,
  });
  assert.equal(first.revision, 1);
  assert.equal(first.reviewEvents.length, 1);
  assert.equal(
    first.reviewEvents[0].fromClassification,
    relationship.classification,
  );
  const replay = applyContradictionGapReview({
    dashboard: first,
    input: {
      relationshipID: relationship.relationshipID,
      action: "reclassify",
      toClassification: "uncertain",
      reason: "Design detail needs manual review.",
      submissionID: "submission-1",
      expectedDashboardRevision: 0,
    },
    eventID: "ignored",
    reviewedAt: NOW,
  });
  assert.equal(replay, first);
  const second = applyContradictionGapReview({
    dashboard: first,
    input: {
      relationshipID: relationship.relationshipID,
      action: "confirm",
      submissionID: "submission-2",
      expectedDashboardRevision: 1,
    },
    eventID: "event-2",
    reviewedAt: NOW,
  });
  assert.equal(second.reviewEvents[1].fromClassification, "uncertain");
  assert.throws(
    () =>
      applyContradictionGapReview({
        dashboard: second,
        input: {
          relationshipID: relationship.relationshipID,
          action: "dismiss",
          reason: "Changed input",
          submissionID: "submission-1",
          expectedDashboardRevision: 2,
        },
        eventID: "event-3",
        reviewedAt: NOW,
      }),
    /idempotency conflict/,
  );
});

test("refreshing the dashboard keeps reviews of relationships it still detects", () => {
  const dashboard = buildContradictionGapDashboard({
    details: fixture(),
    generatedAt: NOW,
  });
  const relationship = dashboard.relationships[0];
  const reclassified = applyContradictionGapReview({
    dashboard,
    input: {
      relationshipID: relationship.relationshipID,
      action: "reclassify",
      toClassification: "uncertain",
      reason: "Design detail needs manual review.",
      submissionID: "submission-1",
      expectedDashboardRevision: 0,
    },
    eventID: "event-1",
    reviewedAt: NOW,
  });
  const reviewed = applyContradictionGapReview({
    dashboard: reclassified,
    input: {
      relationshipID: relationship.relationshipID,
      action: "confirm",
      submissionID: "submission-2",
      expectedDashboardRevision: 1,
    },
    eventID: "event-2",
    reviewedAt: NOW,
  });

  const refreshed = carryForwardContradictionGapReviews(
    buildContradictionGapDashboard({
      details: fixture(),
      generatedAt: "2026-08-31T12:00:00.000Z",
    }),
    reviewed,
  );
  const carried = refreshed.relationships.find(
    (entry) => entry.relationshipID === relationship.relationshipID,
  );
  assert.equal(carried?.reviewState, "confirmed");
  assert.equal(carried?.userClassification, "uncertain");
  assert.deepEqual(
    refreshed.reviewEvents.map((event) => event.eventID),
    ["event-1", "event-2"],
  );
  assert.equal(refreshed.revision, 0);
  assert.equal(
    refreshed.limitations.length,
    dashboard.limitations.length,
    "no review was dropped",
  );

  // Reviews of the same relationship ID over changed evidence do not carry.
  const changedEvidence = {
    ...reviewed,
    reviewEvents: reviewed.reviewEvents.map((event) => ({
      ...event,
      relationshipFingerprint: "relationship-content-old-evidence",
    })),
  };
  const notCarried = carryForwardContradictionGapReviews(
    buildContradictionGapDashboard({ details: fixture(), generatedAt: NOW }),
    changedEvidence,
  );
  assert.equal(notCarried.relationships[0].reviewState, "unreviewed");
  assert.deepEqual(notCarried.reviewEvents, []);

  const changed = {
    ...reviewed,
    reviewEvents: reviewed.reviewEvents.map((event) => ({
      ...event,
      fromClassification:
        relationship.classification === "uncertain"
          ? ("non-comparable" as const)
          : ("uncertain" as const),
    })),
  };
  const dropped = carryForwardContradictionGapReviews(
    buildContradictionGapDashboard({ details: fixture(), generatedAt: NOW }),
    changed,
  );
  assert.equal(dropped.relationships[0].reviewState, "unreviewed");
  assert.deepEqual(dropped.reviewEvents, []);
  assert.match(
    dropped.limitations.at(-1) ?? "",
    /2 earlier reviews no longer apply/,
  );
});

test("a review does not carry onto changed evidence under the same atom ID", () => {
  const dashboard = buildContradictionGapDashboard({
    details: fixture(),
    generatedAt: NOW,
  });
  const relationship = dashboard.relationships[0];
  const reviewed = applyContradictionGapReview({
    dashboard,
    input: {
      relationshipID: relationship.relationshipID,
      action: "confirm",
      submissionID: "submission-evidence",
      expectedDashboardRevision: 0,
    },
    eventID: "event-evidence",
    reviewedAt: NOW,
  });
  const rebuilt = buildContradictionGapDashboard({
    details: fixture(),
    generatedAt: NOW,
  });
  // Identical content keeps the review.
  assert.equal(
    carryForwardContradictionGapReviews(rebuilt, reviewed).relationships[0]
      .reviewState,
    "confirmed",
  );
  // The same atom ID with a different quote is new evidence.
  const comparedAtomID = relationship.sides[0].atomIDs[0];
  const changed = {
    ...rebuilt,
    atoms: rebuilt.atoms.map((atom) =>
      atom.atomID === comparedAtomID
        ? {
            ...atom,
            evidence: atom.evidence.map((reference) => ({
              ...reference,
              exactQuote: "A corrected quote from a revised PDF.",
            })),
          }
        : atom,
    ),
  };
  assert.equal(
    carryForwardContradictionGapReviews(changed, reviewed).relationships[0]
      .reviewState,
    "unreviewed",
  );
});

test("contradiction dashboard uses its semantic artifact view", () => {
  const dashboard = buildContradictionGapDashboard({
    details: fixture(),
    generatedAt: NOW,
  });
  const view = createResearchWorkspaceArtifactView(
    dashboard,
    "contradiction-gap-dashboard",
  );
  assert.equal(view.kind, "contradiction-gap");
  if (view.kind !== "contradiction-gap") return;
  assert.equal(view.relationships.length, 3);
  assert.equal(view.coverage.directContradictions, 1);
  assert(view.relationships.every((entry) => entry.evidence.length >= 2));
});
