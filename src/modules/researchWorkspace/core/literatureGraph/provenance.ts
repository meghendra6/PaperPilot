import type { ResearchWorkspacePaper } from "../../paperSource";

const PAPER_SOURCE_EDGE_KINDS = new Set([
  "introduces",
  "uses",
  "extends",
  "improves",
  "challenges",
  "compares",
  "evaluates_on",
]);
const PAPER_TARGET_EDGE_KINDS = new Set([
  "extends",
  "improves",
  "challenges",
  "compares",
]);
const BIBLIOGRAPHIC_KINDS = new Set([
  "local-reference",
  "zotero-relation",
  "admitted-metadata",
]);

/** Local changes to an edge the model returned. Only this module writes them. */
type RelationshipGraphAdjustment =
  | "quote-not-verified"
  | "source-mismatch"
  | "direction"
  | "second-kind";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Normalizes model-supplied bibliographic provenance. Paper Pilot does not yet
 * check that the claimed local reference, Zotero relation, or metadata match
 * exists, so the result is a labelled candidate and never verifies an edge.
 */
function bibliographicProvenanceCandidate(
  value: unknown,
  allowedSourceIDs: Set<string>,
) {
  if (!isRecord(value)) return undefined;
  const kind = String(value.kind ?? "").trim();
  const sourceID = String(value.sourceID ?? "").trim();
  if (!BIBLIOGRAPHIC_KINDS.has(kind) || !allowedSourceIDs.has(sourceID)) {
    return undefined;
  }
  const identifier =
    typeof value.identifier === "string" && value.identifier.trim()
      ? value.identifier.trim()
      : undefined;
  return { kind, sourceID, ...(identifier ? { identifier } : {}) };
}

function hasVerifiedLocalEvidence(evidence: any[]) {
  return evidence.some(
    (reference) => reference.verification?.status === "verified",
  );
}

/**
 * Checks and annotates a parsed graph. A broken structure is rejected. One
 * imperfect relationship is corrected on its edge instead, so it does not
 * discard the rest of a finished model run.
 */
export function validateAndAnnotateRelationshipGraph(params: {
  graph: any;
  papers: readonly ResearchWorkspacePaper[];
  operationVersion: string;
}) {
  const allowedSourceIDs = new Set(
    params.papers.map((paper) => paper.sourceID),
  );
  const attachmentBySource = new Map(
    params.papers.map((paper) => [paper.sourceID, paper.attachmentKey]),
  );
  const nodes = new Map<string, any>();
  for (const node of params.graph.nodes ?? []) {
    if (!node?.id || nodes.has(node.id)) {
      throw new Error(`Duplicate or missing graph node ${node?.id ?? ""}.`);
    }
    if (
      node.kind === "paper" &&
      (!node.paperKey || !allowedSourceIDs.has(node.paperKey))
    ) {
      throw new Error(`Unknown project source node ${node.id}.`);
    }
    nodes.set(node.id, node);
  }

  // The quote check already dropped quotes with a wrong source. It does not see
  // an entry without a quote and a location, so such an entry is dropped here.
  const projectEvidence = (edge: any): any[] =>
    (edge.evidence ?? []).filter(
      (reference: any) =>
        attachmentBySource.get(String(reference.sourceID ?? "")) ===
        String(reference.attachmentKey ?? ""),
    );
  const pairKey = (edge: any) => `${edge.source}\u0000${edge.target}`;
  const hasInvalidDirection = (edge: any) =>
    (PAPER_SOURCE_EDGE_KINDS.has(edge.kind) &&
      nodes.get(edge.source)?.kind !== "paper") ||
    (PAPER_TARGET_EDGE_KINDS.has(edge.kind) &&
      nodes.get(edge.target)?.kind !== "paper");
  // An ordered pair keeps one kind besides "related". A kind with a quote that
  // was found in the PDF is kept over an earlier kind without one.
  const keptKinds = new Map<string, { kind: string; verified: boolean }>();
  for (const edge of params.graph.edges ?? []) {
    if (!edge || edge.kind === "related" || hasInvalidDirection(edge)) continue;
    const kept = keptKinds.get(pairKey(edge));
    const verified = hasVerifiedLocalEvidence(projectEvidence(edge));
    if (!kept || (verified && !kept.verified))
      keptKinds.set(pairKey(edge), { kind: edge.kind, verified });
  }

  const edgeIDs = new Set<string>();
  const edges = (params.graph.edges ?? []).map((edge: any) => {
    if (!edge?.id || edgeIDs.has(edge.id)) {
      throw new Error(`Duplicate or missing graph edge ${edge?.id ?? ""}.`);
    }
    edgeIDs.add(edge.id);
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target) {
      throw new Error(`Graph edge ${edge.id} references an unknown node.`);
    }
    if (edge.source === edge.target) {
      throw new Error(`Graph edge ${edge.id} is a disallowed self-edge.`);
    }
    const adjustments: RelationshipGraphAdjustment[] = [];
    if (hasInvalidDirection(edge)) adjustments.push("direction");
    else if (
      edge.kind !== "related" &&
      keptKinds.get(pairKey(edge))?.kind !== edge.kind
    )
      adjustments.push("second-kind");
    const convertedFrom = adjustments.length ? edge.kind : undefined;

    const evidence = projectEvidence(edge);
    // Only locally verified evidence verifies an edge; the model's own
    // `verified` flag and bibliographic claims are not trusted.
    const verified = hasVerifiedLocalEvidence(evidence);
    if (edge.evidence?.length && !evidence.length)
      adjustments.push("source-mismatch");
    else if (edge.verified === true && !verified)
      adjustments.push("quote-not-verified");
    const bibliographicProvenance = bibliographicProvenanceCandidate(
      edge.bibliographicProvenance,
      allowedSourceIDs,
    );
    const provenance = verified
      ? "local-evidence"
      : bibliographicProvenance
        ? "model-asserted"
        : "inferred";
    const { bibliographicProvenance: _unvalidated, ...rest } = edge;
    return {
      ...rest,
      evidence,
      ...(convertedFrom
        ? { kind: "related", type: "related", modelKind: convertedFrom }
        : {}),
      ...(adjustments.length ? { adjustments } : {}),
      ...(bibliographicProvenance ? { bibliographicProvenance } : {}),
      provenance,
      verificationState: verified ? "verified" : "inferred",
      verified,
      operationVersion: params.operationVersion,
      userReviewState: edge.userReviewState ?? "unreviewed",
    };
  });
  return { ...params.graph, edges };
}

/** One sentence on how many relationships were corrected, if any were. */
export function describeRelationshipGraphAdjustments(
  edges: unknown,
): string | undefined {
  const lists = (Array.isArray(edges) ? edges : []).map((edge) =>
    isRecord(edge) && Array.isArray(edge.adjustments) ? edge.adjustments : [],
  );
  const adjusted = lists.filter((list) => list.length).length;
  if (!adjusted) return undefined;
  const unverified = lists.filter((list) =>
    list.includes("quote-not-verified"),
  ).length;
  const mismatched = lists.filter((list) =>
    list.includes("source-mismatch"),
  ).length;
  const converted = lists.filter(
    (list) => list.includes("direction") || list.includes("second-kind"),
  ).length;
  const parts = [
    ...(unverified
      ? [
          `${unverified} marked not verified because no quote could be matched in the PDF`,
        ]
      : []),
    ...(mismatched
      ? [
          `${mismatched} saved as not verified because the evidence did not name its paper correctly`,
        ]
      : []),
    ...(converted
      ? [
          `${converted} saved as “Related” because the model’s type did not fit its nodes or repeated a pair with another type`,
        ]
      : []),
  ];
  return `${adjusted} of ${lists.length} relationships ${adjusted === 1 ? "was" : "were"} adjusted: ${parts.join("; ")}.`;
}
