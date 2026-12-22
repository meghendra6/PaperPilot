import type { ComprehensionCheckState } from "../comprehensionCheck/types";
import { ENGINE_MODES, type EngineMode } from "../ai/types";
import { sessionIDKey } from "./providerBinding";
import { messageStore, restoreMessageRecords } from "../message/messageStore";
import type { MessageRecord } from "../message/types";
import { resolveSessionHistoryPrefs } from "./historyPrefs";
import {
  SESSION_HISTORY_STORAGE_VERSION,
  type SessionHistorySnapshot,
} from "./historyTypes";
import { getPref } from "../../utils/prefs";
import { redactPersistenceFields } from "../workspace/redaction";
import { buildSessionTitle } from "./sessionTitle";
import { readingMessageText } from "./readingText";
import type { PaperSession } from "./types";
import { getDiscoveryDisplayLanes } from "../discovery/lanes";
import { migrateDiscoveryResult } from "../discovery/parser";
import {
  buildInitialCriticalReadState,
  canViewPublicReviewInsights,
} from "../criticalRead/workflow";
import { parseCriticalReadOutput } from "../criticalRead/parser";
import type {
  CriticalReadPriorWorkGap,
  CriticalReadState,
  CriticalReadStepID,
} from "../criticalRead/types";
import {
  areLikelySamePaper,
  canonicalDiscoveryPaperID,
  normalizeHttpURL,
} from "../discovery/normalize";

declare const addon: { data: AddonSessionData } | undefined;

type AddonSessionData = {
  currentSessionId?: string;
  modeOverrides?: Map<number, EngineMode>;
  paperArtifactStates?: Map<number, unknown>;
  relatedRecommendationStates?: Map<number, unknown>;
  comprehensionCheckStates?: Map<number, unknown>;
  criticalReadStates?: Map<number, unknown>;
};

type PersistedPaperArtifactState = {
  running: boolean;
  status: string;
  activeKind?: string;
  cards: unknown[];
};

type PersistedRecommendationState = {
  running: boolean;
  status: string;
  groups: unknown[];
};

function cloneValue<T>(value: T): T {
  if (value === undefined) {
    return value;
  }

  return JSON.parse(JSON.stringify(value)) as T;
}

function getAddonData() {
  const globalData = (
    globalThis as typeof globalThis & {
      addon?: { data: AddonSessionData };
    }
  ).addon?.data;
  const data =
    (typeof addon !== "undefined" ? addon?.data : undefined) || globalData;

  return (
    data || {
      currentSessionId: undefined,
      modeOverrides: undefined,
      paperArtifactStates: undefined,
      relatedRecommendationStates: undefined,
      comprehensionCheckStates: undefined,
      criticalReadStates: undefined,
    }
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasCards(value: unknown): value is PersistedPaperArtifactState {
  return (
    isPlainObject(value) &&
    Array.isArray(value.cards) &&
    value.cards.length > 0 &&
    typeof value.running === "boolean"
  );
}

function hasGroups(value: unknown): value is PersistedRecommendationState {
  return (
    isPlainObject(value) &&
    Array.isArray(value.groups) &&
    value.groups.length > 0 &&
    typeof value.running === "boolean"
  );
}

/**
 * A Workbench or prior-work refresh keeps the previous cards or results with
 * `running: true`. A save in that window keeps that completed data as a
 * settled copy, as Mastery and Critical Read do, instead of dropping it.
 */
function settledCopy<T extends { running: boolean; status: string }>(
  value: T,
): T {
  const copy = cloneValue(value);
  if (!copy.running) return copy;
  const { activeKind: _activeKind, ...rest } = copy as T & {
    activeKind?: unknown;
  };
  return { ...rest, running: false, status: "" } as unknown as T;
}

function migrateRecommendationState(value: unknown) {
  if (!isPlainObject(value) || !Array.isArray(value.groups)) return undefined;
  const discovery = migrateDiscoveryResult(value.discovery);
  const allowed = discovery
    ? [
        ...discovery.verifiedMain,
        ...discovery.otherPeerReviewed,
        ...discovery.noveltyRadar,
      ]
    : [];
  const migratedPapers: Record<string, unknown>[] = value.groups.flatMap(
    (group) => {
      if (!isPlainObject(group) || !Array.isArray(group.papers)) return [];
      return group.papers.flatMap((paper) => {
        if (!isPlainObject(paper)) return [];
        const authors = Array.isArray(paper.authors)
          ? paper.authors.filter(
              (entry): entry is string => typeof entry === "string",
            )
          : [];
        const providerIDs = isPlainObject(paper.providerIDs)
          ? Object.fromEntries(
              Object.entries(paper.providerIDs).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            )
          : {};
        const matching = allowed.filter(
          (candidate) =>
            typeof paper.title === "string" &&
            areLikelySamePaper(candidate, {
              title: paper.title,
              authors,
              year: typeof paper.year === "number" ? paper.year : undefined,
              doi: typeof paper.doi === "string" ? paper.doi : undefined,
              providerIDs,
            }),
        );
        const valid = matching.length === 1 ? matching[0] : undefined;
        if (valid) {
          return [
            {
              ...cloneValue(paper),
              candidateID: valid.candidateID,
              existingItemID: undefined,
              publicationClass: valid.publicationClass,
              publicationEvidence: cloneValue(valid.publicationEvidence),
              evidenceConfidence: valid.evidenceConfidence,
              reviewURL: valid.reviewURL,
              reviewInsight: valid.reviewInsight,
              url:
                typeof paper.url === "string"
                  ? normalizeHttpURL(paper.url)
                  : undefined,
              urls: Array.isArray(paper.urls)
                ? paper.urls
                    .map((url) =>
                      typeof url === "string"
                        ? normalizeHttpURL(url)
                        : undefined,
                    )
                    .filter(Boolean)
                : undefined,
            },
          ];
        }
        const safeURL =
          typeof paper.url === "string"
            ? normalizeHttpURL(paper.url)
            : undefined;
        const safeURLs = Array.isArray(paper.urls)
          ? paper.urls
              .map((url) =>
                typeof url === "string" ? normalizeHttpURL(url) : undefined,
              )
              .filter((url): url is string => Boolean(url))
          : [];
        if (!safeURL && !safeURLs.length && typeof paper.doi !== "string") {
          return [];
        }
        return [
          {
            ...cloneValue(paper),
            candidateID: canonicalDiscoveryPaperID({
              title: String(paper.title || ""),
              authors,
              year: typeof paper.year === "number" ? paper.year : undefined,
              doi: typeof paper.doi === "string" ? paper.doi : undefined,
            }),
            existingItemID: undefined,
            url: safeURL,
            urls: safeURLs,
            publicationClass: "unverified" as const,
            publicationEvidence: [],
            evidenceConfidence: "none" as const,
            reviewURL: undefined,
            reviewInsight: undefined,
          },
        ];
      });
    },
  );
  const byLane = discovery ? getDiscoveryDisplayLanes(discovery) : [];
  const groups = byLane.map((lane) => {
    const papers = lane.papers.flatMap((candidate) => {
      const matching = migratedPapers.filter(
        (paper) =>
          isPlainObject(paper) &&
          typeof paper.title === "string" &&
          areLikelySamePaper(candidate, {
            title: paper.title,
            authors: Array.isArray(paper.authors)
              ? paper.authors.filter(
                  (entry): entry is string => typeof entry === "string",
                )
              : [],
            year: typeof paper.year === "number" ? paper.year : undefined,
            doi: typeof paper.doi === "string" ? paper.doi : undefined,
            providerIDs: isPlainObject(paper.providerIDs)
              ? (paper.providerIDs as Record<string, string>)
              : {},
          }),
      );
      return matching.length === 1 ? matching : [];
    });
    // Empty lanes stay present: the empty primary lane is how the UI states
    // that no paper met the verified main-conference criteria after restore.
    return { category: lane.label, papers };
  });
  return {
    ...cloneValue(value),
    running: false,
    status: typeof value.status === "string" ? value.status : "",
    groups,
    discovery,
    reviewInsightRunningCandidateID: undefined,
  };
}

function hasPersistableMasteryState(
  value: unknown,
): value is ComprehensionCheckState {
  return (
    isPlainObject(value) &&
    [
      "generating-question",
      "awaiting-answer",
      "evaluating",
      "complete",
    ].includes(String(value.phase)) &&
    Array.isArray(value.rounds) &&
    Array.isArray(value.topics)
  );
}

/** The Mastery state a saved session stores and restores; exported for tests. */
export function persistedMasteryState(value: unknown) {
  if (!hasPersistableMasteryState(value)) return undefined;
  const cloned = cloneValue(value) as ComprehensionCheckState;
  const interrupted = cloned.running;
  if (cloned.schemaVersion === 2) {
    cloned.revision = Number.isInteger(cloned.revision) ? cloned.revision : 0;
  }
  cloned.running = false;
  if (cloned.phase === "evaluating" && cloned.currentQuestion) {
    cloned.phase = "awaiting-answer";
  } else if (cloned.phase === "generating-question") {
    // After grading, currentQuestion still holds the graded question until
    // the next one arrives. Reopening it would grade the same question twice.
    const lastRound = cloned.rounds[cloned.rounds.length - 1];
    const alreadyGraded = Boolean(
      lastRound && lastRound.question === cloned.currentQuestion,
    );
    cloned.phase =
      cloned.currentQuestion && !alreadyGraded ? "awaiting-answer" : "complete";
  }
  if (interrupted) {
    cloned.status =
      cloned.phase === "awaiting-answer"
        ? "The previous evaluation was interrupted. Submit the answer again."
        : "The previous question generation was interrupted. Review this session before restarting.";
  }
  return cloned;
}

function hasCriticalReadState(value: unknown) {
  return (
    isPlainObject(value) &&
    value.schemaVersion === 1 &&
    Array.isArray(value.steps) &&
    (value.phase === "active" || value.phase === "complete")
  );
}

/** Whether Steps 4 to 6 may refer to a search result that Step 3 lost. */
function isPriorWorkDiscarded(
  savedSteps: unknown[],
  restored: CriticalReadState["steps"][number],
) {
  const saved = savedSteps.find(
    (entry) => isPlainObject(entry) && entry.id === 3,
  );
  if (!isPlainObject(saved)) return false;
  if (saved.priorWorkDiscarded === true) return true;
  if (isPlainObject(saved.discovery)) return !restored.discovery;
  // Version 1.0.3 kept no record when a revision removed the result. There, a
  // later step could be complete only after a search.
  return (
    restored.status !== "complete" &&
    saved.priorWorkDiscarded === undefined &&
    saved.priorWorkGap === undefined &&
    savedSteps.some(
      (entry) =>
        isPlainObject(entry) &&
        Number(entry.id) > 3 &&
        entry.status === "complete",
    )
  );
}

function migrateCriticalReadState(
  value: unknown,
): CriticalReadState | undefined {
  if (!hasCriticalReadState(value)) return undefined;
  const initial = buildInitialCriticalReadState();
  const source = cloneValue(value) as Record<string, unknown>;
  const savedPDF = source.sourceSnapshot;
  const sourceSnapshot =
    isPlainObject(savedPDF) &&
    typeof savedPDF.itemID === "number" &&
    typeof savedPDF.attachmentID === "number" &&
    typeof savedPDF.libraryID === "number" &&
    typeof savedPDF.itemKey === "string" &&
    typeof savedPDF.attachmentKey === "string" &&
    typeof savedPDF.contentFingerprint === "string"
      ? {
          itemID: savedPDF.itemID,
          attachmentID: savedPDF.attachmentID,
          libraryID: savedPDF.libraryID,
          itemKey: savedPDF.itemKey,
          attachmentKey: savedPDF.attachmentKey,
          contentFingerprint: savedPDF.contentFingerprint,
        }
      : undefined;
  const sourceSteps = Array.isArray(source.steps) ? source.steps : [];
  const invalidSteps = new Set<CriticalReadStepID>();
  const steps = initial.steps.map((definition) => {
    const raw = sourceSteps.find(
      (entry) => isPlainObject(entry) && entry.id === definition.id,
    );
    if (!isPlainObject(raw)) return definition;
    let status = ["locked", "ready", "complete"].includes(String(raw.status))
      ? (raw.status as CriticalReadState["steps"][number]["status"])
      : "locked";
    const discovery =
      definition.id === 3 ? migrateDiscoveryResult(raw.discovery) : undefined;
    const priorWorkGap: CriticalReadPriorWorkGap | undefined =
      definition.id === 3 &&
      (raw.priorWorkGap === "not_searched" ||
        raw.priorWorkGap === "no_verified_result")
        ? raw.priorWorkGap
        : undefined;
    let output: CriticalReadState["steps"][number]["output"];
    if (definition.id !== 3 && status === "complete") {
      try {
        output = parseCriticalReadOutput(
          JSON.stringify(raw.output),
          definition.id,
        );
      } catch {
        status = "ready";
        invalidSteps.add(definition.id);
      }
    }
    if (definition.id === 3 && status === "complete" && !priorWorkGap) {
      // Only evidence reconstructed by this verifier generation can cross a
      // restart. Legacy/model-authored snapshots have no trusted marker and
      // must be checked live again. A reader's choice to continue without
      // prior work claims no evidence, so it stays complete.
      if (discovery?.liveVerification?.verifierVersion !== 2) {
        status = "ready";
        invalidSteps.add(3);
      }
    }
    return {
      ...definition,
      status,
      readerInput:
        typeof raw.readerInput === "string" ? raw.readerInput : undefined,
      output,
      discovery: priorWorkGap ? undefined : discovery,
      priorWorkGap,
      completedAt:
        status === "complete" && typeof raw.completedAt === "string"
          ? raw.completedAt
          : undefined,
      orientation:
        isPlainObject(raw.orientation) &&
        ["structured-captions", "caption-text", "text-only"].includes(
          String(raw.orientation.extractionMode),
        ) &&
        typeof raw.orientation.notice === "string" &&
        raw.orientation.notice.trim()
          ? {
              extractionMode: raw.orientation.extractionMode as
                | "structured-captions"
                | "caption-text"
                | "text-only",
              notice: raw.orientation.notice.slice(0, 1_000),
              abstract:
                typeof raw.orientation.abstract === "string"
                  ? raw.orientation.abstract.slice(0, 4_000)
                  : undefined,
              sourceLocations: Array.isArray(raw.orientation.sourceLocations)
                ? raw.orientation.sourceLocations
                    .filter(
                      (entry): entry is string => typeof entry === "string",
                    )
                    .map((entry) => entry.slice(0, 500))
                    .slice(0, 40)
                : [],
              captions: Array.isArray(raw.orientation.captions)
                ? raw.orientation.captions
                    .filter(
                      (entry): entry is string => typeof entry === "string",
                    )
                    .map((entry) => entry.slice(0, 1_000))
                    .slice(0, 30)
                : [],
            }
          : undefined,
    };
  });
  if (invalidSteps.has(2)) invalidSteps.add(3);
  if (invalidSteps.has(5)) invalidSteps.add(6);
  if (
    [2, 3, 4, 5, 6].some((id) => invalidSteps.has(id as CriticalReadStepID))
  ) {
    invalidSteps.add(7);
  }
  const validatedSteps = steps.map((step) =>
    invalidSteps.has(step.id)
      ? {
          ...step,
          status:
            step.status === "ready" ? ("ready" as const) : ("locked" as const),
          output: undefined,
          discovery: undefined,
          priorWorkGap: undefined,
          completedAt: undefined,
          staleReason: "Restored output requires fresh validation.",
        }
      : step,
  );
  const migratedSteps = validatedSteps.map((step) =>
    step.id === 3
      ? { ...step, priorWorkDiscarded: isPriorWorkDiscarded(sourceSteps, step) }
      : step,
  );
  const firstIncomplete =
    migratedSteps.find(
      (step) => step.status !== "complete" && step.status !== "locked",
    ) || migratedSteps.find((step) => step.status !== "complete");
  return {
    ...initial,
    sourceSnapshot,
    phase: firstIncomplete ? "active" : "complete",
    running: false,
    currentStep: (firstIncomplete?.id || 7) as CriticalReadStepID,
    status: "Restored Critical Read state was validated before use.",
    steps: migratedSteps,
    // Reports are always regenerated from the validated migrated step state.
    reportMarkdown: undefined,
    reportNoteItemID: undefined,
    startedAt:
      typeof source.startedAt === "string" ? source.startedAt : undefined,
    updatedAt:
      typeof source.updatedAt === "string"
        ? source.updatedAt
        : new Date().toISOString(),
  };
}

// Persisted snapshots are a public-review sink: while the reader-first gate
// is closed, review URLs and reviewer content must not reach disk. The
// insight is regenerated on demand once the gate reopens.
function stripReviewContent<T>(value: T): T {
  if (Array.isArray(value)) {
    for (const entry of value) stripReviewContent(entry);
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    delete record.reviewURL;
    delete record.reviewInsight;
    for (const child of Object.values(record)) stripReviewContent(child);
  }
  return value;
}

function persistedCriticalReadState(value: unknown) {
  if (!hasCriticalReadState(value)) return undefined;
  const cloned = cloneValue(value) as Record<string, unknown>;
  if (cloned.running === true) {
    cloned.running = false;
    cloned.status =
      "The previous Critical Read run was interrupted. Resume the current step.";
    cloned.steps = (cloned.steps as unknown[]).map((step) =>
      isPlainObject(step) && step.status === "running"
        ? { ...step, status: "ready" }
        : step,
    );
  }
  return cloned;
}

function getPersistedMessages(sessionId: string) {
  const prefs = resolveSessionHistoryPrefs();
  if (!prefs.persistHistory) {
    return [];
  }

  return messageStore
    .listRaw(sessionId)
    .filter(
      (message) => message.role === "user" || prefs.persistAssistantMessages,
    )
    .map((message) => {
      const copy = cloneValue(message);
      // Older successful turns stored the whole CLI event stream here.
      if (copy.status === "done") delete copy.rawEvent;
      return copy;
    });
}

function getSnapshotTitle(
  session: PaperSession,
  messages: MessageRecord[],
  now: Date,
) {
  const firstUserMessage = messages.find((message) => message.role === "user");
  if (firstUserMessage?.text?.trim()) {
    return buildSessionTitle(
      readingMessageText(firstUserMessage).replace(/\n“(.+)”$/, " · $1"),
      new Date(session.createdAt),
    );
  }

  if (session.threadTitle.trim()) {
    return session.threadTitle.trim();
  }

  return buildSessionTitle("", now);
}

export function clearSessionWorkflowState(itemID: number) {
  const data = getAddonData();
  data.paperArtifactStates?.delete(itemID);
  data.relatedRecommendationStates?.delete(itemID);
  data.comprehensionCheckStates?.delete(itemID);
  data.criticalReadStates?.delete(itemID);
}

/** A missing Workbench is not evidence that the reader cleared its cards. */
export function hasEmptyWorkbench(itemID: number) {
  const state = getAddonData().paperArtifactStates?.get(itemID);
  return (
    isPlainObject(state) &&
    state.running === false &&
    Array.isArray(state.cards) &&
    state.cards.length === 0
  );
}

export function captureSessionSnapshot(params: {
  session: PaperSession;
  now?: Date;
  chatOnly?: boolean;
}): SessionHistorySnapshot | undefined {
  const prefs = resolveSessionHistoryPrefs();
  if (!prefs.persistHistory) {
    return undefined;
  }

  const now = params.now || new Date();
  const messages = getPersistedMessages(params.session.sessionId);
  const data = getAddonData();
  // A delayed workflow may finish after a session transition. Older records
  // without a session ID are still valid in their original, unbranched session.
  const ownedState = (states?: Map<number, unknown>) => {
    if (params.chatOnly || !prefs.persistAssistantDerivedState)
      return undefined;
    const state = states?.get(params.session.itemID);
    if (
      isPlainObject(state) &&
      state.sessionID &&
      state.sessionID !== params.session.sessionId
    )
      return undefined;
    return state;
  };
  const liveCards = ownedState(data.paperArtifactStates);
  const paperArtifacts = hasCards(liveCards)
    ? settledCopy(liveCards)
    : undefined;
  const liveGroups = ownedState(data.relatedRecommendationStates);
  const relatedRecommendations = hasGroups(liveGroups)
    ? settledCopy(liveGroups)
    : undefined;
  const mastery = persistedMasteryState(
    ownedState(data.comprehensionCheckStates),
  );
  const liveCriticalRead = ownedState(data.criticalReadStates);
  const criticalRead = persistedCriticalReadState(liveCriticalRead);
  if (
    !canViewPublicReviewInsights(
      hasCriticalReadState(liveCriticalRead)
        ? (liveCriticalRead as unknown as CriticalReadState)
        : undefined,
    )
  ) {
    stripReviewContent(relatedRecommendations);
    stripReviewContent(criticalRead);
  }

  if (
    !messages.length &&
    !paperArtifacts &&
    !relatedRecommendations &&
    !mastery &&
    !criticalRead
  ) {
    return undefined;
  }

  const snapshot: SessionHistorySnapshot = {
    storageVersion: SESSION_HISTORY_STORAGE_VERSION,
    sessionId: params.session.sessionId,
    paperItemID: params.session.itemID,
    title: params.chatOnly
      ? params.session.threadTitle
      : getSnapshotTitle(params.session, messages, now),
    createdAt: params.session.createdAt,
    updatedAt: now.toISOString(),
    lastMode: params.session.mode,
    messages,
    ...(params.session.lastCodexSessionID
      ? { lastCodexSessionID: params.session.lastCodexSessionID }
      : {}),
    ...(params.session.lastClaudeSessionID
      ? { lastClaudeSessionID: params.session.lastClaudeSessionID }
      : {}),
    ...(params.session.lastAgySessionID
      ? { lastAgySessionID: params.session.lastAgySessionID }
      : {}),
    ...(params.session.lastModel
      ? { lastModel: cloneValue(params.session.lastModel) }
      : {}),
    ...(params.session.branch
      ? { branch: cloneValue(params.session.branch) }
      : {}),
    ...(params.session.pins
      ? {
          pins: cloneValue(
            params.session.pins.filter(
              (pin) =>
                pin.role === "user" || prefs.persistAssistantDerivedState,
            ),
          ),
        }
      : {}),
    ...(params.session.summary && prefs.persistAssistantDerivedState
      ? { summary: cloneValue(params.session.summary) }
      : {}),
    ...(params.session.providerBindings
      ? { providerBindings: cloneValue(params.session.providerBindings) }
      : {}),
    ...(paperArtifacts ? { paperArtifacts } : {}),
    ...(relatedRecommendations ? { relatedRecommendations } : {}),
    ...(mastery ? { mastery } : {}),
    ...(criticalRead ? { criticalRead } : {}),
  };
  return getPref("privacyRedactLocalFilePaths")
    ? redactPersistenceFields(snapshot)
    : snapshot;
}

export function applySessionSnapshot(
  snapshot: SessionHistorySnapshot,
): PaperSession {
  const data = getAddonData();
  const interruptedEngines = new Set<EngineMode>();
  for (const message of snapshot.messages ?? []) {
    if (
      !message.attempts?.some((attempt) =>
        ["pending", "running", "finishing"].includes(attempt.state),
      )
    )
      continue;
    const mode = message.request?.executionSettings?.mode ?? message.sourceMode;
    if (mode) interruptedEngines.add(mode);
    else for (const engine of ENGINE_MODES) interruptedEngines.add(engine);
  }

  messageStore.replace(
    snapshot.sessionId,
    restoreMessageRecords(cloneValue(snapshot.messages ?? [])),
  );

  if (snapshot.paperArtifacts) {
    data.paperArtifactStates?.set(
      snapshot.paperItemID,
      cloneValue(snapshot.paperArtifacts),
    );
  } else {
    data.paperArtifactStates?.delete(snapshot.paperItemID);
  }

  if (snapshot.relatedRecommendations) {
    const recommendations = migrateRecommendationState(
      snapshot.relatedRecommendations,
    );
    if (recommendations) {
      data.relatedRecommendationStates?.set(snapshot.paperItemID, {
        ...recommendations,
        sessionID: snapshot.sessionId,
      });
    } else {
      data.relatedRecommendationStates?.delete(snapshot.paperItemID);
    }
  } else {
    data.relatedRecommendationStates?.delete(snapshot.paperItemID);
  }

  const restoredMastery = persistedMasteryState(snapshot.mastery);
  if (restoredMastery) {
    data.comprehensionCheckStates?.set(snapshot.paperItemID, {
      ...restoredMastery,
      ...(restoredMastery.schemaVersion === 2
        ? { sessionID: snapshot.sessionId }
        : {}),
    });
  } else {
    data.comprehensionCheckStates?.delete(snapshot.paperItemID);
  }

  if (snapshot.criticalRead && hasCriticalReadState(snapshot.criticalRead)) {
    const criticalRead = migrateCriticalReadState(snapshot.criticalRead);
    if (criticalRead) {
      data.criticalReadStates?.set(snapshot.paperItemID, {
        ...criticalRead,
        itemID: snapshot.paperItemID,
        sessionID: snapshot.sessionId,
      });
    } else {
      data.criticalReadStates?.delete(snapshot.paperItemID);
    }
  } else {
    data.criticalReadStates?.delete(snapshot.paperItemID);
  }

  if (snapshot.lastMode) {
    data.modeOverrides?.set(snapshot.paperItemID, snapshot.lastMode);
  }

  const session: PaperSession = {
    sessionId: snapshot.sessionId,
    itemID: snapshot.paperItemID,
    mode: snapshot.lastMode || "codex_cli",
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    lastCodexSessionID:
      snapshot.lastCodexSessionID === "last"
        ? undefined
        : snapshot.lastCodexSessionID,
    lastClaudeSessionID:
      snapshot.lastClaudeSessionID === "latest"
        ? undefined
        : snapshot.lastClaudeSessionID,
    ...(snapshot.lastAgySessionID
      ? { lastAgySessionID: snapshot.lastAgySessionID }
      : {}),
    lastModel: cloneValue(snapshot.lastModel),
    threadTitle: snapshot.title,
    ...(snapshot.branch ? { branch: cloneValue(snapshot.branch) } : {}),
    ...(snapshot.pins
      ? {
          pins: cloneValue(
            snapshot.pins.filter(
              (pin) =>
                pin.role === "user" ||
                resolveSessionHistoryPrefs().persistAssistantDerivedState,
            ),
          ),
        }
      : {}),
    ...(snapshot.summary &&
    resolveSessionHistoryPrefs().persistAssistantDerivedState
      ? { summary: cloneValue(snapshot.summary) }
      : {}),
    ...(snapshot.providerBindings
      ? { providerBindings: cloneValue(snapshot.providerBindings) }
      : {}),
  };
  // The CLI may have consumed an interrupted turn that never reached our saved
  // transcript. Its previous binding is no longer verified for native resume.
  for (const engine of interruptedEngines) {
    delete session[sessionIDKey[engine]];
    const binding = session.providerBindings?.[engine];
    if (binding) {
      binding.status = "unavailable";
      delete binding.sessionId;
    }
  }
  return session;
}
