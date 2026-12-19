import { isPdfFileAttachment } from "../../utils/pdfAttachment";
import { WorkspacePreparationError } from "../workspace/preparationError";
import {
  buildPaperContentFingerprint,
  paperWorkspaceContentCache,
  PDF_READ_TIMEOUTS,
  type PaperWorkspaceContentSource,
} from "../tools/paperWorkspaceContent";
import { waitForPDFRead } from "../tools/pdfReadDeadline";
import type { WorkspaceSupplementalFiles } from "../workspace/supplementalFiles";

declare const Zotero: any;

export interface RequestAnnotationSnapshot {
  key: string;
  quote: string;
  comment: string;
  pageIndex?: number;
  pageLabel?: string;
  position?: unknown;
  sourceID: string;
  kind: string;
}

export interface RequestContextSnapshot {
  sourceID: string;
  source: PaperWorkspaceContentSource;
  itemID: number;
  attachmentID: number;
  paperTitle: string;
  contentFingerprint: string;
  capturedAt: string;
  selectedText?: string;
  pageIndex?: number;
  pageLabel?: string;
  annotations: RequestAnnotationSnapshot[];
  warnings: string[];
}

/**
 * What a request presents as its selection. The reader's annotation comments
 * are their own notes, not paper text, so they never enter `selectedText` or
 * the nearby-context search; they only widen the retrieval query. Nearby
 * context is searched per annotation quote on that annotation's page, and a
 * single annotation supplies the page when no explicit page was captured.
 */
export function buildRequestSelection(context: RequestContextSnapshot) {
  const quoted = context.annotations.filter((entry) => entry.quote.trim());
  const single =
    !context.selectedText && context.annotations.length === 1
      ? context.annotations[0]
      : undefined;
  const pageIndex = context.pageIndex ?? single?.pageIndex;
  // Older snapshots used an empty string for an unavailable label.
  const pageLabel =
    context.pageLabel ||
    (pageIndex === single?.pageIndex ? single?.pageLabel : undefined) ||
    undefined;
  const selectedText =
    context.selectedText ||
    quoted.map((entry) => entry.quote).join("\n\n") ||
    undefined;
  const nearbyQueries = context.selectedText
    ? [{ text: context.selectedText, pageIndex }]
    : quoted.map((entry) => ({
        text: entry.quote,
        pageIndex: entry.pageIndex,
      }));
  const comments = context.annotations
    .map((entry) => entry.comment.trim())
    .filter(Boolean);
  // A PDF jump needs one contiguous passage. The question and retrieval
  // still use all selected quotes, even when they span different pages.
  const first =
    !context.selectedText && context.annotations.length > 1
      ? quoted[0]
      : undefined;
  return {
    selectedText,
    pageIndex,
    pageLabel,
    sourceTarget: first
      ? {
          selectedText: first.quote,
          pageIndex: first.pageIndex,
          pageLabel: first.pageLabel || undefined,
          firstOfMany: true,
        }
      : { selectedText, pageIndex, pageLabel, firstOfMany: false },
    nearbyQueries,
    retrievalQueryText: [selectedText, ...comments].filter(Boolean).join("\n"),
  };
}

export interface PrebuiltWorkspaceInput {
  files: WorkspaceSupplementalFiles;
  sourceIDs: readonly string[];
  scopeFingerprint: string;
  artifactIDs?: readonly string[];
}

function isPDF(item: any) {
  return Boolean(item?.isAttachment?.()) && isPdfFileAttachment(item);
}

function pageIndex(value: unknown): number | undefined {
  return Number.isInteger(value) && Number(value) >= 0
    ? Number(value)
    : undefined;
}

function parsePosition(value: unknown): any {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function readSourceItem(id: number, signal?: AbortSignal) {
  return waitForPDFRead<any>(() => Zotero.Items.getAsync(id), {
    signal,
    timeoutMs: PDF_READ_TIMEOUTS.stageMs,
    stage: "Finding the selected Zotero item",
  });
}

async function availableAttachmentPath(
  attachment: any,
  signal?: AbortSignal,
): Promise<string> {
  const filePath = await waitForPDFRead<string | undefined>(
    () => attachment.getFilePathAsync?.(),
    { signal, timeoutMs: PDF_READ_TIMEOUTS.stageMs, stage: "Locating the PDF" },
  );
  const io = (
    globalThis as typeof globalThis & {
      IOUtils?: { exists?: (path: string) => Promise<boolean> };
    }
  ).IOUtils;
  const exists = io?.exists?.bind(io);
  if (
    !filePath ||
    (exists &&
      !(await waitForPDFRead(() => exists(filePath), {
        signal,
        timeoutMs: PDF_READ_TIMEOUTS.stageMs,
        stage: "Checking PDF availability",
      })))
  )
    throw new Error(
      "The original PDF file is unavailable. Restore or select the PDF before continuing.",
    );
  return filePath;
}

export function activeReaderViewStats(reader: any) {
  const state = reader?._state;
  return state?.primary === false
    ? (state.secondaryViewStats ?? state.primaryViewStats)
    : state?.primaryViewStats;
}

/** Capture the exact reader/attachment once, without consulting a later active tab. */
export async function captureRequestContext(params: {
  itemID: number;
  attachmentID?: number;
  reader?: any;
  selectedText?: string;
  pageIndex?: number;
  pageLabel?: string;
  annotationIDs?: readonly string[];
  signal?: AbortSignal;
}): Promise<RequestContextSnapshot> {
  // Read UI values synchronously before source/fingerprint awaits. A later reader
  // selection must not silently replace the context the user just submitted.
  const readerAttachmentID = Number(
    params.reader?._item?.id ?? params.reader?.itemID,
  );
  const readerMatches =
    params.attachmentID === undefined ||
    params.attachmentID === readerAttachmentID;
  // An explicit scope can still use the reader to identify the PDF. Its live
  // popup and current page belong only to a request following the selection.
  const followSelection =
    readerMatches &&
    params.selectedText === undefined &&
    !params.annotationIDs?.length &&
    params.pageIndex === undefined &&
    !params.pageLabel;
  const selection = followSelection
    ? params.reader?._internalReader?._lastView?._selectionPopup?.annotation
    : undefined;
  const stats = followSelection
    ? activeReaderViewStats(params.reader)
    : undefined;
  const capturedSelectionText =
    typeof selection?.text === "string" ? selection.text : undefined;
  const capturedPageIndex = pageIndex(
    params.pageIndex ?? selection?.position?.pageIndex ?? stats?.pageIndex,
  );
  const viewLabel =
    capturedPageIndex === stats?.pageIndex ? stats?.pageLabel : undefined;
  const capturedPageLabel =
    String(params.pageLabel || selection?.pageLabel || viewLabel || "") ||
    undefined;
  const requested = await readSourceItem(params.itemID, params.signal);
  if (!requested)
    throw new Error("The requested paper is no longer available.");
  const explicitID =
    params.attachmentID ??
    (Number.isInteger(readerAttachmentID) ? readerAttachmentID : undefined);
  let attachment = explicitID
    ? await readSourceItem(explicitID, params.signal)
    : undefined;
  if (explicitID !== undefined && !attachment)
    throw new Error(
      "The explicitly selected PDF is no longer available. Select it again.",
    );
  if (!attachment && isPDF(requested)) attachment = requested;
  if (!attachment) {
    const pdfs = (requested.getAttachments?.() ?? [])
      .map((id: number) => Zotero.Items.get(id))
      .filter(isPDF);
    if (pdfs.length !== 1)
      throw new Error(
        pdfs.length
          ? "Choose the exact PDF before asking about this paper."
          : "This paper has no available PDF attachment.",
      );
    attachment = pdfs[0];
  }
  if (!isPDF(attachment))
    throw new Error("The selected attachment is not a PDF.");
  const parentID = Number(attachment.parentItemID) || Number(attachment.id);
  if (
    Number(requested.id) !== Number(attachment.id) &&
    Number(requested.id) !== parentID
  )
    throw new Error("The selected PDF does not belong to this paper.");
  const item =
    parentID === Number(attachment.id)
      ? attachment
      : await readSourceItem(parentID, params.signal);
  if (!item) throw new Error("The selected PDF's paper is unavailable.");
  const source: PaperWorkspaceContentSource = {
    libraryID: Number(attachment.libraryID),
    itemKey: String(item.key || ""),
    attachmentKey: String(attachment.key || ""),
    standaloneAttachment: item.id === attachment.id,
  };
  if (
    !Number.isInteger(source.libraryID) ||
    source.libraryID <= 0 ||
    !source.itemKey ||
    !source.attachmentKey
  )
    throw new Error("The PDF has no stable library/source identity.");
  const sourceID = `zotero:${source.libraryID}:${source.itemKey}:${source.attachmentKey}`;
  const fingerprint = await buildPaperContentFingerprint(
    attachment,
    await availableAttachmentPath(attachment, params.signal),
    { signal: params.signal },
  );
  const annotations: RequestAnnotationSnapshot[] = [];
  const warnings: string[] = [];
  const available = params.annotationIDs?.length
    ? await waitForPDFRead<any[]>(() => attachment.getAnnotations?.() ?? [], {
        signal: params.signal,
        timeoutMs: PDF_READ_TIMEOUTS.stageMs,
        stage: "Reading the selected annotations",
      })
    : [];
  for (const id of params.annotationIDs ?? []) {
    const annotation = available.find(
      (entry: any) =>
        String(entry.key) === String(id) || String(entry.id) === String(id),
    );
    if (
      !annotation ||
      Number(annotation.parentItemID) !== Number(attachment.id)
    ) {
      warnings.push(
        "A selected annotation is missing from this PDF and was excluded.",
      );
      continue;
    }
    const position = parsePosition(annotation.annotationPosition);
    const kind = String(annotation.annotationType || "highlight");
    if (kind === "image")
      warnings.push(
        "Image annotation pixels are not included; only its comment and location are available.",
      );
    annotations.push({
      key: String(annotation.key),
      quote: String(annotation.annotationText || ""),
      comment: String(annotation.annotationComment || ""),
      pageIndex: pageIndex(position?.pageIndex),
      pageLabel: String(annotation.annotationPageLabel || ""),
      position,
      sourceID,
      kind,
    });
  }
  if (params.annotationIDs?.length && !annotations.length)
    throw new Error(
      "The selected annotations could not be read. Select them again in the intended PDF.",
    );
  return {
    sourceID,
    source,
    itemID: Number(item.id),
    attachmentID: Number(attachment.id),
    paperTitle: String(item.getField?.("title") || ""),
    contentFingerprint: fingerprint.value,
    capturedAt: new Date().toISOString(),
    selectedText: params.selectedText ?? capturedSelectionText,
    pageIndex: capturedPageIndex,
    pageLabel: capturedPageLabel,
    annotations,
    warnings,
  };
}

async function resolveSnapshotItems(snapshot: RequestContextSnapshot) {
  if (
    snapshot.sourceID !==
    `zotero:${snapshot.source.libraryID}:${snapshot.source.itemKey}:${snapshot.source.attachmentKey}`
  )
    throw new Error("The saved source identity is inconsistent.");
  const attachment = await readSourceItem(snapshot.attachmentID);
  const item = await readSourceItem(snapshot.itemID);
  if (
    !isPDF(attachment) ||
    !item ||
    Number(attachment.libraryID) !== snapshot.source.libraryID ||
    String(attachment.key) !== snapshot.source.attachmentKey ||
    String(item.key) !== snapshot.source.itemKey ||
    Number(item.libraryID) !== snapshot.source.libraryID ||
    (Number(attachment.parentItemID) || Number(attachment.id)) !==
      Number(item.id)
  )
    throw new WorkspacePreparationError(
      "The original PDF source is no longer available. Select the source again.",
    );
  const fingerprint = await buildPaperContentFingerprint(
    attachment,
    await availableAttachmentPath(attachment),
  );
  if (
    !matchesRequestContentFingerprint(
      fingerprint.value,
      snapshot.contentFingerprint,
    )
  )
    throw new WorkspacePreparationError(
      "The PDF changed since this question was prepared. Capture its context again.",
    );
  return { item, attachment };
}

/** Ignore a v1 sync version only when all PDF metadata is present and valid. */
export function requestContentRevision(value: string): string {
  const parts =
    /^(\d+):(\d+):(\d+):(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})$/.exec(value);
  if (
    !parts ||
    !parts.slice(1, 4).every((part) => Number.isSafeInteger(Number(part)))
  )
    return `raw:${value}`;
  return `v1:${parts[2]}:${parts[3]}:${parts[4]}`;
}

export function matchesRequestContentFingerprint(
  current: string,
  saved: string,
) {
  // Older snapshots may lack this field. Avoid coercing malformed JSON
  // values to strings in the revision regex.
  return (
    typeof current === "string" &&
    typeof saved === "string" &&
    current.length > 0 &&
    (current === saved ||
      requestContentRevision(current) === requestContentRevision(saved))
  );
}

export async function assertRequestContextCurrent(
  snapshot: RequestContextSnapshot,
): Promise<void> {
  await resolveSnapshotItems(snapshot);
}

export async function readRequestPaperContent(
  snapshot: RequestContextSnapshot,
) {
  const { item, attachment } = await resolveSnapshotItems(snapshot);
  const content = await paperWorkspaceContentCache.getPaperContent(item, {
    attachment,
    source: snapshot.source,
  });
  await assertRequestContextCurrent(snapshot);
  return { item, attachment, content };
}

export interface RunTimings {
  admittedAt?: number;
  sourceCapturedAt?: number;
  userTurnPersistedAt?: number;
  preparingAt: number;
  extractionStartedAt?: number;
  extractionCompletedAt?: number;
  contextReadyAt?: number;
  spawnedAt?: number;
  firstAssistantAt?: number;
  finishedAt?: number;
  persistedAt?: number;
  displayedAt?: number;
}

export async function prepareRunInput(params: {
  itemID: number;
  sessionId: string;
  question: string;
  selectedText?: string;
  annotationIDs?: string[];
  requestContext?: RequestContextSnapshot;
  prebuiltInput?: PrebuiltWorkspaceInput;
  workspaceFiles?: WorkspaceSupplementalFiles;
  settings: import("../ai/executionSettings").ExecutionSettings;
  timings: RunTimings;
  includeConversation?: boolean;
  responseLength?: "short" | "default" | "detailed";
}) {
  const { buildWorkspaceArtifacts } = await import("./workspaceArtifacts");
  const { buildContextPayload } = await import("./promptPreviewBuilder");
  if (params.prebuiltInput) {
    if (params.workspaceFiles)
      throw new Error(
        "Provide one admitted workspace input, not two overlapping file sets.",
      );
    if (!params.prebuiltInput.sourceIDs.length)
      throw new Error("The admitted workspace has no sources.");
    const names = Object.keys(params.prebuiltInput.files);
    if (
      names.some((name) =>
        /(^|\/)(?:paperpilot-input-manifest\.json|(?:codex|claude|agy)-(?:output|stderr|exit|pid|prompt)|prompt\.txt)/.test(
          name,
        ),
      )
    )
      throw new Error("Admitted project files use a reserved run filename.");
    const files: Record<string, string> = {
      ...params.prebuiltInput.files,
      "CONTEXT_INDEX.md": [
        "# Admitted project input",
        "Read only this run's supplied sources and artifacts. Do not look for a parent paper or a different PDF.",
        ...names.map((name) => `- ${name}`),
      ].join("\n"),
    };
    params.timings.contextReadyAt = Date.now();
    return {
      files,
      promptPreview: buildContextPayload({
        question: params.question,
        responseLanguage: params.settings.responseLanguage,
      }).promptPreview,
      sourceIDs: params.prebuiltInput.sourceIDs,
      artifactIDs: params.prebuiltInput.artifactIDs ?? [],
      scopeFingerprint: params.prebuiltInput.scopeFingerprint,
      requestContext: undefined,
    };
  }
  const context =
    params.requestContext ??
    (await captureRequestContext({
      itemID: params.itemID,
      selectedText: params.selectedText,
      annotationIDs: params.annotationIDs,
    }));
  params.timings.extractionStartedAt = Date.now();
  const { item, content } = await readRequestPaperContent(context);
  params.timings.extractionCompletedAt = Date.now();
  const { getPref } = await import("../../utils/prefs");
  const { findNearbyContext } = await import("./nearbyContext");
  const { getIndexedChunks } = await import("./indexStore");
  const { selectRelevantChunksFromChunks } = await import("./retriever");
  const { resolveRetrievalChunking } = await import("./retrievalSettings");
  const selection = buildRequestSelection(context);
  const payload = buildContextPayload({
    question: params.question,
    responseLanguage: params.settings.responseLanguage,
    selectedText: selection.selectedText,
    // pageIndex is zero-based; pageNumber counts pages from 1.
    pageNumber:
      selection.pageIndex === undefined ? undefined : selection.pageIndex + 1,
    annotationIDs: context.annotations.map((entry) => entry.key),
  });
  payload.surroundingText = getPref("retrievalIncludeNearbyContext")
    ? selection.nearbyQueries
        .map((query) =>
          findNearbyContext({
            fullText: content.fullText,
            selectedText: query.text,
            pageIndex: query.pageIndex,
          }),
        )
        .filter(Boolean)
        .join("\n\n") || undefined
    : undefined;
  const chunking = resolveRetrievalChunking({
    chunkSize: getPref("retrievalChunkSize"),
    overlapSize: getPref("retrievalOverlapSize"),
  });
  payload.retrievedChunks = selectRelevantChunksFromChunks(
    getIndexedChunks({
      libraryID: context.source.libraryID,
      itemKey: `${context.source.itemKey}:${context.source.attachmentKey}`,
      text: content.fullText,
      chunkSize: chunking.chunkSize,
      overlapSize: chunking.overlapSize,
    }),
    [params.question, selection.retrievalQueryText].filter(Boolean).join("\n"),
    Number(getPref("retrievalTopK") || 5),
  );
  const authors = (item.getCreators?.() ?? []).map(
    (creator: { firstName?: string; lastName?: string }) =>
      [creator.firstName, creator.lastName].filter(Boolean).join(" "),
  );
  const artifacts = buildWorkspaceArtifacts({
    title: context.paperTitle,
    authors,
    year: String(item.getField?.("year") || ""),
    itemKey: context.source.itemKey,
    attachmentKey: context.source.attachmentKey,
    abstractNote: getPref("retrievalIncludeAbstract")
      ? String(item.getField?.("abstractNote") || "")
      : "",
    fullText: content.fullText,
    markdownText: content.markdownText,
    structuredContent: content.structuredContent,
    extractionMethod: content.extractionMethod,
    extractionNotes: content.extractionNotes,
    payload,
    annotations: context.annotations,
    requestText: params.question,
  });
  if (params.includeConversation !== false) {
    const { buildChatAnswerInstructions } = await import(
      "../message/chatAnswer"
    );
    if (selection.selectedText) {
      const { readerActionGuidance } = await import("../readerActionPrompt");
      const guidance = readerActionGuidance(params.question);
      if (guidance) payload.promptPreview += `\n${guidance}`;
    }
    payload.promptPreview += `\n${buildChatAnswerInstructions()}\nAllowed citation source: ${context.sourceID}\nResponse length: ${params.responseLength || "default"}.`;
  }
  const files: Record<string, string> = {
    "paper.md": artifacts.paperMarkdownText,
    "paper.txt": artifacts.paperText,
    "paper.json": JSON.stringify(artifacts.paperJson, null, 2),
    "metadata.json": JSON.stringify(
      {
        ...artifacts.metadata,
        sourceID: context.sourceID,
        contentFingerprint: context.contentFingerprint,
        imageInput: "text-only",
      },
      null,
      2,
    ),
    "selection.json": JSON.stringify(
      {
        ...artifacts.selection,
        sourceID: context.sourceID,
        pageIndex: selection.pageIndex,
        pageLabel: selection.pageLabel,
      },
      null,
      2,
    ),
    "annotations.json": JSON.stringify(context.annotations, null, 2),
    "CONTEXT_INDEX.md": artifacts.contextIndexText,
  };
  if (params.includeConversation !== false) {
    const { buildSessionContinuity } = await import("../session/continuity");
    files["conversation-context.md"] = buildSessionContinuity({
      sessionId: params.sessionId,
      sourceID: context.sourceID,
      sourceFingerprint: context.contentFingerprint,
    }).text;
    files["CONTEXT_INDEX.md"] +=
      "\n- conversation-context.md — privacy-eligible pinned context, summary and completed turns. Read for follow-up continuity.";
  }
  if (artifacts.discoveryArtifacts) {
    for (const [name, value] of Object.entries(artifacts.discoveryArtifacts))
      files[`discovery-${name}.json`] = JSON.stringify(value, null, 2);
  }
  for (const [name, value] of Object.entries(params.workspaceFiles ?? {})) {
    if (name in files)
      throw new Error(
        "Supplemental inputs cannot replace the captured paper context.",
      );
    files[name] = value;
  }
  params.timings.contextReadyAt = Date.now();
  return {
    files,
    promptPreview: payload.promptPreview,
    sourceIDs: [context.sourceID],
    artifactIDs: [] as string[],
    scopeFingerprint: context.contentFingerprint,
    requestContext: context,
  };
}
