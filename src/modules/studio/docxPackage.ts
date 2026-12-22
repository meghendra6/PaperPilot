import type { SuperDoc } from "@paperpilot/studio-editor";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const DOCUMENT = "word/document.xml";
const STYLES = "word/styles.xml";
const RELATIONSHIPS = "word/_rels/document.xml.rels";
const CONTENT_TYPES = "[Content_Types].xml";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006";

type Bytes = Uint8Array<ArrayBufferLike>;

function xmlParts(bytes: Bytes) {
  return unzipSync(bytes, {
    filter: (entry) => /\.(?:xml|rels)$/i.test(entry.name),
  });
}

/** Replaces parts; without any, the caller gets its own bytes back. */
function withParts(bytes: Bytes, parts: Record<string, Bytes>): Bytes {
  return Object.keys(parts).length
    ? zipSync({ ...unzipSync(bytes), ...parts })
    : bytes;
}

/** Adds a last child to a root element, which may be written as `<root/>`. */
function append(xml: string, root: string, child: string) {
  const end = `</${root}>`;
  const open = xml.replace(
    new RegExp(`<${root}\\b([^>]*)/>`),
    `<${root}$1>${end}`,
  );
  return open.includes(end) ? open.replace(end, child + end) : undefined;
}

/**
 * Prepares a stored DOCX for SuperDoc. SuperDoc cannot write a document that
 * has no styles or relationships part, and it opens one with an empty section
 * as a blank page. macOS TextEdit saves such files. The added parts state the
 * defaults that apply without them. Other documents keep their bytes.
 */
export function openableDocx(bytes: Bytes): Bytes {
  let parts: Record<string, Bytes>;
  try {
    parts = xmlParts(bytes);
  } catch {
    // SuperDoc reports a file that is not a readable package.
    return bytes;
  }
  if (!parts[DOCUMENT] || !parts[CONTENT_TYPES]) return bytes;
  const fixed: Record<string, Bytes> = {};
  const body = strFromU8(parts[DOCUMENT]);
  const filled = body.replace(
    /<w:sectPr\b([^>]*?)(?:\/>|>\s*<\/w:sectPr>)/g,
    '<w:sectPr$1><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>',
  );
  if (filled !== body) fixed[DOCUMENT] = strToU8(filled);

  // SuperDoc also reads word/styles1.xml to word/styles5.xml.
  const hasStyles = Object.keys(parts).some((name) =>
    /^word\/styles[1-5]?\.xml$/.test(name),
  );
  if (!hasStyles || !parts[RELATIONSHIPS]) {
    const relationships = parts[RELATIONSHIPS]
      ? strFromU8(parts[RELATIONSHIPS])
      : `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;
    const related = /\/relationships\/styles["']/.test(relationships)
      ? relationships
      : append(
          relationships,
          "Relationships",
          `<Relationship Id="rIdStyles" Type="${OFFICE}/relationships/styles" Target="styles.xml"/>`,
        );
    const types = strFromU8(parts[CONTENT_TYPES]);
    const typed = /PartName=["']\/word\/styles\.xml["']/.test(types)
      ? types
      : append(
          types,
          "Types",
          `<Override PartName="/${STYLES}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`,
        );
    if (related && typed) {
      fixed[RELATIONSHIPS] = strToU8(related);
      fixed[CONTENT_TYPES] = strToU8(typed);
      if (!hasStyles)
        fixed[STYLES] = strToU8(
          `${HEAD}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
        );
    }
  }
  return withParts(bytes, fixed);
}

/** True when the body of a stored DOCX has text or a picture. */
export function hasContent(bytes: Bytes) {
  const body = xmlParts(bytes)[DOCUMENT];
  return (
    !!body &&
    /<w:t(?: [^>]*)?>\s*[^\s<]|<w:(?:drawing|pict|object)\b/.test(
      strFromU8(body),
    )
  );
}

/**
 * Writes the open document. When SuperDoc cannot write it, SuperDoc returns
 * the file that it opened, without the edits and without an error. That file
 * is always a File; a document that SuperDoc wrote is a plain Blob.
 */
export async function writeDocx(
  editor: Pick<SuperDoc, "exportEditorsToDOCX">,
): Promise<Bytes> {
  const [file] = await editor.exportEditorsToDOCX({ commentsType: "external" });
  if (!(file instanceof Blob) || file instanceof File)
    throw new Error(
      "This Word document could not be saved. Your edits are still open but not stored. Copy new text to another place before you close it.",
    );
  return new Uint8Array(await file.arrayBuffer());
}
