import { test, type TestContext } from "node:test";
import * as assert from "node:assert/strict";

import * as executionSettings from "../src/modules/ai/executionSettings";
import * as modeStore from "../src/modules/ai/modeStore";
import * as analysisRunner from "../src/modules/researchWorkspace/analysisRunner";
import * as facade from "../src/modules/researchWorkspace/facade";
import { createZoteroLivingReviewObserver } from "../src/modules/researchWorkspace/livingReviewObservation";
import { ResearchWorkspaceLivingReviewService } from "../src/modules/researchWorkspace/livingReviewService";
import { ResearchWorkspaceOperationCoordinator } from "../src/modules/researchWorkspace/operationCoordinator";
import type { ResearchWorkspacePaper } from "../src/modules/researchWorkspace/paperSource";
import { candidateBindingState } from "../src/modules/researchWorkspace/persistence/candidates";
import type { ResearchWorkspaceFileOps } from "../src/modules/researchWorkspace/persistence/contracts";
import { ResearchWorkspaceProjectRepository } from "../src/modules/researchWorkspace/persistence/projectRepository";
import * as storage from "../src/modules/researchWorkspace/storage";
import { buildPaperContentFingerprint } from "../src/modules/tools/paperWorkspaceContent";
import { createGlobalStateRestorer } from "./helpers/globalState";

function memoryFiles(): ResearchWorkspaceFileOps {
  const files = new Map<string, string>();
  const under = (path: string) =>
    [...files.keys()].filter((entry) => entry.startsWith(`${path}/`));
  return {
    ensureDirectory: async () => {},
    exists: async (path) => files.has(path) || under(path).length > 0,
    readText: async (path) => files.get(path),
    writeTextAtomic: async (path, contents) => {
      files.set(path, contents);
    },
    remove: async (path) => {
      for (const entry of [path, ...under(path)]) files.delete(entry);
    },
    listDirectory: async (path) => under(path),
  };
}

/** Two PDFs as Zotero holds them before their first sync, item version 0. */
async function zoteroProject(t: TestContext) {
  t.after(createGlobalStateRestorer(["Zotero", "IOUtils"]));
  const pdfs = ["A", "B"].map((suffix, index) => ({
    id: 1001 + index,
    key: `PDF${suffix}`,
    libraryID: 1,
    version: 0,
    parentItemID: 1 + index,
    dateModified: "2026-10-01 09:00:00",
    file: { size: 1_048_576 + index, lastModified: 1_760_000_000_000 },
    attachmentContentType: "application/pdf",
    isAttachment: () => true,
    isPDFAttachment: () => true,
    getField: (field: string) =>
      field === "dateModified" ? "2026-10-01 09:00:00" : "",
    getFilePathAsync: async () => `/storage/PDF${suffix}/paper.pdf`,
    getAnnotations: () => [],
  }));
  const items = new Map<number, unknown>([
    ...pdfs.map((pdf) => [pdf.id, pdf] as const),
    ...pdfs.map(
      (pdf, index) =>
        [
          pdf.parentItemID,
          {
            id: pdf.parentItemID,
            key: `ITEM${"AB"[index]}`,
            libraryID: 1,
            isAttachment: () => false,
            getField: () => "",
          },
        ] as const,
    ),
  ]);
  const runtime = globalThis as Record<string, unknown>;
  runtime.Zotero = {
    Items: {
      get: (id: number) => items.get(id),
      getAsync: async (id: number) => items.get(id),
      getByLibraryAndKeyAsync: async (_libraryID: number, key: string) =>
        pdfs.find((pdf) => pdf.key === key),
    },
  };
  runtime.IOUtils = {
    exists: async () => true,
    stat: async (path: string) =>
      pdfs.find((pdf) => path.includes(pdf.key))?.file,
  };

  let time = Date.parse("2026-12-01T00:00:00.000Z");
  let id = 0;
  const repository = new ResearchWorkspaceProjectRepository({
    rootDir: "/profile/paperpilot-research-workspace",
    fileOps: memoryFiles(),
    now: () => new Date((time += 1000)),
    idFactory: (prefix) => `${prefix}-${++id}`,
  });
  t.mock.method(
    storage,
    "getResearchWorkspaceProjectRepository",
    () => repository,
  );
  t.mock.method(modeStore, "getModeForItem", () => "codex_cli");
  t.mock.method(executionSettings, "captureExecutionSettings", () => ({
    mode: "codex_cli",
    model: "mock",
    responseLanguage: "English",
  }));
  const analyzed: string[] = [];
  const hooks: { duringRun?: (title: string) => void } = {};
  t.mock.method(
    analysisRunner,
    "runResearchWorkspaceAnalysis",
    async ({
      itemTitle,
      purpose,
      prebuiltInput,
    }: Parameters<typeof analysisRunner.runResearchWorkspaceAnalysis>[0]) => {
      analyzed.push(String(itemTitle));
      hooks.duringRun?.(String(itemTitle));
      if (purpose === "cross-paper-question")
        return JSON.stringify({
          mode: "compare",
          prompt: "How do the results differ?",
          paperKeys: prebuiltInput!.sourceIDs,
          difficulty: "advanced",
          criteria: [
            {
              id: "c1",
              description: "Compares both papers",
              maxScore: 5,
              paperKeys: prebuiltInput!.sourceIDs,
              requiredClaims: ["A result"],
              evidence: [],
            },
          ],
          evidence: [],
        });
      if (purpose === "cross-paper-grade")
        return JSON.stringify({
          criterionScores: [
            { criterionId: "c1", score: 3, feedback: "Good", evidence: [] },
          ],
          feedback: "Good",
          misconceptions: [],
          graderConfidence: 0.7,
        });
      return JSON.stringify({
        title: itemTitle,
        cells: JSON.parse(prebuiltInput!.files["operation.json"]).columns.map(
          ({ id }: { id: string }) => ({
            columnId: id,
            value: null,
            evidence: [],
            confidence: null,
            notes: null,
          }),
        ),
      });
    },
  );
  const load = () =>
    Promise.all(
      pdfs.map(async (pdf, index): Promise<ResearchWorkspacePaper> => {
        const suffix = "AB"[index];
        const sourceID = `zotero:1:ITEM${suffix}:${pdf.key}`;
        return {
          sourceID,
          paperKey: sourceID,
          libraryID: 1,
          itemKey: `ITEM${suffix}`,
          itemID: pdf.parentItemID,
          attachmentID: pdf.id,
          attachmentKey: pdf.key,
          contentFingerprint: await buildPaperContentFingerprint(
            pdf,
            await pdf.getFilePathAsync(),
          ),
          title: `Paper ${suffix}`,
          context: `Paper ${suffix} reports its results.`,
          extractionQuality: "zotero_text",
        };
      }),
    );
  const papers = await load();
  const { project } = await facade.createResearchWorkspaceProject({
    name: "Review",
    papers,
  });
  const projectID = project.projectID;
  const review = new ResearchWorkspaceLivingReviewService(repository, {
    observer: createZoteroLivingReviewObserver(),
  });
  return {
    pdfs,
    papers,
    load,
    projectID,
    analyzed,
    hooks,
    repository,
    /** A sync raises the item version and changes nothing else. */
    sync: () => pdfs.forEach((pdf) => (pdf.version += 57)),
    matrix: (sources: ResearchWorkspacePaper[]) =>
      facade.runResearchWorkspaceMultiOperation({
        projectID,
        papers: sources,
        operation: "evidence-matrix",
      }),
    scan: async () =>
      (await review.checkProject(projectID)).changes.map(({ kind }) => kind),
    statuses: async () =>
      (await repository.listArtifacts(projectID)).artifacts.map(
        ({ type, status }) => `${type}: ${status}`,
      ),
  };
}

test("a Zotero sync alone keeps saved analyses, a running analysis and the change inbox", async (t) => {
  const project = await zoteroProject(t);
  const { papers, projectID, repository } = project;
  await project.matrix(papers);
  await new ResearchWorkspaceOperationCoordinator(repository).run({
    projectID,
    papers: [papers[0]],
    sourcesPrepared: true,
    operation: "methodology-audit",
    operationVersion: "v1",
    artifactType: "methodology-audit",
    artifactTitle: "Audit",
    providerMode: "local",
    execute: async () => ({ findings: [] }),
  });
  const dashboard = () =>
    facade.runResearchWorkspaceContradictionGapDashboard({ projectID });
  await dashboard();
  assert.deepEqual(await project.scan(), []);
  const complete = [
    "contradiction-gap-dashboard: complete",
    "evidence-matrix: complete",
    "methodology-audit: complete",
  ];
  assert.deepEqual((await project.statuses()).sort(), complete);

  project.sync();
  assert.deepEqual(await project.scan(), []);
  assert.deepEqual((await project.statuses()).sort(), complete);
  const source = await repository.getSource(papers[0].sourceID);
  assert.equal(source?.source.extractionQuality, "zotero_text");
  assert.deepEqual(source?.source.extractionNotes, []);

  // The project window reloads its papers and stores the new version.
  const synced = await project.load();
  assert.notEqual(
    synced[0].contentFingerprint.value,
    papers[0].contentFingerprint.value,
  );
  await facade.addPapersToResearchWorkspaceProject(projectID, synced);
  assert.deepEqual((await project.statuses()).sort(), complete);
  const health = await facade.runResearchWorkspaceCitationHealth({ projectID });
  for (const [report, type] of [
    [await dashboard(), "evidence-matrix"],
    [health, "methodology-audit"],
  ] as const)
    assert(
      report.artifact.artifact.lineage.artifactInputs?.some(
        (input) => input.artifactType === type,
      ),
      type,
    );

  project.hooks.duringRun = () => project.sync();
  await project.matrix(synced);
  assert((await project.statuses()).includes("evidence-matrix: complete"));

  const matrix = (await repository.listArtifacts(projectID)).artifacts.find(
    ({ type, status }) => type === "evidence-matrix" && status === "complete",
  );
  assert(
    matrix?.lineage.artifactInputs?.some(
      (input) => input.artifactType === "methodology-audit",
    ),
  );
  assert.deepEqual(
    await repository.markArtifactsStaleForSource({
      projectID,
      sourceID: papers[0].sourceID,
      contentFingerprint: (await project.load())[0].contentFingerprint.value,
    }),
    [],
  );
  assert.equal(
    candidateBindingState(
      {
        binding: { contentFingerprint: papers[0].contentFingerprint.value },
      } as Parameters<typeof candidateBindingState>[0],
      { availability: "ready", ...synced[0] },
    ),
    "PDF ready",
  );
});

test("a partial matrix continues after a Zotero sync without repeating finished papers", async (t) => {
  const project = await zoteroProject(t);
  project.hooks.duringRun = (title) => {
    if (title === "Paper B") throw new Error("The provider is unavailable.");
  };
  await project.matrix(project.papers);
  assert.deepEqual(await project.statuses(), ["evidence-matrix: partial"]);

  project.sync();
  project.hooks.duringRun = undefined;
  project.analyzed.length = 0;
  await project.matrix(await project.load());
  assert.deepEqual(project.analyzed, ["Paper B"]);
  assert((await project.statuses()).includes("evidence-matrix: complete"));
});

test("a cross-paper Mastery session continues after a Zotero sync", async (t) => {
  const project = await zoteroProject(t);
  const { projectID } = project;
  const ask = async () =>
    facade.runResearchWorkspaceMultiOperation({
      projectID,
      papers: await project.load(),
      operation: "cross-paper-mastery",
    });
  const { session } = await ask();
  project.sync();
  await facade.submitResearchWorkspaceCrossPaperMastery({
    projectID,
    papers: await project.load(),
    sessionID: session.id,
    expectedRevision: session.revision,
    submissionID: "answer-1",
    answer: "Paper A is faster.",
  });
  project.sync();
  const next = await ask();
  assert.equal(next.session.id, session.id);
  assert.equal(next.session.attempts.length, 1);
  assert.equal(next.session.questions.length, 2);
});

test("a changed PDF file still invalidates results and stops a running analysis", async (t) => {
  const project = await zoteroProject(t);
  await project.matrix(project.papers);
  await project.scan();
  // An annotation tool rewrote the file; Zotero has not synced it yet.
  project.pdfs[0].file = { size: 1_049_999, lastModified: 1_760_000_999_000 };
  assert.deepEqual(await project.scan(), ["pdf-content-changed"]);
  assert.deepEqual(await project.statuses(), ["evidence-matrix: stale"]);

  const papers = await project.load();
  project.hooks.duringRun = () => {
    project.pdfs[1].file = { size: 2_000_000, lastModified: 1_760_001_000_000 };
  };
  await assert.rejects(
    project.matrix(papers),
    /source changed during analysis/,
  );
});
