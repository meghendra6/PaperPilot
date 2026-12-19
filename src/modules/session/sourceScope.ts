import type { ConversationSummary } from "../message/chatTypes";
import type { MessageRecord } from "../message/types";

export interface ConversationSource {
  sourceID: string;
  sourceFingerprint: string;
}

/** A parent item can have several PDFs and an attachment can be replaced. */
export function matchesConversationSource(
  message: MessageRecord,
  source: ConversationSource,
) {
  const request = message.request?.requestContext;
  const context = message.requestContext;
  return (
    Boolean(
      source.sourceID && source.sourceFingerprint && (request || context),
    ) &&
    [request, context].every(
      (entry) =>
        !entry ||
        (entry.sourceID === source.sourceID &&
          entry.contentFingerprint === source.sourceFingerprint),
    )
  );
}

export function matchesConversationSummary(
  summary: ConversationSummary,
  messages: readonly MessageRecord[],
  source: ConversationSource,
) {
  if (summary.sourceFingerprint !== source.sourceFingerprint) return false;
  const index = messages.findIndex(
    (message) => message.id === summary.basedOnMessageId,
  );
  const answer = messages[index];
  if (
    answer?.role !== "assistant" ||
    answer.status !== "done" ||
    !matchesConversationSource(answer, source)
  )
    return false;
  // Older summaries could mix attachments. Only trust one if its entire
  // original prefix can be attributed to this version of this PDF.
  return summary.sourceID !== undefined
    ? summary.sourceID === source.sourceID
    : messages
        .slice(0, index)
        .every((message) => matchesConversationSource(message, source));
}
