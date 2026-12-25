import { config } from "../package.json";
import { migrateLegacyDefaultMode } from "./modules/ai/modeStore";
import {
  finishAllReaderRuns,
  listActiveReaderRuns,
} from "./modules/ai/runPresentation";
import {
  collectShutdownRuns,
  stopShutdownRunsBestEffort,
} from "./modules/ai/shutdownRuns";
import { clearAgyPollerForItem } from "./modules/agy/poller";
import { clearClaudePollerForItem } from "./modules/claude/poller";
import { clearCodexPollerForItem } from "./modules/codex/poller";
import { registerPrefsScripts } from "./modules/preferenceScript";
import {
  registerReaderActionPlaceholders,
  unregisterReaderActionPlaceholders,
} from "./modules/readerActions";
import {
  abortReaderPaneWorkflows,
  disposeReaderPaneRunProgressCards,
  registerPaperPilotPaneSection,
  unregisterPaperPilotPaneSection,
} from "./modules/readerPane";
import { clearResearchWorkspaceHybridIndexCache } from "./modules/researchWorkspace/facade";
import {
  registerResearchWorkspaceLivingReviewNotifier,
  unregisterResearchWorkspaceLivingReviewNotifier,
} from "./modules/researchWorkspace/livingReviewIntegration";
import {
  registerResearchWorkspaceLaunchers,
  unregisterResearchWorkspaceLaunchers,
  unregisterResearchWorkspaceLaunchersForWindow,
} from "./modules/researchWorkspace/menu";
import {
  migrateLegacyResearchWorkspace,
  recoverResearchWorkspaceProjectPersistence,
} from "./modules/researchWorkspace/storage";
import {
  registerResearchWorkspacePaneSection,
  unregisterResearchWorkspacePaneSection,
} from "./modules/researchWorkspace/view";
import { closeResearchWorkspaceWindow } from "./modules/researchWorkspace/window";
import { closeStudioWindows } from "./modules/studio/window";
import { clearCriticalReadViewState } from "./modules/ui/criticalReadDraft";
import { stopQuitGuard } from "./modules/ui/quitGuard";
import { PAPER_PILOT_PREF_PANE_ID } from "./modules/ui/runProgressCard";
import { getString, initLocale } from "./utils/locale";
import { pluginStylesheetURL } from "./utils/stylesheet";

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  initLocale();
  migrateLegacyDefaultMode();
  try {
    const recovery = await recoverResearchWorkspaceProjectPersistence();
    for (const warning of recovery.warnings) {
      ztoolkit.log(`Research Workspace recovery: ${warning}`);
    }
    const migration = await migrateLegacyResearchWorkspace();
    if (migration.status === "completed" && migration.marker) {
      ztoolkit.log(
        `Research Workspace imported legacy data into project ${migration.marker.migration.createdProjectID}.`,
      );
      for (const warning of migration.marker.migration.summary.warnings) {
        ztoolkit.log(`Research Workspace migration: ${warning}`);
      }
    }
  } catch (error) {
    Zotero.logError?.(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  try {
    registerResearchWorkspaceLivingReviewNotifier();
  } catch (error) {
    Zotero.logError?.(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  await registerPreferencePane();
  registerPaperPilotPaneSection();
  registerResearchWorkspacePaneSection();
  registerResearchWorkspaceLaunchers();
  registerReaderActionPlaceholders();
  await Promise.all(Zotero.getMainWindows().map(onMainWindowLoad));
}

async function onMainWindowLoad(win: Window) {
  await Promise.resolve();
  // Ensure Fluent resources are attached for main-window UI strings
  (win as any).MozXULElement?.insertFTLIfNeeded?.(
    `${config.addonRef}-mainWindow.ftl`,
  );

  // Load plugin stylesheet into the main window
  const cssID = `${config.addonRef}-stylesheet`;
  if (!win.document.getElementById(cssID)) {
    const link = win.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "link",
    ) as HTMLLinkElement;
    link.id = cssID;
    link.rel = "stylesheet";
    link.href = pluginStylesheetURL("zoteroPane.css");
    win.document.documentElement.appendChild(link);
  }

  registerPaperPilotPaneSection();
  registerResearchWorkspacePaneSection();
  registerResearchWorkspaceLaunchers(win);
}

async function onMainWindowUnload(win: Window) {
  unregisterResearchWorkspaceLaunchersForWindow(win);
  win.document.getElementById(`${config.addonRef}-stylesheet`)?.remove();
}

async function registerPreferencePane() {
  await Zotero.PreferencePanes.register({
    id: PAPER_PILOT_PREF_PANE_ID,
    pluginID: config.addonID,
    src: `${rootURI}chrome/content/preferences.xhtml`,
    scripts: [`${rootURI}chrome/content/preferences.js`],
    stylesheets: [`${rootURI}chrome/content/preferences.css`],
    label: getString("prefs-title"),
    image: `chrome://${config.addonRef}/content/icons/favicon.png`,
  });
}

let processShutdown: Promise<void> | undefined;

function onApplicationShutdown(): Promise<void> {
  if (processShutdown) return processShutdown;
  addon.data.shuttingDown = true;
  const runs = collectShutdownRuns(addon.data, listActiveReaderRuns());
  // Runs that are still preparing have no pid to stop yet. Revoking their
  // tokens makes the controllers stop the process they launch afterwards.
  finishAllReaderRuns();
  processShutdown = stopShutdownRunsBestEffort({
    runs,
    log: (...values) => addon.data.ztoolkit?.log(...values),
  });
  return processShutdown;
}

async function onShutdown(): Promise<void> {
  await onApplicationShutdown();
  abortReaderPaneWorkflows();
  unregisterPaperPilotPaneSection();
  disposeReaderPaneRunProgressCards();
  addon.data.codexRunPollers?.forEach((_poller, itemID) =>
    clearCodexPollerForItem(itemID),
  );
  addon.data.agyRunPollers?.forEach((_poller, itemID) =>
    clearAgyPollerForItem(itemID),
  );
  addon.data.claudeRunPollers?.forEach((_poller, itemID) =>
    clearClaudePollerForItem(itemID),
  );
  addon.data.pendingEngineCompletions?.forEach((pending) =>
    pending.cancelTimeout?.(),
  );
  addon.data.pendingEngineCompletions?.clear();
  addon.data.runProgressStates?.clear();
  clearCriticalReadViewState();
  unregisterReaderActionPlaceholders();
  unregisterResearchWorkspaceLivingReviewNotifier();
  unregisterResearchWorkspacePaneSection();
  unregisterResearchWorkspaceLaunchers();
  stopQuitGuard();
  closeResearchWorkspaceWindow();
  closeStudioWindows();
  clearResearchWorkspaceHybridIndexCache();
  ztoolkit.unregisterAll();
  // Remove our resources before Zotero unregisters the plugin's locales.
  for (const win of Zotero.getMainWindows()) {
    win.document.getElementById(`${config.addonRef}-stylesheet`)?.remove();
    win.document
      .querySelector(
        `link[rel="localization"][href="${config.addonRef}-mainWindow.ftl"]`,
      )
      ?.remove();
  }
  // Remove addon object
  addon.data.alive = false;
  delete (Zotero as any)[config.addonInstance];
}

async function onPrefsEvent(type: string, data: { [key: string]: any }) {
  switch (type) {
    case "load":
      registerPrefsScripts(data.window);
      break;
    default:
      return;
  }
}

export default {
  onStartup,
  onShutdown,
  onApplicationShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onPrefsEvent,
};
