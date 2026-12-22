import { ResearchWorkspaceRevisionConflictError } from "./persistence/contracts";

/** What the reader decided on was changed elsewhere; nothing was saved. */
export class ResearchWorkspaceEditConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchWorkspaceEditConflictError";
  }
}

const MAX_ATTEMPTS = 5;

/**
 * Saves a form that was drawn from `shown`. A revision covers a whole file, so
 * a starting run, a question from chat or another paper's record raises it
 * without touching this form. The save then continues on the current revision.
 * Only a change to `reviewed`, the data the reader decided on, is a conflict.
 */
export async function saveReviewedData<State, Result>(params: {
  shown: State;
  load: () => Promise<State>;
  reviewed: (state: State) => unknown;
  save: (state: State) => Promise<Result>;
  conflictMessage: string;
}): Promise<Result> {
  const reviewed = JSON.stringify(params.reviewed(params.shown));
  let current = params.shown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      return await params.save(current);
    } catch (error) {
      if (!(error instanceof ResearchWorkspaceRevisionConflictError))
        throw error;
      current = await params.load();
      if (JSON.stringify(params.reviewed(current)) !== reviewed)
        throw new ResearchWorkspaceEditConflictError(params.conflictMessage);
    }
  }
  throw new Error(
    "Another task keeps updating this project. Your entries are still here. Save them again in a moment.",
  );
}
