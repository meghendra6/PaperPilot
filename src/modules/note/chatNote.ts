import type { DrawingSnapshot } from "../components/drawingSnapshot";
import type { MessageRecord } from "../message/types";
import { citationForDisplay } from "../message/chatCitations";
import { assertRequestContextCurrent } from "../context/requestContext";
import { tr } from "../ui/readerLocale";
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
      tr(
        "This older message has no captured PDF source. Ask again before saving a source-linked note.",
        "이전 메시지에 원본 PDF 정보가 없습니다. 다시 질문한 뒤 노트로 저장해 주세요.",
      ),
    );
  await assertRequestContextCurrent(snapshot);
  const item = await Zotero.Items.getAsync(snapshot.itemID);
  if (item?.isAttachment?.())
    throw new Error(
      tr(
        "Create a parent bibliographic item before saving this answer as its note.",
        "노트를 저장하려면 먼저 PDF의 상위 서지 항목을 만들어 주세요.",
      ),
    );
  if (!item)
    throw new Error(
      tr(
        "The original source paper is unavailable.",
        "원본 논문을 찾을 수 없습니다.",
      ),
    );
  return {
    itemID: Number(item.id),
    libraryID: Number(item.libraryID),
    title: String(
      item.getField("title") || tr("Untitled paper", "제목 없는 논문"),
    ),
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
        : tr("Original question unavailable", "원래 질문을 찾을 수 없습니다.")),
    message.requestContext ?? message.request?.requestContext,
    true,
  );
  const passages = message.citations
    ?.map(citationForDisplay)
    .map((citation) => {
      const status = tr(
        citation.status === "verified"
          ? "PDF location matched"
          : `Location ${citation.status}`,
        {
          verified: "PDF 위치 확인됨",
          unverified: "위치 미확인",
          "not-found": "원문에서 찾지 못함",
          "source-unavailable": "원문을 열 수 없음",
          stale: "원문 변경으로 재확인 필요",
        }[citation.status] || "위치 미확인",
      );
      const page =
        citation.pageIndex === undefined
          ? ""
          : tr(
              ` · PDF page ${citation.pageIndex + 1}`,
              ` · PDF ${citation.pageIndex + 1}쪽`,
            );
      return `[${citation.id}] ${status} · ${citation.sourceID}${page}\n${citation.quote}`;
    });
  const conversation =
    context.sessionID ||
    message.provenance?.sessionId ||
    tr("unavailable", "알 수 없음");
  const source = [
    `${tr("Source", "출처")}: ${target.sourceID}`,
    `${tr("Conversation", "대화")}: ${conversation}`,
    `${tr("Message", "메시지")}: ${message.id}`,
  ];
  if (message.provenance) {
    source.push(
      `${tr("Original conversation", "원래 대화")}: ${message.provenance.sessionId}`,
      `${tr("Original message", "원래 메시지")}: ${message.provenance.messageId}`,
    );
  }
  return [
    tr(
      `Destination: ${target.title} (library ${target.libraryID})`,
      `저장 위치 · ${target.title} (라이브러리 ${target.libraryID})`,
    ),
    `${tr("Question", "질문")}\n${question}`,
    `${tr("Answer", "AI 답변")}\n${compactChatDrawings(message.text, tr("Illustration", "그림"))}`,
    tr(
      "AI interpretation. A matched PDF passage confirms its location, not the claim's truth.",
      "AI가 해석한 내용입니다. PDF 위치가 일치해도 답변의 정확성은 원문과 대조해 주세요.",
    ),
    `${tr("Source passages", "근거 구절")}\n${passages?.join("\n\n") || tr("No locally matched passage was attached to this answer.", "이 답변에 첨부된 원문 구절이 없습니다.")}`,
    source.join("\n"),
  ].join("\n\n");
}
export function buildChatNoteHtml(
  message: MessageRecord,
  sourceTitle: string,
  context: ChatNoteContext = {},
): string {
  const snapshot = message.requestContext ?? message.request?.requestContext;
  return `<h1>${tr("Paper Pilot conversation", "Paper Pilot 대화")}</h1><pre>${escape(buildChatNotePreview(message, { title: sourceTitle, libraryID: snapshot?.source?.libraryID ?? 0, sourceID: snapshot?.sourceID ?? tr("unavailable", "알 수 없음") }, context))}</pre>`;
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
    throw new Error(
      tr(
        "The note destination changed. Preview it again.",
        "저장 위치가 변경되었습니다. 미리보기를 다시 확인해 주세요.",
      ),
    );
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
