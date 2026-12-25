/**
 * Opens the real Research Workspace window code in jsdom, with real project
 * storage in a temporary folder. The dialog class, PDF reads, and the model
 * are replaced.
 */
import { existsSync, lstatSync, statSync } from "node:fs";
import * as fs from "node:fs/promises";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
const SOURCE = "../../src/modules/researchWorkspace";

class DialogHelper {
  addCell(_row, _column, cell) {
    this.cell = cell;
    return this;
  }
  setDialogData(data) {
    this.data = data;
    return this;
  }
  open() {
    const { window } = new JSDOM(
      `<!doctype html><html><head></head><body><div id="${this.cell.id}"></div></body></html>`,
      { pretendToBeVisual: true },
    );
    this.window = window;
    window.prompts = [];
    window.answer = true;
    window.confirm = (text) => {
      window.prompts.push(text);
      return window.answer;
    };
    window.focus = () => undefined;
    setTimeout(() => this.data.loadCallback(), 0);
    return this;
  }
}

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === "zotero-plugin-toolkit"
    ? { DialogHelper }
    : originalLoad.call(this, request, ...rest);
};
// Deleting a project closes its Studio window. No Studio is open here.
load.cache[load.resolve("../../src/modules/studio/window")] = {
  exports: {
    openStudio: async () => undefined,
    quiesceStudioProject: async () => undefined,
    releaseStudioProjectDeletion: () => undefined,
  },
};

export const facade = load(`${SOURCE}/facade`);
const storage = load(`${SOURCE}/storage`);
const paperSource = load(`${SOURCE}/paperSource`);
const analysisRunner = load(`${SOURCE}/analysisRunner`);
export const selectionSnapshot = load(`${SOURCE}/selectionSnapshot`);
const { buildContradictionGapDashboard } = load(`${SOURCE}/contradictionGap`);
const { projectScopeFingerprint } = load(`${SOURCE}/operationInputs`);
const windowModule = load(`${SOURCE}/window`);
const { stopQuitGuard } = load("../../src/modules/ui/quitGuard");

export function paper(name) {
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
    context: [
      "Introduction",
      "Recent work shows large improvements on long inputs [1]. However, other results disagree with this finding [2].",
      "References",
      "[1] Smith, J. (2020). Efficient Attention at Scale. NeurIPS.",
      "[2] Doe, A. (2021). State Space Models Revisited. ICML.",
    ].join("\n\n"),
    extractionQuality: "structured",
  };
}

const papers = ["A", "B", "C"].map(paper);
let snapshots = 0;

function snapshotOf(names) {
  snapshots += 1;
  return Object.freeze({
    id: `snapshot-${snapshots}`,
    origin: "api",
    capturedAt: new Date().toISOString(),
    mode: names.length === 1 ? "single" : names.length > 1 ? "multi" : "home",
    selectedCount: names.length,
    candidates: names.map((name, selectedIndex) => {
      const { title, sourceID, itemID, itemKey, attachmentID, attachmentKey } =
        paper(name);
      return {
        selectedIndex,
        selectedItemID: itemID,
        libraryID: 1,
        title,
        sourceID,
        itemID,
        itemKey,
        attachmentID,
        attachmentKey,
      };
    }),
    skipped: [],
  });
}

function installRuntime(t, profile) {
  const observers = new Map();
  const runtime = {
    addon: { data: {} },
    Zotero: {
      Profile: { dir: profile },
      File: {
        pathToFile: (path) => ({
          path,
          exists: () => existsSync(path),
          isSymlink: () => {
            // nsIFile throws this name for a missing path.
            if (!existsSync(path))
              throw Object.assign(new Error(path), {
                name: "NS_ERROR_FILE_NOT_FOUND",
              });
            return lstatSync(path).isSymbolicLink();
          },
          isDirectory: () => statSync(path).isDirectory(),
          normalize: () => undefined,
        }),
        createDirectoryIfMissingAsync: (path) =>
          fs.mkdir(path, { recursive: true }),
        getContentsAsync: (path) => fs.readFile(path, "utf8"),
        putContentsAsync: (path, text) => fs.writeFile(path, text),
      },
      Prefs: { get: () => undefined, set: () => undefined },
      Items: { getAll: async () => [] },
      logError: () => undefined,
      debug: () => undefined,
      getActiveZoteroPane: () => ({ getSelectedItems: () => [] }),
    },
    ztoolkit: { log: () => undefined },
    Components: { interfaces: { nsISupportsPRBool: {} } },
    Services: {
      obs: {
        addObserver: (observer, topic) => observers.set(topic, observer),
        removeObserver: (_observer, topic) => observers.delete(topic),
      },
    },
    PathUtils: { join, parent: dirname },
    IOUtils: {
      exists: (path) =>
        fs.access(path).then(
          () => true,
          () => false,
        ),
      async writeUTF8(path, text, { tmpPath } = {}) {
        // A concurrent home refresh must see the old or the new catalog.
        await fs.writeFile(tmpPath ?? path, text);
        if (tmpPath) await fs.rename(tmpPath, path);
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
    // A window in jsdom sends no "unload" event when it closes.
    stopQuitGuard();
    storage.resetResearchWorkspaceRepositoryForTests();
    for (const [name, value] of previous) globalThis[name] = value;
    await fs.rm(profile, { recursive: true, force: true });
  });
  return observers;
}

/** Saves a dashboard with one comparison for each topic. */
export async function saveComparisons(view, topics) {
  const details = await facade.loadResearchWorkspaceProject(view.projectID);
  const generatedAt = new Date().toISOString();
  const sources = papers.slice(0, 2);
  const sourceIDs = sources.map((source) => source.sourceID);
  const report = buildContradictionGapDashboard({ details, generatedAt });
  await view.repository.createArtifact(view.projectID, {
    type: "contradiction-gap-dashboard",
    title: "Contradictions & Gaps",
    status: "complete",
    sourceIDs,
    lineage: {
      inputs: sources.map((source) => ({
        sourceID: source.sourceID,
        contentFingerprint: source.contentFingerprint.value,
        contextProjectionFingerprint: "projection",
      })),
      operation: "contradiction-gap-dashboard",
      operationVersion: "1",
      promptVersion: "1",
      parserVersion: "1",
      evidenceVerifierVersion: "1",
      providerMode: "local",
      scopeFingerprint: projectScopeFingerprint(details, sourceIDs),
      runID: `run-${topics.join("-")}`,
    },
    payload: {
      ...report,
      relationships: topics.map((topic) => ({
        relationshipID: `relationship-${topic}`,
        topic,
        classification: "uncertain",
        sides: [],
        comparability: { status: "unknown", differences: [] },
        limitations: [],
        origin: "deterministic",
        reviewState: "unreviewed",
      })),
    },
    completedAt: generatedAt,
  });
}

/** Opens the window on the project "Alpha", which holds papers A, B and C. */
export async function openWindow(t, { template, question } = {}) {
  const profile = await fs.mkdtemp(join(tmpdir(), "paperpilot-window-"));
  const observers = installRuntime(t, profile);
  t.mock.method(
    paperSource,
    "assertResearchWorkspacePaperCurrent",
    async () => undefined,
  );
  // A model run waits until the test ends it or the page cancels it.
  const engine = {};
  t.mock.method(
    analysisRunner,
    "runResearchWorkspaceAnalysis",
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        engine.signal = signal;
        engine.fail = (message) => reject(new Error(message));
        signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" })),
        );
      }),
  );
  t.mock.method(
    facade,
    "loadResearchWorkspaceProjectPapers",
    async (_projectID, sourceIDs) => ({
      papers: papers.filter((source) => sourceIDs.includes(source.sourceID)),
      skipped: [],
    }),
  );
  t.mock.method(facade, "loadResearchWorkspaceState", async () => ({
    preferences: { maxPaperCharacters: 100_000 },
  }));
  let selected = [];
  t.mock.method(
    selectionSnapshot,
    "captureResearchWorkspaceSelection",
    async () => snapshotOf(selected),
  );
  t.mock.method(
    selectionSnapshot,
    "loadResearchWorkspaceSnapshotPapers",
    async (snapshot) => ({
      papers: snapshot.candidates.map((entry) => paper(entry.title.slice(-1))),
      skipped: [],
    }),
  );

  const { project } = template
    ? await facade.createResearchWorkspaceProjectFromTemplate(
        {
          ...facade.previewResearchWorkspaceProjectTemplate(template),
          projectName: "Alpha",
        },
        papers,
      )
    : await facade.createResearchWorkspaceProject({
        name: "Alpha",
        papers,
        ...(question ? { researchQuestion: question } : {}),
      });
  await windowModule.openResearchWorkspace({});
  const win = globalThis.addon.data.dialog.window;
  t.after(() => win.close());
  const { document } = win;
  const root = () =>
    document.getElementById("paperpilot-research-workspace-window-body");
  const message = () =>
    root().querySelector("[data-project-message]")?.textContent ?? "";
  const until = async (label, check) => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      if (await check()) return;
      await delay(5);
    }
    throw new Error(`Timed out: ${label}. Status line: ${message()}`);
  };
  const idle = () =>
    until(
      "idle",
      () =>
        root() &&
        !document.querySelector("[aria-busy]") &&
        !root().querySelector(".pprw-window-loading"),
    );
  const labelOf = (node) => node.getAttribute("aria-label") || node.placeholder;
  const find = (label, scope = root()) =>
    [...scope.querySelectorAll("input, textarea, select")].find(
      (node) => labelOf(node) === label,
    );
  const press = async (label, scope = document) => {
    const target = [...scope.querySelectorAll("button")].find(
      (node) =>
        node.getAttribute("aria-label") === label ||
        node.textContent.trim() === label,
    );
    if (!target || target.disabled)
      throw new Error(`Button “${label}” is missing or disabled.`);
    target.click();
    await delay(0);
    await idle();
  };
  const view = {
    projectID: project.projectID,
    repository: storage.getResearchWorkspaceProjectRepository(),
    win,
    document,
    engine,
    prompts: win.prompts,
    root,
    message,
    until,
    idle,
    press,
    find,
    onProject: () => Boolean(root().querySelector(".pprw-project-tabs")),
    /** The questions so far, which are then forgotten. */
    takePrompts: () => win.prompts.splice(0),
    /** Types without a "change" event, as before the field loses focus. */
    type(field, value) {
      const node = typeof field === "string" ? find(field) : field;
      node.value = value;
      node.dispatchEvent(new win.Event("input", { bubbles: true }));
      return node;
    },
    change(node, value) {
      node.value = value;
      node.dispatchEvent(new win.Event("change", { bubbles: true }));
    },
    select: (names) => (selected = names),
    async openProject() {
      await press("Open Alpha");
      await until("project", view.onProject);
    },
    async openTools() {
      await press("Open analysis tools");
      await until("tools", () => root().querySelector(".pprw-tool-grid"));
    },
    async startRun() {
      const operations = root().querySelector(".pprw-project-operations");
      [...operations.querySelectorAll("button")]
        .find((node) => node.textContent.trim() === "Extract claims")
        .click();
      await until("model run", () => engine.signal);
    },
    /** Sends the event of the window's close button. True when it is kept. */
    closeButton() {
      const event = new win.Event("close", { cancelable: true });
      win.dispatchEvent(event);
      return event.defaultPrevented;
    },
    /** Asks Zotero to quit. True when the quit is stopped. */
    quit() {
      const cancel = { data: false, QueryInterface: () => cancel };
      observers.get("quit-application-requested")?.observe(cancel);
      return cancel.data;
    },
    guardsQuit: () => observers.has("quit-application-requested"),
  };
  await until("home", () => root()?.querySelector(".pprw-project-panel"));
  await idle();
  return view;
}
