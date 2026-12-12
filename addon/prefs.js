/* eslint-disable no-undef */

// General
pref("__prefsPrefix__.defaultMode", "codex_cli");
pref("__prefsPrefix__.saveDocumentSessions", true);
pref("__prefsPrefix__.responseLanguage", "English");
pref("__prefsPrefix__.paneSectionState", "{}");

// Antigravity CLI
pref("__prefsPrefix__.agyExecutablePath", "");
pref("__prefsPrefix__.agyDefaultModel", "gemini-4-neon-high");
pref("__prefsPrefix__.agyAllowedModels", "");

// Claude Code
pref("__prefsPrefix__.claudeExecutablePath", "");
pref("__prefsPrefix__.claudeDefaultModel", "sonnet");
pref("__prefsPrefix__.claudeReasoningEffort", "");
pref("__prefsPrefix__.claudeAllowedModels", "sonnet, opus, haiku, fable");
pref("__prefsPrefix__.claudePermissionMode", "default");

// Codex CLI
pref("__prefsPrefix__.codexExecutablePath", "");
pref("__prefsPrefix__.codexDefaultModel", "gpt-6.3-astra");
pref("__prefsPrefix__.codexReasoningEffort", "medium");
pref(
  "__prefsPrefix__.codexAllowedModels",
  "gpt-6.3-astra, gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-terra, gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna",
);
pref("__prefsPrefix__.codexEnableWebSearch", true);
pref("__prefsPrefix__.codexSandboxMode", "workspace-write");
pref("__prefsPrefix__.codexApprovalMode", "never");
pref("__prefsPrefix__.codexWorkspaceRoot", "");
pref("__prefsPrefix__.codexAutoCleanWorkspace", true);

// Retrieval
pref("__prefsPrefix__.retrievalChunkSize", 1200);
pref("__prefsPrefix__.retrievalOverlapSize", 200);
pref("__prefsPrefix__.retrievalTopK", 6);
pref("__prefsPrefix__.retrievalIncludeAbstract", true);
pref("__prefsPrefix__.retrievalIncludeNearbyContext", true);

// Privacy
pref("__prefsPrefix__.privacyStoreLocalHistory", true);
pref("__prefsPrefix__.privacySavePromptsOnly", false);
pref("__prefsPrefix__.privacySaveResponses", true);
pref("__prefsPrefix__.privacyRedactLocalFilePaths", true);

// Research Studio local Jupyter environment
pref("__prefsPrefix__.studioPythonPath", "");

pref("__prefsPrefix__.studioTectonicPath", "");
pref("__prefsPrefix__.studioTypstPath", "");
pref("__prefsPrefix__.studioMystPath", "");
