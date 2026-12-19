import { limits, type StudyAnchor, type StudyNote } from "./notes";
import type { studyDraft } from "./draft";

export function short(value: string, max = 80) {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max) + "…" : clean;
}

export function studyControls(doc: Document, ko: boolean) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = "",
    text = "",
  ) {
    const node = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      tag,
    ) as HTMLElementTagNameMap[K];
    node.className = className;
    node.textContent = text;
    return node;
  }
  const muted = (value: string) => element("div", "pp-study-muted", value);
  const actions = () => element("div", "pp-study-actions");
  const page = ({ pageIndex, pageLabel }: StudyAnchor) => {
    const label =
      pageLabel || (pageIndex === undefined ? "" : String(pageIndex + 1));
    return label && t("p. " + label, label + "쪽");
  };

  // Read values from the form, keeping the saved note immutable even when
  // the reader changes the linked passage, cancels or hides the editor.
  function editor({ note, anchors }: ReturnType<typeof studyDraft>) {
    const fields: HTMLElement[] = [];
    function field(name: string, control: HTMLElement) {
      const label = element("label", "pp-study-field", name);
      label.append(control);
      fields.push(label);
    }
    const main = element("textarea");
    main.rows = 3;
    const term = element("input");
    const shape = element("input");
    if (note.kind === "glossary") {
      term.value = note.term;
      term.maxLength = limits.term;
      field(t("Term or symbol", "용어·기호"), term);
      main.value = note.meaning;
      main.maxLength = limits.meaning;
      field(t("Meaning here", "이 논문에서의 뜻"), main);
      shape.value = note.shape;
      shape.maxLength = limits.shape;
      field(t("Shape, if known", "차원·형상 (선택)"), shape);
    } else {
      main.value = note.question;
      main.maxLength = limits.question;
      field(t("Question to revisit", "다시 볼 질문"), main);
    }
    const preview = element("div", "pp-study-preview");
    const select = element("select");
    const selected = () => anchors[select.selectedIndex] ?? note.anchor;
    if (anchors.length > 1) {
      for (const anchor of anchors) {
        select.append(
          element(
            "option",
            "",
            [page(anchor), short(anchor.excerpt, 42)]
              .filter(Boolean)
              .join(" · ") || t("Whole PDF", "논문 전체"),
          ),
        );
      }
      field(t("Link a passage", "연결할 구절"), select);
      select.addEventListener("change", () => {
        preview.textContent = selected().excerpt;
      });
    }
    preview.textContent =
      anchors.length > 1
        ? selected().excerpt
        : [page(note.anchor), note.anchor.excerpt].filter(Boolean).join(" · ");
    if (preview.textContent || anchors.length > 1) fields.push(preview);
    const value = (): StudyNote => {
      const anchor = selected();
      return note.kind === "glossary"
        ? {
            ...note,
            anchor,
            term: term.value.trim(),
            shape: shape.value.trim(),
            meaning: main.value.trim(),
          }
        : { ...note, anchor, question: main.value.trim() };
    };
    const original = JSON.stringify(value());
    return {
      fields,
      value,
      hasEdits: () => JSON.stringify(value()) !== original,
      focus: () => (note.kind === "glossary" ? term : main).focus(),
    };
  }
  return { t, element, muted, actions, page, editor };
}
