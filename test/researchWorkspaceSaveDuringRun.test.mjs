import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
// The Studio window needs Zotero's dialog toolkit, which only loads in Zotero.
load.cache[load.resolve("../src/modules/studio/window")] = {
  exports: { openStudio: async () => undefined },
};
const workspace = "../src/modules/researchWorkspace";
const facade = load(`${workspace}/facade`);
const storage = load(`${workspace}/storage`);
const paperSource = load(`${workspace}/paperSource`);
const analysisRunner = load(`${workspace}/analysisRunner`);
const { buildContradictionGapDashboard } = load(
  `${workspace}/contradictionGap`,
);
const { projectScopeFingerprint } = load(`${workspace}/operationInputs`);
const { sendComparisonQuestionToProject } = load("../src/modules/readerPane");
const { renderResearchWorkspaceProjectSurface } = load(
  `${workspace}/projectWindowView`,
);

function paper(name) {
  const sourceID = `zotero:1:ITEM${name}:PDF${name}`;
  return {
    sourceID,
    paperKey: sourceID,
    libraryID: 1,
    itemID: name.charCodeAt(0),
    itemKey: `ITEM${name}`,
    attachmentID: name.charCodeAt(0) + 100,
    attachmentKey: `PDF${name}`,
    contentFingerprint: {
      algorithm: "zotero-version-mtime-size-v1",
      value: `7:${name.charCodeAt(0)}:2026-03-02 10:00:00`,
    },
    title: `Paper ${name}`,
    context: `Paper ${name} reports a method and its limits. `.repeat(40),
    extractionQuality: "structured",
  };
}
const papers = [paper("A"), paper("B"), paper("C")];

/** The real storage and repository over a temporary Zotero profile. */
async function startWorkspace(t) {
  const profile = await fs.mkdtemp(join(tmpdir(), "paperpilot-save-"));
  const disk = {
    /** Runs once, just before a matching file is written. */
    beforeWrite: undefined,
  };
  const runtime = {
    addon: { data: {} },
    Zotero: {
      Profile: { dir: profile },
      File: {
        createDirectoryIfMissingAsync: (path) =>
          fs.mkdir(path, { recursive: true }),
        getContentsAsync: (path) => fs.readFile(path, "utf8"),
        putContentsAsync: (path, text) => fs.writeFile(path, text),
      },
      Prefs: { get: () => undefined, set: () => undefined },
      logError: () => undefined,
      debug: () => undefined,
      getActiveZoteroPane: () => ({ getSelectedItems: () => [] }),
    },
    PathUtils: { join, parent: dirname },
    IOUtils: {
      exists: (path) =>
        fs.access(path).then(
          () => true,
          () => false,
        ),
      async writeUTF8(path, text) {
        const hook = disk.beforeWrite;
        if (hook?.path.test(path)) {
          disk.beforeWrite = undefined;
          await hook.action();
        }
        await fs.writeFile(path, text);
      },
      remove: (path) => fs.rm(path, { force: true, recursive: true }),
      getChildren: async (path) =>
        (await fs.readdir(path)).map((name) => join(path, name)),
      stat: async (path) => ({
        type: (await fs.stat(path)).isDirectory() ? "directory" : "regular",
      }),
    },
  };
  const previous = Object.keys(runtime).map((name) => [name, globalThis[name]]);
  Object.assign(globalThis, runtime);
  storage.resetResearchWorkspaceRepositoryForTests();
  t.after(async () => {
    storage.resetResearchWorkspaceRepositoryForTests();
    for (const [name, value] of previous) globalThis[name] = value;
    await fs.rm(profile, { recursive: true, force: true });
  });
  t.mock.method(
    paperSource,
    "assertResearchWorkspacePaperCurrent",
    async () => undefined,
  );
  return { disk, repository: storage.getResearchWorkspaceProjectRepository() };
}

/** The real project window. Only PDF reading and the engine are replaced. */
async function openProject(t) {
  const { repository } = await startWorkspace(t);
  let engine;
  let reading;
  t.mock.method(
    analysisRunner,
    "runResearchWorkspaceAnalysis",
    ({ signal }) =>
      new Promise((resolve, reject) => {
        engine = {
          fail: (message) => reject(new Error(message)),
          answer: (value) => resolve(JSON.stringify(value)),
        };
        signal.addEventListener("abort", () =>
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" })),
        );
      }),
  );
  t.mock.method(
    facade,
    "loadResearchWorkspaceProjectPapers",
    async (_projectID, sourceIDs) => {
      await reading;
      return {
        papers: papers.filter((entry) => sourceIDs.includes(entry.sourceID)),
        skipped: [],
      };
    },
  );
  const created = await facade.createResearchWorkspaceProject({
    name: "Screening project",
    papers,
  });
  const { projectID } = created.project;
  const { window } = new JSDOM("<!doctype html><main></main>", {
    pretendToBeVisual: true,
  });
  t.after(() => window.close());
  window.confirm = () => true;
  const root = window.document.querySelector("main");
  const until = async (check, what) => {
    for (let round = 0; round < 500; round += 1) {
      const result = check();
      if (result) return result;
      await delay(5);
    }
    assert.fail(`${what}. Window: ${status()} Analysis: ${analysisStatus()}`);
  };
  const statusLine = () => root.querySelector("[data-project-message]");
  const status = () =>
    `${statusLine()?.dataset.kind}: ${statusLine()?.textContent}`;
  const press = async (label, scope = root) => {
    const button = [...scope.querySelectorAll("button")].find(
      (entry) => entry.textContent.trim() === label,
    );
    assert.ok(button && !button.disabled, `no usable button “${label}”`);
    button.click();
    await until(() => !root.hasAttribute("aria-busy"), `${label} is busy`);
  };
  const field = (label) =>
    root.querySelector(`[aria-label="${label}"]`) ??
    assert.fail(`no field “${label}”`);
  /** Like a reader: the value, then the events of the browser. */
  const enter = (label, value) => {
    const node = field(label);
    node.value = value;
    node.dispatchEvent(new window.Event("input", { bubbles: true }));
    node.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  const record = (name) =>
    press(
      "Record decision",
      [...root.querySelectorAll(".pprw-screening-row")].find((row) =>
        row.textContent.includes(`Paper ${name}`),
      ),
    );
  const project = () => repository.getProject(projectID);
  const events = async (name) =>
    (await project()).members.find(
      (member) => member.sourceID === paper(name).sourceID,
    ).screeningEvents ?? [];
  const analysis = () => root.querySelector(".pprw-project-operations");
  const analysisStatus = () =>
    analysis()?.querySelector(".pprw-status")?.textContent;
  const startAnalysis = async (tool = "Extract claims") => {
    engine = undefined;
    await press("Open analysis tools");
    await press(tool, analysis());
    await until(() => engine, "the engine did not start");
    return engine;
  };

  const reopen = async () => {
    await renderResearchWorkspaceProjectSurface(root, {});
    root.querySelector(".pprw-project-card button").click();
    await until(() => status() === "success: Project ready.", "not opened");
  };
  await reopen();
  return {
    projectID,
    repository,
    reopen,
    project,
    root,
    until,
    status,
    press,
    field,
    enter,
    record,
    events,
    analysis,
    analysisStatus,
    startAnalysis,
    /** Waits until the run ended and the page was drawn again. */
    async runEnded() {
      const before = statusLine();
      await until(() => !before.isConnected, "the page was not refreshed");
    },
    /** Opening the tools waits for the PDFs until the result is called. */
    pausePDFReading() {
      let resume;
      reading = new Promise((resolve) => (resume = resolve));
      return resume;
    },
  };
}

test("screening decisions and the protocol can be saved while an analysis runs", async (t) => {
  const view = await openProject(t);
  await view.startAnalysis();

  view.enter("Screening decision for Paper B", "exclude");
  view.enter("Screening reason for Paper B", "Wrong population");
  await view.record("B");
  assert.match(view.status(), /^warning: Decision saved\..*may not complete/);
  assert.equal((await view.events("B"))[0].reason.text, "Wrong population");

  // A question from chat changes the project without redrawing this window.
  await facade.addResearchWorkspaceComparisonQuestion({
    projectID: view.projectID,
    question: "Which sample was used?",
    provenance: { sessionID: "session", messageID: "message" },
  });
  view.enter("Inclusion criteria, one per line", "Adults");
  await view.press("Save screening protocol");
  assert.match(view.status(), /^warning: Screening protocol saved\..*will not/);

  await facade.addResearchWorkspaceComparisonQuestion({
    projectID: view.projectID,
    question: "Which measure was used?",
    provenance: { sessionID: "session", messageID: "message-2" },
  });
  await view.record("C");
  assert.equal(view.status(), "success: Project ready.");
  assert.equal((await view.events("C")).length, 1);

  const { project } = await view.project();
  assert.deepEqual(
    project.scope.inclusionCriteria.map((entry) => entry.text),
    ["Adults"],
  );
  assert.equal(project.comparisonQuestions.length, 2);
});

test("renaming a project keeps a research question that chat set after the page was drawn", async (t) => {
  const view = await openProject(t);
  await facade.addResearchWorkspaceComparisonQuestion({
    projectID: view.projectID,
    question: "Which sample was used?",
    provenance: { sessionID: "session", messageID: "message" },
  });
  view.enter("Project name", "Renamed");
  await view.press("Save project");
  const { project } = await view.project();
  assert.equal(project.name, "Renamed");
  assert.equal(project.researchQuestion, "Which sample was used?");
});

test("the page is refreshed after a cancelled and after a failed analysis", async (t) => {
  const view = await openProject(t);
  for (const [index, end] of [
    () => view.press("Cancel", view.analysis()),
    (engine) => engine.fail("Codex is not signed in"),
  ].entries()) {
    const engine = await view.startAnalysis();
    const question = `Question ${index} asked in chat during the run`;
    await facade.addResearchWorkspaceComparisonQuestion({
      projectID: view.projectID,
      question,
      provenance: { sessionID: "session", messageID: `message-${index}` },
    });
    await end(engine);
    await view.until(
      () => view.root.textContent.includes(`${question} · conversation`),
      "the page still shows the state from before the run",
    );
    assert.equal(
      view.analysisStatus(),
      index ? "Codex is not signed in" : "Extracting claims cancelled.",
    );
    await view.record("B");
    assert.equal(view.status(), "success: Project ready.");
    assert.equal((await view.events("B")).length, index + 1);
  }
});

test("the tools still open when they were chosen while the page refreshes after a run", async (t) => {
  const view = await openProject(t);
  const engine = await view.startAnalysis();
  const analysis = view.analysis();
  const finishReading = view.pausePDFReading();
  const message = view.root.querySelector("[data-project-message]");
  const { MutationObserver } = view.root.ownerDocument.defaultView;
  const chosen = new Promise((resolve) => {
    new MutationObserver((_changes, observer) => {
      if (analysis.classList.contains("is-busy")) return;
      observer.disconnect();
      resolve(view.press("Open analysis tools"));
    }).observe(analysis, { attributeFilter: ["class"] });
  });
  engine.fail("Codex is not signed in");
  await view.until(() => !message.isConnected, "the page was not refreshed");
  finishReading();
  await chosen;
  assert.equal(view.status(), "success: 3 papers ready. Pick a tool below.");
});

test("a decision, protocol or note changed elsewhere is a conflict that keeps the reader's input", async (t) => {
  const view = await openProject(t);
  const { projectID } = view;
  const { candidateID } = await facade.addResearchWorkspaceCandidate({
    projectID,
    metadata: { title: "Candidate" },
    provenance: { kind: "manual" },
  });
  await facade.recordResearchWorkspaceScreeningDecision({
    shown: await view.project(),
    sourceID: paper("B").sourceID,
    stage: "abstract",
    decision: "include",
    submissionID: "other-window",
  });
  view.enter("Screening decision for Paper B", "exclude");
  view.enter("Screening reason for Paper B", "Wrong population");
  await view.record("B");
  assert.match(view.status(), /^error: .*changed elsewhere.*not recorded/);
  assert.equal((await view.events("B")).length, 1);
  assert.equal(view.field("Screening decision for Paper B").value, "exclude");
  assert.equal(
    view.field("Screening reason for Paper B").value,
    "Wrong population",
  );
  await view.record("B");
  assert.deepEqual(
    (await view.events("B")).map((event) => event.decision),
    ["include", "exclude"],
  );

  await facade.updateResearchWorkspaceScreeningProtocol({
    shown: await view.project(),
    inclusionCriteria: ["Adults"],
    exclusionCriteria: ["Case reports"],
  });
  const inclusion = "Inclusion criteria, one per line";
  view.enter(inclusion, "Children");
  await view.press("Save screening protocol");
  assert.match(view.status(), /^error: .*changed elsewhere.*Save it again/);
  assert.equal(view.field(inclusion).value, "Children");
  assert.ok(view.field(inclusion).closest("details").open);
  assert.equal(
    view.field("Exclusion criteria, one per line").value,
    "Case reports",
  );
  await view.press("Save screening protocol");
  const { scope } = (await view.project()).project;
  assert.deepEqual(
    [scope.inclusionCriteria, scope.exclusionCriteria].map((list) =>
      list.filter((entry) => entry.enabled).map((entry) => entry.text),
    ),
    [["Children"], ["Case reports"]],
  );

  const { candidatesRevision } =
    await facade.loadResearchWorkspaceProject(projectID);
  await facade.updateResearchWorkspaceCandidateNote({
    projectID,
    candidateID,
    shown: { revision: candidatesRevision, note: "" },
    userNote: "Skip",
  });
  const note = "Review note for Candidate";
  view.enter(note, "Read the methods first");
  await view.press("Save note");
  assert.match(view.status(), /^error: .*changed elsewhere.*Save it again/);
  assert.equal(view.field(note).value, "Read the methods first");
  await view.press("Save note");
  assert.equal(
    (await facade.loadResearchWorkspaceProject(projectID)).candidates[0]
      .userNote,
    "Read the methods first",
  );
});

test("template settings and candidate notes conflict only when they changed themselves", async (t) => {
  await startWorkspace(t);
  const { project } = await facade.createResearchWorkspaceProjectFromTemplate(
    facade.previewResearchWorkspaceProjectTemplate(
      facade.listResearchWorkspaceProjectTemplateOptions()[0].templateID,
    ),
  );
  const { projectID } = project;
  const shown = await facade.loadResearchWorkspaceProject(projectID);
  const saveSettings = (value) =>
    facade.updateResearchWorkspaceProjectTemplateSettings({
      shown,
      assumptions: shown.project.templateAssumptions.map((entry) => ({
        ...entry,
        value,
      })),
      capabilityPresetIDs: shown.project.capabilityPresetIDs,
    });
  await facade.addResearchWorkspaceComparisonQuestion({
    projectID,
    question: "Which sample was used?",
    provenance: { sessionID: "session", messageID: "message" },
  });
  const saved = await saveSettings("First window");
  assert.equal(saved.project.templateAssumptions[0].value, "First window");
  await assert.rejects(saveSettings("Second window"), {
    name: "ResearchWorkspaceEditConflictError",
    message: /changed elsewhere/,
  });

  const add = (title) =>
    facade.addResearchWorkspaceCandidate({
      projectID,
      metadata: { title },
      provenance: { kind: "manual" },
    });
  const candidate = await add("First candidate");
  const { candidatesRevision } =
    await facade.loadResearchWorkspaceProject(projectID);
  await add("Second candidate");
  const saveNote = (userNote) =>
    facade.updateResearchWorkspaceCandidateNote({
      projectID,
      candidateID: candidate.candidateID,
      shown: { revision: candidatesRevision, note: "" },
      userNote,
    });
  const inbox = await saveNote("Read the methods first");
  assert.equal(inbox.candidates[0].userNote, "Read the methods first");
  await assert.rejects(saveNote("Skip"), {
    name: "ResearchWorkspaceEditConflictError",
  });
});

test("a run and a save that write the project at the same time both succeed", async (t) => {
  const { disk, repository } = await startWorkspace(t);
  const { project } = await facade.createResearchWorkspaceProject({
    name: "Project",
    papers,
  });
  const { projectID } = project;
  const createRun = (runID) =>
    repository.createRun(projectID, {
      runID,
      owner: { kind: "project", projectID },
      projectID,
      operation: "claims",
      operationVersion: "1",
      sourceSnapshot: [],
      status: "running",
      progress: { phase: "running", completed: 0, total: 1 },
    });
  disk.beforeWrite = {
    path: /run-first/,
    action: () =>
      facade.updateResearchWorkspaceProject(projectID, { name: "New name" }),
  };
  await createRun("run-first");
  disk.beforeWrite = {
    path: /members\.json$/,
    action: () => createRun("run-second"),
  };
  await facade.updateResearchWorkspaceReadingState({
    projectID,
    sourceID: paper("A").sourceID,
    readingProgress: "read",
  });
  const saved = await repository.getProject(projectID);
  assert.equal(saved.project.name, "New name");
  assert.deepEqual(saved.project.runIDs, ["run-first", "run-second"]);
  assert.equal(saved.members[0].readingProgress, "read");
});

for (const end of ["cancelled", "failed", "finished"])
  test(`a refused save stays in the status line after a run is ${end}`, async (t) => {
    const view = await openProject(t);
    const engine = await view.startAnalysis("Relationship Graph");
    view.enter("Screening decision for Paper B", "exclude");
    await view.record("B");
    const refusal = "error: An exclusion decision requires a reason.";
    assert.equal(view.status(), refusal);
    const ended = view.runEnded();
    if (end === "cancelled") await view.press("Cancel", view.analysis());
    else if (end === "failed") engine.fail("Codex is not signed in");
    else engine.answer(graphOf("A", "B", "C"));
    await ended;
    assert.equal(view.status(), refusal);
    const line = view.root.querySelector("[data-project-message]");
    assert.equal(line.getAttribute("role"), "alert");
    assert.equal(view.field("Screening decision for Paper B").value, "exclude");
    assert.equal((await view.events("B")).length, 0);
    // The next save replaces it.
    view.enter("Screening reason for Paper B", "Wrong population");
    await view.record("B");
    assert.equal(view.status(), "success: Project ready.");
  });

test("a warning about the running analysis goes away with that run", async (t) => {
  const view = await openProject(t);
  const engine = await view.startAnalysis();
  view.enter("Inclusion criteria, one per line", "Adults");
  await view.press("Save screening protocol");
  assert.match(view.status(), /^warning: Screening protocol saved\./);
  // A refused action was refused only because of the run.
  await view.press("Open analysis tools");
  assert.match(view.status(), /^error: Finish or cancel the active project/);
  const ended = view.runEnded();
  engine.fail("Codex is not signed in");
  await ended;
  assert.equal(view.status(), "success: Project ready.");
});

function graphOf(...names) {
  return {
    nodes: names.map((name) => ({
      id: name.toLowerCase(),
      kind: "paper",
      label: name,
      paperKey: paper(name).sourceID,
    })),
    edges: [],
  };
}

/** Saves a Contradictions & Gaps report with one comparison to review. */
async function saveReport(view, names) {
  const details = await facade.loadResearchWorkspaceProject(view.projectID);
  const sourceIDs = names.map((name) => paper(name).sourceID);
  const generatedAt = "2026-08-30T12:00:00.000Z";
  const report = buildContradictionGapDashboard({ details, generatedAt });
  await view.repository.createArtifact(view.projectID, {
    type: "contradiction-gap-dashboard",
    title: "Contradictions & Gaps",
    status: "complete",
    sourceIDs,
    lineage: {
      inputs: names.map((name) => ({
        sourceID: paper(name).sourceID,
        contentFingerprint: paper(name).contentFingerprint.value,
        contextProjectionFingerprint: "projection",
      })),
      operation: "contradiction-gap-dashboard",
      operationVersion: "1",
      promptVersion: "1",
      parserVersion: "1",
      evidenceVerifierVersion: "1",
      providerMode: "local",
      scopeFingerprint: projectScopeFingerprint(details, sourceIDs),
      runID: "run-report",
    },
    payload: {
      ...report,
      relationships: [
        {
          relationshipID: "relationship-1",
          topic: "Accuracy",
          classification: "uncertain",
          sides: [],
          comparability: { status: "unknown", differences: [] },
          limitations: [],
          origin: "deterministic",
          reviewState: "unreviewed",
        },
      ],
    },
    completedAt: generatedAt,
  });
}

test("saves that change what a report covers say that the run may not complete", async (t) => {
  const actions = {
    // Paper C is not part of the run.
    async "include another paper"(view) {
      view.enter("Screening decision for Paper C", "include");
      await view.record("C");
      return /^warning: Decision saved\. .* may not complete\. If it stops, run it again\.$/;
    },
    async "confirm a comparison"(view) {
      await view.press("Confirm rule result");
      return /^warning: Review saved\. .* may not complete\. If it stops, run it again\.$/;
    },
    async "link a PDF"(view) {
      const attachment = { id: 4, key: "PDFD", isAttachment: () => true };
      globalThis.Zotero.Items = { getAsync: async () => attachment };
      globalThis.Zotero.getActiveZoteroPane = () => ({
        getSelectedItems: () => [attachment],
      });
      await view.press("Link selected PDF");
      return /^warning: PDF linked\. .* may not complete\. If it stops, run it again\.$/;
    },
  };
  t.mock.method(paperSource, "loadResearchWorkspacePaper", async () =>
    paper("D"),
  );
  for (const [name, act] of Object.entries(actions))
    await t.test(name, async (t) => {
      const view = await openProject(t);
      await facade.addResearchWorkspaceCandidate({
        projectID: view.projectID,
        metadata: { title: "Candidate" },
        provenance: { kind: "manual" },
      });
      view.enter("Screening decision for Paper C", "exclude");
      view.enter("Screening reason for Paper C", "Not yet");
      await view.record("C");
      await saveReport(view, ["A", "B"]);
      await view.reopen();
      const engine = await view.startAnalysis("Relationship Graph");
      const warning = await act(view);
      assert.match(view.status(), warning);
      const ended = view.runEnded();
      engine.answer(graphOf("A", "B"));
      await ended;
      assert.equal(
        view.analysisStatus(),
        "An upstream artifact changed during analysis.",
      );
    });
});

test("linking a PDF that the project already has does not warn", async (t) => {
  const view = await openProject(t);
  await facade.addResearchWorkspaceCandidate({
    projectID: view.projectID,
    metadata: { title: "Candidate" },
    provenance: { kind: "manual" },
  });
  await view.reopen();
  t.mock.method(paperSource, "loadResearchWorkspacePaper", async () =>
    paper("A"),
  );
  const attachment = { id: 1, key: "PDFA", isAttachment: () => true };
  globalThis.Zotero.Items = { getAsync: async () => attachment };
  globalThis.Zotero.getActiveZoteroPane = () => ({
    libraryView: {},
    getSelectedItems: (_asIDs, options) =>
      options?.libraryTabOnly ? [attachment] : [{ isAttachment: () => false }],
  });
  const engine = await view.startAnalysis("Relationship Graph");
  await view.press("Link selected PDF");
  assert.equal(view.status(), "success: Project ready.");
  const ended = view.runEnded();
  engine.answer(graphOf("A", "B", "C"));
  await ended;
  assert.match(view.analysisStatus(), /Relationship Graph.* completed\.$/);
});

test("a comparison question from chat says when it ends a running analysis", async (t) => {
  const view = await openProject(t);
  const ask = (messageID) =>
    sendComparisonQuestionToProject({
      projectID: view.projectID,
      question: "Which sample was used?",
      provenance: { sessionID: "session", messageID },
    });
  assert.equal(await ask("message-1"), "Question added to the project.");
  const engine = await view.startAnalysis("Relationship Graph");
  assert.match(
    await ask("message-2"),
    /^Question added to the project\. .* will not complete\. Run it again\.$/,
  );
  const ended = view.runEnded();
  engine.answer(graphOf("A", "B", "C"));
  await ended;
  assert.match(view.analysisStatus(), /question.* changed during analysis\.$/);
  assert.equal(await ask("message-3"), "Question added to the project.");
});

test("the refresh after a run keeps the text cursor and the open sections", async (t) => {
  const view = await openProject(t);
  await view.record("B");
  await view.record("C");
  await saveReport(view, ["A", "B", "C"]);
  await view.reopen();
  const engine = await view.startAnalysis();
  const sections = () => [
    ...view.root.querySelectorAll(".pprw-project-tabpanel details"),
  ];
  const openSections = () =>
    sections()
      .filter((node) => node.open && !view.analysis().contains(node))
      .map((node) => node.closest("article")?.textContent ?? node.className);
  assert.deepEqual(openSections(), []);
  const report = sections().find((node) => node.matches(".pprw-artifact-card"));
  report.open = true;
  view.root.querySelector(".pprw-screening-protocol").open = true;
  // The second of two sections that have the same label.
  [...view.root.querySelectorAll(".pprw-screening-history")].at(-1).open = true;
  const opened = openSections();
  assert.equal(opened.length, 3);
  view.enter("Screening reason for Paper C", "Wrong population");
  view.field("Screening reason for Paper C").focus();
  view.field("Screening reason for Paper C").setSelectionRange(5, 7);
  // A result with the same title is saved before the page is drawn again.
  await saveReport(view, ["A", "B"]);
  const ended = view.runEnded();
  engine.fail("Codex is not signed in");
  await ended;
  assert.deepEqual(openSections(), opened);
  assert.ok(
    view.root.querySelector(
      `[data-restore-scope="${report.dataset.restoreScope}"]`,
    ).open,
  );
  const { activeElement } = view.root.ownerDocument;
  assert.equal(activeElement, view.field("Screening reason for Paper C"));
  assert.deepEqual(
    [activeElement.selectionStart, activeElement.selectionEnd],
    [5, 7],
  );
});
