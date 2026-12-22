import { renderProjectCandidateInbox } from "./projectCandidatePanel";
import { copyTextToClipboard } from "../components/ChatMessage";
import { openStudio } from "../studio/window";
import { isResearchWorkspaceMemberExcluded } from "./memberState";
import { isResearchWorkspaceOwnerActive } from "./projectRunAdmission";
import { button as plainButton, element } from "./dom";
import {
  planResearchWorkspaceArtifactRerun,
  type ResearchWorkspaceArtifactRerunPlan,
} from "./artifactRerun";
import {
  addPapersToResearchWorkspaceProject,
  archiveResearchWorkspaceProject,
  exportIntegratedResearchWorkspace,
  findResearchWorkspaceProjectsWithSources,
  listResearchWorkspaceZoteroSyncReceipts,
  loadResearchWorkspaceChangeInbox,
  loadResearchWorkspaceHome,
  loadResearchWorkspaceProject,
  loadResearchWorkspaceProjectPapers,
  loadResearchWorkspaceState,
  restoreResearchWorkspaceProject,
  updateResearchWorkspaceProject,
} from "./facade";
import type { ResearchWorkspacePaper } from "./paperSource";
import {
  RESEARCH_WORKSPACE_CHANGE_INBOX_SCHEMA_VERSION,
  type ResearchWorkspaceArtifact,
  type ResearchWorkspaceChangeInboxFile,
} from "./persistence/contracts";
import type { ResearchWorkspaceProjectDetails } from "./projectController";
import { projectDeleteButton } from "./projectDeleteAction";
import { renderProjectHome } from "./projectHomeView";
import {
  renderArtifactHistory,
  renderCitationHealthPanel,
  renderContradictionGapPanel,
  renderLivingReviewPanel,
  renderProjectPapers,
  renderScreeningLog,
} from "./projectReviewPanels";
import {
  activeOperationRoots,
  addedPapersMessage,
  button,
  confirmLeaving,
  describePageLoss,
  disposeOperations,
  generations,
  isCurrent,
  labeledField,
  lastingMessage,
  loadSelectionPapers,
  logProjectError,
  releaseOperations,
  selectionWithPapers,
  setMessage,
  setRunMessage,
  surfaceSelections,
  textInput,
  warnRunningAnalysis,
  type ProjectNavigation,
  type ProjectOpenOptions,
} from "./projectSurfaceShared";
import {
  captureSurfaceState,
  restoreSurfaceState,
  trackDirtyInputs,
  type LostText,
} from "./projectSurfaceState";
import { renderSafeZoteroSyncPanel } from "./projectSyncPanel";
import {
  DEFAULT_RESEARCH_WORKSPACE_PROJECT_TAB,
  projectTabOf,
  renderProjectTabBar,
  renderProjectTabPanel,
  showProjectTab,
  type ResearchWorkspaceProjectTab,
} from "./projectTabs";
import { renderProjectTemplateSettings } from "./projectTemplatePanels";
import { papersLabel } from "./surfaceSelection";
import type { ResearchWorkspaceSurfaceSelection } from "./surfaceSelection";
import {
  isUnsavedText,
  markHeld,
  withTypingPaused,
  nameText,
  trackSentText,
} from "./unsavedText";
import {
  renderResearchWorkspaceView,
  triggerResearchWorkspaceViewAction,
  typedSynthesisQuestion,
} from "./view";
import type { ResearchWorkspaceZoteroSyncReceiptFile } from "./zoteroSync";

interface ProjectSurfaceContext {
  projectID: string;
  projectName: string;
  capturedPapers: readonly ResearchWorkspacePaper[];
  tab: ResearchWorkspaceProjectTab;
}

/** The project currently shown on each surface root, for window actions. */
const projectContexts = new WeakMap<HTMLElement, ProjectSurfaceContext>();

/** Tab IDs stay stable per surface, so a kept analysis panel keeps its ID. */
const tabSuffixes = new WeakMap<HTMLElement, string>();
let tabSuffixCounter = 0;

function tabSuffix(root: HTMLElement) {
  let suffix = tabSuffixes.get(root);
  if (!suffix) {
    suffix = String(++tabSuffixCounter);
    tabSuffixes.set(root, suffix);
  }
  return suffix;
}

const navigation: ProjectNavigation = {
  showsProject: (root, projectID) =>
    projectContexts.get(root)?.projectID === projectID,
  renderProject,
  renderHome: renderResearchWorkspaceProjectSurface,
};

const SELECTION_SCOPE_LABEL = "Zotero selection";
const ANALYSIS_BATCH_LIMIT = 12;

function selectProjectTab(root: HTMLElement, tab: ResearchWorkspaceProjectTab) {
  const context = projectContexts.get(root);
  if (context) context.tab = tab;
  showProjectTab(root, tab);
}

/** Shows the tab that holds node, for actions that point at a panel. */
function revealProjectPanel(root: HTMLElement, node: Element | null) {
  const tab = projectTabOf(node);
  if (tab) selectProjectTab(root, tab);
}

/** Shows typed text whose field is gone, such as a removed comparison. */
function renderLostText(doc: Document, { name, text }: LostText) {
  const notice = element(doc, "div", "pprw-project-warning pprw-row");
  notice.dataset.lostText = "true";
  notice.dataset.typedText = name;
  notice.setAttribute("role", "status");
  notice.append(
    element(
      doc,
      "span",
      "",
      `This page no longer has the field for ${name}. Your text was not saved: “${text}”`,
    ),
    plainButton(doc, "Copy text", () => copyTextToClipboard(text, doc)),
    plainButton(
      doc,
      "Dismiss",
      () => notice.remove(),
      "pprw-button pp-btn pp-btn--ghost",
    ),
  );
  return notice;
}

/**
 * Puts the draft of a saved checklist into its panel for a rebuild. Returns
 * what the reader has to decide when the panel would check another text.
 */
function restoreSavedDraft(
  panel: HTMLElement,
  buttonLabel: string,
  draft: NonNullable<
    Extract<ResearchWorkspaceArtifactRerunPlan, { kind: "panel" }>["draft"]
  >,
): string | undefined {
  const text = panel.querySelector("textarea");
  const name = panel.querySelector<HTMLInputElement>('input[type="text"]');
  if (!text || !name) return undefined;
  const title = draft.name ? `the draft “${draft.name}”` : "a draft";
  if (!text.value.trim()) {
    if (isUnsavedText(name))
      return `This checklist was built with ${title}, but the draft name field holds other text. Clear the field and choose Rerun to check the saved draft.`;
    text.value = draft.text;
    name.value = draft.name ?? "";
    // The next redraw keeps only marked fields. The checklist holds this
    // text, so leaving asks nothing.
    text.dataset.dirty = name.dataset.dirty = "true";
    markHeld(text);
    markHeld(name);
  }
  if (text.value !== draft.text)
    return `This checklist was built with ${title}, but the draft field holds other text. Clear the field and choose Rerun to check the saved draft, or choose ${buttonLabel} to check your text.`;
  if (draft.truncated)
    return `This checklist was built with ${title}, and only the first ${draft.text.length.toLocaleString("en-US")} of ${draft.sourceCharacters.toLocaleString("en-US")} characters were saved. They are in the draft field. Import the full draft again or keep them, then choose ${buttonLabel}.`;
  return undefined;
}

/**
 * Reads the papers of a saved result for a rerun. A paper that cannot be read
 * stops the rerun, because a run without it replaces the result of another
 * set of papers. A paper that the reader excluded since then is left out.
 * Returns undefined when the reader keeps the current result of the rest.
 */
async function rerunSources(
  root: HTMLElement,
  projectID: string,
  artifact: ResearchWorkspaceArtifact,
  plan: Extract<ResearchWorkspaceArtifactRerunPlan, { kind: "operation" }>,
) {
  const refusal = `“${artifact.title}” was not run again, and nothing was replaced.`;
  // The page can be older than a decision made in another window.
  const { members, sources, artifacts } =
    await loadResearchWorkspaceProject(projectID);
  const excludedIDs = new Set(
    members
      .filter(isResearchWorkspaceMemberExcluded)
      .map((member) => member.sourceID),
  );
  const included = plan.sourceIDs.filter(
    (sourceID) => !excludedIDs.has(sourceID),
  );
  const excluded = plan.sourceIDs
    .filter((sourceID) => excludedIDs.has(sourceID))
    .map(
      (sourceID) =>
        sources.find((source) => source.sourceID === sourceID)?.title ??
        sourceID,
    );
  if (included.length < plan.minSources)
    throw new Error(
      `${refusal} It needs ${papersLabel(plan.minSources)}.${excluded.length ? ` You excluded ${excluded.join(", ")}. Change that on the Papers tab first.` : ""}`,
    );
  if (excluded.length) {
    // Rerun of a stance result extracts the contexts again. It replaces none.
    const current = artifacts.some(
      (entry) =>
        artifact.lineage.operation !== "citation-stance" &&
        entry.status === "complete" &&
        entry.lineage.operation === artifact.lineage.operation &&
        entry.sourceIDs.length === included.length &&
        included.every((sourceID) => entry.sourceIDs.includes(sourceID)),
    );
    if (
      current &&
      !root.ownerDocument.defaultView?.confirm(
        `You excluded ${excluded.join(", ")}, so “${artifact.title}” runs with ${papersLabel(included.length)}. The project has a current result for ${included.length === 1 ? "that paper" : "those papers"}, and this run replaces it. Continue?`,
      )
    ) {
      setMessage(root, refusal);
      return undefined;
    }
  }
  const loaded = await loadResearchWorkspaceProjectPapers(projectID, included);
  const missing = included.length - loaded.papers.length;
  if (missing)
    throw new Error(
      `${refusal} ${missing === 1 ? "A paper" : papersLabel(missing)} could not be read${loaded.skipped.length ? `: ${loaded.skipped.join("; ").replace(/\.$/, "")}` : ""}. Check the PDF in Zotero and try again${loaded.papers.length < plan.minSources ? "" : ", or exclude the paper on the Papers tab to run without it"}.`,
    );
  return { loaded, excluded };
}

function archiveNotice(
  doc: Document,
  root: HTMLElement,
  details: ResearchWorkspaceProjectDetails,
  capturedPapers: readonly ResearchWorkspacePaper[],
  generation: symbol,
) {
  const archivedAt = details.project.archivedAt;
  if (!archivedAt) return undefined;
  const notice = element(doc, "div", "pprw-project-warning pprw-row");
  notice.append(
    element(
      doc,
      "span",
      "",
      `Archived ${new Date(archivedAt).toLocaleDateString("en-US")}. Living Review does not check archived projects.`,
    ),
    button(
      doc,
      "Restore",
      async () => {
        setMessage(root, "Restoring project…");
        await restoreResearchWorkspaceProject(details.project.projectID);
        await renderProject(
          root,
          details.project.projectID,
          capturedPapers,
          generation,
        );
        setMessage(root, "Project restored to Your projects.", "success");
      },
      true,
    ),
  );
  return notice;
}

function renderProjectHeader(
  doc: Document,
  root: HTMLElement,
  details: ResearchWorkspaceProjectDetails,
  capturedPapers: readonly ResearchWorkspacePaper[],
) {
  const header = element(doc, "div", "pprw-project-header");
  const toolbar = element(doc, "div", "pprw-project-toolbar");
  const back = button(doc, "← All projects", async () => {
    if (!confirmLeaving(root, "Opening all projects")) return;
    disposeOperations(root);
    await renderResearchWorkspaceProjectSurface(root, { capturedPapers });
  });
  back.setAttribute("aria-label", "All projects");
  const title = element(doc, "h2", "", details.project.name);
  title.title = details.project.name;
  const studio = button(
    doc,
    "Open Studio",
    () => openStudio(details.project.projectID),
    true,
  );
  studio.title =
    "Write drafts, cite this project's Zotero papers, run notebooks, and ask the assistant in Research Studio.";
  toolbar.append(back, title, studio);
  // The research question reads as the project's subtitle. Without one,
  // the line says where to add it.
  const question = details.project.researchQuestion?.trim();
  const questionLine = question
    ? element(doc, "p", "pprw-project-question", question)
    : element(
        doc,
        "p",
        "pprw-project-question pprw-project-question--empty",
        "No research question yet. Add one in Settings.",
      );
  const meta = element(
    doc,
    "p",
    "pprw-project-meta",
    `${papersLabel(details.members.length)}, ${details.artifacts.length} saved result${details.artifacts.length === 1 ? "" : "s"}`,
  );
  header.append(toolbar, questionLine, meta);
  return header;
}

function renderProjectSettings(
  doc: Document,
  root: HTMLElement,
  details: ResearchWorkspaceProjectDetails,
  capturedPapers: readonly ResearchWorkspacePaper[],
  generation: symbol,
) {
  const projectID = details.project.projectID;
  const settings = element(doc, "section", "pprw-project-panel");
  settings.append(element(doc, "h3", "", "Project settings"));
  const name = textInput(doc, "Project name", details.project.name);
  const question = textInput(
    doc,
    "Research question",
    details.project.researchQuestion ?? "",
  );
  nameText("the project name", name);
  nameText("the research question", question);
  const settingsActions = element(doc, "div", "pprw-row");
  settingsActions.append(
    button(
      doc,
      "Save project",
      async () => {
        try {
          setMessage(root, "Saving project…");
          // Only edited fields are sent. A chat question can set the research
          // question after this form was drawn. A field is compared with its
          // own first text, because a one-line field drops line breaks.
          const questionEdited = question.value !== question.defaultValue;
          const sent = trackSentText(name, question);
          await updateResearchWorkspaceProject(projectID, {
            ...(name.value !== name.defaultValue ? { name: name.value } : {}),
            ...(questionEdited
              ? { researchQuestion: question.value || undefined }
              : {}),
          });
          sent();
          await renderProject(root, projectID, capturedPapers, generation);
          setMessage(root, "Project saved.", "success");
          if (questionEdited)
            warnRunningAnalysis(
              root,
              projectID,
              "Project saved. The running analysis uses the earlier research question and will not complete. Run it again.",
            );
        } catch (error) {
          setMessage(
            root,
            error instanceof Error ? error.message : String(error),
            "error",
          );
        }
      },
      true,
    ),
    button(doc, "Export JSON + Markdown", async () => {
      try {
        setMessage(root, "Exporting this project…");
        const result = await exportIntegratedResearchWorkspace({ projectID });
        const warnings = result.warnings ?? [];
        setMessage(
          root,
          `Exported to ${result.jsonPath} and ${result.markdownPath}.${
            warnings.length
              ? ` ${warnings.length} warning${warnings.length === 1 ? "" : "s"}: ${warnings.slice(0, 3).join(" ")}`
              : ""
          }`,
          warnings.length ? "warning" : "success",
        );
      } catch (error) {
        setMessage(
          root,
          error instanceof Error ? error.message : String(error),
          "error",
        );
      }
    }),
  );
  if (!details.project.archivedAt) {
    settingsActions.append(
      button(doc, "Archive", async () => {
        const confirmed =
          doc.defaultView?.confirm(
            `Archive “${details.project.name}”? It moves to Archived projects and Living Review stops checking it. You can open or restore it later.${describePageLoss(root)}`,
          ) ?? false;
        if (!confirmed) return;
        await withTypingPaused(root, () =>
          archiveResearchWorkspaceProject(projectID),
        );
        // Only now, so a failed archive keeps the analysis and the text.
        disposeOperations(root);
        await renderResearchWorkspaceProjectSurface(root, { capturedPapers });
        setMessage(
          root,
          `Archived “${details.project.name}”. Restore it from Archived projects.`,
          "success",
        );
      }),
    );
  }
  settingsActions.append(
    projectDeleteButton(
      root,
      details.project,
      () => renderResearchWorkspaceProjectSurface(root, { capturedPapers }),
      () => renderProject(root, projectID, capturedPapers, generation),
    ),
  );
  settings.append(
    labeledField(doc, "Project name", name),
    labeledField(
      doc,
      "Research question",
      question,
      "Project synthesis and other analyses start from this question.",
    ),
    settingsActions,
  );
  return settings;
}

/**
 * The papers selected in Zotero that this project could add, with an add
 * action, or a hint for bringing papers in.
 */
function renderAddFromZotero(
  doc: Document,
  root: HTMLElement,
  details: ResearchWorkspaceProjectDetails,
  addSelection: () => Promise<void>,
) {
  const section = element(doc, "section", "pprw-project-panel pprw-add-papers");
  section.append(element(doc, "h3", "", "Add papers from Zotero"));
  const selection = selectionWithPapers(root);
  const members = new Set(details.members.map((member) => member.sourceID));
  const fresh = selection
    ? selection.sourceIDs.filter((sourceID) => !members.has(sourceID)).length
    : 0;
  if (!selection || !fresh) {
    section.append(
      element(
        doc,
        "p",
        "pprw-muted",
        selection
          ? `The ${papersLabel(selection.titles.length)} selected in Zotero ${selection.titles.length === 1 ? "is" : "are"} already in this project.`
          : "Select papers in the Zotero library, then choose Use Zotero selection at the top of this window. You can also right-click them and choose Open Research Workspace….",
      ),
    );
    return section;
  }
  section.append(
    element(
      doc,
      "p",
      "pprw-muted",
      `${papersLabel(fresh)} selected in Zotero ${fresh === 1 ? "is" : "are"} not in this project yet.`,
    ),
    button(
      doc,
      `Add ${papersLabel(fresh)} to this project`,
      addSelection,
      true,
    ),
  );
  return section;
}

/** The analysis placeholder until the reader opens the tools. */
function renderAnalysisPlaceholder(doc: Document) {
  const placeholder = element(doc, "div", "pprw-analysis-placeholder");
  placeholder.append(
    element(doc, "h3", "", "Analysis tools"),
    element(
      doc,
      "p",
      "pprw-muted",
      "Choose papers above and select Open analysis tools. Paper Pilot reads their PDFs on this computer. Nothing is sent to a model until you run a tool.",
    ),
  );
  const tools = element(doc, "ul", "pprw-tool-preview");
  for (const [name, text] of [
    [
      "Quick Compare and Evidence Matrix",
      "compare methods, data, and results side by side, with quotes linked to PDF pages.",
    ],
    ["Project synthesis", "answers the research question across the papers."],
    [
      "Claim ledger, Methodology Audit, Reproducibility",
      "examine one paper closely.",
    ],
  ]) {
    const item = element(doc, "li", "");
    item.append(element(doc, "strong", "", name), ` ${text}`);
    tools.append(item);
  }
  placeholder.append(tools);
  return placeholder;
}

async function renderProject(
  root: HTMLElement,
  projectID: string,
  capturedPapers: readonly ResearchWorkspacePaper[],
  _parentGeneration: symbol,
  options: ProjectOpenOptions = {},
) {
  const generation = Symbol("project-render");
  // Refreshing the same project keeps the analysis area, its running
  // operation, and its last result in place. Panels around it are rebuilt.
  // Ask before this render takes over the window, so "Keep running" leaves
  // the current project fully working.
  const previousOperations = activeOperationRoots.get(root);
  const keepOperations = previousOperations?.dataset.projectId === projectID;
  if (!keepOperations && !releaseOperations(root, "Opening another project"))
    return;
  const shownGeneration = generations.get(root);
  generations.set(root, generation);
  const load = () =>
    Promise.all([
      loadResearchWorkspaceProject(projectID),
      // Only the Living Review panel needs the inbox. An unreadable file (for
      // example after a downgrade) must not keep the whole project closed.
      loadResearchWorkspaceChangeInbox(projectID)
        .then((inbox) => ({ inbox, warning: undefined as string | undefined }))
        .catch(() => ({
          inbox: {
            schemaVersion: RESEARCH_WORKSPACE_CHANGE_INBOX_SCHEMA_VERSION,
            revision: 0,
            projectID,
            snapshots: [],
            changes: [],
          } satisfies ResearchWorkspaceChangeInboxFile,
          warning:
            "The Living Review change inbox could not be read. The file was preserved; Living Review stays unavailable until it is repaired.",
        })),
      listResearchWorkspaceZoteroSyncReceipts(projectID)
        .then((receipts) => ({
          receipts,
          warning: undefined as string | undefined,
        }))
        .catch(() => ({
          receipts: [] as ResearchWorkspaceZoteroSyncReceiptFile[],
          warning:
            "Sync receipt history could not be read. Existing receipt files were preserved; apply and undo remain unavailable until the history is repaired.",
        })),
    ]);
  let loaded: Awaited<ReturnType<typeof load>>;
  try {
    loaded =
      projectContexts.get(root)?.projectID === projectID
        ? await load()
        : await withTypingPaused(root, load, { settled: true });
  } catch (error) {
    // The page on screen stays, so its buttons must keep working.
    if (shownGeneration && isCurrent(root, generation))
      generations.set(root, shownGeneration);
    throw error;
  }
  const [details, changeInboxResult, syncReceiptResult] = loaded;
  if (!isCurrent(root, generation)) return;
  const doc = root.ownerDocument;
  // A rebuild of the same project keeps unsaved panel choices and the open
  // tab, whether or not an analysis has been prepared.
  const previous = projectContexts.get(root);
  const sameProject = previous?.projectID === projectID;
  const tab: ResearchWorkspaceProjectTab = options.analyze
    ? "analyze"
    : sameProject
      ? previous.tab
      : DEFAULT_RESEARCH_WORKSPACE_PROJECT_TAB;
  projectContexts.set(root, {
    projectID,
    projectName: details.project.name,
    capturedPapers,
    tab,
  });
  const suffix = tabSuffix(root);

  const before = doc.createDocumentFragment();
  before.append(renderProjectHeader(doc, root, details, capturedPapers));
  const message = element(doc, "div", "pprw-status", "Project ready.");
  message.dataset.projectMessage = "true";
  message.dataset.kind = "success";
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  message.tabIndex = -1;
  before.append(message);
  // F232: unreadable artifacts and missing sources are listed, not hidden.
  if (details.warnings.length) {
    const warnings = element(doc, "ul", "pprw-project-warning");
    warnings.setAttribute("aria-label", "Project warnings");
    for (const warning of details.warnings.slice(0, 10)) {
      warnings.append(element(doc, "li", "", warning));
    }
    if (details.warnings.length > 10) {
      warnings.append(
        element(doc, "li", "", `and ${details.warnings.length - 10} more`),
      );
    }
    before.append(warnings);
  }
  const archived = archiveNotice(
    doc,
    root,
    details,
    capturedPapers,
    generation,
  );
  if (archived) before.append(archived);
  before.append(
    renderProjectTabBar(doc, {
      idSuffix: suffix,
      active: tab,
      counts: {
        papers: details.members.length,
        results: details.artifacts.length,
      },
      onSelect: (next) => selectProjectTab(root, next),
    }),
  );

  const panels = {
    papers: renderProjectTabPanel(doc, suffix, "papers"),
    results: renderProjectTabPanel(doc, suffix, "results"),
    checks: renderProjectTabPanel(doc, suffix, "checks"),
    settings: renderProjectTabPanel(doc, suffix, "settings"),
  };

  const operations =
    keepOperations && previousOperations
      ? previousOperations
      : element(doc, "section", "pprw-project-operations");
  operations.dataset.projectId = projectID;
  operations.tabIndex = -1;
  operations.setAttribute("aria-label", "Analysis");
  if (!operations.childElementCount)
    operations.append(renderAnalysisPlaceholder(doc));
  const activate = async (
    papers: readonly ResearchWorkspacePaper[],
    scopeLabel: string,
    question = details.project.researchQuestion,
  ) => {
    const toolsOpen = () => activeOperationRoots.get(root) === operations;
    // Drawing open tools again replaces their text. If the state cannot be
    // read, they stay.
    const state = toolsOpen() ? await loadResearchWorkspaceState() : undefined;
    // The refresh after a run ends keeps this analysis area, so it must not
    // drop an action that is still reading PDFs.
    if (state ? !toolsOpen() : !isCurrent(root, generation)) return false;
    if (!papers.length)
      throw new Error(
        "No readable non-excluded PDF is available in this scope.",
      );
    // The render below keeps a typed question for Project synthesis.
    const typedQuestion = typedSynthesisQuestion(operations);
    if (
      !confirmLeaving(root, "Opening the analysis tools again", {
        within: operations,
        except: [typedQuestion?.field],
      })
    )
      return false;
    disposeOperations(root);
    selectProjectTab(root, "analyze");
    activeOperationRoots.set(root, operations);
    await renderResearchWorkspaceView(operations, undefined, {
      preloadedPaper: papers[0],
      capturedPapers: papers,
      standalone: true,
      projectID,
      projectQuestion: question,
      typedQuestion,
      state,
      scopeLabel,
      recommendedCapabilityIDs: details.project.capabilityPresetIDs,
      // New artifacts unlock prerequisite-gated panels.
      onRunSettled: () =>
        void refreshResearchWorkspaceProject(root).catch(logProjectError),
    });
    // The analysis panel sits below the scope. Bring it into view and move
    // focus there so keyboard and screen-reader users follow.
    operations.scrollIntoView?.({ block: "start" });
    operations.focus?.({ preventScroll: true });
    return true;
  };
  const rerunArtifact = async (artifact: ResearchWorkspaceArtifact) => {
    const plan = planResearchWorkspaceArtifactRerun(artifact);
    if (plan.kind === "reader") {
      setMessage(root, plan.message);
      return;
    }
    if (plan.kind === "panel") {
      const panel = root.querySelector<HTMLElement>(`.${plan.panelClass}`);
      revealProjectPanel(root, panel);
      const target = (
        Array.from(
          panel?.querySelectorAll("button") ?? [],
        ) as HTMLButtonElement[]
      ).find((node) => node.textContent?.trim() === plan.buttonLabel);
      panel?.scrollIntoView?.({ block: "start" });
      if (!target || target.disabled) {
        setRunMessage(
          root,
          `${plan.buttonLabel} is unavailable until its saved inputs are current.`,
          "warning",
        );
        return;
      }
      target.focus();
      const problem =
        panel && plan.draft
          ? restoreSavedDraft(panel, plan.buttonLabel, plan.draft)
          : undefined;
      if (problem) {
        setMessage(root, problem, "warning");
        return;
      }
      // Start after this action releases the shared surface lock.
      doc.defaultView?.setTimeout(() => target.click(), 0);
      return;
    }
    if (isResearchWorkspaceOwnerActive({ kind: "project", projectID }))
      return setRunMessage(
        root,
        "Finish or cancel the active project analysis before rerunning an artifact.",
        "error",
      );
    setMessage(root, `Preparing the sources of “${artifact.title}”…`);
    const sources = await rerunSources(root, projectID, artifact, plan);
    if (!sources) return;
    const { loaded, excluded } = sources;
    if (
      !(await activate(
        loaded.papers,
        `rerun of “${artifact.title}”`,
        plan.question,
      ))
    )
      return;
    const started = triggerResearchWorkspaceViewAction(
      operations,
      plan.buttonLabel,
      plan.question,
    );
    setMessage(
      root,
      started
        ? `Rerunning “${artifact.title}” with ${loaded.papers.length} source${loaded.papers.length === 1 ? "" : "s"}.${excluded.length ? ` Left out, because you excluded ${excluded.length === 1 ? "it" : "them"}: ${excluded.join(", ")}. The earlier result is kept.` : ""}${plan.note ? ` ${plan.note}` : ""}`
        : `Sources are ready. Choose ${plan.buttonLabel} in the analysis panel.`,
      started ? "info" : "warning",
    );
  };

  /** Adds the Zotero selection (read once) and opens the tools with it. */
  const addSelection = async () => {
    if (isResearchWorkspaceOwnerActive({ kind: "project", projectID }))
      return setRunMessage(
        root,
        "Finish or cancel the active project analysis first.",
        "error",
      );
    // Always the window's current selection. Papers read for an earlier
    // selection are never added in its place.
    const selection = selectionWithPapers(root);
    if (!selection)
      throw new Error(
        "Select papers in the Zotero library, then choose Use Zotero selection.",
      );
    const loaded = await loadSelectionPapers(selection, (text) =>
      setMessage(root, text),
    );
    setMessage(root, "Adding the selected papers…");
    await addPapersToResearchWorkspaceProject(projectID, loaded.papers);
    const refreshed = await loadResearchWorkspaceProject(projectID);
    const papers = loaded.papers.filter((paper) =>
      refreshed.members.some(
        (member) =>
          member.sourceID === paper.sourceID &&
          !isResearchWorkspaceMemberExcluded(member),
      ),
    );
    const added = addedPapersMessage(
      "Added",
      loaded.papers.length,
      loaded.unread,
    );
    let opened: boolean;
    try {
      opened = await activate(papers, SELECTION_SCOPE_LABEL);
    } catch (error) {
      // The papers are in the project, so the page must list them.
      await refreshResearchWorkspaceProject(root).catch(logProjectError);
      throw new Error(
        `${added} The analysis tools could not be opened with them: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    // New members change the revisions and the member lists. The
    // re-render keeps the analysis area for the same project.
    await refreshResearchWorkspaceProject(root);
    setMessage(
      root,
      `${added} The analysis tools ${opened ? "below use them" : "still use the earlier papers"}.`,
      loaded.unread ? "warning" : "success",
    );
  };

  // Analyze: choose papers, then the analysis tools.
  const scope = renderAnalysisScope(doc, root, details, {
    projectID,
    activate,
    addSelection,
  });

  // Papers: bring papers in, track reading, and screen them.
  panels.papers.append(
    renderAddFromZotero(doc, root, details, addSelection),
    renderProjectPapers(
      doc,
      root,
      details,
      capturedPapers,
      generation,
      navigation,
    ),
    renderScreeningLog(
      doc,
      root,
      details,
      capturedPapers,
      generation,
      navigation,
    ),
    renderProjectCandidateInbox(doc, root, details, () =>
      renderProject(root, projectID, capturedPapers, generation),
    ),
  );
  // Results: every saved analysis.
  panels.results.append(
    renderArtifactHistory(doc, root, details, { onRerun: rerunArtifact }),
  );
  // Checks: reviews that read saved results and Zotero metadata.
  panels.checks.append(
    renderContradictionGapPanel(
      doc,
      root,
      details,
      capturedPapers,
      generation,
      navigation,
    ),
    renderCitationHealthPanel(
      doc,
      root,
      details,
      capturedPapers,
      generation,
      navigation,
    ),
    renderLivingReviewPanel(
      doc,
      root,
      details,
      changeInboxResult.inbox,
      capturedPapers,
      generation,
      navigation,
      changeInboxResult.warning,
    ),
  );
  // Settings: the project itself, its template, and Zotero writes.
  panels.settings.append(
    renderProjectSettings(doc, root, details, capturedPapers, generation),
  );
  const templateSettings = renderProjectTemplateSettings(
    doc,
    root,
    details,
    capturedPapers,
    generation,
    navigation,
  );
  if (templateSettings) panels.settings.append(templateSettings);
  panels.settings.append(
    renderSafeZoteroSyncPanel(
      doc,
      root,
      details,
      syncReceiptResult.receipts,
      capturedPapers,
      generation,
      syncReceiptResult.warning,
      navigation,
    ),
  );

  trackDirtyInputs(root);
  const surfaceState = sameProject
    ? captureSurfaceState(root, previousOperations ?? operations)
    : undefined;
  // A kept analysis area stays in its panel, so a running tool keeps its
  // focus and output. Everything around it is replaced.
  const keptPanel = keepOperations
    ? operations.parentElement?.closest<HTMLElement>(".pprw-project-tabpanel")
    : undefined;
  const analyze =
    keptPanel?.parentElement === root
      ? keptPanel
      : renderProjectTabPanel(doc, suffix, "analyze");
  for (const child of Array.from(analyze.children)) {
    if (child !== operations) child.remove();
  }
  analyze.insertBefore(scope.section, analyze.firstChild);
  if (operations.parentElement !== analyze) analyze.append(operations);
  const lasting = options.keepMessage ? lastingMessage(root) : undefined;
  if (lasting) message.replaceWith(lasting.cloneNode(true));
  // The reader closes these. A redraw keeps them until then.
  const notices = sameProject
    ? (Array.from(
        root.querySelectorAll(":scope > [data-lost-text]"),
      ) as Element[])
    : [];
  for (const child of Array.from(root.children)) {
    if (child !== analyze) child.remove();
  }
  root.insertBefore(before, analyze.parentElement === root ? analyze : null);
  if (analyze.parentElement !== root) root.append(analyze);
  root.append(panels.papers, panels.results, panels.checks, panels.settings);
  showProjectTab(root, tab);
  const lost = surfaceState
    ? restoreSurfaceState(root, operations, surfaceState)
    : [];
  root
    .querySelector("[data-project-message]")
    ?.after(...notices, ...lost.map((entry) => renderLostText(doc, entry)));
  scope.sync();
  if (options.message)
    setMessage(root, options.message.text, options.message.kind);
  if (options.analyze) {
    // Papers excluded in screening stay out of the analysis.
    const included = new Set(
      details.members
        .filter((member) => !isResearchWorkspaceMemberExcluded(member))
        .map((member) => member.sourceID),
    );
    const papers = options.analyze.papers.filter((paper) =>
      included.has(paper.sourceID),
    );
    if (papers.length) await activate(papers, options.analyze.scopeLabel);
  }
}

/** The Analyze tab's paper choice and the action that opens the tools. */
function renderAnalysisScope(
  doc: Document,
  root: HTMLElement,
  details: ResearchWorkspaceProjectDetails,
  actions: {
    projectID: string;
    activate: (
      papers: readonly ResearchWorkspacePaper[],
      scopeLabel: string,
    ) => Promise<boolean>;
    addSelection: () => Promise<void>;
  },
) {
  const { projectID, activate } = actions;
  const section = element(
    doc,
    "section",
    "pprw-project-panel pprw-analyze-scope",
  );
  const heading = element(doc, "div", "pprw-panel-heading");
  const count = element(doc, "p", "pprw-muted pprw-scope-count");
  heading.append(element(doc, "h3", "", "Choose papers to analyze"), count);
  section.append(heading);
  const selection: ResearchWorkspaceSurfaceSelection | undefined =
    selectionWithPapers(root);
  if (!details.members.length) {
    section.append(
      element(
        doc,
        "p",
        "pprw-muted",
        "This project has no papers yet. Add papers from the Zotero library to analyze them.",
      ),
    );
    if (selection)
      section.append(
        button(
          doc,
          `Add the ${papersLabel(selection.titles.length)} selected in Zotero`,
          actions.addSelection,
          true,
        ),
      );
    else
      section.append(
        element(
          doc,
          "p",
          "pprw-muted",
          "Select papers in the Zotero library, then choose Use Zotero selection at the top of this window.",
        ),
      );
    return { section, sync: () => undefined };
  }
  const list = element(doc, "div", "pprw-scope-list");
  const checks: Array<{ sourceID: string; input: HTMLInputElement }> = [];
  let defaults = 0;
  for (const member of details.members) {
    const source = details.sources.find(
      (entry) => entry.sourceID === member.sourceID,
    );
    const label = element(doc, "label", "pprw-scope-item");
    const input = element(doc, "input", "");
    input.type = "checkbox";
    input.disabled = isResearchWorkspaceMemberExcluded(member);
    input.checked = !input.disabled && defaults++ < ANALYSIS_BATCH_LIMIT;
    input.setAttribute(
      "aria-label",
      `Analyze ${source?.title ?? member.sourceID}`,
    );
    input.dataset.restoreKey = `scope:${member.sourceID}`;
    const state = input.disabled
      ? "excluded in screening"
      : source?.availability === "ready"
        ? ""
        : (source?.availability ?? "unavailable");
    label.append(
      input,
      element(doc, "span", "", source?.title ?? member.sourceID),
    );
    if (state) label.append(element(doc, "span", "pprw-muted", state));
    list.append(label);
    checks.push({ sourceID: member.sourceID, input });
  }
  const selected = () => checks.filter((entry) => entry.input.checked);
  const sync = () => {
    const chosen = selected().length;
    count.textContent = `${chosen} of ${checks.length} selected. Up to ${ANALYSIS_BATCH_LIMIT} at a time.`;
  };
  list.addEventListener("change", sync);
  const choices = element(doc, "div", "pprw-row pprw-scope-choices");
  const setAll = (checked: boolean) => {
    let enabled = 0;
    for (const entry of checks) {
      if (entry.input.disabled) continue;
      entry.input.checked = checked && enabled++ < ANALYSIS_BATCH_LIMIT;
      entry.input.dataset.dirty = "true";
    }
    sync();
  };
  choices.append(
    plainButton(
      doc,
      "Select all",
      () => setAll(true),
      "pprw-button pp-btn pp-btn--ghost",
    ),
    plainButton(
      doc,
      "Clear",
      () => setAll(false),
      "pprw-button pp-btn pp-btn--ghost",
    ),
  );
  const run = element(doc, "div", "pprw-row pprw-scope-actions");
  run.append(
    button(
      doc,
      "Open analysis tools",
      async () => {
        if (isResearchWorkspaceOwnerActive({ kind: "project", projectID }))
          return setRunMessage(
            root,
            "Finish or cancel the active project analysis before changing its scope.",
            "error",
          );
        const sourceIDs = selected().map((entry) => entry.sourceID);
        if (!sourceIDs.length)
          throw new Error("Select one or more papers to analyze.");
        if (sourceIDs.length > ANALYSIS_BATCH_LIMIT)
          throw new Error(
            `Select up to ${ANALYSIS_BATCH_LIMIT} papers for one analysis.`,
          );
        setMessage(
          root,
          `Reading ${papersLabel(sourceIDs.length)} on this computer…`,
        );
        const loaded = await loadResearchWorkspaceProjectPapers(
          projectID,
          sourceIDs,
        );
        if (!(await activate(loaded.papers, "Selected project papers"))) return;
        setMessage(
          root,
          `${papersLabel(loaded.papers.length)} ready. Pick a tool below.${loaded.skipped.length ? ` Left out: ${loaded.skipped.join("; ")}` : ""}`,
          loaded.skipped.length ? "warning" : "success",
        );
      },
      true,
    ),
  );
  const members = new Set(details.members.map((member) => member.sourceID));
  if (selection) {
    const inProject = selection.sourceIDs.every((sourceID) =>
      members.has(sourceID),
    );
    run.append(
      button(
        doc,
        inProject
          ? `Analyze the Zotero selection (${selection.titles.length})`
          : `Add and analyze the Zotero selection (${selection.titles.length})`,
        actions.addSelection,
      ),
    );
  }
  section.append(list, choices, run);
  if (details.project.comparisonQuestions?.length) {
    section.append(element(doc, "h4", "", "Comparison questions from chat"));
    for (const question of details.project.comparisonQuestions)
      section.append(
        element(
          doc,
          "p",
          "pprw-muted",
          `${question.question} · conversation ${question.provenance.sessionID}, message ${question.provenance.messageID}`,
        ),
      );
  }
  return { section, sync };
}

export async function renderResearchWorkspaceProjectSurface(
  root: HTMLElement,
  options: {
    capturedPapers?: readonly ResearchWorkspacePaper[];
    selection?: ResearchWorkspaceSurfaceSelection;
    /** The project the reader came from, offered first for adding. */
    preferredProjectID?: string;
  } = {},
) {
  if (!releaseOperations(root, "Opening all projects")) return;
  // The home is drawn again after a project was restored or deleted there.
  // It stays visible until then and keeps the text in its forms.
  const redrawsHome =
    root.dataset.researchWorkspaceProjectSurface === "true" &&
    !projectContexts.has(root) &&
    Boolean(root.querySelector(".pprw-project-panel"));
  projectContexts.delete(root);
  root.dataset.researchWorkspaceProjectSurface = "true";
  // The home forms hold typed text too, so a relaunch must see it.
  trackDirtyInputs(root);
  if (options.selection) surfaceSelections.set(root, options.selection);
  const selection = surfaceSelections.get(root);
  const generation = Symbol("project-surface");
  generations.set(root, generation);
  // Read papers belong to the current selection only, so a project opened
  // from here cannot carry papers of a replaced selection.
  const capturedPapers = selection
    ? (selection.loaded()?.papers ?? [])
    : (options.capturedPapers ?? []);
  const doc = root.ownerDocument;
  if (!redrawsHome)
    root.replaceChildren(
      element(doc, "div", "pprw-window-loading", "Loading projects…"),
    );
  try {
    const [home, projectsWithSelection] = await Promise.all([
      loadResearchWorkspaceHome(),
      // Projects that already hold the whole selection are offered first,
      // so the same papers do not become a duplicate project.
      selection?.sourceIDs.length
        ? findResearchWorkspaceProjectsWithSources(selection.sourceIDs)
        : Promise.resolve([]),
    ]);
    if (!isCurrent(root, generation)) return;
    const forms = redrawsHome ? captureSurfaceState(root) : undefined;
    root.replaceChildren(
      ...renderProjectHome({
        root,
        home,
        generation,
        navigation,
        selection,
        capturedPapers,
        projectsWithSelection,
        preferredProjectID: options.preferredProjectID,
      }),
    );
    if (forms) restoreSurfaceState(root, undefined, forms);
  } catch (error) {
    if (!isCurrent(root, generation)) return;
    // The old home stays, so its text is not lost.
    if (redrawsHome) throw error;
    logProjectError(error);
    root.replaceChildren(
      element(
        doc,
        "div",
        "pprw-window-error",
        error instanceof Error ? error.message : String(error),
      ),
    );
  }
}

/** Names the project open on this surface, if any. */
export function getResearchWorkspaceSurfaceProject(
  root: HTMLElement,
): { projectID: string; projectName: string } | undefined {
  const context = projectContexts.get(root);
  return context
    ? { projectID: context.projectID, projectName: context.projectName }
    : undefined;
}

/**
 * Re-renders the open project in place, keeping the analysis area and what
 * the status line still has to say.
 */
export async function refreshResearchWorkspaceProject(root: HTMLElement) {
  const context = projectContexts.get(root);
  if (!context) return;
  await renderProject(
    root,
    context.projectID,
    context.capturedPapers,
    generations.get(root) ?? Symbol("project-refresh"),
    { keepMessage: true },
  );
}

export function disposeResearchWorkspaceProjectSurface(root: HTMLElement) {
  disposeOperations(root);
  generations.delete(root);
  projectContexts.delete(root);
}
