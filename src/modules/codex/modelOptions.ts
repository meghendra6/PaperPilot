export function parseAllowedModels(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function mergeModelOptions(recent: string[], allowed: string[]) {
  return [...new Set([...recent, ...allowed])];
}

interface CodexBuiltInModel {
  slug: string;
  displayName: string;
  reasoningEfforts: string[];
  defaultReasoningEffort: string;
}

// Codex CLI can offer different effort levels from the public API.
const CODEX_BUILT_IN_MODEL_CATALOG: CodexBuiltInModel[] = [
  {
    slug: "gpt-6.3-astra",
    displayName: "GPT-6.3-Astra",
    reasoningEfforts: [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
      "persistent",
    ],
    defaultReasoningEffort: "medium",
  },
  {
    slug: "gpt-6.2-sol",
    displayName: "GPT-6.2-Sol",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
  },
  {
    slug: "gpt-6.2-astra",
    displayName: "GPT-6.2-Astra",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
  },
  {
    slug: "gpt-6.1-terra",
    displayName: "GPT-6.1-Terra",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
  },
  {
    slug: "gpt-6.1-sol",
    displayName: "GPT-6.1-Sol",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
  },
  {
    slug: "gpt-6-astra",
    displayName: "GPT-6-Astra",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "medium",
  },
  {
    slug: "gpt-6-sol",
    displayName: "GPT-6-Sol",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "medium",
  },
  {
    slug: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "medium",
  },
  {
    slug: "gpt-5.6-sol",
    displayName: "GPT-5.6-Sol",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
  },
  {
    slug: "gpt-5.6-terra",
    displayName: "GPT-5.6-Terra",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "medium",
  },
  {
    slug: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "medium",
  },
];

export const CODEX_DEFAULT_MODEL = "gpt-6.3-astra";
const CODEX_DEFAULT_REASONING_EFFORT = "medium";
const PREVIOUS_CODEX_ALLOWED_MODELS =
  "gpt-6.2-sol,gpt-6.2-astra,gpt-6.1-terra,gpt-6.1-sol,gpt-6-astra,gpt-6-sol,gpt-6-luna,gpt-5.6-sol,gpt-5.6-terra,gpt-5.6-luna";

function findCodexBuiltInModel(slug: string) {
  return CODEX_BUILT_IN_MODEL_CATALOG.find((model) => model.slug === slug);
}

interface ClaudeBuiltInModel {
  slug: string;
  displayName: string;
}

// Claude Code resolves family aliases for the current account and provider.
// Pinned ids follow so users can stay on a specific version.
const CLAUDE_BUILT_IN_MODEL_CATALOG: ClaudeBuiltInModel[] = [
  { slug: "sonnet", displayName: "Sonnet (latest)" },
  { slug: "opus", displayName: "Opus (latest)" },
  { slug: "haiku", displayName: "Haiku (latest)" },
  { slug: "fable", displayName: "Fable (latest)" },
  { slug: "claude-opus-5-6", displayName: "Opus 5.6" },
  { slug: "claude-opus-5-5", displayName: "Opus 5.5" },
  { slug: "claude-sonnet-5-5", displayName: "Sonnet 5.5" },
  { slug: "claude-haiku-5-5", displayName: "Haiku 5.5" },
  { slug: "claude-fable-5-2", displayName: "Fable 5.2" },
  { slug: "claude-fable-5-1", displayName: "Fable 5.1" },
  { slug: "claude-opus-5", displayName: "Opus 5" },
  { slug: "claude-sonnet-5", displayName: "Sonnet 5" },
];
const CLAUDE_DEFAULT_MODEL = CLAUDE_BUILT_IN_MODEL_CATALOG[0].slug;
const CLAUDE_MODEL_ALIASES: Record<string, string> = {
  "claude-sonnet": "sonnet",
  "claude-opus": "opus",
  "claude-haiku": "haiku",
  "claude-fable": "fable",
};
const CLAUDE_FAMILIES = ["opus", "sonnet", "haiku", "fable"];
// Accepted by `claude --effort`. An empty value leaves the CLI default.
const CLAUDE_REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export function getClaudeBuiltInModels() {
  return CLAUDE_BUILT_IN_MODEL_CATALOG.map((model) => model.slug);
}

/**
 * Canonicalizes hand-typed Claude model names to the id the CLI expects:
 * "Opus 5.5" and "claude-opus-5.5" become "claude-opus-5-5", while a context
 * suffix such as "[1m]" is kept. Unrecognized ids pass through untouched.
 */
export function normalizeClaudeModel(model: string) {
  const trimmed = model.trim();
  if (!trimmed) return CLAUDE_DEFAULT_MODEL;

  const suffixMatch = trimmed.match(/\[([a-z0-9]+)\]$/i);
  const suffix = suffixMatch ? `[${suffixMatch[1].toLowerCase()}]` : "";
  const base = (suffixMatch ? trimmed.slice(0, suffixMatch.index) : trimmed)
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");

  if (CLAUDE_MODEL_ALIASES[base]) return CLAUDE_MODEL_ALIASES[base] + suffix;
  if (CLAUDE_FAMILIES.includes(base)) return base + suffix;

  const versioned = base.match(
    /^(?:claude-)?(opus|sonnet|haiku|fable)-?(\d+)(?:[.-](\d))?(-\d{8})?$/,
  );
  if (versioned) {
    const [, family, major, minor, date] = versioned;
    return `claude-${family}-${major}${minor ? `-${minor}` : ""}${date ?? ""}${suffix}`;
  }

  return trimmed;
}

export function normalizeClaudeModelList(models: string[]) {
  return mergeModelOptions(
    [],
    models.map((model) => normalizeClaudeModel(model)).filter(Boolean),
  );
}

export function getClaudeModelLabel(model: string) {
  const suffixMatch = model.match(/\[([a-z0-9]+)\]$/);
  const base = suffixMatch ? model.slice(0, suffixMatch.index) : model;
  const entry = CLAUDE_BUILT_IN_MODEL_CATALOG.find(
    (candidate) => candidate.slug === base,
  );
  if (!entry) return model;
  if (!suffixMatch) return entry.displayName;
  const context = `${suffixMatch[1].toUpperCase()} context`;
  return entry.displayName.endsWith(")")
    ? `${entry.displayName.slice(0, -1)}, ${context})`
    : `${entry.displayName} (${context})`;
}

export function getClaudeReasoningEfforts() {
  return [...CLAUDE_REASONING_EFFORTS];
}

export function normalizeClaudeReasoningEffort(reasoningEffort: string) {
  const normalized = reasoningEffort.trim().toLowerCase();
  return CLAUDE_REASONING_EFFORTS.includes(normalized) ? normalized : "";
}

export interface CachedCodexModel {
  slug: string;
  displayName: string;
  reasoningEfforts: string[];
  defaultReasoningEffort?: string;
}

export function getCodexBuiltInModels() {
  return CODEX_BUILT_IN_MODEL_CATALOG.map((model) => model.slug);
}

function codexModelOption(slug: string) {
  const model = findCodexBuiltInModel(slug);
  if (model) return { ...model, reasoningEfforts: [...model.reasoningEfforts] };

  // Avoid carrying specialized effort modes over to unlisted models.
  return {
    slug,
    displayName: slug,
    reasoningEfforts: ["low", "medium", "high"],
    defaultReasoningEffort: CODEX_DEFAULT_REASONING_EFFORT,
  };
}

export function getCodexBuiltInModelCatalog(): CachedCodexModel[] {
  return getCodexBuiltInModels().map(codexModelOption);
}

// A new versioned GPT family can be explicitly enabled before the catalog
// catches up. Selection still goes through the configured list below.
function isCodexModelId(slug: string) {
  return (
    Boolean(findCodexBuiltInModel(slug)) ||
    /^gpt-\d+(?:\.\d+)?-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(slug)
  );
}

export function normalizeCodexModel(model: string) {
  const normalized = model.trim();
  return isCodexModelId(normalized) ? normalized : CODEX_DEFAULT_MODEL;
}

export function normalizeCodexModelList(models: string[]) {
  return [
    ...new Set(models.map((model) => model.trim()).filter(isCodexModelId)),
  ];
}

export function getCodexReasoningEffortsForModel(model: string) {
  return codexModelOption(normalizeCodexModel(model)).reasoningEfforts;
}

export function normalizeCodexReasoningEffort(
  reasoningEffort: string,
  model?: string,
) {
  const option = codexModelOption(normalizeCodexModel(model ?? ""));
  const normalized = reasoningEffort.trim().toLowerCase();
  return option.reasoningEfforts.includes(normalized)
    ? normalized
    : option.defaultReasoningEffort;
}

/** Every effort any built-in Codex model accepts, in catalog order. */
export function getCodexReasoningEffortOptions() {
  return [
    ...new Set(
      CODEX_BUILT_IN_MODEL_CATALOG.flatMap((model) => model.reasoningEfforts),
    ),
  ];
}

// Migrate the previous full default in memory. Preserve custom subsets and
// ordering, since the first allowed entry is also the selection fallback.
export function getAllowedCodexModels(value: string) {
  const configured = parseAllowedModels(value);
  if (configured.join(",") === PREVIOUS_CODEX_ALLOWED_MODELS) {
    return getCodexBuiltInModels();
  }
  const allowed = normalizeCodexModelList(configured);
  return allowed.length ? allowed : getCodexBuiltInModels();
}

export function getAllowedCodexModelCatalog(value: string): CachedCodexModel[] {
  return getAllowedCodexModels(value).map(codexModelOption);
}

export function resolveCodexModel(model: string, allowedValue: string) {
  const allowed = getAllowedCodexModels(allowedValue);
  const normalized = normalizeCodexModel(model);
  return allowed.includes(normalized) ? normalized : allowed[0];
}
