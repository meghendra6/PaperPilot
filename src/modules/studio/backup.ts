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

/** Older versions of one document that did not fit the backup. */
export interface OmittedHistory {
  documentID: string;
  name: string;
  versions: number;
  /** The oldest version of the recent history that the backup holds. */
  before: number;
}

const utf8Bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Drops the oldest versions from a catalog that is about to be exported, until
 * its files fit. The current version of every document always stays, and each
 * document keeps an unbroken recent history.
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
  if (used > limit) {
    const mebibytes = (bytes: number) => bytes / 1024 / 1024;
    const largest = manifest.documents
      .map((doc) => ({ name: doc.name, bytes: doc.versions.at(-1)!.bytes }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 3)
      .map((doc) => `${doc.name} (${mebibytes(doc.bytes).toFixed(1)} MiB)`);
    // Base64 text is a third longer than the file.
    const needed = Math.ceil(mebibytes(used * 0.75) * 10) / 10;
    const capacity = Math.floor(mebibytes(limit * 0.75) * 10) / 10;
    throw new Error(
      `The current files need ${needed} MiB, but this backup can hold ${capacity} MiB. Largest: ${largest.join(", ")}. Export each file on its own instead.`,
    );
  }
  const older = manifest.documents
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
  return [...cut].map(([doc, before]): OmittedHistory => {
    const total = doc.versions.length;
    doc.versions = doc.versions.filter((version) => kept.has(version));
    return {
      documentID: doc.id,
      name: doc.name,
      versions: total - doc.versions.length,
      before,
    };
  });
}

export function omittedHistoryNotice(omitted: OmittedHistory[] = []) {
  if (!omitted.length) return "";
  const listed = omitted
    .slice(0, 5)
    .map(
      (entry) =>
        `${entry.name} (${entry.versions} ${entry.versions === 1 ? "version" : "versions"} before version ${entry.before})`,
    );
  if (omitted.length > 5) listed.push(`${omitted.length - 5} more files`);
  return `The backup is saved, but the full history does not fit in 96 MiB. It has the current version of every file. It leaves out the oldest versions of ${listed.join(", ")}. They remain in this project, so keep the project if you need them.`;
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
  return data;
}
