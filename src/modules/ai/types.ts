export const ENGINE_MODES = ["codex_cli", "claude_code", "agy_cli"] as const;
export type EngineMode = (typeof ENGINE_MODES)[number];

export const ENGINE_PREFIX = {
  codex_cli: "codex",
  claude_code: "claude",
  agy_cli: "agy",
} as const satisfies Record<EngineMode, string>;

export type ProviderStatus =
  | "ready"
  | "idle"
  | "placeholder"
  | "checking"
  | "login_required"
  | "unsupported";

export interface ProviderDescriptor {
  mode: EngineMode;
  label: string;
  status: ProviderStatus;
  placeholderResponse: string;
  discoveryCapabilities: import("../discovery/types").DiscoveryCapabilities;
}
