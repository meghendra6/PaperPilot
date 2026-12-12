import type { ReaderAiProvider } from "./provider";
import type { EngineMode } from "./types";
import { getDefaultMode, getModeForItem } from "./modeStore";
import { AgyCliProvider } from "./providers/agyCliProvider";
import { ClaudeCodeProvider } from "./providers/claudeCodeProvider";
import { CodexCliProvider } from "./providers/codexCliProvider";

const providers: Record<EngineMode, ReaderAiProvider> = {
  codex_cli: new CodexCliProvider(),
  claude_code: new ClaudeCodeProvider(),
  agy_cli: new AgyCliProvider(),
};

export function getProvider(mode: EngineMode) {
  return providers[mode];
}

export function getProviderDescriptorForItem(itemID?: number) {
  const mode =
    typeof itemID === "number" ? getModeForItem(itemID) : getDefaultMode();
  return getProvider(mode).getDescriptor();
}
