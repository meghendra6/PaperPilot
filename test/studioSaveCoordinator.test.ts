import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  SaveCoordinator,
  removedCharacters,
} from "../src/modules/studio/saveCoordinator";

test("concurrent save and navigation waiters share a drain, including edits made during a write", async () => {
  let revision = 1;
  let saved = 0;
  let calls = 0;
  let release!: () => void;
  const firstWrite = new Promise<void>((resolve) => {
    release = resolve;
  });
  const coordinator = new SaveCoordinator(
    () => revision !== saved,
    async () => {
      const captured = revision;
      if (++calls === 1) await firstWrite;
      saved = captured;
    },
  );
  const first = coordinator.save();
  await Promise.resolve();
  const navigation = coordinator.save();
  const explicit = coordinator.save();
  assert.equal(first, navigation);
  assert.equal(first, explicit);
  revision = 2;
  release();
  await Promise.all([first, navigation, explicit]);
  assert.equal(saved, 2);
  assert.equal(calls, 2);
  assert.equal(coordinator.pending, false);
});

test("a failed save rejects every waiter, keeps the draft dirty, and permits retry", async () => {
  let saved = false;
  let fail = true;
  const coordinator = new SaveCoordinator(
    () => !saved,
    async () => {
      if (fail) throw new Error("disk full");
      saved = true;
    },
  );
  const results = await Promise.allSettled([
    coordinator.save(),
    coordinator.save(),
  ]);
  assert.ok(results.every((result) => result.status === "rejected"));
  assert.equal(saved, false);
  assert.equal(coordinator.pending, false);
  fail = false;
  await coordinator.save();
  assert.equal(saved, true);
});

test("an edit held during an autosave waits, unless the document is about to change", async () => {
  let revision = 1;
  let saved = 0;
  let held = false;
  let release: () => void = () => {};
  const coordinator = new SaveCoordinator(
    () => revision !== saved,
    async () => {
      const captured = revision;
      await new Promise<void>((resolve) => (release = resolve));
      saved = captured;
    },
    () => held,
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  const autosave = coordinator.save(true);
  await settle();
  // The user clears a note while the autosave is still writing.
  revision = 2;
  held = true;
  release();
  await autosave;
  assert.equal(saved, 1);
  assert.equal(coordinator.pending, false);

  // Leaving the document stores everything, also when it joins an autosave.
  held = false;
  const second = coordinator.save(true);
  await settle();
  revision = 3;
  held = true;
  const navigation = coordinator.save();
  assert.equal(second, navigation);
  release();
  await settle();
  release();
  await navigation;
  assert.equal(saved, 3);

  // That choice does not carry over to the next autosave.
  revision = 4;
  await coordinator.save(true);
  assert.equal(saved, 3);
});

test("a save counts as an autosave only while no action of the user waits for it", async () => {
  let revision = 1;
  let saved = 0;
  const kinds: string[] = [];
  let release: () => void = () => {};
  const coordinator = new SaveCoordinator(
    () => revision !== saved,
    async (autosave) => {
      const captured = revision;
      kinds.push(autosave ? "autosave" : "requested");
      await new Promise<void>((resolve) => (release = resolve));
      saved = captured;
    },
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const finish = async (flight: Promise<void>) => {
    await settle();
    release();
    await flight;
  };
  await finish(coordinator.save(true, true));
  // The Save command keeps editing, like the timer does.
  revision = 2;
  await finish(coordinator.save(true));
  revision = 3;
  await finish(coordinator.save());
  assert.deepEqual(kinds, ["autosave", "requested", "requested"]);

  // The user types and presses Save while an autosave is being written.
  revision = 4;
  const timer = coordinator.save(true, true);
  await settle();
  revision = 5;
  const command = coordinator.save(true);
  release();
  await settle();
  release();
  await Promise.all([timer, command]);
  revision = 6;
  await finish(coordinator.save(true, true));
  assert.deepEqual(kinds.slice(3), ["autosave", "requested", "autosave"]);
});

test("replaced text is counted, although the document keeps its length", () => {
  const section = "The section that the user wrote. ".repeat(20);
  const before = `Intro. ${section}End.`;
  const pasted = "x".repeat(section.length);
  const removed = (old: string, text: string) =>
    removedCharacters({ text: old }, { text });
  assert.equal(removed(before, `Intro. ${pasted}End.`), 660);
  assert.equal(removed(before, "Intro. End."), 660);
  assert.equal(removed(before, before), 0);
  assert.equal(removed(before, `${before} More.`), 0);
  assert.equal(removed("aaa", "aa"), 1);
  assert.equal(removed("", before), 0);
  assert.equal(removed(before, ""), before.length);
  // Each part of a Word file counts, and a part can go away.
  const file = { body: "Body", note: before };
  assert.equal(removedCharacters(file, { body: "Bo", note: pasted }), 662 + 11);
  assert.equal(removedCharacters(file, { body: "Body" }), before.length);
  assert.equal(removedCharacters({ body: "Body" }, file), 0);
});
