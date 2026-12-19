import * as assert from "node:assert/strict";
import { test } from "node:test";
import { parseChatDrawing } from "../src/modules/message/chatDrawing";
import { formula, template } from "../src/modules/message/visualExpression";
import type { VectorNode } from "../src/modules/message/vectorScene";

const source = `caption Neighborhood weights
slider spread 0.5 4 0.5 2 Width
steps phase Mask | Mix | Output
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-40 0 800 540">
  <defs>
    <linearGradient id="ramp"><stop offset="0" stop-color="#ace"/><stop offset="100%" stop-color="#649"/></linearGradient>
    <clipPath id="bounds"><circle cx="150" cy="120" r="100"/></clipPath>
  </defs>
  <g data-repeat="6" transform="translate(0 {i*25})">
    <rect data-repeat="7" x="{j*25}" y="0" width="23" height="23" fill="url(#ramp)" opacity="{exp(-pow(i-j,2)/spread)}"/>
  </g>
  <g data-if="phase>=2" clip-path="url(#bounds)">
    <path d="M10 150 Q100 20 210 80 A10 10 0 0 1 230 90 Z" fill="hsl(160, 70%, 50%)"/>
    <text x="120" y="62">σ = {spread} &amp; 단계 {phase}</text>
  </g>
</svg>`;

function child(node: VectorNode, i: number) {
  const result = node.children[i];
  assert.ok(typeof result === "object");
  return result;
}

test("a freeform scene composes arbitrary layers, indexed shapes, local paint and independent numeric and step controls", () => {
  const d = parseChatDrawing(source);
  assert.ok(d?.kind === "vector");
  assert.equal(d.viewBox, "-40 0 800 540");
  assert.deepEqual(
    d.controls.map((c) => c.initial),
    [2, 1],
  );
  assert.deepEqual(d.controls[1].steps, ["Mask", "Mix", "Output"]);
  const frame = d.frame([2, 1], "a-");
  const after = d.frame([4, 3], "b-");
  assert.equal(frame.children.length, 8);
  assert.equal(child(frame, 1).children.length, 7);
  const cell = (layer: VectorNode) =>
    Object.fromEntries(child(child(layer, 1), 1).attrs);
  assert.equal(cell(frame).fill, "url(#a-ramp)");
  assert.equal(cell(after).fill, "url(#b-ramp)");
  assert.equal(
    Object.fromEntries(child(child(after, 0), 0).attrs).id,
    "b-ramp",
  );
  assert.equal(cell(frame).x, "25");
  assert.ok(Number(cell(frame).opacity) < Number(cell(after).opacity));
  assert.equal(Object.fromEntries(child(frame, 7).attrs).display, "none");
  assert.deepEqual(child(after, 7).attrs, [["clip-path", "url(#b-bounds)"]]);
  assert.equal(child(child(after, 7), 1).children.join(""), "σ = 4 & 단계 3");
  assert.deepEqual(d.frame([2, 1], "a-"), frame);
});

test("step names and variables can use the reader's language and paper notation", () => {
  const d = parseChatDrawing(`steps 단계 입력 | 출력
slider σ 0 3 0.1 1 폭
<svg viewBox="0 0 120 80">
  <circle data-if="단계>=2" r="{σ*10}" cx="60" cy="40"/>
</svg>`);
  assert.ok(d?.kind === "vector");
  assert.equal(d.controls[0].label, "단계");
  assert.equal(d.controls[1].label, "폭");
  const result = Object.fromEntries(child(d.frame([2, 1.2], "a-"), 0).attrs);
  assert.equal(result.r, "12");
  assert.equal(result.display, undefined);
});

test("scientific labels preserve small probabilities and large counts independently of drawing dimensions", () => {
  const d = parseChatDrawing(`<svg viewBox="0 0 1 1">
    <text x="{-1.2e-8}" y="{1e-100}">{1.2e-8} {1.1e-6} {6e10}</text>
  </svg>`);
  assert.ok(d?.kind === "vector");
  const label = child(d.frame([], "p-"), 0);
  assert.equal(label.children.join(""), "1.2e-8 0.0000011 60000000000");
  assert.deepEqual(Object.fromEntries(label.attrs), {
    x: "-1.2e-8",
    y: "1e-100",
  });
  assert.throws(() => template("{6e10}")(new Map()));
});

test("drawing arithmetic has normal precedence, bounded templates and finite results", () => {
  const vars = new Map([["x", 3]]);
  assert.equal(
    template("M{2+x*4} {-x+10} L{round(7*sin(pi/2))} {pow(2,3)}")(vars),
    "M14 7 L7 8",
  );
  assert.equal(formula("x%2==1")(vars), 1);
  for (const bad of [
    "1/0",
    "sqrt(-1)",
    "1e200*1e200",
    "2foo",
    "new Date()",
    "window.location",
    "Math.PI",
    "1;2",
    "constructor(1)",
    "x=1",
    "1+",
    "3+(".repeat(90) + "0" + ")".repeat(90),
  ])
    assert.throws(() => formula(bad)(vars), /Invalid drawing expression/, bad);
  const d = parseChatDrawing(
    "slider n 0 3 1 1 Radius\n<svg viewBox='0 0 10 10'><circle r='{2/n}'/></svg>",
  );
  assert.ok(d?.kind === "vector");
  assert.throws(() => d.frame([0], "p-"));
  assert.deepEqual(child(d.frame([2], "p-"), 0).attrs, [["r", "1"]]);
});

test("freeform SVG is parsed as data with no links, scripts, foreign content, event attributes or external paint", () => {
  for (const denied of [
    "<script/>",
    "<image href='https://example.org/a'/>",
    "<use href='#x'/>",
    "<foreignObject/>",
    "<style/>",
    "<animate/>",
    "<svg><g/></svg>",
    "<rect onclick='click()'/>",
    "<g style='display:none'/>",
    "<a href='https://example.org/'/>",
    "<path d='M 1 2' stroke='url(https://example.org/x)'/>",
    "<path d='M 1 2' stroke='url(#outside)'/>",
    "<text id='outside'>name</text>",
    "<circle fill='u&#114;l(file:///private)'/>",
    "<text>{globalThis}</text>",
    "<rect x='{a.b}'/>",
    "<text>{sin(x) + 1}</text>",
    "<g><circle></g>",
    "<g data-repeat='-1'/>",
    "<rect width='-1'/>",
    "<rect height='-0.1px'/>",
    "<circle r='-2'/>",
    "<ellipse rx='-1%'/>",
    "<path stroke-width='-1'/>",
    "<g data-repeat='1000'><rect data-repeat='500'/></g>",
    "<g>".repeat(40) + "</g>".repeat(40),
    "<g><?xml-stylesheet href='x'?></g>",
    "<defs><linearGradient id='a'/><linearGradient id='a'/></defs>",
  ])
    assert.equal(
      parseChatDrawing("<svg viewBox='0 0 40 40'>" + denied + "</svg>"),
      undefined,
      denied,
    );
  for (const header of [
    "slider x 0 1 0 0 Name",
    "slider x 0 1 .01 5 Name",
    "steps s A | ",
    "slider i 0 1 .01 0",
    "steps a One | Two\nsteps a One | Two",
    "<!DOCTYPE svg>",
  ])
    assert.equal(
      parseChatDrawing(
        header + "\n<svg viewBox='0 0 40 40'><circle r='3'/></svg>",
      ),
      undefined,
    );
});

test("a plain SVG with a custom viewBox can supply its own title", () => {
  const d = parseChatDrawing(
    `<svg width='750' height='220'><title>운동 방향</title><path stroke='teal' d='M0 0L750 220'/></svg>`,
  );
  assert.ok(d?.kind === "vector");
  assert.equal(d.caption, "운동 방향");
  assert.equal(d.viewBox, "0 0 750 220");
});
