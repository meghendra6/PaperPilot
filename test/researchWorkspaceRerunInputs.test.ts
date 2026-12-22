import * as assert from "node:assert/strict";
import * as Module from "node:module";
import { test, type TestContext } from "node:test";

import * as executionSettings from "../src/modules/ai/executionSettings";
import * as modeStore from "../src/modules/ai/modeStore";
import * as analysisRunner from "../src/modules/researchWorkspace/analysisRunner";
import * as facade from "../src/modules/researchWorkspace/facade";
import * as paperSource from "../src/modules/researchWorkspace/paperSource";
import type { ResearchWorkspacePaper } from "../src/modules/researchWorkspace/paperSource";
import type { ResearchWorkspaceFileOps } from "../src/modules/researchWorkspace/persistence/contracts";
import { ResearchWorkspaceProjectRepository } from "../src/modules/researchWorkspace/persistence/projectRepository";
import type * as ProjectWindow from "../src/modules/researchWorkspace/projectWindowView";
import * as storage from "../src/modules/researchWorkspace/storage";
import { createGlobalStateRestorer } from "./helpers/globalState";

/** The toolkit is published for the Zotero bundle only, not for Node. */
const loader = Module as unknown as {
  _load: (request: string, ...rest: unknown[]) => unknown;
};
const load = loader._load;
loader._load = function (request, ...rest) {
  return request === "zotero-plugin-toolkit"
    ? {}
    : load.call(this, request, ...rest);
};
const projectWindow = Module.createRequire(__filename)(
  "../src/modules/researchWorkspace/projectWindowView",
) as typeof ProjectWindow;

class MemoryFiles implements ResearchWorkspaceFileOps {
  readonly files = new Map<string, string>();
  async ensureDirectory() {}
  async exists(path: string) {
    return (
      this.files.has(path) ||
      [...this.files.keys()].some((entry) => entry.startsWith(`${path}/`))
    );
  }
  async readText(path: string) {
    return this.files.get(path);
  }
  async writeTextAtomic(path: string, contents: string) {
    this.files.set(path, contents);
  }
  async remove(path: string) {
    for (const key of [...this.files.keys()])
      if (key === path || key.startsWith(`${path}/`)) this.files.delete(key);
  }
  async listDirectory(path: string) {
    return [...this.files.keys()].filter((entry) =>
      entry.startsWith(`${path.replace(/\/+$/, "")}/`),
    );
  }
}

const CONTEXT = [
  "Introduction",
  "Recent work shows large improvements on long inputs [1]. However, other results disagree with this finding [2].",
  "References",
  "[1] Smith, J. (2020). Efficient Attention at Scale. NeurIPS.",
  "[2] Doe, A. (2021). State Space Models Revisited. ICML.",
].join("\n\n");

function paper(suffix: string, fingerprint: string): ResearchWorkspacePaper {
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
      value: fingerprint,
    },
    title: `Paper ${suffix}`,
    context: CONTEXT,
    extractionQuality: "zotero_text",
  };
}

/** The real window, facade, and repository. Only the model run is replaced. */
async function openProject(t: TestContext, researchQuestion?: string) {
  t.after(
    createGlobalStateRestorer(["Zotero", "ztoolkit", "addon", "IOUtils"]),
  );
  Object.assign(globalThis, {
    Zotero: {
      Prefs: { get: () => undefined, set: () => undefined },
      Items: { getAll: async () => [] },
      logError: () => undefined,
      debug: () => undefined,
    },
    ztoolkit: { log: () => undefined },
    addon: { data: { locale: {} } },
  });
  let time = Date.parse("2026-08-30T00:00:00.000Z");
  let count = 0;
  const repository = new ResearchWorkspaceProjectRepository({
    rootDir: "/profile/research-workspace",
    fileOps: new MemoryFiles(),
    now: () => new Date(time++),
    idFactory: (prefix) => `${prefix}-${++count}`,
  });
  const papers = [paper("A", "fp-A"), paper("B", "fp-B")];
  const asked: string[] = [];
  let paused: Promise<void> | undefined;
  t.mock.method(
    storage,
    "getResearchWorkspaceProjectRepository",
    () => repository,
  );
  t.mock.method(
    paperSource,
    "assertResearchWorkspacePaperCurrent",
    async () => undefined,
  );
  t.mock.method(modeStore, "getModeForItem", () => "codex_cli");
  t.mock.method(executionSettings, "captureExecutionSettings", () => ({
    mode: "codex_cli",
    model: "test",
    responseLanguage: "English",
  }));
  t.mock.method(
    analysisRunner,
    "runResearchWorkspaceAnalysis",
    async (params: any) => {
      asked.push(
        JSON.parse(params.prebuiltInput.files["operation.json"]).question,
      );
      const answer = `Answer ${asked.length}.`;
      await paused;
      return JSON.stringify({
        answer,
        claims: [
          {
            statement: "Paper A is faster.",
            sourceIDs: [papers[0].sourceID],
            evidence: [],
            support: "inferred",
            uncertainty: null,
          },
        ],
        agreements: [],
        contradictions: [],
        unresolvedUncertainty: [],
        freshnessWarnings: [],
      });
    },
  );
  t.mock.method(facade, "loadResearchWorkspaceState", async () => ({
    preferences: { maxPaperCharacters: 100_000 },
  }));
  t.mock.method(facade, "loadResearchWorkspaceProjectPapers", async () => ({
    papers: [...papers],
    skipped: [],
  }));
  // Living Review and Zotero sync read the profile folder.
  t.mock.method(facade, "loadResearchWorkspaceChangeInbox", async () => ({
    schemaVersion: 1,
    revision: 0,
    projectID,
    snapshots: [],
    changes: [],
  }));
  t.mock.method(
    facade,
    "listResearchWorkspaceZoteroSyncReceipts",
    async () => [],
  );
  const { project } = await facade.createResearchWorkspaceProject({
    name: "Review",
    papers,
    ...(researchQuestion ? { researchQuestion } : {}),
  });
  const projectID = project.projectID;

  const { JSDOM } = Module.createRequire(__filename)("jsdom");
  const { document, Event } = new JSDOM("<!doctype html><div></div>", {
    pretendToBeVisual: true,
  }).window;
  const root = document.querySelector("div") as HTMLElement;
  const until = async (label: string, check: () => unknown) => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`Timed out: ${label}`);
  };
  const click = (label: string, within: ParentNode = root) => {
    const target = (
      Array.from(within.querySelectorAll("button")) as HTMLButtonElement[]
    ).find(
      (node) =>
        node.getAttribute("aria-label") === label ||
        node.textContent?.trim() === label,
    );
    assert.ok(target, `button ${label}`);
    target.click();
  };
  const type = (field: HTMLTextAreaElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const artifacts = async (artifactType: string) =>
    (await repository.listArtifacts(projectID)).artifacts
      .filter((entry) => entry.type === artifactType)
      .sort((left, right) => left.version - right.version) as any[];
  return {
    projectID,
    papers,
    asked,
    root,
    until,
    click,
    type,
    artifacts,
    question: () =>
      root.querySelector<HTMLTextAreaElement>(".pprw-field textarea")!,
    message: () =>
      root.querySelector("[data-project-message]")?.textContent ?? "",
    show: async () => {
      await projectWindow.renderResearchWorkspaceProjectSurface(root, {});
      click("Open");
      await until("project", () => root.querySelector(".pprw-project-tabs"));
    },
    pauseModel: () => {
      let resume = () => {};
      paused = new Promise((resolve) => (resume = resolve));
      return () => resume();
    },
    openTools: async () => {
      click("Open analysis tools");
      await until("tools", () => root.querySelector(".pprw-tool-grid"));
    },
    runs: (total: number) =>
      until(
        `synthesis ${total}`,
        () =>
          asked.length === total &&
          !root.querySelector(".pprw-project-operations.is-busy") &&
          root.textContent?.includes(`Answer ${total}.`),
      ),
    /** A source PDF was replaced, so the saved results become stale. */
    replacePDF: async () => {
      papers[0] = paper("A", "fp-A-2");
      await facade.addPapersToResearchWorkspaceProject(projectID, papers);
    },
  };
}

const SAVED_QUESTION = "Which method is fastest on long inputs?";

for (const projectQuestion of ["How do the training costs compare?", undefined])
  test(`Rerun of a synthesis asks its saved question ${projectQuestion ? "instead of" : "without"} a project question`, async (t) => {
    const window = await openProject(t, projectQuestion);
    await facade.runResearchWorkspaceProjectSynthesis({
      papers: window.papers,
      projectID: window.projectID,
      question: SAVED_QUESTION,
    });
    await window.replacePDF();
    await window.show();
    // The saved result names its question.
    assert.match(
      window.root.querySelector(".pprw-artifact-card")?.textContent ?? "",
      /Question: Which method is fastest on long inputs\?/,
    );

    const resume = window.pauseModel();
    window.click("Rerun Project Synthesis");
    await window.until("second run", () => window.asked.length === 2);
    assert.match(
      window.message(),
      /^Rerunning .* Question: “Which method is fastest on long inputs\?”$/,
    );
    resume();
    await window.runs(2);
    assert.deepEqual(window.asked, [SAVED_QUESTION, SAVED_QUESTION]);
    assert.deepEqual(
      (await window.artifacts("synthesis")).map((entry) => [
        entry.status,
        entry.payload.question,
      ]),
      [
        ["superseded", SAVED_QUESTION],
        ["complete", SAVED_QUESTION],
      ],
    );
    // The box shows the question that was asked, so a retry asks it too.
    assert.equal(window.question().value, SAVED_QUESTION);
  });

test("Rerun keeps the question the reader is typing", async (t) => {
  const window = await openProject(t, "How do the training costs compare?");
  await facade.runResearchWorkspaceProjectSynthesis({
    papers: window.papers,
    projectID: window.projectID,
    question: SAVED_QUESTION,
  });
  await window.replacePDF();
  await window.show();
  await window.openTools();
  assert.equal(window.question().value, "How do the training costs compare?");
  window.type(window.question(), "Does either method help on short inputs?");
  window.click("Rerun Project Synthesis");
  await window.runs(2);
  assert.equal(window.asked[1], SAVED_QUESTION);
  assert.equal(
    window.question().value,
    "Does either method help on short inputs?",
  );
  // The typed question is still the one that the button asks.
  window.click("Project synthesis");
  await window.runs(3);
  assert.equal(window.asked[2], "Does either method help on short inputs?");
});

const DRAFT =
  "Our quantized decoder reduces energy consumption by 43% on mobile chips.";

async function openStaleChecklist(t: TestContext, text: string) {
  const window = await openProject(t);
  const { papers, projectID } = window;
  await facade.extractResearchWorkspaceCitationContexts({ papers, projectID });
  await facade.runResearchWorkspaceCitationHealth({
    projectID,
    draft: { name: "paper.md", text },
  });
  await window.replacePDF();
  await facade.extractResearchWorkspaceCitationContexts({ papers, projectID });
  await window.show();
  const panel = () =>
    window.root.querySelector<HTMLElement>(".pprw-citation-health-panel")!;
  return {
    ...window,
    draftField: () => panel().querySelector("textarea")!,
    checklists: async () =>
      (await window.artifacts("citation-health")).map((entry) => [
        entry.status,
        entry.payload.draft?.name,
        entry.payload.draft?.excerpt.length,
        entry.payload.coverage.unsupportedDraftCandidates,
      ]),
    rerun: () => window.click("Rerun Citation & Reference Health"),
  };
}

test("Rerun of a citation health checklist checks the saved draft again", async (t) => {
  const window = await openStaleChecklist(t, DRAFT);
  assert.deepEqual(await window.checklists(), [
    ["stale", "paper.md", DRAFT.length, 1],
  ]);
  window.rerun();
  await window.until(
    "second checklist",
    async () => (await window.checklists()).length === 2,
  );
  assert.deepEqual(await window.checklists(), [
    ["superseded", "paper.md", DRAFT.length, 1],
    ["complete", "paper.md", DRAFT.length, 1],
  ]);
});

test("Rerun of a checklist does not replace it when the draft would differ", async (t) => {
  const typed = await openStaleChecklist(t, DRAFT);
  typed.type(typed.draftField(), "My newer draft shows 10% gains.");
  typed.rerun();
  await typed.until("message", () => /other text/.test(typed.message()));
  assert.equal(typed.draftField().value, "My newer draft shows 10% gains.");
  assert.equal((await typed.checklists()).length, 1);
});

test("Rerun of a checklist says when only a part of the draft was saved", async (t) => {
  const window = await openStaleChecklist(t, `${DRAFT} `.repeat(300));
  window.rerun();
  await window.until("message", () =>
    /only the first 16,000 of 21,900 characters were saved/.test(
      window.message(),
    ),
  );
  assert.equal(window.draftField().value.length, 16_000);
  assert.equal((await window.checklists()).length, 1);
});
