import {
  captureRequestContext,
  matchesRequestContentFingerprint,
  readRequestPaperContent,
} from "./requestContext";
import { WorkspacePreparationError } from "../workspace/preparationError";

// Older Mastery sessions may only have an item ID. Never bind an ambiguous
// legacy session to whichever attachment happens to be open on resume.
export interface ReaderWorkflowSource {
  itemID: number;
  attachmentID?: number;
  libraryID?: number;
  itemKey?: string;
  attachmentKey?: string;
  contentFingerprint?: string;
}

/** Whole-paper workflows carry no selection, annotations, or current page. */
export async function prepareWorkflowPaper(
  itemID: number,
  attachmentID?: number,
) {
  const context = await captureRequestContext({ itemID, attachmentID });
  const { content } = await readRequestPaperContent(context);
  const sourceSnapshot: Required<ReaderWorkflowSource> = {
    itemID: context.itemID,
    attachmentID: context.attachmentID,
    libraryID: context.source.libraryID,
    itemKey: context.source.itemKey,
    attachmentKey: context.source.attachmentKey,
    contentFingerprint: context.contentFingerprint,
  };
  return { content, sourceSnapshot };
}

export async function captureWorkflowContext(
  itemID: number,
  saved: ReaderWorkflowSource,
  signal?: AbortSignal,
) {
  const context = await captureRequestContext({
    itemID,
    attachmentID: saved.attachmentID,
    signal,
  });
  if (
    context.itemID !== saved.itemID ||
    (saved.libraryID !== undefined &&
      context.source.libraryID !== saved.libraryID) ||
    (saved.itemKey !== undefined && context.source.itemKey !== saved.itemKey) ||
    (saved.attachmentKey !== undefined &&
      context.source.attachmentKey !== saved.attachmentKey) ||
    (saved.contentFingerprint !== undefined &&
      !matchesRequestContentFingerprint(
        context.contentFingerprint,
        saved.contentFingerprint,
      ))
  ) {
    throw new WorkspacePreparationError(
      "The PDF changed since this workflow started. Open the intended PDF and start a new session.",
    );
  }
  return context;
}
