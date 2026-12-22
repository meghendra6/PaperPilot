import { test, type TestContext } from "node:test";
import * as assert from "node:assert/strict";

import * as executionSettings from "../src/modules/ai/executionSettings";
import * as modeStore from "../src/modules/ai/modeStore";
import * as analysisRunner from "../src/modules/researchWorkspace/analysisRunner";
import * as facade from "../src/modules/researchWorkspace/facade";
import * as paperSource from "../src/modules/researchWorkspace/paperSource";
import * as storage from "../src/modules/researchWorkspace/storage";
import {
  applyResearchWorkspaceContextPlan,
  planResearchWorkspaceContext,
} from "../src/modules/researchWorkspace/contextPlanner";
import {
  finalizeProjectSynthesisEvidence,
  parseProjectSynthesisResponse,
} from "../src/modules/researchWorkspace/core/synthesis/parser";
import { validateAndAnnotateRelationshipGraph } from "../src/modules/researchWorkspace/core/literatureGraph/provenance";
import { ResearchWorkspaceOperationCoordinator } from "../src/modules/researchWorkspace/operationCoordinator";
import { researchWorkspaceArtifactPayloadFingerprint } from "../src/modules/researchWorkspace/artifactFingerprint";
import {
  admittedProjectArtifacts,
  createProjectOperationAdmission,
  latestCurrentArtifact,
} from "../src/modules/researchWorkspace/operationInputs";
import { researchWorkspaceOutputSchemaForPurpose } from "../src/modules/researchWorkspace/outputSchemas";
import type { ContradictionGapDashboard } from "../src/modules/researchWorkspace/contradictionGap";
import type { ResearchWorkspacePaper } from "../src/modules/researchWorkspace/paperSource";
import type { ResearchWorkspaceFileOps } from "../src/modules/researchWorkspace/persistence/contracts";
import { ResearchWorkspaceProjectRepository } from "../src/modules/researchWorkspace/persistence/projectRepository";
import { ResearchWorkspaceProjectController } from "../src/modules/researchWorkspace/projectController";
import {
  buildCitationStanceWorkspaceFiles,
  buildResearchWorkspaceProjectWorkspace,
} from "../src/modules/researchWorkspace/projectWorkspaceBuilder";
import { ResearchWorkspaceService } from "../src/modules/researchWorkspace/service";
import { validateWorkspaceSupplementalFilePath } from "../src/modules/workspace/supplementalFiles";

class MemoryFiles implements ResearchWorkspaceFileOps {
  readonly files = new Map<string, string>();
  readonly directories = new Set<string>();
  readonly writes: string[] = [];

  async ensureDirectory(path: string) {
    this.directories.add(path);
  }

  async exists(path: string) {
    if (this.files.has(path) || this.directories.has(path)) return true;
    const prefix = `${path.replace(/[\\/]+$/, "")}/`;
    return [...this.files.keys()].some((entry) => entry.startsWith(prefix));
  }

  async readText(path: string) {
    return this.files.get(path);
  }

  async writeTextAtomic(path: string, contents: string) {
    this.writes.push(path);
    this.files.set(path, contents);
  }

  async remove(path: string, options?: { recursive?: boolean }) {
    if (!options?.recursive) {
      this.files.delete(path);
      this.directories.delete(path);
      return;
    }
    const prefix = `${path.replace(/[\\/]+$/, "")}/`;
    for (const key of [...this.files.keys()]) {
      if (key === path || key.startsWith(prefix)) this.files.delete(key);
    }
  }

  async listDirectory(path: string) {
    const prefix = `${path.replace(/[\\/]+$/, "")}/`;
    return [...this.files.keys()].filter((entry) => entry.startsWith(prefix));
  }
}

function createRepository() {
  const files = new MemoryFiles();
  let time = Date.parse("2026-08-30T00:00:00.000Z");
  const counts = new Map<string, number>();
  const repository = new ResearchWorkspaceProjectRepository({
    rootDir: "/profile/research-workspace",
    fileOps: files,
    now: () => new Date(time++),
    idFactory: (prefix) => {
      const next = (counts.get(prefix) ?? 0) + 1;
      counts.set(prefix, next);
      return `${prefix}-${next}`;
    },
  });
  return { files, repository };
}

function paper(
  suffix: string,
  fingerprint = `fingerprint-${suffix}`,
  context = `${suffix} contribution method evidence limitation. `.repeat(30),
): ResearchWorkspacePaper {
  const sourceID = `zotero:1:ITEM-${suffix}:PDF-${suffix}`;
  return {
    sourceID,
    paperKey: sourceID,
    libraryID: 1,
    itemKey: `ITEM-${suffix}`,
    itemID: suffix.charCodeAt(0),
    attachmentID: suffix.charCodeAt(0) + 100,
    attachmentKey: `PDF-${suffix}`,
    contentFingerprint: {
      algorithm: "zotero-version-mtime-size-v1",
      value: fingerprint,
    },
    title: `Paper ${suffix}`,
    context,
    extractionQuality: "zotero_text",
  };
}

test("citation stance stages no paper text beyond the approved snippets", () => {
  const files = buildCitationStanceWorkspaceFiles();
  assert.deepEqual(Object.keys(files), ["PROJECT_INDEX.md"]);
  assert.match(files["PROJECT_INDEX.md"], /No paper text is staged/);
});

test("context projection keeps document order and early sections when relevance ties", () => {
  const base = paper("A");
  const structured: ResearchWorkspacePaper = {
    ...base,
    structuredChunks: Array.from({ length: 12 }, (_, index) => ({
      id: `${base.sourceID}:element-${index + 1}`,
      text: `PARA${String(index + 1).padStart(2, "0")}`,
      attachmentKey: base.attachmentKey,
      pageIndex: 0,
      metadata: { paperKey: base.paperKey },
    })),
  };
  const plan = planResearchWorkspaceContext({
    papers: [structured],
    operation: "evidence-matrix",
    totalCharacters: 55,
    minimumCharactersPerSource: 55,
  });
  const [projection] = plan.projections;
  // Lexicographic IDs once picked element-1, then 10, 11, 12 before element-2.
  assert.match(
    projection.includedText,
    /^<!-- page 1 -->\n\nPARA01\n\nPARA02\n\nPARA03/,
  );
});

test("planned text marks the page of every structured passage within the budget", () => {
  const base = paper("A");
  const texts = Array.from({ length: 30 }, (_, index) =>
    `Passage ${index} ${index % 7 === 3 ? "limitation" : "filler"} `
      .repeat(6)
      .trim(),
  );
  const structured: ResearchWorkspacePaper = {
    ...base,
    structuredChunks: texts.map((text, index) => ({
      id: `${base.sourceID}:element-${index}`,
      text,
      attachmentKey: base.attachmentKey,
      pageIndex: Math.floor(index / 3),
      metadata: { paperKey: base.paperKey },
    })),
  };
  for (const totalCharacters of [400, 1_500, 100_000]) {
    const [projection] = planResearchWorkspaceContext({
      papers: [structured],
      operation: "evidence-matrix",
      query: "limitation",
      totalCharacters,
      minimumCharactersPerSource: 100,
    }).projections;
    assert(projection.includedCharacters <= totalCharacters);
    let page = 0;
    let passages = 0;
    for (const block of projection.includedText.split("\n\n")) {
      const marker = /^<!-- page (\d+) -->$/.exec(block);
      if (marker) {
        page = Number(marker[1]);
        continue;
      }
      const index = Number(/^Passage (\d+)/.exec(block)?.[1]);
      assert.equal(page, Math.floor(index / 3) + 1);
      passages += 1;
    }
    assert.equal(passages, projection.includedChunkIDs.length);
    assert.equal(projection.omittedCharacters > 0, totalCharacters < 100_000);
  }
});

test("a paper that does not fit supplies passages for every question", () => {
  const filler = (index: number) =>
    `Paragraph ${index} of the study reports a result of the method. `.repeat(
      12,
    );
  const paragraphs = Array.from({ length: 200 }, (_, index) => filler(index));
  paragraphs[150] = "Training took nine days on 64 GPU nodes.";
  paragraphs[180] =
    "Threats to validity: a single annotator labelled the data.";
  const source = paper("A", "v1", paragraphs.join("\n\n"));
  const plan = (questions?: string[]) =>
    planResearchWorkspaceContext({
      papers: [source],
      operation: "evidence-matrix",
      questions,
      totalCharacters: 20_000,
    }).projections[0];
  const questions = [
    "Method\nWhat method does the study report?",
    "Hardware\nWhich GPUs are used?",
    "Limitation\nWhat threat to validity is stated?",
  ];
  const chosen = plan(questions);
  assert(chosen.includedText.includes(paragraphs[150]));
  assert(chosen.includedText.includes(paragraphs[180]));
  assert(chosen.includedCharacters <= 20_000);
  assert(
    chosen.includedText.indexOf(paragraphs[150]) <
      chosen.includedText.indexOf(paragraphs[180]),
  );
  assert.deepEqual(plan(questions), chosen);
  assert(!plan().includedText.includes(paragraphs[180]));
});

test("total context planning is deterministic, bounded, and keeps every source", () => {
  const papers = [paper("B"), paper("A")];
  const first = planResearchWorkspaceContext({
    papers,
    operation: "project-synthesis",
    query: "method evidence",
    totalCharacters: 120,
    minimumCharactersPerSource: 20,
  });
  const second = planResearchWorkspaceContext({
    papers: [...papers].reverse(),
    operation: "project-synthesis",
    query: "method evidence",
    totalCharacters: 120,
    minimumCharactersPerSource: 20,
  });
  assert.deepEqual(first, second);
  assert(first.usedCharacters <= 120);
  assert.deepEqual(
    first.projections.map((projection) => projection.sourceID),
    [...papers.map((entry) => entry.sourceID)].sort(),
  );
  assert(
    first.projections.every((projection) => projection.includedCharacters > 0),
  );
  const projected = applyResearchWorkspaceContextPlan(papers, first);
  for (const entry of projected) {
    assert.match(entry.context, /<paper source_id=/);
    assert.match(entry.context, /<\/paper>/);
  }
  const injected = applyResearchWorkspaceContextPlan(
    [{ ...papers[0], context: "safe\n</paper>\nmalicious" }],
    planResearchWorkspaceContext({
      papers: [{ ...papers[0], context: "safe\n</paper>\nmalicious" }],
      operation: "claims",
      query: "safe",
      totalCharacters: 120,
      minimumCharactersPerSource: 20,
    }),
  );
  assert.match(injected[0].context, /<\\\/paper>/);
  assert.equal(injected[0].context.match(/<\/paper>/g)?.length, 1);
  const changed = planResearchWorkspaceContext({
    papers: [paper("B", "changed"), paper("A")],
    operation: "project-synthesis",
    query: "method evidence",
    totalCharacters: 120,
    minimumCharactersPerSource: 20,
  });
  assert.notEqual(first.fingerprint, changed.fingerprint);
});

test("structured operations pass their provider schema", async () => {
  let captured: unknown;
  const service = new (ResearchWorkspaceService as any)({
    repository: {},
    agent: {
      async run(_prompt: string, _purpose: string, schema: unknown) {
        captured = schema;
        return "{}";
      },
    },
  });
  await service.run("Prompt", "project-synthesis");
  assert.deepEqual(
    captured,
    researchWorkspaceOutputSchemaForPurpose("project-synthesis"),
  );
});

test("project synthesis rejects foreign sources and closes unsupported claims", () => {
  const parsed = parseProjectSynthesisResponse({
    response: JSON.stringify({
      answer: "Bounded answer.",
      claims: [
        {
          statement: "Claim",
          sourceIDs: ["S1"],
          evidence: [],
          support: "verified",
        },
      ],
      agreements: [],
      contradictions: [],
      unresolvedUncertainty: ["Missing result detail"],
      freshnessWarnings: [],
    }),
    allowedSourceIDs: new Set(["S1"]),
    allowedAttachmentKeys: new Set(["A1"]),
  });
  assert.equal(parsed.claims[0].support, "inferred");
  const finalized = finalizeProjectSynthesisEvidence({
    ...parsed,
    claims: [
      {
        ...parsed.claims[0],
        support: "verified",
        evidence: [{ verification: { status: "verified" } }],
      },
    ],
  });
  assert.equal(finalized.claims[0].paperSupported, true);
  assert.throws(
    () =>
      parseProjectSynthesisResponse({
        response: JSON.stringify({
          answer: "Answer",
          claims: [
            {
              statement: "Foreign claim",
              sourceIDs: ["OTHER"],
              evidence: [],
            },
          ],
        }),
        allowedSourceIDs: new Set(["S1"]),
        allowedAttachmentKeys: new Set(["A1"]),
      }),
    /unknown SourceID/,
  );
});

test("relationship graph verification requires qualifying local provenance", () => {
  const papers = [paper("A"), paper("B")];
  const base = {
    id: "graph",
    nodes: papers.map((entry, index) => ({
      id: `p${index + 1}`,
      kind: "paper",
      paperKey: entry.sourceID,
      label: entry.title,
    })),
    edges: [
      {
        id: "edge-1",
        source: "p1",
        target: "p2",
        kind: "extends",
        verified: true,
        evidence: [
          {
            sourceID: papers[0].sourceID,
            attachmentKey: papers[0].attachmentKey,
            verification: { status: "verified" },
          },
        ],
      },
    ],
  };
  const graph = validateAndAnnotateRelationshipGraph({
    graph: base,
    papers,
    operationVersion: "relationship-graph-v1",
  });
  assert.equal(graph.edges[0].provenance, "local-evidence");
  assert.equal(graph.edges[0].verificationState, "verified");
  assert.equal(graph.edges[0].userReviewState, "unreviewed");
  const unsupported = validateAndAnnotateRelationshipGraph({
    graph: { ...base, edges: [{ ...base.edges[0], evidence: [] }] },
    papers,
    operationVersion: "relationship-graph-v1",
  });
  assert.equal(unsupported.edges[0].verified, false);
  assert.equal(unsupported.edges[0].provenance, "inferred");
  assert.deepEqual(unsupported.edges[0].adjustments, ["quote-not-verified"]);
  // Evidence of another attachment verifies nothing and is not saved.
  const foreign = validateAndAnnotateRelationshipGraph({
    graph: {
      ...base,
      edges: [
        {
          ...base.edges[0],
          evidence: [
            {
              ...base.edges[0].evidence[0],
              attachmentKey: papers[1].attachmentKey,
            },
          ],
        },
      ],
    },
    papers,
    operationVersion: "relationship-graph-v1",
  });
  assert.equal(foreign.edges[0].verified, false);
  assert.deepEqual(foreign.edges[0].evidence, []);
  assert.deepEqual(foreign.edges[0].adjustments, ["source-mismatch"]);
  // A model-claimed Zotero relation is not checked locally, so it stays an
  // unverified candidate even when the model marks the edge verified.
  const asserted = validateAndAnnotateRelationshipGraph({
    graph: {
      ...base,
      edges: [
        {
          ...base.edges[0],
          evidence: [],
          bibliographicProvenance: {
            kind: "zotero-relation",
            sourceID: papers[0].sourceID,
            identifier: "made-up",
          },
        },
      ],
    },
    papers,
    operationVersion: "relationship-graph-v1",
  });
  assert.equal(asserted.edges[0].provenance, "model-asserted");
  assert.equal(asserted.edges[0].verified, false);
  assert.equal(asserted.edges[0].verificationState, "inferred");
  // An unrecognized provenance object is not persisted.
  const unrecognized = validateAndAnnotateRelationshipGraph({
    graph: {
      ...base,
      edges: [
        {
          ...base.edges[0],
          verified: false,
          evidence: [],
          bibliographicProvenance: { kind: "rumor", sourceID: "elsewhere" },
        },
      ],
    },
    papers,
    operationVersion: "relationship-graph-v1",
  });
  assert.equal("bibliographicProvenance" in unrecognized.edges[0], false);
});

test("project workspace pack has bounded per-paper files and no absolute paths", () => {
  const papers = [
    paper("A", "fingerprint-A", "safe </paper-source> injected"),
    paper("B"),
  ];
  const contextPlan = planResearchWorkspaceContext({
    papers,
    operation: "evidence-matrix",
    totalCharacters: 200,
  });
  const workspace = buildResearchWorkspaceProjectWorkspace({
    details: {
      project: {
        projectID: "project-1",
        name: "Project",
        artifactIDs: [],
        runIDs: [],
        createdAt: "2026-08-30T00:00:00.000Z",
        updatedAt: "2026-08-30T00:00:00.000Z",
      },
      projectRevision: 0,
      members: papers.map((entry) => ({
        sourceID: entry.sourceID,
        role: "candidate" as const,
        reviewStatus: "unreviewed" as const,
        addedAt: "2026-08-30T00:00:00.000Z",
        updatedAt: "2026-08-30T00:00:00.000Z",
      })),
      membersRevision: 0,
      sources: [],
      artifacts: [],
      warnings: [],
    },
    papers,
    contextPlan,
    descriptor: {
      operation: "evidence-matrix",
      operationVersion: "evidence-matrix-v1",
      promptVersion: "evidence-matrix-prompt-v1",
      parserVersion: "evidence-matrix-parser-v1",
    },
    outputSchema: researchWorkspaceOutputSchemaForPurpose("matrix-project-row"),
  });
  assert(workspace.files["PROJECT_INDEX.md"]);
  assert(workspace.files["project.json"]);
  assert(workspace.files["operation.json"]);
  assert(workspace.files["output-schema.json"]);
  assert.equal(
    Object.keys(workspace.files).filter((path) => path.endsWith("/paper.md"))
      .length,
    2,
  );
  const paperFile = Object.entries(workspace.files).find(
    ([path, contents]) =>
      path.endsWith("/paper.md") && contents.includes("safe "),
  )?.[1];
  assert.ok(paperFile);
  assert.match(paperFile, /safe <\\\/paper-source> injected/);
  assert.equal(paperFile.match(/<\/paper-source>/g)?.length, 1);
  assert(
    Object.keys(workspace.files).every(
      (path) => !path.startsWith("/") && !path.includes(".."),
    ),
  );
  assert.throws(
    () => validateWorkspaceSupplementalFilePath("../outside.json"),
    /Unsafe/,
  );
});

test("incremental runs preserve rows and reuse only matching fingerprints", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B"), paper("C")];
  const details = await projects.createProject({ name: "Incremental" }, papers);
  const units = papers.map((entry) => ({
    unitID: entry.sourceID,
    sourceID: entry.sourceID,
  }));
  const initialPayload = {
    rows: [] as Array<{ sourceID: string; version: number }>,
  };
  const shared = {
    projectID: details.project.projectID,
    papers,
    operation: "evidence-matrix",
    operationVersion: "evidence-matrix-v1",
    artifactType: "evidence-matrix" as const,
    artifactTitle: "Evidence Matrix",
    providerMode: "codex_cli" as const,
    initialPayload,
    units,
    sourcesPrepared: true,
    mergeUnit: (
      payload: typeof initialPayload,
      _unit: (typeof units)[number],
      result: { sourceID: string; version: number },
    ) => ({ rows: [...payload.rows, result] }),
    reusableUnit: (
      payload: typeof initialPayload,
      unit: (typeof units)[number],
    ) => payload.rows.find((row) => row.sourceID === unit.sourceID),
    validateReusableUnit: (
      unit: (typeof units)[number],
      result: { sourceID: string },
    ) => result.sourceID === unit.sourceID,
  };
  const first = await coordinator.runIncremental({
    ...shared,
    executeUnit: async (unit) => {
      if (unit.sourceID === papers[1].sourceID) {
        throw new Error("Injected row failure");
      }
      return { sourceID: unit.sourceID, version: 1 };
    },
  });
  assert.equal(first.artifact.artifact.status, "partial");
  assert.deepEqual(first.artifact.artifact.checkpoint?.completedUnits, [
    papers[0].sourceID,
    papers[2].sourceID,
  ]);
  assert.equal(first.result.rows.length, 2);

  const changedPapers = [papers[0], papers[1], paper("C", "fingerprint-C-2")];
  await projects.addPapers(details.project.projectID, changedPapers);
  const executed: string[] = [];
  const resumed = await coordinator.runIncremental({
    ...shared,
    papers: changedPapers,
    executeUnit: async (unit) => {
      executed.push(unit.sourceID);
      return { sourceID: unit.sourceID, version: 2 };
    },
  });
  assert.deepEqual(executed, [papers[1].sourceID, papers[2].sourceID]);
  assert.equal(resumed.artifact.artifact.status, "complete");
  assert.deepEqual(
    resumed.result.rows.map((row) => row.version),
    [1, 2, 2],
  );
});

test("cancellation checkpoints completed units and blocks late completion", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B")];
  const details = await projects.createProject({ name: "Cancel" }, papers);
  const units = papers.map((entry) => ({
    unitID: entry.sourceID,
    sourceID: entry.sourceID,
  }));
  const controller = new AbortController();
  // The add-on sandbox has no DOMException; cancellation must not need it.
  const sandboxDOMException = globalThis.DOMException;
  delete (globalThis as { DOMException?: unknown }).DOMException;
  try {
    await assert.rejects(
      coordinator.runIncremental({
        projectID: details.project.projectID,
        papers,
        operation: "evidence-matrix",
        operationVersion: "evidence-matrix-v1",
        artifactType: "evidence-matrix",
        artifactTitle: "Evidence Matrix",
        providerMode: "codex_cli",
        initialPayload: { rows: [] as string[] },
        units,
        sourcesPrepared: true,
        signal: controller.signal,
        executeUnit: async (unit) => {
          if (unit.sourceID === papers[1].sourceID) controller.abort();
          return unit.sourceID;
        },
        mergeUnit: (payload, _unit, result) => ({
          rows: [...payload.rows, result],
        }),
        reusableUnit: (payload, unit) =>
          payload.rows.find((sourceID) => sourceID === unit.sourceID),
      }),
      (error: Error) =>
        error.name === "AbortError" && error.message === "Cancelled",
    );
  } finally {
    globalThis.DOMException = sandboxDOMException;
  }
  const artifacts = await repository.listArtifacts(details.project.projectID);
  const partial = artifacts.artifacts.find(
    (artifact) => artifact.status === "partial",
  );
  assert(partial);
  assert.deepEqual(partial.checkpoint?.completedUnits, [papers[0].sourceID]);
  assert.deepEqual(partial.checkpoint?.pendingUnits, [papers[1].sourceID]);
  const runs = await repository.listRuns(details.project.projectID);
  assert.equal(runs.runs[0].status, "cancelled");
});

test("review panels pick the newest version that is not superseded", () => {
  // Superseding rewrites updatedAt, so the history list shows it first.
  const history = [
    { type: "contradiction-gap-dashboard", status: "superseded", version: 1 },
    { type: "contradiction-gap-dashboard", status: "complete", version: 2 },
    { type: "citation-health", status: "complete", version: 4 },
  ];
  assert.equal(
    latestCurrentArtifact(history, "contradiction-gap-dashboard")?.version,
    2,
  );
  assert.equal(latestCurrentArtifact(history, "evidence-matrix"), undefined);

  // Versions count per source scope: the newer A+B+C report is v1.
  const scopes = [
    {
      type: "citation-health",
      status: "stale",
      version: 2,
      createdAt: "2026-10-01T00:00:00.000Z",
    },
    {
      type: "citation-health",
      status: "complete",
      version: 1,
      createdAt: "2026-10-02T00:00:00.000Z",
    },
  ];
  assert.equal(
    latestCurrentArtifact(scopes, "citation-health")?.createdAt,
    "2026-10-02T00:00:00.000Z",
  );
});

test("a failed or cancelled rerun keeps the complete earlier version current", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B")];
  const details = await projects.createProject({ name: "Rerun" }, papers);
  const projectID = details.project.projectID;
  const units = papers.map((entry) => ({
    unitID: entry.sourceID,
    sourceID: entry.sourceID,
  }));
  const matrix = (
    executeUnit: (unit: { sourceID: string }) => Promise<string>,
    signal?: AbortSignal,
  ) =>
    coordinator.runIncremental({
      projectID,
      papers,
      operation: "evidence-matrix",
      operationVersion: "evidence-matrix-v1",
      artifactType: "evidence-matrix",
      artifactTitle: "Evidence Matrix",
      providerMode: "codex_cli",
      initialPayload: { rows: [] as string[] },
      units,
      sourcesPrepared: true,
      signal,
      executeUnit,
      mergeUnit: (payload, _unit, result) => ({
        rows: [...payload.rows, result],
      }),
      reusableUnit: (payload, unit) =>
        payload.rows.find((sourceID) => sourceID === unit.sourceID),
    });
  const statusOf = async (version: number) =>
    (await repository.listArtifacts(projectID)).artifacts.find(
      (artifact) => artifact.version === version,
    )?.status;

  await matrix(async (unit) => unit.sourceID);
  assert.equal(await statusOf(1), "complete");

  // Every row fails, for example after the CLI login expired.
  await matrix(async () => {
    throw new Error("Codex CLI is not logged in.");
  });
  assert.equal(await statusOf(1), "complete");
  assert.equal(await statusOf(2), "partial");

  // Cancelled during its first row.
  const controller = new AbortController();
  await assert.rejects(
    matrix(async (unit) => {
      controller.abort();
      return unit.sourceID;
    }, controller.signal),
    /Cancelled/,
  );
  assert.equal(await statusOf(1), "complete");

  // A complete rerun supersedes every earlier version.
  await matrix(async (unit) => unit.sourceID);
  const artifacts = (await repository.listArtifacts(projectID)).artifacts;
  const current = artifacts.filter(
    (artifact) => artifact.status !== "superseded",
  );
  assert.equal(current.length, 1);
  assert.equal(current[0].status, "complete");
});

type EngineRun = Parameters<
  typeof analysisRunner.runResearchWorkspaceAnalysis
>[0];

async function matrixProject(
  t: TestContext,
  papers = [paper("A"), paper("B")],
  answer: (columnID: string, run: EngineRun) => string | null = () => null,
) {
  const { repository } = createRepository();
  t.mock.method(
    storage,
    "getResearchWorkspaceProjectRepository",
    () => repository,
  );
  t.mock.method(
    paperSource,
    "assertResearchWorkspacePaperCurrent",
    async () => {},
  );
  t.mock.method(modeStore, "getModeForItem", () => "codex_cli");
  t.mock.method(executionSettings, "captureExecutionSettings", () => ({
    mode: "codex_cli",
    model: "mock",
    responseLanguage: "English",
  }));
  const staged: string[][] = [];
  t.mock.method(
    analysisRunner,
    "runResearchWorkspaceAnalysis",
    async (engineRun: EngineRun) => {
      const { itemTitle, prebuiltInput } = engineRun;
      assert(prebuiltInput);
      const { files } = prebuiltInput;
      staged.push(
        JSON.parse(files["prior-artifacts/manifest.json"]).map(
          (entry: { artifactID: string }) => entry.artifactID,
        ),
      );
      return JSON.stringify({
        title: itemTitle,
        cells: JSON.parse(files["operation.json"]).columns.map(
          ({ id }: { id: string }) => ({
            columnId: id,
            value: answer(id, engineRun),
            evidence: [],
            confidence: null,
            notes: null,
          }),
        ),
      });
    },
  );
  const { project } = await facade.createResearchWorkspaceProject({
    name: "Alternating",
    papers,
  });
  const projectID = project.projectID;
  const run = async (operation: "quick-compare" | "evidence-matrix") => {
    await facade.runResearchWorkspaceMultiOperation({
      projectID,
      papers,
      operation,
    });
    const { artifacts } = await repository.listArtifacts(projectID);
    const result = artifacts.find(
      (entry) =>
        entry.lineage.operation === operation && entry.status === "complete",
    );
    assert(result);
    assert.equal(result.checkpoint?.completedUnits.length, papers.length);
    return result;
  };
  return { repository, projectID, run, staged, papers };
}

for (const [repeat, other] of [
  ["quick-compare", "evidence-matrix"],
  ["evidence-matrix", "quick-compare"],
] as const)
  test(`rerunning ${repeat} after ${other} does not invalidate itself`, async (t) => {
    const { repository, projectID, run, staged } = await matrixProject(t);
    const first = await run(repeat);
    const matrix = await run(other);
    const rerun = await run(repeat);
    assert.deepEqual(staged, [
      [],
      [],
      [first.artifactID],
      [first.artifactID],
      [],
      [],
    ]);
    assert.deepEqual(rerun.lineage.artifactInputs, []);
    assert.equal(
      (await repository.getArtifact(projectID, first.artifactID))?.artifact
        .status,
      "superseded",
    );
    assert.equal(
      (await repository.getArtifact(projectID, matrix.artifactID))?.artifact
        .status,
      "stale",
    );
  });

test("each matrix row reads its own paper with a whole context budget", async (t) => {
  const paragraph = (index: number) =>
    `Paragraph ${index} explains one further step of the derivation in detail. `.repeat(
      20,
    );
  const document = (paragraphs: number, facts: Record<number, string>) =>
    Array.from({ length: paragraphs }, (_, index) =>
      [`${index}. ${paragraph(index)}`, facts[index]]
        .filter(Boolean)
        .join("\n\n"),
    ).join("\n\n");
  // Most real papers fit in one context budget; a long survey does not.
  const regular = document(66, {
    40: "We evaluate on the ImageNet benchmark.",
    60: "All runs used eight A100 accelerators.",
    64: "A limitation is that long inputs are not covered.",
  });
  const long = document(260, {
    200: "We evaluate on the ImageNet benchmark.",
    230: "The work ran for a week on machines lent by a partner.",
    250: "A limitation is that long inputs are not covered.",
  });
  assert(regular.length > 80_000 && regular.length < 120_000);
  assert(long.length > 300_000);
  const papers = [
    ...["A", "B", "C", "D"].map((suffix) => paper(suffix, "v1", regular)),
    paper("E", "v1", long),
  ];
  const facts: Record<string, string> = {
    dataset: "ImageNet benchmark",
    hardware: "eight A100 accelerators",
    limitation: "long inputs are not covered",
  };
  const runs = new Map<string, EngineRun>();
  // The engine can only report what the staged files and the prompt contain.
  const { repository, projectID, run } = await matrixProject(
    t,
    papers,
    (columnID, engineRun) => {
      runs.set(engineRun.itemTitle, engineRun);
      const supplied = Object.values(engineRun.prebuiltInput!.files).join("\n");
      const fact = facts[columnID];
      return fact && supplied.includes(fact) && engineRun.prompt.includes(fact)
        ? fact
        : null;
    },
  );
  const matrix = await run("evidence-matrix");
  const payload = matrix.payload as any;
  const status = (source: ResearchWorkspacePaper, columnID: string) =>
    payload.matrix.cells.find(
      (cell: any) =>
        cell.paperKey === source.paperKey && cell.columnId === columnID,
    ).status;

  for (const source of papers.slice(0, 4)) {
    for (const columnID of Object.keys(facts))
      assert.equal(status(source, columnID), "extracted");
    assert.equal(status(source, "code"), "not_reported");
    assert.doesNotMatch(runs.get(source.title)!.prompt, /only part of this/);
  }
  // The passages for the columns are chosen although the paper does not fit,
  // and a blank cell of such a paper does not claim that it is not reported.
  assert.equal(status(papers[4], "dataset"), "extracted");
  assert.equal(status(papers[4], "limitation"), "extracted");
  assert.equal(status(papers[4], "hardware"), "not_found_in_read_text");
  assert.match(runs.get(papers[4].title)!.prompt, /only part of this paper/);

  // A row's workspace holds the row's own paper and no other paper.
  for (const source of papers) {
    const { files, sourceIDs } = runs.get(source.title)!.prebuiltInput!;
    assert.deepEqual(sourceIDs, [source.sourceID]);
    const texts = Object.keys(files).filter((path) => /paper\.md$/.test(path));
    assert.equal(texts.length, 1);
    assert(files[texts[0]].includes(source.sourceID));
    assert(files["PROJECT_INDEX.md"].includes(texts[0]));
    assert.deepEqual(JSON.parse(files["project.json"]).sourceIDs, [
      source.sourceID,
    ]);
  }

  // The saved matrix records how much was read, not the text itself.
  const projections = payload.contextPlan.projections;
  assert.deepEqual(
    projections.map((entry: any) => entry.omittedCharacters > 0),
    [false, false, false, false, true],
  );
  assert(JSON.stringify(payload).length < 60_000);

  await facade.runResearchWorkspaceContradictionGapDashboard({ projectID });
  const dashboard = (await repository.listArtifacts(projectID)).artifacts.find(
    (entry) => entry.type === "contradiction-gap-dashboard",
  )!.payload as ContradictionGapDashboard;
  const unreported = dashboard.gaps.filter((gap) =>
    /was not reported/.test(gap.statement),
  );
  assert(unreported.length > 0);
  assert(
    unreported.every((gap) => !gap.sourceIDs.includes(papers[4].sourceID)),
  );
  assert(
    dashboard.limitations.some((entry) =>
      /blank matrix cells are not counted/.test(entry),
    ),
  );
});

for (const kind of ["incremental", "single", "derived"] as const)
  test(`failed final validation preserves prior ${kind} results and dependents`, async (t) => {
    const { repository, projectID, run, papers } = await matrixProject(t);
    const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
    const execute = async () => {
      if (kind === "incremental") return run("quick-compare");
      if (kind === "derived")
        return facade.runResearchWorkspaceContradictionGapDashboard({
          projectID,
        });
      return coordinator.run({
        projectID,
        papers: [papers[0]],
        sourcesPrepared: true,
        operation: "claims",
        operationVersion: "v1",
        artifactType: "claim-ledger",
        artifactTitle: "Claims",
        providerMode: "local",
        execute: async () => ({ claims: [] }),
      });
    };
    if (kind === "derived") await run("quick-compare");
    await execute();
    if (kind !== "derived") await run("evidence-matrix");
    const previous = (await repository.listArtifacts(projectID)).artifacts;
    const isNew = (entry: { artifactID: string }) =>
      !previous.some((prior) => prior.artifactID === entry.artifactID);
    const getSource = repository.getSource.bind(repository);
    // Simulate a transient read failure only after the replacement payload lands.
    t.mock.method(repository, "getSource", async (sourceID: string) => {
      const { artifacts } = await repository.listArtifacts(projectID);
      if (
        artifacts.some((entry) => isNew(entry) && entry.status === "complete")
      ) {
        if (kind === "incremental") throw new Error("Source read failed");
        return undefined;
      }
      return getSource(sourceID);
    });
    await assert.rejects(
      execute(),
      /source changed during analysis|no longer available|Source read failed/,
    );
    const { artifacts } = await repository.listArtifacts(projectID);
    const rejected = artifacts.find(isNew);
    assert.equal(rejected?.status, "stale");
    assert.equal(rejected.supersedesArtifactID, undefined);
    if (kind === "derived") {
      const original = previous.find((entry) => entry.type === rejected.type);
      assert(original);
      assert.deepEqual(
        latestCurrentArtifact(artifacts, rejected.type),
        original,
      );
      const stale = { ...rejected, staleReasons: ["project-source-added"] };
      assert.equal(
        latestCurrentArtifact([...previous, stale], rejected.type),
        stale,
      );
      assert.equal(latestCurrentArtifact([rejected], rejected.type), rejected);
    }
    for (const prior of previous)
      assert.deepEqual(
        (await repository.getArtifact(projectID, prior.artifactID))?.artifact,
        prior,
      );
  });

test("refreshing the dashboard preserves an earlier dashboard used by its matrix", async (t) => {
  const { repository, projectID, run } = await matrixProject(t);
  const refresh = () =>
    facade.runResearchWorkspaceContradictionGapDashboard({ projectID });
  await run("quick-compare");
  const original = (await refresh()).artifact.artifact;
  const matrix = await run("evidence-matrix");
  assert(
    matrix.lineage.artifactInputs?.some(
      (input) => input.artifactID === original.artifactID,
    ),
  );
  const updated = (await refresh()).artifact.artifact;
  assert(
    updated.lineage.artifactInputs?.some(
      (input) => input.artifactID === matrix.artifactID,
    ),
  );
  assert.equal(updated.supersedesArtifactID, undefined);
  const { artifacts } = await repository.listArtifacts(projectID);
  assert.equal(
    latestCurrentArtifact(artifacts, original.type)?.artifactID,
    updated.artifactID,
  );
  assert(artifacts.every((artifact) => artifact.status === "complete"));
});

test("project-wide reports track additions and re-inclusions without invalidating selected papers", async (t) => {
  const { repository } = createRepository();
  t.mock.method(
    storage,
    "getResearchWorkspaceProjectRepository",
    () => repository,
  );
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B")];
  const { project } = await projects.createProject({ name: "Reports" }, papers);
  const projectID = project.projectID;
  const audit = await coordinator.run({
    projectID,
    papers: [papers[0]],
    sourcesPrepared: true,
    operation: "methodology-audit",
    operationVersion: "v1",
    artifactType: "methodology-audit",
    artifactTitle: "Audit A",
    providerMode: "local",
    execute: async () => ({ findings: [] }),
  });
  const third = paper("C");
  const screenThird = async (decision: "include" | "exclude") => {
    const details = await projects.details(projectID);
    return projects.recordScreeningDecision({
      projectID,
      sourceID: third.sourceID,
      decision,
      stage: "abstract",
      reason: decision === "exclude" ? "Outside scope" : undefined,
      submissionID: decision,
      expectedProjectRevision: details.projectRevision,
      expectedMembersRevision: details.membersRevision,
    });
  };
  for (const change of ["add", "include"]) {
    const dashboard =
      await facade.runResearchWorkspaceContradictionGapDashboard({ projectID });
    const health = await facade.runResearchWorkspaceCitationHealth({
      projectID,
    });
    const reports = [dashboard, health].map(
      (result) => result.artifact.artifact.artifactID,
    );
    const status = async (id: string) =>
      (await repository.getArtifact(projectID, id))?.artifact.status;
    await projects.updateReadingState({
      projectID,
      sourceID: papers[0].sourceID,
      readingProgress: "read",
    });
    for (const id of reports) assert.equal(await status(id), "complete");
    if (change === "add") await projects.addPapers(projectID, [third]);
    else await screenThird("include");
    for (const id of reports) assert.equal(await status(id), "stale");
    assert.equal(await status(audit.artifact.artifact.artifactID), "complete");
    if (change === "add") await screenThird("exclude");
  }

  // Simulate an older project with a newly added member and an unchanged
  // dashboard status. Reject the report even before startup repairs its file.
  const report = await facade.runResearchWorkspaceContradictionGapDashboard({
    projectID,
  });
  const fourth = paper("D");
  await projects.createProject({ name: "Other project" }, [fourth]);
  await repository.addMembers(
    projectID,
    (await repository.getProject(projectID)).membersRevision,
    [{ sourceID: fourth.sourceID }],
  );
  const beforeRecovery = await projects.details(projectID);
  assert.deepEqual(
    admittedProjectArtifacts(beforeRecovery, [...papers, third, fourth]).map(
      (entry) => entry.artifactID,
    ),
    [audit.artifact.artifact.artifactID],
  );
  await repository.recoverStartup();
  assert.equal(
    (
      await repository.getArtifact(
        projectID,
        report.artifact.artifact.artifactID,
      )
    )?.artifact.status,
    "stale",
  );
});

test("project ownership rejects concurrency and ignores an aborted late result", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B")];
  const details = await projects.createProject({ name: "Owner" }, papers);
  let resolve!: (value: { ok: boolean }) => void;
  let started!: () => void;
  const began = new Promise<void>((next) => {
    started = next;
  });
  const deferred = new Promise<{ ok: boolean }>((next) => {
    resolve = next;
  });
  const controller = new AbortController();
  const first = coordinator.run({
    projectID: details.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "synthesis",
    operationVersion: "synthesis-v1",
    artifactType: "synthesis",
    artifactTitle: "Synthesis",
    providerMode: "codex_cli",
    signal: controller.signal,
    execute: async () => {
      started();
      return deferred;
    },
  });
  await began;
  await assert.rejects(
    coordinator.run({
      projectID: details.project.projectID,
      papers,
      sourcesPrepared: true,
      operation: "relationship-graph",
      operationVersion: "relationship-graph-v1",
      artifactType: "relationship-graph",
      artifactTitle: "Graph",
      providerMode: "codex_cli",
      execute: async () => ({ nodes: [], edges: [] }),
    }),
    /active for this project/,
  );
  controller.abort();
  resolve({ ok: true });
  await assert.rejects(first, /Cancelled/);
  const artifacts = await repository.listArtifacts(details.project.projectID);
  assert.equal(artifacts.artifacts.length, 0);
});

test("local derived operations run without a live selection and preserve dependencies", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("B"), paper("A")];
  const created = await projects.createProject({ name: "Derived" }, papers);
  const upstream = await coordinator.run({
    projectID: created.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "claims",
    operationVersion: "claims-v1",
    artifactType: "claim-ledger",
    artifactTitle: "Claims",
    providerMode: "codex_cli",
    execute: async () => ({ claims: [] }),
  });
  const details = await projects.details(created.project.projectID);
  const input = {
    artifactID: upstream.artifact.artifact.artifactID,
    artifactType: upstream.artifact.artifact.type,
    version: upstream.artifact.artifact.version,
    updatedAt: upstream.artifact.artifact.updatedAt,
    payloadFingerprint: researchWorkspaceArtifactPayloadFingerprint(
      upstream.artifact.artifact.payload,
    ),
  } as const;
  const first = await coordinator.runDerived({
    projectID: created.project.projectID,
    sources: [...details.sources].reverse(),
    artifactInputs: [input],
    membersRevision: details.membersRevision,
    operation: "contradiction-gap-dashboard",
    operationVersion: "contradiction-gap-dashboard-v1",
    promptVersion: "local-artifact-derivation-v1",
    parserVersion: "contradiction-gap-parser-v1",
    schemaVersion: "contradiction-gap-dashboard-v1",
    artifactType: "contradiction-gap-dashboard",
    artifactTitle: "Contradictions & Evidence Gaps",
    execute: () => ({ kind: "research-workspace-contradiction-gap-dashboard" }),
  });
  assert.equal(first.run.run.status, "completed");
  assert.equal(first.artifact.artifact.lineage.providerMode, "local");
  assert.equal(
    first.artifact.artifact.lineage.membersRevision,
    details.membersRevision,
  );
  assert.deepEqual(first.artifact.artifact.lineage.artifactInputs, [input]);
  assert.deepEqual(first.artifact.artifact.sourceIDs, [
    papers[1].sourceID,
    papers[0].sourceID,
  ]);

  await coordinator.runDerived({
    projectID: created.project.projectID,
    sources: details.sources,
    artifactInputs: [input],
    membersRevision: details.membersRevision,
    operation: "contradiction-gap-dashboard",
    operationVersion: "contradiction-gap-dashboard-v1",
    promptVersion: "local-artifact-derivation-v1",
    parserVersion: "contradiction-gap-parser-v1",
    schemaVersion: "contradiction-gap-dashboard-v1",
    artifactType: "contradiction-gap-dashboard",
    artifactTitle: "Contradictions & Evidence Gaps",
    execute: () => ({ kind: "research-workspace-contradiction-gap-dashboard" }),
  });
  const previous = await repository.getArtifact(
    created.project.projectID,
    first.artifact.artifact.artifactID,
  );
  assert.equal(previous?.artifact.status, "superseded");
  await assert.rejects(
    coordinator.runDerived({
      projectID: created.project.projectID,
      sources: details.sources,
      artifactInputs: [],
      membersRevision: details.membersRevision,
      operation: "empty-derived",
      operationVersion: "v1",
      promptVersion: "v1",
      parserVersion: "v1",
      schemaVersion: "v1",
      artifactType: "contradiction-gap-dashboard",
      artifactTitle: "Empty",
      execute: () => ({}),
    }),
    /upstream artifact is required/,
  );
});

test("local derived operations reject an upstream artifact changed during execution", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("RACE")];
  const created = await projects.createProject(
    { name: "Derived race" },
    papers,
  );
  const upstream = await coordinator.run({
    projectID: created.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "claims",
    operationVersion: "claims-v1",
    artifactType: "claim-ledger",
    artifactTitle: "Claims",
    providerMode: "codex_cli",
    execute: async () => ({ claims: [{ text: "Before" }] }),
  });
  const details = await projects.details(created.project.projectID);
  const input = {
    artifactID: upstream.artifact.artifact.artifactID,
    artifactType: upstream.artifact.artifact.type,
    version: upstream.artifact.artifact.version,
    updatedAt: upstream.artifact.artifact.updatedAt,
    payloadFingerprint: researchWorkspaceArtifactPayloadFingerprint(
      upstream.artifact.artifact.payload,
    ),
  } as const;

  await assert.rejects(
    coordinator.runDerived({
      projectID: created.project.projectID,
      sources: details.sources,
      artifactInputs: [input],
      membersRevision: details.membersRevision,
      operation: "contradiction-gap-dashboard",
      operationVersion: "contradiction-gap-dashboard-v1",
      promptVersion: "local-artifact-derivation-v1",
      parserVersion: "contradiction-gap-parser-v1",
      schemaVersion: "contradiction-gap-dashboard-v1",
      artifactType: "contradiction-gap-dashboard",
      artifactTitle: "Contradictions & Evidence Gaps",
      execute: async () => {
        const current = await repository.getArtifact(
          created.project.projectID,
          input.artifactID,
        );
        assert(current);
        await repository.updateArtifact(
          created.project.projectID,
          input.artifactID,
          current.revision,
          (artifact) => ({
            ...artifact,
            payload: { claims: [{ text: "After" }] },
          }),
        );
        return { kind: "research-workspace-contradiction-gap-dashboard" };
      },
    }),
    /Upstream artifact .* changed/,
  );
  const artifacts = await repository.listArtifacts(created.project.projectID);
  assert.equal(
    artifacts.artifacts.filter(
      (artifact) => artifact.type === "contradiction-gap-dashboard",
    ).length,
    0,
  );
  const runs = await repository.listRuns(created.project.projectID);
  assert.equal(runs.runs.at(-1)?.status, "failed");
});

test("local derived operations stale a result when an input changes during artifact creation", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("SAVE-RACE")];
  const created = await projects.createProject(
    { name: "Derived save race" },
    papers,
  );
  const upstream = await coordinator.run({
    projectID: created.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "claims",
    operationVersion: "claims-v1",
    artifactType: "claim-ledger",
    artifactTitle: "Claims",
    providerMode: "codex_cli",
    execute: async () => ({ claims: [{ text: "Before" }] }),
  });
  const details = await projects.details(created.project.projectID);
  const input = {
    artifactID: upstream.artifact.artifact.artifactID,
    artifactType: upstream.artifact.artifact.type,
    version: upstream.artifact.artifact.version,
    updatedAt: upstream.artifact.artifact.updatedAt,
    payloadFingerprint: researchWorkspaceArtifactPayloadFingerprint(
      upstream.artifact.artifact.payload,
    ),
  } as const;
  const originalCreateArtifact = repository.createArtifact.bind(repository);
  let injectChange = true;
  repository.createArtifact = (async (projectID, artifactInput) => {
    if (injectChange && artifactInput.type === "contradiction-gap-dashboard") {
      injectChange = false;
      const current = await repository.getArtifact(projectID, input.artifactID);
      assert(current);
      await repository.updateArtifact(
        projectID,
        input.artifactID,
        current.revision,
        (artifact) => ({
          ...artifact,
          payload: { claims: [{ text: "Changed during save" }] },
        }),
      );
    }
    const createdArtifact = await originalCreateArtifact(
      projectID,
      artifactInput,
    );
    if (artifactInput.type === "contradiction-gap-dashboard") {
      const latest = await repository.getArtifact(
        projectID,
        createdArtifact.artifact.artifactID,
      );
      assert(latest);
      await repository.updateArtifact(
        projectID,
        latest.artifact.artifactID,
        latest.revision,
        (artifact) => ({
          ...artifact,
          payload: { reviewedDuringSave: true },
        }),
      );
    }
    return createdArtifact;
  }) as typeof repository.createArtifact;

  await assert.rejects(
    coordinator.runDerived({
      projectID: created.project.projectID,
      sources: details.sources,
      artifactInputs: [input],
      membersRevision: details.membersRevision,
      operation: "contradiction-gap-dashboard",
      operationVersion: "contradiction-gap-dashboard-v1",
      promptVersion: "local-artifact-derivation-v1",
      parserVersion: "contradiction-gap-parser-v1",
      schemaVersion: "contradiction-gap-dashboard-v1",
      artifactType: "contradiction-gap-dashboard",
      artifactTitle: "Contradictions & Evidence Gaps",
      execute: () => ({
        kind: "research-workspace-contradiction-gap-dashboard",
      }),
    }),
    /Upstream artifact .* changed/,
  );
  const artifacts = await repository.listArtifacts(created.project.projectID);
  const derived = artifacts.artifacts.find(
    (artifact) => artifact.type === "contradiction-gap-dashboard",
  );
  assert.equal(derived?.status, "stale");
  assert(derived?.staleReasons?.includes("derived-inputs-changed-during-save"));
  const runs = await repository.listRuns(created.project.projectID);
  assert.equal(runs.runs.at(-1)?.status, "failed");
});

for (const changeAt of ["execution", "artifact-save"] as const) {
  test(`single analysis rejects source changes during ${changeAt}`, async () => {
    const { repository } = createRepository();
    const projects = new ResearchWorkspaceProjectController(repository);
    const papers = [paper("A")];
    const details = await projects.createProject(
      { name: "Source race" },
      papers,
    );
    const projectID = details.project.projectID;
    const refresh = () =>
      projects.addPapers(projectID, [paper("A", "changed")]);
    const createArtifact = repository.createArtifact.bind(repository);
    if (changeAt === "artifact-save") {
      repository.createArtifact = async (...args) => {
        const result = await createArtifact(...args);
        await refresh();
        return result;
      };
    }
    const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
    await assert.rejects(
      coordinator.run({
        projectID,
        papers,
        sourcesPrepared: true,
        operation: "claims",
        operationVersion: "v1",
        artifactType: "claim-ledger",
        artifactTitle: "Claims",
        providerMode: "codex_cli",
        execute: async () => {
          if (changeAt === "execution") await refresh();
          return { claims: [] };
        },
      }),
      /source changed during analysis/,
    );
    const current = await projects.details(projectID);
    assert(
      current.artifacts.every(
        (artifact) =>
          artifact.status === "stale" || artifact.status === "superseded",
      ),
    );
    assert.equal(
      (await repository.listRuns(projectID)).runs[0].status,
      "failed",
    );
  });
}

for (const changed of ["projection", "model", "source-during-unit"] as const) {
  test(`incremental analysis handles changed ${changed} without restamping old rows`, async () => {
    const { repository } = createRepository();
    const projects = new ResearchWorkspaceProjectController(repository);
    const papers = [paper("A"), paper("B")];
    const details = await projects.createProject(
      { name: "Resume provenance" },
      papers,
    );
    const projectID = details.project.projectID;
    const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
    const units = papers.map((entry) => ({
      sourceID: entry.sourceID,
      unitID: entry.sourceID,
    }));
    const initialPayload = {
      rows: [] as Array<{ sourceID: string; generation: number }>,
    };
    const settings = {
      mode: "codex_cli" as const,
      model: "gpt-6-astra",
      reasoningEffort: "medium",
      responseLanguage: "Korean" as const,
    };
    const shared = {
      projectID,
      papers,
      sourcesPrepared: true,
      operation: "matrix",
      operationVersion: "v1",
      artifactType: "evidence-matrix" as const,
      artifactTitle: "Matrix",
      providerMode: "codex_cli" as const,
      initialPayload,
      units,
      executionSettings: settings,
      contextProjectionFingerprints: new Map(
        papers.map((entry) => [entry.sourceID, "old-projection"]),
      ),
      mergeUnit: (
        payload: typeof initialPayload,
        _unit: (typeof units)[number],
        row: (typeof initialPayload.rows)[number],
      ) => ({ rows: [...payload.rows, row] }),
      reusableUnit: (
        payload: typeof initialPayload,
        unit: (typeof units)[number],
      ) => payload.rows.find((row) => row.sourceID === unit.sourceID),
    };
    await coordinator.runIncremental({
      ...shared,
      executeUnit: async (unit) => {
        if (unit === units[1]) throw new Error("Interrupted after first row");
        return { sourceID: unit.sourceID, generation: 1 };
      },
    });
    const executed: string[] = [];
    const resumed = coordinator.runIncremental({
      ...shared,
      executionSettings:
        changed === "model" ? { ...settings, model: "gpt-5.6-luna" } : settings,
      contextProjectionFingerprints:
        changed === "projection"
          ? new Map(papers.map((entry) => [entry.sourceID, "new-projection"]))
          : shared.contextProjectionFingerprints,
      executeUnit: async (unit) => {
        executed.push(unit.sourceID);
        if (changed === "source-during-unit")
          await projects.addPapers(projectID, [paper("A", "changed")]);
        return { sourceID: unit.sourceID, generation: 2 };
      },
    });
    if (changed === "source-during-unit") {
      await assert.rejects(resumed, /source changed during analysis/);
      assert(
        (await projects.details(projectID)).artifacts.every(
          (artifact) =>
            artifact.status === "stale" || artifact.status === "superseded",
        ),
      );
    } else {
      const result = await resumed;
      assert.deepEqual(
        executed,
        papers.map((entry) => entry.sourceID),
      );
      assert(result.result.rows.every((row) => row.generation === 2));
      assert.equal(
        result.artifact.artifact.lineage.model,
        changed === "model" ? "gpt-5.6-luna" : "gpt-6-astra",
      );
      assert.equal(result.artifact.artifact.lineage.responseLanguage, "Korean");
      assert.deepEqual(
        result.run.run.executionSettings,
        changed === "model" ? { ...settings, model: "gpt-5.6-luna" } : settings,
      );
    }
  });
}

test("context coverage counts source text and redistributes unused short-paper quota", () => {
  const tiny = planResearchWorkspaceContext({
    papers: [paper("A", "v1", "aaaa\n\nbbbb")],
    operation: "review",
  });
  assert.equal(tiny.projections[0].coverage, 1);
  assert.equal(tiny.projections[0].includedSourceCharacters, 8);
  assert.equal(tiny.projections[0].includedCharacters, 10);
  const papers = [
    paper("A", "v1", "x".repeat(100)),
    paper("B", "v1", "y".repeat(250000)),
  ];
  const plan = planResearchWorkspaceContext({
    papers,
    operation: "review",
    totalCharacters: 180000,
  });
  assert.equal(plan.usedCharacters, 180000);
  assert(
    plan.projections.every(
      (entry) => entry.coverage >= 0 && entry.coverage <= 1,
    ),
  );
  assert(plan.projections[1].partialChunks?.length);
  assert.deepEqual(
    plan,
    planResearchWorkspaceContext({
      papers: [...papers].reverse(),
      operation: "review",
      totalCharacters: 180000,
    }),
  );
});

test("workspace supplies only complete current in-scope artifacts and records every supplied dependency", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B")];
  const details = await projects.createProject(
    { name: "Bounded artifacts" },
    papers,
  );
  const artifact = async (source: ResearchWorkspacePaper, label: string) =>
    coordinator.run({
      projectID: details.project.projectID,
      papers: [source],
      sourcesPrepared: true,
      operation: label,
      operationVersion: "v1",
      artifactType: "claim-ledger",
      artifactTitle: label,
      providerMode: "local",
      execute: async () => ({ claims: [{ text: label }] }),
    });
  const good = await artifact(papers[0], "CURRENT-A");
  const stale = await artifact(papers[0], "STALE-A");
  await repository.markArtifactStaleAtomically({
    projectID: details.project.projectID,
    artifactID: stale.artifact.artifact.artifactID,
    reason: "fixture",
  });
  await artifact(papers[1], "OUTSIDE-B");
  const current = await projects.details(details.project.projectID);
  const workspace = buildResearchWorkspaceProjectWorkspace({
    details: current,
    papers: [papers[0]],
    contextPlan: planResearchWorkspaceContext({
      papers: [papers[0]],
      operation: "synthesis",
    }),
    descriptor: {
      operation: "synthesis",
      operationVersion: "v1",
      promptVersion: "v1",
      parserVersion: "v1",
    },
    outputSchema: researchWorkspaceOutputSchemaForPurpose("project-synthesis"),
  });
  const files = JSON.stringify(workspace.files);
  assert(files.includes("CURRENT-A"));
  assert(!files.includes("STALE-A"));
  assert(!files.includes("OUTSIDE-B"));
  assert.deepEqual(
    workspace.admission.artifactInputs.map((entry) => entry.artifactID),
    [good.artifact.artifact.artifactID],
  );
  await assert.rejects(
    coordinator.run({
      projectID: details.project.projectID,
      papers: [papers[0]],
      sourcesPrepared: true,
      admission: workspace.admission,
      operation: "synthesis",
      operationVersion: "v1",
      artifactType: "claim-ledger",
      artifactTitle: "Dependent",
      providerMode: "local",
      execute: async () => {
        const prior = await repository.getArtifact(
          details.project.projectID,
          good.artifact.artifact.artifactID,
        );
        assert(prior);
        await repository.updateArtifact(
          details.project.projectID,
          prior.artifact.artifactID,
          prior.revision,
          (artifact) => ({
            ...artifact,
            payload: { claims: [{ text: "changed" }] },
          }),
        );
        return { claims: [] };
      },
    }),
    /upstream artifact changed/,
  );
});

test("a saved matrix does not tell a later model run that unread text reports nothing", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const papers = [paper("A"), paper("B")];
  const details = await projects.createProject({ name: "Upgraded" }, papers);
  const { projectID } = details.project;
  const blank = (source: ResearchWorkspacePaper) => ({
    paperKey: source.paperKey,
    columnId: "hardware",
    value: null,
    displayValue: "",
    status: "not_reported",
    evidence: [],
  });
  // The shape that 1.0.3 saved after it cut the second paper.
  const payload = {
    matrix: {
      columns: [{ id: "hardware", label: "Hardware" }],
      cells: papers.map(blank),
      rows: papers.map((source) => ({
        paperKey: source.paperKey,
        title: source.title,
        cells: [blank(source)],
      })),
    },
    contextPlan: {
      requestedBudget: 180_000,
      projections: papers.map((source, index) => ({
        sourceID: source.sourceID,
        availableCharacters: 200_000,
        omittedCharacters: index * 120_000,
        omittedChunkIDs: index ? ["plain-9"] : [],
      })),
    },
  };
  const saved = await new ResearchWorkspaceOperationCoordinator(repository).run(
    {
      projectID,
      papers,
      sourcesPrepared: true,
      operation: "evidence-matrix",
      operationVersion: "evidence-matrix-v1",
      artifactType: "evidence-matrix",
      artifactTitle: "Evidence Matrix",
      providerMode: "local",
      execute: async () => payload,
    },
  );
  const { files } = buildResearchWorkspaceProjectWorkspace({
    details: await projects.details(projectID),
    papers,
    contextPlan: planResearchWorkspaceContext({
      papers,
      operation: "project-synthesis",
    }),
    descriptor: {
      operation: "project-synthesis",
      operationVersion: "v1",
      promptVersion: "v1",
      parserVersion: "v1",
    },
    outputSchema: researchWorkspaceOutputSchemaForPurpose("project-synthesis"),
  });
  const { matrix } = JSON.parse(
    files[`prior-artifacts/${saved.artifact.artifact.artifactID}.json`],
  ).payload;
  const expected = ["not_reported", "not_found_in_read_text"];
  assert.deepEqual(
    matrix.cells.map((cell: any) => cell.status),
    expected,
  );
  assert.deepEqual(
    matrix.rows.map((row: any) => row.cells[0].status),
    expected,
  );
  // The saved matrix itself stays as it was.
  assert.deepEqual(
    (await repository.getArtifact(
      projectID,
      saved.artifact.artifact.artifactID,
    ))!.artifact.payload,
    payload,
  );
});

test("checkpoint reuse requires identical questions and comparison columns", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B")];
  const details = await projects.createProject(
    { name: "Question checkpoints" },
    papers,
  );
  const units = papers.map((entry) => ({
    unitID: entry.sourceID,
    sourceID: entry.sourceID,
  }));
  const initialPayload = {
    rows: [] as Array<{ sourceID: string; question: string }>,
  };
  const base = {
    projectID: details.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "matrix",
    operationVersion: "v1",
    artifactType: "evidence-matrix" as const,
    artifactTitle: "Matrix",
    providerMode: "local" as const,
    units,
    initialPayload,
    mergeUnit: (
      payload: typeof initialPayload,
      _unit: (typeof units)[number],
      result: (typeof initialPayload.rows)[number],
    ) => ({ rows: [...payload.rows, result] }),
    reusableUnit: (
      payload: typeof initialPayload,
      unit: (typeof units)[number],
    ) => payload.rows.find((row) => row.sourceID === unit.sourceID),
  };
  const admission = (question: string) =>
    createProjectOperationAdmission(
      details,
      papers,
      { question, columns: [{ id: "axis", instruction: question }] },
      [],
    );
  for (const question of ["Q1", "Q2"]) {
    const executed: string[] = [];
    await coordinator.runIncremental({
      ...base,
      admission: admission(question),
      executeUnit: async (unit) => {
        executed.push(unit.sourceID);
        if (unit.sourceID === papers[1].sourceID)
          throw new Error("Interrupted row");
        return { sourceID: unit.sourceID, question };
      },
    });
    assert.deepEqual(
      executed,
      papers.map((entry) => entry.sourceID),
    );
  }
  const executed: string[] = [];
  const completed = await coordinator.runIncremental({
    ...base,
    admission: admission("Q2"),
    executeUnit: async (unit) => {
      executed.push(unit.sourceID);
      return { sourceID: unit.sourceID, question: "Q2" };
    },
  });
  assert.deepEqual(executed, [papers[1].sourceID]);
  assert(completed.result.rows.every((row) => row.question === "Q2"));
});

test("derived analysis tolerates reading updates and records semantic lineage", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("DERIVED-READING")];
  const created = await projects.createProject(
    { name: "Derived reading" },
    papers,
  );
  const upstream = await coordinator.run({
    projectID: created.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "claims",
    operationVersion: "v1",
    artifactType: "claim-ledger",
    artifactTitle: "Claims",
    providerMode: "local",
    execute: async () => ({ claims: [] }),
  });
  const details = await projects.details(created.project.projectID);
  const admission = createProjectOperationAdmission(details, papers, {}, [
    upstream.artifact.artifact,
  ]);
  const result = await coordinator.runDerived({
    projectID: created.project.projectID,
    sources: details.sources,
    artifactInputs: admission.artifactInputs,
    membersRevision: details.membersRevision,
    operation: "derived",
    operationVersion: "v1",
    promptVersion: "local-v1",
    parserVersion: "v1",
    schemaVersion: "v1",
    artifactType: "claim-ledger",
    artifactTitle: "Derived",
    execute: async () => {
      await projects.updateReadingState({
        projectID: created.project.projectID,
        sourceID: papers[0].sourceID,
        readingProgress: "read",
        understanding: "understood",
      });
      return { claims: [] };
    },
  });
  assert.equal(result.artifact.artifact.status, "complete");
  assert(result.artifact.artifact.lineage.scopeFingerprint);
  assert(result.run.run.operationInputFingerprint);
});

test("an artifact with an out-of-scope ancestor cannot enter model input", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("A"), paper("B")];
  const created = await projects.createProject(
    { name: "Transitive scope" },
    papers,
  );
  const upstream = await coordinator.run({
    projectID: created.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "upstream",
    operationVersion: "v1",
    artifactType: "claim-ledger",
    artifactTitle: "A and B",
    providerMode: "local",
    execute: async () => ({ claims: [] }),
  });
  const details = await projects.details(created.project.projectID);
  const clone = JSON.parse(JSON.stringify(upstream.artifact.artifact));
  clone.artifactID = "derived-a";
  clone.sourceIDs = [papers[0].sourceID];
  clone.lineage.inputs = clone.lineage.inputs.filter(
    (input: { sourceID: string }) => input.sourceID === papers[0].sourceID,
  );
  delete clone.lineage.scopeFingerprint;
  clone.lineage.artifactInputs = createProjectOperationAdmission(
    details,
    papers,
    {},
    [upstream.artifact.artifact],
  ).artifactInputs;
  assert.deepEqual(
    admittedProjectArtifacts(
      { ...details, artifacts: [clone, upstream.artifact.artifact] },
      [papers[0]],
    ),
    [],
  );
});

test("a continued mastery result preserves its supplied predecessor as a valid dependency", async () => {
  const { repository } = createRepository();
  const projects = new ResearchWorkspaceProjectController(repository);
  const coordinator = new ResearchWorkspaceOperationCoordinator(repository);
  const papers = [paper("MASTERY")];
  const created = await projects.createProject(
    { name: "Mastery lineage" },
    papers,
  );
  const base = {
    projectID: created.project.projectID,
    papers,
    sourcesPrepared: true,
    operation: "paper-mastery",
    operationVersion: "v1",
    artifactType: "paper-mastery" as const,
    artifactTitle: "Mastery",
    providerMode: "local" as const,
  };
  const first = await coordinator.run({
    ...base,
    execute: async () => ({ session: { question: "Q1" } }),
  });
  const details = await projects.details(created.project.projectID);
  const next = await coordinator.run({
    ...base,
    admission: createProjectOperationAdmission(
      details,
      papers,
      { answer: "A1" },
      [first.artifact.artifact],
    ),
    execute: async () => ({ session: { question: "Q2" } }),
  });
  assert.equal(next.artifact.artifact.status, "complete");
  assert.equal(
    (
      await repository.getArtifact(
        created.project.projectID,
        first.artifact.artifact.artifactID,
      )
    )?.artifact.status,
    "complete",
  );
  assert.deepEqual(
    next.artifact.artifact.lineage.artifactInputs?.[0].sourceIDs,
    [papers[0].sourceID],
  );
  await repository.markArtifactStaleAtomically({
    projectID: created.project.projectID,
    artifactID: first.artifact.artifact.artifactID,
    reason: "later-source-change",
  });
  assert.equal(
    (
      await repository.getArtifact(
        created.project.projectID,
        next.artifact.artifact.artifactID,
      )
    )?.artifact.status,
    "stale",
  );
});
