import {
  getAllowedCodexModelCatalog,
  getClaudeBuiltInModels,
  getClaudeModelLabel,
  mergeModelOptions,
  normalizeClaudeModelList,
  parseAllowedModels,
} from "../codex/modelOptions";
import {
  getAgyModelLabel,
  getAllowedAgyModels,
  resolveAgyModel,
} from "../agy/modelOptions";
import { ENGINE_MODES, ENGINE_PREFIX } from "../ai/types";
import type { StudioAIDefaults, StudioModelChoice } from "./aiContracts";

export interface StudioModelSettings {
  /** The reader's engine mode or the project's default engine mode. */
  engineMode?: string;
  codexModel: string;
  claudeModel: string;
  agyModel?: string;
  codexAllowed: string;
  claudeAllowed: string;
  agyAllowed?: string;
}

/** Match the reader's model lists and keep each configured default selectable. */
export function studioModelDefaults(
  settings: StudioModelSettings,
): StudioAIDefaults {
  const codex: StudioModelChoice[] = getAllowedCodexModelCatalog(
    settings.codexAllowed,
  ).map((model) => ({ value: model.slug, label: model.displayName }));
  const claude: StudioModelChoice[] = mergeModelOptions(
    normalizeClaudeModelList(parseAllowedModels(settings.claudeAllowed)),
    getClaudeBuiltInModels(),
  ).map((model) => ({ value: model, label: getClaudeModelLabel(model) }));
  const agyModel = resolveAgyModel(
    settings.agyModel ?? "",
    settings.agyAllowed ?? "",
  );
  const agy = getAllowedAgyModels(settings.agyAllowed ?? "").map((model) => ({
    value: model,
    label: getAgyModelLabel(model),
  }));
  const include = (list: StudioModelChoice[], value: string) =>
    value && !list.some((choice) => choice.value === value)
      ? [{ value, label: value }, ...list]
      : list;
  const mode =
    ENGINE_MODES.find((id) => id === settings.engineMode) ?? "codex_cli";
  return {
    provider: ENGINE_PREFIX[mode],
    codex: settings.codexModel,
    claude: settings.claudeModel,
    agy: agyModel,
    models: {
      codex: include(codex, settings.codexModel),
      claude: include(claude, settings.claudeModel),
      agy: include(agy, agyModel),
    },
  };
}
