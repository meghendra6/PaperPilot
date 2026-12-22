import { config } from "../../../package.json";
import { getLocaleID } from "../../utils/locale";
import { getPref } from "../../utils/prefs";
import { copyTextToClipboard } from "../components/ChatMessage";
import { renderResearchWorkspaceArtifactValue } from "./artifactRenderer";
import { button, element } from "./dom";
import {
  openCanonicalReaderCapability,
  type CanonicalReaderCapability,
} from "./canonicalReaderCapability";
import { calculateReproducibilityReadiness } from "./core/reproducibility/readiness";
import { openVerifiedResearchWorkspaceEvidence } from "./evidenceNavigation";
import type { EvidenceReferenceV2 } from "./evidenceVerification";
import { validateLiteratureGraph } from "./core/literatureGraph/graph";
import { describeRelationshipGraphAdjustments } from "./core/literatureGraph/provenance";
import {
  classifyResearchWorkspaceCitations,
  correctResearchWorkspaceCitationStance,
  exportIntegratedResearchWorkspace,
  extractResearchWorkspaceCitationContexts,
  loadResearchWorkspaceState,
  runResearchWorkspaceMultiOperation,
  runResearchWorkspaceProjectSynthesis,
  runResearchWorkspaceSingleOperation,
  searchResearchWorkspacePaper,
  submitResearchWorkspaceCrossPaperMastery,
  type ResearchWorkspaceMultiOperation,
  type ResearchWorkspaceSingleOperation,
} from "./facade";
import type { CitationContextExtractionResult } from "./citationContextExtraction";
import type { CitationStanceValue } from "./core/citationStance/corrections";
import type { ResearchWorkspaceArtifactType } from "./persistence/contracts";
import {
  summarizeRunOutcome,
  type ResearchWorkspaceRunOutcome,
  type ResearchWorkspaceRunSummary,
} from "./runOutcome";
import {
  loadResearchWorkspacePaper,
  type ResearchWorkspacePaper,
} from "./paperSource";
import { confirmLoss } from "./runGuard";
import {
  heldText,
  markHeld,
  markHeldIfShown,
  markSuggestion,
  nameText,
  neverAskAbout,
  setSavedText,
  unsavedTextFields,
  unsavedTextNames,
} from "./unsavedText";

declare const Zotero: any;

const PANE_ID = "paper-pilot-research-workspace-pane";

interface ViewRuntime {
  itemID?: number;
  generation: symbol;
  busy: boolean;
  onRunSettled?: () => void;
  paper?: ResearchWorkspacePaper;
  crossSessionID?: string;
  crossSessionRevision?: number;
  crossSubmissionID?: string;
  selectedPapers?: ResearchWorkspacePaper[];
  citationExtraction?: CitationContextExtractionResult;
  citationPayload?: Record<string, any>;
  citationCorrectionSubmissionID?: string;
  projectID?: string;
  abortController?: AbortController;
  resume?: () => void;
  runSynthesis?: (question: string) => Promise<void>;
}

export interface ResearchWorkspaceViewOptions {
  /** Prefills the synthesis question. */
  projectQuestion?: string;
  /** Text the reader typed there before this render. It wins. */
  typedQuestion?: TypedQuestion;
  /** The workspace state, when the caller has read it already. */
  state?: Awaited<ReturnType<typeof loadResearchWorkspaceState>>;
  scopeLabel?: string;
  preloadedPaper?: ResearchWorkspacePaper;
  capturedPapers?: readonly ResearchWorkspacePaper[];
  standalone?: boolean;
  projectID?: string;
  recommendedCapabilityIDs?: readonly string[];
  /** Item pane: show a Prepare button instead of loading the paper. */
  deferPaperLoad?: boolean;
  /** Called after an analysis ended: finished, cancelled or failed. */
  onRunSettled?: () => void;
  /** Multi-paper work kept when only the single-paper choice changes. */
  keep?: ResearchWorkspaceViewKeep;
}

/** A question for Project synthesis that is not the project's own question. */
export interface TypedQuestion {
  text: string;
  /** The question that a saved synthesis already holds. */
  held?: string;
}

interface ResearchWorkspaceViewKeep {
  synthesisQuestion?: TypedQuestion;
  crossQuestion: string;
  crossAnswer: string;
  crossConfidence: string;
  quizOpen: boolean;
  session: Pick<
    ViewRuntime,
    "crossSessionID" | "crossSessionRevision" | "crossSubmissionID"
  >;
  result: Node[];
}

const runtime = new WeakMap<HTMLElement, ViewRuntime>();
const activeAbortControllers = new Set<AbortController>();
let registered = false;
/** The namespaced key registerSection returned; unregister needs it. */
let registeredPaneKey: string | undefined;
/** Items whose paper was prepared in this session load without asking. */
const preparedItemIDs = new Set<number>();

const CAPABILITY_BUTTON_LABELS = new Map<string, string>([
  ["Extract claims", "claim-ledger"],
  ["Open Critical Read", "critical-read"],
  ["Methodology Audit", "methodology-audit"],
  ["Reproducibility", "reproducibility-audit"],
  ["Paper-to-Code", "paper-to-code"],
  ["Open Paper Mastery", "paper-mastery"],
  ["Quick Compare", "quick-compare"],
  ["Evidence Matrix", "evidence-matrix"],
  ["Relationship Graph", "relationship-graph"],
  ["Project synthesis", "project-synthesis"],
  ["Cross-paper question", "cross-paper-mastery"],
  ["Grade cross-paper answer", "cross-paper-mastery"],
  ["Extract citation contexts locally", "citation-context"],
  ["Analyze approved snippets", "citation-stance"],
  ["Save stance correction", "citation-stance"],
]);

const SINGLE_RESULT_ARTIFACT_TYPES: Record<
  ResearchWorkspaceSingleOperation,
  ResearchWorkspaceArtifactType
> = {
  claims: "claim-ledger",
  "methodology-audit": "methodology-audit",
  reproducibility: "reproducibility",
  "paper-to-code": "paper-to-code",
};

/** One line per tool, shown next to its button. Labels stay unchanged. */
const TOOL_DESCRIPTIONS = new Map<string, string>([
  ["Extract claims", "List the paper's claims with the quotes behind them."],
  ["Open Critical Read", "Read critically, step by step, in the Reader pane."],
  ["Methodology Audit", "Check design, sampling, and analysis for weaknesses."],
  ["Reproducibility", "Score whether code, data, and settings are reported."],
  ["Paper-to-Code", "Map methods and equations to an implementation plan."],
  ["Open Paper Mastery", "Quiz yourself on the paper in the Reader pane."],
  ["Quick Compare", "A short side-by-side comparison of the papers."],
  [
    "Evidence Matrix",
    "A table of methods, data, and results per paper, with quotes.",
  ],
  [
    "Relationship Graph",
    "How the papers build on, support, or contradict each other.",
  ],
  [
    "Project synthesis",
    "Answer the question above across the papers, with citations.",
  ],
  [
    "Cross-paper question",
    "Get a question that needs several papers to answer.",
  ],
  [
    "Grade cross-paper answer",
    "Grade your answer and compare it with your confidence.",
  ],
]);

let toolDescriptionCounter = 0;

/** Puts each known tool button beside its one-line description. */
function describeTools(doc: Document, row: HTMLElement) {
  row.classList.add("pprw-tool-grid");
  for (const node of Array.from(row.children) as HTMLElement[]) {
    if (node.tagName !== "BUTTON") continue;
    const text = TOOL_DESCRIPTIONS.get(node.textContent?.trim() ?? "");
    if (!text) continue;
    const tool = element(doc, "div", "pprw-tool");
    const description = element(doc, "span", "pprw-tool-description", text);
    description.id = `pprw-tool-description-${++toolDescriptionCounter}`;
    node.setAttribute("aria-describedby", description.id);
    node.replaceWith(tool);
    tool.append(node, description);
  }
  return row;
}

function markRecommendedCapabilityButtons(
  root: HTMLElement,
  recommendedCapabilityIDs: ReadonlySet<string>,
) {
  for (const node of Array.from(
    root.querySelectorAll("button"),
  ) as HTMLButtonElement[]) {
    const label = node.textContent?.trim() ?? "";
    const capabilityID = CAPABILITY_BUTTON_LABELS.get(label);
    if (!capabilityID || !recommendedCapabilityIDs.has(capabilityID)) continue;
    node.classList.add("pp-btn--recommended");
    node.dataset.recommendedCapability = capabilityID;
    node.title = `${label} is recommended by the current project template.`;
    node.setAttribute(
      "aria-label",
      `${label} (recommended by the current project template)`,
    );
  }
}

function input(doc: Document, placeholder: string, value = "") {
  const node = element(doc, "input", "pprw-input");
  node.type = "text";
  node.placeholder = placeholder;
  setSavedText(node, value);
  return node;
}

function textarea(doc: Document, placeholder: string, rows = 5) {
  const node = element(doc, "textarea", "pprw-textarea");
  node.placeholder = placeholder;
  node.rows = rows;
  return node;
}

function select(
  doc: Document,
  options: Array<{ value: string; label: string }>,
) {
  const node = element(doc, "select", "pprw-input");
  for (const option of options) {
    const item = element(doc, "option", "", option.label);
    item.value = option.value;
    node.append(item);
  }
  return node;
}

function details(doc: Document, title: string, open = false) {
  const root = element(doc, "details", "pprw-section");
  root.open = open;
  root.append(element(doc, "summary", "pprw-section-title", title));
  const content = element(doc, "div", "pprw-section-content");
  root.append(content);
  return { root, content };
}

function row(doc: Document) {
  return element(doc, "div", "pprw-row");
}

function formatPercent(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? `${Math.round(number * 100)}%` : "—";
}

function isCurrent(root: HTMLElement, generation?: symbol) {
  return !generation || runtime.get(root)?.generation === generation;
}

type StatusKind = "info" | "success" | "warning" | "error";

function setStatus(
  root: HTMLElement,
  message: string,
  kind: StatusKind = "info",
  generation?: symbol,
) {
  if (!isCurrent(root, generation)) return;
  const node = root.querySelector<HTMLElement>(".pprw-status");
  if (!node) return;
  node.textContent = message;
  node.dataset.kind = kind;
}

function setBusy(root: HTMLElement, busy: boolean, generation?: symbol) {
  if (!isCurrent(root, generation)) return;
  const current = runtime.get(root);
  if (!current) return;
  current.busy = busy;
  for (const node of Array.from(
    root.querySelectorAll("button, input, textarea, select"),
  ) as Array<
    | HTMLButtonElement
    | HTMLInputElement
    | HTMLTextAreaElement
    | HTMLSelectElement
  >) {
    node.disabled = node.classList.contains("pprw-cancel")
      ? !busy
      : busy || node.dataset.disabled === "true";
  }
  root.classList.toggle("is-busy", busy);
}

/** Sets the Resume control for a partial run, or hides it. */
function setResume(
  root: HTMLElement,
  resume: (() => void) | undefined,
  generation?: symbol,
) {
  if (!isCurrent(root, generation)) return;
  const current = runtime.get(root);
  const node = root.querySelector<HTMLButtonElement>(".pprw-resume");
  if (!current || !node) return;
  current.resume = resume;
  node.hidden = !resume;
}

async function guarded(
  root: HTMLElement,
  label: string,
  action: (params: {
    generation: symbol;
    signal: AbortSignal;
    onStatus: (message: string) => void;
  }) => Promise<void | ResearchWorkspaceRunSummary>,
  resume?: () => void,
) {
  const current = runtime.get(root);
  if (!current || current.busy) return;
  const generation = current.generation;
  const AbortControllerConstructor =
    globalThis.AbortController ||
    root.ownerDocument.defaultView?.AbortController;
  if (!AbortControllerConstructor) {
    setStatus(
      root,
      "Cancellation support is unavailable.",
      "error",
      generation,
    );
    return;
  }
  const abortController = new AbortControllerConstructor();
  activeAbortControllers.add(abortController);
  current.abortController = abortController;
  setBusy(root, true, generation);
  setResume(root, undefined, generation);
  setStatus(root, `${label}…`, "info", generation);
  try {
    const summary = await action({
      generation,
      signal: abortController.signal,
      onStatus: (message) => setStatus(root, message, "info", generation),
    });
    // A partial run is never reported as a plain success.
    setStatus(
      root,
      summary?.message ?? `${label} completed.`,
      summary?.kind ?? "success",
      generation,
    );
    if (summary?.resumable && resume) setResume(root, resume, generation);
  } catch (error) {
    // A cancellation is the user's choice, not a failure. Window-realm
    // abort reasons are not instances of this sandbox's Error class.
    if (
      abortController.signal.aborted ||
      (error as { name?: unknown } | null)?.name === "AbortError"
    ) {
      setStatus(root, `${label} cancelled.`, "info", generation);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(root, message, "error", generation);
      Zotero.logError?.(error);
    }
  } finally {
    if (isCurrent(root, generation)) {
      const latest = runtime.get(root);
      if (latest) latest.abortController = undefined;
      setBusy(root, false, generation);
      latest?.onRunSettled?.();
    }
    activeAbortControllers.delete(abortController);
  }
}

/** Tools sit above the result, so a finished result is scrolled into view. */
function revealResult(panel: HTMLElement) {
  panel.scrollIntoView?.({ block: "start" });
}

function renderOutput(
  root: HTMLElement,
  title: string,
  value: unknown,
  _fallbackAttachmentID: number,
  generation: symbol,
  artifactType?: ResearchWorkspaceArtifactType,
  failedSources?: ReadonlyMap<string, string>,
) {
  if (!isCurrent(root, generation)) return;
  const panel = root.querySelector<HTMLElement>(".pprw-result");
  if (!panel) return;
  panel.replaceChildren(
    element(root.ownerDocument, "h3", "pprw-result-title", title),
  );
  panel.append(
    renderResearchWorkspaceArtifactValue(root.ownerDocument, value, {
      artifactType,
      sourceTitle: (sourceID) => {
        const current = runtime.get(root);
        return [current?.paper, ...(current?.selectedPapers ?? [])].find(
          (paper) => paper?.sourceID === sourceID,
        )?.title;
      },
      failedSources,
      responseLanguage: String(getPref("responseLanguage") || "English"),
      onCopyText: (text) => copyTextToClipboard(text, root.ownerDocument),
      // Opening evidence keeps the run status and Resume of the last
      // analysis. Only a failure to open is reported.
      onOpenEvidence: async (reference) => {
        try {
          await openVerifiedResearchWorkspaceEvidence(
            reference as unknown as EvidenceReferenceV2,
          );
        } catch (error) {
          // No generation check: a kept result can outlive the render that
          // drew it, and its failures belong on the current status line.
          setStatus(
            root,
            error instanceof Error ? error.message : String(error),
            "error",
          );
        }
      },
    }),
  );
  revealResult(panel);
}

/**
 * Local hybrid search hits: section, page, passage, and matched terms. The
 * hits are index matches, not verified evidence, and say so.
 */
function renderSearchHits(
  root: HTMLElement,
  title: string,
  hits: Array<{
    section: string;
    pageIndex?: number;
    text: string;
    matchedTerms: string[];
  }>,
  generation: symbol,
) {
  if (!isCurrent(root, generation)) return;
  const panel = root.querySelector<HTMLElement>(".pprw-result");
  if (!panel) return;
  const doc = root.ownerDocument;
  panel.replaceChildren(element(doc, "h3", "pprw-result-title", title));
  if (!hits.length) {
    panel.append(element(doc, "p", "pprw-muted", "No matching passages."));
    return;
  }
  panel.append(
    element(
      doc,
      "p",
      "pprw-muted",
      "Local index matches. Verify a passage before citing it.",
    ),
  );
  const list = element(doc, "ol", "pprw-search-hits");
  for (const hit of hits) {
    const item = element(doc, "li", "pprw-search-hit");
    const page =
      typeof hit.pageIndex === "number" ? `Page ${hit.pageIndex + 1}` : "";
    item.append(
      element(
        doc,
        "strong",
        "",
        [hit.section, page].filter(Boolean).join(" · ") || "Passage",
      ),
      element(doc, "p", "", hit.text),
    );
    if (hit.matchedTerms.length) {
      item.append(
        element(
          doc,
          "p",
          "pprw-muted",
          `Matched: ${hit.matchedTerms.join(", ")}`,
        ),
      );
    }
    list.append(item);
  }
  panel.append(list);
  revealResult(panel);
}

/** Renders a short plain message without exposing internal fields. */
function renderNotice(
  root: HTMLElement,
  title: string,
  message: string,
  generation: symbol,
) {
  if (!isCurrent(root, generation)) return;
  const panel = root.querySelector<HTMLElement>(".pprw-result");
  if (!panel) return;
  panel.replaceChildren(
    element(root.ownerDocument, "h3", "pprw-result-title", title),
    element(root.ownerDocument, "p", "pprw-muted", message),
  );
  revealResult(panel);
}

function paperSummary(doc: Document, paper: ResearchWorkspacePaper) {
  const node = element(doc, "div", "pprw-paper-summary");
  node.append(element(doc, "strong", "", paper.title));
  node.append(
    element(
      doc,
      "span",
      "",
      `${paper.extractionQuality} text · ${paper.context.split(/\s+/).filter(Boolean).length.toLocaleString()} words`,
    ),
  );
  return node;
}

export async function renderResearchWorkspaceView(
  root: HTMLElement,
  item: any,
  options: ResearchWorkspaceViewOptions = {},
) {
  runtime.get(root)?.abortController?.abort();
  const generation = Symbol("research-workspace-render");
  runtime.set(root, {
    itemID: item?.id,
    generation,
    busy: false,
    onRunSettled: options.onRunSettled,
  });
  const doc = root.ownerDocument;
  const recommendedCapabilityIDs = new Set(
    options.recommendedCapabilityIDs ?? [],
  );
  // Add the class so a host class such as .pprw-project-operations keeps
  // its frame and focus rule.
  root.classList.add("paperpilot-research-workspace");
  root.classList.remove("is-busy");
  root.replaceChildren();

  const title = element(doc, "div", "pprw-title");
  title.append(
    element(
      doc,
      "p",
      "",
      options.capturedPapers
        ? `Analyzing ${options.capturedPapers.length} paper${options.capturedPapers.length === 1 ? "" : "s"} (${options.scopeLabel ?? "Zotero selection"}). To change them, choose papers above and select Open analysis tools.`
        : "Tools for this paper. To compare several papers, open the Research Workspace.",
    ),
  );
  if (!options.standalone) {
    title.append(
      button(
        doc,
        "Open Research Workspace",
        async () => {
          const { openResearchWorkspace } = await import("./window");
          await openResearchWorkspace({ items: [item], origin: "item-pane" });
        },
        "pprw-button pp-btn pp-btn--primary",
      ),
    );
  }
  root.append(title);
  const statusRow = element(doc, "div", "pprw-status-row");
  const statusNode = element(doc, "div", "pprw-status", "Loading paper…");
  statusNode.dataset.kind = "info";
  statusNode.setAttribute("role", "status");
  statusNode.setAttribute("aria-live", "polite");
  const cancelButton = button(
    doc,
    "Cancel",
    () => {
      const current = runtime.get(root);
      if (!current?.abortController) return;
      setStatus(root, "Cancelling…", "info", current.generation);
      current.abortController.abort();
    },
    "pprw-button pprw-cancel pp-btn pp-btn--ghost",
  );
  cancelButton.disabled = true;
  const resumeButton = button(
    doc,
    "Resume",
    () => runtime.get(root)?.resume?.(),
    "pprw-button pprw-resume pp-btn pp-btn--secondary",
  );
  resumeButton.hidden = true;
  resumeButton.title =
    "Run again and retry only the papers that did not finish.";
  statusRow.append(statusNode, resumeButton, cancelButton);
  root.append(statusRow);
  // Only the short status line is a live region. Announcing the whole result
  // would read an entire matrix aloud.
  const result = element(doc, "div", "pprw-result");
  result.setAttribute("role", "region");
  result.setAttribute("aria-label", "Analysis result");
  root.append(result);

  // Preparing a paper can run the local PDF extractor. The item pane
  // renders on every selection, so it waits for the reader to ask.
  if (
    options.deferPaperLoad &&
    !options.preloadedPaper &&
    !(typeof item?.id === "number" && preparedItemIDs.has(item.id))
  ) {
    setStatus(
      root,
      "Prepare this paper to use the tools. Preparing reads the PDF locally.",
      "info",
      generation,
    );
    const prepare = button(
      doc,
      "Prepare paper",
      () => {
        if (typeof item?.id === "number") preparedItemIDs.add(item.id);
        void renderResearchWorkspaceView(root, item, {
          ...options,
          deferPaperLoad: false,
        }).then(() => {
          root.querySelector<HTMLElement>(".pprw-status")?.focus?.();
        });
      },
      "pprw-button pp-btn pp-btn--secondary",
    );
    statusRow.insertBefore(prepare, resumeButton);
    return;
  }

  let paper: ResearchWorkspacePaper;
  let state: any;
  try {
    state = options.state ?? (await loadResearchWorkspaceState());
    paper =
      options.preloadedPaper ??
      (await loadResearchWorkspacePaper(
        item,
        state.preferences.maxPaperCharacters,
      ));
    if (!isCurrent(root, generation)) return;
    Object.assign(runtime.get(root)!, {
      paper,
      ...(options.projectID ? { projectID: options.projectID } : {}),
      ...(options.capturedPapers
        ? { selectedPapers: [...options.capturedPapers] }
        : {}),
      // A changed single-paper choice keeps the cross-paper quiz session.
      ...(options.keep?.session ?? {}),
    });
    // With several papers, the single-paper section names its paper.
    if (!(options.standalone && (options.capturedPapers?.length ?? 0) > 1))
      root.insertBefore(paperSummary(doc, paper), result);
    setStatus(root, "Ready.", "success", generation);
  } catch (error) {
    setStatus(
      root,
      error instanceof Error ? error.message : String(error),
      "error",
      generation,
    );
    return;
  }

  const comparesPapers = (options.capturedPapers?.length ?? 0) > 1;
  // Search reads the paper the single-paper tools use.
  const search = details(
    doc,
    comparesPapers ? "Search one paper" : "Search this paper",
    !(options.standalone && comparesPapers),
  );
  const searchInput = input(
    doc,
    "Search concepts, symbols, sections, or exact identifiers",
  );
  neverAskAbout(searchInput);
  const searchRow = row(doc);
  searchRow.append(
    searchInput,
    button(doc, "Search", () =>
      guarded(root, "Searching the local paper", async ({ generation }) => {
        if (!searchInput.value.trim()) throw new Error("Enter a search query.");
        const matches = await searchResearchWorkspacePaper({
          paper,
          query: searchInput.value,
        });
        renderSearchHits(
          root,
          `Search · ${searchInput.value}`,
          matches.map((entry: any) => ({
            section: Array.isArray(entry.chunk.sectionPath)
              ? entry.chunk.sectionPath.join(" › ")
              : "",
            pageIndex: entry.chunk.pageIndex,
            text: String(entry.chunk.text || "").slice(0, 900),
            matchedTerms: Array.isArray(entry.matchedTerms)
              ? entry.matchedTerms
              : [],
          })),
          generation,
        );
      }),
    ),
  );
  search.content.append(searchRow);
  root.insertBefore(search.root, result);

  const understanding = details(doc, "Understand and challenge", true);
  understanding.content.append(
    element(
      doc,
      "p",
      "pprw-muted",
      `These tools read one paper: “${paper.title}”.`,
    ),
  );
  const scopePapers = options.capturedPapers ?? [];
  let chooser: HTMLSelectElement | undefined;
  if (options.standalone && scopePapers.length > 1) {
    // Single-paper tools and search follow the chosen paper.
    chooser = select(
      doc,
      scopePapers.map((entry) => ({
        value: entry.sourceID,
        label: entry.title,
      })),
    );
    chooser.value = paper.sourceID;
    chooser.setAttribute("aria-label", "Paper for single-paper tools");
    const chooserField = element(doc, "label", "pprw-field pprw-paper-chooser");
    chooserField.append(
      element(doc, "span", "pprw-field-label", "Paper for single-paper tools"),
      chooser,
    );
    understanding.content.append(chooserField);
  }
  const runSingle = (
    operation: ResearchWorkspaceSingleOperation,
    label: string,
    resultTitle: string,
  ) =>
    guarded(root, label, async ({ generation, signal, onStatus }) => {
      const value = await runResearchWorkspaceSingleOperation({
        paper,
        operation,
        projectID: options.projectID,
        signal,
        onStatus,
      });
      const title =
        operation === "reproducibility"
          ? `${resultTitle} · readiness ${formatPercent(calculateReproducibilityReadiness(value as any).score)}`
          : resultTitle;
      renderOutput(
        root,
        title,
        value,
        paper.attachmentID,
        generation,
        SINGLE_RESULT_ARTIFACT_TYPES[operation],
      );
    });
  const actionRow = row(doc);
  const openCanonical = (
    capability: CanonicalReaderCapability,
    title: string,
  ) =>
    guarded(root, `Opening ${title}`, async ({ generation }) => {
      const opened = await openCanonicalReaderCapability({ paper, capability });
      const message = opened.activated
        ? `${title} is open in the Paper Pilot pane of the Reader tab for “${paper.title}”.`
        : `The PDF for “${paper.title}” is open. Show the Paper Pilot pane in the Reader and choose ${title}.`;
      renderNotice(root, title, message, generation);
      return { kind: "success", message, resumable: false };
    });
  actionRow.append(
    button(doc, "Extract claims", () =>
      runSingle("claims", "Extracting claims", "Claim–Evidence Ledger"),
    ),
    button(doc, "Open Critical Read", () =>
      openCanonical("critical-read", "Critical Read"),
    ),
    button(doc, "Methodology Audit", () =>
      runSingle(
        "methodology-audit",
        "Running Methodology Audit",
        "Methodology Audit",
      ),
    ),
    button(doc, "Reproducibility", () =>
      runSingle(
        "reproducibility",
        "Auditing reproducibility",
        "Reproducibility",
      ),
    ),
    button(doc, "Paper-to-Code", () =>
      runSingle(
        "paper-to-code",
        "Building implementation map",
        "Paper-to-Code",
      ),
    ),
  );
  understanding.content.append(describeTools(doc, actionRow));
  root.insertBefore(understanding.root, result);

  const mastery = details(doc, "Paper Mastery", true);
  mastery.content.append(
    element(
      doc,
      "p",
      "pprw-muted",
      "Questions, answers, calibration, and review progress are maintained by the canonical Reader workflow.",
    ),
  );
  const masteryRow = row(doc);
  masteryRow.append(
    button(doc, "Open Paper Mastery", () =>
      openCanonical("paper-mastery", "Paper Mastery"),
    ),
  );
  mastery.content.append(describeTools(doc, masteryRow));
  root.insertBefore(mastery.root, result);

  const collection = details(
    doc,
    "Compare and synthesize papers",
    Boolean(options.standalone && comparesPapers),
  );
  collection.content.append(
    element(
      doc,
      "p",
      "pprw-muted",
      options.capturedPapers
        ? comparesPapers
          ? `These tools read all ${options.capturedPapers.length} papers in this analysis.`
          : "Choose two or more papers above to compare them."
        : "Open the Research Workspace with two or more papers to compare them.",
    ),
  );
  const crossQuestion = element(
    doc,
    "div",
    "pprw-question",
    "No cross-paper question yet.",
  );
  const crossAnswer = textarea(doc, "Cross-paper answer", 5);
  nameText("your cross-paper answer", crossAnswer);
  const crossConfidence = element(doc, "input", "pprw-range");
  crossConfidence.type = "range";
  crossConfidence.min = "0";
  crossConfidence.max = "1";
  crossConfidence.step = "0.05";
  crossConfidence.value = "0.7";
  crossConfidence.setAttribute("aria-label", "Confidence before grading");
  const crossConfidenceLabel = element(
    doc,
    "span",
    "pprw-confidence",
    "Confidence before grading: 70%",
  );
  crossConfidence.addEventListener("input", () => {
    crossConfidenceLabel.textContent = `Confidence before grading: ${Math.round(Number(crossConfidence.value) * 100)}%`;
  });
  const synthesisQuestion = textarea(
    doc,
    "Ask a question to answer across the papers",
    3,
  );
  setSavedText(synthesisQuestion, options.projectQuestion ?? "");
  synthesisQuestion.dataset.synthesisQuestion = "true";
  nameText("your question for Project synthesis", synthesisQuestion);
  markSuggestion(synthesisQuestion);
  // Text kept from the earlier render is still unsaved, unless a saved
  // synthesis holds it.
  const typedQuestion =
    options.keep?.synthesisQuestion ?? options.typedQuestion;
  if (typedQuestion && typedQuestion.text !== synthesisQuestion.value) {
    synthesisQuestion.value = typedQuestion.text;
    synthesisQuestion.dataset.dirty = "true";
  }
  if (typedQuestion?.held !== undefined)
    markHeld(synthesisQuestion, typedQuestion.held);
  const runMulti = (
    operation: ResearchWorkspaceMultiOperation,
    label: string,
  ): Promise<void> =>
    guarded(
      root,
      label,
      async ({ generation, signal, onStatus }) => {
        if (!options.capturedPapers) {
          throw new Error(
            "Open the full Research Workspace to capture a multi-paper selection.",
          );
        }
        const papers = [...options.capturedPapers];
        let outcome: ResearchWorkspaceRunOutcome | undefined;
        const value = await runResearchWorkspaceMultiOperation({
          papers,
          operation,
          projectID: options.projectID,
          signal,
          onStatus,
          onOutcome: (reported) => {
            outcome = reported;
          },
        });
        if (operation === "cross-paper-mastery") {
          const current = runtime.get(root);
          if (!current || current.generation !== generation) return;
          current.crossSessionID = value.session.id;
          current.crossSessionRevision = value.session.revision;
          current.crossSubmissionID = undefined;
          current.selectedPapers = papers;
          crossQuestion.textContent = value.question.prompt;
          crossQuestion.closest("details")?.setAttribute("open", "");
          renderOutput(
            root,
            "Cross-paper question",
            {
              mode: value.question.mode,
              difficulty: value.question.difficulty,
              paperKeys: value.question.paperKeys,
            },
            paper.attachmentID,
            generation,
          );
          return;
        }
        const matrixTitle =
          operation === "quick-compare" ? "Quick Compare" : "Evidence Matrix";
        const resultTitle =
          operation === "evidence-matrix" || operation === "quick-compare"
            ? `${matrixTitle} · coverage ${formatPercent(value.coverage.extractionCoverage)}`
            : `Relationship Graph · ${validateLiteratureGraph(value).valid ? "valid" : "needs review"}`;
        renderOutput(
          root,
          resultTitle,
          value,
          paper.attachmentID,
          generation,
          undefined,
          new Map(
            outcome?.failedUnits.map((unit) => [
              unit.unitID,
              unit.message ?? "",
            ]),
          ),
        );
        const adjustments =
          operation === "literature-graph"
            ? describeRelationshipGraphAdjustments(value.edges)
            : undefined;
        if (adjustments)
          return {
            kind: "warning",
            message: `Relationship Graph saved. ${adjustments}`,
            resumable: false,
          };
        return outcome ? summarizeRunOutcome(matrixTitle, outcome) : undefined;
      },
      () => void runMulti(operation, label),
    );
  const runSynthesis = (question: string): Promise<void> =>
    guarded(
      root,
      "Synthesizing the project",
      async ({ generation, signal, onStatus }) => {
        if (!options.capturedPapers) {
          throw new Error(
            "Open the full Research Workspace to capture a multi-paper selection.",
          );
        }
        if (!question.trim()) {
          throw new Error("Enter a project question.");
        }
        const value = await runResearchWorkspaceProjectSynthesis({
          papers: [...options.capturedPapers],
          question,
          projectID: options.projectID,
          signal,
          onStatus,
        });
        markHeldIfShown(synthesisQuestion, question);
        renderOutput(
          root,
          "Project synthesis",
          value,
          paper.attachmentID,
          generation,
        );
      },
    );
  const currentView = runtime.get(root);
  if (currentView?.generation === generation)
    currentView.runSynthesis = runSynthesis;
  const collectionRow = row(doc);
  collectionRow.append(
    button(doc, "Quick Compare", () =>
      runMulti("quick-compare", "Building Quick Compare"),
    ),
    button(doc, "Evidence Matrix", () =>
      runMulti("evidence-matrix", "Building Evidence Matrix"),
    ),
    button(doc, "Relationship Graph", () =>
      runMulti("literature-graph", "Building Relationship Graph"),
    ),
    button(doc, "Project synthesis", () =>
      runSynthesis(synthesisQuestion.value),
    ),
    button(doc, "Cross-paper question", () =>
      runMulti("cross-paper-mastery", "Creating cross-paper question"),
    ),
    button(doc, "Grade cross-paper answer", () =>
      guarded(
        root,
        "Grading cross-paper answer",
        async ({ generation, signal, onStatus }) => {
          const current = runtime.get(root);
          if (!current?.crossSessionID || !current.selectedPapers) {
            throw new Error("Create a cross-paper question first.");
          }
          const expectedRevision = current.crossSessionRevision;
          if (!Number.isInteger(expectedRevision)) {
            throw new Error("Reload the cross-paper session before grading.");
          }
          if (!crossAnswer.value.trim())
            throw new Error("Enter an answer first.");
          current.crossSubmissionID ??=
            typeof globalThis.crypto?.randomUUID === "function"
              ? `cross-submission-${globalThis.crypto.randomUUID()}`
              : `cross-submission-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          const value = await submitResearchWorkspaceCrossPaperMastery({
            papers: current.selectedPapers,
            sessionID: current.crossSessionID,
            expectedRevision: expectedRevision!,
            submissionID: current.crossSubmissionID,
            answer: crossAnswer.value,
            confidence: Number(crossConfidence.value),
            projectID: options.projectID,
            signal,
            onStatus,
          });
          current.crossSessionRevision = value.session.revision;
          current.crossSubmissionID = undefined;
          crossAnswer.value = "";
          renderOutput(
            root,
            "Cross-paper mastery feedback",
            value,
            paper.attachmentID,
            generation,
          );
        },
      ),
    ),
  );
  if (!options.capturedPapers || options.capturedPapers.length < 2) {
    for (const node of Array.from(
      collectionRow.querySelectorAll("button"),
    ) as HTMLButtonElement[]) {
      node.dataset.disabled = "true";
      node.disabled = true;
    }
  }
  const synthesisField = element(doc, "label", "pprw-field");
  synthesisField.append(
    element(doc, "span", "pprw-field-label", "Question for Project synthesis"),
    synthesisQuestion,
  );
  const tools = describeTools(doc, collectionRow);
  // The quiz has its own fields, so it sits apart from the comparison tools.
  const quiz = element(doc, "details", "pprw-subsection");
  const quizTools = element(doc, "div", "pprw-tool-grid");
  for (const label of ["Cross-paper question", "Grade cross-paper answer"]) {
    const tool = (
      Array.from(tools.querySelectorAll("button")) as HTMLButtonElement[]
    )
      .find((node) => node.textContent?.trim() === label)
      ?.closest(".pprw-tool");
    if (tool) quizTools.append(tool);
  }
  quiz.append(
    element(doc, "summary", "pprw-section-title", "Cross-paper quiz"),
    element(
      doc,
      "p",
      "pprw-muted",
      "Test what you know across the papers. Paper Pilot asks a question that needs several papers, then grades your answer.",
    ),
    quizTools,
    crossQuestion,
    crossAnswer,
    crossConfidenceLabel,
    crossConfidence,
  );
  collection.content.append(synthesisField, tools, quiz);
  if (options.keep) {
    crossQuestion.textContent = options.keep.crossQuestion;
    crossAnswer.value = options.keep.crossAnswer;
    if (crossAnswer.value) crossAnswer.dataset.dirty = "true";
    crossConfidence.value = options.keep.crossConfidence;
    crossConfidenceLabel.textContent = `Confidence before grading: ${Math.round(Number(crossConfidence.value) * 100)}%`;
    quiz.open = options.keep.quizOpen;
  }
  // In a project, comparing papers is the main task, so it comes first.
  if (options.standalone && comparesPapers)
    root.insertBefore(collection.root, search.root);
  else root.insertBefore(collection.root, result);

  const citations = details(doc, "Citation stance", false);
  const citationPrivacy = element(
    doc,
    "p",
    "pprw-muted",
    "Extraction and Zotero matching stay local. Stance analysis sends only the displayed citation snippets to your selected CLI provider after you approve it; it never sends the full PDF or bibliography.",
  );
  const citationConsent = element(doc, "input", "");
  citationConsent.type = "checkbox";
  citationConsent.disabled = true;
  citationConsent.dataset.disabled = "true";
  const citationConsentLabel = element(doc, "label", "pprw-check-row");
  citationConsentLabel.append(
    citationConsent,
    element(
      doc,
      "span",
      "",
      "I reviewed the extracted snippets and approve sending only those snippets for stance analysis.",
    ),
  );
  const correctionContext = select(doc, [
    { value: "", label: "Run stance analysis before correcting" },
  ]);
  correctionContext.setAttribute("aria-label", "Citation context to correct");
  const correctionStance = select(doc, [
    { value: "supporting", label: "Supporting" },
    { value: "contrasting", label: "Contrasting" },
    { value: "methodological", label: "Methodological" },
    { value: "mentioning", label: "Mentioning" },
    { value: "background", label: "Background" },
    { value: "uncertain", label: "Uncertain" },
  ]);
  correctionStance.setAttribute("aria-label", "Corrected stance");
  const correctionReason = input(doc, "Why should this stance change?");
  nameText("your reason for a stance correction", correctionReason);
  const analyzeCitationsButton = button(doc, "Analyze approved snippets", () =>
    guarded(
      root,
      "Classifying approved citation contexts",
      async ({ generation, signal, onStatus }) => {
        const current = runtime.get(root);
        if (!current) return;
        const extraction = current.citationExtraction;
        if (!extraction?.contexts.length) {
          throw new Error("Extract citation contexts first.");
        }
        if (!citationConsent.checked) {
          throw new Error("Review and approve the extracted snippets first.");
        }
        const papers = current.selectedPapers?.length
          ? current.selectedPapers
          : [paper];
        const classified = await classifyResearchWorkspaceCitations({
          anchor: paper,
          papers,
          contexts: extraction.contexts,
          extraction,
          approvedForModel: true,
          projectID: options.projectID,
          signal,
          onStatus,
        });
        const value = {
          ...classified,
          schemaVersion: 1,
          revision: Number(classified.revision ?? 0),
          contexts: extraction.contexts,
          sourceSnapshot: extraction.sourceSnapshot,
          extractorVersion: extraction.extractorVersion,
          coverage: {
            ...extraction.coverage,
            ...(classified.coverage ?? {}),
          },
          corrections: classified.corrections ?? [],
        };
        current.citationPayload = value;
        current.citationCorrectionSubmissionID = undefined;
        correctionContext.replaceChildren();
        for (const context of extraction.contexts) {
          const option = element(
            doc,
            "option",
            "",
            `${context.exactSentence.slice(0, 100)}${
              context.exactSentence.length > 100 ? "…" : ""
            }`,
          );
          option.value = context.id;
          correctionContext.append(option);
        }
        delete correctionContext.dataset.disabled;
        delete correctionStance.dataset.disabled;
        delete correctionReason.dataset.disabled;
        delete correctCitationButton.dataset.disabled;
        correctionContext.disabled = false;
        correctionStance.disabled = false;
        correctionReason.disabled = false;
        correctCitationButton.disabled = false;
        renderOutput(
          root,
          "Citation stance review signal",
          value,
          paper.attachmentID,
          generation,
        );
      },
    ),
  );
  analyzeCitationsButton.disabled = true;
  analyzeCitationsButton.dataset.disabled = "true";
  citationConsent.addEventListener("change", () => {
    const hasContexts = Boolean(
      runtime.get(root)?.citationExtraction?.contexts.length,
    );
    const enabled = citationConsent.checked && hasContexts;
    analyzeCitationsButton.disabled = !enabled;
    if (enabled) delete analyzeCitationsButton.dataset.disabled;
    else analyzeCitationsButton.dataset.disabled = "true";
  });
  const correctCitationButton = button(doc, "Save stance correction", () =>
    guarded(
      root,
      "Saving citation stance correction",
      async ({ generation, signal, onStatus }) => {
        const current = runtime.get(root);
        if (!current?.citationPayload) {
          throw new Error("Run stance analysis before correcting it.");
        }
        if (!correctionContext.value) {
          throw new Error("Choose a citation context to correct.");
        }
        if (!correctionReason.value.trim()) {
          throw new Error("Explain why the stance should change.");
        }
        current.citationCorrectionSubmissionID ??=
          typeof globalThis.crypto?.randomUUID === "function"
            ? `citation-correction-${globalThis.crypto.randomUUID()}`
            : `citation-correction-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const papers = current.selectedPapers?.length
          ? current.selectedPapers
          : [paper];
        const value = await correctResearchWorkspaceCitationStance({
          papers,
          payload: current.citationPayload,
          contextID: correctionContext.value,
          stance: correctionStance.value as CitationStanceValue,
          reason: correctionReason.value,
          expectedRevision: Number(current.citationPayload.revision ?? 0),
          submissionID: current.citationCorrectionSubmissionID,
          projectID: options.projectID,
          signal,
          onStatus,
        });
        current.citationPayload = value;
        current.citationCorrectionSubmissionID = undefined;
        correctionReason.value = "";
        renderOutput(
          root,
          "Citation stance · corrected",
          value,
          paper.attachmentID,
          generation,
        );
      },
    ),
  );
  for (const control of [
    correctionContext,
    correctionStance,
    correctionReason,
    correctCitationButton,
  ]) {
    control.disabled = true;
    control.dataset.disabled = "true";
  }
  citations.content.append(
    citationPrivacy,
    button(doc, "Extract citation contexts locally", () =>
      guarded(
        root,
        "Extracting local citation contexts",
        async ({ generation, signal, onStatus }) => {
          const current = runtime.get(root);
          if (!current) return;
          const papers = current.selectedPapers?.length
            ? current.selectedPapers
            : [paper];
          const value = await extractResearchWorkspaceCitationContexts({
            papers,
            projectID: options.projectID,
            signal,
            onStatus,
          });
          current.citationExtraction = value;
          current.citationPayload = undefined;
          citationConsent.checked = false;
          citationConsent.disabled = !value.contexts.length;
          if (value.contexts.length) delete citationConsent.dataset.disabled;
          else citationConsent.dataset.disabled = "true";
          analyzeCitationsButton.disabled = true;
          analyzeCitationsButton.dataset.disabled = "true";
          renderOutput(
            root,
            "Local citation context review",
            value,
            paper.attachmentID,
            generation,
          );
        },
      ),
    ),
    citationConsentLabel,
    analyzeCitationsButton,
    element(
      doc,
      "p",
      "pprw-muted",
      "Stance is a review signal, not a verdict about whether a cited claim is true.",
    ),
    correctionContext,
    correctionStance,
    correctionReason,
    correctCitationButton,
  );
  root.insertBefore(citations.root, result);

  const exportSection = details(doc, "Export", false);
  exportSection.content.append(
    button(doc, "Export workspace JSON + Markdown", () =>
      guarded(root, "Exporting workspace", async ({ generation, onStatus }) => {
        const value = await exportIntegratedResearchWorkspace({
          anchor: paper,
          projectID: options.projectID,
          onStatus,
        });
        renderOutput(
          root,
          "Export complete",
          value,
          paper.attachmentID,
          generation,
        );
      }),
    ),
  );
  root.insertBefore(exportSection.root, result);
  markRecommendedCapabilityButtons(root, recommendedCapabilityIDs);
  if (options.keep?.result.length)
    result.replaceChildren(...options.keep.result);
  const choosePaper = async (menu: HTMLSelectElement) => {
    // The tools are drawn again below. If that cannot work, they stay.
    let state: ResearchWorkspaceViewOptions["state"];
    try {
      state = await loadResearchWorkspaceState();
    } catch (error) {
      if (!isCurrent(root, generation)) return;
      menu.value = paper.sourceID;
      setStatus(
        root,
        error instanceof Error ? error.message : String(error),
        "error",
        generation,
      );
      return;
    }
    if (!isCurrent(root, generation)) return;
    const chosen = scopePapers.find((entry) => entry.sourceID === menu.value);
    const current = runtime.get(root);
    if (!chosen || !current || current.busy) {
      // A run can start while the state is read.
      menu.value = paper.sourceID;
      return;
    }
    // An earlier change was refused meanwhile, and the menu went back.
    if (chosen.sourceID === paper.sourceID) return;
    const unsavedText = unsavedTextNames(
      unsavedTextFields(root, [crossAnswer, synthesisQuestion]),
    );
    if (
      unsavedText.length &&
      !confirmLoss(
        { action: "Choosing another paper", unsavedText },
        { win: doc.defaultView },
      )
    ) {
      menu.value = paper.sourceID;
      return;
    }
    // Only the single-paper sections follow the chosen paper. Multi-paper
    // drafts, the quiz session, and the last result stay as they are.
    void renderResearchWorkspaceView(root, item, {
      ...options,
      state,
      preloadedPaper: chosen,
      keep: {
        synthesisQuestion: {
          text: synthesisQuestion.value,
          held: heldText(synthesisQuestion),
        },
        crossQuestion: crossQuestion.textContent ?? "",
        crossAnswer: crossAnswer.value,
        crossConfidence: crossConfidence.value,
        quizOpen: quiz.open,
        session: {
          crossSessionID: current.crossSessionID,
          crossSessionRevision: current.crossSessionRevision,
          crossSubmissionID: current.crossSubmissionID,
        },
        result: Array.from(result.childNodes) as Node[],
      },
    }).then(() =>
      root
        .querySelector<HTMLSelectElement>(".pprw-paper-chooser select")
        ?.focus(),
    );
  };
  const paperChooser = chooser;
  paperChooser?.addEventListener(
    "change",
    () => void choosePaper(paperChooser),
  );
}

export function registerResearchWorkspacePaneSection() {
  if (registered || !Zotero.ItemPaneManager?.registerSection) return;
  const key = Zotero.ItemPaneManager.registerSection({
    paneID: PANE_ID,
    pluginID: config.addonID,
    header: {
      l10nID: getLocaleID("item-section-research-workspace-head-text"),
      icon: `chrome://${config.addonRef}/content/icons/favicon@0.5x.png`,
    },
    sidenav: {
      l10nID: getLocaleID("item-section-research-workspace-sidenav-tooltip"),
      icon: `chrome://${config.addonRef}/content/icons/favicon@0.5x.png`,
    },
    bodyXHTML:
      '<html:div xmlns:html="http://www.w3.org/1999/xhtml" class="paperpilot-research-workspace-root" />',
    onItemChange: ({ setEnabled, item, tabType }: any) => {
      setEnabled(
        supportsResearchWorkspacePaneItem(item) &&
          (tabType === "reader" || tabType === "library"),
      );
      return true;
    },
    onRender: async ({ body, item, tabType }: any) => {
      if (!item) return;
      // A reader tab shows its parent item; analyse the PDF that is open.
      const target =
        (tabType === "reader" && readerTabAttachment(body)) || item;
      await renderResearchWorkspaceView(body, target, {
        deferPaperLoad: true,
      });
    },
  });
  if (!key) {
    Zotero.logError?.(
      new Error("The Research Workspace item pane section was not registered."),
    );
    return;
  }
  registeredPaneKey = typeof key === "string" ? key : undefined;
  registered = true;
}

/** The PDF attachment open in the selected reader tab, if any. */
function readerTabAttachment(body: HTMLElement) {
  try {
    const win = body.ownerDocument?.defaultView as
      | { Zotero_Tabs?: { selectedID?: string } }
      | null
      | undefined;
    const tabID = win?.Zotero_Tabs?.selectedID;
    const reader = tabID ? Zotero.Reader?.getByTabID?.(tabID) : undefined;
    const attachment = reader?.itemID
      ? Zotero.Items?.get?.(reader.itemID)
      : undefined;
    return attachment?.isPDFAttachment?.() ? attachment : undefined;
  } catch {
    return undefined;
  }
}

export function supportsResearchWorkspacePaneItem(item: any) {
  if (!item) return false;
  if (typeof item.isRegularItem === "function" && item.isRegularItem()) {
    return true;
  }
  if (typeof item.isPDFAttachment === "function") {
    return Boolean(item.isPDFAttachment());
  }
  return (
    typeof item.isAttachment === "function" &&
    item.isAttachment() &&
    String(item.attachmentContentType || item.getField?.("contentType") || "")
      .toLowerCase()
      .includes("pdf")
  );
}

export function unregisterResearchWorkspacePaneSection() {
  for (const controller of activeAbortControllers) controller.abort();
  activeAbortControllers.clear();
  if (!registered) return;
  try {
    Zotero.ItemPaneManager?.unregisterSection?.(registeredPaneKey ?? PANE_ID);
  } catch (error) {
    Zotero.logError?.(error);
  }
  registered = false;
  registeredPaneKey = undefined;
}

/** True while an operation in this view can still be cancelled. */
export function isResearchWorkspaceViewRunning(root: HTMLElement): boolean {
  return Boolean(runtime.get(root)?.abortController);
}

/** The synthesis question the reader typed, if it is not the prefilled one. */
export function typedSynthesisQuestion(
  root: HTMLElement,
): (TypedQuestion & { field: HTMLTextAreaElement }) | undefined {
  const field = root.querySelector<HTMLTextAreaElement>(
    "textarea[data-synthesis-question]",
  );
  return field?.value.trim() && field.value !== field.defaultValue
    ? { text: field.value, held: heldText(field), field }
    : undefined;
}

/**
 * Starts the view action with this exact button label, as if the reader
 * clicked it. Returns false when the action is missing or unavailable.
 * A given question is asked instead of the text in the synthesis box, which
 * may hold a draft of the reader.
 */
export function triggerResearchWorkspaceViewAction(
  root: HTMLElement,
  label: string,
  question?: string,
): boolean {
  const target = (
    Array.from(root.querySelectorAll("button")) as HTMLButtonElement[]
  ).find((node) => node.textContent?.trim() === label);
  if (!target || target.disabled) return false;
  target.closest("details")?.setAttribute("open", "");
  target.scrollIntoView?.({ block: "nearest" });
  const runSynthesis = runtime.get(root)?.runSynthesis;
  if (question === undefined) target.click();
  else if (runSynthesis) void runSynthesis(question);
  else return false;
  return true;
}

export function disposeResearchWorkspaceView(root: HTMLElement) {
  const current = runtime.get(root);
  current?.abortController?.abort();
  if (current?.abortController) {
    activeAbortControllers.delete(current.abortController);
  }
  runtime.delete(root);
}
