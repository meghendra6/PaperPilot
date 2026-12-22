import { workspaceTempDirectory } from "../workspace/pathBuilder";
import type { CodexExecOptions, CodexResumeOptions } from "./types";

// Codex CLI 0.163 rejects "untrusted" and "on-failure" during argument
// parsing, which failed every run. Saved values that asked for approval keep
// that intent as "on-request", the remaining accepted asking policy.
const LEGACY_APPROVAL_MODE_MAP = new Map<string, string>([
  ["suggested", "never"],
  ["auto-edit", "never"],
  ["autoedit", "never"],
  ["manual", "on-request"],
  ["untrusted", "on-request"],
  ["on-failure", "on-request"],
]);

/** Values accepted by `codex --ask-for-approval`, in settings display order. */
export const CODEX_APPROVAL_MODES = ["never", "on-request"] as const;

const SUPPORTED_APPROVAL_MODES = new Set<string>(CODEX_APPROVAL_MODES);

function maybePush(parts: string[], enabled: boolean, value: string) {
  if (enabled) {
    parts.push(value);
  }
}

/**
 * Maps a saved approval mode to the CLI value. Letter case is ignored, and
 * spaces or underscores count as hyphens. Unknown values return undefined,
 * and the command then omits `--ask-for-approval`.
 */
export function normalizeCodexApprovalMode(approvalMode?: string) {
  const normalized = String(approvalMode || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (!normalized) {
    return undefined;
  }

  if (SUPPORTED_APPROVAL_MODES.has(normalized)) {
    return normalized;
  }

  return LEGACY_APPROVAL_MODE_MAP.get(normalized);
}

/**
 * Config overrides that keep one paper's run from steering another run.
 *
 * Paper text is untrusted. Codex reads AGENTS.md files and skills from the
 * working directory and its parents, so a file written by an earlier run would
 * become instructions for the next one. The first two settings stop that.
 *
 * With `workspace-write`, Codex also allows writes to $TMPDIR and /tmp. The
 * default workspace root is inside the temporary directory, so a chat could
 * write to other papers' workspaces and to the folder above them. The other
 * settings limit writes to the run's own directory and move the temporary files
 * of its shell commands to a subdirectory that the launch script creates and
 * cleanup removes. zsh takes its here-document path from TMPPREFIX.
 */
function workspaceIsolationArgs(options: {
  cd: string;
  sandbox?: CodexExecOptions["sandbox"];
}) {
  const settings = ["project_doc_max_bytes=0", "project_root_markers=[]"];
  if (options.sandbox === "workspace-write") {
    const directory = workspaceTempDirectory(options.cd);
    settings.push(
      "sandbox_workspace_write.exclude_tmpdir_env_var=true",
      "sandbox_workspace_write.exclude_slash_tmp=true",
      `shell_environment_policy.set.TMPDIR=${JSON.stringify(directory)}`,
      `shell_environment_policy.set.TMPPREFIX=${JSON.stringify(`${directory}/zsh`)}`,
    );
  }
  return settings.flatMap((setting) => ["-c", setting]);
}

export function buildCodexLoginStatusCommand(executablePath = "codex") {
  return [executablePath, "login", "status"];
}

export function buildCodexExecCommand(
  options: CodexExecOptions,
  executablePath = "codex",
) {
  const parts = [executablePath];
  const approvalMode = normalizeCodexApprovalMode(options.approvalMode);

  if (approvalMode) {
    parts.push("--ask-for-approval", approvalMode);
  }

  maybePush(parts, Boolean(options.webSearchEnabled), "--search");

  parts.push(
    "exec",
    "--json",
    "--cd",
    options.cd,
    "--model",
    options.model,
    "--sandbox",
    options.sandbox ?? "read-only",
    ...workspaceIsolationArgs(options),
  );

  if (options.reasoningEffort) {
    parts.push("-c", `model_reasoning_effort="${options.reasoningEffort}"`);
  }

  if (options.imagePath) {
    parts.push("--image", options.imagePath);
  }

  if (options.outputSchemaPath) {
    parts.push("--output-schema", options.outputSchemaPath);
  }

  maybePush(parts, Boolean(options.skipGitRepoCheck), "--skip-git-repo-check");
  parts.push("-");
  return parts;
}

export function buildCodexResumeCommand(
  options: CodexResumeOptions,
  executablePath = "codex",
) {
  const parts = [executablePath];
  const approvalMode = normalizeCodexApprovalMode(options.approvalMode);

  if (approvalMode) {
    parts.push("--ask-for-approval", approvalMode);
  }

  maybePush(parts, Boolean(options.webSearchEnabled), "--search");

  parts.push(
    "exec",
    "--json",
    "--cd",
    options.cd,
    "--sandbox",
    options.sandbox ?? "read-only",
    "--skip-git-repo-check",
    ...workspaceIsolationArgs(options),
  );

  if (options.model) {
    parts.push("--model", options.model);
  }

  if (options.reasoningEffort) {
    parts.push("-c", `model_reasoning_effort="${options.reasoningEffort}"`);
  }

  parts.push(
    "resume",
    ...(options.sessionId ? [options.sessionId] : ["--last"]),
    "-",
  );

  return parts;
}
