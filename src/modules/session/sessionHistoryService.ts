import { sessionIDKey } from "./providerBinding";
import {
  captureSessionSnapshot,
  applySessionSnapshot,
  clearSessionWorkflowState,
  hasEmptyWorkbench,
} from "./sessionSnapshot";
import {
  sessionHistoryRepository,
  SessionHistoryRepository,
} from "./sessionHistoryRepository";
import { sessionStore } from "./sessionStore";
import { messageStore } from "../message/messageStore";
import type { EngineMode } from "../ai/types";
import { buildSessionTitle } from "./sessionTitle";
import { sanitizeAssistantText } from "../message/assistantOutput";
import type { MessageRecord } from "../message/types";
import type { ExecutionSettings } from "../ai/executionSettings";
import type { RequestContextSnapshot } from "../context/requestContext";
import {
  parseChatAnswer,
  type ChatCitationCandidate,
} from "../message/chatAnswer";
import { verifyChatCitations } from "../message/chatCitations";
import {
  cloneChatValue,
  isTerminalAttempt,
  type ChatAttemptState,
  type ChatRequestSnapshot,
  type ChatResponseLength,
} from "../message/chatTypes";
import { buildSessionContinuity } from "./continuity";
import {
  compactChatDrawings,
  readingMessageText,
  readingSearchExcerpt,
} from "./readingText";
import {
  matchesConversationSource,
  type ConversationSource,
} from "./sourceScope";
import { isLikelySilentToolMessage } from "./silentTurnFilter";
import { resolveSessionHistoryPrefs } from "./historyPrefs";
import { getPref } from "../../utils/prefs";
import {
  redactAbsolutePaths,
  redactPersistenceFields,
} from "../workspace/redaction";

declare const addon: { data: { currentSessionId?: string } } | undefined;

export interface SessionHistoryServiceOptions {
  repository?: SessionHistoryRepository;
  now?: () => Date;
}

function getAddonData() {
  const bundledData = typeof addon !== "undefined" ? addon?.data : undefined;
  const globalData = (
    globalThis as typeof globalThis & {
      addon?: { data: { currentSessionId?: string } };
    }
  ).addon?.data;
  return bundledData || globalData;
}

function trimSessionTitle(title: string) {
  return title.trim();
}

/** A snapshot prepared under an earlier privacy setting must not be written
 * after the user changes how much history to keep. */
function historyWritePolicy() {
  const prefs = resolveSessionHistoryPrefs();
  const redactPaths = getPref("privacyRedactLocalFilePaths");
  return {
    prefs,
    shouldSave: () =>
      prefs.persistHistory &&
      prefs.mode === resolveSessionHistoryPrefs().mode &&
      redactPaths === getPref("privacyRedactLocalFilePaths"),
  };
}

function buildAssistantMessageRecord(params: {
  sessionId: string;
  createdAt: string;
  assistantText: string;
  mode: EngineMode;
  success: boolean;
  rawEvent?: string;
  index: number;
}): MessageRecord {
  return {
    id: `${params.sessionId}-${Date.parse(params.createdAt)}-${params.index}`,
    role: "assistant",
    text: sanitizeAssistantText(params.assistantText),
    createdAt: params.createdAt,
    sourceMode: params.mode,
    status: params.success ? "done" : "error",
    ...(params.rawEvent
      ? {
          rawEvent: getPref("privacyRedactLocalFilePaths")
            ? redactAbsolutePaths(boundRawEvent(params.rawEvent))
            : boundRawEvent(params.rawEvent),
        }
      : {}),
  };
}

/** Failure diagnostics are kept as a bounded tail, never a whole stream. */
const MAX_PERSISTED_RAW_EVENT_CHARACTERS = 4_000;

function boundRawEvent(rawEvent: string) {
  return rawEvent.length > MAX_PERSISTED_RAW_EVENT_CHARACTERS
    ? `…${rawEvent.slice(-MAX_PERSISTED_RAW_EVENT_CHARACTERS)}`
    : rawEvent;
}

function applyResumeMetadata<
  T extends {
    lastCodexSessionID?: string;
    lastClaudeSessionID?: string;
    lastAgySessionID?: string;
  },
>(
  target: T,
  params: {
    mode: EngineMode;
    success: boolean;
    resumeSessionId?: string;
  },
) {
  const realID =
    params.resumeSessionId &&
    !["last", "latest"].includes(params.resumeSessionId) &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{3,255}$/.test(params.resumeSessionId)
      ? params.resumeSessionId
      : undefined;
  const key = sessionIDKey[params.mode];
  if (!params.success || !realID) delete target[key];
  else target[key] = realID;
}

function shouldPreserveSessionTitle(
  sessionTitle: string | undefined,
  createdAt: string,
  paperTitle: string,
  persistedTitle?: string,
) {
  const trimmedSessionTitle = trimSessionTitle(sessionTitle || "");
  if (!trimmedSessionTitle) {
    return false;
  }

  if (trimmedSessionTitle === trimSessionTitle(persistedTitle || "")) {
    return true;
  }

  const trimmedPaperTitle = trimSessionTitle(paperTitle);
  if (trimmedSessionTitle === trimmedPaperTitle) {
    return false;
  }

  return trimmedSessionTitle !== buildSessionTitle("", new Date(createdAt));
}

export class SessionHistoryService {
  private readonly repository: SessionHistoryRepository;
  private readonly now: () => Date;
  private readonly pendingMutations = new Map<number, Promise<void>>();

  constructor(options: SessionHistoryServiceOptions = {}) {
    this.repository = options.repository || sessionHistoryRepository;
    this.now = options.now || (() => new Date());
  }

  /** Keep capture, disk writes and session replacement in item order. */
  private serializeMutation<T>(itemID: number, operation: () => Promise<T>) {
    const previous = this.pendingMutations.get(itemID) ?? Promise.resolve();
    const result = previous.then(operation);
    // A failed write must reach its caller without poisoning later recovery.
    const settled = result.then(
      () => {},
      () => {},
    );
    this.pendingMutations.set(itemID, settled);
    void settled.then(() => {
      if (this.pendingMutations.get(itemID) === settled)
        this.pendingMutations.delete(itemID);
    });
    return result;
  }

  ensureDraftSession(params: {
    itemID: number;
    mode: EngineMode;
    title?: string;
  }) {
    const session = sessionStore.getOrCreate(
      params.itemID,
      params.mode,
      params.title,
    );
    const data = getAddonData();
    if (data) {
      data.currentSessionId = session.sessionId;
    }
    return session;
  }

  async listSavedSessions(params: { itemID: number }) {
    return this.repository.listSessions(params.itemID);
  }

  async persistActiveSession(params: { itemID: number; paperTitle: string }) {
    return this.serializeMutation(params.itemID, () =>
      this.persistActiveSessionNow(params),
    );
  }

  private async persistActiveSessionNow(
    params: Parameters<SessionHistoryService["persistActiveSession"]>[0],
  ) {
    const session = sessionStore.get(params.itemID);
    if (!session) {
      return undefined;
    }

    const { prefs, shouldSave } = historyWritePolicy();
    let capturedSnapshot = captureSessionSnapshot({
      session,
      now: this.now(),
    });
    if (
      !capturedSnapshot &&
      (!prefs.persistAssistantDerivedState || !hasEmptyWorkbench(params.itemID))
    ) {
      return undefined;
    }

    const existingSnapshot = await this.repository.readSessionSnapshot(
      params.itemID,
      session.sessionId,
    );
    if (!shouldSave()) return undefined;
    if (!capturedSnapshot) {
      // A card-only session becomes empty on Clear cards. Keep the existing
      // session and its title, but never create a saved entry for a blank draft.
      if (!existingSnapshot?.paperArtifacts) return undefined;
      capturedSnapshot = {
        ...existingSnapshot,
        paperArtifacts: undefined,
        updatedAt: this.now().toISOString(),
      };
    }

    const snapshot = shouldPreserveSessionTitle(
      session.threadTitle,
      session.createdAt,
      params.paperTitle,
      existingSnapshot?.title,
    )
      ? {
          ...capturedSnapshot,
          title: trimSessionTitle(session.threadTitle),
        }
      : capturedSnapshot;

    sessionStore.set({
      ...session,
      mode: snapshot.lastMode || session.mode,
      updatedAt: snapshot.updatedAt,
      lastModel: snapshot.lastModel,
      threadTitle: snapshot.title,
    });

    const saved = await this.repository.saveSessionSnapshot({
      paperItemID: params.itemID,
      paperTitle: params.paperTitle,
      snapshot,
      shouldSave,
    });

    return saved ? snapshot : undefined;
  }

  async persistUserMessage(params: {
    itemID: number;
    mode: EngineMode;
    paperTitle: string;
    text: string;
    turnId?: string;
    request?: ChatRequestSnapshot;
    requestContext?: RequestContextSnapshot;
    executionSettings?: ExecutionSettings;
    responseLength?: ChatResponseLength;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.persistUserMessageNow(params),
    );
  }

  private async persistUserMessageNow(
    params: Parameters<SessionHistoryService["persistUserMessage"]>[0],
  ) {
    const session = sessionStore.touch(params.itemID, params.mode);
    const existing = params.turnId
      ? messageStore.getTurn(session.sessionId, params.turnId)
      : undefined;
    const request = cloneChatValue(
      params.request ?? {
        question: params.text,
        responseLength: params.responseLength ?? "default",
        ...(params.requestContext
          ? { requestContext: params.requestContext }
          : {}),
        ...(params.executionSettings
          ? { executionSettings: params.executionSettings }
          : {}),
      },
    );
    if (
      existing &&
      (existing.text !== params.text ||
        JSON.stringify(existing.request) !== JSON.stringify(request))
    )
      throw new Error(
        "This submitted question has changed. Edit it in a new conversation.",
      );
    const message =
      existing ??
      messageStore.append(session.sessionId, {
        role: "user",
        text: params.text,
        sourceMode: params.mode,
        status: "done",
        ...(params.turnId ? { turnId: params.turnId } : {}),
        request,
      });
    const attempt =
      (existing && existing.attempts?.at(-1)) ||
      messageStore.beginAttempt(session.sessionId, message.turnId);
    session.lastTurnId = message.turnId;
    session.lastAttemptId = attempt.id;

    await this.persistActiveSessionNow({
      itemID: params.itemID,
      paperTitle: params.paperTitle,
    });

    return sessionStore.get(params.itemID) || session;
  }

  async persistAssistantTurn(params: {
    itemID: number;
    sessionId: string;
    mode: EngineMode;
    paperTitle: string;
    assistantText: string;
    success: boolean;
    rawEvent?: string;
    resumeSessionId?: string;
    suppressMessage?: boolean;
    updateResumeMetadata?: boolean;
    turnId?: string;
    attemptId?: string;
    requestContext?: RequestContextSnapshot;
    executionSettings?: ExecutionSettings;
    citationCandidates?: ChatCitationCandidate[];
    attemptState?: "completed" | "failed" | "cancelled" | "interrupted";
    responseLength?: ChatResponseLength;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.persistAssistantTurnNow(params),
    );
  }

  private async persistAssistantTurnNow(
    params: Parameters<SessionHistoryService["persistAssistantTurn"]>[0],
  ) {
    const createdAt = this.now().toISOString();
    const parsed = params.suppressMessage
      ? undefined
      : parseChatAnswer(params.assistantText, {
          allowedSourceIDs: params.requestContext
            ? new Set([params.requestContext.sourceID])
            : undefined,
        });
    const assistantText = parsed?.answerMarkdown ?? params.assistantText;
    const candidates =
      params.citationCandidates ?? parsed?.citationCandidates ?? [];
    const citations =
      params.requestContext && candidates.length
        ? await verifyChatCitations(candidates, params.requestContext)
        : [];
    const session = sessionStore.get(params.itemID);

    if (!session || session.sessionId !== params.sessionId) {
      const { prefs, shouldSave } = historyWritePolicy();
      if (!prefs.persistHistory) return undefined;
      const snapshot = await this.repository.readSessionSnapshot(
        params.itemID,
        params.sessionId,
      );
      if (!snapshot || !shouldSave()) return undefined;
      // A late callback must neither copy nor erase a full conversation
      // saved before the switch to prompts-only.
      if (
        !prefs.persistAssistantDerivedState &&
        (snapshot.messages?.some((message) => message.role !== "user") ||
          snapshot.pins?.some((pin) => pin.role !== "user") ||
          snapshot.summary ||
          snapshot.paperArtifacts ||
          snapshot.relatedRecommendations ||
          snapshot.mastery ||
          snapshot.criticalRead)
      )
        return undefined;

      const messages = [...(snapshot.messages ?? [])];
      if (
        params.attemptId &&
        messages.some((message) => message.attemptId === params.attemptId)
      )
        return snapshot;
      const users = messages.filter((message) => message.role === "user");
      const turn = params.suppressMessage
        ? undefined
        : params.turnId
          ? users.find((message) => message.turnId === params.turnId)
          : users.at(-1);
      const attempt = params.attemptId
        ? turn?.attempts?.find((entry) => entry.id === params.attemptId)
        : turn?.attempts?.at(-1);
      if (attempt && isTerminalAttempt(attempt.state)) return snapshot;
      let added: MessageRecord | undefined;
      if (prefs.persistAssistantMessages && !params.suppressMessage) {
        added = {
          ...buildAssistantMessageRecord({
            sessionId: params.sessionId,
            createdAt,
            assistantText,
            mode: params.mode,
            success: params.success,
            rawEvent: params.success ? undefined : params.rawEvent,
            index: messages.length,
          }),
          turnId: turn?.turnId ?? params.turnId,
          attemptId: attempt?.id ?? params.attemptId,
          requestContext: cloneChatValue(
            params.requestContext ?? turn?.request?.requestContext,
          ),
          executionSettings: cloneChatValue(
            params.executionSettings ?? turn?.request?.executionSettings,
          ),
          ...(citations.length ? { citations } : {}),
        };
        messages.push(added);
      }
      if (attempt)
        Object.assign(attempt, {
          state:
            params.attemptState ?? (params.success ? "completed" : "failed"),
          finishedAt: createdAt,
          ...(added ? { assistantMessageId: added.id } : {}),
        });
      const updatedSnapshot = {
        ...snapshot,
        updatedAt: createdAt,
        lastMode: params.mode,
        messages,
      };
      if (params.updateResumeMetadata !== false) {
        applyResumeMetadata(updatedSnapshot, params);
      }
      const saved = await this.repository.saveSessionSnapshot({
        paperItemID: params.itemID,
        paperTitle: params.paperTitle,
        shouldSave,
        snapshot: getPref("privacyRedactLocalFilePaths")
          ? redactPersistenceFields(updatedSnapshot)
          : updatedSnapshot,
      });
      return saved ? updatedSnapshot : undefined;
    }

    const turn = params.suppressMessage
      ? undefined
      : messageStore.getTurn(session.sessionId, params.turnId);
    const attempt =
      turn?.attempts?.find((entry) => entry.id === params.attemptId) ??
      turn?.attempts?.at(-1);
    if (params.attemptId && attempt && isTerminalAttempt(attempt.state))
      return this.persistActiveSessionNow({
        itemID: params.itemID,
        paperTitle: params.paperTitle,
      });
    if (!params.suppressMessage) {
      const message = messageStore.append(session.sessionId, {
        role: "assistant",
        text: assistantText,
        sourceMode: params.mode,
        status: params.success ? "done" : "error",
        ...(params.rawEvent && !params.success
          ? { rawEvent: boundRawEvent(params.rawEvent) }
          : {}),
        turnId: turn?.turnId ?? params.turnId,
        attemptId: attempt?.id ?? params.attemptId,
        requestContext: cloneChatValue(
          params.requestContext ?? turn?.request?.requestContext,
        ),
        executionSettings: cloneChatValue(
          params.executionSettings ?? turn?.request?.executionSettings,
        ),
        ...(citations.length ? { citations } : {}),
      });
      if (turn?.turnId && attempt)
        messageStore.transitionAttempt(
          session.sessionId,
          turn.turnId,
          attempt.id,
          params.attemptState ?? (params.success ? "completed" : "failed"),
          { assistantMessageId: message.id },
        );
    }

    if (params.updateResumeMetadata !== false) {
      sessionStore.update(
        params.itemID,
        params.mode,
        session.threadTitle,
        (existing) => {
          applyResumeMetadata(existing, params);
          existing.providerBindings ||= {};
          const id = existing[sessionIDKey[params.mode]];
          existing.providerBindings[params.mode] = {
            engine: params.mode,
            ...(id && !["last", "latest"].includes(id)
              ? { sessionId: id }
              : {}),
            status:
              id && !["last", "latest"].includes(id)
                ? "verified"
                : "unavailable",
            sourceID: params.requestContext?.sourceID,
            sourceFingerprint: params.requestContext?.contentFingerprint,
            paperpilotSessionId: existing.sessionId,
          };
        },
      );
    }

    return this.persistActiveSessionNow({
      itemID: params.itemID,
      paperTitle: params.paperTitle,
    });
  }

  getCurrentTurn(params: { itemID: number; turnId?: string }) {
    const session = sessionStore.get(params.itemID);
    return session
      ? messageStore.getTurn(session.sessionId, params.turnId)
      : undefined;
  }

  async startRetry(params: {
    itemID: number;
    paperTitle: string;
    turnId?: string;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.startRetryNow(params),
    );
  }

  private async startRetryNow(
    params: Parameters<SessionHistoryService["startRetry"]>[0],
  ) {
    const session = sessionStore.get(params.itemID);
    const turn =
      session && messageStore.getTurn(session.sessionId, params.turnId);
    if (!session || !turn?.request || !turn.turnId)
      throw new Error(
        "The original request is unavailable. Edit the question before asking again.",
      );
    const attempt = messageStore.beginAttempt(session.sessionId, turn.turnId);
    session.lastTurnId = turn.turnId;
    session.lastAttemptId = attempt.id;
    await this.persistActiveSessionNow({
      itemID: params.itemID,
      paperTitle: params.paperTitle,
    });
    return { session, turn, attempt, request: cloneChatValue(turn.request) };
  }

  async updateAttempt(params: {
    itemID: number;
    paperTitle: string;
    turnId: string;
    attemptId: string;
    state: ChatAttemptState;
    errorCategory?: string;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.updateAttemptNow(params),
    );
  }

  private async updateAttemptNow(
    params: Parameters<SessionHistoryService["updateAttempt"]>[0],
  ) {
    const session = sessionStore.get(params.itemID);
    if (!session) return false;
    const updated = messageStore.transitionAttempt(
      session.sessionId,
      params.turnId,
      params.attemptId,
      params.state,
      params.errorCategory
        ? { errorCategory: params.errorCategory.slice(0, 80) }
        : {},
    );
    if (
      updated &&
      ["failed", "cancelled", "interrupted"].includes(params.state)
    ) {
      const turn = messageStore.getTurn(session.sessionId, params.turnId);
      const engine = turn?.request?.executionSettings?.mode ?? turn?.sourceMode;
      if (engine) {
        applyResumeMetadata(session, { mode: engine, success: false });
        session.providerBindings ||= {};
        session.providerBindings[engine] = {
          engine,
          status: "unavailable",
          paperpilotSessionId: session.sessionId,
          sourceID: turn?.request?.requestContext?.sourceID,
        };
      }
    }
    if (updated)
      await this.persistActiveSessionNow({
        itemID: params.itemID,
        paperTitle: params.paperTitle,
      });
    return updated;
  }

  async forkSession(params: {
    itemID: number;
    sessionId: string;
    messageId: string;
    kind: "answer" | "edit";
    paperTitle: string;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.forkSessionNow(params),
    );
  }

  private async forkSessionNow(
    params: Parameters<SessionHistoryService["forkSession"]>[0],
  ) {
    const active = sessionStore.get(params.itemID);
    const snapshot =
      active?.sessionId === params.sessionId
        ? undefined
        : await this.repository.readSessionSnapshot(
            params.itemID,
            params.sessionId,
          );
    const original =
      active?.sessionId === params.sessionId
        ? active
        : snapshot
          ? {
              sessionId: snapshot.sessionId,
              itemID: params.itemID,
              mode: snapshot.lastMode ?? ("codex_cli" as const),
              createdAt: snapshot.createdAt,
              updatedAt: snapshot.updatedAt,
              threadTitle: snapshot.title,
              pins: snapshot.pins,
            }
          : undefined;
    if (!original) throw new Error("The original conversation is unavailable.");
    const allMessages = cloneChatValue(
      snapshot?.messages ?? messageStore.listRaw(params.sessionId),
    );
    let index = allMessages.findIndex(
      (message) => message.id === params.messageId,
    );
    if (index < 0) throw new Error("The branch point is unavailable.");
    if (params.kind === "edit" && allMessages[index].role === "assistant") {
      const turnId = allMessages[index].turnId;
      index = allMessages.findIndex(
        (message) => message.role === "user" && message.turnId === turnId,
      );
    }
    if (
      index < 0 ||
      (params.kind === "answer" &&
        (allMessages[index].role !== "assistant" ||
          allMessages[index].status !== "done"))
    )
      throw new Error(
        "Branch from a completed answer or edit an existing question.",
      );
    await this.persistActiveSessionNow({
      itemID: params.itemID,
      paperTitle: params.paperTitle,
    });
    const { prefs, shouldSave } = historyWritePolicy();
    const branchMessages = allMessages
      .slice(0, index + (params.kind === "answer" ? 1 : 0))
      .filter(
        (message) => message.role === "user" || prefs.mode !== "prompts-only",
      )
      .map((message) => ({
        ...message,
        provenance: message.provenance ?? {
          sessionId: params.sessionId,
          messageId: message.id,
        },
      }));
    const branch = sessionStore.createDetached(
      params.itemID,
      original.mode,
      `${original.threadTitle} (branch)`,
    );
    branch.branch = {
      parentSessionId: params.sessionId,
      branchPointMessageId: allMessages[index].id,
      kind: params.kind,
    };
    const ids = new Set(branchMessages.map((message) => message.id));
    branch.pins = cloneChatValue(
      (original.pins ?? []).filter(
        (pin) =>
          ids.has(pin.messageId) &&
          (pin.role === "user" || prefs.mode !== "prompts-only"),
      ),
    );
    messageStore.replace(branch.sessionId, branchMessages);
    // Workbench, discovery, Mastery and Critical Read are item-scoped in
    // memory and have no historical state at the selected message.
    try {
      const initial = captureSessionSnapshot({
        session: branch,
        now: this.now(),
        chatOnly: true,
      });
      if (initial) {
        const saved = await this.repository.saveSessionSnapshot({
          paperItemID: params.itemID,
          paperTitle: params.paperTitle,
          snapshot: initial,
          shouldSave,
        });
        if (saved) branch.updatedAt = initial.updatedAt;
      }
    } catch (error) {
      messageStore.clear(branch.sessionId);
      throw error;
    }
    clearSessionWorkflowState(params.itemID);
    sessionStore.set(branch);
    const data = getAddonData();
    if (data) data.currentSessionId = branch.sessionId;
    return branch;
  }

  async togglePin(params: {
    itemID: number;
    messageId: string;
    paperTitle?: string;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.togglePinNow(params),
    );
  }

  private async togglePinNow(
    params: Parameters<SessionHistoryService["togglePin"]>[0],
  ) {
    const session = sessionStore.get(params.itemID);
    const message =
      session && messageStore.get(session.sessionId, params.messageId);
    if (!session || !message || message.status !== "done")
      throw new Error("Only an available completed message can be pinned.");
    session.pins ||= [];
    const exists = session.pins.some((pin) => pin.messageId === message.id);
    session.pins = exists
      ? session.pins.filter((pin) => pin.messageId !== message.id)
      : [
          ...session.pins,
          {
            id: `pin:${message.id}`,
            messageId: message.id,
            role: message.role,
            text: readingMessageText(message),
            createdAt: this.now().toISOString(),
          },
        ];
    await this.persistActiveSessionNow({
      itemID: params.itemID,
      paperTitle: params.paperTitle ?? session.threadTitle,
    });
    return !exists;
  }

  async setSummary(params: {
    itemID: number;
    text: string;
    basedOnMessageId: string;
    sourceFingerprint: string;
    paperTitle?: string;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.setSummaryNow(params),
    );
  }

  private async setSummaryNow(
    params: Parameters<SessionHistoryService["setSummary"]>[0],
  ) {
    const session = sessionStore.get(params.itemID);
    const answer =
      session && messageStore.get(session.sessionId, params.basedOnMessageId);
    const sourceID = answer?.requestContext?.sourceID;
    if (
      !session ||
      answer?.role !== "assistant" ||
      answer.status !== "done" ||
      !sourceID ||
      !matchesConversationSource(answer, {
        sourceID,
        sourceFingerprint: params.sourceFingerprint,
      })
    )
      throw new Error(
        "The conversation changed before summarization completed.",
      );
    if (resolveSessionHistoryPrefs().mode === "prompts-only")
      throw new Error(
        "Conversation summaries are unavailable in prompts-only mode.",
      );
    session.summary = {
      text: compactChatDrawings(params.text).slice(0, 12_000),
      basedOnMessageId: params.basedOnMessageId,
      sourceID,
      sourceFingerprint: params.sourceFingerprint,
      createdAt: this.now().toISOString(),
      author: "model",
    };
    await this.persistActiveSessionNow({
      itemID: params.itemID,
      paperTitle: params.paperTitle ?? session.threadTitle,
    });
    return session.summary;
  }

  getContinuityContext(
    params: ConversationSource & { itemID: number; maxChars?: number },
  ) {
    return buildSessionContinuity({
      sessionId: sessionStore.get(params.itemID)?.sessionId ?? "",
      ...params,
    });
  }

  async searchMessages(params: {
    itemID: number;
    query: string;
    scope?: "current" | "saved" | "all";
  }) {
    const query = params.query.trim().replace(/\s+/g, " ").normalize("NFKC");
    if (!query) return [];
    const active = sessionStore.get(params.itemID);
    const sessions = new Map<
      string,
      { title: string; messages: MessageRecord[] }
    >();
    if (params.scope !== "saved" && active)
      sessions.set(active.sessionId, {
        title: active.threadTitle,
        messages: messageStore.listRaw(active.sessionId),
      });
    const prefs = resolveSessionHistoryPrefs();
    if (params.scope !== "current" && prefs.persistHistory) {
      for (const entry of await this.repository.listSessions(params.itemID)) {
        if (prefs.mode !== resolveSessionHistoryPrefs().mode) return [];
        if (sessions.has(entry.sessionId)) continue;
        const snapshot = await this.repository.readSessionSnapshot(
          params.itemID,
          entry.sessionId,
        );
        if (snapshot)
          sessions.set(entry.sessionId, {
            title: snapshot.title,
            messages: snapshot.messages ?? [],
          });
      }
    }
    // The last asynchronous read may have finished after a privacy change.
    if (prefs.mode !== resolveSessionHistoryPrefs().mode) return [];
    return [...sessions].flatMap(([sessionId, session]) =>
      session.messages.flatMap((message) => {
        if (
          (message.role === "assistant" && prefs.mode === "prompts-only") ||
          isLikelySilentToolMessage(message)
        )
          return [];
        const text = readingSearchExcerpt(
          readingMessageText(message, true),
          query,
        );
        if (!text) return [];
        return [
          {
            sessionId,
            title: session.title,
            messageId: message.id,
            text,
            role: message.role,
          },
        ];
      }),
    );
  }

  async openSavedSession(params: { itemID: number; sessionId: string }) {
    return this.serializeMutation(params.itemID, () =>
      this.openSavedSessionNow(params),
    );
  }

  private async openSavedSessionNow(
    params: Parameters<SessionHistoryService["openSavedSession"]>[0],
  ) {
    const snapshot = await this.repository.readSessionSnapshot(
      params.itemID,
      params.sessionId,
    );
    if (!snapshot) {
      return undefined;
    }

    const session = applySessionSnapshot(snapshot);
    sessionStore.set(session);
    const data = getAddonData();
    if (data) {
      data.currentSessionId = session.sessionId;
    }
    return session;
  }

  async renameSavedSession(params: {
    itemID: number;
    sessionId: string;
    title: string;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.renameSavedSessionNow(params),
    );
  }

  private async renameSavedSessionNow(
    params: Parameters<SessionHistoryService["renameSavedSession"]>[0],
  ) {
    const snapshot = await this.repository.readSessionSnapshot(
      params.itemID,
      params.sessionId,
    );
    const title = trimSessionTitle(params.title);
    if (!snapshot || !title) {
      return undefined;
    }

    const renamedSnapshot = {
      ...snapshot,
      title,
      updatedAt: this.now().toISOString(),
    };
    const index = await this.repository.readPaperIndex(params.itemID);
    await this.repository.saveSessionSnapshot({
      paperItemID: params.itemID,
      paperTitle: index.paperTitle,
      snapshot: renamedSnapshot,
    });

    const activeSession = sessionStore.get(params.itemID);
    if (activeSession?.sessionId === params.sessionId) {
      sessionStore.set({
        ...activeSession,
        threadTitle: title,
        updatedAt: renamedSnapshot.updatedAt,
      });
    }

    return renamedSnapshot;
  }

  async deleteSavedSession(params: { itemID: number; sessionId: string }) {
    return this.serializeMutation(params.itemID, () =>
      this.deleteSavedSessionNow(params),
    );
  }

  private async deleteSavedSessionNow(
    params: Parameters<SessionHistoryService["deleteSavedSession"]>[0],
  ) {
    await this.repository.deleteSession(params.itemID, params.sessionId);
    const activeSession = sessionStore.get(params.itemID);
    if (activeSession?.sessionId === params.sessionId) {
      sessionStore.reset(params.itemID, activeSession.mode);
      const data = getAddonData();
      if (data?.currentSessionId === params.sessionId) {
        data.currentSessionId = undefined;
      }
    }
  }

  async deleteAllSavedSessions(params: { itemID: number }) {
    return this.serializeMutation(params.itemID, () =>
      this.deleteAllSavedSessionsNow(params),
    );
  }

  private async deleteAllSavedSessionsNow(
    params: Parameters<SessionHistoryService["deleteAllSavedSessions"]>[0],
  ) {
    await this.repository.deleteAllSessions(params.itemID);
    const activeSession = sessionStore.get(params.itemID);
    if (activeSession) {
      sessionStore.reset(params.itemID, activeSession.mode);
    }
    const data = getAddonData();
    if (data) {
      data.currentSessionId = undefined;
    }
  }

  async startNewSessionDraft(params: {
    itemID: number;
    mode: EngineMode;
    paperTitle: string;
  }) {
    return this.serializeMutation(params.itemID, () =>
      this.startNewSessionDraftNow(params),
    );
  }

  private async startNewSessionDraftNow(
    params: Parameters<SessionHistoryService["startNewSessionDraft"]>[0],
  ) {
    await this.persistActiveSessionNow({
      itemID: params.itemID,
      paperTitle: params.paperTitle,
    });
    sessionStore.reset(params.itemID, params.mode);
    return this.ensureDraftSession({
      itemID: params.itemID,
      mode: params.mode,
      title: params.paperTitle,
    });
  }
}

export const sessionHistoryService = new SessionHistoryService();
