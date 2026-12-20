import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
const { addMessage, setMessageContent } = load(
  "../src/modules/components/ChatMessage",
);
const {
  renderChatTranscriptWindow,
  showChatLatest,
  notifyChatTranscriptUpdate,
} = load("../src/modules/ui/chatTranscriptWindow");
const question = "What did the authors measure?";
const answer = "They measured recall.\n\nThey also reported precision.";

function chat(t, count) {
  const { window } = new JSDOM('<main><div id="chat-messages"></div></main>', {
    pretendToBeVisual: true,
  });
  const container = window.document.getElementById("chat-messages");
  const prompt = () => window.document.querySelector("[data-pp-new-response]");
  // jsdom has no layout. Give each rendered row and paragraph height and
  // clamp scrolling to the available space as a browser would.
  let height = 240;
  let top = 0;
  let extraHeight = 0;
  async function settle(addedHeight = 0) {
    extraHeight += addedHeight;
    await new Promise(window.requestAnimationFrame);
    await new Promise(window.requestAnimationFrame);
  }
  const bottom = () => container.scrollHeight - container.clientHeight;
  Object.defineProperties(container, {
    clientHeight: { get: () => height },
    scrollHeight: {
      get: () =>
        Math.max(
          height,
          container.childElementCount * 96 +
            container.querySelectorAll("p").length * 48 +
            extraHeight,
        ),
    },
    scrollTop: {
      get: () => Math.min(top, bottom()),
      set: (value) => {
        top = Math.max(0, Math.min(value, bottom()));
      },
    },
  });

  const items = Array.from({ length: count }, (_, i) => ({
    text: `Stored message ${i}`,
    sender: i % 2 ? "ai" : "user",
  }));
  const render = () =>
    renderChatTranscriptWindow({
      container,
      windowSize: 6,
      getItems: () => items,
      getKey: (item) => item.text,
      renderItem: ({ text, sender }) =>
        addMessage(container, text, sender).parentElement,
    });
  let transcript = render();
  function rebuild() {
    transcript = render();
  }
  t.after(() => {
    transcript.dispose();
    window.close();
  });

  async function submit() {
    height -= 80; // Opening run progress leaves less space for the log.
    showChatLatest(container);
    await settle(); // The PDF context is captured before saving the question.
    items.push({ text: question, sender: "user" });
    addMessage(container, question, "user");
    // The assistant bubble stays live until the answer is persisted.
    return addMessage(container, "Starting…", "ai");
  }
  function assertLatest(bubble) {
    assert.ok(bottom() > 0);
    assert.equal(container.scrollTop, bottom());
    assert.equal(prompt(), null);
    assert.equal(container.textContent.split(question).length - 1, 1);
    assert.equal(container.lastElementChild.firstElementChild, bubble);
  }
  return {
    window,
    container,
    transcript,
    rebuild,
    submit,
    assertLatest,
    prompt,
    settle,
  };
}

test("sending from an older transcript window follows the answer through reflow", async (t) => {
  const {
    window,
    container,
    transcript,
    rebuild,
    submit,
    assertLatest,
    settle,
  } = chat(t, 20);
  assert.ok(transcript.showMessage("Stored message 0"));
  // Run progress can rebuild the transcript with an earlier selection.
  window
    .getSelection()
    .selectAllChildren(container.querySelector(".pp-message-wrapper"));
  rebuild();
  assert.match(window.getSelection().toString(), /Stored message 0/);
  assert.doesNotMatch(container.textContent, /Stored message 19/);
  const bubble = await submit();
  assert.match(container.textContent, /Stored message 19/);
  assertLatest(bubble);
  await settle();
  setMessageContent(bubble, answer, "ai");
  assertLatest(bubble);
  // A rich answer can grow after the initial Markdown render.
  await settle(320);
  assertLatest(bubble);
});

test("Page Up interrupts pending answer layout scrolls", async (t) => {
  const { window, container, submit, settle } = chat(t, 10);
  const bubble = await submit();
  setMessageContent(bubble, answer, "ai");
  container.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "PageUp" }),
  );
  container.scrollTop = 100;
  await settle();
  assert.equal(container.scrollTop, 100);
});

test("an empty transcript clears the old prompt and shows the top of the welcome card", async (t) => {
  const { container, prompt, rebuild, settle } = chat(t, 0);
  notifyChatTranscriptUpdate(container, false);
  assert.ok(prompt());
  rebuild();
  container.append(container.ownerDocument.createElement("div"));
  await settle(300);
  assert.equal(prompt(), null);
  assert.equal(container.scrollTop, 0);
});

test("scrolling up while waiting pauses following until Jump to latest", async (t) => {
  const { window, container, submit, assertLatest, prompt } = chat(t, 20);
  const bubble = await submit();
  assertLatest(bubble);
  container.dispatchEvent(new window.WheelEvent("wheel", { deltaY: -200 }));
  container.scrollTop = 100;
  container.dispatchEvent(new window.Event("scroll"));
  await new Promise(window.requestAnimationFrame);
  setMessageContent(bubble, answer, "ai");
  assert.equal(container.scrollTop, 100);
  assert.match(prompt().textContent, /Jump to latest/);
  prompt().click();
  assertLatest(bubble);
});

test("the first question follows its answer in an initially empty transcript", async (t) => {
  const { submit, assertLatest, settle } = chat(t, 0);
  const bubble = await submit();
  assertLatest(bubble);
  await settle(80);
  assertLatest(bubble);
  setMessageContent(bubble, answer, "ai");
  assertLatest(bubble);
});
