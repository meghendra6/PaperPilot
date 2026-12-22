/* eslint-disable @typescript-eslint/triple-slash-reference */
/// <reference path="../typings/global.d.ts" />

import { test } from "node:test";
import * as assert from "node:assert/strict";

import * as claudeRunner from "../src/modules/claude/runner";
import { checkShellSyntax } from "./helpers/shellSyntax";

type BuildClaudeCommand = (params: {
  promptPath: string;
  outputPath: string;
  stderrPath: string;
  exitCodePath: string;
  pidPath: string;
  workspacePath: string;
  model: string;
  reasoningEffort?: string;
  resumeSessionId?: string;
  executablePath: string;
  permissionMode: string;
  outputSchema?: Record<string, unknown>;
  safeMode?: boolean;
}) => string;

test("buildClaudeCommand streams the prompt file into Claude Code print mode", () => {
  const buildClaudeCommand = (
    claudeRunner as unknown as { buildClaudeCommand?: BuildClaudeCommand }
  ).buildClaudeCommand;

  assert.equal(typeof buildClaudeCommand, "function");

  const script = buildClaudeCommand!({
    promptPath: "/tmp/Paper Pilot/Smith's paper/claude-prompt.txt",
    outputPath: "/tmp/Paper Pilot/Smith's paper/claude-output.txt",
    stderrPath: "/tmp/Paper Pilot/Smith's paper/claude-stderr.log",
    exitCodePath: "/tmp/Paper Pilot/Smith's paper/claude-exit.txt",
    pidPath: "/tmp/Paper Pilot/Smith's paper/claude-pid.txt",
    workspacePath: "/tmp/Paper Pilot/Smith's paper",
    model: "sonnet",
    resumeSessionId: "claude-thread-7",
    executablePath: "/Users/me/.local/bin/claude",
    permissionMode: "default",
  });

  const syntax = checkShellSyntax(script);

  assert.equal(syntax.status, 0, syntax.stderr);
  assert.match(
    script,
    /cat '\/tmp\/Paper Pilot\/Smith'\\''s paper\/claude-prompt\.txt' \|/,
  );
  assert.match(script, /'\/Users\/me\/\.local\/bin\/claude' -p/);
  assert.match(script, /export PATH='\/Users\/me\/\.local\/bin:/);
  assert.match(script, /--output-format text/);
  assert.match(script, /--model 'sonnet'/);
  assert.match(script, /--resume 'claude-thread-7'/);
  assert.match(script, /--permission-mode 'default'/);
  assert.match(
    script,
    /2> '\/tmp\/Paper Pilot\/Smith'\\''s paper\/claude-stderr\.log'/,
  );
});

test("Claude launch reports a rejected shell exec as a start failure", async () => {
  const result = await claudeRunner.launchClaudeRunScript(
    "exit 1",
    async () => {
      throw new Error("claude launch rejected");
    },
  );
  assert.deepEqual(result, { ok: false, error: "claude launch rejected" });
});

test("buildClaudeCommand passes pinned model ids and effort to the CLI", () => {
  const buildClaudeCommand = (
    claudeRunner as unknown as { buildClaudeCommand?: BuildClaudeCommand }
  ).buildClaudeCommand!;
  const params = {
    promptPath: "/tmp/paper/claude-prompt.txt",
    outputPath: "/tmp/paper/claude-output.txt",
    stderrPath: "/tmp/paper/claude-stderr.log",
    exitCodePath: "/tmp/paper/claude-exit.txt",
    pidPath: "/tmp/paper/claude-pid.txt",
    workspacePath: "/tmp/paper",
    model: "claude-opus-5-5[1m]",
    executablePath: "claude",
    permissionMode: "plan",
  };

  const withEffort = buildClaudeCommand({
    ...params,
    reasoningEffort: "xhigh",
  });
  assert.equal(checkShellSyntax(withEffort).status, 0);
  assert.match(withEffort, /--model 'claude-opus-5-5\[1m\]'/);
  assert.match(withEffort, /--effort 'xhigh'/);

  const cliDefault = buildClaudeCommand(params);
  assert.doesNotMatch(cliDefault, /--effort/);
});

test("buildClaudeCommand refuses the ambiguous latest session marker", () => {
  const buildClaudeCommand = (
    claudeRunner as unknown as { buildClaudeCommand?: BuildClaudeCommand }
  ).buildClaudeCommand;

  assert.equal(typeof buildClaudeCommand, "function");

  const script = buildClaudeCommand!({
    promptPath: "/tmp/paper/claude-prompt.txt",
    outputPath: "/tmp/paper/claude-output.txt",
    stderrPath: "/tmp/paper/claude-stderr.log",
    exitCodePath: "/tmp/paper/claude-exit.txt",
    pidPath: "/tmp/paper/claude-pid.txt",
    workspacePath: "/tmp/paper",
    model: "sonnet",
    resumeSessionId: "latest",
    executablePath: "claude",
    permissionMode: "default",
  });

  assert.doesNotMatch(script, / --continue | --resume /);
  assert.doesNotMatch(script, /--resume 'latest'/);
});

test("buildClaudeCommand shell-escapes the native JSON schema", () => {
  const buildClaudeCommand = (
    claudeRunner as unknown as { buildClaudeCommand?: BuildClaudeCommand }
  ).buildClaudeCommand!;
  const script = buildClaudeCommand({
    promptPath: "/tmp/paper/prompt.txt",
    outputPath: "/tmp/paper/output.txt",
    stderrPath: "/tmp/paper/stderr.log",
    exitCodePath: "/tmp/paper/exit.txt",
    pidPath: "/tmp/paper/pid.txt",
    workspacePath: "/tmp/paper",
    model: "sonnet",
    executablePath: "claude",
    permissionMode: "plan",
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["quote"],
      properties: { quote: { type: "string" } },
    },
  });

  assert.equal(checkShellSyntax(script).status, 0);
  assert.match(script, /--json-schema '\{"type":"object"/);
  assert.match(script, /--permission-mode 'plan'/);
});

test("Claude progress keeps successful stderr out of parsed assistant text", async () => {
  const previousZotero = (globalThis as { Zotero?: unknown }).Zotero;
  (globalThis as { Zotero?: unknown }).Zotero = {
    File: {
      getContentsAsync: async (path: string) =>
        path.endsWith("output.txt")
          ? "answer"
          : path.endsWith("stderr.log")
            ? "secret-local-stderr-marker"
            : "0",
    },
  };

  try {
    const progress = await claudeRunner.readClaudeRunProgress({
      outputPath: "/tmp/output.txt",
      stderrPath: "/tmp/stderr.log",
      exitCodePath: "/tmp/exit.txt",
    });
    assert.equal(progress.parsedOutput, "answer");
    assert.match(progress.rawOutput, /secret-local-stderr-marker/);
    assert.doesNotMatch(progress.parsedOutput, /secret-local-stderr-marker/);
  } finally {
    (globalThis as { Zotero?: unknown }).Zotero = previousZotero;
  }
});

test("Claude progress never pairs a late exit code with output read before it", async () => {
  const runtime = globalThis as { Zotero?: unknown; IOUtils?: unknown };
  const previous = { Zotero: runtime.Zotero, IOUtils: runtime.IOUtils };
  const files = new Map([["/tmp/output.txt", "partial"]]);
  let finished = false;
  runtime.IOUtils = { exists: async (path: string) => files.has(path) };
  runtime.Zotero = {
    File: {
      getContentsAsync: async (path: string) => {
        const text = files.get(path);
        if (text === undefined) throw new Error(`missing ${path}`);
        // The CLI finishes right after this tick's stdout snapshot.
        if (path === "/tmp/output.txt" && !finished) {
          finished = true;
          files.set("/tmp/output.txt", "partial answer, now complete");
          files.set("/tmp/exit.txt", "0");
        }
        return text;
      },
    },
  };
  const paths = {
    outputPath: "/tmp/output.txt",
    stderrPath: "/tmp/stderr.log",
    exitCodePath: "/tmp/exit.txt",
  };

  try {
    const racing = await claudeRunner.readClaudeRunProgress(paths);
    if (racing.completed)
      assert.equal(racing.parsedOutput, "partial answer, now complete");
    const settled = await claudeRunner.readClaudeRunProgress(paths);
    assert.equal(settled.completed, true);
    assert.equal(settled.exitCode, "0");
    assert.equal(settled.parsedOutput, "partial answer, now complete");
  } finally {
    Object.assign(runtime, previous);
  }
});

test("Claude runs load no settings or MCP file from the workspace", () => {
  const { buildClaudeCommand } = claudeRunner as unknown as {
    buildClaudeCommand: BuildClaudeCommand;
  };
  const params = {
    promptPath: "/tmp/paper/claude-prompt.txt",
    outputPath: "/tmp/paper/claude-output.txt",
    stderrPath: "/tmp/paper/claude-stderr.log",
    exitCodePath: "/tmp/paper/claude-exit.txt",
    pidPath: "/tmp/paper/claude-pid.txt",
    workspacePath: "/tmp/paper",
    model: "sonnet",
    executablePath: "claude",
    permissionMode: "default",
  };
  // The empty source list blocks a planted .claude/settings.json hook and a
  // planted .mcp.json server, also in a CLI without --safe-mode.
  const older = buildClaudeCommand(params);
  assert.match(older, / --setting-sources '' > /);
  // The CLI exits on --strict-mcp-config when an organization manages MCP.
  assert.doesNotMatch(older, /--safe-mode|--strict-mcp-config/);
  const current = buildClaudeCommand({ ...params, safeMode: true });
  assert.match(current, / --safe-mode --setting-sources '' > /);
  assert.equal(checkShellSyntax(current).status, 0);
});
