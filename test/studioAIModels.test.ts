import * as assert from "node:assert/strict";
import { test } from "node:test";
import { studioModelDefaults } from "../src/modules/studio/aiModels";
import { providerLabel } from "../src/modules/studio/aiContracts";
import {
  AGY_DEFAULT_MODEL,
  getAgyBuiltInModels,
} from "../src/modules/agy/modelOptions";

test("assistant defaults follow the engine mode and list the reader's models", () => {
  const defaults = studioModelDefaults({
    engineMode: "claude_code",
    codexModel: "gpt-6.2-sol",
    claudeModel: "opus",
    codexAllowed: "gpt-6.2-sol, gpt-6.1-terra, gpt-6-luna, retired-model",
    claudeAllowed: "opus, claude-sonnet-5.5",
  });
  assert.equal(defaults.provider, "claude");
  assert.equal(defaults.codex, "gpt-6.2-sol");
  assert.equal(defaults.claude, "opus");
  assert.deepEqual(
    defaults.models?.codex.map((choice) => choice.value),
    ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
  );
  const claude = defaults.models?.claude ?? [];
  assert.deepEqual(
    claude.slice(0, 2).map((choice) => choice.value),
    ["opus", "claude-sonnet-5-5"],
  );
  assert.equal(claude[0].label, "Opus (latest)");
  assert.ok(claude.some((choice) => choice.value === "haiku"));
});

test("assistant defaults keep an unlisted default model selectable", () => {
  const defaults = studioModelDefaults({
    codexModel: "gpt-6-astra",
    claudeModel: "claude-experimental",
    codexAllowed: "gpt-6-luna",
    claudeAllowed: "",
  });
  assert.equal(defaults.provider, "codex");
  assert.equal(defaults.agy, AGY_DEFAULT_MODEL);
  assert.deepEqual(
    defaults.models?.agy.map((choice) => choice.value),
    getAgyBuiltInModels(),
  );
  assert.equal(defaults.models?.codex[0].value, "gpt-6-astra");
  assert.equal(defaults.models?.claude[0].value, "claude-experimental");
  assert.equal(providerLabel("claude"), "Claude Code");
  assert.equal(providerLabel("unknown"), "unknown");
});

test("Antigravity uses its own effort-specific IDs, labels and configured model list", () => {
  const settings = {
    engineMode: "agy_cli",
    codexModel: "gpt-6.2-sol",
    claudeModel: "sonnet",
    agyModel: "gemini-4-neon-xhigh",
    codexAllowed: "gpt-6.2-sol, gpt-99-next",
    claudeAllowed: "",
    agyAllowed: "gemini-4-neon-xhigh, claude-sonnet-5-5-high, account-model",
  };
  const defaults = studioModelDefaults(settings);
  assert.equal(defaults.provider, "agy");
  assert.equal(defaults.agy, "gemini-4-neon-xhigh");
  assert.equal(providerLabel("agy"), "Antigravity CLI");
  assert.deepEqual(defaults.models?.agy, [
    { value: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
    { value: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
    { value: "account-model", label: "account-model" },
  ]);
  assert.ok(
    defaults.models?.codex.some((choice) => choice.value === "gpt-99-next"),
  );
  assert.equal(
    studioModelDefaults({ ...settings, agyModel: undefined }).agy,
    "gemini-4-neon-xhigh",
  );
});
