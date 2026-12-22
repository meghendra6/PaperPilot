import * as assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { guardQuit, stopQuitGuard } from "../src/modules/ui/quitGuard";

function setup(t: TestContext) {
  const observers: Array<{ observe(subject: unknown): void }> = [];
  const errors: unknown[] = [];
  const runtime: Record<string, unknown> = {
    Components: { interfaces: { nsISupportsPRBool: {} } },
    Zotero: { logError: (error: unknown) => errors.push(error) },
    Services: {
      obs: {
        addObserver: (observer: (typeof observers)[number], topic: string) => {
          assert.equal(topic, "quit-application-requested");
          observers.push(observer);
        },
        removeObserver: (observer: (typeof observers)[number]) => {
          assert.ok(observers.includes(observer));
          observers.splice(observers.indexOf(observer), 1);
        },
      },
    },
  };
  const scope = globalThis as unknown as Record<string, unknown>;
  const previous = Object.keys(runtime).map((name) => [name, scope[name]]);
  Object.assign(scope, runtime);
  t.after(() => {
    stopQuitGuard();
    for (const [name, value] of previous) scope[name as string] = value;
  });
  const window = (names: string[], answer: () => boolean, running = false) => {
    const win = {
      closed: false,
      focused: 0,
      questions: [] as string[],
      focus() {
        this.focused += 1;
      },
      confirm(text: string) {
        this.questions.push(text);
        return answer();
      },
    };
    const release = guardQuit({
      win: win as unknown as Window,
      loss: () => ({ unsavedText: names, running }),
    });
    return { win, release };
  };
  /** Announces a quit. True when it is stopped. */
  const quit = (data = false) => {
    const subject = { data, QueryInterface: () => subject };
    for (const observer of [...observers]) observer.observe(subject);
    return subject.data;
  };
  return { observers, errors, window, quit };
}

test("one question covers every window with unsaved text", (t) => {
  const { observers, window, quit } = setup(t);
  let agree = false;
  const clean = window([], () => assert.fail("nothing is lost here"));
  const review = window(["the research question"], () => agree);
  const studio = window(["the open document in Studio for “A”"], () =>
    assert.fail("one question is enough"),
  );
  assert.equal(observers.length, 1);
  assert.equal(quit(), true);
  assert.equal(review.win.focused, 1);
  assert.match(
    review.win.questions[0],
    /Quitting Zotero discards text that you did not save: the research question and the open document in Studio for “A”\./,
  );
  agree = true;
  assert.equal(quit(), false);

  review.win.closed = studio.win.closed = true;
  assert.equal(quit(), false);
  assert.equal(review.win.questions.length, 2);
  for (const entry of [clean, review, studio]) entry.release();
  assert.equal(observers.length, 0);
});

test("a second quit during the question waits for the answer", (t) => {
  const { window, quit } = setup(t);
  const nested: boolean[] = [];
  const { win } = window(["the draft text"], () => {
    nested.push(quit());
    return true;
  });
  assert.equal(quit(), false);
  assert.deepEqual(nested, [true]);
  assert.equal(win.questions.length, 1);
});

test("a quit that is already stopped, or a broken question, changes nothing", (t) => {
  const { errors, window, quit } = setup(t);
  const { win } = window(["the draft text"], () => {
    throw new Error("No dialog.");
  });
  assert.equal(quit(true), true);
  assert.equal(win.questions.length, 0);
  assert.equal(quit(), false, "Zotero can always quit");
  assert.equal(errors.length, 1);
});

test("plugin shutdown removes the observer before its windows close", (t) => {
  const { observers, window } = setup(t);
  const { release } = window(["the draft text"], () => true);
  stopQuitGuard();
  assert.equal(observers.length, 0);
  release();
  assert.equal(observers.length, 0);
});

test("the question names a run in another window, and one answer serves a logout", (t) => {
  const { window, quit } = setup(t);
  const { win } = window(["the draft text"], () => true);
  window([], () => true, true);
  assert.equal(quit(), false);
  assert.match(win.questions[0], /analysis/);
  assert.equal(quit(), false);
  assert.equal(win.questions.length, 1);
});
