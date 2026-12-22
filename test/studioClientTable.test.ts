import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

/** The Studio page without the DOCX editor and the PDF viewer. */
async function clientScript() {
  const result = await build({
    entryPoints: ["src/modules/studio/client.ts"],
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff2": "empty", ".woff": "empty", ".ttf": "empty" },
    outfile: "client.js",
    plugins: [
      {
        name: "no-docx-editor",
        setup(plugin) {
          plugin.onLoad({ filter: /packages[\\/]studio-editor[\\/]/ }, () => ({
            contents:
              "export const DOCX = ''; export const getDocument = undefined; export class SuperDoc {} export class PDFWorker {}",
          }));
        },
      },
    ],
  });
  const script = result.outputFiles.find((file) => file.path.endsWith(".js"));
  assert.ok(script);
  return script.text;
}

/** Opens one project file in the real Studio page. The host part is a stub. */
async function openInStudio(t: TestContext, name: string, text: string) {
  const { JSDOM } = createRequire(__filename)("jsdom");
  const { window } = new JSDOM("<!doctype html><body></body>", {
    url: "https://studio.invalid/#channel",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  t.after(() => window.close());
  const file = { text, revision: 1 };
  const record = () => ({
    id: "file",
    name,
    archived: false,
    revision: file.revision,
    versions: [{ revision: file.revision }],
  });
  const answers: Record<string, (payload: { base64: string }) => unknown> = {
    list: () => ({ name: "Project", manifest: { documents: [record()] } }),
    read: () => ({
      document: record(),
      base64: Buffer.from(file.text).toString("base64"),
    }),
    save: ({ base64 }) => {
      file.text = Buffer.from(base64, "base64").toString();
      file.revision++;
      return record();
    },
  };
  const port = {
    onmessage: (_event: unknown) => undefined as unknown,
    start: () => undefined,
    close: () => undefined,
    postMessage: (message: { method: string; payload: { base64: string } }) => {
      const answer = answers[message.method];
      if (answer)
        port.onmessage({
          data: { ...message, result: answer(message.payload) },
        });
    },
  };
  Object.assign(window, {
    TextDecoder,
    TextEncoder,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    matchMedia: () => ({
      matches: false,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
  // jsdom has no layout and no dialogs.
  window.Element.prototype.scrollIntoView = () => undefined;
  window.HTMLDialogElement.prototype.close = () => undefined;
  window.Range.prototype.getClientRects = () => [];
  window.eval(await clientScript());
  window.dispatchEvent(
    Object.assign(new window.Event("message"), {
      data: {
        protocol: "paperpilot-studio/1",
        channel: "channel",
        method: "connect",
      },
      ports: [port],
    }),
  );
  const find = <T extends HTMLElement>(selector: string, label?: string) =>
    (
      Array.from(window.document.querySelectorAll(selector)) as unknown as T[]
    ).find((entry) => label === undefined || entry.textContent === label);
  const until = async <T>(read: () => T | undefined | false | null) => {
    for (let tries = 0; tries < 500; tries++) {
      const found = read();
      if (found) return found;
      await delay(10);
    }
    const status = find('output[aria-live="polite"]');
    throw new Error(`Timed out: ${status?.textContent}`);
  };
  const click = async (selector: string, label?: string) =>
    (
      await until(() => {
        const found = find<HTMLButtonElement>(selector, label);
        return found && !found.disabled && found;
      })
    ).click();
  await click(`nav button[aria-label="${name}"]`);
  return { window, file, find, until, click };
}

test("a malformed CSV file opens in source view, and Editor view tries the table again", async (t) => {
  const bad = `a,b\n${'"5" pipe",1\n'.repeat(300)}`;
  const page = await openInStudio(t, "data.csv", bad);
  await page.until(() => page.find(".source-surface"));
  const notice = () => page.find(".studio-editor .surface-notice");
  assert.equal(
    notice()?.textContent,
    "Table view unavailable: Line 2: Trailing quote on quoted field is malformed. 299 more problems were found. Use source view to correct the file. Original data is editable below.",
  );
  // The page is in source view, so the button must offer the other view.
  await page.click("button", "Editor view");
  await page.until(
    () =>
      page.find<HTMLButtonElement>("button", "Editor view")?.disabled === false,
  );
  assert.ok(page.find(".source-surface"));
  assert.ok(notice());

  page.file.text = "a,b\n5 pipe,1\n";
  await page.click("button", "Editor view");
  await page.until(() => page.find(".data-surface"));
  await page.until(() => page.find("button", "Source view"));
  assert.equal(notice()?.hidden, true);
  await page.click("button", "Source view");
  await page.until(() => page.find(".source-surface"));
  await page.until(() => page.find("button", "Editor view"));
  assert.equal(notice(), undefined);
});

test("one edited cell saves the other bytes of a table unchanged", async (t) => {
  const row = "001,한글 é 🙂,=1+1\r\n";
  const page = await openInStudio(
    t,
    "data.csv",
    `id,note,formula\r\n${row.repeat(3_000)}`,
  );
  const { from } = page.window.Uint8Array;
  let callbacks = 0;
  page.window.Uint8Array.from = function (...rest: unknown[]) {
    if (rest.length > 1) callbacks++;
    return from.apply(this, rest);
  };
  await page.click("button", "Source view");
  await page.until(() => page.find(".source-surface"));
  await page.click("button", "Editor view");
  const cell = await page.until(() =>
    page.find<HTMLTextAreaElement>('textarea[aria-label="Row 2, id"]'),
  );
  // Reading a large file must not call a function for every byte.
  assert.equal(callbacks, 0);
  cell.value = "002";
  cell.dispatchEvent(new page.window.Event("input"));
  await page.click("button", "Save");
  await page.until(() => page.file.revision === 2);
  assert.equal(
    page.file.text,
    `id,note,formula\r\n${row}${row.replace("001", "002")}${row.repeat(2_998)}`,
  );
});
