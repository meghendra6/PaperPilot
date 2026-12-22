/**
 * Human-readable progress and terminal state for incremental project runs.
 * A run with failed units is partial, never a plain success.
 */

export interface ResearchWorkspaceRunOutcome {
  status: "complete" | "partial";
  total: number;
  completedUnitIDs: readonly string[];
  failedUnits: ReadonlyArray<{
    unitID: string;
    label: string;
    message?: string;
  }>;
  pendingUnitIDs: readonly string[];
}

export interface ResearchWorkspaceRunSummary {
  kind: "success" | "warning";
  message: string;
  /** True when running the same operation again can retry failed units. */
  resumable: boolean;
}

export function formatIncrementalProgress(params: {
  title: string;
  completed: number;
  total: number;
  label: string;
}): string {
  return `${params.title}: ${params.completed}/${params.total} · ${params.label}`;
}

export function buildRunOutcome(params: {
  checkpoint?: {
    completedUnits: readonly string[];
    failedUnits: ReadonlyArray<{ unitID: string; message?: string }>;
    pendingUnits: readonly string[];
  };
  total: number;
  labelFor: (unitID: string) => string | undefined;
}): ResearchWorkspaceRunOutcome {
  const checkpoint = params.checkpoint ?? {
    completedUnits: [],
    failedUnits: [],
    pendingUnits: [],
  };
  return {
    status:
      checkpoint.failedUnits.length || checkpoint.pendingUnits.length
        ? "partial"
        : "complete",
    total: params.total,
    completedUnitIDs: [...checkpoint.completedUnits],
    failedUnits: checkpoint.failedUnits.map((unit) => ({
      unitID: unit.unitID,
      label: params.labelFor(unit.unitID) ?? unit.unitID,
      message: unit.message,
    })),
    pendingUnitIDs: [...checkpoint.pendingUnits],
  };
}

function quoteList(labels: readonly string[], limit = 3) {
  const shown = labels.slice(0, limit).map((label) => `“${label}”`);
  const rest = labels.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} and ${rest} more` : shown.join(", ");
}

/** One short sentence. Older results can hold raw engine output here. */
function shortReason(message = "") {
  const line = message.trim().split(/\r?\n/)[0].trim();
  if (/^[[{]/.test(line)) return "The engine gave no readable reason.";
  if (line.length > 240) return `${line.slice(0, 239).trimEnd()}…`;
  return !line || /[.!?…]$/.test(line) ? line : `${line}.`;
}

/** One entry per distinct reason, because one cause often fails every paper. */
export function describeFailures(
  units: ReadonlyArray<{ label: string; message?: string }>,
) {
  const labels = new Map<string, string[]>();
  for (const unit of units) {
    const reason = shortReason(unit.message);
    labels.set(reason, [...(labels.get(reason) ?? []), unit.label]);
  }
  return [...labels].map(
    ([reason, papers]) =>
      `Failed: ${quoteList(papers)}.${reason ? ` Reason: ${reason}` : ""}`,
  );
}

const MAX_STATUS_REASONS = 3;

export function summarizeRunOutcome(
  title: string,
  outcome: ResearchWorkspaceRunOutcome,
): ResearchWorkspaceRunSummary {
  if (outcome.status === "complete") {
    return {
      kind: "success",
      message: `${title} saved to the project.`,
      resumable: false,
    };
  }
  const failed = outcome.failedUnits.length;
  const pending = outcome.pendingUnitIDs.length;
  const parts = [`${title} partial`];
  if (failed) parts.push(`${failed} of ${outcome.total} failed`);
  if (pending) parts.push(`${pending} not run`);
  const failures = describeFailures(outcome.failedUnits);
  const hidden = failures.length - MAX_STATUS_REASONS;
  return {
    kind: "warning",
    message: [
      `${parts.join(" · ")}.`,
      outcome.completedUnitIDs.length
        ? "Completed results were saved."
        : "No paper finished.",
      ...failures.slice(0, MAX_STATUS_REASONS),
      ...(hidden > 0
        ? [`Results lists ${hidden} more reason${hidden === 1 ? "" : "s"}.`]
        : []),
      "Resume retries only the papers that did not finish.",
    ].join(" "),
    resumable: true,
  };
}
