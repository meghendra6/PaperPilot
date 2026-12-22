import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  docxTexts,
  hasContent,
  openableDocx,
  wellFormedDocx,
  writeDocx,
  xmlText,
} from "../src/modules/studio/docxPackage";
import { documentText } from "../src/modules/studio/documentText";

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
async function edit(bytes: ReturnType<typeof openableDocx>, typed = "TYPED ") {
  const error = console.error;
  console.error = () => {};
  const editor = await Editor.open(Buffer.from(bytes), {
    isHeadless: true,
    telemetry: { enabled: false },
  });
  try {
    const opened: string = editor.state.doc.textContent;
    editor.commands.insertContentAt(2, typed, { asText: true });
    const bytes = new Uint8Array(await editor.exportDocx());
    const parts = unzipSync(bytes);
    return {
      opened,
      bytes,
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

/** What SuperDoc returns to `writeDocx`. */
const returns = (files: Blob[]) => ({
  exportEditorsToDOCX: () => Promise.resolve(files),
});

test("the opened file that SuperDoc returns after a failed export is not a save", async () => {
  assert.deepEqual(
    [...(await writeDocx(returns([new Blob(["written"])])))],
    [...strToU8("written")],
  );
  for (const files of [[new File(["opened"], "document.docx")], []])
    await assert.rejects(writeDocx(returns(files)), /could not be saved/);
});

// eslint-disable-next-line no-control-regex -- XML 1.0 forbids these.
const FORBIDDEN = /[\0-\x08\v\f\x0e-\x1f\ufffe\uffff]/;
/** The files of a draft that 1.0.3 stored with characters from a PDF. */
const forbiddenDraft = () => {
  const office =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  return textEditDocx({
    "word/_rels/document.xml.rels": `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${office}/header" Target="header1.xml"/><Relationship Id="rId3" Type="${office}/footnotes" Target="footnotes.xml"/><Relationship Id="rId4" Type="${office}/comments" Target="comments.xml"/></Relationships>`,
    "word/styles.xml": `${HEAD}<w:styles ${WORD}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
    "word/header1.xml": `${HEAD}<w:hdr ${WORD}>${paragraph("Run\u0002ning head")}</w:hdr>`,
    "word/footnotes.xml": `${HEAD}<w:footnotes ${WORD}><w:footnote w:id="1">${paragraph("A foot\u0002note")}</w:footnote></w:footnotes>`,
    "word/comments.xml": `${HEAD}<w:comments ${WORD}><w:comment w:id="0" w:author="You" w:date="2026-01-01T00:00:00Z">${paragraph("A com\u0002ment")}</w:comment></w:comments>`,
    "word/document.xml": `${HEAD}<w:document ${WORD} xmlns:r="${office}"><w:body><w:p><w:commentRangeStart w:id="0"/><w:r><w:t>atten\u0002tion\u000bspan</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
  });
};

test("text that XML forbids is removed from every part of a written document", async () => {
  assert.equal(xmlText("a\tb\nc\rd \ud83d\ude00"), "a\tb\nc\rd \ud83d\ude00");
  const { bytes } = await edit(
    forbiddenDraft(),
    "one\u000btwo\u000cthree\u0002\ufffe \ud83d end \ud83d\ude00 ",
  );
  assert.match(strFromU8(unzipSync(bytes)["word/document.xml"]), FORBIDDEN);
  const parts = unzipSync(await writeDocx(returns([new Blob([bytes])])));
  for (const [name, part] of Object.entries(parts))
    assert.doesNotMatch(strFromU8(part), FORBIDDEN, name);
  const text = (name: string) =>
    strFromU8(parts[name])
      .replace(/<w:instrText.*?<\/w:instrText>/g, "")
      .replace(/<[^>]+>/g, "");
  assert.match(
    text("word/document.xml"),
    /one two three \ufffd end \u{1f600} /u,
  );
  assert.match(text("word/document.xml"), /attention span/);
  assert.match(text("word/header1.xml"), /Running head/);
  assert.match(text("word/footnotes.xml"), /A footnote/);
  assert.match(text("word/comments.xml"), /A comment/);
});

test("a stored draft with forbidden text can be exported and read as context", () => {
  const draft = forbiddenDraft();
  const fixed = wellFormedDocx(draft);
  for (const part of Object.values(unzipSync(fixed)))
    assert.doesNotMatch(strFromU8(part), FORBIDDEN);
  assert.equal(wellFormedDocx(fixed), fixed);
  assert.equal(
    documentText("draft.docx", draft, (xml) => {
      // A browser reports a parser error for these characters; xmldom does not.
      assert.doesNotMatch(xml, FORBIDDEN);
      return new DOMParser().parseFromString(
        xml,
        "application/xml",
      ) as unknown as Document;
    }),
    "attention span",
  );
});

test("an XML part in UTF-16 keeps its bytes", () => {
  const codes = Array.from("\ufeff<a>text</a>", (char) => char.charCodeAt(0));
  const utf16 = new Uint8Array(new Uint16Array(codes).buffer);
  const bytes = zipSync({ "customXml/item1.xml": utf16 });
  assert.equal(wellFormedDocx(bytes), bytes);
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

test("the text of a Word file is read by part, with notes and headers", () => {
  const notes = (text: string) =>
    `${HEAD}<w:footnotes ${WORD}><w:footnote w:id="1">${paragraph(text)}</w:footnote></w:footnotes>`;
  const file = textEditDocx({
    "word/footnotes.xml": notes("A note."),
    "word/header1.xml": `${HEAD}<w:hdr ${WORD}><w:p><w:r><w:t>Head</w:t><w:tab/><w:delText>er</w:delText></w:r></w:p></w:hdr>`,
    "word/styles.xml": `${HEAD}<w:styles ${WORD}/>`,
  });
  assert.deepEqual(docxTexts(file), {
    "word/document.xml": "First paragraph.\nSecond paragraph.\n",
    "word/footnotes.xml": "A note.\n",
    "word/header1.xml": "Header\n",
  });
  assert.deepEqual(docxTexts(strToU8("not a package")), {});
});
