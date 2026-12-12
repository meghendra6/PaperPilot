// Antigravity CLI exposes the effort as part of the selectable ID.
// Keep the IDs intact, including new account-specific entries from agy models.
export const AGY_DEFAULT_MODEL = "gemini-4-neon-high";

const catalog = new Map<string, string>();
function addFamily(prefix: string, name: string, efforts: string[]) {
  for (const effort of efforts)
    catalog.set(`${prefix}-${effort.toLowerCase()}`, `${name} (${effort})`);
}
addFamily("gemini-4-neon", "Gemini 4 Neon", ["High", "XHigh", "Medium", "Low"]);
addFamily("gemini-4-carbon", "Gemini 4 Carbon", ["Medium", "High", "Low"]);
addFamily("gemini-4-hydrogen", "Gemini 4 Hydrogen", [
  "High",
  "XHigh",
  "Medium",
  "Low",
]);
catalog.set("gemini-pro-orchestrator-neon", "Orchestrator (Neon)");
catalog.set("gemini-pro-orchestrator", "Orchestrator (Carbon)");
catalog.set("gemini-pro-orchestrator-argon", "Orchestrator (Argon)");
addFamily("claude-opus-5-5", "Claude Opus 5.5", ["Low", "Medium", "High"]);
addFamily("claude-sonnet-5-5", "Claude Sonnet 5.5", ["Low", "Medium", "High"]);

export function getAgyBuiltInModels() {
  return [...catalog.keys()];
}

export function getAgyModelLabel(model: string) {
  return catalog.get(model) ?? model;
}

function validID(value: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(value);
}

export function normalizeAgyModel(model: string) {
  const id = model.trim();
  return validID(id) ? id : AGY_DEFAULT_MODEL;
}

function configuredIDs(value: string) {
  return [
    ...new Set(
      value
        .split(",")
        .map((id) => id.trim())
        .filter(validID),
    ),
  ];
}

export function getAllowedAgyModels(value: string) {
  const configured = configuredIDs(value);
  return configured.length ? configured : getAgyBuiltInModels();
}

export function resolveAgyModel(model: string, allowedValue: string) {
  const id = normalizeAgyModel(model);
  const configured = configuredIDs(allowedValue);
  return !configured.length || configured.includes(id) ? id : configured[0];
}
