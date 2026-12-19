import { DialogHelper } from "zotero-plugin-toolkit";
import { readerLabel, tr } from "./readerLocale";
import { getString } from "../../utils/locale";
import { pluginStylesheetURL } from "../../utils/stylesheet";
import {
  figureElement as element,
  renderExplanation,
} from "../figureExplain/answerView";
import { figureWindowPosition } from "../figureExplain/explainMode";
import { waitForPDFRead } from "../tools/pdfReadDeadline";
import { PDF_READ_TIMEOUTS } from "../tools/paperWorkspaceContent";
import { FIGURE_LIMITS } from "../figureExplain/prompt";
import type {
  FigureFollowUp,
  FigureKind,
  FigureRegion,
  FigureTurn,
} from "../figureExplain/types";
import {
  explainFigure,
  prepareFigure,
  resolveFigureRegion,
  type FigureExplainResult,
  type FigureExplainTarget,
  type PreparedFigure,
} from "../figureExplain/workflow";

declare const IOUtils: any;

const ROOT_ID = "paperpilot-figure-window";
const windowTitle = () =>
  tr("Explain selection · Paper Pilot", "선택 영역 해설 · Paper Pilot");
const WINDOW_SIZE = { width: 500, height: 660 };
/** A request this soon after an abort may find the reservation still held. */
const RECENT_ABORT_MS = 60_000;
// Shared by every figure window: a window closed mid-run aborts a run that
// still holds the engine slot, so a reopened window waits for its release.
let lastFigureAbortAt = 0;
const RESERVATION_WAIT_MS = 15_000;

export type FigureExplainWindowState = {
  dialog: DialogHelper;
  target: FigureExplainTarget;
  request?: (target: FigureExplainTarget, force?: boolean) => void;
  dispose: () => void;
};

function button(doc: Document, label: string, className = "") {
  const node = element(doc, "button", readerLabel(label), className);
  node.type = "button";
  return node;
}

function errorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.trim() ||
    tr(
      "The figure explanation failed. Retry the request.",
      "선택 영역을 설명하지 못했습니다. 다시 시도해 주세요.",
    )
  );
}

function formatElapsed(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const STYLE = `
  :root { color-scheme: light dark; }
  html, body { width: 100%; height: 100%; margin: 0 !important; padding: 0 !important; overflow: hidden; }
  #${ROOT_ID} { box-sizing: border-box; width: 100%; height: 100%; display: flex; flex-direction: column;
    background: Canvas; color: CanvasText; font: 13px/1.55 system-ui, sans-serif; }
  #${ROOT_ID} * { box-sizing: border-box; }
  .figure-header { display: flex; align-items: flex-start; gap: 12px; padding: 16px 18px 10px; }
  .figure-heading { flex: 1; min-width: 0; }
  .figure-eyebrow { font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; color: GrayText; }
  h1 { margin: 2px 0 0; font-size: 20px; line-height: 1.25; overflow-wrap: anywhere; }
  .figure-meta { margin-top: 2px; font-size: 12px; color: GrayText; }
  .figure-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; overflow-wrap: anywhere; }
  .figure-preview { margin: 0 18px; padding: 8px; border-radius: 8px;
    border: 1px solid color-mix(in srgb, GrayText 35%, transparent);
    background: color-mix(in srgb, CanvasText 4%, Canvas); }
  .figure-preview img { display: block; max-width: 100%; max-height: 200px; margin: 0 auto;
    object-fit: contain; background: #fff; border-radius: 4px; }
  .figure-preview figcaption { margin-top: 6px; font-size: 12px; color: GrayText; overflow: hidden;
    display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
  .figure-preview figcaption:empty { display: none; }
  .figure-no-image { margin: 0; font-size: 12px; color: GrayText; }
  .figure-status { display: flex; align-items: center; gap: 8px; margin: 0 18px 10px; padding: 7px 10px;
    max-height: 35%; overflow-y: auto;
    border-radius: 6px; font-size: 12px; background: color-mix(in srgb, Highlight 10%, Canvas); }
  .figure-status[hidden] { display: none; }
  .figure-status--error { background: color-mix(in srgb, #d70022 14%, Canvas); }
  .figure-status-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .figure-elapsed { color: GrayText; font-variant-numeric: tabular-nums; }
  .figure-spinner { flex: none; width: 10px; height: 10px; border-radius: 50%;
    border: 2px solid Highlight; border-right-color: transparent; animation: figure-spin 0.9s linear infinite; }
  .figure-status:not(.is-running) .figure-spinner { display: none; }
  @keyframes figure-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .figure-spinner { animation: none; border-right-color: Highlight; } }
  .figure-body { padding: 2px 18px 16px; }
  .figure-body article + article { margin-top: 18px; border-top: 1px solid color-mix(in srgb, GrayText 30%, transparent); }
  .figure-question { font-size: 14px; }
  .figure-composer { display: flex; gap: 8px; align-items: center; padding: 0 18px 10px; }
  .figure-composer[hidden] { display: none; }
  .figure-composer textarea { flex: 1; min-width: 0; resize: none; font: inherit; padding: 6px 8px;
    border: 1px solid GrayText; border-radius: 5px; background: Field; color: FieldText; }
  .figure-composer textarea::placeholder { color: color-mix(in srgb, FieldText 70%, Field); opacity: 1; }
  .figure-composer button { padding: 6px 12px; }
  button:disabled { color: GrayText; cursor: default; }
  h2 { margin: 14px 0 4px; font-size: 15px; line-height: 1.35; }
  .figure-summary { margin: 0; font-size: 14px; }
  h3 { margin: 16px 0 4px; font-size: 11px; font-weight: 600; letter-spacing: 0.05em;
    text-transform: uppercase; color: GrayText; }
  p { margin: 0; }
  ul, ol { margin: 0; padding-left: 18px; }
  li { margin: 4px 0; }
  /* A 500px area window is already narrower than the main reader. */
  #${ROOT_ID} dialog.pp-drawing-floating { width: 94vw; }
  .figure-body .katex { display: inline-block; max-width: 100%; overflow-x: auto; vertical-align: middle; }
  .figure-body .katex-display { display: block; text-align: center; margin-block: 5px; }
  .figure-body .katex-display > .katex { display: block; }
  .figure-points li > div { min-width: 0; }
  .figure-passage { display: block; margin-top: 3px; font-size: 11px; color: GrayText; }
  button.figure-passage { color: LinkText; }
  .figure-suggestions { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 18px 6px; }
  .figure-suggestions[hidden] { display: none; }
  .figure-suggestions button { padding: 3px 8px; border-color: color-mix(in srgb, GrayText 45%, transparent); }
  .figure-points { list-style: none; padding: 0; }
  .figure-points li { display: flex; align-items: baseline; gap: 8px; }
  .figure-basis { flex: none; min-width: 64px; padding: 0 6px; border: 1px solid; border-radius: 999px;
    font-size: 10px; font-weight: 600; line-height: 16px; letter-spacing: 0.03em; text-align: center;
    text-transform: uppercase; }
  .figure-basis--visual { border-color: Highlight; background: color-mix(in srgb, Highlight 16%, Canvas); }
  .figure-basis--paper-text { border-color: color-mix(in srgb, CanvasText 45%, transparent); }
  .figure-basis--inference { border-style: dashed; border-color: GrayText; color: GrayText; }
  .figure-footer { display: flex; align-items: center; gap: 10px; padding: 9px 18px;
    border-top: 1px solid color-mix(in srgb, GrayText 30%, transparent); font-size: 11px; color: GrayText; }
  .figure-footer-text { flex: 1; min-width: 0; }
  button { appearance: none; font: inherit; font-size: 12px; cursor: pointer; padding: 3px 10px;
    background: ButtonFace; color: ButtonText; border: 1px solid GrayText; border-radius: 5px; }
  button:hover:not(:disabled) { border-color: Highlight; }
  button:active:not(:disabled) { background: Highlight; color: HighlightText; }
  button:focus-visible, textarea:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
  button[hidden] { display: none; }
`;

function mountFigureWindow(state: FigureExplainWindowState) {
  const KIND_LABELS: Record<FigureKind, string> = {
    table: tr("Table", "표"),
    chart: tr("Chart", "그래프"),
    diagram: tr("Diagram", "도식"),
    image: tr("Image", "이미지"),
    equation: tr("Equation", "수식"),
    other: tr("Page area", "페이지 영역"),
  };

  const win = state.dialog.window;
  const doc = win.document;
  const root = doc.getElementById(ROOT_ID);
  if (
    !root ||
    addon.data.shuttingDown ||
    addon.data.figureExplainWindow !== state
  ) {
    win.close();
    return;
  }
  // Own document, like the dictionary: reader popup lifecycles never apply.
  doc.body.replaceChildren(root);
  const style = element(doc, "style");
  style.textContent = STYLE;
  const paneStyle = element(doc, "link");
  paneStyle.rel = "stylesheet";
  paneStyle.href = pluginStylesheetURL("zoteroPane.css");
  doc.head.append(paneStyle, style);

  const heading = element(doc, "h1", tr("Selected area", "선택 영역"));
  const meta = element(doc, "div", "", "figure-meta");
  const headingGroup = element(doc, "div", "", "figure-heading");
  headingGroup.append(
    element(
      doc,
      "div",
      tr("Paper Pilot · Explain selection", "Paper Pilot · 선택 영역 해설"),
      "figure-eyebrow",
    ),
    heading,
    meta,
  );
  const close = button(doc, "Close");
  close.addEventListener("click", () => win.close());
  const header = element(doc, "header", "", "figure-header");
  header.append(headingGroup, close);

  const preview = element(doc, "figure", "", "figure-preview");
  const image = element(doc, "img");
  image.alt = tr("The selected area of the PDF page", "선택한 PDF 영역");
  const caption = element(doc, "figcaption");
  preview.hidden = true;

  const status = element(doc, "div", "", "figure-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-atomic", "false");
  const spinner = element(doc, "span", "", "figure-spinner");
  const statusText = element(doc, "span", "", "figure-status-text");
  // The counter changes every second; announcing it would talk over the
  // status text, so it stays visual only.
  const elapsed = element(doc, "span", "", "figure-elapsed");
  elapsed.setAttribute("aria-hidden", "true");
  const stop = button(doc, "Stop");
  const retry = button(doc, "Retry");
  status.append(spinner, statusText, elapsed, stop, retry);

  const body = element(doc, "div", "", "figure-body");
  body.setAttribute("aria-live", "polite");
  // Keep Stop reachable even when a long answer is scrolled to the bottom.
  const scroll = element(doc, "main", "", "figure-scroll");
  scroll.append(preview, body);
  const composer = element(doc, "div", "", "figure-composer");
  composer.hidden = true;
  const input = element(doc, "textarea");
  input.rows = 2;
  input.maxLength = FIGURE_LIMITS.question;
  input.placeholder = tr(
    "Ask about this selection…",
    "이 영역에 대해 질문하세요…",
  );
  input.setAttribute(
    "aria-label",
    tr("Follow-up question about this selection", "선택 영역에 대한 추가 질문"),
  );
  const ask = button(doc, tr("Ask", "질문"));
  ask.title = tr(
    "Send with Enter. Shift+Enter adds a line.",
    "Enter로 전송하고 Shift+Enter로 줄을 바꿉니다.",
  );
  composer.append(input, ask);
  const footerText = element(doc, "div", "", "figure-footer-text");
  const regenerate = button(doc, tr("Regenerate", "다시 생성"));
  regenerate.title = tr(
    "Start a fresh explanation and clear follow-up questions",
    "추가 질문을 지우고 설명을 새로 만듭니다.",
  );
  const footer = element(doc, "footer", "", "figure-footer");
  footer.append(footerText, regenerate);
  const suggestions = element(doc, "div", "", "figure-suggestions");
  suggestions.hidden = true;
  root.replaceChildren(header, scroll, status, suggestions, composer, footer);

  let discussion:
    | {
        region: FigureRegion;
        prepared: PreparedFigure;
        initial: FigureExplainResult;
        recent: FigureTurn[];
      }
    | undefined;
  const syncAsk = () => {
    ask.disabled = input.readOnly || !input.value.trim();
    suggestions.hidden = !discussion || input.readOnly || Boolean(input.value);
  };
  for (const [label, question] of [
    [
      tr("Step by step", "단계별 풀이"),
      tr(
        "Walk through the selected area step by step. Explain the notation and intermediate steps in the paper’s terms.",
        "논문의 표기법에 맞춰 선택한 부분을 중간 과정까지 단계별로 설명해 주세요.",
      ),
    ],
    [
      "Example",
      tr(
        "Show a small worked example. Clearly label hypothetical values and distinguish them from reported results.",
        "간단한 예시를 풀어 주세요. 가정한 값과 논문에 보고된 결과를 구분해 주세요.",
      ),
    ],
    [
      "Draw",
      tr(
        "Draw an illustration to explain this selection. Explain what to look for and mark any assumptions.",
        "이 부분을 그림으로 설명해 주세요. 무엇에 주목해야 하는지 알려 주고 가정은 따로 표시해 주세요.",
      ),
    ],
  ]) {
    const suggestion = button(doc, label);
    suggestion.title = question;
    suggestion.addEventListener("click", () => {
      if (input.readOnly || input.value || !discussion) return;
      input.value = question;
      input.focus();
      syncAsk();
    });
    suggestions.append(suggestion);
  }
  input.addEventListener("input", syncAsk);
  let active = true;
  let generation = 0;
  let controller: AbortController | undefined;
  let running: Promise<void> = Promise.resolve();
  let inFlight = false;
  let startedGeneration = 0;
  const abortCurrent = () => {
    if (controller && !controller.signal.aborted) {
      lastFigureAbortAt = Date.now();
      controller.abort();
    }
  };
  let imageURL: string | undefined;
  let timer: ReturnType<typeof win.setInterval> | undefined;

  const releaseImage = () => {
    if (imageURL) win.URL.revokeObjectURL(imageURL);
    imageURL = undefined;
  };
  const stopTimer = () => {
    if (timer !== undefined) win.clearInterval(timer);
    timer = undefined;
  };
  const setStatus = (
    text: string,
    mode: "running" | "idle" | "error" = "running",
  ) => {
    status.hidden = false;
    status.classList.toggle("is-running", mode === "running");
    status.classList.toggle("figure-status--error", mode === "error");
    statusText.textContent = text;
    stop.hidden = mode !== "running";
    retry.hidden = mode === "running" || Boolean(discussion);
    if (mode !== "running") {
      stopTimer();
      elapsed.textContent = "";
    }
  };
  const startTimer = () => {
    stopTimer();
    const startedAt = Date.now();
    elapsed.textContent = formatElapsed(0);
    timer = win.setInterval(() => {
      elapsed.textContent = formatElapsed(Date.now() - startedAt);
    }, 1000);
  };

  const showRegion = (region: FigureRegion) => {
    meta.textContent = tr(`Page ${region.pageLabel}`, `${region.pageLabel}쪽`);
  };
  const showPrepared = async (
    prepared: PreparedFigure,
    isCurrent: () => boolean,
    signal: AbortSignal,
  ) => {
    caption.textContent = prepared.hints.caption
      ? tr("Nearby text", "주변 텍스트") + ` · ${prepared.hints.caption}`
      : "";
    releaseImage();
    preview.hidden = false;
    if (!prepared.imagePath) {
      preview.replaceChildren(
        element(
          doc,
          "p",
          tr(
            "Zotero has no image of this area yet. The explanation uses the caption and page text only.",
            "Zotero에 이 영역의 이미지가 아직 없어 캡션과 본문만으로 설명합니다.",
          ),
          "figure-no-image",
        ),
        caption,
      );
      return;
    }
    try {
      const bytes = await waitForPDFRead<Uint8Array<ArrayBuffer>>(
        () => IOUtils.read(prepared.imagePath),
        {
          signal,
          timeoutMs: PDF_READ_TIMEOUTS.stageMs,
          stage: "Reading the image preview",
        },
      );
      if (!isCurrent()) return;
      const blob = new win.Blob([new win.Uint8Array(bytes)], {
        type: "image/png",
      });
      const url = win.URL.createObjectURL(blob);
      imageURL = url;
      image.src = url;
      preview.replaceChildren(image, caption);
    } catch (error) {
      if (!isCurrent() || signal.aborted) return;
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
      preview.replaceChildren(caption);
    }
  };
  const showResult = (
    region: FigureRegion,
    prepared: PreparedFigure,
    result: FigureExplainResult,
    question?: string,
  ) => {
    const { explanation } = result;
    const article = renderExplanation(doc, result, question);
    if (question && discussion) {
      discussion.recent.push({ question, answer: explanation });
      if (discussion.recent.length > FIGURE_LIMITS.recentTurns) {
        discussion.recent.shift();
        body.children[1]?.remove();
      }
      body.append(article);
      article.scrollIntoView({ block: "start" });
      input.value = "";
      input.focus();
    } else {
      discussion = { region, prepared, initial: result, recent: [] };
      const kind = KIND_LABELS[explanation.kind];
      const title =
        explanation.kind === "equation" && explanation.label.startsWith("(")
          ? `${kind} ${explanation.label}`
          : explanation.label || kind;
      heading.textContent = title;
      meta.textContent =
        tr(`Page ${region.pageLabel}`, `${region.pageLabel}쪽`) +
        (title.startsWith(kind) ? "" : ` · ${kind}`);
      doc.title = `${title} · ${windowTitle()}`;
      if (explanation.kind === "equation") caption.textContent = "";
      body.replaceChildren(article);
      scroll.scrollTop = 0;
    }
    status.hidden = true;
    stopTimer();
    footerText.textContent = [
      result.engineLabel,
      result.hasImage
        ? tr("Image supplied", "이미지 포함")
        : tr("Text only", "텍스트만 사용"),
      question
        ? tr(
            `Last ${FIGURE_LIMITS.recentTurns} questions only`,
            `최근 질문 ${FIGURE_LIMITS.recentTurns}개만 포함`,
          )
        : result.cached
          ? tr("Reused from this session", "이 세션의 설명 재사용")
          : tr("Not in chat history", "채팅 기록에 저장 안 함"),
    ].join(" · ");
    composer.hidden = false;
  };

  const execute = async (
    current: number,
    target: FigureExplainTarget,
    signal: AbortSignal,
    force: boolean,
    followUp?: FigureFollowUp,
  ) => {
    const isCurrent = () => active && current === generation;
    let stopFailed = false;
    inFlight = true;
    setStatus(tr("Reading the selected area…", "선택 영역을 읽는 중…"));
    startTimer();
    try {
      // A follow-up stays bound to the original selection, even if the
      // active reader changes. The workflow rechecks its revision.
      const prior = followUp ? discussion : undefined;
      const region =
        prior?.region ?? (await resolveFigureRegion(target, signal));
      if (!isCurrent()) return;
      if (signal.aborted) throw new Error(tr("Stopped.", "중지했습니다."));
      if (!prior) showRegion(region);
      const prepared = prior?.prepared ?? (await prepareFigure(region, signal));
      if (!isCurrent()) return;
      if (!followUp) await showPrepared(prepared, isCurrent, signal);
      if (signal.aborted) throw new Error(tr("Stopped.", "중지했습니다."));
      const result = await explainFigure({
        region,
        prepared,
        force,
        followUp,
        reservationWaitMs:
          Date.now() - lastFigureAbortAt < RECENT_ABORT_MS
            ? RESERVATION_WAIT_MS
            : 0,
        signal,
        onStatus: (text) => {
          if (isCurrent() && !signal.aborted && inFlight && !stopFailed)
            setStatus(text);
        },
        onStopFailed: (text) => {
          if (!isCurrent()) return;
          stopFailed = true;
          setStatus(text, "error");
        },
      });
      // A result that lands after Stop must not replace the stopped state.
      if (isCurrent() && !stopFailed) {
        if (signal.aborted) setStatus(tr("Stopped.", "중지했습니다."), "idle");
        else showResult(region, prepared, result, followUp?.question);
      }
    } catch (error) {
      if (!isCurrent() || stopFailed) return;
      if (signal.aborted) setStatus(tr("Stopped.", "중지했습니다."), "idle");
      else setStatus(errorMessage(error), "error");
    } finally {
      inFlight = false;
      if (isCurrent()) {
        controller = undefined;
        input.readOnly = false;
        syncAsk();
        regenerate.hidden = !discussion;
      }
    }
  };

  const resetView = () => {
    discussion = undefined;
    composer.hidden = suggestions.hidden = true;
    input.value = "";
    heading.textContent = tr("Selected area", "선택 영역");
    meta.textContent = "";
    doc.title = windowTitle();
    preview.hidden = true;
    releaseImage();
    body.replaceChildren();
    footerText.textContent = "";
    regenerate.hidden = true;
    stop.disabled = false;
    setStatus(
      inFlight
        ? tr("Stopping the previous explanation…", "이전 해설을 중지하는 중…")
        : tr("Reading the selected area…", "선택 영역을 읽는 중…"),
    );
  };

  // A new request stops the previous run and waits for its cleanup, because
  // the engine slot for the paper stays reserved until then.
  const request = (
    target: FigureExplainTarget,
    force = false,
    followUp?: FigureFollowUp,
  ) => {
    state.target = target;
    const current = ++generation;
    abortCurrent();
    if (followUp) {
      input.readOnly = true;
      syncAsk();
      regenerate.hidden = true;
      stop.disabled = false;
    } else resetView();
    const previous = running;
    running = previous
      .then(async () => {
        if (!active || current !== generation) return;
        // The add-on sandbox has no AbortController; the window provides one.
        const run = new win.AbortController();
        controller = run;
        startedGeneration = current;
        await execute(current, target, run.signal, force, followUp);
      })
      .catch((error) =>
        Zotero.logError(
          error instanceof Error ? error : new Error(String(error)),
        ),
      );
  };

  const submitQuestion = () => {
    const question = input.value.trim();
    if (!question || !discussion || input.readOnly || !active) return;
    request(state.target, false, {
      question,
      initial: discussion.initial.explanation,
      sourceKey: discussion.initial.sourceKey,
      recent: discussion.recent,
    });
  };
  ask.addEventListener("click", submitQuestion);
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submitQuestion();
  });

  stop.addEventListener("click", () => {
    abortCurrent();
    if (startedGeneration !== generation) {
      // The request still waits for the previous run; never start it.
      generation++;
      setStatus(tr("Stopped.", "중지했습니다."), "idle");
      return;
    }
    stop.disabled = true;
    statusText.textContent = tr("Stopping…", "중지 중…");
  });
  const retryCurrent = () => request(state.target, true);
  retry.addEventListener("click", retryCurrent);
  regenerate.addEventListener("click", retryCurrent);

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !doc.querySelector("dialog[open]")
    ) {
      event.preventDefault();
      win.close();
    }
  };
  doc.addEventListener("keydown", onKeyDown);
  state.dispose = () => {
    if (!active) return;
    active = false;
    generation++;
    abortCurrent();
    stopTimer();
    releaseImage();
    doc.removeEventListener("keydown", onKeyDown);
    state.request = undefined;
    if (addon.data.figureExplainWindow === state)
      addon.data.figureExplainWindow = undefined;
  };
  state.request = request;
  win.resizeTo(WINDOW_SIZE.width, WINDOW_SIZE.height);
  const position = windowPosition();
  if (position) win.moveTo(position.left, position.top);
  state.request(state.target);
  close.focus();
}

function windowPosition() {
  const main = Zotero.getMainWindow();
  if (!main?.screen) return undefined;
  return figureWindowPosition(main, WINDOW_SIZE, main.screen);
}

/** A modeless Zotero window; closing it stops the run it started. */
export function openFigureExplainPopup(target: FigureExplainTarget) {
  if (addon.data.shuttingDown) return;
  const existing = addon.data.figureExplainWindow;
  if (existing && !existing.dialog.window.closed && existing.request) {
    existing.request(target);
    existing.dialog.window.focus();
    return;
  }
  existing?.dispose();
  const dialog = new DialogHelper(1, 1).addCell(0, 0, {
    tag: "div",
    namespace: "html",
    id: ROOT_ID,
    attributes: { "aria-label": windowTitle() },
  });
  const state: FigureExplainWindowState = {
    dialog,
    target,
    dispose: () => {
      if (addon.data.figureExplainWindow === state)
        addon.data.figureExplainWindow = undefined;
    },
  };
  addon.data.figureExplainWindow = state;
  try {
    dialog
      .setDialogData({
        loadCallback: () => mountFigureWindow(state),
        beforeUnloadCallback: () => state.dispose(),
        unloadCallback: () => state.dispose(),
      })
      .open(windowTitle(), {
        ...WINDOW_SIZE,
        ...(windowPosition() ?? {}),
        centerscreen: !windowPosition(),
        resizable: true,
        fitContent: false,
        noDialogMode: false,
        alwaysRaised: false,
      });
  } catch (error) {
    state.dispose();
    throw error;
  }
}

function openSafely(target: FigureExplainTarget) {
  try {
    openFigureExplainPopup(target);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
    Zotero.alert(
      Zotero.getMainWindow(),
      windowTitle(),
      tr(
        "Paper Pilot could not open the figure explanation window.",
        "선택 영역 해설 창을 열지 못했습니다.",
      ),
    );
  }
}

/**
 * Opens or reuses the window from a fresh main-thread task. Reader menus run
 * their commands from a timer in the reader iframe, and opening a chrome
 * window from that task crashed Zotero 10.0.6 (native SIGSEGV).
 */
export function showFigureExplanation(target: FigureExplainTarget) {
  const threads = (globalThis as { Services?: any }).Services?.tm;
  if (typeof threads?.dispatchToMainThread === "function")
    threads.dispatchToMainThread(() => openSafely(target));
  else setTimeout(() => openSafely(target), 0);
}

/** A compact button for area-annotation cards in the reader sidebar. */
export function buildFigureExplainButton(
  doc: Document,
  target: FigureExplainTarget,
) {
  const node = element(
    doc,
    "button",
    tr(getString("figure-explain-button"), "해설"),
    "pp-annotation-explain",
  );
  node.type = "button";
  node.title = tr(
    getString("figure-explain-button-hint"),
    "그림, 표 또는 수식 해설",
  );
  node.setAttribute("aria-haspopup", "dialog");
  // The sidebar card selects its annotation on click; keep that selection.
  const swallow = (event: Event) => event.stopPropagation();
  node.addEventListener("mousedown", swallow);
  node.addEventListener("pointerdown", swallow);
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    event.preventDefault();
    // Open readers keep this button after the add-on is disabled.
    if (typeof addon === "undefined" || !addon.data.alive) return;
    showFigureExplanation(target);
  });
  return node;
}

export function closeFigureExplainPopups() {
  const state = addon.data.figureExplainWindow;
  state?.dispose();
  if (state && !state.dialog.window.closed) state.dialog.window.close();
}
