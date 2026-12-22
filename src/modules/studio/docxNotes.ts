import type { Editor } from "@paperpilot/studio-editor";

/**
 * SuperDoc edits a footnote or endnote in a separate editor, so the body editor
 * gets no document transaction for that typing. An export copies the open note
 * into the document. If the note is blank, the export removes the note and its
 * reference mark instead.
 */
function openNote(body: Editor | null | undefined) {
  const session = body?.presentationEditor
    ?.getStorySessionManager()
    ?.getActiveSession();
  return session?.kind === "note" ? session : undefined;
}

/**
 * Reports footnote and endnote edits. Lives as long as the editor. Undo can
 * also change a note that is not open; only the history event reports that.
 */
export function onNoteEdit(
  body: Editor | null | undefined,
  edited: () => void,
) {
  const presentation = body?.presentationEditor;
  presentation?.on("update", () => {
    if (openNote(body)) edited();
  });
  presentation?.on("historyStateChange", edited);
}

/** True while an editor has no text, image or other content. */
export function isBlank(editor: Pick<Editor, "state"> | null | undefined) {
  let blank = true;
  editor?.state.doc.descendants((node) => {
    if (node.isText ? node.text?.trim() : node.isAtom) blank = false;
    return blank;
  });
  return blank;
}

/** True while the open note has no text, image or other content. */
export function isOpenNoteBlank(body: Editor | null | undefined) {
  const note = openNote(body);
  return Boolean(note && isBlank(note.editor));
}

/**
 * Closes a blank note before an explicit save. The save removes the note, and
 * text typed into a note editor that stayed open would be lost.
 */
export function closeBlankNote(body: Editor | null | undefined) {
  if (isOpenNoteBlank(body)) body?.presentationEditor?.exitActiveStorySurface();
}
