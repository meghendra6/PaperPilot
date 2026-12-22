import {
  normalizeDiscoveryDOI,
  normalizeHttpURL,
  normalizeWhitespace,
} from "../normalize";
import type { DiscoveryProviderCandidate } from "../types";
import type { CandidateSearchProvider, DiscoveryFetch } from "./types";

const MAX_SCHOLARLY_BODY_BYTES = 1_000_000;
const PROVIDER_CONTACT = "paperpilot@harampark.com";

class ScholarlyProviderHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly retryAfter?: string,
  ) {
    super(`Scholarly provider request failed (${status}).`);
    this.name = "ScholarlyProviderHttpError";
  }
}

const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

/** Crossref titles can hold tags such as <i> and escaped ampersands. */
function plainText(value: unknown) {
  return normalizeWhitespace(
    String(value || "")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&"),
  );
}

function safeLimit(value?: number) {
  return Math.max(1, Math.min(20, Math.trunc(value || 10)));
}

function authors(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") return normalizeWhitespace(entry);
      if (entry && typeof entry === "object") {
        const record = entry as Record<string, unknown>;
        return normalizeWhitespace(
          String(record.name || record.display_name || record.text || ""),
        );
      }
      return "";
    })
    .filter(Boolean);
}

async function getJson(url: string, fetcher: DiscoveryFetch) {
  const response = await fetcher(url, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new ScholarlyProviderHttpError(
      response.status,
      response.headers.get("retry-after") ?? undefined,
    );
  }
  const declaredLength = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_SCHOLARLY_BODY_BYTES
  ) {
    throw new Error("Scholarly provider response exceeded the body limit.");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_SCHOLARLY_BODY_BYTES) {
      throw new Error("Scholarly provider response exceeded the body limit.");
    }
    return JSON.parse(text) as unknown;
  }
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_SCHOLARLY_BODY_BYTES) {
        throw new Error("Scholarly provider response exceeded the body limit.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return JSON.parse(text) as unknown;
}

export const semanticScholarProvider: CandidateSearchProvider = {
  id: "semantic-scholar",
  async search(query, options) {
    const fetcher = options?.fetch || fetch;
    const limit = safeLimit(options?.limit);
    const fields = [
      "title",
      "authors",
      "year",
      "abstract",
      "venue",
      "url",
      "externalIds",
      "openAccessPdf",
    ].join(",");
    const raw = (await getJson(
      `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${limit}&fields=${fields}`,
      fetcher,
    )) as { data?: unknown[] };
    return (raw.data || []).flatMap((entry): DiscoveryProviderCandidate[] => {
      if (!entry || typeof entry !== "object") return [];
      const record = entry as Record<string, any>;
      const title = normalizeWhitespace(String(record.title || ""));
      if (!title || !record.paperId) return [];
      const urls = [record.url, record.openAccessPdf?.url]
        .map((url) =>
          typeof url === "string" ? normalizeHttpURL(url) : undefined,
        )
        .filter((url): url is string => Boolean(url));
      return [
        {
          provider: "semantic-scholar",
          providerID: String(record.paperId),
          title,
          authors: authors(record.authors),
          year: typeof record.year === "number" ? record.year : undefined,
          abstract:
            typeof record.abstract === "string" ? record.abstract : undefined,
          doi:
            typeof record.externalIds?.DOI === "string"
              ? normalizeDiscoveryDOI(record.externalIds.DOI)
              : undefined,
          venueName:
            typeof record.venue === "string" ? record.venue : undefined,
          urls,
        } satisfies DiscoveryProviderCandidate,
      ];
    });
  },
};

function openAlexCandidates(entry: unknown): DiscoveryProviderCandidate[] {
  if (!entry || typeof entry !== "object") return [];
  const record = entry as Record<string, any>;
  const title = normalizeWhitespace(String(record.title || ""));
  if (!title || !record.id) return [];
  const landingPage = record.primary_location?.landing_page_url;
  const urls = [record.id, landingPage]
    .map((url) => (typeof url === "string" ? normalizeHttpURL(url) : undefined))
    .filter((url): url is string => Boolean(url));
  return [
    {
      provider: "openalex",
      providerID: String(record.id).replace(/^https:\/\/openalex\.org\//, ""),
      title,
      authors: authors(
        Array.isArray(record.authorships)
          ? record.authorships.map((value: any) => value.author)
          : [],
      ),
      year:
        typeof record.publication_year === "number"
          ? record.publication_year
          : undefined,
      doi:
        typeof record.doi === "string"
          ? normalizeDiscoveryDOI(record.doi)
          : undefined,
      venueName:
        typeof record.primary_location?.source?.display_name === "string"
          ? record.primary_location.source.display_name
          : undefined,
      urls,
      retracted: record.is_retracted === true,
    },
  ];
}

export const openAlexProvider: CandidateSearchProvider = {
  id: "openalex",
  async search(query, options) {
    const fetcher = options?.fetch || fetch;
    const limit = safeLimit(options?.limit);
    const raw = (await getJson(
      `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${limit}&mailto=${encodeURIComponent(PROVIDER_CONTACT)}`,
      fetcher,
    )) as { results?: unknown[] };
    return (raw.results || []).flatMap(openAlexCandidates);
  },
};

export const dblpProvider: CandidateSearchProvider = {
  id: "dblp",
  async search(query, options) {
    const fetcher = options?.fetch || fetch;
    const limit = safeLimit(options?.limit);
    const raw = (await getJson(
      `https://dblp.org/search/publ/api?q=${encodeURIComponent(query)}&h=${limit}&format=json`,
      fetcher,
    )) as any;
    const hits = raw?.result?.hits?.hit;
    return (Array.isArray(hits) ? hits : []).flatMap(
      (entry: any): DiscoveryProviderCandidate[] => {
        const info = entry?.info || {};
        const title = plainText(info.title);
        if (!title || !info.key) return [];
        const authorValue = info.authors?.author;
        const urls = [info.url, info.ee]
          .flatMap((url) => (Array.isArray(url) ? url : [url]))
          .map((url) =>
            typeof url === "string" ? normalizeHttpURL(url) : undefined,
          )
          .filter((url): url is string => Boolean(url));
        return [
          {
            provider: "dblp",
            providerID: String(info.key),
            title,
            authors: authors(
              Array.isArray(authorValue)
                ? authorValue
                : authorValue
                  ? [authorValue]
                  : [],
            ),
            year: /^\d{4}$/.test(String(info.year || ""))
              ? Number(info.year)
              : undefined,
            venueName: typeof info.venue === "string" ? info.venue : undefined,
            urls,
          } satisfies DiscoveryProviderCandidate,
        ];
      },
    );
  },
};

const CROSSREF_FIELDS =
  "DOI,URL,title,subtitle,author,published,container-title,updated-by";

function crossrefCandidates(record: any): DiscoveryProviderCandidate[] {
  const title = plainText(first(record?.title));
  if (!title || !record.DOI) return [];
  const dateParts = record.published?.["date-parts"]?.[0];
  const urls = [record.URL]
    .map((url) => (typeof url === "string" ? normalizeHttpURL(url) : undefined))
    .filter((url): url is string => Boolean(url));
  return [
    {
      provider: "crossref",
      providerID: String(record.DOI),
      title,
      subtitle: plainText(first(record.subtitle)) || undefined,
      authors: Array.isArray(record.author)
        ? record.author
            .map((entry: any) =>
              normalizeWhitespace(
                [entry.given, entry.family].filter(Boolean).join(" "),
              ),
            )
            .filter(Boolean)
        : [],
      year:
        Array.isArray(dateParts) && typeof dateParts[0] === "number"
          ? dateParts[0]
          : undefined,
      doi: normalizeDiscoveryDOI(String(record.DOI)),
      venueName: plainText(first(record["container-title"])) || undefined,
      urls,
      retracted:
        Array.isArray(record["updated-by"]) &&
        record["updated-by"].some((update: any) =>
          /^(?:retraction|removal|withdrawal)$/.test(update?.type),
        ),
    },
  ];
}

export const crossrefProvider: CandidateSearchProvider = {
  id: "crossref",
  async search(query, options) {
    const fetcher = options?.fetch || fetch;
    const limit = safeLimit(options?.limit);
    // Whole records carry their reference lists and can pass the body limit.
    const raw = (await getJson(
      `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(query)}&rows=${limit}&select=${CROSSREF_FIELDS}&mailto=${encodeURIComponent(PROVIDER_CONTACT)}`,
      fetcher,
    )) as any;
    const items = raw?.message?.items;
    return (Array.isArray(items) ? items : []).flatMap(crossrefCandidates);
  },
};

/** The record behind a URL, or nothing when the index does not have it. */
async function getRecord(url: string, fetcher: DiscoveryFetch) {
  try {
    return (await getJson(url, fetcher)) as any;
  } catch (error) {
    if (error instanceof ScholarlyProviderHttpError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Without a key, all users behind one network address share 100 OpenAlex
 * searches a day. Reading a record by its DOI does not use them up.
 */
export async function getOpenAlexRecord(doi: string, fetcher: DiscoveryFetch) {
  return openAlexCandidates(
    await getRecord(
      `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?mailto=${encodeURIComponent(PROVIDER_CONTACT)}`,
      fetcher,
    ),
  );
}

export async function getCrossrefRecord(doi: string, fetcher: DiscoveryFetch) {
  const raw = await getRecord(
    `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(PROVIDER_CONTACT)}`,
    fetcher,
  );
  return crossrefCandidates(raw?.message);
}

export const BUILT_IN_CANDIDATE_PROVIDERS = [
  semanticScholarProvider,
  openAlexProvider,
  dblpProvider,
  crossrefProvider,
];
