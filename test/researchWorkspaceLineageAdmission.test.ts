import * as assert from "node:assert/strict";
import { test } from "node:test";
import { researchWorkspaceArtifactPayloadFingerprint } from "../src/modules/researchWorkspace/artifactFingerprint";
import {
  admittedProjectArtifacts,
  type ProjectSemanticDetails,
} from "../src/modules/researchWorkspace/operationInputs";
import type { ResearchWorkspaceArtifact } from "../src/modules/researchWorkspace/persistence/contracts";

const SOURCES = ["zotero:1:A:PA", "zotero:1:B:PB"];
const papers = SOURCES.map((sourceID) => ({
  sourceID,
  contentFingerprint: { value: `fp-${sourceID}` },
}));

function artifact(name: string, upstream: ResearchWorkspaceArtifact[] = []) {
  const reads = { count: 0 };
  const payload = { name };
  return {
    reads,
    value: {
      artifactID: name,
      type: "synthesis",
      version: 1,
      status: "complete",
      sourceIDs: SOURCES,
      get payload() {
        reads.count += 1;
        return payload;
      },
      lineage: {
        operation: "project-synthesis",
        inputs: papers.map(({ sourceID, contentFingerprint }) => ({
          sourceID,
          contentFingerprint: contentFingerprint.value,
        })),
        artifactInputs: upstream.map(link),
      },
    } as unknown as ResearchWorkspaceArtifact,
  };
}

function link(target: ResearchWorkspaceArtifact) {
  return {
    artifactID: target.artifactID,
    artifactType: target.type,
    version: target.version,
    updatedAt: "2026-12-01T00:00:00.000Z",
    payloadFingerprint: researchWorkspaceArtifactPayloadFingerprint({
      name: target.artifactID,
    }),
  };
}

function admittedIDs(artifacts: ResearchWorkspaceArtifact[]) {
  const details = {
    project: { projectID: "project" },
    members: SOURCES.map((sourceID) => ({ sourceID })),
    sources: [],
    artifacts,
  } as unknown as ProjectSemanticDetails;
  return admittedProjectArtifacts(details, papers).map(
    (entry) => entry.artifactID,
  );
}

test("each linked result is hashed once, however many results it depends on", () => {
  const chain: ReturnType<typeof artifact>[] = [];
  for (let index = 0; index < 14; index += 1)
    chain.push(
      artifact(
        `result-${index}`,
        chain.map((entry) => entry.value),
      ),
    );
  const ids = admittedIDs(chain.map((entry) => entry.value));
  assert.equal(ids.length, chain.length);
  assert.deepEqual(
    chain.map((entry) => entry.reads.count),
    // The newest result is not an input of any other result.
    [...Array.from({ length: 13 }, () => 1), 0],
  );
});

test("an outdated ancestor still rejects every result built on it", () => {
  const good = artifact("good").value;
  const outdated = artifact("outdated").value;
  outdated.lineage.inputs[0].contentFingerprint = "fp-before-the-edit";
  const direct = artifact("direct", [good, outdated]).value;
  const indirect = artifact("indirect", [good, direct]).value;
  const unrelated = artifact("unrelated", [good]).value;
  assert.deepEqual(admittedIDs([indirect, unrelated, direct, outdated, good]), [
    "unrelated",
    "good",
  ]);
});

test("results that form a cycle, and results that lead into it, are rejected", () => {
  const good = artifact("good").value;
  const first = artifact("first", [good]).value;
  const second = artifact("second", [first]).value;
  first.lineage.artifactInputs = [link(good), link(second)];
  const outside = artifact("outside", [good, second]).value;
  for (const order of [
    [good, first, second, outside],
    [outside, second, first, good],
    [second, outside, good, first],
  ])
    assert.deepEqual(admittedIDs(order), ["good"]);
});
