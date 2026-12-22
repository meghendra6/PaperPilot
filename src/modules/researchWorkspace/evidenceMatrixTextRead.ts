import { RESEARCH_WORKSPACE_CONTEXT_CHARACTERS } from "./contextPlanner";

/** A blank cell of a paper whose text was supplied only in part. */
export const NOT_FOUND_IN_READ_TEXT = "not_found_in_read_text";

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

/**
 * Reads from a saved matrix which share of each paper's text its row was
 * built from. A paper without a record is missing from `shares`.
 */
export function evidenceMatrixTextRead(payload: UnknownRecord) {
  const plan = record(payload.contextPlan);
  const projections = (Array.isArray(plan?.projections) ? plan.projections : [])
    .map(record)
    .filter((entry): entry is UnknownRecord => Boolean(entry));
  const shares = new Map<string, number>();
  const overcounted = new Set<string>();
  for (const projection of projections) {
    const available = Number(projection.availableCharacters);
    const omitted = Number(projection.omittedCharacters);
    if (typeof projection.sourceID !== "string") continue;
    if (!(available > 0) || !Number.isFinite(omitted)) continue;
    // Older plans counted paragraph breaks as read text, so a small omission
    // shows only in the list of omitted passages.
    const complete =
      omitted <= 0 &&
      !(
        Array.isArray(projection.omittedChunkIDs) &&
        projection.omittedChunkIDs.length
      );
    // Up to 1.0.3 tables and lists of structured text were dropped before the
    // plan counted the text. Only those plans store the text itself.
    if (
      typeof projection.includedText === "string" &&
      !(
        Array.isArray(projection.includedChunkIDs) &&
        projection.includedChunkIDs.every((id) => /:text-\d+$/.test(String(id)))
      )
    ) {
      if (complete) continue;
      overcounted.add(projection.sourceID);
    }
    shares.set(
      projection.sourceID,
      complete ? 1 : Math.min(0.99, Math.max(0, 1 - omitted / available)),
    );
  }
  return {
    shares,
    /** Partly read papers whose share is less than `shares` says. */
    overcounted,
    /** Up to 1.0.3 all rows of a matrix shared the limit of one run. */
    sharedLimit:
      projections.length > 1 &&
      Number(plan?.requestedBudget) <= RESEARCH_WORKSPACE_CONTEXT_CHARACTERS,
  };
}

/** Only a paper that was read in full can show that a value is not reported. */
export function evidenceMatrixCellStatus(status: string, share?: number) {
  if (status !== "not_reported" || share === 1) return status;
  return share === undefined ? "not_found" : NOT_FOUND_IN_READ_TEXT;
}

/** Copies a saved matrix for a model run, with the statuses shown to users. */
export function evidenceMatrixForModel(payload: unknown): unknown {
  const { shares } = evidenceMatrixTextRead(record(payload) ?? {});
  return JSON.parse(JSON.stringify(payload), (_key, value) =>
    value?.status === "not_reported" && typeof value.paperKey === "string"
      ? {
          ...value,
          status: evidenceMatrixCellStatus(
            value.status,
            shares.get(value.paperKey),
          ),
        }
      : value,
  );
}
