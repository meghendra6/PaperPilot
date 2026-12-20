import { readingPreset } from "../ui/reading";
import {
  assertRequestContextCurrent,
  matchesRequestContentFingerprint,
  readRequestPaperContent,
  type RequestContextSnapshot,
} from "../context/requestContext";
import { openChatCitation } from "../message/chatCitations";
import { messageStore } from "../message/messageStore";
import type { MessageRecord } from "../message/types";
import {
  buildReaderActionQuestion,
  MATH_WALKTHROUGH,
} from "../readerActionPrompt";
import { studyContext, studyDraft } from "./draft";
import { buildPaperMap } from "./map";
import { studyControls, short } from "./controls";
import { studyNotebook, type StudyAnchor, type StudyNote } from "./notes";

export type StudyTab = "map" | StudyNote["kind"];

interface PanelOptions {
  mount: HTMLElement;
  tab: StudyTab;
  getContext(): Promise<RequestContextSnapshot>;
  sessionId: string;
  isCurrent(): boolean;
  input: HTMLElement;
  onAnswer(
    sessionId: string,
    messageId: string,
    stillRequested: () => boolean,
  ): void | Promise<unknown>;
  onAsk(
    question: string,
    context: RequestContextSnapshot,
    stillRequested: () => boolean,
  ): void | Promise<unknown>;
  message?: MessageRecord;
  question?: MessageRecord;
}

export function showStudyPanel(options: PanelOptions) {
  const { mount, sessionId } = options;
  const { element, muted, actions, page, editor } = studyControls(
    mount.ownerDocument,
  );
  const panel = element("section", "pp-chat-review pp-study");
  panel.setAttribute("aria-label", "Study this PDF");
  const tabs = element("div", "pp-study-tabs");
  const status = element("div", "pp-study-status");
  status.setAttribute("role", "status");
  const body = element("div", "pp-study-body");
  panel.append(tabs, status, body);
  mount.replaceChildren(panel);
  const ownsPanel = () => panel.parentElement === mount && options.isCurrent();
  const active = () => !mount.hidden && ownsPanel();
  let version = 0;
  let latestAction = 0;
  let saving = false;
  let hasEdits = () => false;
  let mapRequest:
    | { key: string; result: Promise<ReturnType<typeof buildPaperMap>> }
    | undefined;
  function loadMap(snapshot: RequestContextSnapshot) {
    const key = JSON.stringify([
      snapshot.sourceID,
      snapshot.contentFingerprint,
    ]);
    if (mapRequest?.key === key) return mapRequest.result;
    const result = readRequestPaperContent(snapshot).then(({ content }) =>
      buildPaperMap(content),
    );
    mapRequest = { key, result };
    void result.catch(() => {
      if (mapRequest?.result === result) mapRequest = undefined;
    });
    return result;
  }
  const report = (error: unknown) => {
    status.textContent =
      error instanceof Error ? error.message : "Could not complete the action.";
  };
  function button(
    label: string,
    action: (stillRequested: () => boolean) => unknown,
    primary = false,
  ) {
    const node = element(
      "button",
      primary ? "pp-btn pp-btn--primary" : "pp-btn pp-btn--ghost",
      label,
    );
    node.type = "button";
    node.addEventListener("click", async () => {
      if (
        saving ||
        !active() ||
        !panel.contains(node) ||
        node.getAttribute("aria-busy") === "true"
      )
        return;
      const token = version;
      // PDF lookups can finish after an edit replaces the list. A later
      // click supersedes a pending lookup even if it reuses the same button.
      const request = ++latestAction;
      const stillRequested = () =>
        request === latestAction &&
        token === version &&
        active() &&
        panel.contains(node);
      status.textContent = "";
      node.setAttribute("aria-busy", "true");
      try {
        await action(stillRequested);
      } catch (error) {
        if (stillRequested()) report(error);
      } finally {
        node.removeAttribute("aria-busy");
      }
    });
    return node;
  }

  const close = () => {
    if (
      hasEdits() &&
      !mount.ownerDocument.defaultView?.confirm("Discard unsaved changes?")
    )
      return;
    delete panel.dataset.editing;
    panel.remove();
    options.input.focus();
  };
  const names = {
    map: "Map",
    glossary: "Glossary",
    review: "Review",
  };
  const controls = (Object.keys(names) as StudyTab[]).map((tab) => {
    const control = button(names[tab], () => void open(tab));
    tabs.append(control);
    return { tab, control };
  });
  const dismiss = button("×", close);
  dismiss.setAttribute("aria-label", "Close");
  tabs.append(dismiss);
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!saving) close();
  });

  // Only build the map if explicitly requested. Switching tabs or opening a
  // different pane invalidates any unfinished read or page jump.
  async function open(tab: StudyTab, fromChat = false) {
    const token = ++version;
    const current = () => token === version && active();
    body.replaceChildren();
    status.textContent = tab === "map" ? "Reading PDF text…" : "Loading…";
    for (const entry of controls) {
      entry.control.disabled = false;
      entry.control.setAttribute("aria-pressed", String(entry.tab === tab));
    }
    try {
      const snapshot = await options.getContext();
      if (!current()) return;
      const notebook = tab === "map" ? undefined : studyNotebook(snapshot);
      // The active attachment can change without changing this paper's
      // conversation. Compare it, but use its selection only for a new note.
      async function livePDF() {
        const fresh = await options.getContext();
        if (!current()) return;
        notebook?.check();
        if (
          fresh.sourceID !== snapshot.sourceID ||
          fresh.attachmentID !== snapshot.attachmentID ||
          !matchesRequestContentFingerprint(
            fresh.contentFingerprint,
            snapshot.contentFingerprint,
          )
        )
          throw new Error("The active PDF changed. Reopen this panel.");
        return fresh;
      }
      async function contextAction(
        stillRequested: () => boolean,
        action: () => unknown,
      ) {
        if ((await livePDF()) && stillRequested()) await action();
      }
      function reference(row: HTMLElement, anchor: StudyAnchor) {
        const { pageIndex, excerpt } = anchor;
        if (pageIndex !== undefined) {
          row.append(
            button(page(anchor), async (stillRequested) => {
              await assertRequestContextCurrent(snapshot);
              if (stillRequested())
                await contextAction(stillRequested, () =>
                  Zotero.Reader.open(snapshot.attachmentID, { pageIndex }),
                );
            }),
          );
        } else if (excerpt) {
          row.append(
            button("Find in PDF", (stillRequested) =>
              openChatCitation(
                {
                  id: "study",
                  quote: excerpt,
                  status: "unverified",
                  sourceID: snapshot.sourceID,
                  sourceFingerprint: snapshot.contentFingerprint,
                },
                snapshot,
                {
                  navigation: {
                    openReader: (id, location) =>
                      contextAction(stillRequested, () =>
                        Zotero.Reader.open(id, location),
                      ),
                  },
                },
              ),
            ),
          );
        }
      }
      function ask(label: string, question: string, anchor: StudyAnchor) {
        return button(label, (stillRequested) =>
          contextAction(stillRequested, () =>
            options.onAsk(
              question,
              studyContext(snapshot, anchor),
              stillRequested,
            ),
          ),
        );
      }
      function card(title: string, anchor: StudyAnchor, extra?: HTMLElement) {
        const details = element("details", "pp-study-item");
        const label = [short(title), tab !== "map" && page(anchor)]
          .filter(Boolean)
          .join(" · ");
        details.append(element("summary", "", label));
        if (extra) details.append(extra);
        if (anchor.excerpt)
          details.append(element("div", "pp-study-preview", anchor.excerpt));
        const row = actions();
        if (tab !== "map" || anchor.pageIndex === undefined)
          reference(row, anchor);
        details.append(row);
        return { details, row };
      }
      if (tab === "map" || !notebook) {
        const { entries, truncated } = await loadMap(snapshot);
        if (!current() || !(await livePDF())) return;
        status.textContent = "";
        const traceArgument = ask(
          "Trace argument",
          "Trace the paper’s argument from the research question through the method and key equations to the results, figures and tables. What does the evidence support, under what conditions and with what limitations? Separate the authors’ claims from your interpretation. Cite exact PDF passages where possible and flag missing evidence.",
          { excerpt: "" },
        );
        traceArgument.title = "Ask AI about the whole PDF";
        if (!entries.length) {
          body.append(
            muted(
              "No headings, captions or numbered equations found in the PDF text.",
            ),
            traceArgument,
          );
          return;
        }
        const kinds = [
          ["", "All"],
          ["section", "Sections"],
          ["caption", "Figures & tables"],
          ["equation", "Equations"],
        ];
        const group = actions();
        const list = element("div", "pp-study-list");
        const show = (kind: string) => {
          Array.from(group.children).forEach((node) =>
            node.setAttribute(
              "aria-pressed",
              String((node as HTMLElement).dataset.kind === kind),
            ),
          );
          list.replaceChildren();
          for (const entry of entries) {
            if (kind && entry.kind !== kind) continue;
            const title =
              entry.kind === "equation"
                ? "Equation " + entry.title
                : entry.kind === "caption"
                  ? entry.excerpt
                  : entry.title;
            const { details, row } = card(title, entry);
            row.append(
              entry.kind === "equation"
                ? ask("Math", MATH_WALKTHROUGH, entry)
                : ask(
                    "Explain",
                    buildReaderActionQuestion("explain").question,
                    entry,
                  ),
            );
            const link = element("div", "pp-study-map-row");
            link.append(details);
            if (entry.pageIndex !== undefined) reference(link, entry);
            list.append(link);
          }
        };
        for (const [kind, label] of kinds) {
          const count = kind
            ? entries.filter((entry) => entry.kind === kind).length
            : entries.length;
          if (!count) continue;
          const filter = button(label + " " + count, () => show(kind));
          filter.dataset.kind = kind;
          group.append(filter);
        }
        body.append(
          muted(
            truncated
              ? "Partial map from extracted text."
              : "From extracted text. Some locations may be missing.",
          ),
          group,
          traceArgument,
          list,
        );
        show("");
        return;
      }

      const book = notebook;
      let notes = await book.read();
      if (!current() || !(await livePDF())) return;
      status.textContent = "";
      const privacy = book.persistent
        ? "Saved locally for this PDF."
        : "Temporary only. These notes disappear when Zotero restarts.";
      const search = element("input");
      search.type = "search";
      search.placeholder = "Search";
      search.setAttribute("aria-label", names[tab] + " " + search.placeholder);
      const list = element("div", "pp-study-list");
      search.addEventListener("input", () => {
        try {
          book.check();
          renderList();
        } catch (error) {
          list.replaceChildren();
          report(error);
        }
      });
      const add = button(
        tab === "glossary" ? "+ Term" : "+ Question",
        async (stillRequested) => {
          const fresh = await livePDF();
          if (!fresh || !stillRequested()) return;
          edit(
            studyDraft({
              context: fresh,
              sessionId,
              tab,
              persistent: book.persistent,
            }),
          );
        },
      );
      function browse(focusId?: string) {
        delete panel.dataset.editing;
        hasEdits = () => false;
        controls.forEach(({ control }) => (control.disabled = false));
        const header = actions();
        header.append(add, search);
        body.replaceChildren(header, list);
        if (!book.persistent) body.prepend(muted(privacy));
        renderList(focusId);
      }

      async function update(previous: StudyNote | undefined, next?: StudyNote) {
        saving = true;
        body.inert = true;
        try {
          if (!(await livePDF())) return;
          notes = await book.change(previous, next, current);
        } finally {
          saving = false;
          body.inert = false;
        }
        // A write may finish after chat hides this editor. Retire the saved
        // draft so reopening Study cannot add the same note twice.
        if (token !== version || !ownsPanel()) return;
        if (!previous) search.value = "";
        browse(next?.id);
        if (!next && !mount.hidden) add.focus();
        status.textContent = next
          ? book.persistent
            ? "Saved"
            : "Kept until restart"
          : "Removed";
      }

      function reviewTitle(note: Extract<StudyNote, { kind: "review" }>) {
        const action = readingPreset(note.question);
        if (!action || !note.anchor.excerpt) return note.question;
        return action + " · " + short(note.anchor.excerpt, 48);
      }
      function renderList(focusId?: string) {
        const query = search.value.toLowerCase().trim();
        list.replaceChildren();
        const matches = notes.filter(
          (note) =>
            note.kind === tab &&
            [
              note.anchor.excerpt,
              page(note.anchor),
              ...(note.kind === "glossary"
                ? [note.term, note.shape, note.meaning]
                : [note.question, reviewTitle(note)]),
            ]
              .join(" ")
              .toLowerCase()
              .includes(query),
        );
        if (query && focusId && !matches.some((note) => note.id === focusId)) {
          search.value = "";
          renderList(focusId);
          return;
        }
        matches.sort((a, b) =>
          a.kind === "review" && b.kind === "review"
            ? Number(a.resolved) - Number(b.resolved)
            : a.kind === "glossary" && b.kind === "glossary"
              ? a.term.localeCompare(b.term)
              : 0,
        );
        if (!matches.length)
          list.append(
            muted(
              query
                ? "No matches."
                : tab === "review"
                  ? "Save a question here or from a chat answer."
                  : "Select a term or save it from a chat answer. Add separate entries for different meanings.",
            ),
          );
        const senses = new Map<string, number>();
        for (const note of matches) {
          if (note.kind === "glossary")
            senses.set(note.term, (senses.get(note.term) ?? 0) + 1);
        }
        for (const note of matches) {
          const info = element("div");
          if (note.kind === "glossary") {
            if (note.shape) info.append(element("code", "", note.shape));
            info.append(element("div", "", note.meaning));
          } else if (!readingPreset(note.question) && note.question.length > 80)
            info.append(element("div", "", note.question));
          const title =
            note.kind === "glossary"
              ? (senses.get(note.term) ?? 0) > 1
                ? note.term + " · " + short(note.meaning, 36)
                : note.term
              : (note.resolved ? "✓ " : "") + reviewTitle(note);
          const { details, row } = card(
            title,
            note.anchor,
            info.childNodes.length ? info : undefined,
          );
          const answer = note.answer;
          if (answer && book.persistent)
            row.append(
              button("Answer", (stillRequested) =>
                contextAction(stillRequested, () =>
                  options.onAnswer(
                    answer.sessionId,
                    answer.messageId,
                    stillRequested,
                  ),
                ),
              ),
            );
          if (note.kind === "review") {
            row.append(
              ask("Ask", note.question, note.anchor),
              button(note.resolved ? "Reopen" : "Resolve", () =>
                update(note, { ...note, resolved: !note.resolved }),
              ),
            );
          } else {
            row.append(
              ask(
                "Trace",
                note.term === note.anchor.excerpt
                  ? buildReaderActionQuestion("trace-concept").question
                  : "Find the definition and distinct uses of this term in the paper. Cite the passages." +
                      " " +
                      note.term,
                note.anchor,
              ),
            );
          }
          const remove = button("Remove", () => {
            const confirm = button("Confirm removal", () => update(note));
            const cancel = button("Cancel", () => {
              confirm.replaceWith(remove);
              cancel.remove();
              remove.focus();
            });
            remove.replaceWith(confirm, cancel);
            cancel.focus();
          });
          row.append(
            button("Edit", () => edit({ note, anchors: [note.anchor] }, note)),
            remove,
          );
          list.append(details);
          if (note.id === focusId) {
            details.open = true;
            if (!mount.hidden) details.querySelector("summary")?.focus();
          }
        }
      }

      function edit(
        draft: ReturnType<typeof studyDraft>,
        previous?: StudyNote,
      ) {
        book.check();
        panel.dataset.editing = "true";
        controls.forEach(({ control }) => (control.disabled = true));
        body.replaceChildren(muted(privacy));
        const { note } = draft;
        if (fromChat && !previous && note.kind === "glossary" && note.meaning) {
          body.append(muted("Check the AI draft before saving."));
        }
        const form = editor(draft);
        hasEdits = form.hasEdits;
        const row = actions();
        row.append(
          button(
            book.persistent ? "Save" : "Keep for now",
            () => {
              const next = form.value();
              if (
                next.kind === "glossary"
                  ? !next.term || !next.meaning
                  : !next.question
              ) {
                status.textContent =
                  tab === "glossary"
                    ? "Enter both the term and its meaning."
                    : "Enter a question.";
                return;
              }
              return update(previous, next);
            },
            true,
          ),
          button("Cancel", () => {
            browse();
            add.focus();
          }),
        );
        body.append(...form.fields, row);
        form.focus();
      }

      if (fromChat && options.message) {
        const { message } = options;
        const answer =
          message.role === "user" && message.turnId
            ? messageStore
                .list(sessionId)
                .filter(
                  (record) =>
                    record.turnId === message.turnId &&
                    record.role === "assistant" &&
                    record.status === "done",
                )
                .at(-1)
            : undefined;
        edit(
          studyDraft({
            context: snapshot,
            sessionId,
            tab,
            message: answer ?? message,
            question: answer ? message : options.question,
            persistent: book.persistent,
          }),
        );
      } else browse();
    } catch (error) {
      if (current()) report(error);
    }
  }
  controls.find((entry) => entry.tab === options.tab)?.control.focus();
  void open(options.tab, Boolean(options.message));
  return panel;
}
