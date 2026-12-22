import type {
  DiscoveredPaper,
  DiscoveryResult,
  PublicationClass,
} from "./types";

const DISPLAY_LANES = [
  {
    id: "verifiedMain",
    label: "Verified main-conference papers",
    paperLabel: "Verified main",
  },
  {
    id: "otherPeerReviewed",
    label: "Other peer-reviewed work",
    paperLabel: "Other peer-reviewed",
  },
  {
    id: "noveltyRadar",
    label: "Frontier / novelty radar",
    paperLabel: "Novelty radar",
  },
  {
    id: "publicationNotVerified",
    label: "Publication not verified",
    paperLabel: "Publication not verified",
  },
] as const;

export type DiscoveryDisplayLane = (typeof DISPLAY_LANES)[number] & {
  papers: DiscoveredPaper[];
};

export const DISCOVERY_LANE_LABELS = DISPLAY_LANES.map((lane) => lane.label);

/** The paper exists, but nothing confirmed that it was published as claimed. */
export function isPublicationUnverified(paper: {
  publicationClass?: PublicationClass;
}) {
  return paper.publicationClass === "unverified";
}

/**
 * The lanes to show for a search result. The stored `otherPeerReviewed` list
 * also holds papers whose publication could not be verified, so every surface
 * reads these lanes: such a paper must never appear as peer-reviewed. Its own
 * lane is present only when it has papers.
 */
export function getDiscoveryDisplayLanes(
  discovery: DiscoveryResult,
): DiscoveryDisplayLane[] {
  const papers = {
    verifiedMain: discovery.verifiedMain,
    otherPeerReviewed: discovery.otherPeerReviewed.filter(
      (paper) => !isPublicationUnverified(paper),
    ),
    noveltyRadar: discovery.noveltyRadar,
    publicationNotVerified: discovery.otherPeerReviewed.filter(
      isPublicationUnverified,
    ),
  };
  return DISPLAY_LANES.map((lane) => ({
    ...lane,
    papers: papers[lane.id],
  })).filter(
    (lane) => lane.id !== "publicationNotVerified" || lane.papers.length,
  );
}

/** Whether any lane but `publicationNotVerified` has a paper. */
export function hasVerifiedDiscoveryPaper(discovery: DiscoveryResult) {
  return getDiscoveryDisplayLanes(discovery).some(
    (lane) => lane.id !== "publicationNotVerified" && lane.papers.length,
  );
}
