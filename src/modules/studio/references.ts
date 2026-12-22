import { Cite, plugins } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import "@citation-js/plugin-csl";

import {
  REFERENCE_KEY,
  validateReferences,
  type StudioReference,
} from "./referenceContracts";
export { validateReferences, type StudioReference } from "./referenceContracts";

type Person = NonNullable<StudioReference["author"]>[number];

/** A "$...$" formula. "$5 to $10", "US$" and "The $100 laptop" are amounts. */
const MATH = String.raw`(?:(?<![A-Za-z0-9])\$(?=[^\s$])|\$(?=[\\^_{]))(?:\\.|[^$\\\n])+?(?<!\s)\$(?!\d)`;
/** Commands that LaTeX accepts in running text. */
const COMMAND = String.raw`\\(?:[&%$#_{}]|(?:url|href)\{[^{}\n]*\}|(?:text[a-z]+|emph|mbox|(?:La|Bib)?TeX|[ao]e|A[AE]|OE|aa|ss|SS|[oOlLij]|dh|DH|dj|DJ|ng|NG|th|TH)(?![A-Za-z])|[uvHtcdbrk](?=\s*\{|\s+[A-Za-z])|[\`'^"~=.](?=\\?[A-Za-z]|\{))`;
const SPECIAL = String.raw`[\\{}&%$#_~^\u00a0]`;
const ESCAPES: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "{": "\\textbraceleft{}",
  "}": "\\textbraceright{}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
  "<": "\\textless{}",
  ">": "\\textgreater{}",
  "\u00a0": "~",
};

/** Positions of braces that protect capitals or hold a command's argument. */
function groupingBraces(value: string) {
  const open: number[] = [];
  const kept = new Set<number>();
  for (const match of value.matchAll(
    new RegExp(String.raw`${MATH}|\\[\s\S]|[{}]`, "g"),
  )) {
    if (match[0] === "{") open.push(match.index!);
    if (match[0] !== "}" || !open.length) continue;
    const start = open.pop()!;
    if (
      /[\p{Lu}\\]/u.test(value.slice(start, match.index)) ||
      /\\(?:[A-Za-z]+\s*|[`'^"~=.])$/.test(value.slice(0, start))
    )
      kept.add(start).add(match.index!);
  }
  return kept;
}

/**
 * Escapes text for LaTeX. With `math`, the TeX that the text already holds
 * stays: commands, grouping braces, and formulas. Formulas move to `math`,
 * because the BibTeX writer would add braces around their capital letters.
 */
function bibtexText(value: string, math?: string[]) {
  if (!math)
    return value.replace(
      new RegExp(`${SPECIAL}|[<>]`, "g"),
      (match) => ESCAPES[match] ?? `\\${match}`,
    );
  const kept = groupingBraces(value);
  return value.replace(
    new RegExp(`${MATH}|${COMMAND}|${SPECIAL}`, "g"),
    (match, offset: number) => {
      if (match.length === 1)
        return kept.has(offset) ? match : (ESCAPES[match] ?? `\\${match}`);
      if (match[0] !== "$") return match;
      math.push(
        match.replace(/(\\.)|[%#&]/g, (part, pair) => pair ?? `\\${part}`),
      );
      return `\ue000${math.length - 1}\ue001`;
    },
  );
}

function bibtexRecord(record: StudioReference, math?: string[]) {
  const escape = (value: unknown): unknown =>
    typeof value === "string"
      ? bibtexText(value, math)
      : Array.isArray(value)
        ? value.map(escape)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value).map(([key, entry]) => [key, escape(entry)]),
            )
          : value;
  // BibTeX tools read these two verbatim, so only braces could break the file.
  const verbatim = (value: string) =>
    value.replace(/[\\{}]/g, encodeURIComponent);
  const escaped = escape(record) as StudioReference;
  return {
    ...escaped,
    // After escaping, so that the braces that protect a name stay braces.
    ...(escaped.author ? { author: escaped.author.map(bibtexPerson) } : {}),
    ...(escaped.editor ? { editor: escaped.editor.map(bibtexPerson) } : {}),
    id: record.id,
    type: record.type,
    "citation-key": record["citation-key"],
    ...(record.URL ? { URL: verbatim(record.URL) } : {}),
    ...(record.DOI ? { DOI: verbatim(record.DOI) } : {}),
  };
}

function readBibTeX(source: string) {
  return new Cite(source, {
    forceType: "@bibtex/text",
    strict: true,
    generateGraph: false,
    maxChainLength: 10,
    target: "@csl/list+object",
  }).data;
}

function parseBibTeX(source: string) {
  try {
    return readBibTeX(source);
  } catch (error) {
    try {
      // Paper Pilot 1.0.3 and earlier saved amounts such as "$100" unescaped.
      return readBibTeX(
        source.replace(new RegExp(String.raw`${MATH}|\\.|\$`, "g"), (match) =>
          match === "$" ? "\\$" : match,
        ),
      );
    } catch {
      throw new Error(
        `This BibTeX file could not be read. Open it and look for an unmatched brace or "$". ${error instanceof Error ? error.message.split("\n")[0] : ""}`.trim(),
      );
    }
  }
}

/** The entry field that keeps the Zotero item next to the user's own key. */
const ZOTERO_ITEM = /^@\w+\{([^\s,]+),\s*paperpilot = \{(pp_\d+_\w+)\}/gm;

/** Explicit input types prevent a pasted DOI/URL from becoming a network lookup. */
export function parseReferences(
  name: string,
  source: string,
): StudioReference[] {
  if (source.length > 5_000_000)
    throw new Error("Reference files must be at most 5 million characters.");
  if (
    /\.bib$/i.test(name) &&
    source.trim() &&
    !/@[A-Za-z]+\s*[{(]/.test(source)
  )
    throw new Error("Paste BibTeX entries, not a URL or DOI lookup request.");
  const records = validateReferences(
    /\.bib$/i.test(name) ? parseBibTeX(source) : JSON.parse(source),
  );
  if (!/\.bib$/i.test(name)) return records;
  const items = new Map(
    Array.from(source.matchAll(ZOTERO_ITEM), (match) => [match[1], match[2]]),
  );
  return records.map((record) => {
    const paperpilot = items.get(record.id);
    return paperpilot ? { ...record, paperpilot } : record;
  });
}

/** The Zotero item that a reference was imported from. */
export function zoteroReferenceID(reference: StudioReference) {
  return /^pp_\d+_/.test(reference.id) ? reference.id : reference.paperpilot;
}

function withZoteroItems(text: string, records: StudioReference[]) {
  const items = new Map(
    records.map((record) => [
      record["citation-key"],
      zoteroReferenceID(record),
    ]),
  );
  return text.replace(/^@\w+\{([^\s,]+),$/gm, (line, key) => {
    const item = items.get(key);
    return item && item !== key ? `${line}\n\tpaperpilot = {${item}},` : line;
  });
}

/**
 * BibTeX has no field for the "van" of "Ludwig van", and Citation.js reads
 * "al-Hassan" without its hyphen unless braces protect it.
 */
function bibtexPerson(person: Person): Person {
  const { family, given } = person;
  const particle = person["non-dropping-particle"];
  const dropping = person["dropping-particle"];
  return {
    ...person,
    ...(dropping && given ? { given: `${given} ${dropping}` } : {}),
    ...(family && particle?.endsWith("-")
      ? { family: `{${particle}${family}}`, "non-dropping-particle": undefined }
      : family && /(?:^|\s)\p{Ll}+-/u.test(family)
        ? { family: `{${family}}` }
        : {}),
  };
}

function writeBibTeX(records: StudioReference[], keepTeX: boolean): string {
  const config = plugins.config.get("@bibtex");
  const { useIdAsLabel, checkLabel, asciiOnly } = config.format;
  try {
    // The library escapes special characters only together with every accent
    // and drops letters it has no command for, such as Hangul.
    Object.assign(config.format, {
      useIdAsLabel: true,
      checkLabel: false,
      asciiOnly: false,
    });
    const math = keepTeX ? ([] as string[]) : undefined;
    const text: string = new Cite(
      records.map((record) => bibtexRecord(record, math)),
    ).format("bibtex");
    return (
      text
        // Bibliography styles print this copy of the web address as plain text.
        .replace(
          /^(\thowpublished = \{)(https?:.*)(\},)$/gm,
          (_line, start, url, end) => start + bibtexText(url) + end,
        )
        .replace(/\ue000(\d+)\ue001/g, (mark, index) => math?.[index] ?? mark)
    );
  } finally {
    Object.assign(config.format, { useIdAsLabel, checkLabel, asciiOnly });
  }
}

/** Whether Studio reads back the same references. */
function readsBack(text: string, records: StudioReference[]) {
  try {
    const saved = validateReferences(readBibTeX(text));
    return (
      saved.length === records.length &&
      saved.every((entry, index) => entry.id === records[index]["citation-key"])
    );
  } catch {
    return false;
  }
}

export function referencesBibTeX(references: StudioReference[]) {
  validateReferences(references);
  // The writer names an entry after this key. Zotero's own key is used only
  // when Studio can read it back as a unique key.
  const used = new Set(references.map((reference) => reference.id));
  const records = references.map((reference) => {
    let key = reference["citation-key"];
    if (!key || used.has(key) || !/^[A-Za-z]\w{0,127}$/.test(key))
      key = reference.id;
    used.add(key);
    return { ...reference, "citation-key": key };
  });
  const text = writeBibTeX(records, true);
  if (readsBack(text, records)) return withZoteroItems(text, records);
  // Some title holds text that only looks like TeX. Write it as plain text.
  const plain = records
    .map((record) => {
      const entry = [true, false]
        .map((keepTeX) => writeBibTeX([record], keepTeX))
        .find((candidate) => readsBack(candidate, [record]));
      if (entry === undefined)
        throw new Error(
          `"${record.title}" could not be written as BibTeX. Edit its title and authors, then try again.`,
        );
      return entry;
    })
    .join("");
  return withZoteroItems(plain, records);
}

export function formatReferences(
  records: StudioReference[],
  ids: string[],
  style: string,
  kind: "citation" | "bibliography",
  styleXML?: string,
) {
  validateReferences(records);
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !records.some((record) => record.id === id))
  )
    throw new Error("Select valid references to insert.");
  style = resolveStyle(style, styleXML);
  const cite = new Cite(records.filter((record) => ids.includes(record.id)));
  return kind === "citation"
    ? cite.format("citation", {
        style,
        format: "text",
        lang: "en-US",
        entry: ids,
        citationsPre: [],
        citationsPost: [],
      })
    : cite.format("bibliography", {
        style,
        format: "text",
        lang: "en-US",
        asEntryArray: false,
      });
}

function resolveStyle(style: string, styleXML?: string) {
  if (styleXML) {
    if (styleXML.length > 2_000_000 || !/<style\b/.test(styleXML))
      throw new Error("Invalid CSL style.");
    // Unique content key avoids citeproc's engine cache reusing a changed style.
    let hash = 2166136261;
    for (let i = 0; i < styleXML.length; i++)
      hash = Math.imul(hash ^ styleXML.charCodeAt(i), 16777619);
    style = `studio-${style}-${hash >>> 0}`;
    plugins.config.get("@csl").styles.add(style, styleXML);
  } else if (!["apa", "vancouver", "harvard1"].includes(style))
    throw new Error("Choose a bundled or installed Zotero citation style.");
  return style;
}

/** All clusters participate in numbering and author/year disambiguation. */
export function formatDocumentReferences(
  records: StudioReference[],
  clusters: string[][],
  style: string,
  styleXML?: string,
) {
  validateReferences(records);
  if (!clusters.length || clusters.length > 500)
    throw new Error("A draft must contain between 1 and 500 citation fields.");
  const ids = [...new Set(clusters.flat())];
  if (
    clusters.some((cluster) => !cluster.length) ||
    ids.some((id) => !records.some((record) => record.id === id))
  )
    throw new Error("A citation refers to missing document source metadata.");
  style = resolveStyle(style, styleXML);
  const cite = new Cite(
    ids.map((id) => records.find((record) => record.id === id)!),
  );
  return {
    citations: clusters.map(
      (entry, index) =>
        cite.format("citation", {
          style,
          format: "text",
          lang: "en-US",
          entry,
          citationsPre: clusters.slice(0, index),
          citationsPost: clusters.slice(index + 1),
        }) as string,
    ),
    bibliography: cite.format("bibliography", {
      style,
      format: "text",
      lang: "en-US",
      entry: ids,
    }) as string,
  };
}

export function citationKeys(name: string, ids: string[]) {
  if (!ids.length || ids.some((id) => !REFERENCE_KEY.test(id)))
    throw new Error("Invalid citation keys.");
  if (/\.tex$/i.test(name)) return `\\cite{${ids.join(",")}}`;
  if (/\.typ$/i.test(name)) return ids.map((id) => `@${id}`).join(" ");
  if (/\.(md|markdown|myst)$/i.test(name))
    return `[${ids.map((id) => `@${id}`).join("; ")}]`;
  throw new Error(
    "Citation keys are available in Markdown, MyST, LaTeX and Typst. Use a formatted citation for DOCX.",
  );
}
