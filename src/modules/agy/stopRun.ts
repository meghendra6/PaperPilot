import {
  finishReaderRunsForMode,
  getActiveReaderRunMode,
} from "../ai/runPresentation";
import { stopDetachedRunProcess } from "../ai/runCompletion";
import { clearAgyPollerForItem } from "./poller";
import { clearAgyRunStateForItem } from "./runState";

declare const addon: any;

export async function stopAgyRunSilently(params: {
  itemID: number;
  clearRunState?: boolean;
  finishPresentation?: boolean;
}) {
  const runState = addon.data.agyRunStates?.get(params.itemID);
  const shouldStopProcess = Boolean(
    addon.data.agyRunPollers?.has(params.itemID) ||
      (runState && getActiveReaderRunMode(params.itemID) === "agy_cli"),
  );
  const pid = shouldStopProcess ? runState?.processId : undefined;
  await stopDetachedRunProcess(pid, { requireProcessId: shouldStopProcess });
  clearAgyPollerForItem(params.itemID);
  if (params.finishPresentation !== false) {
    finishReaderRunsForMode(params.itemID, "agy_cli");
  }
  if (runState && params.clearRunState !== false) {
    clearAgyRunStateForItem(params.itemID);
  }
  return runState;
}
