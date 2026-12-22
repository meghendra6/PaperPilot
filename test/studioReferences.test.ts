import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  citationKeys,
  formatReferences,
  parseReferences,
  referencesBibTeX,
  validateReferences,
  formatDocumentReferences,
  zoteroReferenceID,
  type StudioReference,
} from "../src/modules/studio/references";
import { wordSource, cslSource } from "../src/modules/studio/docxReferences";

test("document-wide citations preserve first-appearance numbering and repeated sources", () => {
  const records = parseReferences(
    "r.bib",
    "@article{alpha, title={Alpha study}, author={Adams, Alice}, year={2025}, journal={A}}\n@article{beta, title={Beta study}, author={Brown, Bob}, year={2026}, journal={B}}",
  );
  const result = formatDocumentReferences(
    records,
    [["beta"], ["alpha"], ["beta"]],
    "vancouver",
  );
  assert.deepEqual(result.citations, ["(1)", "(2)", "(1)"]);
  assert(
    result.bibliography.indexOf("Beta study") <
      result.bibliography.indexOf("Alpha study"),
  );
  const reordered = formatDocumentReferences(
    records,
    [["alpha"], ["beta"]],
    "vancouver",
  );
  assert(
    reordered.bibliography.indexOf("Alpha study") <
      reordered.bibliography.indexOf("Beta study"),
  );
  assert.throws(
    () => formatDocumentReferences(records, [["absent"]], "apa"),
    /missing/,
  );
});

test("Word source metadata keeps author, year, Unicode title and DOI through its supported schema", () => {
  const record = parseReferences(
    "r.bib",
    "@article{kim2026, title={한글 study}, author={Kim, Jane}, year={2026}, journal={Test}, volume={12}, pages={01--09}, doi={10.1234/test}}",
  )[0];
  const input = wordSource(record);
  const output = cslSource({ sourceId: "source-123", ...input });
  assert.equal(output.title, record.title);
  assert.deepEqual(output.author, record.author);
  assert.deepEqual(output.issued, record.issued);
  assert.equal(output.DOI, record.DOI);
  assert.equal(output.page, record.page);
});

test("BibTeX parsing and export preserve citation keys and Unicode author/title data", () => {
  const records = parseReferences(
    "references.bib",
    "@article{smith2026, title={Unicode 한글 study}, author={Smith, Jane and Doe, John}, year={2026}, journal={Test Journal}, doi={10.1234/test}}",
  );
  assert.equal(records[0].id, "smith2026");
  assert.equal(records[0].title, "Unicode 한글 study");
  const roundTrip = parseReferences("out.bib", referencesBibTeX(records));
  assert.equal(roundTrip[0].id, "smith2026");
  assert.equal(roundTrip[0].title, records[0].title);
  assert.equal(roundTrip[0].author?.[0].family, "Smith");
});

test("bundled CSL styles produce actual citations and bibliographies without a model", () => {
  const records = parseReferences(
    "references.bib",
    "@article{smith2026, title={Evidence study}, author={Smith, Jane}, year={2026}, journal={Test Journal}}",
  );
  assert.match(
    formatReferences(records, ["smith2026"], "apa", "citation"),
    /Smith.*2026/,
  );
  const bibliography = formatReferences(
    records,
    ["smith2026"],
    "apa",
    "bibliography",
  );
  assert.match(bibliography, /Evidence study/);
  assert.match(bibliography, /Test Journal/);
  assert.match(
    formatReferences(records, ["smith2026"], "vancouver", "citation"),
    /1/,
  );
  assert.throws(() =>
    formatReferences(records, ["missing"], "apa", "citation"),
  );
});

test("reference identities reject duplicates and citation syntax injection", () => {
  assert.throws(() =>
    validateReferences([
      { id: "a", title: "A", type: "book" },
      { id: "a", title: "B", type: "book" },
    ]),
  );
  assert.throws(() => citationKeys("draft.md", ["a] evil"]));
  assert.equal(
    citationKeys("draft.tex", ["smith2026", "jones2025"]),
    "\\cite{smith2026,jones2025}",
  );
  assert.equal(citationKeys("draft.md", ["smith2026"]), "[@smith2026]");
  assert.throws(() =>
    parseReferences("input.bib", "https://example.org/private"),
  );
});

/** The shape Zotero's itemToCSLJSON returns for a journal article. */
function zoteroRecord(values: Record<string, unknown>) {
  return {
    id: "pp_1_ABCD1234",
    type: "article-journal",
    title: "Title",
    "container-title": "Computers & Education",
    page: "103-120",
    volume: "159",
    source: "ScienceDirect",
    abstract: "Costs fell by 50% & more.",
    ISSN: "0360-1315",
    language: "en",
    author: [
      { family: "Müller", given: "Jörg" },
      { literal: "김철수 & Partners, Inc." },
    ],
    issued: { "date-parts": [["2020", 12, 1]] },
    ...values,
  } as unknown as Parameters<typeof referencesBibTeX>[0][number];
}

const field = (text: string, name: string) =>
  text.match(new RegExp(`^\\t${name} = \\{(.*)\\},$`, "m"))?.[1];

test("BibTeX export escapes LaTeX special characters that Studio reads back unchanged", () => {
  for (const [title, written] of [
    ["The $100 laptop", "The \\$100 laptop"],
    ["From $5 to $10 a day", "From \\$5 to \\$10 a day"],
    ["US$ and A$ rates", "US\\$ and A\\$ rates"],
    ["Survey of 50% of firms", "Survey of 50\\% of firms"],
    ["the snake_case #1", "the snake\\_case \\#1"],
    ["a ~ b and x^2", "a \\textasciitilde{} b and x\\textasciicircum{}2"],
    ["path c:\\temp", "path c:\\textbackslash{}temp"],
    ["unbalanced { brace", "unbalanced \\textbraceleft{} brace"],
    ["set {a, b} theory", "set \\textbraceleft{}a, b\\textbraceright{} theory"],
    ["unclosed <i>tag", "unclosed \\textless{}i\\textgreater{}tag"],
  ]) {
    const text = referencesBibTeX([zoteroRecord({ title })]);
    assert.equal(field(text, "title")!.replace(/\{([A-Z]+)\}/g, "$1"), written);
    assert.equal(field(text, "journal"), "Computers \\& Education");
    const saved = parseReferences("saved.bib", text)[0];
    assert.equal(saved.title, title);
    assert.equal(saved["container-title"], "Computers & Education");
    assert.equal(saved.author?.[0].family, "Müller");
    assert.equal(saved.author?.[1].family, "김철수 & Partners, Inc.");
  }
});

test("BibTeX export keeps formulas, commands and deliberate braces of a title", () => {
  const title =
    '$\\ell_1$ and $M_\\odot$ for CO$_2$: {DNA} in {\\LaTeX}, Schr{\\"o}dinger \\& \\textit{in vivo}';
  const text = referencesBibTeX([zoteroRecord({ title })]);
  assert.equal(
    field(text, "title"),
    '$\\ell_1$ and $M_\\odot$ for {CO}$_2$: {{DNA}} in {\\LaTeX}, {Schr}{\\"o}dinger \\& \\textit{in vivo}',
  );
  // A formula that cannot be read falls back to plain text for that record.
  const mixed = referencesBibTeX([
    zoteroRecord({ title: "good $n$" }),
    zoteroRecord({ title: "bad $x{$ y", id: "pp_1_EFGH5678" }),
  ]);
  assert.match(mixed, /good \$n\$/);
  assert.match(mixed, /bad \\\$x\\textbraceleft\{\}\\\$ y/);
  assert.equal(parseReferences("saved.bib", mixed)[1].title, "bad $x{$ y");
});

test("BibTeX export keeps web addresses usable and citation keys unchanged", () => {
  const URL = "https://example.org/~kim/a_b?x=1&y=2%20z#frag";
  const text = referencesBibTeX([
    zoteroRecord({
      type: "webpage",
      URL,
      DOI: "10.1007/978-3-319-24574-4_28",
      "citation-key": "kim2020",
    }),
    // Studio cannot read this key back, and the next one is already taken.
    zoteroRecord({ id: "smith-2026:a.b", "citation-key": "김2020" }),
    zoteroRecord({ id: "pp_1_EFGH5678", "citation-key": "kim2020" }),
  ]);
  assert.equal(field(text, "url"), URL);
  assert.equal(field(text, "doi"), "10.1007/978-3-319-24574-4_28");
  assert.equal(
    field(text, "howpublished"),
    "https://example.org/\\textasciitilde{}kim/a\\_b?x=1\\&y=2\\%20z\\#frag",
  );
  const saved = parseReferences("saved.bib", text);
  assert.equal(saved[0].URL, URL);
  assert.deepEqual(
    saved.map((entry) => entry.id),
    ["kim2020", "smith-2026:a.b", "pp_1_EFGH5678"],
  );
});

test("records read from an existing BibTeX file are not escaped twice", () => {
  const source = String.raw`@article{a, title={The {DNA} of R\&D at 50\% in {\LaTeX}: M{\"u}ller~X \_ \# \$5}, author={M{\"u}ller, J{\"o}rg and {World \& Co}}, journal={Computers \& Education}, year={2020}, url={https://example.org/a_b?c=1&d=2%20}}
@misc{b, title="Quoted {A}bc", note={Up to 1\% of $n$}}`;
  const records = parseReferences("existing.bib", source);
  assert.equal(records[0]["container-title"], "Computers & Education");
  const first = referencesBibTeX(records);
  assert.equal(field(first, "journal"), "Computers \\& Education");
  const again = parseReferences("saved.bib", first);
  assert.deepEqual(again, records);
  assert.equal(referencesBibTeX(again), first);
});

test("a file saved with a lone dollar sign by an earlier version opens again", () => {
  const saved =
    "@article{old,\n\tauthor = {Kim, Min},\n\tjournal = {J of $n$},\n\ttitle = {The $100 laptop},\n}\n\n";
  assert.equal(parseReferences("old.bib", saved)[0].title, "The $100 laptop");
  assert.throws(
    () => parseReferences("old.bib", saved.replace("$100", "{100")),
    /could not be read.*unmatched brace/,
  );
});

test("a surname keeps an inner hyphenated particle in BibTeX", () => {
  for (const family of ["al-Hassan", "Abd el-Hafez", "Ibn al-Haytham"]) {
    const record: StudioReference = {
      id: "x",
      type: "book",
      title: "Optics",
      author: [{ family, given: "Amr" }],
    };
    const [read] = parseReferences("a.bib", referencesBibTeX([record]));
    assert.deepEqual(read.author, record.author);
  }
});

test("a Zotero item with its own citation key stays linked to that item", () => {
  const zotero: StudioReference[] = [
    { id: "pp_1_WXYZ2345", type: "book", title: "A", "citation-key": "key17" },
    // A formula that cannot be read makes Studio write entry by entry.
    { id: "pp_1_ABCD2345", type: "book", title: "bad $x{$ y" },
  ];
  for (const records of [zotero, zotero.slice(0, 1)]) {
    const text = referencesBibTeX(records);
    assert.match(text, /@book\{key17,\n\tpaperpilot = \{pp_1_WXYZ2345\},/);
    assert.equal(text.match(/paperpilot = /g)?.length, 1);
    const read = parseReferences("references.bib", text);
    assert.deepEqual(
      read.map((record) => [record.id, zoteroReferenceID(record)]),
      records.map((record) => [record["citation-key"] ?? record.id, record.id]),
    );
    // Adding a manual reference writes the file again.
    const again = referencesBibTeX([
      ...read,
      { id: "manual", type: "book", title: "Manual" },
    ]);
    assert.deepEqual(
      parseReferences("references.bib", again).map(zoteroReferenceID),
      [...records.map((record) => record.id), undefined],
    );
  }
});
