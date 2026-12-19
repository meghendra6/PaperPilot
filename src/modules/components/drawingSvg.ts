import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  type ChatDrawing,
  type Ink,
  type Mark,
  type Point,
} from "../message/chatDrawing";
import type { VectorNode } from "../message/vectorScene";

const SVG = "http://www.w3.org/2000/svg";
const paint = (color: Ink) => `var(--pp-draw-${color})`;

// The caller chooses every element name and attribute. Model strings are
// only assigned to text nodes or used as a plain accessible description.
function add<K extends keyof SVGElementTagNameMap>(
  parent: SVGElement,
  name: K,
  attributes: Record<string, string | number>,
) {
  const node = parent.ownerDocument.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes))
    node.setAttribute(key, String(value));
  parent.appendChild(node);
  return node;
}

function estimate(text: string) {
  return Array.from(text).reduce(
    (sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 14 : 8),
    0,
  );
}

function label(
  svg: SVGElement,
  [x, y]: Point,
  text: string,
  color: Ink,
  width = 300,
) {
  if (!text) return;
  const length = Math.min(width, estimate(text));
  const margin = length / 2 + 5;
  const node = add(svg, "text", {
    x: Math.max(margin, Math.min(BOARD_WIDTH - margin, x)),
    y,
    "text-anchor": "middle",
    "dominant-baseline": "central",
    fill: paint(color),
    "font-size": 14,
    "font-weight": 550,
    ...(estimate(text) > width
      ? { textLength: width, lengthAdjust: "spacingAndGlyphs" }
      : {}),
  });
  node.textContent = text;
}

function line(
  svg: SVGElement,
  [x1, y1]: Point,
  [x2, y2]: Point,
  color: Ink,
  width = 1.7,
) {
  return add(svg, "line", {
    x1,
    y1,
    x2,
    y2,
    stroke: paint(color),
    "stroke-width": width,
  });
}

// Round the joins of the pen stroke without allowing path syntax as input.
export function penPath(points: Point[]) {
  let path = "M" + points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i],
      [nx, ny] = points[i + 1];
    path += ` Q${x},${y} ${(x + nx) / 2},${(y + ny) / 2}`;
  }
  return path + " L" + points[points.length - 1];
}

function drawMark(svg: SVGElement, mark: Mark) {
  const { kind, color } = mark;
  const ink = paint(color);
  switch (kind) {
    case "text":
      label(
        svg,
        [mark.at[0], Math.max(9, Math.min(BOARD_HEIGHT - 9, mark.at[1]))],
        mark.label,
        color,
      );
      return;
    case "dot":
      add(svg, "circle", { cx: mark.at[0], cy: mark.at[1], r: 3.6, fill: ink });
      return;
    case "box":
    case "oval": {
      const [x, y] = mark.at;
      const [width, height] = mark.size;
      const cx = x + width / 2,
        cy = y + height / 2;
      const style = {
        fill: ink,
        "fill-opacity": 0.1,
        stroke: ink,
        "stroke-width": 1.5,
      };
      if (kind === "box")
        add(svg, "rect", {
          x,
          y,
          width,
          height,
          rx: Math.min(8, height / 4),
          ...style,
        });
      else
        add(svg, "ellipse", {
          cx,
          cy,
          rx: width / 2,
          ry: height / 2,
          ...style,
        });
      label(svg, [cx, cy], mark.label, color, Math.max(1, width - 10));
      return;
    }
    case "area":
      add(svg, "polygon", {
        points: mark.points.join(" "),
        fill: ink,
        "fill-opacity": 0.18,
      });
      return;
    case "stroke":
      add(svg, "path", {
        d: penPath(mark.points),
        stroke: ink,
        "stroke-width": 2.6,
        fill: "none",
      });
      return;
    default: {
      const [from, to] = mark.points;
      const shaft = line(svg, from, to, color);
      if (kind === "dash") shaft.setAttribute("stroke-dasharray", "4 4");
      if (kind === "arrow") {
        const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
        for (const side of [-0.48, 0.48]) {
          line(
            svg,
            to,
            [
              to[0] - 7 * Math.cos(angle + side),
              to[1] - 7 * Math.sin(angle + side),
            ],
            color,
          );
        }
      }
    }
  }
}

function flowMarks(steps: string[]) {
  const marks: Mark[] = [];
  const across =
    steps.length <= 3 &&
    steps.every((step) => estimate(step) <= (steps.length === 3 ? 76 : 120));
  const colors: Ink[] = ["blue", "teal", "violet", "amber", "rose", "ink"];
  const stride = across ? 320 / steps.length : 46;
  const width = across ? stride - 22 : 242;
  const height = across ? 44 : 30;
  steps.forEach((text, i) => {
    const x = across ? i * stride + 11 : 39;
    const y = across ? 18 : i * stride + 8;
    if (i > 0)
      marks.push({
        kind: "arrow",
        color: "ink",
        points: across
          ? [
              [x - 19, y + 22],
              [x - 4, y + 22],
            ]
          : [
              [160, y - 13],
              [160, y - 3],
            ],
      });
    marks.push({
      kind: "box",
      color: colors[i],
      at: [x, y],
      size: [width, height],
      label: text,
    });
  });
  return { marks, height: across ? 80 : steps.length * stride };
}

type Vertex = [number, number, number];

/** Orthographic projection of the three visible faces. Axes are in tensor
 * order (depth, height, width). Geometry is schematic, independent of sizes. */
function tensor(svg: SVGSVGElement, axes: string[], angle: number) {
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const project = ([z, y, x]: Vertex): Point => [
    175 + 65 * x * cos + 39 * z * sin,
    83 + 40 * y + 0.47 * (65 * x * sin - 39 * z * cos),
  ];
  const near: Vertex = [cos >= 0 ? -1 : 1, -1, sin >= 0 ? 1 : -1];
  const colors: Ink[] = ["teal", "amber", "blue"];
  const faces = add(svg, "g", {});
  for (const fixed of [0, 1, 2]) {
    const a = (fixed + 1) % 3,
      b = (fixed + 2) % 3;
    const corner = (u: number, v: number) => {
      const xyz: Vertex = [...near];
      xyz[a] = u;
      xyz[b] = v;
      return project(xyz);
    };
    const color = colors[fixed];
    add(faces, "polygon", {
      points: [corner(-1, -1), corner(-1, 1), corner(1, 1), corner(1, -1)].join(
        " ",
      ),
      fill: paint(color),
      "fill-opacity": fixed === 1 ? 0.16 : 0.25,
      stroke: paint(color),
      "stroke-width": 1.4,
    });
    // Small integer dimensions use exact cell counts. Large and symbolic
    // dimensions have no tick marks implying a specific number of entries.
    for (const axis of [a, b]) {
      const count = /^[2-8]$/.test(axes[axis]) ? Number(axes[axis]) : 0;
      for (let i = 1; i < count; i++) {
        const t = (2 * i) / count - 1;
        const start = axis === a ? corner(t, -1) : corner(-1, t);
        const end = axis === a ? corner(t, 1) : corner(1, t);
        line(faces, start, end, color, 0.85).setAttribute("opacity", "0.65");
      }
    }
  }

  // Each leader tracks the midpoint of an edge as the tensor turns.
  const leftX = cos >= 0 ? -1 : 1;
  const leftZ = sin >= 0 ? -1 : 1;
  const height = project([leftZ, 0, leftX]);
  const depth = project([0, 1, near[2]]);
  const width = project([near[0], 1, 0]);
  function axis(
    index: number,
    point: Point,
    end: Point,
    at: Point,
    max: number,
  ) {
    const color = colors[index];
    line(svg, point, end, color, 1.25);
    add(svg, "circle", {
      cx: point[0],
      cy: point[1],
      r: 3,
      fill: paint(color),
    });
    label(svg, at, axes[index], color, max);
  }
  axis(1, height, [78, height[1]], [40, height[1]], 66);
  const left = depth[0] < width[0] ? 0 : 2;
  axis(left, left === 0 ? depth : width, [98, 174], [98, 188], 119);
  axis(2 - left, left === 0 ? width : depth, [244, 174], [244, 188], 119);
}

// Each mounted drawing owns its paint servers, including an expanded copy.
let sceneSerial = 0;
function vectorLayer(doc: Document, node: VectorNode): SVGElement {
  const el = doc.createElementNS(SVG, node.name);
  for (const [key, value] of node.attrs) el.setAttribute(key, value);
  for (const child of node.children)
    el.append(typeof child === "string" ? child : vectorLayer(doc, child));
  return el;
}

export function drawingSvg(
  doc: Document,
  drawing: ChatDrawing,
  initialAngle = Math.PI / 6,
  initialValues?: readonly number[],
) {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("stroke-linecap", "round");
  let description = drawing.caption;
  let height = BOARD_HEIGHT;
  let angle = initialAngle;
  function turn(delta: number) {
    if (drawing.kind !== "tensor") return;
    angle += delta;
    svg.replaceChildren();
    tensor(svg, drawing.axes, angle);
  }
  if (drawing.kind === "vector") {
    const prefix = `pp-scene-${++sceneSerial}-`;
    svg.setAttribute("viewBox", drawing.viewBox);
    svg.setAttribute("aria-label", drawing.caption);
    svg.setAttribute("class", "pp-vector-scene");
    function update(values: readonly number[]) {
      if (drawing.kind === "vector")
        svg.replaceChildren(vectorLayer(doc, drawing.frame(values, prefix)));
    }
    update(initialValues ?? drawing.controls.map((c) => c.initial));
    return { svg, turn, angle: () => angle, update };
  }
  if (drawing.kind === "tensor") {
    description += " · " + drawing.axes.join(" × ");
    height = 204;
    turn(0);
  } else {
    const scene =
      drawing.kind === "flow"
        ? flowMarks(drawing.steps)
        : { marks: drawing.marks, height };
    height = scene.height;
    for (const mark of scene.marks) drawMark(svg, mark);
    if (drawing.kind === "flow")
      description += " · " + drawing.steps.join(" → ");
  }
  svg.setAttribute("viewBox", `-2 -2 ${BOARD_WIDTH + 4} ${height + 4}`);
  svg.setAttribute("aria-label", description);
  return { svg, turn, angle: () => angle };
}
