import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  projectLinkTargets,
  rewriteProjectLinks,
} from "../src/modules/studio/projectLinks";
import { figureMarkup } from "../src/modules/studio/draftAssets";

test("changing path lengths preserves prose between interleaved links and definitions", () => {
  const draft = [
    "[ref]: a.png",
    "",
    "See [Figure](a.png) for details.",
    "[alt]: <a.png#panel>",
    "",
    "![Plot](a.png) and [untouched](b.png).",
  ].join("\n");
  const moved = "results/longer.png";
  const renamed = rewriteProjectLinks(
    draft,
    "paper.md",
    "paper.md",
    "a.png",
    moved,
    ["paper.md", "a.png", "b.png"],
  );
  assert.equal(renamed, draft.replace(/a\.png/g, moved));
  assert.equal(
    rewriteProjectLinks(renamed, "paper.md", "paper.md", moved, "a.png", [
      "paper.md",
      moved,
      "b.png",
    ]),
    draft,
  );
  assert.equal(
    rewriteProjectLinks(
      draft,
      "paper.md",
      "notes/paper.md",
      "paper.md",
      "notes/paper.md",
      ["paper.md", "a.png", "b.png"],
    ),
    draft.replace(/([ab]\.png)/g, "../$1"),
  );
});

test("an ambiguous nested destination cannot overwrite part of a reference definition", () => {
  assert.throws(
    () =>
      rewriteProjectLinks(
        "[ref]: [nested](a.png)",
        "paper.md",
        "paper.md",
        "a.png",
        "results/longer.png",
        ["paper.md", "a.png"],
      ),
    /Overlapping link/,
  );
});

test("moving a draft rebases its local links while renaming a figure updates only literal references", () => {
  const text =
    "[figure](../figures/a%20b.png#panel)\n[external](https://example.org/a.png)\n`[example](../figures/a%20b.png)`\n```md\n[example](../figures/a%20b.png)\n```\n";
  const updated = rewriteProjectLinks(
    text,
    "drafts/paper.md",
    "paper.md",
    "figures/a b.png",
    "results/한글.png",
    ["drafts/paper.md", "figures/a b.png"],
  );
  assert.match(updated, /\[figure\]\(results\/%ED%95%9C%EA%B8%80.png#panel\)/);
  assert.match(updated, /`\[example\]\(\.\.\/figures\/a%20b.png\)`/);
  assert.match(updated, /https:\/\/example.org\/a.png/);
  assert.deepEqual(projectLinkTargets("paper.md", updated), [
    "results/한글.png",
  ]);
});

test("generated Markdown, TeX and Typst figure references all survive image renames", () => {
  for (const name of ["draft.md", "draft.tex", "draft.typ"]) {
    const text = figureMarkup(name, "figures/plot.png");
    const updated = rewriteProjectLinks(
      text,
      name,
      name,
      "figures/plot.png",
      "results/new.png",
      [name, "figures/plot.png"],
    );
    assert.deepEqual(projectLinkTargets(name, updated), ["results/new.png"]);
    assert(!updated.includes("figures/plot.png"));
  }
  assert.throws(
    () =>
      rewriteProjectLinks(
        figureMarkup("paper.tex", "plot.png"),
        "paper.tex",
        "paper.tex",
        "plot.png",
        "bad%name.png",
        ["paper.tex", "plot.png"],
      ),
    /TeX/,
  );
});

test("reference definitions and traversal boundaries remain explicit", () => {
  const text =
    "[ref]: <../data/table.csv>\n[link](../../../outside)\n[file](file:///secret)\n[anchor](#intro)";
  assert.deepEqual(projectLinkTargets("draft/paper.md", text), [
    "data/table.csv",
  ]);
  assert.equal(
    rewriteProjectLinks(
      text,
      "draft/paper.md",
      "draft/paper.md",
      "data/table.csv",
      "new.csv",
      ["draft/paper.md", "data/table.csv"],
    ),
    text.replace("../data/table.csv", "../new.csv"),
  );
});

test("renaming or moving a draft leaves footnotes, transcripts and unknown paths as written", () => {
  const text = [
    "Transformers changed NLP.[^1] Korean readers differ.[^2] See [data][d].",
    "",
    "[^1]: Vaswani, A. et al. (2017) introduced the architecture.",
    "[^2]: 김철수(2024)의 연구를 참고하라.",
    '[^cost]: "Cheap" is relative; see Section 3.',
    "[^file]: table.csv",
    "",
    "[P1]: I think the interface was confusing.",
    "[P1]: table.csv was hard to read.",
    "[Interviewer]: Why?",
    "[P1]: 버튼이 너무 많았어요.",
    "",
    "[missing](not-imported.png) and [folder](figures/)",
    "[d]: table.csv 'Survey data'",
    "[e]: <table.csv> (Survey data)",
    '[f]: table.csv "table.csv"\r',
    "[g]:",
    "  table.csv",
  ].join("\n");
  const documents = ["paper.md", "table.csv", "figures/plot.png"];
  assert.equal(
    rewriteProjectLinks(
      text,
      "paper.md",
      "paper-v2.md",
      "paper.md",
      "paper-v2.md",
      documents,
    ),
    text,
  );
  assert.equal(
    rewriteProjectLinks(
      text,
      "paper.md",
      "drafts/paper.md",
      "paper.md",
      "drafts/paper.md",
      documents,
    ),
    text
      .replace("[d]: table.csv", "[d]: ../table.csv")
      .replace("<table.csv>", "<../table.csv>")
      .replace("[f]: table.csv", "[f]: ../table.csv")
      .replace("  table.csv", "  ../table.csv"),
  );
  // The project graph uses the same scan.
  assert.deepEqual(projectLinkTargets("paper.md", text), [
    "not-imported.png",
    "figures",
    "Why",
    "table.csv",
  ]);
});

test("renaming in place keeps the spelling of links that still work", () => {
  const text = "![Plot](<fig (1).png>) and ![Plot](./fig%20(1).png)";
  assert.equal(
    rewriteProjectLinks(
      text,
      "drafts/paper.md",
      "drafts/final.md",
      "drafts/paper.md",
      "drafts/final.md",
      ["drafts/paper.md", "drafts/fig (1).png"],
    ),
    text,
  );
});

test("moving a TeX draft rebases inputs written without an extension", () => {
  const text =
    "\\input{sections/intro}\n\\input{sections/none}\n\\includegraphics{fig.v2}";
  assert.equal(
    rewriteProjectLinks(
      text,
      "main.tex",
      "drafts/main.tex",
      "main.tex",
      "drafts/main.tex",
      ["main.tex", "sections/intro.tex", "fig.v2.png"],
    ),
    text
      .replace("sections/intro", "../sections/intro")
      .replace("fig.v2", "../fig.v2"),
  );
});

test("a macOS file name matches a link typed with composed letters", () => {
  assert.equal(
    rewriteProjectLinks(
      "![그림](그림.png)",
      "paper.md",
      "drafts/paper.md",
      "paper.md",
      "drafts/paper.md",
      ["paper.md", "그림.png".normalize("NFD")],
    ),
    `![그림](../${encodeURIComponent("그림")}.png)`,
  );
});

test("a definition with escaped quotes or attributes still follows a rename", () => {
  const draft = [
    '[a]: figs/plot.png "The \\"best\\" run"',
    "[b]: figs/plot.png {width=50%}",
    "[c]: figs/plot.png 'One' {#fig .wide}",
    "[d]: figs/plot.png was hard to read {sic}",
  ].join("\n");
  assert.equal(
    rewriteProjectLinks(
      draft,
      "paper.md",
      "paper.md",
      "figs/plot.png",
      "figs/final.png",
      ["paper.md", "figs/plot.png"],
    ),
    draft.replace(/^(\[[abc]\]: figs\/)plot/gm, "$1final"),
  );
});
