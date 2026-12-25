import * as assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  facade,
  openWindow,
  paper,
  saveComparisons,
  selectionSnapshot,
} from "./helpers/researchWorkspaceWindow.mjs";

const DRAFT =
  "Optional imported or pasted draft text. Only a bounded fingerprint and bounded excerpt are saved.";
const DRAFT_NAME = "Imported draft name (optional)";
const ANSWER = "Cross-paper answer";
const SYNTHESIS = "Ask a question to answer across the papers";
const SEARCH = "Search concepts, symbols, sections, or exact identifiers";
const COMPARISON = "Reason required for reclassify or dismiss";
const CANDIDATE = [
  "Candidate title",
  "DOI (optional)",
  "Discovery URL (optional)",
  "Why is this paper useful? (optional)",
];

/** Panel text, with the name that a question gives it. */
const PANEL_TEXT = {
  "Candidate title": ["Mamba", "the new candidate"],
  [DRAFT]: ["A pasted paragraph.", "the draft text"],
  "Inclusion criteria, one per line": ["Adults", "the inclusion criteria"],
  "Screening reason for Paper B": ["Wrong population", "a screening reason"],
  "Research question": ["Which is faster?", "the research question"],
};

function typePanelText(view) {
  for (const [label, [text]] of Object.entries(PANEL_TEXT))
    view.type(label, text);
}

function assertPanelText(view) {
  for (const [label, [text]] of Object.entries(PANEL_TEXT))
    assert.equal(view.find(label)?.value, text, label);
}

function assertNamesPanelText(question) {
  for (const [, name] of Object.values(PANEL_TEXT))
    assert.ok(question.includes(name), `${name} in: ${question}`);
}

/** Leaving asks nothing, so no saved text counts as unsaved. */
async function assertLeavesWithoutQuestion(view) {
  view.takePrompts();
  assert.equal(view.closeButton(), false);
  await view.press("All projects");
  assert.deepEqual(view.takePrompts(), []);
  assert.equal(view.onProject(), false);
}

test("leaving a project names the unsaved text and keeps it on request", async (t) => {
  const view = await openWindow(t, { question: "Project question?" });
  await view.openProject();
  typePanelText(view);

  view.win.answer = false;
  for (const label of ["All projects", "Archive", "Delete project Alpha"]) {
    await view.press(label);
    const prompts = view.takePrompts();
    assert.equal(prompts.length, 1, label);
    assertNamesPanelText(prompts[0]);
    assert.ok(view.onProject(), label);
    assertPanelText(view);
  }
  await view.press("All projects");
  assert.equal(
    view.message(),
    "Nothing was changed. Your text is still in the Papers, Checks, and Settings tabs.",
  );

  view.takePrompts();
  view.win.answer = true;
  await view.press("All projects");
  assert.equal(view.takePrompts().length, 1);
  assert.equal(view.onProject(), false);
});

test("closing the window and quitting Zotero ask about unsaved text", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  assert.equal(view.closeButton(), false);
  assert.equal(view.quit(), false);
  assert.deepEqual(view.takePrompts(), []);

  typePanelText(view);
  view.win.answer = false;
  assert.equal(view.closeButton(), true);
  assert.equal(view.quit(), true);
  const [closing, quitting] = view.takePrompts();
  assert.match(closing, /Closing the Research Workspace discards text/);
  assertNamesPanelText(closing);
  assert.match(quitting, /Quitting Zotero discards text/);
  assertNamesPanelText(quitting);
  assertPanelText(view);

  view.win.answer = true;
  assert.equal(view.closeButton(), false);
  assert.equal(view.quit(), false);
});

test("the quit question ends with the window, and closing stops the run", async (t) => {
  const view = await openWindow(t);
  assert.ok(view.guardsQuit());
  await view.openProject();
  await view.openTools();
  await view.startRun();
  // The close button sends no "beforeunload" event before "unload".
  view.win.dispatchEvent(new view.win.Event("unload"));
  assert.equal(view.engine.signal.aborted, true);
  assert.equal(view.guardsQuit(), false);
});

test("one question covers a running analysis and unsaved text", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  await view.openTools();
  await view.startRun();
  view.type("Research question", "Which is faster?");

  view.win.answer = false;
  assert.equal(view.closeButton(), true);
  await view.press("All projects");
  await view.press("Archive");
  await view.press("Delete project Alpha");
  const prompts = view.takePrompts();
  assert.equal(prompts.length, 4);
  for (const prompt of prompts) {
    assert.match(prompt, /cancels the analysis that is running/);
    assert.match(prompt, /the research question/);
  }
  assert.equal(view.engine.signal.aborted, false);

  view.win.answer = true;
  await view.press("All projects");
  assert.equal(view.takePrompts().length, 1);
  assert.equal(view.engine.signal.aborted, true);
  assert.equal(view.onProject(), false);
});

test("a failed archive keeps the analysis area and its answer guarded", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  await view.openTools();
  view.type(ANSWER, "Both keep a fixed-size state.");
  t.mock.method(
    view.repository.constructor.prototype,
    "updateProject",
    async () => {
      throw new Error("The disk is full.");
    },
  );
  await view.press("Archive");
  assert.equal(view.message(), "The disk is full.");
  assert.equal(view.find(ANSWER).value, "Both keep a fixed-size state.");
  view.takePrompts();
  view.win.answer = false;
  await view.press("All projects");
  assert.match(view.takePrompts()[0], /your cross-paper answer/);
});

test("the new-selection button asks before it drops text", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  typePanelText(view);
  view.select(["D"]);
  await view.press("Use Zotero selection");
  assert.deepEqual(view.takePrompts(), []);

  view.win.answer = false;
  await view.press("Use this paper");
  assertNamesPanelText(view.takePrompts()[0]);
  assertPanelText(view);
  view.win.answer = true;
  await view.press("Use this paper");
  await view.until("home", () => !view.onProject());
});

test("saved text asks nothing, also when a save changes its spaces", async (t) => {
  const view = await openWindow(t, { template: "technology-comparison" });
  await saveComparisons(view, ["Speed"]);
  await facade.addResearchWorkspaceCandidate({
    projectID: view.projectID,
    metadata: { title: "Hyena" },
    provenance: { kind: "manual" },
  });
  await view.openProject();

  for (const [index, label] of CANDIDATE.entries())
    view.type(
      label,
      ["Mamba", "10.1/x", "https://e.org/x", "Baseline "][index],
    );
  await view.press("Save candidate");
  for (const label of CANDIDATE) assert.equal(view.find(label).value, "");
  view.type("Review note for Hyena", "Read the methods ");
  await view.press("Save note");
  view.type(COMPARISON, "Different data ");
  await view.press("Confirm rule result");
  assert.equal(view.find(COMPARISON).value, "");
  view.type("Inclusion criteria, one per line", "Adults\nRCT\n");
  view.type("Exclusion criteria, one per line", "Case  reports");
  await view.press("Save screening protocol");
  view.type("Screening reason for Paper B", " Wrong  population");
  view.type("Reviewer note for Paper B", "check ");
  await view.press(
    "Record decision",
    view.find("Reviewer note for Paper B").closest(".pprw-screening-row"),
  );
  view.type("Non-comparability", "Label them. ");
  await view.press("Save template settings");
  view.type("Project name", "Alpha 2 ");
  view.type("Research question", "Which is faster? ");
  await view.press("Save project");
  assert.equal(view.message(), "Project saved.");
  await assertLeavesWithoutQuestion(view);

  const { project, candidates, members } =
    await facade.loadResearchWorkspaceProject(view.projectID);
  assert.equal(project.name, "Alpha 2");
  assert.equal(candidates[0].userNote, "Read the methods");
  assert.equal(candidates[1].userNote, "Baseline");
  assert.ok(members.some((member) => member.screeningEvents?.length === 1));
});

test("text that was typed back or is quick to repeat asks nothing", async (t) => {
  const view = await openWindow(t, { question: "Project question?" });
  await view.openProject();
  await view.openTools();
  view.type("Project name", "Beta");
  view.type("Project name", "Alpha");
  view.type(DRAFT, "A sentence.");
  view.type(DRAFT, " ");
  view.type(SYNTHESIS, "Something else?");
  view.type(SYNTHESIS, "Project question?");
  view.type(SEARCH, "attention");
  await assertLeavesWithoutQuestion(view);
});

test("graded, corrected, and answered text in the analysis area asks nothing", async (t) => {
  const view = await openWindow(t, { question: "Project question?" });
  const answers = {
    runResearchWorkspaceMultiOperation: {
      session: { id: "session", revision: 1 },
      question: { prompt: "P?", mode: "m", difficulty: "d", paperKeys: [] },
    },
    submitResearchWorkspaceCrossPaperMastery: {
      session: { id: "session", revision: 2 },
    },
    runResearchWorkspaceProjectSynthesis: { answer: "x", claims: [] },
  };
  for (const [name, value] of Object.entries(answers))
    t.mock.method(facade, name, async () => value);
  await view.openProject();
  await view.openTools();
  const run = async (label) => {
    const drawn = view.root().querySelector("[data-project-message]");
    await view.press(label);
    await view.until(`redraw after ${label}`, () => !drawn.isConnected);
  };
  await run("Cross-paper question");
  view.type(ANSWER, "Both keep a fixed-size state.");
  await run("Grade cross-paper answer");
  view.type(SYNTHESIS, "Which one helps on short inputs?");
  await run("Project synthesis");
  assert.equal(view.find(SYNTHESIS).value, "Which one helps on short inputs?");
  // New tools keep the question, and it is still the saved one.
  const box = view.find(SYNTHESIS);
  await view.press("Open analysis tools");
  await view.until("new tools", () => !box.isConnected);
  assert.equal(view.find(SYNTHESIS).value, "Which one helps on short inputs?");
  assert.equal(view.closeButton(), false);
  assert.deepEqual(view.takePrompts(), []);

  view.type(SYNTHESIS, "And on long ones?");
  view.win.answer = false;
  assert.equal(view.closeButton(), true);
  assert.match(view.takePrompts()[0], /your question for Project synthesis/);
});

test("a new note for a candidate that is already saved is not dropped", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  view.type(CANDIDATE[0], "Mamba");
  view.type(CANDIDATE[3], "Baseline");
  await view.press("Save candidate");
  view.type(CANDIDATE[0], "Mamba");
  view.type(CANDIDATE[3], "A better reason");
  await view.press("Save candidate");
  assert.match(view.message(), /“Mamba” is already in the inbox/);
  assert.equal(view.find(CANDIDATE[3]).value, "");
  const row = view.root().querySelector('[data-restore-key^="candidate-note"]');
  assert.equal(row.value, "A better reason");
  view.win.answer = false;
  assert.equal(view.closeButton(), true);
  assert.match(view.takePrompts()[0], /a candidate note/);

  await view.press("Save note");
  await assertLeavesWithoutQuestion(view);
});

test("draft text typed while its checklist is built stays unsaved", async (t) => {
  const view = await openWindow(t);
  await facade.extractResearchWorkspaceCitationContexts({
    papers: ["A", "B", "C"].map(paper),
    projectID: view.projectID,
  });
  await view.openProject();
  const build = "Build / refresh citation health checklist";
  const text =
    "Our quantized decoder reduces energy consumption by 43% on mobile chips.";
  view.type(DRAFT, text);
  view.type(DRAFT_NAME, "a.md");
  await view.press(build);
  assert.equal(view.find(DRAFT).value, text);
  assert.equal(view.closeButton(), false);
  assert.deepEqual(view.takePrompts(), []);

  const pressed = view.press(build);
  view.type(DRAFT, `${text} A newer sentence.`);
  await pressed;
  assert.equal(view.find(DRAFT).value, `${text} A newer sentence.`);
  view.win.answer = false;
  assert.equal(view.closeButton(), true);
  assert.match(view.takePrompts()[0], /the draft text/);
});

test("importing a file asks before it replaces typed draft text", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  const file = view.root().querySelector("input[type='file']");
  const choose = async (name, text) => {
    Object.defineProperty(file, "files", {
      configurable: true,
      value: [
        { name, size: text.length, slice: () => ({ text: async () => text }) },
      ],
    });
    file.dispatchEvent(new view.win.Event("change", { bubbles: true }));
    await delay(5);
  };
  view.type(DRAFT, "Pasted by hand.");
  view.win.answer = false;
  await choose("a.md", "File A");
  assert.match(view.takePrompts()[0], /Importing “a\.md” replaces the text/);
  assert.equal(view.find(DRAFT).value, "Pasted by hand.");
  view.win.answer = true;
  await choose("a.md", "File A");
  assert.equal(view.find(DRAFT).value, "File A");
  view.takePrompts();
  // The text of an imported file is still in that file.
  await choose("b.md", "File B");
  assert.equal(view.find(DRAFT).value, "File B");
  assert.deepEqual(view.takePrompts(), []);
});

test("a redraw keeps unsaved text when recommended tools or comparisons change", async (t) => {
  const view = await openWindow(t, { template: "technology-comparison" });
  await saveComparisons(view, ["Speed"]);
  await view.openProject();
  typePanelText(view);
  view.type(COMPARISON, "Different hardware");
  for (const box of view
    .root()
    .querySelectorAll(".pprw-template-settings input[type='checkbox']"))
    box.click();
  await view.press("Save template settings");
  assert.equal(view.message(), "Template settings saved.");
  assertPanelText(view);
  assert.equal(view.find(COMPARISON).value, "Different hardware");

  // A new comparison is listed first.
  await saveComparisons(view, ["Cost", "Speed"]);
  view.change(view.find("Reading progress for Paper A"), "read");
  const reason = (topic) =>
    [...view.root().querySelectorAll(".pprw-artifact-card")]
      .find((card) => card.querySelector("strong")?.textContent === topic)
      ?.querySelector("input");
  await view.until("new comparison", () => reason("Cost"));
  await view.idle();
  assert.equal(reason("Cost").value, "");
  assert.equal(reason("Speed").value, "Different hardware");
});

test("renaming a project keeps a research question with a line break", async (t) => {
  const question = "Which is faster?\nAnd cheaper?";
  const view = await openWindow(t, { question });
  await view.openProject();
  view.type("Project name", "Beta");
  await view.press("Save project");
  const { project } = await facade.loadResearchWorkspaceProject(view.projectID);
  assert.equal(project.name, "Beta");
  assert.equal(project.researchQuestion, question);
});

test("the home keeps or asks about text in its forms", async (t) => {
  const view = await openWindow(t);
  const { project: old } = await facade.createResearchWorkspaceProject({
    name: "Old",
    papers: [],
  });
  await facade.archiveResearchWorkspaceProject(old.projectID);
  await facade.createResearchWorkspaceProject({ name: "Third", papers: [] });
  await view.openProject();
  await view.press("All projects");
  const creator = () => view.root().querySelector(".pprw-template-creator");
  const name = () =>
    [...view.root().querySelectorAll("section input")].find(
      (node) => node.getAttribute("aria-label") === "Project name",
    );
  const template = () => creator().querySelector("select");
  const description = () => view.find("Project description", creator());
  const second = template().options[1].value;

  // Another template replaces the preview.
  view.type(description(), "My own description");
  view.win.answer = false;
  const first = template().value;
  view.change(template(), second);
  assert.match(view.takePrompts()[0], /Choosing another template discards/);
  assert.equal(template().value, first);
  assert.equal(description().value, "My own description");
  view.win.answer = true;
  view.change(template(), second);
  assert.notEqual(description().value, "My own description");
  view.takePrompts();

  // Restoring and deleting projects draw the home again.
  view.type(name(), "New review");
  view.type(description(), "Another description");
  await view.press("Restore");
  await view.press("Delete project Third");
  assert.equal(view.message(), "Deleted “Third”.");
  const [deletion, ...more] = view.takePrompts();
  assert.deepEqual(more, []);
  assert.doesNotMatch(deletion, /discards/);
  assert.equal(name().value, "New review");
  assert.equal(template().value, second);
  assert.equal(description().value, "Another description");
  assert.deepEqual(
    [...view.root().querySelectorAll(".pprw-project-card h3")]
      .map((node) => node.textContent)
      .sort(),
    ["Alpha", "Old"],
  );

  // Another project replaces the home.
  view.win.answer = false;
  await view.press("Open Alpha");
  assert.match(
    view.takePrompts()[0],
    /Opening “Alpha” discards text that you did not save: the new project and the project from a template\./,
  );
  assert.equal(
    view.message(),
    "Nothing was changed. Your text is still on this page.",
  );
  assert.equal(name().value, "New review");

  // A form saves its own text. Only the other form is asked about.
  await view.press("Create project from template");
  assert.match(view.takePrompts()[0], /did not save: the new project\./);
  view.type(name(), "");
  await view.press("Create project from template");
  assert.deepEqual(view.takePrompts(), []);
  const { project } = (
    await Promise.all(
      (await facade.loadResearchWorkspaceHome()).projects.map((entry) =>
        facade.loadResearchWorkspaceProject(entry.projectID),
      ),
    )
  ).find((entry) => entry.project.templateSnapshot);
  assert.equal(project.description, "Another description");
});

test("text typed while the PDFs are read is saved or asked about", async (t) => {
  const view = await openWindow(t);
  view.select(["C"]);
  await view.press("Use Zotero selection");
  const read = Promise.withResolvers();
  const load = selectionSnapshot.loadResearchWorkspaceSnapshotPapers;
  t.mock.method(
    selectionSnapshot,
    "loadResearchWorkspaceSnapshotPapers",
    async (snapshot) => {
      await read.promise;
      return load(snapshot);
    },
  );
  const home = view.root();
  const form = home.querySelector(".pprw-start-option");
  view.type(view.find("Project name", form), "Before");
  const create = view.press("Create project with 1 paper");
  view.type(view.find("Project name", form), "While reading");
  view.type(
    [
      ...home.querySelectorAll(
        '[data-typed-text="the project from a template"]',
      ),
    ].find((field) => field.tagName === "TEXTAREA"),
    "A new description",
  );
  view.win.answer = false;
  read.resolve();
  await create;
  assert.equal(view.onProject(), false);
  assert.match(view.takePrompts()[0], /the project from a template/);

  view.win.answer = true;
  await view.press("Create project with 1 paper");
  assert.ok(view.onProject());
  assert.match(view.root().textContent, /While reading/);
});

test("an emptied suggestion and an incomplete form ask nothing", async (t) => {
  const view = await openWindow(t, { question: "Project question?" });
  view.select(["C"]);
  await view.press("Use Zotero selection");
  const form = view.root().querySelector(".pprw-start-option");
  view.type(view.find("Project name", form), "");
  assert.equal(view.closeButton(), false);
  view.type(view.find("Research question (optional)", form), "Typed?");
  assert.equal(view.closeButton(), false);
  assert.equal(view.takePrompts().length, 1);
  view.type(view.find("Research question (optional)", form), "");

  await view.openProject();
  await view.openTools();
  view.type(SYNTHESIS, "");
  await assertLeavesWithoutQuestion(view);
});

test("an imported draft asks nothing, also when it is long or redrawn", async (t) => {
  const view = await openWindow(t);
  await facade.extractResearchWorkspaceCitationContexts({
    papers: ["A", "B", "C"].map(paper),
    projectID: view.projectID,
  });
  await view.openProject();
  const choose = async (name, text) => {
    const file = view.root().querySelector("input[type='file']");
    Object.defineProperty(file, "files", {
      configurable: true,
      value: [
        { name, size: text.length, slice: () => ({ text: async () => text }) },
      ],
    });
    file.dispatchEvent(new view.win.Event("change", { bubbles: true }));
    await view.until("draft", () => view.find(DRAFT).value === text);
  };
  const long = "A sentence of a chapter. ".repeat(1600);
  await choose("chapter.md", long);
  await view.press("Build / refresh citation health checklist");
  assert.equal(view.find(DRAFT).value, long);
  assert.equal(view.closeButton(), false);
  await view.press("Save project");
  await choose("b.md", "Another draft.");
  assert.deepEqual(view.takePrompts(), []);

  view.type(DRAFT, "Another draft, edited.");
  view.win.answer = false;
  assert.equal(view.closeButton(), true);
  assert.match(view.takePrompts()[0], /the draft text/);
  view.type(DRAFT, "Another draft.");
  await assertLeavesWithoutQuestion(view);
});

test("text of a comparison that is gone stays on the page to copy", async (t) => {
  const view = await openWindow(t);
  await saveComparisons(view, ["Speed"]);
  await view.openProject();
  view.type(COMPARISON, "Different hardware");
  await saveComparisons(view, ["Cost"]);
  await view.press("Save project");
  assert.equal(view.find(COMPARISON).value, "");
  const notice = () => view.root().querySelector("[data-lost-text]");
  assert.match(notice().textContent, /“Different hardware”/);
  await view.press("Save project");
  assert.equal(view.root().querySelectorAll("[data-lost-text]").length, 1);
  view.win.answer = false;
  assert.equal(view.closeButton(), true);
  await view.press("All projects");
  assert.ok(notice());
  for (const prompt of view.takePrompts())
    assert.match(prompt, /the reason for a comparison/);
  await view.press("Dismiss", notice());
  assert.equal(notice(), null);
  await assertLeavesWithoutQuestion(view);
});

test("a comparison reason that is too long is not cut", async (t) => {
  const view = await openWindow(t);
  await saveComparisons(view, ["Speed"]);
  await view.openProject();
  view.type(COMPARISON, "x".repeat(801));
  await view.press("Confirm rule result");
  assert.match(view.message(), /801 characters. The limit is 800/);
  assert.equal(view.find(COMPARISON).value.length, 801);
  view.type(COMPARISON, "x".repeat(800));
  await view.press("Confirm rule result");
  await assertLeavesWithoutQuestion(view);
});

test("a reading choice saved after leaving does not reopen the project", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  const saved = Promise.withResolvers();
  const update = facade.updateResearchWorkspaceReadingState;
  let done = false;
  t.mock.method(
    facade,
    "updateResearchWorkspaceReadingState",
    async (input) => {
      await saved.promise;
      await update(input);
      done = true;
    },
  );
  view.change(view.find("Reading progress for Paper A"), "up-next");
  await view.press("All projects");
  view.type("Project name", "Typed on the home");
  saved.resolve();
  await view.until("save", () => done);
  await delay(20);
  assert.equal(view.onProject(), false);
  assert.equal(view.find("Project name").value, "Typed on the home");
});

test("the analysis tools stay when their state cannot be read", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  await view.openTools();
  view.type(SYNTHESIS, "Which one is faster?");
  view.type(ANSWER, "My answer");
  const state = t.mock.method(
    facade,
    "loadResearchWorkspaceState",
    async () => {
      throw new Error("State file is broken.");
    },
  );
  await view.press("Open analysis tools");
  assert.match(view.root().textContent, /State file is broken/);
  const chooser = view.root().querySelector(".pprw-paper-chooser select");
  const [first, second] = [...chooser.options].map((option) => option.value);
  view.change(chooser, second);
  await view.until("refusal", () => chooser.value === first);
  assert.equal(view.find(SYNTHESIS).value, "Which one is faster?");
  assert.equal(view.find(ANSWER).value, "My answer");
  assert.deepEqual(view.takePrompts(), []);
  state.mock.restore();
});

test("nothing can be typed while the page is being replaced", async (t) => {
  const view = await openWindow(t);
  const create = facade.createResearchWorkspaceProject;
  const written = Promise.withResolvers();
  t.mock.method(facade, "createResearchWorkspaceProject", async (input) => {
    await written.promise;
    return create(input);
  });
  view.type("Project name", "Beta");
  const pressed = view.press("Create empty project");
  assert.equal(view.find("Project name").readOnly, true);
  view.win.answer = false;
  assert.equal(view.closeButton(), true, "the project is not saved yet");
  assert.match(view.takePrompts()[0], /the new project/);
  written.reject(new Error("Disk is full."));
  await pressed;
  assert.match(view.root().textContent, /Disk is full/);
  assert.equal(view.find("Project name").readOnly, false);
  assert.equal(view.find("Project name").value, "Beta");
});

test("a saved note stays when an older redraw ends later", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  view.type(CANDIDATE[0], "Mamba");
  view.type(CANDIDATE[3], "Old note");
  await view.press("Save candidate");
  const read = Promise.withResolvers();
  const load = facade.loadResearchWorkspaceChangeInbox;
  let slow = true;
  t.mock.method(facade, "loadResearchWorkspaceChangeInbox", async (id) => {
    if (slow) {
      slow = false;
      await read.promise;
    }
    return load(id);
  });
  view.change(view.find("Reading progress for Paper A"), "up-next");
  await view.until("older redraw", () => !slow);
  view.type("Review note for Mamba", "New note");
  await view.press("Save note");
  read.resolve();
  await delay(20);
  assert.equal(view.find("Review note for Mamba").value, "New note");
  await assertLeavesWithoutQuestion(view);
});

test("a template form without its required text asks nothing", async (t) => {
  const view = await openWindow(t);
  view.type("Project name", "Typed elsewhere");
  view.type("Project description", "");
  await view.press("Create project from template");
  assert.deepEqual(view.takePrompts(), []);
  assert.match(view.root().textContent, /Project description is required/);
});

test("a new project says why its analysis tools cannot open", async (t) => {
  const view = await openWindow(t);
  view.select(["C"]);
  await view.press("Use Zotero selection");
  const load = facade.loadResearchWorkspaceState;
  let reads = 0;
  t.mock.method(facade, "loadResearchWorkspaceState", async () => {
    // The first read belongs to the PDFs of the selection.
    if (reads++) throw new Error("State file is broken.");
    return load();
  });
  await view.press("Create project with 1 paper");
  assert.ok(view.onProject());
  assert.match(view.root().textContent, /State file is broken/);
});

test("the tools are not drawn again in a window that closed meanwhile", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  await view.openTools();
  const read = Promise.withResolvers();
  const load = facade.loadResearchWorkspaceState;
  let asked = false;
  t.mock.method(facade, "loadResearchWorkspaceState", async () => {
    asked = true;
    await read.promise;
    return load();
  });
  void view.press("Open analysis tools").catch(() => undefined);
  await view.until("state read", () => asked);
  view.win.dispatchEvent(new view.win.Event("unload"));
  const before = view.root().querySelector(".pprw-result");
  read.resolve();
  await delay(20);
  assert.equal(view.root().querySelector(".pprw-result"), before);
});

test("closing while a project opens asks nothing about settled text", async (t) => {
  const view = await openWindow(t);
  const load = facade.loadResearchWorkspaceProject;
  let read = Promise.withResolvers();
  let reading = false;
  t.mock.method(facade, "loadResearchWorkspaceProject", async (id) => {
    reading = true;
    await read.promise;
    return load(id);
  });
  view.win.answer = false;

  // The project is saved. Only its page is still being read.
  view.type("Project name", "Beta");
  const created = view.press("Create empty project");
  await view.until("read of the new project", () => reading);
  assert.equal(view.find("Project name").readOnly, true);
  assert.equal(view.closeButton(), false);
  assert.equal(view.quit(), false);
  assert.deepEqual(view.takePrompts(), []);
  read.resolve();
  await created;
  assert.ok(view.onProject());

  // The reader gave this text up already, so it is not asked about again.
  await view.press("All projects");
  view.type("Project name", "Gamma");
  read = Promise.withResolvers();
  reading = false;
  view.win.answer = true;
  const opened = view.press("Open Alpha");
  await view.until("read of Alpha", () => reading);
  assert.equal(view.takePrompts().length, 1);
  view.win.answer = false;
  assert.equal(view.closeButton(), false);
  assert.deepEqual(view.takePrompts(), []);
  read.resolve();
  await opened;
});

test("an action that outlives its window asks nothing", async (t) => {
  const view = await openWindow(t);
  view.select(["C"]);
  await view.press("Use Zotero selection");
  const read = Promise.withResolvers();
  const load = selectionSnapshot.loadResearchWorkspaceSnapshotPapers;
  t.mock.method(
    selectionSnapshot,
    "loadResearchWorkspaceSnapshotPapers",
    async (snapshot) => {
      await read.promise;
      return load(snapshot);
    },
  );
  const created = view.press("Create project with 1 paper");
  view.type("Project description", "Typed in the other form");
  assert.equal(view.closeButton(), false);
  assert.equal(view.takePrompts().length, 1);
  view.win.dispatchEvent(new view.win.Event("unload"));
  read.resolve();
  // The catalog lists the new project before its paper has finished saving.
  await created;
  assert.equal((await facade.loadResearchWorkspaceHome()).projects.length, 2);
  assert.deepEqual(view.takePrompts(), []);
});

test("the page keeps working when a redraw fails", async (t) => {
  const view = await openWindow(t);
  await facade.addResearchWorkspaceCandidate({
    projectID: view.projectID,
    metadata: { title: "Hyena" },
    provenance: { kind: "manual" },
  });
  await view.openProject();
  const load = facade.loadResearchWorkspaceProject;
  let reads = 0;
  t.mock.method(facade, "loadResearchWorkspaceProject", async (id) => {
    if (!reads++) throw new Error("Read failed.");
    return load(id);
  });
  view.type("Review note for Hyena", "Read it");
  await view.press("Save note");
  assert.equal(view.message(), "Candidate note saved.");
  assert.equal(reads, 1);
  await view.openTools();
  assert.ok(view.root().querySelector(".pprw-tool-grid"));
});

test("two quick changes of the paper ask once", async (t) => {
  const view = await openWindow(t);
  await view.openProject();
  await view.openTools();
  const operations = view.root().querySelector(".pprw-project-operations");
  const reason = [...operations.querySelectorAll('input[type="text"]')].at(-1);
  reason.disabled = false;
  view.type(reason, "My correction");
  const chooser = view.root().querySelector(".pprw-paper-chooser select");
  const shown = chooser.value;
  view.win.answer = false;
  view.change(chooser, paper("B").sourceID);
  view.change(chooser, paper("C").sourceID);
  await view.until("refusal", () => chooser.value === shown);
  await delay(20);
  assert.equal(view.takePrompts().length, 1);
  assert.equal(reason.value, "My correction");
});

test("papers that were added are listed when the tools cannot open", async (t) => {
  const view = await openWindow(t);
  view.select(["C", "D"]);
  await view.press("Use Zotero selection");
  await view.press("Open Alpha");
  await view.until("project", view.onProject);
  await view.openTools();
  const load = facade.loadResearchWorkspaceState;
  let reads = 0;
  t.mock.method(facade, "loadResearchWorkspaceState", async () => {
    // The first read belongs to the PDFs of the selection.
    if (reads++) throw new Error("State file is broken.");
    return load();
  });
  const add = [...view.root().querySelectorAll("button")]
    .map((button) => button.textContent.trim())
    .find((label) => /Zotero selection \(/.test(label));
  await view.press(add);
  assert.match(
    view.message(),
    /^Added 2 papers\. The analysis tools could not be opened with them: State file is broken\./,
  );
  assert.match(
    view.root().querySelector(".pprw-project-meta").textContent,
    /4 papers/,
  );
});
