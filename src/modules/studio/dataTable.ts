import * as Papa from "papaparse";

export interface DataTable {
  headers: string[];
  rows: string[][];
  jsonRows?: Record<string, unknown>[];
  delimiter: "," | "\t";
  newline: string;
  bom: boolean;
  trailingNewline: boolean;
}

function parseGridJSON(text: string): unknown {
  return JSON.parse(text, (_key, value) => {
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)))
    )
      throw new Error(
        "This JSON contains numbers outside the grid’s safe precision. Use source view to preserve them.",
      );
    return value;
  });
}

const MAX_JSONL_CELLS = 20_000_000;

/** Names the first problem by its line in source view, and only counts the others. */
function malformedTable(text: string, errors: Papa.ParseError[]) {
  const line = text.slice(0, errors[0].index).split(/\r\n?|\n/).length;
  const others = errors.length - 1;
  return [
    `Line ${line.toLocaleString("en-US")}: ${errors[0].message}.`,
    others === 1 && "1 more problem was found.",
    others > 1 && `${others.toLocaleString("en-US")} more problems were found.`,
    "Use source view to correct the file.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Keep cell strings (including leading zeros and formulas) as data. */
export function parseDataTable(name: string, source: string): DataTable {
  const bom = source.startsWith("\uFEFF");
  const text = bom ? source.slice(1) : source;
  if (/\.jsonl$/i.test(name)) {
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const trailingNewline = text.endsWith(newline);
    const jsonRows = text
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line, index) => {
        const value = parseGridJSON(line);
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw new Error(
            `JSONL row ${index + 1} is not an object. Use source view to edit it.`,
          );
        return value as Record<string, unknown>;
      });
    const headers = [...new Set(jsonRows.flatMap((row) => Object.keys(row)))];
    // Rows that share no keys make a grid far larger than the file.
    if (jsonRows.length * headers.length > MAX_JSONL_CELLS)
      throw new Error(
        `${jsonRows.length.toLocaleString("en-US")} rows with ${headers.length.toLocaleString("en-US")} different keys are too many cells for a table. Use source view to edit the file.`,
      );
    return {
      headers,
      rows: jsonRows.map((row) =>
        headers.map((key) =>
          Object.prototype.hasOwnProperty.call(row, key)
            ? JSON.stringify(row[key])
            : "",
        ),
      ),
      jsonRows,
      delimiter: ",",
      newline,
      bom,
      trailingNewline,
    };
  }
  const delimiter = /\.tsv$/i.test(name) ? "\t" : ",";
  const parsed = Papa.parse<string[]>(text, {
    delimiter,
    dynamicTyping: false,
  });
  if (parsed.errors.length)
    throw new Error(malformedTable(text, parsed.errors));
  // The CSV parser detects separators outside quoted cells. A cell's CRLF
  // must not turn an LF-delimited table's final terminator into an extra row.
  const newline = parsed.meta.linebreak;
  const trailingNewline = text.endsWith(newline);
  const rows = parsed.data;
  if (trailingNewline && rows.at(-1)?.length === 1 && rows.at(-1)?.[0] === "")
    rows.pop();
  const headers = rows.shift() ?? [];
  if (rows.some((row) => row.length !== headers.length))
    throw new Error(
      "Rows have different column counts. Use source view to preserve them.",
    );
  return { headers, rows, delimiter, newline, bom, trailingNewline };
}

export function setDataCell(
  table: DataTable,
  row: number,
  column: number,
  value: string,
) {
  if (
    !Number.isSafeInteger(row) ||
    row < 0 ||
    row >= table.rows.length ||
    !Number.isSafeInteger(column) ||
    column < 0 ||
    column >= table.headers.length
  )
    throw new Error("Data cell is outside this table.");
  if (table.jsonRows) {
    const key = table.headers[column];
    if (value === "") delete table.jsonRows[row][key];
    else
      Object.defineProperty(table.jsonRows[row], key, {
        value: parseGridJSON(value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  table.rows[row][column] = value;
}

export function addDataColumn(table: DataTable, name: string) {
  if (
    !name.trim() ||
    name.length > 200 ||
    table.headers.includes(name) ||
    table.headers.length >= 2000
  )
    throw new Error(
      "Use a unique column name (1–200 characters; at most 2,000 columns).",
    );
  table.headers.push(name);
  for (const row of table.rows) row.push("");
}

export function addDataRow(table: DataTable) {
  if (!table.headers.length && !table.jsonRows)
    throw new Error("Add a column before adding CSV or TSV rows.");
  table.rows.push(table.headers.map(() => ""));
  table.jsonRows?.push({});
}

export function removeDataRow(table: DataTable, index: number) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= table.rows.length)
    throw new Error("Data row is outside this table.");
  table.rows.splice(index, 1);
  table.jsonRows?.splice(index, 1);
}

export function removeDataColumn(table: DataTable, index: number) {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= table.headers.length
  )
    throw new Error("Data column is outside this table.");
  if (!table.jsonRows && table.headers.length === 1 && table.rows.length)
    throw new Error("Remove all rows before removing the last column.");
  const [name] = table.headers.splice(index, 1);
  for (const row of table.rows) row.splice(index, 1);
  // Existing duplicate CSV headers are positional. JSONL keys are unique.
  for (const row of table.jsonRows ?? []) delete row[name];
}

// Creating a collator is slow, so all comparisons share this one.
const compareText = new Intl.Collator(undefined, { numeric: true }).compare;
// Dates, versions, units and digit grouping are not plain numbers.
const PLAIN_NUMBER = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i;

/**
 * Sorts row numbers in place by one column. Plain numbers compare by value.
 * Other text compares in language order, and all of it stays either before the
 * numbers (empty cells, punctuation) or after them (letters, dates), so mixed
 * columns have one consistent order. Equal cells keep their file order in both
 * directions. The result does not depend on the order of `rows`.
 */
export function sortDataRows(
  table: DataTable,
  rows: number[],
  column: number,
  ascending: boolean,
) {
  const direction = ascending ? 1 : -1;
  const cell = (row: number) => table.rows[row][column] ?? "";
  const keys = new Float64Array(table.rows.length);
  for (const row of rows) {
    const text = cell(row);
    if (PLAIN_NUMBER.test(text)) keys[row] = Number(text);
    else keys[row] = compareText(text, "0") < 0 ? -Infinity : Infinity;
  }
  return rows.sort((a, b) => {
    const order =
      keys[a] === keys[b] ? compareText(cell(a), cell(b)) : keys[a] - keys[b];
    return order * direction || a - b;
  });
}

export function serializeDataTable(table: DataTable) {
  const content = table.jsonRows
    ? table.jsonRows.map((row) => JSON.stringify(row)).join(table.newline)
    : Papa.unparse([table.headers, ...table.rows], {
        delimiter: table.delimiter,
        newline: table.newline,
        // An unquoted final empty cell is indistinguishable from a trailing
        // newline in a one-column file. Quote empties to preserve row count.
        quotes: (value) => value === "",
      });
  return (
    (table.bom ? "\uFEFF" : "") +
    content +
    (table.trailingNewline ? table.newline : "")
  );
}
