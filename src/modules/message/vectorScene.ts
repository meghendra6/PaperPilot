import { SaxesParser } from "saxes";
import { formula, template } from "./visualExpression";

export interface SceneControl {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  initial: number;
  steps?: string[];
}

export interface VectorNode {
  name: string;
  attrs: [string, string][];
  children: (VectorNode | string)[];
}

export interface VectorScene {
  kind: "vector";
  caption: string;
  viewBox: string;
  controls: SceneControl[];
  cost: number;
  frame: (values: readonly number[], prefix: string) => VectorNode;
}

function invalid(): never {
  throw new Error("Unsupported or incomplete drawing");
}

function parseControl(line: string): SceneControl {
  const [kind, name, ...args] = line.split(/\s+/);
  if (
    !name ||
    !/^\p{L}[\p{L}\p{M}0-9_]{0,31}$/u.test(name) ||
    ["i", "j", "k", "pi"].includes(name)
  )
    invalid();
  if (kind === "steps") {
    const steps = args
      .join(" ")
      .split("|")
      .map((step) => step.trim());
    if (
      steps.length < 2 ||
      steps.length > 100 ||
      steps.some((step) => !step || step.length > 120)
    )
      invalid();
    return {
      name,
      steps,
      label: name,
      min: 1,
      max: steps.length,
      initial: 1,
      step: 1,
    };
  }
  if (kind !== "slider" || args.length < 4) invalid();
  const [min, max, step, initial] = args.slice(0, 4).map(Number);
  if (
    ![min, max, step, initial].every(
      (n) => Number.isFinite(n) && Math.abs(n) <= 1e7,
    ) ||
    min >= max ||
    step <= 0 ||
    step > max - min ||
    initial < min ||
    initial > max ||
    (max - min) / step > 1e6
  )
    invalid();
  const label = args.slice(4).join(" ") || name;
  if (label.length > 120) invalid();
  return { name, min, max, step, initial, label };
}

// Static SVG presentation only. Never attach the input XML or pass through
// styling, events, animation, navigation, fonts, media or external resources.
const tags = new Set([
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polygon",
  "polyline",
  "text",
  "tspan",
  "title",
  "desc",
]);
const definitions = new Set([
  "linearGradient",
  "radialGradient",
  "clipPath",
  "marker",
]);
const lengths = new Set(
  "x y dx dy width height x1 y1 x2 y2 cx cy r rx ry fx fy fr offset opacity fill-opacity stroke-opacity stroke-width stroke-miterlimit stroke-dashoffset stop-opacity font-size letter-spacing word-spacing textLength pathLength refX refY markerWidth markerHeight".split(
    " ",
  ),
);
const nonnegative = new Set(
  "width height r rx ry fr stroke-width font-size textLength pathLength markerWidth markerHeight".split(
    " ",
  ),
);
const words = new Set(
  "fill-rule clip-rule stroke-linecap stroke-linejoin text-anchor dominant-baseline alignment-baseline font-weight font-style font-family lengthAdjust vector-effect gradientUnits spreadMethod clipPathUnits markerUnits orient paint-order".split(
    " ",
  ),
);
const colors = new Set(["stroke", "fill", "color", "stop-color"]);
const references = new Map([
  ["fill", ["linearGradient", "radialGradient"]],
  ["stroke", ["linearGradient", "radialGradient"]],
  ["clip-path", ["clipPath"]],
  ["marker-start", ["marker"]],
  ["marker-end", ["marker"]],
]);

function attribute(
  key: string,
  value: string,
  ids: Map<string, string>,
  prefix: string,
  inDefs: boolean,
): string {
  if (key === "id") return prefix + value;
  if (lengths.has(key)) {
    const n = parseFloat(value);
    if (
      !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d{1,3})?(?:px|em|%)?$/.test(
        value,
      ) ||
      Math.abs(n) > 1e7 ||
      (n < 0 && nonnegative.has(key)) ||
      (key === "stroke-miterlimit" && n < 1)
    )
      invalid();
    return value;
  }
  if (words.has(key) && /^[\w ,.-]{1,100}$/.test(value)) return value;
  if (
    colors.has(key) &&
    /^(?:[a-zA-Z]+|#[\da-fA-F]{3,8}|(?:rgb|hsl)a?\([\deE%+., /-]+\))$/.test(
      value,
    )
  )
    return value;
  if (key === "d" && /^[MmZzLlHhVvCcSsQqTtAa0-9eE\s.,+-]+$/.test(value))
    return value;
  if (
    (key === "points" || key === "stroke-dasharray" || key === "viewBox") &&
    /^[\deE\s.,+-]+$/.test(value)
  )
    return value;
  if (
    (key === "transform" || key === "gradientTransform") &&
    /^(?:(?:translate|rotate|scale|matrix|skewX|skewY)\([\d\s.,eE+-]+\)[\s,]*)+$/.test(
      value,
    )
  )
    return value;
  const ref = value.match(/^url\(#([a-zA-Z_][\w.-]*)\)$/);
  if (!inDefs && ref && references.get(key)?.includes(ids.get(ref[1]) ?? ""))
    return "url(#" + prefix + ref[1] + ")";
  return invalid();
}

interface Layer {
  name: string;
  count: number;
  repeating: boolean;
  visible?: ReturnType<typeof formula>;
  attrs: [string, ReturnType<typeof template>][];
  children: (Layer | ReturnType<typeof template>)[];
  inDefs: boolean;
}

function parseLayers(xml: string) {
  const parser = new SaxesParser({ xmlns: false });
  const stack: Layer[] = [];
  const ids = new Map<string, string>();
  let root: Layer | undefined,
    viewBox = "",
    title = "";
  let copies = 1,
    nodes = 0,
    size = 0;
  parser.on("doctype", invalid);
  parser.on("processinginstruction", invalid);
  parser.on("cdata", invalid);
  parser.on("opentag", ({ name, attributes }) => {
    const parent = stack.at(-1);
    if (stack.length >= 32) invalid();
    if (!parent) {
      if (name !== "svg" || root) invalid();
      const box = attributes.viewBox
        ?.trim()
        .split(/[\s,]+/)
        .map(Number) ?? [
        0,
        0,
        Number(attributes.width),
        Number(attributes.height),
      ];
      if (
        box.length !== 4 ||
        !box.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6) ||
        box[2] <= 0 ||
        box[3] <= 0
      )
        invalid();
      viewBox = box.join(" ");
      if (attributes.xmlns && attributes.xmlns !== "http://www.w3.org/2000/svg")
        invalid();
      for (const key of ["xmlns", "viewBox", "width", "height"])
        delete attributes[key];
    } else if (name === "defs") {
      if (parent !== root) invalid();
    } else if (definitions.has(name)) {
      if (parent.name !== "defs") invalid();
    } else if (name === "stop") {
      if (!["linearGradient", "radialGradient"].includes(parent.name))
        invalid();
    } else if (!tags.has(name) || parent.name === "defs") invalid();
    const count = Number(attributes["data-repeat"] ?? 1);
    if (!Number.isSafeInteger(count) || count < 1 || (!parent && count !== 1))
      invalid();
    copies *= count;
    nodes += copies;
    if (nodes > 1600) invalid();
    const layer: Layer = {
      name,
      count,
      repeating: attributes["data-repeat"] !== undefined,
      attrs: [],
      children: [],
      inDefs: name === "defs" || !!parent?.inDefs,
    };
    if (parent) parent.children.push(layer);
    else root = layer;
    for (const [key, value] of Object.entries(attributes)) {
      size += copies * (key.length + value.length);
      if (size > 200000) invalid();
      if (key === "data-repeat") continue;
      if (key === "data-if") {
        layer.visible = formula(value);
        continue;
      }
      if (key === "id") {
        if (
          !definitions.has(name) ||
          copies !== 1 ||
          !/^[a-zA-Z_][\w.-]{0,63}$/.test(value) ||
          ids.has(value)
        )
          invalid();
        ids.set(value, name);
      }
      layer.attrs.push([key, template(value.trim())]);
    }
    stack.push(layer);
  });
  parser.on("text", (text) => {
    if (!text.trim()) return;
    const layer = stack.at(-1);
    if (!layer || !["title", "desc", "text", "tspan"].includes(layer.name))
      invalid();
    if (layer.name === "title" && !title) title = text.trim().slice(0, 240);
    size += copies * text.length;
    if (size > 200000) invalid();
    // Scientific labels need the full numeric range, independent of canvas limits.
    layer.children.push(template(text, Number.MAX_VALUE));
  });
  parser.on("closetag", () => {
    copies /= stack.pop()?.count ?? 1;
  });
  parser.write(xml).close();
  if (!root || nodes < 2) invalid();
  return {
    root: root as Layer,
    viewBox,
    title,
    ids,
    cost: nodes + Math.ceil(size / 100),
  };
}
/** Return a tree of checked drawing data. A frame is built completely before
 * the viewer replaces the previous one, including on slider changes. */
export function parseVectorScene(source: string): VectorScene | undefined {
  try {
    const start = source.search(/^[ \t]*<svg\b/m);
    if (start < 0 || source.length > 64000) return;
    const headers = source
      .slice(0, start)
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const caption = headers[0]?.match(/^caption\s+(.+)$/)?.[1];
    if (caption) headers.shift();
    if (headers.length > 12) invalid();
    const controls = headers.map(parseControl);
    if (new Set(controls.map((c) => c.name)).size !== controls.length)
      invalid();
    const { root, viewBox, title, ids, cost } = parseLayers(
      source.slice(start).trim(),
    );
    function frame(values: readonly number[], prefix: string) {
      const vars = new Map(
        controls.map((control, i) => [control.name, values[i]]),
      );
      function make(layer: Layer, depth: number): VectorNode {
        const attrs: VectorNode["attrs"] = layer.attrs.map(([key, read]) => [
          key,
          attribute(key, read(vars), ids, prefix, layer.inDefs),
        ]);
        if (layer.visible && !layer.visible(vars))
          attrs.push(["display", "none"]);
        const children: VectorNode["children"] = [];
        for (const child of layer.children) {
          if (typeof child === "function") children.push(child(vars));
          else if (!child.repeating) children.push(make(child, depth));
          else {
            const counter = ["i", "j", "k"][depth];
            if (!counter) invalid();
            for (let i = 0; i < child.count; i++) {
              vars.set(counter, i);
              children.push(make(child, depth + 1));
            }
            vars.delete(counter);
          }
        }
        return {
          name: layer.name === "svg" ? "g" : layer.name,
          attrs,
          children,
        };
      }
      return make(root, 0);
    }
    frame(
      controls.map((c) => c.initial),
      "preview-",
    );
    return {
      kind: "vector",
      caption: caption || title || "Illustration",
      controls,
      frame,
      viewBox,
      cost,
    };
  } catch {
    // Incomplete XML, unknown controls, invalid geometry or a resource limit.
    return;
  }
}
