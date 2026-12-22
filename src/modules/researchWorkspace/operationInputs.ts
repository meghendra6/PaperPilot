import { matchesRequestContentFingerprint } from "../context/requestContext";
import { researchWorkspaceArtifactPayloadFingerprint } from "./artifactFingerprint";
import { isResearchWorkspaceMemberExcluded } from "./memberState";
import type { ResearchWorkspacePaper } from "./paperSource";
import type {
  ResearchProject,
  ResearchWorkspaceArtifact,
  ResearchWorkspaceArtifactLineage,
  ResearchWorkspaceProjectMember,
  ResearchWorkspaceSourceRecord,
} from "./persistence/contracts";

export interface ProjectSemanticDetails {
  project: ResearchProject;
  members: ResearchWorkspaceProjectMember[];
  sources: ResearchWorkspaceSourceRecord[];
  artifacts: ResearchWorkspaceArtifact[];
}

export interface ProjectOperationAdmission {
  scopeFingerprint: string;
  operationInputFingerprint: string;
  artifactInputs: NonNullable<
    ResearchWorkspaceArtifactLineage["artifactInputs"]
  >;
}

export function projectScopeFingerprint(
  details: Pick<ProjectSemanticDetails, "project" | "members">,
  sourceIDs: readonly string[],
) {
  return researchWorkspaceArtifactPayloadFingerprint({
    question: details.project.researchQuestion ?? "",
    scope: details.project.scope ?? null,
    assumptions: details.project.templateAssumptions ?? [],
    comparisonQuestions:
      details.project.comparisonQuestions?.map(({ id, question }) => ({
        id,
        question,
      })) ?? [],
    sources: [...new Set(sourceIDs)].sort().map((sourceID) => {
      const member = details.members.find(
        (entry) => entry.sourceID === sourceID,
      );
      return {
        sourceID,
        present: Boolean(member),
        excluded: member ? isResearchWorkspaceMemberExcluded(member) : true,
      };
    }),
  });
}

/** Only project-wide reports must cover every currently included member. */
export function matchesProjectReportScope(
  members: readonly ResearchWorkspaceProjectMember[],
  artifact: Pick<ResearchWorkspaceArtifact, "type" | "sourceIDs">,
) {
  if (
    artifact.type !== "contradiction-gap-dashboard" &&
    artifact.type !== "citation-health"
  )
    return true;
  const included = members.filter(
    (member) => !isResearchWorkspaceMemberExcluded(member),
  );
  const reported = new Set(artifact.sourceIDs);
  return (
    included.length === reported.size &&
    included.every((member) => reported.has(member.sourceID))
  );
}

export function projectArtifactMatchesInput(
  artifact: ResearchWorkspaceArtifact,
  input: ProjectOperationAdmission["artifactInputs"][number],
  payloadFingerprint = (candidate: ResearchWorkspaceArtifact) =>
    researchWorkspaceArtifactPayloadFingerprint(candidate.payload),
) {
  const sourceFingerprints = artifact.lineage.inputs.map(
    ({ sourceID, contentFingerprint }) => ({ sourceID, contentFingerprint }),
  );
  return (
    artifact.status === "complete" &&
    artifact.type === input.artifactType &&
    artifact.version === input.version &&
    payloadFingerprint(artifact) === input.payloadFingerprint &&
    (!input.sourceIDs ||
      JSON.stringify([...input.sourceIDs].sort()) ===
        JSON.stringify([...artifact.sourceIDs].sort())) &&
    (!input.sourceFingerprints ||
      researchWorkspaceArtifactPayloadFingerprint(
        [...input.sourceFingerprints].sort((a, b) =>
          a.sourceID.localeCompare(b.sourceID),
        ),
      ) ===
        researchWorkspaceArtifactPayloadFingerprint(
          sourceFingerprints.sort((a, b) =>
            a.sourceID.localeCompare(b.sourceID),
          ),
        ))
  );
}

export function admittedProjectArtifacts(
  details: ProjectSemanticDetails,
  papers: readonly {
    sourceID: string;
    contentFingerprint: { value: string };
  }[],
  replacingOperation?: string,
) {
  const fingerprints = new Map(
    papers.map((paper) => [paper.sourceID, paper.contentFingerprint.value]),
  );
  const byID = new Map(
    details.artifacts.map((artifact) => [artifact.artifactID, artifact]),
  );
  const usesCurrentPDF = (
    input: ResearchWorkspaceArtifactLineage["inputs"][number],
  ) => {
    const fingerprint = fingerprints.get(input.sourceID);
    return (
      fingerprint !== undefined &&
      matchesRequestContentFingerprint(fingerprint, input.contentFingerprint)
    );
  };
  // Every result links to the earlier ones, so the number of ancestor paths
  // doubles with each run. Each artifact is therefore checked and hashed once.
  const payloadFingerprints = new Map<ResearchWorkspaceArtifact, string>();
  const payloadFingerprint = (artifact: ResearchWorkspaceArtifact) => {
    let fingerprint = payloadFingerprints.get(artifact);
    if (fingerprint === undefined) {
      fingerprint = researchWorkspaceArtifactPayloadFingerprint(
        artifact.payload,
      );
      payloadFingerprints.set(artifact, fingerprint);
    }
    return fingerprint;
  };
  const results = new Map<ResearchWorkspaceArtifact, boolean>();
  const inProgress = new Set<string>();
  const current = (artifact: ResearchWorkspaceArtifact): boolean => {
    const known = results.get(artifact);
    if (known !== undefined) return known;
    // Reaching an artifact that is still being checked means a cycle. Every
    // artifact between the two visits leads into it, so all of them fail.
    if (inProgress.has(artifact.artifactID)) return false;
    inProgress.add(artifact.artifactID);
    const result =
      artifact.status === "complete" &&
      artifact.sourceIDs.length > 0 &&
      // Check ancestors too. Replacing a result invalidates its descendants,
      // but a run over a different set of papers keeps its own history.
      !(
        artifact.lineage.operation === replacingOperation &&
        artifact.sourceIDs.length === fingerprints.size
      ) &&
      matchesProjectReportScope(details.members, artifact) &&
      (!artifact.lineage.scopeFingerprint ||
        artifact.lineage.scopeFingerprint ===
          projectScopeFingerprint(details, artifact.sourceIDs)) &&
      artifact.sourceIDs.every(
        (sourceID) =>
          fingerprints.has(sourceID) &&
          artifact.lineage.inputs.some((input) => input.sourceID === sourceID),
      ) &&
      artifact.lineage.inputs.every(usesCurrentPDF) &&
      (artifact.lineage.artifactInputs ?? []).every((input) => {
        const upstream = byID.get(input.artifactID);
        return (
          upstream !== undefined &&
          current(upstream) &&
          projectArtifactMatchesInput(upstream, input, payloadFingerprint)
        );
      });
    inProgress.delete(artifact.artifactID);
    results.set(artifact, result);
    return result;
  };
  return details.artifacts.filter((artifact) => current(artifact));
}

/**
 * The newest artifact of a type that is not superseded. Versions count per
 * source scope, so a new A+B+C report can be v1 while an older A+B report
 * is v2. Creation time orders across scopes and the version breaks ties.
 */
export function latestCurrentArtifact<
  T extends {
    type: string;
    status: string;
    version: number;
    createdAt?: string;
    staleReasons?: readonly string[];
    sourceIDs?: readonly string[];
  },
>(artifacts: readonly T[], type: T["type"]): T | undefined {
  const ordered = artifacts
    .filter(
      (artifact) => artifact.type === type && artifact.status !== "superseded",
    )
    .sort(
      (left, right) =>
        (right.createdAt ?? "").localeCompare(left.createdAt ?? "") ||
        right.version - left.version,
    );
  const latest = ordered[0];
  // A rejected refresh is diagnostic history. Keep the last usable report
  // for the same papers visible, but still show ordinary stale warnings.
  if (
    latest?.status === "stale" &&
    latest.staleReasons?.includes("derived-inputs-changed-during-save") &&
    latest.sourceIDs
  ) {
    const sources = new Set(latest.sourceIDs);
    return (
      ordered.find(
        (candidate) =>
          candidate.status === "complete" &&
          candidate.sourceIDs?.length === sources.size &&
          candidate.sourceIDs.every((id) => sources.has(id)),
      ) ?? latest
    );
  }
  return latest;
}

export function createProjectOperationAdmission(
  details: ProjectSemanticDetails,
  papers: readonly ResearchWorkspacePaper[],
  operationInput: unknown,
  artifacts = admittedProjectArtifacts(details, papers),
): ProjectOperationAdmission {
  const scopeFingerprint = projectScopeFingerprint(
    details,
    papers.map((paper) => paper.sourceID),
  );
  const artifactInputs = artifacts.map((artifact) => ({
    artifactID: artifact.artifactID,
    artifactType: artifact.type,
    version: artifact.version,
    updatedAt: artifact.updatedAt,
    payloadFingerprint: researchWorkspaceArtifactPayloadFingerprint(
      artifact.payload,
    ),
    sourceIDs: [...artifact.sourceIDs],
    sourceFingerprints: artifact.lineage.inputs.map(
      ({ sourceID, contentFingerprint }) => ({ sourceID, contentFingerprint }),
    ),
  }));
  return {
    scopeFingerprint,
    artifactInputs,
    operationInputFingerprint: researchWorkspaceArtifactPayloadFingerprint({
      operationInput,
      scopeFingerprint,
      sources: papers.map((paper) => paper.sourceID).sort(),
      artifactInputs: [...artifactInputs].sort((a, b) =>
        a.artifactID.localeCompare(b.artifactID),
      ),
    }),
  };
}

/** Only admitted semantic settings belong in model input, never reading UI state. */
export function projectModelContext(
  details: Pick<ProjectSemanticDetails, "project" | "members">,
  sourceIDs: readonly string[],
) {
  const {
    projectID,
    researchQuestion,
    scope,
    comparisonQuestions,
    templateAssumptions,
  } = details.project;
  return {
    project: {
      projectID,
      researchQuestion,
      scope,
      templateAssumptions,
      comparisonQuestions: comparisonQuestions?.map(({ id, question }) => ({
        id,
        question,
      })),
    },
    sourceIDs: [...sourceIDs].sort(),
  };
}
