import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  closeBlankNote,
  isOpenNoteBlank,
  onNoteEdit,
} from "../src/modules/studio/docxNotes";

type Node = { isText?: boolean; text?: string; isAtom?: boolean };

/** The parts of SuperDoc's editor that note tracking uses. */
function fakeEditor() {
  const listeners = new Map<string, () => void>();
  let session: unknown = null;
  let exits = 0;
  const editor = {
    presentationEditor: {
      on: (event: string, listener: () => void) =>
        listeners.set(event, listener),
      getStorySessionManager: () => ({ getActiveSession: () => session }),
      exitActiveStorySurface: () => void exits++,
    },
  };
  return {
    editor: editor as unknown as Parameters<typeof onNoteEdit>[0],
    open: (kind: string, nodes: Node[] = []) => {
      const doc = {
        descendants: (visit: (node: Node) => boolean) =>
          nodes.forEach((node) => visit(node)),
      };
      session = { kind, editor: { state: { doc } } };
    },
    emit: (event: string) => listeners.get(event)?.(),
    exits: () => exits,
  };
}

test("typing in a note counts as an edit; the body and headers report their own", () => {
  const fake = fakeEditor();
  let edits = 0;
  onNoteEdit(fake.editor, () => edits++);
  fake.emit("update");
  fake.open("headerFooter");
  fake.emit("update");
  assert.equal(edits, 0);
  fake.open("note");
  fake.emit("update");
  fake.emit("update");
  assert.equal(edits, 2);
});

test("undo that changes a closed note counts as an edit", () => {
  const fake = fakeEditor();
  let edits = 0;
  onNoteEdit(fake.editor, () => edits++);
  fake.emit("historyStateChange");
  assert.equal(edits, 1);
});

test("only a blank open note holds autosave and is closed before a save", () => {
  const fake = fakeEditor();
  const blank = () => {
    closeBlankNote(fake.editor);
    return isOpenNoteBlank(fake.editor);
  };
  assert.equal(isOpenNoteBlank(undefined), false);
  assert.equal(blank(), false);
  fake.open("headerFooter");
  assert.equal(blank(), false);
  fake.open("note", [{}, { isText: true, text: "Kept" }]);
  assert.equal(blank(), false);
  fake.open("note", [{}, { isAtom: true }]);
  assert.equal(blank(), false);
  assert.equal(fake.exits(), 0);
  fake.open("note", [{}, { isText: true, text: "  " }]);
  assert.equal(blank(), true);
  assert.equal(fake.exits(), 1);
});
