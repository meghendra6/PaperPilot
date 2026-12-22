import { buildEvidencePromptRules } from "../../outputSchemas";
import type { MatrixColumn, PaperPromptInput } from "../contracts";
function sourceBlock(tag: string, value: unknown) {
  const escaped = String(value).replace(
    new RegExp(`</${tag}`, "gi"),
    `<\\/${tag}`,
  );
  return `<${tag} trust="source-data">\n${escaped}\n</${tag}>`;
}
function buildEvidenceMatrixExtractionPrompt(
  params: PaperPromptInput & {
    columns: MatrixColumn[];
    /** The paper context leaves out part of the paper. */
    partlyRead?: boolean;
  },
) {
  const cols = params.columns
    .map(
      (c) =>
        `- ${c.id} (${c.valueType}): ${c.question}${c.enumValues ? ` Allowed: ${c.enumValues.join(", ")}` : ""}${c.requiredEvidence ? " Evidence required." : ""}`,
    )
    .join("\n");
  const sourceIdentity = params.sourceID
    ? `Every evidence reference must also use sourceID ${JSON.stringify(params.sourceID)} and libraryID ${JSON.stringify(params.libraryID)}.`
    : "";
  const partialText = params.partlyRead
    ? `The supplied text is only part of this paper, because the paper is too long to supply in full. Use null when the supplied text does not contain a value. Never write that the paper does not report something, and answer false only when the supplied text says so.\n`
    : "";
  return `Extract a row for an evidence matrix. Answer in ${params.responseLanguage || "English"}. Return JSON only: {title,cells:[{columnId,value,confidence,evidence,notes?}]}.
Do not infer unavailable values; use null. Use attachmentKey ${JSON.stringify(params.attachmentKey)} for evidence.
${sourceIdentity}
${buildEvidencePromptRules(params)}
${partialText}Columns:\n${cols}\n${sourceBlock("paper_context", params.paperContext)}`;
}

export { buildEvidenceMatrixExtractionPrompt };
