import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  parseDataTable,
  serializeDataTable,
  setDataCell,
  addDataColumn,
  addDataRow,
  removeDataRow,
  removeDataColumn,
  sortDataRows,
} from "../src/modules/studio/dataTable";

test("single-column empty CSV and TSV rows survive saving and reopening", () => {
  for (const name of ["data.csv", "data.tsv"]) {
    for (const suffix of ["", "\n", "\r\n"]) {
      const newline = suffix === "\r\n" ? suffix : "\n";
      const table = parseDataTable(name, `name${newline}""${suffix}`);
      assert.equal(table.rows.length, 1);
      assert.deepEqual(parseDataTable(name, serializeDataTable(table)).rows, [
        [""],
      ]);
    }
  }
});

test("quoted cell line breaks do not determine CSV or TSV row separators", () => {
  for (const [name, delimiter] of [
    ["data.csv", ","],
    ["data.tsv", "\t"],
  ]) {
    for (const newline of ["\n", "\r\n"]) {
      const cell = newline === "\n" ? "a\r\nb" : "a\nb";
      const source = `id${delimiter}note${newline}001${delimiter}"${cell}"${newline}`;
      const table = parseDataTable(name, source);
      assert.equal(table.newline, newline);
      assert.equal(table.trailingNewline, true);
      assert.deepEqual(table.rows, [["001", cell]]);
      setDataCell(table, 0, 0, "002");
      assert.equal(
        serializeDataTable(table),
        `id${delimiter}note${newline}002${delimiter}"${cell}"${newline}`,
      );
      assert.deepEqual(parseDataTable(name, serializeDataTable(table)).rows, [
        ["002", cell],
      ]);
    }
  }
});

test("empty tables require a CSV column but preserve empty JSONL objects", () => {
  const csv = parseDataTable("data.csv", "");
  assert.throws(() => addDataRow(csv), /Add a column/);
  addDataColumn(csv, "name");
  addDataRow(csv);
  assert.deepEqual(parseDataTable("data.csv", serializeDataTable(csv)).rows, [
    [""],
  ]);
  const jsonl = parseDataTable("data.jsonl", "{}\n");
  addDataRow(jsonl);
  assert.equal(serializeDataTable(jsonl), "{}\n{}\n");
});

test("removing the final CSV column cannot silently discard rows", () => {
  const table = parseDataTable("data.csv", "name\n001\n");
  assert.throws(() => removeDataColumn(table, 0), /last column/);
  assert.deepEqual(table.headers, ["name"]);
  assert.deepEqual(table.rows, [["001"]]);
});

test("CSV preserves multiline quoted cells, Unicode, leading zeros, BOM and CRLF", () => {
  const source = '\uFEFFid,note\r\n001,"첫째, 둘째\r\n""quoted"""\r\n';
  const table = parseDataTable("data.csv", source);
  assert.deepEqual(table.rows, [["001", '첫째, 둘째\r\n"quoted"']]);
  setDataCell(table, 0, 1, 'changed, "value"');
  const output = serializeDataTable(table);
  assert.ok(output.startsWith("\uFEFF"));
  assert.ok(output.endsWith("\r\n"));
  assert.deepEqual(parseDataTable("data.csv", output).rows, [
    ["001", 'changed, "value"'],
  ]);
});

test("row and column changes preserve positional CSV values and JSONL object types", () => {
  const table = parseDataTable(
    "data.jsonl",
    '{"id":"001","nested":{"a":true}}\n{"id":"002"}\n',
  );
  addDataColumn(table, "__proto__");
  setDataCell(table, 1, 2, '{"safe":true}');
  removeDataRow(table, 0);
  removeDataColumn(table, 1);
  assert.equal(
    serializeDataTable(table),
    '{"id":"002","__proto__":{"safe":true}}\n',
  );
  assert.throws(() => addDataColumn(table, "id"), /unique/);
  assert.throws(() => removeDataRow(table, -1), /outside/);
  const csv = parseDataTable("data.csv", "x,x\n001,002\n");
  removeDataColumn(csv, 0);
  assert.equal(serializeDataTable(csv), "x\n002\n");
});

test("TSV formulas remain inert strings and ragged or malformed input is rejected for source view", () => {
  const table = parseDataTable("data.tsv", "name\tvalue\na\t=1+1\n");
  assert.equal(table.rows[0][1], "=1+1");
  assert.deepEqual(
    parseDataTable("data.tsv", serializeDataTable(table)).rows,
    table.rows,
  );
  assert.throws(() => parseDataTable("x.csv", 'a,b\n"unclosed'));
  assert.throws(() => parseDataTable("x.csv", "a,b\n1,2,3"), /column counts/);
});

test("JSONL editing preserves scalar types, nested values, missing keys and own __proto__ properties", () => {
  const table = parseDataTable(
    "data.jsonl",
    '{"id":1,"nested":{"x":true},"__proto__":7}\n{"id":2}\n',
  );
  setDataCell(table, 1, 0, "42");
  assert.deepEqual(
    serializeDataTable(table)
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
    [JSON.parse('{"id":1,"nested":{"x":true},"__proto__":7}'), { id: 42 }],
  );
  assert.throws(() => setDataCell(table, 0, 0, "not JSON"));
  assert.equal(table.jsonRows![0].id, 1);
  assert.throws(
    () => setDataCell(table, 0, 0, "9007199254740993"),
    /precision/,
  );
  assert.equal(table.jsonRows![0].id, 1);
  assert.throws(() => setDataCell(table, 0, 0.5, "42"), /outside/);
  assert.throws(
    () => parseDataTable("x.jsonl", '{"id":9007199254740993}'),
    /precision/,
  );
});

test("reading a quoted CSV scans the text a bounded number of times", (t) => {
  // PapaParse 5.7.0 searched the rest of the file again after every quoted
  // cell when a separator did not occur. That froze Studio for many seconds.
  const rows = 2_000;
  for (const [name, source] of [
    ["one column", `"answer"\n${'"some text"\n'.repeat(rows)}`],
    ["one row", `${'"some text",'.repeat(rows)}"end"`],
    ["line breaks", `"answer"\n${'"two\nlines"\n'.repeat(rows)}`],
  ]) {
    const indexOf = String.prototype.indexOf;
    let scanned = 0;
    const count = t.mock.method(
      String.prototype,
      "indexOf",
      function (this: string, search: string, from = 0) {
        const found = indexOf.call(this, search, from);
        if (this.length === source.length)
          scanned += (found < 0 ? this.length : found) - from;
        return found;
      },
    );
    const table = parseDataTable("data.csv", source);
    count.mock.restore();
    assert.equal(table.headers.length * (table.rows.length + 1), rows + 1);
    assert.ok(
      scanned > 0 && scanned < source.length * 20,
      `${name}: ${scanned} characters scanned in a file of ${source.length}`,
    );
  }
});

test("malformed quotes before a long run of spaces are rejected in linear time", () => {
  // 1 MB takes over 20 s with PapaParse 5.7.0 and 5.7.1 and about 30 ms with
  // 5.7.2. The limit leaves room for a slow computer.
  const source = `${'"a"b'.repeat(125_000)}${" ".repeat(500_000)},c\n`;
  const start = performance.now();
  assert.throws(() => parseDataTable("data.csv", source));
  assert.ok(performance.now() - start < 8_000);
});

function sortedCells(cells: string[], ascending = true) {
  const table = parseDataTable(
    "data.csv",
    `value,row\n${cells.map((cell, row) => `"${cell}",${row}\n`).join("")}`,
  );
  const rows = table.rows.map((_, index) => index);
  return sortDataRows(table, rows, 0, ascending).map(
    (row) => table.rows[row][0],
  );
}

test("numbers sort by value, and other text stays before or after all of them", () => {
  const cells = ["0.9", "n/a", "-2", "", "0.85", "1e-3", " 12 ", "-10", "-"];
  assert.deepEqual(sortedCells(cells), [
    ...["", "-", "-10", "-2", "1e-3", "0.85", "0.9", " 12 ", "n/a"],
  ]);
  assert.deepEqual(sortedCells(cells, false), [
    ...["n/a", " 12 ", "0.9", "0.85", "1e-3", "-2", "-10", "-", ""],
  ]);
  // Integers beyond the precision of a number keep their full order.
  assert.deepEqual(sortedCells(["9007199254740993", "9007199254740992"]), [
    "9007199254740992",
    "9007199254740993",
  ]);
  // JSONL strings keep their quotes. They stay before the numbers.
  const jsonl = parseDataTable("d.jsonl", '{"v":10}\n{"v":"b"}\n{"v":9.5}\n');
  assert.deepEqual(sortDataRows(jsonl, [0, 1, 2], 0, true), [1, 2, 0]);
  // Not plain numbers: these keep the language order that they had before.
  const text = ["v10", "v9", "1,200", "2026-10-02", "2026-9-30", "0x10", "é"];
  assert.deepEqual(
    sortedCells(text),
    [...text].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
  );
});

test("equal cells keep the file order in both directions", () => {
  const table = parseDataTable("data.csv", "v\n2\n1\n2\n1\nx\nx\n");
  const rows = () => [5, 3, 1, 0, 2, 4];
  assert.deepEqual(sortDataRows(table, rows(), 0, true), [1, 3, 0, 2, 4, 5]);
  assert.deepEqual(sortDataRows(table, rows(), 0, false), [4, 5, 0, 2, 1, 3]);
});

test("the sort order of mixed cells is consistent", () => {
  const cells = ["", " ", "-", "-1", "-1.0", "0", "-0", "00", "1", "1.0", "1.5"]
    .concat(["1.10", "1.2.3", "10", "1e3", "1e999", "1000", "Infinity", "NaN"])
    .concat([
      "a",
      "A",
      "á",
      "a10",
      "a9",
      "10 kg",
      "9 kg",
      "=1",
      "\uFEFF",
      "가",
    ]);
  const table = parseDataTable(
    "data.csv",
    `v,row\n${cells.map((cell, row) => `"${cell}",${row}\n`).join("")}`,
  );
  const before = (a: number, b: number) =>
    sortDataRows(table, [a, b], 0, true)[0] === a;
  const all = cells.map((_, index) => index);
  for (const a of all)
    for (const b of all) {
      if (a === b) continue;
      assert.equal(before(a, b), !before(b, a), `${cells[a]} | ${cells[b]}`);
      for (const c of all)
        if (c !== a && c !== b && before(a, b) && before(b, c))
          assert.ok(before(a, c), `${cells[a]} | ${cells[b]} | ${cells[c]}`);
    }
  // The result does not depend on the order in which the rows arrive.
  const expected = sortDataRows(table, [...all], 0, true);
  assert.deepEqual(sortDataRows(table, [...all].reverse(), 0, true), expected);
});

test("a malformed file names the first problem and only counts the others", () => {
  const message = (name: string, source: string) => {
    try {
      parseDataTable(name, source);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("The file was accepted.");
  };
  const text = (line: string, others: string) =>
    `Line ${line}: Trailing quote on quoted field is malformed.${others} Use source view to correct the file.`;
  const bad = '"5" pipe",1\n';
  assert.equal(message("a.csv", `x,y\n1,2\n${bad}`), text("3", ""));
  assert.equal(
    message("a.csv", `x,y\n${bad}3,4\n${bad}`),
    text("2", " 1 more problem was found."),
  );
  assert.equal(
    message("a.csv", `x,y\n${bad.repeat(100_000)}`),
    text("2", " 99,999 more problems were found."),
  );
  // The number is the line in source view, also after line breaks in cells.
  for (const newline of ["\n", "\r\n", "\r"])
    for (const [name, delimiter] of [
      ["a.csv", ","],
      ["a.tsv", "\t"],
    ]) {
      const lines = [
        `x${delimiter}y`,
        `"two`,
        `lines"${delimiter}1`,
        "",
        `1${delimiter}"5" pipe"`,
      ];
      assert.equal(
        message(name, `\uFEFF${lines.join(newline)}${newline}`),
        text("5", ""),
      );
    }
  assert.equal(
    message("a.csv", 'x\n1\n"open\n2\n'),
    "Line 3: Quoted field unterminated. Use source view to correct the file.",
  );
  assert.match(
    message("a.csv", `x\n${"1\n".repeat(1_500)}"open`),
    /^Line 1,502: /,
  );
});

test("JSONL rows that share no keys do not build a huge grid", () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, row) => `{"key_${row}":1}`).join("\n");
  assert.equal(parseDataTable("a.jsonl", lines(1000)).headers.length, 1000);
  assert.throws(
    () => parseDataTable("a.jsonl", lines(16_000)),
    /16,000 rows with 16,000 different keys .* Use source view/,
  );
});
