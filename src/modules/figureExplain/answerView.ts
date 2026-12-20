import { renderChatDrawing } from "../components/chatDrawing";
import { setMathText } from "../components/markdownRenderer";
import { parseChatDrawing } from "../message/chatDrawing";
import { chatCitationLabel, openChatCitation } from "../message/chatCitations";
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
      citation ? chatCitationLabel(citation) : "Location unverified",
      "figure-passage",
    );
  const label = `PDF p. ${citation.pageIndex + 1}`;
  const open = element(doc, "button", label, "figure-passage");
  open.type = "button";
  open.title =
    "Open the matched passage. Check the interpretation against the paper.\n" +
    citation.quote;
  open.setAttribute("aria-label", `Open ${label}` + " · " + citation.quote);
  open.addEventListener("click", async () => {
    open.disabled = true;
    try {
      await openChatCitation(citation, evidence.snapshot);
    } catch {
      const warning = element(
        doc,
        "span",
        "Passage unavailable. Regenerate to check the current PDF.",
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
    visual: ["Visible", "Read from the selected image"],
    "paper-text": ["Paper", "Attributed to this paper by the model"],
    inference: [
      "Inference",
      "The model's interpretation or illustrative example",
    ],
  };

  const article = element(doc, "article");
  article.append(
    element(
      doc,
      "h2",
      question || explanation.title || "Selected area",
      question ? "figure-question" : "",
    ),
    mathText(doc, "p", explanation.summary, "figure-summary"),
  );
  if (explanation.howToRead.length) {
    const equation = explanation.kind === "equation";
    article.append(
      renderSection(
        doc,
        equation ? "Symbols and steps" : "How to read",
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
          "Illustration",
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
  article.append(renderSection(doc, "Key points", points));
  if (explanation.paperContext)
    article.append(
      renderSection(
        doc,
        "In the paper",
        mathText(doc, "p", explanation.paperContext),
      ),
    );
  if (explanation.caveats.length)
    article.append(
      renderSection(doc, "Caveats", renderList(doc, explanation.caveats)),
    );
  return article;
}
