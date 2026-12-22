import { relativeAssetPath } from "./draftAssets";

export const LINK_DOCUMENT = /\.(md|markdown|myst|tex|typ)$/i;
interface Link {
  from: number;
  to: number;
  path: string;
  /** The destination as decoded from the text, relative to the document. */
  written: string;
  suffix: string;
  syntax: "markdown" | "tex" | "typst";
}

function markdownMask(text: string) {
  let fence: { char: string; length: number } | undefined;
  return text
    .split(/(?<=\n)/)
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (
          marker?.[0] === fence.char &&
          marker.length >= fence.length &&
          /^ {0,3}(?:`+|~+)\s*$/.test(line)
        )
          fence = undefined;
        return " ".repeat(line.length);
      }
      if (marker) {
        fence = { char: marker[0], length: marker.length };
        return " ".repeat(line.length);
      }
      if (/^(?: {4}|\t)/.test(line)) return " ".repeat(line.length);
      return line.replace(/(`+)[^\n]*?\1/g, (value) =>
        " ".repeat(value.length),
      );
    })
    .join("");
}

function resolvePath(document: string, path: string) {
  if (!path || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(path)) return undefined;
  const parts = document.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

/** Literal local links only; never rewrite arbitrary prose or executable code. */
function links(name: string, text: string): Link[] {
  const result: Link[] = [];
  const add = (from: number, raw: string, syntax: Link["syntax"]) => {
    let path = raw;
    let suffix = "";
    try {
      if (syntax === "markdown") {
        const split = raw.search(/[?#]/);
        if (split >= 0) {
          path = raw.slice(0, split);
          suffix = raw.slice(split);
        }
        path = decodeURIComponent(path);
      } else if (syntax === "typst") path = JSON.parse(`"${raw}"`);
    } catch {
      return;
    }
    const resolved = resolvePath(name, path);
    if (resolved)
      result.push({
        from,
        to: from + raw.length,
        path: resolved,
        written: path,
        suffix,
        syntax,
      });
  };
  if (/\.(md|markdown|myst)$/i.test(name)) {
    // Mask fenced/inline code while preserving offsets into the original text.
    const mask = markdownMask(text);
    for (const match of mask.matchAll(
      /\]\(\s*(?:<([^>\n]+)>|([^\s()]+))(?:\s+"[^"\n]*")?\s*\)/g,
    )) {
      const raw = match[1] ?? match[2];
      add(match.index! + match[0].indexOf(raw), raw, "markdown");
    }
    // A definition holds a destination, an optional title and optional Pandoc
    // attributes, nothing else.
    // "[^1]: Smith, A." is a footnote and "[P1]: I think" is prose.
    for (const match of mask.matchAll(
      /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(?:\r?\n[ \t]*)?(?:<([^>\n]+)>|([^\s<]\S*))(?:[ \t]+(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\((?:\\.|[^)\\\n])*\)))?(?:[ \t]*\{[^}\n]*\})?[ \t]*$/gm,
    )) {
      const raw = match[1] ?? match[2];
      const from = match[0].indexOf(raw, match[0].indexOf("]:") + 2);
      add(match.index! + from, raw, "markdown");
    }
  } else if (/\.tex$/i.test(name)) {
    const mask = text.replace(/(?<!\\)%[^\n]*/g, (value) =>
      " ".repeat(value.length),
    );
    for (const match of mask.matchAll(
      /\\(?:includegraphics|input|include|addbibresource)(?:\[[^\]\n]*\])?\{(?:\\detokenize\{([^{}\n]+)\}|([^{}\\\n]+))\}/g,
    )) {
      const raw = match[1] ?? match[2];
      add(match.index! + match[0].indexOf(raw), raw, "tex");
    }
  } else if (/\.typ$/i.test(name)) {
    const mask = text.replace(/\/\*[\s\S]*?\*\//g, (value) =>
      " ".repeat(value.length),
    );
    for (const match of mask.matchAll(
      /\b(?:image|read|csv|json|bibliography)\s*\(\s*"((?:[^"\\]|\\.)*)"/g,
    ))
      add(match.index! + match[0].indexOf('"') + 1, match[1], "typst");
  }
  return result;
}

export function projectLinkTargets(name: string, text: string) {
  return [...new Set(links(name, text).map((link) => link.path))];
}

/** Whether a link names a project document. TeX may leave the extension out. */
function pointsToDocument(link: Link, documents: string[]) {
  // macOS file names and typed links can compose the same letters differently.
  const path = link.path.normalize();
  return documents.some((entry) => {
    const name = entry.normalize();
    return (
      name === path ||
      (link.syntax === "tex" &&
        name.startsWith(path) &&
        /^\.[^./]+$/.test(name.slice(path.length)))
    );
  });
}

/** `documents` holds every document name of the project before the rename. */
export function rewriteProjectLinks(
  text: string,
  oldName: string,
  newName: string,
  oldTarget: string,
  newTarget: string,
  documents: string[],
) {
  let output = text;
  /** The path to write, or undefined when the link needs no change. */
  const destination = (link: Link) => {
    const target = link.path === oldTarget ? newTarget : link.path;
    return resolvePath(newName, link.written) === target ||
      !pointsToDocument(link, documents)
      ? undefined
      : relativeAssetPath(newName, target);
  };
  // Inline links and reference definitions are collected in separate passes.
  // Apply edits from the end so every offset still addresses the original text.
  const edits = links(oldName, text).sort((a, b) => b.from - a.from);
  for (const [index, link] of edits.entries()) {
    const right = edits[index - 1];
    const relative = destination(link);
    if (
      right &&
      link.to > right.from &&
      (relative !== undefined || destination(right) !== undefined)
    )
      throw new Error(
        "Overlapping link destinations in " +
          oldName +
          ". Separate the links before renaming.",
      );
    if (relative === undefined) continue;
    let replacement: string;
    if (link.syntax === "markdown")
      replacement =
        relative
          .split("/")
          .map((part) =>
            encodeURIComponent(part).replace(
              /[!'()*]/g,
              (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
            ),
          )
          .join("/") + link.suffix;
    else if (link.syntax === "typst")
      replacement = JSON.stringify(relative).slice(1, -1);
    else {
      if (/[{}\\%\r\n]/.test(relative))
        throw new Error(
          "This rename would break a literal TeX reference. Choose a name without TeX special characters.",
        );
      replacement = relative;
    }
    output = output.slice(0, link.from) + replacement + output.slice(link.to);
  }
  return output;
}

export function decodeProjectText(base64: string) {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
  );
}
