import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { StudioRepository } from "../src/modules/studio/repository";
import {
  StudioRevisionConflict,
  documentByteLength,
  parseStudioManifest,
  type StudioManifest,
} from "../src/modules/studio/contracts";
import type { ResearchWorkspaceFileOps } from "../src/modules/researchWorkspace/persistence/contracts";
import type { OutputOrigin } from "../src/modules/studio/outputProvenance";
import {
  fitBackup,
  omittedHistoryNotice,
  restoredHistoryNotice,
  parseDocumentBackup,
} from "../src/modules/studio/backup";
import type { StudioProjectContext } from "../src/modules/studio/projectBundle";

function fixture(hash?: (base64: string) => Promise<string>) {
  const disk = new Map<string, string>();
  let count = 0;
  let failManifest = false;
  let time = Date.parse("2026-10-22T00:00:00.000Z");
  const files: ResearchWorkspaceFileOps = {
    exists: async (path) => disk.has(path),
    readText: async (path) => disk.get(path),
    writeTextAtomic: async (path, value) => {
      if (failManifest && path.endsWith("manifest-v1.json"))
        throw new Error("disk full");
      disk.set(path, value);
    },
    ensureDirectory: async () => {},
    listDirectory: async (path) =>
      [...disk.keys()].filter((key) => key.startsWith(path)),
    remove: async (path) => {
      disk.delete(path);
    },
  };
  const repository = new StudioRepository(
    "/owned",
    files,
    () => `id-${++count}`,
    () => new Date(time).toISOString(),
    hash,
  );
  return {
    repository,
    disk,
    files,
    blobs: () => [...disk.keys()].filter((key) => key.includes("/blobs/")),
    wait: (seconds: number) => {
      time += seconds * 1000;
    },
    fail: () => {
      failManifest = true;
    },
    recover: () => {
      failManifest = false;
    },
  };
}

const encode = (value: string) => Buffer.from(value).toString("base64");

test("draft insertion receipts commit with bytes and survive edits, restore and bundle migration", async () => {
  const { repository, fail, recover } = fixture();
  const image = await repository.create(
    "project",
    "figure.png",
    encode("image"),
    "You",
  );
  const draft = await repository.create(
    "project",
    "paper.docx",
    encode("draft"),
    "You",
  );
  const insertion = {
    id: "insertion",
    assetID: image.id,
    assetRevision: 1,
    insertedAt: "2026-10-23T00:00:00Z",
  };
  fail();
  await assert.rejects(
    repository.save(
      "project",
      draft.id,
      1,
      encode("with image"),
      "You",
      "edit",
      [insertion],
    ),
    /disk full/,
  );
  recover();
  assert.equal(
    (await repository.read("project", draft.id)).version.insertions,
    undefined,
  );
  await repository.save(
    "project",
    draft.id,
    1,
    encode("with image"),
    "You",
    "edit",
    [insertion],
  );
  await repository.save("project", draft.id, 2, encode("manual edit"), "You");
  assert.deepEqual(
    (await repository.read("project", draft.id)).version.insertions,
    [insertion],
  );
  await repository.restoreDocuments(
    "copy",
    await repository.exportDocuments("project"),
  );
  assert.deepEqual(
    (await repository.read("copy", draft.id)).version.insertions,
    [insertion],
  );
  await repository.restore("project", draft.id, 3, 1, "You");
  assert.equal(
    (await repository.read("project", draft.id)).version.insertions,
    undefined,
  );
  await assert.rejects(
    repository.save("project", draft.id, 4, encode("invalid"), "You", "edit", [
      { ...insertion, assetRevision: 200 },
    ]),
    /unavailable/,
  );
  assert.equal(
    (await repository.read("project", draft.id)).document.revision,
    4,
  );
});

test("rename atomically updates linked drafts and preserves prior bytes and graph identities", async () => {
  const { repository, fail, recover } = fixture();
  const image = await repository.create(
    "project",
    "figures/plot.png",
    encode("image"),
    "You",
  );
  const draft = await repository.create(
    "project",
    "paper.md",
    encode("![plot](figures/plot.png)"),
    "You",
  );
  fail();
  await assert.rejects(
    repository.rename("project", image.id, 1, "new.png"),
    /disk full/,
  );
  recover();
  assert.equal(
    (await repository.read("project", image.id)).document.name,
    "figures/plot.png",
  );
  assert.equal(
    (await repository.read("project", draft.id)).document.revision,
    1,
  );
  await repository.rename("project", image.id, 1, "new.png");
  const changed = await repository.read("project", draft.id);
  assert.equal(changed.document.revision, 2);
  assert.equal(changed.base64, encode("![plot](new.png)"));
  assert.equal(
    (await repository.read("project", draft.id, 1)).base64,
    encode("![plot](figures/plot.png)"),
  );
  const graph = await repository.links("project");
  assert.equal(graph.edges[0].from, draft.id);
  assert.equal(graph.edges[0].to, image.id);
  await assert.rejects(
    repository.rename("project", image.id, 2, "new.docx"),
    /extension/,
  );
});

test("moving a draft saves a new version only when a project link has to change", async () => {
  const { repository } = fixture();
  const footnotes =
    "See[^1].\n\n[^1]: Vaswani, A. et al. (2017)\n[P1]: I agree.\n";
  const plain = await repository.create("p", "a.md", encode(footnotes), "You");
  const moved = await repository.rename("p", plain.id, 1, "notes/a.md");
  assert.equal(moved.versions.length, 1);
  assert.equal(
    (await repository.read("p", plain.id)).base64,
    encode(footnotes),
  );
  await repository.create("p", "plot.png", encode("image"), "You");
  const linked = await repository.create(
    "p",
    "b.md",
    encode(`${footnotes}![plot](plot.png)`),
    "You",
  );
  await repository.rename("p", linked.id, 1, "notes/b.md");
  assert.equal(
    (await repository.read("p", linked.id)).base64,
    encode(`${footnotes}![plot](../plot.png)`),
  );
});

test("output execution provenance survives rename, historical restore and project migration", async () => {
  const { repository } = fixture();
  const origin: OutputOrigin = {
    execution: {
      schemaVersion: 1,
      id: "run",
      sessionID: "session",
      notebookID: "notebook",
      kernel: "python3",
      code: "plot(data)",
      startedAt: "2026-10-23T00:00:00Z",
      completedAt: "2026-10-23T00:00:01Z",
      inputs: [],
    },
    cellID: "cell",
    outputIndex: 0,
    outputHash: "a".repeat(64),
  };
  const doc = await repository.create(
    "project",
    "figure.png",
    encode("image"),
    "You",
    origin,
  );
  await repository.rename("project", doc.id, 1, "figures/renamed.png");
  await repository.save("project", doc.id, 2, encode("edited image"), "You");
  assert.equal(
    (await repository.read("project", doc.id)).version.origin,
    undefined,
  );
  await repository.restore("project", doc.id, 3, 1, "You");
  assert.deepEqual(
    (await repository.read("project", doc.id)).version.origin,
    origin,
  );
  await repository.restoreDocuments(
    "copy",
    await repository.exportDocuments("project"),
  );
  assert.deepEqual(
    (await repository.read("copy", doc.id)).version.origin,
    origin,
  );
});

test("document backup restores original bytes, all versions, archive state and stable cross-document identities", async () => {
  const f = fixture();
  const doc = await f.repository.create(
    "original",
    "한글/draft.docx",
    encode("original bytes"),
    "Author",
  );
  await f.repository.save(
    "original",
    doc.id,
    1,
    encode("edited bytes"),
    "Editor",
  );
  await f.repository.archive("original", doc.id, 2, true);
  const backup = await f.repository.exportDocuments("original");
  const restored = await f.repository.restoreDocuments("destination", backup);
  assert.equal(restored.projectID, "destination");
  assert.equal(restored.documents[0].id, doc.id);
  assert.equal(restored.documents[0].archived, true);
  assert.equal(restored.documents[0].versions[0].author, "Author");
  assert.notEqual(
    restored.documents[0].versions[0].blobID,
    doc.versions[0].blobID,
  );
  assert.equal(
    (await f.repository.read("destination", doc.id, 1)).base64,
    encode("original bytes"),
  );
  assert.equal(
    (await f.repository.read("destination", doc.id)).base64,
    encode("edited bytes"),
  );
  await assert.rejects(
    f.repository.restoreDocuments("destination", backup),
    /no documents/,
  );
});

test("backup validation and failed publication cannot replace destination data", async () => {
  const f = fixture();
  await f.repository.create("original", "draft.md", encode("first"), "You");
  const backup = await f.repository.exportDocuments("original");
  const damaged = JSON.parse(backup);
  damaged.blobs[damaged.manifest.documents[0].versions[0].blobID] =
    encode("other");
  await assert.rejects(
    f.repository.restoreDocuments("destination", JSON.stringify(damaged)),
    /checksum/,
  );
  assert.equal((await f.repository.list("destination")).documents.length, 0);
  const hostile = JSON.parse(backup);
  hostile.manifest.documents[0].name = "../outside.md";
  await assert.rejects(
    f.repository.restoreDocuments("destination", JSON.stringify(hostile)),
    /relative/,
  );
  f.fail();
  await assert.rejects(
    f.repository.restoreDocuments("destination", backup),
    /disk full/,
  );
  f.recover();
  assert.equal((await f.repository.list("destination")).documents.length, 0);
  assert.equal(
    (await f.repository.restoreDocuments("destination", backup)).documents
      .length,
    1,
  );
});

test("same-length byte corruption is detected without rewriting saved history", async () => {
  const { repository, disk } = fixture();
  const doc = await repository.create(
    "project",
    "draft.txt",
    encode("first"),
    "You",
  );
  assert.match(doc.versions[0].sha256!, /^[a-f0-9]{64}$/);
  const path = `/owned/projects/project-project/documents/blobs/${doc.versions[0].blobID}.json`;
  const corrupted = JSON.stringify({
    schemaVersion: 1,
    base64: encode("other"),
  });
  disk.set(path, corrupted);
  await assert.rejects(repository.read("project", doc.id), /damaged/);
  assert.equal(disk.get(path), corrupted);
});

test("documents preserve original bytes, Unicode names, and project isolation", async () => {
  const { repository } = fixture();
  const bytes = Buffer.from([0, 1, 255, 80, 75]).toString("base64");
  const doc = await repository.create(
    "project-1",
    "원고/초안.docx",
    bytes,
    "Reader",
  );
  assert.equal((await repository.read("project-1", doc.id)).base64, bytes);
  assert.equal(
    (await repository.list("project-1")).documents[0].name,
    "원고/초안.docx",
  );
  assert.deepEqual((await repository.list("project-2")).documents, []);
  await assert.rejects(repository.read("project-2", doc.id), /not found/);
});

test("concurrent saves admit one current revision and retain the losing caller's bytes outside storage", async () => {
  const { repository } = fixture();
  const doc = await repository.create("p", "draft.md", encode("original"), "A");
  const results = await Promise.allSettled([
    repository.save("p", doc.id, 1, encode("first"), "A"),
    repository.save("p", doc.id, 1, encode("second"), "B"),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const failure = results.find(
    (result) => result.status === "rejected",
  ) as PromiseRejectedResult;
  assert.ok(failure.reason instanceof StudioRevisionConflict);
  assert.equal((await repository.read("p", doc.id)).base64, encode("first"));
  assert.equal(
    (await repository.read("p", doc.id, 1)).base64,
    encode("original"),
  );
});

test("a failed manifest commit leaves the old version readable and permits a later retry", async () => {
  const f = fixture();
  const doc = await f.repository.create(
    "p",
    "draft.docx",
    encode("original"),
    "A",
  );
  f.fail();
  await assert.rejects(
    f.repository.save("p", doc.id, 1, encode("new"), "A"),
    /disk full/,
  );
  assert.equal(
    (await f.repository.read("p", doc.id)).base64,
    encode("original"),
  );
  assert.equal((await f.repository.list("p")).documents[0].revision, 1);
  f.recover();
  const updated = await f.repository.save("p", doc.id, 1, encode("retry"), "A");
  assert.equal(updated.revision, 2);
  assert.equal((await f.repository.read("p", doc.id)).base64, encode("retry"));
});

test("rename and archive invalidate stale writes, while restore appends history", async () => {
  const { repository } = fixture();
  let doc = await repository.create("p", "draft.md", encode("one"), "A");
  doc = await repository.save("p", doc.id, 1, encode("two"), "A");
  doc = await repository.rename("p", doc.id, 2, "paper.md");
  await assert.rejects(
    repository.save("p", doc.id, 2, encode("stale"), "A"),
    StudioRevisionConflict,
  );
  doc = await repository.archive("p", doc.id, 3, true);
  await assert.rejects(
    repository.save("p", doc.id, 4, encode("archived"), "A"),
    /archive/,
  );
  doc = await repository.restore("p", doc.id, 4, 1, "B");
  assert.equal(doc.revision, 5);
  assert.equal(doc.archived, false);
  assert.deepEqual(
    doc.versions.map((version) => version.revision),
    [1, 2, 5],
  );
  assert.equal((await repository.read("p", doc.id)).base64, encode("one"));
  assert.equal((await repository.read("p", doc.id, 2)).base64, encode("two"));
  assert.equal(doc.versions.at(-1)!.reason, "restore");
});

test("future and corrupt catalogs are not rewritten", async () => {
  const { repository, disk } = fixture();
  const path = "/owned/projects/project-p/documents/manifest-v1.json";
  for (const value of ['{"schemaVersion":2}', "{broken"]) {
    disk.set(path, value);
    await assert.rejects(repository.create("p", "safe.md", "", "A"));
    assert.equal(disk.get(path), value);
  }
});

test("hostile names, missing content and duplicate names fail without publishing changes", async () => {
  const { repository, disk } = fixture();
  for (const name of [
    "../x",
    "/tmp/x",
    "a//b",
    "a/./b",
    "a\\b",
    "x\u0000y",
    "C:x",
  ]) {
    await assert.rejects(repository.create("p", name, "", "A"));
  }
  await assert.rejects(repository.create("../outside", "x.md", "", "A"));
  assert.equal(disk.size, 0);
  const doc = await repository.create("p", "x.md", "", "A");
  await assert.rejects(
    repository.create("p", "x.md", "", "A"),
    /already exists/,
  );
  disk.delete(
    `/owned/projects/project-p/documents/blobs/${doc.versions[0].blobID}.json`,
  );
  await assert.rejects(repository.read("p", doc.id), /missing/);
});

test("base64 and stored version validation distinguish empty data from invalid data", () => {
  assert.equal(documentByteLength(""), 0);
  assert.equal(documentByteLength("AA=="), 1);
  assert.equal(documentByteLength("AP8="), 2);
  for (const invalid of ["a", "AA=", "AA==\n", "!!!!", null, 32])
    assert.throws(() => documentByteLength(invalid));
  assert.throws(() =>
    parseStudioManifest(
      { schemaVersion: 1, projectID: "p", revision: 1, documents: [null] },
      "p",
    ),
  );
});

/** What the client sends 1.5 s after the last edit. */
async function autosave(
  repository: StudioRepository,
  id: string,
  revision: number,
  text: string,
) {
  return repository.save(
    "p",
    id,
    revision,
    encode(text),
    "You",
    "edit",
    [],
    true,
  );
}
const revisions = (doc: { versions: { revision: number }[] }) =>
  doc.versions.map((version) => version.revision);

test("consecutive autosaves share one version and leave every other version in place", async () => {
  const { repository, blobs, wait } = fixture();
  let doc = await repository.create("p", "draft.md", encode("one"), "You");
  for (let count = 0; count < 100; count++) {
    wait(5);
    doc = await autosave(repository, doc.id, doc.revision, `text ${count}`);
  }
  assert.deepEqual(revisions(doc), [1, 101]);
  assert.equal(blobs().length, 2);
  assert.equal((await repository.read("p", doc.id)).base64, encode("text 99"));
  assert.equal((await repository.read("p", doc.id, 1)).base64, encode("one"));

  // The period starts with its first autosave, so a long session keeps steps.
  wait(105);
  doc = await autosave(repository, doc.id, 101, "ten minutes later");
  assert.deepEqual(revisions(doc), [1, 101, 102]);

  // The Save command.
  doc = await repository.save("p", doc.id, 102, encode("saved"), "You");
  doc = await autosave(repository, doc.id, 103, "after the command");
  doc = await autosave(repository, doc.id, 104, "again");
  assert.deepEqual(revisions(doc), [1, 101, 102, 103, 105]);

  // The autosave before a restore, rename or archive change stays as well.
  doc = await repository.restore("p", doc.id, 105, 103, "You");
  doc = await autosave(repository, doc.id, 106, "after the restore");
  assert.deepEqual(revisions(doc), [1, 101, 102, 103, 105, 106, 107]);
  doc = await repository.rename("p", doc.id, 107, "paper.md");
  doc = await autosave(repository, doc.id, 108, "after the rename");
  assert.deepEqual(revisions(doc), [1, 101, 102, 103, 105, 106, 107, 109]);
  doc = await repository.applyChange(
    "p",
    {
      id: "change",
      kind: "replace",
      documentID: doc.id,
      expectedRevision: 109,
      name: "",
      before: "",
      after: "",
      reason: "",
      decision: "pending",
    },
    encode("proposal"),
  );
  doc = await autosave(repository, doc.id, 110, "after the proposal");
  assert.deepEqual(revisions(doc).slice(-3), [109, 110, 111]);
  for (const revision of revisions(doc))
    await repository.read("p", doc.id, revision);
  assert.equal(blobs().length, doc.versions.length);
});

test("autosaves stored by earlier releases are never replaced", async () => {
  const { repository, disk } = fixture();
  let doc = await repository.create("p", "draft.md", encode("one"), "You");
  // 1.0.3 stored each autosave like this and did not mark it.
  for (const text of ["two", "three", "four"])
    doc = await repository.save("p", doc.id, doc.revision, encode(text), "You");
  const path = "/owned/projects/project-p/documents/manifest-v1.json";
  assert(!disk.get(path)!.includes('"autosave"'));
  doc = await autosave(repository, doc.id, 4, "five");
  doc = await autosave(repository, doc.id, 5, "six");
  assert.deepEqual(revisions(doc), [1, 2, 3, 4, 6]);
  const damaged = JSON.parse(disk.get(path)!);
  const { since } = damaged.documents[0].versions.at(-1).autosave;
  for (const autosave of ["yes", { since }, { since: "yes", bytes: 3 }]) {
    damaged.documents[0].versions.at(-1).autosave = autosave;
    assert.throws(() => parseStudioManifest(damaged, "p"), /version/);
  }
});

test("a version that the user or a draft refers to outlives later autosaves", async () => {
  const { repository } = fixture();
  let doc = await repository.create("p", "data.csv", encode("a"), "You");
  const draft = await repository.create("p", "paper.md", encode("x"), "You");
  doc = await autosave(repository, doc.id, 1, "b");
  // Save pressed after the timer had stored the text, or an open version list.
  await repository.keep("p", [doc.id]);
  doc = await autosave(repository, doc.id, 2, "c");
  assert.deepEqual(revisions(doc), [1, 2, 3]);
  await repository.save("p", draft.id, 1, encode("x b"), "You", "edit", [
    {
      id: "insertion",
      assetID: doc.id,
      assetRevision: 3,
      insertedAt: "2026-10-22T00:00:00Z",
    },
  ]);
  doc = await autosave(repository, doc.id, 3, "d");
  assert.deepEqual(revisions(doc), [1, 2, 3, 4]);
  assert.equal((await repository.read("p", doc.id, 3)).base64, encode("c"));
  const { manifest } = await repository.links("p");
  await repository.keep("p");
  await repository.keep("p");
  assert.equal(
    (await repository.list("p")).revision,
    manifest.revision + 1,
    "only a pending autosave needs a catalog write",
  );
});

test("an interrupted autosave keeps the version that it was about to replace", async () => {
  const f = fixture();
  let doc = await f.repository.create("p", "draft.md", encode("one"), "You");
  doc = await autosave(f.repository, doc.id, 1, "two");
  const stored = f.blobs();
  f.fail();
  await assert.rejects(autosave(f.repository, doc.id, 2, "three"), /disk full/);
  f.recover();
  assert.deepEqual(f.blobs().slice(0, 2), stored);
  assert.equal(
    (await f.repository.read("p", doc.id)).base64,
    encode("two"),
    "the published catalog still reaches its bytes",
  );

  const steps: string[] = [];
  const { writeTextAtomic, remove } = f.files;
  f.files.writeTextAtomic = async (path, text) => {
    steps.push(path.includes("/blobs/") ? "bytes" : "catalog");
    return writeTextAtomic(path, text);
  };
  f.files.remove = async (path) => {
    steps.push("remove");
    return remove(path);
  };
  doc = await autosave(f.repository, doc.id, 2, "three");
  assert.deepEqual(steps, ["bytes", "catalog", "remove"]);

  // The save is complete at that point, so a locked old file is no failure.
  f.files.remove = async () => {
    throw new Error("file is locked");
  };
  doc = await autosave(f.repository, doc.id, 3, "four");
  assert.deepEqual(revisions(doc), [1, 4]);
  assert.equal((await f.repository.read("p", doc.id)).base64, encode("four"));
});

test("reading a document while it is autosaved never meets removed bytes", async () => {
  const { repository, files } = fixture();
  let doc = await repository.create(
    "p",
    "draft.md",
    encode("[a](a.md)"),
    "You",
  );
  doc = await autosave(repository, doc.id, 1, "[b](b.md)");
  const { readText } = files;
  files.readText = async (path) => {
    // Reading the bytes takes longer than a whole save would.
    if (path.includes("/blobs/"))
      await new Promise((resolve) => setTimeout(resolve, 30));
    return readText(path);
  };
  const [read, links] = await Promise.all([
    repository.read("p", doc.id),
    repository.links("p"),
    autosave(repository, doc.id, 2, "[c](c.md)"),
  ]);
  assert.equal(read.base64, encode("[b](b.md)"));
  assert.match(links.edges[0].label, /^[bc]\.md$/);
});

test("a backup keeps each current file and the newest history that fits", async () => {
  const { repository, wait } = fixture();
  const large = await repository.create("p", "large.docx", "", "You");
  for (let count = 1; count < 5; count++) {
    wait(60);
    await repository.save(
      "p",
      large.id,
      count,
      encode(String(count).repeat(3000)),
      "You",
    );
  }
  const small = await repository.create("p", "notes.md", encode("a"), "You");
  await repository.save("p", small.id, 1, encode("b"), "You");
  await repository.archive("p", small.id, 2, true);
  const manifest = await repository.list("p");
  assert.deepEqual(fitBackup(structuredClone(manifest), 100_000), []);

  const cut = structuredClone(manifest);
  const omitted = fitBackup(cut, 12_000);
  assert.deepEqual(omitted, [
    { documentID: large.id, name: "large.docx", versions: 3, before: 4 },
  ]);
  assert.deepEqual(cut.documents.map(revisions), [
    [4, 5],
    [1, 2],
  ]);
  assert.match(
    omittedHistoryNotice(omitted),
    /current version of every file.*large\.docx \(3 versions before version 4\)/,
  );
  assert.equal(omittedHistoryNotice(undefined), "");

  // The current versions alone do not fit, so the archived file is left out.
  const active = structuredClone(manifest);
  const left = fitBackup(active, 5_000);
  assert.deepEqual(left, [
    { documentID: small.id, name: "notes.md", versions: 2 },
    { documentID: large.id, name: "large.docx", versions: 4, before: 5 },
  ]);
  assert.deepEqual(active.documents.map(revisions), [[5]]);
  assert.match(
    omittedHistoryNotice(left),
    /every file that is not archived\. It leaves out these archived files: notes\.md\. It leaves out the oldest versions of large\.docx \(4 versions/,
  );
  assert.match(
    restoredHistoryNotice(left),
    /not complete\. It left out these archived files: notes\.md\..*Only the original project/,
  );
  assert.equal(restoredHistoryNotice(undefined), "");
  assert.throws(
    () => fitBackup(structuredClone(manifest), 3_000),
    /need 0\.1 MiB.*can hold 0 MiB.*Largest: large\.docx \(0\.0 MiB\)\. Archive files/,
  );
});

test("text that is deleted between autosaves stays in the history", async () => {
  const { repository, wait } = fixture();
  const doc = await repository.create("p", "draft.md", encode("Title"), "You");
  const autosave = async (revision: number, text: string) => {
    wait(5);
    return repository.save(
      "p",
      doc.id,
      revision,
      encode(text),
      "You",
      "edit",
      [],
      true,
    );
  };
  await autosave(1, "a".repeat(3000));
  await autosave(2, "a".repeat(3100));
  // Ordinary editing still replaces the previous autosave.
  assert.deepEqual(revisions(await autosave(3, "a".repeat(2950))), [1, 4]);
  assert.deepEqual(revisions(await autosave(4, "x")), [1, 4, 5]);
  assert.equal(
    (await repository.read("p", doc.id, 4)).base64,
    encode("a".repeat(2950)),
  );
  // Many small deletions also leave a version of the longer text.
  let steps = await autosave(5, "b".repeat(3000));
  for (let length = 2850; length >= 0; length -= 150)
    steps = await autosave(steps.revision, "b".repeat(length));
  assert.ok(steps.versions.some((version) => version.bytes === 2850));
  assert.ok(steps.versions.length < 16);
  // A picture makes a DOCX large, and its text takes only a small part.
  const picture = "p".repeat(600_000);
  let word = await autosave(steps.revision, picture + "t".repeat(5000));
  word = await autosave(word.revision, picture);
  assert.deepEqual(
    word.versions.slice(-2).map((version) => version.bytes),
    [605_000, 600_000],
  );
});

test("a project whose history exceeds 96 MiB still exports and restores", async () => {
  // The same digest as documentHash, which is slow for this much data.
  const { repository, wait } = fixture(async (base64) =>
    createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex"),
  );
  const bytes = (fill: number) =>
    Buffer.alloc(17 * 1024 * 1024, fill).toString("base64");
  const doc = await repository.create("p", "paper.docx", bytes(1), "You");
  for (let count = 2; count <= 5; count++) {
    wait(1000);
    await repository.save("p", doc.id, count - 1, bytes(count), "You");
  }
  const text = JSON.stringify(await repository.backup("p"));
  assert.deepEqual(parseDocumentBackup(text).omitted, [
    { documentID: doc.id, name: "paper.docx", versions: 1, before: 2 },
  ]);
  const restored = await repository.restoreDocuments("copy", text);
  assert.match(
    restoredHistoryNotice(restored.omitted),
    /paper\.docx \(1 version before version 2\)/,
  );
  assert.deepEqual(revisions(restored.documents[0]), [2, 3, 4, 5]);
  assert.equal((await repository.read("copy", doc.id)).base64, bytes(5));

  // Conversations and research records take their space from the history.
  const context: StudioProjectContext = {
    schemaVersion: 1,
    sourceProjectID: "p",
    projectName: "Project",
    researchSnapshots: [{ notes: "n".repeat(7 * 1024 * 1024) }],
    currentConversation: { schemaVersion: 1, projectID: "p", turns: [] },
    conversations: [],
  };
  const bundle = await repository.exportProjectBundle("p", async () => context);
  assert.equal(bundle.omitted?.[0].before, 3);
  await repository.restoreProjectBundle("other", bundle.text);
  assert.equal((await repository.read("other", doc.id)).base64, bytes(5));
  assert.equal(
    (await repository.importedContext("other"))?.projectName,
    "Project",
  );
  await assert.rejects(
    repository.exportProjectBundle("p", async () => {
      await repository.archive("p", doc.id, 5, true);
      return context;
    }),
    /changed while collecting/,
  );
  assert.deepEqual(
    revisions((await repository.list("p")).documents[0]),
    [1, 2, 3, 4, 5],
  );
});

test("a backup leaves out the archived file that takes the space", () => {
  const file = (id: string, bytes: number, archived: boolean, day: number) => ({
    id,
    name: `${id}.md`,
    revision: 1,
    archived,
    versions: [
      {
        revision: 1,
        blobID: `blob-${id}`,
        bytes,
        savedAt: `2026-12-0${day}T00:00:00.000Z`,
        author: "You",
        reason: "import" as const,
      },
    ],
  });
  const manifest = {
    schemaVersion: 1,
    projectID: "p",
    revision: 1,
    documents: [
      file("chapter-1", 100, true, 1),
      file("chapter-2", 100, true, 2),
      file("scan", 40_000, true, 3),
      file("draft", 40_000, false, 4),
    ],
  } as unknown as StudioManifest;
  assert.deepEqual(
    fitBackup(manifest, 70_000).map((entry) => entry.name),
    ["scan.md"],
  );
  assert.deepEqual(
    manifest.documents.map((doc) => doc.id),
    ["chapter-1", "chapter-2", "draft"],
  );
});
