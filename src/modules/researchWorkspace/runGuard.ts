/**
 * Explicit choice before an action cancels a running Research Workspace
 * analysis or drops typed text. Spec §12.3 forbids silent cancellation and
 * silent orphaning. One question covers both losses.
 */

export interface RunGuardPromptService {
  confirmEx?: (
    parent: unknown,
    title: string,
    text: string,
    flags: number,
    button0: string | null,
    button1: string | null,
    button2: string | null,
    checkLabel: string | null,
    checkState: { value: boolean },
  ) => number;
  BUTTON_POS_0?: number;
  BUTTON_POS_1?: number;
  BUTTON_TITLE_IS_STRING?: number;
  BUTTON_POS_1_DEFAULT?: number;
}

export interface LossRequest {
  /** What the reader asked for, e.g. "Opening all projects". */
  action: string;
  /** Set when the window itself, or all of Zotero, is closing. */
  closing?: "window" | "zotero";
  /** True when an analysis would be cancelled. */
  running?: boolean;
  /** What the unsaved text is, e.g. "the research question". */
  unsavedText?: readonly string[];
}

export interface LossCopy {
  title: string;
  message: string;
  continueLabel: string;
  keepLabel: string;
}

/** "A", "A and B", or "A, B, and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length < 3) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

const SAVED_RESULTS_STAY =
  "Results that were already saved stay in the project.";

export function describeLoss(request: LossRequest): LossCopy {
  const { action, closing, running, unsavedText = [] } = request;
  const next =
    closing === "window" ? "close" : closing === "zotero" ? "quit" : "continue";
  const stay =
    closing === "window"
      ? "Keep window open"
      : closing === "zotero"
        ? "Keep Zotero open"
        : undefined;
  const text = `discards text that you did not save: ${joinNames(unsavedText)}.`;
  const run = `cancels the analysis that is running${closing ? "" : " in this window"}`;
  if (!unsavedText.length)
    return {
      title: "Cancel the running analysis?",
      message: `${action} ${run}. ${SAVED_RESULTS_STAY}`,
      continueLabel: `Cancel run and ${next}`,
      keepLabel: stay ?? "Keep running",
    };
  return {
    title: running
      ? "Cancel the running analysis and discard unsaved text?"
      : "Discard unsaved text?",
    message: running
      ? `${action} ${run} and ${text} ${SAVED_RESULTS_STAY}`
      : `${action} ${text}`,
    continueLabel: running
      ? `Cancel run, discard, and ${next}`
      : `Discard and ${next}`,
    keepLabel: stay ?? (running ? "Stay here" : "Keep my text"),
  };
}

function defaultPromptService(): RunGuardPromptService | undefined {
  return (globalThis as { Services?: { prompt?: RunGuardPromptService } })
    .Services?.prompt;
}

/**
 * Returns true only when the reader explicitly accepted the loss. Dismissing
 * the dialog keeps everything, because confirmEx reports a window close as
 * the second button.
 */
export function confirmLoss(
  request: LossRequest,
  options: {
    win?: { confirm?: (message: string) => boolean } | null;
    prompt?: RunGuardPromptService;
  } = {},
): boolean {
  const copy = describeLoss(request);
  const prompt = options.prompt ?? defaultPromptService();
  if (typeof prompt?.confirmEx === "function") {
    try {
      const titleIsString = prompt.BUTTON_TITLE_IS_STRING ?? 127;
      const flags =
        (prompt.BUTTON_POS_0 ?? 1) * titleIsString +
        (prompt.BUTTON_POS_1 ?? 256) * titleIsString +
        (prompt.BUTTON_POS_1_DEFAULT ?? 0x01000000);
      const choice = prompt.confirmEx(
        options.win ?? null,
        copy.title,
        copy.message,
        flags,
        copy.continueLabel,
        copy.keepLabel,
        null,
        null,
        { value: false },
      );
      return choice === 0;
    } catch {
      // Fall through to the window confirm below.
    }
  }
  if (typeof options.win?.confirm === "function") {
    return options.win.confirm(
      `${copy.title}\n\n${copy.message}\n\nOK: ${copy.continueLabel}\nCancel: ${copy.keepLabel}`,
    );
  }
  return false;
}
