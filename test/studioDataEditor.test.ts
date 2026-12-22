import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { dataEditor } from "../src/modules/studio/dataEditor";
import { createGlobalStateRestorer } from "./helpers/globalState";

/** The real grid in a jsdom page, driven through its buttons and fields. */
function openGrid(
  t: TestContext,
  source: string,
  { name = "data.csv", readOnly = false } = {},
) {
  const { JSDOM } = createRequire(__filename)("jsdom");
  const { window } = new JSDOM("<main></main>");
  const restore = createGlobalStateRestorer(["document"]);
  Object.assign(globalThis, { document: window.document });
  t.after(() => {
    restore();
    window.close();
  });
  const host: HTMLElement = window.document.querySelector("main");
  let changes = 0;
  const surface = dataEditor(host, name, source, readOnly, () => changes++);
  const all = <T extends HTMLElement>(selector: string) =>
    Array.from(host.querySelectorAll(selector)) as unknown as T[];
  const type = (
    field: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) => {
    field.value = value;
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const button = (label: string) => {
    const found = all<HTMLButtonElement>("button").find(
      (entry) => entry.textContent === label,
    );
    assert.ok(found, `no button "${label}"`);
    return found;
  };
  const cell = (label: string) => {
    const found = all<HTMLTextAreaElement>("tbody textarea").find(
      (entry) => entry.getAttribute("aria-label") === label,
    );
    assert.ok(found, `no cell "${label}"`);
    return found;
  };
  return {
    host,
    window,
    surface,
    all,
    button,
    cell,
    click: (label: string) => button(label).click(),
    filter: (value: string) =>
      type(all<HTMLInputElement>('input[placeholder="Filter rows"]')[0], value),
    edit: (label: string, value: string) => type(cell(label), value),
    addColumn: (value: string) => {
      all<HTMLInputElement>('input[placeholder="Column name"]')[0].value =
        value;
      button("Add column").click();
    },
    /** The values that the grid shows for one column of its page. */
    shown: (column = 0) =>
      all("tbody tr").map(
        (row) => row.querySelectorAll("textarea")[column]?.value,
      ),
    info: () => host.querySelector("output")?.textContent,
    changes: () => changes,
  };
}

/** Counts sorts of all rows and comparisons that build their own collator. */
function countSorts(t: TestContext, rows: number) {
  const { sort } = Array.prototype;
  const { localeCompare } = String.prototype;
  const counts = { sorts: 0, localeCompares: 0 };
  Array.prototype.sort = function (compare) {
    if (this.length >= rows) counts.sorts++;
    return sort.call(this, compare);
  };
  String.prototype.localeCompare = function (this: string, ...rest: [string]) {
    counts.localeCompares++;
    return localeCompare.apply(this, rest);
  };
  t.after(() => {
    Array.prototype.sort = sort;
    String.prototype.localeCompare = localeCompare;
  });
  return counts;
}

test("a sorted table is sorted once for paging, filtering and removing rows", (t) => {
  const label = (index: number) => `w${(index * 7) % 250}`;
  const grid = openGrid(
    t,
    `id,word\n${Array.from({ length: 250 }, (_, index) => `${index},${label(index)}\n`).join("")}`,
  );
  const counts = countSorts(t, 240);
  const words = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, index) => `w${from + index}`);

  grid.click("word");
  assert.deepEqual(grid.shown(1), words(0, 100));
  grid.click("Next rows");
  assert.deepEqual(grid.shown(1), words(100, 200));
  grid.click("Next rows");
  assert.deepEqual(grid.shown(1), words(200, 250));
  grid.click("Previous rows");
  assert.deepEqual(grid.shown(1), words(100, 200));
  // w100 is row 50 of the file: 50 * 7 = 350 and 350 % 250 = 100.
  grid.click("Remove row 51");
  assert.deepEqual(grid.shown(1), words(101, 201));
  grid.filter("w24");
  assert.deepEqual(grid.shown(1), ["w24", ...words(240, 250)]);
  grid.filter("w249");
  assert.deepEqual(grid.shown(1), ["w249"]);
  grid.filter("");
  assert.deepEqual(grid.shown(1), words(0, 100));
  assert.deepEqual(counts, { sorts: 1, localeCompares: 0 });

  grid.click("word ↑");
  assert.deepEqual(grid.shown(1), words(150, 250).reverse());
  assert.equal(counts.sorts, 2);
  assert.ok(!grid.surface.text().includes(",w100\n"));
  assert.ok(grid.surface.text().startsWith("id,word\n0,w0\n1,w7\n"));
});

test("an edit in the sorted column keeps its row in place until the next render", (t) => {
  const grid = openGrid(
    t,
    `word,note\n${Array.from({ length: 120 }, (_, index) => `w${index},n\n`).join("")}`,
  );
  const counts = countSorts(t, 120);
  grid.click("word");
  grid.edit("Row 3, word", "zz");
  grid.edit("Row 1, note", "changed");
  assert.deepEqual(grid.shown().slice(0, 4), ["w0", "w1", "zz", "w3"]);
  assert.equal(counts.sorts, 1);
  grid.click("Next rows");
  assert.equal(grid.shown().at(-1), "zz");
  assert.equal(counts.sorts, 2);
  // An edit in another column cannot change the order.
  grid.edit("Row 3, note", "last");
  grid.click("Previous rows");
  assert.deepEqual(grid.shown().slice(0, 4), ["w0", "w1", "w3", "w4"]);
  assert.equal(counts.sorts, 2);
});

test("a filtered and sorted view follows edits and removed rows", (t) => {
  const grid = openGrid(t, "word,kind\nb,x\nd,y\na,x\nc,x\ne,y\n");
  grid.filter("X");
  grid.click("word");
  assert.deepEqual(grid.shown(), ["a", "b", "c"]);
  assert.equal(grid.info(), "3 of 5 rows · page 1");
  // The edited row no longer matches. It stays until the next render.
  grid.edit("Row 1, kind", "z");
  assert.deepEqual(grid.shown(), ["a", "b", "c"]);
  grid.edit("Row 3, word", "f");
  grid.click("Remove row 1");
  assert.deepEqual(grid.shown(), ["c", "f"]);
  grid.click("Remove row 2");
  assert.deepEqual(grid.shown(), ["c"]);
  grid.filter("");
  assert.deepEqual(grid.shown(), ["c", "d", "e"]);
  assert.equal(grid.surface.text(), "word,kind\nd,y\nc,x\ne,y\n");
  // Adding a row and removing a column go back to the file order.
  grid.click("word ↑");
  assert.deepEqual(grid.shown(), ["e", "d", "c"]);
  grid.click("Remove column kind");
  assert.deepEqual(grid.shown(), ["d", "c", "e"]);
  grid.click("word");
  grid.click("Add row");
  assert.deepEqual(grid.shown(), ["d", "c", "e", ""]);
});
