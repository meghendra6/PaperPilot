import { test } from "node:test";
import * as assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as workspace from "../src/modules/ai/workspaceRun";
import * as ownership from "../src/modules/researchWorkspace/persistence/projectWorkspaceCleanup";
import * as automaticCleanup from "../src/modules/workspace/cleanup";
import { runResearchWorkspaceAnalysis } from "../src/modules/researchWorkspace/analysisRunner";

for (const failure of ["exit-read", "launch-ack"] as const) {
  test(`project ${failure} failure keeps process evidence until stop confirmation`, async (t) => {
    const runtime = globalThis as { addon?: unknown };
    const previous = runtime.addon;
    runtime.addon = { data: {} };
    t.after(() => {
      runtime.addon = previous;
    });
    let stopped = 0;
    let confirmed = 0;
    let removed = 0;
    const cleanup = {
      run: (_id: string, action: () => Promise<unknown>) => action(),
      stopProcess: async () => {
        stopped++;
        throw new Error("stop not confirmed");
      },
      confirmStopped: async () => {
        confirmed++;
      },
    } as unknown as ownership.ResearchWorkspaceProjectWorkspaceCleanup;
    t.mock.method(ownership, "projectWorkspaceCleanup", () => cleanup);
    t.mock.method(automaticCleanup, "cleanupWorkspaceIfEnabled", async () => {
      removed++;
      return true;
    });
    t.mock.method(
      workspace,
      "startWorkspaceTextRun",
      async (params: Parameters<typeof workspace.startWorkspaceTextRun>[0]) => {
        assert.equal(params.preserveWorkspaceOnPreparationFailure, true);
        assert.equal(typeof params.stopWorkspaceProcess, "function");
        if (failure === "launch-ack")
          return {
            ok: false,
            workspacePath: "/tmp/jobs/1-analysis-owned",
            promptPreview: "",
            error: "launch failed",
          };
        return {
          ok: true,
          workspacePath: "/tmp/jobs/1-analysis-owned",
          promptPreview: "",
          outputPath: "/tmp/output",
          stderrPath: "/tmp/stderr",
          exitCodePath: "/tmp/exit",
          pidPath: "/tmp/pid",
          processId: "12345",
        };
      },
    );
    t.mock.method(workspace, "waitForWorkspaceTextRun", async () => ({
      progress: {
        rawOutput: "",
        diagnosticOutput: "read failed",
        parsedOutput: "",
        completed: true,
        exitCode: "file-read-error",
        processExitCode: "file-read-error",
      },
      text: "",
    }));
    await assert.rejects(
      runResearchWorkspaceAnalysis({
        projectID: "p",
        itemID: failure === "exit-read" ? 91 : 92,
        itemTitle: "Paper",
        purpose: "claims",
        prompt: "Question",
        executionSettings: {
          mode: "codex_cli",
          model: "synthetic",
          responseLanguage: "English",
        },
      }),
    );
    assert.equal(stopped, 1);
    assert.equal(confirmed, 0);
    assert.equal(removed, 0);
  });
}

test("deferred failed launch acknowledgement retains ownership until its stop succeeds", async (t) => {
  const runtime = globalThis as { addon?: unknown };
  const previous = runtime.addon;
  runtime.addon = { data: {} };
  const reservation = workspace.claimWorkspaceRunReservation("codex_cli", 93);
  assert.ok(reservation);
  t.after(() => {
    workspace.releaseWorkspaceRunReservation(93, reservation);
    runtime.addon = previous;
  });
  let resolve!: (value: workspace.FailedWorkspaceRun) => void;
  const preparation = new Promise<workspace.FailedWorkspaceRun>((done) => {
    resolve = done;
  });
  let deferred: Promise<void> | undefined;
  let stopped = 0;
  let confirmed = 0;
  const controller = new AbortController();
  const started = workspace.startWorkspaceTextRun({
    mode: "codex_cli",
    itemID: 93,
    reservationItemID: 93,
    reservationToken: reservation,
    title: "Paper",
    sessionId: "project",
    question: "Question",
    profile: "analysis",
    signal: controller.signal,
    prepareRun: () => preparation,
    preserveWorkspaceOnPreparationFailure: true,
    onDeferredCleanup: (pending) => {
      deferred = pending;
    },
    stopWorkspaceProcess: async () => {
      stopped++;
      throw new Error("unconfirmed late process");
    },
    onWorkspaceProcessStopped: async () => {
      confirmed++;
    },
  });
  controller.abort();
  await assert.rejects(started, /cancelled/);
  assert.ok(deferred);
  const rejected = assert.rejects(deferred, /unconfirmed late process/);
  resolve({
    ok: false,
    workspacePath: "/tmp/jobs/93-analysis-owned",
    promptPreview: "",
    error: "launch ack failed",
  });
  await rejected;
  assert.equal(stopped, 1);
  assert.equal(confirmed, 0);
});

const codexError = (message: string) =>
  [
    {
      type: "thread.started",
      thread_id: "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000",
    },
    { type: "turn.started" },
    { type: "error", message },
    { type: "turn.failed", error: { message } },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n");
const claudeAnswer = (text: string, isError: boolean) =>
  [
    { type: "system", subtype: "init" },
    { type: "assistant", message: { content: [{ type: "text", text }] } },
    { type: "result", is_error: isError, result: text },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n");

for (const [name, mode, stdout, stderr, expected] of [
  [
    "a logged-out Codex CLI",
    "codex_cli",
    codexError(
      "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header",
    ),
    "Reading prompt from stdin...\n",
    "Codex CLI needs authentication. Sign in with the local CLI, then retry.",
  ],
  [
    "a Codex usage limit",
    "codex_cli",
    codexError("You've hit your usage limit. Try again at 4:40 PM."),
    "Reading prompt from stdin...\n",
    "You've hit your usage limit. Try again at 4:40 PM.",
  ],
  [
    "a Codex usage limit next to an MCP server that did not start",
    "codex_cli",
    codexError("You've hit your usage limit. Try again at 4:40 PM."),
    "MCP client for `notes` failed to start: No such file or directory (os error 2)\nERROR: The figma MCP server is not logged in.\n",
    "You've hit your usage limit. Try again at 4:40 PM.",
  ],
  [
    "a logged-out Claude Code",
    "claude_code",
    claudeAnswer("Not logged in · Please run /login", true),
    "",
    "Claude Code needs authentication. Sign in with the local CLI, then retry.",
  ],
  [
    "a Claude Code provider error",
    "claude_code",
    claudeAnswer("API Error: Connection error.", true),
    "",
    "API Error: Connection error.",
  ],
  [
    "a crash after an unfinished answer",
    "claude_code",
    claudeAnswer("I'll read PROJECT_INDEX.md first.", false),
    "panicked at /Users/someone/project/main.rs:12\n",
    "Claude Code could not finish this run. Try again, or check the engine in Paper Pilot settings.",
  ],
] as const)
  test(`${name} gives a reason without raw command output`, async (t) => {
    const runtime = globalThis as { addon?: unknown; Zotero?: unknown };
    const { addon, Zotero } = runtime;
    const directory = mkdtempSync(join(tmpdir(), "paperpilot-failure-"));
    t.after(() => {
      Object.assign(runtime, { addon, Zotero });
      rmSync(directory, { recursive: true });
    });
    runtime.addon = { data: {} };
    runtime.Zotero = {
      File: {
        getContentsAsync: async (path: string) => readFileSync(path, "utf8"),
      },
    };
    const file = (path: string, contents: string) => {
      writeFileSync(join(directory, path), contents);
      return join(directory, path);
    };
    t.mock.method(
      automaticCleanup,
      "cleanupWorkspaceIfEnabled",
      async () => true,
    );
    t.mock.method(workspace, "startWorkspaceTextRun", async () => ({
      ok: true,
      workspacePath: directory,
      promptPreview: "",
      outputPath: file("output", stdout),
      stderrPath: file("stderr", stderr),
      exitCodePath: file("exit", "1\n"),
      pidPath: join(directory, "pid"),
    }));
    await assert.rejects(
      runResearchWorkspaceAnalysis({
        itemID: 94,
        itemTitle: "Paper",
        purpose: "matrix",
        prompt: "Question",
        executionSettings: {
          mode,
          model: "synthetic",
          responseLanguage: "English",
        },
      }),
      { name: "WorkspaceAnalysisRunError", message: expected },
    );
  });
