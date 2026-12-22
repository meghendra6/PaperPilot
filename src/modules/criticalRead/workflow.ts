import type {
  CriticalReadAgentOutput,
  CriticalReadPriorWorkGap,
  CriticalReadPriorWorkStatement,
  CriticalReadState,
  CriticalReadStepID,
  CriticalReadStepState,
} from "./types";
import type { DiscoveredPaper, PublicReviewInsight } from "../discovery/types";
import { hasVerifiedDiscoveryPaper } from "../discovery/lanes";
import { areLikelySamePaper } from "../discovery/normalize";
import type { RecommendedPaper } from "../relatedRecommendations";

export const CRITICAL_READ_STEP_DEFINITIONS: ReadonlyArray<
  Pick<
    CriticalReadStepState,
    "id" | "title" | "instruction" | "requiresReaderInput"
  >
> = [
  {
    id: 1,
    title: "Survey abstract, figures, and tables",
    instruction:
      "Skim first. Record what appears important before reading the authors' interpretation.",
    requiresReaderInput: true,
  },
  {
    id: 2,
    title: "Identify the core research question",
    instruction:
      "State the research question in your own words after reading the introduction.",
    requiresReaderInput: true,
  },
  {
    id: 3,
    title: "Map prior work",
    instruction:
      "Paper Pilot will search for verified main-conference work, other peer-reviewed work, and recent novelty signals.",
    requiresReaderInput: false,
  },
  {
    id: 4,
    title: "Evaluate the methodology",
    instruction:
      "Assess assumptions, design choices, baselines, data, metrics, and threats before asking the agent to critique them.",
    requiresReaderInput: true,
  },
  {
    id: 5,
    title: "Draw your conclusion from results",
    instruction:
      "Inspect results and graphs without the discussion. Write the conclusion the evidence supports.",
    requiresReaderInput: true,
  },
  {
    id: 6,
    title: "Contrast your conclusion with the authors'",
    instruction:
      "Paper Pilot will compare your conclusion with the paper's discussion and conclusion.",
    requiresReaderInput: false,
  },
  {
    id: 7,
    title: "Generate alternative explanations",
    instruction:
      "Propose confounds, mechanisms, boundary conditions, and plausible rival explanations before asking for expansion.",
    requiresReaderInput: true,
  },
] as const;

function nowISO(now?: Date) {
  return (now || new Date()).toISOString();
}

export function buildInitialCriticalReadState(
  now?: Date,
  scope?: { itemID: number; sessionID: string },
): CriticalReadState {
  return {
    schemaVersion: 1,
    ...scope,
    phase: "idle",
    running: false,
    status: "Ready to start a seven-step critical read.",
    currentStep: 1,
    steps: CRITICAL_READ_STEP_DEFINITIONS.map((definition) => ({
      ...definition,
      status: definition.id === 1 ? "ready" : "locked",
    })),
    updatedAt: nowISO(now),
  };
}

export function startCriticalRead(
  state: CriticalReadState,
  now?: Date,
): CriticalReadState {
  const timestamp = nowISO(now);
  return {
    ...state,
    phase: "active",
    status: "Step 1 is ready. Record your independent observations.",
    startedAt: state.startedAt || timestamp,
    updatedAt: timestamp,
  };
}

export function getCriticalReadStep(
  state: CriticalReadState,
  stepID = state.currentStep,
) {
  return state.steps.find((step) => step.id === stepID);
}

/** Why a completed Step 3 has no verified prior work, if so. */
export function getCriticalReadPriorWorkGap(
  state: CriticalReadState,
): CriticalReadPriorWorkStatement | undefined {
  const step = getCriticalReadStep(state, 3);
  if (step?.status !== "complete") return undefined;
  if (step.discovery && hasVerifiedDiscoveryPaper(step.discovery))
    return undefined;
  const gap = step.discovery ? "no_verified_result" : step.priorWorkGap;
  return gap && step.priorWorkDiscarded ? "result_discarded" : gap;
}

/**
 * The gap that a step after Step 3 has when it runs. Revising such a step can
 * run it while Step 3 is open again and holds no prior work.
 */
export function getCriticalReadPriorWorkGapForRun(
  state: CriticalReadState,
  stepID: CriticalReadStepID,
): CriticalReadPriorWorkStatement | undefined {
  const step = getCriticalReadStep(state, 3);
  if (stepID <= 3 || !step) return undefined;
  if (step.status === "complete") return getCriticalReadPriorWorkGap(state);
  return step.priorWorkDiscarded
    ? "result_discarded"
    : (step.priorWorkGap ?? "not_searched");
}

export function canRunCriticalReadStep(
  state: CriticalReadState,
  readerInput = "",
) {
  const step = getCriticalReadStep(state);
  if (!step || state.running || step.status === "locked") return false;
  return !step.requiresReaderInput || Boolean(readerInput.trim());
}

export function canViewPublicReviewInsights(
  state: CriticalReadState | undefined,
) {
  if (!state || state.phase === "idle") return true;
  return Boolean(
    ([4, 5, 6] as const).every(
      (stepID) =>
        state.steps.find((step) => step.id === stepID)?.status === "complete",
    ),
  );
}

export function markCriticalReadStepRunning(
  state: CriticalReadState,
  readerInput?: string,
  now?: Date,
): CriticalReadState {
  const step = getCriticalReadStep(state);
  if (!step) throw new Error("Critical Read step is unavailable.");
  if (step.requiresReaderInput && !readerInput?.trim()) {
    throw new Error("Write your own assessment before running this step.");
  }
  return {
    ...state,
    phase: "active",
    running: true,
    status: `Running step ${step.id}: ${step.title}…`,
    steps: state.steps.map((entry) =>
      entry.id === step.id
        ? {
            ...entry,
            status: "running",
            readerInput: readerInput?.trim() || entry.readerInput,
          }
        : entry,
    ),
    updatedAt: nowISO(now),
  };
}

export function completeCriticalReadStep(params: {
  state: CriticalReadState;
  output?: CriticalReadAgentOutput;
  discovery?: CriticalReadStepState["discovery"];
  now?: Date;
}) {
  const { state } = params;
  const completedStep = state.currentStep;
  const timestamp = nowISO(params.now);
  const completedSteps = state.steps.map((entry) => {
    if (entry.id === completedStep) {
      const output = params.output || entry.output;
      const discovery = params.discovery || entry.discovery;
      const { staleReason: _staleReason, priorWorkGap, ...rest } = entry;
      return {
        ...rest,
        status: "complete" as const,
        ...(output ? { output } : {}),
        ...(discovery ? { discovery } : priorWorkGap ? { priorWorkGap } : {}),
        completedAt: timestamp,
      };
    }
    return entry;
  });
  const firstIncomplete = completedSteps.find(
    (entry) => entry.status !== "complete",
  );
  const isComplete = !firstIncomplete;
  const nextStep = (firstIncomplete?.id || 7) as CriticalReadStepID;
  return {
    ...state,
    phase: isComplete ? ("complete" as const) : ("active" as const),
    running: false,
    currentStep: nextStep,
    status: isComplete
      ? "Critical Read complete. Review or save the report."
      : `Step ${completedStep} complete. Step ${nextStep} is ready.`,
    steps: completedSteps.map((entry) =>
      entry.id === nextStep && !isComplete
        ? { ...entry, status: "ready" as const }
        : entry,
    ),
    updatedAt: timestamp,
  } satisfies CriticalReadState;
}

export function failCriticalReadStep(
  state: CriticalReadState,
  message: string,
  now?: Date,
): CriticalReadState {
  return {
    ...state,
    running: false,
    status: message,
    steps: state.steps.map((step) =>
      step.id === state.currentStep
        ? { ...step, status: "ready" as const }
        : step,
    ),
    updatedAt: nowISO(now),
  };
}

function withPriorWorkGap(
  state: CriticalReadState,
  priorWorkGap: CriticalReadPriorWorkGap,
): CriticalReadState {
  return {
    ...state,
    steps: state.steps.map((step) =>
      step.id === 3 ? { ...step, discovery: undefined, priorWorkGap } : step,
    ),
  };
}

/** Fails Step 3 and records it, so the reader can continue without a search. */
export function failCriticalReadPriorWorkSearch(
  state: CriticalReadState,
  message: string,
  now?: Date,
): CriticalReadState {
  return failCriticalReadStep(
    // An error after Step 3 stored its result must not erase that result.
    state.currentStep === 3
      ? withPriorWorkGap(state, "no_verified_result")
      : state,
    message,
    now,
  );
}

/**
 * Completes Step 3 on the reader's choice. The record tells every later step
 * and the report that no prior work was verified.
 */
export function continueWithoutPriorWork(
  state: CriticalReadState,
  now?: Date,
): CriticalReadState {
  const step = getCriticalReadStep(state);
  if (state.running || step?.id !== 3) {
    throw new Error("Critical Read step is unavailable.");
  }
  return completeCriticalReadStep({
    state: withPriorWorkGap(state, step.priorWorkGap ?? "not_searched"),
    now,
  });
}

/**
 * The steps a revision reopens or locks, with the reason each one shows. The
 * revised step comes first. The Revise confirmation reads this same map, so
 * its warning always names what a revision clears.
 */
export function getCriticalReadRevisionInvalidations(
  stepID: CriticalReadStepID,
): Map<CriticalReadStepID, string> {
  const invalidated = new Map<CriticalReadStepID, string>([
    [stepID, `Step ${stepID} is being revised.`],
  ]);
  if (stepID === 2) {
    invalidated.set(3, "Step 2 changed the prior-work research question.");
    invalidated.set(7, "Step 2 changed evidence used by the final synthesis.");
  } else if (stepID === 3) {
    invalidated.set(7, "Step 3 changed evidence used by the final synthesis.");
  } else if (stepID === 4) {
    invalidated.set(
      7,
      "Step 4 changed the methodology assessment used by the final synthesis.",
    );
  } else if (stepID === 5) {
    invalidated.set(6, "Step 5 changed the independent conclusion.");
    invalidated.set(7, "Step 5 changed evidence used by the final synthesis.");
  } else if (stepID === 6) {
    invalidated.set(
      7,
      "Step 6 changed the author comparison used by the final synthesis.",
    );
  }
  return invalidated;
}

export function reviseCriticalReadStep(
  state: CriticalReadState,
  stepID: CriticalReadStepID,
  now?: Date,
) {
  if (state.running) {
    throw new Error(
      "Cancel the active Critical Read run before revising a step.",
    );
  }
  const invalidated = getCriticalReadRevisionInvalidations(stepID);
  return {
    ...state,
    phase: "active" as const,
    running: false,
    currentStep: stepID,
    reportMarkdown: undefined,
    reportNoteItemID: undefined,
    status: `Step ${stepID} reopened. Only dependent outputs were invalidated.`,
    steps: state.steps.map((step) => {
      const staleReason = invalidated.get(step.id);
      if (staleReason) {
        return {
          ...step,
          status: step.id === stepID ? ("ready" as const) : ("locked" as const),
          staleReason,
          output: undefined,
          discovery: undefined,
          // A new research question needs its own search. Reopening Step 3
          // itself leaves the reader's earlier way forward in place.
          priorWorkGap: stepID === 3 ? step.priorWorkGap : undefined,
          ...(step.id === 3
            ? {
                priorWorkDiscarded: Boolean(
                  step.discovery || step.priorWorkDiscarded,
                ),
              }
            : {}),
          completedAt: undefined,
        };
      }
      return step;
    }),
    updatedAt: nowISO(now),
  } satisfies CriticalReadState;
}

export function attachPublicReviewInsightToCriticalRead(params: {
  state: CriticalReadState;
  paper: RecommendedPaper;
  insight: PublicReviewInsight;
  now?: Date;
}) {
  let attached = false;
  const updatePaper = (paper: DiscoveredPaper) => {
    if (
      !paper.reviewURL ||
      (paper.candidateID &&
        params.paper.candidateID &&
        paper.candidateID !== params.paper.candidateID) ||
      !areLikelySamePaper(paper, {
        title: params.paper.title,
        authors: params.paper.authors || [],
        year: params.paper.year,
        doi: params.paper.doi,
        providerIDs: params.paper.providerIDs || {},
      })
    ) {
      return paper;
    }
    attached = true;
    return { ...paper, reviewInsight: params.insight };
  };
  const steps = params.state.steps.map((step) => {
    if (!step.discovery) return step;
    return {
      ...step,
      discovery: {
        ...step.discovery,
        verifiedMain: step.discovery.verifiedMain.map(updatePaper),
        otherPeerReviewed: step.discovery.otherPeerReviewed.map(updatePaper),
        noveltyRadar: step.discovery.noveltyRadar.map(updatePaper),
      },
    };
  });
  return attached
    ? {
        ...params.state,
        steps,
        reportMarkdown: undefined,
        reportNoteItemID: undefined,
        updatedAt: nowISO(params.now),
      }
    : params.state;
}
