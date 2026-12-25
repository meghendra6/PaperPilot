/* eslint-disable no-undef */

/**
 * Most of this code is from Zotero team's official Make It Red example[1]
 * or the Zotero 7 documentation[2].
 * [1] https://github.com/zotero/make-it-red
 * [2] https://www.zotero.org/support/dev/zotero_7_for_developers
 */

var chromeHandle;
var legacyStudioResources;
const STUDIO_PACKAGE = "__addonRef__-studio";

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  // String 'rootURI' introduced in Zotero 7
  if (!rootURI) {
    rootURI = resourceURI.spec;
  }

  var aomStartup = Components.classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + "manifest.json");
  // Only the static editor assets are accessible to the sandboxed iframe.
  // Zotero 7's Firefox 115 rejects a fourth argument to a chrome entry.
  const content = rootURI + "chrome/content/";
  const studio = content + "studio/";
  const legacy = Zotero.platformMajorVersion === 115;
  const entries = [["content", "__addonRef__", content]];
  if (!legacy) {
    entries.push(["content", STUDIO_PACKAGE, studio, "contentaccessible=yes"]);
  }
  chromeHandle = aomStartup.registerChrome(manifestURI, entries);
  if (legacy) {
    legacyStudioResources = Services.io
      .getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler);
    legacyStudioResources.setSubstitutionWithFlags(
      STUDIO_PACKAGE,
      Services.io.newURI(studio),
      Ci.nsIResProtocolHandler.ALLOW_CONTENT_ACCESS,
    );
  }

  /**
   * Global variables for plugin code.
   * The `_globalThis` is the global root variable of the plugin sandbox environment
   * and all child variables assigned to it is globally accessible.
   * See `src/index.ts` for details.
   */
  const ctx = {
    rootURI,
    studioRootURI: legacy
      ? `resource://${STUDIO_PACKAGE}/`
      : `chrome://${STUDIO_PACKAGE}/content/`,
    document: Zotero.getMainWindow()?.document,
  };
  ctx._globalThis = ctx;

  // Firefox 153 restricts jar:file: loads. Only load our own packaged bundle.
  const script = `${rootURI}chrome/content/scripts/__addonRef__.js`;
  Services.scriptloader.loadSubScriptWithOptions(script, {
    target: ctx,
    allowUnsafeURL: true,
    ignoreCache: true,
  });
  // Zotero awaits these listeners before closing its database and runtime.
  // Resolve the current instance so disabled/replaced add-ons are not retained.
  Zotero.addShutdownListener(() =>
    Zotero.__addonInstance__?.hooks.onApplicationShutdown(),
  );
  await Zotero.__addonInstance__.hooks.onStartup();
}

async function onMainWindowLoad({ window }, reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }, reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowUnload(window);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  if (reason === APP_SHUTDOWN) {
    await Zotero.__addonInstance__?.hooks.onApplicationShutdown();
    return;
  }

  if (typeof Zotero === "undefined") {
    Zotero = Components.classes["@zotero.org/Zotero;1"].getService(
      Components.interfaces.nsISupports,
    ).wrappedJSObject;
  }
  try {
    await Zotero.__addonInstance__?.hooks.onShutdown();
    Cc["@mozilla.org/intl/stringbundle;1"]
      .getService(Components.interfaces.nsIStringBundleService)
      .flushBundles();
  } finally {
    // Zotero drops the subscript's scope on disable. Release the URLs we own.
    chromeHandle?.destruct();
    chromeHandle = null;
    legacyStudioResources?.setSubstitution(STUDIO_PACKAGE, null);
    legacyStudioResources = null;
  }
}

function uninstall(data, reason) {}
