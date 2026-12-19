import { readingPreset } from "../ui/reading";
import { readerLabel } from "../ui/readerLocale";
import {
  assertRequestContextCurrent,
  matchesRequestContentFingerprint,
  readRequestPaperContent,
  type RequestContextSnapshot,
} from "../context/requestContext";
import { openChatCitation } from "../message/chatCitations";
import { messageStore } from "../message/messageStore";
import type { MessageRecord } from "../message/types";
import { buildReaderActionQuestion } from "../readerActionPrompt";
import { studyContext, studyDraft } from "./draft";
import { buildPaperMap } from "./map";
import { studyControls, short } from "./controls";
import { studyNotebook, type StudyAnchor, type StudyNote } from "./notes";

export type StudyTab = "map" | StudyNote["kind"];

interface PanelOptions {
  mount: HTMLElement;
  tab: StudyTab;
  ko: boolean;
  getContext(): Promise<RequestContextSnapshot>;
  sessionId: string;
  isCurrent(): boolean;
  input: HTMLElement;
  onAnswer(sessionId: string, messageId: string): void | Promise<unknown>;
  onAsk(
    question: string,
    context: RequestContextSnapshot,
  ): void | Promise<unknown>;
  message?: MessageRecord;
  question?: MessageRecord;
}

export function showStudyPanel(options: PanelOptions) {
  const { mount, sessionId, ko } = options;
  const { t, element, muted, actions, page, editor } = studyControls(
    mount.ownerDocument,
    ko,
  );
  const panel = element("section", "pp-chat-review pp-study");
  panel.setAttribute("aria-label", t("Study this PDF", "PDF 읽기 도구"));
  const tabs = element("div", "pp-study-tabs");
  const status = element("div", "pp-study-status");
  status.setAttribute("role", "status");
  const body = element("div", "pp-study-body");
  panel.append(tabs, status, body);
  mount.replaceChildren(panel);
  const active = () => panel.parentElement === mount && options.isCurrent();
  let version = 0;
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
      error instanceof Error
        ? error.message
        : t("Could not complete the action.", "작업을 완료할 수 없습니다.");
  };
  function button(label: string, action: () => unknown, primary = false) {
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
      status.textContent = "";
      node.setAttribute("aria-busy", "true");
      try {
        await action();
      } catch (error) {
        if (active() && token === version) report(error);
      } finally {
        node.removeAttribute("aria-busy");
      }
    });
    return node;
  }

  const close = () => {
    if (
      hasEdits() &&
      !mount.ownerDocument.defaultView?.confirm(
        t("Discard unsaved changes?", "저장하지 않은 변경 사항을 버릴까요?"),
      )
    )
      return;
    delete panel.dataset.editing;
    panel.remove();
    options.input.focus();
  };
  const names = {
    map: t("Map", "지도"),
    glossary: t("Glossary", "용어집"),
    review: t("Review", "다시 보기"),
  };
  const controls = (Object.keys(names) as StudyTab[]).map((tab) => {
    const control = button(names[tab], () => void open(tab));
    tabs.append(control);
    return { tab, control };
  });
  const dismiss = button("×", close);
  dismiss.setAttribute("aria-label", t("Close", "닫기"));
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
    status.textContent =
      tab === "map"
        ? t("Reading PDF text…", "PDF 원문을 읽는 중…")
        : t("Loading…", "불러오는 중…");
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
          throw new Error(
            t(
              "The active PDF changed. Reopen this panel.",
              "PDF가 변경되었습니다. 패널을 다시 열어 주세요.",
            ),
          );
        return fresh;
      }
      async function contextAction(action: () => unknown) {
        if (await livePDF()) await action();
      }
      function reference(row: HTMLElement, anchor: StudyAnchor) {
        const { pageIndex, excerpt } = anchor;
        if (pageIndex !== undefined) {
          row.append(
            button(page(anchor), async () => {
              await assertRequestContextCurrent(snapshot);
              if (current() && (await livePDF()))
                await Zotero.Reader.open(snapshot.attachmentID, { pageIndex });
            }),
          );
        } else if (excerpt) {
          row.append(
            button(t("Find in PDF", "PDF에서 찾기"), () =>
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
                      contextAction(() => Zotero.Reader.open(id, location)),
                  },
                },
              ),
            ),
          );
        }
      }
      function ask(label: string, question: string, anchor: StudyAnchor) {
        return button(label, () =>
          contextAction(() =>
            options.onAsk(question, studyContext(snapshot, anchor)),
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
          t("Trace argument", "논리 전개 보기"),
          t(
            "Trace the paper’s argument from the research question through the method and key equations to the results, figures and tables. What does the evidence support, under what conditions and with what limitations? Separate the authors’ claims from your interpretation. Cite exact PDF passages where possible and flag missing evidence.",
            "이 논문의 연구 문제에서 방법과 핵심 수식을 거쳐 결과와 그림·표로 이어지는 논리를 설명해 주세요. 어떤 조건과 범위에서 근거가 주장을 뒷받침하며 한계는 무엇인가요? 저자의 주장과 해석을 구분하고, 가능하면 PDF 원문을 정확히 인용해 근거가 부족한 부분도 알려 주세요.",
          ),
          { excerpt: "" },
        );
        traceArgument.title = t(
          "Ask AI about the whole PDF",
          "논문 전체에 대해 AI에게 질문하기",
        );
        if (!entries.length) {
          body.append(
            muted(
              t(
                "No headings, captions or numbered equations found in the PDF text.",
                "PDF 원문에서 제목, 캡션, 번호가 있는 수식을 찾지 못했습니다.",
              ),
            ),
            traceArgument,
          );
          return;
        }
        const kinds = [
          ["", t("All", "전체")],
          ["section", t("Sections", "본문")],
          ["caption", t("Figures & tables", "그림·표")],
          ["equation", t("Equations", "수식")],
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
                ? t("Equation ", "수식 ") + entry.title
                : entry.kind === "caption"
                  ? entry.excerpt
                  : entry.title;
            const { details, row } = card(title, entry);
            row.append(
              ask(
                t("Explain", "해설"),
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
              ? t(
                  "Partial map from extracted text.",
                  "추출 원문 일부만 표시합니다.",
                )
              : t(
                  "From extracted text. Some locations may be missing.",
                  "추출 원문 기준으로 일부 항목이 누락될 수 있습니다.",
                ),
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
        ? t("Saved locally for this PDF.", "이 PDF에만 로컬 저장됩니다.")
        : t(
            "Temporary only. These notes disappear when Zotero restarts.",
            "임시 보관 중입니다. Zotero를 다시 시작하면 사라집니다.",
          );
      const search = element("input");
      search.type = "search";
      search.placeholder = t("Search", "검색");
      search.setAttribute("aria-label", names[tab] + " " + search.placeholder);
      const list = element("div", "pp-study-list");
      search.addEventListener("input", () => renderList());
      const add = button(
        tab === "glossary" ? t("+ Term", "+ 용어") : t("+ Question", "+ 질문"),
        async () => {
          const fresh = await livePDF();
          if (!fresh) return;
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
        if (!current()) return;
        if (!previous) search.value = "";
        browse(next?.id);
        if (!next) add.focus();
        status.textContent = next
          ? book.persistent
            ? t("Saved", "저장됨")
            : t("Kept until restart", "재시작 전까지 임시 보관됨")
          : t("Removed", "삭제됨");
      }

      function reviewTitle(note: Extract<StudyNote, { kind: "review" }>) {
        const action = readingPreset(note.question);
        if (!action || !note.anchor.excerpt) return note.question;
        return readerLabel(action) + " · " + short(note.anchor.excerpt, 48);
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
                ? t("No matches.", "검색 결과가 없습니다.")
                : tab === "review"
                  ? t(
                      "Save a question here or from a chat answer.",
                      "여기에서 직접 질문을 추가하거나 채팅 답변에서 저장하세요.",
                    )
                  : t(
                      "Select a term or save it from a chat answer. Add separate entries for different meanings.",
                      "용어를 선택하거나 답변에서 저장하세요. 뜻이 다르면 따로 추가할 수 있습니다.",
                    ),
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
              button(t("Answer", "이전 답변"), () =>
                contextAction(() =>
                  options.onAnswer(answer.sessionId, answer.messageId),
                ),
              ),
            );
          if (note.kind === "review") {
            row.append(
              ask(t("Ask", "질문하기"), note.question, note.anchor),
              button(
                note.resolved ? t("Reopen", "다시 열기") : t("Resolve", "해결"),
                () => update(note, { ...note, resolved: !note.resolved }),
              ),
            );
          } else {
            row.append(
              ask(
                t("Trace", "개념 추적"),
                note.term === note.anchor.excerpt
                  ? buildReaderActionQuestion("trace-concept").question
                  : t(
                      "Find the definition and distinct uses of this term in the paper. Cite the passages.",
                      "논문에서 다음 용어의 정의와 서로 다른 용례를 찾아 원문을 인용해 주세요.",
                    ) +
                      " " +
                      note.term,
                note.anchor,
              ),
            );
          }
          const remove = button(t("Remove", "삭제"), () => {
            const confirm = button(t("Confirm removal", "삭제 확인"), () =>
              update(note),
            );
            const cancel = button(t("Cancel", "취소"), () => {
              confirm.replaceWith(remove);
              cancel.remove();
              remove.focus();
            });
            remove.replaceWith(confirm, cancel);
            cancel.focus();
          });
          row.append(
            button(t("Edit", "편집"), () =>
              edit({ note, anchors: [note.anchor] }, note),
            ),
            remove,
          );
          list.append(details);
          if (note.id === focusId) {
            details.open = true;
            details.querySelector("summary")?.focus();
          }
        }
      }

      function edit(
        draft: ReturnType<typeof studyDraft>,
        previous?: StudyNote,
      ) {
        panel.dataset.editing = "true";
        controls.forEach(({ control }) => (control.disabled = true));
        body.replaceChildren(muted(privacy));
        const { note } = draft;
        if (fromChat && !previous && note.kind === "glossary" && note.meaning) {
          body.append(
            muted(
              t(
                "Check the AI draft before saving.",
                "AI가 작성한 초안을 확인한 뒤 저장하세요.",
              ),
            ),
          );
        }
        const form = editor(draft);
        hasEdits = form.hasEdits;
        const row = actions();
        row.append(
          button(
            book.persistent
              ? t("Save", "저장")
              : t("Keep for now", "임시 보관"),
            () => {
              const next = form.value();
              if (
                next.kind === "glossary"
                  ? !next.term || !next.meaning
                  : !next.question
              ) {
                status.textContent =
                  tab === "glossary"
                    ? t(
                        "Enter both the term and its meaning.",
                        "용어와 뜻을 모두 입력하세요.",
                      )
                    : t("Enter a question.", "질문을 입력하세요.");
                return;
              }
              return update(previous, next);
            },
            true,
          ),
          button(t("Cancel", "취소"), () => {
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
