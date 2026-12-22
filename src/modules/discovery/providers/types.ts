import type {
  DiscoveredPaper,
  DiscoveryProviderCandidate,
  PublicationEvidence,
} from "../types";

declare const _globalThis: typeof globalThis | undefined;
declare const Zotero:
  | {
      getMainWindow?: () => Window & {
        AbortController?: typeof AbortController;
      };
    }
  | undefined;

export type DiscoveryFetch = typeof fetch;

export function createDiscoveryAbortController(): AbortController {
  const runtimeGlobal =
    typeof _globalThis !== "undefined" ? _globalThis : globalThis;
  const Constructor = (runtimeGlobal.AbortController ||
    (typeof Zotero !== "undefined"
      ? Zotero.getMainWindow?.()?.AbortController
      : undefined) ||
    globalThis.AbortController) as typeof AbortController | undefined;
  if (!Constructor) {
    throw new Error("Discovery cancellation support is unavailable.");
  }
  return new Constructor();
}

/**
 * Keeps the timeout and cancellation active until the body has been read.
 * Zotero's add-on sandbox has `fetch` and `Response` but no `ReadableStream`
 * constructor, so this wraps the body's reader instead of building a stream.
 */
function guardResponseBody(
  response: Response,
  signal: AbortSignal,
  onSettled: () => void,
): Response {
  const reader = response.body!.getReader();
  let settled = false;
  let failReads!: (reason: unknown) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    failReads = reject;
  });
  // An abort can arrive when nobody is reading.
  aborted.catch(() => undefined);
  const settle = () => {
    if (settled) return;
    settled = true;
    signal.removeEventListener("abort", onAbort);
    onSettled();
  };
  const onAbort = () => {
    const reason = signal.reason || new Error("Request cancelled.");
    settle();
    // Reject before cancelling: cancel() ends a pending read as a normal end of
    // body, which would pass a truncated response off as a complete one.
    failReads(reason);
    void reader.cancel(reason).catch(() => undefined);
  };
  const read = async () => {
    try {
      const chunk = await Promise.race([aborted, reader.read()]);
      if (chunk.done) settle();
      return chunk;
    } catch (error) {
      settle();
      throw error;
    }
  };
  const cancel = async (reason?: unknown) => {
    settle();
    await reader.cancel(reason).catch(() => undefined);
  };
  const text = async () => {
    const decoder = new TextDecoder();
    let output = "";
    for (;;) {
      const { value, done } = await read();
      if (done) return output + decoder.decode();
      output += decoder.decode(value, { stream: true });
    }
  };
  const guarded: Record<PropertyKey, unknown> = {
    body: { getReader: () => ({ read, cancel }), cancel },
    text,
    json: async () => JSON.parse(await text()) as unknown,
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  // Status, headers, URL and the connection address stay those of the response.
  return new Proxy(response, {
    get(target, property) {
      if (Object.prototype.hasOwnProperty.call(guarded, property))
        return guarded[property];
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function withDiscoveryFetchTimeout(
  fetcher: DiscoveryFetch = fetch,
  timeoutMs = 15_000,
  outerSignal?: AbortSignal,
): DiscoveryFetch {
  return (async (input, init = {}) => {
    const controller = createDiscoveryAbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error("Discovery request timed out.")),
      timeoutMs,
    );
    const sourceSignal = init.signal;
    const abortFromSource = () =>
      controller.abort(sourceSignal?.reason || new Error("Request cancelled."));
    const abortFromOuter = () =>
      controller.abort(outerSignal?.reason || new Error("Request cancelled."));
    sourceSignal?.addEventListener("abort", abortFromSource, { once: true });
    outerSignal?.addEventListener("abort", abortFromOuter, { once: true });
    if (sourceSignal?.aborted) abortFromSource();
    if (outerSignal?.aborted) abortFromOuter();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timeout);
      sourceSignal?.removeEventListener("abort", abortFromSource);
      outerSignal?.removeEventListener("abort", abortFromOuter);
    };
    try {
      const response = await fetcher(input, {
        ...init,
        signal: controller.signal,
      });
      if (!response.body || typeof response.body.getReader !== "function") {
        cleanup();
        return response;
      }

      return guardResponseBody(response, controller.signal, cleanup);
    } catch (error) {
      cleanup();
      throw error;
    }
  }) as DiscoveryFetch;
}

export interface CandidateSearchProvider {
  id: string;
  search(
    query: string,
    options?: { limit?: number; fetch?: DiscoveryFetch },
  ): Promise<DiscoveryProviderCandidate[]>;
}

export interface PublicationEvidenceProvider {
  id: string;
  canHandle(candidate: DiscoveredPaper): boolean;
  collect(
    candidate: DiscoveredPaper,
    options?: { fetch?: DiscoveryFetch },
  ): Promise<PublicationEvidence[]>;
}
