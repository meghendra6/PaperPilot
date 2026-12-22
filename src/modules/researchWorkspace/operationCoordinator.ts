import { EVIDENCE_VERIFIER_VERSION } from "./evidenceVerification";
import { isResearchWorkspaceMemberExcluded } from "./memberState";
import {
  createProjectOperationAdmission,
  matchesProjectReportScope,
  projectArtifactMatchesInput,
  projectScopeFingerprint,
  type ProjectOperationAdmission,
} from "./operationInputs";
import type { ExecutionSettings } from "../ai/executionSettings";
import { matchesRequestContentFingerprint } from "../context/requestContext";
import { researchWorkspaceArtifactPayloadFingerprint } from "./artifactFingerprint";
import { stableHash } from "./identity";
import type { ResearchWorkspacePaper } from "./paperSource";
import type {
  ResearchWorkspaceArtifactFile,
  ResearchWorkspaceArtifactLineage,
  ResearchWorkspaceArtifactStatus,
  ResearchWorkspaceArtifactType,
  ResearchWorkspaceEngineMode,
  ResearchWorkspaceRunFile,
  ResearchWorkspaceSourceRecord,
} from "./persistence/contracts";
import type { ResearchWorkspaceProjectRepository } from "./persistence/projectRepository";
import {
  quickProjectID,
  ResearchWorkspaceProjectController,
} from "./projectController";
import {
  buildRunOutcome,
  formatIncrementalProgress,
  summarizeRunOutcome,
} from "./runOutcome";
import {
  claimResearchWorkspaceOwner,
  isResearchWorkspaceOwnerClaimCurrent,
  releaseResearchWorkspaceOwner,
  runResearchWorkspaceProjectTask,
} from "./projectRunAdmission";

/**
 * The add-on sandbox has no DOMException, so cancellation uses a plain error
 * that callers identify by its `AbortError` name, as ai/workspaceRun.ts does.
 */
export function createCancelledError(): Error {
  return Object.assign(new Error("Cancelled"), { name: "AbortError" });
}

export interface ResearchWorkspaceOperationResult<T> {
  projectID: string;
  result: T;
  artifact: ResearchWorkspaceArtifactFile<T>;
  run: ResearchWorkspaceRunFile;
}

export interface RunResearchWorkspaceProjectOperation<T> {
  admission?: ProjectOperationAdmission;
  projectID?: string;
  papers: readonly ResearchWorkspacePaper[];
  operation: string;
  operationVersion: string;
  promptVersion?: string;
  parserVersion?: string;
  schemaVersion?: string;
  artifactType: ResearchWorkspaceArtifactType;
  artifactTitle: string;
  providerMode: ResearchWorkspaceEngineMode | "local";
  executionSettings?: ExecutionSettings;
  signal?: AbortSignal;
  onStatus?: (status: string) => void;
  execute: () => Promise<T>;
  status?: ResearchWorkspaceArtifactStatus;
  sourcesPrepared?: boolean;
  contextProjectionFingerprints?: ReadonlyMap<string, string>;
}

export interface RunResearchWorkspaceDerivedOperation<T> {
  projectID: string;
  sources: readonly ResearchWorkspaceSourceRecord[];
  artifactInputs: NonNullable<
    ResearchWorkspaceArtifactLineage["artifactInputs"]
  >;
  membersRevision: number;
  operation: string;
  operationVersion: string;
  promptVersion: string;
  parserVersion: string;
  schemaVersion: string;
  artifactType: ResearchWorkspaceArtifactType;
  artifactTitle: string;
  providerMode?: ResearchWorkspaceEngineMode | "local" | "unknown";
  signal?: AbortSignal;
  onStatus?: (status: string) => void;
  execute: () => T | Promise<T>;
}

export interface ResearchWorkspaceIncrementalUnit {
  unitID: string;
  sourceID: string;
}

export interface RunResearchWorkspaceIncrementalOperation<
  TPayload,
  TUnit extends ResearchWorkspaceIncrementalUnit,
  TUnitResult,
> {
  admission?: ProjectOperationAdmission;
  projectID: string;
  papers: readonly ResearchWorkspacePaper[];
  operation: string;
  operationVersion: string;
  promptVersion?: string;
  parserVersion?: string;
  schemaVersion?: string;
  artifactType: ResearchWorkspaceArtifactType;
  artifactTitle: string;
  providerMode: ResearchWorkspaceEngineMode | "local";
  executionSettings?: ExecutionSettings;
  initialPayload: TPayload;
  units: readonly TUnit[];
  executeUnit: (unit: TUnit) => Promise<TUnitResult>;
  mergeUnit: (payload: TPayload, unit: TUnit, result: TUnitResult) => TPayload;
  reusableUnit: (payload: TPayload, unit: TUnit) => TUnitResult | undefined;
  validateReusableUnit?: (unit: TUnit, result: TUnitResult) => boolean;
  contextProjectionFingerprints?: ReadonlyMap<string, string>;
  /** This run's projection, fingerprinted for an earlier result's lineage. */
  projectionFingerprintFor?: (
    input: ResearchWorkspaceArtifactLineage["inputs"][number],
  ) => string | undefined;
  signal?: AbortSignal;
  onStatus?: (status: string) => void;
  sourcesPrepared?: boolean;
}

class ResearchWorkspaceInputChangedError extends Error {}

function fingerprint(value: string) {
  return `fnv1a32:${value.length}:${stableHash(value)}`;
}

function clone<T>(value: T): T {
  return typeof globalThis.structuredClone === "function"
    ? globalThis.structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

function safeError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message
      // A quoted path can contain spaces.
      .replace(
        /(["'`])(?:file:\/\/)?(?:\/[^"'`\r\n/]+\/|[A-Za-z]:\\)[^"'`\r\n]*\1/g,
        "$1[local-path]$1",
      )
      // Commands such as /login and words such as and/or are not paths.
      .replace(
        /[A-Za-z]:\\[^\s"'<>]+|(?:file:\/\/|(?<!https?:|[\w/]))\/[^\s"'<>/]+\/[^\s"'<>]*(?<![,;:.)])/g,
        "[local-path]",
      )
      // The rest of an unquoted path whose folder names contain spaces. It has
      // a second slash or a file extension, unlike words such as and/or.
      .replace(
        /\[local-path\](?=(?: [^\s"'<>/]+){1,3}\/[^\s"'<>]*(?:\/|\.\w|(?: [^\s"'<>/]+){1,3}\/))(?:(?: [^\s"'<>/]+){1,3}\/[^\s"'<>]*(?<![,;:.)]))+/g,
        "[local-path]",
      )
      .slice(0, 800)
  );
}

export class ResearchWorkspaceOperationCoordinator {
  private readonly projects: ResearchWorkspaceProjectController;
  private readonly validateSource?: (
    paper: ResearchWorkspacePaper,
  ) => Promise<void>;

  constructor(
    private readonly repository: ResearchWorkspaceProjectRepository,
    options: {
      now?: () => Date;
      validateSource?: (paper: ResearchWorkspacePaper) => Promise<void>;
    } = {},
  ) {
    this.projects = new ResearchWorkspaceProjectController(repository, options);
    this.validateSource = options.validateSource;
  }

  private async assertPaperInputsCurrent(
    projectID: string,
    papers: readonly ResearchWorkspacePaper[],
    admission?: ProjectOperationAdmission,
  ) {
    const bundle = await this.repository.getProject(projectID);
    if (
      admission &&
      projectScopeFingerprint(
        bundle,
        papers.map((paper) => paper.sourceID),
      ) !== admission.scopeFingerprint
    )
      throw new ResearchWorkspaceInputChangedError(
        "The project question, criteria, or analysis scope changed during analysis.",
      );
    for (const input of admission?.artifactInputs ?? []) {
      const current = await this.repository.getArtifact(
        projectID,
        input.artifactID,
      );
      if (
        !bundle.project.artifactIDs.includes(input.artifactID) ||
        !current ||
        !matchesProjectReportScope(bundle.members, current.artifact) ||
        !projectArtifactMatchesInput(current.artifact, input)
      )
        throw new ResearchWorkspaceInputChangedError(
          "An upstream artifact changed during analysis.",
        );
    }
    for (const paper of papers) {
      try {
        await this.validateSource?.(paper);
      } catch {
        throw new ResearchWorkspaceInputChangedError(
          "A project source changed during analysis. Refresh the sources and run again.",
        );
      }
      const current = await this.repository.getSource(paper.sourceID);
      if (
        !bundle.members.some(
          (member) =>
            member.sourceID === paper.sourceID &&
            !isResearchWorkspaceMemberExcluded(member),
        ) ||
        !current ||
        current.source.availability !== "ready" ||
        !matchesRequestContentFingerprint(
          current.source.contentFingerprint?.value ?? "",
          paper.contentFingerprint.value,
        ) ||
        current.source.identity.libraryID !== paper.libraryID ||
        current.source.identity.itemKey !== paper.itemKey ||
        current.source.identity.attachmentKey !== paper.attachmentKey
      ) {
        throw new ResearchWorkspaceInputChangedError(
          "A project source changed during analysis. Refresh the sources and run again.",
        );
      }
    }
  }

  private async assertDerivedInputsCurrent(
    params: RunResearchWorkspaceDerivedOperation<unknown>,
    sources: readonly ResearchWorkspaceSourceRecord[],
    artifactInputs: NonNullable<
      ResearchWorkspaceArtifactLineage["artifactInputs"]
    >,
    scopeFingerprint: string,
  ) {
    const bundle = await this.repository.getProject(params.projectID);
    if (
      projectScopeFingerprint(
        bundle,
        sources.map((source) => source.sourceID),
      ) !== scopeFingerprint
    ) {
      throw new Error(
        "The project source scope changed while the derived artifact was being built. Refresh and try again.",
      );
    }
    const activeMemberSourceIDs = bundle.members
      .filter((member) => !isResearchWorkspaceMemberExcluded(member))
      .map((member) => member.sourceID)
      .sort();
    const sourceIDs = sources.map((source) => source.sourceID).sort();
    if (JSON.stringify(activeMemberSourceIDs) !== JSON.stringify(sourceIDs)) {
      throw new Error(
        "The derived operation source snapshot does not match the current non-excluded project scope.",
      );
    }
    const memberBySourceID = new Map(
      bundle.members.map((member) => [member.sourceID, member]),
    );
    for (const source of sources) {
      const member = memberBySourceID.get(source.sourceID);
      if (!member || isResearchWorkspaceMemberExcluded(member)) {
        throw new Error(
          `Source ${source.sourceID} is no longer included in this project.`,
        );
      }
      const current = await this.repository.getSource(source.sourceID);
      if (!current) {
        throw new Error(`Source ${source.sourceID} is no longer available.`);
      }
      const expectedFingerprint =
        source.contentFingerprint?.value ?? "source-content-unavailable";
      const currentFingerprint =
        current.source.contentFingerprint?.value ??
        "source-content-unavailable";
      if (
        !matchesRequestContentFingerprint(
          currentFingerprint,
          expectedFingerprint,
        ) ||
        current.source.availability !== source.availability ||
        current.source.identity.libraryID !== source.identity.libraryID ||
        current.source.identity.itemKey !== source.identity.itemKey ||
        current.source.identity.attachmentKey !==
          source.identity.attachmentKey ||
        current.source.identity.standaloneAttachment !==
          source.identity.standaloneAttachment
      ) {
        throw new Error(
          `Source ${source.sourceID} changed while the derived artifact was being built. Refresh and try again.`,
        );
      }
    }
    for (const input of artifactInputs) {
      if (!bundle.project.artifactIDs.includes(input.artifactID)) {
        throw new Error(
          `Upstream artifact ${input.artifactID} is no longer part of this project.`,
        );
      }
      const current = await this.repository.getArtifact(
        params.projectID,
        input.artifactID,
      );
      if (
        !current ||
        current.artifact.status !== "complete" ||
        current.artifact.type !== input.artifactType ||
        current.artifact.version !== input.version ||
        current.artifact.updatedAt !== input.updatedAt ||
        researchWorkspaceArtifactPayloadFingerprint(
          current.artifact.payload,
        ) !== input.payloadFingerprint
      ) {
        throw new Error(
          `Upstream artifact ${input.artifactID} changed while the derived artifact was being built. Refresh and try again.`,
        );
      }
      const inputSourceIDs = [...current.artifact.sourceIDs].sort();
      if (
        inputSourceIDs.some((sourceID) => !sourceIDs.includes(sourceID)) ||
        current.artifact.lineage.inputs.some((lineageInput) => {
          const source = sources.find(
            (candidate) => candidate.sourceID === lineageInput.sourceID,
          );
          return (
            !source ||
            !matchesRequestContentFingerprint(
              source.contentFingerprint?.value ?? "source-content-unavailable",
              lineageInput.contentFingerprint,
            )
          );
        })
      ) {
        throw new Error(
          `Upstream artifact ${input.artifactID} is outside the current project source scope. Refresh and try again.`,
        );
      }
    }
  }

  async run<T>(
    params: RunResearchWorkspaceProjectOperation<T>,
  ): Promise<ResearchWorkspaceOperationResult<T>> {
    return runResearchWorkspaceProjectTask(
      this.repository.getProjectRoot(
        params.projectID ?? quickProjectID(params.papers),
      ),
      () => this.runOnce(params),
    );
  }

  private async runOnce<T>(
    params: RunResearchWorkspaceProjectOperation<T>,
  ): Promise<ResearchWorkspaceOperationResult<T>> {
    if (!params.papers.length)
      throw new Error("At least one paper is required.");
    const projectID =
      params.projectID ??
      (await this.projects.ensureQuickProject(params.papers));
    if (params.projectID && !params.sourcesPrepared) {
      await this.projects.addPapers(projectID, params.papers);
    }
    const owner = { kind: "project" as const, projectID };
    const claim = claimResearchWorkspaceOwner(owner);
    if (!claim) {
      throw new Error(
        "Another Research Workspace run is active for this project.",
      );
    }
    try {
      const admission =
        params.admission ??
        createProjectOperationAdmission(
          await this.projects.details(projectID),
          params.papers,
          {
            operation: params.operation,
            operationVersion: params.operationVersion,
            promptVersion: params.promptVersion,
            parserVersion: params.parserVersion,
            schemaVersion: params.schemaVersion,
          },
          [],
        );
      const sourceSnapshot = params.papers.map((paper) => ({
        sourceID: paper.sourceID,
        contentFingerprint: paper.contentFingerprint.value,
      }));
      const createdRun = await this.repository.createRun(projectID, {
        owner: { kind: "project", projectID },
        operation: params.operation,
        operationVersion: params.operationVersion,
        sourceSnapshot,
        executionSettings: params.executionSettings,
        operationInputFingerprint: admission.operationInputFingerprint,
        scopeFingerprint: admission.scopeFingerprint,
        status: "queued",
        progress: { phase: "queued", completed: 0, total: 1 },
      });
      let run = await this.repository.updateRun(
        projectID,
        createdRun.run.runID,
        createdRun.revision,
        (current) => ({
          ...current,
          status: params.signal?.aborted ? "cancelled" : "running",
          startedAt: current.startedAt ?? new Date().toISOString(),
          progress: {
            ...current.progress,
            phase: params.signal?.aborted ? "cancelled" : "running",
          },
        }),
      );
      if (params.signal?.aborted) throw createCancelledError();
      params.onStatus?.(`Running ${params.artifactTitle}…`);
      try {
        await this.assertPaperInputsCurrent(
          projectID,
          params.papers,
          admission,
        );
        const result = await params.execute();
        if (
          params.signal?.aborted ||
          !isResearchWorkspaceOwnerClaimCurrent(owner, claim)
        ) {
          throw createCancelledError();
        }
        await this.assertPaperInputsCurrent(
          projectID,
          params.papers,
          admission,
        );
        const completedAt = new Date().toISOString();
        let artifact = await this.repository.createArtifact(projectID, {
          supersedeLatest: false,
          type: params.artifactType,
          title: params.artifactTitle,
          status: params.status ?? "complete",
          sourceIDs: params.papers.map((paper) => paper.sourceID),
          lineage: {
            ...admission,
            inputs: params.papers.map((paper) => ({
              sourceID: paper.sourceID,
              contentFingerprint: paper.contentFingerprint.value,
              contextProjectionFingerprint:
                params.contextProjectionFingerprints?.get(paper.sourceID) ??
                fingerprint(paper.context),
            })),
            operation: params.operation,
            operationVersion: params.operationVersion,
            promptVersion:
              params.promptVersion ?? `${params.operation}-prompt-v1`,
            parserVersion:
              params.parserVersion ?? `${params.operation}-parser-v1`,
            ...(params.schemaVersion
              ? { schemaVersion: params.schemaVersion }
              : {}),
            evidenceVerifierVersion: EVIDENCE_VERIFIER_VERSION,
            providerMode: params.providerMode,
            model: params.executionSettings?.model,
            reasoningEffort: params.executionSettings?.reasoningEffort,
            responseLanguage: params.executionSettings?.responseLanguage,
            runID: run.run.runID,
          },
          payload: result,
          completedAt,
        });
        try {
          await this.assertPaperInputsCurrent(
            projectID,
            params.papers,
            admission,
          );
          if (params.signal?.aborted) throw createCancelledError();
        } catch (error) {
          await this.repository.markArtifactStaleAtomically({
            projectID,
            artifactID: artifact.artifact.artifactID,
            reason: "inputs-changed-during-save",
          });
          throw error;
        }
        artifact = await this.repository.finalizeArtifactVersion(artifact);
        run = await this.repository.updateRun(
          projectID,
          run.run.runID,
          run.revision,
          (current) => ({
            ...current,
            status: "completed",
            artifactID: artifact.artifact.artifactID,
            completedAt,
            progress: { ...current.progress, phase: "completed", completed: 1 },
          }),
        );
        params.onStatus?.(`${params.artifactTitle} saved to the project.`);
        return { projectID, result, artifact, run };
      } catch (error) {
        const interrupted = params.signal?.aborted;
        try {
          const latest = await this.repository.getRun(projectID, run.run.runID);
          if (latest) {
            run = await this.repository.updateRun(
              projectID,
              latest.run.runID,
              latest.revision,
              (current) => ({
                ...current,
                status: interrupted ? "cancelled" : "failed",
                safeError: interrupted
                  ? "Cancelled by the user."
                  : safeError(error),
                completedAt: new Date().toISOString(),
                progress: {
                  ...current.progress,
                  phase: interrupted ? "cancelled" : "failed",
                },
              }),
            );
          }
        } catch {
          // Preserve the operation failure even if diagnostic persistence fails.
        }
        throw error;
      }
    } finally {
      releaseResearchWorkspaceOwner(owner, claim);
    }
  }

  async runDerived<T>(
    params: RunResearchWorkspaceDerivedOperation<T>,
  ): Promise<ResearchWorkspaceOperationResult<T>> {
    return runResearchWorkspaceProjectTask(
      this.repository.getProjectRoot(params.projectID),
      () => this.runDerivedOnce(params),
    );
  }

  private async runDerivedOnce<T>(
    params: RunResearchWorkspaceDerivedOperation<T>,
  ): Promise<ResearchWorkspaceOperationResult<T>> {
    const sources = [
      ...new Map(
        params.sources.map((source) => [source.sourceID, source]),
      ).values(),
    ].sort((left, right) => left.sourceID.localeCompare(right.sourceID));
    const artifactInputs = [
      ...new Map(
        params.artifactInputs.map((input) => [input.artifactID, input]),
      ).values(),
    ].sort((left, right) => left.artifactID.localeCompare(right.artifactID));
    if (!sources.length) {
      throw new Error("At least one included project source is required.");
    }
    if (!artifactInputs.length) {
      throw new Error("At least one current upstream artifact is required.");
    }
    const bundle = await this.repository.getProject(params.projectID);
    const scopeFingerprint = projectScopeFingerprint(
      bundle,
      sources.map((source) => source.sourceID),
    );
    const operationInputFingerprint =
      researchWorkspaceArtifactPayloadFingerprint({
        operation: params.operation,
        operationVersion: params.operationVersion,
        promptVersion: params.promptVersion,
        parserVersion: params.parserVersion,
        schemaVersion: params.schemaVersion,
        scopeFingerprint,
        artifactInputs,
      });
    const owner = {
      kind: "project" as const,
      projectID: params.projectID,
    };
    const claim = claimResearchWorkspaceOwner(owner);
    if (!claim) {
      throw new Error(
        "Another Research Workspace run is active for this project.",
      );
    }
    try {
      await this.assertDerivedInputsCurrent(
        params,
        sources,
        artifactInputs,
        scopeFingerprint,
      );
      const sourceSnapshot = sources.map((source) => ({
        sourceID: source.sourceID,
        contentFingerprint:
          source.contentFingerprint?.value ?? "source-content-unavailable",
      }));
      const createdRun = await this.repository.createRun(params.projectID, {
        owner,
        operation: params.operation,
        operationVersion: params.operationVersion,
        sourceSnapshot,
        scopeFingerprint,
        operationInputFingerprint,
        status: "queued",
        progress: { phase: "queued", completed: 0, total: 1 },
      });
      let run = await this.repository.updateRun(
        params.projectID,
        createdRun.run.runID,
        createdRun.revision,
        (current) => ({
          ...current,
          status: params.signal?.aborted ? "cancelled" : "running",
          startedAt: current.startedAt ?? new Date().toISOString(),
          progress: {
            ...current.progress,
            phase: params.signal?.aborted ? "cancelled" : "running",
          },
        }),
      );
      if (params.signal?.aborted) {
        throw createCancelledError();
      }
      params.onStatus?.(`Building ${params.artifactTitle} locally…`);
      try {
        const result = await params.execute();
        if (
          params.signal?.aborted ||
          !isResearchWorkspaceOwnerClaimCurrent(owner, claim)
        ) {
          throw createCancelledError();
        }
        await this.assertDerivedInputsCurrent(
          params,
          sources,
          artifactInputs,
          scopeFingerprint,
        );
        const completedAt = new Date().toISOString();
        let artifact = await this.repository.createArtifact(params.projectID, {
          supersedeLatest: false,
          type: params.artifactType,
          title: params.artifactTitle,
          status: "complete",
          sourceIDs: sources.map((source) => source.sourceID),
          lineage: {
            inputs: sources.map((source) => ({
              sourceID: source.sourceID,
              contentFingerprint:
                source.contentFingerprint?.value ??
                "source-content-unavailable",
              contextProjectionFingerprint: "artifact-derived-v1",
            })),
            artifactInputs: artifactInputs.map((input) => ({
              ...input,
            })),
            membersRevision: params.membersRevision,
            scopeFingerprint,
            operationInputFingerprint,
            operation: params.operation,
            operationVersion: params.operationVersion,
            promptVersion: params.promptVersion,
            parserVersion: params.parserVersion,
            schemaVersion: params.schemaVersion,
            evidenceVerifierVersion: EVIDENCE_VERIFIER_VERSION,
            providerMode: params.providerMode ?? "local",
            runID: run.run.runID,
          },
          payload: result,
          completedAt,
        });
        try {
          if (
            params.signal?.aborted ||
            !isResearchWorkspaceOwnerClaimCurrent(owner, claim)
          ) {
            throw createCancelledError();
          }
          await this.assertDerivedInputsCurrent(
            params,
            sources,
            artifactInputs,
            scopeFingerprint,
          );
          if (params.signal?.aborted) throw createCancelledError();
        } catch (error) {
          await this.repository.markArtifactStaleAtomically({
            projectID: params.projectID,
            artifactID: artifact.artifact.artifactID,
            reason: "derived-inputs-changed-during-save",
          });
          throw error;
        }
        artifact = await this.repository.finalizeArtifactVersion(artifact);
        run = await this.repository.updateRun(
          params.projectID,
          run.run.runID,
          run.revision,
          (current) => ({
            ...current,
            status: "completed",
            artifactID: artifact.artifact.artifactID,
            completedAt,
            progress: { ...current.progress, phase: "completed", completed: 1 },
          }),
        );
        params.onStatus?.(`${params.artifactTitle} saved to the project.`);
        return { projectID: params.projectID, result, artifact, run };
      } catch (error) {
        const interrupted = params.signal?.aborted;
        try {
          const latest = await this.repository.getRun(
            params.projectID,
            run.run.runID,
          );
          if (latest) {
            run = await this.repository.updateRun(
              params.projectID,
              latest.run.runID,
              latest.revision,
              (current) => ({
                ...current,
                status: interrupted ? "cancelled" : "failed",
                safeError: interrupted
                  ? "Cancelled by the user."
                  : safeError(error),
                completedAt: new Date().toISOString(),
                progress: {
                  ...current.progress,
                  phase: interrupted ? "cancelled" : "failed",
                },
              }),
            );
          }
        } catch {
          // Preserve the derived-operation failure if diagnostics cannot save.
        }
        throw error;
      }
    } finally {
      releaseResearchWorkspaceOwner(owner, claim);
    }
  }

  async runIncremental<
    TPayload,
    TUnit extends ResearchWorkspaceIncrementalUnit,
    TUnitResult,
  >(
    params: RunResearchWorkspaceIncrementalOperation<
      TPayload,
      TUnit,
      TUnitResult
    >,
  ): Promise<ResearchWorkspaceOperationResult<TPayload>> {
    return runResearchWorkspaceProjectTask(
      this.repository.getProjectRoot(params.projectID),
      () => this.runIncrementalOnce(params),
    );
  }

  private async runIncrementalOnce<
    TPayload,
    TUnit extends ResearchWorkspaceIncrementalUnit,
    TUnitResult,
  >(
    params: RunResearchWorkspaceIncrementalOperation<
      TPayload,
      TUnit,
      TUnitResult
    >,
  ): Promise<ResearchWorkspaceOperationResult<TPayload>> {
    if (!params.papers.length)
      throw new Error("At least one paper is required.");
    if (!params.units.length)
      throw new Error("At least one incremental unit is required.");
    if (!params.sourcesPrepared) {
      await this.projects.addPapers(params.projectID, params.papers);
    }
    const owner = { kind: "project" as const, projectID: params.projectID };
    const claim = claimResearchWorkspaceOwner(owner);
    if (!claim) {
      throw new Error(
        "Another Research Workspace run is active for this project.",
      );
    }

    let run: ResearchWorkspaceRunFile | undefined;
    let artifact: ResearchWorkspaceArtifactFile<TPayload> | undefined;
    let validatingSavedResult = false;
    try {
      const admission =
        params.admission ??
        createProjectOperationAdmission(
          await this.projects.details(params.projectID),
          params.papers,
          {
            operation: params.operation,
            operationVersion: params.operationVersion,
            promptVersion: params.promptVersion,
            parserVersion: params.parserVersion,
            schemaVersion: params.schemaVersion,
          },
          [],
        );
      await this.assertPaperInputsCurrent(
        params.projectID,
        params.papers,
        admission,
      );
      const sourceSnapshot = params.papers.map((paper) => ({
        sourceID: paper.sourceID,
        contentFingerprint: paper.contentFingerprint.value,
      }));
      const paperBySource = new Map(
        params.papers.map((paper) => [paper.sourceID, paper]),
      );
      const history = await this.repository.listArtifacts(params.projectID);
      const previous = history.artifacts.find(
        (candidate) =>
          candidate.type === params.artifactType &&
          (candidate.status === "partial" || candidate.status === "stale") &&
          candidate.lineage.operation === params.operation &&
          candidate.lineage.operationVersion === params.operationVersion &&
          candidate.lineage.evidenceVerifierVersion ===
            EVIDENCE_VERIFIER_VERSION &&
          candidate.lineage.operationInputFingerprint ===
            admission.operationInputFingerprint &&
          candidate.lineage.promptVersion ===
            (params.promptVersion ?? `${params.operation}-prompt-v1`) &&
          candidate.lineage.parserVersion ===
            (params.parserVersion ?? `${params.operation}-parser-v1`) &&
          candidate.lineage.schemaVersion === params.schemaVersion &&
          candidate.sourceIDs.length === params.papers.length &&
          params.papers.every((paper) =>
            candidate.sourceIDs.includes(paper.sourceID),
          ),
      );
      let payload = clone(params.initialPayload);
      const completedUnits: string[] = [];
      if (previous?.checkpoint) {
        for (const unit of params.units) {
          if (!previous.checkpoint.completedUnits.includes(unit.unitID))
            continue;
          const currentPaper = paperBySource.get(unit.sourceID);
          const previousInput = previous.lineage.inputs.find(
            (input) => input.sourceID === unit.sourceID,
          );
          if (
            !currentPaper ||
            !previousInput ||
            !matchesRequestContentFingerprint(
              currentPaper.contentFingerprint.value,
              previousInput.contentFingerprint,
            ) ||
            (params.executionSettings &&
              (previous.lineage.providerMode !==
                params.executionSettings.mode ||
                previous.lineage.model !== params.executionSettings.model ||
                previous.lineage.reasoningEffort !==
                  params.executionSettings.reasoningEffort ||
                previous.lineage.responseLanguage !==
                  params.executionSettings.responseLanguage)) ||
            previousInput.contextProjectionFingerprint !==
              (params.projectionFingerprintFor?.(previousInput) ??
                params.contextProjectionFingerprints?.get(unit.sourceID) ??
                fingerprint(currentPaper.context))
          ) {
            continue;
          }
          const reusable = params.reusableUnit(
            previous.payload as TPayload,
            unit,
          );
          if (
            reusable === undefined ||
            (params.validateReusableUnit &&
              !params.validateReusableUnit(unit, reusable))
          ) {
            continue;
          }
          payload = params.mergeUnit(payload, unit, clone(reusable));
          completedUnits.push(unit.unitID);
        }
      }
      const failedUnits: Array<{ unitID: string; message: string }> = [];
      let pendingUnits = params.units
        .map((unit) => unit.unitID)
        .filter((unitID) => !completedUnits.includes(unitID));

      const createdRun = await this.repository.createRun(params.projectID, {
        owner,
        operation: params.operation,
        operationVersion: params.operationVersion,
        sourceSnapshot,
        executionSettings: params.executionSettings,
        operationInputFingerprint: admission.operationInputFingerprint,
        scopeFingerprint: admission.scopeFingerprint,
        status: "queued",
        progress: {
          phase: "queued",
          completed: completedUnits.length,
          total: params.units.length,
        },
      });
      run = await this.repository.updateRun(
        params.projectID,
        createdRun.run.runID,
        createdRun.revision,
        (current) => ({
          ...current,
          status: params.signal?.aborted ? "cancelled" : "running",
          startedAt: current.startedAt ?? new Date().toISOString(),
          progress: {
            ...current.progress,
            phase: params.signal?.aborted ? "cancelled" : "running",
          },
        }),
      );
      // Nothing has run yet, so a cancellation leaves no new version.
      if (params.signal?.aborted) throw createCancelledError();
      const checkpointAt = new Date().toISOString();
      artifact = await this.repository.createArtifact(params.projectID, {
        // Supersede the current version only when this run finishes.
        supersedeLatest: false,
        type: params.artifactType,
        title: params.artifactTitle,
        status: "partial",
        sourceIDs: params.papers.map((paper) => paper.sourceID),
        lineage: {
          ...admission,
          inputs: params.papers.map((paper) => ({
            sourceID: paper.sourceID,
            contentFingerprint: paper.contentFingerprint.value,
            contextProjectionFingerprint:
              params.contextProjectionFingerprints?.get(paper.sourceID) ??
              fingerprint(paper.context),
          })),
          operation: params.operation,
          operationVersion: params.operationVersion,
          promptVersion:
            params.promptVersion ?? `${params.operation}-prompt-v1`,
          parserVersion:
            params.parserVersion ?? `${params.operation}-parser-v1`,
          ...(params.schemaVersion
            ? { schemaVersion: params.schemaVersion }
            : {}),
          evidenceVerifierVersion: EVIDENCE_VERIFIER_VERSION,
          providerMode: params.providerMode,
          model: params.executionSettings?.model,
          reasoningEffort: params.executionSettings?.reasoningEffort,
          responseLanguage: params.executionSettings?.responseLanguage,
          runID: run.run.runID,
        },
        payload,
        checkpoint: {
          completedUnits: [...completedUnits],
          failedUnits: [],
          pendingUnits: [...pendingUnits],
          lastCheckpointAt: checkpointAt,
        },
      });
      run = await this.repository.updateRun(
        params.projectID,
        run.run.runID,
        run.revision,
        (current) => ({
          ...current,
          artifactID: artifact!.artifact.artifactID,
        }),
      );

      for (const unit of params.units) {
        if (!pendingUnits.includes(unit.unitID)) continue;
        if (
          params.signal?.aborted ||
          !isResearchWorkspaceOwnerClaimCurrent(owner, claim)
        ) {
          break;
        }
        params.onStatus?.(
          formatIncrementalProgress({
            title: params.artifactTitle,
            completed: completedUnits.length,
            total: params.units.length,
            label: paperBySource.get(unit.sourceID)?.title || unit.unitID,
          }),
        );
        run = await this.repository.updateRun(
          params.projectID,
          run.run.runID,
          run.revision,
          (current) => ({
            ...current,
            progress: {
              ...current.progress,
              phase: "running",
              currentUnit: unit.unitID,
            },
          }),
        );
        try {
          await this.assertPaperInputsCurrent(
            params.projectID,
            params.papers,
            admission,
          );
          const result = await params.executeUnit(unit);
          await this.assertPaperInputsCurrent(
            params.projectID,
            params.papers,
            admission,
          );
          if (
            params.signal?.aborted ||
            !isResearchWorkspaceOwnerClaimCurrent(owner, claim)
          ) {
            break;
          }
          payload = params.mergeUnit(payload, unit, result);
          completedUnits.push(unit.unitID);
          pendingUnits = pendingUnits.filter(
            (unitID) => unitID !== unit.unitID,
          );
          const currentArtifact = await this.repository.getArtifact(
            params.projectID,
            artifact.artifact.artifactID,
          );
          if (!currentArtifact)
            throw new Error(
              "Incremental artifact disappeared during execution.",
            );
          artifact = await this.repository.updateArtifact<TPayload>(
            params.projectID,
            currentArtifact.artifact.artifactID,
            currentArtifact.revision,
            (current) => ({
              ...current,
              payload: clone(payload),
              checkpoint: {
                completedUnits: [...completedUnits],
                failedUnits: [...failedUnits],
                pendingUnits: [...pendingUnits],
                lastCheckpointAt: new Date().toISOString(),
              },
            }),
            false,
          );
          run = await this.repository.updateRun(
            params.projectID,
            run.run.runID,
            run.revision,
            (current) => ({
              ...current,
              progress: {
                ...current.progress,
                completed: completedUnits.length,
                currentUnit: undefined,
              },
            }),
          );
        } catch (error) {
          if (error instanceof ResearchWorkspaceInputChangedError) throw error;
          if (params.signal?.aborted) break;
          failedUnits.push({ unitID: unit.unitID, message: safeError(error) });
          pendingUnits = pendingUnits.filter(
            (unitID) => unitID !== unit.unitID,
          );
          const currentArtifact = await this.repository.getArtifact(
            params.projectID,
            artifact.artifact.artifactID,
          );
          if (!currentArtifact)
            throw new Error(
              "Incremental artifact disappeared during execution.",
            );
          artifact = await this.repository.updateArtifact<TPayload>(
            params.projectID,
            currentArtifact.artifact.artifactID,
            currentArtifact.revision,
            (current) => ({
              ...current,
              checkpoint: {
                completedUnits: [...completedUnits],
                failedUnits: [...failedUnits],
                pendingUnits: [...pendingUnits],
                lastCheckpointAt: new Date().toISOString(),
              },
            }),
            false,
          );
          run = await this.repository.updateRun(
            params.projectID,
            run.run.runID,
            run.revision,
            (current) => ({
              ...current,
              progress: {
                ...current.progress,
                completed: completedUnits.length,
                currentUnit: undefined,
              },
            }),
          );
        }
      }

      if (params.signal?.aborted) {
        const latest = await this.repository.getRun(
          params.projectID,
          run.run.runID,
        );
        if (latest) {
          run = await this.repository.updateRun(
            params.projectID,
            latest.run.runID,
            latest.revision,
            (current) => ({
              ...current,
              status: "cancelled",
              safeError: "Cancelled by the user after saving completed units.",
              completedAt: new Date().toISOString(),
              progress: { ...current.progress, phase: "cancelled" },
            }),
          );
        }
        throw createCancelledError();
      }

      await this.assertPaperInputsCurrent(
        params.projectID,
        params.papers,
        admission,
      );
      const completedAt = new Date().toISOString();
      const status =
        failedUnits.length || pendingUnits.length ? "partial" : "complete";
      const latestArtifact = await this.repository.getArtifact(
        params.projectID,
        artifact.artifact.artifactID,
      );
      if (!latestArtifact)
        throw new Error("Incremental artifact disappeared before completion.");
      artifact = await this.repository.updateArtifact<TPayload>(
        params.projectID,
        latestArtifact.artifact.artifactID,
        latestArtifact.revision,
        (current) => ({
          ...current,
          status,
          ...(status === "complete" ? { completedAt } : {}),
          payload: clone(payload),
          checkpoint: {
            completedUnits: [...completedUnits],
            failedUnits: [...failedUnits],
            pendingUnits: [...pendingUnits],
            lastCheckpointAt: completedAt,
          },
        }),
      );
      validatingSavedResult = true;
      await this.assertPaperInputsCurrent(
        params.projectID,
        params.papers,
        admission,
      );
      if (params.signal?.aborted) throw createCancelledError();
      validatingSavedResult = false;
      artifact = await this.repository.finalizeArtifactVersion(artifact);
      const latestRun = await this.repository.getRun(
        params.projectID,
        run.run.runID,
      );
      if (!latestRun) throw new Error("Incremental run disappeared.");
      run = await this.repository.updateRun(
        params.projectID,
        latestRun.run.runID,
        latestRun.revision,
        (current) => ({
          ...current,
          status: failedUnits.length ? "partial" : "completed",
          completedAt,
          artifactID: artifact!.artifact.artifactID,
          safeError: failedUnits.length
            ? `${failedUnits.length} unit(s) failed; completed units were saved.`
            : undefined,
          progress: {
            ...current.progress,
            phase: failedUnits.length ? "partial" : "completed",
            completed: completedUnits.length,
            currentUnit: undefined,
          },
        }),
      );
      params.onStatus?.(
        summarizeRunOutcome(
          params.artifactTitle,
          buildRunOutcome({
            checkpoint: artifact.artifact.checkpoint,
            total: params.units.length,
            labelFor: (unitID) =>
              paperBySource.get(
                params.units.find((unit) => unit.unitID === unitID)?.sourceID ??
                  unitID,
              )?.title,
          }),
        ).message,
      );
      return { projectID: params.projectID, result: payload, artifact, run };
    } catch (error) {
      if (
        artifact &&
        (validatingSavedResult ||
          error instanceof ResearchWorkspaceInputChangedError)
      ) {
        await this.repository.markArtifactStaleAtomically({
          projectID: params.projectID,
          artifactID: artifact.artifact.artifactID,
          reason: "inputs-changed-during-analysis",
        });
      }
      if (run) {
        try {
          const latest = await this.repository.getRun(
            params.projectID,
            run.run.runID,
          );
          if (
            latest &&
            !["completed", "partial", "cancelled"].includes(latest.run.status)
          ) {
            const status = params.signal?.aborted ? "cancelled" : "failed";
            run = await this.repository.updateRun(
              params.projectID,
              latest.run.runID,
              latest.revision,
              (current) => ({
                ...current,
                status,
                safeError: safeError(error),
                completedAt: new Date().toISOString(),
                progress: { ...current.progress, phase: status },
              }),
            );
          }
        } catch {
          // Preserve the primary error.
        }
      }
      throw error;
    } finally {
      releaseResearchWorkspaceOwner(owner, claim);
    }
  }
}
