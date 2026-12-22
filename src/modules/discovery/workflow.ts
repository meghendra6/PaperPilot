import {
  isDisqualified,
  parseDiscoveryResult,
  venueAliasesOverlap,
  venueAliasKeys,
} from "./parser";
import {
  areLikelySamePaper,
  discoveryRecordKey,
  discoveryRecordURL,
  isPreprintRecordKey,
  normalizeDiscoveryTitle,
  stripSpelledOrdinalSequences,
} from "./normalize";
import {
  classifyOfficialEvidenceURL,
  fetchOpenReviewForumNotes,
  inspectOfficialEvidenceURL,
} from "./providers/officialEvidence";
import {
  crossrefProvider,
  getCrossrefRecord,
  getOpenAlexRecord,
  openAlexProvider,
} from "./providers/scholarly";
import { marksTitleAsRetracted, parseRetractedTitle } from "./retraction";
import {
  type DiscoveryFetch,
  withDiscoveryFetchTimeout,
} from "./providers/types";
import type {
  DiscoveryProviderCandidate,
  DiscoveryResult,
  PublicationEvidence,
} from "./types";

const DIRECT_TYPES = new Set<PublicationEvidence["type"]>([
  "official_proceedings",
  "official_program",
  "official_decision",
  "publisher_proceedings",
  "official_anthology",
]);

const NON_MAIN_TRACKS = [
  [/findings/i, "Findings"],
  [/workshop/i, "Workshop"],
  [/\b(?:demos?|demonstrations?)\b/i, "Demo"],
  [/industry/i, "Industry track"],
  [/shared[ -]?task/i, "Shared task"],
  [/tutorial|extended abstract|doctoral consortium/i, "Tutorial or abstract"],
] as const;

// Main-conference volumes: `-long`/`-short`, and `-main` (EMNLP 2020-2024,
// ACL 2020, NAACL 2021, EACL, AACL, COLING, LREC-COLING). The patterns start at
// the host, because anyone can write another paper's ID into a link's query.
const ACL_ANTHOLOGY_MAIN_VOLUME =
  /^https:\/\/(?:www\.)?aclanthology\.org\/(?:\d{4}\.)?(?:acl|emnlp|naacl|eacl|aacl|coling|lrec)-(?:long|short|main)\./i;
const ACL_ANTHOLOGY_CONFERENCES = new Set([
  "acl",
  "naacl",
  "emnlp",
  "eacl",
  "aacl",
  "coling",
  "lrec",
  "conll",
  "tacl",
]);
// Pre-2020 anthology IDs start with a letter for the event series.
const LEGACY_ACL_ANTHOLOGY_EVENTS: Record<string, string> = {
  P: "acl",
  N: "naacl",
  D: "emnlp",
  E: "eacl",
  C: "coling",
  K: "conll",
  Q: "tacl",
};

/** The conference series an ACL Anthology paper URL belongs to, if known. */
function aclAnthologyEvent(url: string) {
  const modern = url.match(
    /^https:\/\/(?:www\.)?aclanthology\.org\/\d{4}\.(?:findings-)?([a-z]+)[-.]/i,
  );
  if (modern) return modern[1].toLowerCase();
  const legacy = url.match(
    /^https:\/\/(?:www\.)?aclanthology\.org\/([A-Z])\d{2}-\d/,
  );
  return legacy ? LEGACY_ACL_ANTHOLOGY_EVENTS[legacy[1]] : undefined;
}

/**
 * Every ACL Anthology page names "ACL Anthology" and carries an "ACL"
 * copyright line, so a claimed ACL acronym is found on NAACL and EMNLP pages
 * too. The anthology ID in the URL names the real series.
 */
function contradictsAclAnthologyEvent(
  paper: DiscoveryResult["verifiedMain"][number],
  url: string,
) {
  const event = aclAnthologyEvent(url);
  if (!event || !ACL_ANTHOLOGY_CONFERENCES.has(event)) return false;
  return [paper.venueAcronym, paper.leadingVenueAssessment.venueAcronym].some(
    (acronym) => {
      const claimed = String(acronym || "")
        .toLowerCase()
        .replace(/[^a-z]/g, "");
      return ACL_ANTHOLOGY_CONFERENCES.has(claimed) && claimed !== event;
    },
  );
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsNormalized(haystack: string, needle: string) {
  const normalizedNeedle = normalizeDiscoveryTitle(needle);
  if (!normalizedNeedle) return false;
  const normalizedHaystack = normalizeDiscoveryTitle(haystack);
  return new RegExp(
    `(?:^| )${escapeRegExp(normalizedNeedle).replace(/ /g, " +")}(?: |$)`,
    "u",
  ).test(normalizedHaystack);
}

function titleVariants(title: string) {
  return [title, title.replace(/\([^)]*\)/g, " ")]
    .map((value) =>
      value
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim(),
    )
    .filter(
      (value, index, values) =>
        value.length >= 3 && values.indexOf(value) === index,
    );
}

function pageMatchesPaperTitle(page: string, title: string) {
  const normalizedPage = page
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return titleVariants(title).some((variant) =>
    new RegExp(
      `(?:^| )${escapeRegExp(variant).replace(/ /g, " +")}(?: |$)`,
      "u",
    ).test(normalizedPage),
  );
}

function observedVenue(
  paper: DiscoveryResult["verifiedMain"][number],
  page: string,
) {
  for (const candidate of [
    paper.venueName,
    paper.venueAcronym,
    paper.leadingVenueAssessment.venueName,
    paper.leadingVenueAssessment.venueAcronym,
  ]) {
    if (candidate && containsNormalized(page, candidate)) {
      // parseDiscoveryResult has already bound the paper metadata and the
      // per-paper assessment to one canonical plan entry. Preserve that
      // identity in reconstructed evidence instead of reintroducing a page
      // alias (for example, "ISCA 2007") that can spuriously conflict with
      // the plan's full venue name during the post-verification parse.
      return (
        paper.leadingVenueAssessment.venueName ||
        paper.leadingVenueAssessment.venueAcronym ||
        candidate
      );
    }
  }
  return undefined;
}

function hasGenericSourceAuthority(
  inspection: Awaited<ReturnType<typeof inspectOfficialEvidenceURL>>,
  paper: DiscoveryResult["verifiedMain"][number],
  authorityValidated: boolean,
) {
  const parsed = new URL(inspection.url);
  const header = `${inspection.pageTitle || ""} ${inspection.searchableText.slice(0, 800)}`;
  const venueObserved = observedVenue(paper, header);
  const structuralPath =
    /(?:^|\/)(?:program|programme|schedule|proceedings|accepted(?:-papers?)?|decisions?)(?:[/.\-_]|$)/i.test(
      parsed.pathname,
    );
  const structuralHeader =
    /\b(program|programme|schedule|proceedings|accepted papers|conference decision)\b/i.test(
      header,
    );
  return Boolean(
    venueObserved && authorityValidated && structuralPath && structuralHeader,
  );
}

function inferEvidenceType(
  inspection: Awaited<ReturnType<typeof inspectOfficialEvidenceURL>>,
): PublicationEvidence["type"] | undefined {
  const known = inspection.sourceFamily;
  if (known === "openreview") return "official_decision";
  if (known === "acl-anthology") return "official_anthology";
  if (["acm", "ieee", "springer"].includes(known)) {
    return "publisher_proceedings";
  }
  if (
    ["pmlr", "cvf", "neurips", "iclr", "ijcai", "jmlr", "usenix"].includes(
      known,
    )
  ) {
    return "official_proceedings";
  }
  if (known === "isca") return "official_program";
  const page = `${inspection.pageTitle || ""} ${inspection.searchableText}`;
  if (/\b(program|programme|schedule)\b/i.test(page)) return "official_program";
  if (
    /\b(decision|accept(?:ed|ance)?|reject(?:ed|ion)?|withdrawn?)\b/i.test(page)
  ) {
    return "official_decision";
  }
  if (/\b(proceedings|anthology)\b/i.test(page)) return "official_proceedings";
  return undefined;
}

function nonMainTrack(text: string) {
  const track = NON_MAIN_TRACKS.find(([pattern]) => pattern.test(text));
  return track && { label: track[1] as string, main: false };
}

function inferTrack(page: string, url: string) {
  const combined = `${page} ${url}`;
  const nonMain = nonMainTrack(combined);
  if (nonMain) return nonMain;
  if (
    /\bmain(?: conference| track| program| programme)?\b|\bresearch track\b|\b(?:long|short) papers?\b/i.test(
      combined,
    )
  ) {
    return { label: "Main conference", main: true };
  }
  return undefined;
}

// Sources that state the track in the paper's ID or in a field of their own.
// Only that statement counts for them; the page's prose is never searched.
const SOURCES_WITH_STATED_TRACK = new Set([
  "acl-anthology",
  "neurips",
  "iclr",
  "ijcai",
]);

const MAIN_TRACK_FIELDS: Record<string, RegExp> = {
  // NeurIPS pages name the track since volume 35. Volumes 1-34 name none and
  // hold main-conference papers only; the first dataset track has its own site.
  neurips:
    /^(?:main conference track$|advances in neural information processing systems (?:\d|[12]\d|3[0-4])\b)/i,
  iclr: /^conference$/i,
  ijcai: /^main track$/i,
};

function statedTrack(inspection: EvidenceInspection) {
  const field = inspection.trackField || "";
  if (
    ACL_ANTHOLOGY_MAIN_VOLUME.test(inspection.url) ||
    MAIN_TRACK_FIELDS[inspection.sourceFamily]?.test(field)
  ) {
    return { label: "Main conference", main: true };
  }
  return nonMainTrack(`${field} ${inspection.url}`);
}

/** One pattern per spelling of the title, tolerant of punctuation and spaces. */
function titlePatterns(title: string) {
  return titleVariants(title).map(
    (variant) =>
      `(?<![\\p{L}\\p{N}])${variant
        .split(" ")
        .map(escapeRegExp)
        .join("[^\\p{L}\\p{N}]+")}(?![\\p{L}\\p{N}])`,
  );
}

/**
 * Blanks every copy of the title with spaces, so offsets into the page stay
 * valid while the title's own words can no longer look like a track.
 */
function maskTitle(page: string, title: string) {
  return titlePatterns(title).reduce(
    (text, pattern) =>
      text.replace(new RegExp(pattern, "giu"), (match) =>
        " ".repeat(match.length),
      ),
    page,
  );
}

// Characters before a title that still belong to its entry on the page.
const ENTRY_LEAD_CHARS = 120;

function titleMatches(page: string, title: string) {
  const words = title
    .toLocaleLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.slice(0, 6);
  if (!words?.length) return [];
  return [
    ...page.matchAll(
      new RegExp(words.map(escapeRegExp).join("[^\\p{L}\\p{N}]+"), "giu"),
    ),
  ];
}

/**
 * Track labels that a program prints as part of the title. "(Demo)" states the
 * track. A short part such as "Tutorial: ..." or "...: Workshop Overview" can
 * also be a subtitle, so it only speaks against the main track.
 */
function titleTrackLabels(title: string) {
  const isShort = (part: string) => part.trim().split(/\s+/).length <= 3;
  const bracketed = [...title.matchAll(/[([]([^)\]]*)[)\]]/g)].map(
    ([, part]) => part,
  );
  const parts = title.split(/\s*[:\u2014]\s*|\s+[\u2013-]\s+/);
  return {
    stated: bracketed.filter(isShort).map(nonMainTrack).find(Boolean),
    possible:
      parts.length > 1 &&
      [parts[0], parts[parts.length - 1]]
        .filter(isShort)
        .some((part) =>
          NON_MAIN_TRACKS.some(([pattern]) => part.search(pattern) === 0),
        ),
  };
}

function inferEntryBoundTrack(params: {
  page: string;
  entryContext: string;
  titleIndex: number;
  title: string;
  url: string;
}) {
  const index = params.titleIndex;
  const page = maskTitle(params.page, params.title);
  // Some sites name the page file after the title.
  const url = titleMatches(params.url, params.title).length
    ? new URL(".", params.url).href
    : params.url;
  const entryStart = Math.max(0, index - ENTRY_LEAD_CHARS);
  const beforeTitle = page.slice(entryStart, index);
  const afterTitle = page
    .slice(index, entryStart + params.entryContext.length)
    .split(ABSTRACT_HEADING)[0];
  const local = inferTrack(`${beforeTitle} ${afterTitle}`, url);
  if (local?.main === false) return local;
  const titleLabels = titleTrackLabels(params.title);
  if (titleLabels.stated) return titleLabels.stated;

  const explicitEntryTrack =
    /\b(?:track|category|program(?:me)? entry)\s*[:—-]\s*(?:main(?: conference)?|research|technical)(?: track| program(?:me)?)?\b/i.test(
      afterTitle,
    );
  if (explicitEntryTrack) return { label: "Main conference", main: true };

  const prefix = page.slice(0, index);
  const trackScopePattern =
    /\b(main|technical) (?:conference )?(?:program|programme)|\b(?:workshop|findings|demo(?:nstration)?|industry track|shared[ -]?task|tutorial|doctoral consortium)\b/gi;
  let nearestTrackScope = "";
  for (const match of prefix.matchAll(trackScopePattern)) {
    nearestTrackScope = match[0];
  }
  const scoped = inferTrack(nearestTrackScope, url);
  if (scoped?.main === false) return scoped;

  const sessionPattern = /\bsession\s+[\w.-]+/gi;
  let nearestSession = "";
  for (const match of prefix.matchAll(sessionPattern))
    nearestSession = match[0];

  const headerMain =
    /\b(main|technical) (?:conference )?(?:program|programme)\b/i.test(
      page.slice(0, 800),
    );
  const nearestScopeIndex = prefix.lastIndexOf(nearestTrackScope);
  const nearestSessionIndex = prefix.lastIndexOf(nearestSession);
  if (
    nearestSession &&
    headerMain &&
    !titleLabels.possible &&
    scoped?.main === true &&
    nearestScopeIndex >= 0 &&
    nearestSessionIndex > nearestScopeIndex &&
    index - nearestSessionIndex <= 800
  ) {
    return { label: "Main program", main: true };
  }
  // "Oral", "poster" and "spotlight" are no evidence here: proceedings pages use
  // the words in abstracts and menus, and some venues print posters separately.
  return undefined;
}

const RETRACTED = "Retracted or withdrawn";

/** Whether the page that the agent cites for a paper marks it as retracted. */
function isRetractedOnPage(
  paper: DiscoveryResult["verifiedMain"][number],
  inspection: EvidenceInspection,
) {
  const { pageTitle = "", searchableText, sourceFamily } = inspection;
  if (
    inspection.hasRetractionNotice &&
    pageMatchesPaperTitle(pageTitle, paper.title)
  ) {
    return true;
  }
  // Any user can write in an OpenReview forum, but not in its title.
  const page =
    sourceFamily === "openreview"
      ? pageTitle
      : `${pageTitle} | ${searchableText}`;
  return titlePatterns(paper.title).some((pattern) =>
    marksTitleAsRetracted(page, pattern),
  );
}

const ABSTRACT_HEADING = /(?<!extended )\babstract\b/i;

function inferDecision(context: string, titleOffset: number) {
  // The identity window holds the paper's own title and abstract, where
  // "rejection" or "withdrawal" is often the subject (rejection sampling,
  // learning to reject, studies of retracted papers). Only an explicit status
  // label or retraction notice counts as a negative decision. In the abstract
  // only a sentence that starts with "This paper has been ..." is a notice.
  const lead = context.slice(0, titleOffset);
  const [entry] = context.slice(titleOffset).split(ABSTRACT_HEADING);
  const beforeAbstract = lead + entry;
  if (
    /\b(?:decision|status)\s*[:\u2013\u2014-]\s*(?:reject(?:ed|ion)?|withdrawn?|retracted?)\b/i.test(
      beforeAbstract,
    ) ||
    /\b(?:this|the) (?:paper|article|work) (?:has been|was|is) (?:retracted|withdrawn)\b/i.test(
      beforeAbstract,
    ) ||
    /(?:^abstract\W*|[.!?] )this (?:paper|article|work) (?:has been|was|is) (?:retracted|withdrawn)\b/i.test(
      context.slice(beforeAbstract.length),
    )
  ) {
    return { label: "Rejected or withdrawn", accepted: false };
  }
  if (
    /\b(accept(?:ed|ance)?|published|archival proceedings)\b/i.test(context)
  ) {
    return { label: "Accepted or published", accepted: true };
  }
  return undefined;
}

export interface OpenReviewOfficialStatus {
  decision?: { label: string; accepted: boolean };
  track?: { label: string; main: boolean };
  /** The venue ID says that the submission has no decision yet. */
  pending: boolean;
  reviewsAvailable: boolean;
  officialVenueText: string;
  officialVenueFieldText: string;
  submissionTitle?: string;
  submissionAuthors: string[];
}

function openReviewForumID(url: string) {
  try {
    if (classifyOfficialEvidenceURL(url)?.id !== "openreview") {
      return undefined;
    }
    const parsed = new URL(url);
    if (parsed.pathname !== "/forum") return undefined;
    return parsed.searchParams.get("id") || undefined;
  } catch {
    return undefined;
  }
}

const GENERIC_VENUE_WORDS = new Set([
  "annual",
  "association",
  "bulletin",
  "colloquium",
  "conference",
  "congress",
  "forum",
  "international",
  "journal",
  "letters",
  "magazine",
  "meeting",
  "proceedings",
  "review",
  "reviews",
  "seminar",
  "society",
  "summit",
  "symposium",
  "transactions",
  "workshop",
]);

const VENUE_CONTEXT_WORDS = new Set([
  "a",
  "an",
  "and",
  "accept",
  "accepted",
  "acceptance",
  "at",
  "camera",
  "decision",
  "for",
  "in",
  "main",
  "notable",
  "of",
  "on",
  "oral",
  "poster",
  "ready",
  "reject",
  "rejected",
  "spotlight",
  "submitted",
  "the",
  "to",
  "track",
  "withdrawn",
]);

// Words that name the kind of venue. A disagreement here (conference vs
// symposium) always means a different venue, regardless of shared modifiers
// such as "international".
const VENUE_TYPE_WORDS = new Set([
  "bulletin",
  "colloquium",
  "conference",
  "congress",
  "forum",
  "journal",
  "letters",
  "magazine",
  "meeting",
  "seminar",
  "summit",
  "symposium",
  "transactions",
  "workshop",
]);

const VENUE_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "at",
  "for",
  "in",
  "of",
  "on",
  "the",
  "to",
]);

function normalizedVenueWords(text: string) {
  return normalizeDiscoveryTitle(
    // Only acronym-shaped parentheticals (single token, two or more capital
    // letters) become acronym keys instead of name words. Descriptive
    // parentheticals such as "(Security)" stay distinctive name words so
    // they can still conflict with a different official parenthetical.
    text.replace(/\(([^)]*)\)/g, (fullMatch, inner: string) => {
      const trimmed = inner.trim();
      return /^[A-Za-z0-9]{2,12}$/.test(trimmed) &&
        trimmed.replace(/[^A-Z]/g, "").length >= 2
        ? " "
        : ` ${trimmed} `;
    }),
  )
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/\b\d+(?:st|nd|rd|th)\b/g, " ")
    .split(" ")
    .filter(Boolean);
}

function significantVenueWords(text: string) {
  return stripSpelledOrdinalSequences(normalizedVenueWords(text)).filter(
    (word) =>
      word.length >= 3 &&
      !/^\d+$/.test(word) &&
      !GENERIC_VENUE_WORDS.has(word) &&
      !VENUE_CONTEXT_WORDS.has(word),
  );
}

function venueTypeWords(text: string) {
  return new Set(
    normalizedVenueWords(text).filter((word) => VENUE_TYPE_WORDS.has(word)),
  );
}

function venueNameInitials(value: string) {
  return stripSpelledOrdinalSequences(
    normalizedVenueWords(value).filter((word) => !VENUE_STOPWORDS.has(word)),
  )
    .map((word) => word[0])
    .join("");
}

// Acronym-style keys a claimed venue may legitimately present: an explicit
// acronym, a parenthetical acronym, a distinctive single-word name, the
// compact join of a multi-word name, and initials derived over the full name
// including the venue-type word (so "International Conference on Learning
// Representations" yields "iclr").
function claimAcronymKeys(venue: {
  venueName?: string;
  venueAcronym?: string;
}) {
  const keys = new Set<string>();
  for (const value of [venue.venueName, venue.venueAcronym]) {
    if (!value) continue;
    for (const parenthetical of value.matchAll(/\(([A-Za-z0-9]{2,12})\)/g)) {
      if (parenthetical[1].length >= 3) {
        keys.add(parenthetical[1].toLowerCase());
      }
    }
    const words = normalizedVenueWords(value);
    if (words.length === 1 && significantVenueWords(value).length === 1) {
      keys.add(words[0]);
    }
    if (words.length >= 2) {
      const meaningful = stripSpelledOrdinalSequences(
        words.filter((word) => !VENUE_STOPWORDS.has(word)),
      );
      const compact = meaningful.join("");
      if (compact.length >= 6) keys.add(compact);
      const initials = meaningful.map((word) => word[0]).join("");
      if (initials.length >= 3) keys.add(initials);
    }
  }
  return keys;
}

// Venue agreement is meaning-level, not substring-level. The official
// submission venue field is the human-readable name; venueid and invitation
// ids are registrar-controlled tokens. A claim binds when (1) its venue-type
// word does not contradict the official field, (2) the distinctive words of
// both names cover each other, or (3) an acronym-style claim key equals a
// registrar-controlled official token — but two distinctive multi-word names
// that fail mutual coverage are different venues and can never be bridged by
// shared initials.
function officialVenueAgreement(
  paper: DiscoveryResult["verifiedMain"][number],
  status: OpenReviewOfficialStatus,
): { kind: "name" | "acronym"; label: string } | undefined {
  const fieldWords = new Set(
    normalizedVenueWords(status.officialVenueFieldText),
  );
  const officialSignificant = significantVenueWords(
    status.officialVenueFieldText,
  );
  const officialTypes = venueTypeWords(status.officialVenueFieldText);
  const officialTokens = new Set(
    normalizedVenueWords(status.officialVenueText).filter(
      (word) =>
        word.length >= 3 &&
        !/^\d+$/.test(word) &&
        !GENERIC_VENUE_WORDS.has(word) &&
        !VENUE_CONTEXT_WORDS.has(word),
    ),
  );
  const valueAgrees = (value: string) => {
    const words = new Set(normalizedVenueWords(value));
    const significant = [...new Set(significantVenueWords(value))];
    return (
      significant.length > 0 &&
      officialSignificant.length > 0 &&
      officialSignificant.every((word) => words.has(word)) &&
      significant.every((word) => fieldWords.has(word))
    );
  };
  // An unverifiable multi-word claimed name poisons the whole claim when the
  // official field spells out a different distinctive name, or when the
  // claimed name's own initials do not correspond to any registrar-controlled
  // token — an acronym can never rescue such a name.
  const valueContradicts = (value: string) => {
    if ([...new Set(significantVenueWords(value))].length < 2) return false;
    if (valueAgrees(value)) return false;
    if (officialSignificant.length >= 2) return true;
    const initials = venueNameInitials(value);
    return initials.length < 3 || !officialTokens.has(initials);
  };
  const sources = [
    { venueName: paper.venueName, venueAcronym: paper.venueAcronym },
    {
      venueName: paper.leadingVenueAssessment.venueName,
      venueAcronym: paper.leadingVenueAssessment.venueAcronym,
    },
  ].filter((venue) => venue.venueName || venue.venueAcronym);
  // One contradicted source poisons the whole claim: a correct assessment
  // must not rescue conflicting paper metadata, and vice versa.
  for (const venue of sources) {
    const claimTypes = venueTypeWords(venue.venueName || "");
    if (
      claimTypes.size &&
      officialTypes.size &&
      [...claimTypes].every((word) => !officialTypes.has(word))
    ) {
      return undefined;
    }
    const values = [venue.venueName, venue.venueAcronym].filter(
      (value): value is string => Boolean(value),
    );
    if (values.some(valueContradicts)) return undefined;
  }
  for (const venue of sources) {
    const agreedValue = [venue.venueName, venue.venueAcronym]
      .filter((value): value is string => Boolean(value))
      .find(valueAgrees);
    if (agreedValue) return { kind: "name", label: agreedValue };
  }
  for (const venue of sources) {
    const matched = [...claimAcronymKeys(venue)].find((key) =>
      officialTokens.has(key),
    );
    if (matched) {
      // Acronym-only agreement records the registrar token that actually
      // matched, never an unverified full-name expansion.
      const rawAcronym = [
        venue.venueAcronym,
        paper.venueAcronym,
        paper.leadingVenueAssessment.venueAcronym,
      ].find(
        (value) =>
          value && normalizeDiscoveryTitle(value).replace(/ /g, "") === matched,
      );
      return { kind: "acronym", label: rawAcronym || matched.toUpperCase() };
    }
  }
  return undefined;
}

function noteInvitations(note: unknown): string[] {
  if (!note || typeof note !== "object") return [];
  const record = note as Record<string, unknown>;
  return [
    ...(typeof record.invitation === "string" ? [record.invitation] : []),
    ...(Array.isArray(record.invitations)
      ? record.invitations.filter(
          (value): value is string => typeof value === "string",
        )
      : []),
  ];
}

function noteContentList(note: unknown, key: string): string[] {
  if (!note || typeof note !== "object") return [];
  const content = (note as Record<string, unknown>).content;
  if (!content || typeof content !== "object") return [];
  let raw = (content as Record<string, unknown>)[key];
  if (raw && typeof raw === "object" && "value" in raw) {
    raw = (raw as Record<string, unknown>).value;
  }
  if (typeof raw === "string") return [raw];
  return Array.isArray(raw)
    ? raw.filter((value): value is string => typeof value === "string")
    : [];
}

function noteContentValue(note: unknown, key: string) {
  if (!note || typeof note !== "object") return undefined;
  const content = (note as Record<string, unknown>).content;
  if (!content || typeof content !== "object") return undefined;
  const raw = (content as Record<string, unknown>)[key];
  if (typeof raw === "string") return raw;
  if (
    raw &&
    typeof raw === "object" &&
    typeof (raw as Record<string, unknown>).value === "string"
  ) {
    return (raw as Record<string, unknown>).value as string;
  }
  return undefined;
}

const SEPARATE_TRACK = "Separate track";

/**
 * A track beside the main one, named in the venue or in its ID, such as
 * "NeurIPS.cc/2024/Datasets_and_Benchmarks_Track". It has posters of its own.
 */
function hasSeparateTrack(surface: string) {
  const words = surface.replace(/_/g, " ");
  return (
    /\bdatasets? (?:and|&) benchmarks?\b/i.test(words) ||
    /\btracks?\b/i.test(
      words.replace(
        /\b(?:main|research|technical)(?: conference)? track\b/gi,
        " ",
      ),
    )
  );
}

// Forum text is writable by any OpenReview user, so decision and track are
// derived only from API notes whose invitation names OpenReview itself
// controls, never from prose on the rendered page.
export function deriveOpenReviewOfficialStatus(
  notes: unknown[],
  forumID: string,
): OpenReviewOfficialStatus {
  const forumNotes = notes.filter((note) => {
    if (!note || typeof note !== "object") return false;
    const record = note as Record<string, unknown>;
    return record.forum === forumID || record.id === forumID;
  });
  const decisionNote = forumNotes.find((note) =>
    noteInvitations(note).some((invitation) =>
      /\/-\/decision$/i.test(invitation),
    ),
  );
  const decisionText = [
    noteContentValue(decisionNote, "decision"),
    noteContentValue(decisionNote, "recommendation"),
  ]
    .filter(Boolean)
    .join(" ");
  const submission = forumNotes.find(
    (note) => (note as Record<string, unknown>).id === forumID,
  );
  // The venue field is the human-readable name and drives name agreement;
  // venueid is a registrar-controlled identifier and belongs to the token
  // surface alongside invitation ids.
  const venueFieldText = noteContentValue(submission, "venue") || "";
  const venueIDText = noteContentValue(submission, "venueid") || "";
  const venueText = [venueFieldText, venueIDText].filter(Boolean).join(" ");
  const rejected =
    /reject|withdraw/i.test(decisionText) ||
    /rejected|withdraw|retracted/i.test(venueText);
  const accepted = !rejected && /accept/i.test(decisionText);
  const trackSurface = `${decisionText} ${venueText}`;
  const nonMain =
    nonMainTrack(trackSurface) ||
    (hasSeparateTrack(trackSurface)
      ? { label: SEPARATE_TRACK, main: false }
      : undefined);
  const trackLabel = trackSurface.match(
    /\b(oral|poster|spotlight|main(?: conference| track)?)\b/i,
  )?.[1];
  return {
    decision: rejected
      ? { label: "Rejected or withdrawn", accepted: false }
      : accepted
        ? { label: "Accepted", accepted: true }
        : undefined,
    // A bare acceptance without an explicit main-program marker stays
    // track-unknown; only an official oral/poster/spotlight/main label may
    // claim the main track.
    track:
      nonMain ||
      (accepted && trackLabel ? { label: trackLabel, main: true } : undefined),
    pending:
      !rejected &&
      !accepted &&
      /\/(?:submission|submitted|under_review|decision_pending)$/i.test(
        venueIDText,
      ),
    reviewsAvailable: forumNotes.some((note) =>
      noteInvitations(note).some((invitation) =>
        /\/-\/official_review$/i.test(invitation),
      ),
    ),
    submissionTitle: noteContentValue(submission, "title"),
    submissionAuthors: noteContentList(submission, "authors"),
    // Legacy API v1 submissions often carry the venue only in the invitation
    // id (for example "ICLR.cc/2017/conference/-/submission"), so venueid and
    // invitations join the official token surface.
    officialVenueText: [
      venueFieldText,
      venueIDText,
      decisionText,
      ...noteInvitations(submission),
      ...noteInvitations(decisionNote),
    ]
      .filter(Boolean)
      .join(" ")
      .trim(),
    officialVenueFieldText: venueFieldText,
  };
}

function authorIdentityKeys(authors: string[]) {
  return authors
    .map((author) => {
      const words = normalizeDiscoveryTitle(author).split(" ").filter(Boolean);
      return words.at(-1) || "";
    })
    .filter((key) => key.length >= 3);
}

function paperIdentityContext(
  page: string,
  paper: DiscoveryResult["verifiedMain"][number],
  editionContext: string,
) {
  if (!pageMatchesPaperTitle(page, paper.title)) return undefined;
  const matches = titleMatches(page, paper.title);
  const authorKeys = authorIdentityKeys(paper.authors);
  if (!authorKeys.length && !paper.doi) return undefined;
  const requiredMatches = Math.min(2, authorKeys.length);
  for (let matchIndex = 0; matchIndex < matches.length; matchIndex += 1) {
    const match = matches[matchIndex];
    const index = match.index ?? -1;
    if (index < 0) continue;
    const nextMatchIndex = matches[matchIndex + 1]?.index ?? page.length;
    const nextTitleIndex =
      nextMatchIndex - index > match[0].length + 80
        ? nextMatchIndex
        : page.length;
    const context = page.slice(
      Math.max(0, index - ENTRY_LEAD_CHARS),
      Math.min(nextTitleIndex, index + match[0].length + 600),
    );
    const normalizedContext = normalizeDiscoveryTitle(context);
    const normalizedRaw = context.toLowerCase();
    const normalizedDOI = paper.doi
      ? paper.doi.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      : undefined;
    if (
      normalizedDOI &&
      new RegExp(
        `(?:doi\\s*[:/]\\s*|doi\\.org/)${normalizedDOI}(?=$|[\\s<>"'])`,
        "i",
      ).test(normalizedRaw)
    ) {
      return { context, index };
    }
    // A claimed DOI binds identity only when the official page itself shows
    // that DOI. Without on-page DOI corroboration, author evidence is
    // required, so an authorless row cannot ride a copied DOI through the
    // title/year path.
    if (!authorKeys.length) continue;
    if (!paper.year) {
      continue;
    }
    const yearPattern = new RegExp(`\\b${paper.year}\\b`);
    if (
      !yearPattern.test(normalizedContext) &&
      !yearPattern.test(normalizeDiscoveryTitle(editionContext))
    )
      continue;
    const observedMatches = authorKeys.filter((key) =>
      new RegExp(`(?:^| )${escapeRegExp(key)}(?: |$)`, "u").test(
        normalizedContext,
      ),
    ).length;
    if (observedMatches >= requiredMatches) return { context, index };
  }
  return undefined;
}

// Identity fields recovered from the OpenReview registrar API when the human
// page is challenge-gated. They are checked field-by-field: a flattened text
// surface would let venue words satisfy the author match or let title/URL
// digits satisfy the edition-year match.
export interface RegistrarIdentityRecord {
  title: string;
  authors: string[];
  editionSurface: string;
}

export type EvidenceInspection = Awaited<
  ReturnType<typeof inspectOfficialEvidenceURL>
> & {
  registrarIdentity?: RegistrarIdentityRecord;
};

const GENERATIONAL_NAME_SUFFIXES = new Set([
  "jr",
  "sr",
  "ii",
  "iii",
  "iv",
  "v",
  "vi",
  "vii",
  "viii",
]);

// Registrar author fields are structured, so names compare field-by-field.
// Tokens split on whitespace before normalization, so intra-name punctuation
// ("O'Connor") and diacritics ("García") keep each token whole, and short
// surnames such as "Li" stay significant.
function normalizedAuthorTokens(author: string) {
  return author
    .split(/\s+/)
    .map((token) =>
      token
        .normalize("NFKD")
        .replace(/\p{M}+/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ""),
    )
    .filter(Boolean);
}

function registrarAuthorIdentity(author: string) {
  const tokens = normalizedAuthorTokens(author);
  while (
    tokens.length > 1 &&
    GENERATIONAL_NAME_SUFFIXES.has(tokens[tokens.length - 1])
  ) {
    tokens.pop();
  }
  return { surname: tokens.at(-1) || "", given: tokens.slice(0, -1) };
}

// Given names must not contradict: an initial may stand for a full name, and
// a missing given name matches anything, but "Alice" is not "Bob".
function givenNamesCompatible(left: string[], right: string[]) {
  if (!left.length || !right.length) return true;
  return left[0].startsWith(right[0]) || right[0].startsWith(left[0]);
}

function registrarIdentityConfirms(
  paper: DiscoveryResult["verifiedMain"][number],
  registrar: RegistrarIdentityRecord,
) {
  if (!pageMatchesPaperTitle(registrar.title, paper.title)) return false;
  const claimedIdentities = paper.authors
    .map(registrarAuthorIdentity)
    .filter((identity) => identity.surname);
  const registrarIdentities = registrar.authors
    .map(registrarAuthorIdentity)
    .filter((identity) => identity.surname);
  if (!claimedIdentities.length || !registrarIdentities.length) return false;
  // Each claimed author consumes one registrar author entry, so a duplicated
  // claimed surname cannot count twice against a single registrar author
  // while two genuine same-surname authors still match. The threshold uses
  // the claimed author count, so unusable names cannot lower the bar. The
  // assignment is a maximum bipartite matching (augmenting paths), so a valid
  // pairing cannot be lost to registrar ordering when an initial is
  // compatible with several full names.
  const compatible = claimedIdentities.map((claimed) =>
    registrarIdentities.flatMap((candidate, registrarIndex) =>
      candidate.surname === claimed.surname &&
      givenNamesCompatible(claimed.given, candidate.given)
        ? [registrarIndex]
        : [],
    ),
  );
  const assignedClaim = new Array<number>(registrarIdentities.length).fill(-1);
  const assign = (claimIndex: number, visited: Set<number>): boolean => {
    for (const registrarIndex of compatible[claimIndex]) {
      if (visited.has(registrarIndex)) continue;
      visited.add(registrarIndex);
      if (
        assignedClaim[registrarIndex] === -1 ||
        assign(assignedClaim[registrarIndex], visited)
      ) {
        assignedClaim[registrarIndex] = claimIndex;
        return true;
      }
    }
    return false;
  };
  const requiredMatches = Math.min(2, paper.authors.length);
  let observedMatches = 0;
  for (
    let claimIndex = 0;
    claimIndex < claimedIdentities.length;
    claimIndex += 1
  ) {
    if (assign(claimIndex, new Set())) observedMatches += 1;
  }
  if (observedMatches < requiredMatches) return false;
  if (!paper.year) return false;
  return new RegExp(`\\b${paper.year}\\b`).test(
    normalizeDiscoveryTitle(registrar.editionSurface),
  );
}

export function reconstructOfficialEvidence(
  paper: DiscoveryResult["verifiedMain"][number],
  inspection: EvidenceInspection,
  options: {
    authorityValidated?: boolean;
    openReviewStatus?: OpenReviewOfficialStatus;
  } = {},
): PublicationEvidence | undefined {
  if (!inspection.bodyInspected) return undefined;
  const page = [inspection.pageTitle, inspection.searchableText]
    .filter(Boolean)
    .join(" ");
  const source = {
    sourceName:
      inspection.sourceFamily === "generic-official-web"
        ? `Official source (${inspection.hostname})`
        : inspection.sourceFamily,
    url: inspection.url,
    observedTitle: paper.title,
    checkedAt: inspection.checkedAt,
  };
  // A page can always speak against its paper: a wrong rejection hides one
  // paper, but a missed one would present a retracted paper as published.
  const rejection = (observedDecision: string): PublicationEvidence => ({
    ...source,
    type: inferEvidenceType(inspection) || "official_decision",
    observedDecision,
    supports: ["identity"],
  });
  if (isRetractedOnPage(paper, inspection)) return rejection(RETRACTED);
  let identity: ReturnType<typeof paperIdentityContext>;
  if (inspection.registrarIdentity) {
    if (!registrarIdentityConfirms(paper, inspection.registrarIdentity)) {
      return undefined;
    }
  } else {
    const primaryTitleSurface =
      inspection.sourceFamily !== "generic-official-web" &&
      // These families set a fixed site <title>; the paper title is in the body.
      !["openreview", "isca", "cvf"].includes(inspection.sourceFamily)
        ? inspection.pageTitle || ""
        : page;
    if (
      primaryTitleSurface &&
      !pageMatchesPaperTitle(primaryTitleSurface, paper.title)
    ) {
      return undefined;
    }
    // A year or DOI in the query is the link's own text, not the site's.
    const [address] = inspection.url.split("?");
    identity = paperIdentityContext(
      `${page} ${address}`,
      paper,
      `${inspection.pageTitle || ""} ${address}`,
    );
    if (!identity) return undefined;
  }
  // identity is only absent on the registrar path, which is openreview-only,
  // so the non-openreview branches below always see a resolved context.
  const context = identity?.context ?? "";
  const decision =
    inspection.sourceFamily === "openreview"
      ? options.openReviewStatus?.decision
      : inferDecision(
          context,
          Math.min(identity?.index ?? 0, ENTRY_LEAD_CHARS),
        );
  if (inspection.sourceFamily !== "openreview" && decision?.accepted === false)
    return rejection(decision.label);
  const statusClaims =
    inspection.sourceFamily === "openreview"
      ? options.openReviewStatus &&
        Boolean(
          options.openReviewStatus.decision || options.openReviewStatus.track,
        )
        ? options.openReviewStatus
        : undefined
      : undefined;
  // A venue-bearing claim must be corroborated on the inspected paper page.
  // When an official OpenReview decision or track is in play, only the
  // official API venue surface may corroborate it: forum prose is writable by
  // any user and cannot vouch for the venue behind an acceptance. When only
  // the acronym could be verified, the evidence records the verified acronym
  // rather than endorsing an unverified full-name expansion.
  const venue = statusClaims
    ? officialVenueAgreement(paper, statusClaims)?.label
    : observedVenue(paper, page);
  if ((paper.venueName || paper.venueAcronym) && !venue) return undefined;
  if (
    inspection.sourceFamily === "acl-anthology" &&
    contradictsAclAnthologyEvent(paper, inspection.url)
  )
    return undefined;
  const type = inferEvidenceType(inspection);
  if (!type) return undefined;
  if (
    inspection.sourceFamily === "generic-official-web" &&
    !hasGenericSourceAuthority(
      inspection,
      paper,
      options.authorityValidated === true,
    )
  ) {
    return undefined;
  }
  if (
    inspection.sourceFamily === "generic-official-web" &&
    type === "official_decision"
  ) {
    // Open-world verification is supported through venue-owned programs and
    // proceedings. A generic prose acceptance claim is not an official
    // decision surface and remains ambiguous.
    return undefined;
  }
  const openReviewStatus =
    inspection.sourceFamily === "openreview"
      ? options.openReviewStatus
      : undefined;
  const resolvedTrack =
    inspection.sourceFamily === "openreview"
      ? openReviewStatus?.track
      : SOURCES_WITH_STATED_TRACK.has(inspection.sourceFamily)
        ? statedTrack(inspection)
        : inferEntryBoundTrack({
            page,
            entryContext: context,
            titleIndex: identity?.index ?? 0,
            title: paper.title,
            url: inspection.url,
          });
  const supports: PublicationEvidence["supports"] = ["identity"];
  if (
    decision?.accepted ||
    [
      "official_proceedings",
      "publisher_proceedings",
      "official_anthology",
    ].includes(type)
  ) {
    supports.push("published");
  }
  if (
    decision?.accepted ||
    (type === "official_program" && resolvedTrack?.main === true)
  ) {
    supports.push("accepted");
  }
  if (resolvedTrack?.main) supports.push("main_track");
  if (
    inspection.sourceFamily === "openreview" &&
    openReviewStatus?.reviewsAvailable
  ) {
    supports.push("reviews_available");
  }
  return {
    ...source,
    type,
    observedVenue: venue,
    observedTrack: resolvedTrack?.label,
    observedDecision:
      decision?.label ||
      (type === "official_program" && resolvedTrack?.main === true
        ? "Listed in official program"
        : undefined),
    supports,
  };
}

/**
 * Links to the records that both the agent and the provider name. They are
 * built from the provider's record, never copied from the agent.
 */
function sharedRecordURLs(
  paper: DiscoveryResult["verifiedMain"][number],
  candidate: DiscoveryProviderCandidate,
) {
  const recordsByKey = (source: { urls: string[]; doi?: string }) =>
    new Map(
      [
        ...source.urls,
        ...(source.doi ? [`https://doi.org/${source.doi}`] : []),
      ].map((url) => [discoveryRecordKey(url), url] as const),
    );
  const provided = recordsByKey(candidate);
  return [...recordsByKey(paper).keys()].flatMap((key) => {
    const url = key && provided.get(key);
    return url ? [discoveryRecordURL(key) || url] : [];
  });
}

const PREPRINT_SERVER =
  /\b(?:arxiv|biorxiv|medrxiv|ssrn|corr|preprints?|research square|zenodo)\b/i;

/** Whether an index record and the agent's paper are the same work. */
function isRecordOf(
  paper: DiscoveryResult["verifiedMain"][number],
  record: DiscoveryProviderCandidate,
) {
  const titles = [
    record.title,
    ...(record.subtitle ? [`${record.title}: ${record.subtitle}`] : []),
  ];
  // The DOI of a preprint names only one version of the paper.
  const versions = [
    paper,
    ...(paper.doi && isPreprintRecordKey(paper.doi)
      ? [{ ...paper, doi: undefined }]
      : []),
  ];
  return versions.some((version) =>
    titles.some((title) =>
      areLikelySamePaper(version, { ...record, title, providerIDs: {} }),
    ),
  );
}

function indexRecords(
  paper: DiscoveryResult["verifiedMain"][number],
  candidates: DiscoveryProviderCandidate[],
) {
  return candidates.filter(
    (candidate) =>
      isRecordOf(paper, candidate) &&
      (Boolean(paper.authors.length && candidate.authors.length) ||
        Boolean(paper.doi && paper.doi === candidate.doi)),
  );
}

function indexSource(
  paper: DiscoveryResult["verifiedMain"][number],
  record: DiscoveryProviderCandidate,
) {
  const recordKey =
    record.doi && discoveryRecordKey(`https://doi.org/${record.doi}`);
  const url =
    (recordKey && discoveryRecordURL(recordKey)) ||
    record.urls.at(-1) ||
    paper.urls[0];
  return (
    url && {
      type: "scholarly_index" as const,
      sourceName: `Live scholarly provider: ${record.provider}`,
      url,
      observedTitle: paper.title,
      checkedAt: new Date().toISOString(),
    }
  );
}

function namesClaimedVenue(
  paper: DiscoveryResult["verifiedMain"][number],
  { venueName }: DiscoveryProviderCandidate,
) {
  if (!venueName || PREPRINT_SERVER.test(venueName)) return false;
  const claimed = new Set([
    ...venueAliasKeys(paper),
    ...venueAliasKeys(paper.leadingVenueAssessment),
  ]);
  return venueAliasesOverlap(claimed, venueAliasKeys({ venueName }));
}

/** A record that marks the paper as retracted, or the notice of a retraction. */
function indexRetraction(
  paper: DiscoveryResult["verifiedMain"][number],
  candidates: DiscoveryProviderCandidate[],
): PublicationEvidence | undefined {
  // Publishers withdraw an accidental second copy of a sound paper. The copy
  // has the same title and authors, but a DOI of its own.
  const sound = candidates.find(
    (candidate) =>
      candidate.doi &&
      candidate.retracted === false &&
      !parseRetractedTitle(candidate.title) &&
      namesClaimedVenue(paper, candidate) &&
      isRecordOf(paper, candidate),
  );
  const record = candidates.find((candidate) => {
    const marked = parseRetractedTitle(candidate.title);
    if (!candidate.retracted && !marked) return false;
    if (
      sound &&
      !marked?.isNotice &&
      candidate.doi &&
      candidate.doi !== sound.doi
    )
      return false;
    return isRecordOf(paper, {
      ...candidate,
      title: marked?.title ?? candidate.title,
      // A notice has its own DOI and a later year.
      ...(marked?.isNotice ? { year: paper.year, doi: paper.doi } : {}),
    });
  });
  const source = record && indexSource(paper, record);
  return source
    ? { ...source, observedDecision: RETRACTED, supports: ["identity"] }
    : undefined;
}

/**
 * What a bibliographic index says about a paper that no official page
 * confirmed. A matching record shows that the paper exists. It counts as
 * published only when the index names the claimed venue, and never as main.
 * When no index that reports retractions answered, the paper may be retracted,
 * so it does not count as published either.
 */
function indexEvidence(
  paper: DiscoveryResult["verifiedMain"][number],
  candidates: DiscoveryProviderCandidate[],
  retractionsChecked = true,
): PublicationEvidence | undefined {
  const records = indexRecords(paper, candidates);
  const published = retractionsChecked
    ? records.find((record) => namesClaimedVenue(paper, record))
    : undefined;
  const record = published || records[0];
  const source = record && indexSource(paper, record);
  if (!source) return undefined;
  return {
    ...source,
    observedVenue: published && paper.leadingVenueAssessment.venueName,
    supports: published ? ["identity", "published"] : ["identity"],
  };
}

// Crossref answers at most three requests at a time.
const INDEX_WORKERS = 3;
const INDEX_REQUEST_MS = 15_000;
const INDEX_TOTAL_MS = 30_000;
// A Crossref search takes several seconds. The rest of the time is for OpenAlex.
const CROSSREF_SHARE = 2 / 3;

/**
 * Looks papers up in OpenAlex and Crossref during one run. All lookups share
 * one time limit, and an index that stops answering is not asked again.
 */
function createIndexLookup(params: {
  fetch?: DiscoveryFetch;
  signal?: AbortSignal;
  deadline: number;
}) {
  const started = Date.now();
  const total = Math.min(params.deadline - started, INDEX_TOTAL_MS);
  const stopped = new Set<string>();
  // Without OpenAlex, Crossref gets all the time.
  const deadlineOf = (index: "Crossref" | "OpenAlex") =>
    index === "Crossref" && !stopped.has("OpenAlex")
      ? started + total * CROSSREF_SHARE
      : started + total;
  const notices = new Set<string>();
  const TIME_NOTICE =
    "The check in bibliographic indexes took too long, so not all papers were checked. Search again later to check the rest.";

  const ask = async (
    index: "Crossref" | "OpenAlex",
    request: (fetcher: DiscoveryFetch) => Promise<DiscoveryProviderCandidate[]>,
  ) => {
    if (stopped.has(index)) return undefined;
    const deadline = deadlineOf(index);
    const isOver = () => Date.now() >= deadline;
    const endOfTime = () => {
      // OpenAlex still has time after Crossref.
      if (deadline === started + total) notices.add(TIME_NOTICE);
      return undefined;
    };
    if (isOver()) return endOfTime();
    try {
      return await request(
        withDiscoveryFetchTimeout(
          params.fetch,
          Math.min(INDEX_REQUEST_MS, deadline - Date.now()),
          params.signal,
        ),
      );
    } catch (error) {
      if (params.signal?.aborted) throw error;
      if (isOver()) return endOfTime();
      // Asking again after a 429 or a timeout would only use up the daily limit
      // or the time.
      const { status } = error as { status?: number };
      if (!status || status === 429) stopped.add(index);
      notices.add(
        `${index} ${status === 429 ? "accepts no more requests for now" : "did not answer every request"}, so not all papers were checked there. Search again later to check the rest.`,
      );
      return undefined;
    }
  };

  return {
    notices,
    /**
     * Adds records until one names the claimed venue and an index that reports
     * retractions was asked. DOI lookups come first, because they are fast and
     * free. OpenAlex allows few searches a day, so it is searched last.
     */
    async findRecords(
      paper: DiscoveryResult["verifiedMain"][number],
      known: DiscoveryProviderCandidate[],
    ) {
      // The record of a preprint does not report the retraction of the article.
      const hasPublishedRecord = (records: DiscoveryProviderCandidate[]) =>
        indexRecords(paper, records).some(
          ({ retracted, venueName }) =>
            retracted !== undefined &&
            venueName &&
            !PREPRINT_SERVER.test(venueName),
        );
      const title = paper.title.slice(0, 300);
      let candidates = known;
      let retractionsChecked = hasPublishedRecord(known);
      const findDOI = () =>
        [
          paper.doi,
          ...indexRecords(paper, candidates).flatMap((record) => [
            record.doi,
            ...record.urls.map(discoveryRecordKey),
          ]),
        ].find((key) => key?.startsWith("10.") && !isPreprintRecordKey(key));
      const isSettled = () =>
        Boolean(indexRetraction(paper, candidates)) ||
        (retractionsChecked &&
          indexEvidence(paper, candidates)?.supports.includes("published"));
      const add = (
        records: DiscoveryProviderCandidate[] | undefined,
        isSearch: boolean,
      ) => {
        if (!records) return;
        candidates = [...candidates, ...records];
        retractionsChecked ||= isSearch || hasPublishedRecord(records);
      };

      const addByDOI = async (
        index: "Crossref" | "OpenAlex",
        doi: string | undefined,
      ) => {
        // OpenAlex misses most withdrawals, so its answer does not replace the
        // one of Crossref.
        const isKnown =
          index === "OpenAlex"
            ? isSettled()
            : indexRetraction(paper, candidates) ||
              candidates.some(
                (record) =>
                  record.provider === "crossref" && record.doi === doi,
              );
        if (!doi || isKnown) return;
        const getRecord =
          index === "OpenAlex" ? getOpenAlexRecord : getCrossrefRecord;
        add(await ask(index, (get) => getRecord(doi, get)), false);
      };

      const doi = findDOI();
      await addByDOI("OpenAlex", doi);
      await addByDOI("Crossref", doi);
      // A search cannot say more than the record of the paper's own DOI.
      const hasOwnRecord =
        Boolean(doi) && doi === paper.doi && hasPublishedRecord(candidates);
      if (!hasOwnRecord && !isSettled()) {
        const query = [title, ...paper.authors.slice(0, 2), paper.year];
        add(
          await ask("Crossref", (get) =>
            crossrefProvider.search(query.join(" "), {
              // Comments on a paper can rank above it and its retraction.
              limit: 20,
              fetch: get,
            }),
          ),
          true,
        );
        // The two indexes often name a venue differently.
        const found = findDOI();
        if (found !== doi) await addByDOI("OpenAlex", found);
      }
      if (!hasPublishedRecord(candidates) && !isSettled()) {
        add(
          await ask("OpenAlex", (get) =>
            openAlexProvider.search(title, { limit: 5, fetch: get }),
          ),
          true,
        );
      }
      return { candidates, retractionsChecked };
    },
  };
}

const VERIFICATION_WORKERS = 4;

async function mapWithWorkers<T, R>(
  items: T[],
  run: (item: T) => Promise<R>,
  workers = VERIFICATION_WORKERS,
): Promise<R[]> {
  const results: R[] = [];
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, items.length) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await run(items[index]);
      }
    }),
  );
  return results;
}

async function inspectWithRetry(
  url: string,
  fetcher?: DiscoveryFetch,
  signal?: AbortSignal,
  deadline = Date.now() + 30_000,
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (signal?.aborted) throw new Error("Research discovery cancelled.");
      if (Date.now() >= deadline)
        throw new Error("Research discovery timed out.");
      return await inspectOfficialEvidenceURL({
        url,
        fetch: fetcher,
        signal,
        deadline,
      });
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw error;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
  throw lastError;
}

export async function verifyDiscoveryEvidenceLive(params: {
  discovery: DiscoveryResult;
  providerCandidates?: DiscoveryProviderCandidate[];
  limitations?: string[];
  fetch?: DiscoveryFetch;
  signal?: AbortSignal;
  deadline?: number;
}) {
  const deadline = params.deadline ?? Date.now() + 60_000;
  const evidenceInspections = new Map<string, EvidenceInspection>();
  const failures: string[] = [];
  const allPapers = [
    ...params.discovery.verifiedMain,
    ...params.discovery.otherPeerReviewed,
    ...params.discovery.noveltyRadar,
  ];
  const urls = [
    ...new Set(
      allPapers.flatMap((paper) =>
        paper.publicationEvidence
          .filter((entry) => DIRECT_TYPES.has(entry.type))
          .map((entry) => entry.url),
      ),
    ),
  ];

  const openReviewStatuses = new Map<string, OpenReviewOfficialStatus>();
  const inspectOne = async (url: string) => {
    const errors: string[] = [];
    let inspection: EvidenceInspection;
    try {
      inspection = await inspectWithRetry(
        url,
        params.fetch,
        params.signal,
        deadline,
      );
    } catch (error) {
      if (params.signal?.aborted) throw error;
      errors.push(
        `${url}: ${error instanceof Error ? error.message : "unavailable"}`,
      );
      return { url, errors };
    }
    // The status forum id must come from the inspected final URL so a
    // redirecting claimed URL cannot pair another forum's page with its own
    // decision record.
    let forumID = openReviewForumID(inspection.url);
    let identityFromRegistrar = false;
    if (
      !forumID &&
      classifyOfficialEvidenceURL(inspection.url)?.id === "openreview"
    ) {
      // OpenReview gates anonymous page loads behind a challenge/login
      // interstitial that carries no forum id. The fixed-host notes API is
      // still the registrar authority for the claimed forum id, and identity
      // must then come from the registrar submission record instead of the
      // interstitial page: a claim naming someone else's forum still fails
      // the title/author match below.
      forumID = openReviewForumID(url);
      identityFromRegistrar = Boolean(forumID);
    }
    if (!forumID) return { url, inspection, errors };
    try {
      const status = deriveOpenReviewOfficialStatus(
        await fetchOpenReviewForumNotes({
          forumID,
          fetch: params.fetch,
          signal: params.signal,
          deadline,
        }),
        forumID,
      );
      if (identityFromRegistrar && status.submissionTitle) {
        // Identity is validated field-by-field against this record instead of
        // a flattened text surface: authors must match the registrar author
        // list and the claimed year must appear in the registrar
        // venue/venueid/invitation edition surface.
        inspection = {
          ...inspection,
          url: `https://openreview.net/forum?id=${forumID}`,
          pageTitle: status.submissionTitle,
          searchableText: [
            status.submissionTitle,
            status.submissionAuthors.join(", "),
            status.officialVenueText,
          ]
            .filter(Boolean)
            .join(" — "),
          registrarIdentity: {
            title: status.submissionTitle,
            authors: status.submissionAuthors,
            editionSurface: status.officialVenueText,
          },
        };
      }
      return { url, inspection, status, errors };
    } catch (error) {
      if (params.signal?.aborted) throw error;
      errors.push(
        `${url}: official OpenReview status was unavailable (${
          error instanceof Error ? error.message : "unavailable"
        }).`,
      );
      return { url, inspection, errors };
    }
  };
  const inspectionResults = await mapWithWorkers(urls, inspectOne);
  for (const result of inspectionResults) {
    if (result.inspection) {
      evidenceInspections.set(result.url, result.inspection);
    }
    if (result.status) openReviewStatuses.set(result.url, result.status);
    failures.push(...result.errors);
  }

  const papersWithLiveEvidence = allPapers.map((paper) => {
    const providerMatches = (params.providerCandidates || [])
      .filter((candidate) =>
        areLikelySamePaper(paper, {
          ...candidate,
          providerIDs: { [candidate.provider]: candidate.providerID },
        }),
      )
      .map((candidate) => ({
        candidate,
        urls: sharedRecordURLs(paper, candidate),
      }));
    const providerMatch =
      providerMatches.find((match) => match.urls.length) || providerMatches[0];
    const providerCandidate = providerMatch?.candidate;
    const isNovelty = ["preprint_only", "under_review_or_submission"].includes(
      paper.publicationClass,
    );
    const authorityHostnames = new Set(
      paper.publicationEvidence
        .filter((entry) => DIRECT_TYPES.has(entry.type))
        .flatMap((entry) => {
          const inspection = evidenceInspections.get(entry.url);
          if (
            !inspection ||
            inspection.sourceFamily === "generic-official-web"
          ) {
            return [];
          }
          return reconstructOfficialEvidence(paper, inspection)
            ? inspection.linkedHostnames
            : [];
        }),
    );
    const reconstructed = paper.publicationEvidence
      .filter((entry) => DIRECT_TYPES.has(entry.type))
      .flatMap((entry) => {
        const inspection = evidenceInspections.get(entry.url);
        const evidence = inspection
          ? reconstructOfficialEvidence(paper, inspection, {
              authorityValidated:
                inspection.sourceFamily !== "generic-official-web" ||
                authorityHostnames.has(inspection.hostname),
              openReviewStatus: openReviewStatuses.get(entry.url),
            })
          : undefined;
        if (!evidence) {
          failures.push(
            `${entry.url}: official page did not independently verify the title, venue, track, and decision for “${paper.title}”.`,
          );
        }
        return evidence ? [evidence] : [];
      });
    const verifiedReviewURL = reconstructed.find((entry) =>
      entry.supports.includes("reviews_available"),
    )?.url;
    const boundProviderURLs = providerMatch?.urls ?? [];
    const providerEvidence: PublicationEvidence[] = providerCandidate
      ? boundProviderURLs.slice(0, 1).map((url) => ({
          type: "scholarly_index" as const,
          sourceName: `Live scholarly provider: ${providerCandidate.provider}`,
          url,
          observedTitle: providerCandidate.title,
          checkedAt: new Date().toISOString(),
          supports: ["identity" as const],
        }))
      : [];
    return {
      ...paper,
      track: reconstructed.find((entry) => entry.observedTrack)?.observedTrack,
      reviewURL: verifiedReviewURL,
      reviewInsight: verifiedReviewURL ? paper.reviewInsight : undefined,
      providerIDs:
        isNovelty && providerCandidate
          ? { [providerCandidate.provider]: providerCandidate.providerID }
          : paper.providerIDs,
      urls: [
        ...new Set([
          ...reconstructed.map((entry) => entry.url),
          ...boundProviderURLs,
        ]),
      ],
      publicationEvidence: isNovelty
        ? paper.publicationClass === "under_review_or_submission"
          ? [...reconstructed, ...providerEvidence]
          : [
              ...reconstructed.filter(
                (entry) => entry.observedDecision === RETRACTED,
              ),
              ...providerEvidence,
            ]
        : reconstructed.length
          ? reconstructed
          : [],
    };
  });

  // OpenReview knows its own submissions best. An index can still list one under
  // the venue that rejected it, or a workshop paper under the conference. Papers
  // of a separate track do belong to the conference.
  const contradictedIDs = new Set(
    allPapers
      .filter((paper) =>
        paper.publicationEvidence.some(({ url }) => {
          const status = openReviewStatuses.get(url);
          return (
            status?.decision?.accepted === false ||
            (status?.track?.main === false &&
              status.track.label !== SEPARATE_TRACK) ||
            status?.pending
          );
        }),
      )
      .map((paper) => paper.candidateID),
  );
  const indexes = createIndexLookup({
    fetch: params.fetch,
    signal: params.signal,
    deadline,
  });
  // Many publishers block automated reading and most venues are not a known
  // source, so a failed official check does not show that a paper is invented.
  const checkedPapers = await mapWithWorkers(
    papersWithLiveEvidence,
    async (paper) => {
      const known = params.providerCandidates || [];
      const isComplete =
        contradictedIDs.has(paper.candidateID) ||
        isDisqualified(paper) ||
        paper.publicationEvidence.some(
          ({ supports }) =>
            supports.includes("published") || supports.includes("accepted"),
        ) ||
        ["preprint_only", "under_review_or_submission"].includes(
          paper.publicationClass,
        );
      const { candidates, retractionsChecked } = isComplete
        ? { candidates: known, retractionsChecked: true }
        : await indexes.findRecords(paper, known);
      const retraction = indexRetraction(paper, candidates);
      const evidence =
        retraction ||
        (isComplete
          ? undefined
          : indexEvidence(paper, candidates, retractionsChecked));
      if (!evidence) return paper;
      const withEvidence = {
        ...paper,
        publicationEvidence: [...paper.publicationEvidence, evidence],
        urls: [...new Set([evidence.url, ...paper.urls])],
      };
      if (retraction) return withEvidence;
      const published = evidence.supports.includes("published");
      return {
        ...withEvidence,
        publicationClass: published
          ? ("published_track_unknown" as const)
          : ("unverified" as const),
        evidenceConfidence: published ? ("low" as const) : ("none" as const),
      };
    },
    INDEX_WORKERS,
  );

  // A paper that kept no verified URL would look malformed to the parser and
  // vanish as an "omitted" paper. Record it as excluded for unsupported
  // claims instead, so the failed verification stays visible.
  const keepsTarget = (paper: (typeof checkedPapers)[number]) =>
    paper.urls.length > 0 || Boolean(paper.doi);
  const verifiedPayload = {
    ...params.discovery,
    liveVerification: {
      verifierVersion: 2,
      verifiedAt: new Date().toISOString(),
    },
    verifiedMain: checkedPapers.filter(keepsTarget),
    otherPeerReviewed: [],
    noveltyRadar: [],
    excluded: [
      ...params.discovery.excluded,
      ...checkedPapers
        .filter((paper) => !keepsTarget(paper))
        .map((paper) => ({
          title: paper.title,
          reason: "unsupported_claim" as const,
        })),
    ],
    // The parser keeps 12 limitations. Verifier notices go first so the
    // agent's and providers' notes cannot push them out.
    limitations: [
      ...new Set([
        ...(failures.length
          ? [
              "Publication status could not be verified for one or more official sources during live recheck.",
              ...failures.slice(0, 3),
            ]
          : []),
        ...params.discovery.limitations,
        ...(params.limitations || []),
      ]),
    ],
  };
  const listTitles = (values: string[]) => {
    const titles = [...new Set(values)];
    const names = titles.slice(0, 5).map((title) => `“${title}”`);
    const rest =
      titles.length > names.length
        ? ` and ${titles.length - names.length} more`
        : "";
    return `${names.join(", ")}${rest}.`;
  };
  const disqualified = checkedPapers
    .filter(isDisqualified)
    .map((paper) => paper.title);
  const notices = [
    ...(disqualified.length
      ? [
          `Not shown, because they were retracted, withdrawn or rejected: ${listTitles(disqualified)}`,
        ]
      : []),
    ...indexes.notices,
  ];
  try {
    const verified = parseDiscoveryResult(JSON.stringify(verifiedPayload), {
      allowReviewLinks: true,
      allowLiveVerificationMarker: true,
    });
    const omitted = verified.excluded
      .filter(
        (entry) =>
          entry.reason === "unsupported_claim" &&
          allPapers.some((paper) => paper.title === entry.title),
      )
      .map((entry) => entry.title);
    if (omitted.length) {
      notices.unshift(
        `Not shown, because they could not be confirmed on an official page or in a bibliographic index: ${listTitles(omitted)}`,
      );
    }
    if (!notices.length) return verified;
    return {
      ...verified,
      limitations: [...notices, ...verified.limitations].slice(0, 12),
    };
  } catch {
    // The payload is this verifier's own JSON, so a parse failure means no
    // paper survived verification. Report that, not a malformed-JSON error.
    throw new Error(
      [
        "No paper could be verified against official sources, so the discovery result did not include any usable papers.",
        ...notices,
        ...failures.slice(0, 2),
      ].join(" "),
    );
  }
}
