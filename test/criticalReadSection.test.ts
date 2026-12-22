import { test } from "node:test";
import * as assert from "node:assert/strict";

import { renderCriticalReadSection } from "../src/modules/ui/criticalReadSection";
import {
  buildInitialCriticalReadState,
  startCriticalRead,
  markCriticalReadStepRunning,
  completeCriticalReadStep,
  continueWithoutPriorWork,
  failCriticalReadPriorWorkSearch,
  reviseCriticalReadStep,
} from "../src/modules/criticalRead/workflow";
import type {
  CriticalReadAgentOutput,
  CriticalReadState,
  CriticalReadStepID,
} from "../src/modules/criticalRead/types";
import { describeDiscoveryAvailability } from "../src/modules/discovery/capabilities";
import { AgyCliProvider } from "../src/modules/ai/providers/agyCliProvider";
import { ClaudeCodeProvider } from "../src/modules/ai/providers/claudeCodeProvider";
import { verifiedDiscovery } from "./helpers/discoveryResult";

interface FakeElement {
  tagName: string;
  ownerDocument: FakeDocument;
  children: FakeElement[];
  className: string;
  textContent: string;
  innerHTML: string;
  disabled: boolean;
  hidden: boolean;
  value: string;
  placeholder: string;
  open: boolean;
  selectionStart: number;
  selectionEnd: number;
  attributes: Map<string, string>;
  listeners: Map<string, Array<() => void>>;
  appendChild(child: FakeElement): FakeElement;
  append(...nodes: FakeElement[]): void;
  replaceChildren(...nodes: FakeElement[]): void;
  addEventListener(name: string, listener: () => void): void;
  dispatch(name: string): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  focus(): void;
  setSelectionRange(start: number, end: number): void;
}

interface FakeDocument {
  activeElement?: FakeElement;
  createElement(tag: string): FakeElement;
  createDocumentFragment(): FakeElement;
}

function decodeEntities(value: string) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function createFakeDocument(): FakeDocument {
  const doc: FakeDocument = {
    createElement(tag: string) {
      let html = "";
      const element: FakeElement = {
        tagName: tag.toUpperCase(),
        ownerDocument: doc,
        children: [],
        className: "",
        textContent: "",
        get innerHTML() {
          return html;
        },
        set innerHTML(value: string) {
          html = value;
          element.textContent = decodeEntities(value.replace(/<[^>]+>/g, ""));
        },
        disabled: false,
        hidden: false,
        value: "",
        placeholder: "",
        open: false,
        selectionStart: 0,
        selectionEnd: 0,
        attributes: new Map(),
        listeners: new Map(),
        appendChild(child) {
          element.children.push(child);
          return child;
        },
        append(...nodes) {
          element.children.push(...nodes);
        },
        replaceChildren(...nodes) {
          element.children = [...nodes];
        },
        addEventListener(name, listener) {
          element.listeners.set(name, [
            ...(element.listeners.get(name) ?? []),
            listener,
          ]);
        },
        dispatch(name) {
          for (const listener of element.listeners.get(name) ?? []) listener();
        },
        setAttribute(name, value) {
          element.attributes.set(name, value);
        },
        getAttribute(name) {
          return element.attributes.get(name) ?? null;
        },
        focus() {
          doc.activeElement = element;
        },
        setSelectionRange(start, end) {
          element.selectionStart = start;
          element.selectionEnd = end;
        },
      };
      return element;
    },
    createDocumentFragment() {
      return doc.createElement("#fragment");
    },
  };
  return doc;
}

function collectText(element: FakeElement): string {
  return [element.textContent, ...element.children.map(collectText)]
    .filter(Boolean)
    .join("\n");
}

function output(
  overrides: Partial<CriticalReadAgentOutput>,
): CriticalReadAgentOutput {
  return {
    summary: "Step summary.",
    items: ["Step item"],
    sourceLocators: ["p. 1"],
    limitations: [],
    ...overrides,
  };
}

test("completed Critical Read cards render every typed output surface", () => {
  const typedOutputs: Partial<
    Record<CriticalReadStepID, Partial<CriticalReadAgentOutput>>
  > = {
    1: {
      scanObservations: {
        abstractSignal: "Strong abstract claim",
        figureTableSignals: ["Figure 2 carries the main effect"],
        openQuestions: ["What baseline is used?"],
      },
    },
    2: {
      researchQuestion: {
        question: "Does X improve Y?",
        problem: "Y degrades under shift",
        setting: "benchmark Z",
        claimedGap: "no prior X under shift",
        readerComparison: "Reader framed the same gap",
      },
    },
    4: {
      methodChecks: [
        {
          areaCode: "baselines",
          area: "Baselines",
          status: "supported",
          finding: "Fair baseline set",
          sourceLocator: "Sec 4",
        },
      ],
    },
    5: {
      evidenceConclusion: {
        supports: ["X improves Y on Z"],
        doesNotSupport: ["Generalization beyond Z"],
        strongestResult: "Table 1 main effect",
        weakestResult: "Ablation variance",
        confidence: "medium",
      },
    },
    6: {
      authorComparison: {
        authorConclusionStatus: "available",
        agreements: ["Main effect holds"],
        readerOmissions: ["Missed dataset shift"],
        strongerAuthorClaims: ["Broad generality"],
        authorCaveats: ["Limited compute"],
        interpretiveDifferences: ["Scope of claims"],
      },
    },
    7: {
      finalSynthesis: {
        strongestSupportedClaim: "X improves Y on Z",
        keyResidualUncertainty: "External validity",
        nextReadingOrExperiment: "Replicate on W",
      },
      alternatives: [
        {
          explanation: "Data leakage",
          explainedResult: "Table 1",
          challengedAssumption: "Clean split",
          discriminatingExperiment: "Dedup test",
          addressedByPaper: "partly",
        },
      ],
    },
  };
  const initial = buildInitialCriticalReadState();
  const state = {
    ...initial,
    phase: "complete" as const,
    running: false,
    currentStep: 7 as CriticalReadStepID,
    reportMarkdown: "# Report",
    steps: initial.steps.map((step) => ({
      ...step,
      status: "complete" as const,
      readerInput: step.requiresReaderInput ? "Reader assessment" : undefined,
      output: output(typedOutputs[step.id] || {}),
    })),
  };
  const doc = createFakeDocument();
  const root = doc.createElement("div");
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state,
    actions: {
      onStart() {},
      onRun() {},
      onCancel() {},
      onContinueWithoutPriorWork() {},
      onRevise() {},
      onSave() {},
      onStartMastery() {},
    },
  });
  const text = collectText(root);
  for (const expected of [
    "Abstract signal: Strong abstract claim",
    "Open question: What baseline is used?",
    "Research question: Does X improve Y?",
    "Claimed gap: no prior X under shift",
    "Baselines — supported: Fair baseline set (Sec 4)",
    "Evidence supports: X improves Y on Z",
    "Evidence does not support: Generalization beyond Z",
    "Weakest result: Ablation variance",
    "Reader-agent confidence: medium",
    "Author conclusion: available",
    "Reader omission: Missed dataset shift",
    "Author caveat: Limited compute",
    "Strongest supported claim: X improves Y on Z",
    "Key residual uncertainty: External validity",
    "Next reading or experiment: Replicate on W",
    "Alternative: Data leakage · could explain Table 1 · test: Dedup test · addressed: partly",
  ]) {
    assert.ok(text.includes(expected), `missing rendered output: ${expected}`);
  }
  for (const [responseLanguage, reportHeading] of [
    ["Korean", "독자의 평가"],
    ["Chinese", "读者评估"],
  ]) {
    renderCriticalReadSection({
      root: root as unknown as HTMLElement,
      state,
      actions,
      responseLanguage,
    });
    const cards = byClass(root, "pp-critical-read__completed")
      .map(collectText)
      .join("\n");
    for (const label of [
      "Abstract signal: Strong abstract claim",
      "Reader-agent confidence: medium",
      "Author conclusion: available",
      "addressed: partly",
      "Revise from here",
    ])
      assert.ok(cards.includes(label), `missing English label: ${label}`);
    const report = collectText(byClass(root, "pp-critical-read__report")[0]);
    assert.ok(report.includes(reportHeading));
    assert.match(collectText(root), /Save report to note/);
    for (const original of [
      "Data leakage",
      "Dedup test",
      "X improves Y on Z",
      "Fair baseline set",
      "Reader assessment",
      "Sec 4",
    ])
      assert.ok(
        cards.includes(original) && report.includes(original),
        `lost original content: ${original}`,
      );
  }
});

const actions = {
  onStart() {},
  onRun(_input: string) {},
  onCancel() {},
  onContinueWithoutPriorWork() {},
  onRevise() {},
  onSave() {},
  onStartMastery() {},
};

function descendants(element: FakeElement): FakeElement[] {
  return [element, ...element.children.flatMap(descendants)];
}

for (const language of ["Korean", "Chinese", "English"]) {
  test(`${language} replies keep Step 1 controls in English and preserve original paper text`, () => {
    const state = startCriticalRead(buildInitialCriticalReadState());
    state.steps[0].orientation = {
      extractionMode: "caption-text",
      notice:
        "Caption index extracted from paper text. Paper Pilot has not visually inspected the figure pixels in this step.",
      abstract: "Abstract: An English paper about decoding.",
      sourceLocations: ["Fig. 1, p. 3"],
      captions: ["Figure 1. An original English caption."],
    };
    const before = JSON.stringify(state);
    const root = createFakeDocument().createElement("div");
    renderCriticalReadSection({
      root: root as unknown as HTMLElement,
      state,
      actions,
      responseLanguage: language,
    });
    const text = collectText(root);
    const abstract = state.steps[0].orientation.abstract;
    assert.ok(abstract);
    for (const expected of [
      "Critical Read · 7 steps",
      "Skim first.",
      "Your assessment should cover",
      "Run step 1",
      "Caption index extracted from paper text",
      "0/7",
      abstract,
      ...state.steps[0].orientation.captions,
    ]) {
      assert.ok(text.includes(expected), `missing ${expected}`);
    }
    const input = descendants(root).find(
      (element) => element.tagName === "TEXTAREA",
    );
    assert.ok(input);
    const button = descendants(root).find(
      (element) => element.textContent === "Run step 1",
    );
    assert.ok(button);
    assert.equal(input.value, "");
    assert.equal(
      button.disabled,
      true,
      "localization must preserve the reader-first input gate",
    );
    assert.equal(input.placeholder, "Write your independent assessment first…");
    assert.equal(input.getAttribute("aria-label"), "Your assessment");
    assert.equal(
      JSON.stringify(state),
      before,
      "rendering must not rewrite saved workflow or source data",
    );
  });
}

for (const language of ["Korean", "Chinese"]) {
  test(`${language} replies keep all seven current and completed step titles in English`, () => {
    const initial = startCriticalRead(buildInitialCriticalReadState());
    const root = createFakeDocument().createElement("div");
    for (const step of initial.steps) {
      const state = {
        ...initial,
        currentStep: step.id,
        steps: initial.steps.map((entry) => ({
          ...entry,
          status:
            entry.id < step.id ? ("complete" as const) : ("ready" as const),
        })),
      };
      renderCriticalReadSection({
        root: root as unknown as HTMLElement,
        state,
        actions,
        responseLanguage: language,
      });
      const text = collectText(root);
      assert.ok(text.includes(`${step.id - 1}/7`));
      for (const previous of state.steps.filter((entry) => entry.id <= step.id))
        assert.ok(text.includes(previous.title));
      assert.ok(text.includes(step.instruction));
      const input = descendants(root).find(
        (element) => element.tagName === "TEXTAREA",
      );
      assert.equal(Boolean(input), step.requiresReaderInput);
    }
  });
}

test("changing response language preserves an unsent assessment and regenerates report labels from restored data", () => {
  const state = startCriticalRead(buildInitialCriticalReadState());
  const root = createFakeDocument().createElement("div");
  const draft = "내 평가 {step} and English technical terms.";
  for (const responseLanguage of ["Korean", "Chinese", "English"]) {
    renderCriticalReadSection({
      root: root as unknown as HTMLElement,
      state,
      actions,
      responseLanguage,
      readerInput: draft,
    });
    assert.equal(
      descendants(root).find((element) => element.tagName === "TEXTAREA")
        ?.value,
      draft,
    );
    assert.equal(
      descendants(root).find(
        (element) => element.className === "pp-btn pp-btn--primary",
      )?.disabled,
      false,
    );
    assert.equal(state.steps[0].readerInput, undefined);
  }
  const complete = {
    ...state,
    phase: "complete" as const,
    reportMarkdown: "# Stale English report",
    steps: state.steps.map((step) => ({
      ...step,
      status: "complete" as const,
      readerInput: draft,
      output: output({ summary: "문맥에 따라 달라집니다." }),
    })),
  };
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state: complete,
    actions,
    responseLanguage: "Korean",
    paperTitle: "Original English Title",
  });
  const text = collectText(root);
  assert.ok(
    descendants(root).some(
      (node) =>
        node.tagName === "SUMMARY" &&
        node.textContent === "Critical Read report",
    ),
  );
  assert.match(text, /Critical Read: Original English Title/);
  assert.ok(
    descendants(root).some(
      (element) =>
        element.tagName === "H1" &&
        element.textContent.includes("Original English Title"),
    ),
    "the report renders Markdown headings instead of raw text",
  );
  assert.match(text, /독자의 평가/);
  assert.match(
    collectText(byClass(root, "pp-critical-read__block--agent")[0]),
    /Paper Pilot inference\n문맥에 따라 달라집니다\./,
  );
  assert.match(
    collectText(byClass(root, "pp-critical-read__report")[0]),
    /문맥에 따라 달라집니다\./,
  );
  assert.ok(text.includes(draft));
  assert.doesNotMatch(text, /Stale English report/);
  assert.equal(complete.reportMarkdown, "# Stale English report");
});

test("Korean replies keep English status through running, completion, and revision", () => {
  let state = startCriticalRead(buildInitialCriticalReadState());
  const root = createFakeDocument().createElement("div");
  state = markCriticalReadStepRunning(state, "My assessment");
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state,
    actions,
    responseLanguage: "Korean",
  });
  assert.match(
    collectText(root),
    /Running step 1: Survey abstract, figures, and tables/,
  );
  assert.match(collectText(root), /Cancel Critical Read step/);
  assert.equal(
    descendants(root).find((element) => element.tagName === "TEXTAREA")
      ?.disabled,
    true,
  );
  state = completeCriticalReadStep({ state, output: output({}) });
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state,
    actions,
    responseLanguage: "Korean",
  });
  assert.match(collectText(root), /Step 1 complete\. Step 2 is ready\./);
  assert.match(collectText(root), /1\/7/);
  state = reviseCriticalReadStep(state, 1);
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state,
    actions,
    responseLanguage: "Korean",
  });
  assert.match(collectText(root), /Step 1 reopened/);
  assert.match(collectText(root), /Reopened: Step 1 is being revised\./);
  assert.match(collectText(root), /0\/7/);
});

function stepTwoState() {
  const started = startCriticalRead(buildInitialCriticalReadState());
  const running = markCriticalReadStepRunning(started, "Step one notes");
  return completeCriticalReadStep({
    state: running,
    output: output({
      provenance: [
        {
          source: "paper_claim",
          text: "The paper claims X.",
          sourceLocator: "p. 2",
        },
        { source: "agent_inference", text: "Paper Pilot infers Y." },
      ],
    }),
  });
}

function byClass(root: FakeElement, className: string) {
  return descendants(root).filter((element) =>
    element.className.split(" ").includes(className),
  );
}

test("an unsent assessment and expanded steps survive a status rebuild", () => {
  const doc = createFakeDocument();
  const root = doc.createElement("div");
  const drafts: Array<[CriticalReadStepID, string]> = [];
  const toggles: Array<[CriticalReadStepID, boolean]> = [];
  const viewActions = {
    ...actions,
    onDraftChange: (stepID: CriticalReadStepID, text: string) =>
      drafts.push([stepID, text]),
    onToggleStep: (stepID: CriticalReadStepID, expanded: boolean) =>
      toggles.push([stepID, expanded]),
  };
  const state = stepTwoState();
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state,
    actions: viewActions,
  });
  const input = descendants(root).find((node) => node.tagName === "TEXTAREA");
  assert.ok(input);
  input.value = "Half-written step two";
  input.dispatch("input");
  assert.deepEqual(drafts, [[2, "Half-written step two"]]);

  const completed = byClass(root, "pp-critical-read__completed")[0];
  completed.open = true;
  completed.dispatch("toggle");
  assert.deepEqual(toggles, [[1, true]]);

  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state: { ...state, status: "Searching scholarly sources" },
    actions: viewActions,
    readerInput: drafts[drafts.length - 1][1],
    expandedStepIDs: [1],
  });
  assert.equal(
    descendants(root).find((node) => node.tagName === "TEXTAREA")?.value,
    "Half-written step two",
  );
  assert.equal(byClass(root, "pp-critical-read__completed")[0].open, true);
});

test("a rebuild returns focus and caret to the assessment being typed", () => {
  const doc = createFakeDocument();
  const root = doc.createElement("div");
  const state = stepTwoState();
  const render = (readerInput?: string) =>
    renderCriticalReadSection({
      root: root as unknown as HTMLElement,
      state,
      actions,
      readerInput,
    });
  render("abcdef");
  const first = descendants(root).find((node) => node.tagName === "TEXTAREA");
  assert.ok(first);
  first.focus();
  first.setSelectionRange(2, 4);
  render("abcdef");
  const second = descendants(root).find((node) => node.tagName === "TEXTAREA");
  assert.ok(second);
  assert.notEqual(second, first);
  assert.equal(doc.activeElement, second);
  assert.deepEqual([second.selectionStart, second.selectionEnd], [2, 4]);

  doc.activeElement = undefined;
  render();
  assert.equal(doc.activeElement, undefined, "focus is never stolen");
});

test("the status line is one polite live region reused across rebuilds", () => {
  const root = createFakeDocument().createElement("div");
  const state = stepTwoState();
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state,
    actions,
  });
  const status = byClass(root, "pp-critical-read__status")[0];
  assert.equal(status.getAttribute("role"), "status");
  assert.equal(status.getAttribute("aria-live"), "polite");
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state: { ...state, status: "Preparing results" },
    actions,
  });
  assert.equal(byClass(root, "pp-critical-read__status")[0], status);
  assert.equal(status.textContent, "Preparing results");
  assert.equal(byClass(root, "pp-critical-read__status").length, 1);
});

test("completed steps keep reader judgment, paper claims, and Paper Pilot inference in labelled blocks", () => {
  const root = createFakeDocument().createElement("div");
  const render = (responseLanguage?: string) =>
    renderCriticalReadSection({
      root: root as unknown as HTMLElement,
      state: stepTwoState(),
      actions,
      responseLanguage,
    });
  const block = (kind: string) =>
    collectText(byClass(root, `pp-critical-read__block--${kind}`)[0]);
  render();
  assert.match(block("reader"), /^Your assessment\nStep one notes$/);
  assert.match(
    block("paper"),
    /^Paper claims\nThe paper claims X\. \(p\. 2\)$/,
  );
  assert.match(block("agent"), /^Paper Pilot inference\nStep summary\./);
  assert.match(block("agent"), /Paper Pilot infers Y\./);
  assert.doesNotMatch(block("agent"), /The paper claims X/);
  for (const kind of ["reader", "paper", "agent"]) {
    const node = byClass(root, `pp-critical-read__block--${kind}`)[0];
    assert.equal(node.getAttribute("role"), "group");
    assert.ok(node.getAttribute("aria-label"));
  }
  render("Korean");
  assert.match(block("agent"), /^Paper Pilot inference/);
  assert.match(block("paper"), /^Paper claims/);
});

function findByControl(
  element: FakeElement,
  key: string,
): FakeElement | undefined {
  for (const child of element.children) {
    if (child.getAttribute("data-cr-control") === key) return child;
    const nested = findByControl(child, key);
    if (nested) return nested;
  }
  return undefined;
}

function completedState() {
  const initial = buildInitialCriticalReadState();
  return {
    ...initial,
    phase: "complete" as const,
    running: false,
    currentStep: 7 as CriticalReadStepID,
    reportMarkdown: "# Report",
    steps: initial.steps.map((step) => ({
      ...step,
      status: "complete" as const,
      output: output({
        sourceLocators: ["p. 4", "Table 2"],
        limitations: ["Appendix unavailable"],
      }),
    })),
  };
}

const noActions = {
  onStart() {},
  onRun() {},
  onCancel() {},
  onContinueWithoutPriorWork() {},
  onRevise() {},
  onSave() {},
  onStartMastery() {},
};

test("completed steps show their source locations and limits", () => {
  const doc = createFakeDocument();
  const root = doc.createElement("div");
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state: completedState(),
    actions: noActions,
  });
  const text = collectText(root);
  for (const expected of [
    "Source locations",
    "p. 4",
    "Table 2",
    "Limits and uncertainty",
    "Appendix unavailable",
  ]) {
    assert.ok(text.includes(expected), `missing rendered output: ${expected}`);
  }
});

test("a Critical Read rebuild returns keyboard focus to the same control", () => {
  const doc = createFakeDocument();
  const root = doc.createElement("div");
  const render = () =>
    renderCriticalReadSection({
      root: root as unknown as HTMLElement,
      state: completedState(),
      actions: noActions,
    });
  render();
  findByControl(root, "revise-3")?.focus();
  render();
  const focused = doc.activeElement;
  assert.equal(focused?.getAttribute("data-cr-control"), "revise-3");
  assert.equal(focused, findByControl(root, "revise-3"));
});

const CONTINUE_LABEL = "Continue without a prior-work search";

function renderedSection(
  state: CriticalReadState,
  discoveryUnavailableReason?: string,
  onContinueWithoutPriorWork: () => void = () => {},
) {
  const root = createFakeDocument().createElement("div");
  renderCriticalReadSection({
    root: root as unknown as HTMLElement,
    state,
    actions: { ...noActions, onContinueWithoutPriorWork },
    discoveryUnavailableReason,
  });
  return {
    text: collectText(root),
    button: (label: string) =>
      descendants(root).find(
        (node) => node.tagName === "BUTTON" && node.textContent === label,
      ),
    cards: byClass(root, "pp-critical-read__completed").map(collectText),
    activeStep: byClass(root, "pp-critical-read__step").map(collectText)[0],
  };
}

function stepThreeState() {
  return completeCriticalReadStep({
    state: markCriticalReadStepRunning(stepTwoState(), "My question"),
    output: output({}),
  });
}

const engineReasons = (
  [
    ["claude_code", new ClaudeCodeProvider()],
    ["agy_cli", new AgyCliProvider()],
  ] as const
).map(([mode, provider]) => {
  const availability = describeDiscoveryAvailability(
    mode,
    provider.getDescriptor().discoveryCapabilities,
  );
  assert.ok(!availability.available);
  return [mode, availability.reason] as const;
});

for (const [mode, reason] of [
  ...engineReasons,
  [
    "codex_cli",
    "Needs web search: turn on “Allow web search when needed” in engine settings.",
  ] as const,
]) {
  test(`${mode} without web search warns before Step 1 and can pass Step 3`, () => {
    const start = renderedSection(buildInitialCriticalReadState(), reason);
    assert.ok(start.text.includes(reason));
    assert.match(start.text, /Step 3 searches for prior work\./);
    assert.equal(start.button("Start Critical Read")?.disabled, false);

    let continued = 0;
    const step = renderedSection(stepThreeState(), reason, () => {
      continued += 1;
    });
    assert.equal(step.button("Find and verify prior work")?.disabled, true);
    const proceed = step.button(CONTINUE_LABEL);
    assert.equal(proceed?.disabled, false);
    proceed?.dispatch("click");
    assert.equal(continued, 1);
  });
}

test("Step 3 offers to continue only when the search is unavailable or failed", () => {
  const start = renderedSection(buildInitialCriticalReadState());
  assert.doesNotMatch(start.text, /Step 3 searches/);
  const ready = stepThreeState();
  assert.equal(renderedSection(ready).button(CONTINUE_LABEL), undefined);
  const running = markCriticalReadStepRunning(ready);
  assert.equal(renderedSection(running).button(CONTINUE_LABEL), undefined);
  const failed = renderedSection(
    failCriticalReadPriorWorkSearch(
      running,
      "Discovery response did not include any usable papers.",
    ),
  );
  assert.match(failed.text, /did not include any usable papers/);
  assert.equal(failed.button(CONTINUE_LABEL)?.disabled, false);
  assert.equal(failed.button("Find and verify prior work")?.disabled, false);
});

test("Steps 3 to 7 keep the missing prior work visible after the reader continues", () => {
  let state: CriticalReadState = continueWithoutPriorWork(stepThreeState());
  for (const stepID of [4, 5, 6, 7]) {
    assert.equal(state.currentStep, stepID);
    const view = renderedSection(state);
    assert.match(
      view.activeStep,
      /No prior-work search was run for the current research question\. This Critical Read has not checked the paper's novelty/,
    );
    assert.match(
      view.cards[2],
      /No prior-work search was run for the current research question\./,
    );
    assert.match(view.cards[2], /choose Revise from here/);
    for (const card of view.cards.slice(3))
      assert.match(
        card,
        /Limits and uncertainty\n(?:.*\n)*?No prior-work search was run for the current research question\./,
      );
    state = completeCriticalReadStep({
      state: markCriticalReadStepRunning(state, "My assessment"),
      output: output({}),
    });
  }
  assert.equal(state.phase, "complete");
  const report = renderedSection(state);
  assert.match(
    report.text,
    /No prior-work search was run for the current research question\./,
  );
  assert.ok(report.button("Save report to note"));
});

test("the Step 3 card counts papers with unverified publication on their own", () => {
  const view = (papers: Parameters<typeof verifiedDiscovery>[0]) =>
    renderedSection(
      completeCriticalReadStep({
        state: markCriticalReadStepRunning(stepThreeState()),
        discovery: verifiedDiscovery(papers),
      }),
    );
  const claimedOnly = view([["Claimed Paper", "unverified"]]);
  assert.match(
    claimedOnly.cards[2],
    /0 verified main · 0 other peer-reviewed · 0 novelty signals · 1 publication not verified/,
  );
  assert.match(
    claimedOnly.cards[2],
    /A prior-work search was tried but gave no verified result\..*\nTo search again, choose Revise from here/,
  );
  assert.match(claimedOnly.activeStep, /gave no verified result\./);

  const mixed = view([
    ["Claimed Paper", "unverified"],
    ["Journal Paper", "verified_journal"],
  ]);
  assert.match(
    mixed.cards[2],
    /0 verified main · 1 other peer-reviewed · 0 novelty signals · 1 publication not verified/,
  );
  assert.doesNotMatch(mixed.text, /gave no verified result/);

  const verified = view([["Journal Paper", "verified_journal"]]);
  assert.match(
    verified.cards[2],
    /1 other peer-reviewed · 0 novelty signals(?! ·)/,
  );
});

test("a revised Step 4 shows that prior work is missing while Step 3 is open again", () => {
  let state: CriticalReadState = continueWithoutPriorWork(stepThreeState());
  while (state.phase !== "complete") {
    state = completeCriticalReadStep({
      state: markCriticalReadStepRunning(state, "My assessment"),
      output: output({}),
    });
  }
  const revised = reviseCriticalReadStep(reviseCriticalReadStep(state, 3), 4);
  assert.equal(revised.steps[2].status, "ready");
  assert.match(
    renderedSection(revised).activeStep,
    /No prior-work search was run for the current research question\. This Critical Read has not checked/,
  );
  assert.doesNotMatch(
    renderedSection(reviseCriticalReadStep(state, 2)).activeStep,
    /No prior-work search was run/,
  );
});

test("the pane states a discarded search result after the reader continues", () => {
  let state: CriticalReadState = completeCriticalReadStep({
    state: markCriticalReadStepRunning(stepThreeState()),
    discovery: verifiedDiscovery([["Found Paper", "verified_main"]]),
  });
  while (state.phase !== "complete") {
    state = completeCriticalReadStep({
      state: markCriticalReadStepRunning(state, "My assessment"),
      output: output({}),
    });
  }
  const view = renderedSection(
    continueWithoutPriorWork(reviseCriticalReadStep(state, 3)),
  );
  assert.match(
    view.cards[2],
    /search result was discarded, and no verified result replaced it\. Steps completed before that may still refer to it\./,
  );
  assert.match(view.cards[3], /Limits and uncertainty\n(?:.*\n)*?.*discarded/);
  assert.match(view.activeStep, /search result was discarded/);
  assert.doesNotMatch(view.text, /No prior-work search was run/);
});
