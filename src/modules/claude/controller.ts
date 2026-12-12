import { handlePrintQuestion, type PrintQuestion } from "../ai/printController";
import { clearClaudePollerForItem, clearClaudePollerIfOwned } from "./poller";
import {
  clearClaudeRunStateForItem,
  isClaudeRunActiveForItem,
  setClaudeRunStateForItem,
} from "./runState";
import { startClaudeRunForQuestion, readClaudeRunProgress } from "./runner";
import { stopClaudeRunSilently } from "./stopRun";

export { stopClaudeRunSilently };

export function handleClaudeQuestion(params: PrintQuestion) {
  return handlePrintQuestion(params, {
    mode: "claude_code",
    start: startClaudeRunForQuestion,
    read: readClaudeRunProgress,
    stop: stopClaudeRunSilently,
    isActive: isClaudeRunActiveForItem,
    setState: setClaudeRunStateForItem,
    clearState: clearClaudeRunStateForItem,
    clearPoller: clearClaudePollerForItem,
    clearOwnedPoller: clearClaudePollerIfOwned,
    pollers: () => addon.data.claudeRunPollers,
  });
}
