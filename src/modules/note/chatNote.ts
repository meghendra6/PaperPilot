import type { DrawingSnapshot } from "../components/drawingSnapshot";
import type { MessageRecord } from "../message/types";
import { citationForDisplay } from "../message/chatCitations";
import { assertRequestContextCurrent } from "../context/requestContext";
import {
  compactChatDrawings,
  readingQuestionText,
} from "../session/readingText";

declare const Zotero: any;
const escape = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
export async function resolveChatNoteTarget(message: MessageRecord) {
  const snapshot = message.requestContext ?? message.request?.requestContext;
  if (!snapshot)
    throw new Error(
      "This older message has no captured PDF source. Ask again before saving a source-linked note.",
    );
  await assertRequestContextCurrent(snapshot);
  const item = await Zotero.Items.getAsync(snapshot.itemID);
  if (item?.isAttachment?.())
    throw new Error(
      "Create a parent bibliographic item before saving this answer as its note.",
    );
  if (!item) throw new Error("The original source paper is unavailable.");
  return {
    itemID: Number(item.id),
    libraryID: Number(item.libraryID),
    title: String(item.getField("title") || "Untitled paper"),
    sourceID: snapshot.sourceID,
  };
}
export interface ChatNoteContext {
  question?: string;
  sessionID?: string;
  drawings?: DrawingSnapshot[];
}
export function buildChatNotePreview(
  message: MessageRecord,
  target: { title: string; libraryID: number; sourceID: string },
  context: ChatNoteContext = {},
): string {
  const question = readingQuestionText(
    context.question ||
      message.request?.question ||
      (message.role === "user"
        ? message.text
        : "Original question unavailable"),
    message.requestContext ?? message.request?.requestContext,
    true,
  );
  const passages = message.citations
    ?.map(citationForDisplay)
    .map((citation) => {
      const status =
        citation.status === "verified"
          ? "PDF location matched"
          : `Location ${citation.status}`;
      const page =
        citation.pageIndex === undefined
          ? ""
          : ` · PDF page ${citation.pageIndex + 1}`;
      return `[${citation.id}] ${status} · ${citation.sourceID}${page}\n${citation.quote}`;
    });
  const conversation =
    context.sessionID || message.provenance?.sessionId || "unavailable";
  const source = [
    `Source: ${target.sourceID}`,
    `Conversation: ${conversation}`,
    `Message: ${message.id}`,
  ];
  if (message.provenance) {
    source.push(
      `Original conversation: ${message.provenance.sessionId}`,
      `Original message: ${message.provenance.messageId}`,
    );
  }
  return [
    `Destination: ${target.title} (library ${target.libraryID})`,
    `Question\n${question}`,
    `Answer\n${compactChatDrawings(message.text)}`,
    "AI interpretation. A matched PDF passage confirms its location, not the claim's truth.",
    `Source passages\n${passages?.join("\n\n") || "No locally matched passage was attached to this answer."}`,
    source.join("\n"),
  ].join("\n\n");
}
export function buildChatNoteHtml(
  message: MessageRecord,
  sourceTitle: string,
  context: ChatNoteContext = {},
): string {
  const snapshot = message.requestContext ?? message.request?.requestContext;
  return `<h1>Paper Pilot conversation</h1><pre>${escape(buildChatNotePreview(message, { title: sourceTitle, libraryID: snapshot?.source?.libraryID ?? 0, sourceID: snapshot?.sourceID ?? "unavailable" }, context))}</pre>`;
}
export async function saveChatMessageToNote(
  message: MessageRecord,
  expected: { itemID: number; libraryID: number; sourceID: string },
  context: ChatNoteContext = {},
) {
  // Rasterize before writing anything. The user can retry without images.
  const images = [];
  for (const drawing of context.drawings ?? [])
    images.push({ drawing, blob: await drawing.png() });
  const target = await resolveChatNoteTarget(message);
  if (
    target.itemID !== expected.itemID ||
    target.libraryID !== expected.libraryID ||
    target.sourceID !== expected.sourceID
  )
    throw new Error("The note destination changed. Preview it again.");
  const note = new Zotero.Item("note");
  note.libraryID = target.libraryID;
  note.parentID = target.itemID;
  const html = buildChatNoteHtml(message, target.title, context);
  note.setNote(html);
  await note.saveTx();
  if (images.length) {
    try {
      const figures: string[] = [];
      for (const { drawing, blob } of images) {
        const image = await Zotero.Attachments.importEmbeddedImage({
          blob,
          parentItemID: note.id,
        });
        const width = Math.min(drawing.width, 640);
        figures.push(
          `<p><img data-attachment-key="${escape(image.key)}" width="${width}" height="${Math.round((width * drawing.height) / drawing.width)}" alt="${escape(drawing.caption)}"></p><p>${escape(drawing.caption)}</p>`,
        );
      }
      note.setNote(html + figures.join(""));
      await note.saveTx();
    } catch (error) {
      // Only the just-created child note and its embedded images are ours.
      await note.eraseTx();
      throw error;
    }
  }
  return note.id as number;
}
