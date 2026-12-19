import { parseVectorScene, type VectorScene } from "./vectorScene";

// Share the work budget across an answer. Simple figures can coexist with
// detailed ones without imposing a fixed number or type of drawings.
export const CHAT_DRAWING_BUDGET = 6000;
export function drawingCost(drawing: ChatDrawing) {
  return (
    80 +
    (drawing.kind === "vector"
      ? drawing.cost
      : drawing.kind === "sketch"
        ? drawing.marks.length * 4
        : 60)
  );
}
export const BOARD_WIDTH = 320;
export const BOARD_HEIGHT = 220;
const colors = ["ink", "blue", "teal", "amber", "rose", "violet"] as const;
export type Ink = (typeof colors)[number];
export type Point = [number, number];

export type Mark =
  | { kind: "box" | "oval"; color: Ink; at: Point; size: Point; label: string }
  | { kind: "text" | "dot"; color: Ink; at: Point; label: string }
  | {
      kind: "arrow" | "line" | "dash" | "stroke" | "area";
      color: Ink;
      points: Point[];
    };

export type ChatDrawing = { caption: string } & (
  | VectorScene
  | { kind: "flow"; steps: string[] }
  | { kind: "tensor"; axes: string[] }
  | { kind: "sketch"; marks: Mark[] }
);

function point(tokens: string[], start = 0): Point | undefined {
  const x = tokens[start],
    y = tokens[start + 1];
  const valid = (n: string, max: number) =>
    /^\d{1,3}(?:\.\d{1,2})?$/.test(n) && Number(n) <= max;
  if (valid(x, BOARD_WIDTH) && valid(y, BOARD_HEIGHT))
    return [Number(x), Number(y)];
  return undefined;
}

function parseMark(line: string): Mark | undefined {
  const [kind, name, ...args] = line.split(/\s+/);
  const color = colors.find((entry) => entry === name);
  const at = point(args);
  if (!color || !at) return;
  if (kind === "box" || kind === "oval") {
    const size = point(args, 2);
    const label = args.slice(4).join(" ");
    if (
      !size ||
      !size[0] ||
      !size[1] ||
      at[0] + size[0] > BOARD_WIDTH ||
      at[1] + size[1] > BOARD_HEIGHT ||
      label.length > 40
    )
      return;
    return { kind, color, at, size, label };
  }
  if (kind === "text" || kind === "dot") {
    const label = args.slice(2).join(" ");
    if (kind === "dot" && label) return;
    if (kind === "text" && (!label || label.length > 40)) return;
    return { kind, color, at, label };
  }
  if (
    kind !== "arrow" &&
    kind !== "line" &&
    kind !== "dash" &&
    kind !== "stroke" &&
    kind !== "area"
  )
    return;
  if (args.length < (kind === "area" ? 6 : 4) || args.length % 2) return;
  if (kind !== "stroke" && kind !== "area" && args.length !== 4) return;
  const points = [at];
  for (let i = 2; i < args.length; i += 2) {
    const next = point(args, i);
    if (!next) return;
    points.push(next);
  }
  return { kind, color, points };
}

/** Reject the whole drawing if an element would have to be guessed or omitted. */
export function parseChatDrawing(source: string): ChatDrawing | undefined {
  if (source.length > 64000) return;
  if (/^[ \t]*<svg\b/m.test(source)) return parseVectorScene(source);
  if (
    source.length > 6000 ||
    /[\p{Cc}\p{Cs}]/u.test(source.replace(/[\n\r\t]/g, ""))
  )
    return;
  const [first, ...lines] = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const caption = first?.match(/^caption\s+(.{1,180})$/u)?.[1];
  if (!caption || lines.length === 0 || lines.length > 36) return;
  const auto = lines[0].match(/^(flow|tensor)\s+(.+)$/);
  if (auto) {
    const labels = auto[2].split("|").map((name) => name.trim());
    if (lines.length !== 1 || labels.some((name) => !name || name.length > 28))
      return;
    if (auto[1] === "tensor")
      return labels.length === 3
        ? { kind: "tensor", axes: labels, caption }
        : undefined;
    return labels.length >= 2 && labels.length <= 6
      ? { kind: "flow", steps: labels, caption }
      : undefined;
  }
  const marks: Mark[] = [];
  let pointCount = 0;
  for (const line of lines) {
    const mark = parseMark(line);
    if (!mark) return;
    pointCount += "points" in mark ? mark.points.length : 1;
    if (pointCount > 256) return;
    marks.push(mark);
  }
  return { kind: "sketch", marks, caption };
}

export function drawingInstructions(
  field: "answerMarkdown" | "drawing" = "answerMarkdown",
) {
  const inChat = field === "answerMarkdown";
  const example = [
    "caption Moving the focus changes which locations are emphasized.",
    "slider t 0 1 0.01 0.35 Focus",
    "<svg viewBox='0 0 400 100'>",
    "<circle data-repeat='19' cx='{20+20*i}' cy='50' r='{4+12*exp(-pow(i-18*t,2)/8)}' fill='#087f78'/>",
    "</svg>",
  ].join("\n");
  return [
    "When asked to draw (including /draw), or a picture makes a concept much clearer, design the visual that best explains this particular idea. Choose any visual form, layout, scale and colors. Keep routine answers concise. Explain what to notice, distinguish illustrative assumptions from evidence and mark unknown dimensions. Never invent paper data. Keep citations and LaTeX outside drawings.",
    inChat
      ? "In answerMarkdown put each drawing in a pp-draw fence. Compose multiple views or interleave drawings and prose as needed. When paper text supports a visual, cite that passage in a sentence next to the drawing."
      : "In drawing put one pp-draw body without fences, or an empty string when unnecessary. This is an explanatory illustration, never direct visual evidence. Cite supporting paper passages in keyPoints.",
    "Start with caption and a brief takeaway in the reader's language. Use a complete inline SVG with viewBox on a light background. Keep labels short, separated and readable in a 300px-wide pane. Use single quotes for attributes. Use ordinary paths, curves, shapes, g transforms, text/tspan, gradient fills, clip paths and markers in defs. Use presentation attributes, local url(#id) references only. No style, links, scripts, images, CSS, foreignObject, use or files.",
    "For useful interaction, add lines before the SVG: slider NAME MIN MAX STEP INITIAL Label or steps NAME First | Next | Last (1-based). Use a single word in the reader's language for the visible step name. Interpolate numbers as {expression} in text and attributes. data-repeat='N' repeats an element N times using zero-based i (nested j, k). data-if='s>=2' shows a layer conditionally. Use + - * / % comparisons, parentheses, pi, sin cos tan atan2 sqrt pow exp log abs min max floor ceil round. XML-escape & and <.",
    "Optional shortcuts in place of SVG: tensor B | T | D for a rotatable three-axis shape or flow A | B | C for 2–6 short steps. Compose other forms directly with SVG. Escape newlines inside JSON.",
    `Example ${field} value: ` +
      JSON.stringify(
        inChat ? ["```pp-draw", example, "```"].join("\n") : example,
      ),
  ].join("\n");
}
