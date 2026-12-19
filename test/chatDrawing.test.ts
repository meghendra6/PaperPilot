import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildChatAnswerInstructions,
  parseChatAnswer,
} from "../src/modules/message/chatAnswer";
import { parseChatDrawing } from "../src/modules/message/chatDrawing";
import { buildReaderActionQuestion } from "../src/modules/readerActionPrompt";

test("the model example decodes inside the chat envelope and draws valid commands", () => {
  const prompt = buildChatAnswerInstructions();
  const example = prompt.split("Example answerMarkdown value: ")[1];
  const { answerMarkdown, malformed } = parseChatAnswer(
    '{"paperpilotChatVersion":1,"answerMarkdown":' +
      example +
      ',"citationCandidates":[]}',
  );
  assert.equal(malformed, false);
  const match = answerMarkdown.match(/^```pp-draw\n([\s\S]+)\n```$/);
  assert.ok(match);
  const drawing = parseChatDrawing(match[1]);
  assert.ok(drawing?.kind === "vector");
  assert.equal(drawing.frame([0], "first-").children.length, 19);
  assert.notDeepEqual(
    drawing.frame([0], "first-"),
    drawing.frame([1], "first-"),
  );
  assert.match(prompt, /unknown dimensions/);
  assert.match(prompt, /tensor B \| T \| D/);
  const action = buildReaderActionQuestion("draw");
  assert.equal(action.autoSubmit, false);
  assert.match(action.question, /most useful form/);
});

test("diagrams preserve axis order, descriptive labels and freehand paths", () => {
  assert.deepEqual(parseChatDrawing("caption 입력 형태\ntensor B | T | D"), {
    kind: "tensor",
    caption: "입력 형태",
    axes: ["B", "T", "D"],
  });
  assert.deepEqual(
    parseChatDrawing("caption 추론\nflow 입력 X | Encoder | Output"),
    { kind: "flow", caption: "추론", steps: ["입력 X", "Encoder", "Output"] },
  );
  const drawing = parseChatDrawing(
    "caption Sketch\nstroke amber 1 1 20.25 100 200 60\narea rose 0 0 320 0 320 220\noval violet 20 30 40 40 Q\ntext blue 20 20 key\ndot ink 80 80\nline ink 0 0 10 10\ndash teal 0 0 5 10",
  );
  assert.ok(drawing?.kind === "sketch");
  assert.deepEqual(drawing.marks[0], {
    kind: "stroke",
    color: "amber",
    points: [
      [1, 1],
      [20.25, 100],
      [200, 60],
    ],
  });
  assert.equal(drawing.marks.length, 7);
});

test("invalid or unbounded geometry rejects the complete drawing", () => {
  for (const source of [
    "",
    "tensor B | T",
    "tensor A | B | C | D",
    "flow A | | C",
    "flow 1 | 2 | 3 | 4 | 5 | 6 | 7",
    "flow A | B\ntext ink 3 4 overlay",
    "tensor A | B | C\narrow ink 0 0 1 1",
    "stroke red 1 1 2 2",
    "stroke url(https://example.com) 1 1 2 2",
    "stroke blue 1 2 3",
    "area rose 0 0 1 2",
    "line ink 0 0 4 4 5 5",
    "arrow ink 1 1 22 221",
    "dot ink -1 2",
    "text blue 3 4",
    "text ink 10 19 \u0000",
    "dot ink Infinity 0",
    "dot ink NaN 0",
    "box blue 12 20 320 20 oops",
    "oval rose 5 5 0 5 tiny",
    "text blue 0 1 " + "A".repeat(6000),
    "stroke ink" + " 22 5".repeat(257),
    "dot teal 1 2\n".repeat(37),
    "box blue 1 1 40 20 A\nimage https://example.com",
    "<svg onload='alert()'/>",
  ])
    assert.equal(
      parseChatDrawing("caption Valid explanation\n" + source),
      undefined,
      source.slice(0, 50),
    );
  assert.equal(parseChatDrawing("tensor 2 | 4 | 8"), undefined);
});
