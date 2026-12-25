import type { ChatResponseLength } from "../message/chatTypes";
import type { ReaderActionName } from "../readerActionPrompt";

export const SLASH_COMMANDS = [
  "explain",
  "summarize",
  "translate",
  "critique",
  "draw",
] as const satisfies readonly ReaderActionName[];
export type SlashCommand = (typeof SLASH_COMMANDS)[number];

/** Returns the typed word of a bare `/word` draft, or undefined otherwise. */
export function parseSlashCommandInput(value: string): string | undefined {
  const match = /^\/([a-z]*)$/i.exec(value);
  return match ? match[1].toLowerCase() : undefined;
}

export function filterSlashCommands(
  typed: string,
  commands: readonly SlashCommand[] = SLASH_COMMANDS,
): SlashCommand[] {
  const prefix = typed.toLowerCase();
  return commands.filter((command) => command.startsWith(prefix));
}

export type SlashCommandSubmission =
  | { kind: "not_command" }
  | { kind: "pick"; command: SlashCommand }
  | { kind: "unknown"; typed: string };

/**
 * A bare `/word` draft is never sent as a question. It picks the highlighted
 * (first) matching command, or reports that no command matches.
 */
export function resolveSlashCommandSubmission(
  value: string,
): SlashCommandSubmission {
  const typed = parseSlashCommandInput(value);
  if (typed === undefined) return { kind: "not_command" };
  const [command] = filterSlashCommands(typed);
  return command ? { kind: "pick", command } : { kind: "unknown", typed };
}

export function formatUnknownSlashCommand(typed: string): string {
  const available = SLASH_COMMANDS.map((command) => `/${command}`).join(", ");
  return `Unknown command /${typed}. Available commands: ${available}.`;
}

export interface ChatSearchResult {
  sessionId: string;
  title: string;
  messageId: string;
  text: string;
  role: string;
}
const SEARCH_DEBOUNCE_MS = 250;

export function createChatTools(params: {
  doc: Document;
  input: HTMLTextAreaElement;
  getLength(): ChatResponseLength;
  onLength(value: ChatResponseLength): void;
  onAction(action: ReaderActionName): void;
  onSearch(
    query: string,
    scope: "current" | "saved",
  ): Promise<ChatSearchResult[]>;
  onResult(result: ChatSearchResult): Promise<void>;
  onSearchClose(): boolean | void | Promise<boolean | void>;
  onSummary(): Promise<void>;
  onStudy?(): void;
  onHideStudy?(): void;
  onReading?(summaryButton: HTMLButtonElement): void;
  /** Wait after the last keystroke before searching. Tests pass 0. */
  searchDelayMs?: number;
}) {
  const doc = params.doc;
  const root = doc.createElement("div");
  root.className = "pp-chat-tools";
  const bar = doc.createElement("div");
  bar.className = "pp-chat-tools__bar";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Chat controls");
  const button = (label: string, action: () => void) => {
    const el = doc.createElement("button");
    el.type = "button";
    el.className = "pp-btn pp-btn--ghost";
    el.textContent = label;
    el.addEventListener("click", action);
    return el;
  };
  const options = doc.createElement("div");
  options.className = "pp-chat-tools__bar pp-chat-options";
  options.setAttribute("role", "group");
  options.setAttribute("aria-label", "Chat options");
  const toggle = button("⋯", () => {
    setCommandsOpen(false);
    setOptionsOpen(options.hidden);
    if (!options.hidden) length.focus();
  });
  toggle.setAttribute("aria-label", "Chat options");
  toggle.title = "Response length, search and conversation details";
  function setOptionsOpen(open: boolean) {
    options.hidden = !open;
    root.setAttribute("data-options-open", String(open));
    toggle.setAttribute("aria-expanded", String(open));
  }
  setOptionsOpen(false);
  const commands = doc.createElement("div");
  commands.hidden = true;
  commands.className = "pp-chat-commands";
  commands.setAttribute("role", "group");
  commands.setAttribute("aria-label", "Paper actions");
  const setCommandsOpen = (open: boolean) => {
    if (open) setOptionsOpen(false);
    commands.hidden = !open;
    actionButton.setAttribute("aria-expanded", String(open));
  };
  const commandButtons = SLASH_COMMANDS.map((action) => {
    const el = button(action[0].toUpperCase() + action.slice(1), () => {
      setCommandsOpen(false);
      params.onAction(action);
    });
    el.setAttribute("data-command", action);
    return el;
  });
  commands.append(...commandButtons);
  /** Shows only matching commands and highlights the first one for Enter. */
  const showCommandMatches = (matches: readonly SlashCommand[]) => {
    let highlighted = false;
    SLASH_COMMANDS.forEach((command, index) => {
      const visible = matches.includes(command);
      commandButtons[index].hidden = !visible;
      commandButtons[index].setAttribute(
        "data-active",
        String(visible && !highlighted),
      );
      if (visible) highlighted = true;
    });
  };
  const focusHighlightedCommand = () =>
    commandButtons.find((el) => !el.hidden)?.focus();
  const actionButton = button("/ Actions", () => {
    showCommandMatches(SLASH_COMMANDS);
    setCommandsOpen(commands.hidden);
    if (!commands.hidden) focusHighlightedCommand();
  });
  actionButton.setAttribute("aria-expanded", "false");
  const length = doc.createElement("select");
  length.className = "pp-chat-length";
  length.setAttribute("aria-label", "Response length");
  length.title = "Response length";
  for (const value of ["short", "default", "detailed"] as const) {
    const option = doc.createElement("option");
    option.value = value;
    option.textContent = value[0].toUpperCase() + value.slice(1);
    length.append(option);
  }
  length.value = params.getLength();
  length.addEventListener("change", () =>
    params.onLength(length.value as ChatResponseLength),
  );
  const search = doc.createElement("div");
  search.hidden = true;
  search.className = "pp-chat-search";
  const query = doc.createElement("input");
  query.type = "search";
  query.placeholder = "Search this paper’s conversations";
  query.setAttribute("aria-label", "Search messages");
  const scope = doc.createElement("select");
  scope.setAttribute("aria-label", "Search scope");
  for (const [value, label] of [
    ["current", "This conversation"],
    ["saved", "Saved conversations"],
  ]) {
    const option = doc.createElement("option");
    option.value = value;
    option.textContent = label;
    scope.append(option);
  }
  const results = doc.createElement("div");
  results.className = "pp-chat-search__results";
  // The result list is not a live region: rebuilding it would announce
  // every result button. A short status reports the count instead.
  const resultStatus = doc.createElement("div");
  resultStatus.className = "pp-chat-search__status";
  resultStatus.setAttribute("role", "status");
  let searchRevision = 0;
  let disposed = false;
  let closingSearch = false;
  const ownsSearch = (revision: number) =>
    !disposed && revision === searchRevision && !search.hidden;
  const runSearch = async () => {
    const revision = ++searchRevision;
    let found: ChatSearchResult[];
    try {
      found = query.value.trim()
        ? await params.onSearch(query.value, scope.value as "current" | "saved")
        : [];
    } catch (error) {
      if (ownsSearch(revision)) {
        results.textContent = errorText(error);
        resultStatus.textContent = results.textContent;
      }
      return;
    }
    if (!ownsSearch(revision)) return;
    results.replaceChildren();
    resultStatus.textContent = found.length
      ? `${found.length} matching message${found.length === 1 ? "" : "s"}.`
      : query.value.trim()
        ? "No matching messages."
        : "";
    if (!found.length) {
      results.textContent = query.value.trim()
        ? "No matching messages."
        : "Search includes messages outside the visible history.";
      return;
    }
    for (const result of found.slice(0, 100)) {
      const title = scope.value === "saved" ? result.title.trim() : "";
      const role = result.role === "user" ? "Question" : "Answer";
      const prefix = title.length > 42 ? title.slice(0, 41) + "…" : title;
      results.append(
        button(
          [prefix, role, result.text.slice(0, 160)].filter(Boolean).join(" · "),
          () => {
            if (closingSearch || !ownsSearch(revision)) return;
            void params.onResult(result).catch((error) => {
              if (ownsSearch(revision)) results.textContent = errorText(error);
            });
          },
        ),
      );
    }
    if (found.length > 100)
      results.append(
        doc.createTextNode(
          `${found.length} results. Refine your search to show fewer.`,
        ),
      );
  };
  // Saved-conversation search reads every saved snapshot, so wait for a
  // pause in typing and skip a search identical to the previous one.
  const searchDelayMs = params.searchDelayMs ?? SEARCH_DEBOUNCE_MS;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSearchKey: string | undefined;
  const cancelPendingSearch = () => {
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = undefined;
    lastSearchKey = undefined;
  };
  const onSearchInput = () => {
    if (closingSearch) return;
    const key = `${scope.value}\u0000${query.value.trim()}`;
    if (key === lastSearchKey) return;
    lastSearchKey = key;
    // Invalidate stale matches now, including while the next query is debounced.
    searchRevision++;
    results.replaceChildren();
    resultStatus.textContent = "";
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = undefined;
    if (searchDelayMs <= 0 || !query.value.trim()) {
      void runSearch();
      return;
    }
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      void runSearch();
    }, searchDelayMs);
  };
  query.addEventListener("input", onSearchInput);
  scope.addEventListener("change", onSearchInput);
  const closeSearch = (after?: () => void) => {
    if (closingSearch) return;
    cancelPendingSearch();
    closingSearch = true;
    query.disabled = true;
    scope.disabled = true;
    search.setAttribute("aria-busy", "true");
    const revision = searchRevision;
    void Promise.resolve()
      .then(() => params.onSearchClose())
      .then((closed) => {
        if (disposed || search.hidden || closed === false) return;
        search.hidden = true;
        searchButton.setAttribute("aria-expanded", "false");
        searchRevision++;
        params.input.focus();
        after?.();
      })
      .catch((error) => {
        if (ownsSearch(revision)) results.textContent = errorText(error);
      })
      .finally(() => {
        closingSearch = false;
        query.disabled = false;
        scope.disabled = false;
        search.setAttribute("aria-busy", "false");
      });
  };
  search.append(
    query,
    scope,
    button("Return to reading", () => closeSearch()),
    results,
    resultStatus,
  );
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    }
  });
  const summary = button("Summarize chat", () => {
    summary.disabled = true;
    void params
      .onSummary()
      .catch((error) => {
        status.textContent = errorText(error);
      })
      .finally(() => {
        summary.disabled = false;
      });
  });
  summary.title =
    "Summarize this conversation as context for later questions. The summary is shown here and is not paper evidence.";
  // A message selected in a search result belongs to the visited chat.
  // Keep the search origin intact, so Search → Return can still restore it.
  function suspendSearch() {
    if (closingSearch) return false;
    if (!search.hidden) {
      cancelPendingSearch();
      search.hidden = true;
      searchButton.setAttribute("aria-expanded", "false");
      searchRevision++;
    }
    return true;
  }
  function openPanel(action: () => void) {
    setOptionsOpen(false);
    setCommandsOpen(false);
    root.querySelector?.(".pp-reading-panel")?.remove();
    if (search.hidden) action();
    else closeSearch(action);
  }
  function showReading() {
    openPanel(() => {
      params.onHideStudy?.();
      params.onReading?.(summary);
    });
  }
  const searchButton = button("Search", () => {
    setOptionsOpen(false);
    if (search.hidden) {
      params.onHideStudy?.();
      root.querySelector?.(".pp-reading-panel")?.remove();
      setCommandsOpen(false);
      search.hidden = false;
      searchButton.setAttribute("aria-expanded", "true");
      query.focus();
      onSearchInput();
    } else closeSearch();
  });
  searchButton.setAttribute("aria-expanded", "false");
  const reading = button("Resume", () => {
    setOptionsOpen(false);
    const panel = root.querySelector?.(".pp-reading-panel");
    if (panel) panel.remove();
    else showReading();
  });
  reading.title =
    "Return to the last question, reopen its PDF page or summarize the chat";
  reading.hidden = true;
  bar.append(actionButton);
  if (params.onStudy) {
    const study = button("Study", () => {
      setCommandsOpen(false);
      setOptionsOpen(false);
      params.onStudy?.();
    });
    study.title = "Reading map, glossary and review questions";
    bar.append(study);
  }
  bar.append(toggle);
  options.append(length, searchButton, params.onReading ? reading : summary);
  const status = doc.createElement("div");
  status.className = "pp-chat-context-status";
  status.setAttribute("role", "status");
  root.append(options, commands, search, status);
  const closeOptions = () => setOptionsOpen(false);
  const onInput = () => {
    closeOptions();
    const typed = parseSlashCommandInput(params.input.value);
    const matches = typed === undefined ? [] : filterSlashCommands(typed);
    showCommandMatches(matches);
    setCommandsOpen(matches.length > 0);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.isComposing && !options.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeOptions();
      toggle.focus();
      return;
    }
    if (commands.hidden) return;
    if (event.target === params.input && event.key === "ArrowDown") {
      event.preventDefault();
      focusHighlightedCommand();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setCommandsOpen(false);
      params.input.focus();
    }
  };
  root.addEventListener("keydown", onKey);
  bar.addEventListener("keydown", onKey);
  params.input.addEventListener("focus", closeOptions);
  params.input.addEventListener("input", onInput);
  params.input.addEventListener("keydown", onKey);
  return {
    root,
    bar,
    closeOptions,
    showReading,
    openPanel,
    suspendSearch,
    setReadingAvailable(available: boolean) {
      reading.hidden = !available;
    },
    setStatus(text: string) {
      status.textContent = text;
    },
    /**
     * Handles a bare `/word` draft on submit. Returns true when the draft was
     * a command attempt, so the caller must not send it as a question.
     */
    submitSlashCommand(): boolean {
      const submission = resolveSlashCommandSubmission(params.input.value);
      if (submission.kind === "not_command") return false;
      if (submission.kind === "unknown") {
        setCommandsOpen(false);
        status.textContent = formatUnknownSlashCommand(submission.typed);
        return true;
      }
      setCommandsOpen(false);
      params.onAction(submission.command);
      return true;
    },
    refresh() {
      length.value = params.getLength();
    },
    dispose() {
      disposed = true;
      cancelPendingSearch();
      searchRevision++;
      root.removeEventListener("keydown", onKey);
      bar.removeEventListener("keydown", onKey);
      params.input.removeEventListener("focus", closeOptions);
      params.input.removeEventListener("input", onInput);
      params.input.removeEventListener("keydown", onKey);
    },
  };
}

/** A thrown Error shows its message without the "Error: " prefix. */
function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Inline review surface. Writes happen only through its explicit final button. */
export function showChatReviewPanel(params: {
  mount: HTMLElement;
  title: string;
  body: string;
  fields?: HTMLElement[];
  /** Omit both to show a read-only panel with only Close. */
  confirmLabel?: string;
  onConfirm?(): Promise<string | void>;
  /** False leaves focus where it is, for a panel that opens on its own. */
  focus?: boolean;
  /** Receives focus when the panel closes, such as the composer. */
  returnFocus?: HTMLElement;
}) {
  const readOnly = !params.confirmLabel || !params.onConfirm;
  const kind = readOnly ? "info" : "confirm";
  // A read-only panel that opens later (a finished summary) must not
  // discard a panel the reader is still editing; it replaces only its kind.
  const existing = Array.from(
    params.mount.querySelectorAll(".pp-chat-review"),
  ) as HTMLElement[];
  for (const previous of existing) {
    if (!readOnly || previous.dataset.reviewKind === "info") previous.remove();
  }
  const doc = params.mount.ownerDocument;
  const panel = doc.createElement("section");
  panel.className = "pp-chat-review";
  panel.dataset.reviewKind = kind;
  panel.setAttribute("aria-label", params.title);
  const title = doc.createElement("strong");
  title.textContent = params.title;
  const body = doc.createElement("div");
  body.className = "pp-chat-review__body";
  body.textContent = params.body;
  const status = doc.createElement("div");
  status.setAttribute("role", "status");
  const cancel = doc.createElement("button");
  cancel.type = "button";
  cancel.className = "pp-btn pp-btn--ghost";
  cancel.textContent = "Close";
  const closePanel = () => {
    const hadFocus = panel.contains?.(doc.activeElement ?? null) ?? false;
    panel.remove();
    if (hadFocus) params.returnFocus?.focus();
  };
  cancel.addEventListener("click", closePanel);
  panel.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closePanel();
  });
  const onConfirm = params.onConfirm;
  if (!params.confirmLabel || !onConfirm) {
    panel.append(title, body, ...(params.fields ?? []), cancel, status);
    params.mount.append(panel);
    if (params.focus !== false) cancel.focus();
    return panel;
  }
  const confirm = doc.createElement("button");
  confirm.type = "button";
  confirm.className = "pp-btn pp-btn--primary";
  confirm.textContent = params.confirmLabel;
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    try {
      status.textContent = (await onConfirm()) || "Saved.";
    } catch (error) {
      status.textContent = errorText(error);
      confirm.disabled = false;
    }
  });
  panel.append(title, body, ...(params.fields ?? []), confirm, cancel, status);
  params.mount.append(panel);
  if (params.focus !== false) confirm.focus();
  return panel;
}
