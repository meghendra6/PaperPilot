/** Required for both the reader and Studio. Never retry without these flags. */
export const AGY_REQUIRED_FLAGS = [
  "--input-format",
  "--output-format",
  "--model",
  "--sandbox",
  "--disable-slash-commands",
  "--settings",
] as const;

function isConversationID(value: unknown): value is string {
  return (
    typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,199}$/.test(value)
  );
}

/** The caller supplies the executable and an isolated working directory. */
export function buildAgyArgs(params: {
  model: string;
  outputSchemaPath?: string;
  resumeSessionId?: string;
  workspaceReads?: boolean;
}) {
  if (!params.model.trim() || params.model.trim().startsWith("-"))
    throw new Error("Antigravity CLI requires a model ID.");
  const settings = {
    // The empty value pins default review mode. Omitting it can enable auto
    // mode, and plan mode adds a /plan instruction to the actual request.
    agentMode: "",
    allowNonWorkspaceAccess: false,
    toolPermission: params.workspaceReads ? "request-review" : "strict",
    permissions: {
      allow: [],
      ask: [],
      deny: [
        ...(params.workspaceReads ? [] : ["read_file(*)"]),
        "write_file(*)",
        "read_url(*)",
        "execute_url(*)",
        "command(*)",
        "unsandboxed(*)",
        "mcp(*)",
      ],
    },
  };
  const args = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--model",
    params.model,
    "--sandbox",
    "--disable-slash-commands",
    "--settings",
    JSON.stringify(settings),
  ];
  if (params.outputSchemaPath)
    args.push("--json-schema", params.outputSchemaPath);
  if (params.workspaceReads && isConversationID(params.resumeSessionId))
    args.push("--conversation", params.resumeSessionId);
  return args;
}

/** Exactly one turn on stdin. A prompt can contain newlines or JSON itself. */
export function encodeAgyPrompt(prompt: string) {
  return JSON.stringify({ event: "user", message: { content: prompt } }) + "\n";
}

interface AgyOutput {
  text: string;
  sessionID?: string;
  structuredOutput: boolean;
  failed: boolean;
  errorText: string;
  /** What the CLI itself reported, unlike a sentence of Paper Pilot. */
  providerError?: string;
}

function failedOutput(errorText: string, providerError?: string): AgyOutput {
  return {
    text: "",
    structuredOutput: false,
    failed: true,
    errorText,
    ...(providerError ? { providerError } : {}),
  };
}

/** Only a single terminal result can answer our single input turn. */
export function parseAgyOutput(stdout: string): AgyOutput {
  let result: Record<string, unknown> | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (result)
      return failedOutput("Unexpected data after the Antigravity CLI result.");
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return failedOutput("Malformed Antigravity CLI output.");
    }
    if (event?.event === "init" || event?.event === "step_update") continue;
    if (
      event?.event !== "result" ||
      !event.result ||
      typeof event.result !== "object"
    )
      return failedOutput("Unexpected Antigravity CLI event.");
    result = event.result;
  }
  if (!result)
    return failedOutput("Antigravity CLI did not return a final result.");
  if (result.status !== "SUCCESS" || result.error) {
    const reported =
      typeof result.error === "string" ? result.error.trim() : "";
    return failedOutput(
      reported || "Antigravity CLI did not complete successfully.",
      reported,
    );
  }
  const text =
    result.structured_output && typeof result.structured_output === "object"
      ? JSON.stringify(result.structured_output)
      : typeof result.response === "string"
        ? result.response
        : "";
  if (!text.trim())
    return failedOutput("Antigravity CLI returned an empty answer.");
  return {
    text,
    sessionID: isConversationID(result.conversation_id)
      ? result.conversation_id
      : undefined,
    structuredOutput: true,
    failed: false,
    errorText: "",
  };
}
