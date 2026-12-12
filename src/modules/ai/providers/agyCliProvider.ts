import type { ReaderAiProvider } from "../provider";

export class AgyCliProvider implements ReaderAiProvider {
  getDescriptor() {
    return {
      mode: "agy_cli" as const,
      label: "Antigravity CLI",
      status: "idle" as const,
      placeholderResponse:
        "Ask about this paper below. Open the AGY header to change the engine or model.",
      discoveryCapabilities: {
        agentWebSearch: false,
        structuredCandidateSearch: typeof fetch === "function",
        officialEvidenceFetch: typeof fetch === "function",
      },
    };
  }
}
