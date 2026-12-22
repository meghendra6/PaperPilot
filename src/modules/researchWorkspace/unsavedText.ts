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

/** For typed text that a saved result holds, while its field keeps it. */
export function markHeldByResult(...fields: TextField[]) {
  for (const field of fields) field.dataset.dirty = "saved";
}

export function isUnsavedText(field: TextField): boolean {
  return (
    !field.readOnly &&
    field.dataset.discardable === undefined &&
    field.dataset.dirty !== "saved" &&
    field.value.trim() !== field.defaultValue.trim()
  );
}

/** The fields with unsaved text in `root`, without those inside `except`. */
export function unsavedTextFields(
  root: HTMLElement,
  except: readonly (HTMLElement | null | undefined)[] = [],
): TextField[] {
  return (
    Array.from(root.querySelectorAll("textarea, input")) as TextField[]
  ).filter(
    (field) =>
      (field.tagName === "TEXTAREA" || field.type === "text") &&
      isUnsavedText(field) &&
      !except.some((node) => node?.contains(field)),
  );
}

/** What a question calls these fields. Each name is listed once. */
export function unsavedTextNames(fields: readonly TextField[]): string[] {
  return [
    ...new Set(
      fields.map(
        (field) =>
          field.dataset.typedText ??
          `“${field.getAttribute("aria-label") || field.placeholder || "text"}”`,
      ),
    ),
  ];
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
      if (field.value === text) delete field.dataset.dirty;
      field.defaultValue = text;
    }
  };
}
