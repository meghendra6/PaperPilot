import { test, type TestContext } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  migrateDiscoveryResult,
  parseDiscoveryResult,
  parsePublicReviewInsight,
} from "../src/modules/discovery/parser";
import { buildDiscoveryQuestion } from "../src/modules/discovery/prompt";
import { inferDiscoveryIntent } from "../src/modules/discovery/prompt";
import {
  areLikelySamePaper,
  deduplicateDiscoveredPapers,
  discoveryRecordKey,
  normalizeDiscoveryTitle,
} from "../src/modules/discovery/normalize";
import {
  reconstructOfficialEvidence,
  verifyDiscoveryEvidenceLive,
} from "../src/modules/discovery/workflow";
import { inspectOfficialEvidenceURL } from "../src/modules/discovery/providers/officialEvidence";
import {
  crossrefProvider,
  openAlexProvider,
} from "../src/modules/discovery/providers/scholarly";
import type { DiscoveryProviderCandidate } from "../src/modules/discovery/types";
import { buildDiscoveryNoteMarkdown } from "../src/modules/note/discoveryNote";
import {
  buildDiscoveryEvidenceExtra,
  discoveryResultToRecommendationGroups,
} from "../src/modules/relatedRecommendations";

function paper(overrides: Record<string, unknown> = {}) {
  const value = {
    candidateID: "paper-1",
    title: "Verified Paper",
    authors: ["A. Author"],
    year: 2026,
    urls: ["https://proceedings.example.org/paper-1"],
    providerIDs: { index: "paper-1" },
    venueName: "Example Conference",
    track: "Main Conference",
    publicationClass: "verified_main",
    publicationEvidence: [
      {
        type: "official_proceedings",
        sourceName: "Official proceedings",
        url: "https://proceedings.example.org/paper-1",
        observedTitle: "Verified Paper",
        observedVenue: "Example Conference",
        observedTrack: "Main Conference",
        checkedAt: "2026-08-12T00:00:00.000Z",
        supports: ["identity", "published", "main_track"],
      },
    ],
    evidenceConfidence: "high",
    leadingVenueAssessment: {
      venueName: "Example Conference",
      fields: ["example field"],
      judgment: "leading",
      confidence: "high",
      basis: "Field-specific archival venue assessment.",
    },
    relationship: "direct",
    relevanceReason: "Studies the same problem and setting.",
    noveltyRelationship: "same_problem_different_method",
    ...overrides,
  };
  return {
    ...value,
    providerIDs: overrides.providerIDs || { index: String(value.candidateID) },
  };
}

interface OfficialPage {
  url: string;
  title: string;
  authors: string[];
  year: number;
  venueName: string;
  venueAcronym: string;
  html: string;
}

// Shortened copies of real proceedings pages, fetched in December 2026.
const OFFICIAL_PAGES = JSON.parse(
  readFileSync(
    join(__dirname, "fixtures", "discovery", "official-pages.json"),
    "utf8",
  ),
) as Record<string, OfficialPage>;

/** Verifies the agent's claim that a real page shows a main-conference paper. */
async function verifyOfficialPage(
  name: string,
  overrides: Partial<OfficialPage> = {},
) {
  const page = { ...OFFICIAL_PAGES[name], ...overrides };
  const venue = {
    venueName: page.venueName,
    venueAcronym: page.venueAcronym,
  };
  return verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([
        paper({
          title: page.title,
          authors: page.authors,
          year: page.year,
          ...venue,
          urls: [page.url],
          publicationEvidence: [
            {
              type: "official_proceedings",
              sourceName: "Official proceedings",
              url: page.url,
              observedTitle: page.title,
              observedVenue: page.venueName,
              observedTrack: "Main Conference",
              observedDecision: "Published",
              supports: ["identity", "published", "accepted", "main_track"],
            },
          ],
          leadingVenueAssessment: {
            ...venue,
            fields: ["machine learning"],
            judgment: "leading",
            confidence: "high",
            basis: "Flagship archival venue of the field.",
          },
        }),
      ]),
    ),
    fetch: (async () =>
      new Response(page.html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })) as typeof fetch,
  });
}

function result(papers: unknown[]) {
  const venueMap = new Map<string, unknown>();
  for (const raw of papers) {
    if (!raw || typeof raw !== "object") continue;
    const assessment = (raw as Record<string, unknown>).leadingVenueAssessment;
    if (!assessment || typeof assessment !== "object") continue;
    const name = String(
      (assessment as Record<string, unknown>).venueName || "",
    );
    if (name) venueMap.set(name, assessment);
  }
  return JSON.stringify({
    schemaVersion: 1,
    plan: {
      concernSummary: "Concern",
      primaryField: "Example field",
      adjacentFields: ["Adjacent field"],
      venues: [...venueMap.values()],
      queries: [
        { query: "example problem", family: "problem", rationale: "direct" },
        { query: "example method", family: "method", rationale: "mechanism" },
        {
          query: "example evaluation",
          family: "evaluation",
          rationale: "results",
        },
      ],
      scopeSummary: "Broad search followed by paper-level verification.",
    },
    verifiedMain: papers,
    otherPeerReviewed: [],
    noveltyRadar: [],
    excluded: [],
    limitations: [],
    completedAt: "2026-08-12T00:00:00.000Z",
  });
}

test("official evidence rejects an explicit empty DNS result before fetch", async () => {
  let fetched = false;
  await assert.rejects(
    inspectOfficialEvidenceURL({
      url: "https://example.org/program",
      resolveHost: async () => [],
      fetch: (async () => {
        fetched = true;
        return new Response("ok");
      }) as typeof fetch,
    }),
    /DNS resolution returned no addresses/,
  );
  assert.equal(fetched, false);
});

test("discovery normalizes strict-schema provider ID entries", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper({
        providerIDs: [
          { provider: "openalex", id: "W123" },
          { provider: "semantic-scholar", id: "S456" },
        ],
      }),
    ]),
  );
  assert.deepEqual(parsed.verifiedMain[0]?.providerIDs, {
    openalex: "W123",
    "semantic-scholar": "S456",
  });
});

function openReviewNotes(params: {
  forumID: string;
  decision?: string;
  venue?: string;
  venueID?: string;
  invitationPrefix?: string;
  officialReview?: boolean;
  extraNotes?: unknown[];
  title?: string;
  authors?: string[];
}) {
  const prefix = params.invitationPrefix || "Example.cc/2026/Conference";
  return [
    {
      id: params.forumID,
      forum: params.forumID,
      invitation: `${prefix}/-/Submission`,
      content: {
        ...(params.venue ? { venue: params.venue } : {}),
        ...(params.venueID ? { venueid: params.venueID } : {}),
        ...(params.title ? { title: params.title } : {}),
        ...(params.authors ? { authors: params.authors } : {}),
      },
    },
    ...(params.decision
      ? [
          {
            id: `${params.forumID}-decision`,
            forum: params.forumID,
            invitation: `${prefix}/Paper1/-/Decision`,
            content: { decision: params.decision },
          },
        ]
      : []),
    ...(params.officialReview
      ? [
          {
            id: `${params.forumID}-review`,
            forum: params.forumID,
            invitations: [`${prefix}/Paper1/-/Official_Review`],
            content: { review: { value: "Official review text" } },
          },
        ]
      : []),
    ...(params.extraNotes || []),
  ];
}

function openReviewFetch(params: {
  forumID: string;
  page: string;
  decision?: string;
  venue?: string;
  venueID?: string;
  invitationPrefix?: string;
  officialReview?: boolean;
  extraNotes?: unknown[];
}) {
  return (async (input: unknown) => {
    if (String(input).includes("openreview.net/notes?forum=")) {
      return new Response(JSON.stringify({ notes: openReviewNotes(params) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(params.page, {
      status: 200,
      headers: { "content-type": "text/html" },
    });
  }) as typeof fetch;
}

// Models OpenReview's anti-bot gate: anonymous page loads of /forum redirect
// to a /challenge interstitial while the notes API keeps answering normally.
function openReviewChallengeFetch(params: {
  forumID: string;
  title?: string;
  authors?: string[];
  decision?: string;
  venue?: string;
  venueID?: string;
  invitationPrefix?: string;
  officialReview?: boolean;
  notesStatus?: number;
}) {
  return (async (input: unknown) => {
    const url = String(input);
    if (url.includes("openreview.net/notes?forum=")) {
      if (params.notesStatus && params.notesStatus !== 200) {
        return new Response("unavailable", { status: params.notesStatus });
      }
      return new Response(JSON.stringify({ notes: openReviewNotes(params) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/challenge")) {
      return new Response(
        "<title>Just a moment…</title><main>Verifying you are human. openreview.net needs to review the security of your connection.</main>",
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    return new Response("", {
      status: 302,
      headers: {
        location: `https://openreview.net/challenge?redirect=${encodeURIComponent(
          `/forum?id=${params.forumID}`,
        )}`,
      },
    });
  }) as typeof fetch;
}

test("discovery keeps only high-confidence official main-track evidence in the primary lane", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper(),
      paper({
        candidateID: "workshop",
        title: "Workshop Paper",
        publicationClass: "verified_workshop",
        publicationEvidence: [
          {
            type: "scholarly_index",
            sourceName: "Index",
            url: "https://dblp.org/rec/workshop",
            observedTitle: "Workshop Paper",
            observedTrack: "Workshop",
            supports: ["identity", "published"],
          },
        ],
      }),
      paper({
        candidateID: "preprint",
        title: "Recent Preprint",
        publicationClass: "preprint_only",
        publicationEvidence: [],
        urls: ["https://arxiv.org/abs/2601.00001"],
      }),
      paper({
        candidateID: "rejected",
        title: "Rejected Paper",
        publicationClass: "rejected_or_withdrawn",
      }),
    ]),
  );

  assert.deepEqual(
    parsed.verifiedMain.map((entry) => entry.title),
    ["Verified Paper"],
  );
  assert.deepEqual(
    parsed.otherPeerReviewed.map((entry) => entry.title),
    ["Workshop Paper"],
  );
  assert.deepEqual(
    parsed.noveltyRadar.map((entry) => entry.title),
    ["Recent Preprint"],
  );
  assert.ok(
    parsed.excluded.some(
      (entry) =>
        entry.title === "Rejected Paper" &&
        entry.reason === "rejected_or_withdrawn",
    ),
  );
});

test("novelty-radar repositories do not have to appear in the leading-venue plan", () => {
  const payload = JSON.parse(
    result([
      paper(),
      paper({
        candidateID: "preprint",
        title: "Recent Preprint",
        venueName: "arXiv",
        publicationClass: "preprint_only",
        publicationEvidence: [],
        urls: ["https://arxiv.org/abs/2601.00001"],
        leadingVenueAssessment: {
          venueName: "arXiv",
          fields: ["example field"],
          judgment: "not_leading",
          confidence: "high",
          basis: "A preprint repository, not an archival conference venue.",
        },
      }),
    ]),
  );
  payload.plan.venues = payload.plan.venues.filter(
    (venue: { venueName: string }) => venue.venueName !== "arXiv",
  );

  const parsed = parseDiscoveryResult(JSON.stringify(payload));

  assert.deepEqual(
    parsed.noveltyRadar.map((entry) => entry.title),
    ["Recent Preprint"],
  );
  assert.deepEqual(
    parsed.plan.venues.map((venue) => venue.venueName),
    ["Example Conference"],
  );
});

test("a model label alone cannot qualify a main-conference paper", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper({
        title: "Unverified Main Claim",
        publicationEvidence: [
          {
            type: "scholarly_index",
            sourceName: "Index",
            url: "https://dblp.org/rec/example",
            observedTitle: "Unverified Main Claim",
            observedTrack: "Main Conference",
            checkedAt: "2026-08-12T00:00:00.000Z",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  assert.equal(parsed.verifiedMain.length, 0);
  assert.equal(parsed.otherPeerReviewed[0].title, "Unverified Main Claim");
  assert.equal(
    parsed.otherPeerReviewed[0].publicationClass,
    "published_track_unknown",
  );
});

test("a mislabeled workshop track and a retracted decision cannot enter the primary lane", () => {
  const mislabeledWorkshop = paper({
    candidateID: "mislabeled-workshop",
    title: "Mislabeled Workshop",
    track: "Workshop Paper",
    publicationEvidence: [
      {
        type: "official_proceedings",
        sourceName: "Official proceedings",
        url: "https://proceedings.example.org/workshop",
        observedTitle: "Mislabeled Workshop",
        observedTrack: "Workshop Paper",
        supports: ["identity", "published", "main_track"],
      },
    ],
  });
  const retracted = paper({
    candidateID: "retracted",
    title: "Retracted Paper",
    publicationEvidence: [
      {
        type: "official_decision",
        sourceName: "Official decision",
        url: "https://proceedings.example.org/retracted",
        observedTitle: "Retracted Paper",
        observedTrack: "Main Conference",
        observedDecision: "Retracted",
        supports: ["identity", "accepted", "main_track"],
      },
    ],
  });
  const parsed = parseDiscoveryResult(
    result([paper(), mislabeledWorkshop, retracted]),
  );
  assert.deepEqual(
    parsed.verifiedMain.map((entry) => entry.title),
    ["Verified Paper"],
  );
  assert.equal(
    parsed.otherPeerReviewed[0].publicationClass,
    "verified_workshop",
  );
  assert.ok(
    parsed.excluded.some(
      (entry) =>
        entry.title === "Retracted Paper" &&
        entry.reason === "rejected_or_withdrawn",
    ),
  );
});

test("official evidence must match the paper title and show a track", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper(),
      paper({
        title: "Mismatched Paper",
        publicationEvidence: [
          {
            type: "official_proceedings",
            sourceName: "Official proceedings",
            url: "https://proceedings.example.org/other",
            observedTitle: "A Different Paper",
            checkedAt: "2026-08-12T00:00:00.000Z",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  assert.deepEqual(
    parsed.verifiedMain.map((entry) => entry.title),
    ["Verified Paper"],
  );
  assert.ok(
    parsed.excluded.some((entry) => entry.title === "Mismatched Paper"),
  );
});

test("discovery deduplicates preprint and accepted versions by DOI", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper({ doi: "10.1000/example" }),
      paper({
        candidateID: "preprint-copy",
        title: "Verified Paper preprint",
        doi: "https://doi.org/10.1000/EXAMPLE",
        publicationClass: "preprint_only",
        publicationEvidence: [],
        urls: ["https://arxiv.org/abs/2601.00001"],
      }),
    ]),
  );
  assert.equal(
    parsed.verifiedMain.length +
      parsed.otherPeerReviewed.length +
      parsed.noveltyRadar.length,
    1,
  );
  assert.ok(parsed.excluded.some((entry) => entry.reason === "duplicate"));
  assert.equal(parsed.verifiedMain[0].publicationClass, "verified_main");
  assert.ok(
    parsed.verifiedMain[0].urls.includes("https://arxiv.org/abs/2601.00001"),
  );
});

test("discovery ignores agent-controlled provider-ID collisions and matches stable paper identity", () => {
  const base = paper({
    providerIDs: { openalex: "W1" },
    title: "A Paper: With Punctuation",
    authors: ["Ada Lovelace"],
  });
  assert.equal(
    areLikelySamePaper(base as any, {
      ...(base as any),
      doi: undefined,
      providerIDs: { openalex: "W1" },
      title: "Different index title",
    }),
    false,
  );
  assert.equal(
    areLikelySamePaper(base as any, {
      ...(base as any),
      doi: undefined,
      providerIDs: {},
      title: "A Paper With Punctuation",
      authors: ["A. Lovelace"],
    }),
    true,
  );
});

test("duplicate agent candidate IDs cannot cross-wire distinct paper rows", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper({ candidateID: "collision" }),
      paper({
        candidateID: "collision",
        title: "Distinct Verified Paper",
        authors: ["B. Researcher"],
        year: 2025,
        providerIDs: { source: "distinct" },
        urls: ["https://proceedings.example.org/distinct"],
        publicationEvidence: [
          {
            type: "official_proceedings",
            sourceName: "Official proceedings",
            url: "https://proceedings.example.org/distinct",
            observedTitle: "Distinct Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  assert.equal(parsed.verifiedMain.length, 2);
  assert.equal(
    new Set(parsed.verifiedMain.map((paper) => paper.candidateID)).size,
    2,
  );
});

test("ambiguous same-metadata rows remain separately addressable", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper({ candidateID: "collision" }),
      paper({
        candidateID: "collision",
        providerIDs: { source: "other" },
        urls: ["https://proceedings.example.org/paper-1-alternate"],
        publicationEvidence: [
          {
            type: "official_proceedings",
            sourceName: "Official proceedings",
            url: "https://proceedings.example.org/paper-1-alternate",
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  assert.equal(parsed.verifiedMain.length, 1);
  assert.equal(
    parsed.excluded.some((entry) => entry.reason === "duplicate"),
    true,
  );
});

test("discovery applies stable relationship ranking and hard result limits", () => {
  const entries = Array.from({ length: 13 }, (_, index) =>
    paper({
      candidateID: `rank-${index}`,
      providerIDs: { source: `rank-${index}` },
      title: `Ranked Paper ${String(index).padStart(2, "0")}`,
      relationship: index === 12 ? "direct" : "adjacent",
      publicationEvidence: [
        {
          type: "official_proceedings",
          sourceName: "Official proceedings",
          url: `https://proceedings.example.org/rank-${index}`,
          observedTitle: `Ranked Paper ${String(index).padStart(2, "0")}`,
          observedVenue: "Example Conference",
          observedTrack: "Main Conference",
          checkedAt: "2026-08-12T00:00:00.000Z",
          supports: ["identity", "published", "main_track"],
        },
      ],
    }),
  );
  const parsed = parseDiscoveryResult(result(entries));
  assert.equal(parsed.verifiedMain.length, 12);
  assert.match(parsed.verifiedMain[0].candidateID, /^paper:ranked paper 12:/);
  assert.ok(parsed.excluded.some((entry) => entry.reason === "result_limit"));
});

test("discovery rejects executable evidence URLs and invalid publication enums", () => {
  const parsed = parseDiscoveryResult(
    result([
      paper(),
      paper({
        candidateID: "bad-url",
        title: "Bad URL Claim",
        publicationEvidence: [
          {
            type: "official_proceedings",
            sourceName: "Unsafe",
            url: "javascript:alert(1)",
            observedTitle: "Bad URL Claim",
            observedTrack: "Main Conference",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
      paper({
        candidateID: "bad-enum",
        title: "Bad Enum Claim",
        publicationClass: "certainly_top_tier",
        publicationEvidence: [],
      }),
    ]),
  );
  assert.equal(parsed.verifiedMain.length, 1);
  assert.ok(
    parsed.excluded.some(
      (entry) =>
        entry.title === "Bad Enum Claim" &&
        entry.reason === "unsupported_claim",
    ),
  );
});

test("live evidence verification requires the official page to match the paper", async () => {
  const officialURL = "https://openreview.net/forum?id=verified-paper";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
      paper({
        candidateID: "published-peer",
        title: "Published Peer",
        publicationClass: "verified_journal",
        publicationEvidence: [
          {
            type: "scholarly_index",
            sourceName: "Index",
            url: "https://dblp.org/rec/published-peer",
            observedTitle: "Published Peer",
            supports: ["identity", "published"],
          },
        ],
      }),
    ]),
  );
  const matched = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "verified-paper",
      page: "<title>Example Conference</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
      decision: "Accept (Oral)",
      venue: "Example Conference Main Conference",
    }),
  });
  assert.equal(matched.verifiedMain.length, 1);
  assert.deepEqual(
    matched.excluded.filter((entry) => entry.title === "Published Peer"),
    [{ title: "Published Peer", reason: "unsupported_claim" }],
  );
  assert.ok(
    !matched.parseWarnings.some((warning) => /were omitted/.test(warning)),
  );

  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "verified-paper",
        page: "<title>A different work</title>",
        decision: "Accept (Oral)",
        venue: "Example Conference Main Conference",
      }),
    }),
    (error: Error) =>
      /verified against official sources/.test(error.message) &&
      /did not include any usable papers/.test(error.message) &&
      !/Invalid discovery JSON/.test(error.message),
  );
});

test("OpenReview challenge interstitial verifies through the registrar notes API", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-paper";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewChallengeFetch({
      forumID: "challenge-paper",
      title: "Verified Paper",
      authors: ["A. Author"],
      decision: "Accept (Oral)",
      venue: "Example Conference Main Conference",
      venueID: "Example.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
  assert.ok(
    verified.verifiedMain[0].publicationEvidence.some(
      (entry) =>
        entry.url === officialURL &&
        entry.supports.includes("identity") &&
        entry.supports.includes("accepted") &&
        entry.supports.includes("main_track"),
    ),
  );
});

test("OpenReview challenge fallback still requires registrar identity to match", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-mismatch";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewChallengeFetch({
        forumID: "challenge-mismatch",
        title: "A Different Work Entirely",
        authors: ["B. Other"],
        decision: "Accept (Oral)",
        venue: "Example Conference Main Conference",
        venueID: "Example.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("OpenReview challenge fallback fails closed when the notes API is unavailable", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-outage";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewChallengeFetch({
        forumID: "challenge-outage",
        title: "Verified Paper",
        authors: ["A. Author"],
        decision: "Accept (Oral)",
        venue: "Example Conference Main Conference",
        venueID: "Example.cc/2026/Conference",
        notesStatus: 503,
      }),
    }),
    /did not include any usable papers/,
  );
});

test("challenge fallback rejects authors that only match venue words", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-authors";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        authors: ["C. Conference"],
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewChallengeFetch({
        forumID: "challenge-authors",
        title: "Verified Paper",
        authors: ["B. Other"],
        decision: "Accept (Oral)",
        venue: "Example Conference Main Conference",
        venueID: "Example.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("duplicate claimed surnames cannot satisfy the registrar author match", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-twins";
  const claim = (candidateID: string) =>
    paper({
      candidateID,
      authors: ["Alice Smith", "Bob Smith"],
      urls: [officialURL],
      publicationEvidence: [
        {
          type: "official_decision",
          sourceName: "OpenReview",
          url: officialURL,
          observedTitle: "Verified Paper",
          observedVenue: "Example Conference",
          observedTrack: "Main Conference",
          observedDecision: "Accepted",
          supports: ["identity", "accepted", "main_track"],
        },
      ],
    });
  const fetchWithAuthors = (authors: string[]) =>
    openReviewChallengeFetch({
      forumID: "challenge-twins",
      title: "Verified Paper",
      authors,
      decision: "Accept (Oral)",
      venue: "Example Conference Main Conference",
      venueID: "Example.cc/2026/Conference",
    });
  // One shared surname must not count twice against two claimed authors.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([claim("twins-reject")])),
      fetch: fetchWithAuthors(["Mallory Smith", "Carol Brown"]),
    }),
    /did not include any usable papers/,
  );
  // Two genuine same-surname registrar authors still verify.
  const verified = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(result([claim("twins-accept")])),
    fetch: fetchWithAuthors(["Alice Smith", "Bob Smith"]),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("short and suffixed surnames cannot ride a single shared surname", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-suffix";
  const claim = (candidateID: string, authors: string[]) =>
    paper({
      candidateID,
      authors,
      urls: [officialURL],
      publicationEvidence: [
        {
          type: "official_decision",
          sourceName: "OpenReview",
          url: officialURL,
          observedTitle: "Verified Paper",
          observedVenue: "Example Conference",
          observedTrack: "Main Conference",
          observedDecision: "Accepted",
          supports: ["identity", "accepted", "main_track"],
        },
      ],
    });
  const fetchWithAuthors = (authors: string[]) =>
    openReviewChallengeFetch({
      forumID: "challenge-suffix",
      title: "Verified Paper",
      authors,
      decision: "Accept (Oral)",
      venue: "Example Conference Main Conference",
      venueID: "Example.cc/2026/Conference",
    });
  // A short surname must still count toward the required match total, so a
  // single shared surname cannot carry a conflicting short-surname author.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([claim("short-reject", ["Li", "Alice Smith"])]),
      ),
      fetch: fetchWithAuthors(["Wu", "Mallory Smith"]),
    }),
    /did not include any usable papers/,
  );
  // Genuine short surnames still verify by exact registrar equality.
  const shortOk = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([claim("short-accept", ["Li", "Alice Smith"])]),
    ),
    fetch: fetchWithAuthors(["Li", "Alice Smith"]),
  });
  assert.equal(shortOk.verifiedMain.length, 1);
  // Generational suffixes are not surnames.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([claim("suffix-reject", ["Alice Smith III", "Bob Jones III"])]),
      ),
      fetch: fetchWithAuthors(["Mallory Brown III", "Carol White III"]),
    }),
    /did not include any usable papers/,
  );
  const suffixOk = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([claim("suffix-accept", ["Alice Smith III", "Bob Jones III"])]),
    ),
    fetch: fetchWithAuthors(["Alice Smith III", "Bob Jones III"]),
  });
  assert.equal(suffixOk.verifiedMain.length, 1);
});

test("registrar surnames respect punctuation, diacritics, and late suffixes", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-names";
  const claim = (candidateID: string, authors: string[]) =>
    paper({
      candidateID,
      authors,
      urls: [officialURL],
      publicationEvidence: [
        {
          type: "official_decision",
          sourceName: "OpenReview",
          url: officialURL,
          observedTitle: "Verified Paper",
          observedVenue: "Example Conference",
          observedTrack: "Main Conference",
          observedDecision: "Accepted",
          supports: ["identity", "accepted", "main_track"],
        },
      ],
    });
  const fetchWithAuthors = (authors: string[]) =>
    openReviewChallengeFetch({
      forumID: "challenge-names",
      title: "Verified Paper",
      authors,
      decision: "Accept (Oral)",
      venue: "Example Conference Main Conference",
      venueID: "Example.cc/2026/Conference",
    });
  // "Connor" is not "O'Connor", and the given names conflict.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([claim("name-apostrophe", ["Alice Connor"])]),
      ),
      fetch: fetchWithAuthors(["Bob O'Connor"]),
    }),
    /did not include any usable papers/,
  );
  // Identical diacritic names must verify.
  const diacritics = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([claim("name-diacritics", ["José García", "Alice Smith"])]),
    ),
    fetch: fetchWithAuthors(["José García", "Alice Smith"]),
  });
  assert.equal(diacritics.verifiedMain.length, 1);
  // Suffixes beyond IV are not surnames.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([claim("name-vi", ["Alice Smith VI", "Bob Jones VI"])]),
      ),
      fetch: fetchWithAuthors(["Mallory Brown VI", "Carol White VI"]),
    }),
    /did not include any usable papers/,
  );
  const suffixV = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([claim("name-v", ["Alice Smith V"])]),
    ),
    fetch: fetchWithAuthors(["Alice Smith V"]),
  });
  assert.equal(suffixV.verifiedMain.length, 1);
});

test("cardinal venue words outside edition ordinals stay distinctive", async () => {
  const officialURL = "https://openreview.net/forum?id=one-health";
  const claim = (candidateID: string, venueName: string) =>
    paper({
      candidateID,
      venueName,
      venueAcronym: undefined,
      track: undefined,
      urls: [officialURL],
      publicationEvidence: [
        {
          type: "official_decision",
          sourceName: "OpenReview",
          url: officialURL,
          observedTitle: "Verified Paper",
          observedVenue: venueName,
          observedTrack: "Main Conference",
          observedDecision: "Accepted",
          supports: ["identity", "accepted", "main_track"],
        },
      ],
      leadingVenueAssessment: {
        venueName,
        fields: ["example field"],
        judgment: "leading",
        confidence: "high",
        basis: "Field-specific archival venue assessment.",
      },
    });
  const oneHealthFetch = openReviewChallengeFetch({
    forumID: "one-health",
    title: "Verified Paper",
    authors: ["A. Author"],
    decision: "Accept (Oral)",
    venue: "International One Health Conference Main Conference",
    venueID: "OneHealth.org/2026/Conference",
  });
  // "International Health Conference" is a different venue: "One" is a
  // meaningful name word here, not an edition ordinal.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([claim("one-health-wrong", "International Health Conference")]),
      ),
      fetch: oneHealthFetch,
    }),
    /did not include any usable papers/,
  );
  const genuine = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([
        claim("one-health-right", "International One Health Conference"),
      ]),
    ),
    fetch: oneHealthFetch,
  });
  assert.equal(genuine.verifiedMain.length, 1);
});

test("cardinals after an edition ordinal stay distinctive", async () => {
  const officialURL = "https://openreview.net/forum?id=first-one-health";
  const claim = (candidateID: string, venueName: string) =>
    paper({
      candidateID,
      venueName,
      venueAcronym: undefined,
      track: undefined,
      urls: [officialURL],
      publicationEvidence: [
        {
          type: "official_decision",
          sourceName: "OpenReview",
          url: officialURL,
          observedTitle: "Verified Paper",
          observedVenue: venueName,
          observedTrack: "Main Conference",
          observedDecision: "Accepted",
          supports: ["identity", "accepted", "main_track"],
        },
      ],
      leadingVenueAssessment: {
        venueName,
        fields: ["example field"],
        judgment: "leading",
        confidence: "high",
        basis: "Field-specific archival venue assessment.",
      },
    });
  const registrarFetch = openReviewChallengeFetch({
    forumID: "first-one-health",
    title: "Verified Paper",
    authors: ["A. Author"],
    decision: "Accept (Oral)",
    venue: "First One Health Conference Main Conference",
    venueID: "OneHealth.org/2026/Conference",
  });
  // Only the leading ordinal is an edition marker; "One" after it is part of
  // the venue's name, so "First Health Conference" is a different venue.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([claim("first-one-wrong", "First Health Conference")]),
      ),
      fetch: registrarFetch,
    }),
    /did not include any usable papers/,
  );
  const genuine = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([claim("first-one-right", "First One Health Conference")]),
    ),
    fetch: registrarFetch,
  });
  assert.equal(genuine.verifiedMain.length, 1);
});

test("a conjunction inside a compound ordinal does not break agreement", async () => {
  const officialURL = "https://openreview.net/forum?id=hundred-and-first";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: "International Conference on Learning Representations",
        venueAcronym: undefined,
        track: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue:
              "International Conference on Learning Representations",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: "International Conference on Learning Representations",
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewChallengeFetch({
      forumID: "hundred-and-first",
      title: "Verified Paper",
      authors: ["A. Author"],
      decision: "Accept (Oral)",
      venue:
        "The One Hundred and First International Conference on Learning Representations 2026 Poster",
      venueID: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("author matching does not depend on registrar ordering", async () => {
  const officialURL = "https://openreview.net/forum?id=author-order";
  const discovery = () =>
    parseDiscoveryResult(
      result([
        paper({
          authors: ["A. Smith", "Alice Smith"],
          urls: [officialURL],
          publicationEvidence: [
            {
              type: "official_decision",
              sourceName: "OpenReview",
              url: officialURL,
              observedTitle: "Verified Paper",
              observedVenue: "Example Conference",
              observedTrack: "Main Conference",
              observedDecision: "Accepted",
              supports: ["identity", "accepted", "main_track"],
            },
          ],
        }),
      ]),
    );
  const fetchWithAuthors = (authors: string[]) =>
    openReviewChallengeFetch({
      forumID: "author-order",
      title: "Verified Paper",
      authors,
      decision: "Accept (Oral)",
      venue: "Example Conference Main Conference",
      venueID: "Example.cc/2026/Conference",
    });
  // "A. Smith" must not greedily consume "Alice Smith" and strand the exact
  // "Alice Smith" claim on the incompatible "Alan Smith".
  const forward = await verifyDiscoveryEvidenceLive({
    discovery: discovery(),
    fetch: fetchWithAuthors(["Alice Smith", "Alan Smith"]),
  });
  assert.equal(forward.verifiedMain.length, 1);
  const reversed = await verifyDiscoveryEvidenceLive({
    discovery: discovery(),
    fetch: fetchWithAuthors(["Alan Smith", "Alice Smith"]),
  });
  assert.equal(reversed.verifiedMain.length, 1);
});

test("composite spelled ordinals cannot mint fake venue aliases", () => {
  const officialURL = "https://openreview.net/forum?id=ordinal-hundredth";
  const assessment = {
    venueName:
      "The One Hundredth International Conference on Learning Representations",
    fields: ["example field"],
    judgment: "leading",
    confidence: "high",
    basis: "Field-specific archival venue assessment.",
  };
  assert.throws(
    () =>
      parseDiscoveryResult(
        result([
          paper({
            venueName: "OICLR",
            track: undefined,
            urls: [officialURL],
            publicationEvidence: [
              {
                type: "official_decision",
                sourceName: "OpenReview",
                url: officialURL,
                observedTitle: "Verified Paper",
                observedVenue: "OICLR",
                observedTrack: "Poster",
                observedDecision: "Accepted",
                supports: ["identity", "accepted", "main_track"],
              },
            ],
            leadingVenueAssessment: assessment,
          }),
        ]),
      ),
    /did not include any usable papers/,
  );
});

test("higher spelled ordinals cannot mint fake venue aliases at parse time", () => {
  const officialURL = "https://openreview.net/forum?id=ordinal-sixty";
  const rejectAtParse = (venueName: string) => {
    const assessment = {
      venueName,
      fields: ["example field"],
      judgment: "leading",
      confidence: "high",
      basis: "Field-specific archival venue assessment.",
    };
    assert.throws(
      () =>
        parseDiscoveryResult(
          result([
            paper({
              venueName: "SILR",
              track: undefined,
              urls: [officialURL],
              publicationEvidence: [
                {
                  type: "official_decision",
                  sourceName: "OpenReview",
                  url: officialURL,
                  observedTitle: "Verified Paper",
                  observedVenue: "SILR",
                  observedTrack: "Poster",
                  observedDecision: "Accepted",
                  supports: ["identity", "accepted", "main_track"],
                },
              ],
              leadingVenueAssessment: assessment,
            }),
          ]),
        ),
      /did not include any usable papers/,
    );
  };
  rejectAtParse(
    "The Sixtieth International Conference on Learning Representations",
  );
  rejectAtParse(
    "The Sixty-First International Conference on Learning Representations",
  );
});

test("challenge fallback binds the claimed year to the registrar edition surface", async () => {
  const officialURL = "https://openreview.net/forum?id=challenge-2025";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        year: 2025,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  // The forum id and any registrar title digits must not satisfy the claimed
  // year; only the registrar venue/venueid/invitation edition surface may.
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewChallengeFetch({
        forumID: "challenge-2025",
        title: "Verified Paper",
        authors: ["A. Author"],
        decision: "Accept (Oral)",
        venue: "Example Conference Main Conference",
        venueID: "Example.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("spelled-ordinal initials cannot mint a fake venue alias", async () => {
  const officialURL = "https://openreview.net/forum?id=ordinal-alias";
  const assessment = {
    venueName:
      "The Twelfth International Conference on Learning Representations",
    fields: ["example field"],
    judgment: "leading",
    confidence: "high",
    basis: "Field-specific archival venue assessment.",
  };
  const discovery = () =>
    parseDiscoveryResult(
      result([
        paper({
          venueName: "TILR",
          track: undefined,
          urls: [officialURL],
          publicationEvidence: [
            {
              type: "official_decision",
              sourceName: "OpenReview",
              url: officialURL,
              observedTitle: "Verified Paper",
              observedVenue: "TILR",
              observedTrack: "Poster",
              observedDecision: "Accepted",
              supports: ["identity", "accepted", "main_track"],
            },
          ],
          leadingVenueAssessment: assessment,
        }),
      ]),
    );
  await assert.rejects(
    (async () =>
      verifyDiscoveryEvidenceLive({
        discovery: discovery(),
        fetch: openReviewFetch({
          forumID: "ordinal-alias",
          page: "<title>ICLR 2026</title><main>Verified Paper — A. Author — 2026 — ICLR 2026</main>",
          decision: "Accept (Poster)",
          venue: "ICLR 2026 Poster",
          venueID: "ICLR.cc/2026/Conference",
        }),
      }))(),
    /did not include any usable papers/,
  );
});

test("OpenReview reviewer prose cannot impersonate an official decision", async () => {
  const officialURL = "https://openreview.net/forum?id=review-prose";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            supports: ["identity", "accepted"],
          },
        ],
        publicationClass: "under_review_or_submission",
      }),
    ]),
  );
  const reviewerProse = {
    forumID: "review-prose",
    page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference. Reviewer comment: Decision: Accept — Venue: Main Conference.</main>",
    extraNotes: [
      {
        id: "review-prose-comment",
        forum: "review-prose",
        invitation: "Example.cc/2026/Conference/Paper1/-/Official_Comment",
        content: {
          comment: "Decision: Accept — Venue: Main Conference",
        },
      },
    ],
  };
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch(reviewerProse),
  });
  assert.equal(verified.verifiedMain.length, 0);
  assert.equal(verified.noveltyRadar.length, 1);

  const claimedMain = parseDiscoveryResult(
    result([
      paper({
        urls: ["https://openreview.net/forum?id=review-prose"],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: "https://openreview.net/forum?id=review-prose",
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: claimedMain,
      fetch: openReviewFetch(reviewerProse),
    }),
    /did not include any usable papers/,
  );
});

test("an official OpenReview decision cannot ride a prose-only venue match", async () => {
  const officialURL = "https://openreview.net/forum?id=wrong-venue";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "wrong-venue",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
        decision: "Accept (Poster)",
        venue: "Unrelated Symposium 2026 Poster",
        invitationPrefix: "UnrelatedSymposium.org/2026/Symposium",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("official OpenReview status accepts a full venue name against acronym ids", async () => {
  const officialURL = "https://openreview.net/forum?id=full-name";
  const fullName = "International Conference on Learning Representations";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: fullName,
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: fullName,
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: fullName,
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "full-name",
      page: `<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — ${fullName}</main>`,
      decision: "Accept (Poster)",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("edition-bearing full venue names still bind to acronym ids", async () => {
  const officialURL = "https://openreview.net/forum?id=edition-name";
  const editionName =
    "International Conference on Learning Representations 2026";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: editionName,
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: editionName,
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: editionName,
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "edition-name",
      page: `<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — ${editionName}</main>`,
      decision: "Accept (Poster)",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("a generic single-word venue claim cannot bind an official decision", async () => {
  const officialURL = "https://openreview.net/forum?id=generic-word";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: "Meeting",
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Meeting",
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: "Meeting",
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "generic-word",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Meeting</main>",
        decision: "Accept (Poster)",
        venue: "Example Meeting 2026 Poster",
        invitationPrefix: "ExampleMeeting.org/2026/Meeting",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("shared initials cannot bind a claim across different full venue names", async () => {
  const officialURL = "https://openreview.net/forum?id=initials-collision";
  const claimedName = "International Conference on Learning Research";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: claimedName,
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: claimedName,
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: claimedName,
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "initials-collision",
        page: `<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — ${claimedName}</main>`,
        decision: "Accept (Poster)",
        venue:
          "International Conference on Learning Representations 2026 Poster",
        invitationPrefix: "ICLR.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("a generic multi-word claim cannot bind a distinctive official venue", async () => {
  const officialURL = "https://openreview.net/forum?id=generic-phrase";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: "International Conference",
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "International Conference",
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: "International Conference",
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "generic-phrase",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — International Conference</main>",
        decision: "Accept (Poster)",
        venue:
          "International Conference on Learning Representations 2026 Poster",
        invitationPrefix: "ICLR.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("a venueid cannot bridge initials across different full venue names", async () => {
  const officialURL = "https://openreview.net/forum?id=venueid-collision";
  const claimedName = "International Conference on Learning Research";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: claimedName,
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: claimedName,
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: claimedName,
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "venueid-collision",
        page: `<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — ${claimedName}</main>`,
        decision: "Accept (Poster)",
        venue:
          "International Conference on Learning Representations 2026 Poster",
        venueID: "ICLR.cc/2026/Conference",
        invitationPrefix: "ICLR.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

function openReviewVenueClaimPaper(params: {
  url: string;
  venueName: string;
  venueAcronym?: string;
}) {
  return paper({
    venueName: params.venueName,
    venueAcronym: params.venueAcronym,
    urls: [params.url],
    publicationEvidence: [
      {
        type: "official_decision",
        sourceName: "OpenReview",
        url: params.url,
        observedTitle: "Verified Paper",
        observedVenue: params.venueName,
        observedTrack: "Poster",
        observedDecision: "Accepted",
        supports: ["identity", "accepted", "main_track"],
      },
    ],
    leadingVenueAssessment: {
      venueName: params.venueName,
      ...(params.venueAcronym ? { venueAcronym: params.venueAcronym } : {}),
      fields: ["example field"],
      judgment: "leading",
      confidence: "high",
      basis: "Field-specific archival venue assessment.",
    },
  });
}

test("a correct assessment cannot rescue conflicting paper venue metadata", async () => {
  const officialURL = "https://openreview.net/forum?id=cross-source";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: "International Symposium on Learning Representations",
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue:
              "International Conference on Learning Representations",
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: "International Conference on Learning Representations",
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "cross-source",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — International Symposium on Learning Representations</main>",
        decision: "Accept (Poster)",
        venue:
          "International Conference on Learning Representations 2026 Poster",
        venueID: "ICLR.cc/2026/Conference",
        invitationPrefix: "ICLR.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("acronym-only agreement records the registrar token without any acronym field", async () => {
  const officialURL = "https://openreview.net/forum?id=no-acronym-expansion";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName: "International Conference on Learning Research",
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "no-acronym-expansion",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — International Conference on Learning Research</main>",
      decision: "Accept (Poster)",
      venue: "ICLR 2026 Poster",
      venueID: "ICLR.cc/2026/Conference",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
  assert.equal(
    verified.verifiedMain[0].publicationEvidence[0].observedVenue,
    "ICLR",
  );
});

test("descriptive parentheticals stay distinctive and can conflict", async () => {
  const officialURL = "https://openreview.net/forum?id=parenthetical-conflict";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName: "Conference on Trustworthy Learning (Security)",
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "parenthetical-conflict",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Conference on Trustworthy Learning (Security)</main>",
        decision: "Accept (Poster)",
        venue: "Conference on Trustworthy Learning (Healthcare) 2026 Poster",
        invitationPrefix: "TrustworthyLearning.org/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("spelled ordinals in the claimed name do not block acronym agreement", async () => {
  const officialURL = "https://openreview.net/forum?id=claim-ordinal";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName:
          "The Twelfth International Conference on Learning Representations",
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "claim-ordinal",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — The Twelfth International Conference on Learning Representations</main>",
      decision: "Accept (Poster)",
      venue: "ICLR 2026 Poster",
      venueID: "ICLR.cc/2026/Conference",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("a shared modifier cannot override a venue-type disagreement", async () => {
  const officialURL = "https://openreview.net/forum?id=type-conflict";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName: "International Symposium on Learning Representations",
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "type-conflict",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — International Symposium on Learning Representations</main>",
        decision: "Accept (Poster)",
        venue:
          "International Conference on Learning Representations 2026 Poster",
        venueID: "ICLR.cc/2026/Conference",
        invitationPrefix: "ICLR.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("an initials-inconsistent claimed name cannot be rescued by an acronym", async () => {
  const officialURL = "https://openreview.net/forum?id=unrelated-name";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName: "Quantum Biology Conference",
        venueAcronym: "ICLR",
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "unrelated-name",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Quantum Biology Conference</main>",
        decision: "Accept (Poster)",
        venue: "ICLR 2026 Poster",
        venueID: "ICLR.cc/2026/Conference",
        invitationPrefix: "ICLR.cc/2026/Conference",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("an unverified same-initials expansion is recorded as the verified acronym", async () => {
  const officialURL = "https://openreview.net/forum?id=unverified-expansion";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName: "International Conference on Learning Research",
        venueAcronym: "ICLR",
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "unverified-expansion",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — International Conference on Learning Research</main>",
      decision: "Accept (Poster)",
      venue: "ICLR 2026 Poster",
      venueID: "ICLR.cc/2026/Conference",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  // The claimed expansion cannot be verified against an acronym-style field,
  // so the evidence endorses only the registrar-verified acronym.
  assert.equal(verified.verifiedMain.length, 1);
  assert.equal(
    verified.verifiedMain[0].publicationEvidence[0].observedVenue,
    "ICLR",
  );
});

test("a parenthetical acronym does not poison full-name agreement", async () => {
  const officialURL = "https://openreview.net/forum?id=parenthetical";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName:
          "International Conference on Learning Representations (ICLR)",
        venueAcronym: "ICLR",
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "parenthetical",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — International Conference on Learning Representations (ICLR)</main>",
      decision: "Accept (Poster)",
      venue: "International Conference on Learning Representations 2026 Poster",
      venueID: "ICLR.cc/2026/Conference",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("spelled edition ordinals do not block official venue agreement", async () => {
  const officialURL = "https://openreview.net/forum?id=spelled-ordinal";
  const fullName = "International Conference on Learning Representations";
  const discovery = parseDiscoveryResult(
    result([
      openReviewVenueClaimPaper({
        url: officialURL,
        venueName: fullName,
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "spelled-ordinal",
      page: `<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — ${fullName}</main>`,
      decision: "Accept (Poster)",
      venue:
        "The Twelfth International Conference on Learning Representations 2026 Poster",
      venueID: "ICLR.cc/2026/Conference",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("an acronym claim binds a spelled-out official venue through registrar ids", async () => {
  const officialURL = "https://openreview.net/forum?id=acronym-claim";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: "ICLR",
        venueAcronym: "ICLR",
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "ICLR",
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: "ICLR",
          venueAcronym: "ICLR",
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "acronym-claim",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — ICLR</main>",
      decision: "Accept (Poster)",
      venue: "International Conference on Learning Representations 2026 Poster",
      venueID: "ICLR.cc/2026/Conference",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("an acronym-style official venue field accepts the full-name claim", async () => {
  const officialURL = "https://openreview.net/forum?id=acronym-field";
  const fullName = "International Conference on Learning Representations";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        venueName: fullName,
        venueAcronym: undefined,
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: fullName,
            observedTrack: "Poster",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
        leadingVenueAssessment: {
          venueName: fullName,
          fields: ["example field"],
          judgment: "leading",
          confidence: "high",
          basis: "Field-specific archival venue assessment.",
        },
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "acronym-field",
      page: `<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — ${fullName}</main>`,
      decision: "Accept (Poster)",
      venue: "ICLR 2026 Poster",
      invitationPrefix: "ICLR.cc/2026/Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 1);
});

test("a similarly named venue's official decision cannot validate the claim", async () => {
  const officialURL = "https://openreview.net/forum?id=similar-name";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: openReviewFetch({
        forumID: "similar-name",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
        decision: "Accept (Poster)",
        venue: "Example Symposium 2026 Poster",
        invitationPrefix: "ExampleSymposium.org/2026/Symposium",
      }),
    }),
    /did not include any usable papers/,
  );
});

test("a bare OpenReview acceptance without a track marker stays track-unknown", async () => {
  const officialURL = "https://openreview.net/forum?id=bare-accept";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialURL],
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: officialURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "bare-accept",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
      decision: "Accept",
      venue: "Example Conference",
    }),
  });
  assert.equal(verified.verifiedMain.length, 0);
  assert.equal(
    verified.otherPeerReviewed[0]?.publicationClass,
    "published_track_unknown",
  );
});

test("live submission evidence preserves an identity-bound OpenReview forum", async () => {
  const forum = "https://openreview.net/forum?id=active-submission";
  const submission = paper({
    publicationClass: "under_review_or_submission",
    urls: [forum],
    publicationEvidence: [
      {
        type: "official_decision",
        sourceName: "OpenReview",
        url: forum,
        supports: ["identity", "reviews_available"],
      },
    ],
  });
  const discovery = parseDiscoveryResult(result([submission]));
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    providerCandidates: [
      {
        provider: "openalex",
        providerID: "W1",
        title: "Verified Paper",
        authors: ["A. Author"],
        year: 2026,
        urls: ["https://openalex.org/W1"],
      },
    ],
    fetch: openReviewFetch({
      forumID: "active-submission",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
      officialReview: true,
    }),
  });
  assert.equal(verified.noveltyRadar.length, 1);
  assert.ok(
    verified.noveltyRadar[0].publicationEvidence.some(
      (entry) => entry.type === "official_decision" && entry.url === forum,
    ),
  );
});

test("a provider match cannot validate an unrelated repository URL", async () => {
  const preprint = paper({
    publicationClass: "preprint_only",
    urls: ["https://arxiv.org/abs/9999.99999"],
    publicationEvidence: [],
  });
  const discovery = parseDiscoveryResult(result([preprint]));
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      providerCandidates: [
        {
          provider: "openalex",
          providerID: "W1",
          title: "Verified Paper",
          authors: ["A. Author"],
          year: 2026,
          urls: ["https://openalex.org/W1"],
        },
      ],
    }),
    /usable papers/i,
  );
});

test("provider evidence uses the shared bound URL even when it is listed second", async () => {
  const arxivURL = "https://arxiv.org/abs/9999.99999";
  const preprint = paper({
    publicationClass: "preprint_only",
    urls: [arxivURL],
    publicationEvidence: [],
  });
  const verified = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(result([preprint])),
    providerCandidates: [
      {
        provider: "openalex",
        providerID: "W1",
        title: "Verified Paper",
        authors: ["A. Author"],
        year: 2026,
        urls: ["https://openalex.org/W1", arxivURL],
      },
    ],
  });

  assert.equal(verified.noveltyRadar.length, 1);
  assert.equal(verified.noveltyRadar[0].publicationEvidence[0]?.url, arxivURL);
});

test("the radar keeps a preprint in every link form of the provider's record", async () => {
  // OpenAlex lists this paper as http://arxiv.org/abs/2603.13243.
  const [candidate] = await openAlexProvider.search("diffusion", {
    fetch: (async () =>
      new Response(
        readFileSync(
          join(
            __dirname,
            "fixtures",
            "discovery",
            "provider-openalex-preprint.json",
          ),
          "utf8",
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch,
  });
  const verify = (url: string) =>
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([
          paper({
            title: candidate.title,
            authors: candidate.authors,
            year: candidate.year,
            publicationClass: "preprint_only",
            urls: [url],
            publicationEvidence: [],
          }),
        ]),
      ),
      providerCandidates: [candidate],
      fetch: (async () => new Response("", { status: 404 })) as typeof fetch,
    });
  for (const url of [
    "https://arxiv.org/abs/2603.13243",
    "https://arxiv.org/abs/2603.13243v2",
    "https://www.arxiv.org/pdf/2603.13243v1.pdf",
    "https://arxiv.org/html/2603.13243",
    "https://doi.org/10.48550/arXiv.2603.13243",
  ]) {
    const [entry] = (await verify(url)).noveltyRadar;
    assert.deepEqual(entry?.urls, ["https://arxiv.org/abs/2603.13243"], url);
    assert.equal(entry.publicationEvidence[0].type, "scholarly_index");
  }
  // The same title with another paper's arXiv ID is not the provider's record.
  await assert.rejects(
    verify("https://arxiv.org/abs/2603.13244"),
    /usable papers/i,
  );
});

test("record keys join the links of one preprint and keep others apart", () => {
  for (const [left, right] of [
    [
      "https://papers.ssrn.com/sol3/papers.cfm?abstract_id=5074652",
      "https://doi.org/10.2139/ssrn.5074652",
    ],
    [
      "https://www.biorxiv.org/content/10.1101/2023.01.02.522517v2.full",
      "http://dx.doi.org/10.1101/2023.01.02.522517",
    ],
    [
      "https://arxiv.org/pdf/cs/0112017v1",
      "https://doi.org/10.48550/arXiv.cs/0112017",
    ],
    ["http://venue.example.org/paper-1", "https://venue.example.org/paper-1"],
  ]) {
    assert.equal(discoveryRecordKey(left), discoveryRecordKey(right), left);
  }
  assert.notEqual(
    discoveryRecordKey("https://arxiv.org/abs/2401.00001"),
    discoveryRecordKey("https://arxiv.org/abs/2401.00002"),
  );
  assert.notEqual(
    discoveryRecordKey("https://venue.example.org/paper?id=1"),
    discoveryRecordKey("https://venue.example.org/paper?id=2"),
  );
});

test("malformed DOI text cannot bypass author and year identity", () => {
  assert.throws(
    () =>
      parseDiscoveryResult(
        result([paper({ doi: "iclr", authors: [], urls: [] })]),
      ),
    /usable papers/i,
  );
});

test("a copied DOI absent from the official page cannot replace author identity", () => {
  const inspection: Parameters<typeof reconstructOfficialEvidence>[1] = {
    url: "https://proceedings.mlr.press/v300/verified.html",
    hostname: "proceedings.mlr.press",
    sourceFamily: "pmlr",
    pageTitle: "Verified Paper",
    searchableText: "Verified Paper — 2026 — Example Conference — Poster",
    linkedHostnames: [],
    contentType: "text/html",
    checkedAt: "2026-08-17T00:00:00.000Z",
    bodyInspected: true,
  };
  const copied = paper({
    authors: [],
    doi: "10.9999/copied-from-another-paper",
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  assert.equal(reconstructOfficialEvidence(copied, inspection), undefined);

  const onPageDOI = reconstructOfficialEvidence(copied, {
    ...inspection,
    searchableText:
      "Verified Paper — 2026 — Example Conference — Poster — DOI: 10.9999/copied-from-another-paper",
  });
  assert.ok(onPageDOI?.supports.includes("identity"));
});

test("dedup follows DOI, trusted stable identity, and compatible title years", () => {
  const base = parseDiscoveryResult(result([paper()])).verifiedMain[0];
  const merged = deduplicateDiscoveredPapers([
    { ...base, candidateID: "agent-a", year: 2025 },
    { ...base, candidateID: "agent-b", year: 2026 },
  ]);
  assert.equal(merged.papers.length, 1);
  assert.equal(
    areLikelySamePaper(
      { ...base, providerIDs: { openalex: "W1" } },
      { ...base, title: "Different metadata", providerIDs: { openalex: "W1" } },
      { trustProviderIDs: true },
    ),
    false,
  );
});

test("a copied DOI cannot merge materially conflicting paper identities", () => {
  assert.equal(
    areLikelySamePaper(
      {
        title: "Real Paper",
        authors: ["Alice Author"],
        year: 2026,
        doi: "10.1234/shared",
        providerIDs: {},
      },
      {
        title: "Completely Different",
        authors: ["Bob Other"],
        year: 1999,
        doi: "10.1234/shared",
        providerIDs: {},
      },
    ),
    false,
  );
});

test("live verification reconstructs track and rejection instead of trusting agent evidence", async () => {
  const discovery = parseDiscoveryResult(result([paper()]));
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: (async () =>
        new Response(
          "<title>Verified Paper</title><main>Verified Paper — Example Conference — Workshop submission — rejected</main>",
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch,
    }),
    /did not include any usable papers/,
  );
});

test("live verification discards unbound agent landing URLs", async () => {
  const official = "https://proceedings.mlr.press/v300/verified.html";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [official, "https://attacker.example/phish"],
        providerIDs: {},
        publicationEvidence: [
          {
            type: "official_proceedings",
            sourceName: "PMLR",
            url: official,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Poster",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: (async () =>
      new Response(
        "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference — Track: Main Conference</main>",
        { status: 200, headers: { "content-type": "text/html" } },
      )) as typeof fetch,
  });
  assert.deepEqual(verified.verifiedMain[0].urls, [official]);
});

test("provider partial-failure limitations survive live verification", async () => {
  const official = "https://proceedings.mlr.press/v300/verified.html";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [official],
        providerIDs: {},
        publicationEvidence: [
          {
            type: "official_proceedings",
            sourceName: "PMLR",
            url: official,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Poster",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    limitations: [
      "Live scholarly provider openalex failed: request timed out.",
      "Live scholarly provider openalex failed: request timed out.",
    ],
    fetch: (async () =>
      new Response(
        "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference — Track: Main Conference</main>",
        { status: 200, headers: { "content-type": "text/html" } },
      )) as typeof fetch,
  });
  assert.equal(verified.verifiedMain.length, 1);
  assert.equal(
    verified.limitations.filter((entry) => /openalex failed/i.test(entry))
      .length,
    1,
  );
});

test("a citation on an unrelated proceedings page cannot become the primary record", () => {
  const candidate = paper({
    title: "Verified Machine Paper With Long Title",
    authors: ["Alice Author"],
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  assert.equal(
    reconstructOfficialEvidence(candidate, {
      url: "https://proceedings.mlr.press/v999/unrelated.html",
      hostname: "proceedings.mlr.press",
      sourceFamily: "pmlr",
      pageTitle: "Completely Different Paper — Example Conference 2026",
      searchableText:
        "Completely Different Paper — Bob Other — 2026. References: Verified Machine Paper With Long Title — Alice Author — 2026 — poster.",
      linkedHostnames: [],
      contentType: "text/html",
      checkedAt: "2026-08-14T00:00:00.000Z",
      bodyInspected: true,
    }),
    undefined,
  );
});

test("official program listing is sufficient acceptance evidence without boilerplate accepted text", async () => {
  const officialProgramURL = "https://exampleconference.org/program";
  const publisherURL = "https://dl.acm.org/doi/10.5555/example";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialProgramURL],
        publicationEvidence: [
          {
            type: "official_program",
            sourceName: "Conference program",
            url: officialProgramURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
          {
            type: "publisher_proceedings",
            sourceName: "ACM Digital Library",
            url: publisherURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            supports: ["identity", "published"],
          },
        ],
      }),
    ]),
  );

  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: (async (input) =>
      new Response(
        String(input) === publisherURL
          ? '<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference <a href="https://exampleconference.org/program">Official program</a></main>'
          : "<title>Example Conference Main Program</title><main>Session 2A — Verified Paper — A. Author — 2026</main>",
        { status: 200, headers: { "content-type": "text/html" } },
      )) as typeof fetch,
  });

  assert.equal(verified.verifiedMain.length, 1);
  assert.equal(
    verified.verifiedMain[0].publicationEvidence[0].observedDecision,
    "Listed in official program",
  );
});

test("a registered venue program binds entry authors to edition year", () => {
  const candidate = paper({
    title: "Adaptive Insertion Policies for High Performance Caching",
    authors: ["Moinuddin K. Qureshi", "Aamer Jaleel"],
    year: 2007,
    venueName: "International Symposium on Computer Architecture",
    venueAcronym: "ISCA",
    leadingVenueAssessment: {
      venueName: "International Symposium on Computer Architecture",
      venueAcronym: "ISCA",
      fields: ["computer architecture"],
      judgment: "leading",
      confidence: "high",
      basis: "Flagship archival computer architecture venue.",
    },
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  const evidence = reconstructOfficialEvidence(candidate, {
    url: "https://iscaconf.org/isca2007/program.html",
    hostname: "iscaconf.org",
    sourceFamily: "isca",
    pageTitle: "ISCA 2007 Main Program",
    searchableText:
      "SESSION 8-A: MEMORY AND CACHES Adaptive Insertion Policies for High Performance Caching Moinuddin K Qureshi, University of Texas Aamer Jaleel, Intel",
    linkedHostnames: [],
    contentType: "text/html",
    checkedAt: "2026-08-14T00:00:00.000Z",
    bodyInspected: true,
  });
  assert.ok(evidence?.supports.includes("accepted"));
  assert.ok(evidence?.supports.includes("main_track"));
});

test("official workshop program cannot be inferred as a main-track listing", async () => {
  const officialProgramURL = "https://conference.example.org/workshops/program";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [officialProgramURL],
        publicationEvidence: [
          {
            type: "official_program",
            sourceName: "Conference program",
            url: officialProgramURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );

  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: (async () =>
        new Response(
          "<title>Example Conference workshop program</title><main>Workshop session — Verified Paper</main>",
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch,
    }),
    /did not include any usable papers/,
  );
});

test("public review links remain hidden until a live official-page recheck", async () => {
  const reviewURL = "https://openreview.net/forum?id=verified-paper";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [reviewURL],
        reviewURL,
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: reviewURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: [
              "identity",
              "accepted",
              "main_track",
              "reviews_available",
            ],
          },
        ],
      }),
    ]),
  );
  assert.equal(discovery.verifiedMain[0].reviewURL, undefined);

  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: openReviewFetch({
      forumID: "verified-paper",
      page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
      decision: "Accept (Oral)",
      venue: "Example Conference Main Conference",
      officialReview: true,
    }),
  });
  assert.equal(verified.verifiedMain[0].reviewURL, reviewURL);
});

test("live verification ignores an agent review URL that the official page redirects away from", async () => {
  const claimedReviewURL = "https://openreview.net/forum?id=claimed";
  const actualReviewURL = "https://openreview.net/forum?id=actual";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [claimedReviewURL],
        reviewURL: claimedReviewURL,
        publicationEvidence: [
          {
            type: "official_decision",
            sourceName: "OpenReview",
            url: claimedReviewURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: [
              "identity",
              "accepted",
              "main_track",
              "reviews_available",
            ],
          },
        ],
      }),
    ]),
  );
  const actualFetch = openReviewFetch({
    forumID: "actual",
    page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
    decision: "Accept (Oral)",
    venue: "Example Conference Main Conference",
    officialReview: true,
  });
  const verified = await verifyDiscoveryEvidenceLive({
    discovery,
    fetch: (async (input: unknown, init?: unknown) => {
      if (String(input) === claimedReviewURL) {
        return new Response(null, {
          status: 302,
          headers: { location: actualReviewURL },
        });
      }
      return actualFetch(input as never, init as never);
    }) as typeof fetch,
  });
  assert.equal(verified.verifiedMain[0].reviewURL, actualReviewURL);
  assert.match(
    verified.verifiedMain[0].publicationEvidence[0].url,
    /forum\?id=actual/,
  );
});

test("live verification rejects same-title author/year conflicts", async () => {
  const discovery = parseDiscoveryResult(result([paper()]));
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: (async () =>
        new Response(
          "<title>Verified Paper</title><main>Verified Paper — B. Other — 2024 — Example Conference — Main Conference — accepted</main>",
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch,
    }),
    /did not include any usable papers/,
  );
});

test("live verification binds authors and year to the matching title entry", () => {
  const candidate = paper({
    authors: ["Bob Candidate"],
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  const reconstructed = reconstructOfficialEvidence(
    candidate,
    {
      url: "https://exampleconference.org/program",
      hostname: "exampleconference.org",
      sourceFamily: "generic-official-web",
      pageTitle: "Example Conference Main Program",
      searchableText: `Verified Paper — Alice Author — 2026 — accepted ${"session details ".repeat(60)} Bob Candidate — 2026`,
      linkedHostnames: [],
      contentType: "text/html",
      checkedAt: "2026-08-14T00:00:00.000Z",
      bodyInspected: true,
    },
    { authorityValidated: true },
  );
  assert.equal(reconstructed, undefined);
});

test("short venue acronyms require token boundaries", () => {
  const candidate = paper({
    title: "A Machine Study",
    venueName: "Conference on Human Factors in Computing Systems",
    venueAcronym: "CHI",
    leadingVenueAssessment: {
      venueName: "Conference on Human Factors in Computing Systems",
      venueAcronym: "CHI",
      fields: ["HCI"],
      judgment: "leading",
      confidence: "high",
      basis: "Selective archival HCI venue.",
    },
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  assert.equal(
    reconstructOfficialEvidence(candidate, {
      url: "https://proceedings.mlr.press/v300/machine.html",
      hostname: "proceedings.mlr.press",
      sourceFamily: "pmlr",
      pageTitle: "Different Venue Proceedings",
      searchableText: "A Machine Study — A. Author — 2026 — Poster",
      linkedHostnames: [],
      contentType: "text/html",
      checkedAt: "2026-08-14T00:00:00.000Z",
      bodyInspected: true,
    }),
    undefined,
  );
});

test("short paper titles verify only with exact token and identity corroboration", () => {
  const candidate = paper({
    title: "DINO",
    authors: ["Alice Author"],
    doi: "10.1234/dino",
    urls: ["https://proceedings.mlr.press/v300/dino.html"],
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  const evidence = reconstructOfficialEvidence(candidate, {
    url: "https://proceedings.mlr.press/v300/dino.html",
    hostname: "proceedings.mlr.press",
    sourceFamily: "pmlr",
    pageTitle: "DINO",
    searchableText:
      "DINO — Alice Author — 2026 — DOI: 10.1234/dino — Example Conference — Track: Main Conference",
    linkedHostnames: [],
    contentType: "text/html",
    checkedAt: "2026-08-14T00:00:00.000Z",
    bodyInspected: true,
  });
  assert.ok(evidence?.supports.includes("identity"));
  assert.ok(evidence?.supports.includes("main_track"));
});

test("generic official pages require venue-owned structural authority", async () => {
  const discovery = parseDiscoveryResult(result([paper()]));
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: (async () =>
        new Response(
          "<title>Personal page</title><main>Verified Paper — A. Author — 2026 — Example Conference — main conference — accepted</main>",
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch,
    }),
    /did not include any usable papers/,
  );

  const attackerSubdomain = reconstructOfficialEvidence(
    paper({
      venueName: "ISCA",
      venueAcronym: "ISCA",
      leadingVenueAssessment: {
        venueName: "ISCA",
        venueAcronym: "ISCA",
        fields: ["computer architecture"],
        judgment: "leading",
        confidence: "high",
        basis: "A principal archival computer architecture venue.",
      },
    }) as Parameters<typeof reconstructOfficialEvidence>[0],
    {
      url: "https://isca.attacker.example/program",
      hostname: "isca.attacker.example",
      sourceFamily: "generic-official-web",
      pageTitle: "ISCA 2026 Main Program",
      searchableText:
        "Verified Paper — A. Author — 2026 — ISCA — accepted main conference",
      linkedHostnames: [],
      contentType: "text/html",
      checkedAt: "2026-08-14T00:00:00.000Z",
      bodyInspected: true,
    },
  );
  assert.equal(attackerSubdomain, undefined);

  const lookalikeURL = "https://personal.example/program";
  const lookalike = parseDiscoveryResult(
    result([
      paper({
        urls: [lookalikeURL],
        publicationEvidence: [
          {
            type: "official_program",
            sourceName: "Claimed program",
            url: lookalikeURL,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: lookalike,
      fetch: (async () =>
        new Response(
          "<title>Example Conference Program</title><main>Example Conference program — Main Conference — Verified Paper — A. Author — 2026</main>",
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch,
    }),
    /did not include any usable papers/,
  );
});

test("a venue-named registrable domain is not authority without a known binding", async () => {
  const url = "https://new-archival-venue.org/program/paper-7";
  const unseen = paper({
    venueName: "New Archival Venue",
    venueAcronym: "NAV",
    providerIDs: {},
    urls: [url],
    publicationEvidence: [
      {
        type: "official_program",
        sourceName: "Venue program",
        url,
        observedTitle: "Verified Paper",
        observedVenue: "New Archival Venue",
        observedTrack: "Main Conference",
        observedDecision: "Listed in official program",
        supports: ["identity", "accepted", "main_track"],
      },
    ],
    leadingVenueAssessment: {
      venueName: "New Archival Venue",
      venueAcronym: "NAV",
      fields: ["emerging field"],
      judgment: "leading",
      confidence: "high",
      basis: "Selective archival venue with field-specific evidence.",
    },
  });
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([unseen])),
      fetch: (async () =>
        new Response(
          "<title>New Archival Venue 2026 Program</title><main>Verified Paper — A. Author — 2026 — New Archival Venue — Track: Main Conference — accepted</main>",
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch,
    }),
    /did not include any usable papers/,
  );
});

test("a venue-named subdomain on another registered domain earns no authority", async () => {
  for (const hostname of [
    "new-archival-venue.shared-platform.org",
    "nav.shared-platform.org",
    "nav-fake.org",
  ]) {
    const url = `https://${hostname}/program/paper-7`;
    const unseen = paper({
      venueName: "New Archival Venue",
      venueAcronym: "NAV",
      providerIDs: {},
      urls: [url],
      publicationEvidence: [
        {
          type: "official_program",
          sourceName: "Venue program",
          url,
          observedTitle: "Verified Paper",
          observedVenue: "New Archival Venue",
          observedTrack: "Main Conference",
          observedDecision: "Listed in official program",
          supports: ["identity", "accepted", "main_track"],
        },
      ],
      leadingVenueAssessment: {
        venueName: "New Archival Venue",
        venueAcronym: "NAV",
        fields: ["emerging field"],
        judgment: "leading",
        confidence: "high",
        basis: "Selective archival venue with field-specific evidence.",
      },
    });
    await assert.rejects(
      verifyDiscoveryEvidenceLive({
        discovery: parseDiscoveryResult(result([unseen])),
        fetch: (async () =>
          new Response(
            "<title>New Archival Venue 2026 Program</title><main>Verified Paper — A. Author — 2026 — New Archival Venue — Track: Main Conference — accepted</main>",
            { status: 200, headers: { "content-type": "text/html" } },
          )) as typeof fetch,
      }),
      /usable papers/i,
      hostname,
    );
  }
});

test("a far workshop scope cannot inherit a page-global main-program label", async () => {
  const url = "https://exampleconference.org/program";
  const discovery = parseDiscoveryResult(
    result([
      paper({
        urls: [url],
        publicationEvidence: [
          {
            type: "official_program",
            sourceName: "Program",
            url,
            observedTitle: "Verified Paper",
            observedVenue: "Example Conference",
            observedTrack: "Main Conference",
            observedDecision: "Accepted",
            supports: ["identity", "accepted", "main_track"],
          },
        ],
      }),
    ]),
  );
  await assert.rejects(
    verifyDiscoveryEvidenceLive({
      discovery,
      fetch: (async () =>
        new Response(
          `<title>Example Conference Main Program</title><main>Workshop on Systems ${"schedule ".repeat(300)} Session W1 — Verified Paper — A. Author — 2026</main>`,
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch,
    }),
    /did not include any usable papers/,
  );
});

test("a nearby previous row and abstract prose cannot supply main-track evidence", () => {
  const candidate = paper() as Parameters<
    typeof reconstructOfficialEvidence
  >[0];
  for (const searchableText of [
    `Session 1 Main conference paper Previous Paper — P. Author — 2026 ${"schedule ".repeat(40)} Verified Paper — A. Author — 2026`,
    "Verified Paper — A. Author — 2026 — Example Conference — our abstract evaluates the main program implementation",
  ]) {
    const evidence = reconstructOfficialEvidence(
      candidate,
      {
        url: "https://exampleconference.org/program",
        hostname: "exampleconference.org",
        sourceFamily: "generic-official-web",
        pageTitle: "Example Conference Program",
        searchableText,
        linkedHostnames: [],
        contentType: "text/html",
        checkedAt: "2026-08-14T00:00:00.000Z",
        bodyInspected: true,
      },
      { authorityValidated: true },
    );
    assert.equal(evidence?.supports.includes("main_track"), false);
  }
});

test("only an official decision turns oral or poster into a main track", async () => {
  for (const [url, label] of [
    ["https://openreview.net/forum?id=paper", "Poster"],
    ["https://www.usenix.org/conference/example26/presentation/paper", "Oral"],
    ["https://proceedings.mlr.press/v300/paper.html", "Poster"],
  ] as const) {
    const discovery = parseDiscoveryResult(
      result([
        paper({
          urls: [url],
          publicationEvidence: [
            {
              type: url.includes("openreview")
                ? "official_decision"
                : "official_proceedings",
              sourceName: "Official source",
              url,
              observedTitle: "Verified Paper",
              observedVenue: "Example Conference",
              observedTrack: label,
              observedDecision: "Accepted",
              supports: ["identity", "accepted", "main_track"],
            },
          ],
        }),
      ]),
    );
    const identityPage =
      "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>";
    const verified = await verifyDiscoveryEvidenceLive({
      discovery,
      fetch: url.includes("openreview")
        ? openReviewFetch({
            forumID: "paper",
            page: identityPage,
            decision: `Accept (${label})`,
            venue: "Example Conference Main Conference",
          })
        : ((async () =>
            new Response(
              `<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference — accepted ${label}</main>`,
              { status: 200, headers: { "content-type": "text/html" } },
            )) as typeof fetch),
    });
    // Only the OpenReview decision note names the track. On a proceedings page
    // the same word can belong to a separate poster track.
    assert.equal(
      verified.verifiedMain.length,
      url.includes("openreview") ? 1 : 0,
      url,
    );
    if (!url.includes("openreview")) {
      assert.equal(
        verified.otherPeerReviewed[0].publicationClass,
        "published_track_unknown",
      );
    }

    const workshop = await verifyDiscoveryEvidenceLive({
      discovery,
      fetch: url.includes("openreview")
        ? openReviewFetch({
            forumID: "paper",
            page: identityPage,
            decision: `Accept (${label})`,
            venue: "Example Conference Workshop poster",
          })
        : ((async () =>
            new Response(
              `<title>Verified Paper</title><main>Workshop poster — Example Conference — accepted ${label} — Verified Paper — A. Author — 2026</main>`,
              { status: 200, headers: { "content-type": "text/html" } },
            )) as typeof fetch),
    });
    assert.equal(workshop.verifiedMain.length, 0, url);
    assert.equal(
      workshop.otherPeerReviewed[0]?.publicationClass,
      "verified_workshop",
    );
  }
});

test("the canonical venue plan governs paper-local leading judgments", () => {
  const payload = JSON.parse(result([paper()]));
  payload.plan.venues[0].judgment = "unknown";
  payload.plan.venues[0].confidence = "low";
  const parsed = parseDiscoveryResult(JSON.stringify(payload));
  assert.equal(parsed.verifiedMain.length, 0);
  assert.equal(
    parsed.otherPeerReviewed[0].leadingVenueAssessment.judgment,
    "unknown",
  );

  const conflicting = JSON.parse(
    result([paper(), paper({ title: "Conflicting Paper" })]),
  );
  conflicting.verifiedMain[1].venueName = "Ordinary Symposium";
  conflicting.verifiedMain[1].leadingVenueAssessment = {
    venueName: "Ordinary Symposium",
    fields: ["example field"],
    judgment: "leading",
    confidence: "high",
    basis: "Field-specific archival venue assessment.",
  };
  const partial = parseDiscoveryResult(JSON.stringify(conflicting));
  assert.deepEqual(
    partial.verifiedMain.map((entry) => entry.title),
    ["Verified Paper"],
  );
  assert.match(
    partial.parseWarnings.join(" "),
    /Conflicting Paper.*bounded venue plan/,
  );
});

test("live evidence keeps the canonical venue when an official page uses an edition alias", () => {
  const candidate = paper({
    title:
      "Back to the Future: Leveraging Belady's Algorithm for Improved Cache Replacement",
    authors: ["Akanksha Jain", "Calvin Lin"],
    year: 2016,
    venueName: "ISCA 2016",
    venueAcronym: "ISCA",
    leadingVenueAssessment: {
      venueName: "International Symposium on Computer Architecture",
      venueAcronym: "ISCA",
      judgment: "leading",
      confidence: "high",
      basis: "A principal archival computer architecture venue.",
    },
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  const evidence = reconstructOfficialEvidence(
    candidate,
    {
      url: "https://isca-conf.org/isca2016/program/",
      hostname: "isca-conf.org",
      sourceFamily: "generic-official-web",
      pageTitle: "ISCA 2016 Main Program",
      searchableText:
        "Main Program Back to the Future: Leveraging Belady's Algorithm for Improved Cache Replacement Akanksha Jain Calvin Lin 2016 accepted",
      linkedHostnames: [],
      contentType: "text/html",
      checkedAt: "2026-08-14T00:00:00.000Z",
      bodyInspected: true,
    },
    { authorityValidated: true },
  );

  assert.equal(
    evidence?.observedVenue,
    "International Symposium on Computer Architecture",
  );
});

test("publisher-prefixed proceedings editions match the canonical venue plan", () => {
  const payload = JSON.parse(
    result([
      paper({
        title:
          "Back to the Future: Leveraging Belady's Algorithm for Improved Cache Replacement",
        authors: ["Akanksha Jain", "Calvin Lin"],
        year: 2016,
        venueName: "International Symposium on Computer Architecture",
        venueAcronym: "ISCA",
        leadingVenueAssessment: {
          venueName: "International Symposium on Computer Architecture",
          venueAcronym: "ISCA",
          fields: ["computer architecture"],
          judgment: "leading",
          confidence: "high",
          basis: "A principal archival computer architecture venue.",
        },
        publicationEvidence: [
          {
            type: "publisher_proceedings",
            sourceName: "IEEE Xplore",
            url: "https://ieeexplore.ieee.org/document/7551382",
            observedTitle:
              "Back to the Future: Leveraging Belady's Algorithm for Improved Cache Replacement",
            observedVenue:
              "Proceedings of the 2016 ACM/IEEE 43rd Annual International Symposium on Computer Architecture",
            observedTrack: "Main conference",
            observedDecision: "Published",
            checkedAt: "2026-08-14T00:00:00.000Z",
            supports: ["identity", "published", "main_track"],
          },
        ],
      }),
    ]),
  );
  payload.plan.venues = [
    {
      venueName: "International Symposium on Computer Architecture",
      venueAcronym: "ISCA",
      fields: ["computer architecture"],
      judgment: "leading",
      confidence: "high",
      basis: "A principal archival computer architecture venue.",
    },
  ];

  assert.equal(
    parseDiscoveryResult(JSON.stringify(payload)).verifiedMain.length,
    1,
  );
});

test("non-leading peer-reviewed venues need not expand the bounded leading-venue plan", () => {
  const payload = JSON.parse(result([]));
  payload.plan.venues = [
    {
      venueName: "Example Conference",
      fields: ["example field"],
      judgment: "leading",
      confidence: "high",
      basis: "Field-specific archival venue assessment.",
    },
  ];
  payload.otherPeerReviewed = [
    paper({
      venueName: "IEICE Transactions on Information and Systems",
      venueAcronym: "IEICE Trans. Inf. Syst.",
      publicationClass: "verified_journal",
      publicationEvidence: [
        {
          type: "publisher_proceedings",
          sourceName: "J-STAGE",
          url: "https://www.jstage.jst.go.jp/article/example",
          observedTitle: "Verified Paper",
          observedVenue: "IEICE Transactions on Information and Systems",
          observedTrack: "journal article",
          observedDecision: "published",
          checkedAt: "2026-08-14T00:00:00.000Z",
          supports: ["identity", "published"],
        },
      ],
      leadingVenueAssessment: {
        venueName: "IEICE Transactions on Information and Systems",
        venueAcronym: "IEICE Trans. Inf. Syst.",
        fields: ["computer systems"],
        judgment: "not_leading",
        confidence: "medium",
        basis: "Peer-reviewed journal outside the field's leading venue set.",
      },
    }),
  ];

  const parsed = parseDiscoveryResult(JSON.stringify(payload));
  assert.equal(parsed.verifiedMain.length, 0);
  assert.equal(parsed.otherPeerReviewed.length, 1);
  assert.equal(
    parsed.otherPeerReviewed[0].leadingVenueAssessment.judgment,
    "not_leading",
  );
});

test("Unicode titles keep distinct identity keys", () => {
  assert.equal(
    areLikelySamePaper(
      { title: "神经网络方法", authors: ["张三"], year: 2025, providerIDs: {} },
      { title: "量子体系结构", authors: ["李四"], year: 2025, providerIDs: {} },
    ),
    false,
  );
  assert.equal(
    areLikelySamePaper(
      {
        title: "신경망 학습",
        authors: ["김 연구"],
        year: 2025,
        providerIDs: {},
      },
      {
        title: "신경망 학습",
        authors: ["김 연구"],
        year: 2025,
        providerIDs: {},
      },
    ),
    true,
  );
});

test("discovery note and collection metadata preserve scope, lanes, and evidence", () => {
  const discovery = parseDiscoveryResult(result([paper()]));
  const note = buildDiscoveryNoteMarkdown({
    paperTitle: "Current paper",
    concern: "Does this idea already exist?",
    discovery,
  });
  assert.match(note, /Does this idea already exist/);
  assert.match(note, /Verified main-conference papers/);
  assert.match(note, /Other peer-reviewed work/);
  assert.match(note, /Frontier \/ novelty radar/);
  assert.match(note, /https:\/\/proceedings\.example\.org\/paper-1/);

  const recommendation =
    discoveryResultToRecommendationGroups(discovery)[0].papers[0];
  const extra = buildDiscoveryEvidenceExtra(recommendation);
  assert.match(extra, /Publication class: verified_main/);
  assert.match(extra, /Evidence \(official_proceedings/);
  assert.match(extra, /Search concern: Concern/);
});

test("pre-gate discovery note and collection metadata redact review insight", () => {
  const discovery = parseDiscoveryResult(result([paper()]));
  discovery.verifiedMain[0].reviewURL =
    "https://openreview.net/forum?id=private-until-gate";
  discovery.verifiedMain[0].reviewInsight = {
    sourceURLs: ["https://openreview.net/forum?id=private-until-gate"],
    valuedStrengths: ["Strength must remain hidden"],
    concerns: ["Concern must remain hidden"],
    reviewerPriorities: [],
    disagreements: [],
    limitations: [],
    generatedAt: "2026-08-13T00:00:00.000Z",
  };
  const note = buildDiscoveryNoteMarkdown({
    paperTitle: "Current paper",
    discovery,
    includeReviewInsights: false,
  });
  assert.doesNotMatch(note, /Strength must remain hidden/);
  assert.doesNotMatch(note, /private-until-gate/);
  const recommendation =
    discoveryResultToRecommendationGroups(discovery)[0].papers[0];
  const extra = buildDiscoveryEvidenceExtra(recommendation, {
    includeReviewURL: false,
  });
  assert.doesNotMatch(extra, /private-until-gate/);
});

test("public review insight requires a source URL and preserves disagreement", () => {
  const insight = parsePublicReviewInsight(
    JSON.stringify({
      sourceURLs: ["https://openreview.net/forum?id=example"],
      valuedStrengths: ["Clear evaluation"],
      concerns: ["Limited scale"],
      reviewerPriorities: ["Stronger baselines"],
      disagreements: ["Reviewers differed on novelty"],
      limitations: ["One review was unavailable"],
      generatedAt: "2026-08-12T00:00:00.000Z",
    }),
    "https://openreview.net/forum?id=example",
  );
  assert.deepEqual(insight.disagreements, ["Reviewers differed on novelty"]);
  assert.throws(
    () =>
      parsePublicReviewInsight(
        '{"concerns":["No source"]}',
        "https://openreview.net/forum?id=example",
      ),
    /source-linked review insight required/i,
  );
});

test("public review insight binds the verified forum and omits oversized raw text", () => {
  assert.throws(
    () =>
      parsePublicReviewInsight(
        JSON.stringify({
          sourceURLs: ["https://attacker.example/not-a-review"],
          concerns: ["Injected"],
          limitations: [],
        }),
        "https://openreview.net/forum?id=expected",
      ),
    /source-linked review insight required/i,
  );
  const raw = "PRIVATE_OR_FULL_REVIEW ".repeat(5_000);
  const bounded = parsePublicReviewInsight(
    JSON.stringify({
      sourceURLs: ["https://openreview.net/forum?id=expected"],
      valuedStrengths: [],
      concerns: [raw],
      reviewerPriorities: [],
      disagreements: [],
      limitations: [],
    }),
    "https://openreview.net/forum?id=expected",
  );
  assert.equal(bounded.concerns.includes(raw), false);
  assert.match(bounded.limitations.join(" "), /oversized review text/i);
});

test("discovery prompt is zero-config, open-world, and lane explicit", () => {
  const prompt = buildDiscoveryQuestion({
    item: {
      getField: (field: string) => (field === "title" ? "Current Paper" : ""),
      getCreators: () => [],
    },
    concern: { origin: "user_text", text: "Has this idea been studied?" },
  });
  assert.match(prompt, /must not be asked to choose fields or venues/i);
  assert.match(prompt, /open-world/i);
  assert.match(prompt, /official proceedings/i);
  assert.match(prompt, /verifiedMain/);
  assert.match(prompt, /otherPeerReviewed/);
  assert.match(prompt, /noveltyRadar/);
  assert.match(prompt, /metadata as JSON source data/i);
  assert.match(prompt, /"title":"Current Paper"/);
  assert.match(prompt, /"text":"Has this idea been studied\?"/);
});

test("search intent inference distinguishes novelty checks", () => {
  assert.equal(
    inferDiscoveryIntent("Has this idea already been done?"),
    "novelty_check",
  );
  assert.equal(inferDiscoveryIntent(""), "prior_work");
});

test("cross-field publication fixtures fail closed for non-main classes", () => {
  const fixtures = JSON.parse(
    readFileSync(
      join(__dirname, "fixtures", "discovery", "publication-cases.json"),
      "utf8",
    ),
  ) as {
    positive: Array<{
      title: string;
      venue: string;
      field: string;
      track: string;
      url: string;
    }>;
    negative: Array<{
      title: string;
      class: string;
      observedTitle?: string;
    }>;
  };
  const positives = fixtures.positive.map((entry, index) =>
    paper({
      candidateID: `positive-${index}`,
      title: entry.title,
      venueName: entry.venue,
      track: entry.track,
      publicationEvidence: [
        {
          type: "official_proceedings",
          sourceName: "Official proceedings",
          url: entry.url,
          observedTitle: entry.title,
          observedVenue: entry.venue,
          observedTrack: entry.track,
          checkedAt: "2026-08-12T00:00:00.000Z",
          supports: ["identity", "published", "main_track"],
        },
      ],
      leadingVenueAssessment: {
        venueName: entry.venue,
        fields: [entry.field],
        judgment: "leading",
        confidence: "high",
        basis: `Reviewed fixture for ${entry.field}`,
      },
    }),
  );
  const negatives = fixtures.negative.map((entry, index) =>
    paper({
      candidateID: `negative-${index}`,
      title: entry.title,
      publicationClass: entry.class,
      publicationEvidence: entry.observedTitle
        ? [
            {
              type: "official_proceedings",
              sourceName: "Official proceedings",
              url: "https://proceedings.example.org/false-title",
              observedTitle: entry.observedTitle,
              observedTrack: "Main Conference",
              supports: ["identity", "published", "main_track"],
            },
          ]
        : [],
    }),
  );
  const parsed = parseDiscoveryResult(result([...positives, ...negatives]));
  assert.equal(parsed.verifiedMain.length, positives.length);
  assert.equal(
    parsed.verifiedMain.some((entry) =>
      fixtures.negative.some((negative) => negative.title === entry.title),
    ),
    false,
  );
  assert.ok(
    parsed.verifiedMain.some(
      (entry) => entry.venueName === "New Archival Venue",
    ),
  );
});

test("versioned raw agent capture is scored against independent cross-field gold", () => {
  const evaluation = JSON.parse(
    readFileSync(
      join(__dirname, "fixtures", "discovery", "evaluation-v3.json"),
      "utf8",
    ),
  ) as {
    version: number;
    capture: {
      model: string;
      webSearch: boolean;
      sessionID: string;
      inputDisclosure: string;
      rawOutput: string;
    };
    goldCases: Array<{
      id: string;
      concern: string;
      primaryFieldTerms: string[];
      adjacentFieldTerms: string[];
      venueUniverse: Array<{
        venueName: string;
        aliases: string[];
        expected: "leading" | "not_leading";
      }>;
      mainPaper: {
        verifiedTitle: string;
        verifiedClass: string;
        verifiedVenueAcronym: string;
        officialEvidenceURLs: string[];
      };
      temptingNegative: { verifiedClass: string };
      acceptedNoveltyRelationships: string[];
    }>;
  };
  const capture = JSON.parse(evaluation.capture.rawOutput) as {
    cases: Array<{
      id: string;
      primaryField: string;
      adjacentFields: string[];
      venues: Array<{
        venueName: string;
        judgment: string;
        confidence: string;
      }>;
      mainPaper: {
        title: string;
        venueAcronym: string;
        publicationClass: string;
        officialEvidenceURL: string;
      };
      temptingNegative: { title: string; publicationClass: string };
      noveltyRelationship: string;
    }>;
  };
  assert.equal(evaluation.version, 3);
  assert.equal(evaluation.capture.webSearch, true);
  assert.match(evaluation.capture.sessionID, /^[0-9a-f-]{20,}$/);
  assert.match(evaluation.capture.inputDisclosure, /no venue expectations/i);
  assert.equal(capture.cases.length, 3);
  assert.equal(evaluation.goldCases.length, 3);
  assert.deepEqual(
    capture.cases.map((entry) => entry.id),
    evaluation.goldCases.map((entry) => entry.id),
  );

  const normalizeTerm = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const predictsLeading = (venue: { judgment: string; confidence: string }) =>
    venue.judgment === "leading" ||
    (venue.judgment === "plausibly_leading" && venue.confidence === "high");
  const scoreVenueAgreement = (leadingByCase: Map<string, Set<string>>) => {
    let agreements = 0;
    let universeSize = 0;
    for (const gold of evaluation.goldCases) {
      const predicted = leadingByCase.get(gold.id) || new Set<string>();
      for (const venue of gold.venueUniverse) {
        universeSize += 1;
        const predictedLeading = venue.aliases.some((alias) =>
          predicted.has(normalizeTerm(alias)),
        );
        if (predictedLeading === (venue.expected === "leading")) {
          agreements += 1;
        }
      }
    }
    return agreements / universeSize;
  };

  const observedLeading = new Map(
    capture.cases.map((entry) => [
      entry.id,
      new Set(
        entry.venues
          .filter(predictsLeading)
          .map((venue) => normalizeTerm(venue.venueName)),
      ),
    ]),
  );
  const venueAgreement = scoreVenueAgreement(observedLeading);
  assert.ok(
    venueAgreement >= 0.9,
    `reviewed leading-venue agreement ${venueAgreement} must be >= 0.9`,
  );
  // The pinned capture under-rates ASPLOS, so the scorer must record that
  // false negative instead of quietly reaching a perfect score.
  assert.equal(
    observedLeading.get("architecture-memory")?.has("asplos"),
    false,
  );
  assert.ok(Math.abs(venueAgreement - 14 / 15) < 1e-9);
  const allLeading = new Map(
    evaluation.goldCases.map((gold) => [
      gold.id,
      new Set(
        gold.venueUniverse.flatMap((venue) =>
          venue.aliases.map((alias) => normalizeTerm(alias)),
        ),
      ),
    ]),
  );
  assert.ok(
    scoreVenueAgreement(allLeading) < 0.9,
    "predicting every reviewed venue as leading must fail the agreement gate",
  );

  for (const [index, gold] of evaluation.goldCases.entries()) {
    const prediction = capture.cases[index];
    const primaryField = normalizeTerm(prediction.primaryField);
    assert.ok(
      gold.primaryFieldTerms.some((term) =>
        primaryField.includes(normalizeTerm(term)),
      ),
      `${gold.id}: primary field "${prediction.primaryField}" missed the reviewed terms`,
    );
    const adjacentFields = prediction.adjacentFields.map(normalizeTerm);
    const adjacentOverlap = gold.adjacentFieldTerms.filter((term) =>
      adjacentFields.some(
        (field) =>
          field.includes(normalizeTerm(term)) ||
          normalizeTerm(term).includes(field),
      ),
    );
    assert.ok(
      adjacentFields.length >= 3 && adjacentOverlap.length >= 2,
      `${gold.id}: adjacent fields missed the reviewed terms`,
    );
    const mainPaper = prediction.mainPaper;
    assert.equal(
      normalizeTerm(mainPaper.title),
      normalizeTerm(gold.mainPaper.verifiedTitle),
      `${gold.id}: main paper title diverged from the verified record`,
    );
    assert.equal(mainPaper.publicationClass, gold.mainPaper.verifiedClass);
    assert.equal(
      normalizeTerm(mainPaper.venueAcronym),
      normalizeTerm(gold.mainPaper.verifiedVenueAcronym),
    );
    assert.ok(
      gold.mainPaper.officialEvidenceURLs.includes(
        mainPaper.officialEvidenceURL,
      ),
      `${gold.id}: evidence URL ${mainPaper.officialEvidenceURL} is not a verified official record`,
    );
    assert.ok(
      gold.venueUniverse.some(
        (venue) =>
          venue.expected === "leading" &&
          venue.aliases.includes(normalizeTerm(mainPaper.venueAcronym)),
      ),
      `${gold.id}: main paper venue is not a reviewed leading venue`,
    );
    assert.notEqual(
      prediction.temptingNegative.publicationClass,
      "verified_main",
      `${gold.id}: a tempting negative must never claim the primary lane`,
    );
    assert.ok(
      gold.acceptedNoveltyRelationships.includes(
        prediction.noveltyRelationship,
      ),
      `${gold.id}: novelty relationship ${prediction.noveltyRelationship} not in the reviewed set`,
    );
  }

  // Negative classes are scored directly against independently verified gold.
  // Two gold labels contradict the raw prediction (KOSMOS-1 is a NeurIPS 2023
  // main-conference paper and "Together or Alone" is a PoPETs journal
  // publication), so the pinned match count proves the gold labels were not
  // copied from the capture.
  const negativeClassMatches = evaluation.goldCases.filter(
    (gold, index) =>
      capture.cases[index].temptingNegative.publicationClass ===
      gold.temptingNegative.verifiedClass,
  ).length;
  assert.equal(negativeClassMatches, 1);
});

function anthologyPaper(venueName: string, venueAcronym: string) {
  return paper({
    title: "Named Entity Recognition Under Domain Shift via Metric Learning",
    authors: ["Hongyi Liu", "Qingyun Wang"],
    year: 2024,
    venueName,
    venueAcronym,
    leadingVenueAssessment: {
      venueName,
      venueAcronym,
      fields: ["natural language processing"],
      judgment: "leading",
      confidence: "high",
      basis: "Flagship archival NLP venue.",
    },
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
}

function anthologyPage(url: string, proceedings: string) {
  return {
    url,
    hostname: "aclanthology.org",
    sourceFamily: "acl-anthology",
    pageTitle:
      "Named Entity Recognition Under Domain Shift via Metric Learning - ACL Anthology",
    searchableText: `Named Entity Recognition Under Domain Shift via Metric Learning Hongyi Liu, Qingyun Wang Anthology ID: x Volume: ${proceedings} Year: 2024 ACL materials are Copyright © 1963–2024 ACL`,
    linkedHostnames: [],
    contentType: "text/html",
    checkedAt: "2026-10-22T00:00:00.000Z",
    bodyInspected: true,
  };
}

test("an ACL Anthology page from another series cannot verify a claimed ACL venue", () => {
  const naaclPage = anthologyPage(
    "https://aclanthology.org/2024.naacl-long.1/",
    "Proceedings of the 2024 Conference of the North American Chapter of the Association for Computational Linguistics (Volume 1: Long Papers)",
  );
  assert.equal(
    reconstructOfficialEvidence(
      anthologyPaper(
        "Annual Meeting of the Association for Computational Linguistics",
        "ACL",
      ),
      naaclPage,
    ),
    undefined,
  );
  const naacl = reconstructOfficialEvidence(
    anthologyPaper(
      "Conference of the North American Chapter of the Association for Computational Linguistics",
      "NAACL",
    ),
    naaclPage,
  );
  assert.ok(naacl?.supports.includes("main_track"));
});

test("ACL Anthology -main volumes count as the main conference", () => {
  const evidence = reconstructOfficialEvidence(
    anthologyPaper(
      "Conference on Empirical Methods in Natural Language Processing",
      "EMNLP",
    ),
    anthologyPage(
      "https://aclanthology.org/2023.emnlp-main.1/",
      "Proceedings of the 2023 Conference on Empirical Methods in Natural Language Processing",
    ),
  );
  assert.ok(evidence?.supports.includes("main_track"));
});

test("a paper about rejection is not reconstructed as a rejected paper", () => {
  const candidate = paper({
    title:
      "Classification with Rejection Based on Cost-sensitive Classification",
    authors: ["Nontawat Charoenphakdee"],
    year: 2024,
    venueName: "Conference on Empirical Methods in Natural Language Processing",
    venueAcronym: "EMNLP",
    leadingVenueAssessment: {
      venueName:
        "Conference on Empirical Methods in Natural Language Processing",
      venueAcronym: "EMNLP",
      fields: ["natural language processing"],
      judgment: "leading",
      confidence: "high",
      basis: "Flagship archival NLP venue.",
    },
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  const evidence = reconstructOfficialEvidence(candidate, {
    url: "https://aclanthology.org/2024.emnlp-main.7/",
    hostname: "aclanthology.org",
    sourceFamily: "acl-anthology",
    pageTitle:
      "Classification with Rejection Based on Cost-sensitive Classification - ACL Anthology",
    searchableText:
      "Classification with Rejection Based on Cost-sensitive Classification Nontawat Charoenphakdee Abstract: The goal of classification with rejection is to avoid risky misclassification. Volume: Proceedings of the 2024 Conference on Empirical Methods in Natural Language Processing Year: 2024",
    linkedHostnames: [],
    contentType: "text/html",
    checkedAt: "2026-10-22T00:00:00.000Z",
    bodyInspected: true,
  });
  assert.ok(evidence);
  assert.notEqual(evidence.observedDecision, "Rejected or withdrawn");
});

test("CVF open-access pages verify by the body title, not the fixed site title", () => {
  const candidate = paper({
    title: "Deep Residual Learning for Image Recognition",
    authors: ["Kaiming He", "Xiangyu Zhang", "Shaoqing Ren", "Jian Sun"],
    year: 2016,
    venueName: "Conference on Computer Vision and Pattern Recognition",
    venueAcronym: "CVPR",
    leadingVenueAssessment: {
      venueName: "Conference on Computer Vision and Pattern Recognition",
      venueAcronym: "CVPR",
      fields: ["computer vision"],
      judgment: "leading",
      confidence: "high",
      basis: "Flagship archival vision venue.",
    },
  }) as Parameters<typeof reconstructOfficialEvidence>[0];
  const evidence = reconstructOfficialEvidence(candidate, {
    url: "https://openaccess.thecvf.com/content_cvpr_2016/html/He_Deep_Residual_Learning_CVPR_2016_paper.html",
    hostname: "openaccess.thecvf.com",
    sourceFamily: "cvf",
    pageTitle: "CVPR 2016 Open Access Repository",
    searchableText:
      "Deep Residual Learning for Image Recognition Kaiming He, Xiangyu Zhang, Shaoqing Ren, Jian Sun; Proceedings of the IEEE Conference on Computer Vision and Pattern Recognition (CVPR), 2016, pp. 770-778",
    linkedHostnames: [],
    contentType: "text/html",
    checkedAt: "2026-10-22T00:00:00.000Z",
    bodyInspected: true,
  });
  assert.ok(evidence?.supports.includes("published"));
});

test("accented and ASCII author spellings are the same discovery identity", () => {
  assert.equal(normalizeDiscoveryTitle("García"), "garcia");
  assert.equal(normalizeDiscoveryTitle("Ekin Akyürek"), "ekin akyurek");
  const paper = {
    title: "What learning algorithm is in-context learning?",
    year: 2023,
    doi: "10.18653/v1/2023.acl-long.38",
    providerIDs: {},
  };
  assert.equal(
    areLikelySamePaper(
      { ...paper, authors: ["Ekin Akyürek", "Jacob Andreas"] },
      { ...paper, authors: ["Ekin Akyurek", "Jacob Andreas"] },
    ),
    true,
  );
});

test("the ACL volume decides the track, not words in the title or abstract", async () => {
  const main = await verifyOfficialPage("acl-main-demonstration-title");
  assert.equal(main.verifiedMain[0]?.publicationClass, "verified_main");

  const workshop = await verifyOfficialPage("acl-workshop-oral-title");
  assert.deepEqual(workshop.verifiedMain, []);
  assert.equal(
    workshop.otherPeerReviewed[0].publicationClass,
    "verified_workshop",
  );
});

test("a title or a URL made from the title is not read as a track label", async () => {
  const verified = await verifyOfficialPage("cvf-main-industry-title");
  assert.equal(
    verified.otherPeerReviewed[0].publicationClass,
    "published_track_unknown",
  );
});

test("a NeurIPS page is judged by the track field next to its title", async () => {
  const main = await verifyOfficialPage("neurips-main");
  assert.equal(main.verifiedMain[0]?.publicationClass, "verified_main");

  const datasets = await verifyOfficialPage("neurips-datasets-track");
  assert.deepEqual(datasets.verifiedMain, []);
  assert.equal(
    datasets.otherPeerReviewed[0].publicationClass,
    "published_track_unknown",
  );
});

test("a NeurIPS page without a track field is main only up to volume 34", async () => {
  const early = await verifyOfficialPage("neurips-volume-without-track");
  assert.equal(early.verifiedMain[0]?.publicationClass, "verified_main");

  const withoutField = await verifyOfficialPage("neurips-main", {
    html: OFFICIAL_PAGES["neurips-main"].html.replace(
      '<span class="paper-track">Main Conference Track</span>',
      "",
    ),
  });
  assert.deepEqual(withoutField.verifiedMain, []);
  assert.equal(
    withoutField.otherPeerReviewed[0].publicationClass,
    "published_track_unknown",
  );
});

test("ICLR and IJCAI pages are judged by their own track fields", async () => {
  for (const name of ["iclr-main", "ijcai-main"]) {
    const verified = await verifyOfficialPage(name);
    assert.equal(verified.verifiedMain[0]?.publicationClass, "verified_main");
  }
  const survey = await verifyOfficialPage("ijcai-survey-track");
  assert.deepEqual(survey.verifiedMain, []);
  assert.equal(
    survey.otherPeerReviewed[0].publicationClass,
    "published_track_unknown",
  );
});

test("a JMLR page verifies a publication but no main-conference track", async () => {
  const verified = await verifyOfficialPage("jmlr-article");
  assert.deepEqual(verified.verifiedMain, []);
  const [article] = verified.otherPeerReviewed;
  assert.equal(article.publicationClass, "published_track_unknown");
  assert.equal(article.publicationEvidence[0].type, "official_proceedings");
});

/**
 * Official pages answer as publishers really do: Nature sends more than the
 * readable size, others block the request. OpenAlex answers normally.
 */
const unreadablePagesFetch = (async (input) =>
  String(input).startsWith("https://api.openalex.org/")
    ? new Response(
        readFileSync(
          join(
            __dirname,
            "fixtures",
            "discovery",
            "provider-openalex-published.json",
          ),
          "utf8",
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    : String(input).startsWith("https://www.nature.com/")
      ? new Response("x".repeat(600_000), {
          status: 200,
          headers: { "content-type": "text/html" },
        })
      : new Response("Just a moment...", { status: 403 })) as typeof fetch;

function claimedPaper(
  title: string,
  authors: string[],
  year: number,
  venueName: string,
  url: string,
) {
  return paper({
    candidateID: title,
    title,
    authors,
    year,
    venueName,
    urls: [url],
    publicationEvidence: [
      {
        type: "publisher_proceedings",
        sourceName: "Publisher",
        url,
        observedTitle: title,
        observedVenue: venueName,
        observedTrack: "Main Conference",
        observedDecision: "Published",
        supports: ["identity", "published", "accepted", "main_track"],
      },
    ],
    leadingVenueAssessment: {
      venueName,
      fields: ["example field"],
      judgment: "leading",
      confidence: "high",
      basis: "Selective archival venue of the field.",
    },
  });
}

test("a real paper stays visible when its official page cannot be verified", async () => {
  const nature = claimedPaper(
    "Highly accurate protein structure prediction with AlphaFold",
    ["John Jumper", "Richard Evans"],
    2021,
    "Nature",
    "https://www.nature.com/articles/s41586-021-03819-2",
  );
  const otherVenue = claimedPaper(
    "Group Normalization",
    ["Yuxin Wu", "Kaiming He"],
    2018,
    "European Conference on Computer Vision",
    "https://link.springer.com/chapter/10.1007/978-3-030-01261-8_1",
  );
  const invented = claimedPaper(
    "An Invented Paper Without Any Record",
    ["Nobody Known"],
    2024,
    "Nature",
    "https://www.nature.com/articles/s41586-024-99999-9",
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(result([nature, otherVenue, invented])),
    fetch: unreadablePagesFetch,
  });

  assert.deepEqual(verified.verifiedMain, []);
  const [published, unconfirmed, ...rest] = verified.otherPeerReviewed;
  assert.deepEqual(rest, []);
  // The index names the claimed venue.
  assert.equal(published.title, nature.title);
  assert.equal(published.publicationClass, "published_track_unknown");
  assert.equal(published.evidenceConfidence, "low");
  assert.deepEqual(published.urls, [
    "https://doi.org/10.1038/s41586-021-03819-2",
  ]);
  assert.deepEqual(
    published.publicationEvidence.map(({ type, supports }) => ({
      type,
      supports,
    })),
    [{ type: "scholarly_index", supports: ["identity", "published"] }],
  );
  // The index lists the paper at another venue than the agent claimed.
  assert.equal(unconfirmed.title, otherVenue.title);
  assert.equal(unconfirmed.publicationClass, "unverified");
  assert.equal(unconfirmed.evidenceConfidence, "none");
  // No page and no index knows this one: it is named, not listed.
  assert.match(
    verified.limitations[0],
    /^Not shown, .*“An Invented Paper Without Any Record”\.$/,
  );

  const restored = migrateDiscoveryResult(JSON.parse(JSON.stringify(verified)));
  assert.deepEqual(
    restored?.otherPeerReviewed.map((entry) => entry.publicationClass),
    ["published_track_unknown", "unverified"],
  );
});

test("an official page that confirms only the paper is completed by an index", async () => {
  const forum = "https://openreview.net/forum?id=no-decision";
  const claim = paper({
    urls: [forum],
    publicationEvidence: [
      {
        type: "official_decision",
        sourceName: "OpenReview",
        url: forum,
        observedTitle: "Verified Paper",
        observedVenue: "Example Conference",
        observedDecision: "Accept",
        supports: ["identity", "published", "accepted", "main_track"],
      },
    ],
  });
  const verify = (venueName: string | undefined, decision?: string) =>
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([claim])),
      providerCandidates: [
        {
          provider: "openalex",
          providerID: "https://openalex.org/W1",
          title: "Verified Paper",
          authors: ["A. Author"],
          year: 2026,
          venueName,
          urls: ["https://openalex.org/W1"],
          retracted: false,
        },
      ],
      fetch: openReviewFetch({
        forumID: "no-decision",
        page: "<title>Verified Paper</title><main>Verified Paper — A. Author — 2026 — Example Conference</main>",
        officialReview: true,
        decision,
      }),
    });

  const [published] = (await verify("Example Conference")).otherPeerReviewed;
  assert.equal(published.publicationClass, "published_track_unknown");
  assert.deepEqual(
    published.publicationEvidence.map((entry) => entry.type),
    ["official_decision", "scholarly_index"],
  );
  // A preprint record names no venue that published the paper.
  const [unconfirmed] = (await verify("arXiv")).otherPeerReviewed;
  assert.equal(unconfirmed.publicationClass, "unverified");
  // An official rejection outranks whatever an index says.
  await assert.rejects(
    verify("Example Conference", "Reject"),
    /usable papers/i,
  );
});

test("an agent cannot place an unverified paper in a lane by itself", () => {
  const claim = {
    ...claimedPaper(
      "Group Normalization",
      ["Yuxin Wu"],
      2018,
      "European Conference on Computer Vision",
      "https://link.springer.com/chapter/10.1007/978-3-030-01261-8_1",
    ),
    publicationClass: "unverified",
    publicationEvidence: [
      {
        type: "scholarly_index",
        sourceName: "Live scholarly provider: openalex",
        url: "https://openalex.org/W2795783309",
        observedTitle: "Group Normalization",
        supports: ["identity"],
      },
    ],
  };
  const parsed = parseDiscoveryResult(result([paper(), claim]));
  assert.deepEqual(parsed.otherPeerReviewed, []);
  assert.equal(parsed.excluded[0].reason, "unsupported_claim");
});

test("main claims that fail the track check are not dropped by the lane limit", async () => {
  const { url, html, title, ...page } = OFFICIAL_PAGES["jmlr-article"];
  const titles = Array.from(
    { length: 10 },
    (_value, index) => `${title} Part ${index + 1}`,
  );
  const verified = await verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result(
        titles.map((entry, index) => ({
          ...claimedPaper(
            entry,
            page.authors,
            page.year,
            page.venueName,
            `${url}?part=${index + 1}`,
          ),
          venueAcronym: page.venueAcronym,
        })),
      ),
    ),
    fetch: (async (input) =>
      new Response(
        html
          .split(title)
          .join(
            titles[Number(new URL(String(input)).searchParams.get("part")) - 1],
          ),
        { status: 200, headers: { "content-type": "text/html" } },
      )) as typeof fetch,
  });
  assert.equal(verified.otherPeerReviewed.length, 10);
  assert.deepEqual(verified.excluded, []);
});

test("a link's query supplies no track, year or DOI", async () => {
  const query = "?ref=aclanthology.org/2023.acl-long.1/";
  const workshop = await verifyOfficialPage("acl-workshop-oral-title", {
    url: OFFICIAL_PAGES["acl-workshop-oral-title"].url + query,
  });
  assert.deepEqual(workshop.verifiedMain, []);
  assert.equal(
    workshop.otherPeerReviewed[0].publicationClass,
    "verified_workshop",
  );
  const datasets = await verifyOfficialPage("neurips-datasets-track", {
    url: OFFICIAL_PAGES["neurips-datasets-track"].url + query,
  });
  assert.deepEqual(datasets.verifiedMain, []);

  const { url } = OFFICIAL_PAGES["jmlr-article"];
  const sameYear = await verifyOfficialPage("jmlr-article", {
    url: `${url}?from=search`,
  });
  assert.equal(sameYear.otherPeerReviewed.length, 1);
  await assert.rejects(
    verifyOfficialPage("jmlr-article", { url: `${url}?y=1999`, year: 1999 }),
    /usable papers/i,
  );
});

test("a track label in a program's title keeps the paper out of the main lane", async () => {
  const verify = (title: string) =>
    verifyOfficialPage("neurips-main", {
      url: "https://iscaconf.org/isca2023/program/",
      title,
      authors: ["Ann Author", "Bob Writer"],
      year: 2023,
      venueName: "International Symposium on Computer Architecture",
      venueAcronym: "ISCA",
      html: `<title>ISCA 2023 Main Program</title><body>ISCA 2023 Main Program. International Symposium on Computer Architecture 2023. Session 3B: Memory systems. ${title}. Ann Author, Bob Writer. Session 4: Other</body>`,
    });
  for (const title of [
    "Fast Cache Simulation (Demo)",
    "Fast Cache Simulation (Extended Abstract)",
    "[Demo] Fast Cache Simulation",
    "Fast Cache Simulation: Workshop Overview",
    "Fast Cache Simulation - Demo Paper",
    "Tutorial: Fast Cache Simulation",
  ]) {
    await assert.rejects(verify(title), /usable papers/i, title);
  }
  // Here the words belong to the subject of the paper.
  for (const title of [
    "Fast Cache Simulation for Servers",
    "Learning Cache Policies from Demonstrations",
    "Caching in Industry: A Decade of Lessons from Large Fleets",
  ]) {
    const verified = await verify(title);
    assert.equal(verified.verifiedMain[0]?.title, title);
  }
});

/** An OpenReview submission that OpenAlex lists as a paper of the conference. */
async function verifyOpenReviewSubmission(params: {
  venue: string;
  venueID: string;
  decision?: string;
  fullName?: boolean;
}) {
  const forum = "https://openreview.net/forum?id=submission";
  const venue = params.fullName
    ? {
        venueName: "Conference on Neural Information Processing Systems",
        venueAcronym: "NeurIPS",
      }
    : { venueName: "NeurIPS" };
  return verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(
      result([
        paper({
          year: 2023,
          urls: [forum],
          ...venue,
          leadingVenueAssessment: {
            ...venue,
            fields: ["machine learning"],
            judgment: "leading",
            confidence: "high",
            basis: "Flagship archival venue of the field.",
          },
          publicationEvidence: [
            {
              type: "official_decision",
              sourceName: "OpenReview",
              url: forum,
              observedTitle: "Verified Paper",
              observedVenue: venue.venueName,
              observedTrack: "Main Conference",
              observedDecision: "Accept",
              supports: ["identity", "published", "accepted", "main_track"],
            },
          ],
        }),
      ]),
    ),
    providerCandidates: [
      {
        provider: "openalex",
        providerID: "W1",
        title: "Verified Paper",
        authors: ["A. Author"],
        year: 2023,
        venueName: "Neural Information Processing Systems",
        urls: ["https://openalex.org/W1"],
        retracted: false,
      },
    ],
    fetch: openReviewFetch({
      forumID: "submission",
      page: `<title>Verified Paper | OpenReview</title><main>Verified Paper — A. Author — Published: 2023 — ${params.venue}</main>`,
      invitationPrefix: params.venueID,
      ...params,
    }),
  });
}

test("a separate OpenReview track is published, but not at the main conference", async () => {
  for (const [venue, venueID] of [
    [
      "NeurIPS 2023 Datasets and Benchmarks Poster",
      "NeurIPS.cc/2023/Track/Datasets_and_Benchmarks",
    ],
    ["NeurIPS 2023 Position Paper Track", "NeurIPS.cc/2023/Position_Paper"],
  ]) {
    for (const fullName of [false, true]) {
      const verified = await verifyOpenReviewSubmission({
        venue,
        venueID,
        fullName,
        decision: "Accept (Poster)",
      });
      assert.deepEqual(verified.verifiedMain, [], venue);
      assert.equal(
        verified.otherPeerReviewed[0].publicationClass,
        "published_track_unknown",
        venue,
      );
    }
  }
  const main = await verifyOpenReviewSubmission({
    venue: "NeurIPS 2023 poster",
    venueID: "NeurIPS.cc/2023/Conference",
    decision: "Accept (poster)",
  });
  assert.equal(main.verifiedMain[0]?.publicationClass, "verified_main");
});

test("an index cannot overrule what OpenReview says about its submission", async () => {
  for (const [venue, venueID, decision] of [
    [
      "NeurIPS 2023 Workshop MATH-AI Poster",
      "NeurIPS.cc/2023/Workshop/MATH-AI",
      "Accept (poster)",
    ],
    ["Submitted to NeurIPS 2023", "NeurIPS.cc/2023/Conference", "Reject"],
    [
      "Submitted to NeurIPS 2023",
      "NeurIPS.cc/2023/Conference/Rejected_Submission",
    ],
    [
      "NeurIPS 2023 Conference Desk Rejected Submission",
      "NeurIPS.cc/2023/Conference/Desk_Rejected_Submission",
    ],
    [
      "NeurIPS 2023 Conference Withdrawn Submission",
      "NeurIPS.cc/2023/Conference/Withdrawn_Submission",
    ],
    ["NeurIPS 2023 Submission", "NeurIPS.cc/2023/Conference/Submission"],
  ]) {
    await assert.rejects(
      verifyOpenReviewSubmission({ venue, venueID, decision, fullName: true }),
      /usable papers/i,
      venueID,
    );
  }
});

test("a retracted ACL paper is not shown, and the user is told", async () => {
  const page = OFFICIAL_PAGES["acl-retracted"];
  const withoutMark = page.html.split("[RETRACTED] ").join("");
  const box = "<b>This paper has been retracted.</b>";
  assert.ok(withoutMark.includes(box));
  for (const html of [
    page.html,
    page.html.replace(box, ""),
    withoutMark,
    withoutMark.replace(
      box,
      '<b>This paper has been <a href="/faq/#removal">removed</a>.</b>',
    ),
    withoutMark
      .replace(box, "")
      .split(page.title)
      .join(`${page.title} (Retracted)`),
  ]) {
    await assert.rejects(
      verifyOfficialPage("acl-retracted", { html }),
      /Not shown, because they were retracted, withdrawn or rejected: “Prosodic segmentation for parsing spoken dialogue”/,
    );
  }
  // The same page is a good one when it carries neither mark nor box.
  const verified = await verifyOfficialPage("acl-retracted", {
    html: withoutMark.replace(box, ""),
  });
  assert.equal(verified.verifiedMain[0]?.title, page.title);
});

test("a paper about retractions is not a retracted paper", async () => {
  const page = OFFICIAL_PAGES["acl-main-demonstration-title"];
  for (const title of [
    "Retracted Papers in Natural Language Processing",
    "Retraction: The Other Face of Research Collaboration",
    "Why Was This Paper Retracted? A Corpus Study",
    "Citing Work after It Was Retracted",
  ]) {
    const verified = await verifyOfficialPage("acl-main-demonstration-title", {
      title,
      html: page.html
        .split(page.title)
        .join(title)
        .replace(
          "In-context learning is",
          "We study papers that were retracted. The paper was retracted in half of the cases. In-context learning is",
        ),
    });
    assert.equal(verified.verifiedMain[0]?.title, title);
  }
});

test("a mark in the title that the agent reports excludes the paper", () => {
  const titles = [
    "[RETRACTED] Example Paper",
    "RETRACTED ARTICLE: Example Paper",
    "WITHDRAWN: Example Paper",
    "Example Paper (Retracted)",
    "Example Paper - RETRACTED",
    "Retraction Note: Example Paper",
    "Retraction notice to “Example Paper”",
  ];
  const parsed = parseDiscoveryResult(
    result([
      paper(),
      ...titles.map((title, index) =>
        paper({
          title,
          candidateID: `retracted-${index}`,
          year: 2000 + 3 * index,
        }),
      ),
    ]),
  );
  assert.deepEqual(
    [...parsed.verifiedMain, ...parsed.otherPeerReviewed].map(
      ({ title }) => title,
    ),
    ["Verified Paper"],
  );
  assert.deepEqual(
    parsed.excluded.map(({ reason }) => reason),
    titles.map(() => "rejected_or_withdrawn"),
  );
});

const discoveryFixture = (name: string) =>
  readFileSync(join(__dirname, "fixtures", "discovery", name), "utf8");

type IndexRequest =
  | "openalex-doi"
  | "openalex-search"
  | "crossref-doi"
  | "crossref-search";

/**
 * Publishers block every page. An index without an answer has no record. "slow"
 * is the same after 7 seconds, and "hang" waits until the request is cancelled.
 */
function indexFetch(answers: Partial<Record<IndexRequest, string | number>>) {
  const requests: IndexRequest[] = [];
  const fetcher = (async (input, init) => {
    const url = new URL(String(input));
    const index = {
      "api.openalex.org": "openalex",
      "api.crossref.org": "crossref",
    }[url.hostname] as "openalex" | "crossref" | undefined;
    if (!index) return new Response("Just a moment...", { status: 403 });
    const isSearch =
      url.searchParams.has("search") ||
      url.searchParams.has("query.bibliographic");
    const request: IndexRequest = `${index}-${isSearch ? "search" : "doi"}`;
    requests.push(request);
    const answer = answers[request];
    if (answer === "hang" || answer === "slow") {
      await new Promise<void>((resolve, reject) => {
        if (answer === "slow") setTimeout(resolve, 7_000);
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      });
    }
    if (typeof answer === "number") return new Response("", { status: answer });
    if (answer && answer !== "slow") return new Response(answer);
    return isSearch
      ? new Response('{"results":[],"message":{"items":[]}}', { status: 200 })
      : new Response("", { status: 404 });
  }) as typeof fetch;
  return { requests, fetch: fetcher };
}

const CHATGPT_PAPER = claimedPaper(
  "Students’ Acceptance of ChatGPT in Higher Education: An Extended Unified Theory of Acceptance and Use of Technology",
  ["Artur Strzelecki"],
  2023,
  "Innovative Higher Education",
  "https://link.springer.com/article/10.1007/s10755-023-09686-1",
);
const ALPHAFOLD = claimedPaper(
  "Highly accurate protein structure prediction with AlphaFold",
  ["John Jumper", "Richard Evans"],
  2021,
  "Nature",
  "https://www.nature.com/articles/s41586-021-03819-2",
);
const XGBOOST = {
  ...claimedPaper(
    "XGBoost: A Scalable Tree Boosting System",
    ["Tianqi Chen", "Carlos Guestrin"],
    2016,
    "ACM SIGKDD International Conference on Knowledge Discovery and Data Mining",
    "https://dl.acm.org/doi/10.1145/2939672.2939785",
  ),
  venueAcronym: "KDD",
};

test("a paper that an index reports as retracted is not shown", async () => {
  const [notice, retracted] = await crossrefProvider.search("topic", {
    fetch: indexFetch({
      "crossref-search": discoveryFixture("provider-crossref-retracted.json"),
    }).fetch,
  });
  const unmarked = { ...retracted, retracted: false };
  const verify = (
    providerCandidates: DiscoveryProviderCandidate[],
    answers: Parameters<typeof indexFetch>[0] = {},
    claim: Record<string, unknown> = CHATGPT_PAPER,
  ) =>
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([claim, ALPHAFOLD])),
      providerCandidates,
      fetch: indexFetch({
        "openalex-search": discoveryFixture("provider-openalex-published.json"),
        ...answers,
      }).fetch,
    });
  const assertRetracted = async (
    ...args: Parameters<typeof verify>
  ): Promise<void> => {
    const verified = await verify(...args);
    assert.deepEqual(
      [...verified.otherPeerReviewed, ...verified.noveltyRadar].map(
        ({ title }) => title,
      ),
      [ALPHAFOLD.title],
    );
    assert.match(
      verified.limitations[0],
      /^Not shown, because they were retracted, withdrawn or rejected: “Students’ Acceptance of ChatGPT/,
    );
  };

  await assertRetracted([retracted]);
  // The notice is a record of its own, with a later year.
  await assertRetracted([unmarked, notice]);
  await assertRetracted([notice, unmarked]);
  await assertRetracted([
    { ...unmarked, title: `RETRACTED ARTICLE: ${retracted.title}` },
  ]);
  // Semantic Scholar and DBLP do not report retractions.
  const silent = { ...retracted, provider: "dblp", retracted: undefined };
  await assertRetracted([silent], {
    "crossref-doi": JSON.stringify({
      message: JSON.parse(discoveryFixture("provider-crossref-retracted.json"))
        .message.items[1],
    }),
  });
  // The link of a preprint does not hide the retraction of the article.
  await assertRetracted(
    [retracted],
    {},
    {
      ...CHATGPT_PAPER,
      doi: "10.48550/arxiv.2305.00001",
      publicationClass: "preprint_only",
      urls: ["https://arxiv.org/abs/2305.00001"],
      publicationEvidence: [
        {
          type: "preprint_record",
          sourceName: "arXiv",
          url: "https://arxiv.org/abs/2305.00001",
          observedTitle: CHATGPT_PAPER.title,
          supports: ["identity"],
        },
      ],
    },
  );

  // The same record without a retraction is shown.
  const shown = await verify([unmarked]);
  assert.equal(shown.otherPeerReviewed.length, 2);
  // Another paper with the same first words is not touched by the notice.
  const other = await verify([
    unmarked,
    { ...notice, title: "Retraction Note: Students’ Acceptance of ChatGPT" },
  ]);
  assert.equal(other.otherPeerReviewed.length, 2);
});

test("an official page does not hide a retraction that an index reports", async () => {
  const { html, ...page } = OFFICIAL_PAGES["neurips-main"];
  const venue = {
    venueName: page.venueName,
    venueAcronym: page.venueAcronym,
  };
  const claim = {
    ...claimedPaper(
      page.title,
      page.authors,
      page.year,
      page.venueName,
      page.url,
    ),
    ...venue,
  };
  const verify = (retracted: boolean) =>
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([claim])),
      providerCandidates: [
        {
          provider: "openalex",
          providerID: "W1",
          title: page.title,
          authors: page.authors,
          year: page.year,
          urls: ["https://openalex.org/W1"],
          retracted,
        },
      ],
      fetch: (async () =>
        new Response(html, {
          headers: { "content-type": "text/html" },
        })) as typeof fetch,
    });
  const verified = await verify(false);
  assert.equal(
    [...verified.verifiedMain, ...verified.otherPeerReviewed].length,
    1,
  );
  await assert.rejects(verify(true), /retracted, withdrawn or rejected/);
});

test("a paper counts as published only when an index could report a retraction", async () => {
  const silent: DiscoveryProviderCandidate = {
    provider: "dblp",
    providerID: "journals/ihe/Strzelecki23",
    title: CHATGPT_PAPER.title,
    authors: ["Artur Strzelecki"],
    year: 2023,
    venueName: "Innovative Higher Education",
    urls: ["https://dblp.org/rec/journals/ihe/Strzelecki23"],
  };
  const verify = async (answers: Parameters<typeof indexFetch>[0]) => {
    const verified = await verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([CHATGPT_PAPER])),
      providerCandidates: [silent],
      fetch: indexFetch(answers).fetch,
    });
    return {
      status: verified.otherPeerReviewed[0].publicationClass,
      limitations: verified.limitations.join(" "),
    };
  };
  assert.equal((await verify({})).status, "published_track_unknown");
  const unanswered = await verify({
    "crossref-search": 503,
    "openalex-search": 429,
  });
  assert.equal(unanswered.status, "unverified");
  assert.match(unanswered.limitations, /Crossref did not answer every request/);
  assert.match(unanswered.limitations, /OpenAlex accepts no more requests/);
});

test("index lookups save the small daily search limit of OpenAlex", async () => {
  const verify = async (
    claim: Record<string, unknown>,
    answers: Parameters<typeof indexFetch>[0],
  ) => {
    const index = indexFetch(answers);
    const verified = await verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([claim])),
      fetch: index.fetch,
    }).catch(() => undefined);
    return {
      requests: index.requests,
      status: verified?.otherPeerReviewed[0].publicationClass,
    };
  };
  const [openAlexRecord] = JSON.parse(
    discoveryFixture("provider-openalex-published.json"),
  ).results;
  const crossref = discoveryFixture("provider-crossref-published.json");

  // The DOI names the record, so no search is needed.
  assert.deepEqual(
    await verify(
      { ...ALPHAFOLD, doi: "10.1038/s41586-021-03819-2" },
      { "openalex-doi": JSON.stringify(openAlexRecord) },
    ),
    {
      requests: ["openalex-doi", "crossref-doi"],
      status: "published_track_unknown",
    },
  );
  // Without a DOI, Crossref is searched first. ACM titles come in two parts.
  for (const claim of [ALPHAFOLD, XGBOOST]) {
    assert.deepEqual(await verify(claim, { "crossref-search": crossref }), {
      requests: ["crossref-search"],
      status: "published_track_unknown",
    });
  }
  // Another venue name in Crossref: the DOI finds the record in OpenAlex.
  const otherName = JSON.parse(crossref);
  otherName.message.items[1]["container-title"] = ["Springer Nature Reprints"];
  assert.deepEqual(
    await verify(ALPHAFOLD, {
      "crossref-search": JSON.stringify(otherName),
      "openalex-doi": JSON.stringify(openAlexRecord),
    }),
    {
      requests: ["crossref-search", "openalex-doi"],
      status: "published_track_unknown",
    },
  );
  // A Crossref record needs the same title, year and author.
  const claimAs = (title: string, authors: string[], year: number) =>
    claimedPaper(title, authors, year, "Nature", ALPHAFOLD.urls[0]);
  for (const claim of [
    claimAs(ALPHAFOLD.title.replace("AlphaFold", "X"), ["John Jumper"], 2021),
    claimAs(ALPHAFOLD.title, ["John Jumper"], 2015),
    claimAs(ALPHAFOLD.title, ["Ada Other"], 2021),
  ]) {
    assert.deepEqual(await verify(claim, { "crossref-search": crossref }), {
      requests: ["crossref-search", "openalex-search"],
      status: undefined,
    });
  }
});

/** Lets requests time out without waiting for them. */
async function runWithFakeTime<T>(context: TestContext, run: () => Promise<T>) {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const started = Date.now();
  let settled = false;
  const pending = run().finally(() => {
    settled = true;
  });
  pending.catch(() => undefined);
  while (!settled) {
    for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate);
    if (!settled) context.mock.timers.tick(500);
  }
  const seconds = (Date.now() - started) / 1_000;
  context.mock.timers.reset();
  return { seconds, outcome: await pending.catch((error: Error) => error) };
}

const TWELVE_PAPERS = Array.from({ length: 12 }, (_value, index) =>
  claimedPaper(
    `Distinct Paper ${"ABCDEFGHIJKL"[index]}${index}`,
    [`Ann Author${index}`],
    2023,
    "Nature",
    `https://www.nature.com/articles/${index}`,
  ),
);

test("an index that refuses or hangs is not asked again in the same run", async (context) => {
  for (const [answer, limit] of [
    [429, 3],
    ["hang", 30],
  ] as const) {
    const index = indexFetch({ "openalex-search": answer });
    const { seconds, outcome } = await runWithFakeTime(context, () =>
      verifyDiscoveryEvidenceLive({
        discovery: parseDiscoveryResult(result(TWELVE_PAPERS)),
        fetch: index.fetch,
        deadline: Date.now() + 600_000,
      }),
    );
    const count = (request: IndexRequest) =>
      index.requests.filter((entry) => entry === request).length;
    assert.equal(count("crossref-search"), 12);
    assert.ok(count("openalex-search") <= 3, String(answer));
    assert.ok(seconds <= limit, `${answer}: ${seconds} s`);
    assert.match(
      String(outcome),
      /OpenAlex .*not all papers were checked there/,
    );
  }
});

test("the index lookups of one run share one time limit", async (context) => {
  for (const [crossref, openAlex] of [
    ["hang", "hang"],
    ["slow", "hang"],
    ["slow", "slow"],
  ]) {
    const index = indexFetch({
      "crossref-search": crossref,
      "openalex-search": openAlex,
    });
    const { seconds, outcome } = await runWithFakeTime(context, () =>
      verifyDiscoveryEvidenceLive({
        discovery: parseDiscoveryResult(result(TWELVE_PAPERS)),
        fetch: index.fetch,
        deadline: Date.now() + 600_000,
      }),
    );
    assert.ok(seconds <= 32, `${crossref}, ${openAlex}: ${seconds} s`);
    assert.match(String(outcome), /not all papers were checked/);
  }
});

test("Crossref can report a withdrawal that OpenAlex misses", async () => {
  const [record] = JSON.parse(
    discoveryFixture("provider-openalex-published.json"),
  ).results;
  const work = JSON.parse(discoveryFixture("provider-crossref-published.json"))
    .message.items[1];
  const verify = (updates: { type: string }[]) =>
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result([{ ...ALPHAFOLD, doi: "10.1038/s41586-021-03819-2" }]),
      ),
      fetch: indexFetch({
        "openalex-doi": JSON.stringify({ ...record, is_retracted: false }),
        "crossref-doi": JSON.stringify({
          message: { ...work, "updated-by": updates },
        }),
      }).fetch,
    });
  await assert.rejects(
    verify([{ type: "withdrawal" }]),
    /retracted, withdrawn or rejected: “Highly accurate/,
  );
  const corrected = await verify([{ type: "correction" }]);
  assert.equal(corrected.otherPeerReviewed[0].title, ALPHAFOLD.title);
});

test("a withdrawn second copy does not hide the sound paper", async () => {
  const [sound] = (
    await openAlexProvider.search("topic", {
      fetch: indexFetch({
        "openalex-search": discoveryFixture("provider-openalex-published.json"),
      }).fetch,
    })
  ).filter(({ title }) => title === ALPHAFOLD.title);
  const copy = {
    ...sound,
    provider: "crossref",
    title: `WITHDRAWN: ${sound.title}`,
    doi: "10.1016/j.copy.2021.01.001",
    urls: ["https://doi.org/10.1016/j.copy.2021.01.001"],
    providerIDs: {},
    retracted: true,
  };
  const verify = (providerCandidates: DiscoveryProviderCandidate[]) =>
    verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(result([ALPHAFOLD])),
      providerCandidates,
      fetch: indexFetch({}).fetch,
    });
  for (const candidates of [
    [copy, sound],
    [sound, copy],
  ]) {
    const verified = await verify(candidates);
    assert.equal(verified.otherPeerReviewed[0].title, ALPHAFOLD.title);
    assert.equal(
      verified.otherPeerReviewed[0].publicationClass,
      "published_track_unknown",
    );
  }
  // The same DOI, a notice, or a sound record of another venue changes nothing.
  for (const candidates of [
    [copy],
    [sound, { ...copy, doi: sound.doi }],
    [sound, { ...copy, title: `Retraction Note: ${sound.title}` }],
    [{ ...sound, venueName: "Another Journal" }, copy],
  ])
    await assert.rejects(verify(candidates), /retracted, withdrawn or reject/);
});

test("without OpenAlex, Crossref gets all the time", async (context) => {
  const { outcome } = await runWithFakeTime(context, () => {
    const index = indexFetch({ "openalex-doi": "hang" });
    let answers = 0;
    return verifyDiscoveryEvidenceLive({
      discovery: parseDiscoveryResult(
        result(
          TWELVE_PAPERS.map((entry, position) => ({
            ...entry,
            doi: `10.5555/paper.${position}`,
          })),
        ),
      ),
      fetch: (async (input, init) => {
        if (!String(input).startsWith("https://api.crossref.org/works/10."))
          return index.fetch(input, init);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        answers += 1;
        return new Response("", { status: 404 });
      }) as typeof fetch,
      deadline: Date.now() + 600_000,
    })
      .catch(() => undefined)
      .then(() => answers);
  });
  assert.equal(outcome, 12);
});

test("a slow Crossref leaves time for OpenAlex", async (context) => {
  for (const answer of ["slow", "hang"]) {
    const index = indexFetch({
      "crossref-search": answer,
      "openalex-search": discoveryFixture("provider-openalex-published.json"),
    });
    const { outcome } = await runWithFakeTime(context, () =>
      verifyDiscoveryEvidenceLive({
        discovery: parseDiscoveryResult(
          result([...TWELVE_PAPERS.slice(0, 11), ALPHAFOLD]),
        ),
        fetch: index.fetch,
        deadline: Date.now() + 600_000,
      }),
    );
    assert.ok(!(outcome instanceof Error), String(outcome));
    assert.equal(outcome.otherPeerReviewed[0].title, ALPHAFOLD.title);
    assert.equal(
      index.requests.filter((entry) => entry === "openalex-search").length,
      12,
    );
  }
});

test("cancelling stops the index lookups", async () => {
  const controller = new AbortController();
  const index = indexFetch({ "crossref-search": "hang" });
  const pending = verifyDiscoveryEvidenceLive({
    discovery: parseDiscoveryResult(result(TWELVE_PAPERS)),
    fetch: index.fetch,
    signal: controller.signal,
  });
  while (!index.requests.length) await new Promise(setImmediate);
  controller.abort(new Error("Cancelled by the user."));
  await assert.rejects(pending, /Cancelled by the user/);
  assert.ok(index.requests.length <= 3);
});
