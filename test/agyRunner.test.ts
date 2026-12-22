import { test, type TestContext } from "node:test";
import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildAgyCommand,
  launchAgyRunScript,
  readAgyRunProgress,
  startAgyRunForQuestion,
} from "../src/modules/agy/runner";
import {
  AGY_REQUIRED_FLAGS,
  encodeAgyPrompt,
} from "../src/modules/agy/protocol";
import * as requestContext from "../src/modules/context/requestContext";

const conversation = "c3b66b04-872b-4fbe-a3a4-058a026ef20a";
const model = "gemini-4-hydrogen-medium";
const params = {
  itemID: 14,
  title: "Paper",
  question: "A private question\nwith two lines",
  sessionId: "owner",
  resumeSessionId: conversation,
  executionSettings: {
    mode: "agy_cli",
    model,
    responseLanguage: "English",
  },
} as const;
const project = {
  files: { "papers/A.md": "An admitted paper" },
  sourceIDs: ["A"],
  scopeFingerprint: "A",
};

test("agy detached command uses its working directory and redirects stdin, stdout, diagnostics, PID and exit", (t) => {
  const workspacePath = mkdtempSync(join(tmpdir(), "Pilot's agy job "));
  t.after(() => rmSync(workspacePath, { force: true, recursive: true }));
  const paths = {
    workspacePath,
    promptPath: join(workspacePath, "agy-prompt.txt"),
    outputPath: join(workspacePath, "agy-output.txt"),
    stderrPath: join(workspacePath, "agy-stderr.log"),
    exitCodePath: join(workspacePath, "agy-exit.txt"),
    pidPath: join(workspacePath, "agy-pid.txt"),
    executablePath: join(workspacePath, "mock agy"),
  };
  const input = encodeAgyPrompt(params.question);
  writeFileSync(paths.promptPath, input);
  writeFileSync(
    paths.executablePath,
    [
      "#!/bin/sh",
      "test -f agy-prompt.txt || exit 17",
      "cat",
      "printf '%s\\n' \"$@\" >&2",
      "exit 5",
    ].join("\n"),
    { mode: 0o700 },
  );
  const script = buildAgyCommand({
    ...paths,
    model,
    resumeSessionId: conversation,
  });
  for (const shell of ["/bin/bash", "/bin/zsh"].filter(existsSync)) {
    const result = spawnSync(shell, ["-c", script + "\nwait"], {
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      existsSync(paths.pidPath),
      shell + " must retain the background PID",
    );
    assert.match(readFileSync(paths.pidPath, "utf8").trim(), /^\d+$/);
    assert.equal(readFileSync(paths.exitCodePath, "utf8"), "5");
    assert.equal(readFileSync(paths.outputPath, "utf8"), input);
    const args = readFileSync(paths.stderrPath, "utf8").trim().split("\n");
    assert.equal(args[args.indexOf("--model") + 1], model);
    assert.equal(args[args.indexOf("--conversation") + 1], conversation);
    assert.ok(!args.includes("-p"));
    assert.ok(!script.includes(params.question));
  }
});

function mockRuntime(t: TestContext) {
  const runtime = globalThis as any;
  const previous = { Zotero: runtime.Zotero, IOUtils: runtime.IOUtils };
  t.after(() => Object.assign(runtime, previous));
  const files = new Map<string, string>();
  const scripts: string[] = [];
  const reads: string[] = [];
  const internal = {
    subprocess: async (_shell: string, args: string[]) => {
      assert.match(args[1], /'\/mock cli\/agy' '--help'/);
      return [...AGY_REQUIRED_FLAGS, "--conversation", "--json-schema"].join(
        " ",
      );
    },
    exec: async (_shell: string, args: string[]) => {
      scripts.push(args[1]);
    },
  };
  runtime.Zotero = {
    Prefs: {
      get: (key: string) =>
        key.endsWith("codexWorkspaceRoot")
          ? "/mock/workspaces"
          : key.endsWith("agyExecutablePath")
            ? "/mock cli/agy"
            : undefined,
    },
    Utilities: { Internal: internal },
    File: {
      createDirectoryIfMissingAsync: async () => {},
      putContentsAsync: async (path: string, text: string) =>
        files.set(path, text),
      getContentsAsync: async (path: string) => {
        reads.push(path);
        return files.get(path);
      },
    },
  };
  runtime.IOUtils = {
    exists: async (path: string) => files.has(path),
    stat: async () => ({ type: "regular", size: 30 }),
    copy: async (source: string, target: string) => files.set(target, source),
  };
  return { files, scripts, reads, internal };
}

test("agy confines project analysis to fresh owned inputs with a schema and no conversation", async (t) => {
  const { files, scripts } = mockRuntime(t);
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: { answer: { type: "string" } },
    required: ["answer"],
  };
  const run = await startAgyRunForQuestion({
    ...params,
    profile: "analysis",
    prebuiltInput: project,
    outputSchema: schema,
    onWorkspaceAllocated: () => {
      assert.equal(files.size, 0);
    },
    onWorkspaceWillLaunch: (path) => {
      assert.ok(files.has(path + "/paperpilot-input-manifest.json"));
      assert.equal(scripts.length, 0);
      files.set(path + "/agy-pid.txt", "1234\n");
    },
  });
  assert.ok(run.ok);
  assert.equal(run.processId, "1234");
  assert.match(run.workspacePath, /\/14-analysis-/);
  const read = (name: string) => files.get(run.workspacePath + "/" + name);
  const stagedSchema = read("output-schema.json");
  assert.ok(stagedSchema);
  assert.deepEqual(JSON.parse(stagedSchema), schema);
  assert.equal(read("papers/A.md"), project.files["papers/A.md"]);
  assert.equal(read("conversation-context.md"), undefined);
  assert.equal(read("paper.md"), undefined);
  assert.match(
    run.promptPreview,
    /CONTEXT_INDEX.md and the admitted project files only/,
  );
  assert.equal(read("agy-prompt.txt"), encodeAgyPrompt(run.promptPreview));
  assert.match(scripts[0], /--json-schema/);
  assert.doesNotMatch(
    scripts[0],
    /--conversation|A private question|An admitted paper|--add-dir/,
  );
  const next = await startAgyRunForQuestion({
    ...params,
    profile: "analysis",
    prebuiltInput: project,
  });
  assert.notEqual(next.workspacePath, run.workspacePath);
});

test("agy chat resumes an explicit session and a figure run only references its workspace copy", async (t) => {
  const { files, scripts } = mockRuntime(t);
  t.mock.method(requestContext, "prepareRunInput", async () => ({
    files: { "CONTEXT_INDEX.md": "Paper", "metadata.json": "{}" },
    promptPreview: params.question,
    sourceIDs: ["A"],
    scopeFingerprint: "A",
  }));
  const chat = await startAgyRunForQuestion({ ...params, profile: "chat" });
  assert.ok(chat.ok);
  assert.match(chat.promptPreview, /CONTEXT_INDEX.md/);
  assert.ok(scripts[0].includes(conversation));
  const imagePath = "/cache/private.png";
  const figure = await startAgyRunForQuestion({
    ...params,
    profile: "analysis",
    imagePath,
  });
  assert.ok(figure.ok);
  assert.equal(
    files.get(figure.workspacePath + "/figures/selected-region.png"),
    imagePath,
  );
  assert.match(figure.promptPreview, /figures\/selected-region.png/);
  assert.ok(!figure.promptPreview.includes(imagePath));
  assert.ok(!scripts[1].includes(imagePath));
  assert.doesNotMatch(scripts[1], /--conversation/);
});

test("agy fails closed before staging if permissions flags are unavailable", async (t) => {
  const { internal, files, scripts } = mockRuntime(t);
  internal.subprocess = async () =>
    AGY_REQUIRED_FLAGS.filter((flag) => flag !== "--settings").join(" ");
  await assert.rejects(
    startAgyRunForQuestion({
      ...params,
      profile: "analysis",
      prebuiltInput: project,
    }),
    /--settings/,
  );
  assert.equal(scripts.length, 0);
  assert.equal(files.size, 0);
});

test("agy notifies the owner if launch is cancelled and reports failed shell execution", async (t) => {
  const { scripts } = mockRuntime(t);
  let cancelled = false;
  let abandoned = "";
  await assert.rejects(
    startAgyRunForQuestion({
      ...params,
      profile: "analysis",
      prebuiltInput: project,
      shouldContinue: () => !cancelled,
      onWorkspaceWillLaunch: () => {
        cancelled = true;
      },
      onWorkspaceLaunchAbandoned: (path) => {
        abandoned = path;
      },
    }),
    /cancelled before provider launch/,
  );
  assert.match(abandoned, /14-analysis-/);
  assert.equal(scripts.length, 0);
  assert.deepEqual(
    await launchAgyRunScript("unused", async () => {
      throw new Error("rejected");
    }),
    { ok: false, error: "rejected" },
  );
});

test("agy polling requires both a successful result and confirmed exit, keeping diagnostics separate", async (t) => {
  const { files, reads } = mockRuntime(t);
  const paths = { outputPath: "out", stderrPath: "err", exitCodePath: "exit" };
  const valid = JSON.stringify({
    event: "result",
    result: {
      status: "SUCCESS",
      response: "answer",
      conversation_id: conversation,
    },
  });
  files.set("err", "diagnostic");
  files.set("out", valid);
  const running = await readAgyRunProgress(paths);
  assert.equal(running.completed, false);
  assert.equal(running.parsedOutput, "");
  assert.equal(running.resumeSessionId, undefined);
  assert.equal(reads[0], "exit");
  files.set("exit", "0");
  const complete = await readAgyRunProgress(paths);
  assert.equal(complete.completed, true);
  assert.equal(complete.parsedOutput, "answer");
  assert.equal(complete.resumeSessionId, conversation);
  assert.equal(complete.diagnosticOutput, "diagnostic");
  files.set("exit", "1");
  const failed = await readAgyRunProgress(paths);
  assert.equal(failed.parsedOutput, "");
  assert.equal(failed.resumeSessionId, undefined);
  files.set("exit", "0");
  files.set(
    "out",
    JSON.stringify({
      event: "result",
      result: { status: "ERROR", error: "login required" },
    }),
  );
  const denied = await readAgyRunProgress(paths);
  assert.equal(denied.providerFailed, true);
  assert.match(denied.diagnosticOutput, /login required/);
  assert.equal(denied.providerError, "login required");
  assert.equal(denied.parsedOutput, "");
  // Without a result, stderr is the only text that explains the failure.
  files.set("out", "");
  const silent = await readAgyRunProgress(paths);
  assert.equal(silent.providerFailed, true);
  assert.equal(silent.providerError, undefined);
});
