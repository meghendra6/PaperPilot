import {
  assertStudioID,
  documentByteLength,
  parseStudioManifest,
  type StudioDocument,
  type StudioManifest,
  type StudioVersion,
} from "./contracts";

export const MAX_BACKUP_TEXT = 96 * 1024 * 1024;
export interface StudioDocumentBackup {
  format: "paperpilot-studio-documents";
  schemaVersion: 1;
  exportedAt: string;
  manifest: StudioManifest;
  blobs: Record<string, string>;
  omitted?: OmittedHistory[];
}

/** Versions of one document that did not fit the backup. */
export interface OmittedHistory {
  documentID: string;
  name: string;
  versions: number;
  /**
   * The oldest version of the recent history that the backup holds. It is
   * missing when the backup leaves out the whole archived document.
   */
  before?: number;
}

const utf8Bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Drops the oldest versions from a catalog that is about to be exported, until
 * its files fit. The current version of every document stays, and each document
 * keeps an unbroken recent history. Only when the current versions alone do not
 * fit are archived documents left out: the oldest ones that take the space.
 */
export function fitBackup(manifest: StudioManifest, limit: number) {
  const size = (version: StudioVersion) =>
    // The blob repeats its identifier, and an older version gains a checksum.
    utf8Bytes(version) +
    Math.ceil(version.bytes / 3) * 4 +
    version.blobID.length +
    100;
  const pointer = manifest.importedContext;
  const kept = new Set<StudioVersion>();
  for (const doc of manifest.documents)
    for (const version of doc.versions)
      if (
        version === doc.versions.at(-1) ||
        (doc.id === pointer?.documentID &&
          version.revision === pointer.revision)
      )
        kept.add(version);
  // The list of omitted versions repeats every document name.
  let used =
    2 *
    utf8Bytes({
      ...manifest,
      documents: manifest.documents.map((doc) => ({ ...doc, versions: [] })),
    });
  for (const version of kept) used += size(version);
  const dropped = new Set<StudioDocument>();
  const archived = manifest.documents
    .filter((doc) => doc.archived && doc.id !== pointer?.documentID)
    .sort(
      (a, b) =>
        Date.parse(a.versions.at(-1)!.savedAt) -
        Date.parse(b.versions.at(-1)!.savedAt),
    );
  while (used > limit && archived.length) {
    const doc = archived.shift()!;
    dropped.add(doc);
    kept.delete(doc.versions.at(-1)!);
    used -= size(doc.versions.at(-1)!);
  }
  // A large file can free more than was needed. Smaller ones then fit again.
  for (const doc of [...dropped].reverse()) {
    const version = doc.versions.at(-1)!;
    if (used + size(version) > limit) continue;
    dropped.delete(doc);
    kept.add(version);
    used += size(version);
  }
  if (used > limit) {
    const mebibytes = (bytes: number) => bytes / 1024 / 1024;
    const largest = manifest.documents
      .filter((doc) => !dropped.has(doc))
      .map((doc) => ({ name: doc.name, bytes: doc.versions.at(-1)!.bytes }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 3)
      .map((doc) => `${doc.name} (${mebibytes(doc.bytes).toFixed(1)} MiB)`);
    // Base64 text is a third longer than the file.
    const needed = Math.ceil(mebibytes(used * 0.75) * 10) / 10;
    const capacity = Math.floor(mebibytes(limit * 0.75) * 10) / 10;
    throw new Error(
      `The current files need ${needed} MiB, but this backup can hold ${capacity} MiB. Largest: ${largest.join(", ")}. Archive files that the backup can leave out, or export each file on its own.`,
    );
  }
  const older = manifest.documents
    .filter((doc) => !dropped.has(doc))
    .flatMap((doc) => {
      let time = Infinity;
      return doc.versions
        .slice(0, -1)
        .reverse()
        .map((version) => {
          time = Math.min(time, Date.parse(version.savedAt));
          return { doc, version, time };
        });
    })
    .sort((a, b) => b.time - a.time);
  const cut = new Map<StudioDocument, number>();
  for (const { doc, version } of older) {
    if (kept.has(version)) continue;
    const bytes = size(version);
    if (!cut.has(doc) && used + bytes > limit)
      cut.set(doc, doc.versions[doc.versions.indexOf(version) + 1].revision);
    if (cut.has(doc)) continue;
    used += bytes;
    kept.add(version);
  }
  manifest.documents = manifest.documents.filter((doc) => !dropped.has(doc));
  return [
    ...[...dropped].map((doc) => ({
      documentID: doc.id,
      name: doc.name,
      versions: doc.versions.length,
    })),
    ...[...cut].map(([doc, before]): OmittedHistory => {
      const total = doc.versions.length;
      doc.versions = doc.versions.filter((version) => kept.has(version));
      return {
        documentID: doc.id,
        name: doc.name,
        versions: total - doc.versions.length,
        before,
      };
    }),
  ];
}

function listOmitted(entries: OmittedHistory[], limit: number) {
  const listed = entries
    .slice(0, limit)
    .map((entry) =>
      entry.before === undefined
        ? entry.name
        : `${entry.name} (${entry.versions} ${entry.versions === 1 ? "version" : "versions"} before version ${entry.before})`,
    );
  if (entries.length > limit)
    listed.push(`${entries.length - limit} more files`);
  return listed.join(", ");
}

/** Names whole archived files and older versions in separate sentences. */
function omittedSentences(omitted: OmittedHistory[], leavesOut: string) {
  const files = omitted.filter((entry) => entry.before === undefined);
  const history = omitted.filter((entry) => entry.before !== undefined);
  return [
    ...(files.length
      ? [`${leavesOut} these archived files: ${listOmitted(files, 50)}.`]
      : []),
    ...(history.length
      ? [`${leavesOut} the oldest versions of ${listOmitted(history, 5)}.`]
      : []),
  ].join(" ");
}

export function omittedHistoryNotice(omitted: OmittedHistory[] = []) {
  if (!omitted.length) return "";
  const files = omitted.some((entry) => entry.before === undefined);
  return `The backup is saved, but not everything fits in 96 MiB. It has the current version of every file${files ? " that is not archived" : ""}. ${omittedSentences(omitted, "It leaves out")} They remain in this project, so keep the project if you need them.`;
}

/** What a restored backup lacks, for the user who may delete the original. */
export function restoredHistoryNotice(omitted: OmittedHistory[] = []) {
  if (!omitted.length) return "";
  return `This backup was not complete. ${omittedSentences(omitted, "It left out")} Only the original project has them.`;
}

/** The list is informative, so an unreadable entry does not stop a restore. */
function readOmitted(value: unknown): OmittedHistory[] | undefined {
  const entries = (Array.isArray(value) ? value : [])
    .slice(0, 10_000)
    .filter(
      (entry): entry is OmittedHistory =>
        typeof entry?.name === "string" &&
        entry.name.length <= 240 &&
        typeof entry.documentID === "string" &&
        Number.isSafeInteger(entry.versions) &&
        (entry.before === undefined || Number.isSafeInteger(entry.before)),
    );
  return entries.length ? entries : undefined;
}

export function parseDocumentBackup(text: string): StudioDocumentBackup {
  if (typeof text !== "string" || text.length > MAX_BACKUP_TEXT)
    throw new Error("Document backups must be at most 96 MiB of JSON text.");
  const data = JSON.parse(text) as StudioDocumentBackup;
  if (
    data?.format !== "paperpilot-studio-documents" ||
    data.schemaVersion !== 1 ||
    !data.blobs ||
    typeof data.blobs !== "object" ||
    Array.isArray(data.blobs)
  )
    throw new Error("This is not a supported Paper Pilot document backup.");
  assertStudioID(data.manifest?.projectID);
  parseStudioManifest(data.manifest, data.manifest.projectID);
  const expected = new Set<string>();
  for (const doc of data.manifest.documents)
    for (const version of doc.versions) {
      expected.add(version.blobID);
      if (
        !Object.prototype.hasOwnProperty.call(data.blobs, version.blobID) ||
        documentByteLength(data.blobs[version.blobID]) !== version.bytes
      )
        throw new Error("The backup is missing or has damaged document bytes.");
    }
  if (Object.keys(data.blobs).some((id) => !expected.has(id)))
    throw new Error("The backup contains unreferenced blobs.");
  data.omitted = readOmitted(data.omitted);
  return data;
}
