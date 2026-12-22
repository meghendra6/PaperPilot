import {
  buildEvidencePromptRules,
  type EvidencePromptSource,
} from "../../outputSchemas";
function dataBlock(tag: string, value: unknown, trust = "source-data") {
  const escaped = String(value).replace(
    new RegExp(`</${tag}`, "gi"),
    `<\\/${tag}`,
  );
  return `<${tag} trust="${trust}">\n${escaped}\n</${tag}>`;
}
function buildCrossPaperQuestionPrompt(params: {
  papers: Array<EvidencePromptSource & Record<string, unknown>>;
  responseLanguage?: string;
}) {
  return `Create one advanced cross-paper mastery question in ${params.responseLanguage || "English"}. Test causal/mechanistic distinctions, evidence, limitations, or transfer—not trivia. Return JSON only: {id,mode,prompt,paperKeys,difficulty,criteria:[{id,description,maxScore,paperKeys,requiredClaims,evidence}]}. Every evidence reference must copy sourceID, libraryID, and attachmentKey from its paper. Keep rubrics hidden from learner UI.\n${buildEvidencePromptRules(params.papers[0])}\n${dataBlock("papers", JSON.stringify(params.papers))}`;
}
function buildCrossPaperGradePrompt(params: {
  question: unknown;
  answer: string;
  paperContexts: Array<EvidencePromptSource & Record<string, unknown>>;
  responseLanguage?: string;
}) {
  return `Grade the answer against the hidden rubric. Return JSON only: {criterionScores:[{criterionId,score,feedback,evidence}],feedback,misconceptions,graderConfidence}. Every evidence reference must copy sourceID, libraryID, and attachmentKey from its paper. Never award more than maxScore. Answer in ${params.responseLanguage || "English"}.\n${buildEvidencePromptRules(params.paperContexts[0])}\n${dataBlock("question", JSON.stringify(params.question), "validated-data")}\n${dataBlock("learner_answer", params.answer, "untrusted-data")}\n${dataBlock("papers", JSON.stringify(params.paperContexts))}`;
}

export { buildCrossPaperGradePrompt, buildCrossPaperQuestionPrompt };
