import { getPref } from "../utils/prefs";
import { normalizeResponseLanguage } from "./translation/responseLanguage";

export type ReaderActionName =
  | "explain"
  | "draw"
  | "trace-concept"
  | "show-evidence"
  | "summarize"
  | "translate"
  | "critique"
  | "ask-ai"
  | "find-prior-work"
  | "annotation-ask"
  | "annotation-summarize"
  | "annotation-explain";

/** Actions whose question refers to "the selected passage". */
export function readerActionNeedsPassage(action: ReaderActionName): boolean {
  return (
    action === "explain" ||
    action === "trace-concept" ||
    action === "show-evidence" ||
    action === "summarize" ||
    action === "translate" ||
    action === "annotation-explain" ||
    action === "annotation-summarize"
  );
}

export const MATH_WALKTHROUGH =
  "Walk through the mathematics behind the selected passage. Explain the symbols, shapes when known, and purpose of each step. Flag missing assumptions or unreadable notation.";
const EXPLAIN = "Explain the selected passage in the context of this paper.";
const TRACE_CONCEPT =
  "Where does this paper define and use the selected concept?";
const SHOW_EVIDENCE =
  "What evidence in this paper supports or limits the selected claim?";

/** Keep the submitted question short. Only exact presets receive this guidance,
 * including on Retry. The selection itself stays in the paper workspace. */
export function readerActionGuidance(question: string): string | undefined {
  const grounding =
    "Use the selected text or annotation in its local context and check the full paper when available. If the passage is missing, ask for a selection. Cite exact PDF passages with [[cite:ID]] where available. Distinguish paper statements from your interpretation and disclose gaps.";
  switch (question) {
    case MATH_WALKTHROUGH:
      return [
        grounding,
        "Start with the intuition and the role of this equation in the paper. Preserve notation. Define symbols, units and tensor dimensions when known, including which axes a transformation changes. Label inferred shapes.",
        "Work step by step. Show intermediate expressions and the rule or assumption used at each step. Check dimensions. Include a tiny numerical example if helpful and clearly label invented values as illustrative, separate from results. Where helpful, draw the operations with an interactive parameter and cite the paper next to the drawing.",
        "If notation is unreadable, identify the gap and ask for an area selection instead of inventing terms.",
      ].join("\n");
    case EXPLAIN:
      return [
        grounding,
        "Lead with one plain sentence explaining the meaning here. Then explain why it matters to this paper. Keep the first explanation brief. For short answers, assume no specialist background and use at most three short sentences. For detailed answers, work through the reasoning or a small example after the plain opening.",
        "Use only the relevant approach. For a word or technical term, give its specific sense here and a brief intuitive example if useful. For a sentence, unpack the logic and any unclear references. For a paragraph, connect its main point to the surrounding argument.",
        "For an equation, explain the intuition, symbols, dimensions when known, key operations and purpose. Label any toy example. If extraction garbled the notation, identify what is unreadable and suggest selecting the equation as an area instead of guessing.",
        "For a result, identify the comparison, metric and conditions, then explain what can and cannot be concluded.",
      ].join("\n");
    case TRACE_CONCEPT:
      return [
        grounding,
        "Explain what the selected concept, acronym or symbol means in this paper. Follow it from the earliest definition you can locate through up to three important uses in paper order. Give each location's role and an exact citation when possible.",
        "Give units, axes and tensor shapes where stated. Distinguish definitions from mentions. Keep different senses and reused symbols separate. If no explicit definition is found, say so and label any inferred meaning.",
      ].join("\n");
    case SHOW_EVIDENCE:
      return [
        grounding,
        "Check the selected claim against this paper's methods, results, tables or figures. Look beyond repetitions of the claim. Lead with what is supported, contradicted, or still unclear and cite the strongest direct evidence.",
        "For comparisons, report the baseline, dataset, metric, effect size and statistical testing when available. Flag missing controls, uncertainty or conditions that narrow the claim. Do not infer statistical significance from wording alone or read values from unseen images. If no direct evidence is found, say so.",
      ].join("\n");
    default:
      return undefined;
  }
}

export function buildReaderActionQuestion(
  action: ReaderActionName,
  text?: string,
) {
  switch (action) {
    case "find-prior-work":
      return {
        question: text || "Find prior work for the current selection.",
        autoSubmit: false,
      };
    case "explain":
    case "annotation-explain":
      return { question: EXPLAIN, autoSubmit: true };
    case "draw":
      return {
        question:
          "Draw a visual explanation of the selected passage or the main idea of this paper. Choose the most useful form and add interaction where it helps.",
        autoSubmit: false,
      };
    case "trace-concept":
      return { question: TRACE_CONCEPT, autoSubmit: true };
    case "show-evidence":
      return { question: SHOW_EVIDENCE, autoSubmit: true };
    case "summarize":
    case "annotation-summarize":
      return {
        question:
          "Summarize the selected passage in the context of this paper.",
        autoSubmit: true,
      };
    case "critique":
      return {
        question:
          "Critique the selected passage or this paper: distinguish supported claims, assumptions, limitations, and questions to investigate.",
        autoSubmit: true,
      };
    case "translate": {
      const targetLanguage = normalizeResponseLanguage(
        getPref("responseLanguage"),
      );
      return {
        question: `Translate the selected passage into ${targetLanguage}.`,
        autoSubmit: true,
      };
    }
    case "annotation-ask":
    case "ask-ai":
    default:
      return {
        question: text
          ? "Ask a question about the selected passage."
          : "Ask a question about this annotation.",
        autoSubmit: false,
      };
  }
}
