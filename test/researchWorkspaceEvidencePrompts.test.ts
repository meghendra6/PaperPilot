import { test } from "node:test";
import * as assert from "node:assert/strict";

import { normalizeQuoteText } from "../src/modules/autoHighlight/pdfMatch";
import {
  buildMasteryBlueprintPrompt,
  buildMasteryGradePrompt,
} from "../src/modules/researchWorkspace/core/comprehensionCheck/v2/prompt";
import { getCriticalReadProfile } from "../src/modules/researchWorkspace/core/criticalRead/profiled/profiles";
import { buildProfiledCriticalReadPrompt } from "../src/modules/researchWorkspace/core/criticalRead/profiled/prompt";
import {
  buildCrossPaperGradePrompt,
  buildCrossPaperQuestionPrompt,
} from "../src/modules/researchWorkspace/core/crossPaperMastery/prompt";
import { buildClaimExtractionPrompt } from "../src/modules/researchWorkspace/core/evidence/claimExtraction";
import { buildEvidenceMatrixExtractionPrompt } from "../src/modules/researchWorkspace/core/evidenceMatrix/prompt";
import { buildLiteratureGraphPrompt } from "../src/modules/researchWorkspace/core/literatureGraph/prompt";
import { buildPaperToCodePrompt } from "../src/modules/researchWorkspace/core/paperToCode/prompt";
import { buildReproducibilityPrompt } from "../src/modules/researchWorkspace/core/reproducibility/prompt";
import { buildProjectSynthesisPrompt } from "../src/modules/researchWorkspace/core/synthesis/prompt";
import { ResearchWorkspaceEvidenceVerifier } from "../src/modules/researchWorkspace/evidenceVerification";
import {
  buildEvidencePromptRules,
  buildEvidenceReferencePromptExample,
} from "../src/modules/researchWorkspace/outputSchemas";

const source = {
  sourceID: "zotero:7:ITEM:ATTACH",
  libraryID: 7,
  attachmentKey: "ATTACH",
};
const paper = {
  ...source,
  paperKey: source.sourceID,
  title: "Paper",
  paperContext: "<!-- page 1 -->\n\nPaper text",
  context: "<!-- page 1 -->\n\nPaper text",
  responseLanguage: "English",
};

function verifier(pages: string[]) {
  return new ResearchWorkspaceEvidenceVerifier(
    [{ ...source, attachmentID: 12, contentFingerprint: "fingerprint" }],
    {
      resolveAttachment: async () => ({
        id: 12,
        libraryID: 7,
        key: "ATTACH",
        getFilePathAsync: async () => "/tmp/paper.pdf",
      }),
      extractPages: async () =>
        pages.map((text, pageIndex) => ({
          pageIndex,
          pageLabel: String(pageIndex + 1),
          spans: [
            {
              pageIndex,
              pageLabel: String(pageIndex + 1),
              text,
              normalizedText: normalizeQuoteText(text),
              rect: [10, 20, 200, 40],
            },
          ],
        })),
    },
  );
}

test("every Research Workspace evidence prompt states the rules of the local verifier", () => {
  const prompts: Record<string, string> = {
    claims: buildClaimExtractionPrompt(paper),
    audit: buildProfiledCriticalReadPrompt({
      ...paper,
      profile: getCriticalReadProfile("general"),
    }),
    reproducibility: buildReproducibilityPrompt(paper),
    paperToCode: buildPaperToCodePrompt(paper),
    matrix: buildEvidenceMatrixExtractionPrompt({
      ...paper,
      columns: [
        {
          id: "method",
          label: "Method",
          valueType: "text",
          question: "Method?",
        },
      ],
    }),
    synthesis: buildProjectSynthesisPrompt({
      question: "Question?",
      papers: [paper],
      coverage: {},
    }),
    graph: buildLiteratureGraphPrompt({ papers: [paper] }),
    crossQuestion: buildCrossPaperQuestionPrompt({ papers: [paper] }),
    crossGrade: buildCrossPaperGradePrompt({
      question: { id: "q" },
      answer: "Answer",
      paperContexts: [paper],
    }),
    masteryBlueprint: buildMasteryBlueprintPrompt(paper),
    masteryGrade: buildMasteryGradePrompt({
      ...paper,
      question: { id: "q" } as any,
      answer: "Answer",
    }),
  };
  const { quote } = buildEvidenceReferencePromptExample(source);
  for (const [name, prompt] of Object.entries(prompts)) {
    assert(prompt.includes(buildEvidencePromptRules()), name);
    const examples = [...prompt.matchAll(/"quote":("[^"]*"|null)/g)];
    // Grading takes its evidence shape from the staged question.
    assert.equal(examples.length > 0, name !== "masteryGrade", name);
    for (const [, value] of examples) assert.equal(JSON.parse(value), quote);
    assert.doesNotMatch(prompt, /zero-based/, name);
  }
});

test("the stated evidence rules and the printed example match the local verifier", async () => {
  const example = buildEvidenceReferencePromptExample(source);
  const pages = [
    "First page text without the passage.",
    "We repeat this complete sentence twice. We repeat this complete sentence twice.",
    `Introduction. ${example.quote} Next sentence.`,
  ];
  const status = async (change: Partial<Record<keyof typeof example, any>>) =>
    (await verifier(pages).verify({ ...example, ...change }))?.verification
      .status;
  assert.equal(await status({}), "verified");
  assert.equal(await status({ pageIndex: null }), "verified");

  const rules = buildEvidencePromptRules();
  assert.match(rules, /pageIndex of that text is N - 1/);
  assert.equal(await status({ pageIndex: 3 }), "not-found");
  assert.equal(await status({ pageIndex: 1 }), "not-found");

  assert.match(rules, /at least 24 letters or digits/);
  const letters = (count: number) =>
    example.quote.slice(
      0,
      [...example.quote].findIndex(
        (_, index) =>
          normalizeQuoteText(example.quote.slice(0, index + 1)).length ===
          count,
      ) + 1,
    );
  assert.equal(await status({ quote: letters(24) }), "verified");
  assert.equal(await status({ quote: letters(23) }), "not-found");

  assert.match(rules, /same words, case, punctuation and numbers/);
  assert.equal(
    await status({ quote: example.quote.toUpperCase() }),
    "not-found",
  );
  assert.match(rules, /occur there only once/);
  assert.equal(
    await status({
      pageIndex: 1,
      quote: "We repeat this complete sentence twice.",
    }),
    "not-found",
  );
  assert.equal(await status({ quote: null }), "unverified");
});
