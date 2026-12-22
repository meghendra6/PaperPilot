import type { MatchedHighlight, PDFPageText, PDFTextSpan } from "./types";
import { getAddonRootURI } from "../../utils/addonScope";
import { buildCodexCommandEnvironment } from "../codex/environment";
import { shellEscape, shellExportLine } from "../codex/shell";

export const MIN_HIGHLIGHT_NORMALIZED_LENGTH = 24;
export const MIN_HIGHLIGHT_RETAINED_RATIO = 0.6;

async function dynamicImportPdfJs() {
  const dynamicImport = new Function(
    "specifier",
    "return import(specifier)",
  ) as (specifier: string) => Promise<Record<string, unknown>>;
  return dynamicImport("pdfjs-dist/legacy/build/pdf.mjs");
}

function fileURLToPathString(fileUrl: string) {
  return decodeURIComponent(new URL(fileUrl).pathname);
}

async function pathExists(path: string) {
  try {
    const ioUtils = (
      globalThis as typeof globalThis & {
        IOUtils?: { exists?: (path: string) => Promise<boolean> };
      }
    ).IOUtils;
    if (ioUtils?.exists) {
      return await ioUtils.exists(path);
    }
  } catch {
    // ignore
  }
  return false;
}

export async function resolvePdfJsModuleSpecifier(options?: {
  rootUri?: string;
  exists?: (path: string) => Promise<boolean>;
}) {
  const exists = options?.exists ?? pathExists;
  const rootUri = options?.rootUri ?? getAddonRootURI();

  const candidates: string[] = [];
  if (rootUri.startsWith("file:")) {
    const normalizedRootUri = rootUri.endsWith("/") ? rootUri : `${rootUri}/`;
    const searchRoots = [
      new URL(".", normalizedRootUri),
      new URL("../", normalizedRootUri),
      new URL("../../", normalizedRootUri),
      new URL("../../../", normalizedRootUri),
    ];
    for (const base of searchRoots) {
      candidates.push(
        fileURLToPathString(
          new URL("node_modules/pdfjs-dist/legacy/build/pdf.mjs", base).href,
        ),
      );
    }
  }

  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return new URL(`file://${candidate}`).href;
    }
  }

  return "pdfjs-dist/legacy/build/pdf.mjs";
}

async function readBinary(filePath: string) {
  // IOUtils returns bytes directly. Zotero.File.getBinaryContentsAsync builds
  // a binary string on the main thread, several times the file size.
  const io = (globalThis as { IOUtils?: { read?: (path: string) => unknown } })
    .IOUtils;
  if (typeof io?.read === "function") {
    const bytes = await io.read(filePath);
    // A typed array from another compartment fails instanceof; copy it.
    return bytes instanceof Uint8Array
      ? bytes
      : new Uint8Array(bytes as ArrayLike<number>);
  }
  const zoteroFile = (globalThis as { Zotero?: any }).Zotero?.File;
  if (zoteroFile?.getBinaryContentsAsync) {
    const contents = await Promise.resolve(
      zoteroFile.getBinaryContentsAsync(filePath),
    );
    const bytes = new Uint8Array(String(contents || "").length);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = String(contents || "").charCodeAt(index) & 0xff;
    }
    return bytes;
  }

  const dynamicImport = new Function(
    "specifier",
    "return import(specifier)",
  ) as (specifier: string) => Promise<Record<string, unknown>>;
  const fs = (await dynamicImport("node:fs")) as {
    readFileSync: (path: string) => any;
  };
  const buffer = fs.readFileSync(filePath);
  if (buffer instanceof Uint8Array) {
    return new Uint8Array(
      buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      ),
    );
  }
  return new Uint8Array(buffer);
}

export function normalizeQuoteText(text: string) {
  return text
    .normalize("NFKC")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\u00ad/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase()
    .trim();
}

// PDF.js can split "p > 0.05" into several runs. Ignore layout spacing and
// discretionary hyphens, but retain signs, unit case, exponents and brackets.
export function evidenceQuoteKey(text: string) {
  return text.normalize("NFC").replace(/[\s\u00ad]/gu, "");
}

type QuoteMode = "highlight" | "evidence";

export function isSafeHighlightQuote(quote: string) {
  const normalizedLength = Array.from(normalizeQuoteText(quote)).length;
  const sourceLength = Array.from(
    quote.normalize("NFKC").replace(/\s+/gu, ""),
  ).length;
  const retainedRatio = sourceLength > 0 ? normalizedLength / sourceLength : 0;
  return (
    normalizedLength >= MIN_HIGHLIGHT_NORMALIZED_LENGTH &&
    retainedRatio >= MIN_HIGHLIGHT_RETAINED_RATIO
  );
}

function toRect(item: {
  transform?: unknown;
  width?: unknown;
  height?: unknown;
  str?: unknown;
}) {
  if (!Array.isArray(item.transform) || typeof item.str !== "string") {
    return undefined;
  }
  const transform = item.transform as number[];
  if (transform.length < 6) {
    return undefined;
  }

  const x = Number(transform[4] || 0);
  const y = Number(transform[5] || 0);
  const width = Number(item.width || 0);
  const height = Math.abs(
    Number(item.height || transform[3] || transform[0] || 0),
  );

  if (!item.str.trim() || !Number.isFinite(x) || !Number.isFinite(y)) {
    return undefined;
  }
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }

  return [x, y, x + width, y + height];
}

async function extractTextContentFromPageLike(pageLike: {
  getTextContent?: () => Promise<{ items: Array<Record<string, unknown>> }>;
  pdfPage?: {
    getTextContent?: () => Promise<{ items: Array<Record<string, unknown>> }>;
  };
}) {
  if (typeof pageLike.getTextContent === "function") {
    return pageLike.getTextContent();
  }
  if (typeof pageLike.pdfPage?.getTextContent === "function") {
    return pageLike.pdfPage.getTextContent();
  }
  throw new Error("Resolved PDF page object does not expose getTextContent().");
}

function buildSpansFromTextContent(
  textContent: { items: Array<Record<string, unknown>> },
  pageIndex: number,
  pageLabel = String(pageIndex + 1),
) {
  return textContent.items
    .map((item): PDFTextSpan | undefined => {
      const text = typeof item.str === "string" ? item.str : "";
      const rect = toRect(item);
      const normalizedText = normalizeQuoteText(text);
      if (!text.trim() || !rect) {
        return undefined;
      }
      return {
        pageIndex,
        pageLabel,
        text,
        normalizedText,
        rect,
      };
    })
    .filter((item): item is PDFTextSpan => Boolean(item));
}

type PageLabelSource = {
  getPageLabels2?: () => Promise<unknown>;
  getPageLabels?: () => Promise<unknown>;
};

/**
 * The PDF's own page labels, as Zotero's reader uses for highlights and
 * citation locators. Printed page numbers often differ from the index.
 */
async function readPageLabels(pdfDocument: PageLabelSource | undefined) {
  for (const read of [
    pdfDocument?.getPageLabels2,
    pdfDocument?.getPageLabels,
  ]) {
    if (typeof read !== "function") continue;
    try {
      const labels = await read.call(pdfDocument);
      if (Array.isArray(labels)) return labels as unknown[];
    } catch {
      // Fall back to physical page numbers below.
    }
  }
  return undefined;
}

function pageLabelAt(labels: unknown[] | undefined, pageIndex: number) {
  const label = labels?.[pageIndex];
  return typeof label === "string" && label.trim()
    ? label.trim()
    : String(pageIndex + 1);
}

/** Height of a PDF.js page view box `[x0, y0, x1, y1]`, when known. */
function pageHeightOf(view: unknown) {
  if (!Array.isArray(view) || view.length !== 4) return undefined;
  const height = Number(view[3]) - Number(view[1]);
  return Number.isFinite(height) && height > 0 ? height : undefined;
}

export async function extractPdfTextPagesFromPdfDocument(
  pdfDocument: {
    numPages: number;
    getPage: (pageNumber: number) => Promise<{
      getTextContent?: () => Promise<{ items: Array<Record<string, unknown>> }>;
      view?: number[];
      pdfPage?: {
        getTextContent?: () => Promise<{
          items: Array<Record<string, unknown>>;
        }>;
        view?: number[];
      };
    }>;
  } & PageLabelSource,
): Promise<PDFPageText[]> {
  const pages: PDFPageText[] = [];
  const labels = await readPageLabels(pdfDocument);
  for (let pageIndex = 0; pageIndex < pdfDocument.numPages; pageIndex += 1) {
    const page = await pdfDocument.getPage(pageIndex + 1);
    const textContent = await extractTextContentFromPageLike(page);
    const pageLabel = pageLabelAt(labels, pageIndex);
    const spans = buildSpansFromTextContent(textContent, pageIndex, pageLabel);
    const height = pageHeightOf(page.view ?? page.pdfPage?.view);

    pages.push({
      pageIndex,
      pageLabel,
      spans,
      ...(height !== undefined ? { height } : {}),
    });
  }
  return pages;
}

export async function extractPdfTextPagesFromReader(reader: {
  _initPromise: Promise<unknown>;
  _internalReader: {
    _primaryView: {
      initializedPromise: Promise<unknown>;
      _iframeWindow?: {
        PDFViewerApplication?: {
          pagesCount?: number;
          pdfViewer?: {
            getPageView?: (pageIndex: number) => {
              pdfPage?: {
                getTextContent?: () => Promise<{
                  items: Array<Record<string, unknown>>;
                }>;
                view?: number[];
              };
            };
            _pages?: Array<{
              pdfPage?: {
                getTextContent?: () => Promise<{
                  items: Array<Record<string, unknown>>;
                }>;
              };
            }>;
          };
          pdfDocument?: {
            numPages: number;
            getPage: (pageNumber: number) => Promise<{
              getTextContent: () => Promise<{
                items: Array<Record<string, unknown>>;
              }>;
            }>;
          } & PageLabelSource;
        };
      };
    };
  };
}) {
  await reader._initPromise;
  await reader._internalReader._primaryView.initializedPromise;
  const application =
    reader._internalReader._primaryView._iframeWindow?.PDFViewerApplication;
  const pdfViewer = application?.pdfViewer;
  if (pdfViewer) {
    const pagesCount = application?.pagesCount || pdfViewer._pages?.length || 0;
    const pages: PDFPageText[] = [];
    const labels = await readPageLabels(application?.pdfDocument);
    for (let pageIndex = 0; pageIndex < pagesCount; pageIndex += 1) {
      const pageView =
        pdfViewer.getPageView?.(pageIndex) || pdfViewer._pages?.[pageIndex];
      if (!pageView) {
        continue;
      }
      const textContent = await extractTextContentFromPageLike(pageView);
      const pageLabel = pageLabelAt(labels, pageIndex);
      const height = pageHeightOf(
        (pageView.pdfPage as { view?: unknown } | undefined)?.view,
      );
      pages.push({
        pageIndex,
        pageLabel,
        spans: buildSpansFromTextContent(textContent, pageIndex, pageLabel),
        ...(height !== undefined ? { height } : {}),
      });
    }
    if (pages.length) {
      return pages;
    }
  }

  const pdfDocument = application?.pdfDocument;
  if (!pdfDocument) {
    throw new Error(
      "Active Zotero PDF document is not available in the reader.",
    );
  }
  return extractPdfTextPagesFromPdfDocument(pdfDocument);
}

/**
 * Build a mapping from normalized char index to original NFKC char index.
 * Mirrors the exact normalizeQuoteText pipeline: first strip bracket groups
 * on the full string, then filter individual characters. The returned array
 * maps each normalized position to its corresponding position in the
 * NFKC-normalized original text.
 */
export function buildNormalizedToOriginalMap(original: string): number[] {
  const nfkc = original.normalize("NFKC");

  // Step 1: strip matched bracket groups (mirrors normalizeQuoteText regex)
  // and build NFKC-index mapping for surviving chars
  const bracketRanges = new Set<number>();
  const bracketRegex = /\[[^\]]*\]/g;
  let m: RegExpExecArray | null;
  while ((m = bracketRegex.exec(nfkc)) !== null) {
    for (let j = m.index; j < m.index + m[0].length; j++) {
      bracketRanges.add(j);
    }
  }
  const afterBrackets: { ch: string; origIndex: number }[] = [];
  for (let i = 0; i < nfkc.length; ) {
    if (!bracketRanges.has(i)) {
      const codePoint = nfkc.codePointAt(i);
      const ch =
        codePoint === undefined ? nfkc[i] : String.fromCodePoint(codePoint);
      afterBrackets.push({ ch, origIndex: i });
      i += ch.length;
    } else {
      i += 1;
    }
  }

  // Step 2: for each surviving char, apply the same single-char transforms
  // and keep it only if it produces a non-empty result
  const map: number[] = [];
  for (const { ch, origIndex } of afterBrackets) {
    const replaced = ch
      .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
      .replace(/[\u2010-\u2015]/g, "-")
      .replace(/\u00ad/g, "")
      .replace(/[^\p{L}\p{N}]/gu, "")
      .toLowerCase();
    if (replaced) {
      for (let index = 0; index < replaced.length; index += 1) {
        map.push(origIndex);
      }
    }
  }
  return map;
}

function buildPageIndex(page: PDFPageText, mode: QuoteMode) {
  let combined = "";
  const charToSpanIndex: number[] = [];
  const spanStartOffsets: number[] = [];

  page.spans.forEach((span, spanIndex) => {
    spanStartOffsets.push(combined.length);
    const key =
      mode === "evidence" ? evidenceQuoteKey(span.text) : span.normalizedText;
    combined += key;
    for (let i = 0; i < key.length; i++) charToSpanIndex.push(spanIndex);
  });

  return { combined, charToSpanIndex, spanStartOffsets };
}

async function extractPdfTextPagesInCurrentContext(
  filePath: string,
): Promise<PDFPageText[]> {
  const win = (globalThis as { Zotero?: any }).Zotero?.getMainWindow?.();
  if (win) {
    // Import inside a chrome Window, which has Gecko's module ScriptLoader.
    // An installed XPI cannot resolve a development node_modules specifier.
    const pdfjs = await new win.Function(
      "specifier",
      "return import(specifier)",
    )("resource://zotero/reader/pdf/build/pdf.mjs");
    return extractPdfTextPagesWithOwnedWorker(filePath, {
      pdfjs,
      createWorker: () =>
        new win.Worker("resource://zotero/reader/pdf/build/pdf.worker.mjs", {
          type: "module",
        }),
      readData: async (path) => new win.Uint8Array(await readBinary(path)),
    });
  }
  const pdfjs = await dynamicImportPdfJs();
  const task = (
    pdfjs.getDocument as (params: { data: any; disableWorker: boolean }) => {
      promise: Promise<any>;
      destroy: () => Promise<void>;
    }
  )({
    data: await readBinary(filePath),
    disableWorker: true,
  });
  try {
    return await extractPdfTextPagesFromPdfDocument(await task.promise);
  } finally {
    await task.destroy();
  }
}

/** Load fresh file bytes without borrowing the Reader's document or worker. */
export async function extractPdfTextPagesWithOwnedWorker(
  filePath: string,
  runtime: {
    pdfjs: {
      PDFWorker: new (options: { port: any }) => { destroy(): void };
      getDocument(options: { data: Uint8Array<ArrayBuffer>; worker: any }): {
        promise: Promise<
          Parameters<typeof extractPdfTextPagesFromPdfDocument>[0]
        >;
        destroy(): Promise<void>;
      };
    };
    createWorker(): { terminate(): void };
    readData(path: string): Promise<Uint8Array<ArrayBuffer>>;
  },
) {
  const data = await runtime.readData(filePath);
  const port = runtime.createWorker();
  let worker: InstanceType<typeof runtime.pdfjs.PDFWorker> | undefined;
  let task: ReturnType<typeof runtime.pdfjs.getDocument> | undefined;
  try {
    worker = new runtime.pdfjs.PDFWorker({ port });
    task = runtime.pdfjs.getDocument({ data, worker });
    return await extractPdfTextPagesFromPdfDocument(await task.promise);
  } finally {
    try {
      await task?.destroy();
    } finally {
      try {
        worker?.destroy();
      } finally {
        port.terminate();
      }
    }
  }
}

async function extractPdfTextPagesViaSubprocess(
  filePath: string,
): Promise<PDFPageText[]> {
  const zoteroGlobal = globalThis as typeof globalThis & {
    Zotero?: {
      Utilities?: {
        Internal?: {
          subprocess?: (command: string, args?: string[]) => Promise<string>;
        };
      };
      getMainWindow?: () => Window | undefined;
    };
  };

  const subprocess = zoteroGlobal.Zotero?.Utilities?.Internal?.subprocess;
  if (typeof subprocess !== "function") {
    throw new Error("PDF extraction fallback subprocess is unavailable.");
  }

  const environment = buildCodexCommandEnvironment("/opt/homebrew/bin/node");
  const exports = Object.entries(environment)
    .filter((entry): entry is [string, string] => Boolean(entry[0] && entry[1]))
    .map(([key, value]) => shellExportLine(key, value));
  const pdfjsSpecifier = await resolvePdfJsModuleSpecifier();
  const nodeScript = `
import fs from "node:fs";

function toRect(item) {
  if (!Array.isArray(item.transform) || typeof item.str !== "string") return undefined;
  const transform = item.transform;
  if (transform.length < 6) return undefined;
  const x = Number(transform[4] || 0);
  const y = Number(transform[5] || 0);
  const width = Number(item.width || 0);
  const height = Math.abs(Number(item.height || transform[3] || transform[0] || 0));
  if (!item.str.trim() || !Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  return [x, y, x + width, y + height];
}

const filePath = process.argv[2];
const pdfjsSpecifier = process.argv[3];
try {
  const pdfjs = await import(pdfjsSpecifier);
  const data = new Uint8Array(fs.readFileSync(filePath));
  const document = await pdfjs.getDocument({ data, disableWorker: true }).promise;
  const pages = [];
  for (let pageIndex = 0; pageIndex < document.numPages; pageIndex += 1) {
    const page = await document.getPage(pageIndex + 1);
    const textContent = await page.getTextContent();
    const spans = textContent.items
      .map((item) => {
        const text = typeof item.str === "string" ? item.str : "";
        const rect = toRect(item);
        if (!text.trim() || !rect) return undefined;
        return { text, rect };
      })
      .filter(Boolean);
    pages.push({ pageIndex, pageLabel: String(pageIndex + 1), spans });
  }
  process.stdout.write(JSON.stringify({ ok: true, pages }));
} catch (error) {
  process.stdout.write(JSON.stringify({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  }));
}
`.trim();
  const output = await subprocess("/bin/zsh", [
    "-lc",
    [
      ...exports,
      `NODE_BIN="$(command -v node || true)"`,
      `if [ -z "$NODE_BIN" ]; then printf '%s' '{"ok":false,"error":"node executable not found in PATH"}'; exit 0; fi`,
      `OUT_FILE="$(mktemp)"`,
      `ERR_FILE="$(mktemp)"`,
      `"${"$"}NODE_BIN" --input-type=module - ${shellEscape(filePath)} ${shellEscape(pdfjsSpecifier)} >"${"$"}OUT_FILE" 2>"${"$"}ERR_FILE" <<'EOF'\n${nodeScript}\nEOF`,
      `STATUS=$?`,
      `STDOUT_CONTENT="$(cat "${"$"}OUT_FILE" 2>/dev/null || true)"`,
      `STDERR_CONTENT="$(cat "${"$"}ERR_FILE" 2>/dev/null || true)"`,
      `rm -f "${"$"}OUT_FILE" "${"$"}ERR_FILE"`,
      `if [ "${"$"}STATUS" -ne 0 ]; then`,
      `  ERROR_MESSAGE="${"$"}STDERR_CONTENT"`,
      `  if [ -z "${"$"}ERROR_MESSAGE" ]; then ERROR_MESSAGE="subprocess exited with status ${"$"}STATUS"; fi`,
      `  "${"$"}NODE_BIN" -e 'process.stdout.write(JSON.stringify({ok:false,error:process.argv[1]}))' "${"$"}ERROR_MESSAGE"`,
      `  exit 0`,
      `fi`,
      `if [ -z "${"$"}STDOUT_CONTENT" ]; then "${"$"}NODE_BIN" -e 'process.stdout.write(JSON.stringify({ok:false,error:"pdf extraction subprocess produced empty stdout"}))'; exit 0; fi`,
      `printf '%s' "${"$"}STDOUT_CONTENT"`,
    ].join("\n"),
  ]);

  return parsePdfExtractionSubprocessOutput(String(output || ""));
}

export function parsePdfExtractionSubprocessOutput(
  rawOutput: string,
): PDFPageText[] {
  const trimmed = String(rawOutput || "").trim();
  if (!trimmed) {
    throw new Error("PDF extraction subprocess returned no stdout.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(
      `PDF extraction subprocess returned invalid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const result = parsed as {
    ok?: boolean;
    error?: unknown;
    pages?: Array<{
      pageIndex: number;
      pageLabel: string;
      spans: Array<{ text: string; rect: number[] }>;
    }>;
  };
  if (!result.ok) {
    throw new Error(
      `PDF extraction subprocess failed: ${
        typeof result.error === "string" && result.error.trim()
          ? result.error
          : "unknown subprocess error"
      }`,
    );
  }

  const pages = Array.isArray(result.pages) ? result.pages : [];
  return pages.map((page) => ({
    pageIndex: page.pageIndex,
    pageLabel: page.pageLabel,
    spans: page.spans
      .map((span) => ({
        pageIndex: page.pageIndex,
        pageLabel: page.pageLabel,
        ...span,
        normalizedText: normalizeQuoteText(span.text),
      }))
      .filter((span) => span.text.trim()),
  }));
}

export function shouldUsePdfSubprocessFallback(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("No ScriptLoader found for the current context") ||
    message.includes('No "GlobalWorkerOptions.workerSrc" specified.')
  );
}

export async function extractPdfTextPagesWithFallback(
  filePath: string,
  options?: {
    extractInCurrentContext?: (filePath: string) => Promise<PDFPageText[]>;
    extractViaSubprocess?: (filePath: string) => Promise<PDFPageText[]>;
  },
) {
  const extractInCurrentContext =
    options?.extractInCurrentContext ?? extractPdfTextPagesInCurrentContext;
  const extractViaSubprocess =
    options?.extractViaSubprocess ?? extractPdfTextPagesViaSubprocess;

  try {
    return await extractInCurrentContext(filePath);
  } catch (error) {
    if (!shouldUsePdfSubprocessFallback(error)) {
      throw error;
    }
    return extractViaSubprocess(filePath);
  }
}

export async function extractPdfTextPages(
  filePath: string,
): Promise<PDFPageText[]> {
  return extractPdfTextPagesWithFallback(filePath);
}

/**
 * Zotero's PDF sort index: `page(5)|charOffset(6)|top(5)`, where top is the
 * distance from the page top. Zotero orders annotations by this string, so
 * the character offset keeps reading order on a page even without a page
 * height, and auto-highlights interleave correctly with the reader's own.
 */
export function buildSortIndex(
  pageIndex: number,
  rects: number[][],
  position: { charOffset?: number; pageHeight?: number } = {},
) {
  const pagePart = Math.max(0, pageIndex).toString().padStart(5, "0");
  const offsetPart = Math.max(0, Math.floor(position.charOffset ?? 0))
    .toString()
    .padStart(6, "0");
  const topEdge = Math.max(...rects.map((rect) => rect[3] ?? 0), 0);
  const top =
    position.pageHeight !== undefined
      ? Math.max(0, Math.floor(position.pageHeight - topEdge))
      : 0;
  return `${pagePart}|${offsetPart}|${top.toString().padStart(5, "0")}`;
}

export function mergeRectsOnSameLine(
  rects: number[][],
  tolerance = 2,
): number[][] {
  if (rects.length <= 1) {
    return rects;
  }

  const sorted = [...rects].sort((a, b) => {
    const yDiff = b[1] - a[1];
    if (Math.abs(yDiff) > tolerance) {
      return yDiff;
    }
    return a[0] - b[0];
  });

  const merged: number[][] = [];
  let current = [...sorted[0]];

  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i];
    const sameLine =
      Math.abs(current[1] - next[1]) <= tolerance &&
      Math.abs(current[3] - next[3]) <= tolerance;
    const xClose = next[0] <= current[2] + 5;
    if (sameLine && xClose) {
      current[0] = Math.min(current[0], next[0]);
      current[2] = Math.max(current[2], next[2]);
      current[1] = Math.min(current[1], next[1]);
      current[3] = Math.max(current[3], next[3]);
    } else {
      merged.push(current);
      current = [...next];
    }
  }
  merged.push(current);

  return merged;
}

const HYPHENS = /[-\u2010\u2014]/g;
const TRAILING_HYPHEN = /[-\u2010\u2014]\s*$/;

/**
 * Text extractors drop a hyphen that ends a printed line, so the engine reads
 * "Repre-" + "sentations" as one word. A sign before a digit is content.
 */
function endsWithLineEndHyphen(spans: PDFTextSpan[], spanIndex: number) {
  const span = spans[spanIndex];
  const next = spans[spanIndex + 1];
  if (!next || !TRAILING_HYPHEN.test(span.text)) return false;
  const height = span.rect[3] - span.rect[1];
  // Text that goes on to the right at an overlapping height is the same line.
  // The hyphen is then a raised charge sign or similar.
  if (
    next.rect[0] >= span.rect[2] - 1 &&
    next.rect[1] < span.rect[3] &&
    next.rect[3] > span.rect[1]
  )
    return false;
  if (
    !/^\s*\p{L}/u.test(next.text) ||
    Math.abs(next.rect[1] - span.rect[1]) <= height / 2
  )
    return false;
  let before = span.text.trimEnd().slice(0, -1);
  const previous = spans[spanIndex - 1];
  // A symbol in another font leaves the hyphen in a run of its own.
  if (
    !before &&
    previous &&
    Math.abs(previous.rect[1] - span.rect[1]) <= height / 2 &&
    Math.abs(span.rect[0] - previous.rect[2]) <= height / 5
  )
    before = previous.text;
  return /[\p{L}\p{N})]$/u.test(before);
}

interface QuoteOccurrence {
  page: PDFPageText;
  indexed: ReturnType<typeof buildPageIndex>;
  start: number;
  end: number;
  /** By span index: the quote's hyphen at that printed line end, or "". */
  lineEndHyphens?: Map<number, string>;
}

/** Compare a quote that may keep or omit each hyphen at a printed line end. */
function alignAcrossLineEnds(
  key: string,
  { combined, charToSpanIndex }: QuoteOccurrence["indexed"],
  optionalHyphens: Set<number>,
  start: number,
) {
  const lineEndHyphens = new Map<number, string>();
  let cursor = start;
  for (const char of key.split("")) {
    if (optionalHyphens.has(cursor)) {
      const kept = TRAILING_HYPHEN.test(char);
      lineEndHyphens.set(charToSpanIndex[cursor], kept ? char : "");
      cursor += 1;
      if (kept) continue;
    }
    if (combined[cursor] !== char) return undefined;
    cursor += 1;
  }
  return { start, end: cursor, lineEndHyphens };
}

function findQuote(
  key: string,
  pages: PDFPageText[],
  mode: QuoteMode,
  limit = 2,
): QuoteOccurrence[] {
  const found: QuoteOccurrence[] = [];
  const pageKeys: string[] = [];
  for (const page of pages) {
    const indexed = buildPageIndex(page, mode);
    pageKeys.push(indexed.combined);
    let start = indexed.combined.indexOf(key);
    while (start >= 0) {
      found.push({ page, indexed, start, end: start + key.length });
      if (found.length >= limit) return found;
      start = indexed.combined.indexOf(key, start + 1);
    }
  }
  // Line ends are considered only without a literal match, so a quote that
  // was unique before stays unique.
  if (found.length || mode !== "evidence") return found;

  const bareKey = key.replace(HYPHENS, "");
  if (!bareKey) return found;
  const leadingHyphens = key.search(/[^-\u2010\u2014]/);
  for (const [index, page] of pages.entries()) {
    const barePage = pageKeys[index].replace(HYPHENS, "");
    let bareStart = barePage.indexOf(bareKey);
    if (bareStart < 0) continue;
    const indexed = buildPageIndex(page, mode);
    const optionalHyphens = new Set(
      page.spans.flatMap((_span, spanIndex) =>
        endsWithLineEndHyphen(page.spans, spanIndex)
          ? [indexed.spanStartOffsets[spanIndex + 1] - 1]
          : [],
      ),
    );
    const offsets = Array.from(
      indexed.combined.matchAll(/[^-\u2010\u2014]/g),
      (match) => match.index,
    );
    while (bareStart >= 0) {
      const aligned = alignAcrossLineEnds(
        key,
        indexed,
        optionalHyphens,
        offsets[bareStart] - leadingHyphens,
      );
      if (aligned) found.push({ page, indexed, ...aligned });
      if (found.length >= limit) return found;
      bareStart = barePage.indexOf(bareKey, bareStart + 1);
    }
  }
  return found;
}

/**
 * How many times the normalized quote occurs in the pages, counted up to
 * `limit`. matchQuoteInPages() accepts only a single occurrence.
 */
export function countQuoteOccurrences(
  quote: string,
  pages: PDFPageText[],
  limit = 2,
  mode: QuoteMode = "highlight",
): number {
  const normalizedQuote =
    mode === "evidence" ? evidenceQuoteKey(quote) : normalizeQuoteText(quote);
  if (!normalizedQuote) return 0;
  return findQuote(normalizedQuote, pages, mode, limit).length;
}

export function matchQuoteInPages(
  quote: string,
  pages: PDFPageText[],
  mode: QuoteMode = "highlight",
): MatchedHighlight | undefined {
  const evidence = mode === "evidence";
  const normalizedQuote = evidence
    ? evidenceQuoteKey(quote)
    : normalizeQuoteText(quote);
  if (!normalizedQuote || !isSafeHighlightQuote(quote)) {
    return undefined;
  }

  const matches = findQuote(normalizedQuote, pages, mode);
  if (matches.length !== 1) {
    return undefined;
  }

  const { page, indexed, start, end } = matches[0];
  // A substring of a signed number or the prefix of a longer value is
  // insufficient even if the letters and digits are otherwise identical.
  if (
    evidence &&
    ((/^\d/.test(normalizedQuote) &&
      /[+\-−\d.]$/.test(
        indexed.combined.slice(Math.max(0, start - 1), start),
      )) ||
      (/\d$/.test(normalizedQuote) &&
        /^(?:\d|[.,]\d|[%‰])/.test(indexed.combined.slice(end, end + 2))))
  )
    return undefined;

  const spanMatchRanges = new Map<
    number,
    { startInSpan: number; endInSpan: number }
  >();
  for (let cursor = start; cursor < end; cursor += 1) {
    const spanIndex = indexed.charToSpanIndex[cursor];
    if (typeof spanIndex !== "number" || spanIndex < 0) {
      continue;
    }
    const offsetInSpan = cursor - indexed.spanStartOffsets[spanIndex];
    const existing = spanMatchRanges.get(spanIndex);
    if (!existing) {
      spanMatchRanges.set(spanIndex, {
        startInSpan: offsetInSpan,
        endInSpan: offsetInSpan + 1,
      });
    } else {
      existing.endInSpan = Math.max(existing.endInSpan, offsetInSpan + 1);
    }
  }

  // Highlight matching ignores every hyphen, so ask the strict comparison how
  // the quote reads the line ends before saving the text.
  const { lineEndHyphens } = evidence
    ? matches[0]
    : (findQuote(evidenceQuoteKey(quote), [page], "evidence")[0] ?? {});
  const rawRects: number[][] = [];
  let matchedText = "";
  const addMatchedText = (text: string, spanIndex: number) => {
    const hyphen = lineEndHyphens?.get(spanIndex);
    matchedText +=
      hyphen === undefined ? `${text} ` : text.replace(TRAILING_HYPHEN, hyphen);
  };
  const firstSpanIndex = Math.min(...spanMatchRanges.keys());
  let startInFirstSpan = 0;
  for (const [spanIndex, range] of [...spanMatchRanges].sort(
    ([a], [b]) => a - b,
  )) {
    const span = page.spans[spanIndex];
    if (!span?.rect || span.rect.length !== 4) {
      continue;
    }
    const totalChars = evidence
      ? evidenceQuoteKey(span.text).length
      : span.normalizedText.length;
    if (totalChars <= 0) {
      continue;
    }

    const [x1, y1, x2, y2] = span.rect;
    const spanWidth = x2 - x1;

    if (spanWidth <= 0) {
      rawRects.push([x1, y1, x2, y2]);
      continue;
    }

    if (range.startInSpan === 0 && range.endInSpan >= totalChars) {
      rawRects.push([x1, y1, x2, y2]);
      addMatchedText(span.text, spanIndex);
    } else {
      const original = span.text.normalize(evidence ? "NFC" : "NFKC");
      const n2oMap = evidence
        ? Array.from(original.matchAll(/[^\s\u00ad]/g), (match) => match.index)
        : buildNormalizedToOriginalMap(original);
      const origLen = original.length;
      const origStart =
        range.startInSpan < n2oMap.length
          ? n2oMap[range.startInSpan]
          : n2oMap.length
            ? n2oMap[n2oMap.length - 1]
            : 0;
      if (spanIndex === firstSpanIndex) startInFirstSpan = origStart;
      const origEnd = evidence
        ? n2oMap[range.endInSpan - 1] + 1
        : range.endInSpan < n2oMap.length
          ? n2oMap[range.endInSpan]
          : origLen;
      const startFraction = origLen > 0 ? origStart / origLen : 0;
      const endFraction = origLen > 0 ? origEnd / origLen : 1;
      const newX1 = x1 + startFraction * spanWidth;
      const newX2 = x1 + endFraction * spanWidth;
      rawRects.push([newX1, y1, newX2, y2]);
      addMatchedText(original.slice(origStart, origEnd), spanIndex);
    }
  }

  const rects = mergeRectsOnSameLine(rawRects);

  if (!rects.length) {
    return undefined;
  }

  // Raw character offset of the match start within the page's span order.
  const charOffset =
    page.spans
      .slice(0, firstSpanIndex)
      .reduce((total, span) => total + span.text.length, 0) + startInFirstSpan;

  const localText = matchedText.replace(/\s+/g, " ").trim();
  if (evidence && evidenceQuoteKey(localText) !== normalizedQuote)
    return undefined;
  return {
    quote: localText || quote,
    normalizedQuote,
    pageIndex: page.pageIndex,
    pageLabel: page.pageLabel,
    rects,
    sortIndex: buildSortIndex(page.pageIndex, rects, {
      charOffset,
      pageHeight: page.height,
    }),
  };
}
