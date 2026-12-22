import { test } from "node:test";
import * as assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  getDiscoveryDisplayLanes,
  hasVerifiedDiscoveryPaper,
} from "../src/modules/discovery/lanes";
import { buildDiscoveryNoteMarkdown } from "../src/modules/note/discoveryNote";
import {
  addRecommendationToCollection,
  attachExistingItems,
  buildDiscoveryEvidenceExtra,
  buildRecommendationMetadataLine,
  buildRelatedRunSuccessState,
  discoveryResultToRecommendationGroups,
  type RecommendedPaper,
} from "../src/modules/relatedRecommendations";
import { buildDiscoveryRow } from "../src/modules/ui/discoveryRow";
import { verifiedDiscovery } from "./helpers/discoveryResult";
import { createGlobalStateRestorer } from "./helpers/globalState";

const mixed = verifiedDiscovery([
  ["Claimed Paper", "unverified"],
  ["Main Paper", "verified_main"],
  ["Journal Paper", "verified_journal"],
  ["Preprint", "preprint_only"],
]);
const onlyClaimed = verifiedDiscovery([["Claimed Paper", "unverified"]]);
const withoutClaimed = verifiedDiscovery([["Main Paper", "verified_main"]]);

function claimedRecommendation() {
  const paper = discoveryResultToRecommendationGroups(onlyClaimed)
    .flatMap((group) => group.papers)
    .find((entry) => entry.title === "Claimed Paper");
  assert.ok(paper);
  assert.equal(paper.venue, "Example Conference");
  return paper;
}

test("a paper without verified publication gets its own lane, only when there is one", () => {
  // The stored list still holds it next to the peer-reviewed papers.
  assert.deepEqual(mixed.otherPeerReviewed.map((paper) => paper.title).sort(), [
    "Claimed Paper",
    "Journal Paper",
  ]);
  assert.deepEqual(
    getDiscoveryDisplayLanes(mixed).map(({ label, papers }) => [
      label,
      papers.map((paper) => paper.title),
    ]),
    [
      ["Verified main-conference papers", ["Main Paper"]],
      ["Other peer-reviewed work", ["Journal Paper"]],
      ["Frontier / novelty radar", ["Preprint"]],
      ["Publication not verified", ["Claimed Paper"]],
    ],
  );
  assert.deepEqual(
    getDiscoveryDisplayLanes(withoutClaimed).map((lane) => lane.id),
    ["verifiedMain", "otherPeerReviewed", "noveltyRadar"],
  );
  assert.equal(hasVerifiedDiscoveryPaper(mixed), true);
  assert.equal(hasVerifiedDiscoveryPaper(withoutClaimed), true);
  assert.equal(hasVerifiedDiscoveryPaper(onlyClaimed), false);
});

test("the Related papers panel lists it last and does not count it as verified", () => {
  const groups = attachExistingItems(
    // The library match sorts the groups again, whatever their order.
    discoveryResultToRecommendationGroups(mixed).reverse(),
    [],
  );
  assert.deepEqual(
    groups.map((group) => [group.category, group.papers.length]),
    [
      ["Verified main-conference papers", 1],
      ["Other peer-reviewed work", 1],
      ["Frontier / novelty radar", 1],
      ["Publication not verified", 1],
    ],
  );
  const status = (discovery: typeof mixed) =>
    buildRelatedRunSuccessState({
      submission: {
        concern: "",
        concernOrigin: "user_text",
        previousState: { running: false, status: "", groups: [] },
      },
      groups: discoveryResultToRecommendationGroups(discovery),
      discovery,
    }).status;
  assert.equal(
    status(mixed),
    "Found 3 papers across verified evidence lanes and 1 with publication not verified",
  );
  assert.equal(
    status(withoutClaimed),
    "Found 1 papers across verified evidence lanes",
  );
});

test("the saved discovery note does not list it as peer-reviewed", () => {
  const sections = buildDiscoveryNoteMarkdown({
    paperTitle: "Paper",
    discovery: mixed,
  }).split(/^## /m);
  const section = (heading: string) =>
    sections.find((entry) => entry.startsWith(heading)) ?? "";
  assert.match(section("Other peer-reviewed work"), /Journal Paper/);
  assert.doesNotMatch(section("Other peer-reviewed work"), /Claimed Paper/);
  assert.match(section("Publication not verified"), /Claimed Paper/);
  assert.doesNotMatch(
    buildDiscoveryNoteMarkdown({
      paperTitle: "Paper",
      discovery: withoutClaimed,
    }),
    /Publication not verified/,
  );
});

test("its row presents the venue as a claim", (t) => {
  const { JSDOM } = createRequire(__filename)("jsdom");
  const dom = new JSDOM("");
  t.after(() => dom.window.close());
  const paper = claimedRecommendation();
  assert.match(
    buildRecommendationMetadataLine(paper),
    /· 2026 · claimed venue: Example Conference ·/,
  );
  const ignore = () => undefined;
  const chips = (entry: RecommendedPaper) =>
    Array.from(
      buildDiscoveryRow({
        doc: dom.window.document,
        paper: entry,
        actions: {
          onOpen: ignore,
          onAdd: ignore,
          onOpenURL: ignore,
          onReviewInsight: ignore,
          onError: ignore,
        },
      }).querySelectorAll(".pp-recommendation-row__badges .pp-chip"),
      (chip) => chip?.textContent,
    );
  assert.deepEqual(chips(paper).slice(0, 2), [
    "Publication status could not be verified",
    "Claimed venue · agent-assessed (high)",
  ]);
  const verified = { ...paper, publicationClass: "verified_main" as const };
  assert.match(
    buildRecommendationMetadataLine(verified),
    /· 2026 · Example Conference ·/,
  );
  assert.equal(chips(verified)[1], "Leading venue · agent-assessed (high)");
});

test("Add to collection never writes a claimed venue into Zotero", async (t) => {
  t.after(createGlobalStateRestorer(["Zotero"]));
  let fields: Record<string, string> = {};
  let libraryItems: unknown[] = [];
  class Item {
    id = 9;
    libraryID = 1;
    setField(name: string, value: string) {
      fields[name] = value;
    }
    getField(name: string) {
      return fields[name] || "";
    }
    setCreators() {}
    getCreators() {
      return [{ firstName: "Ada", lastName: "Author" }];
    }
    isAttachment() {
      return false;
    }
    isNote() {
      return false;
    }
    async saveTx() {}
  }
  const collection = { id: 5, libraryID: 1, name: "C", hasItem: () => true };
  (globalThis as { Zotero?: unknown }).Zotero = {
    Item,
    Items: {
      getAsync: async () => ({ libraryID: 1 }),
      getAll: async () => libraryItems,
      get: () => libraryItems[0],
    },
    Collections: { getByLibrary: () => [collection] },
    getMainWindow: () => undefined,
  };
  const paper = claimedRecommendation();
  const add = async (entry: RecommendedPaper) => {
    const result = await addRecommendationToCollection({
      sourceItemID: 1,
      paper: entry,
    });
    return result.reusedExistingItem;
  };

  assert.equal(await add(paper), false);
  assert.equal(fields.title, "Claimed Paper");
  assert.equal(fields.publicationTitle, undefined);
  assert.match(fields.extra, /Publication class: unverified/);
  assert.doesNotMatch(JSON.stringify(fields), /Example Conference/);

  // An item that is already in the library gets only the note in Extra.
  fields = { title: "Claimed Paper", date: "2026", year: "2026" };
  libraryItems = [new Item()];
  assert.equal(await add(paper), true);
  assert.match(fields.extra, /Publication class: unverified/);
  assert.doesNotMatch(JSON.stringify(fields), /Example Conference/);

  // A DOI of the agent is saved only when the index gave the same one.
  const withDOI = { ...paper, doi: "10.5555/claimed.1" };
  fields = {};
  libraryItems = [];
  await add(withDOI);
  assert.doesNotMatch(JSON.stringify(fields), /10\.5555/);
  fields = {};
  await add({
    ...withDOI,
    publicationEvidence: [
      {
        ...paper.publicationEvidence![0],
        url: "https://doi.org/10.5555/CLAIMED.1",
      },
    ],
  });
  assert.equal(fields.DOI, "10.5555/claimed.1");
  assert.match(fields.extra, /Suggested DOI.*10\.5555\/claimed\.1/);

  // The index names an arXiv paper by its page.
  fields = {};
  await add({
    ...paper,
    doi: "10.48550/arxiv.2401.00001",
    publicationEvidence: [
      {
        ...paper.publicationEvidence![0],
        url: "https://arxiv.org/abs/2401.00001",
      },
    ],
  });
  assert.equal(fields.DOI, "10.48550/arxiv.2401.00001");

  // A verified venue is still saved.
  fields = {};
  libraryItems = [];
  const verified = { ...paper, publicationClass: "verified_journal" as const };
  await add(verified);
  assert.equal(fields.publicationTitle, "Example Conference");
  assert.match(
    buildDiscoveryEvidenceExtra(verified),
    /Suggested venue.*Example Conference/,
  );
});
