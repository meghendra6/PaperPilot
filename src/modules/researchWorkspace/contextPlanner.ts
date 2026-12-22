import type { ResearchWorkspacePaper } from "./paperSource";
import { stableHash } from "./identity";

export const RESEARCH_WORKSPACE_CONTEXT_PLANNER_VERSION =
  "context-planner-v2" as const;

/** The most paper text that one model run receives. */
export const RESEARCH_WORKSPACE_CONTEXT_CHARACTERS = 180_000;

export interface ResearchWorkspaceContextProjection {
  sourceID: string;
  title: string;
  includedText: string;
  includedChunkIDs: string[];
  omittedChunkIDs: string[];
  includedCharacters: number;
  includedSourceCharacters?: number;
  partialChunks?: Array<{
    id: string;
    includedCharacters: number;
    availableCharacters: number;
  }>;
  omittedCharacters: number;
  availableCharacters: number;
  coverage: number;
  fingerprint: string;
  insufficient: boolean;
}

export interface ResearchWorkspaceContextPlan {
  plannerVersion: typeof RESEARCH_WORKSPACE_CONTEXT_PLANNER_VERSION;
  operation: string;
  requestedBudget: number;
  usedCharacters: number;
  omittedCharacters: number;
  insufficientCoverage: boolean;
  projections: ResearchWorkspaceContextProjection[];
  fingerprint: string;
}

interface CandidateChunk {
  id: string;
  text: string;
  score: number;
  /** Position in the paper; chunk IDs carry unpadded numbers. */
  ordinal: number;
  sectionPath?: readonly string[];
  pageIndex?: number;
  /** Counts the stretches of the paper whose chunks share one page. */
  pageRun: number;
}

/** The marker that full paper text carries before each page. */
function pageMarker({ pageIndex }: CandidateChunk) {
  return pageIndex === undefined ? "" : `<!-- page ${pageIndex + 1} -->\n\n`;
}

function stableFingerprint(value: string) {
  return `fnv1a32:${value.length}:${stableHash(value)}`;
}

function terms(operation: string, query?: string) {
  return [
    ...new Set(
      `${operation} ${query ?? ""}`
        .toLowerCase()
        .match(/[\p{L}\p{N}_-]{3,}/gu) ?? [],
    ),
  ].sort();
}

function score(text: string, searchTerms: readonly string[]) {
  const normalized = text.toLowerCase();
  return searchTerms.reduce((total, term) => {
    let count = 0;
    let offset = 0;
    while (count < 8) {
      const found = normalized.indexOf(term, offset);
      if (found < 0) break;
      count += 1;
      offset = found + term.length;
    }
    return total + count;
  }, 0);
}

function plainChunks(paper: ResearchWorkspacePaper) {
  const chunks: Array<{ id: string; text: string }> = [];
  const paragraphs = paper.context
    .split(/\n{2,}/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  let ordinal = 0;
  for (const paragraph of paragraphs) {
    for (let offset = 0; offset < paragraph.length; offset += 2_000) {
      const text = paragraph.slice(offset, offset + 2_000).trim();
      if (!text) continue;
      chunks.push({ id: `${paper.sourceID}:text-${ordinal}`, text });
      ordinal += 1;
    }
  }
  if (!chunks.length && paper.context.trim()) {
    chunks.push({
      id: `${paper.sourceID}:text-0`,
      text: paper.context.trim().slice(0, 2_000),
    });
  }
  return chunks;
}

function words(value: string) {
  return new Set(
    (value.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).map((word) =>
      word.length > 3 ? word.replace(/s$/, "") : word,
    ),
  );
}

/**
 * Takes the best passage for each question in turn, then the rest in their
 * given order. A word counts less the more passages contain it, so common
 * words do not decide in any language.
 */
function orderByQuestions(
  chunks: readonly CandidateChunk[],
  questions: readonly string[],
) {
  const chunkWords = chunks.map((chunk) =>
    words([...(chunk.sectionPath ?? []), chunk.text].join("\n")),
  );
  const rankings = questions.map((question) => {
    const weights = [...words(question)].flatMap((word) => {
      const found = chunkWords.filter((entry) => entry.has(word)).length;
      return found ? [[word, Math.log(chunks.length / found)] as const] : [];
    });
    return chunks
      .map((chunk, index) => ({
        chunk,
        weight: weights.reduce(
          (sum, [word, weight]) =>
            chunkWords[index].has(word) ? sum + weight : sum,
          0,
        ),
      }))
      .filter((entry) => entry.weight > 0)
      .sort(
        (left, right) =>
          right.weight - left.weight ||
          left.chunk.ordinal - right.chunk.ordinal,
      )
      .map((entry) => entry.chunk);
  });
  const ordered = new Set<CandidateChunk>();
  const longest = Math.max(0, ...rankings.map((ranking) => ranking.length));
  for (let rank = 0; rank < longest; rank += 1)
    for (const ranking of rankings)
      if (ranking[rank]) ordered.add(ranking[rank]);
  for (const chunk of chunks) ordered.add(chunk);
  return [...ordered];
}

function candidates(
  paper: ResearchWorkspacePaper,
  searchTerms: readonly string[],
  questions: readonly string[],
): CandidateChunk[] {
  const source: Array<
    Pick<CandidateChunk, "id" | "text" | "sectionPath" | "pageIndex">
  > = paper.structuredChunks?.length
    ? paper.structuredChunks.map((chunk) => ({
        id: chunk.id,
        text: chunk.text,
        sectionPath: chunk.sectionPath,
        pageIndex: chunk.pageIndex,
      }))
    : plainChunks(paper);
  let pageRun = 0;
  const ranked = source
    .map((chunk, ordinal) => {
      if (chunk.pageIndex !== source[ordinal - 1]?.pageIndex) pageRun += 1;
      return {
        ...chunk,
        ordinal,
        pageRun,
        score: score(`${paper.title}\n${chunk.text}`, searchTerms),
      };
    })
    .sort(
      (left, right) => right.score - left.score || left.ordinal - right.ordinal,
    );
  return questions.length ? orderByQuestions(ranked, questions) : ranked;
}

function chooseChunks(
  paper: ResearchWorkspacePaper,
  searchTerms: readonly string[],
  questions: readonly string[],
  quota: number,
) {
  const available = candidates(paper, searchTerms, questions);
  const selected: CandidateChunk[] = [];
  const partialChunks: Array<{
    id: string;
    includedCharacters: number;
    availableCharacters: number;
  }> = [];
  const markedRuns = new Set<number>();
  let used = 0;
  for (const chunk of available) {
    const separator =
      (selected.length ? 2 : 0) +
      (markedRuns.has(chunk.pageRun) ? 0 : pageMarker(chunk).length);
    const remaining = Math.max(0, quota - used - separator);
    if (!remaining) break;
    const text = chunk.text.slice(0, remaining).trim();
    if (!text) continue;
    selected.push({ ...chunk, text });
    markedRuns.add(chunk.pageRun);
    if (text.length < chunk.text.length)
      partialChunks.push({
        id: chunk.id,
        includedCharacters: text.length,
        availableCharacters: chunk.text.length,
      });
    used += separator + text.length;
    if (text.length < chunk.text.length) break;
  }
  // Relevance decides what is included; document order decides how it reads.
  selected.sort((left, right) => left.ordinal - right.ordinal);
  const includedIDs = new Set(selected.map((chunk) => chunk.id));
  const includedText = selected
    .map((chunk, index) =>
      chunk.pageRun === selected[index - 1]?.pageRun
        ? chunk.text
        : pageMarker(chunk) + chunk.text,
    )
    .join("\n\n");
  const availableCharacters = available.reduce(
    (total, chunk) => total + chunk.text.length,
    0,
  );
  return {
    includedText,
    includedChunkIDs: selected.map((chunk) => chunk.id),
    omittedChunkIDs: available
      .filter(
        (chunk) =>
          !includedIDs.has(chunk.id) ||
          partialChunks.some((partial) => partial.id === chunk.id),
      )
      .map((chunk) => chunk.id),
    includedCharacters: includedText.length,
    includedSourceCharacters: selected.reduce(
      (sum, chunk) => sum + chunk.text.length,
      0,
    ),
    partialChunks,
    availableCharacters,
  };
}

/**
 * The content fingerprint contains Zotero's sync version, so compare a saved
 * projection under the content fingerprint it was saved with.
 */
export function contextProjectionFingerprint(
  operation: string,
  projection: Pick<
    ResearchWorkspaceContextProjection,
    "sourceID" | "includedChunkIDs" | "includedText"
  >,
  contentFingerprint: string,
) {
  return stableFingerprint(
    [
      RESEARCH_WORKSPACE_CONTEXT_PLANNER_VERSION,
      operation,
      projection.sourceID,
      contentFingerprint,
      projection.includedChunkIDs.join("\n"),
      projection.includedText,
    ].join("\u0000"),
  );
}

export function planResearchWorkspaceContext(params: {
  papers: readonly ResearchWorkspacePaper[];
  operation: string;
  query?: string;
  /** Each question gets passages of its own when a paper does not fit. */
  questions?: readonly string[];
  totalCharacters?: number;
  minimumCharactersPerSource?: number;
}): ResearchWorkspaceContextPlan {
  if (!params.papers.length)
    throw new Error("Context planning requires papers.");
  const papers = [...params.papers].sort((left, right) =>
    left.sourceID.localeCompare(right.sourceID),
  );
  const requestedBudget = Math.max(
    papers.length,
    Math.floor(params.totalCharacters ?? RESEARCH_WORKSPACE_CONTEXT_CHARACTERS),
  );
  const minimum = Math.max(
    1,
    Math.floor(params.minimumCharactersPerSource ?? 2_000),
  );
  const base = Math.min(minimum, Math.floor(requestedBudget / papers.length));
  const baseBudget = base * papers.length;
  const extra = requestedBudget - baseBudget;
  const searchTerms = terms(params.operation, params.query);
  const questions = params.questions ?? [];
  const relevance = papers.map((paper) =>
    Math.max(
      1,
      score(`${paper.title}\n${paper.context.slice(0, 12_000)}`, searchTerms),
    ),
  );
  const relevanceTotal = relevance.reduce((sum, value) => sum + value, 0);
  let assigned = 0;
  const quotas = papers.map((_paper, index) => {
    const allocation =
      index === papers.length - 1
        ? extra - assigned
        : Math.floor((extra * relevance[index]) / relevanceTotal);
    assigned += allocation;
    return base + allocation;
  });
  let choices = papers.map((paper, index) =>
    chooseChunks(paper, searchTerms, questions, quotas[index]),
  );
  // Reclaim quota a short source cannot use, then allocate it to sources with
  // remaining text. Source order and remainder handling are deterministic.
  for (let round = 0; round <= papers.length; round += 1) {
    const remaining =
      requestedBudget -
      choices.reduce((sum, chosen) => sum + chosen.includedCharacters, 0);
    const eligible = choices
      .map((chosen, index) => ({ chosen, index }))
      .filter(
        ({ chosen }) =>
          chosen.includedSourceCharacters < chosen.availableCharacters,
      );
    if (remaining <= 0 || !eligible.length) break;
    const weight = eligible.reduce(
      (sum, entry) => sum + relevance[entry.index],
      0,
    );
    let allocated = 0;
    for (const [ordinal, { chosen, index }] of eligible.entries()) {
      const extraQuota =
        ordinal === eligible.length - 1
          ? remaining - allocated
          : Math.floor((remaining * relevance[index]) / weight);
      allocated += extraQuota;
      quotas[index] = chosen.includedCharacters + extraQuota;
    }
    const next = papers.map((paper, index) =>
      chooseChunks(paper, searchTerms, questions, quotas[index]),
    );
    if (
      next.every(
        (chosen, index) =>
          chosen.includedCharacters === choices[index].includedCharacters,
      )
    )
      break;
    choices = next;
  }
  const projections = papers.map((paper, index) => {
    const chosen = choices[index];
    const omittedCharacters = Math.max(
      0,
      chosen.availableCharacters - chosen.includedSourceCharacters,
    );
    const projection: ResearchWorkspaceContextProjection = {
      sourceID: paper.sourceID,
      title: paper.title,
      includedText: chosen.includedText,
      includedChunkIDs: chosen.includedChunkIDs,
      omittedChunkIDs: chosen.omittedChunkIDs,
      includedCharacters: chosen.includedCharacters,
      includedSourceCharacters: chosen.includedSourceCharacters,
      partialChunks: chosen.partialChunks,
      omittedCharacters,
      availableCharacters: chosen.availableCharacters,
      coverage:
        chosen.availableCharacters > 0
          ? chosen.includedSourceCharacters / chosen.availableCharacters
          : 0,
      fingerprint: contextProjectionFingerprint(
        params.operation,
        { sourceID: paper.sourceID, ...chosen },
        paper.contentFingerprint.value,
      ),
      insufficient:
        chosen.includedCharacters < Math.min(base, chosen.availableCharacters),
    };
    return projection;
  });
  const usedCharacters = projections.reduce(
    (total, projection) => total + projection.includedCharacters,
    0,
  );
  const omittedCharacters = projections.reduce(
    (total, projection) => total + projection.omittedCharacters,
    0,
  );
  const insufficientCoverage = projections.some(
    (projection) => projection.insufficient || projection.coverage < 0.1,
  );
  const plan = {
    plannerVersion: RESEARCH_WORKSPACE_CONTEXT_PLANNER_VERSION,
    operation: params.operation,
    requestedBudget,
    usedCharacters,
    omittedCharacters,
    insufficientCoverage,
    projections,
  };
  return {
    ...plan,
    fingerprint: stableFingerprint(JSON.stringify(plan)),
  };
}

/** Records the plans of an operation that reads one paper per model run. */
export function combineResearchWorkspaceContextPlans(
  plans: readonly ResearchWorkspaceContextPlan[],
): ResearchWorkspaceContextPlan {
  if (!plans.length) throw new Error("Context planning requires papers.");
  const total = (
    key: "requestedBudget" | "usedCharacters" | "omittedCharacters",
  ) => plans.reduce((sum, plan) => sum + plan[key], 0);
  const plan = {
    plannerVersion: plans[0].plannerVersion,
    operation: plans[0].operation,
    requestedBudget: total("requestedBudget"),
    usedCharacters: total("usedCharacters"),
    omittedCharacters: total("omittedCharacters"),
    insufficientCoverage: plans.some((entry) => entry.insufficientCoverage),
    projections: plans.flatMap((entry) => entry.projections),
  };
  return { ...plan, fingerprint: stableFingerprint(JSON.stringify(plan)) };
}

export function applyResearchWorkspaceContextPlan(
  papers: readonly ResearchWorkspacePaper[],
  plan: ResearchWorkspaceContextPlan,
) {
  const bySource = new Map(
    plan.projections.map((projection) => [projection.sourceID, projection]),
  );
  return papers.map((paper) => {
    const projection = bySource.get(paper.sourceID);
    if (!projection)
      throw new Error(`Missing context projection for ${paper.sourceID}.`);
    return {
      ...paper,
      context: [
        `<paper source_id="${paper.sourceID}" attachment_key="${paper.attachmentKey}">`,
        projection.includedText.replace(/<\/paper/gi, "<\\/paper"),
        "</paper>",
      ].join("\n"),
      structuredChunks: paper.structuredChunks?.filter((chunk) =>
        projection.includedChunkIDs.includes(chunk.id),
      ),
    };
  });
}
