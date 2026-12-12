import { handlePrintQuestion, type PrintQuestion } from "../ai/printController";
import { clearAgyPollerForItem, clearAgyPollerIfOwned } from "./poller";
import {
  clearAgyRunStateForItem,
  isAgyRunActiveForItem,
  setAgyRunStateForItem,
} from "./runState";
import { startAgyRunForQuestion, readAgyRunProgress } from "./runner";
import { stopAgyRunSilently } from "./stopRun";

export { stopAgyRunSilently };

export function handleAgyQuestion(params: PrintQuestion) {
  return handlePrintQuestion(params, {
    mode: "agy_cli",
    start: startAgyRunForQuestion,
    read: readAgyRunProgress,
    stop: stopAgyRunSilently,
    isActive: isAgyRunActiveForItem,
    setState: setAgyRunStateForItem,
    clearState: clearAgyRunStateForItem,
    clearPoller: clearAgyPollerForItem,
    clearOwnedPoller: clearAgyPollerIfOwned,
    pollers: () => addon.data.agyRunPollers,
  });
}
