import * as assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { handleUserInput } from "../src/modules/readerPane";
import { cancelActiveEngineRun } from "../src/modules/ai/runControl";
import { isReaderChatBusy } from "../src/modules/ai/readerBusy";
import {
  claimReaderSessionTransition,
  releaseReaderSessionTransition,
} from "../src/modules/ai/runLifecycle";
import { getRunProgressState } from "../src/modules/ai/runProgress";
import { sessionHistoryService } from "../src/modules/session/sessionHistoryService";
import { sessionStore } from "../src/modules/session/sessionStore";
import { messageStore } from "../src/modules/message/messageStore";
import {
  clearChatDrafts,
  getChatDraft,
  updateChatDraft,
} from "../src/modules/ui/chatDraft";
import { captureRequestContext } from "../src/modules/context/requestContext";
import { PDF_READ_TIMEOUTS } from "../src/modules/tools/paperWorkspaceContent";
import * as codex from "../src/modules/codex/controller";
import * as chat from "../src/modules/components/ChatMessage";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(t: TestContext) {
  const runtime = globalThis as any;
  const { addon, Zotero, ztoolkit } = runtime;
  const itemID = 501;
  const { sessionId } = sessionStore.getOrCreate(itemID, "codex_cli", "Paper");
  const paper = { id: itemID, key: "PAPER", libraryID: 1 };
  const pdf = {
    id: 22,
    parentItemID: itemID,
    libraryID: 1,
    key: "PDF",
    version: 1,
    isAttachment: () => true,
    attachmentContentType: "application/pdf",
    getFilePathAsync: async () => "/synthetic/paper.pdf",
  };
  runtime.addon = { data: {} };
  runtime.Zotero = {
    Items: { getAsync: async (id: number) => (id === itemID ? paper : pdf) },
    Prefs: { get: () => false },
  };
  const getReader = t.mock.fn(async () => ({ itemID: pdf.id }));
  runtime.ztoolkit = { Reader: { getReader } };
  const run = t.mock.method(codex, "handleCodexQuestion", async () => {});
  t.mock.method(chat, "addMessage", () => undefined);
  t.after(() => {
    Object.assign(runtime, { addon, Zotero, ztoolkit });
    sessionStore.reset(itemID);
    messageStore.clear(sessionId);
    clearChatDrafts();
    assert.equal(run.mock.callCount(), 0);
  });
  const input = {
    value: "First question",
    style: {},
    closest: () => null,
    focus() {},
  } as unknown as HTMLTextAreaElement;
  updateChatDraft(itemID, sessionId, { text: input.value });
  const send = (options?: Parameters<typeof handleUserInput>[7]) =>
    handleUserInput(
      input,
      { querySelector: () => null } as unknown as HTMLElement,
      "codex_cli",
      itemID,
      "Paper",
      "",
      { style: {}, closest: () => null } as unknown as HTMLElement,
      options,
    );
  return { itemID, sessionId, input, send, pdf, getReader };
}

for (const stage of ["reader", "path"] as const) {
  test(
    `Stop releases admission without waiting for the PDF ${stage} lookup`,
    { timeout: 2000 },
    async (t) => {
      const { itemID, sessionId, input, send, pdf, getReader } = setup(t);
      const entered = deferred();
      const pending = deferred();
      const stall = async () => {
        entered.resolve();
        await pending.promise;
      };
      if (stage === "reader")
        getReader.mock.mockImplementation(async () => {
          await stall();
          return { itemID: pdf.id };
        });
      else
        pdf.getFilePathAsync = async () => {
          await stall();
          return "/synthetic/late.pdf";
        };
      const response = send();
      await entered.promise;
      assert.equal(input.value, "");
      if (stage === "reader") {
        input.value = "Second question";
        updateChatDraft(itemID, sessionId, { text: input.value });
      }
      assert.equal(await cancelActiveEngineRun(itemID), true);
      await response;
      assert.equal(isReaderChatBusy(itemID), false);
      assert.equal(getRunProgressState(itemID)?.phase, "cancelled");
      assert.equal(
        input.value,
        stage === "reader" ? "Second question" : "First question",
      );
      assert.equal(getChatDraft(itemID, sessionId).text, input.value);
      const next = claimReaderSessionTransition(itemID);
      assert.ok(next);
      pending.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(isReaderChatBusy(itemID), true);
      assert.deepEqual(messageStore.listRaw(sessionId), []);
      releaseReaderSessionTransition(itemID, next);
    },
  );
}

test("an unresponsive PDF lookup times out without requiring Stop", async (t) => {
  const { itemID, input, send, pdf } = setup(t);
  const entered = deferred();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  pdf.getFilePathAsync = () => {
    entered.resolve();
    return new Promise<string>(() => {});
  };
  const response = send();
  await entered.promise;
  t.mock.timers.tick(PDF_READ_TIMEOUTS.stageMs);
  await response;
  assert.equal(isReaderChatBusy(itemID), false);
  assert.equal(getRunProgressState(itemID)?.phase, "failed");
  assert.equal(input.value, "First question");
});

test(
  "a bound request skips reader lookup and Stop drains its admitted history write",
  { timeout: 2000 },
  async (t) => {
    const { itemID, sessionId, send, pdf, getReader } = setup(t);
    const requestContext = await captureRequestContext({
      itemID,
      attachmentID: pdf.id,
    });
    const entered = deferred();
    const pending = deferred();
    const save = sessionHistoryService.persistUserMessage.bind(
      sessionHistoryService,
    );
    t.mock.method(
      sessionHistoryService,
      "persistUserMessage",
      async (params: Parameters<typeof save>[0]) => {
        entered.resolve();
        await pending.promise;
        return save(params);
      },
    );
    const response = send({ requestContext });
    await entered.promise;
    assert.equal(getReader.mock.callCount(), 0);
    assert.equal(await cancelActiveEngineRun(itemID), true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(claimReaderSessionTransition(itemID), undefined);
    pending.resolve();
    await response;
    assert.equal(isReaderChatBusy(itemID), false);
    assert.equal(
      messageStore.getTurn(sessionId)?.attempts?.[0].state,
      "cancelled",
    );
  },
);
