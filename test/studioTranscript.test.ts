import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { StudioConversation } from "../src/modules/studio/aiContracts";
import { renderTranscript } from "../src/modules/studio/aiTranscript";
import { createGlobalStateRestorer } from "./helpers/globalState";

// Exercise the actual review inputs and click handlers without a native window.
class Element extends EventTarget {
  children: Element[] = [];
  className = "";
  classList = { add() {} };
  dataset = {};
  textContent = "";
  value = "";
  disabled = false;
  append(...items: Element[]) {
    this.children.push(...items);
  }
  replaceChildren(...items: Element[]) {
    this.children = items;
  }
  setAttribute() {}
  all(): Element[] {
    return [this, ...this.children.flatMap((entry) => entry.all())];
  }
}

function conversation(id: string): StudioConversation {
  return {
    projectID: "project",
    schemaVersion: 1,
    turns: [
      {
        id,
        question: "Edit both",
        createdAt: "2026-10-24T12:00:00Z",
        provider: "codex",
        model: "test",
        status: "complete",
        reply: "",
        context: ["a", "b"].map((doc) => ({
          id: doc,
          name: doc + ".md",
          revision: 1,
        })),
        changes: ["a", "b"].map((doc) => ({
          id: "edit-" + doc,
          kind: "replace",
          documentID: doc,
          expectedRevision: 1,
          name: "b.md", // Misleading unused field in an older response.
          before: "before",
          after: "proposal " + doc,
          reason: "",
          decision: "pending",
        })),
      },
    ],
  };
}

function fixture() {
  Object.assign(globalThis, {
    document: { createElement: () => new Element() },
  });
  const host = new Element();
  const reviewDrafts = new Map<string, string>();
  const render = (data: StudioConversation) => {
    renderTranscript(host as unknown as HTMLElement, data, {
      documents: () => [],
      reviewDrafts,
      decide(change, action, text) {
        change.decision = action === "apply" ? "applied" : "rejected";
        if (action === "apply" && text !== undefined) change.after = text;
        render(data);
      },
    });
  };
  const byClass = (name: string) =>
    host.all().filter((item) => item.className === name);
  return { render, byClass, reviewDrafts };
}

test("review cards use captured paths for legacy edits and show both rename paths", (t) => {
  t.after(createGlobalStateRestorer(["document"]));
  const { render, byClass } = fixture();
  const data = conversation("turn");
  const [, second] = data.turns[0].changes;
  second.kind = "rename";
  second.name = "new.md";
  render(data);
  const targets = () =>
    byClass("change-target").map((item) => item.textContent);
  assert.deepEqual(targets(), ["a.md", "b.md → new.md"]);
  data.turns[0].context.shift();
  render(data);
  assert.equal(targets()[0], "Unavailable document");
  assert.equal(byClass("primary")[0].disabled, true);
});

test("pending edits survive another decision and stay scoped when resuming conversations", (t) => {
  t.after(createGlobalStateRestorer(["document"]));
  const { render, byClass, reviewDrafts } = fixture();
  const data = conversation("first");
  render(data);
  const second = byClass("diff-after")[1];
  second.value = "My reviewed text";
  second.dispatchEvent(new Event("input"));
  byClass("primary")[0].dispatchEvent(new Event("click"));
  assert.equal(byClass("diff-after")[1].value, "My reviewed text");
  assert.equal(data.turns[0].changes[1].after, "proposal b");
  render(conversation("other"));
  assert.equal(byClass("diff-after")[1].value, "proposal b");
  render(data);
  assert.equal(byClass("diff-after")[1].value, "My reviewed text");
  byClass("primary")[0].dispatchEvent(new Event("click"));
  assert.equal(data.turns[0].changes[1].after, "My reviewed text");
  assert.equal(reviewDrafts.size, 0);
});
