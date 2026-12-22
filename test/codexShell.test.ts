import { test } from "node:test";
import * as assert from "node:assert/strict";

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildBackgroundCodexShellScript,
  shellExportLine,
} from "../src/modules/codex/shell";
import { checkShellSyntax } from "./helpers/shellSyntax";

test("buildBackgroundCodexShellScript exports environment before running codex", () => {
  const script = buildBackgroundCodexShellScript({
    promptPath: "/tmp/prompt.txt",
    outputPath: "/tmp/out.jsonl",
    stderrPath: "/tmp/stderr.log",
    exitCodePath: "/tmp/exit.txt",
    pidPath: "/tmp/pid.txt",
    command: ["/opt/homebrew/bin/codex", "exec", "-"],
    environment: {
      HOME: "/Users/meghendra",
      XDG_CONFIG_HOME: "/Users/meghendra/.config",
      PATH: "/Users/meghendra/.nvm/versions/node/v20.16.0/bin:/usr/bin:/bin",
    },
  });

  assert.match(script, /export HOME='\/Users\/meghendra'/);
  assert.match(script, /export XDG_CONFIG_HOME='\/Users\/meghendra\/\.config'/);
  assert.match(
    script,
    /export PATH='\/Users\/meghendra\/\.nvm\/versions\/node\/v20\.16\.0\/bin:\/usr\/bin:\/bin'/,
  );
  assert.match(script, /2> '\/tmp\/stderr\.log'/);
  assert.match(
    script,
    /cat '\/tmp\/prompt\.txt' \| '\/opt\/homebrew\/bin\/codex' 'exec' '-'/,
  );
});

test("buildBackgroundCodexShellScript quotes paths with apostrophes", () => {
  const script = buildBackgroundCodexShellScript({
    promptPath: "/tmp/Paper Pilot/Smith's paper/prompt.txt",
    outputPath: "/tmp/Paper Pilot/Smith's paper/out.jsonl",
    stderrPath: "/tmp/Paper Pilot/Smith's paper/stderr.log",
    exitCodePath: "/tmp/Paper Pilot/Smith's paper/exit.txt",
    pidPath: "/tmp/Paper Pilot/Smith's paper/pid.txt",
    command: ["/opt/Homebrew Tools/codex's bin/codex", "exec", "-"],
    environment: {
      HOME: "/Users/meghendra/O'Connor",
    },
  });

  const syntax = checkShellSyntax(script);

  assert.equal(syntax.status, 0, syntax.stderr);
  assert.match(script, /Smith'\\''s paper/);
  assert.match(script, /codex'\\''s bin/);
  assert.match(script, /O'\\''Connor/);
});

test("PATH keeps the fixed CLI directories first and then the login PATH", () => {
  const line = shellExportLine("PATH", "/opt/homebrew/bin:/usr/bin");
  assert.equal(line, `export PATH='/opt/homebrew/bin:/usr/bin':"$PATH"`);
  const result = spawnSync(
    "/bin/sh",
    ["-c", `PATH=/login/only/bin; ${line}; printf '%s' "$PATH"`],
    { encoding: "utf-8" },
  );
  assert.equal(result.stdout, "/opt/homebrew/bin:/usr/bin:/login/only/bin");
  assert.equal(shellExportLine("HOME", "/Users/me"), "export HOME='/Users/me'");
});

test("a writable run starts with its own empty temporary directory", () => {
  const root = mkdtempSync(join(tmpdir(), "paperpilot-run-tmp-"));
  try {
    const outside = join(root, "outside");
    const temporaryDirectory = join(root, ".paperpilot-tmp");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    writeFileSync(join(root, "prompt.txt"), "question");
    const script = buildBackgroundCodexShellScript({
      promptPath: join(root, "prompt.txt"),
      outputPath: join(root, "out.jsonl"),
      stderrPath: join(root, "stderr.log"),
      exitCodePath: join(root, "exit.txt"),
      pidPath: join(root, "pid.txt"),
      command: ["/bin/cat"],
      temporaryDirectory,
    });
    const leftovers = [
      () => {},
      // An earlier run may have replaced the directory with a link.
      () => symlinkSync(outside, temporaryDirectory),
      // Go's module cache, for example, has folders without write permission.
      () => {
        const locked = join(temporaryDirectory, "locked");
        mkdirSync(locked, { recursive: true });
        writeFileSync(join(locked, "file"), "x");
        symlinkSync(outside, join(temporaryDirectory, "link"));
        chmodSync(locked, 0o555);
      },
    ];
    for (const leave of leftovers) {
      rmSync(temporaryDirectory, { recursive: true, force: true });
      leave();
      const result = spawnSync("/bin/sh", ["-c", `${script}; wait`]);
      assert.equal(result.status, 0, String(result.stderr));
      assert.equal(readFileSync(join(root, "out.jsonl"), "utf-8"), "question");
      assert.ok(!lstatSync(temporaryDirectory).isSymbolicLink());
      assert.deepEqual(readdirSync(temporaryDirectory), []);
      assert.equal(readFileSync(join(outside, "keep.txt"), "utf-8"), "keep");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
