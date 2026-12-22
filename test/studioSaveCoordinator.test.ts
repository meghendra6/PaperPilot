import { strict as assert } from "node:assert";
import { test } from "node:test";
import { SaveCoordinator } from "../src/modules/studio/saveCoordinator";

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
