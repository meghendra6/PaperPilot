import { confirmLoss } from "../researchWorkspace/runGuard";

/**
 * Asks before quitting Zotero drops unsaved text in a plugin window. Quitting
 * sends no "close" event to a window. Zotero announces the quit first, and an
 * observer can stop it there. One question covers all windows.
 */
export interface GuardedWindow {
  win: Window;
  /** What would be lost now. It is asked for only when text is unsaved. */
  loss(): { unsavedText: readonly string[]; running?: boolean };
}

const TOPIC = "quit-application-requested";
const windows = new Set<GuardedWindow>();
let asking = false;
/** Windows announces a logout to each window, so one answer serves them. */
const ANSWER_LASTS_MS = 3000;
let accepted: { text: string; at: number } | undefined;

/** The flag that stops the quit when an observer sets it. */
function cancelFlag(subject: unknown): { data: boolean } | undefined {
  try {
    (subject as any).QueryInterface(Components.interfaces.nsISupportsPRBool);
    return subject as { data: boolean };
  } catch {
    return undefined;
  }
}

function mayQuit(): boolean {
  const open = [...windows]
    .filter((entry) => !entry.win.closed)
    .map((entry) => ({ win: entry.win, ...entry.loss() }));
  const unsavedText = open.flatMap((entry) => entry.unsavedText);
  const first = open.find((entry) => entry.unsavedText.length);
  if (!first) return true;
  const text = JSON.stringify(unsavedText);
  if (accepted?.text === text && Date.now() - accepted.at < ANSWER_LASTS_MS)
    return true;
  // The question belongs to a window that may be minimized or covered.
  first.win.focus();
  const agreed = confirmLoss(
    {
      action: "Quitting Zotero",
      closing: "zotero",
      running: open.some((entry) => entry.running),
      unsavedText,
    },
    { win: first.win },
  );
  accepted = agreed ? { text, at: Date.now() } : undefined;
  return agreed;
}

const observer = {
  // The answer must be set before this returns, so nothing here is async.
  observe(subject: unknown) {
    const cancel = cancelFlag(subject);
    if (!cancel || cancel.data) return;
    if (asking) {
      cancel.data = true;
      return;
    }
    asking = true;
    try {
      if (!mayQuit()) cancel.data = true;
    } catch (error) {
      // A broken question must not keep Zotero from quitting.
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
    } finally {
      asking = false;
    }
  },
};

/** Guards an open window. Call the result when the window is gone. */
export function guardQuit(entry: GuardedWindow): () => void {
  if (!windows.size) Services.obs.addObserver(observer, TOPIC);
  windows.add(entry);
  return () => {
    if (windows.delete(entry) && !windows.size)
      Services.obs.removeObserver(observer, TOPIC);
  };
}

/** Plugin shutdown closes the windows itself, so nothing is asked then. */
export function stopQuitGuard() {
  accepted = undefined;
  if (!windows.size) return;
  windows.clear();
  Services.obs.removeObserver(observer, TOPIC);
}
