import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";

const load = createRequire(import.meta.url);
const { renderExplanation } = load("../src/modules/figureExplain/answerView");
const { parseFigureExplanationResponse } = load(
  "../src/modules/figureExplain/response",
);
const citations = load("../src/modules/message/chatCitations");
const quote = "The dot product is scaled by the square root of d.";
const explanation = parseFigureExplanationResponse(
  JSON.stringify({
    kind: "equation",
    title: "Scaled score",
    summary:
      "Scale $x$ by $$\\sqrt{d}$$ <img src='bad'>. [URL](https://example.org)",
    howToRead: ["Dot product \\(x = q \\cdot k\\)", "\\[x / \\sqrt{d}\\]"],
    keyPoints: [
      { text: "A hypothetical $d=4$.", basis: "inference" },
      { text: "Scale by $1/\\sqrt{d}$.", basis: "paper-text", quote },
      { text: "An unverified claim", basis: "paper-text" },
    ],
    drawing: "caption Input dimensions\ntensor B | T | D",
  }),
);

function render(question) {
  const { window } = new JSDOM(
    '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
    { contentType: "application/xhtml+xml" },
  );
  const citation = { status: "verified", pageIndex: 2, quote };
  const snapshot = { sourceID: "zotero:2:ITEM:PDF" };
  const evidence = { snapshot, byPoint: new Map([[1, citation]]) };
  const article = renderExplanation(
    window.document,
    { explanation, evidence },
    question,
  );
  return { article, citation, snapshot };
}

test("XHTML area answers and follow-ups render safe inline and display math, ordered steps and a live drawing", () => {
  for (const question of [undefined, "Draw the input."]) {
    const { article } = render(question);
    assert.equal(
      article.querySelector("h2").textContent,
      question || explanation.title,
    );
    assert.equal(article.querySelectorAll("math").length, 6);
    assert.equal(article.querySelectorAll("ol li").length, 2);
    assert.equal(article.querySelectorAll("figure svg").length, 1);
    assert.equal(article.querySelectorAll("img, a").length, 0);
    assert.equal(
      article.querySelectorAll(".figure-basis--inference").length,
      1,
    );
    assert.equal(article.querySelectorAll("button.figure-passage").length, 1);
    assert.equal(
      article.querySelector("button.figure-passage").textContent,
      "PDF p. 3",
    );
    assert.match(
      article.querySelector("button.figure-passage").title,
      /dot product/,
    );
    assert.match(
      article.querySelector("span.figure-passage").textContent,
      /unverified/,
    );
  }
});

test("stale passage navigation drops only the affected jump button", async (t) => {
  const { article, citation, snapshot } = render("Which passage?");
  const open = t.mock.method(citations, "openChatCitation", async () => {
    throw new Error("stale");
  });
  article.querySelector("button.figure-passage").click();
  await setImmediate();
  assert.deepEqual(open.mock.calls[0].arguments, [citation, snapshot]);
  assert.equal(article.querySelector("button.figure-passage"), null);
  assert.match(
    article.querySelector(".figure-passage[role=status]").textContent,
    /unavailable/,
  );
  assert.equal(article.querySelectorAll("math").length, 6);
});

test("figure explanation controls stay in English in Korean Zotero", (t) => {
  const previous = globalThis.Zotero;
  t.after(() => {
    if (previous === undefined) delete globalThis.Zotero;
    else globalThis.Zotero = previous;
  });
  globalThis.Zotero = { locale: "ko-KR" };
  const { article } = render();
  assert.match(article.textContent, /Symbols and steps/);
  assert.match(article.textContent, /Illustration/);
  assert.equal(
    article.querySelector(".figure-basis--inference").textContent,
    "Inference",
  );
  assert.equal(
    article.querySelector("button.figure-passage").textContent,
    "PDF p. 3",
  );
  assert.equal(
    article.querySelector("span.figure-passage").textContent,
    "Location unverified",
  );
});

test("expanding a later area answer closes the previous floating view and restores its controls", () => {
  const { window } = new JSDOM('<div class="figure-body"></div>');
  const doc = window.document;
  window.HTMLDialogElement.prototype.show = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const answers = doc.querySelector(".figure-body");
  for (const question of [undefined, "What happens next?"]) {
    answers.append(renderExplanation(doc, { explanation }, question));
  }
  const figures = answers.querySelectorAll("figure.pp-drawing");
  const expand = (index) =>
    figures[index]
      .querySelector(".pp-drawing-bar button:not([data-turn])")
      .click();
  expand(0);
  assert.equal(figures[0].querySelector("button[data-turn]").disabled, true);
  expand(1);
  assert.equal(figures[0].querySelector("button[data-turn]").disabled, false);
  assert.equal(answers.querySelectorAll("dialog[open]").length, 1);
  assert.ok(figures[1].querySelector("dialog[open]"));
  window.close();
});
