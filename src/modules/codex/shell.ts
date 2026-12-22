export function shellEscape(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * One `export` line for a run's environment. PATH keeps the fixed CLI
 * directories first and then the login shell's own PATH, so a CLI or Java
 * that the login shell (and the doctor script) finds is still found.
 */
export function shellExportLine(key: string, value: string) {
  return key === "PATH"
    ? `export PATH=${shellEscape(value)}:"$PATH"`
    : `export ${key}=${shellEscape(value)}`;
}

function buildShellEnvironmentExports(
  environment?: Record<string, string | undefined>,
) {
  if (!environment) {
    return [];
  }

  return Object.entries(environment)
    .filter((entry): entry is [string, string] => Boolean(entry[0] && entry[1]))
    .map(([key, value]) => shellExportLine(key, value));
}

/**
 * Records the CLI's exit status after it ends. The agent can plant a link at
 * the exit-file path during the run, so the writer removes whatever is there
 * and refuses to overwrite with noclobber instead of following the link.
 */
export function exitCodeWriter(exitCodePath: string) {
  const path = shellEscape(exitCodePath);
  return `pp_status=$?; rm -f -- ${path}; set -C; printf '%s' "$pp_status" > ${path}`;
}

/**
 * Group the launch so & applies only to the worker. Otherwise Bash backgrounds
 * the entire preceding && list, and setup can remove the newly recorded PID.
 */
export function backgroundJobWithPid(
  command: string,
  paths: { exitCodePath: string; pidPath: string },
) {
  return `{ (${command}; ${exitCodeWriter(paths.exitCodePath)}) & echo $! > ${shellEscape(paths.pidPath)}; }`;
}

/**
 * A run can leave folders without write permission, which rm cannot empty. A
 * planted link never reaches chmod, because rm removes the link itself.
 */
function recreateDirectory(path: string) {
  return `{ rm -rf -- ${path} 2>/dev/null || { chmod -R u+rwX ${path}; rm -rf -- ${path}; }; mkdir -p ${path}; }`;
}

export function buildBackgroundCodexShellScript(params: {
  promptPath: string;
  outputPath: string;
  stderrPath: string;
  exitCodePath: string;
  pidPath: string;
  command: string[];
  environment?: Record<string, string | undefined>;
  /** Recreated empty before the command starts. */
  temporaryDirectory?: string;
}) {
  const command = params.command.map(shellEscape).join(" ");
  const outputDir = params.outputPath.replace(/\/[^/]+$/, "");
  return [
    `mkdir -p ${shellEscape(outputDir)}`,
    `rm -f ${shellEscape(params.outputPath)} ${shellEscape(params.stderrPath)} ${shellEscape(params.exitCodePath)} ${shellEscape(params.pidPath)}`,
    ...(params.temporaryDirectory
      ? [recreateDirectory(shellEscape(params.temporaryDirectory))]
      : []),
    ...buildShellEnvironmentExports(params.environment),
    backgroundJobWithPid(
      `cat ${shellEscape(params.promptPath)} | ${command} > ${shellEscape(params.outputPath)} 2> ${shellEscape(params.stderrPath)}`,
      params,
    ),
  ].join(" && ");
}
