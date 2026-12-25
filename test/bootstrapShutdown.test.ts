import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("bootstrap registers an awaited Zotero shutdown listener and stops runs on application exit", async () => {
  let release: () => void = () => undefined;
  const stopped = new Promise<void>((resolve) => {
    release = resolve;
  });
  const listeners: (() => Promise<void>)[] = [];
  let calls = 0;
  const context = {
    APP_SHUTDOWN: 2,
    Components: {
      classes: {
        "@mozilla.org/addons/addon-manager-startup;1": {
          getService: () => ({ registerChrome() {} }),
        },
      },
      interfaces: {},
    },
    Services: {
      io: { newURI: (uri: string) => uri },
      scriptloader: { loadSubScriptWithOptions() {} },
    },
    Zotero: {
      getMainWindow: () => undefined,
      addShutdownListener: (listener: () => Promise<void>) =>
        listeners.push(listener),
      __addonInstance__: {
        hooks: {
          onStartup: async () => undefined,
          onApplicationShutdown: () => {
            calls += 1;
            return stopped;
          },
        },
      },
    },
  };
  const bootstrap = runInNewContext(
    readFileSync("addon/bootstrap.js", "utf8") + "\n({ startup, shutdown })",
    context,
  );
  await bootstrap.startup({ rootURI: "file:///temporary-addon/" }, 1);
  assert.equal(listeners.length, 1);
  const listenerResult = listeners[0]();
  assert.equal(listenerResult, stopped);
  let finished = false;
  const shutdown = bootstrap.shutdown({}, context.APP_SHUTDOWN).then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.equal(calls, 2);
  assert.equal(finished, false);
  release();
  await shutdown;
  assert.equal(finished, true);
});

for (const platform of [115, 153]) {
  test(`Firefox ${platform} loads the packaged script and exposes only Studio assets until disable`, async () => {
    const legacy = platform === 115;
    const rootURI = "jar:file:///plugins/paper-pilot.xpi!/";
    const calls: string[] = [];
    const resources = {
      setSubstitutionWithFlags(name: string, url: string, flags: number) {
        assert.equal(name, "__addonRef__-studio");
        assert.equal(url, rootURI + "chrome/content/studio/");
        assert.equal(flags, 1);
        calls.push("register");
      },
      setSubstitution(name: string, url: unknown) {
        assert.equal(name, "__addonRef__-studio");
        assert.equal(url, null);
        calls.push("release");
      },
    };
    const context = {
      Ci: { nsIResProtocolHandler: { ALLOW_CONTENT_ACCESS: 1 } },
      APP_SHUTDOWN: 2,
      Components: {
        classes: {
          "@mozilla.org/addons/addon-manager-startup;1": {
            getService: () => ({
              registerChrome(_manifest: string, entries: string[][]) {
                assert.equal(entries.length, legacy ? 1 : 2);
                assert.equal(entries[0].length, 3);
                if (!legacy) {
                  assert.equal(
                    entries[1][2],
                    rootURI + "chrome/content/studio/",
                  );
                  assert.equal(entries[1][3], "contentaccessible=yes");
                }
                return { destruct: () => calls.push("destruct") };
              },
            }),
          },
        },
        interfaces: {},
      },
      Cc: {
        "@mozilla.org/intl/stringbundle;1": {
          getService: () => ({ flushBundles: () => calls.push("flush") }),
        },
      },
      Services: {
        io: {
          newURI: (uri: string) => uri,
          getProtocolHandler: () => ({ QueryInterface: () => resources }),
        },
        scriptloader: {
          loadSubScriptWithOptions(uri: string, options: any) {
            assert.equal(
              uri,
              rootURI + "chrome/content/scripts/__addonRef__.js",
            );
            assert.equal(options.target.rootURI, rootURI);
            assert.equal(
              options.target.studioRootURI,
              legacy
                ? "resource://__addonRef__-studio/"
                : "chrome://__addonRef__-studio/content/",
            );
            assert.equal(options.target._globalThis, options.target);
            assert.equal(options.allowUnsafeURL, true);
            assert.equal(options.ignoreCache, true);
            calls.push("load");
          },
        },
      },
      Zotero: {
        platformMajorVersion: platform,
        getMainWindow: () => undefined,
        addShutdownListener() {},
        __addonInstance__: {
          hooks: {
            onStartup: () => calls.push("start"),
            onShutdown: () => calls.push("stop"),
          },
        },
      },
    };
    const bootstrap = runInNewContext(
      readFileSync("addon/bootstrap.js", "utf8") + "\n({ startup, shutdown })",
      context,
    );
    await bootstrap.startup({ rootURI }, 1);
    await bootstrap.shutdown({ rootURI }, 4);
    const normal = ["load", "start", "stop", "flush", "destruct"];
    assert.deepEqual(
      calls,
      legacy ? ["register", ...normal, "release"] : normal,
    );
  });
}
