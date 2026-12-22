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

/** A table whose cells name their own row and column. */
function wideTable(columns: number, rows: number) {
  const row = (cell: (column: number) => string) =>
    Array.from({ length: columns }, (_, column) => cell(column + 1)).join(",");
  return [
    row((column) => `c${column}`),
    ...Array.from({ length: rows }, (_, index) =>
      row((column) => `r${index + 1}c${column}`),
    ),
    "",
  ].join("\n");
}
const headings = (grid: ReturnType<typeof openGrid>) =>
  grid
    .all("thead th")
    .slice(0, -1)
    .map((heading) => heading.querySelector("button")?.textContent);

test("a wide table shows 200 columns at a time", (t) => {
  const grid = openGrid(t, wideTable(1_450, 120));
  const createElement = grid.window.document.createElement;
  let fields = 0;
  t.mock.method(
    grid.window.document,
    "createElement",
    function (this: Document, tag: string) {
      if (tag === "textarea") fields++;
      return createElement.call(this, tag);
    },
  );
  assert.equal(
    grid.info(),
    "120 of 120 rows · page 1 · columns 1-200 of 1,450",
  );
  assert.equal(grid.button("Previous columns").disabled, true);
  grid.click("Next columns");
  assert.equal(fields, 20_000);
  assert.deepEqual(headings(grid).slice(0, 2), ["c201", "c202"]);
  assert.equal(headings(grid).length, 200);
  assert.equal(grid.shown()[0], "r1c201");
  // The rows keep their page when the columns change, and the other way round.
  grid.click("Next rows");
  assert.equal(
    grid.info(),
    "120 of 120 rows · page 2 · columns 201-400 of 1,450",
  );
  assert.equal(grid.shown()[0], "r101c201");
  for (let page = 0; page < 6; page++) grid.click("Next columns");
  assert.equal(
    grid.info(),
    "120 of 120 rows · page 2 · columns 1,401-1,450 of 1,450",
  );
  assert.equal(headings(grid).at(-1), "c1450");
  assert.equal(grid.button("Next columns").disabled, true);
  assert.equal(grid.changes(), 0);
});

test("column paging keeps the keyboard focus and the real column numbers", (t) => {
  const grid = openGrid(t, wideTable(450, 2));
  const press = (label: string) => {
    grid.button(label).focus();
    grid.click(label);
    return grid.window.document.activeElement?.textContent;
  };
  assert.equal(press("Next columns"), "Next columns");
  assert.equal(press("Next columns"), "Previous columns");
  assert.equal(press("Previous columns"), "Previous columns");
  const table = grid.host.querySelector("table");
  // 450 data columns and the column with the row actions.
  assert.equal(table?.getAttribute("aria-colcount"), "451");
  const positions = (row: Element) =>
    Array.from(row.children).map((cell) => cell.getAttribute("aria-colindex"));
  for (const row of grid.all("tr")) {
    assert.deepEqual(positions(row).slice(0, 2), ["201", "202"]);
    assert.deepEqual(positions(row).slice(-2), ["400", "451"]);
  }
  assert.equal(grid.cell("Row 2, c201").value, "r2c201");
  assert.equal(press("Previous columns"), "Next columns");
});

test("a table with 200 columns has no column pages", (t) => {
  const grid = openGrid(t, wideTable(200, 2));
  assert.equal(grid.info(), "2 of 2 rows · page 1");
  assert.equal(headings(grid).length, 200);
  assert.ok(grid.button("Next columns").hidden);
  assert.ok(grid.button("Previous columns").hidden);
  assert.equal(grid.all("[aria-colcount], [aria-colindex]").length, 0);
  grid.addColumn("one more");
  assert.equal(grid.info(), "2 of 2 rows · page 1 · columns 201-201 of 201");
  assert.deepEqual(headings(grid), ["one more"]);
  assert.ok(!grid.button("Previous columns").hidden);
  grid.click("Remove column one more");
  assert.equal(grid.info(), "2 of 2 rows · page 1");
  assert.equal(headings(grid).length, 200);
  assert.ok(grid.button("Previous columns").hidden);
  assert.equal(grid.all("[aria-colcount], [aria-colindex]").length, 0);
});

test("every action works on the right column of every column page", (t) => {
  const grid = openGrid(t, wideTable(450, 3));
  grid.click("Next columns");
  grid.edit("Row 2, c205", "0");
  grid.click("c205");
  assert.deepEqual(grid.shown(4), ["0", "r1c205", "r3c205"]);
  assert.equal(headings(grid)[4], "c205 ↑");
  // The filter reads the columns of the other pages too.
  grid.filter("R3C449");
  assert.deepEqual(grid.shown(4), ["r3c205"]);
  assert.match(grid.info() ?? "", /^1 of 3 rows .* columns 201-400 of 450$/);
  grid.filter("");
  grid.click("Remove column c204");
  assert.deepEqual(headings(grid).slice(2, 5), ["c203", "c205", "c206"]);
  grid.addColumn("new");
  assert.match(grid.info() ?? "", / columns 401-450 of 450$/);
  assert.equal(headings(grid).at(-1), "new");
  grid.edit("Row 3, new", "last");
  const [header, ...rows] = grid.surface
    .text()
    .split("\n")
    .map((line) => line.split(","));
  assert.equal(header.length, 450);
  assert.deepEqual(header.slice(202, 205), ["c203", "c205", "c206"]);
  assert.deepEqual(rows[1].slice(202, 205), ["r2c203", "0", "r2c206"]);
  assert.deepEqual(
    rows.slice(0, 3).map((row) => row.at(-1)),
    ['""', '""', "last"],
  );
});

test("the mark for an invalid JSONL cell stays on its cell", (t) => {
  const row = JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 410 }, (_, index) => [`k${index + 1}`, index]),
    ),
  );
  const grid = openGrid(t, `${row}\n${row}\n`, { name: "data.jsonl" });
  const marked = () =>
    grid
      .all<HTMLTextAreaElement>("tbody textarea")
      .filter((cell) => !cell.checkValidity())
      .map((cell) => `${cell.getAttribute("aria-label")}: ${cell.value}`);
  grid.click("Next columns");
  grid.edit("Row 2, k203", "{");
  assert.deepEqual(marked(), ["Row 2, k203: {"]);
  grid.click("Previous columns");
  assert.deepEqual(marked(), []);
  assert.equal(grid.cell("Row 2, k3").value, "2");
  // A removed column or row before the cell moves the mark with it.
  grid.click("Remove column k1");
  grid.click("Next columns");
  assert.deepEqual(marked(), ["Row 2, k203: {"]);
  grid.click("Remove row 1");
  assert.deepEqual(marked(), ["Row 1, k203: {"]);
  assert.throws(() => grid.surface.text(), /invalid JSON cells/);
  grid.edit("Row 1, k203", "7");
  assert.deepEqual(marked(), []);
  assert.equal(JSON.parse(grid.surface.text()).k203, 7);
});

test("a filter key lower-cases the search text once", (t) => {
  const grid = openGrid(t, wideTable(30, 50));
  const { toLocaleLowerCase } = String.prototype;
  let needles = 0;
  String.prototype.toLocaleLowerCase = function (this: string) {
    if (this.valueOf() === "R7C30") needles++;
    return toLocaleLowerCase.call(this);
  };
  t.after(() => {
    String.prototype.toLocaleLowerCase = toLocaleLowerCase;
  });
  grid.filter("R7C30");
  assert.deepEqual(grid.shown(), ["r7c1"]);
  assert.equal(needles, 1);
});
