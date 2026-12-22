import { strict as assert } from "node:assert";
import { test } from "node:test";
import { DOMParser } from "@xmldom/xmldom";
import { zipSync, strToU8 } from "fflate";
import { StudioRepository } from "../src/modules/studio/repository";
import {
  StudioAIService,
  type StudioAIPorts,
} from "../src/modules/studio/aiService";
import {
  parseStudioResponse,
  replaceOnce,
  STUDIO_AI_SCHEMA,
  validateAIConfig,
} from "../src/modules/studio/aiContracts";
import { nativeStructuredOutputSchemaIssue } from "../src/modules/ai/structuredOutput";
import { documentText } from "../src/modules/studio/documentText";
import { portableConversation } from "../src/modules/studio/projectBundle";
import {
  runStudioAI,
  cleanupStudioRunnerScope,
  studioCLICommand,
  type StudioRunnerPorts,
} from "../src/modules/studio/aiRunner";
import type { ResearchWorkspaceFileOps } from "../src/modules/researchWorkspace/persistence/contracts";

const encode = (text: string) => Buffer.from(text).toString("base64");
const config = {
  provider: "local" as const,
  model: "fixture-model",
  endpoint: "http://127.0.0.1:11434/v1",
  apiKey: "must-never-persist",
};

test("PDF context can be cited but its original bytes cannot receive text proposals", () => {
  const context = [
    {
      id: "pdf",
      name: "source.pdf",
      revision: 1,
      text: "Evidence from page 1",
    },
  ];
  assert.deepEqual(
    parseStudioResponse(
      JSON.stringify({ reply: "The page reports evidence.", changes: [] }),
      context,
      () => "change",
    ).changes,
    [],
  );
  assert.throws(
    () =>
      parseStudioResponse(
        JSON.stringify({
          reply: "Proposed edit",
          changes: [
            {
              kind: "replace",
              documentID: "pdf",
              expectedRevision: 1,
              name: "",
              before: "Evidence",
              after: "Changed",
              reason: "edit",
            },
          ],
        }),
        context,
        () => "change",
      ),
    /read-only/,
  );
});
function fixture(run: StudioAIPorts["run"]) {
  const disk = new Map<string, string>();
  let counter = 0;
  let failHistory = false;
  const files: ResearchWorkspaceFileOps = {
    exists: async (path) =>
      disk.has(path) ||
      [...disk.keys()].some((key) => key.startsWith(`${path}/`)),
    readText: async (path) => disk.get(path),
    writeTextAtomic: async (path, text) => {
      if (failHistory && path.includes("conversation-v1"))
        throw new Error("disk full");
      disk.set(path, text);
    },
    ensureDirectory: async () => {},
    listDirectory: async (path) =>
      [...disk.keys()].filter((key) => key.startsWith(`${path}/`)),
    remove: async (path) => {
      disk.delete(path);
    },
  };
  const id = () => `fixture-${++counter}`;
  const repository = new StudioRepository("/owned", files, id);
  const service = new StudioAIService("project", repository, {
    root: "/owned",
    files,
    id,
    encode,
    text: (_name, base64) => Buffer.from(base64, "base64").toString("utf8"),
    run,
  });
  return {
    service,
    repository,
    disk,
    fail: () => {
      failHistory = true;
    },
    recover: () => {
      failHistory = false;
    },
  };
}
const proposal = (id: string, revision = 1) => ({
  kind: "replace",
  documentID: id,
  expectedRevision: revision,
  name: "",
  before: "old claim",
  after: "revised claim",
  reason: "Clarify the wording.",
});

test("Studio proposals require unique exact evidence, captured revisions, and strict native schema", () => {
  assert.equal(nativeStructuredOutputSchemaIssue(STUDIO_AI_SCHEMA), undefined);
  assert.throws(
    () => replaceOnce("repeat repeat", "repeat", "edit"),
    /exactly once/,
  );
  assert.throws(() => replaceOnce("missing", "", "edit"), /exactly once/);
  const context = [
    { id: "doc", revision: 1, name: "draft.md", text: "old claim" },
  ];
  assert.throws(
    () =>
      parseStudioResponse(
        JSON.stringify({ reply: "", changes: [proposal("other")] }),
        context,
        () => "change",
      ),
    /outside/,
  );
  assert.throws(
    () =>
      parseStudioResponse(
        JSON.stringify({ reply: "", changes: [proposal("doc", 2)] }),
        context,
        () => "change",
      ),
    /revisions/,
  );
  assert.throws(
    () =>
      parseStudioResponse(
        JSON.stringify({
          reply: "",
          changes: [proposal("doc"), proposal("doc")],
        }),
        context,
        () => "change",
      ),
    /combined/,
  );
});

test("only create and rename use a model-supplied filename", () => {
  const context = [{ id: "a", name: "a.md", revision: 1, text: "old claim" }];
  for (const kind of ["replace", "append", "archive", "rename", "create"]) {
    const change = {
      ...proposal(kind === "create" ? "" : "a", kind === "create" ? 0 : 1),
      kind,
      name: "b.md",
    };
    const parse = () =>
      parseStudioResponse(
        JSON.stringify({ reply: "", changes: [change] }),
        context,
        () => "change",
      );
    if (kind !== "create" && kind !== "rename") {
      assert.throws(parse, /filename conflicts/);
      change.name = "a.md";
    }
    assert.equal(
      parse().changes[0].name,
      kind === "rename" || kind === "create" ? "b.md" : "",
    );
  }
});

test("saved proposals require a matching capture and current document before applying", async () => {
  let docID = "";
  const { service, repository, disk } = fixture(async () =>
    JSON.stringify({ reply: "", changes: [proposal(docID)] }),
  );
  const a = await repository.create(
    "project",
    "a.md",
    encode("old claim"),
    "You",
  );
  const b = await repository.create(
    "project",
    "b.md",
    encode("old claim"),
    "You",
  );
  docID = a.id;
  const history = await service.ask(config, "Edit.", [a.id]);
  const turn = history.turns[0];
  const change = turn.changes[0];
  const path = [...disk.keys()].find((entry) =>
    entry.endsWith("studio-conversation-v1.json"),
  );
  assert.ok(path);
  const [captured] = turn.context;
  change.name = b.name; // Legacy responses could include an unrelated name.
  for (const context of [
    [],
    [{ ...captured, id: b.id }],
    [{ ...captured, revision: 2 }],
    [{ ...captured, name: b.name }],
    [captured, { ...captured, name: b.name }],
  ]) {
    turn.context = context;
    const stored = JSON.stringify(history);
    disk.set(path, stored);
    await assert.rejects(
      service.decide(change.id, "apply", undefined, "user edit"),
      /captured document/,
    );
    assert.equal(disk.get(path), stored);
    assert.equal((await repository.read("project", a.id)).document.revision, 1);
  }
  turn.context = [captured];
  disk.set(path, JSON.stringify(history));
  await service.decide(change.id, "apply");
  assert.equal(
    (await repository.read("project", a.id)).base64,
    encode(change.after),
  );
  assert.equal(
    (await repository.read("project", b.id)).base64,
    encode("old claim"),
  );
});

test("AI runs preserve originals until reviewed; applied changes are versioned and idempotent", async () => {
  let docID = "";
  const { service, repository, disk } = fixture(async (_config, prompt) => {
    assert.match(prompt, /CAPTURED DOCUMENTS/);
    assert.match(prompt, /old claim/);
    return JSON.stringify({
      reply: "Proposed wording.",
      changes: [proposal(docID)],
    });
  });
  const doc = await repository.create(
    "project",
    "draft.md",
    encode("old claim"),
    "You",
  );
  docID = doc.id;
  const history = await service.ask(config, "Clarify this.", [doc.id]);
  assert.equal(
    (await repository.read("project", doc.id)).base64,
    encode("old claim"),
  );
  assert.equal(history.turns[0].context[0].revision, 1);
  const change = history.turns[0].changes[0];
  await service.decide(change.id, "apply");
  await service.decide(change.id, "apply");
  const saved = await repository.read("project", doc.id);
  assert.equal(saved.base64, encode("revised claim"));
  assert.equal(saved.document.revision, 2);
  assert.equal(saved.version.reason, "ai");
  assert.ok([...disk.values()].every((text) => !text.includes(config.apiKey)));
});

test("the version that a question captured outlives later autosaves", async () => {
  let docID = "";
  const autosave = (revision: number, text: string) =>
    repository.save(
      "project",
      docID,
      revision,
      encode(text),
      "You",
      "edit",
      [],
      true,
    );
  const { service, repository } = fixture(async () => {
    // The user keeps typing while the model answers.
    await autosave(2, "old claim, edited");
    return JSON.stringify({ reply: "", changes: [proposal(docID, 2)] });
  });
  docID = (
    await repository.create("project", "draft.md", encode("claim"), "You")
  ).id;
  await autosave(1, "old claim");
  const history = await service.ask(config, "Edit.", [docID]);
  assert.equal(history.turns[0].context[0].revision, 2);
  assert.equal(
    (await repository.read("project", docID, 2)).base64,
    encode("old claim"),
  );
  await assert.rejects(
    service.decide(history.turns[0].changes[0].id, "apply"),
    /captured document/,
  );
  assert.equal(
    (await repository.read("project", docID)).base64,
    encode("old claim, edited"),
  );
});

test("a newer manual version blocks a stale AI proposal without losing either", async () => {
  let docID = "";
  const { service, repository } = fixture(async () =>
    JSON.stringify({ reply: "", changes: [proposal(docID)] }),
  );
  const doc = await repository.create(
    "project",
    "draft.md",
    encode("old claim"),
    "You",
  );
  docID = doc.id;
  const history = await service.ask(config, "Edit.", [doc.id]);
  await repository.save("project", doc.id, 1, encode("manual edit"), "You");
  await assert.rejects(service.decide(history.turns[0].changes[0].id, "apply"));
  assert.equal(
    (await repository.read("project", doc.id)).base64,
    encode("manual edit"),
  );
  assert.equal(
    (await service.history()).turns[0].changes[0].decision,
    "pending",
  );
});

test("reviewed wording is saved with original AI wording and survives an idempotent retry", async () => {
  let docID = "";
  const { service, repository } = fixture(async () =>
    JSON.stringify({ reply: "", changes: [proposal(docID)] }),
  );
  const doc = await repository.create(
    "project",
    "draft.md",
    encode("old claim"),
    "You",
  );
  docID = doc.id;
  const history = await service.ask(config, "Edit.", [doc.id]);
  const id = history.turns[0].changes[0].id;
  await service.decide(id, "apply", undefined, "User verified wording");
  await service.decide(id, "apply", undefined, "Ignored retry");
  const change = (await service.history()).turns[0].changes[0];
  assert.equal(change.after, "User verified wording");
  assert.equal(change.proposedAfter, "revised claim");
  assert.equal(
    (await repository.read("project", doc.id)).base64,
    encode(change.after),
  );
  assert.equal((await repository.read("project", doc.id)).document.revision, 2);
});

test("an edited proposal cannot commit before its reviewed wording is persisted", async () => {
  let docID = "";
  const { service, repository, fail, recover } = fixture(async () =>
    JSON.stringify({ reply: "", changes: [proposal(docID)] }),
  );
  const doc = await repository.create(
    "project",
    "draft.md",
    encode("old claim"),
    "You",
  );
  docID = doc.id;
  const history = await service.ask(config, "Edit.", [doc.id]);
  fail();
  await assert.rejects(
    service.decide(
      history.turns[0].changes[0].id,
      "apply",
      undefined,
      "user edit",
    ),
    /disk full/,
  );
  recover();
  assert.equal((await repository.read("project", doc.id)).document.revision, 1);
  assert.equal(
    (await service.history()).turns[0].changes[0].after,
    "revised claim",
  );
});

test("manifest receipt recovers a crash between file commit and conversation decision", async () => {
  let docID = "";
  const { service, repository, fail, recover } = fixture(async () =>
    JSON.stringify({ reply: "", changes: [proposal(docID)] }),
  );
  const doc = await repository.create(
    "project",
    "draft.md",
    encode("old claim"),
    "You",
  );
  docID = doc.id;
  const history = await service.ask(config, "Edit.", [doc.id]);
  const change = history.turns[0].changes[0];
  fail();
  await assert.rejects(service.decide(change.id, "apply"), /disk full/);
  recover();
  assert.equal(
    (await service.history()).turns[0].changes[0].decision,
    "applied",
  );
  await service.decide(change.id, "apply");
  assert.equal((await repository.read("project", doc.id)).document.revision, 2);
});

test("cancellation persists canceled state, blocks concurrent operations, and keeps files untouched", async () => {
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const { service } = fixture(async (_config, _prompt, signal) => {
    started();
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("canceled")), {
        once: true,
      }),
    );
  });
  const run = service.ask(config, "Explain.", []);
  await ready;
  await assert.rejects(service.ask(config, "Another.", []), /current/);
  await assert.rejects(service.newConversation(), /current/);
  service.cancel();
  await assert.rejects(run, /canceled/);
  assert.equal((await service.history()).turns[0].status, "canceled");
});

test("local endpoint rejects external hosts and embedded credentials", () => {
  for (const endpoint of [
    "https://example.org/v1",
    "http://localhost.evil.test/v1",
    "file:///tmp/model",
    "http://user:secret@localhost/v1",
    "http://localhost/v1?token=secret",
  ])
    assert.throws(() => validateAIConfig({ ...config, endpoint }));
  validateAIConfig({ ...config, endpoint: "http://[::1]:1234/v1" });
});

test("DOCX context preserves paragraph order, run text, tabs, and excludes deleted text", () => {
  const bytes = zipSync({
    "word/document.xml": strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>한글 </w:t></w:r><w:del><w:r><w:t>deleted</w:t></w:r></w:del><w:r><w:t>text</w:t><w:tab/><w:t>value</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p></w:body></w:document>',
    ),
  });
  assert.equal(
    documentText(
      "draft.docx",
      bytes,
      (xml) =>
        new DOMParser().parseFromString(
          xml,
          "application/xml",
        ) as unknown as Document,
    ),
    "한글 text\tvalue\nNext",
  );
});

test("CLI commands keep project work read-only or tool-free and isolate customization", () => {
  const job = { directory: "/owned/project/run", executable: "codex" };
  const codex = studioCLICommand({ provider: "codex", model: "fixture" }, job);
  assert.ok(codex.includes("read-only"));
  assert.ok(codex.includes("--ignore-user-config"));
  assert.ok(codex.includes("--ephemeral"));
  const claude = studioCLICommand(
    { provider: "claude", model: "fixture" },
    { ...job, executable: "claude" },
  );
  assert.equal(claude[claude.indexOf("--tools") + 1], "");
  assert.ok(claude.includes("--safe-mode"));
  assert.ok(!claude.includes("--bare"));
});

test("Antigravity uses one isolated input, honors its selected model and returns a reviewed proposal", async () => {
  const cli = { provider: "agy" as const, model: "gemini-4-neon-xhigh" };
  const directory = "/owned/agy-project/ai/job";
  const disk = new Map<string, string>();
  let docID = "";
  let failed = false;
  const ports: StudioRunnerPorts = {
    scope: "/owned/agy-project/ai",
    prepare: async (provider) => {
      assert.equal(provider, "agy");
      return { directory, executable: "agy" };
    },
    write: async (path, text) => {
      disk.set(path, text);
    },
    read: async (path) => disk.get(path),
    launch: async (_, command) => {
      const flag = (name: string) => command[command.indexOf(name) + 1];
      assert.equal(command[0], "agy");
      assert.equal(flag("--model"), cli.model);
      assert.equal(flag("--input-format"), "stream-json");
      assert.equal(flag("--output-format"), "stream-json");
      assert.equal(flag("--json-schema"), directory + "/schema.json");
      assert.equal(
        disk.get(directory + "/schema.json"),
        JSON.stringify(STUDIO_AI_SCHEMA),
      );
      assert.ok(command.includes("--sandbox"));
      assert.ok(command.includes("--disable-slash-commands"));
      assert.ok(!command.includes("--conversation"));
      const settings = JSON.parse(flag("--settings"));
      assert.equal(settings.toolPermission, "strict");
      assert.equal(settings.allowNonWorkspaceAccess, false);
      for (const action of [
        "read_file",
        "write_file",
        "command",
        "mcp",
        "read_url",
        "execute_url",
        "unsandboxed",
      ])
        assert.ok(settings.permissions.deny.includes(action + "(*)"));
      const input = disk.get(directory + "/prompt.txt") ?? "";
      assert.equal(input.trim().split("\n").length, 1);
      const event = JSON.parse(input);
      assert.equal(event.event, "user");
      assert.match(event.message.content, /old claim/);
      assert.doesNotMatch(event.message.content, /unselected content/);
      disk.set(directory + "/exit-code", "0");
      disk.set(
        directory + "/stdout.txt",
        JSON.stringify({
          event: "result",
          result: failed
            ? { status: "ERROR", error: "Model unavailable" }
            : {
                status: "SUCCESS",
                structured_output: {
                  reply: "Review",
                  changes: [proposal(docID)],
                },
              },
        }),
      );
    },
    delay: async () => assert.fail("Immediate fixture completion expected"),
    stop: async () => {},
    fetch: async () => assert.fail("No local model fallback"),
  };
  const { service, repository } = fixture((config, prompt, signal) =>
    runStudioAI(config, prompt, ports, signal),
  );
  docID = (
    await repository.create("project", "draft.md", encode("old claim"), "You")
  ).id;
  await repository.create(
    "project",
    "notes.md",
    encode("unselected content"),
    "You",
  );
  await assert.rejects(
    service.ask({ ...cli, model: "Gemini 4 Neon (XHigh)" }, "Edit.", [docID]),
    /Antigravity model ID/,
  );
  assert.equal(disk.size, 0);
  const result = await service.ask(cli, "Edit.\nCheck wording.", [docID]);
  const [turn] = portableConversation(result, "project").turns;
  assert.equal(turn.provider, "agy");
  assert.equal(turn.model, cli.model);
  assert.equal(turn.changes[0].decision, "pending");
  assert.equal((await repository.read("project", docID)).document.revision, 1);
  failed = true;
  await assert.rejects(service.ask(cli, "Retry", [docID]), /Model unavailable/);
});

test("network requests do not follow redirects or silently retry and reject truncated completions", async () => {
  let calls = 0;
  const ports: StudioRunnerPorts = {
    scope: "/owned/network-project/ai",
    prepare: async () => {
      throw new Error("not a CLI");
    },
    read: async () => undefined,
    write: async () => {},
    launch: async () => {},
    stop: async () => {},
    delay: async () => {},
    fetch: async (_url, options) => {
      calls++;
      assert.equal(options?.redirect, "error");
      const body = JSON.parse(String(options?.body));
      assert.deepEqual(body.response_format, {
        type: "json_schema",
        json_schema: {
          name: "paperpilot_studio_response",
          strict: true,
          schema: STUDIO_AI_SCHEMA,
        },
      });
      return new Response(
        JSON.stringify({
          choices: [
            { finish_reason: "length", message: { content: "partial" } },
          ],
        }),
      );
    },
  };
  await assert.rejects(
    runStudioAI(config, "prompt", ports, new AbortController().signal),
    /output limit/,
  );
  assert.equal(calls, 1);
});

test("archived conversations resume without losing the current conversation or crossing projects", async () => {
  const f = fixture(async () =>
    JSON.stringify({ reply: "Recorded", changes: [] }),
  );
  await f.service.ask(config, "First conversation", []);
  await f.service.newConversation();
  const archives = await f.service.conversations();
  assert.equal(archives.length, 1);
  assert.equal(archives[0].title, "First conversation");
  assert.equal(archives[0].turns, 1);
  assert.ok(archives[0].updatedAt >= archives[0].createdAt);
  await f.service.ask(config, "Second conversation", []);
  const restored = await f.service.resumeConversation(archives[0].id);
  assert.equal(restored.turns[0].question, "First conversation");
  assert.ok(
    (await f.service.conversations()).some(
      (entry) => entry.title === "Second conversation",
    ),
  );
  await assert.rejects(f.service.resumeConversation("../other"), /identifier/);
  await assert.rejects(f.service.resumeConversation("missing"), /not found/);
  assert.equal(
    (await f.service.history()).turns[0].question,
    "First conversation",
  );
});

test("unconfirmed AI cleanup blocks a replacement runner for the same project", async () => {
  let prepared = 0;
  let allowStop = false;
  const stopped: string[] = [];
  const disk = new Map<string, string>();
  const ports: StudioRunnerPorts = {
    scope: "/owned/cleanup-project/ai",
    prepare: async () => ({
      directory: `/owned/run-${++prepared}`,
      executable: "codex",
    }),
    read: async (path) => disk.get(path),
    write: async (path, text) => {
      disk.set(path, text);
    },
    launch: async () => {
      throw new Error("launch receipt lost");
    },
    stop: async (job) => {
      stopped.push(job.directory);
      if (!allowStop) throw new Error("process still running");
    },
    delay: async () => {},
    fetch: globalThis.fetch,
  };
  const cli = { provider: "codex" as const, model: "fixture" };
  const run = (runnerPorts = ports) =>
    runStudioAI(cli, "prompt", runnerPorts, new AbortController().signal);
  await assert.rejects(run(), /process still running/);
  const recoveredPorts = {
    ...ports,
    launch: async (job: { directory: string }) => {
      disk.set(`${job.directory}/exit-code`, "0");
      disk.set(
        `${job.directory}/stdout.txt`,
        JSON.stringify({
          type: "item.completed",
          item: { type: "agent_message", text: "ok" },
        }),
      );
    },
  };
  await assert.rejects(run(recoveredPorts), /cleanup.*unconfirmed/i);
  assert.equal(prepared, 1);
  allowStop = true;
  assert.equal(await run(recoveredPorts), "ok");
  assert.deepEqual(stopped, ["/owned/run-1", "/owned/run-1", "/owned/run-1"]);
  assert.equal(prepared, 2);
});

test("reviewed DOCX drafts preserve original text and reject altered or incomplete editor bytes", async () => {
  let docID = "";
  const { service, repository } = fixture(async () =>
    JSON.stringify({
      reply: "Evidence is still needed.",
      changes: [
        {
          kind: "draft",
          documentID: docID,
          expectedRevision: 1,
          name: "",
          before: "",
          after: "# Paper\n\n## Results\n\n[Evidence needed: data]",
          reason: "Academic draft",
        },
      ],
    }),
  );
  const doc = await repository.create(
    "project",
    "draft.docx",
    encode("Original paragraph"),
    "You",
  );
  docID = doc.id;
  const history = await service.ask(config, "Draft a paper", [docID]);
  const changeID = history.turns[0].changes[0].id;
  await assert.rejects(service.decide(changeID, "apply"), /Open this DOCX/);
  await assert.rejects(
    service.decide(
      changeID,
      "apply",
      encode("Paper\nResults\n[Evidence needed: data]"),
    ),
    /differs/,
  );
  assert.equal((await repository.read("project", docID)).document.revision, 1);
  const edited = "# Paper\n\n## Results\n\n[Evidence needed: verified data]";
  const bytes = encode(
    "Original paragraph\nPaper\nResults\n[Evidence needed: verified data]",
  );
  await service.decide(changeID, "apply", bytes, edited);
  await service.decide(changeID, "apply", bytes, edited);
  const saved = await repository.read("project", docID);
  assert.equal(saved.document.revision, 2);
  assert.equal(saved.base64, bytes);
  assert.equal(
    (await service.history()).turns[0].changes[0].proposedAfter,
    "# Paper\n\n## Results\n\n[Evidence needed: data]",
  );
});

test("project quiescence cancels the current AI owner and waits for persisted cancellation", async () => {
  let entered!: () => void;
  const started = new Promise<void>((resolve) => (entered = resolve));
  const f = fixture(async (_config, _prompt, signal) => {
    entered();
    return new Promise<string>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("canceled")), {
        once: true,
      });
    });
  });
  const run = f.service.ask(config, "Draft an introduction", []);
  const rejected = assert.rejects(run, /canceled/);
  await started;
  await StudioAIService.quiesceScope(
    "/owned/projects/project-project/studio-conversation-v1.json",
  );
  await rejected;
  assert.equal((await f.service.history()).turns[0].status, "canceled");
});

test("scope cleanup retries a runner retained after its window has closed", async () => {
  const job = { directory: "/owned/deletion-ai/job", executable: "codex" };
  const ports: StudioRunnerPorts = {
    scope: "/owned/deletion-ai",
    prepare: async () => job,
    write: async () => {},
    read: async () => undefined,
    launch: async () => {
      throw new Error("launch acknowledgment failed");
    },
    stop: async () => {
      throw new Error("stop unconfirmed");
    },
    delay: async () => {},
    fetch,
  };
  await assert.rejects(
    runStudioAI(
      { provider: "codex", model: "fixture" },
      "prompt",
      ports,
      new AbortController().signal,
    ),
    /unconfirmed/,
  );
  await assert.rejects(
    cleanupStudioRunnerScope(ports.scope, ports.stop),
    /unconfirmed/,
  );
  const stopped: string[] = [];
  await cleanupStudioRunnerScope(ports.scope, async (owned) => {
    stopped.push(owned.directory);
  });
  assert.deepEqual(stopped, [job.directory]);
  await cleanupStudioRunnerScope(ports.scope, async () =>
    assert.fail("Confirmed job ownership must be released."),
  );
});
