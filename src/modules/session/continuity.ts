import { messageStore } from "../message/messageStore";
import { sessionStore } from "./sessionStore";
import { resolveSessionHistoryPrefs } from "./historyPrefs";
import { compactChatDrawings, readingMessageText } from "./readingText";
import {
  matchesConversationSource,
  matchesConversationSummary,
  type ConversationSource,
} from "./sourceScope";

export interface SessionContinuity {
  text: string;
  includedPins: number;
  includedTurns: number;
  omitted: number;
  usedSummary: boolean;
}

export function buildSessionContinuity(
  params: ConversationSource & { sessionId: string; maxChars?: number },
): SessionContinuity {
  const prefs = resolveSessionHistoryPrefs();
  const session = sessionStore.getBySessionId(params.sessionId);
  const messages = messageStore.listRaw(params.sessionId);
  const limit = Math.max(
    0,
    Math.min(24_000, Math.floor(params.maxChars ?? 24_000)),
  );
  const result: SessionContinuity = {
    text: "",
    includedPins: 0,
    includedTurns: 0,
    omitted: 0,
    usedSummary: false,
  };
  const blocks: string[] = [];
  let used = 0;
  const include = (text: string) => {
    const size = text.length + (blocks.length ? 2 : 0);
    if (used + size > limit) {
      result.omitted++;
      return false;
    }
    blocks.push(text);
    used += size;
    return true;
  };
  const byId = new Map(messages.map((message) => [message.id, message]));
  // A pin is a reference to a message. Its old cached text is neither proof
  // of the PDF it came from nor necessarily the current display text.
  const pins = (session?.pins ?? []).flatMap((pin) => {
    const message = byId.get(pin.messageId);
    return message?.role === pin.role &&
      message.status === "done" &&
      (message.role === "user" || prefs.persistAssistantMessages) &&
      matchesConversationSource(message, params)
      ? [message]
      : [];
  });
  const includePin = (pin: (typeof pins)[number]) => {
    if (
      include(
        `${pin.role === "user" ? "User-defined context" : "Pinned assistant interpretation (not verified evidence)"}:\n${readingMessageText(pin)}`,
      )
    )
      result.includedPins++;
  };
  for (const pin of pins.filter((entry) => entry.role === "user"))
    includePin(pin);
  const summary = session?.summary;
  let summaryIndex = -1;
  if (
    prefs.persistAssistantMessages &&
    summary &&
    matchesConversationSummary(summary, messages, params) &&
    include(
      `Model-generated conversation summary (not paper evidence):\n${compactChatDrawings(summary.text)}`,
    )
  ) {
    result.usedSummary = true;
    summaryIndex = messages.findIndex(
      (message) => message.id === summary.basedOnMessageId,
    );
  }
  for (const pin of pins.filter((entry) => entry.role === "assistant"))
    includePin(pin);

  // A retry or a late completion may come after a different question. Pair
  // by the submitted turn, never by whichever question is nearest in the log.
  const answers = new Map<string, number>();
  messages.forEach((message, index) => {
    if (
      message.role === "assistant" &&
      message.status === "done" &&
      message.turnId
    )
      answers.set(message.turnId, index);
  });
  const completed = messages.flatMap((question, index) => {
    if (
      question.role !== "user" ||
      question.status !== "done" ||
      !question.turnId
    )
      return [];
    const answerIndex = answers.get(question.turnId);
    const lastIndex = answerIndex ?? index;
    if (lastIndex <= summaryIndex) return [];
    const attempts = question.attempts;
    if (
      attempts?.length
        ? !attempts.some((attempt) => attempt.state === "completed")
        : answerIndex === undefined
    )
      return [];
    const answer =
      answerIndex === undefined ? undefined : messages[answerIndex];
    if (
      !matchesConversationSource(question, params) ||
      (answer && !matchesConversationSource(answer, params))
    ) {
      result.omitted++;
      return [];
    }
    return [{ question, answer, lastIndex }];
  });
  const recent: string[] = [];
  for (const { question, answer } of completed.sort(
    (a, b) => b.lastIndex - a.lastIndex,
  )) {
    let text = `user: ${readingMessageText(question)}`;
    if (answer && prefs.persistAssistantMessages)
      text += `\nassistant: ${readingMessageText(answer)}`;
    const size = text.length + (used || recent.length ? 2 : 0);
    if (used + size > limit) {
      result.omitted++;
      continue;
    }
    used += size;
    recent.unshift(text);
    result.includedTurns++;
  }
  result.text = [...blocks, ...recent].join("\n\n");
  return result;
}
