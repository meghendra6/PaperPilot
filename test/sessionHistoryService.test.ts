import { test } from "node:test";
import * as assert from "node:assert/strict";

import {
  messageStore,
  restoreMessageRecords,
} from "../src/modules/message/messageStore";
import { sessionStore } from "../src/modules/session/sessionStore";
import { applySessionSnapshot } from "../src/modules/session/sessionSnapshot";
import { ENGINE_MODES } from "../src/modules/ai/types";
import {
  getVerifiedProviderResume,
  sessionIDKey,
} from "../src/modules/session/providerBinding";
import {
  SESSION_HISTORY_STORAGE_VERSION,
  type SessionHistoryFileOps,
  type SessionHistorySnapshot,
} from "../src/modules/session/historyTypes";
import { SessionHistoryRepository } from "../src/modules/session/sessionHistoryRepository";
import { SessionHistoryService } from "../src/modules/session/sessionHistoryService";
import type { ComprehensionCheckState } from "../src/modules/comprehensionCheck/types";
import { buildSessionContinuity } from "../src/modules/session/continuity";
import { buildReaderActionQuestion } from "../src/modules/readerActionPrompt";
import type { RequestContextSnapshot } from "../src/modules/context/requestContext";
import { persistChatDraftSubmission } from "../src/modules/ui/chatAdmission";
import {
  clearChatDrafts,
  createChatDraftSubmission,
  consumeChatDraft,
  getChatDraft,
  restoreChatDraft,
  updateChatDraft,
} from "../src/modules/ui/chatDraft";
import {
  buildInitialCriticalReadState,
  completeCriticalReadStep,
  continueWithoutPriorWork,
  failCriticalReadPriorWorkSearch,
  getCriticalReadPriorWorkGap,
  markCriticalReadStepRunning,
  reviseCriticalReadStep,
  startCriticalRead,
} from "../src/modules/criticalRead/workflow";
import { buildCriticalReadReportMarkdown } from "../src/modules/criticalRead/report";
import type { CriticalReadState } from "../src/modules/criticalRead/types";
import { discoveryResultToRecommendationGroups } from "../src/modules/relatedRecommendations";
import { verifiedDiscovery } from "./helpers/discoveryResult";

class MemoryFileOps implements SessionHistoryFileOps {
  files = new Map<string, string>();
  directories = new Set<string>();
  throwOnMissingRead = true;

  async ensureDirectory(path: string) {
    this.directories.add(path);
  }

  async readText(path: string) {
    if (!this.files.has(path)) {
      if (this.throwOnMissingRead) {
        throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      }
      return undefined;
    }

    return this.files.get(path);
  }

  async writeTextAtomic(path: string, contents: string) {
    this.files.set(path, contents);
  }

  async remove(path: string) {
    this.files.delete(path);
  }

  async exists(path: string) {
    return this.files.has(path) || this.directories.has(path);
  }

  async listDirectory(path: string) {
    const normalizedPrefix = path.replace(/\/+$/, "");
    return [...this.files.keys()].filter(
      (filePath) =>
        filePath.startsWith(`${normalizedPrefix}/`) ||
        filePath.startsWith(`${normalizedPrefix}\\`),
    );
  }
}

function buildMasteryState(): ComprehensionCheckState {
  return {
    phase: "complete",
    running: false,
    status: "Complete",
    finalReport: "## Final report\n\nThe grounding boundary is preserved.",
    currentQuestion: "What tradeoff matters most?",
    rounds: [
      {
        question: "What tradeoff matters most?",
        userAnswer: "Storage complexity versus restore fidelity.",
        evaluation: "Accurate",
        understood: true,
        explanation: "The answer preserved the core design tradeoff.",
      },
    ],
    topics: [
      {
        topic: "Session restore fidelity",
        understood: true,
        confidence: 0.9,
      },
    ],
  };
}

function installGlobals(prefs: Record<string, unknown>) {
  const previousAddon = (globalThis as { addon?: unknown }).addon;
  const previousZotero = (globalThis as { Zotero?: unknown }).Zotero;
  const prefWrites = new Map<string, unknown>();

  const runtime = {
    data: {
      currentSessionId: undefined,
      modeOverrides: new Map<number, "claude_code" | "codex_cli">(),
      paperArtifactStates: new Map(),
      relatedRecommendationStates: new Map(),
      comprehensionCheckStates: new Map(),
      criticalReadStates: new Map(),
      recentCodexModels: [],
    },
  };
  (globalThis as { addon?: unknown }).addon = runtime;

  (globalThis as { Zotero?: unknown }).Zotero = {
    Prefs: {
      get: (key: string) => {
        const prefKey = key.split(".").pop() || key;
        if (prefKey in prefs) {
          return prefs[prefKey];
        }
        return true;
      },
      set: (key: string, value: unknown) => {
        const prefKey = key.split(".").pop() || key;
        prefWrites.set(prefKey, value);
        return value;
      },
      clear: () => undefined,
    },
  };

  return {
    data: runtime.data,
    prefWrites,
    restore() {
      (globalThis as { addon?: unknown }).addon = previousAddon;
      (globalThis as { Zotero?: unknown }).Zotero = previousZotero;
    },
  };
}

function createService(prefs: Record<string, unknown>) {
  const globals = installGlobals(prefs);
  const fileOps = new MemoryFileOps();
  const repository = new SessionHistoryRepository({
    rootDir: "/session-history",
    fileOps,
    now: () => new Date("2026-04-14T09:30:00.000Z"),
  });
  const service = new SessionHistoryService({
    repository,
    now: () => new Date("2026-04-14T09:30:00.000Z"),
  });

  return { globals, fileOps, repository, service };
}

function pdfContext(
  itemID: number,
  attachmentKey = "A",
  contentFingerprint = "v1",
): RequestContextSnapshot {
  return {
    itemID,
    sourceID: `zotero:1:PAPER:${attachmentKey}`,
    contentFingerprint,
    source: {
      libraryID: 1,
      itemKey: "PAPER",
      attachmentKey,
      standaloneAttachment: false,
    },
    attachmentID: attachmentKey === "A" ? 21 : 22,
    paperTitle: "Paper",
    capturedAt: "2026-10-01T00:00:00Z",
    annotations: [],
    warnings: [],
  };
}

function deferNextSnapshotRead(repository: SessionHistoryRepository) {
  const read = repository.readSessionSnapshot.bind(repository);
  let release!: () => void;
  let notifyEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    notifyEntered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let shouldBlock = true;
  repository.readSessionSnapshot = async (...args) => {
    if (shouldBlock) {
      shouldBlock = false;
      notifyEntered();
      await blocked;
    }
    return read(...args);
  };
  return { entered, release, read };
}

for (const active of [true, false])
  for (const mode of ["disabled", "prompts-only"] as const)
    test(`${active ? "active" : "inactive"} answer is not written after a switch to ${mode} during a snapshot read`, async () => {
      const prefs = {
        privacySavePromptsOnly: false,
        saveDocumentSessions: true,
      };
      const { service, globals, repository, fileOps } = createService(prefs);
      const itemID = 8931;
      const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
      let sessionId = "";
      let gate: ReturnType<typeof deferNextSnapshotRead> | undefined;
      try {
        sessionId = (
          await service.persistUserMessage({ ...paper, text: "Question" })
        ).sessionId;
        if (!active) await service.startNewSessionDraft(paper);
        const before = new Map(fileOps.files);
        gate = deferNextSnapshotRead(repository);
        const pending = service.persistAssistantTurn({
          ...paper,
          sessionId,
          success: true,
          assistantText: "Private answer",
        });
        await gate.entered;
        prefs.saveDocumentSessions = mode !== "disabled";
        prefs.privacySavePromptsOnly = mode === "prompts-only";
        gate.release();
        assert.equal(await pending, undefined);
        assert.deepEqual(fileOps.files, before);
        if (active)
          assert.equal(
            messageStore.listRaw(sessionId).at(-1)?.text,
            "Private answer",
          );
      } finally {
        gate?.release();
        messageStore.clear(sessionId);
        sessionStore.reset(itemID);
        globals.restore();
      }
    });

for (const setting of [
  "privacySavePromptsOnly",
  "privacyRedactLocalFilePaths",
] as const)
  test(`enabling ${setting} during repository preparation cancels both snapshot and index writes`, async () => {
    const prefs = {
      privacySavePromptsOnly: false,
      privacyRedactLocalFilePaths: false,
    };
    const { service, globals, fileOps } = createService(prefs);
    const itemID = 8932;
    const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
    let sessionId = "";
    try {
      sessionId = (
        await service.persistUserMessage({ ...paper, text: "Question" })
      ).sessionId;
      const before = new Map(fileOps.files);
      const ensure = fileOps.ensureDirectory.bind(fileOps);
      fileOps.ensureDirectory = async (path) => {
        await ensure(path);
        prefs[setting] = true;
      };
      const saved = await service.persistAssistantTurn({
        ...paper,
        sessionId,
        success: true,
        assistantText: "Private answer",
      });
      assert.equal(prefs[setting], true);
      assert.equal(saved, undefined);
      assert.deepEqual(fileOps.files, before);
    } finally {
      messageStore.clear(sessionId);
      sessionStore.reset(itemID);
      globals.restore();
    }
  });

test("a late callback in prompts-only mode leaves a previously saved full conversation intact", async () => {
  const { service, globals, repository, fileOps } = createService({
    privacySavePromptsOnly: true,
  });
  const itemID = 8933;
  const snapshot = buildSavedSnapshot(itemID);
  try {
    await repository.saveSessionSnapshot({
      paperItemID: itemID,
      paperTitle: "Paper",
      snapshot,
    });
    const before = new Map(fileOps.files);
    const saved = await service.persistAssistantTurn({
      itemID,
      sessionId: snapshot.sessionId,
      paperTitle: "Paper",
      mode: "codex_cli",
      success: true,
      assistantText: "Private answer",
      resumeSessionId: "new-thread",
    });
    assert.equal(saved, undefined);
    assert.deepEqual(fileOps.files, before);
  } finally {
    globals.restore();
  }
});

test("drawing source reopens with its assistant turn only when answer history is enabled", async () => {
  for (const promptsOnly of [false, true]) {
    const { service, globals, fileOps } = createService({
      privacySavePromptsOnly: promptsOnly,
    });
    const itemID = 9821;
    let sessionId: string | undefined;
    try {
      const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
      const session = await service.persistUserMessage({
        ...paper,
        text: "Show its shape",
      });
      sessionId = session.sessionId;
      const answerMarkdown =
        "Input $X$\n\n```pp-draw\ncaption Input shape\ntensor B | T | D\n```";
      await service.persistAssistantTurn({
        ...paper,
        sessionId,
        success: true,
        assistantText: JSON.stringify({
          paperpilotChatVersion: 1,
          answerMarkdown,
          citationCandidates: [],
        }),
      });
      assert.equal(
        [...fileOps.files.values()].some((data) => data.includes("pp-draw")),
        !promptsOnly,
      );
      messageStore.clear(sessionId);
      sessionStore.reset(itemID);
      assert.ok(await service.openSavedSession({ itemID, sessionId }));
      assert.deepEqual(
        messageStore.list(sessionId).map((m) => m.text),
        promptsOnly ? ["Show its shape"] : ["Show its shape", answerMarkdown],
      );
    } finally {
      if (sessionId) messageStore.clear(sessionId);
      sessionStore.reset(itemID);
      globals.restore();
    }
  }
});

test("a delayed pin save cannot overwrite a completed assistant turn", async () => {
  const { service, globals, repository } = createService({
    privacySavePromptsOnly: false,
  });
  const itemID = 8901;
  let gate: ReturnType<typeof deferNextSnapshotRead> | undefined;
  let sessionID: string | undefined;
  try {
    const session = await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "Question",
    });
    sessionID = session.sessionId;
    const question = messageStore.listRaw(sessionID)[0];
    const attempt = question.attempts?.at(-1);
    assert.ok(attempt);
    gate = deferNextSnapshotRead(repository);
    const pinned = service.togglePin({
      itemID,
      messageId: question.id,
      paperTitle: "Paper",
    });
    await gate.entered;
    const completed = service.persistAssistantTurn({
      itemID,
      sessionId: sessionID,
      mode: "codex_cli",
      paperTitle: "Paper",
      assistantText: "Final answer",
      success: true,
      turnId: question.turnId,
      attemptId: attempt.id,
    });
    gate.release();
    await Promise.all([pinned, completed]);
    const saved = await gate.read(itemID, sessionID);
    assert.deepEqual(
      saved?.messages?.map((message) => message.text),
      ["Question", "Final answer"],
    );
    assert.equal(saved?.pins?.[0].messageId, question.id);
    assert.equal(saved?.messages?.[0].attempts?.[0].state, "completed");
  } finally {
    gate?.release();
    if (sessionID) messageStore.clear(sessionID);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("rename and later persistence keep their order behind an in-flight save", async () => {
  const { service, globals, repository } = createService({
    privacySavePromptsOnly: false,
  });
  const itemID = 8902;
  let gate: ReturnType<typeof deferNextSnapshotRead> | undefined;
  let sessionID: string | undefined;
  try {
    const session = await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "Question",
    });
    sessionID = session.sessionId;
    gate = deferNextSnapshotRead(repository);
    const earlierSave = service.persistActiveSession({
      itemID,
      paperTitle: "Paper",
    });
    await gate.entered;
    const renamed = service.renameSavedSession({
      itemID,
      sessionId: sessionID,
      title: "My chosen title",
    });
    const laterSave = service.persistActiveSession({
      itemID,
      paperTitle: "Paper",
    });
    gate.release();
    await Promise.all([earlierSave, renamed, laterSave]);
    assert.equal(
      (await gate.read(itemID, sessionID))?.title,
      "My chosen title",
    );
    assert.equal(sessionStore.get(itemID)?.threadTitle, "My chosen title");
  } finally {
    gate?.release();
    if (sessionID) messageStore.clear(sessionID);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

for (const deleteAll of [false, true])
  test(`queued ${deleteAll ? "delete all" : "delete session"} cannot be undone by an older save`, async () => {
    const { service, globals, repository } = createService({
      privacySavePromptsOnly: false,
    });
    const itemID = deleteAll ? 8904 : 8903;
    let gate: ReturnType<typeof deferNextSnapshotRead> | undefined;
    let sessionID: string | undefined;
    try {
      const session = await service.persistUserMessage({
        itemID,
        mode: "codex_cli",
        paperTitle: "Paper",
        text: "Question",
      });
      sessionID = session.sessionId;
      gate = deferNextSnapshotRead(repository);
      const save = service.persistActiveSession({
        itemID,
        paperTitle: "Paper",
      });
      await gate.entered;
      const deleted = deleteAll
        ? service.deleteAllSavedSessions({ itemID })
        : service.deleteSavedSession({ itemID, sessionId: sessionID });
      const afterDelete = service.persistActiveSession({
        itemID,
        paperTitle: "Paper",
      });
      gate.release();
      await Promise.all([save, deleted]);
      assert.equal(await afterDelete, undefined);
      assert.equal(await gate.read(itemID, sessionID), undefined);
      assert.deepEqual(await service.listSavedSessions({ itemID }), []);
      assert.equal(sessionStore.get(itemID), undefined);
    } finally {
      gate?.release();
      if (sessionID) messageStore.clear(sessionID);
      sessionStore.reset(itemID);
      globals.restore();
    }
  });

test("a rejected persistence operation does not poison the next save", async () => {
  const { service, globals, repository, fileOps } = createService({
    privacySavePromptsOnly: false,
  });
  const itemID = 8905;
  let sessionID: string | undefined;
  try {
    const session = await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "Question",
    });
    sessionID = session.sessionId;
    const write = fileOps.writeTextAtomic.bind(fileOps);
    let failOnce = true;
    fileOps.writeTextAtomic = async (path, contents) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Transient write failure");
      }
      return write(path, contents);
    };
    const failed = service.persistActiveSession({
      itemID,
      paperTitle: "Paper",
    });
    const recovered = service.renameSavedSession({
      itemID,
      sessionId: sessionID,
      title: "Recovered title",
    });
    await assert.rejects(failed, /Transient write failure/);
    await recovered;
    assert.equal(
      (await repository.readSessionSnapshot(itemID, sessionID))?.title,
      "Recovered title",
    );
  } finally {
    if (sessionID) messageStore.clear(sessionID);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("opening a saved conversation waits for the previous session save", async () => {
  const { service, globals, repository } = createService({
    privacySavePromptsOnly: false,
  });
  const itemID = 8908;
  const sessionIDs: string[] = [];
  let gate: ReturnType<typeof deferNextSnapshotRead> | undefined;
  try {
    const saved = await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "Saved question",
    });
    sessionIDs.push(saved.sessionId);
    const current = await service.startNewSessionDraft({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
    });
    sessionIDs.push(current.sessionId);
    await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "Current question",
    });
    gate = deferNextSnapshotRead(repository);
    const saving = service.persistActiveSession({
      itemID,
      paperTitle: "Paper",
    });
    await gate.entered;
    const opening = service.openSavedSession({
      itemID,
      sessionId: saved.sessionId,
    });
    gate.release();
    await Promise.all([saving, opening]);
    assert.equal(sessionStore.get(itemID)?.sessionId, saved.sessionId);
    assert.equal(
      (await gate.read(itemID, current.sessionId))?.messages?.[0].text,
      "Current question",
    );
  } finally {
    gate?.release();
    for (const sessionID of sessionIDs) messageStore.clear(sessionID);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test(
  "a slow save for one paper does not block another paper",
  { timeout: 2000 },
  async () => {
    const { service, globals, repository } = createService({
      privacySavePromptsOnly: false,
    });
    const itemID = 8906;
    const otherItemID = 8907;
    const sessionIDs: string[] = [];
    let gate: ReturnType<typeof deferNextSnapshotRead> | undefined;
    try {
      const session = await service.persistUserMessage({
        itemID,
        mode: "codex_cli",
        paperTitle: "Paper A",
        text: "Question A",
      });
      sessionIDs.push(session.sessionId);
      gate = deferNextSnapshotRead(repository);
      const slowSave = service.persistActiveSession({
        itemID,
        paperTitle: "Paper A",
      });
      await gate.entered;
      const other = await service.persistUserMessage({
        itemID: otherItemID,
        mode: "codex_cli",
        paperTitle: "Paper B",
        text: "Question B",
      });
      sessionIDs.push(other.sessionId);
      assert.equal(
        (await gate.read(otherItemID, other.sessionId))?.messages?.[0].text,
        "Question B",
      );
      gate.release();
      await slowSave;
    } finally {
      gate?.release();
      for (const sessionID of sessionIDs) messageStore.clear(sessionID);
      sessionStore.reset(itemID);
      sessionStore.reset(otherItemID);
      globals.restore();
    }
  },
);

test("logical request Retry groups attempts and ignores delayed terminal callbacks", async () => {
  const { service, globals } = createService({ privacySavePromptsOnly: false });
  const itemID = 8101;
  try {
    const session = await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "Explain the result",
      requestContext: pdfContext(itemID),
      turnId: "stable-turn",
      responseLength: "short",
    });
    const firstAttempt = session.lastAttemptId!;
    await service.persistAssistantTurn({
      itemID,
      sessionId: session.sessionId,
      mode: "codex_cli",
      paperTitle: "Paper",
      assistantText: "Safe failure",
      success: false,
      turnId: "stable-turn",
      attemptId: firstAttempt,
    });
    const retry = await service.startRetry({
      itemID,
      paperTitle: "Paper",
      turnId: "stable-turn",
    });
    assert.equal(retry.request.responseLength, "short");
    await service.persistAssistantTurn({
      itemID,
      sessionId: session.sessionId,
      mode: "codex_cli",
      paperTitle: "Paper",
      assistantText: "Final answer",
      success: true,
      turnId: "stable-turn",
      attemptId: retry.attempt.id,
    });
    await service.persistAssistantTurn({
      itemID,
      sessionId: session.sessionId,
      mode: "codex_cli",
      paperTitle: "Paper",
      assistantText: "Late failure",
      success: false,
      turnId: "stable-turn",
      attemptId: retry.attempt.id,
    });
    const messages = messageStore.listRaw(session.sessionId);
    assert.equal(
      messages.filter((message) => message.role === "user").length,
      1,
    );
    assert.deepEqual(
      messages[0].attempts?.map((attempt) => attempt.state),
      ["failed", "completed"],
    );
    assert.equal(
      messages.filter((message) => message.text === "Final answer").length,
      1,
    );
    assert.ok(!messages.some((message) => message.text === "Late failure"));
    const continuity = buildSessionContinuity({
      sessionId: session.sessionId,
      sourceID: pdfContext(itemID).sourceID,
      sourceFingerprint: "v1",
    });
    assert.match(continuity.text, /Final answer/);
    assert.doesNotMatch(continuity.text, /Safe failure|Late failure/);
  } finally {
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("repeating persistence after an index write failure keeps one turn and one attempt", async () => {
  const { service, fileOps, globals } = createService({
    privacySavePromptsOnly: false,
  });
  const itemID = 8102;
  const write = fileOps.writeTextAtomic.bind(fileOps);
  let fail = true;
  fileOps.writeTextAtomic = async (path, contents) => {
    if (fail && path.endsWith("index.json")) {
      fail = false;
      throw new Error("disk interrupted");
    }
    await write(path, contents);
  };
  try {
    const request = {
      itemID,
      mode: "codex_cli" as const,
      paperTitle: "Paper",
      text: "Same request",
      turnId: "durable-turn",
    };
    await assert.rejects(
      service.persistUserMessage(request),
      /disk interrupted/,
    );
    const session = await service.persistUserMessage(request);
    const users = messageStore
      .listRaw(session.sessionId)
      .filter((message) => message.role === "user");
    assert.equal(users.length, 1);
    assert.equal(users[0].attempts?.length, 1);
    assert.equal((await service.listSavedSessions({ itemID })).length, 1);
    await assert.rejects(
      service.persistUserMessage({ ...request, text: "Changed request" }),
      /changed/,
    );
  } finally {
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("composer storage rejection restores the same request and resend creates only another attempt", async () => {
  const { service, fileOps, globals } = createService({
    privacySavePromptsOnly: false,
  });
  const itemID = 8110;
  clearChatDrafts();
  const session = sessionStore.getOrCreate(itemID, "codex_cli", "Paper");
  const admitted = updateChatDraft(itemID, session.sessionId, {
    text: "Original question",
    responseLength: "short",
  });
  const submission = createChatDraftSubmission({
    question: admitted.text,
    responseLength: admitted.responseLength,
    executionSettings: {
      mode: "codex_cli",
      model: "captured-model",
      responseLanguage: "English",
    },
  });
  const write = fileOps.writeTextAtomic.bind(fileOps);
  let rejectWrites = true;
  fileOps.writeTextAtomic = async (path, contents) => {
    if (rejectWrites && path.endsWith("index.json"))
      throw new Error("storage unavailable");
    await write(path, contents);
  };
  try {
    consumeChatDraft(itemID, session.sessionId, admitted.revision);
    await assert.rejects(
      persistChatDraftSubmission(
        { itemID, paperTitle: "Paper", mode: "codex_cli", submission },
        service,
      ),
      /storage unavailable/,
    );
    assert.equal(
      restoreChatDraft(itemID, session.sessionId, admitted, submission),
      true,
    );
    const restored = getChatDraft(itemID, session.sessionId);
    assert.equal(restored.text, admitted.text);
    assert.equal(
      service.getCurrentTurn({ itemID, turnId: submission.turnId })
        ?.attempts?.[0].state,
      "failed",
    );
    rejectWrites = false;
    consumeChatDraft(itemID, session.sessionId, restored.revision);
    const resent = await persistChatDraftSubmission(
      {
        itemID,
        paperTitle: "Paper",
        mode: "codex_cli",
        submission: restored.submission!,
      },
      service,
    );
    const users = messageStore
      .listRaw(resent.sessionId)
      .filter((message) => message.role === "user");
    assert.equal(users.length, 1);
    assert.deepEqual(
      users[0].attempts?.map((attempt) => attempt.state),
      ["failed", "pending"],
    );
    assert.deepEqual(users[0].request, submission.request);
    assert.equal((await service.listSavedSessions({ itemID })).length, 1);
  } finally {
    clearChatDrafts();
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("answer and edit forks preserve exact prefixes and never copy provider bindings or later state", async () => {
  const { service, globals, repository } = createService({
    privacySavePromptsOnly: false,
  });
  const itemID = 8103;
  try {
    const original = await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "First question",
    });
    await service.persistAssistantTurn({
      itemID,
      sessionId: original.sessionId,
      mode: "codex_cli",
      paperTitle: "Paper",
      assistantText: "First answer",
      success: true,
      resumeSessionId: "actual-provider-id",
    });
    const firstPair = [...messageStore.listRaw(original.sessionId)];
    await service.togglePin({
      itemID,
      messageId: firstPair[0].id,
      paperTitle: "Paper",
    });
    await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "Second question",
      requestContext: pdfContext(itemID, "A", "pdf-v1"),
    });
    await service.persistAssistantTurn({
      itemID,
      sessionId: original.sessionId,
      mode: "codex_cli",
      paperTitle: "Paper",
      assistantText: "Second answer",
      success: true,
    });
    const laterAnswer = messageStore.listRaw(original.sessionId).at(-1)!;
    await service.togglePin({
      itemID,
      messageId: laterAnswer.id,
      paperTitle: "Paper",
    });
    await service.setSummary({
      itemID,
      text: "Later summary",
      basedOnMessageId: laterAnswer.id,
      sourceFingerprint: "pdf-v1",
      paperTitle: "Paper",
    });
    const { data } = globals;
    const later = buildSavedSnapshot(itemID);
    const addLaterWork = (sessionID: string) => {
      data.paperArtifactStates.set(itemID, later.paperArtifacts);
      data.relatedRecommendationStates.set(
        itemID,
        later.relatedRecommendations,
      );
      data.comprehensionCheckStates.set(itemID, {
        ...buildMasteryState(),
        sessionID,
      });
      data.criticalReadStates.set(itemID, later.criticalRead);
    };
    const checkBranch = async (sessionId: string) => {
      for (const states of [
        data.paperArtifactStates,
        data.relatedRecommendationStates,
        data.comprehensionCheckStates,
        data.criticalReadStates,
      ])
        assert.equal(states.has(itemID), false);
      const saved = await repository.readSessionSnapshot(itemID, sessionId);
      assert.ok(saved);
      assert.equal(saved.paperArtifacts, undefined);
      assert.equal(saved.relatedRecommendations, undefined);
      assert.equal(saved.mastery, undefined);
      assert.equal(saved.criticalRead, undefined);
    };
    addLaterWork(original.sessionId);
    const branch = await service.forkSession({
      itemID,
      sessionId: original.sessionId,
      messageId: firstPair[1].id,
      kind: "answer",
      paperTitle: "Paper",
    });
    assert.notEqual(branch.sessionId, original.sessionId);
    await checkBranch(branch.sessionId);
    const savedParent = await repository.readSessionSnapshot(
      itemID,
      original.sessionId,
    );
    assert.ok(savedParent?.paperArtifacts);
    assert.ok(savedParent.relatedRecommendations);
    assert.ok(savedParent.mastery);
    assert.ok(savedParent.criticalRead);
    assert.deepEqual(
      messageStore.listRaw(branch.sessionId).map((message) => message.id),
      firstPair.map((message) => message.id),
    );
    assert.equal(branch.lastCodexSessionID, undefined);
    assert.equal(branch.providerBindings, undefined);
    assert.equal(branch.summary, undefined);
    assert.deepEqual(
      branch.pins?.map((pin) => pin.messageId),
      [firstPair[0].id],
    );
    assert.equal(messageStore.listRaw(original.sessionId).length, 4);
    addLaterWork(branch.sessionId);
    const edit = await service.forkSession({
      itemID,
      sessionId: original.sessionId,
      messageId: laterAnswer.id,
      kind: "edit",
      paperTitle: "Paper",
    });
    await checkBranch(edit.sessionId);
    assert.deepEqual(
      messageStore.listRaw(edit.sessionId).map((message) => message.id),
      firstPair.map((message) => message.id),
    );
    assert.equal(edit.branch?.kind, "edit");
  } finally {
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("a failed branch save leaves the parent and its work active", async () => {
  const itemID = 8152;
  const { service, repository, globals } = createService({
    privacySavePromptsOnly: false,
  });
  const snapshot = buildSavedSnapshot(itemID);
  const { sessionId } = snapshot;
  try {
    await repository.saveSessionSnapshot({
      paperItemID: itemID,
      paperTitle: "Paper",
      snapshot,
    });
    await service.openSavedSession({ itemID, sessionId });
    const save = repository.saveSessionSnapshot.bind(repository);
    repository.saveSessionSnapshot = async (params) => {
      if (params.snapshot.branch) throw new Error("Branch write failed");
      return save(params);
    };
    await assert.rejects(
      service.forkSession({
        itemID,
        sessionId,
        messageId: "message-2",
        kind: "answer",
        paperTitle: "Paper",
      }),
      /Branch write failed/,
    );
    assert.equal(sessionStore.get(itemID)?.sessionId, sessionId);
    assert.equal(globals.data.currentSessionId, sessionId);
    assert.deepEqual(
      globals.data.paperArtifactStates.get(itemID),
      snapshot.paperArtifacts,
    );
    assert.ok(globals.data.comprehensionCheckStates.get(itemID));
  } finally {
    messageStore.clear(sessionId);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("clearing the only Workbench card updates the saved session and index without saving blank drafts", async () => {
  const itemID = 8151;
  const params = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
  const { service, repository, globals } = createService({
    privacySavePromptsOnly: false,
  });
  const cards = globals.data.paperArtifactStates;
  const empty = { running: false, status: "Cleared 1 card", cards: [] };
  try {
    const { sessionId } = service.ensureDraftSession(params);
    cards.set(itemID, empty);
    await service.persistActiveSession(params);
    assert.deepEqual(await repository.listSessions(itemID), []);
    cards.set(itemID, buildSavedSnapshot(itemID).paperArtifacts);
    await service.persistActiveSession(params);
    assert.equal((await repository.listSessions(itemID))[0].hasArtifacts, true);
    cards.set(itemID, empty);
    await service.persistActiveSession(params);
    await service.startNewSessionDraft(params);
    const [entry] = await repository.listSessions(itemID);
    assert.equal(entry.sessionId, sessionId);
    assert.equal(entry.hasArtifacts, false);
    assert.equal(entry.messageCount, 0);
    assert.ok(await service.openSavedSession({ itemID, sessionId }));
    assert.equal(cards.has(itemID), false);
  } finally {
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("new continuity, pin and summary metadata follows all history modes", async () => {
  for (const mode of ["full", "prompts-only", "off"] as const) {
    const { service, fileOps, globals } = createService({
      privacySavePromptsOnly: mode === "prompts-only",
      saveDocumentSessions: mode !== "off",
    });
    const itemID =
      mode === "full" ? 8104 : mode === "prompts-only" ? 8105 : 8106;
    try {
      const session = await service.persistUserMessage({
        itemID,
        mode: "codex_cli",
        paperTitle: "Paper",
        text: "User definition keeps its meaning",
        requestContext: pdfContext(itemID),
      });
      await service.persistAssistantTurn({
        itemID,
        sessionId: session.sessionId,
        mode: "codex_cli",
        paperTitle: "Paper",
        assistantText: "PRIVATE_ASSISTANT_ANSWER",
        success: true,
      });
      const records = messageStore.listRaw(session.sessionId);
      for (const record of records)
        await service.togglePin({
          itemID,
          messageId: record.id,
          paperTitle: "Paper",
        });
      if (mode !== "prompts-only")
        await service.setSummary({
          itemID,
          text: "PRIVATE_SUMMARY",
          basedOnMessageId: records[1].id,
          sourceFingerprint: "v1",
          paperTitle: "Paper",
        });
      else
        await assert.rejects(
          service.setSummary({
            itemID,
            text: "PRIVATE_SUMMARY",
            basedOnMessageId: records[1].id,
            sourceFingerprint: "v1",
          }),
          /prompts-only/,
        );
      const stored = [...fileOps.files.values()].join("\n");
      const continuity = buildSessionContinuity({
        sessionId: session.sessionId,
        sourceID: pdfContext(itemID).sourceID,
        sourceFingerprint: "v1",
      });
      if (mode === "full") {
        assert.match(stored, /PRIVATE_ASSISTANT_ANSWER/);
        assert.match(continuity.text, /PRIVATE_SUMMARY/);
        assert.ok(
          continuity.text.indexOf("User definition") <
            continuity.text.indexOf("PRIVATE_SUMMARY"),
        );
        assert.ok(
          continuity.text.indexOf("PRIVATE_SUMMARY") <
            continuity.text.indexOf("PRIVATE_ASSISTANT_ANSWER"),
        );
        const bounded = buildSessionContinuity({
          sessionId: session.sessionId,
          sourceID: pdfContext(itemID).sourceID,
          sourceFingerprint: "v1",
          maxChars: 150,
        });
        assert.equal(bounded.usedSummary, true);
        assert.equal(bounded.includedPins, 1);
      } else {
        assert.doesNotMatch(stored, /PRIVATE_ASSISTANT_ANSWER|PRIVATE_SUMMARY/);
        assert.doesNotMatch(
          continuity.text,
          /PRIVATE_ASSISTANT_ANSWER|PRIVATE_SUMMARY/,
        );
      }
      if (mode === "off") assert.equal(fileOps.files.size, 0);
      assert.match(continuity.text, /User definition/);
      assert.ok(
        buildSessionContinuity({
          sessionId: session.sessionId,
          sourceID: pdfContext(itemID).sourceID,
          sourceFingerprint: "v1",
          maxChars: 30,
        }).text.length <= 30,
      );
    } finally {
      sessionStore.reset(itemID);
      globals.restore();
    }
  }
});

test("continuity isolates attachments, PDF revisions, unbound history, pins and old summaries in a branch", async () => {
  const { service, globals } = createService({ privacySavePromptsOnly: false });
  const itemID = 8120;
  const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
  const ids = new Set<string>();
  try {
    const a = pdfContext(itemID);
    const b = pdfContext(itemID, "B");
    const scope = { itemID, sourceID: a.sourceID, sourceFingerprint: "v1" };
    for (const [label, requestContext] of [
      ["SIBLING", b],
      ["REPLACED", pdfContext(itemID, "A", "old")],
      ["UNKNOWN", undefined],
      ["CURRENT", a],
    ] as const) {
      const session = await service.persistUserMessage({
        ...paper,
        requestContext,
        text: `${label} question`,
      });
      ids.add(session.sessionId);
      await service.persistAssistantTurn({
        ...paper,
        sessionId: session.sessionId,
        assistantText: `${label} answer`,
        success: true,
      });
      for (const message of messageStore.listRaw(session.sessionId).slice(-2))
        await service.togglePin({ ...paper, messageId: message.id });
    }
    const sessionId = sessionStore.get(itemID)?.sessionId;
    assert.ok(sessionId);
    const last = messageStore.listRaw(sessionId).at(-1);
    assert.ok(last);
    const current = service.getContinuityContext(scope);
    assert.equal(current.includedTurns, 1);
    assert.equal(current.includedPins, 2);
    assert.equal(current.omitted, 3);
    assert.match(current.text, /CURRENT question\nassistant: CURRENT answer/);
    assert.doesNotMatch(current.text, /SIBLING|REPLACED|UNKNOWN/);
    await service.setSummary({
      ...paper,
      basedOnMessageId: last.id,
      sourceFingerprint: "v1",
      text: "CURRENT recap",
    });
    assert.equal(service.getContinuityContext(scope).usedSummary, true);
    const sibling = service.getContinuityContext({
      ...scope,
      sourceID: b.sourceID,
    });
    assert.equal(sibling.usedSummary, false);
    assert.match(sibling.text, /SIBLING answer/);
    assert.doesNotMatch(sibling.text, /CURRENT|REPLACED|UNKNOWN/);
    const legacy = sessionStore.get(itemID)?.summary;
    assert.ok(legacy);
    delete legacy.sourceID;
    assert.equal(service.getContinuityContext(scope).usedSummary, false);
    const branch = await service.forkSession({
      ...paper,
      sessionId,
      messageId: last.id,
      kind: "answer",
    });
    ids.add(branch.sessionId);
    const retained = service.getContinuityContext(scope);
    assert.equal(retained.includedPins, 2);
    assert.doesNotMatch(retained.text, /SIBLING|REPLACED|UNKNOWN/);
    assert.equal(
      service.getContinuityContext({ ...scope, sourceFingerprint: "new" }).text,
      "",
    );
  } finally {
    for (const id of ids) messageStore.clear(id);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("local continuity survives a sync-only version bump without accepting a sibling or updated PDF", async () => {
  const { service, globals } = createService({ privacySavePromptsOnly: false });
  const itemID = 8125;
  const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
  const metadata = "574982:1788622743528:2026-09-05 15:39:03";
  const original = pdfContext(itemID, "A", "577:" + metadata);
  const synced = pdfContext(itemID, "A", "582:" + metadata);
  const samePDF = {
    itemID,
    sourceID: synced.sourceID,
    sourceFingerprint: synced.contentFingerprint,
  };
  const changed = [
    { ...samePDF, sourceID: pdfContext(itemID, "B").sourceID },
    {
      ...samePDF,
      sourceFingerprint: "582:574983:1788622743528:2026-09-05 15:39:03",
    },
    {
      ...samePDF,
      sourceFingerprint: "582:unknown:1788622743528:2026-09-05 15:39:03",
    },
  ];
  let sessionId = "";
  try {
    const session = await service.persistUserMessage({
      ...paper,
      text: "Bound question",
      requestContext: original,
    });
    sessionId = session.sessionId;
    await service.persistAssistantTurn({
      ...paper,
      sessionId,
      assistantText: "Bound answer",
      success: true,
    });
    const [user, answer] = messageStore.listRaw(sessionId);
    await service.togglePin({ ...paper, messageId: user.id });
    const before = service.getContinuityContext(samePDF);
    assert.equal(before.includedTurns, 1);
    assert.equal(before.includedPins, 1);
    assert.match(before.text, /Bound answer/);
    await service.setSummary({
      ...paper,
      text: "Bound recap",
      basedOnMessageId: answer.id,
      sourceFingerprint: original.contentFingerprint,
    });
    const after = service.getContinuityContext(samePDF);
    assert.equal(after.usedSummary, true);
    assert.equal(after.includedTurns, 0);
    assert.match(after.text, /Bound recap/);
    for (const scope of changed)
      assert.equal(service.getContinuityContext(scope).text, "");
    const summary = sessionStore.get(itemID)?.summary;
    assert.ok(summary && answer.requestContext);
    // Persisted data can predate fingerprints or have malformed fields.
    // A one-element array would stringify to a valid fingerprint.
    for (const invalid of [undefined, [original.contentFingerprint], 42]) {
      Object.assign(summary, { sourceFingerprint: invalid });
      assert.equal(service.getContinuityContext(samePDF).usedSummary, false);
      summary.sourceFingerprint = original.contentFingerprint;
      Object.assign(answer.requestContext, { contentFingerprint: invalid });
      const malformed = service.getContinuityContext(samePDF);
      assert.equal(malformed.usedSummary, false);
      assert.equal(malformed.includedTurns, 0);
      answer.requestContext.contentFingerprint = original.contentFingerprint;
    }
  } finally {
    messageStore.clear(sessionId);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("symbol search distinguishes T from t, model and train while prose search still folds case", async () => {
  const { service, globals } = createService({ privacySavePromptsOnly: false });
  const itemID = 8126;
  const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
  let sessionId = "";
  try {
    for (const text of [
      "The trained model uses T_max >= 3 and t = 1.",
      "T > 0",
      "𝑇 varies.",
      "한글T기호",
    ]) {
      sessionId = (await service.persistUserMessage({ ...paper, text }))
        .sessionId;
    }
    for (const scope of ["current", "saved"] as const) {
      const find = async (query: string) =>
        (await service.searchMessages({ itemID, scope, query })).map(
          (hit) => hit.text,
        );
      assert.deepEqual(await find("T"), ["T > 0", "𝑇 varies.", "한글T기호"]);
      assert.deepEqual(await find(">"), ["T > 0"]);
      assert.equal((await find("t")).length, 1);
      assert.equal((await find("TrAiN")).length, 1);
    }
  } finally {
    messageStore.clear(sessionId);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("disabling history during a saved search prevents stale user and assistant hits", async () => {
  const prefs = { privacySavePromptsOnly: false, saveDocumentSessions: true };
  const { service, repository, globals } = createService(prefs);
  const itemID = 8127;
  const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
  let sessionId = "";
  try {
    sessionId = (
      await service.persistUserMessage({ ...paper, text: "Sensitive question" })
    ).sessionId;
    await service.persistAssistantTurn({
      ...paper,
      sessionId,
      assistantText: "Sensitive answer",
      success: true,
    });
    const read = repository.readSessionSnapshot.bind(repository);
    repository.readSessionSnapshot = async (...args) => {
      const result = await read(...args);
      prefs.saveDocumentSessions = false;
      return result;
    };
    const saved = await service.searchMessages({
      itemID,
      scope: "saved",
      query: "Sensitive",
    });
    assert.deepEqual(saved, []);
    assert.equal(
      (
        await service.searchMessages({
          itemID,
          scope: "current",
          query: "Sensitive",
        })
      ).length,
      2,
    );
  } finally {
    messageStore.clear(sessionId);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("a late answer inherits the saved request and a silent callback cannot replace its source", async () => {
  const { service, globals } = createService({ privacySavePromptsOnly: false });
  const itemID = 8123;
  const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
  const requestContext = pdfContext(itemID);
  const original = await service.persistUserMessage({
    ...paper,
    requestContext,
    text: "First",
  });
  const sessionId = original.sessionId;
  const draft = await service.startNewSessionDraft(paper);
  try {
    await service.persistAssistantTurn({
      ...paper,
      sessionId,
      assistantText: "Late answer",
      success: true,
    });
    await service.persistAssistantTurn({
      ...paper,
      sessionId,
      suppressMessage: true,
      attemptId: "tool",
      requestContext: pdfContext(itemID, "B"),
      assistantText: "Hidden",
      success: true,
    });
    await service.openSavedSession({ itemID, sessionId });
    const continuity = service.getContinuityContext({
      itemID,
      sourceID: requestContext.sourceID,
      sourceFingerprint: "v1",
    });
    assert.equal(continuity.text, "user: First\nassistant: Late answer");
  } finally {
    messageStore.clear(sessionId);
    messageStore.clear(draft.sessionId);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("a retry after a different turn stays with the original selection and uses the latest successful answer", async () => {
  const { service, globals } = createService({ privacySavePromptsOnly: false });
  const itemID = 8121;
  const requestContext = pdfContext(itemID);
  const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
  try {
    const session = await service.persistUserMessage({
      ...paper,
      requestContext,
      text: "First",
    });
    const sessionId = session.sessionId;
    const turnId = session.lastTurnId;
    assert.ok(turnId);
    await service.persistAssistantTurn({
      ...paper,
      sessionId,
      assistantText: "Old answer",
      success: true,
    });
    await service.persistUserMessage({
      ...paper,
      requestContext,
      text: "Second",
    });
    await service.persistAssistantTurn({
      ...paper,
      sessionId,
      assistantText: "Second answer",
      success: true,
    });
    const retry = await service.startRetry({ ...paper, turnId });
    await service.persistAssistantTurn({
      ...paper,
      sessionId,
      turnId,
      attemptId: retry.attempt.id,
      assistantText: "New answer",
      success: true,
    });
    const result = service.getContinuityContext({
      itemID,
      sourceID: requestContext.sourceID,
      sourceFingerprint: "v1",
    });
    assert.equal(result.includedTurns, 2);
    assert.equal(
      result.text,
      "user: Second\nassistant: Second answer\n\nuser: First\nassistant: New answer",
    );
  } finally {
    const session = sessionStore.get(itemID);
    if (session) messageStore.clear(session.sessionId);
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("reading presets use the passage in titles, pins, search and continuity while the exact retry and drawing remain available", async () => {
  for (const promptsOnly of [false, true]) {
    const { service, globals, repository } = createService({
      privacySavePromptsOnly: promptsOnly,
    });
    const itemID = 8122;
    const requestContext = {
      ...pdfContext(itemID),
      pageIndex: 2,
      pageLabel: "iii",
      selectedText: `입력 텐서 ${"within ".repeat(48)}참조 용어`,
    };
    const text = buildReaderActionQuestion("explain").question;
    const paper = { itemID, mode: "codex_cli" as const, paperTitle: "Paper" };
    const scope = {
      itemID,
      sourceID: requestContext.sourceID,
      sourceFingerprint: "v1",
    };
    try {
      const session = await service.persistUserMessage({
        ...paper,
        requestContext,
        text,
      });
      const sessionId = session.sessionId;
      const assistantText = [
        "Before",
        "```pp-draw",
        "caption Tensor transform",
        "slider t 0 1 0.1 0.4 Scale factor",
        `<svg viewBox='0 0 20 20'>${" ".repeat(25000)}<text>RAW_PRIVATE</text></svg>`,
        "```",
        "After",
      ].join("\n");
      await service.persistAssistantTurn({
        ...paper,
        sessionId,
        assistantText,
        success: true,
      });
      const records = messageStore.listRaw(sessionId);
      for (const message of records)
        await service.togglePin({ ...paper, messageId: message.id });
      const saved = await repository.readSessionSnapshot(itemID, sessionId);
      assert.ok(saved);
      assert.match(saved.title, /p\. iii.*입력 텐서/);
      assert.equal(saved.messages?.[0].text, text);
      assert.equal(saved.messages?.[0].request?.question, text);
      assert.equal(
        saved.messages?.[1]?.text,
        promptsOnly ? undefined : assistantText,
      );
      assert.ok(saved.pins);
      assert.match(saved.pins[0].text, /입력 텐서/);
      assert.doesNotMatch(JSON.stringify(saved.pins), /RAW_PRIVATE/);
      if (!promptsOnly) assert.match(saved.pins[1].text, /Tensor transform/);
      const continuity = service.getContinuityContext(scope);
      assert.equal(continuity.includedTurns, 1);
      assert.match(continuity.text, /입력 텐서/);
      assert.doesNotMatch(
        continuity.text,
        /RAW_PRIVATE|Explain the selected passage/,
      );
      if (promptsOnly)
        assert.doesNotMatch(continuity.text, /Before|Tensor transform|After/);
      else
        assert.match(
          continuity.text,
          /Before.*Tensor transform.*Scale factor.*After/s,
        );
      for (const scope of ["current", "saved"] as const) {
        const search = (query: string) =>
          service.searchMessages({ itemID, query, scope });
        const hits = await search("참조 용어");
        assert.equal(hits.length, 1);
        assert.match(hits[0].text, /참조 용어/);
        assert.ok(hits[0].text.length <= 160);
        assert.equal((await search("Explain the selected passage")).length, 0);
        assert.equal((await search("RAW_PRIVATE")).length, 0);
        assert.equal(
          (await search("Scale factor")).length,
          promptsOnly ? 0 : 1,
        );
      }
      messageStore.clear(sessionId);
      sessionStore.reset(itemID);
      await service.openSavedSession({ itemID, sessionId });
      assert.match(service.getContinuityContext(scope).text, /입력 텐서/);
      assert.ok(session.lastTurnId);
      const retry = await service.startRetry({
        ...paper,
        turnId: session.lastTurnId,
      });
      assert.equal(retry.request.question, text);
      assert.deepEqual(retry.request.requestContext, requestContext);
    } finally {
      const session = sessionStore.get(itemID);
      if (session) messageStore.clear(session.sessionId);
      sessionStore.reset(itemID);
      globals.restore();
    }
  }
});

test("history search covers full current and saved data, including legitimate JSON answers", async () => {
  const { service, globals } = createService({ privacySavePromptsOnly: false });
  const itemID = 8107;
  try {
    const first = await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "이전 한국어 질문",
    });
    await service.persistAssistantTurn({
      itemID,
      sessionId: first.sessionId,
      mode: "codex_cli",
      paperTitle: "Paper",
      assistantText: '{"question":"json needle","summary":"literal answer"}',
      success: true,
    });
    for (let index = 0; index < 80; index++)
      messageStore.append(first.sessionId, {
        role: "user",
        text: `Message ${index}`,
        sourceMode: "codex_cli",
        status: "done",
      });
    await service.startNewSessionDraft({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
    });
    await service.persistUserMessage({
      itemID,
      mode: "codex_cli",
      paperTitle: "Paper",
      text: "현재 한국어 질문",
    });
    assert.equal(
      (await service.searchMessages({ itemID, query: "한국어", scope: "all" }))
        .length,
      2,
    );
    const jsonResult = await service.searchMessages({
      itemID,
      query: "json needle",
      scope: "saved",
    });
    assert.equal(jsonResult.length, 1);
    assert.equal(jsonResult[0].sessionId, first.sessionId);
    assert.equal(
      (await service.searchMessages({ itemID: 999999, query: "한국어" }))
        .length,
      0,
    );
  } finally {
    sessionStore.reset(itemID);
    globals.restore();
  }
});

test("legacy migration keeps IDs and duplicate questions and interrupts only active attempts", () => {
  const records = [
    {
      id: "q1",
      role: "user" as const,
      text: "Repeat",
      createdAt: "date",
      sourceMode: "codex_cli" as const,
      status: "done" as const,
    },
    {
      id: "q2",
      role: "user" as const,
      text: "Repeat",
      createdAt: "date",
      sourceMode: "codex_cli" as const,
      status: "done" as const,
      attempts: [
        {
          id: "a2",
          turnId: "turn:q2",
          ordinal: 1,
          state: "running" as const,
          startedAt: "date",
        },
      ],
    },
  ];
  const restored = restoreMessageRecords(records);
  assert.deepEqual(
    restored.map((record) => record.id),
    ["q1", "q2"],
  );
  assert.equal(restored[1].attempts?.[0].state, "interrupted");
  assert.deepEqual(restoreMessageRecords(restored), restored);
  assert.equal(records[1].attempts?.[0].state, "running");
});

function buildSavedSnapshot(itemID: number): SessionHistorySnapshot {
  return {
    storageVersion: SESSION_HISTORY_STORAGE_VERSION,
    sessionId: `saved-${itemID}`,
    paperItemID: itemID,
    title: "Saved session",
    createdAt: "2026-04-14T09:30:00.000Z",
    updatedAt: "2026-04-14T09:45:00.000Z",
    lastMode: "claude_code",
    lastCodexSessionID: "codex-thread-1",
    lastClaudeSessionID: "claude-thread-1",
    lastModel: {
      mode: "claude_code",
      model: "opus",
    },
    messages: [
      {
        id: "message-1",
        role: "user",
        text: "Compare the storage options.",
        createdAt: "2026-04-14T09:31:00.000Z",
        sourceMode: "codex_cli",
        status: "done",
      },
      {
        id: "message-2",
        role: "assistant",
        text: "The hybrid index plus snapshot model is the smallest fit.",
        createdAt: "2026-04-14T09:32:00.000Z",
        sourceMode: "claude_code",
        status: "done",
      },
    ],
    paperArtifacts: {
      running: false,
      status: "Ready",
      cards: [
        {
          kind: "research-brief",
          title: "Research brief",
          summary: "Summary",
          sections: [],
          sourceLabel: "Grounded",
          updatedAt: "2026-04-14T09:35:00.000Z",
        },
      ],
    },
    relatedRecommendations: {
      running: false,
      status: "Recommended",
      groups: [
        {
          category: "Closest match",
          papers: [
            {
              candidateID: "persistent-conversations",
              title: "Persistent conversations",
              authors: ["A. Researcher"],
              url: "https://proceedings.example.org/persistent",
              publicationClass: "verified_main",
              evidenceConfidence: "high",
              publicationEvidence: [
                {
                  type: "official_proceedings",
                  sourceName: "Official proceedings",
                  url: "https://proceedings.example.org/persistent",
                  observedTitle: "Persistent conversations",
                  observedTrack: "Main Conference",
                  checkedAt: "2026-04-14T09:35:00.000Z",
                  supports: ["identity", "published", "main_track"],
                },
              ],
            },
          ],
        },
      ],
    },
    mastery: buildMasteryState(),
    criticalRead: startCriticalRead(buildInitialCriticalReadState()),
  };
}

test("SessionHistoryService keeps one transient draft session per paper and does not persist blanks", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });

  try {
    const codexDraft = service.ensureDraftSession({
      itemID: 501,
      mode: "codex_cli",
    });
    const claudeDraft = service.ensureDraftSession({
      itemID: 501,
      mode: "claude_code",
    });

    assert.equal(claudeDraft.sessionId, codexDraft.sessionId);
    assert.equal(claudeDraft.mode, "claude_code");
    assert.equal(
      (globalThis as { addon?: { data?: { currentSessionId?: string } } }).addon
        ?.data?.currentSessionId,
      codexDraft.sessionId,
    );

    const persisted = await service.persistActiveSession({
      itemID: 501,
      paperTitle: "Session history design",
    });

    assert.equal(persisted, undefined);
    assert.deepEqual(await repository.listSessions(501), []);

    sessionStore.reset(501, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("SessionHistoryService persists the active session snapshot with mixed-mode transcript metadata", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });

  try {
    const session = service.ensureDraftSession({
      itemID: 502,
      mode: "codex_cli",
    });

    messageStore.append(session.sessionId, {
      role: "user",
      text: " How should draft sessions be persisted? ",
      sourceMode: "codex_cli",
      status: "done",
    });
    messageStore.append(session.sessionId, {
      role: "assistant",
      text: "Persist them after the first meaningful event.",
      sourceMode: "claude_code",
      status: "done",
    });
    sessionStore.update(502, "claude_code", undefined, (existing) => {
      existing.lastCodexSessionID = "codex-thread-2";
      existing.lastClaudeSessionID = "claude-thread-2";
      existing.lastModel = {
        mode: "claude_code",
        model: "opus",
      };
    });

    (
      globalThis as {
        addon?: {
          data?: {
            paperArtifactStates?: Map<number, unknown>;
            relatedRecommendationStates?: Map<number, unknown>;
            comprehensionCheckStates?: Map<number, unknown>;
          };
        };
      }
    ).addon?.data?.paperArtifactStates?.set(502, {
      running: false,
      status: "Ready",
      cards: [
        {
          kind: "research-brief",
          title: "Research brief",
          summary: "Summary",
          sections: [],
          sourceLabel: "Grounded",
          updatedAt: "2026-04-14T09:35:00.000Z",
        },
      ],
    });
    (
      globalThis as {
        addon?: {
          data?: {
            relatedRecommendationStates?: Map<number, unknown>;
          };
        };
      }
    ).addon?.data?.relatedRecommendationStates?.set(502, {
      running: false,
      status: "Recommended",
      groups: [
        {
          category: "Closest match",
          papers: [
            {
              title: "Persistent conversations",
              authors: ["A. Researcher"],
            },
          ],
        },
      ],
    });
    (
      globalThis as {
        addon?: {
          data?: {
            comprehensionCheckStates?: Map<number, unknown>;
          };
        };
      }
    ).addon?.data?.comprehensionCheckStates?.set(502, buildMasteryState());
    let criticalRead = startCriticalRead(buildInitialCriticalReadState());
    criticalRead = markCriticalReadStepRunning(
      criticalRead,
      "Independent skim notes",
    );
    criticalRead = completeCriticalReadStep({
      state: criticalRead,
      output: {
        summary: "Caption-grounded synthesis",
        items: [],
        sourceLocators: ["Figure 1"],
        limitations: [],
      },
    });
    (
      globalThis as {
        addon?: {
          data?: { criticalReadStates?: Map<number, unknown> };
        };
      }
    ).addon?.data?.criticalReadStates?.set(502, criticalRead);

    const persisted = await service.persistActiveSession({
      itemID: 502,
      paperTitle: "Session history design",
    });

    assert.ok(persisted);
    assert.equal(persisted?.title, "How should draft sessions be persisted");
    assert.equal(persisted?.lastMode, "claude_code");
    assert.deepEqual(persisted?.lastModel, {
      mode: "claude_code",
      model: "opus",
    });
    assert.equal(persisted?.messages?.length, 2);
    assert.equal(persisted?.messages?.[0].sourceMode, "codex_cli");
    assert.equal(persisted?.messages?.[1].sourceMode, "claude_code");
    assert.deepEqual(persisted?.paperArtifacts, {
      running: false,
      status: "Ready",
      cards: [
        {
          kind: "research-brief",
          title: "Research brief",
          summary: "Summary",
          sections: [],
          sourceLabel: "Grounded",
          updatedAt: "2026-04-14T09:35:00.000Z",
        },
      ],
    });
    assert.deepEqual(persisted?.relatedRecommendations, {
      running: false,
      status: "Recommended",
      groups: [
        {
          category: "Closest match",
          papers: [
            {
              title: "Persistent conversations",
              authors: ["A. Researcher"],
            },
          ],
        },
      ],
    });
    assert.deepEqual(persisted?.mastery, buildMasteryState());
    assert.deepEqual(persisted?.criticalRead, criticalRead);

    const savedSnapshot = await repository.readSessionSnapshot(
      502,
      session.sessionId,
    );
    assert.deepEqual(savedSnapshot, persisted);

    messageStore.clear(session.sessionId);
    sessionStore.reset(502, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("a save during a Workbench refresh keeps the completed cards", async () => {
  const { globals, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  try {
    const session = service.ensureDraftSession({
      itemID: 504,
      mode: "codex_cli",
    });
    messageStore.append(session.sessionId, {
      role: "user",
      text: "Keep my brief while the next card runs.",
      sourceMode: "codex_cli",
      status: "done",
    });
    const card = {
      kind: "research-brief",
      title: "Research brief",
      summary: "Summary",
      sections: [],
      sourceLabel: "Grounded",
      updatedAt: "2026-04-14T09:35:00.000Z",
    };
    (
      globalThis as {
        addon?: { data?: { paperArtifactStates?: Map<number, unknown> } };
      }
    ).addon?.data?.paperArtifactStates?.set(504, {
      running: true,
      status: "Generating limitations…",
      activeKind: "limitations",
      cards: [card],
    });
    const persisted = await service.persistActiveSession({
      itemID: 504,
      paperTitle: "Refresh paper",
    });
    assert.deepEqual(persisted?.paperArtifacts, {
      running: false,
      status: "",
      cards: [card],
    });

    messageStore.clear(session.sessionId);
    sessionStore.reset(504, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("a session snapshot never saves workflows owned by another session", async () => {
  const { globals, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  try {
    const session = service.ensureDraftSession({
      itemID: 503,
      mode: "codex_cli",
    });
    messageStore.append(session.sessionId, {
      role: "user",
      text: "Which session owns this Critical Read?",
      sourceMode: "codex_cli",
      status: "done",
    });
    // A Start that resumed after the reader switched sessions left this.
    const stale = startCriticalRead(
      buildInitialCriticalReadState(undefined, {
        itemID: 503,
        sessionID: "an-earlier-session",
      }),
    );
    (
      globalThis as {
        addon?: { data?: { criticalReadStates?: Map<number, unknown> } };
      }
    ).addon?.data?.criticalReadStates?.set(503, stale);
    const prior = buildSavedSnapshot(503);
    assert.ok(
      prior.relatedRecommendations &&
        typeof prior.relatedRecommendations === "object",
    );
    globals.data.comprehensionCheckStates.set(503, {
      ...buildMasteryState(),
      sessionID: stale.sessionID,
    });
    globals.data.relatedRecommendationStates.set(503, {
      ...prior.relatedRecommendations,
      sessionID: stale.sessionID,
    });

    const persisted = await service.persistActiveSession({
      itemID: 503,
      paperTitle: "Session ownership",
    });
    assert.ok(persisted);
    assert.equal(persisted?.criticalRead, undefined);
    assert.equal(persisted?.mastery, undefined);
    assert.equal(persisted?.relatedRecommendations, undefined);

    messageStore.clear(session.sessionId);
    sessionStore.reset(503, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("pre-gate snapshots never persist public-review URLs or reviewer content", async () => {
  const { globals, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });

  try {
    const session = service.ensureDraftSession({
      itemID: 508,
      mode: "codex_cli",
    });
    messageStore.append(session.sessionId, {
      role: "user",
      text: "Review gate snapshot",
      sourceMode: "codex_cli",
      status: "done",
    });
    const gatedState = () => ({
      running: false,
      status: "Recommended",
      groups: [
        {
          category: "Verified main-conference papers",
          papers: [
            {
              title: "Gated Paper",
              authors: ["A. Researcher"],
              reviewURL: "https://openreview.net/forum?id=gated",
              reviewInsight: {
                sourceURLs: ["https://openreview.net/forum?id=gated"],
                valuedStrengths: ["Strong evaluation"],
                concerns: [],
                reviewerPriorities: [],
                disagreements: [],
                limitations: [],
                generatedAt: "2026-08-17T00:00:00.000Z",
              },
            },
          ],
        },
      ],
    });
    const data = (
      globalThis as {
        addon?: {
          data?: {
            relatedRecommendationStates?: Map<number, unknown>;
            criticalReadStates?: Map<number, unknown>;
          };
        };
      }
    ).addon?.data;
    data?.relatedRecommendationStates?.set(508, gatedState());
    // Steps 4-6 are incomplete, so the reader-first gate is closed.
    data?.criticalReadStates?.set(
      508,
      startCriticalRead(buildInitialCriticalReadState()),
    );

    const persisted = await service.persistActiveSession({
      itemID: 508,
      paperTitle: "Gated paper",
    });
    assert.ok(persisted?.relatedRecommendations);
    const serialized = JSON.stringify(persisted);
    assert.doesNotMatch(serialized, /reviewURL/);
    assert.doesNotMatch(serialized, /reviewInsight/);
    assert.doesNotMatch(serialized, /openreview\.net/);

    // Without an active Critical Read the gate is open and the same state
    // keeps its verified review link.
    data?.criticalReadStates?.delete(508);
    data?.relatedRecommendationStates?.set(508, gatedState());
    const open = await service.persistActiveSession({
      itemID: 508,
      paperTitle: "Gated paper",
    });
    assert.match(JSON.stringify(open), /forum\?id=gated/);

    messageStore.clear(session.sessionId);
    sessionStore.reset(508, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("SessionHistoryService honors prompts-only persistence for snapshots", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: true,
    privacySaveResponses: true,
  });

  try {
    const session = service.ensureDraftSession({
      itemID: 503,
      mode: "codex_cli",
    });
    messageStore.append(session.sessionId, {
      role: "user",
      text: "Keep only the prompts.",
      sourceMode: "codex_cli",
      status: "done",
    });
    messageStore.append(session.sessionId, {
      role: "assistant",
      text: "This response should not be persisted.",
      sourceMode: "claude_code",
      status: "done",
    });
    sessionStore.update(503, "codex_cli", undefined, (existing) => {
      existing.lastModel = {
        mode: "codex_cli",
        model: "gpt-5.6-terra",
        reasoningEffort: "medium",
      };
    });
    (
      globalThis as {
        addon?: {
          data?: {
            paperArtifactStates?: Map<number, unknown>;
            relatedRecommendationStates?: Map<number, unknown>;
            comprehensionCheckStates?: Map<number, unknown>;
          };
        };
      }
    ).addon?.data?.paperArtifactStates?.set(503, {
      running: false,
      status: "Ready",
      cards: [{ id: "card-1" }],
    });
    (
      globalThis as {
        addon?: {
          data?: {
            relatedRecommendationStates?: Map<number, unknown>;
          };
        };
      }
    ).addon?.data?.relatedRecommendationStates?.set(503, {
      running: false,
      status: "Recommended",
      groups: [{ id: "group-1" }],
    });
    (
      globalThis as {
        addon?: {
          data?: {
            comprehensionCheckStates?: Map<number, unknown>;
          };
        };
      }
    ).addon?.data?.comprehensionCheckStates?.set(503, buildMasteryState());

    const persisted = await service.persistActiveSession({
      itemID: 503,
      paperTitle: "Prompt-only session",
    });

    assert.ok(persisted);
    assert.deepEqual(persisted?.messages, [
      {
        id: persisted?.messages?.[0].id,
        turnId: persisted?.messages?.[0].turnId,
        role: "user",
        text: "Keep only the prompts.",
        createdAt: persisted?.messages?.[0].createdAt,
        sourceMode: "codex_cli",
        status: "done",
      },
    ]);
    assert.equal(persisted?.paperArtifacts, undefined);
    assert.equal(persisted?.relatedRecommendations, undefined);
    assert.equal(persisted?.mastery, undefined);
    assert.deepEqual(persisted?.lastModel, {
      mode: "codex_cli",
      model: "gpt-5.6-terra",
      reasoningEffort: "medium",
    });

    const savedSnapshot = await repository.readSessionSnapshot(
      503,
      session.sessionId,
    );
    assert.deepEqual(savedSnapshot, persisted);

    messageStore.clear(session.sessionId);
    sessionStore.reset(503, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("SessionHistoryService opens a saved snapshot into the in-memory stores", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });

  try {
    const snapshot = buildSavedSnapshot(504);
    const sourceSnapshot = {
      itemID: 504,
      attachmentID: 22,
      libraryID: 1,
      itemKey: "PAPER",
      attachmentKey: "PDF_B",
      contentFingerprint: "version:3",
    };
    Object.assign(snapshot.criticalRead as object, { sourceSnapshot });
    await repository.saveSessionSnapshot({
      paperItemID: 504,
      paperTitle: "Saved paper",
      snapshot,
    });

    const opened = await service.openSavedSession({
      itemID: 504,
      sessionId: snapshot.sessionId,
    });

    assert.ok(opened);
    assert.equal(opened?.sessionId, snapshot.sessionId);
    assert.equal(opened?.mode, "claude_code");
    assert.deepEqual(
      messageStore.recentRaw(snapshot.sessionId, 10),
      restoreMessageRecords(snapshot.messages ?? []),
    );
    assert.deepEqual(
      (
        globalThis as {
          addon?: {
            data?: {
              paperArtifactStates?: Map<number, unknown>;
            };
          };
        }
      ).addon?.data?.paperArtifactStates?.get(504),
      snapshot.paperArtifacts,
    );
    const restoredRecommendations = (
      globalThis as {
        addon?: {
          data?: {
            relatedRecommendationStates?: Map<number, any>;
          };
        };
      }
    ).addon?.data?.relatedRecommendationStates?.get(504);
    assert.deepEqual(restoredRecommendations?.groups, []);
    const restoredCriticalRead = (
      globalThis as {
        addon?: {
          data?: { criticalReadStates?: Map<number, any> };
        };
      }
    ).addon?.data?.criticalReadStates?.get(504);
    assert.deepEqual(restoredCriticalRead?.sourceSnapshot, sourceSnapshot);
    assert.equal(restoredCriticalRead?.phase, "active");
    assert.equal(restoredCriticalRead?.running, false);
    assert.equal(restoredCriticalRead?.currentStep, 1);
    assert.equal(restoredCriticalRead?.steps[0].status, "ready");
    assert.match(restoredCriticalRead?.status, /validated/i);
    assert.deepEqual(
      (
        globalThis as {
          addon?: {
            data?: {
              comprehensionCheckStates?: Map<number, unknown>;
            };
          };
        }
      ).addon?.data?.comprehensionCheckStates?.get(504),
      snapshot.mastery,
    );
    assert.equal(
      (
        globalThis as {
          addon?: {
            data?: {
              modeOverrides?: Map<number, string>;
              currentSessionId?: string;
            };
          };
        }
      ).addon?.data?.modeOverrides?.get(504),
      "claude_code",
    );
    assert.equal(
      (
        globalThis as {
          addon?: {
            data?: {
              currentSessionId?: string;
            };
          };
        }
      ).addon?.data?.currentSessionId,
      snapshot.sessionId,
    );
    assert.equal(globals.prefWrites.size, 0);

    messageStore.clear(snapshot.sessionId);
    sessionStore.reset(504, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("snapshot migration reopens malformed Critical Read output and clears stale reports", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  try {
    const snapshot = buildSavedSnapshot(505) as any;
    snapshot.criticalRead = {
      ...startCriticalRead(buildInitialCriticalReadState()),
      phase: "complete",
      currentStep: 7,
      reportMarkdown: "# stale verified main claim",
      reportNoteItemID: 999,
      steps: buildInitialCriticalReadState().steps.map((step) => ({
        ...step,
        status: "complete",
        output: step.id === 3 ? undefined : { summary: "x" },
        discovery:
          step.id === 3
            ? {
                schemaVersion: 1,
                plan: {
                  concernSummary: "Concern",
                  primaryField: "Field",
                  adjacentFields: [],
                  venues: [],
                  queries: [],
                  scopeSummary: "Scope",
                },
                verifiedMain: [],
                otherPeerReviewed: [],
                noveltyRadar: [],
                excluded: [],
                limitations: [],
                parseWarnings: [],
                completedAt: "2026-08-13T00:00:00.000Z",
              }
            : undefined,
      })),
    };
    await repository.saveSessionSnapshot({
      paperItemID: 505,
      paperTitle: "Saved paper",
      snapshot,
    });
    await service.openSavedSession({
      itemID: 505,
      sessionId: snapshot.sessionId,
    });
    const restored = (globalThis as any).addon.data.criticalReadStates.get(505);
    assert.equal(restored.phase, "active");
    assert.equal(restored.steps[0].status, "ready");
    assert.equal(restored.steps[0].output, undefined);
    assert.equal(restored.reportMarkdown, undefined);
    assert.equal(restored.reportNoteItemID, undefined);
  } finally {
    globals.restore();
    sessionStore.reset(505);
  }
});

test("snapshot migration retains current live evidence and rebuilds a reviewer-aware report", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  try {
    const snapshot = buildSavedSnapshot(506) as any;
    const commonOutput = {
      summary: "Validated synthesis",
      items: ["Observed result"],
      sourceLocators: ["Section 1"],
      limitations: ["Fixture"],
      scanObservations: {
        abstractSignal: "A scoped claim",
        figureTableSignals: ["A visible trend"],
        openQuestions: ["External validity"],
      },
      researchQuestion: {
        question: "What works?",
        problem: "A problem",
        setting: "A setting",
        claimedGap: "A gap",
        readerComparison: "Aligned",
      },
      methodChecks: [
        "data_provenance",
        "data_splits",
        "baselines",
        "metrics",
        "controls",
        "assumptions_validity",
        "statistics",
        "reproducibility",
        "scope_alignment",
      ].map((areaCode) => ({
        areaCode,
        area: areaCode,
        status: "supported",
        finding: "Checked",
      })),
      methodComparison: {
        agreements: ["Aligned method concern"],
        differences: [],
        unresolved: [],
      },
      evidenceConclusion: {
        supports: ["Claim"],
        doesNotSupport: ["Universal claim"],
        strongestResult: "Result A",
        weakestResult: "Result B",
        confidence: "medium",
      },
      authorComparison: {
        authorConclusionStatus: "available",
        agreements: ["Core claim"],
        readerOmissions: ["Caveat"],
        strongerAuthorClaims: ["Generality"],
        authorCaveats: ["Scale"],
        interpretiveDifferences: ["Magnitude"],
      },
      provenance: [
        { source: "paper_claim", text: "The paper claims a result." },
        { source: "agent_inference", text: "The result may be narrow." },
      ],
      alternatives: [
        {
          explanation: "A confound",
          explainedResult: "The gain",
          challengedAssumption: "Stable workload",
          discriminatingExperiment: "Cross-workload ablation",
          addressedByPaper: "partly",
        },
      ],
      finalSynthesis: {
        strongestSupportedClaim: "Scoped improvement",
        keyResidualUncertainty: "Generality",
        nextReadingOrExperiment: "Replication",
      },
    };
    const discovery = JSON.parse(
      JSON.stringify({
        schemaVersion: 1,
        liveVerification: {
          verifierVersion: 2,
          verifiedAt: "2026-08-13T00:00:00.000Z",
        },
        plan: {
          concernSummary: "Concern",
          primaryField: "Machine learning",
          adjacentFields: ["Optimization"],
          venues: [
            {
              venueName: "ICLR",
              venueAcronym: "ICLR",
              fields: ["Machine learning"],
              judgment: "leading",
              confidence: "high",
              basis: "Selective archival venue with public proceedings.",
            },
          ],
          queries: [
            { query: "problem", family: "problem", rationale: "direct" },
            { query: "method", family: "method", rationale: "mechanism" },
            { query: "result", family: "evaluation", rationale: "evidence" },
          ],
          scopeSummary: "Bounded search.",
        },
        verifiedMain: [
          {
            candidateID: "paper",
            title: "Verified Prior Work",
            authors: ["Ada Author"],
            year: 2026,
            urls: ["https://openreview.net/forum?id=paper"],
            providerIDs: { openreview: "paper" },
            venueName: "ICLR",
            venueAcronym: "ICLR",
            track: "Main conference poster",
            publicationClass: "verified_main",
            publicationEvidence: [
              {
                type: "official_decision",
                sourceName: "openreview",
                url: "https://openreview.net/forum?id=paper",
                observedTitle: "Verified Prior Work",
                observedVenue: "ICLR",
                observedTrack: "Main conference poster",
                observedDecision: "Accepted",
                checkedAt: "2026-08-13T00:00:00.000Z",
                supports: [
                  "identity",
                  "published",
                  "accepted",
                  "main_track",
                  "reviews_available",
                ],
              },
            ],
            evidenceConfidence: "high",
            leadingVenueAssessment: {
              venueName: "ICLR",
              venueAcronym: "ICLR",
              fields: ["Machine learning"],
              judgment: "leading",
              confidence: "high",
              basis: "Selective archival venue with public proceedings.",
            },
            relationship: "direct",
            relevanceReason: "Same concern.",
            noveltyRelationship: "same_problem_different_method",
            reviewURL: "https://openreview.net/forum?id=paper",
            reviewInsight: {
              sourceURLs: ["https://openreview.net/forum?id=paper"],
              valuedStrengths: ["Clear analysis"],
              concerns: ["Narrow scope"],
              reviewerPriorities: ["Ablations"],
              disagreements: ["Magnitude"],
              limitations: [],
              generatedAt: "2026-08-13T00:00:00.000Z",
            },
          },
        ],
        otherPeerReviewed: [],
        noveltyRadar: [],
        excluded: [],
        limitations: [],
        parseWarnings: [],
        completedAt: "2026-08-13T00:00:00.000Z",
      }),
    );
    snapshot.criticalRead = {
      ...startCriticalRead(buildInitialCriticalReadState()),
      phase: "complete",
      currentStep: 7,
      reportMarkdown: "# serialized report must not be trusted",
      steps: buildInitialCriticalReadState().steps.map((step) => ({
        ...step,
        status: "complete",
        output: step.id === 3 ? undefined : commonOutput,
        discovery: step.id === 3 ? discovery : undefined,
      })),
    };
    await repository.saveSessionSnapshot({
      paperItemID: 506,
      paperTitle: "Saved paper",
      snapshot,
    });
    await service.openSavedSession({
      itemID: 506,
      sessionId: snapshot.sessionId,
    });
    const restored = (globalThis as any).addon.data.criticalReadStates.get(506);
    assert.equal(restored.phase, "complete");
    assert.equal(restored.steps[2].status, "complete");
    assert.equal(
      restored.steps[2].discovery.liveVerification.verifierVersion,
      2,
    );
    assert.equal(restored.reportMarkdown, undefined);
    const rebuilt = buildCriticalReadReportMarkdown({
      paperTitle: "Saved paper",
      state: restored,
    });
    assert.match(rebuilt, /Reviewer perspective/);
    assert.match(rebuilt, /Clear analysis/);
    assert.match(rebuilt, /https:\/\/openreview.net\/forum\?id=paper/);
    assert.doesNotMatch(rebuilt, /serialized report must not be trusted/);
  } finally {
    globals.restore();
    sessionStore.reset(506);
  }
});

test("a Critical Read continued without prior work survives a save and reopen", async () => {
  const { globals, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  const itemID = 510;
  const states = globals.data.criticalReadStates;
  const save = async (criticalRead: CriticalReadState) => {
    const { sessionId } = sessionStore.getOrCreate(
      itemID,
      "claude_code",
      "Saved paper",
    );
    states.set(itemID, { ...criticalRead, itemID, sessionID: sessionId });
    await service.persistActiveSession({ itemID, paperTitle: "Saved paper" });
    states.clear();
    await service.openSavedSession({ itemID, sessionId });
    return states.get(itemID) as CriticalReadState;
  };
  try {
    let stepThree = startCriticalRead(buildInitialCriticalReadState());
    for (const typed of [
      {
        scanObservations: {
          abstractSignal: "A scoped claim",
          figureTableSignals: ["A visible trend"],
          openQuestions: ["External validity"],
        },
      },
      {
        researchQuestion: {
          question: "What works?",
          problem: "A problem",
          setting: "A setting",
          claimedGap: "A gap",
          readerComparison: "Aligned",
        },
      },
    ]) {
      stepThree = completeCriticalReadStep({
        state: markCriticalReadStepRunning(stepThree, "Reader notes"),
        output: {
          summary: "Synthesis",
          items: ["Observation"],
          sourceLocators: ["Section 1"],
          limitations: ["Fixture"],
          ...typed,
        },
      });
    }

    const skipped = await save(continueWithoutPriorWork(stepThree));
    assert.equal(skipped.currentStep, 4);
    assert.equal(skipped.steps[2].status, "complete");
    assert.equal(skipped.steps[2].staleReason, undefined);
    assert.equal(getCriticalReadPriorWorkGap(skipped), "not_searched");

    // A failed search keeps offering the way forward after a restart.
    const failed = await save(
      failCriticalReadPriorWorkSearch(
        markCriticalReadStepRunning(stepThree),
        "Discovery response did not include any usable papers.",
      ),
    );
    assert.equal(failed.currentStep, 3);
    assert.equal(failed.steps[2].status, "ready");
    assert.equal(failed.steps[2].priorWorkGap, "no_verified_result");
    const tried = await save(continueWithoutPriorWork(failed));
    assert.equal(getCriticalReadPriorWorkGap(tried), "no_verified_result");

    // Version 1.0.3 left readers at a ready Step 3 with no record.
    const old = await save(stepThree);
    assert.equal(old.currentStep, 3);
    assert.equal(old.steps[1].readerInput, "Reader notes");
    assert.equal(old.steps[2].status, "ready");
    assert.equal(old.steps[2].priorWorkGap, undefined);

    // Any other completed Step 3 without live evidence is still reopened.
    for (const priorWorkGap of [undefined, "verified"]) {
      const unproven = await save({
        ...continueWithoutPriorWork(stepThree),
        steps: continueWithoutPriorWork(stepThree).steps.map((step) =>
          step.id === 3 ? { ...step, priorWorkGap } : step,
        ),
      } as CriticalReadState);
      assert.equal(unproven.currentStep, 3);
      assert.equal(unproven.steps[2].status, "ready");
      assert.match(unproven.steps[2].staleReason ?? "", /fresh validation/);
    }
  } finally {
    globals.restore();
    sessionStore.reset(itemID);
  }
});

test("snapshot migration rebuilds recommendation lane labels from trusted discovery", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  try {
    const snapshot = buildSavedSnapshot(507);
    const rawPaper = (snapshot.relatedRecommendations as any).groups[0]
      .papers[0];
    snapshot.relatedRecommendations = {
      running: false,
      status: "stale",
      groups: [
        {
          category: "Verified main-conference papers",
          papers: [{ ...rawPaper, publicationClass: "preprint_only" }],
        },
      ],
    };
    await repository.saveSessionSnapshot({
      paperItemID: 507,
      paperTitle: "Saved paper",
      snapshot,
    });
    await service.openSavedSession({
      itemID: 507,
      sessionId: snapshot.sessionId,
    });
    assert.deepEqual(
      (globalThis as any).addon.data.relatedRecommendationStates.get(507)
        .groups,
      [],
    );
  } finally {
    globals.restore();
    sessionStore.reset(507);
  }
});

test("snapshot migration keeps empty verified lanes so lane messaging survives restore", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  try {
    const venue = {
      venueName: "Example Journal",
      fields: ["example field"],
      judgment: "leading",
      confidence: "high",
      basis: "Field-specific archival venue assessment.",
    };
    const paperEvidence = [
      {
        type: "scholarly_index",
        sourceName: "Index",
        url: "https://journal.example.org/published-peer",
        observedTitle: "Published Peer",
        checkedAt: "2026-08-18T00:00:00.000Z",
        supports: ["identity", "published"],
      },
    ];
    const snapshot = buildSavedSnapshot(509);
    snapshot.relatedRecommendations = {
      running: false,
      status: "Found 1 papers across verified evidence lanes",
      groups: [
        {
          category: "Other peer-reviewed work",
          papers: [
            {
              candidateID: "published-peer",
              title: "Published Peer",
              authors: ["A. Researcher"],
              year: 2025,
              url: "https://journal.example.org/published-peer",
              publicationClass: "verified_journal",
              evidenceConfidence: "high",
              publicationEvidence: paperEvidence,
            },
          ],
        },
      ],
      discovery: {
        schemaVersion: 1,
        liveVerification: {
          verifierVersion: 2,
          verifiedAt: "2026-08-18T00:00:00.000Z",
        },
        plan: {
          concernSummary: "Concern",
          primaryField: "Example field",
          adjacentFields: ["Adjacent field"],
          venues: [venue],
          queries: [
            { query: "q1", family: "problem", rationale: "direct" },
            { query: "q2", family: "method", rationale: "mechanism" },
            { query: "q3", family: "evaluation", rationale: "results" },
          ],
          scopeSummary: "Broad search followed by verification.",
        },
        verifiedMain: [],
        otherPeerReviewed: [
          {
            candidateID: "published-peer",
            title: "Published Peer",
            authors: ["A. Researcher"],
            year: 2025,
            urls: ["https://journal.example.org/published-peer"],
            providerIDs: { index: "published-peer" },
            venueName: "Example Journal",
            publicationClass: "verified_journal",
            publicationEvidence: paperEvidence,
            evidenceConfidence: "high",
            leadingVenueAssessment: venue,
            relationship: "direct",
            relevanceReason: "Direct relevance.",
          },
        ],
        noveltyRadar: [],
        excluded: [],
        limitations: [],
        parseWarnings: [],
        completedAt: "2026-08-18T00:00:00.000Z",
      },
    } as never;
    await repository.saveSessionSnapshot({
      paperItemID: 509,
      paperTitle: "Saved paper",
      snapshot,
    });
    await service.openSavedSession({
      itemID: 509,
      sessionId: snapshot.sessionId,
    });
    const groups = (
      globalThis as any
    ).addon.data.relatedRecommendationStates.get(509).groups;
    assert.deepEqual(
      groups.map((group: { category: string; papers: unknown[] }) => ({
        category: group.category,
        count: group.papers.length,
      })),
      [
        { category: "Verified main-conference papers", count: 0 },
        { category: "Other peer-reviewed work", count: 1 },
        { category: "Frontier / novelty radar", count: 0 },
      ],
    );
  } finally {
    globals.restore();
    sessionStore.reset(509);
  }
});

test("a restored session keeps unverified publications out of the peer-reviewed lane", async () => {
  const { globals, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  const itemID = 511;
  const { criticalReadStates, relatedRecommendationStates } = globals.data;
  const reopen = async (discovery: ReturnType<typeof verifiedDiscovery>) => {
    const { sessionId } = sessionStore.getOrCreate(
      itemID,
      "codex_cli",
      "Saved paper",
    );
    relatedRecommendationStates.set(itemID, {
      sessionID: sessionId,
      running: false,
      status: "Found papers",
      groups: discoveryResultToRecommendationGroups(discovery),
      discovery,
    });
    const initial = startCriticalRead(buildInitialCriticalReadState());
    criticalReadStates.set(itemID, {
      ...completeCriticalReadStep({
        state: markCriticalReadStepRunning({ ...initial, currentStep: 3 }),
        discovery,
      }),
      itemID,
      sessionID: sessionId,
    });
    await service.persistActiveSession({ itemID, paperTitle: "Saved paper" });
    relatedRecommendationStates.clear();
    criticalReadStates.clear();
    await service.openSavedSession({ itemID, sessionId });
    return {
      lanes: relatedRecommendationStates
        .get(itemID)
        .groups.map((group: { category: string; papers: unknown[] }) => [
          group.category,
          group.papers.length,
        ]),
      criticalRead: criticalReadStates.get(itemID) as CriticalReadState,
    };
  };
  try {
    const claimedOnly = await reopen(
      verifiedDiscovery([["Claimed Paper", "unverified"]]),
    );
    assert.deepEqual(claimedOnly.lanes, [
      ["Verified main-conference papers", 0],
      ["Other peer-reviewed work", 0],
      ["Frontier / novelty radar", 0],
      ["Publication not verified", 1],
    ]);
    assert.equal(claimedOnly.criticalRead.steps[2].status, "complete");
    assert.equal(
      getCriticalReadPriorWorkGap(claimedOnly.criticalRead),
      "no_verified_result",
    );

    const mixed = await reopen(
      verifiedDiscovery([
        ["Claimed Paper", "unverified"],
        ["Journal Paper", "verified_journal"],
      ]),
    );
    assert.deepEqual(mixed.lanes, [
      ["Verified main-conference papers", 0],
      ["Other peer-reviewed work", 1],
      ["Frontier / novelty radar", 0],
      ["Publication not verified", 1],
    ]);
    assert.equal(getCriticalReadPriorWorkGap(mixed.criticalRead), undefined);
  } finally {
    globals.restore();
    sessionStore.reset(itemID);
  }
});

test("a restored Critical Read still knows that a search result was discarded", async () => {
  const { globals } = createService({ saveDocumentSessions: true });
  const itemID = 512;
  // Output that every step of the parser accepts.
  const output = {
    summary: "Compared with Found Paper.",
    items: ["Observation"],
    sourceLocators: ["Section 1"],
    limitations: ["Fixture"],
    scanObservations: {
      abstractSignal: "A scoped claim",
      figureTableSignals: ["A visible trend"],
      openQuestions: ["External validity"],
    },
    researchQuestion: {
      question: "What works?",
      problem: "A problem",
      setting: "A setting",
      claimedGap: "A gap",
      readerComparison: "Aligned",
    },
    methodChecks: (
      [
        "data_provenance",
        "data_splits",
        "baselines",
        "metrics",
        "controls",
        "assumptions_validity",
        "statistics",
        "reproducibility",
        "scope_alignment",
      ] as const
    ).map((areaCode) => ({
      areaCode,
      area: areaCode,
      status: "supported" as const,
      finding: "Checked",
    })),
    methodComparison: {
      agreements: ["Aligned"],
      differences: [],
      unresolved: [],
    },
    evidenceConclusion: {
      supports: ["Claim"],
      doesNotSupport: ["Universal claim"],
      strongestResult: "Result A",
      weakestResult: "Result B",
      confidence: "medium" as const,
    },
    authorComparison: {
      authorConclusionStatus: "available" as const,
      agreements: ["Core claim"],
      readerOmissions: [],
      strongerAuthorClaims: [],
      authorCaveats: [],
      interpretiveDifferences: [],
    },
    provenance: [
      { source: "paper_claim" as const, text: "The paper claims a result." },
      { source: "agent_inference" as const, text: "It may be narrow." },
    ],
    alternatives: [
      {
        explanation: "A confound",
        explainedResult: "The gain",
        challengedAssumption: "Stable workload",
        discriminatingExperiment: "Ablation",
        addressedByPaper: "partly" as const,
      },
    ],
    finalSynthesis: {
      strongestSupportedClaim: "Scoped improvement",
      keyResidualUncertainty: "Generality",
      nextReadingOrExperiment: "Replication",
    },
  };
  const finish = (
    state: CriticalReadState,
    passStepThree: (state: CriticalReadState) => CriticalReadState,
  ) => {
    let next = state;
    while (next.phase !== "complete")
      next =
        next.currentStep === 3
          ? passStepThree(next)
          : completeCriticalReadStep({
              state: markCriticalReadStepRunning(next, "Reader notes"),
              output,
            });
    return next;
  };
  const search = (state: CriticalReadState) =>
    completeCriticalReadStep({
      state: markCriticalReadStepRunning(state),
      discovery: verifiedDiscovery([["Found Paper", "verified_main"]]),
    });
  const start = () => startCriticalRead(buildInitialCriticalReadState());
  const reopen = (criticalRead: CriticalReadState) => {
    applySessionSnapshot(
      JSON.parse(
        JSON.stringify({ ...buildSavedSnapshot(itemID), criticalRead }),
      ),
    );
    return globals.data.criticalReadStates.get(itemID) as CriticalReadState;
  };
  const stepThree = (state: CriticalReadState) => state.steps[2];
  /** What 1.0.3 writes: it knows neither of the two records. */
  const asSavedBy103 = (state: CriticalReadState) => ({
    ...state,
    steps: state.steps.map((step) => {
      const saved = { ...step };
      delete saved.priorWorkGap;
      delete saved.priorWorkDiscarded;
      return saved;
    }),
  });
  try {
    const searched = finish(start(), search);
    const discarded = reviseCriticalReadStep(searched, 3);
    for (const saved of [discarded, asSavedBy103(discarded)]) {
      const restored = reopen(saved);
      assert.equal(restored.currentStep, 3);
      assert.equal(stepThree(restored).status, "ready");
      const continued = continueWithoutPriorWork(restored);
      assert.equal(getCriticalReadPriorWorkGap(continued), "result_discarded");
      // The record survives the next restart as well.
      const complete = reopen(finish(continued, search));
      assert.equal(complete.phase, "complete");
      assert.equal(getCriticalReadPriorWorkGap(complete), "result_discarded");
      assert.match(
        buildCriticalReadReportMarkdown({
          paperTitle: "Saved paper",
          state: complete,
        }),
        /Compared with Found Paper\.[\s\S]*search result was discarded/,
      );
    }

    // A result that no longer passes the check is discarded on restore.
    const outdated = reopen({
      ...searched,
      steps: searched.steps.map((step) =>
        step.discovery
          ? {
              ...step,
              discovery: { ...step.discovery, liveVerification: undefined },
            }
          : step,
      ),
    });
    assert.equal(stepThree(outdated).status, "ready");
    assert.equal(
      getCriticalReadPriorWorkGap(continueWithoutPriorWork(outdated)),
      "result_discarded",
    );

    // A kept result, a skipped search and a first visit discard nothing.
    assert.equal(getCriticalReadPriorWorkGap(reopen(searched)), undefined);
    const skipped = finish(start(), continueWithoutPriorWork);
    for (const state of [
      reviseCriticalReadStep(skipped, 3),
      completeCriticalReadStep({
        state: markCriticalReadStepRunning(
          reviseCriticalReadStep(skipped, 2),
          "New question",
        ),
        output,
      }),
      asSavedBy103({
        ...start(),
        currentStep: 3,
        steps: start().steps.map((step) => ({
          ...step,
          status: step.id < 3 ? "complete" : step.id === 3 ? "ready" : "locked",
          ...(step.id < 3 ? { output } : {}),
        })),
      }),
    ]) {
      const restored = reopen(state);
      assert.equal(restored.currentStep, 3);
      assert.equal(
        getCriticalReadPriorWorkGap(continueWithoutPriorWork(restored)),
        "not_searched",
      );
    }
  } finally {
    globals.restore();
    sessionStore.reset(itemID);
  }
});

test("SessionHistoryService.persistAssistantTurn with suppressMessage skips chat persistence on the active session", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });

  try {
    const session = service.ensureDraftSession({
      itemID: 601,
      mode: "codex_cli",
    });

    // A normal user message exists already in the transcript.
    messageStore.append(session.sessionId, {
      role: "user",
      text: "Walk me through the paper.",
      sourceMode: "codex_cli",
      status: "done",
    });

    const result = await service.persistAssistantTurn({
      itemID: 601,
      sessionId: session.sessionId,
      mode: "codex_cli",
      paperTitle: "Suppressed turn paper",
      assistantText:
        '{"question":"silent","topic":"x","difficulty":"foundational"}',
      success: true,
      rawEvent: '{"type":"item.completed"}',
      resumeSessionId: "codex-thread-suppressed",
      suppressMessage: true,
    });

    // No new assistant message in the in-memory store.
    const stored = messageStore.listRaw(session.sessionId);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].role, "user");

    // The snapshot returned reflects no assistant message either.
    assert.ok(result);
    assert.equal(result?.messages?.length, 1);
    assert.equal(result?.messages?.[0].role, "user");

    // Resume metadata must still be tracked on the in-memory session.
    const live = sessionStore.get(601);
    assert.equal(live?.lastCodexSessionID, "codex-thread-suppressed");

    // The persisted snapshot on disk also reflects no new assistant message.
    const saved = await repository.readSessionSnapshot(601, session.sessionId);
    assert.equal(saved?.messages?.length, 1);
    assert.equal(saved?.messages?.[0].role, "user");
    assert.equal(saved?.lastCodexSessionID, "codex-thread-suppressed");

    messageStore.clear(session.sessionId);
    sessionStore.reset(601, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("SessionHistoryService can suppress resume metadata for a hidden workflow", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });

  try {
    const session = service.ensureDraftSession({
      itemID: 604,
      mode: "codex_cli",
    });
    sessionStore.update(604, "codex_cli", undefined, (existing) => {
      existing.lastCodexSessionID = "visible-chat-thread";
    });
    messageStore.append(session.sessionId, {
      role: "user",
      text: "Visible chat question",
      sourceMode: "codex_cli",
      status: "done",
    });

    await service.persistAssistantTurn({
      itemID: 604,
      sessionId: session.sessionId,
      mode: "codex_cli",
      paperTitle: "Hidden workflow paper",
      assistantText: '{"question":"silent"}',
      success: true,
      resumeSessionId: "hidden-analysis-thread",
      suppressMessage: true,
      updateResumeMetadata: false,
    });

    assert.equal(
      sessionStore.get(604)?.lastCodexSessionID,
      "visible-chat-thread",
    );
    assert.equal(
      (await repository.readSessionSnapshot(604, session.sessionId))
        ?.lastCodexSessionID,
      "visible-chat-thread",
    );

    messageStore.clear(session.sessionId);
    sessionStore.reset(604, "codex_cli");
  } finally {
    globals.restore();
  }
});

test("SessionHistoryService redacts local paths from persisted raw diagnostics", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
    privacyRedactLocalFilePaths: true,
  });

  try {
    const session = service.ensureDraftSession({
      itemID: 603,
      mode: "claude_code",
    });
    const userMessage =
      "Claude Code executable could not be found. Check its path in Paper Pilot settings.";
    const rawError = "secret-local-stderr-marker: ENOENT /private/bin/claude";

    await service.persistAssistantTurn({
      itemID: 603,
      sessionId: session.sessionId,
      mode: "claude_code",
      paperTitle: "Failure replay paper",
      assistantText: userMessage,
      success: false,
      rawEvent: rawError,
    });

    const liveMessage = messageStore.listRaw(session.sessionId).at(-1);
    assert.equal(liveMessage?.text, userMessage);
    assert.equal(liveMessage?.text.includes(rawError), false);
    assert.equal(liveMessage?.rawEvent, rawError);

    const saved = await repository.readSessionSnapshot(603, session.sessionId);
    const savedMessage = saved?.messages?.at(-1);
    assert.equal(savedMessage?.text, userMessage);
    assert.equal(savedMessage?.text.includes(rawError), false);
    assert.doesNotMatch(savedMessage?.rawEvent || "", /\/private\/bin/);
    assert.match(savedMessage?.rawEvent || "", /…\/bin\/claude/);

    messageStore.clear(session.sessionId);
    sessionStore.reset(603, "claude_code");
  } finally {
    globals.restore();
  }
});

test("history keeps a bounded failure diagnostic and no stream for successful turns", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });
  try {
    const session = service.ensureDraftSession({
      itemID: 605,
      mode: "claude_code",
    });
    const stream = `${'{"type":"stream_event","delta":"paper text"}\n'.repeat(500)}`;
    await service.persistAssistantTurn({
      itemID: 605,
      sessionId: session.sessionId,
      mode: "claude_code",
      paperTitle: "Stream paper",
      assistantText: "A grounded answer.",
      success: true,
      rawEvent: stream,
    });
    await service.persistAssistantTurn({
      itemID: 605,
      sessionId: session.sessionId,
      mode: "claude_code",
      paperTitle: "Stream paper",
      assistantText: "Claude Code could not complete this request.",
      success: false,
      rawEvent: `${"x".repeat(10_000)}final stderr line`,
    });
    const saved = await repository.readSessionSnapshot(605, session.sessionId);
    const [answer, failure] = saved?.messages?.slice(-2) ?? [];
    assert.equal(answer?.rawEvent, undefined);
    assert.ok((failure?.rawEvent?.length ?? 0) <= 4_001);
    assert.match(failure?.rawEvent || "", /final stderr line$/);

    messageStore.clear(session.sessionId);
    sessionStore.reset(605, "claude_code");
  } finally {
    globals.restore();
  }
});

test("SessionHistoryService.persistAssistantTurn with suppressMessage skips message push on the late-completion branch", async () => {
  const { globals, repository, service } = createService({
    saveDocumentSessions: true,
    privacyStoreLocalHistory: true,
    privacySavePromptsOnly: false,
    privacySaveResponses: true,
  });

  try {
    // Simulate a previously persisted snapshot that the user has since switched away from.
    const priorSession = service.ensureDraftSession({
      itemID: 602,
      mode: "claude_code",
    });
    const priorSessionId = priorSession.sessionId;

    messageStore.append(priorSessionId, {
      role: "user",
      text: "Original question.",
      sourceMode: "claude_code",
      status: "done",
    });
    messageStore.append(priorSessionId, {
      role: "assistant",
      text: "Original response.",
      sourceMode: "claude_code",
      status: "done",
    });
    await service.persistActiveSession({
      itemID: 602,
      paperTitle: "Late completion paper",
    });

    // User starts a new draft -- the active session is now different.
    sessionStore.reset(602, "claude_code");
    // Directly set a session with a guaranteed-different ID to avoid
    // Date.now() collisions when both calls happen in the same millisecond.
    const newSessionId = `paper-602-claude_code-new-draft`;
    sessionStore.set({
      sessionId: newSessionId,
      itemID: 602,
      mode: "claude_code",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      threadTitle: "New draft",
    });
    const newDraft = sessionStore.get(602)!;
    assert.notEqual(newDraft.sessionId, priorSessionId);

    // A late silent completion arrives bound to the prior session.
    const result = await service.persistAssistantTurn({
      itemID: 602,
      sessionId: priorSessionId,
      mode: "claude_code",
      paperTitle: "Late completion paper",
      assistantText: '{"understood":true,"confidence":0.9,"evaluation":"ok"}',
      success: true,
      resumeSessionId: "claude-thread-late",
      suppressMessage: true,
    });

    // The prior snapshot must not gain a new assistant message...
    assert.ok(result);
    assert.equal(result?.messages?.length, 2);
    assert.equal(
      result?.messages?.[result.messages.length - 1].text,
      "Original response.",
    );

    // ...but resume metadata on the persisted snapshot is updated.
    const saved = await repository.readSessionSnapshot(602, priorSessionId);
    assert.equal(saved?.messages?.length, 2);
    assert.equal(saved?.lastClaudeSessionID, "claude-thread-late");

    messageStore.clear(priorSessionId);
    messageStore.clear(newDraft.sessionId);
    sessionStore.reset(602, "claude_code");
  } finally {
    globals.restore();
  }
});

for (const mode of ENGINE_MODES)
  test(`restoring interrupted ${mode} context invalidates only its native binding`, () => {
    const globals = installGlobals({ privacySavePromptsOnly: false });
    const modes = ENGINE_MODES;
    try {
      for (const state of ["pending", "running", "finishing"] as const) {
        const snapshot: SessionHistorySnapshot = {
          storageVersion: SESSION_HISTORY_STORAGE_VERSION,
          sessionId: `restore-${mode}-${state}`,
          paperItemID: 8801,
          title: "Chat",
          createdAt: "2026-09-07T00:00:00.000Z",
          updatedAt: "2026-09-07T00:00:00.000Z",
          lastMode: mode,
          lastCodexSessionID: "codex-session-123",
          lastClaudeSessionID: "claude-session-123",
          lastAgySessionID: "agy-session-123",
          providerBindings: {},
          messages: [
            {
              id: "next-user",
              role: "user",
              text: "Pending question",
              sourceMode: mode,
              status: "done",
              createdAt: "2026-09-07T00:00:00.000Z",
              turnId: "next-turn",
              attempts: [
                {
                  id: "next-attempt",
                  turnId: "next-turn",
                  ordinal: 1,
                  state,
                  startedAt: "2026-09-07T00:00:00.000Z",
                },
              ],
            },
          ],
        };
        assert(snapshot.providerBindings);
        for (const engine of modes)
          snapshot.providerBindings[engine] = {
            engine,
            sessionId: snapshot[sessionIDKey[engine]],
            status: "verified",
            sourceID: "zotero:1:PAPER:PDF",
            sourceFingerprint: "fingerprint",
            paperpilotSessionId: snapshot.sessionId,
          };
        const restored = applySessionSnapshot(snapshot);
        assert.equal(
          messageStore.listRaw(snapshot.sessionId)[0].attempts?.[0].state,
          "interrupted",
        );
        assert.equal(
          getVerifiedProviderResume(
            restored,
            mode,
            "zotero:1:PAPER:PDF",
            "fingerprint",
          ),
          undefined,
        );
        assert.equal(restored.providerBindings?.[mode]?.status, "unavailable");
        assert.equal(restored.providerBindings?.[mode]?.sessionId, undefined);
        for (const engine of modes.filter((engine) => engine !== mode))
          assert(
            getVerifiedProviderResume(
              restored,
              engine,
              "zotero:1:PAPER:PDF",
              "fingerprint",
            ),
          );
        assert.equal(
          snapshot.providerBindings?.[mode]?.status,
          "verified",
          "restore must not mutate the saved snapshot object",
        );
        const pendingMessage = snapshot.messages?.[0];
        assert(pendingMessage?.attempts);
        pendingMessage.attempts[0].state = "completed";
        const completed = applySessionSnapshot(snapshot);
        assert(
          getVerifiedProviderResume(
            completed,
            mode,
            "zotero:1:PAPER:PDF",
            "fingerprint",
          ),
          "a fully completed conversation retains its verified native binding",
        );
        messageStore.clear(snapshot.sessionId);
      }
    } finally {
      globals.restore();
    }
  });
