import { short, studyControls } from "./controls";
import { sectionHeadingText, type MapEntry } from "./map";
import type { StudyAnchor } from "./notes";
import { groupsForHeading, type SectionGroup } from "./sectionGroups";
import {
  buildExplanationCheck,
  explanationSteps,
  MAX_EXPLANATION_LENGTH,
} from "./selfExplanation";

const readingOrder: readonly SectionGroup[][] = [
  ["Overview"],
  ["Methods"],
  ["Results", "Discussion"],
  ["Limitations", "Discussion", "Conclusions"],
];

// These are places to look, not evidence that a particular answer is correct.
function sourceChoices(entries: MapEntry[], index: number) {
  const choices: MapEntry[] = [];
  for (const group of readingOrder[index] ?? []) {
    for (const entry of entries) {
      if (
        entry.kind === "section" &&
        groupsForHeading(sectionHeadingText(entry.title)).includes(group) &&
        !choices.includes(entry)
      ) {
        choices.push(entry);
        if (choices.length === 3) return choices;
      }
    }
  }
  return choices;
}

export function explainView(options: {
  body: HTMLElement;
  paperTitle: string;
  entry?: MapEntry;
  entries: MapEntry[];
  button(
    label: string,
    action: (current: () => boolean) => unknown,
    primary?: boolean,
  ): HTMLButtonElement;
  reference(row: HTMLElement, anchor: StudyAnchor): void;
  check(question: string, current: () => boolean): unknown;
  copy(text: string, current: () => boolean): Promise<void>;
  leave(): void;
}) {
  const { body, entry, entries, button, reference, leave } = options;
  const { element, muted, actions, page } = studyControls(body.ownerDocument);
  const steps = explanationSteps(entry);
  const responses = steps.map(() => "");
  const title = entry
    ? [
        entry.kind === "equation" ? "Equation " + entry.title : entry.title,
        page(entry),
      ]
        .filter(Boolean)
        .join(" · ")
    : "Whole PDF";
  const back = button("Back to map", leave);
  const count = () => responses.filter((value) => value.trim()).length;

  function showStep(index: number) {
    const step = steps[index];
    const heading = muted(short(title, 65));
    const progress = element(
      "strong",
      "pp-explain-heading",
      `${index + 1} of ${steps.length} · ${step.label}`,
    );
    const field = element("label", "pp-study-field", step.question);
    const text = element("textarea");
    text.rows = 4;
    text.maxLength = MAX_EXPLANATION_LENGTH;
    text.value = responses[index];
    text.placeholder = "In your own words…";
    const remaining = muted("");
    field.append(text, remaining);
    const hint = element("details");
    hint.append(element("summary", "", "Hint"), muted(step.hint));
    const choices = entry ? [entry] : sourceChoices(entries, index);
    const row = actions();
    if (index) row.append(button("Previous", () => showStep(index - 1)));
    const last = index === steps.length - 1;
    if (!last) row.append(button("Next", () => showStep(index + 1), true));
    const review = button("Review answers", showReview, last);
    function update() {
      responses[index] = text.value;
      const available = MAX_EXPLANATION_LENGTH - text.value.length;
      remaining.hidden = available > 60;
      remaining.textContent = `${available} characters left`;
      review.disabled = !count();
    }
    text.addEventListener("input", update);
    update();
    row.append(review);
    body.replaceChildren(heading, progress, field, hint);
    if (choices.length) {
      const source = element("details");
      source.append(element("summary", "", "Check the paper"));
      for (const choice of choices) {
        const links = actions();
        if (!entry)
          links.append(element("strong", "", short(choice.title, 60)));
        reference(links, choice);
        source.append(
          links,
          element("div", "pp-study-preview", choice.excerpt),
        );
      }
      body.append(source);
    }
    body.append(row, back);
    text.focus();
    body.scrollTop = 0;
  }

  function showReview() {
    const heading = element(
      "strong",
      "pp-explain-heading",
      `Your explanation · ${count()} of ${steps.length} answered`,
    );
    heading.tabIndex = -1;
    const scope = actions();
    scope.append(muted(short(title, 65)));
    if (entry) reference(scope, entry);
    body.replaceChildren(heading, scope);
    const notes = [options.paperTitle, title].filter(Boolean);
    for (const [index, step] of steps.entries()) {
      const answer = responses[index].trim();
      const edit = button(answer ? "Edit" : "Answer", () => showStep(index));
      edit.setAttribute("aria-label", edit.textContent + " · " + step.label);
      const row = actions();
      row.append(element("strong", "", step.label), edit);
      body.append(row);
      if (answer) body.append(element("div", "pp-explain-response", answer));
      notes.push("\n" + step.question, answer || "To revisit");
    }
    const row = actions();
    const copy = button("Copy notes", async (current) => {
      await options.copy(notes.join("\n"), current);
      if (current()) copy.textContent = "Copied";
    });
    const check = button(
      "Check with AI",
      (current) => {
        const question = buildExplanationCheck(entry, responses);
        return question ? options.check(question, current) : undefined;
      },
      true,
    );
    row.append(copy, check);
    body.append(
      muted(
        "Draft only. Check with AI sends your answers to this paper’s chat.",
      ),
      row,
      back,
    );
    heading.focus();
    body.scrollTop = 0;
  }

  showStep(0);
  return () => count() > 0;
}
