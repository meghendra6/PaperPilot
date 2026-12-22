/**
 * Finds the text that a reader typed and did not save.
 *
 * `defaultValue` of a text field holds its saved text: the text it was drawn
 * with, or the text that the last save sent. A field counts as unsaved while
 * its text differs from that. The `data-dirty` mark is separate. It only
 * tells a redraw which fields to carry over (projectSurfaceState.ts).
 */
export type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Puts saved text into a field. It does not count as typed. */
export function setSavedText(field: TextField, text: string) {
  field.value = text;
  // Read it back: a one-line field drops line breaks.
  field.defaultValue = field.value;
}

/** Says what a question calls the text in these fields. */
export function nameText(name: string, ...fields: TextField[]) {
  for (const field of fields) field.dataset.typedText = name;
}

/** For text that is quick to type again, such as a search. */
export function neverAskAbout(field: TextField) {
  field.dataset.discardable = "true";
}

/** For fields that start with a suggestion. Emptying one loses nothing. */
export function markSuggestion(...fields: TextField[]) {
  for (const field of fields) field.dataset.suggestion = "true";
}

const heldTexts = new WeakMap<TextField, string>();

/** Says that a saved result or an imported file holds this text. */
export function markHeld(field: TextField, text = field.value) {
  heldTexts.set(field, text);
}

/** The same, once a run or a save has stored `text`. */
export function markHeldIfShown(field: TextField, text: string) {
  const current = currentField(field);
  // The field can show other text by now, which something else may hold.
  if (current.value.trim() === text.trim()) markHeld(current, text);
}

export function heldText(field: TextField): string | undefined {
  return heldTexts.get(field);
}

/** Read-only fields whose text is not saved yet, see withTypingPaused. */
const paused = new WeakSet<TextField>();

export function isUnsavedText(field: TextField): boolean {
  if (field.dataset.discardable) return false;
  if (field.readOnly && !paused.has(field)) return false;
  const text = field.value.trim();
  if (!text && field.dataset.suggestion) return false;
  return text !== field.defaultValue.trim() && text !== heldText(field)?.trim();
}

function textFields(root: HTMLElement): TextField[] {
  return (
    Array.from(root.querySelectorAll("textarea, input")) as TextField[]
  ).filter((field) => field.tagName === "TEXTAREA" || field.type === "text");
}

/**
 * What holds unsaved text in `root`, without what is inside `except`: fields,
 * and the notices that show the text of a field that is gone.
 */
export function unsavedTextFields(
  root: HTMLElement,
  except: readonly (HTMLElement | null | undefined)[] = [],
): HTMLElement[] {
  return [
    ...textFields(root).filter(isUnsavedText),
    ...(Array.from(root.querySelectorAll("[data-lost-text]")) as HTMLElement[]),
  ].filter((holder) => !except.some((node) => node?.contains(holder)));
}

/** What a question calls these fields. Each name is listed once. */
export function unsavedTextNames(fields: readonly HTMLElement[]): string[] {
  return [
    ...new Set(
      fields.map(
        (field) =>
          field.dataset.typedText ??
          `“${field.getAttribute("aria-label") || (field as TextField).placeholder || "text"}”`,
      ),
    ),
  ];
}

/**
 * Runs an action that replaces the page. Its question was answered already,
 * so nothing can be typed until the page is replaced or the action fails.
 * While a save runs, its text still counts as unsaved. `settled` says that
 * the text was saved or given up before, so closing asks nothing about it.
 */
export async function withTypingPaused<T>(
  root: HTMLElement,
  action: () => Promise<T>,
  options: { settled?: boolean } = {},
): Promise<T> {
  const fields = textFields(root).filter((field) => !field.readOnly);
  for (const field of fields) {
    field.readOnly = true;
    if (!options.settled) paused.add(field);
  }
  try {
    return await action();
  } finally {
    for (const field of fields) {
      field.readOnly = false;
      paused.delete(field);
    }
  }
}

const replacements = new WeakMap<TextField, TextField>();

/** A redraw moved the text of `field` into `next`. */
export function noteReplacedField(field: TextField, next: TextField) {
  replacements.set(field, next);
}

/** The field that shows this text now. A redraw can run during a save. */
export function currentField(field: TextField): TextField {
  let current = field;
  for (;;) {
    const next = replacements.get(current);
    if (!next) return current;
    current = next;
  }
}

/**
 * Remembers the text that a save sends. Call the result once the save has
 * succeeded and before the page is drawn again, so the page then shows the
 * text as it was saved. Text typed while the save ran stays unsaved.
 */
export function trackSentText(...fields: TextField[]): () => void {
  const sent = fields.map((field) => ({ field, text: field.value }));
  return () => {
    for (const { field, text } of sent) {
      const current = currentField(field);
      if (current.value === text) delete current.dataset.dirty;
      current.defaultValue = text;
    }
  };
}
