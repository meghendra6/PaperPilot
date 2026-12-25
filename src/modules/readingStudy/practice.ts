import { studyControls } from "./controls";
import type { StudyAnchor, StudyNote } from "./notes";

export type GlossaryTerm = Extract<StudyNote, { kind: "glossary" }>;

// A round lives only in the current Study panel. Keep each sense separate,
// including when its siblings drop out of a retry round.
export function practiceGlossary(options: {
  body: HTMLElement;
  terms: readonly GlossaryTerm[];
  button(
    label: string,
    action: () => void,
    primary?: boolean,
  ): HTMLButtonElement;
  reference(row: HTMLElement, anchor: StudyAnchor): void;
  onBack(): void;
}) {
  const { body, terms, button, reference, onBack } = options;
  const { element, actions, muted, page } = studyControls(body.ownerDocument);
  const senses = new Map<string, GlossaryTerm[]>();
  for (const note of terms) {
    const siblings = senses.get(note.term) ?? [];
    siblings.push(note);
    senses.set(note.term, siblings);
  }

  function round(cards: readonly GlossaryTerm[]) {
    let index = 0;
    const missed: GlossaryTerm[] = [];
    function showCard() {
      const note = cards[index];
      const back = button("Back to list", onBack);
      const row = actions();
      if (!note) {
        const summary = element(
          "div",
          "",
          `Recalled ${cards.length - missed.length} of ${cards.length} this round.`,
        );
        summary.setAttribute("role", "status");
        if (missed.length)
          row.append(button("Retry missed", () => round(missed), true));
        row.append(back);
        body.replaceChildren(summary, row);
        row.querySelector("button")?.focus();
        return;
      }

      const siblings = senses.get(note.term) ?? [];
      const hint = [
        `Term ${index + 1} of ${cards.length}`,
        siblings.length > 1 &&
          `Sense ${siblings.indexOf(note) + 1} of ${siblings.length}`,
        page(note.anchor),
      ]
        .filter(Boolean)
        .join(" · ");
      const prompt = element("div");
      prompt.setAttribute("role", "status");
      prompt.append(
        muted(hint),
        element("strong", "pp-practice-term", note.term),
      );

      function grade(recalled: boolean) {
        if (!recalled) missed.push(note);
        index++;
        showCard();
      }
      const reveal = button(
        "Reveal",
        () => {
          const meaning = element("div", "pp-practice-meaning", note.meaning);
          meaning.tabIndex = -1;
          body.replaceChildren(prompt, meaning);
          if (note.shape) body.append(element("code", "", note.shape));
          if (note.anchor.excerpt)
            body.append(
              element("div", "pp-study-preview", note.anchor.excerpt),
            );
          row.replaceChildren(
            button("Again", () => grade(false)),
            button("Got it", () => grade(true), true),
          );
          reference(row, note.anchor);
          row.append(back);
          body.append(row);
          meaning.focus();
          body.scrollTop = 0;
        },
        true,
      );
      reveal.setAttribute(
        "aria-label",
        `Reveal meaning of ${note.term}, ${hint}`,
      );
      row.append(reveal, back);
      body.replaceChildren(prompt, muted("What does it mean here?"), row);
      body.scrollTop = 0;
      reveal.focus();
    }
    showCard();
  }
  round(terms);
}
