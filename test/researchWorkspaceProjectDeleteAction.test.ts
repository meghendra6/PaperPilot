import * as assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import * as facade from "../src/modules/researchWorkspace/facade";
import { deleteProjectFromSurface } from "../src/modules/researchWorkspace/projectDeleteAction";
import * as surface from "../src/modules/researchWorkspace/projectSurfaceShared";

const project = { projectID: "project-delete-test", name: "Review project" };

function setup(t: TestContext, confirmed = true, running = false) {
  const events: string[] = [];
  const root = {
    ownerDocument: {
      defaultView: {
        confirm(message: string) {
          assert.match(message, /Permanently delete “Review project”/);
          assert.match(
            message,
            /documents, imported PDF copies, saved versions/,
          );
          assert.match(message, /conversations, research artifacts/);
          assert.match(message, /project-owned temporary files/);
          assert.match(message, /project-managed exports and backups/);
          assert.match(
            message,
            /Original Zotero items and attachments, and files saved separately, will be preserved/,
          );
          events.push("confirm");
          return confirmed;
        },
      },
    },
  } as unknown as HTMLElement;
  t.mock.method(surface, "hasRunningOperation", () => running);
  t.mock.method(surface, "disposeOperations", () => {
    events.push("dispose");
  });
  t.mock.method(
    surface,
    "setMessage",
    (_root: HTMLElement, message: string, kind = "info") => {
      events.push(`${kind}: ${message}`);
    },
  );
  const renderHome = async () => {
    events.push("home");
  };
  return { root, events, renderHome };
}

test("project deletion cancellation leaves operations and project intact", async (t) => {
  const { root, events, renderHome } = setup(t, false);
  t.mock.method(facade, "deleteResearchWorkspaceProject", () =>
    assert.fail("cancelled deletion must not reach storage"),
  );
  await deleteProjectFromSurface(root, project, renderHome);
  assert.deepEqual(events, ["confirm"]);
});

test("a running analysis stops before the deletion, which waits for it", async (t) => {
  const { root, events, renderHome } = setup(t, true, true);
  t.mock.method(facade, "deleteResearchWorkspaceProject", async () => {
    events.push("delete");
  });
  await deleteProjectFromSurface(root, project, renderHome);
  assert.deepEqual(events.slice(0, 4), [
    "confirm",
    "info: Deleting “Review project”…",
    "dispose",
    "delete",
  ]);
});

test("a failed deletion draws the project again when its analysis was stopped", async (t) => {
  const { root, events, renderHome } = setup(t, true, true);
  t.mock.method(surface, "describePageLoss", () => "");
  t.mock.method(facade, "deleteResearchWorkspaceProject", async () => {
    throw new Error("A Studio process could not be stopped.");
  });
  await assert.rejects(
    deleteProjectFromSurface(root, project, renderHome, async () => {
      events.push("redraw");
    }),
    /could not be stopped/,
  );
  assert.deepEqual(events.slice(-2), ["dispose", "redraw"]);
});

test("project deletion waits for cleanup before navigation and success", async (t) => {
  const { root, events, renderHome } = setup(t);
  let finishCleanup = () => {};
  const cleanup = new Promise<void>((resolve) => {
    finishCleanup = resolve;
  });
  t.mock.method(
    facade,
    "deleteResearchWorkspaceProject",
    (projectID: string) => {
      assert.equal(projectID, project.projectID);
      events.push("delete");
      return cleanup;
    },
  );
  const deleting = deleteProjectFromSurface(root, project, renderHome);
  assert.deepEqual(events, [
    "confirm",
    "info: Deleting “Review project”…",
    "delete",
  ]);
  finishCleanup();
  await deleting;
  assert.deepEqual(events.slice(-3), [
    "dispose",
    "home",
    "success: Deleted “Review project”.",
  ]);
});

test("failed project cleanup propagates to the surface error handler without success", async (t) => {
  const { root, events, renderHome } = setup(t);
  const failure = new Error("A Studio process could not be stopped.");
  t.mock.method(facade, "deleteResearchWorkspaceProject", async () => {
    throw failure;
  });
  await assert.rejects(
    deleteProjectFromSurface(root, project, renderHome),
    failure,
  );
  assert.deepEqual(events, ["confirm", "info: Deleting “Review project”…"]);
});
