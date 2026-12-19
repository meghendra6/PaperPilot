import { readerLabel, tr } from "../ui/readerLocale";
import { snapshotDrawing } from "./drawingSnapshot";
import { type ChatDrawing, type Point } from "../message/chatDrawing";
import { drawingSvg, penPath } from "./drawingSvg";
import type { SceneControl } from "../message/vectorScene";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const drawingSources = new WeakMap<Element, string>();
const expandedDrawings = new WeakMap<Element, HTMLDialogElement>();

const expandedSource = new WeakMap<
  HTMLDialogElement,
  {
    figure: HTMLElement;
    key?: string;
    index: number;
    source?: string;
    release: () => void;
  }
>();

export function chatDrawingSnapshots(message: HTMLElement) {
  const transcript = message.closest("#chat-messages");
  const dialog = transcript && expandedDrawings.get(transcript);
  const expanded = dialog && expandedSource.get(dialog);
  const key = message.closest<HTMLElement>("[data-pp-transcript-key]")?.dataset
    .ppTranscriptKey;
  return (
    Array.from(message.querySelectorAll("figure.pp-drawing")) as Element[]
  )
    .filter((el) => drawingSources.has(el))
    .map((figure, index) => {
      const view =
        dialog &&
        expanded &&
        // Live replies can be shown before the transcript assigns a key.
        (figure === expanded.figure ||
          (key &&
            key === expanded.key &&
            index === expanded.index &&
            drawingSources.get(figure) === expanded.source))
          ? dialog
          : figure;
      return snapshotDrawing(view);
    });
}

export function clearExpandedChatDrawing(transcript: Element) {
  const dialog = expandedDrawings.get(transcript);
  if (!dialog) return;
  expandedDrawings.delete(transcript);
  expandedSource.get(dialog)?.release();
  dialog.close();
  dialog.remove();
}

// A completed response rebuilds the transcript even if the reader is
// annotating an older answer. Keep the dialog outside that replacement.
function mountDialog(figure: HTMLElement, dialog: HTMLDialogElement) {
  const transcript = figure.closest("#chat-messages");
  if (!transcript?.parentElement) {
    figure.append(dialog);
    return () => {
      dialog.close();
      dialog.remove();
    };
  }
  const wrapper = figure.closest<HTMLElement>("[data-pp-transcript-key]");
  const key = wrapper?.dataset.ppTranscriptKey;
  const index = Array.from(
    wrapper?.querySelectorAll("figure.pp-drawing") ?? [],
  ).indexOf(figure);
  const reconnect = () => {
    if (figure.isConnected || !key || index < 0) return;
    // Reconnect only the exact same illustration in the same stored turn.
    const wrappers = Array.from(
      transcript.querySelectorAll("[data-pp-transcript-key]"),
    ) as HTMLElement[];
    const current = wrappers.find(
      (node) => node.dataset.ppTranscriptKey === key,
    );
    const target = current?.querySelectorAll("figure.pp-drawing")[index];
    if (target && drawingSources.get(target) === drawingSources.get(figure))
      target.replaceWith(figure);
  };
  // Keep the original controls locked across a transcript window rebuild.
  const win = dialog.ownerDocument.defaultView;
  if (!win) throw new Error("Drawing window is unavailable.");
  const changes = new win.MutationObserver(reconnect);
  changes.observe(transcript, { childList: true, subtree: true });
  expandedSource.set(dialog, {
    figure,
    key,
    index,
    source: drawingSources.get(figure),
    release: () => {
      changes.disconnect();
      lockInline(figure, false);
    },
  });
  expandedDrawings.set(transcript, dialog);
  transcript.parentElement.append(dialog);
  return () => {
    if (expandedDrawings.get(transcript) !== dialog) return;
    clearExpandedChatDrawing(transcript);
    reconnect();
  };
}

function lockInline(figure: HTMLElement, locked: boolean) {
  const controls = figure.querySelectorAll<
    HTMLInputElement | HTMLButtonElement
  >(
    ":scope > .pp-drawing-controls input,:scope > .pp-drawing-bar button[data-turn]",
  );
  controls.forEach((el) => {
    el.disabled = locked;
  });
}

function control(doc: Document, name: string, action: () => void) {
  const button = doc.createElementNS(HTML_NS, "button") as HTMLButtonElement;
  button.type = "button";
  button.className = "pp-btn pp-btn--ghost";
  button.textContent = readerLabel(name);
  button.addEventListener("click", action);
  return button;
}

function addParameters(
  panel: HTMLElement,
  controls: SceneControl[],
  values: number[],
  update: (values: readonly number[]) => void,
) {
  const doc = panel.ownerDocument;
  const status = doc.createElementNS(HTML_NS, "div");
  status.setAttribute("role", "status");
  const inputs = controls.map((spec, index) => {
    const row = doc.createElementNS(HTML_NS, "label");
    const name = doc.createElementNS(HTML_NS, "span");
    const output = doc.createElementNS(HTML_NS, "span");
    const slider = doc.createElementNS(HTML_NS, "input") as HTMLInputElement;
    name.textContent = spec.label;
    slider.type = "range";
    slider.min = String(spec.min);
    slider.max = String(spec.max);
    slider.step = String(spec.step);
    slider.value = String(spec.initial);
    if (slider.valueAsNumber !== spec.initial) slider.step = "any";
    slider.setAttribute("aria-label", spec.label);
    const refresh = () => {
      const value = values[index];
      slider.value = String(value);
      output.textContent = spec.steps
        ? `${value}/${spec.steps.length} · ${spec.steps[value - 1]}`
        : String(value);
      slider.setAttribute("aria-valuetext", output.textContent);
    };
    slider.addEventListener("input", () => {
      if (slider.disabled) {
        refresh();
        return;
      }
      const next = values.slice();
      next[index] = slider.valueAsNumber;
      try {
        update(next);
        values[index] = next[index];
        status.textContent = "";
      } catch {
        status.textContent = tr(
          "This value is undefined. The previous view is still shown.",
          "이 값에서는 계산할 수 없어 이전 그림을 유지합니다.",
        );
      }
      refresh();
    });
    refresh();
    row.append(name, output, slider);
    panel.append(row);
    return { slider, refresh };
  });
  panel.append(status);
  return inputs;
}

function addDrawingView(
  root: HTMLElement,
  drawing: ChatDrawing,
  close?: () => void,
  initialAngle?: number,
  initialValues?: readonly number[],
) {
  const doc = root.ownerDocument;
  const controls = drawing.kind === "vector" ? drawing.controls : [];
  const values = initialValues?.slice() ?? controls.map((c) => c.initial);
  const { svg, turn, angle, update } = drawingSvg(
    doc,
    drawing,
    initialAngle,
    values,
  );
  const bar = doc.createElementNS(HTML_NS, "div");
  bar.className = "pp-drawing-bar";
  const heading = doc.createElementNS(HTML_NS, "span");
  heading.textContent =
    drawing.kind === "vector"
      ? controls.length
        ? "Interactive"
        : "Illustration"
      : drawing.kind === "tensor"
        ? "3D tensor"
        : drawing.kind === "flow"
          ? "Flow diagram"
          : "Sketch";
  heading.textContent = readerLabel(heading.textContent);
  bar.append(heading);
  const caption = doc.createElementNS(HTML_NS, close ? "p" : "figcaption");
  if (drawing.kind === "tensor") {
    const shape = doc.createElementNS(HTML_NS, "strong");
    shape.className = "pp-drawing-shape";
    shape.textContent = drawing.axes.join(" × ");
    caption.append(shape);
  }
  caption.append(drawing.caption);
  caption.className = "pp-drawing-caption";
  const stage = doc.createElementNS(HTML_NS, "div");
  stage.className = "pp-drawing-stage";
  stage.append(svg);
  root.append(bar, stage);
  const panel = doc.createElementNS(HTML_NS, "div");
  panel.className = "pp-drawing-controls";
  const sliders =
    update && controls.length
      ? addParameters(panel, controls, values, update)
      : [];
  if (sliders.length) root.append(panel);
  root.append(caption);
  const tensor = drawing.kind === "tensor";
  let penActive = false;
  const marks: SVGPathElement[] = [];
  const rotate = control(doc, "Rotate", () => turn(Math.PI / 8));
  if (tensor) {
    rotate.title = tr(
      "Drag the tensor or use the left and right arrow keys on this button",
      "텐서를 드래그하거나 이 버튼에서 좌우 방향키로 회전하세요.",
    );
    rotate.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      turn(event.key === "ArrowLeft" ? -Math.PI / 12 : Math.PI / 12);
    });
    rotate.setAttribute("data-turn", "true");
    bar.append(rotate);
  }
  if (close) {
    // Reader annotations live only in this expanded view. Keep the geometry
    // fixed while they exist so the marks stay aligned to the same tensor.
    const pen = control(doc, "Pen", () => {
      penActive = !penActive;
      sync();
    });
    const undo = control(doc, "Undo", () => {
      marks.pop()?.remove();
      sync();
    });
    const clear = control(doc, "Clear", () => {
      for (const mark of marks.splice(0)) mark.remove();
      sync();
    });
    const notice = doc.createElementNS(HTML_NS, "div");
    notice.className = "pp-drawing-notice";
    notice.setAttribute("role", "status");
    const sync = () => {
      pen.setAttribute("aria-pressed", String(penActive));
      undo.disabled = clear.disabled = !marks.length;
      rotate.disabled = penActive || !!marks.length;
      for (const { slider } of sliders) slider.disabled = rotate.disabled;
      notice.textContent =
        marks.length >= 100
          ? tr(
              "Pen limit reached. Undo or clear a stroke.",
              "펜 획수 제한에 도달했습니다. 실행을 취소하거나 지우세요.",
            )
          : marks.length || penActive
            ? tr(
                "Pen marks are temporary and disappear when you close this view.",
                "확대창을 닫으면 펜 표시가 사라집니다.",
              ) +
              (tensor || sliders.length
                ? tr(
                    " Clear marks and switch off Pen to change the view.",
                    " 그림을 조절하려면 표시를 지우고 펜을 끄세요.",
                  )
                : "")
            : tensor
              ? tr(
                  "Drag to rotate. Use Pen to mark this view.",
                  "드래그하면 회전합니다. 펜으로 그려 보세요.",
                )
              : tr(
                  "Use Pen to mark this view temporarily.",
                  "펜으로 그림 위에 임시 표시를 할 수 있습니다.",
                );
      svg.style.cursor = penActive
        ? "crosshair"
        : tensor && !marks.length
          ? "grab"
          : "default";
    };
    bar.append(pen, undo, clear, control(doc, "Close", close));
    root.append(notice);
    sync();
    let stroke: SVGPathElement | undefined;
    let points: Point[] = [];
    const write = (event: PointerEvent) => {
      const matrix = svg.getScreenCTM();
      if (!stroke || !matrix || points.length >= 512) return;
      const pointer = svg.createSVGPoint();
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      const p = pointer.matrixTransform(matrix.inverse());
      points.push([Number(p.x.toPrecision(7)), Number(p.y.toPrecision(7))]);
      stroke.setAttribute("d", penPath(points));
    };
    svg.addEventListener("pointerdown", (event) => {
      if (
        !penActive ||
        !event.isPrimary ||
        event.button !== 0 ||
        marks.length >= 100
      )
        return;
      svg.setPointerCapture(event.pointerId);
      points = [];
      stroke = doc.createElementNS("http://www.w3.org/2000/svg", "path");
      stroke.setAttribute("data-pp-pen", "");
      stroke.setAttribute("stroke", "var(--pp-draw-rose)");
      stroke.setAttribute("stroke-width", "2.3");
      stroke.setAttribute("vector-effect", "non-scaling-stroke");
      stroke.setAttribute("fill", "none");
      svg.append(stroke);
      marks.push(stroke);
      write(event);
      sync();
    });
    svg.addEventListener("pointermove", (event) => {
      if (stroke && svg.hasPointerCapture(event.pointerId)) write(event);
    });
    svg.addEventListener("lostpointercapture", () => {
      stroke = undefined;
    });
  } else {
    let opened: HTMLDialogElement | undefined;
    const expand = control(doc, "Expand", () => {
      if (opened?.open) {
        opened.querySelector<HTMLElement>(".pp-drawing-bar span")?.focus();
        return;
      }
      const transcript = root.closest("#chat-messages");
      // All follow-ups in the area window share one floating view.
      const previous = transcript
        ? expandedDrawings.get(transcript)
        : root
            .closest(".figure-body")
            ?.querySelector<HTMLDialogElement>("dialog.pp-drawing-large[open]");
      if (previous) {
        const source = expandedSource.get(previous);
        const wrapper = root.closest<HTMLElement>("[data-pp-transcript-key]");
        if (
          source?.key &&
          wrapper?.dataset.ppTranscriptKey === source.key &&
          wrapper.querySelectorAll("figure.pp-drawing")[source.index] ===
            root &&
          drawingSources.get(root) === source.source
        ) {
          previous.querySelector<HTMLElement>(".pp-drawing-bar span")?.focus();
          return;
        }
      }
      if (previous && doc.defaultView)
        previous.dispatchEvent(
          new doc.defaultView.Event("cancel", { cancelable: true }),
        );
      const dialog = doc.createElementNS(
        HTML_NS,
        "dialog",
      ) as HTMLDialogElement;
      dialog.className = "pp-drawing pp-drawing-large";
      dialog.setAttribute("aria-label", drawing.caption);
      const dismiss = () => {
        opened = undefined;
        lockInline(root, false);
        unmount();
        if (update && expanded.values.some((value, i) => value !== values[i])) {
          update(expanded.values);
          values.splice(0, values.length, ...expanded.values);
          for (const { refresh } of sliders) refresh();
        }
        if (tensor) turn(expanded.angle() - angle());
        expand.focus();
      };
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        dismiss();
      });
      const expanded = addDrawingView(
        dialog,
        drawing,
        dismiss,
        angle(),
        values,
      );
      const unmount = mountDialog(root, dialog);
      opened = dialog;
      lockInline(root, true);
      if (typeof dialog.show === "function") {
        makeMovable(dialog, dismiss);
        dialog.show();
      } else dialog.showModal();
    });
    expand.setAttribute("aria-haspopup", "dialog");
    bar.append(expand);
  }
  if (tensor) {
    let start: number | undefined;
    svg.style.cursor = "grab";
    svg.addEventListener("pointerdown", (event) => {
      if (rotate.disabled || !event.isPrimary || event.button !== 0) return;
      start = event.clientX;
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener("pointermove", (event) => {
      if (
        start === undefined ||
        !svg.hasPointerCapture(event.pointerId) ||
        rotate.disabled
      )
        return;
      turn(
        ((event.clientX - start) * Math.PI) /
          Math.max(1, svg.getBoundingClientRect().width),
      );
      start = event.clientX;
    });
    svg.addEventListener("lostpointercapture", () => {
      start = undefined;
    });
  }
  if (tensor || close) svg.style.touchAction = "none";
  return { angle, values };
}

export function renderChatDrawing(
  doc: Document,
  drawing: ChatDrawing,
  source: string,
) {
  const figure = doc.createElementNS(HTML_NS, "figure");
  drawingSources.set(figure, source);
  figure.className = "pp-drawing";
  addDrawingView(figure, drawing);
  return figure;
}

/** Keep the PDF interactive beside the drawing. The title works by pointer or keyboard. */
function makeMovable(dialog: HTMLDialogElement, dismiss: () => void) {
  const win = dialog.ownerDocument.defaultView;
  const grip = dialog.querySelector<HTMLElement>(".pp-drawing-bar span");
  if (!grip || !win) return;
  grip.tabIndex = 0;
  grip.textContent = "⠿ " + grip.textContent;
  grip.title = tr(
    "Drag or use arrow keys to move",
    "드래그하거나 방향키로 이동",
  );
  grip.setAttribute("aria-label", grip.title);
  dialog.classList.add("pp-drawing-floating");
  const move = (x: number, y: number) => {
    const bounds = dialog.getBoundingClientRect();
    dialog.style.left =
      Math.max(0, Math.min(x, win.innerWidth - bounds.width)) + "px";
    dialog.style.top =
      Math.max(0, Math.min(y, win.innerHeight - bounds.height)) + "px";
    dialog.style.right = "auto";
  };
  let offset: Point = [0, 0];
  grip.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const bounds = dialog.getBoundingClientRect();
    offset = [event.clientX - bounds.left, event.clientY - bounds.top];
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener("pointermove", (event) => {
    if (grip.hasPointerCapture(event.pointerId))
      move(event.clientX - offset[0], event.clientY - offset[1]);
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return;
    }
    if (event.target !== grip || !event.key.startsWith("Arrow")) return;
    event.preventDefault();
    event.stopPropagation();
    const r = dialog.getBoundingClientRect();
    move(
      r.left +
        (event.key === "ArrowLeft" ? -25 : event.key === "ArrowRight" ? 25 : 0),
      r.top +
        (event.key === "ArrowUp" ? -25 : event.key === "ArrowDown" ? 25 : 0),
    );
  });
}
