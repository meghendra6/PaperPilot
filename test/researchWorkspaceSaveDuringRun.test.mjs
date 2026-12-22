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
      new Promise((_resolve, reject) => {
        engine = { fail: (message) => reject(new Error(message)) };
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
  const startAnalysis = async () => {
    engine = undefined;
    await press("Open analysis tools");
    await press("Extract claims", analysis());
    await until(() => engine, "the engine did not start");
    return engine;
  };

  await renderResearchWorkspaceProjectSurface(root, {});
  root.querySelector(".pprw-project-card button").click();
  await until(() => status() === "success: Project ready.", "not opened");
  return {
    projectID,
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
  assert.match(view.status(), /^warning: Decision saved\..*will not complete/);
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
