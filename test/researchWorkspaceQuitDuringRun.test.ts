import * as assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fss from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildKillProcessTreeScript } from "../src/modules/ai/runCompletion";
import { buildBackgroundCodexShellScript } from "../src/modules/codex/shell";

/** A restart forgets the stop handles that live in module state. */
function startZotero() {
  delete require.cache[
    require.resolve(
      "../src/modules/researchWorkspace/persistence/projectWorkspaceCleanup",
    )
  ];
  return import(
    "../src/modules/researchWorkspace/persistence/projectWorkspaceCleanup"
  );
}

function run(executable: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", () => resolve(output));
  });
}

/** Like nsIFile, which throws for a missing path instead of reporting it. */
function pathToFile(path: string) {
  const native = <T>(read: () => T) => {
    try {
      return read();
    } catch {
      throw Object.assign(new Error(`Component returned failure: ${path}`), {
        name: "NS_ERROR_FILE_NOT_FOUND",
      });
    }
  };
  return {
    path,
    isSymlink: () => native(() => fss.lstatSync(path).isSymbolicLink()),
    isDirectory: () => native(() => fss.statSync(path).isDirectory()),
    normalize() {
      this.path = native(() => fss.realpathSync(path));
    },
  };
}

test(
  "a project can be deleted after Zotero quit during its run and cleared the temporary folder",
  { skip: !fss.existsSync("/bin/zsh") || !fss.existsSync("/bin/ps") },
  async (t) => {
    const base = await fs.mkdtemp(join(tmpdir(), "paperpilot-quit-"));
    const names = ["Zotero", "IOUtils", "PathUtils"] as const;
    const runtime = globalThis as Record<string, unknown>;
    const previous = names.map((name) => runtime[name]);
    let pid = "";
    const kill = () =>
      run("/bin/zsh", ["-lc", buildKillProcessTreeScript(pid)]);
    t.after(async () => {
      if (pid) await kill();
      names.forEach((name, index) => (runtime[name] = previous[index]));
      await fs.rm(base, { recursive: true, force: true });
    });
    runtime.Zotero = {
      Profile: { dir: join(base, "profile") },
      File: {
        pathToFile,
        createDirectoryIfMissingAsync: (path: string) =>
          fs.mkdir(path, { recursive: true }),
        getContentsAsync: (path: string) => fs.readFile(path, "utf8"),
        putContentsAsync: (path: string, text: string) =>
          fs.writeFile(path, text),
      },
      Utilities: { Internal: { subprocess: run } },
    };
    runtime.PathUtils = { join, parent: dirname };
    runtime.IOUtils = {
      exists: async (path: string) => fss.existsSync(path),
      stat: async (path: string) => ({
        type: (await fs.stat(path)).isDirectory() ? "directory" : "regular",
      }),
      getChildren: async (path: string) =>
        (await fs.readdir(path)).map((name) => join(path, name)),
      writeUTF8: (path: string, text: string) => fs.writeFile(path, text),
      remove: (path: string) => fs.rm(path, { force: true }),
    };

    const temporary = join(base, "임시 폴더", "org.zotero.zotero");
    const workspace = `${temporary}/paperpilot-workspaces/12-analysis-mxy7-1-a1b2c3`;
    const first = (await startZotero()).projectWorkspaceCleanup();
    await first.register("project", workspace, "codex_cli");
    await fs.mkdir(workspace);
    await fs.writeFile(`${workspace}/prompt.txt`, "Question");
    await first.markLaunching("project", workspace);
    const script = buildBackgroundCodexShellScript({
      promptPath: `${workspace}/prompt.txt`,
      outputPath: `${workspace}/codex-output.jsonl`,
      stderrPath: `${workspace}/codex-stderr.txt`,
      exitCodePath: `${workspace}/codex-exit.txt`,
      pidPath: `${workspace}/codex-pid.txt`,
      command: ["/bin/sleep", "30"],
    });
    await once(spawn("/bin/zsh", ["-lc", script], { stdio: "ignore" }), "exit");
    pid = (await fs.readFile(`${workspace}/codex-pid.txt`, "utf8")).trim();
    // A shell that finds no folder for its output files ends at once.
    while (!fss.existsSync(`${workspace}/codex-stderr.txt`)) await delay(5);
    await fs.rm(temporary, { recursive: true, maxRetries: 10 });

    const restarted = await startZotero();
    await restarted.quiesceResearchWorkspaceProjectWorkspaces("project");
    const remove = () =>
      restarted.cleanupResearchWorkspaceProjectWorkspaces("project");
    await assert.rejects(remove(), /still running/);
    assert.ok(process.kill(Number(pid), 0), "the live run was not stopped");

    await kill();
    assert.deepEqual(await remove(), { removedPaths: [] });
  },
);
