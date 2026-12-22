import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  confirmLoss,
  describeLoss,
  type RunGuardPromptService,
} from "../src/modules/researchWorkspace/runGuard";

function promptReturning(choice: number) {
  const calls: unknown[][] = [];
  const prompt: RunGuardPromptService = {
    BUTTON_POS_0: 1,
    BUTTON_POS_1: 256,
    BUTTON_TITLE_IS_STRING: 127,
    BUTTON_POS_1_DEFAULT: 0x01000000,
    confirmEx: (...args) => {
      calls.push(args);
      return choice;
    },
  };
  return { prompt, calls };
}

test("the run guard names both explicit choices", () => {
  const { prompt, calls } = promptReturning(0);
  assert.equal(
    confirmLoss({ action: "Opening all projects", running: true }, { prompt }),
    true,
  );
  const [, title, message, flags, cancel, keep] = calls[0];
  assert.equal(title, "Cancel the running analysis?");
  assert.match(String(message), /^Opening all projects cancels/);
  assert.equal(cancel, "Cancel run and continue");
  assert.equal(keep, "Keep running");
  assert.equal(flags, 127 + 256 * 127 + 0x01000000);
});

test("keeping the run or dismissing the dialog never cancels", () => {
  assert.equal(
    confirmLoss(
      { action: "Saving the project", running: true },
      { prompt: promptReturning(1).prompt },
    ),
    false,
  );
  assert.equal(
    confirmLoss({ action: "x", running: true }, { prompt: {} }),
    false,
    "no dialog API means the run is kept",
  );
});

test("window close uses close-specific wording and the confirm fallback", () => {
  const copy = describeLoss({
    action: "Closing the Research Workspace",
    closing: "window",
    running: true,
  });
  assert.equal(copy.continueLabel, "Cancel run and close");
  assert.equal(copy.keepLabel, "Keep window open");
  let shown = "";
  const result = confirmLoss(
    {
      action: "Closing the Research Workspace",
      closing: "window",
      running: true,
    },
    {
      prompt: {},
      win: {
        confirm: (message) => {
          shown = message;
          return true;
        },
      },
    },
  );
  assert.equal(result, true);
  assert.match(shown, /Closing the Research Workspace cancels/);
  assert.match(shown, /OK: Cancel run and close/);
});

test("one question covers a running analysis and unsaved text", () => {
  const text = ["the research question", "the draft text", "a screening note"];
  assert.deepEqual(
    describeLoss({ action: "Opening all projects", unsavedText: text }),
    {
      title: "Discard unsaved text?",
      message:
        "Opening all projects discards text that you did not save: the research question, the draft text, and a screening note.",
      continueLabel: "Discard and continue",
      keepLabel: "Keep my text",
    },
  );
  assert.deepEqual(
    describeLoss({
      action: "Quitting Zotero",
      closing: "zotero",
      running: true,
      unsavedText: text.slice(0, 2),
    }),
    {
      title: "Cancel the running analysis and discard unsaved text?",
      message:
        "Quitting Zotero cancels the analysis that is running and discards text that you did not save: the research question and the draft text. Results that were already saved stay in the project.",
      continueLabel: "Cancel run, discard, and quit",
      keepLabel: "Keep Zotero open",
    },
  );
});
