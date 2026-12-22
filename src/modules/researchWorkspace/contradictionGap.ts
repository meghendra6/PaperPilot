import { isResearchWorkspaceMemberExcluded } from "./memberState";
import {
  EVIDENCE_VERIFIER_VERSION,
  type EvidenceReferenceV2,
} from "./evidenceVerification";
import type {
  ResearchWorkspaceArtifact,
  ResearchWorkspaceSourceRecord,
} from "./persistence/contracts";
import type { ResearchWorkspaceProjectDetails } from "./projectController";
import { researchWorkspaceArtifactPayloadFingerprint } from "./artifactFingerprint";
import {
  evidenceMatrixCellStatus,
  evidenceMatrixTextRead,
  NOT_FOUND_IN_READ_TEXT,
} from "./evidenceMatrixTextRead";
import { stableHash } from "./identity";
import { matchesRequestContentFingerprint } from "../context/requestContext";

export { researchWorkspaceArtifactPayloadFingerprint };

export const CONTRADICTION_GAP_DASHBOARD_VERSION =
  "contradiction-gap-dashboard-v1" as const;
export const MAX_CONTRADICTION_REVIEW_REASON_CHARACTERS = 800;

type UnknownRecord = Record<string, unknown>;

export type ContradictionGapDimension =
  | "claim"
  | "method"
  | "population"
  | "dataset"
  | "replication"
  | "outcome"
  | "metric"
  | "limitation";

export interface VerifiedFactAtom {
  atomID: string;
  sourceArtifactID: string;
  sourcePath: string;
  sourceID: string;
  statement: string;
  dimension: ContradictionGapDimension;
  evidence: EvidenceReferenceV2[];
}

export type ContradictionClassification =
  | "direct-contradiction"
  | "non-comparable"
  | "uncertain";

export interface ContradictionRelationship {
  relationshipID: string;
  topic: string;
  classification: ContradictionClassification;
  sides: Array<{
    position: string;
    atomIDs: string[];
    sourceIDs: string[];
  }>;
  comparability: {
    status:
      | "comparable"
      | "partially-comparable"
      | "not-comparable"
      | "unknown";
    differences: Array<{
      dimension: "population" | "method" | "dataset" | "outcome" | "metric";
      explanation: string;
      atomIDs: string[];
    }>;
  };
  limitations: string[];
  origin: "deterministic";
  reviewState: "unreviewed" | "confirmed" | "reclassified" | "dismissed";
  userClassification?: ContradictionClassification;
}

export interface EvidenceGap {
  gapID: string;
  kind:
    | "single-source"
    | "missing-verified-evidence"
    | "missing-reporting"
    | "unresolved-comparability";
  statement: string;
  atomIDs: string[];
  sourceIDs: string[];
  basis: "deterministic";
  scopeLabel: "current-project-snapshot";
  nextSearchQuestion?: string;
}

export interface ContradictionGapReviewEvent {
  eventID: string;
  submissionID: string;
  relationshipID: string;
  /**
   * The compared positions, evidence atoms, and comparability the reviewer
   * saw. A refresh carries the review forward only while they are unchanged.
   */
  relationshipFingerprint?: string;
  action: "confirm" | "reclassify" | "dismiss";
  fromClassification: ContradictionClassification;
  toClassification?: ContradictionClassification;
  reason?: string;
  actor: "local-user";
  reviewedAt: string;
}

export interface ContradictionGapDashboard {
  schemaVersion: 1;
  kind: "research-workspace-contradiction-gap-dashboard";
  version: typeof CONTRADICTION_GAP_DASHBOARD_VERSION;
  revision: number;
  projectID: string;
  generatedAt: string;
  scope: {
    membersRevision: number;
    includedSourceIDs: string[];
    excludedSources: Array<{ sourceID: string; reason: string }>;
  };
  inputArtifacts: Array<{
    artifactID: string;
    artifactType: ResearchWorkspaceArtifact["type"];
    version: number;
    updatedAt: string;
    payloadFingerprint: string;
    sourceIDs: string[];
  }>;
  atoms: VerifiedFactAtom[];
  supportGroups: Array<{
    groupID: string;
    statement: string;
    atomIDs: string[];
    sourceIDs: string[];
  }>;
  relationships: ContradictionRelationship[];
  gaps: EvidenceGap[];
  nextSearchQuestions: string[];
  reviewEvents: ContradictionGapReviewEvent[];
  coverage: {
    includedSources: number;
    eligibleArtifacts: number;
    admittedArtifacts: number;
    excludedArtifacts: number;
    verifiedFactAtoms: number;
    multiSourceSupport: number;
    directContradictions: number;
    nonComparable: number;
    uncertain: number;
    gaps: number;
  };
  limitations: string[];
}

export interface ReviewContradictionGapInput {
  relationshipID: string;
  action: "confirm" | "reclassify" | "dismiss";
  toClassification?: ContradictionClassification;
  reason?: string;
  submissionID: string;
  expectedDashboardRevision: number;
}

const ELIGIBLE_ARTIFACT_TYPES = new Set<ResearchWorkspaceArtifact["type"]>([
  "claim-ledger",
  "evidence-matrix",
  "synthesis",
  "methodology-audit",
  "reproducibility",
]);

function record(value: unknown): UnknownRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

function cleanText(value: unknown, maximum = 2_000) {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, maximum)
    : "";
}

function normalizedStatement(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function dimensionFromText(value: string): ContradictionGapDimension {
  const normalized = value.toLocaleLowerCase();
  if (/population|participant|cohort|sample/.test(normalized))
    return "population";
  if (/method|design|protocol|procedure|intervention/.test(normalized))
    return "method";
  if (/dataset|corpus|benchmark|data source/.test(normalized)) return "dataset";
  if (/replicat|reproduc/.test(normalized)) return "replication";
  if (/outcome|result|effect|performance|accuracy|mortality/.test(normalized))
    return "outcome";
  if (/metric|measure|score|rate|ratio/.test(normalized)) return "metric";
  if (/limit|bias|risk|caveat/.test(normalized)) return "limitation";
  return "claim";
}

function validVerifiedEvidence(
  value: unknown,
  sourceByID: ReadonlyMap<string, ResearchWorkspaceSourceRecord>,
  allowedSourceIDs: ReadonlySet<string>,
  expectedSourceID?: string,
) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: EvidenceReferenceV2[] = [];
  for (const candidate of value.slice(0, 200)) {
    const reference = record(candidate);
    const verification = record(reference?.verification);
    const sourceID = cleanText(reference?.sourceID, 512);
    const source = sourceByID.get(sourceID);
    const method = cleanText(verification?.method, 64);
    const verifiedAt = cleanText(verification?.verifiedAt, 64);
    const hasMethodLocator =
      (method === "pdf-exact-quote" &&
        Boolean(cleanText(reference?.exactQuote))) ||
      (method === "structured-element" &&
        Boolean(cleanText(reference?.elementID)));
    if (
      !reference ||
      reference.schemaVersion !== 2 ||
      verification?.status !== "verified" ||
      verification.verifierVersion !== EVIDENCE_VERIFIER_VERSION ||
      !verifiedAt ||
      Number.isNaN(Date.parse(verifiedAt)) ||
      !hasMethodLocator ||
      !source ||
      !allowedSourceIDs.has(sourceID) ||
      (expectedSourceID && sourceID !== expectedSourceID) ||
      Number(reference.libraryID) !== source.identity.libraryID ||
      reference.attachmentKey !== source.identity.attachmentKey
    ) {
      continue;
    }
    const key = [
      sourceID,
      reference.attachmentKey,
      method,
      String(reference.pageIndex ?? ""),
      cleanText(reference.elementID),
      cleanText(reference.exactQuote),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate as EvidenceReferenceV2);
  }
  return result;
}

function sourceFingerprint(source: ResearchWorkspaceSourceRecord) {
  return source.contentFingerprint?.value ?? "source-content-unavailable";
}

function artifactAdmissionReason(
  artifact: ResearchWorkspaceArtifact,
  sourceByID: ReadonlyMap<string, ResearchWorkspaceSourceRecord>,
  includedSourceIDs: ReadonlySet<string>,
) {
  if (artifact.status !== "complete") return `status-${artifact.status}`;
  if (artifact.lineage.evidenceVerifierVersion !== EVIDENCE_VERIFIER_VERSION) {
    return "evidence-verifier-version-mismatch";
  }
  if (!artifact.sourceIDs.length) return "no-source-scope";
  if (artifact.sourceIDs.some((sourceID) => !includedSourceIDs.has(sourceID))) {
    return "outside-included-scope";
  }
  for (const sourceID of artifact.sourceIDs) {
    const source = sourceByID.get(sourceID);
    const input = artifact.lineage.inputs.find(
      (candidate) => candidate.sourceID === sourceID,
    );
    if (!source || !input) return "missing-source-lineage";
    if (source.availability !== "ready") {
      return `source-${source.availability}`;
    }
    if (
      !matchesRequestContentFingerprint(
        sourceFingerprint(source),
        input.contentFingerprint,
      )
    ) {
      return "source-fingerprint-mismatch";
    }
  }
  return undefined;
}

interface AtomCollector {
  atoms: VerifiedFactAtom[];
  byID: Set<string>;
  sourceByID: ReadonlyMap<string, ResearchWorkspaceSourceRecord>;
  includedSourceIDs: ReadonlySet<string>;
}

function addAtoms(params: {
  collector: AtomCollector;
  artifact: ResearchWorkspaceArtifact;
  sourcePath: string;
  statement: string;
  dimension: ContradictionGapDimension;
  evidence: unknown;
  expectedSourceID?: string;
}) {
  const statement = cleanText(params.statement);
  if (!statement) return [];
  const artifactSourceIDs = new Set(
    params.artifact.sourceIDs.filter((sourceID) =>
      params.collector.includedSourceIDs.has(sourceID),
    ),
  );
  const references = validVerifiedEvidence(
    params.evidence,
    params.collector.sourceByID,
    artifactSourceIDs,
    params.expectedSourceID,
  );
  const referencesBySource = new Map<string, EvidenceReferenceV2[]>();
  for (const reference of references) {
    const group = referencesBySource.get(reference.sourceID) ?? [];
    group.push(reference);
    referencesBySource.set(reference.sourceID, group);
  }
  const created: VerifiedFactAtom[] = [];
  for (const [sourceID, evidence] of [...referencesBySource.entries()].sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const atomID = `fact-${stableHash(
      [
        params.artifact.artifactID,
        params.sourcePath,
        sourceID,
        params.dimension,
        normalizedStatement(statement),
      ].join("|"),
    )}`;
    if (params.collector.byID.has(atomID)) continue;
    params.collector.byID.add(atomID);
    const atom = {
      atomID,
      sourceArtifactID: params.artifact.artifactID,
      sourcePath: params.sourcePath,
      sourceID,
      statement,
      dimension: params.dimension,
      evidence,
    } satisfies VerifiedFactAtom;
    params.collector.atoms.push(atom);
    created.push(atom);
  }
  return created;
}

function arrayRecords(value: unknown) {
  return Array.isArray(value)
    ? value
        .map(record)
        .filter((entry): entry is UnknownRecord => Boolean(entry))
    : [];
}

/**
 * The doubt that a ledger records about a claim. Quotes behind such a claim are
 * no support for it, even when they were found.
 */
function claimDoubt(claim: UnknownRecord) {
  // Also set without the model's own label, when a quote against the claim was
  // found. Ledgers saved up to 1.0.3 have only this status, and a quote against
  // the claim that was not found is their only trace of the model's doubt.
  if (
    claim.verificationStatus === "conflicting" ||
    (!claim.modelStatus && arrayRecords(claim.contradictions).length)
  )
    return "conflicting";
  switch (claim.modelStatus) {
    case "conflicting":
    case "unverified":
      return claim.modelStatus;
    case "partially_verified":
      return "partially verified";
    default:
      return undefined;
  }
}

function collectClaimLedger(
  artifact: ResearchWorkspaceArtifact,
  collector: AtomCollector,
  gaps: EvidenceGap[],
) {
  const payload = record(artifact.payload) ?? {};
  const ledger = record(payload.ledger) ?? payload;
  for (const [index, claim] of arrayRecords(ledger.claims).entries()) {
    const statement = cleanText(claim.text ?? claim.statement);
    const dimension = claim.kind === "empirical_result" ? "outcome" : "claim";
    const doubt = claimDoubt(claim);
    const quotedInDoubt =
      doubt &&
      arrayRecords(claim.support).some(
        (reference) => record(reference.verification)?.status === "verified",
      );
    const supported = quotedInDoubt
      ? []
      : addAtoms({
          collector,
          artifact,
          sourcePath: `claims[${index}].support`,
          statement,
          dimension,
          evidence: claim.support,
        });
    if (statement && !supported.length) {
      gaps.push(
        createGap({
          kind: "missing-verified-evidence",
          statement: quotedInDoubt
            ? `The current claim ledger quotes the paper for “${statement}” but calls the claim ${doubt}.`
            : `The current claim ledger contains “${statement}” without a locally verified evidence locator.`,
          sourceIDs: [...artifact.sourceIDs],
        }),
      );
    }
    addAtoms({
      collector,
      artifact,
      sourcePath: `claims[${index}].contradictions`,
      statement: statement ? `Contrary evidence for: ${statement}` : "",
      dimension,
      evidence: claim.contradictions,
    });
  }
}

interface MatrixObservation {
  columnID: string;
  outcomeIdentity?: string;
  sourceID: string;
  atom?: VerifiedFactAtom;
  rawValue: unknown;
  statement: string;
  dimension: ContradictionGapDimension;
  status: string;
}

const GENERIC_OUTCOME_IDENTITIES = new Set([
  "effect",
  "evaluation",
  "main outcome",
  "measure",
  "metric",
  "outcome",
  "performance",
  "primary outcome",
  "primary result",
  "result",
  "secondary outcome",
  "value",
]);

function concreteOutcomeIdentity(candidate: string) {
  const normalized = normalizedStatement(candidate);
  if (!normalized || GENERIC_OUTCOME_IDENTITIES.has(normalized)) {
    return undefined;
  }
  if (
    /^(?:(?:primary|secondary|main) )?(?:effects?|evaluations?|measures?|metrics?|outcomes?|performances?|results?|values?)$/.test(
      normalized,
    )
  ) {
    return undefined;
  }
  return normalized;
}

function outcomeIdentity(
  columnID: string,
  columnLabel: string,
  hasExplicitLabel: boolean,
) {
  const fromLabel = concreteOutcomeIdentity(columnLabel);
  if (hasExplicitLabel || fromLabel) return fromLabel;
  return concreteOutcomeIdentity(columnID);
}

function collectMatrix(
  artifact: ResearchWorkspaceArtifact,
  collector: AtomCollector,
  gaps: EvidenceGap[],
) {
  const payload = record(artifact.payload) ?? {};
  const matrix = record(payload.matrix) ?? payload;
  const { shares } = evidenceMatrixTextRead(payload);
  let unreadBlanks = 0;
  const columns = new Map(
    arrayRecords(matrix.columns).map((column) => {
      const id = cleanText(column.id, 256);
      const explicitLabel = cleanText(column.label ?? column.title, 512);
      return [
        id,
        {
          label: explicitLabel || id,
          hasExplicitLabel: Boolean(explicitLabel),
        },
      ] as const;
    }),
  );
  const observations: MatrixObservation[] = [];
  for (const [index, cell] of arrayRecords(matrix.cells).entries()) {
    const sourceID = cleanText(cell.paperKey ?? cell.sourceID, 512);
    const columnID = cleanText(cell.columnId ?? cell.columnID, 256);
    if (!collector.includedSourceIDs.has(sourceID) || !columnID) continue;
    const column = columns.get(columnID);
    const columnLabel = column?.label ?? columnID;
    const dimension = dimensionFromText(`${columnID} ${columnLabel}`);
    const statement = cleanText(
      cell.displayValue ??
        (typeof cell.value === "string" || typeof cell.value === "number"
          ? cell.value
          : ""),
    );
    const status = evidenceMatrixCellStatus(
      cleanText(cell.status, 64) || "unknown",
      shares.get(sourceID),
    );
    const created = addAtoms({
      collector,
      artifact,
      sourcePath: `matrix.cells[${index}]`,
      statement: statement ? `${columnLabel}: ${statement}` : "",
      dimension,
      evidence: cell.evidence,
      expectedSourceID: sourceID,
    });
    observations.push({
      columnID,
      ...(dimension === "outcome" || dimension === "metric"
        ? {
            outcomeIdentity: outcomeIdentity(
              columnID,
              columnLabel,
              column?.hasExplicitLabel ?? false,
            ),
          }
        : {}),
      sourceID,
      atom: created[0],
      rawValue: cell.value,
      statement,
      dimension,
      status,
    });
    if (status === "not_reported") {
      gaps.push(
        createGap({
          kind: "missing-reporting",
          statement: `${columnLabel} was not reported for ${
            collector.sourceByID.get(sourceID)?.title ?? sourceID
          } in the current matrix.`,
          sourceIDs: [sourceID],
        }),
      );
    } else if (status === NOT_FOUND_IN_READ_TEXT || status === "not_found") {
      unreadBlanks += 1;
    } else if (statement && !created.length) {
      gaps.push(
        createGap({
          kind: "missing-verified-evidence",
          statement: `${columnLabel} has a value for ${
            collector.sourceByID.get(sourceID)?.title ?? sourceID
          }, but no locally verified evidence locator.`,
          sourceIDs: [sourceID],
        }),
      );
    }
  }
  return { observations, unreadBlanks };
}

/** Whether an atom comes from the contradictions list of a synthesis. */
export function isSynthesisContrast(atom: VerifiedFactAtom) {
  return atom.sourcePath.startsWith("contradictions[");
}

function collectSynthesis(
  artifact: ResearchWorkspaceArtifact,
  collector: AtomCollector,
  relationships: ContradictionRelationship[],
  gaps: EvidenceGap[],
) {
  const payload = record(artifact.payload) ?? {};
  for (const field of ["claims", "agreements", "contradictions"] as const) {
    for (const [index, entry] of arrayRecords(payload[field]).entries()) {
      const statement = cleanText(entry.statement ?? entry.claim);
      // Quotes behind a statement the model itself calls inferred or
      // insufficient are no support for it. A contrast stays a candidate.
      if (
        statement &&
        field !== "contradictions" &&
        entry.quoteVerified === true &&
        entry.support !== "verified"
      ) {
        gaps.push(
          createGap({
            kind: "missing-verified-evidence",
            statement: `The current synthesis quotes the papers for “${statement}” but calls the support ${cleanText(entry.support, 64)}.`,
            sourceIDs: [...artifact.sourceIDs],
          }),
        );
        continue;
      }
      const atoms = addAtoms({
        collector,
        artifact,
        sourcePath: `${field}[${index}]`,
        statement,
        dimension: "claim",
        evidence: entry.evidence,
      });
      if (statement && !atoms.length) {
        gaps.push(
          createGap({
            kind: "missing-verified-evidence",
            statement: `The current synthesis contains “${statement}” without a locally verified evidence locator.`,
            sourceIDs: [...artifact.sourceIDs],
          }),
        );
      }
      if (field !== "contradictions" || atoms.length < 2) continue;
      relationships.push({
        relationshipID: `relationship-${stableHash(
          `${artifact.artifactID}|${field}|${index}|${normalizedStatement(statement)}`,
        )}`,
        topic: statement,
        classification: "uncertain",
        sides: atoms.map((atom) => ({
          position: `Evidence from ${
            collector.sourceByID.get(atom.sourceID)?.title ?? atom.sourceID
          }`,
          atomIDs: [atom.atomID],
          sourceIDs: [atom.sourceID],
        })),
        comparability: { status: "unknown", differences: [] },
        limitations: [
          "The upstream synthesis labels a contrast, but comparable design and opposite outcome direction are not established by the stored verified evidence-linked assertions.",
        ],
        origin: "deterministic",
        reviewState: "unreviewed",
      });
    }
  }
}

function collectGenericEvidence(
  artifact: ResearchWorkspaceArtifact,
  collector: AtomCollector,
) {
  let visited = 0;
  const walk = (value: unknown, path: string, depth: number) => {
    if (depth > 8 || visited > 1_500) return;
    visited += 1;
    if (Array.isArray(value)) {
      value
        .slice(0, 200)
        .forEach((entry, index) => walk(entry, `${path}[${index}]`, depth + 1));
      return;
    }
    const object = record(value);
    if (!object) return;
    const statement = cleanText(
      object.statement ??
        object.finding ??
        object.description ??
        object.summary ??
        object.text,
    );
    if (statement && Array.isArray(object.evidence)) {
      addAtoms({
        collector,
        artifact,
        sourcePath: path,
        statement,
        dimension: dimensionFromText(path),
        evidence: object.evidence,
      });
    }
    for (const key of Object.keys(object).sort()) {
      if (key === "evidence") continue;
      walk(object[key], path ? `${path}.${key}` : key, depth + 1);
    }
  };
  walk(artifact.payload, "payload", 0);
}

export function classifyMetricDirection(
  value: unknown,
  metricContext = "",
): "positive" | "negative" | "neutral" | undefined {
  const context = cleanText(metricContext).toLocaleLowerCase();
  const lowerIsBetter =
    /\b(error|loss|latency|delay|cost|time|mortality|failure|risk|memory)\b/.test(
      context,
    );
  const higherIsBetter =
    /\b(accuracy|precision|recall|f1|auc|throughput|success|quality|score)\b/.test(
      context,
    );
  const applyMetricPolarity = (raw: "positive" | "negative") => {
    if (lowerIsBetter) return raw === "positive" ? "negative" : "positive";
    if (higherIsBetter) return raw;
    return raw;
  };
  if (typeof value === "number" && Number.isFinite(value)) {
    if (!/\b(delta|change|difference|improvement|gain)\b|[Δ∆]/i.test(context)) {
      return undefined;
    }
    return value > 0
      ? applyMetricPolarity("positive")
      : value < 0
        ? applyMetricPolarity("negative")
        : "neutral";
  }
  const text = cleanText(value).toLocaleLowerCase();
  if (!text) return undefined;
  if (
    /\b(no|not|never|neither)\s+(?:statistically\s+)?(?:significant(?:ly)?\s+)?(?:increas\w*|decreas\w*|improv\w*|higher|lower|gain\w*|outperform\w*|benefit\w*|difference|change|effect)\b/.test(
      text,
    ) ||
    /\b(?:did|does|do)\s+not\s+(?:outperform|improve|increase|decrease)\b/.test(
      text,
    )
  )
    return "neutral";
  if (/\b(no (?:effect|difference|change)|neutral|unchanged)\b/.test(text))
    return "neutral";
  if (/\b(improv|positive|gain|outperform|benefit)/.test(text))
    return "positive";
  if (/\b(wors|negative|declin|harm|underperform)/.test(text))
    return "negative";
  if (/\b(increas|higher)\w*/.test(text))
    return applyMetricPolarity("positive");
  if (/\b(decreas|reduc|lower)\w*/.test(text))
    return applyMetricPolarity("negative");
  return undefined;
}

function comparisonForSources(
  leftSourceID: string,
  rightSourceID: string,
  observations: readonly MatrixObservation[],
) {
  const differences: ContradictionRelationship["comparability"]["differences"] =
    [];
  let matched = 0;
  for (const dimension of ["method", "population", "dataset"] as const) {
    const forSource = (sourceID: string) =>
      [
        ...new Map(
          observations
            .filter(
              (entry) =>
                entry.sourceID === sourceID &&
                entry.dimension === dimension &&
                entry.atom,
            )
            .map((entry) => [normalizedStatement(entry.statement), entry]),
        ).values(),
      ].sort((left, right) => left.statement.localeCompare(right.statement));
    const leftValues = forSource(leftSourceID);
    const rightValues = forSource(rightSourceID);
    if (leftValues.length !== 1 || rightValues.length !== 1) continue;
    const left = leftValues[0];
    const right = rightValues[0];
    if (
      normalizedStatement(left.statement) ===
      normalizedStatement(right.statement)
    ) {
      matched += 1;
    } else {
      differences.push({
        dimension,
        explanation: `${left.statement} differs from ${right.statement}.`,
        atomIDs: [left.atom!.atomID, right.atom!.atomID].sort(),
      });
    }
  }
  if (differences.length) {
    return { status: "not-comparable" as const, differences };
  }
  if (matched >= 2) return { status: "comparable" as const, differences };
  if (matched === 1)
    return { status: "partially-comparable" as const, differences };
  return { status: "unknown" as const, differences };
}

function matrixRelationships(
  observations: readonly MatrixObservation[],
): ContradictionRelationship[] {
  const byColumn = new Map<string, MatrixObservation[]>();
  for (const observation of observations) {
    if (
      !observation.atom ||
      (observation.dimension !== "outcome" &&
        observation.dimension !== "metric")
    ) {
      continue;
    }
    const entries = byColumn.get(observation.columnID) ?? [];
    entries.push(observation);
    byColumn.set(observation.columnID, entries);
  }
  const result: ContradictionRelationship[] = [];
  for (const [columnID, entries] of [...byColumn.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const bySource = new Map<string, MatrixObservation[]>();
    for (const entry of entries) {
      const group = bySource.get(entry.sourceID) ?? [];
      group.push(entry);
      bySource.set(entry.sourceID, group);
    }
    const ordered = [...bySource.entries()]
      .map(([sourceID, sourceEntries]) => {
        const directions = new Set(
          sourceEntries
            .map((entry) =>
              classifyMetricDirection(
                entry.rawValue ?? entry.statement,
                `${entry.columnID} ${entry.outcomeIdentity ?? ""}`,
              ),
            )
            .filter((entry): entry is "positive" | "negative" | "neutral" =>
              Boolean(entry),
            ),
        );
        if (directions.size !== 1) return undefined;
        const candidate = [...sourceEntries].sort((left, right) =>
          left.atom!.atomID.localeCompare(right.atom!.atomID),
        )[0];
        return { ...candidate, sourceID };
      })
      .filter((entry): entry is MatrixObservation => Boolean(entry))
      .sort((left, right) => left.sourceID.localeCompare(right.sourceID));
    for (let leftIndex = 0; leftIndex < ordered.length; leftIndex += 1) {
      for (
        let rightIndex = leftIndex + 1;
        rightIndex < ordered.length;
        rightIndex += 1
      ) {
        const left = ordered[leftIndex];
        const right = ordered[rightIndex];
        const leftDirection = classifyMetricDirection(
          left.rawValue ?? left.statement,
          `${left.columnID} ${left.outcomeIdentity ?? ""}`,
        );
        const rightDirection = classifyMetricDirection(
          right.rawValue ?? right.statement,
          `${right.columnID} ${right.outcomeIdentity ?? ""}`,
        );
        if (
          !leftDirection ||
          !rightDirection ||
          leftDirection === rightDirection ||
          leftDirection === "neutral" ||
          rightDirection === "neutral"
        ) {
          continue;
        }
        const comparability = comparisonForSources(
          left.sourceID,
          right.sourceID,
          observations,
        );
        const sharedOutcomeIdentity =
          left.outcomeIdentity && left.outcomeIdentity === right.outcomeIdentity
            ? left.outcomeIdentity
            : undefined;
        const classification: ContradictionClassification =
          !sharedOutcomeIdentity
            ? "uncertain"
            : comparability.status === "comparable"
              ? "direct-contradiction"
              : comparability.status === "not-comparable"
                ? "non-comparable"
                : "uncertain";
        result.push({
          relationshipID: `relationship-${stableHash(
            [columnID, left.sourceID, right.sourceID].join("|"),
          )}`,
          topic: `${columnID}: opposite reported directions`,
          classification,
          sides: [left, right].map((entry) => ({
            position: entry.statement,
            atomIDs: [entry.atom!.atomID],
            sourceIDs: [entry.sourceID],
          })),
          comparability,
          limitations: !sharedOutcomeIdentity
            ? [
                "Opposite direction words were found, but the stored matrix does not identify one concrete shared outcome or metric.",
              ]
            : classification === "direct-contradiction"
              ? [
                  "This rule-detected candidate is limited to verified evidence-linked matrix assertions about the same stored outcome or metric, with opposite direction and at least two matching design dimensions.",
                ]
              : [
                  "Opposite direction alone is not enough to establish a contradiction candidate.",
                ],
          origin: "deterministic",
          reviewState: "unreviewed",
        });
      }
    }
  }
  return result;
}

function createGap(params: {
  kind: EvidenceGap["kind"];
  statement: string;
  atomIDs?: string[];
  sourceIDs: string[];
}): EvidenceGap {
  const statement = cleanText(params.statement);
  const sourceIDs = [...new Set(params.sourceIDs)].sort();
  const atomIDs = [...new Set(params.atomIDs ?? [])].sort();
  return {
    gapID: `gap-${stableHash(
      [
        params.kind,
        normalizedStatement(statement),
        ...sourceIDs,
        ...atomIDs,
      ].join("|"),
    )}`,
    kind: params.kind,
    statement,
    atomIDs,
    sourceIDs,
    basis: "deterministic",
    scopeLabel: "current-project-snapshot",
    nextSearchQuestion:
      params.kind === "single-source"
        ? `Which independent included source could confirm or challenge: ${statement}`
        : params.kind === "unresolved-comparability"
          ? `Which population, method, and dataset details are needed to compare: ${statement}`
          : `Can verified local evidence fill this current-project gap: ${statement}`,
  };
}

const MAX_DASHBOARD_GAPS = 200;

/** Evidence gaps first; the per-source "not assessed" notes go last. */
const GAP_KIND_PRIORITY: Record<EvidenceGap["kind"], number> = {
  "missing-verified-evidence": 0,
  "unresolved-comparability": 1,
  "single-source": 2,
  "missing-reporting": 3,
};

function uniqueByID<T extends { gapID: string }>(values: T[]) {
  return [...new Map(values.map((value) => [value.gapID, value])).values()];
}

export function buildContradictionGapDashboard(params: {
  details: ResearchWorkspaceProjectDetails;
  generatedAt: string;
}): ContradictionGapDashboard {
  const includedSourceIDs = params.details.members
    .filter((member) => !isResearchWorkspaceMemberExcluded(member))
    .map((member) => member.sourceID)
    .sort();
  const includedSet = new Set(includedSourceIDs);
  const sourceByID = new Map(
    params.details.sources.map((source) => [source.sourceID, source]),
  );
  const eligible = params.details.artifacts
    .filter((artifact) => ELIGIBLE_ARTIFACT_TYPES.has(artifact.type))
    .sort((left, right) => left.artifactID.localeCompare(right.artifactID));
  const admission = eligible.map((artifact) => ({
    artifact,
    reason: artifactAdmissionReason(artifact, sourceByID, includedSet),
  }));
  const admitted = admission
    .filter(
      (
        entry,
      ): entry is { artifact: ResearchWorkspaceArtifact; reason: undefined } =>
        entry.reason === undefined,
    )
    .map((entry) => entry.artifact)
    .sort((left, right) => left.artifactID.localeCompare(right.artifactID));

  const collector: AtomCollector = {
    atoms: [],
    byID: new Set(),
    sourceByID,
    includedSourceIDs: includedSet,
  };
  const relationships: ContradictionRelationship[] = [];
  const gaps: EvidenceGap[] = [];
  const observations: MatrixObservation[] = [];
  let unreadBlanks = 0;
  for (const artifact of admitted) {
    if (artifact.type === "claim-ledger") {
      collectClaimLedger(artifact, collector, gaps);
    } else if (artifact.type === "evidence-matrix") {
      const collected = collectMatrix(artifact, collector, gaps);
      observations.push(...collected.observations);
      unreadBlanks += collected.unreadBlanks;
    } else if (artifact.type === "synthesis") {
      collectSynthesis(artifact, collector, relationships, gaps);
    } else {
      collectGenericEvidence(artifact, collector);
    }
  }
  collector.atoms.sort((left, right) =>
    left.atomID.localeCompare(right.atomID),
  );
  for (const sourceID of includedSourceIDs) {
    for (const dimension of [
      "population",
      "method",
      "dataset",
      "replication",
    ] as const) {
      if (
        observations.some(
          (entry) =>
            entry.sourceID === sourceID && entry.dimension === dimension,
        )
      ) {
        continue;
      }
      const label =
        dimension === "method" ? "method or experiment design" : dimension;
      gaps.push(
        createGap({
          kind: "missing-reporting",
          statement: `${label} was not assessed for ${
            sourceByID.get(sourceID)?.title ?? sourceID
          } in the current admitted artifacts.`,
          sourceIDs: [sourceID],
        }),
      );
    }
  }
  relationships.push(...matrixRelationships(observations));
  const relationshipByID = new Map<string, ContradictionRelationship>();
  for (const relationship of relationships) {
    if (!relationshipByID.has(relationship.relationshipID)) {
      relationshipByID.set(relationship.relationshipID, relationship);
    }
  }
  const orderedRelationships = [...relationshipByID.values()].sort(
    (left, right) => left.relationshipID.localeCompare(right.relationshipID),
  );

  const admittedByID = new Map(
    admitted.map((artifact) => [artifact.artifactID, artifact]),
  );
  const statementGroups = new Map<string, VerifiedFactAtom[]>();
  for (const atom of collector.atoms) {
    const origin = admittedByID.get(atom.sourceArtifactID)?.type;
    if (
      origin !== "claim-ledger" &&
      origin !== "synthesis" &&
      !(
        origin === "evidence-matrix" &&
        (atom.dimension === "outcome" || atom.dimension === "metric")
      )
    ) {
      continue;
    }
    const key = `${atom.dimension}|${normalizedStatement(atom.statement)}`;
    const group = statementGroups.get(key) ?? [];
    group.push(atom);
    statementGroups.set(key, group);
  }
  const supportGroups = [...statementGroups.entries()]
    .map(([key, group]) => {
      // The quotes behind a contrast come from its opposite sides.
      const atoms = group.filter((atom) => !isSynthesisContrast(atom));
      return {
        key,
        atoms,
        sourceIDs: [...new Set(atoms.map((atom) => atom.sourceID))].sort(),
      };
    })
    .filter((entry) => entry.sourceIDs.length >= 2)
    .map((entry) => ({
      groupID: `support-${stableHash(entry.key)}`,
      statement: entry.atoms[0].statement,
      atomIDs: entry.atoms.map((atom) => atom.atomID).sort(),
      sourceIDs: entry.sourceIDs,
    }))
    .sort((left, right) => left.groupID.localeCompare(right.groupID));

  for (const entry of statementGroups.values()) {
    const sourceIDs = [...new Set(entry.map((atom) => atom.sourceID))].sort();
    if (sourceIDs.length !== 1) continue;
    gaps.push(
      createGap({
        kind: "single-source",
        statement: entry[0].statement,
        atomIDs: entry.map((atom) => atom.atomID),
        sourceIDs,
      }),
    );
  }
  for (const relationship of orderedRelationships) {
    if (relationship.classification !== "uncertain") continue;
    gaps.push(
      createGap({
        kind: "unresolved-comparability",
        statement: relationship.topic,
        atomIDs: relationship.sides.flatMap((side) => side.atomIDs),
        sourceIDs: relationship.sides.flatMap((side) => side.sourceIDs),
      }),
    );
  }
  const uniqueGaps = uniqueByID(gaps);
  const orderedGaps = [...uniqueGaps]
    .sort(
      (left, right) =>
        GAP_KIND_PRIORITY[left.kind] - GAP_KIND_PRIORITY[right.kind] ||
        left.gapID.localeCompare(right.gapID),
    )
    .slice(0, MAX_DASHBOARD_GAPS)
    .sort((left, right) => left.gapID.localeCompare(right.gapID));
  const omittedGaps = uniqueGaps.length - orderedGaps.length;
  const inputArtifacts = admitted.map((artifact) => ({
    artifactID: artifact.artifactID,
    artifactType: artifact.type,
    version: artifact.version,
    updatedAt: artifact.updatedAt,
    payloadFingerprint: researchWorkspaceArtifactPayloadFingerprint(
      artifact.payload,
    ),
    sourceIDs: [...artifact.sourceIDs].sort(),
  }));
  const excludedSources = params.details.members
    .filter((member) => isResearchWorkspaceMemberExcluded(member))
    .map((member) => ({
      sourceID: member.sourceID,
      reason: `review-status-${member.reviewStatus}`,
    }))
    .sort((left, right) => left.sourceID.localeCompare(right.sourceID));
  const directContradictions = orderedRelationships.filter(
    (entry) => entry.classification === "direct-contradiction",
  ).length;
  const nonComparable = orderedRelationships.filter(
    (entry) => entry.classification === "non-comparable",
  ).length;
  const uncertain = orderedRelationships.filter(
    (entry) => entry.classification === "uncertain",
  ).length;
  return {
    schemaVersion: 1,
    kind: "research-workspace-contradiction-gap-dashboard",
    version: CONTRADICTION_GAP_DASHBOARD_VERSION,
    revision: 0,
    projectID: params.details.project.projectID,
    generatedAt: params.generatedAt,
    scope: {
      membersRevision: params.details.membersRevision,
      includedSourceIDs,
      excludedSources,
    },
    inputArtifacts,
    atoms: collector.atoms,
    supportGroups,
    relationships: orderedRelationships,
    gaps: orderedGaps,
    nextSearchQuestions: [
      ...new Set(
        orderedGaps
          .map((gap) => gap.nextSearchQuestion)
          .filter((question): question is string => Boolean(question)),
      ),
    ].slice(0, 20),
    reviewEvents: [],
    coverage: {
      includedSources: includedSourceIDs.length,
      eligibleArtifacts: eligible.length,
      admittedArtifacts: admitted.length,
      excludedArtifacts: admission.filter((entry) => entry.reason).length,
      verifiedFactAtoms: collector.atoms.length,
      multiSourceSupport: supportGroups.length,
      directContradictions,
      nonComparable,
      uncertain,
      gaps: orderedGaps.length,
    },
    limitations: [
      "This dashboard describes only the currently included project sources and current, complete artifacts; it does not establish absence in the wider literature.",
      "Only evidence references produced by the current local verifier with an exact project source identity and a supported locator method are admitted as evidence-linked assertions.",
      "Local evidence verification confirms that the stored locator and quoted content are present; it does not prove entailment, truth, or study quality.",
      "An opposite result becomes a rule-detected contradiction candidate only when different sources address the same concrete stored outcome or metric and at least two stored design dimensions match exactly.",
      ...(unreadBlanks
        ? [
            `${unreadBlanks} blank matrix cell${unreadBlanks === 1 ? " is" : "s are"} not counted as missing reporting, because the paper was read only in part or the matrix does not record how much was read.`,
          ]
        : []),
      ...(omittedGaps
        ? [
            `${omittedGaps} lower-priority gap${omittedGaps === 1 ? " was" : "s were"} omitted to keep the dashboard within ${MAX_DASHBOARD_GAPS} gaps; "not assessed" reporting notes are omitted first.`,
          ]
        : []),
      ...admission
        .filter((entry) => entry.reason)
        .slice(0, 20)
        .map(
          (entry) =>
            `${entry.artifact.title} was excluded: ${entry.reason!.replace(/-/g, " ")}.`,
        ),
    ],
  };
}

function reviewMatches(
  event: ContradictionGapReviewEvent,
  input: ReviewContradictionGapInput,
) {
  return (
    event.relationshipID === input.relationshipID &&
    event.action === input.action &&
    (event.toClassification ?? "") === (input.toClassification ?? "") &&
    cleanText(event.reason) === cleanText(input.reason)
  );
}

export function applyContradictionGapReview(params: {
  dashboard: ContradictionGapDashboard;
  input: ReviewContradictionGapInput;
  eventID: string;
  reviewedAt: string;
}) {
  const replay = params.dashboard.reviewEvents.find(
    (event) => event.submissionID === params.input.submissionID,
  );
  if (replay) {
    if (!reviewMatches(replay, params.input)) {
      throw new Error(
        "Dashboard review idempotency conflict: the submission ID has different input.",
      );
    }
    return params.dashboard;
  }
  if (params.dashboard.revision !== params.input.expectedDashboardRevision) {
    throw new Error(
      `Dashboard revision conflict: expected ${params.input.expectedDashboardRevision}, found ${params.dashboard.revision}.`,
    );
  }
  const relationship = params.dashboard.relationships.find(
    (entry) => entry.relationshipID === params.input.relationshipID,
  );
  if (!relationship) throw new Error("Unknown dashboard relationship.");
  const reason = cleanText(
    params.input.reason,
    MAX_CONTRADICTION_REVIEW_REASON_CHARACTERS,
  );
  if (
    params.input.action === "reclassify" &&
    (!params.input.toClassification || !reason)
  ) {
    throw new Error("Reclassification requires a classification and reason.");
  }
  if (params.input.action === "dismiss" && !reason) {
    throw new Error("Dismissing a relationship requires a reason.");
  }
  const event: ContradictionGapReviewEvent = {
    eventID: params.eventID,
    submissionID: params.input.submissionID,
    relationshipID: params.input.relationshipID,
    relationshipFingerprint: contradictionRelationshipFingerprint(
      relationship,
      params.dashboard.atoms,
    ),
    action: params.input.action,
    fromClassification:
      relationship.userClassification ?? relationship.classification,
    ...(params.input.toClassification
      ? { toClassification: params.input.toClassification }
      : {}),
    ...(reason ? { reason } : {}),
    actor: "local-user",
    reviewedAt: params.reviewedAt,
  };
  return {
    ...params.dashboard,
    revision: params.dashboard.revision + 1,
    relationships: params.dashboard.relationships.map((entry) =>
      entry.relationshipID !== relationship.relationshipID
        ? entry
        : withReviewEvent(entry, event),
    ),
    reviewEvents: [...params.dashboard.reviewEvents, event],
  };
}

const COMPARABILITY_DIMENSIONS = new Set<ContradictionGapDimension>([
  "method",
  "population",
  "dataset",
  "replication",
]);

/** An atom's statement and evidence, without run-time timestamps. */
function atomContent(atom: VerifiedFactAtom) {
  return {
    atomID: atom.atomID,
    sourceID: atom.sourceID,
    dimension: atom.dimension,
    statement: atom.statement,
    evidence: atom.evidence.map((reference) => ({
      sourceID: reference.sourceID,
      attachmentKey: reference.attachmentKey,
      pageIndex: reference.pageIndex ?? null,
      pageLabel: reference.pageLabel ?? null,
      elementID: reference.elementID ?? null,
      exactQuote: reference.exactQuote ?? null,
      status: reference.verification?.status ?? null,
    })),
  };
}

/**
 * The reviewed content of a relationship. Relationship IDs hash only the
 * column and source IDs, so the fingerprint also covers the compared atoms'
 * statements and evidence, and the design atoms of both sources that decide
 * comparability (method, population, dataset, replication).
 */
export function contradictionRelationshipFingerprint(
  relationship: ContradictionRelationship,
  atoms: readonly VerifiedFactAtom[],
) {
  const referenced = new Set([
    ...relationship.sides.flatMap((side) => side.atomIDs),
    ...relationship.comparability.differences.flatMap(
      (difference) => difference.atomIDs,
    ),
  ]);
  const sourceIDs = new Set(
    relationship.sides.flatMap((side) => side.sourceIDs),
  );
  const content = atoms
    .filter(
      (atom) =>
        referenced.has(atom.atomID) ||
        (sourceIDs.has(atom.sourceID) &&
          COMPARABILITY_DIMENSIONS.has(atom.dimension)),
    )
    .map(atomContent)
    .sort((left, right) => left.atomID.localeCompare(right.atomID));
  return `relationship-content-${stableHash(
    JSON.stringify({
      topic: relationship.topic,
      classification: relationship.classification,
      sides: relationship.sides.map((side) => ({
        position: side.position,
        atomIDs: [...side.atomIDs].sort(),
        sourceIDs: [...side.sourceIDs].sort(),
      })),
      comparability: relationship.comparability,
      atoms: content,
    }),
  )}`;
}

function withReviewEvent(
  relationship: ContradictionRelationship,
  event: ContradictionGapReviewEvent,
): ContradictionRelationship {
  return {
    ...relationship,
    reviewState:
      event.action === "confirm"
        ? "confirmed"
        : event.action === "dismiss"
          ? "dismissed"
          : "reclassified",
    ...(event.action === "reclassify" && event.toClassification
      ? { userClassification: event.toClassification }
      : {}),
  };
}

/**
 * Re-applies the reviews of the dashboard that a refresh replaces. A review
 * still applies when the same relationship is rebuilt with the same
 * rule-detected classification and the same compared content
 * (contradictionRelationshipFingerprint). A review of a relationship that
 * disappeared or changed is dropped and counted in the limitations.
 */
export function carryForwardContradictionGapReviews(
  dashboard: ContradictionGapDashboard,
  previous: ContradictionGapDashboard | undefined,
): ContradictionGapDashboard {
  if (
    !previous?.reviewEvents?.length ||
    previous.kind !== dashboard.kind ||
    previous.projectID !== dashboard.projectID
  ) {
    return dashboard;
  }
  const eventsByRelationship = new Map<string, ContradictionGapReviewEvent[]>();
  for (const event of previous.reviewEvents) {
    const events = eventsByRelationship.get(event.relationshipID) ?? [];
    events.push(event);
    eventsByRelationship.set(event.relationshipID, events);
  }
  const carriedEventIDs = new Set<string>();
  const relationships = dashboard.relationships.map((relationship) => {
    const events = eventsByRelationship.get(relationship.relationshipID);
    if (!events?.length) return relationship;
    // A review applies only to the evidence it judged. Changed positions or
    // atoms, or a review without a recorded fingerprint, start unreviewed.
    const fingerprint = contradictionRelationshipFingerprint(
      relationship,
      dashboard.atoms,
    );
    if (
      events[0].fromClassification !== relationship.classification ||
      events.some((event) => event.relationshipFingerprint !== fingerprint)
    ) {
      return relationship;
    }
    for (const event of events) carriedEventIDs.add(event.eventID);
    return events.reduce(withReviewEvent, relationship);
  });
  const reviewEvents = previous.reviewEvents.filter((event) =>
    carriedEventIDs.has(event.eventID),
  );
  const dropped = previous.reviewEvents.length - reviewEvents.length;
  return {
    ...dashboard,
    relationships,
    reviewEvents,
    limitations: dropped
      ? [
          ...dashboard.limitations,
          `${dropped} earlier review${dropped === 1 ? "" : "s"} no longer apply because the relationship changed or is no longer detected.`,
        ]
      : dashboard.limitations,
  };
}
