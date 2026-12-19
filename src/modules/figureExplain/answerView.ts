import { renderChatDrawing } from "../components/chatDrawing";
import { setMathText } from "../components/markdownRenderer";
import { parseChatDrawing } from "../message/chatDrawing";
import { chatCitationLabel, openChatCitation } from "../message/chatCitations";
import { tr } from "../ui/readerLocale";
import type { FigureEvidenceBasis } from "./types";
import type { FigureExplainResult } from "./workflow";

const HTML_NS = "http://www.w3.org/1999/xhtml";
function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
  node.textContent = text;
  node.className = className;
  return node;
}

export { element as figureElement };

function mathText(
  doc: Document,
  tag: "p" | "li" | "div",
  text: string,
  className = "",
) {
  const node = element(doc, tag, "", className);
  setMathText(node, text);
  return node;
}

function renderList(doc: Document, items: readonly string[], ordered = false) {
  const list = element(doc, ordered ? "ol" : "ul");
  for (const item of items) list.append(mathText(doc, "li", item));
  return list;
}

function renderSection(doc: Document, heading: string, content: Node) {
  const section = element(doc, "section");
  section.append(element(doc, "h3", heading), content);
  return section;
}

function passage(
  doc: Document,
  evidence: FigureExplainResult["evidence"],
  index: number,
) {
  const citation = evidence?.byPoint.get(index);
  if (
    !evidence ||
    citation?.status !== "verified" ||
    citation.pageIndex === undefined
  )
    return element(
      doc,
      "span",
      tr(
        citation ? chatCitationLabel(citation) : "Location unverified",
        citation?.status === "stale"
          ? "원문 변경됨"
          : citation?.status === "source-unavailable"
            ? "PDF 사용 불가"
            : "위치 미확인",
      ),
      "figure-passage",
    );
  const label = tr(
    `PDF p. ${citation.pageIndex + 1}`,
    `PDF ${citation.pageIndex + 1}쪽`,
  );
  const open = element(doc, "button", label, "figure-passage");
  open.type = "button";
  open.title =
    tr(
      "Open the matched passage. Check the interpretation against the paper.\n",
      "일치한 원문을 엽니다. 논문의 실제 내용과 설명을 비교하세요.\n",
    ) + citation.quote;
  open.setAttribute(
    "aria-label",
    tr(`Open ${label}`, `${label} 열기`) + " · " + citation.quote,
  );
  open.addEventListener("click", async () => {
    open.disabled = true;
    try {
      await openChatCitation(citation, evidence.snapshot);
    } catch {
      const warning = element(
        doc,
        "span",
        tr(
          "Passage unavailable. Regenerate to check the current PDF.",
          "원문을 열 수 없습니다. 현재 PDF를 확인하려면 해설을 다시 생성하세요.",
        ),
        "figure-passage",
      );
      warning.setAttribute("role", "status");
      open.replaceWith(warning);
    } finally {
      open.disabled = false;
    }
  });
  return open;
}

/** Initial answers and follow-ups share the same source and rendering rules. */
export function renderExplanation(
  doc: Document,
  { explanation, evidence }: FigureExplainResult,
  question?: string,
) {
  const BASIS_LABELS: Record<FigureEvidenceBasis, [string, string]> = {
    visual: [
      tr("Visible", "이미지"),
      tr("Read from the selected image", "선택한 이미지에서 읽은 내용"),
    ],
    "paper-text": [
      tr("Paper", "논문"),
      tr(
        "Attributed to this paper by the model",
        "모델이 논문 내용으로 분류한 설명",
      ),
    ],
    inference: [
      tr("Inference", "추론"),
      tr(
        "The model's interpretation or illustrative example",
        "모델이 해석한 내용 또는 예시",
      ),
    ],
  };

  const article = element(doc, "article");
  article.append(
    element(
      doc,
      "h2",
      question || explanation.title || tr("Selected area", "선택 영역"),
      question ? "figure-question" : "",
    ),
    mathText(doc, "p", explanation.summary, "figure-summary"),
  );
  if (explanation.howToRead.length) {
    const equation = explanation.kind === "equation";
    article.append(
      renderSection(
        doc,
        equation
          ? tr("Symbols and steps", "기호와 풀이 과정")
          : tr("How to read", "읽는 방법"),
        renderList(doc, explanation.howToRead, equation),
      ),
    );
  }
  if (explanation.drawing) {
    const scene = parseChatDrawing(explanation.drawing);
    if (scene)
      article.append(
        renderSection(
          doc,
          tr("Illustration", "설명용 그림"),
          renderChatDrawing(doc, scene, explanation.drawing),
        ),
      );
  }
  const points = element(doc, "ul", "", "figure-points");
  for (const [index, point] of explanation.keyPoints.entries()) {
    const [label, description] = BASIS_LABELS[point.basis];
    const badge = element(
      doc,
      "span",
      label,
      "figure-basis figure-basis--" + point.basis,
    );
    badge.title = description;
    const row = element(doc, "li");
    const content = mathText(doc, "div", point.text);
    if (point.basis === "paper-text")
      content.append(passage(doc, evidence, index));
    row.append(badge, content);
    points.append(row);
  }
  article.append(renderSection(doc, tr("Key points", "핵심 내용"), points));
  if (explanation.paperContext)
    article.append(
      renderSection(
        doc,
        tr("In the paper", "논문에서의 역할"),
        mathText(doc, "p", explanation.paperContext),
      ),
    );
  if (explanation.caveats.length)
    article.append(
      renderSection(
        doc,
        tr("Caveats", "주의할 점"),
        renderList(doc, explanation.caveats),
      ),
    );
  return article;
}
