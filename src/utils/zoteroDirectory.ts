/**
 * A clean profile or a custom workspace may be missing several parents.
 * Zotero 11 propagates the missing-parent error from its single-directory API.
 */
export async function ensureZoteroDirectory(path: string) {
  if (
    typeof IOUtils !== "undefined" &&
    typeof IOUtils.makeDirectory === "function"
  ) {
    await IOUtils.makeDirectory(path, {
      createAncestors: true,
      ignoreExisting: true,
    });
    return;
  }
  if (
    typeof Zotero === "undefined" ||
    !Zotero.File?.createDirectoryIfMissingAsync
  )
    throw new Error("Zotero directory creation is unavailable.");
  await Zotero.File.createDirectoryIfMissingAsync(path);
}
