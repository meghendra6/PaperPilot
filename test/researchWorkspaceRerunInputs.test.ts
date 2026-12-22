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
import { isUnsavedText } from "../src/modules/researchWorkspace/unsavedText";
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
async function openProject(
  t: TestContext,
  researchQuestion?: string,
  names = ["A", "B"],
) {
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
  const papers = names.map((name) => paper(name, `fp-${name}`));
  /** Titles of papers whose PDF is not on this computer. */
  const unreadable = new Set<string>();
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
  t.mock.method(
    facade,
    "loadResearchWorkspaceProjectPapers",
    async (_projectID: string, sourceIDs: readonly string[]) => {
      const chosen = papers.filter((entry) =>
        sourceIDs.includes(entry.sourceID),
      );
      return {
        papers: chosen.filter((entry) => !unreadable.has(entry.title)),
        skipped: chosen
          .filter((entry) => unreadable.has(entry.title))
          .map(
            (entry) => `${entry.title}: The exact linked PDF is unavailable.`,
          ),
      };
    },
  );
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
  const view = new JSDOM("<!doctype html><div></div>", {
    pretendToBeVisual: true,
  }).window;
  const { document, Event } = view;
  const prompts: string[] = [];
  let agree = true;
  view.confirm = (text: string) => {
    prompts.push(text);
    return agree;
  };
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
  const type = (
    field: HTMLTextAreaElement | HTMLInputElement,
    value: string,
  ) => {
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
    unreadable,
    prompts,
    /** The reader agrees to every question, or declines it. */
    answerPrompts: (value: boolean) => (agree = value),
    Event,
    field: <T extends Element>(placeholder: string) =>
      root.querySelector<T>(`[placeholder="${placeholder}"]`)!,
    decide: async (name: string, decision: "include" | "exclude") =>
      facade.recordResearchWorkspaceScreeningDecision({
        shown: await facade.loadResearchWorkspaceProject(projectID),
        sourceID: papers.find((entry) => entry.title === `Paper ${name}`)!
          .sourceID,
        stage: "abstract",
        decision,
        ...(decision === "exclude"
          ? { reasonCode: "other" as const, reason: "Out of scope" }
          : {}),
        submissionID: `decision-${name}-${decision}`,
      }),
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
    replacePDF: async (index = 0) => {
      papers[index] = paper(names[index], `fp-${names[index]}-2`);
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

/** A stale result of papers A to C beside a current result of A and B. */
async function openStaleSynthesis(t: TestContext) {
  const window = await openProject(t, undefined, ["A", "B", "C"]);
  const { papers, projectID } = window;
  for (const [count, question] of [
    [3, "Three papers?"],
    [2, "Two papers?"],
  ] as const)
    await facade.runResearchWorkspaceProjectSynthesis({
      papers: papers.slice(0, count),
      projectID,
      question,
    });
  await window.replacePDF(2);
  const results = async () =>
    (await window.artifacts("synthesis"))
      .map(
        (entry) =>
          `${entry.sourceIDs.length} papers ${entry.status}: ${entry.payload.question}`,
      )
      .sort();
  const before = [
    "2 papers complete: Two papers?",
    "3 papers stale: Three papers?",
  ];
  assert.deepEqual(await results(), before);
  return {
    ...window,
    before,
    results,
    rerun: async () => {
      const actions = Array.from(
        window.root.querySelectorAll('[aria-label="Rerun Project Synthesis"]'),
      ) as HTMLButtonElement[];
      assert.ok(actions.length);
      actions[0].click();
      await window.until(
        "rerun started or refused",
        () =>
          !window.root.hasAttribute("aria-busy") &&
          !/^Preparing/.test(window.message()),
      );
    },
  };
}

test("Rerun stops before it runs when a paper cannot be read", async (t) => {
  const window = await openStaleSynthesis(t);
  window.unreadable.add("Paper C");
  await window.show();
  await window.rerun();
  assert.equal(
    window.message(),
    "“Project Synthesis” was not run again, and nothing was replaced. A paper could not be read: Paper C: The exact linked PDF is unavailable. Check the PDF in Zotero and try again, or exclude the paper on the Papers tab to run without it.",
  );
  assert.equal(window.asked.length, 2);
  assert.deepEqual(await window.results(), window.before);

  // With too few papers left, leaving one out is not offered.
  window.unreadable.add("Paper B");
  await window.rerun();
  assert.match(
    window.message(),
    /2 papers could not be read: Paper B: .*; Paper C: .* try again\.$/,
  );

  // The PDF is back, so the same button replaces the stale result.
  window.unreadable.clear();
  await window.rerun();
  await window.runs(3);
  assert.deepEqual(await window.results(), [
    "2 papers complete: Two papers?",
    "3 papers complete: Three papers?",
    "3 papers superseded: Three papers?",
  ]);
});

test("Rerun leaves out a paper that the reader excluded, and says so", async (t) => {
  const window = await openStaleSynthesis(t);
  await window.show();
  // Decided in another window after this page was drawn.
  await window.decide("C", "exclude");

  // The current result of the other papers is not replaced without a question.
  window.answerPrompts(false);
  await window.rerun();
  assert.deepEqual(window.prompts, [
    "You excluded Paper C, so “Project Synthesis” runs with 2 papers. The project has a current result for those papers, and this run replaces it. Continue?",
  ]);
  assert.equal(
    window.message(),
    "“Project Synthesis” was not run again, and nothing was replaced.",
  );
  assert.equal(window.asked.length, 2);
  assert.deepEqual(await window.results(), window.before);

  window.answerPrompts(true);
  const resume = window.pauseModel();
  await window.rerun();
  assert.equal(
    window.message(),
    "Rerunning “Project Synthesis” with 2 sources. Left out, because you excluded it: Paper C. The earlier result is kept. Question: “Three papers?”",
  );
  resume();
  await window.runs(3);
  assert.deepEqual(await window.results(), [
    "2 papers complete: Three papers?",
    "2 papers superseded: Two papers?",
    "3 papers stale: Three papers?",
  ]);
});

test("Rerun names the excluded papers when too few are left", async (t) => {
  const window = await openStaleSynthesis(t);
  await window.decide("A", "exclude");
  await window.decide("B", "exclude");
  await window.show();
  await window.rerun();
  assert.equal(
    window.message(),
    "“Project Synthesis” was not run again, and nothing was replaced. It needs 2 papers. You excluded Paper A, Paper B. Change that on the Papers tab first.",
  );
  assert.equal(window.asked.length, 2);
  assert.deepEqual(window.prompts, []);
});

test("typed answers and reasons are not dropped without a question", async (t) => {
  const window = await openProject(t);
  await facade.runResearchWorkspaceProjectSynthesis({
    papers: window.papers,
    projectID: window.projectID,
    question: SAVED_QUESTION,
  });
  await window.replacePDF();
  await window.show();
  await window.openTools();
  const answer = () => window.field<HTMLTextAreaElement>("Cross-paper answer");
  const reason = () =>
    window.field<HTMLInputElement>("Why should this stance change?");
  const press = async (label: string) => {
    window.click(label);
    await window.until(label, () => !window.root.hasAttribute("aria-busy"));
  };
  window.type(answer(), "Both keep a fixed-size state.");
  window.type(reason(), "The sentence is about another method.");

  window.answerPrompts(false);
  for (const [label, action] of [
    ["Rerun Project Synthesis", "Opening the analysis tools again"],
    ["Open analysis tools", "Opening the analysis tools again"],
    ["All projects", "Opening all projects"],
  ]) {
    await press(label);
    assert.match(
      window.prompts.pop()!,
      new RegExp(
        `${action} discards text that you did not save: your cross-paper answer and your reason for a stance correction\\.`,
      ),
    );
    assert.equal(
      window.message(),
      "Nothing was changed. Your text is still in the Analyze tab.",
    );
    assert.equal(answer().value, "Both keep a fixed-size state.");
    assert.equal(reason().value, "The sentence is about another method.");
  }
  assert.equal(window.asked.length, 1);

  // Another paper for the single-paper tools keeps the answer only.
  const chooser = () =>
    window.root.querySelector<HTMLSelectElement>(".pprw-paper-chooser select")!;
  const choose = () => {
    chooser().value = window.papers[1].sourceID;
    chooser().dispatchEvent(new (window.Event as any)("change"));
  };
  choose();
  await window.until("question", () => window.prompts.length > 0);
  assert.match(
    window.prompts.pop()!,
    /Choosing another paper discards text that you did not save: your reason for a stance correction\./,
  );
  assert.equal(chooser().value, window.papers[0].sourceID);
  assert.equal(reason().value, "The sentence is about another method.");
  window.answerPrompts(true);
  choose();
  await window.until("other paper", () => reason()?.value === "");
  assert.equal(answer().value, "Both keep a fixed-size state.");
  // The window asks before a relaunch only for text that is marked.
  assert.equal(answer().dataset.dirty, "true");
  window.prompts.length = 0;

  await press("Rerun Project Synthesis");
  await window.runs(2);
  assert.equal(window.prompts.length, 1);
  assert.equal(answer().value, "");
  // Nothing is typed now, so nothing is asked.
  await press("Open analysis tools");
  assert.equal(window.prompts.length, 1);
});

test("a typed synthesis question stays marked as unsaved when the tools open again", async (t) => {
  const window = await openProject(t, "How do the training costs compare?");
  await window.show();
  await window.openTools();
  assert.equal(window.question().dataset.dirty, undefined);
  window.type(window.question(), "Does either method help on short inputs?");
  const box = window.question();
  window.click("Open analysis tools");
  await window.until("tools again", () => window.question() !== box);
  assert.equal(
    window.question().value,
    "Does either method help on short inputs?",
  );
  assert.equal(window.question().dataset.dirty, "true");
  assert.deepEqual(window.prompts, []);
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
    panel,
    draftField: () => panel().querySelector("textarea")!,
    /** Runs an analysis and waits for the redraw that follows it. */
    analyze: async () => {
      await window.openTools();
      window.type(window.question(), "Which method is faster?");
      const drawn = panel();
      window.click("Project synthesis");
      await window.until("redraw after a run", () => panel() !== drawn);
    },
    build: async () => {
      const drawn = panel();
      window.click("Build / refresh citation health checklist");
      await window.until("new checklist", () => panel() !== drawn);
    },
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

test("a restored part of a draft stays in its field until the checklist is built", async (t) => {
  const window = await openStaleChecklist(t, `${DRAFT} `.repeat(300));
  window.rerun();
  await window.until("message", () => /only the first/.test(window.message()));
  await window.analyze();
  assert.equal(window.draftField().value.length, 16_000);
  await window.build();
  assert.deepEqual(
    (await window.checklists()).map((entry) => entry.slice(0, 3)),
    [
      ["superseded", "paper.md", 16_000],
      ["complete", "paper.md", 16_000],
    ],
  );
});

test("a draft imported from a file stays in its field when the page is drawn again", async (t) => {
  const window = await openStaleChecklist(t, "Another draft.");
  const file = window.panel().querySelector('input[type="file"]')!;
  Object.defineProperty(file, "files", {
    value: [
      {
        name: "chapter.md",
        size: DRAFT.length,
        slice: () => ({ text: async () => DRAFT }),
      },
    ],
  });
  file.dispatchEvent(new (window.Event as any)("change", { bubbles: true }));
  await window.until("import", () => window.draftField().value === DRAFT);
  await window.analyze();
  assert.equal(window.draftField().value, DRAFT);
  assert.equal(window.draftField().dataset.dirty, "true");
  await window.build();
  // The checklist holds the draft now, so it does not count as unsaved.
  assert.equal(window.draftField().value, DRAFT);
  assert.equal(isUnsavedText(window.draftField()), false);
  assert.deepEqual((await window.checklists()).at(-1), [
    "complete",
    "chapter.md",
    DRAFT.length,
    1,
  ]);
});

test("Rerun of a citation stance result does not ask to replace another one", async (t) => {
  const window = await openProject(t, undefined, ["A", "B", "C"]);
  const { papers, projectID } = window;
  const repository = storage.getResearchWorkspaceProjectRepository();
  await facade.extractResearchWorkspaceCitationContexts({ papers, projectID });
  const stance = (count: number, status: "stale" | "complete") =>
    repository.createArtifact(projectID, {
      type: "citation-stance",
      title: "Citation Stance",
      status,
      ...(status === "stale" ? { staleReasons: ["source-changed"] } : {}),
      sourceIDs: papers.slice(0, count).map((entry) => entry.sourceID),
      lineage: {
        inputs: papers.slice(0, count).map((entry) => ({
          sourceID: entry.sourceID,
          contentFingerprint: entry.contentFingerprint.value,
          contextProjectionFingerprint: "context",
        })),
        operation: "citation-stance",
        operationVersion: "1",
        promptVersion: "1",
        parserVersion: "1",
        evidenceVerifierVersion: "1",
        providerMode: "local",
        scopeFingerprint: "scope",
        runID: `run-${count}`,
      },
      payload: {},
      completedAt: "2026-08-30T12:00:00.000Z",
    });
  await stance(3, "stale");
  await window.show();
  await window.decide("C", "exclude");
  await stance(2, "complete");
  const contexts = (await window.artifacts("citation-context")).length;
  window.root
    .querySelector<HTMLElement>('[aria-label="Rerun Citation Stance"]')!
    .click();
  await window.until(
    "contexts",
    async () =>
      (await window.artifacts("citation-context")).length === contexts + 1,
  );
  assert.deepEqual(window.prompts, []);
  assert.deepEqual(
    (await window.artifacts("citation-stance"))
      .map((entry) => entry.status)
      .sort(),
    ["complete", "stale"],
  );
});
