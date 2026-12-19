import { getZoteroProfilePath } from "../../utils/zoteroProfile";
import {
  assertRequestContextCurrent,
  requestContentRevision,
  type RequestContextSnapshot,
} from "../context/requestContext";
import { resolveSessionHistoryPrefs } from "../session/historyPrefs";

export interface StudyAnchor {
  excerpt: string;
  pageIndex?: number;
  pageLabel?: string;
}

interface Note {
  id: string;
  anchor: StudyAnchor;
  answer?: { sessionId: string; messageId: string };
}

export type StudyNote = Note &
  (
    | { kind: "glossary"; term: string; meaning: string; shape: string }
    | { kind: "review"; question: string; resolved: boolean }
  );

export const limits = {
  term: 160,
  meaning: 2400,
  shape: 160,
  question: 2000,
  excerpt: 800,
};

function fits(value: unknown, limit: number, required = false) {
  return (
    typeof value === "string" &&
    value.length <= limit &&
    (!required || Boolean(value.trim()))
  );
}

function valid(note: StudyNote) {
  const { anchor, answer } = note;
  if (
    !fits(note.id, 128, true) ||
    !fits(anchor?.excerpt, limits.excerpt) ||
    (anchor.pageIndex !== undefined &&
      (!Number.isSafeInteger(anchor.pageIndex) || anchor.pageIndex < 0)) ||
    (anchor.pageLabel !== undefined && !fits(anchor.pageLabel, 80)) ||
    (answer !== undefined &&
      (!fits(answer?.messageId, 256, true) ||
        !fits(answer?.sessionId, 256, true)))
  )
    return false;
  return note.kind === "glossary"
    ? fits(note.term, limits.term, true) &&
        fits(note.meaning, limits.meaning, true) &&
        fits(note.shape, limits.shape)
    : note.kind === "review" &&
        fits(note.question, limits.question, true) &&
        typeof note.resolved === "boolean";
}

function validateNotes(notes: StudyNote[]) {
  if (
    !Array.isArray(notes) ||
    !notes.every(valid) ||
    new Set(notes.map((n) => n.id)).size !== notes.length
  )
    throw new Error("Invalid study notes. No changes were made.");
}

// Session-only notes are never read back into a persistent notebook.
const temporary = new Map<string, string>();
let writing = Promise.resolve();

export function studyNotebook(snapshot: RequestContextSnapshot) {
  const { libraryID, itemKey, attachmentKey } = snapshot.source;
  const { sourceID, contentFingerprint } = snapshot;
  const revision = requestContentRevision(contentFingerprint);
  if (
    !Number.isSafeInteger(libraryID) ||
    libraryID <= 0 ||
    ![itemKey, attachmentKey].every((key) =>
      /^[A-Za-z0-9_]{1,32}$/.test(key),
    ) ||
    sourceID !== `zotero:${libraryID}:${itemKey}:${attachmentKey}` ||
    !contentFingerprint.trim() ||
    encodeURIComponent(revision).length > 140
  ) {
    throw new Error("The original PDF identity could not be verified.");
  }
  const { mode } = resolveSessionHistoryPrefs();
  const persistent =
    mode === "full" && contentFingerprint !== "unknown:unknown:unknown:unknown";
  const profile = getZoteroProfilePath();
  const key = `${libraryID}-${itemKey}-${attachmentKey}-${encodeURIComponent(revision)}.json`;
  const memoryKey = JSON.stringify([profile, mode, key]);

  function check() {
    if (
      resolveSessionHistoryPrefs().mode !== mode ||
      getZoteroProfilePath() !== profile
    )
      throw new Error("History settings changed. Reopen the study panel.");
  }

  function location() {
    if (!profile) throw new Error("Could not find the Zotero profile.");
    const directory = PathUtils.join(profile, "paperpilot-reading-study");
    return { directory, path: PathUtils.join(directory, key) };
  }

  async function read(): Promise<StudyNote[]> {
    check();
    let raw: string | undefined;
    if (persistent) {
      const { path } = location();
      if (await IOUtils.exists(path)) raw = await IOUtils.readUTF8(path);
    } else raw = temporary.get(memoryKey);
    check();
    if (raw === undefined) return [];
    const parsed = JSON.parse(raw);
    if (
      parsed?.version !== 1 ||
      parsed.sourceID !== sourceID ||
      parsed.revision !== revision
    )
      throw new Error(
        "Study notes belong to a different PDF revision or format.",
      );
    validateNotes(parsed.notes);
    return parsed.notes;
  }

  // Reread inside the write queue so two reader windows can add independent
  // senses of a symbol. Never silently overwrite an edit made in another pane.
  function change(
    previous: StudyNote | undefined,
    next: StudyNote | undefined,
    current: () => boolean,
  ) {
    const job = writing.then(async () => {
      if (!previous && !next) throw new Error("Missing study note.");
      const notes = await read();
      if (previous) {
        const index = notes.findIndex((note) => note.id === previous.id);
        if (
          JSON.stringify(notes[index]) !== JSON.stringify(previous) ||
          (next && (previous.id !== next.id || previous.kind !== next.kind))
        )
          throw new Error("This study note changed. Reopen it and try again.");
        notes.splice(index, 1, ...(next ? [next] : []));
      } else if (next) notes.unshift(next);
      validateNotes(notes);
      const raw = JSON.stringify({ version: 1, sourceID, revision, notes });
      if (persistent)
        await IOUtils.makeDirectory(location().directory, {
          ignoreExisting: true,
        });
      await assertRequestContextCurrent(snapshot);
      check();
      if (!current()) throw new Error("The active study panel changed.");
      if (persistent) {
        const { path } = location();
        await IOUtils.writeUTF8(path, raw, {
          tmpPath: path + ".tmp",
          flush: true,
        });
      } else temporary.set(memoryKey, raw);
      return notes;
    });
    writing = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }
  return { persistent, read, change, check };
}
