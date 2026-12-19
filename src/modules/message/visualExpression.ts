// Numeric templates for vector attributes and labels. Parse once and evaluate
// against the figure's own controls. The grammar has no property access,
// assignment, function definitions, strings or host-language evaluation.
export type Variables = ReadonlyMap<string, number>;
type Formula = (values: Variables) => number;
const functions = new Map<string, (...args: number[]) => number>([
  ["sin", Math.sin],
  ["cos", Math.cos],
  ["tan", Math.tan],
  ["atan2", Math.atan2],
  ["abs", Math.abs],
  ["sqrt", Math.sqrt],
  ["pow", Math.pow],
  ["exp", Math.exp],
  ["log", Math.log],
  ["min", Math.min],
  ["max", Math.max],
  ["round", Math.round],
  ["floor", Math.floor],
  ["ceil", Math.ceil],
]);
const operators = new Map<string, [number, (a: number, b: number) => number]>([
  ["==", [1, (a, b) => Number(a === b)]],
  ["!=", [1, (a, b) => Number(a !== b)]],
  [">", [1, (a, b) => Number(a > b)]],
  [">=", [1, (a, b) => Number(a >= b)]],
  ["<", [1, (a, b) => Number(a < b)]],
  ["<=", [1, (a, b) => Number(a <= b)]],
  ["+", [2, (a, b) => a + b]],
  ["-", [2, (a, b) => a - b]],
  ["*", [3, (a, b) => a * b]],
  ["/", [3, (a, b) => a / b]],
  ["%", [3, (a, b) => a % b]],
]);

function invalid(): never {
  throw new Error("Invalid drawing expression");
}
function checked(value: number) {
  if (!Number.isFinite(value)) invalid();
  return value;
}

export function formula(source: string): Formula {
  const tokens =
    source.match(
      /\d*\.?\d+(?:[eE][+-]?\d+)?|\p{L}[\p{L}\p{M}0-9_]*|[<>=!]=|\S/gu,
    ) ?? [];
  if (!tokens.length || tokens.length > 128) invalid();
  let cursor = 0;
  const peek = () => tokens[cursor];
  function expect(token: string) {
    if (tokens[cursor++] !== token) invalid();
  }
  function primary(): Formula {
    const token = tokens[cursor++];
    if (!token) invalid();
    if (token === "(") {
      const inner = expression();
      expect(")");
      return inner;
    }
    if (token === "-" || token === "+") {
      const value = primary();
      return token === "-" ? (v) => -value(v) : value;
    }
    if (token === "pi") return () => Math.PI;
    if (/^[.\d]/.test(token)) {
      const value = checked(Number(token));
      return () => value;
    }
    if (!/^\p{L}/u.test(token)) invalid();
    if (peek() !== "(") return (vars) => vars.get(token) ?? invalid();
    const fn = functions.get(token);
    if (!fn) invalid();
    expect("(");
    const args = [expression()];
    while (peek() === ",") {
      cursor++;
      args.push(expression());
    }
    expect(")");
    if (args.length !== fn.length) invalid();
    return (v) => checked(fn(...args.map((arg) => arg(v))));
  }
  function expression(min = 1): Formula {
    let left = primary();
    while (true) {
      const operation = operators.get(peek());
      if (!operation || operation[0] < min) return left;
      cursor++;
      const a = left,
        b = expression(operation[0] + 1);
      left = (v) => checked(operation[1](a(v), b(v)));
    }
  }
  const result = expression();
  if (cursor !== tokens.length) invalid();
  return result;
}

export function template(source: string, maxMagnitude = 1e7) {
  if (!/[{}]/.test(source)) return () => source;
  const parts = source.split(/(\{[^{}]*\})/).map((part, index) => {
    if (index % 2 === 1) return formula(part.slice(1, -1));
    if (/[{}]/.test(part)) invalid();
    return part;
  });
  return (vars: Variables) =>
    parts
      .map((part) => {
        if (typeof part === "string") return part;
        const n = part(vars);
        if (Math.abs(n) > maxMagnitude) invalid();
        // A fixed decimal count would silently turn small probabilities into zero.
        return String(n);
      })
      .join("");
}
