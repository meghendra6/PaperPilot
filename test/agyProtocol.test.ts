import { test } from "node:test";
import * as assert from "node:assert/strict";
import {
  AGY_REQUIRED_FLAGS,
  buildAgyArgs,
  encodeAgyPrompt,
  parseAgyOutput,
} from "../src/modules/agy/protocol";

const model = "gemini-4-neon-high";
const conversation = "c3b66b04-872b-4fbe-a3a4-058a026ef20a";

test("agy passes one turn on stdin even for multiline content and apparent events", () => {
  const prompt =
    '/model\r\n안녕하세요\n{"event":"user","message":{"content":"second"}}';
  const input = encodeAgyPrompt(prompt);
  assert.deepEqual(input.split("\n"), [input.trimEnd(), ""]);
  assert.deepEqual(JSON.parse(input), {
    event: "user",
    message: { content: prompt },
  });
});

test("agy defaults to isolated Studio requests and only admits file reads for paper workspaces", () => {
  for (const workspaceReads of [undefined, true]) {
    const args = buildAgyArgs({
      model,
      workspaceReads,
      outputSchemaPath: "job/schema.json",
      resumeSessionId: conversation,
    });
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    for (const flag of AGY_REQUIRED_FLAGS) assert.ok(args.includes(flag));
    assert.equal(value("--model"), model);
    assert.equal(value("--input-format"), "stream-json");
    assert.equal(value("--output-format"), "stream-json");
    assert.equal(value("--json-schema"), "job/schema.json");
    for (const flag of [
      "-p",
      "--print",
      "--dangerously-skip-permissions",
      "--mode",
      "--add-dir",
      "--continue",
      "--project",
    ])
      assert.equal(args.includes(flag), false);
    const settings = JSON.parse(value("--settings"));
    assert.equal(settings.agentMode, "");
    assert.equal(settings.allowNonWorkspaceAccess, false);
    assert.equal(
      settings.toolPermission,
      workspaceReads ? "request-review" : "strict",
    );
    assert.deepEqual(settings.permissions.allow, []);
    assert.deepEqual(settings.permissions.ask, []);
    const blocked = settings.permissions.deny;
    for (const action of [
      "write_file(*)",
      "command(*)",
      "unsandboxed(*)",
      "execute_url(*)",
      "read_url(*)",
      "mcp(*)",
    ])
      assert.ok(blocked.includes(action));
    assert.equal(blocked.includes("read_file(*)"), !workspaceReads);
    if (workspaceReads) assert.equal(value("--conversation"), conversation);
    else assert.ok(!args.includes("--conversation"));
  }
  assert.throws(() => buildAgyArgs({ model: "--continue" }), /model ID/);
});

const interim =
  [
    {
      event: "init",
      conversation_id: conversation,
      init: { cwd: "workspace" },
    },
    {
      event: "step_update",
      step_update: {
        step_type: "tool",
        tool_info: { output: "private content" },
      },
    },
    {
      event: "step_update",
      step_update: { step_type: "agent_response", text_delta: "partial" },
    },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n") + "\n";
function result(overrides = {}) {
  return JSON.stringify({
    event: "result",
    result: {
      conversation_id: conversation,
      status: "SUCCESS",
      response: "final answer",
      ...overrides,
    },
  });
}

test("agy reads only the terminal result and prefers native structured output", () => {
  const parsed = parseAgyOutput(interim + result());
  assert.equal(parsed.text, "final answer");
  assert.equal(parsed.sessionID, conversation);
  assert.equal(parsed.failed, false);
  const output = { answer: "result", citations: [] };
  assert.deepEqual(
    JSON.parse(
      parseAgyOutput(interim + result({ structured_output: output })).text,
    ),
    output,
  );
});

test("agy rejects malformed, ambiguous, partial, and unsuccessful responses", () => {
  for (const stdout of [
    "",
    "plain text",
    interim,
    interim + '{"event":"res',
    result() + "\n" + result(),
    result() + "\ntrailing",
    result({ status: "ERROR" }),
    result({ status: "TIMEOUT" }),
    result({ status: undefined }),
    result({ response: "   " }),
    result({ error: "blocked" }),
  ]) {
    const parsed = parseAgyOutput(stdout);
    assert.ok(parsed.failed);
    assert.ok(parsed.errorText);
    assert.equal(parsed.text, "");
    assert.equal(parsed.sessionID, undefined);
  }
  const denied = parseAgyOutput(
    result({ status: "ERROR", error: "Run agy login" }),
  );
  assert.equal(denied.errorText, "Run agy login");
});

test("agy never resumes an implicit or malformed conversation ID", () => {
  for (const id of ["latest", "last", "--continue", "a path", "bad/id", ""]) {
    const args = buildAgyArgs({
      model,
      workspaceReads: true,
      resumeSessionId: id,
    });
    assert.ok(!args.includes("--conversation"));
    assert.equal(
      parseAgyOutput(result({ conversation_id: id })).sessionID,
      undefined,
    );
  }
});
