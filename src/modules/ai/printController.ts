import { isWorkspacePreparationError } from "../workspace/preparationError";
import { redactAbsolutePaths } from "../workspace/redaction";
import {
  assertRequestContextCurrent,
  type RequestContextSnapshot,
} from "../context/requestContext";
import { parseChatAnswer } from "../message/chatAnswer";
import type { ExecutionSettings } from "./executionSettings";
import { addMessage, setMessageContent } from "../components/ChatMessage";
import {
  getActiveReaderRunMode,
  isReaderRunTokenActive,
  markReaderRunFinished,
  markReaderRunStarted,
  type ReaderRunCompletionResult,
  type ReaderRunToken,
} from "./runPresentation";
import {
  finishRunAfterCleanup,
  settleLatePreparedRun,
  stopDetachedRunProcess,
} from "./runCompletion";
import {
  advanceRunProgress,
  claimPendingEngineCompletion,
  clearPendingEngineCompletion,
  failRunProgress,
  getPendingEngineCompletion,
  isPendingEngineCompletionCurrent,
  isReaderSessionTransitionActive,
  markPendingEnginePreparationSettled,
  persistRunFailure,
  registerPendingEngineCompletion,
  rememberLastEngineRequest,
  recoverLatePreparedRunStopFailure,
  startRunProgress,
} from "./runLifecycle";
import { classifyRunFailure, getEngineLabel } from "./runFailure";
import { getRunProgressState } from "./runProgress";
import { armRunTimeout, completeTimedOutRun } from "./runTimeout";
import { presentRunAnswer } from "../message/assistantOutput";
import { sessionHistoryService } from "../session/sessionHistoryService";
import { cleanupWorkspaceIfEnabled } from "../workspace/cleanup";
import type {
  WorkspaceRunResult,
  FailedWorkspaceRun,
  WorkspaceRunProgress,
} from "./workspaceRun";
import {
  confirmReaderRunProcessExit,
  isWorkspaceRunReservedForItem,
  resolveRunAnswer,
} from "./workspaceRun";
import type { RunProfile } from "./runProfile";
import type { StructuredOutputSchema } from "./structuredOutput";

const SOURCE_CHANGED_MESSAGE =
  "The PDF changed while this answer was generated. Its evidence needs review.";

declare const addon: any;

export interface PrintQuestion {
  itemID: number;
  sessionId: string;
  sessionTitle: string;
  paperTitle?: string;
  question: string;
  selectedText?: string;
  annotationIDs?: string[];
  resumeSessionId?: string;
  chatMessages: HTMLElement;
  streamingIndicator: HTMLElement;
  suppressChatMessages?: boolean;
  continuationToken?: ReaderRunToken;
  profile?: RunProfile;
  outputSchema?: StructuredOutputSchema;
  requestContext?: RequestContextSnapshot;
  executionSettings?: ExecutionSettings;
  turnId?: string;
  attemptId?: string;
  responseLength?: "short" | "default" | "detailed";
  onComplete?: (result: ReaderRunCompletionResult) => void | Promise<void>;
}

interface PrintEngine {
  mode: "claude_code" | "agy_cli";
  start(
    params: Omit<
      PrintQuestion,
      "sessionTitle" | "chatMessages" | "streamingIndicator"
    > & {
      title: string;
      shouldContinue(): boolean;
      onWorkspaceAllocated(path: string): void;
    },
  ): Promise<WorkspaceRunResult | FailedWorkspaceRun>;
  read(
    paths: Pick<
      WorkspaceRunResult,
      "outputPath" | "stderrPath" | "exitCodePath"
    >,
  ): Promise<
    WorkspaceRunProgress & {
      resumeSessionId?: string;
      structuredOutput?: boolean;
    }
  >;
  stop(params: {
    itemID: number;
    finishPresentation: boolean;
  }): Promise<unknown>;
  isActive(itemID: number): boolean;
  setState(itemID: number, state: { processId?: string }): void;
  clearState(itemID: number): void;
  clearPoller(itemID: number): void;
  clearOwnedPoller(
    itemID: number,
    poller: ReturnType<typeof setInterval>,
  ): void;
  pollers(): Map<number, ReturnType<typeof setInterval>> | undefined;
}

/** Shared lifecycle for file-polled CLI print runs. Each engine owns its
 * command, result decoder, pollers, and per-paper process state. */
export async function handlePrintQuestion(
  params: PrintQuestion,
  engine: PrintEngine,
) {
  const { mode } = engine;
  const label = getEngineLabel(mode);
  const profile = params.profile || "chat";
  const continuingParent = Boolean(
    params.continuationToken &&
      isReaderRunTokenActive(params.itemID, params.continuationToken),
  );
  if (params.continuationToken && !continuingParent) {
    const assistantText = `The previous ${label} run is no longer active, so this follow-up was not started.`;
    if (!params.suppressChatMessages) {
      addMessage(params.chatMessages, assistantText, "ai");
    }
    params.streamingIndicator.style.display = "none";
    await params.onComplete?.({ success: false, assistantText });
    return;
  }
  if (
    engine.isActive(params.itemID) ||
    ((getActiveReaderRunMode(params.itemID) ||
      getPendingEngineCompletion(params.itemID)) &&
      !continuingParent) ||
    (isWorkspaceRunReservedForItem(params.itemID) && !continuingParent) ||
    (isReaderSessionTransitionActive(params.itemID) && !continuingParent)
  ) {
    const assistantText = `${label} is already active for this paper. Wait for it to finish before starting another request.`;
    if (!params.suppressChatMessages) {
      addMessage(params.chatMessages, assistantText, "ai");
    }
    params.streamingIndicator.style.display = "none";
    await params.onComplete?.({
      success: false,
      assistantText,
    });
    return;
  }

  if (!params.suppressChatMessages) {
    rememberLastEngineRequest(params.itemID, {
      mode,
      sessionId: params.sessionId,
      sessionTitle: params.sessionTitle,
      paperTitle: params.paperTitle,
      question: params.question,
      requestContext: params.requestContext,
      executionSettings: params.executionSettings,
      turnId: params.turnId,
      attemptId: params.attemptId,
      responseLength: params.responseLength,
      selectedText: params.selectedText,
      annotationIDs: params.annotationIDs,
      resumeSessionId: params.resumeSessionId,
    });
  }

  const runToken = markReaderRunStarted(params.itemID, mode);
  startRunProgress(params.itemID, mode, runToken, params.sessionId, {
    quiet: params.suppressChatMessages,
  });
  let assistantMessage: HTMLElement | null | undefined = null;
  const pendingCompletion = {
    sessionId: params.sessionId,
    paperTitle: params.paperTitle,
    turnId: params.turnId,
    attemptId: params.attemptId,
    mode,
    token: runToken,
    retryable: !params.suppressChatMessages,
    onComplete: params.onComplete,
    workspacePath: undefined as string | undefined,
    cancelTimeout: undefined as (() => void) | undefined,
    rearmTimeout: undefined as (() => void) | undefined,
    cleanupClaimed: false,
    terminalClaim: undefined as "controller" | "cancel" | "timeout" | undefined,
    preparationSettled: false,
    terminalSettled: false,
  };
  registerPendingEngineCompletion(params.itemID, pendingCompletion);
  const armTimeout = (minimumDelayMs = 0) =>
    armRunTimeout({
      itemID: params.itemID,
      minimumDelayMs,
      shouldTimeout: () => isReaderRunTokenActive(params.itemID, runToken),
      onTimeout: async () => {
        await completeTimedOutRun({
          itemID: params.itemID,
          sessionId: params.sessionId,
          sessionTitle: params.sessionTitle,
          paperTitle: params.paperTitle,
          engine: mode,
          engineLabel: label,
          token: runToken,
          workspacePath: pendingCompletion.workspacePath,
          suppressMessage: params.suppressChatMessages,
          stop: async () => {
            await engine.stop({
              itemID: params.itemID,
              finishPresentation: false,
            });
          },
          onMessage: (message) => {
            if (assistantMessage) {
              setMessageContent(assistantMessage, message, "ai");
            }
            params.streamingIndicator.style.display = "none";
          },
          onComplete: params.onComplete,
        });
      },
    });
  const cancelTimeout = armTimeout();
  pendingCompletion.cancelTimeout = cancelTimeout;
  pendingCompletion.rearmTimeout = () => {
    pendingCompletion.cancelTimeout = armTimeout(5_000);
  };

  let preparingWorkspacePath: string | undefined;
  const prepare = async () => {
    if (params.turnId && params.attemptId)
      await sessionHistoryService.updateAttempt({
        itemID: params.itemID,
        paperTitle: params.paperTitle || params.sessionTitle,
        turnId: params.turnId,
        attemptId: params.attemptId,
        state: "running",
      });
    return engine.start({
      itemID: params.itemID,
      title: params.paperTitle || params.sessionTitle,
      paperTitle: params.paperTitle,
      requestContext: params.requestContext,
      executionSettings: params.executionSettings,
      responseLength: params.responseLength,
      shouldContinue: () =>
        !addon.data.shuttingDown &&
        isReaderRunTokenActive(params.itemID, runToken) &&
        !getPendingEngineCompletion(params.itemID)?.terminalClaim,
      onWorkspaceAllocated: (path) => {
        preparingWorkspacePath = path;
      },
      sessionId: params.sessionId,
      question: params.question,
      selectedText: params.selectedText,
      annotationIDs: params.annotationIDs,
      resumeSessionId: params.resumeSessionId,
      profile,
      outputSchema: params.outputSchema,
    });
  };
  const result = await prepare().catch(async (error) => {
    cancelTimeout();
    if (preparingWorkspacePath)
      await cleanupWorkspaceIfEnabled(preparingWorkspacePath);
    if (!isReaderRunTokenActive(params.itemID, runToken)) {
      markPendingEnginePreparationSettled(params.itemID, runToken);
      return undefined;
    }
    if (!claimPendingEngineCompletion(params.itemID, runToken, "controller")) {
      return undefined;
    }
    markPendingEnginePreparationSettled(params.itemID, runToken);
    const detail = error instanceof Error ? error.message : String(error);
    const failedProgress = failRunProgress({
      itemID: params.itemID,
      engine: mode,
      token: runToken,
      rawError: detail,
      source: "workspace",
      recoveryMessage: isWorkspacePreparationError(error)
        ? redactAbsolutePaths(error.message)
        : undefined,
      canRetry: !params.suppressChatMessages,
    });
    const assistantText =
      failedProgress?.failure?.userMessage ?? `${label} run failed.`;
    try {
      await sessionHistoryService
        .persistAssistantTurn({
          turnId: params.turnId,
          attemptId: params.attemptId,
          requestContext: params.requestContext,
          executionSettings: params.executionSettings,
          responseLength: params.responseLength,
          itemID: params.itemID,
          sessionId: params.sessionId,
          mode,
          paperTitle: params.paperTitle || params.sessionTitle,
          assistantText,
          success: false,
          rawEvent: detail,
          suppressMessage: params.suppressChatMessages,
          updateResumeMetadata: profile === "chat",
        })
        .catch(() => undefined);
      if (!params.suppressChatMessages) {
        addMessage(params.chatMessages, assistantText, "ai");
      }
      await params.onComplete?.({ success: false, assistantText });
    } finally {
      params.streamingIndicator.style.display = "none";
      clearPendingEngineCompletion(params.itemID, runToken);
      markReaderRunFinished(params.itemID, runToken);
    }
    return undefined;
  });

  if (!result) return;
  if (result.ok) params.requestContext ??= result.requestContext;

  pendingCompletion.workspacePath = result.workspacePath;

  if (!isReaderRunTokenActive(params.itemID, runToken)) {
    cancelTimeout();
    await settleLatePreparedRun({
      stop: () =>
        result.ok
          ? stopDetachedRunProcess(result.processId, { requireProcessId: true })
          : undefined,
      cleanup: () =>
        isPendingEngineCompletionCurrent(params.itemID, runToken) &&
        !pendingCompletion.cleanupClaimed
          ? cleanupWorkspaceIfEnabled(result.workspacePath)
          : undefined,
      settle: () => {
        params.streamingIndicator.style.display = "none";
        markPendingEnginePreparationSettled(params.itemID, runToken);
      },
      onStopFailure: (error) => {
        if (result.ok) {
          engine.setState(params.itemID, {
            processId: result.processId,
          });
        }
        recoverLatePreparedRunStopFailure({
          itemID: params.itemID,
          engine: mode,
          token: runToken,
          processId: result.ok ? result.processId : undefined,
          rawError: `Paper Pilot could not confirm late ${label} process termination: ${error instanceof Error ? error.message : String(error)}`,
        });
        addon.data.ztoolkit?.log(
          `Paper Pilot ${label} late-run termination failed:`,
          error,
        );
      },
      onCleanupFailure: (error) =>
        addon.data.ztoolkit?.log(
          `Paper Pilot ${label} late-run cleanup failed:`,
          error,
        ),
    });
    return;
  }
  markPendingEnginePreparationSettled(params.itemID, runToken);

  if (!result.ok) {
    cancelTimeout();
    if (!claimPendingEngineCompletion(params.itemID, runToken, "controller")) {
      return;
    }
    let failureMessage = `${label} could not start this run.`;
    try {
      await finishRunAfterCleanup({
        prepare: async () => {
          const failure = await persistRunFailure({
            itemID: params.itemID,
            sessionId: params.sessionId,
            sessionTitle: params.sessionTitle,
            paperTitle: params.paperTitle,
            engine: mode,
            token: runToken,
            rawError: result.error,
            source: "spawn",
            suppressMessage: params.suppressChatMessages,
          });
          failureMessage = failure.userMessage;
          if (!params.suppressChatMessages) {
            addMessage(params.chatMessages, failureMessage, "ai");
          }
          params.streamingIndicator.style.display = "none";
        },
        cleanup: () => cleanupWorkspaceIfEnabled(result.workspacePath),
        shouldComplete: () => isReaderRunTokenActive(params.itemID, runToken),
        complete: () =>
          params.onComplete?.({
            success: false,
            assistantText: failureMessage,
            continuationToken: runToken,
          }),
        incomplete: () =>
          params.onComplete?.({
            success: false,
            assistantText: `${label} could not finalize this run.`,
          }),
        finalize: () => {
          clearPendingEngineCompletion(params.itemID, runToken);
          markReaderRunFinished(params.itemID, runToken);
        },
      });
    } catch {
      if (!params.suppressChatMessages) {
        addMessage(
          params.chatMessages,
          `${label} could not finalize this run.`,
          "ai",
        );
      }
    }
    return;
  }

  assistantMessage = params.suppressChatMessages
    ? undefined
    : addMessage(params.chatMessages, `Starting ${label} run…`, "ai");
  engine.clearPoller(params.itemID);
  engine.setState(params.itemID, {
    processId: result.processId,
  });
  advanceRunProgress(params.itemID, runToken, {
    type: "spawned",
    processId: result.processId,
  });
  // A slow read must not overlap the next tick: a tick that resumes after
  // another tick completed the run would write a stale running state.
  let progressReadInFlight = false;
  const poller = setInterval(async () => {
    if (progressReadInFlight) return;
    progressReadInFlight = true;
    let progress: Awaited<ReturnType<typeof engine.read>>;
    try {
      progress = await engine.read({
        outputPath: result.outputPath,
        stderrPath: result.stderrPath,
        exitCodePath: result.exitCodePath,
      });
    } finally {
      progressReadInFlight = false;
    }

    // Shutdown clears pending completions; a poller whose run lost both its
    // token and its pending entry can never finish, so it stops itself.
    if (!isReaderRunTokenActive(params.itemID, runToken)) {
      if (!isPendingEngineCompletionCurrent(params.itemID, runToken))
        engine.clearOwnedPoller(params.itemID, poller);
      return;
    }
    // Completion, Stop, and shutdown unregister the poller first.
    if (engine.pollers()?.get(params.itemID) !== poller) {
      clearInterval(poller);
      return;
    }

    if (!progress.completed) {
      if (assistantMessage) {
        const partial =
          progress.structuredOutput && progress.parsedOutput
            ? profile === "chat"
              ? parseChatAnswer(progress.parsedOutput, { partial: true })
                  .answerMarkdown
              : progress.parsedOutput
            : "";
        if (partial && result.timings && !result.timings.firstAssistantAt)
          result.timings.firstAssistantAt = Date.now();
        setMessageContent(
          assistantMessage,
          partial || `Running ${label}…`,
          "ai",
          { streaming: true },
        );
      }
      return;
    }

    if (!claimPendingEngineCompletion(params.itemID, runToken, "controller")) {
      if (!isPendingEngineCompletionCurrent(params.itemID, runToken))
        engine.clearOwnedPoller(params.itemID, poller);
      return;
    }

    if (
      !(await confirmReaderRunProcessExit({
        itemID: params.itemID,
        mode,
        token: runToken,
        progress,
        processId: result.processId,
      }))
    )
      return;

    engine.setState(params.itemID, {});
    engine.clearPoller(params.itemID);
    advanceRunProgress(params.itemID, runToken, { type: "finishing" });

    const rawAssistantText =
      progress.parsedOutput ||
      `${label} ran successfully, but returned no assistant message.`;
    const parsedAnswer = resolveRunAnswer({
      profile,
      parsedOutput: progress.parsedOutput || "",
      exitCode: progress.exitCode,
      providerFailed: progress.providerFailed,
      allowedSourceIDs: new Set(
        result.requestContext ? [result.requestContext.sourceID] : [],
      ),
    });
    let success = parsedAnswer.success;
    let sourceChanged = false;
    if (success && result.requestContext) {
      try {
        await assertRequestContextCurrent(result.requestContext);
      } catch {
        sourceChanged = true;
        success = false;
      }
    }
    if (result.timings) {
      result.timings.finishedAt = Date.now();
      if (progress.parsedOutput && !result.timings.firstAssistantAt)
        result.timings.firstAssistantAt = result.timings.finishedAt;
    }
    const terminalFailure = success
      ? undefined
      : sourceChanged
        ? classifyRunFailure({
            engine: mode,
            rawError: progress.diagnosticOutput || "",
            source: "workspace",
            recoveryMessage: SOURCE_CHANGED_MESSAGE,
          })
        : classifyRunFailure({
            engine: mode,
            rawError: progress.diagnosticOutput || rawAssistantText,
            source: parsedAnswer.invalidAnswer ? "response" : "process_exit",
          });
    let assistantText = success
      ? presentRunAnswer(parsedAnswer.answerMarkdown, profile)
      : (terminalFailure?.userMessage ?? `${label} run failed.`);

    if (sourceChanged)
      assistantText = `${presentRunAnswer(parsedAnswer.answerMarkdown, profile)}\n\n${SOURCE_CHANGED_MESSAGE}`;
    if (assistantMessage) {
      setMessageContent(assistantMessage, assistantText, "ai");
    }

    try {
      await finishRunAfterCleanup({
        prepare: async () => {
          if (params.turnId && params.attemptId)
            await sessionHistoryService.updateAttempt({
              itemID: params.itemID,
              paperTitle: params.paperTitle || params.sessionTitle,
              turnId: params.turnId,
              attemptId: params.attemptId,
              state: "finishing",
            });
          await sessionHistoryService.persistAssistantTurn({
            turnId: params.turnId,
            attemptId: params.attemptId,
            requestContext: params.requestContext,
            executionSettings: params.executionSettings,
            responseLength: params.responseLength,
            itemID: params.itemID,
            sessionId: params.sessionId,
            mode,
            paperTitle: params.paperTitle || params.sessionTitle,
            assistantText,
            success,
            citationCandidates: parsedAnswer.citationCandidates,
            // The full event stream holds paper text and tool output; keep
            // only failure diagnostics, as the Codex controller does.
            rawEvent: success
              ? undefined
              : terminalFailure?.rawError ||
                progress.diagnosticOutput ||
                rawAssistantText,
            resumeSessionId: progress.resumeSessionId,
            suppressMessage: params.suppressChatMessages,
            updateResumeMetadata: profile === "chat",
          });
          if (isPendingEngineCompletionCurrent(params.itemID, runToken)) {
            engine.clearState(params.itemID);
          }
          params.streamingIndicator.style.display = "none";
          if (result.timings) result.timings.persistedAt = Date.now();
        },
        cleanup: () => cleanupWorkspaceIfEnabled(result.workspacePath),
        shouldComplete: () =>
          isReaderRunTokenActive(params.itemID, runToken) &&
          isPendingEngineCompletionCurrent(params.itemID, runToken),
        complete: () =>
          params.onComplete?.({
            success,
            assistantText,
            timings: result.timings,
            requestContext: result.requestContext,
            continuationToken: runToken,
          }),
        incomplete: (error) => {
          const failedProgress = failRunProgress({
            itemID: params.itemID,
            engine: mode,
            token: runToken,
            rawError:
              error instanceof Error ? error.message : String(error || ""),
            source: "process_exit",
            canRetry: !params.suppressChatMessages,
          });
          assistantText =
            failedProgress?.failure?.userMessage ?? `${label} run failed.`;
          return params.onComplete?.({
            success: false,
            assistantText,
          });
        },
        finalize: () => {
          cancelTimeout();
          if (isPendingEngineCompletionCurrent(params.itemID, runToken)) {
            if (success) {
              if (getRunProgressState(params.itemID)?.phase !== "failed") {
                advanceRunProgress(params.itemID, runToken, {
                  type: "completed",
                });
              }
            } else {
              failRunProgress({
                itemID: params.itemID,
                engine: mode,
                token: runToken,
                rawError:
                  terminalFailure?.rawError ||
                  progress.diagnosticOutput ||
                  rawAssistantText,
                source: "process_exit",
                canRetry: !params.suppressChatMessages,
              });
            }
            clearPendingEngineCompletion(params.itemID, runToken);
            engine.clearState(params.itemID);
          }
          markReaderRunFinished(params.itemID, runToken);
        },
      });
    } catch {
      if (!params.suppressChatMessages) {
        addMessage(
          params.chatMessages,
          `${label} could not finalize this run.`,
          "ai",
        );
      }
    }
  }, 800);

  engine.pollers()?.set(params.itemID, poller);
}
