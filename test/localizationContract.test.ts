import { test } from "node:test";
import * as assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

function collectTypeScript(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectTypeScript(path);
    return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
  });
}

test("every statically referenced Fluent key exists in en-US", () => {
  const localeRoot = join(process.cwd(), "addon", "locale", "en-US");
  const messages = readdirSync(localeRoot)
    .filter((name) => name.endsWith(".ftl"))
    .map((name) => readFileSync(join(localeRoot, name), "utf8"))
    .join("\n");
  const available = new Set(
    [...messages.matchAll(/^([a-z][a-z0-9-]+)\s*=/gim)].map(
      (match) => match[1],
    ),
  );
  const referenced = new Set<string>();
  for (const path of collectTypeScript(join(process.cwd(), "src"))) {
    if (path.endsWith(`${join("utils", "locale.ts")}`)) continue;
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(
      /\b(?:getString|getLocaleID)\(\s*["']([^"']+)["']/g,
    )) {
      referenced.add(match[1]);
    }
    // Runtime messages that setFluentMessage() prefixes with getLocaleID().
    for (const match of source.matchAll(
      /\b(?:l10nId|unrecognizedL10nId):\s*["']([^"']+)["']/g,
    )) {
      referenced.add(match[1]);
    }
  }

  assert.deepEqual(
    [...referenced].filter((key) => !available.has(key)),
    [],
  );
});

test("READMEs distinguish English controls from the response language", () => {
  const expectations: Array<[string, RegExp, RegExp]> = [
    [
      "README.md",
      /English for all interface controls/,
      /response language applies to new answers.*Critical Read reports/,
    ],
    [
      "README.ko.md",
      /메뉴와 버튼.*영어로 표시/,
      /응답 언어는 새 답변.*Critical Read 보고서/,
    ],
    [
      "README.zh-CN.md",
      /界面始终使用英文/,
      /响应语言适用于新回答.*Critical Read 报告/,
    ],
    [
      "README.zh-TW.md",
      /介面一律使用英文/,
      /回應語言適用於新回答.*Critical Read 報告/,
    ],
  ];
  for (const [name, controls, responses] of expectations) {
    const source = readFileSync(join(process.cwd(), name), "utf8");
    assert.match(source, controls, name);
    assert.match(source, responses, name);
  }
});
