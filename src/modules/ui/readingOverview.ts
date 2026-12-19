import type { RequestContextSnapshot } from "../context/requestContext";
import { assertRequestContextCurrent } from "../context/requestContext";
import type { PaperArtifactCard } from "../paperArtifacts";
import { buildPaperArtifactCardElement } from "./readerWorkbench";
import { readerLabel, tr } from "./readerLocale";

/** Display only a brief produced for this pane and this exact source revision. */
export function createReadingOverview(params: {
  mount: HTMLElement;
  input: HTMLElement;
  itemID: number;
  getContext: () => Promise<RequestContextSnapshot>;
  run: (
    context: RequestContextSnapshot,
    finish: (result: PaperArtifactCard | string) => void,
  ) => Promise<boolean>;
  save: (card: PaperArtifactCard) => Promise<unknown>;
  workbench: () => void;
}) {
  const { mount, input } = params;
  const doc = mount.ownerDocument;
  interface Brief {
    context: RequestContextSnapshot;
    result?: PaperArtifactCard | string;
    render: (result: PaperArtifactCard | string | undefined) => void;
  }
  let recent: Brief | undefined;
  function show() {
    const panel = doc.createElement("section");
    panel.className = "pp-chat-review pp-study pp-overview";
    let bound: Brief | undefined;
    const heading = doc.createElement("strong");
    heading.textContent = tr("AI paper overview", "AI 논문 개요");
    const status = doc.createElement("div");
    status.className = "pp-study-status";
    status.setAttribute("role", "status");
    const body = doc.createElement("div");
    body.className = "pp-study-body";
    const actions = doc.createElement("div");
    actions.className = "pp-study-actions";
    const button = (label: string, cb: () => void) => {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "pp-btn pp-btn--ghost";
      b.textContent = label;
      b.addEventListener("click", cb);
      actions.append(b);
      return b;
    };
    const close = () => {
      panel.remove();
      input.focus();
    };
    const back = button(tr("Back", "뒤로"), close);
    const rerun = button(tr("Run again", "다시 생성"), () => void load(true));
    const save = button(readerLabel("Save to note"), async () => {
      const entry = bound;
      if (!entry?.result || typeof entry.result === "string") return;
      save.disabled = true;
      rerun.disabled = true;
      try {
        await assertRequestContextCurrent(entry.context);
        if (!panel.isConnected || entry !== recent) return;
        await params.save(entry.result);
        status.textContent = tr(
          "Saved to a Zotero note.",
          "Zotero 노트에 저장했습니다.",
        );
      } catch (e) {
        status.textContent = String(e);
        save.disabled = false;
      } finally {
        rerun.disabled = false;
      }
    });
    button(tr("Tools", "도구"), () => {
      close();
      params.workbench();
    });
    panel.append(heading, actions, status, body);
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    });
    mount.replaceChildren(panel);
    back.focus();
    void load(false);
    async function load(force: boolean) {
      bound = undefined;
      save.hidden = true;
      rerun.disabled = true;
      body.replaceChildren();
      status.textContent = tr(
        "Preparing the overview…",
        "개요를 준비하고 있습니다…",
      );
      try {
        const context = await params.getContext();
        if (!panel.isConnected) return;
        if (
          !force &&
          recent?.context.sourceID === context.sourceID &&
          recent.context.contentFingerprint === context.contentFingerprint
        ) {
          bound = recent;
          recent.render = render;
          render(recent.result);
          return;
        }
        const entry: Brief = { context, render };
        bound = entry;
        recent = entry;
        const failed = tr(
          "Wait for the current task or check your AI settings, then try again.",
          "진행 중인 작업이 끝나면 AI 설정을 확인하고 다시 시도하세요.",
        );
        const finish = (result: PaperArtifactCard | string) => {
          if (recent !== entry) return;
          entry.result = result;
          entry.render(result);
        };
        if (!(await params.run(context, finish))) finish(failed);
      } catch (e) {
        if (bound && bound === recent) {
          bound.result = String(e);
          bound.render(bound.result);
        } else if (!bound) render(String(e));
      }
    }
    function render(result: PaperArtifactCard | string | undefined) {
      if (!result || !panel.isConnected || (bound && bound !== recent)) return;
      rerun.disabled = false;
      if (typeof result === "string") {
        body.replaceChildren();
        save.hidden = true;
        status.textContent = result;
        return;
      }
      status.textContent = tr(
        "AI interpretation · Check claims against the PDF.",
        "AI 해석 · 주요 주장은 원문과 대조하세요.",
      );
      save.hidden = false;
      save.disabled = false;
      body.replaceChildren(
        buildPaperArtifactCardElement(doc, result, params.itemID),
      );
    }
  }
  return {
    show,
    reset() {
      recent = undefined;
    },
  };
}
