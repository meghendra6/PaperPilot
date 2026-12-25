import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import * as assert from "node:assert/strict";

const readerPaneSource = readFileSync(
  join(process.cwd(), "src", "modules", "readerPane.ts"),
  "utf8",
);
const paneHeaderSource = readFileSync(
  join(process.cwd(), "src", "modules", "ui", "paneHeader.ts"),
  "utf8",
);
const paneStyleSource = readFileSync(
  join(process.cwd(), "addon", "chrome", "content", "zoteroPane.css"),
  "utf8",
);

test("reader pane exposes conversation and progress updates to assistive technology", () => {
  assert.match(
    readerPaneSource,
    /id="chat-messages" role="log" aria-live="polite"/,
  );
  assert.match(
    readerPaneSource,
    /id="chat-streaming-indicator"[^>]*role="status"[^>]*aria-live="polite"/,
  );
  assert.match(
    readerPaneSource,
    /id="chat-compare-helper"[^>]*role="status"[^>]*aria-live="polite"/,
  );
});

test("empty chat guidance is separate from the conversation and clears on first input", () => {
  assert.match(readerPaneSource, /help\.dataset\.ppChatHelp = "true"/);
  assert.match(
    readerPaneSource,
    /querySelector\('\[data-pp-chat-help="true"\]'\)[\s\S]*?\.remove\(\)/,
  );
});

test("engine settings move focus into the dialog when opened", () => {
  assert.match(paneHeaderSource, /popover\.tabIndex = -1/);
  assert.match(paneHeaderSource, /if \(open\) \{[\s\S]*?popover\.focus\(\)/);
});

test("model picker selection is not preempted by document mousedown", () => {
  assert.match(
    paneHeaderSource,
    /doc\.addEventListener\("click", onDocumentClick\)/,
  );
  assert.doesNotMatch(
    paneHeaderSource,
    /doc\.addEventListener\("mousedown",[^\n]*onDocument/,
  );
});

test("reader pane exposes adjustable workspace, section, and overall heights", () => {
  assert.match(readerPaneSource, /label: "Resize Workbench and chat areas"/);
  assert.match(readerPaneSource, /label: "Resize Paper Pilot pane"/);
  assert.match(
    readerPaneSource,
    /initialBodyHeight: paneLayout\.sectionBodyHeights\.workbench/,
  );
  assert.match(
    readerPaneSource,
    /initialBodyHeight: paneLayout\.sectionBodyHeights\.related/,
  );
  assert.match(
    readerPaneSource,
    /initialBodyHeight: paneLayout\.sectionBodyHeights\.sessions/,
  );
});

test("chat composer gives text its own full-width row above controls and Send", () => {
  assert.match(
    paneStyleSource,
    /#chat-input-shell \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/,
  );
  assert.match(
    paneStyleSource,
    /#chat-input \{[^}]*grid-column: 1 \/ -1;[^}]*width: 100%;/,
  );
  assert.match(readerPaneSource, /sendButton\.before\(chatTools\.bar\)/);
  assert.match(paneStyleSource, /#chat-send \{[^}]*grid-column: 2;/);
  assert.doesNotMatch(paneStyleSource, /#chat-send \{[^}]*position: absolute;/);
});

test("run events keep the live transcript while a run is active", () => {
  assert.match(
    readerPaneSource,
    /void rerenderPane\(\{\s*renderTranscript: !getActiveReaderRunMode\(item\.id\),?\s*\}\)/,
  );
  assert.match(
    readerPaneSource,
    /window\.showMessage\(position\.key, position\.offset, \{\s*focus: false,?\s*\}\)/,
  );
});

test("session rename keeps its draft and supports the keyboard", () => {
  assert.match(
    readerPaneSource,
    /renameInput\.setAttribute\("aria-label", "Session name"\)/,
  );
  assert.match(
    readerPaneSource,
    /renameDraft\?\.sessionId === entry\.sessionId/,
  );
  assert.match(
    readerPaneSource,
    /event\.key === "Enter"[\s\S]*?saveRename\(\)/,
  );
  assert.match(
    readerPaneSource,
    /event\.key === "Escape"[\s\S]*?cancelRename\(\)/,
  );
});

const workbenchSource = readFileSync(
  join(process.cwd(), "src", "modules", "ui", "readerWorkbench.ts"),
  "utf8",
);
const readerActionsSource = readFileSync(
  join(process.cwd(), "src", "modules", "readerActions.ts"),
  "utf8",
);

// Source contracts for DOM wiring only. Pure decisions have unit tests.
// Real focus, popover, and timing behavior needs manual Zotero QA.
test("Workbench requests refresh their busy state on every run event", () => {
  assert.match(
    readerPaneSource,
    /subscribeToReaderRunEvents\([\s\S]*?renderBusyDependentControls\(\);/,
  );
  assert.match(workbenchSource, /readerBusy: isReaderChatBusy\(itemID\)/);
  for (const button of [
    "researchBriefButton",
    "contributionsButton",
    "limitationsButton",
    "followUpsButton",
    "compareButton",
  ]) {
    assert.match(
      readerPaneSource,
      new RegExp(
        `${button}\\.addEventListener\\("click", async \\(\\) => \\{\\s*if \\(isWorkbenchRequestBlocked\\(\\)\\) return;`,
      ),
    );
  }
});

test("discovery entry points honor engine capability and never click the toggle", () => {
  assert.doesNotMatch(readerPaneSource, /relatedRecommendButton\.click\(\)/);
  assert.match(readerPaneSource, /id="chat-related-availability"/);
  // Card buttons are disabled by an unavailable engine or a busy paper.
  assert.match(
    workbenchSource,
    /const reason =\s*options\.discoveryUnavailableReason \?\?\s*\(block\.blocked \? block\.reason : undefined\);\s*findPriorWork\.disabled = Boolean\(reason\);/,
  );
  assert.match(
    readerActionsSource,
    /action === "find-prior-work"[\s\S]*?getDiscoveryAvailability/,
  );
});

test("highlighting can be cancelled and announces its status", () => {
  assert.match(
    readerPaneSource,
    /id="chat-auto-highlight-status"[^>]*role="status"[^>]*aria-live="polite"/,
  );
  assert.match(readerPaneSource, /signal: abortController\.signal,/);
  assert.match(
    readerPaneSource,
    /formatAutoHighlightCancelledStatus\(\s*error instanceof AutoHighlightCancelledError/,
  );
});

test("composer guards Stop after Send and explains swallowed submits", () => {
  assert.match(
    readerPaneSource,
    /shouldIgnoreStopActivation\(\{[\s\S]*?clickDetail: event\.detail,/,
  );
  assert.match(
    readerPaneSource,
    /id="chat-composer-hint"[^>]*role="status"[^>]*aria-live="polite"/,
  );
  assert.match(
    readerPaneSource,
    /if \(chatTools\.submitSlashCommand\(\)\) return;\s*if \(isReaderChatBusy\(item\.id\)\) \{[\s\S]*?showComposerHint\(/,
  );
  assert.match(
    readerPaneSource,
    /input\.addEventListener\("keydown", async \(e\) => \{\s*if \(e\.defaultPrevented\) return;/,
  );
});

test("engine settings expose pressed state, saved defaults, and in-popover auth help", () => {
  assert.match(
    paneHeaderSource,
    /modeClaudeButton\.setAttribute\("aria-pressed"/,
  );
  assert.match(
    paneHeaderSource,
    /modeCodexButton\.setAttribute\("aria-pressed"/,
  );
  assert.match(paneHeaderSource, /"Default model \(all papers\)"/);
  assert.match(
    paneHeaderSource,
    /modelInput\.addEventListener\("change", onModelSelectionChange\)/,
  );
  assert.match(
    paneHeaderSource,
    /if \(!open && !popover\.hidden\) resetUnsavedModelSelection\(\);/,
  );
  assert.match(paneHeaderSource, /createNativeSelectClickGuard\(\[/);
  assert.match(readerPaneSource, /renderEngineSelection\(params\.modeChip, \{/);
  assert.match(readerPaneSource, /paneHeader\.setCodexAuthStatus\(/);
  assert.doesNotMatch(
    readerPaneSource,
    /addMessage\(\s*chatMessages,\s*buildCodexAuthenticateMessage/,
  );
});

test("saving the default model closes engine settings and announces it outside", () => {
  assert.match(
    readerPaneSource,
    /paneHeader\.markModelSaved\(\);[\s\S]*?paneHeader\.setOpen\(false, true\);[\s\S]*?await refreshPaneState\(/,
  );
  assert.match(
    paneHeaderSource,
    /root\.append\(trigger, newSessionButton, popover, modelSaveStatus\)/,
  );
});

test("both engines pick an effort next to the model", () => {
  assert.match(
    readerPaneSource,
    /renderEffortInput\(params\.effortInput, params\.modelInput, descriptor\.mode\)/,
  );
  assert.doesNotMatch(readerPaneSource, /modelInput\.value\.split\("\|"\)/);
  assert.match(
    paneHeaderSource,
    /renderedEngines\.get\(effortInput\) === "codex_cli"\) \{\s*fillCodexEffortOptions\(effortInput, modelInput\.value, effortInput\.value\)/,
  );
});

test("Paper Mastery renders from one function on live updates and re-renders", () => {
  // Re-renders used to call a second renderer that hid the feedback card.
  assert.doesNotMatch(
    readerPaneSource,
    /hydrateMasteryState|showMasteryQuestion/,
  );
  assert.match(
    readerPaneSource,
    /updateRelatedSummary\(\);\s*renderMasteryPanel\(\);/,
  );
  assert.match(
    readerPaneSource,
    /id="paper-mastery-status" class="pp-mastery-status" role="status" aria-live="polite"/,
  );
  assert.match(
    readerPaneSource,
    /id="paper-mastery-answer"[^>]*aria-label="Your answer"/,
  );
  assert.match(readerPaneSource, /id="paper-mastery-next"/);
});

test("a finished Critical Read step opens its result", () => {
  assert.match(
    readerPaneSource,
    /setCriticalReadStateForItem\(nextState\);[\s\S]*?setCriticalReadStepExpanded\(/,
  );
});

test("the pane records a failed prior-work search and follows engine changes at Step 3", () => {
  assert.match(
    readerPaneSource,
    /const fail = abortController\.signal\.aborted\s*\? failCriticalReadStep\s*: failCriticalReadPriorWorkSearch;/,
  );
  // Step 3 must follow an engine or web-search change while it is on screen.
  assert.match(
    readerPaneSource,
    /const refreshAfterEngineChange = async \(\) => \{[\s\S]{0,300}?renderRelatedState\(\);\s*renderCriticalRead\(\);/,
  );
  // Continuing while a search is being prepared must win over that search.
  assert.match(
    readerPaneSource,
    /criticalReadDiscoveryAbortControllers\.get\(item\.id\)\?\.abort\(\);\s*setCriticalReadStateForItem\(continueWithoutPriorWork\(current\)\)/,
  );
  assert.match(
    readerPaneSource,
    /if \(!reserved && !abortController\.signal\.aborted\)/,
  );
});

test("Clear cards confirms and persists, and tools expose their expanded state", () => {
  assert.match(
    readerPaneSource,
    /clearWorkbenchButton\.addEventListener\("click", async \(\) => \{[\s\S]*?confirmDestructive\([\s\S]*?persistActiveSession/,
  );
  assert.match(readerPaneSource, /createToolsToggle\(/);
  assert.match(paneStyleSource, /\.pp-reading-tools\[aria-expanded="true"\]/);
});

test("the draft card does not expose internal attachment IDs", () => {
  assert.doesNotMatch(readerPaneSource, /PDF \$\{context\.attachmentID/);
  const scope = readFileSync(
    join(process.cwd(), "src", "modules", "ui", "readingScope.ts"),
    "utf8",
  );
  assert.match(readerPaneSource, /installReadingScope\(\{/);
  assert.match(scope, /getField\?\.\("title"\)/);
  assert.doesNotMatch(scope, /\$\{[^}]*attachmentID/);
});

test("a visible send follows the latest turn before the question is persisted", () => {
  const submission = readerPaneSource.slice(
    readerPaneSource.indexOf("export async function handleUserInput("),
    readerPaneSource.indexOf("await persistChatDraftSubmission("),
  );
  assert.match(
    submission,
    /renderStreamingIndicator\(streamingIndicator, true\);[\s\S]*?if \(visibleChat\) showChatLatest\(chatMessages\);/,
  );
});

test("a rerender remembers unread answers and registers even an empty transcript", () => {
  assert.match(
    readerPaneSource,
    /const hadNewResponse = hasChatNewResponse\(chatMessages\);/,
  );
  assert.match(
    readerPaneSource,
    /const window = renderChatTranscriptWindow\(\{[\s\S]*?if \(!messages\.length\) \{\s*renderHelpState\(chatMessages,/,
  );
  assert.match(
    readerPaneSource,
    /messages\.length > previous\.count \|\| hadNewResponse/,
  );
});

test("discovery availability follows engine settings changed outside the pane", () => {
  assert.match(
    readerPaneSource,
    /\["defaultMode", "codexEnableWebSearch"\] as const[\s\S]*?Zotero\.Prefs\.registerObserver\([\s\S]*?\(\) => void refreshAfterEngineChange\(\),\s*true,/,
  );
  assert.match(
    readerPaneSource,
    /for \(const observer of engineSettingObservers\)\s*Zotero\.Prefs\.unregisterObserver\(observer\);/,
  );
});

test("deleting or switching conversations forgets the search return target", () => {
  // Return to reading must never resurrect a conversation the reader deleted.
  for (const call of [
    /deleteSavedSession\(\{[^}]*\}\);\s*forgetSearchOrigin\(entry\.sessionId\)/g,
    /deleteAllSavedSessions\(\{[^}]*\}\);\s*forgetSearchOrigin\(\)/g,
    /startNewSessionDraft\(\{[^}]*\}\);\s*forgetSearchOrigin\(\)/g,
  ]) {
    assert.ok(readerPaneSource.match(call)?.length, String(call));
  }
  assert.equal(
    readerPaneSource.match(/deleteSavedSession\(/g)?.length,
    readerPaneSource.match(
      /deleteSavedSession\(\{[^}]*\}\);\s*forgetSearchOrigin/g,
    )?.length,
  );
  assert.match(readerPaneSource, /originMissing = !opened;/);
});

test("rendered headings, paragraphs and lists stack inside Zotero's XUL pane markup", (t) => {
  const markup = /bodyXHTML: `([\s\S]*?)`,/.exec(readerPaneSource)?.[1];
  assert.ok(markup);
  const { JSDOM } = createRequire(__filename)("jsdom");
  // Zotero parses bodyXHTML with XUL as the default namespace, and Gecko's
  // xul.css gives every XUL element `display: flex`. jsdom computes styles
  // for HTML elements only, so the first style element stands in for xul.css.
  const dom = new JSDOM(
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:html="http://www.w3.org/1999/xhtml">
      <head>
        <style>* { display: flex; }</style>
        <style><![CDATA[${paneStyleSource}]]></style>
      </head>
      <body>${markup}</body>
    </html>`,
    { contentType: "application/xhtml+xml" },
  );
  t.after(() => dom.window.close());
  for (const id of [
    "paper-mastery-question",
    "paper-mastery-feedback",
    "paper-mastery-report",
    "paper-pilot-critical-read",
    "chat-related-groups",
    "chat-related-review",
    "paper-pilot-session-history",
    "paper-pilot-run-state",
  ]) {
    const container = dom.window.document.getElementById(id);
    // The renderers show a container by clearing its inline display.
    container.style.display = "";
    const style = dom.window.getComputedStyle(container);
    assert.ok(
      style.display === "block" || style.flexDirection === "column",
      `${id} lays its blocks out as ${style.display} ${style.flexDirection}`,
    );
  }
});
