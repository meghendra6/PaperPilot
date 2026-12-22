import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
  canRerunResearchWorkspaceArtifact,
  planResearchWorkspaceArtifactRerun,
} from "../src/modules/researchWorkspace/artifactRerun";
import type { ResearchWorkspaceArtifact } from "../src/modules/researchWorkspace/persistence/contracts";

function artifact(
  operation: string,
  sourceIDs = ["zotero:1:A:PA"],
  payload?: unknown,
) {
  return {
    lineage: { operation } as ResearchWorkspaceArtifact["lineage"],
    sourceIDs,
    payload,
  };
}

test("stale and partial artifacts offer a rerun; complete ones do not", () => {
  assert.equal(canRerunResearchWorkspaceArtifact({ status: "stale" }), true);
  assert.equal(canRerunResearchWorkspaceArtifact({ status: "partial" }), true);
  assert.equal(
    canRerunResearchWorkspaceArtifact({ status: "complete" }),
    false,
  );
});

test("model artifacts rerun through the matching analysis button and exact sources", () => {
  const sources = ["zotero:1:A:PA", "zotero:1:B:PB"];
  assert.deepEqual(
    planResearchWorkspaceArtifactRerun(artifact("evidence-matrix", sources)),
    {
      kind: "operation",
      buttonLabel: "Evidence Matrix",
      sourceIDs: sources,
      minSources: 2,
    },
  );
  const graph = planResearchWorkspaceArtifactRerun(
    artifact("literature-graph", sources),
  );
  assert.equal(
    graph.kind === "operation" && graph.buttonLabel,
    "Relationship Graph",
  );
  const stance = planResearchWorkspaceArtifactRerun(
    artifact("citation-stance"),
  );
  assert.equal(stance.kind, "operation");
  assert.match(
    stance.kind === "operation" ? (stance.note ?? "") : "",
    /approve them again/,
  );
});

test("a synthesis plan carries its saved question, or explains why it cannot run", () => {
  const plan = planResearchWorkspaceArtifactRerun(
    artifact("project-synthesis", ["S1", "S2"], { question: " Which one? " }),
  );
  assert.equal(plan.kind === "operation" && plan.question, "Which one?");
  for (const payload of [undefined, null, {}, { question: "  " }]) {
    const unknown = planResearchWorkspaceArtifactRerun(
      artifact("project-synthesis", ["S1", "S2"], payload),
    );
    assert.equal(unknown.kind, "reader");
    assert.match(
      unknown.kind === "reader" ? unknown.message : "",
      /does not record its question/,
    );
  }
});

test("a checklist plan carries the draft that was saved with it", () => {
  const plan = planResearchWorkspaceArtifactRerun(
    artifact("citation-reference-health", ["S1"], {
      draft: {
        name: "paper.md",
        excerpt: "Saved part.",
        sourceCharacters: 40_000,
        truncated: true,
      },
    }),
  );
  assert.deepEqual(plan.kind === "panel" && plan.draft, {
    name: "paper.md",
    text: "Saved part.",
    sourceCharacters: 40_000,
    truncated: true,
  });
});

test("derived dashboards rebuild from their own panel", () => {
  assert.deepEqual(
    planResearchWorkspaceArtifactRerun(artifact("citation-reference-health")),
    {
      kind: "panel",
      panelClass: "pprw-citation-health-panel",
      buttonLabel: "Build / refresh citation health checklist",
    },
  );
});

test("reader-owned artifacts point back to the Reader", () => {
  const plan = planResearchWorkspaceArtifactRerun(
    artifact("reader-critical-read"),
  );
  assert.equal(plan.kind, "reader");
  assert.match(plan.kind === "reader" ? plan.message : "", /Revise from here/);
});
