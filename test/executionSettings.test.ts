import { test } from "node:test";
import * as assert from "node:assert/strict";
import {
  captureExecutionSettings,
  executionSettingsForMode,
} from "../src/modules/ai/executionSettings";
import {
  getAllowedCodexModelCatalog,
  getAllowedCodexModels,
  getCodexReasoningEffortsForModel,
  resolveCodexModel,
} from "../src/modules/codex/modelOptions";
import { rememberRecentModel } from "../src/modules/codex/modelHistory";
import {
  captureUnsavedSelection,
  renderEffortInput,
  renderModelHistory,
  restoreUnsavedSelection,
} from "../src/modules/ui/paneHeader";
import { summarizeCitationStances } from "../src/modules/researchWorkspace/core/citationStance/engine";

test("Codex upgrades only the prior default list and preserves pinned selections", () => {
  const previous =
    "gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-terra, gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna";
  const oldModels = previous.split(", ");
  assert.deepEqual(getAllowedCodexModels(previous), [
    "gpt-6.3-astra",
    ...oldModels,
  ]);
  assert.equal(resolveCodexModel("", previous), "gpt-6.3-astra");
  for (const pinned of oldModels) {
    assert.equal(resolveCodexModel(pinned, previous), pinned);
  }
  for (const custom of [oldModels.slice(1), oldModels.slice().reverse()]) {
    const value = custom.join(",");
    assert.deepEqual(getAllowedCodexModels(value), custom);
    assert.equal(resolveCodexModel("gpt-6.3-astra", value), custom[0]);
  }
});

test("future GPT ids need explicit selection in the allowed list", () => {
  const model = "gpt-99-example";
  const allowed = `${model},gpt-6-luna,${model},retired-model,gpt-99-bad id`;
  const catalog = getAllowedCodexModelCatalog(allowed);
  assert.deepEqual(
    catalog.map((entry) => entry.slug),
    [model, "gpt-6-luna"],
  );
  assert.equal(catalog[0].displayName, model);
  assert.deepEqual(catalog[0].reasoningEfforts, ["low", "medium", "high"]);
  assert.equal(resolveCodexModel(model, ""), "gpt-6.3-astra");
  assert.equal(resolveCodexModel(model, "gpt-6-luna"), "gpt-6-luna");
  const prefs: Record<string, string> = {
    codexAllowedModels: allowed,
    codexDefaultModel: model,
    codexReasoningEffort: "persistent",
  };
  const settings = captureExecutionSettings(
    "codex_cli",
    ((key: string) => prefs[key]) as any,
  );
  assert.equal(settings.model, model);
  assert.equal(settings.reasoningEffort, "medium");
});

test("Codex allowed models determine both effective selection and picker options", () => {
  assert.deepEqual(
    getAllowedCodexModels("gpt-5.6-luna,gpt-5.6-luna,obsolete"),
    ["gpt-5.6-luna"],
  );
  assert.equal(
    resolveCodexModel("gpt-6-astra", "gpt-5.6-luna"),
    "gpt-5.6-luna",
  );
  assert(getAllowedCodexModels("gpt-5.6").includes("gpt-6-astra"));
  const globals = globalThis as any;
  const previous = { Zotero: globals.Zotero, addon: globals.addon };
  let allowedModels = "gpt-5.6-luna";
  globals.addon = { data: {} };
  globals.Zotero = {
    Prefs: {
      get: (key: string) =>
        key.endsWith(".codexAllowedModels") ? allowedModels : undefined,
    },
  };
  const options: { value: string }[] = [];
  const input = {
    ownerDocument: { createElement: () => ({}) },
    replaceChildren: (...entries: { value: string }[]) => {
      options.splice(0, options.length, ...entries);
    },
    appendChild: (entry: { value: string }) => options.push(entry),
  };
  const container = { style: {}, replaceChildren() {} };
  try {
    renderModelHistory(container as any, input as any, "codex_cli");
    assert.deepEqual(
      options.map((entry) => entry.value),
      ["gpt-5.6-luna"],
    );
    const models = [
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-99-example",
    ];
    allowedModels = models.join(",");
    renderModelHistory(container as any, input as any, "codex_cli");
    assert.deepEqual(
      options.map((entry) => entry.value),
      models,
    );
    for (const model of models) {
      const prefs: Record<string, string> = {
        codexAllowedModels: allowedModels,
        codexDefaultModel: model,
        codexReasoningEffort: "ultra",
      };
      const settings = captureExecutionSettings(
        "codex_cli",
        ((key: string) => prefs[key]) as any,
      );
      assert.equal(settings.model, model);
      assert.equal(
        settings.reasoningEffort,
        ["gpt-6-luna", "gpt-99-example"].includes(model) ? "medium" : "ultra",
      );
    }
    rememberRecentModel("codex_cli", "gpt-6-astra");
    rememberRecentModel("claude_code", "sonnet");
    renderModelHistory(container as any, input as any, "claude_code");
    assert(!options.some((entry) => entry.value.startsWith("gpt-")));
    assert(options.some((entry) => entry.value === "claude-opus-5-6"));
    assert(options.some((entry) => entry.value === "claude-opus-5-5"));
    assert(options.some((entry) => entry.value === "claude-fable-5-2"));
    renderModelHistory(container as any, input as any, "codex_cli");
    assert(!options.some((entry) => /^(sonnet|claude-)/.test(entry.value)));
  } finally {
    Object.assign(globals, previous);
  }
});

test("execution settings pin normalized model, effort, language, and provider", () => {
  const prefs: Record<string, string> = {
    codexAllowedModels: "gpt-5.6-luna",
    codexDefaultModel: "gpt-6-astra",
    codexReasoningEffort: "ultra",
    responseLanguage: "Korean",
  };
  const settings = captureExecutionSettings(
    "codex_cli",
    ((key: string) => prefs[key]) as any,
  );
  assert.equal(settings.model, "gpt-5.6-luna");
  assert.equal(settings.reasoningEffort, "medium");
  prefs.responseLanguage = "English";
  prefs.codexDefaultModel = "gpt-5.6-sol";
  assert.equal(settings.responseLanguage, "Korean");
  assert.equal(executionSettingsForMode("codex_cli", settings), settings);
  assert(Object.isFrozen(settings));
  assert.throws(
    () => executionSettingsForMode("claude_code", settings),
    /do not match/,
  );
});

test("Claude execution settings normalize the model and carry an explicit effort", () => {
  const prefs: Record<string, string> = {
    claudeDefaultModel: "Opus 5.5",
    claudeReasoningEffort: "high",
  };
  const read = ((key: string) => prefs[key]) as any;
  const settings = captureExecutionSettings("claude_code", read);
  assert.equal(settings.model, "claude-opus-5-5");
  assert.equal(settings.reasoningEffort, "high");

  for (const model of ["claude-fable-5-2", "claude-fable-5-1", "fable"]) {
    prefs.claudeDefaultModel = model;
    prefs.claudeReasoningEffort = "max";
    const pinned = captureExecutionSettings("claude_code", read);
    assert.equal(pinned.model, model);
    assert.equal(pinned.reasoningEffort, "max");
  }

  prefs.claudeDefaultModel = "";
  prefs.claudeReasoningEffort = "ultra";
  const defaults = captureExecutionSettings("claude_code", read);
  assert.equal(defaults.model, "sonnet");
  assert.equal("reasoningEffort" in defaults, false);
});

test("missing citation confidence cannot turn the summary into NaN", () => {
  const summary = summarizeCitationStances([
    { stance: "supporting" },
    { stance: "contrasting", confidence: 0.8 },
  ]);
  assert.equal(summary.weightedBalance, -0.4);
});

test("a re-render keeps the reader's unsaved model choice", () => {
  const globals = globalThis as any;
  const previous = { Zotero: globals.Zotero, addon: globals.addon };
  globals.addon = { data: {} };
  globals.Zotero = {
    Prefs: {
      get: (key: string) =>
        key.endsWith(".claudeDefaultModel") ? "sonnet" : undefined,
    },
  };
  const select = {
    value: "",
    options: [] as { value: string; selected?: boolean }[],
    ownerDocument: { createElement: () => ({}) },
    replaceChildren(...entries: { value: string; selected?: boolean }[]) {
      select.options = entries;
      select.value = entries.find((entry) => entry.selected)?.value ?? "";
    },
    appendChild(entry: { value: string }) {
      select.options.push(entry);
    },
  };
  const container = { style: {}, replaceChildren() {} };
  try {
    renderModelHistory(container as any, select as any, "claude_code");
    assert.equal(select.value, "sonnet");
    select.value = "opus";
    assert.equal(captureUnsavedSelection(select as any), "opus");
    renderModelHistory(container as any, select as any, "claude_code");
    assert.equal(select.value, "opus");

    select.value = "sonnet";
    assert.equal(captureUnsavedSelection(select as any), undefined);
    restoreUnsavedSelection(select as any, "not-an-option");
    assert.equal(select.value, "sonnet");
  } finally {
    Object.assign(globals, previous);
  }
});

function makeFakeSelect() {
  const select = {
    value: "",
    hidden: true,
    options: [] as { value: string; selected?: boolean }[],
    ownerDocument: { createElement: () => ({}) },
    setAttribute() {},
    replaceChildren(...entries: { value: string; selected?: boolean }[]) {
      select.options = entries;
      select.value = entries.find((entry) => entry.selected)?.value ?? "";
    },
    appendChild(entry: { value: string }) {
      select.options.push(entry);
    },
  };
  return select;
}

function withEnginePrefs(prefs: Record<string, string>, run: () => void) {
  const globals = globalThis as any;
  const previous = { Zotero: globals.Zotero, addon: globals.addon };
  globals.addon = { data: {} };
  globals.Zotero = {
    Prefs: {
      get: (key: string) => prefs[key.slice(key.lastIndexOf(".") + 1)],
    },
  };
  try {
    run();
  } finally {
    Object.assign(globals, previous);
  }
}

test("AGY uses the same model ID in the picker and run, with no independent effort", () => {
  const prefs = {
    agyAllowedModels: "",
    agyDefaultModel: "",
    codexReasoningEffort: "persistent",
  };
  withEnginePrefs(prefs, () => {
    const container = { style: {}, replaceChildren() {} } as any;
    const model = makeFakeSelect();
    const effort = makeFakeSelect();
    const render = () => {
      renderModelHistory(container, model as any, "agy_cli");
      renderEffortInput(effort as any, model as any, "agy_cli");
      const settings = captureExecutionSettings("agy_cli");
      assert.equal(settings.model, model.value);
      assert.equal(settings.reasoningEffort, undefined);
      assert.equal(effort.hidden, true);
      assert.deepEqual(effort.options, []);
    };
    renderModelHistory(container, model as any, "codex_cli");
    renderEffortInput(effort as any, model as any, "codex_cli");
    assert.equal(effort.value, "persistent");
    render();
    assert.equal(model.value, "gemini-4-neon-high");
    assert(
      model.options.some(
        (option) => option.value === "gemini-4-hydrogen-xhigh",
      ),
    );
    assert(
      model.options.some((option) => option.value === "gemini-4-carbon-medium"),
    );
    prefs.agyDefaultModel = "custom-org/new-model";
    render();
    assert.equal(model.value, prefs.agyDefaultModel);
    prefs.agyAllowedModels =
      "gemini-4-carbon-high, invalid id, --help, gemini-4-carbon-high, gemini-4-neon-low";
    render();
    assert.deepEqual(
      model.options.map((option) => option.value),
      ["gemini-4-carbon-high", "gemini-4-neon-low"],
    );
    assert.equal(model.value, "gemini-4-carbon-high");
    renderModelHistory(container, model as any, "codex_cli");
    renderEffortInput(effort as any, model as any, "codex_cli");
    assert.equal(effort.hidden, false);
    assert.equal(effort.value, "persistent");
  });
});

test("the Codex effort picker lists only the efforts of the picked model", () => {
  assert.deepEqual(getCodexReasoningEffortsForModel("gpt-6-luna"), [
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  assert.deepEqual(
    getCodexReasoningEffortsForModel("retired-model"),
    getCodexReasoningEffortsForModel("gpt-6.3-astra"),
  );

  withEnginePrefs({ codexReasoningEffort: "persistent" }, () => {
    const model = makeFakeSelect();
    const effort = makeFakeSelect();
    renderModelHistory(
      { style: {}, replaceChildren() {} } as any,
      model as any,
      "codex_cli",
    );
    renderEffortInput(effort as any, model as any, "codex_cli");
    assert.equal(model.value, "gpt-6.3-astra");
    assert.equal(effort.value, "persistent");
    model.value = "gpt-6-astra";
    renderEffortInput(effort as any, model as any, "codex_cli");
    assert.equal(effort.value, "medium");
    assert(!effort.options.some((entry) => entry.value === "persistent"));
  });

  const prefs = {
    codexDefaultModel: "gpt-6-sol",
    codexReasoningEffort: "ultra",
  };
  withEnginePrefs(prefs, () => {
    const container = { style: {}, replaceChildren() {} };
    const model = makeFakeSelect();
    const effort = makeFakeSelect();
    const render = () => {
      renderModelHistory(container as any, model as any, "codex_cli");
      renderEffortInput(effort as any, model as any, "codex_cli");
    };
    render();
    assert.equal(model.value, "gpt-6-sol");
    assert.equal(effort.hidden, false);
    assert.equal(effort.value, "ultra");
    assert.deepEqual(
      effort.options.map((entry) => entry.value),
      ["low", "medium", "high", "xhigh", "max", "ultra"],
    );

    // An unsaved Luna pick lists Luna's efforts after a re-render. Luna has no
    // ultra, so the picker falls back to Luna's default effort.
    model.value = "gpt-6-luna";
    render();
    assert.equal(model.value, "gpt-6-luna");
    assert.deepEqual(
      effort.options.map((entry) => entry.value),
      ["low", "medium", "high", "xhigh", "max"],
    );
    assert.equal(effort.value, "medium");
  });

  // Runs read an empty preference as medium; the picker shows the same.
  withEnginePrefs(
    { codexDefaultModel: "gpt-6-sol", codexReasoningEffort: "" },
    () => {
      const model = makeFakeSelect();
      const effort = makeFakeSelect();
      renderModelHistory(
        { style: {}, replaceChildren() {} } as any,
        model as any,
        "codex_cli",
      );
      renderEffortInput(effort as any, model as any, "codex_cli");
      assert.equal(effort.value, "medium");
    },
  );
});

test("an unsaved effort does not carry over to the other engine", () => {
  withEnginePrefs(
    {
      claudeReasoningEffort: "",
      codexDefaultModel: "gpt-6-astra",
      codexReasoningEffort: "low",
    },
    () => {
      const container = { style: {}, replaceChildren() {} };
      const model = makeFakeSelect();
      const effort = makeFakeSelect();
      renderModelHistory(container as any, model as any, "claude_code");
      renderEffortInput(effort as any, model as any, "claude_code");
      assert.equal(effort.value, "");
      assert.equal(effort.options[0].value, "");

      effort.value = "high";
      renderModelHistory(container as any, model as any, "codex_cli");
      renderEffortInput(effort as any, model as any, "codex_cli");
      assert.equal(model.value, "gpt-6-astra");
      assert.equal(effort.value, "low");
    },
  );
});
