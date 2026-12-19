import { extractPdfTextPages } from "../autoHighlight/pdfMatch";
import { captureExecutionSettings } from "../ai/executionSettings";
import { getModeForItem } from "../ai/modeStore";
import { classifyRunFailure, getEngineLabel } from "../ai/runFailure";
import { isWorkspaceRunActiveForItem } from "../ai/workspaceRun";
import {
  captureRequestContext,
  requestContentRevision,
  type RequestContextSnapshot,
} from "../context/requestContext";
import { verifyChatCitations } from "../message/chatCitations";
import type { ChatCitation } from "../message/chatTypes";
import {
  runResearchWorkspaceAnalysis,
  WorkspaceAnalysisRunError,
} from "../researchWorkspace/analysisRunner";
import {
  throwIfPDFReadAborted,
  waitForPDFRead,
} from "../tools/pdfReadDeadline";
import { PDF_READ_TIMEOUTS } from "../tools/paperWorkspaceContent";
import { locateFigureContext, normalizePdfRect } from "./locator";
import {
  buildFigureExplainQuestion,
  buildFigureRequestFile,
  FIGURE_EXPLANATION_OUTPUT_SCHEMA,
  FIGURE_REQUEST_FILE,
} from "./prompt";
import { parseFigureExplanationResponse } from "./response";
import type {
  FigureExplanation,
  FigureFollowUp,
  FigureLocatorHints,
  FigureRegion,
} from "./types";

declare const Zotero: any;
declare const IOUtils: any;

const MAX_CACHED_EXPLANATIONS = 24;
/** The reader saves a new area's PNG shortly after the annotation itself. */
const NEW_IMAGE_WAIT_MS = 2_500;
const NEW_IMAGE_POLL_MS = 250;
const RESERVATION_POLL_MS = 250;

/** One image annotation, named by stable keys rather than a live selection. */
export interface FigureExplainTarget {
  attachmentID: number;
  annotationKey: string;
}

export interface PreparedFigure {
  /** Zotero's cached PNG of the area, or undefined for a text-only run. */
  imagePath?: string;
  hints: FigureLocatorHints;
}

export interface FigureExplainResult {
  explanation: FigureExplanation;
  sourceKey: string;
  engineLabel: string;
  hasImage: boolean;
  cached: boolean;
  /** Local only. Never stored in the answer cache or sent on follow-up. */
  evidence?: {
    snapshot: RequestContextSnapshot;
    byPoint: ReadonlyMap<number, ChatCitation>;
  };
}

function isImageAnnotation(annotation: any) {
  return String(annotation?.annotationType || "") === "image";
}

function findAnnotation(attachment: any, annotationKey: string) {
  const annotations: any[] = attachment?.getAnnotations?.() ?? [];
  return annotations.find((entry) => String(entry?.key) === annotationKey);
}

/**
 * Returns a target when the IDs name exactly one area annotation of this PDF.
 * Reader context menus pass annotation keys as IDs.
 */
export function resolveFigureTarget(
  attachment: any,
  annotationIDs: readonly string[] | undefined,
): FigureExplainTarget | undefined {
  if (annotationIDs?.length !== 1 || !attachment?.isPDFAttachment?.())
    return undefined;
  const annotationKey = String(annotationIDs[0]);
  return isImageAnnotation(findAnnotation(attachment, annotationKey))
    ? { attachmentID: Number(attachment.id), annotationKey }
    : undefined;
}

export async function resolveFigureRegion(
  target: FigureExplainTarget,
  signal?: AbortSignal,
): Promise<FigureRegion> {
  const attachment = await waitForPDFRead(
    () => Zotero.Items.getAsync(target.attachmentID),
    {
      signal,
      timeoutMs: PDF_READ_TIMEOUTS.stageMs,
      stage: "Reading the area annotation",
    },
  );
  if (!attachment?.isPDFAttachment?.())
    throw new Error("The selected area is not in an available PDF.");
  const annotation = findAnnotation(attachment, target.annotationKey);
  if (!annotation)
    throw new Error("The selected area annotation no longer exists.");
  if (!isImageAnnotation(annotation))
    throw new Error(
      "Select the figure, table, or equation with Zotero's Select Area tool first.",
    );
  let position: { pageIndex?: unknown; rects?: unknown[] } | undefined;
  try {
    position = JSON.parse(String(annotation.annotationPosition || "{}"));
  } catch {
    position = undefined;
  }
  const page = position?.pageIndex;
  const pageIndex =
    typeof page === "string" && /^\d+$/.test(page) ? Number(page) : page;
  const rect = normalizePdfRect(position?.rects?.[0]);
  if (
    typeof pageIndex !== "number" ||
    !Number.isSafeInteger(pageIndex) ||
    pageIndex < 0 ||
    !rect
  )
    throw new Error("The selected area has no readable page position.");
  return {
    itemID: Number(attachment.parentItemID) || Number(attachment.id),
    attachmentID: Number(attachment.id),
    libraryID: Number(attachment.libraryID),
    annotationKey: target.annotationKey,
    pageIndex,
    pageLabel: String(annotation.annotationPageLabel || pageIndex + 1),
    rect,
    comment: String(annotation.annotationComment || "").trim(),
    dateModified: String(annotation.dateModified || ""),
  };
}

function logError(error: unknown) {
  Zotero.logError?.(error instanceof Error ? error : new Error(String(error)));
}

/** Zotero keeps a PNG per area annotation and renders missing ones on request. */
async function resolveFigureImage(region: FigureRegion, signal?: AbortSignal) {
  const annotations = Zotero.Annotations;
  if (typeof annotations?.getCacheImagePath !== "function") return undefined;
  const path = String(
    annotations.getCacheImagePath({
      libraryID: region.libraryID,
      key: region.annotationKey,
    }),
  );
  for (
    const deadline = Date.now() + NEW_IMAGE_WAIT_MS;
    Date.now() < deadline;
    await Zotero.Promise.delay(NEW_IMAGE_POLL_MS)
  ) {
    throwIfPDFReadAborted(signal);
    if (await IOUtils.exists(path)) return path;
  }
  throwIfPDFReadAborted(signal);
  try {
    await Zotero.PDFWorker?.renderAttachmentAnnotations?.(region.attachmentID);
  } catch (error) {
    logError(error);
  }
  return (await IOUtils.exists(path)) ? path : undefined;
}

async function collectFigureHints(
  region: FigureRegion,
): Promise<FigureLocatorHints> {
  try {
    const attachment = await Zotero.Items.getAsync(region.attachmentID);
    const filePath = await attachment?.getFilePathAsync?.();
    if (!filePath) return {};
    const page = (await extractPdfTextPages(filePath)).find(
      (entry) => entry.pageIndex === region.pageIndex,
    );
    return page ? locateFigureContext(page.spans, region.rect) : {};
  } catch (error) {
    // Hints only focus the engine; the run still has the image and paper.
    logError(error);
    return {};
  }
}

export async function prepareFigure(
  region: FigureRegion,
  signal?: AbortSignal,
): Promise<PreparedFigure> {
  // Zotero and PDF.js reads may outlive a dismissed selection. Stop waiting
  // immediately so the next selected area can reach the runner.
  const [imagePath, hints] = await Promise.all([
    waitForPDFRead(() => resolveFigureImage(region, signal), {
      signal,
      timeoutMs: PDF_READ_TIMEOUTS.stageMs,
      stage: "Reading the selected image",
    }).catch((error) => {
      throwIfPDFReadAborted(signal);
      logError(error);
      return undefined;
    }),
    waitForPDFRead(() => collectFigureHints(region), {
      signal,
      timeoutMs: PDF_READ_TIMEOUTS.stageMs,
      stage: "Reading nearby PDF text",
    }).catch((error) => {
      throwIfPDFReadAborted(signal);
      logError(error);
      return {};
    }),
  ]);
  return { imagePath, hints };
}

function explanationCache() {
  addon.data.figureExplanations ??= new Map();
  return addon.data.figureExplanations;
}

function failureMessage(error: WorkspaceAnalysisRunError) {
  const failure = classifyRunFailure({
    engine: error.mode,
    rawError: error.diagnosticOutput,
    source: "process_exit",
  });
  return failure.kind === "unknown"
    ? `${getEngineLabel(error.mode)} could not explain this area. Retry, or check the engine in Paper Pilot settings.`
    : failure.userMessage;
}

const SOURCE_CHANGED =
  "The PDF, selected area, or engine settings changed. Regenerate the explanation before asking another question.";

/** A reused annotation key must not carry a discussion to a different area. */
async function captureArea(
  region: FigureRegion,
  prepared: PreparedFigure,
  signal?: AbortSignal,
) {
  const context = await captureRequestContext({
    itemID: region.itemID,
    attachmentID: region.attachmentID,
    pageIndex: region.pageIndex,
    pageLabel: region.pageLabel,
    annotationIDs: [region.annotationKey],
    signal,
  });
  const current = await resolveFigureRegion(region, signal);
  if (JSON.stringify(region) !== JSON.stringify(current))
    throw new Error(SOURCE_CHANGED);
  const imagePath = prepared.imagePath;
  const image = imagePath
    ? await waitForPDFRead(
        () =>
          IOUtils.stat(imagePath).catch(() => {
            throwIfPDFReadAborted(signal);
            throw new Error(
              "The selected image is unavailable. Regenerate the explanation.",
            );
          }),
        {
          signal,
          timeoutMs: PDF_READ_TIMEOUTS.stageMs,
          stage: "Checking the selected image",
        },
      )
    : undefined;
  throwIfPDFReadAborted(signal);
  const revision = [
    context.sourceID,
    requestContentRevision(context.contentFingerprint),
    current,
    prepared.hints,
    prepared.imagePath,
    image?.size,
    image?.lastModified,
  ];
  return { context, revision };
}

/**
 * Runs one read-only analysis for the area. The in-memory cache reuses the
 * initial explanation for the same annotation revision and execution settings.
 */
export async function explainFigure(params: {
  region: FigureRegion;
  prepared: PreparedFigure;
  force?: boolean;
  followUp?: FigureFollowUp;
  /**
   * After an abort during preparation, cleanup releases the paper's engine
   * reservation later. Wait this long for it instead of failing as "busy".
   */
  reservationWaitMs?: number;
  signal?: AbortSignal;
  onStatus?: (status: string) => void;
  onStopFailed?: (message: string) => void;
}): Promise<FigureExplainResult> {
  const { region, prepared, followUp } = params;
  const settings = captureExecutionSettings(getModeForItem(region.itemID));
  const engineLabel = getEngineLabel(settings.mode);
  const hasImage = Boolean(prepared.imagePath);

  const waitUntil = Date.now() + (params.reservationWaitMs ?? 0);
  if (isWorkspaceRunActiveForItem(settings.mode, region.itemID))
    params.onStatus?.("Waiting for the previous run to stop…");
  while (
    Date.now() < waitUntil &&
    !params.signal?.aborted &&
    isWorkspaceRunActiveForItem(settings.mode, region.itemID)
  )
    await Zotero.Promise.delay(RESERVATION_POLL_MS);

  const { context: requestContext, revision } = await captureArea(
    region,
    prepared,
    params.signal,
  );
  const sourceKey = JSON.stringify([revision, settings]);
  if (followUp && followUp.sourceKey !== sourceKey)
    throw new Error(SOURCE_CHANGED);
  const cache = explanationCache();
  const cached = params.force || followUp ? undefined : cache.get(sourceKey);
  // The PNG can be overwritten at the same path during workspace preparation.
  const assertAreaCurrent = async () => {
    const current = await captureArea(region, prepared, params.signal);
    if (sourceKey !== JSON.stringify([current.revision, settings]))
      throw new Error(SOURCE_CHANGED);
  };
  const resultFor = async (
    explanation: FigureExplanation,
  ): Promise<FigureExplainResult> => {
    const result: FigureExplainResult = {
      explanation,
      sourceKey,
      engineLabel,
      hasImage,
      cached: Boolean(cached),
    };
    const candidates = explanation.keyPoints.flatMap((point, index) =>
      point.basis === "paper-text" && point.quote
        ? [
            {
              id: String(index),
              sourceID: requestContext.sourceID,
              quote: point.quote,
            },
          ]
        : [],
    );
    if (candidates.length) {
      throwIfPDFReadAborted(params.signal);
      params.onStatus?.("Checking passages against the PDF…");
      try {
        const citations = await waitForPDFRead(
          () => verifyChatCitations(candidates, requestContext),
          {
            signal: params.signal,
            timeoutMs: PDF_READ_TIMEOUTS.stageMs,
            stage: "Checking selected-area passages",
          },
        );
        result.evidence = {
          snapshot: requestContext,
          byPoint: new Map(
            citations.map((citation) => [Number(citation.id), citation]),
          ),
        };
      } catch (error) {
        throwIfPDFReadAborted(params.signal);
        // A failed local text extraction should not hide an image explanation.
        logError(error);
      }
    }
    if (!cached || candidates.length) await assertAreaCurrent();
    return result;
  };
  if (cached) return resultFor(cached);
  let text: string;
  try {
    text = await runResearchWorkspaceAnalysis({
      itemID: region.itemID,
      itemTitle: requestContext.paperTitle,
      purpose: "figure-explain",
      prompt: buildFigureExplainQuestion({
        hasImage,
        responseLanguage: settings.responseLanguage,
        followUp: Boolean(followUp),
      }),
      outputSchema: FIGURE_EXPLANATION_OUTPUT_SCHEMA,
      workspaceFiles: {
        [FIGURE_REQUEST_FILE]: buildFigureRequestFile({
          region,
          hints: prepared.hints,
          hasImage,
          followUp,
        }),
      },
      requestContext,
      imagePath: prepared.imagePath,
      executionSettings: settings,
      signal: params.signal,
      onStatus: params.onStatus,
      onStopFailed: params.onStopFailed,
      validateBeforeLaunch: assertAreaCurrent,
      taskLabel: "a selected area explanation",
    });
  } catch (error) {
    if (error instanceof WorkspaceAnalysisRunError)
      throw new Error(failureMessage(error));
    throw error;
  }
  const explanation = parseFigureExplanationResponse(text);
  if (
    !hasImage &&
    explanation.keyPoints.some((point) => point.basis === "visual")
  )
    throw new Error(
      "The answer cited visual evidence without an image. Retry with a legible area selection.",
    );
  const result = await resultFor(explanation);
  if (followUp) return result;
  cache.delete(sourceKey);
  cache.set(sourceKey, explanation);
  while (cache.size > MAX_CACHED_EXPLANATIONS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return result;
}
