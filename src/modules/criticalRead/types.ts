import type { DiscoveryResult } from "../discovery/types";

export type CriticalReadStepID = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type CriticalReadStepStatus =
  | "locked"
  | "ready"
  | "running"
  | "complete";

export type CriticalReadMethodAreaCode =
  | "data_provenance"
  | "data_splits"
  | "baselines"
  | "metrics"
  | "controls"
  | "assumptions_validity"
  | "statistics"
  | "reproducibility"
  | "scope_alignment";

/** Why Step 3 holds no verified prior-work evidence. */
export type CriticalReadPriorWorkGap = "not_searched" | "no_verified_result";

/** The gap as the report, the cards and the prompts state it. */
export type CriticalReadPriorWorkStatement =
  | CriticalReadPriorWorkGap
  | "result_discarded";

export interface CriticalReadAgentOutput {
  summary: string;
  items: string[];
  sourceLocators: string[];
  limitations: string[];
  scanObservations?: {
    abstractSignal: string;
    figureTableSignals: string[];
    openQuestions: string[];
  };
  researchQuestion?: {
    question: string;
    problem: string;
    setting: string;
    claimedGap: string;
    readerComparison: string;
  };
  methodChecks?: Array<{
    areaCode: CriticalReadMethodAreaCode;
    area: string;
    status: "supported" | "concern" | "unclear" | "not_applicable";
    finding: string;
    sourceLocator?: string;
  }>;
  methodComparison?: {
    agreements: string[];
    differences: string[];
    unresolved: string[];
  };
  provenance?: Array<{
    source: "paper_claim" | "agent_inference";
    text: string;
    sourceLocator?: string;
  }>;
  evidenceConclusion?: {
    supports: string[];
    doesNotSupport: string[];
    strongestResult: string;
    weakestResult: string;
    confidence: "high" | "medium" | "low" | "unclear";
  };
  authorComparison?: {
    authorConclusionStatus: "available" | "unavailable";
    unavailableReason?: string;
    agreements: string[];
    readerOmissions: string[];
    strongerAuthorClaims: string[];
    authorCaveats: string[];
    interpretiveDifferences: string[];
  };
  alternatives?: Array<{
    explanation: string;
    explainedResult: string;
    challengedAssumption: string;
    discriminatingExperiment: string;
    addressedByPaper: "yes" | "partly" | "no" | "unclear";
    sourceLocator?: string;
  }>;
  finalSynthesis?: {
    strongestSupportedClaim: string;
    keyResidualUncertainty: string;
    nextReadingOrExperiment: string;
  };
}

export interface CriticalReadStepState {
  id: CriticalReadStepID;
  title: string;
  instruction: string;
  requiresReaderInput: boolean;
  status: CriticalReadStepStatus;
  readerInput?: string;
  output?: CriticalReadAgentOutput;
  discovery?: DiscoveryResult;
  /**
   * Step 3 only. A failed search sets it, which lets the reader continue
   * without one. On a complete step it records that the reader did.
   */
  priorWorkGap?: CriticalReadPriorWorkGap;
  /**
   * Step 3 only. A revision removed an earlier search result, while Steps 4 to
   * 6 keep text that may refer to it.
   */
  priorWorkDiscarded?: boolean;
  completedAt?: string;
  staleReason?: string;
  orientation?: {
    extractionMode: "structured-captions" | "caption-text" | "text-only";
    notice: string;
    abstract?: string;
    sourceLocations: string[];
    captions: string[];
  };
}

export interface CriticalReadState {
  sourceSnapshot?: Required<
    import("../context/workflowSource").ReaderWorkflowSource
  >;
  schemaVersion: 1;
  itemID?: number;
  sessionID?: string;
  phase: "idle" | "active" | "complete";
  running: boolean;
  status: string;
  currentStep: CriticalReadStepID;
  steps: CriticalReadStepState[];
  reportMarkdown?: string;
  reportNoteItemID?: number;
  startedAt?: string;
  updatedAt: string;
}
