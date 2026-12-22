import { isPdfFileAttachment } from "../../utils/pdfAttachment";
import { matchesRequestContentFingerprint } from "../context/requestContext";
import { throwIfPDFReadAborted } from "../tools/pdfReadDeadline";
import {
  paperWorkspaceContentCache,
  buildPaperContentFingerprint,
  type PaperContentFingerprint,
  type PaperWorkspaceContentOptions,
} from "../tools/paperWorkspaceContent";
import {
  buildZoteroSourceID,
  createZoteroSourceIdentity,
  sameZoteroSource,
  type ZoteroSourceIdentity,
} from "./sourceIdentity";

declare const Zotero: any;

export async function assertResearchWorkspacePaperCurrent(
  paper: ResearchWorkspacePaper,
) {
  const attachment = await getResearchWorkspaceItem(paper.attachmentID);
  if (
    !attachment ||
    Number(attachment.libraryID) !== paper.libraryID ||
    String(attachment.key) !== paper.attachmentKey
  )
    throw new Error("The admitted PDF identity is no longer available.");
  const resolved = await resolveResearchWorkspaceSource(attachment);
  if (resolved.sourceID !== paper.sourceID)
    throw new Error("The admitted PDF source changed.");
  const path = await attachment.getFilePathAsync?.();
  if (typeof path !== "string" || !path)
    throw new Error("The admitted PDF file is missing.");
  const io = (globalThis as any).IOUtils;
  if (path && io?.exists && !(await io.exists(path)))
    throw new Error("The admitted PDF file is missing.");
  const fingerprint = await buildPaperContentFingerprint(attachment, path);
  if (
    !matchesRequestContentFingerprint(
      fingerprint.value,
      paper.contentFingerprint.value,
    )
  )
    throw new Error("The admitted PDF content changed.");
}

export interface ResearchWorkspacePaper {
  sourceID: string;
  paperKey: string;
  libraryID: number;
  itemKey: string;
  itemID: number;
  attachmentID: number;
  attachmentKey: string;
  contentFingerprint: PaperContentFingerprint;
  title: string;
  creators?: string[];
  year?: number;
  doi?: string;
  context: string;
  extractionQuality: "structured" | "zotero_text";
  structuredContent?: unknown;
  structuredChunks?: ResearchWorkspaceStructuredChunk[];
}
export interface ResearchWorkspaceStructuredChunk {
  id: string;
  title?: string;
  text: string;
  attachmentKey: string;
  pageIndex?: number;
  sectionPath?: string[];
  metadata: {
    paperKey: string;
    elementId?: string;
    elementType?: string;
    boundingBox?: unknown;
  };
}
export interface ResearchWorkspaceResolvedSource {
  sourceID: string;
  libraryID: number;
  itemID: number;
  itemKey: string;
  attachmentID: number;
  attachmentKey: string;
  title: string;
  paperItem: any;
  attachment: any;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// Paper search shows at most this many characters of a hit.
const TABLE_CHUNK_CHARACTERS = 900;

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** All text inside a table cell, which can hold paragraphs, lists or tables. */
function nodeText(value: unknown): string {
  const node = record(value);
  if (!node) return "";
  return [
    typeof node.content === "string" ? node.content : "",
    ...[node.kids, node["list items"], node.rows, node.cells]
      .flatMap(list)
      .map(nodeText),
  ]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

interface TableHeading {
  text: string;
  columns: number;
}

/**
 * Renders extractor rows as table text. A merged cell is repeated in every row
 * and column it covers, and a table that needs several chunks repeats its
 * heading rows, so a value never loses its labels.
 */
function tableText(rows: unknown[], continued: TableHeading | undefined) {
  const cells = rows.flatMap((row, rowIndex) =>
    list(record(row)?.cells).map((value, position) => {
      const cell = record(value) ?? {};
      const count = (key: string, fallback: number) => {
        const number = Number(cell[key]);
        return Number.isInteger(number) && number > 0
          ? Math.min(number, 1_000)
          : fallback;
      };
      return {
        text: nodeText(cell),
        row: rowIndex,
        column: count("column number", position + 1) - 1,
        rowSpan: Math.min(count("row span", 1), rows.length - rowIndex),
        columnSpan: count("column span", 1),
      };
    }),
  );
  if (!cells.some((cell) => cell.text)) return undefined;
  const columns = Math.max(
    ...cells.map((cell) => cell.column + cell.columnSpan),
  );
  const grid = rows.map(() => Array.from({ length: columns }, () => ""));
  for (const cell of cells) {
    // Long merged text is a note, and a cell across the whole table is a title.
    // Copies of a label over a large area, as in a drawn diagram that was read
    // as a table, would push real paragraphs out of the text limit.
    const isLabel =
      cell.text.length <= 200 &&
      cell.text.length * cell.rowSpan * cell.columnSpan <= 2_000;
    const height = isLabel ? cell.rowSpan : 1;
    const width = isLabel && cell.columnSpan < columns ? cell.columnSpan : 1;
    for (let row = cell.row; row < cell.row + height; row += 1)
      grid[row].fill(cell.text, cell.column, cell.column + width);
  }
  const line = (values: string[]) =>
    columns === 1
      ? values[0]
      : `| ${values.map((value) => value.replace(/\|/g, "\\|")).join(" | ")} |`;

  const first = cells.filter((cell) => cell.row === 0);
  let headingRows =
    columns === 1
      ? 0
      : Math.min(
          rows.length,
          3,
          Math.max(
            first.some((cell) => cell.columnSpan > 1) ? 2 : 1,
            ...first.map((cell) => cell.rowSpan),
          ),
        );
  let heading = grid.slice(0, headingRows).map(line);
  if (headingRows)
    heading.splice(1, 0, line(Array.from({ length: columns }, () => "---")));
  // The next page of a long table often has no heading rows of its own.
  if (
    continued?.columns === columns &&
    !continued.text.startsWith(line(grid[0]))
  ) {
    heading = [continued.text];
    headingRows = 0;
  }
  const headingText = heading.join("\n");

  const chunks: string[] = [];
  let chunk = headingText;
  let chunkRows = 0;
  for (const values of grid.slice(headingRows)) {
    if (!values.some(Boolean)) continue;
    const text = line(values);
    if (chunkRows && chunk.length + text.length > TABLE_CHUNK_CHARACTERS) {
      chunks.push(chunk);
      chunk =
        headingText.length <= TABLE_CHUNK_CHARACTERS / 2 ? headingText : "";
      chunkRows = 0;
    }
    chunk = chunk ? `${chunk}\n${text}` : text;
    chunkRows += 1;
  }
  chunks.push(chunk);
  return { chunks, heading: { text: headingText, columns } };
}

export function buildOpenDataLoaderHybridChunks(params: {
  paperKey: string;
  attachmentKey: string;
  structuredContent: unknown;
}) {
  const chunks: ResearchWorkspaceStructuredChunk[] = [];
  const sectionPath: string[] = [];
  const chunkIDs = new Set<string>();
  const tableHeadings = new Map<unknown, TableHeading>();
  let ordinal = 0;

  const add = (
    node: Record<string, unknown>,
    text: string,
    elementType: string | undefined,
  ) => {
    const pageNumber = Number(node["page number"]);
    const elementId =
      typeof node.id === "string" || typeof node.id === "number"
        ? String(node.id)
        : undefined;
    // The extractor numbers only top-level elements, not list items or the
    // parts of a long table.
    let id = `${params.paperKey}:${params.attachmentKey}:${elementId ? `element-${elementId}` : `part-${ordinal}`}`;
    if (chunkIDs.has(id)) id = `${id}-${ordinal}`;
    chunkIDs.add(id);
    chunks.push({
      id,
      ...(sectionPath.length
        ? {
            title: sectionPath[sectionPath.length - 1],
            sectionPath: [...sectionPath],
          }
        : {}),
      text,
      attachmentKey: params.attachmentKey,
      ...(Number.isInteger(pageNumber) && pageNumber > 0
        ? { pageIndex: pageNumber - 1 }
        : {}),
      metadata: {
        paperKey: params.paperKey,
        ...(elementId ? { elementId } : {}),
        ...(elementType ? { elementType } : {}),
        ...(node["bounding box"] ? { boundingBox: node["bounding box"] } : {}),
      },
    });
    ordinal += 1;
  };

  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    const node = record(value);
    if (!node) return;
    const content = typeof node.content === "string" ? node.content.trim() : "";
    const elementType =
      typeof node.type === "string" ? node.type.trim() : undefined;
    if (content && elementType === "heading") {
      const level = Number(node["heading level"]);
      const index = Number.isInteger(level)
        ? Math.max(0, Math.min(5, level - 1))
        : 0;
      sectionPath.splice(index);
      sectionPath[index] = content;
    }
    if (content) add(node, content, elementType);
    // OpenDataLoader stores list entries and table rows outside `kids`.
    if (Array.isArray(node.rows)) {
      const table = tableText(
        node.rows,
        tableHeadings.get(node["previous table id"]),
      );
      if (table) {
        if (node.id !== undefined) tableHeadings.set(node.id, table.heading);
        for (const text of table.chunks) add(node, text, elementType);
      }
      return;
    }
    if (Array.isArray(node["list items"])) visit(node["list items"]);
    if (Array.isArray(node.kids)) visit(node.kids);
  };

  visit(params.structuredContent);
  return chunks;
}

export async function getResearchWorkspaceItem(itemID: number) {
  if (typeof Zotero.Items?.getAsync === "function") {
    return Zotero.Items.getAsync(itemID);
  }
  return Zotero.Items?.get?.(itemID);
}

async function resolvePaperAndAttachment(item: any) {
  if (item?.isAttachment?.()) {
    if (!isPdfFileAttachment(item))
      throw new Error("The selected attachment is not a PDF.");
    const parentID = Number(item.parentItemID || 0);
    return {
      paperItem: parentID
        ? (await getResearchWorkspaceItem(parentID)) || item
        : item,
      attachment: item,
    };
  }

  const attachments: any[] = [];
  const attachmentIDs = item?.getAttachments?.() ?? [];
  for (const attachmentID of attachmentIDs) {
    const attachment = await getResearchWorkspaceItem(Number(attachmentID));
    if (isPdfFileAttachment(attachment)) attachments.push(attachment);
  }
  if (attachments.length > 1) {
    throw new Error(
      "Multiple PDF attachments found. Select the exact PDF attachment row.",
    );
  }
  if (attachments.length === 1) {
    return { paperItem: item, attachment: attachments[0] };
  }
  throw new Error("No PDF attachment found for this item.");
}

export async function resolveResearchWorkspaceSource(
  item: any,
): Promise<ResearchWorkspaceResolvedSource> {
  if (!item) throw new Error("The selected Zotero item is unavailable.");
  const { paperItem, attachment } = await resolvePaperAndAttachment(item);
  const identity = createZoteroSourceIdentity({
    libraryID: attachment.libraryID ?? paperItem.libraryID,
    itemKey: paperItem.key ?? paperItem.id,
    attachmentKey: attachment.key ?? attachment.id,
    standaloneAttachment: Number(paperItem.id) === Number(attachment.id),
  });
  return {
    sourceID: buildZoteroSourceID(identity),
    libraryID: identity.libraryID,
    itemID: Number(paperItem.id),
    itemKey: identity.itemKey,
    attachmentID: Number(attachment.id),
    attachmentKey: identity.attachmentKey,
    title: String(paperItem.getField?.("title") || "Untitled paper"),
    paperItem,
    attachment,
  };
}

export async function loadResearchWorkspacePaper(
  item: any,
  maxCharacters = 1_500_000,
  options: Pick<PaperWorkspaceContentOptions, "signal" | "onStatus"> = {},
): Promise<ResearchWorkspacePaper> {
  throwIfPDFReadAborted(options.signal);
  options.onStatus?.("Resolving the selected attachment…");
  const resolved = await resolveResearchWorkspaceSource(item);
  throwIfPDFReadAborted(options.signal);
  const { paperItem, attachment, sourceID } = resolved;
  const identity = createZoteroSourceIdentity({
    libraryID: resolved.libraryID,
    itemKey: resolved.itemKey,
    attachmentKey: resolved.attachmentKey,
    standaloneAttachment: resolved.itemID === resolved.attachmentID,
  });
  const content = await paperWorkspaceContentCache.getPaperContent(paperItem, {
    ...options,
    attachment,
    source: identity,
  });
  throwIfPDFReadAborted(options.signal);
  if (
    !content.source ||
    !content.contentFingerprint ||
    !sameZoteroSource(content.source as ZoteroSourceIdentity, identity)
  ) {
    throw new Error(
      "Extracted paper content does not match the selected Zotero attachment.",
    );
  }
  const context = String(content.markdownText || content.fullText || "").slice(
    0,
    Math.max(10_000, maxCharacters),
  );
  if (!context.trim()) {
    throw new Error("No readable paper text could be extracted.");
  }

  const paperKey = sourceID;
  const itemKey = resolved.itemKey;
  const attachmentKey = resolved.attachmentKey;
  const creators =
    typeof paperItem.getCreators === "function"
      ? paperItem
          .getCreators()
          .map((creator: any) =>
            [creator.firstName, creator.lastName].filter(Boolean).join(" "),
          )
          .filter(Boolean)
      : [];
  const yearMatch = String(
    paperItem.getField?.("year") || paperItem.getField?.("date") || "",
  ).match(/\b\d{4}\b/);
  const doi = String(paperItem.getField?.("DOI") || "").trim();
  return {
    sourceID,
    paperKey,
    libraryID: identity.libraryID,
    itemKey,
    itemID: resolved.itemID,
    attachmentID: resolved.attachmentID,
    attachmentKey,
    contentFingerprint: content.contentFingerprint,
    title: resolved.title,
    ...(creators.length ? { creators } : {}),
    ...(yearMatch ? { year: Number(yearMatch[0]) } : {}),
    ...(doi ? { doi } : {}),
    context,
    extractionQuality:
      content.extractionMethod === "opendataloader-pdf"
        ? "structured"
        : "zotero_text",
    ...(content.structuredContent
      ? {
          structuredContent: content.structuredContent,
          structuredChunks: buildOpenDataLoaderHybridChunks({
            paperKey,
            attachmentKey,
            structuredContent: content.structuredContent,
          }),
        }
      : {}),
  };
}
