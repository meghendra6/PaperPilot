import {
  buildHighlightAnnotationJSON,
  isDuplicateHighlight,
} from "./annotation";
import {
  AUTO_HIGHLIGHT_OUTPUT_SCHEMA,
  buildAutoHighlightQuestion,
  DEFAULT_AUTO_HIGHLIGHT_LIMIT,
} from "./prompt";
import { parseHighlightCandidatesWithRepair } from "./response";
import {
  extractPdfTextPages,
  extractPdfTextPagesFromReader,
  matchQuoteInPages,
} from "./pdfMatch";
import { describeKeptHighlights, formatAutoHighlightSummary } from "./status";
import type { AutoHighlightResult } from "./types";
import {
  extractWorkspaceRunText,
  claimWorkspaceRunReservation,
  getWorkspaceEngineLabel,
  getWorkspaceEngineActiveMessage,
  hasConfirmedWorkspaceProcessExit,
  readWorkspaceRunProgress,
  releaseReservationAfterConfirmedCleanup,
  releaseWorkspaceRunReservation,
  startWorkspaceTextRun,
} from "../ai/workspaceRun";
import { stopDetachedRunProcess } from "../ai/runCompletion";
import { getModeForItem } from "../ai/modeStore";
import { cleanupWorkspaceIfEnabled } from "../workspace/cleanup";
import { RUN_TIMEOUT_MS } from "../ai/runProgress";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getActiveReader() {
  const toolkitReader = await ztoolkit.Reader.getReader().catch(
    () => undefined,
  );
  if (toolkitReader?.itemID) {
    return toolkitReader;
  }

  const selectedTabID = Zotero.getMainWindow?.()?.Zotero_Tabs?.selectedID;
  if (selectedTabID && typeof Zotero.Reader?.getByTabID === "function") {
    return Zotero.Reader.getByTabID(selectedTabID);
  }

  return undefined;
}

async function waitForWorkspaceText(params: {
  itemID: number;
  modeItemID: number;
  reservationToken: symbol;
  onTerminationFailure: () => void;
  onDeferredCleanup: (cleanup: Promise<void>) => void;
  title: string;
  question: string;
  onStatus?: (status: string) => void;
  signal?: AbortSignal;
  deadline: number;
}) {
  const mode = getModeForItem(params.modeItemID);
  const engineLabel = getWorkspaceEngineLabel(mode);
  const started = await startWorkspaceTextRun({
    mode,
    itemID: params.itemID,
    reservationItemID: params.modeItemID,
    reservationToken: params.reservationToken,
    title: params.title,
    sessionId: `auto-highlight-${params.itemID}`,
    question: params.question,
    profile: "analysis",
    outputSchema: AUTO_HIGHLIGHT_OUTPUT_SCHEMA,
    signal: params.signal,
    deadline: params.deadline,
    onDeferredCleanup: params.onDeferredCleanup,
  }).catch(() => {
    if (params.signal?.aborted) {
      throw new Error("Automatic highlighting cancelled.");
    }
    if (Date.now() >= params.deadline) {
      throw new Error("Automatic highlighting timed out.");
    }
    throw new Error(`${engineLabel} highlight run could not start.`);
  });

  if (!started.ok) {
    await cleanupWorkspaceIfEnabled(started.workspacePath);
    throw new Error(`${engineLabel} highlight run could not start.`);
  }

  let completed = false;
  let responseText: string | undefined;
  let runError: unknown;
  try {
    // The shared run deadline bounds this loop; a fixed poll count ended
    // runs after about four minutes although the deadline allows thirty.
    for (let attempts = 0; ; attempts += 1) {
      if (params.signal?.aborted) {
        throw new Error("Automatic highlighting cancelled.");
      }
      if (Date.now() >= params.deadline) {
        throw new Error(`${engineLabel} highlight run timed out.`);
      }
      const progress = await readWorkspaceRunProgress(mode, {
        outputPath: started.outputPath,
        stderrPath: started.stderrPath,
        exitCodePath: started.exitCodePath,
      });

      if (progress.completed) {
        completed = hasConfirmedWorkspaceProcessExit(progress);
        const parsedText = extractWorkspaceRunText(mode, progress);
        if (progress.exitCode !== "0") {
          throw new Error(parsedText || `${engineLabel} highlight run failed.`);
        }
        responseText = parsedText;
        break;
      }

      if (attempts === 0) {
        params.onStatus?.("Finding important passages…");
      }
      await sleep(800);
    }
  } catch (error) {
    runError = error;
  }

  let stopError: unknown;
  if (!completed) {
    try {
      await stopDetachedRunProcess(started.processId, {
        requireProcessId: true,
      });
    } catch (error) {
      stopError = error;
    }
  }
  if (stopError) {
    params.onTerminationFailure();
    throw new Error(
      `${engineLabel} highlight process could not be stopped. Its workspace remains reserved until Zotero restarts.`,
    );
  }
  await cleanupWorkspaceIfEnabled(started.workspacePath);
  if (runError) throw runError;
  return responseText ?? "";
}

async function resolveOpenPDFAttachment(
  itemID: number,
  paneReader?: _ZoteroTypes.ReaderInstance | null,
) {
  // Capture the reader before the item lookup can yield to a tab switch.
  const reader =
    paneReader === undefined ? await getActiveReader() : paneReader;
  const selected = await Zotero.Items.getAsync(itemID);
  if (!selected) {
    throw new Error("The requested paper is unavailable.");
  }
  if (selected?.isPDFAttachment?.()) {
    if (paneReader !== undefined && reader?.itemID !== selected.id) {
      throw new Error("Reopen the intended PDF before highlighting.");
    }
    return {
      attachment: selected as Zotero.Item,
      reader: reader?.itemID === selected.id ? reader : undefined,
    };
  }

  const item = selected as Zotero.Item;
  if (item.isAttachment?.()) {
    throw new Error("Open reader item is not a PDF attachment.");
  }
  const attachments = (item.getAttachments?.() ?? [])
    .map((id) => Zotero.Items.get(id))
    .filter(
      (attachment) =>
        attachment?.isPDFAttachment?.() &&
        attachment.parentItemID === item.id &&
        attachment.libraryID === item.libraryID,
    );
  const attachment =
    attachments.find((candidate) => candidate.id === reader?.itemID) ??
    (paneReader === undefined ? attachments[0] : undefined);
  if (!attachment) {
    if (paneReader !== undefined) {
      throw new Error("Reopen the intended PDF before highlighting.");
    }
    throw new Error("The requested paper has no PDF attachment.");
  }

  return {
    attachment,
    reader: reader?.itemID === attachment.id ? reader : undefined,
  };
}

/** A cancel that arrived while highlights were being saved. */
export class AutoHighlightCancelledError extends Error {
  constructor(readonly keptHighlights: number) {
    super(
      keptHighlights
        ? `Automatic highlighting cancelled. ${describeKeptHighlights(keptHighlights)}`
        : "Automatic highlighting cancelled.",
    );
    this.name = "AutoHighlightCancelledError";
  }
}

/**
 * Erases the highlights a cancelled run already saved, so Cancel leaves the
 * PDF as it was. Highlights that fail to erase are counted in the error.
 */
export async function rollBackCancelledHighlights(
  createdItems: readonly Pick<Zotero.Item, "eraseTx">[],
): Promise<AutoHighlightCancelledError> {
  let kept = 0;
  for (const item of createdItems) {
    try {
      await item.eraseTx();
    } catch {
      kept += 1;
    }
  }
  return new AutoHighlightCancelledError(kept);
}

export async function runAutoHighlightWorkflow(params: {
  itemID: number;
  itemTitle: string;
  /** A pane passes null if its reader is gone. Never pick a different PDF. */
  reader?: _ZoteroTypes.ReaderInstance | null;
  onStatus?: (status: string) => void;
  signal?: AbortSignal;
  deadline?: number;
}): Promise<{ result: AutoHighlightResult; summary: string }> {
  const deadline = params.deadline ?? Date.now() + RUN_TIMEOUT_MS;
  if (params.signal?.aborted) {
    throw new Error("Automatic highlighting cancelled.");
  }
  const item = Zotero.Items?.get?.(params.itemID);
  const library = item
    ? (Zotero.Libraries?.get?.(item.libraryID) as
        | { editable?: boolean }
        | false)
    : undefined;
  if (library && library.editable === false) {
    throw new Error(
      "This Zotero library is read-only, so Paper Pilot cannot save highlights in it.",
    );
  }
  const mode = getModeForItem(params.itemID);
  const reservationToken = claimWorkspaceRunReservation(mode, params.itemID);
  if (!reservationToken) {
    throw new Error(
      getWorkspaceEngineActiveMessage(mode, "automatic highlighting"),
    );
  }

  let releaseReservation = true;
  const retainReservationAfterStopFailure = () => {
    releaseReservation = false;
  };
  const onDeferredCleanup = (cleanup: Promise<void>) => {
    releaseReservation = false;
    releaseReservationAfterConfirmedCleanup(
      cleanup,
      () => releaseWorkspaceRunReservation(params.itemID, reservationToken),
      () =>
        params.onStatus?.(
          "Automatic highlighting could not be stopped. The paper remains reserved until Zotero restarts.",
        ),
    );
  };
  try {
    const { attachment, reader } = await resolveOpenPDFAttachment(
      params.itemID,
      params.reader,
    );

    const rawResponse = await waitForWorkspaceText({
      itemID: attachment.id,
      modeItemID: params.itemID,
      reservationToken,
      onTerminationFailure: retainReservationAfterStopFailure,
      onDeferredCleanup,
      title: params.itemTitle,
      question: buildAutoHighlightQuestion(DEFAULT_AUTO_HIGHLIGHT_LIMIT),
      onStatus: params.onStatus,
      signal: params.signal,
      deadline,
    });
    const candidates = await parseHighlightCandidatesWithRepair({
      itemID: attachment.id,
      title: params.itemTitle,
      rawResponse,
      onStatus: params.onStatus,
      requestText: (requestParams) =>
        waitForWorkspaceText({
          ...requestParams,
          modeItemID: params.itemID,
          reservationToken,
          onTerminationFailure: retainReservationAfterStopFailure,
          onDeferredCleanup,
          signal: params.signal,
          deadline,
        }),
    });

    params.onStatus?.("Matching quotes to PDF…");
    const filePath = await attachment.getFilePathAsync();
    if (!filePath) {
      throw new Error("Could not locate the current PDF file on disk.");
    }

    const pages =
      reader?.type === "pdf"
        ? await extractPdfTextPagesFromReader(
            reader as Parameters<typeof extractPdfTextPagesFromReader>[0],
          )
        : await extractPdfTextPages(filePath);
    if (params.signal?.aborted) {
      throw new Error("Automatic highlighting cancelled.");
    }
    if (Date.now() >= deadline) {
      throw new Error("Automatic highlighting timed out.");
    }
    if (!pages.length) {
      throw new Error("Could not extract readable PDF text geometry.");
    }

    const existingAnnotations = attachment.getAnnotations();
    const createdItems: Zotero.Item[] = [];
    let skipped = 0;
    let unmatched = 0;

    try {
      for (const candidate of candidates) {
        if (params.signal?.aborted) {
          throw new Error("Automatic highlighting cancelled.");
        }
        if (Date.now() >= deadline) {
          throw new Error("Automatic highlighting timed out.");
        }
        const match = matchQuoteInPages(candidate.quote, pages);
        if (!match) {
          unmatched += 1;
          continue;
        }

        if (isDuplicateHighlight(existingAnnotations, match)) {
          skipped += 1;
          continue;
        }

        const payload = buildHighlightAnnotationJSON(match);
        const saved = await Zotero.Annotations.saveFromJSON(
          attachment,
          payload as unknown as Parameters<
            typeof Zotero.Annotations.saveFromJSON
          >[1],
        );
        existingAnnotations.push(saved);
        createdItems.push(saved);
      }
      if (params.signal?.aborted) {
        throw new Error("Automatic highlighting cancelled.");
      }

      if (
        createdItems.length &&
        reader?.itemID === attachment.id &&
        reader.setAnnotations
      ) {
        await reader.setAnnotations(createdItems);
      }
      if (params.signal?.aborted) {
        throw new Error("Automatic highlighting cancelled.");
      }
    } catch (error) {
      // Cancellation can arrive during a write or reader refresh that rejects.
      // Keep every successfully saved annotation owned until rollback finishes.
      if (params.signal?.aborted) {
        throw await rollBackCancelledHighlights(createdItems);
      }
      throw error;
    }

    const result: AutoHighlightResult = {
      created: createdItems.length,
      skipped,
      unmatched,
      totalCandidates: candidates.length,
    };
    const summary = formatAutoHighlightSummary(result);

    if (!result.created && !result.skipped) {
      throw new Error(summary);
    }

    return { result, summary };
  } finally {
    if (releaseReservation) {
      releaseWorkspaceRunReservation(params.itemID, reservationToken);
    }
  }
}
