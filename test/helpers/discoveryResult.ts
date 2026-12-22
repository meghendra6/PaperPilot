import { migrateDiscoveryResult } from "../../src/modules/discovery/parser";
import type {
  DiscoveryResult,
  PublicationClass,
} from "../../src/modules/discovery/types";

const CLAIMED_VENUE = "Example Conference";

/**
 * A live-verified search result as the parser stores it. An `unverified` paper
 * is one that an index lists while nothing confirms its claimed venue.
 */
export function verifiedDiscovery(
  papers: ReadonlyArray<readonly [title: string, PublicationClass]>,
): DiscoveryResult {
  const discovery = migrateDiscoveryResult({
    schemaVersion: 1,
    liveVerification: {
      verifierVersion: 2,
      verifiedAt: "2026-12-22T00:00:00.000Z",
    },
    plan: {
      concernSummary: "Concern",
      primaryField: "Example field",
      adjacentFields: [],
      venues: [leadingVenueAssessment],
      queries: ["problem", "method", "evaluation"].map((family) => ({
        query: `example ${family}`,
        family,
        rationale: "Direct",
      })),
      scopeSummary: "Broad search.",
    },
    verifiedMain: papers.map(([title, publicationClass], index) => {
      const isMain = publicationClass === "verified_main";
      const url = isMain
        ? `https://proceedings.example.org/2026/paper-${index + 1}`
        : `https://arxiv.org/abs/2601.0000${index + 1}`;
      return {
        title,
        authors: ["Ada Author"],
        year: 2026,
        urls: [url],
        providerIDs: {},
        venueName: CLAIMED_VENUE,
        publicationClass,
        publicationEvidence: [
          {
            type: isMain ? "official_proceedings" : "scholarly_index",
            sourceName: "Live scholarly provider: openalex",
            url,
            observedTitle: title,
            observedTrack: "Main Conference",
            checkedAt: "2026-12-22T00:00:00.000Z",
            supports: ["unverified", "preprint_only"].includes(publicationClass)
              ? ["identity"]
              : ["identity", "published", "accepted", "main_track"],
          },
        ],
        evidenceConfidence: isMain ? "high" : "none",
        leadingVenueAssessment,
        relationship: "direct",
        relevanceReason: "Studies the same problem.",
        noveltyRelationship: "same_problem_different_method",
      };
    }),
    otherPeerReviewed: [],
    noveltyRadar: [],
    excluded: [],
    limitations: [],
    completedAt: "2026-12-22T00:00:00.000Z",
  });
  if (!discovery) throw new Error("The fixture is not a usable result.");
  return discovery;
}

const leadingVenueAssessment = {
  venueName: CLAIMED_VENUE,
  fields: ["example field"],
  judgment: "leading",
  confidence: "high",
  basis: "Selective archival venue of the field.",
};
