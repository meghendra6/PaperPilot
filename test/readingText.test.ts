import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  compactChatDrawings,
  readingSearchExcerpt,
} from "../src/modules/session/readingText";

test("drawing summaries honor fence width, preserve literal examples and cover list items", () => {
  const literal = [
    "````markdown",
    "```pp-draw",
    "caption example",
    "```",
    "````",
  ].join("\n");
  const drawings = [
    "1. ```pp-draw",
    "   caption Attention",
    "   tensor Batch | Time | Dim",
    "   ```",
    "~~~~ PP-DRAW",
    "caption Stages",
    "steps Phase Before | After",
    "~~~",
    "<svg>omitted</svg>",
    "~~~~",
    "Final takeaway",
    "```pp-draw",
    "caption Incomplete",
    "<svg>truncated",
  ].join("\n");
  const result = compactChatDrawings(literal + "\n" + drawings);
  assert.ok(result.startsWith(literal));
  assert.match(result, /1\. .*Attention.*Batch × Time × Dim/);
  assert.match(result, /Stages.*Before \| After/);
  assert.match(result, /Final takeaway\n.*Incomplete/);
  assert.doesNotMatch(result, /svg|omitted|truncated/);
});

test("search finds normalized text but keeps math and ligatures in the visible excerpt", () => {
  const text = "ﬀ".repeat(240) + " x² = 4 " + "ﬀ".repeat(240);
  const result = readingSearchExcerpt(text, "x2 = 4");
  assert.ok(result && result.length <= 160);
  assert.match(result, /ﬀ x² = 4 ﬀ/);
});
