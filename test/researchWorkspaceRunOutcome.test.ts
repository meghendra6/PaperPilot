import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRunOutcome,
  formatIncrementalProgress,
  summarizeRunOutcome,
} from "../src/modules/researchWorkspace/runOutcome";

const titles = new Map([
  ["zotero:1:A:PA", "Attention Is All You Need"],
  ["zotero:1:B:PB", "BERT"],
  ["zotero:1:C:PC", "GPT-3"],
  ["zotero:1:D:PD", "T5"],
]);

test("a run with failed units is reported as partial with paper titles", () => {
  const outcome = buildRunOutcome({
    checkpoint: {
      completedUnits: ["zotero:1:A:PA"],
      failedUnits: [
        { unitID: "zotero:1:B:PB" },
        { unitID: "zotero:1:C:PC" },
        { unitID: "zotero:1:D:PD" },
        { unitID: "zotero:1:E:PE" },
      ],
      pendingUnits: [],
    },
    total: 5,
    labelFor: (unitID) => titles.get(unitID),
  });
  assert.equal(outcome.status, "partial");
  const summary = summarizeRunOutcome("Evidence Matrix", outcome);
  assert.equal(summary.kind, "warning");
  assert.equal(summary.resumable, true);
  assert.match(summary.message, /^Evidence Matrix partial · 4 of 5 failed\./);
  assert.match(summary.message, /“BERT”, “GPT-3”, “T5” and 1 more/);
  assert.match(summary.message, /Resume/);
  assert.doesNotMatch(summary.message, /zotero:1:B/);
});

test("the summary names every distinct reason once", () => {
  const login =
    "Claude Code needs authentication. Sign in with the local CLI, then retry.";
  const summarize = (messages: string[]) =>
    summarizeRunOutcome(
      "Evidence Matrix",
      buildRunOutcome({
        checkpoint: {
          completedUnits: [],
          failedUnits: messages.map((message, index) => ({
            unitID: String(index),
            message,
          })),
          pendingUnits: [],
        },
        total: messages.length,
        labelFor: (unitID) => `Paper ${unitID}`,
      }),
    ).message;
  assert.equal(
    summarize([login, login]),
    `Evidence Matrix partial · 2 of 2 failed. No paper finished. Failed: “Paper 0”, “Paper 1”. Reason: ${login} Resume retries only the papers that did not finish.`,
  );
  const mixed = summarize([
    login,
    "Workspace run timed out",
    '{"type":"turn.failed","error":{"message":"raw"}}',
    "Another reason.\nraw second line",
    `${"long ".repeat(200)}`,
  ]);
  assert.match(mixed, /“Paper 1”\. Reason: Workspace run timed out\./);
  assert.match(mixed, /“Paper 2”\. Reason: The engine gave no readable reason/);
  assert.match(mixed, /Results lists 2 more reasons\./);
  assert.doesNotMatch(mixed, /raw/);
  assert.match(
    summarize(["Another reason.\nraw second line", "long ".repeat(200)]),
    /Reason: Another reason\. Failed: “Paper 1”\. Reason: (?:long ){47}long… Resume/,
  );
});

test("a fully completed run is a plain success", () => {
  const summary = summarizeRunOutcome(
    "Quick Compare",
    buildRunOutcome({
      checkpoint: {
        completedUnits: ["zotero:1:A:PA"],
        failedUnits: [],
        pendingUnits: [],
      },
      total: 1,
      labelFor: () => undefined,
    }),
  );
  assert.deepEqual(summary, {
    kind: "success",
    message: "Quick Compare saved to the project.",
    resumable: false,
  });
});

test("unrun units keep the run partial even without failures", () => {
  const summary = summarizeRunOutcome(
    "Evidence Matrix",
    buildRunOutcome({
      checkpoint: {
        completedUnits: [],
        failedUnits: [],
        pendingUnits: ["zotero:1:A:PA"],
      },
      total: 1,
      labelFor: () => undefined,
    }),
  );
  assert.match(summary.message, /^Evidence Matrix partial · 1 not run\./);
});

test("progress text names the paper instead of the internal source ID", () => {
  assert.equal(
    formatIncrementalProgress({
      title: "Evidence Matrix",
      completed: 2,
      total: 8,
      label: "BERT",
    }),
    "Evidence Matrix: 2/8 · BERT",
  );
});
