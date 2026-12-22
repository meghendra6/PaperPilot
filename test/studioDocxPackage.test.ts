import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  hasContent,
  openableDocx,
  writeDocx,
} from "../src/modules/studio/docxPackage";

const EDITOR = resolve(__dirname, "../packages/studio-editor");
// The pinned editor imports and exports real packages without a browser.
const { Editor } = createRequire(resolve(EDITOR, "package.json"))(
  "superdoc/super-editor",
);

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const WORD =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const paragraph = (text: string) =>
  `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** The parts that macOS TextEdit writes: no styles, and an empty section. */
function textEditDocx(parts: Record<string, string> = {}) {
  const files: Record<string, string> = {
    "[Content_Types].xml": `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `${HEAD}<w:document ${WORD}><w:body>${paragraph("First paragraph.")}${paragraph("Second paragraph.")}<w:sectPr></w:sectPr></w:body></w:document>`,
    ...parts,
  };
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, xml]) => [name, strToU8(xml)]),
    ),
  );
}

/** Opens a package in the editor, types a word and returns what it writes. */
async function edit(bytes: ReturnType<typeof openableDocx>) {
  const error = console.error;
  console.error = () => {};
  const editor = await Editor.open(Buffer.from(bytes), {
    isHeadless: true,
    telemetry: { enabled: false },
  });
  try {
    const opened: string = editor.state.doc.textContent;
    editor.commands.insertContentAt(2, "TYPED ", { asText: true });
    const parts = unzipSync(new Uint8Array(await editor.exportDocx()));
    return {
      opened,
      written: strFromU8(parts["word/document.xml"]),
      parts,
    };
  } finally {
    editor.destroy();
    console.error = error;
  }
}

test("a TextEdit document opens with its text and can be written after an edit", async () => {
  const { opened, written, parts } = await edit(openableDocx(textEditDocx()));
  assert.equal(opened, "First paragraph.Second paragraph.");
  assert.match(written, /TYPED/);
  assert.match(written, /Second paragraph\./);
  assert.match(strFromU8(parts["word/styles.xml"]), /w:styleId="Normal"/);
  const count = (part: string, text: RegExp) =>
    strFromU8(parts[part]).match(text)?.length;
  assert.equal(count("[Content_Types].xml", /\/word\/styles\.xml/g), 1);
  assert.equal(
    count("word/_rels/document.xml.rels", /\/relationships\/styles"/g),
    1,
  );
});

test("a document without styles or relationships can be written after an edit", async () => {
  const body = `${HEAD}<w:document ${WORD}><w:body>${paragraph("Body.")}</w:body></w:document>`;
  await assert.rejects(edit(textEditDocx({ "word/document.xml": body })));
  for (const relationships of [
    undefined,
    `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
    // The styles part is gone, but the package still refers to it.
    `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id='rId1' Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles' Target='styles.xml'/></Relationships>`,
  ]) {
    const { written, parts } = await edit(
      openableDocx(
        textEditDocx({
          "word/document.xml": body,
          ...(relationships
            ? { "word/_rels/document.xml.rels": relationships }
            : {}),
        }),
      ),
    );
    assert.match(written, /TYPED/);
    assert.equal(
      strFromU8(parts["word/_rels/document.xml.rels"]).match(
        /\/relationships\/styles"/g,
      )?.length,
      1,
    );
  }
});

test("a complete document and an unreadable file keep their bytes", () => {
  const complete = textEditDocx({
    "word/document.xml": `${HEAD}<w:document ${WORD}><w:body>${paragraph("Body.")}<w:sectPr><w:titlePg/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `${HEAD}<w:styles ${WORD}/>`,
    "word/_rels/document.xml.rels": `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
  });
  assert.equal(openableDocx(complete), complete);
  const text = strToU8("not a package");
  assert.equal(openableDocx(text), text);
});

test("only a stored body with text or a picture counts as content", () => {
  const body = (xml: string) =>
    hasContent(
      textEditDocx({
        "word/document.xml": `<w:document ${WORD}><w:body>${xml}</w:body></w:document>`,
      }),
    );
  assert.equal(body(paragraph("Text")), true);
  assert.equal(body("<w:p><w:r><w:drawing/></w:r></w:p>"), true);
  assert.equal(body(`<w:p/>${paragraph(" ")}<w:tbl/>`), false);
});

test("the opened file that SuperDoc returns after a failed export is not a save", async () => {
  const returns = (files: Blob[]) => ({
    exportEditorsToDOCX: () => Promise.resolve(files),
  });
  assert.deepEqual(
    [...(await writeDocx(returns([new Blob(["written"])])))],
    [...strToU8("written")],
  );
  for (const files of [[new File(["opened"], "document.docx")], []])
    await assert.rejects(writeDocx(returns(files)), /could not be saved/);
});

test("the pinned SuperDoc still keeps the opened document as a File", () => {
  const chunks = resolve(EDITOR, "node_modules/superdoc/dist/chunks");
  const source = readdirSync(chunks)
    .filter((name) => /^create-theme-.*\.es\.js$/.test(name))
    .map((name) => readFileSync(resolve(chunks, name), "utf8"))
    .join("\n");
  assert.match(source, /_blobToFile = \([^)]*\) => \{\s*return new File\(/);
  assert.match(source, /return fallbackDocx\(\);/);
});
