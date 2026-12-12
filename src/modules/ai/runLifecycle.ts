import { sessionHistoryService } from "../session/sessionHistoryService";
import { createPDFReadController } from "../tools/pdfReadDeadline";
import {
  classifyRunFailure,
  getEngineLabel,
  type RunFailureSource,
} from "./runFailure";
import {
  notifyReaderPaneStateChanged,
  restoreReaderRunOwnership,
  type ReaderRunCompletionResult,
  type ReaderRunToken,
} from "./runPresentation";
import {
  createRunProgressState,
  getRunProgressState,
  setRunProgressState,
  transitionRunProgress,
  type RunProgressState,
} from "./runProgress";
import type { EngineMode } from "./types";

declare const addon: any;

export interface LastEngineRequest {
  mode: EngineMode;
  sessionId: string;
  sessionTitle: string;
  paperTitle?: string;
  question: string;
  selectedText?: string;
  annotationIDs?: string[];
  useResume?: boolean;
  resumeSessionId?: string;
  requestContext?: import("../context/requestContext").RequestContextSnapshot;
  executionSettings?: import("./executionSettings").ExecutionSettings;
  turnId?: string;
  attemptId?: string;
  responseLength?: "short" | "default" | "detailed";
}

export interface PendingEngineCompletion {
  sessionId?: string;
  paperTitle?: string;
  turnId?: string;
  attemptId?: string;
  mode: EngineMode;
  token: ReaderRunToken;
  workspacePath?: string;
  retryable: boolean;
  cancelTimeout?: () => void;
  rearmTimeout?: () => void;
  onComplete?: (result: ReaderRunCompletionResult) => void | Promise<void>;
  terminalClaim?: "controller" | "cancel" | "timeout";
  cleanupClaimed?: boolean;
  preparationSettled?: boolean;
  terminalSettled?: boolean;
}

function pendingCompletions(): Map<number, PendingEngineCompletion> {
  return (addon.data.pendingEngineCompletions ??= new Map()) as Map<
    number,
    PendingEngineCompletion
  >;
}

type ReaderLifecycleClaimKind =
  | "chat_admission"
  | "direct_workspace"
  | "retry"
  | "session";

export interface ReaderLifecycleClaim {
  kind: ReaderLifecycleClaimKind;
  token: symbol;
  mode?: EngineMode;
  processId?: string;
  cancelRequested?: boolean;
  preparationController?: AbortController;
}

function readerLifecycleClaims(): Map<number, ReaderLifecycleClaim> {
  return (addon.data.readerLifecycleClaims ??= new Map()) as Map<
    number,
    ReaderLifecycleClaim
  >;
}

function claimReaderLifecycle(
  itemID: number,
  kind: ReaderLifecycleClaimKind,
): symbol | undefined {
  if (addon.data.shuttingDown || readerLifecycleClaims().has(itemID))
    return undefined;
  const token = Symbol(`${itemID}:${kind}`);
  readerLifecycleClaims().set(itemID, { kind, token });
  return token;
}

function releaseReaderLifecycle(itemID: number, token: symbol): void {
  if (readerLifecycleClaims().get(itemID)?.token === token) {
    readerLifecycleClaims().delete(itemID);
  }
}

function hasReaderLifecycleClaim(
  itemID: number,
  kind: ReaderLifecycleClaimKind,
): boolean {
  return readerLifecycleClaims().get(itemID)?.kind === kind;
}

export function claimRetryEngineRequest(itemID: number): symbol | undefined {
  return claimReaderLifecycle(itemID, "retry");
}

export function claimChatEngineRequest(itemID: number): symbol | undefined {
  return claimReaderLifecycle(itemID, "chat_admission");
}

export function releaseChatEngineRequest(itemID: number, token: symbol): void {
  releaseReaderLifecycle(itemID, token);
  notifyReaderPaneStateChanged(itemID);
}

/** Only read-only lookups may be abandoned. Admitted writes must still settle. */
export function chatPreparationSignal(itemID: number, token: symbol) {
  const claim = readerLifecycleClaims().get(itemID);
  if (claim?.kind !== "chat_admission" || claim.token !== token)
    throw new Error("Chat preparation is no longer current.");
  claim.preparationController ??= createPDFReadController();
  if (claim.cancelRequested) claim.preparationController.abort();
  return claim.preparationController.signal;
}

export function requestChatPreparationCancellation(itemID: number): boolean {
  const claim = readerLifecycleClaims().get(itemID);
  if (claim?.kind !== "chat_admission") return false;
  claim.cancelRequested = true;
  claim.preparationController?.abort();
  notifyReaderPaneStateChanged(itemID);
  return true;
}

export function isChatPreparationCancelled(itemID: number): boolean {
  const claim = readerLifecycleClaims().get(itemID);
  return claim?.kind === "chat_admission" && claim.cancelRequested === true;
}

export function isChatEngineRequestPending(itemID: number): boolean {
  return hasReaderLifecycleClaim(itemID, "chat_admission");
}

export function isReaderLifecycleClaimActive(itemID: number): boolean {
  return readerLifecycleClaims().has(itemID);
}

export function releaseRetryEngineRequest(itemID: number, token: symbol): void {
  releaseOwnedClaimAndNotify(itemID, token);
}

/**
 * Busy-gated controls (Workbench, highlighting, prior-work search, Critical
 * Read) re-enable on a pane event. A release that emits none, such as a
 * deferred cleanup after Cancel, would leave them disabled.
 */
function releaseOwnedClaimAndNotify(itemID: number, token: symbol) {
  const owned = readerLifecycleClaims().get(itemID)?.token === token;
  releaseReaderLifecycle(itemID, token);
  if (owned) notifyReaderPaneStateChanged(itemID);
}

export function isRetryEngineRequestPending(itemID: number): boolean {
  return hasReaderLifecycleClaim(itemID, "retry");
}

export function claimDirectWorkspaceRun(itemID: number): symbol | undefined {
  return claimReaderLifecycle(itemID, "direct_workspace");
}

/** Capture the claim before asynchronous preparation; shutdown can still see a late PID. */
export function directWorkspaceRunOwner(itemID: number, token: symbol) {
  const data = addon.data;
  const claim = readerLifecycleClaims().get(itemID);
  if (!claim || claim.kind !== "direct_workspace" || claim.token !== token) {
    throw new Error("Workspace run reservation is no longer current.");
  }
  return {
    isShuttingDown: () => Boolean(data.shuttingDown),
    registerProcess: (mode: EngineMode, processId?: string) => {
      claim.mode = mode;
      claim.processId = processId;
    },
  };
}

export function releaseDirectWorkspaceRun(itemID: number, token: symbol): void {
  releaseOwnedClaimAndNotify(itemID, token);
}

export function isDirectWorkspaceRunClaimed(itemID: number): boolean {
  return hasReaderLifecycleClaim(itemID, "direct_workspace");
}

export function isDirectWorkspaceRunClaimCurrent(
  itemID: number,
  token: symbol,
): boolean {
  const claim = readerLifecycleClaims().get(itemID);
  return claim?.kind === "direct_workspace" && claim.token === token;
}

export function claimReaderSessionTransition(
  itemID: number,
): symbol | undefined {
  return claimReaderLifecycle(itemID, "session");
}

export function releaseReaderSessionTransition(
  itemID: number,
  token: symbol,
): void {
  // Open, New, and Delete re-render the pane while they still hold the
  // claim, so the busy-gated controls need the release event to re-enable.
  releaseOwnedClaimAndNotify(itemID, token);
}

export function isReaderSessionTransitionActive(itemID: number): boolean {
  return hasReaderLifecycleClaim(itemID, "session");
}

export function rememberLastEngineRequest(
  itemID: number,
  request: LastEngineRequest,
): void {
  (addon.data.lastEngineRequests ??= new Map()).set(itemID, request);
}

export function getLastEngineRequest(
  itemID: number,
): LastEngineRequest | undefined {
  return addon.data.lastEngineRequests?.get(itemID);
}

export function hasLastEngineRequest(itemID: number): boolean {
  return Boolean(getLastEngineRequest(itemID));
}

export function registerPendingEngineCompletion(
  itemID: number,
  completion: PendingEngineCompletion,
): void {
  pendingCompletions().set(itemID, completion);
}

export function getPendingEngineCompletion(
  itemID: number,
): PendingEngineCompletion | undefined {
  return pendingCompletions().get(itemID);
}

export function clearPendingEngineCompletion(
  itemID: number,
  token: ReaderRunToken,
): void {
  if (pendingCompletions().get(itemID)?.token === token) {
    pendingCompletions().delete(itemID);
    notifyReaderPaneStateChanged(itemID);
  }
}

export function isPendingEngineCompletionCurrent(
  itemID: number,
  token: ReaderRunToken,
): boolean {
  return getPendingEngineCompletion(itemID)?.token === token;
}

export function claimPendingEngineCompletion(
  itemID: number,
  token: ReaderRunToken,
  claim: NonNullable<PendingEngineCompletion["terminalClaim"]>,
): PendingEngineCompletion | undefined {
  const pending = getPendingEngineCompletion(itemID);
  if (!pending || pending.token !== token || pending.terminalClaim) {
    return undefined;
  }
  pending.terminalClaim = claim;
  notifyReaderPaneStateChanged(itemID);
  return pending;
}

export function releasePendingEngineCompletionClaim(
  itemID: number,
  token: ReaderRunToken,
  claim: NonNullable<PendingEngineCompletion["terminalClaim"]>,
): void {
  const pending = getPendingEngineCompletion(itemID);
  if (
    pending?.token === token &&
    pending.terminalClaim === claim &&
    !pending.terminalSettled
  ) {
    pending.terminalClaim = undefined;
  }
}

export function markPendingEnginePreparationSettled(
  itemID: number,
  token: ReaderRunToken,
): void {
  const pending = getPendingEngineCompletion(itemID);
  if (!pending || pending.token !== token) return;
  pending.preparationSettled = true;
  if (pending.terminalSettled) {
    pendingCompletions().delete(itemID);
    notifyReaderPaneStateChanged(itemID);
  }
}

export function markPendingEngineTerminalSettled(
  itemID: number,
  token: ReaderRunToken,
): void {
  const pending = getPendingEngineCompletion(itemID);
  if (!pending || pending.token !== token) return;
  pending.terminalSettled = true;
  if (pending.preparationSettled) {
    pendingCompletions().delete(itemID);
    notifyReaderPaneStateChanged(itemID);
  }
}

export function startRunProgress(
  itemID: number,
  engine: EngineMode,
  token: ReaderRunToken,
  sessionId?: string,
  options: { quiet?: boolean } = {},
): RunProgressState {
  const state = createRunProgressState({
    itemID,
    engine,
    token,
    sessionId,
    quiet: options.quiet,
  });
  setRunProgressState(state);
  notifyReaderPaneStateChanged(itemID);
  return state;
}

export function advanceRunProgress(
  itemID: number,
  token: ReaderRunToken,
  event:
    | { type: "spawned"; processId?: string }
    | { type: "finishing" }
    | { type: "completed" }
    | { type: "cancelled"; canRetry?: boolean },
): RunProgressState | undefined {
  const current = getRunProgressState(itemID);
  if (!current || current.token !== token) return undefined;
  const next = transitionRunProgress(current, {
    ...event,
    at: Date.now(),
    ...(event.type === "cancelled"
      ? { canRetry: event.canRetry ?? hasLastEngineRequest(itemID) }
      : {}),
  });
  setRunProgressState(next);
  notifyReaderPaneStateChanged(itemID);
  return next;
}

export function failRunProgress(params: {
  itemID: number;
  engine: EngineMode;
  token: ReaderRunToken;
  rawError: string;
  source: RunFailureSource;
  recoveryMessage?: string;
  canRetry?: boolean;
}): RunProgressState | undefined {
  const current =
    getRunProgressState(params.itemID) ??
    createRunProgressState({
      itemID: params.itemID,
      engine: params.engine,
      token: params.token,
    });
  if (current.token !== params.token) return undefined;
  const failure = classifyRunFailure(params);
  const next = transitionRunProgress(current, {
    type: "failed",
    at: Date.now(),
    failure,
    canRetry: params.canRetry ?? hasLastEngineRequest(params.itemID),
  });
  setRunProgressState(next);
  notifyReaderPaneStateChanged(params.itemID);
  return next;
}

export function reportRunStopFailure(params: {
  itemID: number;
  engine: EngineMode;
  token: ReaderRunToken;
  rawError: string;
}): RunProgressState | undefined {
  const current = getRunProgressState(params.itemID);
  if (!current || current.token !== params.token) return undefined;
  const failure = {
    kind: "unknown" as const,
    engine: params.engine,
    userMessage: `${getEngineLabel(params.engine)} could not be stopped. Try Cancel again before starting or changing sessions.`,
    rawError: params.rawError,
  };
  const next = {
    ...current,
    updatedAt: Date.now(),
    failure,
    canRetry: false,
  };
  setRunProgressState(next);
  notifyReaderPaneStateChanged(params.itemID);
  return next;
}

export function recoverLatePreparedRunStopFailure(params: {
  itemID: number;
  engine: EngineMode;
  token: ReaderRunToken;
  processId?: string;
  rawError: string;
}): RunProgressState | undefined {
  const pending = getPendingEngineCompletion(params.itemID);
  const current = getRunProgressState(params.itemID);
  if (
    !pending ||
    pending.token !== params.token ||
    !current ||
    current.token !== params.token
  ) {
    return undefined;
  }

  pending.terminalClaim = undefined;
  pending.terminalSettled = false;
  pending.preparationSettled = true;
  restoreReaderRunOwnership(params.itemID, params.engine, params.token);

  const next: RunProgressState = {
    ...current,
    phase: "running",
    updatedAt: Date.now(),
    processId: params.processId,
    failure: {
      kind: "unknown",
      engine: params.engine,
      userMessage: `${getEngineLabel(params.engine)} could not be stopped. Try Cancel again or restart Zotero before starting or changing sessions.`,
      rawError: params.rawError,
    },
    canRetry: false,
  };
  setRunProgressState(next);
  notifyReaderPaneStateChanged(params.itemID);
  return next;
}

export async function persistRunFailure(params: {
  itemID: number;
  sessionId: string;
  sessionTitle: string;
  paperTitle?: string;
  engine: EngineMode;
  token: ReaderRunToken;
  rawError: string;
  source: RunFailureSource;
  suppressMessage?: boolean;
}) {
  const state = failRunProgress({
    ...params,
    canRetry: !params.suppressMessage,
  });
  const failure =
    state?.failure ??
    classifyRunFailure({
      engine: params.engine,
      rawError: params.rawError,
      source: params.source,
    });
  await sessionHistoryService.persistAssistantTurn({
    itemID: params.itemID,
    sessionId: params.sessionId,
    mode: params.engine,
    paperTitle: params.paperTitle || params.sessionTitle,
    assistantText: failure.userMessage,
    success: false,
    rawEvent: failure.rawError,
    suppressMessage: params.suppressMessage,
    updateResumeMetadata: !params.suppressMessage,
    turnId: getPendingEngineCompletion(params.itemID)?.turnId,
    attemptId: getPendingEngineCompletion(params.itemID)?.attemptId,
  });
  return failure;
}
