import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  cslSource,
  insertWordCitation,
  refreshWordReferences,
  repairWordNames,
  wordSource,
} from "../src/modules/studio/docxReferences";
import {
  formatReferences,
  parseReferences,
  referencesBibTeX,
  type StudioReference,
} from "../src/modules/studio/references";

// The pinned editor imports and exports real packages without a browser.
const { Editor } = createRequire(
  resolve(__dirname, "../packages/studio-editor/package.json"),
)("superdoc/super-editor");
type WordEditor = Parameters<typeof insertWordCitation>[0];
type Names = NonNullable<StudioReference["author"]>;

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WORD =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const DRAFT = zipSync(
  Object.fromEntries(
    Object.entries({
      "[Content_Types].xml": `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
      "_rels/.rels": `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`,
      "word/_rels/document.xml.rels": `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`,
      "word/styles.xml": `${HEAD}<w:styles ${WORD}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
      "word/document.xml": `${HEAD}<w:document ${WORD}><w:body><w:p><w:r><w:t>Draft text.</w:t></w:r></w:p></w:body></w:document>`,
    }).map(([name, xml]) => [name, strToU8(xml)]),
  ),
);

type Bytes = typeof DRAFT;
/** Opens a draft, edits it and returns the parts that it writes. */
async function edit(
  bytes: Bytes,
  action: (editor: WordEditor) => unknown,
): Promise<{ bytes: Bytes; text: string; sources: string }> {
  const editor = await Editor.open(Buffer.from(bytes), {
    isHeadless: true,
    telemetry: { enabled: false },
  });
  try {
    await action(editor);
    const written = new Uint8Array(await editor.exportDocx());
    const parts = unzipSync(written);
    return {
      bytes: written,
      text: strFromU8(parts["word/document.xml"])
        .replace(/<\/w:p>/g, "\n")
        .replace(/<[^>]+>/g, ""),
      sources: strFromU8(parts["customXml/item1.xml"]),
    };
  } finally {
    editor.destroy();
  }
}

const book = (author: Names, id = "x"): StudioReference => ({
  id,
  type: "book",
  title: "Visualizing data",
  author,
  issued: { "date-parts": [[2008]] },
});
const NAMES: Array<[Names[number], { last: string; first?: string }]> = [
  [
    {
      family: "Maaten",
      given: "Laurens",
      "non-dropping-particle": "van der",
    },
    { last: "van der Maaten", first: "Laurens" },
  ],
  [
    { family: "Beethoven", given: "Ludwig", "dropping-particle": "van" },
    { last: "Beethoven", first: "Ludwig van" },
  ],
  [
    {
      family: "Fontaine",
      given: "Jean",
      "dropping-particle": "de",
      "non-dropping-particle": "La",
    },
    { last: "La Fontaine", first: "Jean de" },
  ],
  [
    { family: "Alembert", given: "Jean", "non-dropping-particle": "d'" },
    { last: "d'Alembert", first: "Jean" },
  ],
  [
    { family: "Hassan", given: "Omar", "non-dropping-particle": "al-" },
    { last: "al-Hassan", first: "Omar" },
  ],
  [
    { family: "King", given: "Martin Luther", suffix: "Jr." },
    { last: "King", first: "Martin Luther, Jr." },
  ],
  [
    { literal: "World Health Organization" },
    { last: "World Health Organization" },
  ],
  [{ family: "Plato" }, { last: "Plato" }],
  [
    { family: "Maaten", "non-dropping-particle": "van der" },
    { last: "van der Maaten" },
  ],
];

test("a Word source keeps every part of a name and cites like the reference", () => {
  for (const [name, stored] of NAMES) {
    const record = book([name]);
    const source = wordSource(record);
    assert.deepEqual(source.fields?.authors, [stored]);
    const read = cslSource({ sourceId: "source-1", ...source }, "x");
    const snapshot = parseReferences("a.bib", referencesBibTeX([record]))[0];
    for (const style of ["apa", "vancouver", "harvard1"])
      for (const kind of ["citation", "bibliography"] as const) {
        const format = (entry: StudioReference) =>
          formatReferences([entry], ["x"], style, kind);
        assert.equal(format(read), format(record));
        assert.equal(format(snapshot), format(record));
      }
  }
});

test("a source that Word wrote keeps the middle name", () => {
  const read = cslSource({
    sourceId: "Knu97",
    type: "book",
    fields: {
      title: "Algorithms",
      authors: [{ last: "Knuth", first: "Donald", middle: "E." }],
    },
  });
  assert.deepEqual(read.author, [{ family: "Knuth", given: "Donald E." }]);
});

test("citation fields and bibliographies show the full surname", async () => {
  const { text, sources } = await edit(DRAFT, async (editor) => {
    await insertWordCitation(editor, [book([NAMES[0][0]])]);
    refreshWordReferences(editor, "apa", undefined, true);
  });
  assert.match(text, /\(van der Maaten, 2008\)/);
  assert.match(text, /BIBLIOGRAPHYvan der Maaten, L\. \(2008\)/);
  assert.match(sources, /<b:Last>van der Maaten<\/b:Last>/);
});

test("a draft from version 1.0.3 gets the full surname back", async () => {
  const record = book([NAMES[0][0]]);
  const other = { ...book([{ family: "Maaten", given: "Laurens" }]) };
  other.title = "A paper by another Maaten";
  // Version 1.0.3 stored the source without the particle.
  const old = await edit(DRAFT, async (editor) => {
    await insertWordCitation(editor, [
      book([{ family: "Maaten", given: "Laurens" }]),
      other,
    ]);
    refreshWordReferences(editor, "apa", undefined, true);
  });
  assert.match(old.text, /\(Maaten, 2008b, 2008a\)/);

  const refreshed = await edit(old.bytes, (editor) => {
    repairWordNames(editor, [record]);
    refreshWordReferences(editor, "apa", undefined, true);
  });
  assert.match(refreshed.text, /\(Maaten, 2008; van der Maaten, 2008\)/);
  assert.match(refreshed.sources, /<b:Last>van der Maaten<\/b:Last>/);
  assert.match(refreshed.sources, /<b:Last>Maaten<\/b:Last>/);

  // Citing the paper again uses the repaired source, not a second one.
  const cited = await edit(old.bytes, (editor) =>
    insertWordCitation(editor, [record]),
  );
  assert.equal(cited.sources.match(/<b:Source>/g)?.length, 2);
  assert.match(cited.sources, /<b:Last>van der Maaten<\/b:Last>/);
});

test("references that are imported again match the sources of an older draft", async () => {
  const cases: Array<[Names[number], Names[number], RegExp]> = [
    [
      { family: "Hassan", given: "Omar", "non-dropping-particle": "al-" },
      { family: "Hassan", given: "Omar" },
      /\(al-Hassan, 2008\)/,
    ],
    [
      { family: "Beethoven", given: "Ludwig", "dropping-particle": "van" },
      { family: "Beethoven", given: "Ludwig" },
      /\(Beethoven, 2008\)/,
    ],
  ];
  cases.push(
    [
      { family: "Berg", given: "Jan", "non-dropping-particle": "v.d." },
      { family: "Berg", given: "Jan" },
      /\(v\.d\. Berg, 2008\)/,
    ],
    [
      { family: "Hoff", given: "Jacobus", "dropping-particle": "van 't" },
      { family: "Hoff", given: "Jacobus" },
      /\(Hoff, 2008\)/,
    ],
  );
  for (const [name, short, citation] of cases) {
    const title = "Vitamin\u00a0D and bone";
    // Version 1.0.3 stored short names.
    const old = await edit(DRAFT, (editor) =>
      insertWordCitation(editor, [{ ...book([short]), title }]),
    );
    const [record] = parseReferences(
      "a.bib",
      referencesBibTeX([{ ...book([name]), title }]),
    );
    const cited = await edit(old.bytes, async (editor) => {
      await insertWordCitation(editor, [record]);
      refreshWordReferences(editor, "apa", undefined, true);
    });
    assert.equal(cited.sources.match(/<b:Source>/g)?.length, 1);
    assert.match(cited.text, citation);
    // A reference file that has only the short name changes nothing.
    const kept = await edit(cited.bytes, (editor) =>
      repairWordNames(editor, [{ ...book([short]), title }]),
    );
    assert.equal(
      kept.sources.match(/<b:Author>.*<\/b:Author>/s)?.[0],
      cited.sources.match(/<b:Author>.*<\/b:Author>/s)?.[0],
    );
  }
});

test("a source of another author or with a corrected name is left alone", async () => {
  const report = (author: Names[number]) => book([author]);
  const pairs: Array<[Names[number], Names[number]]> = [
    [{ literal: "Ministry of health" }, { literal: "Ministry of education" }],
    [
      { family: "Kim", given: "Min-su" },
      { family: "Kim", given: "Min-jun" },
    ],
    [
      { family: "Berg", given: "Anna", "non-dropping-particle": "van" },
      { family: "Berg", given: "Anna", "non-dropping-particle": "van der" },
    ],
  ];
  for (const [stored, other] of pairs) {
    const draft = await edit(DRAFT, (editor) =>
      insertWordCitation(editor, [report(stored)]),
    );
    const author = (sources: string) =>
      sources.match(/<b:Author>.*<\/b:Author>/s)?.[0];
    const refreshed = await edit(draft.bytes, (editor) =>
      repairWordNames(editor, [report(other)]),
    );
    assert.equal(author(refreshed.sources), author(draft.sources));
    const both = await edit(draft.bytes, (editor) =>
      insertWordCitation(editor, [report(other)]),
    );
    assert.equal(both.sources.match(/<b:Source>/g)?.length, 2);
  }
});
