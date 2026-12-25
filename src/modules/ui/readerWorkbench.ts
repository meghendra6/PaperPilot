import { getModeForItem } from "../ai/modeStore";
import { isReaderChatBusy } from "../ai/readerBusy";
import { getDiscoveryAvailability } from "../discovery/capabilities";
import {
  getPaperArtifactEvidencePresentation,
  type PaperArtifactCard,
  type PaperArtifactKind,
} from "../paperArtifacts";
import { sessionStore } from "../session/sessionStore";
import { getWorkbenchActionBlock } from "./workbenchAvailability";
import { readerTabID } from "../context/readerContext";
import { getItemBridge } from "./itemBridgeRegistry";
export function getPaperArtifactState(itemID: number) {
  return (
    addon.data.paperArtifactStates?.get(itemID) || {
      running: false,
      status: "",
      cards: [] as PaperArtifactCard[],
    }
  );
}

export interface WorkbenchElements {
  researchBriefButton: HTMLButtonElement;
  contributionsButton: HTMLButtonElement;
  limitationsButton: HTMLButtonElement;
  followUpsButton: HTMLButtonElement;
  saveWorkbenchNoteButton: HTMLButtonElement;
  saveWorkbenchCollectionButton: HTMLButtonElement;
  clearWorkbenchButton: HTMLButtonElement;
  statusElement: HTMLElement;
  cardsElement: HTMLElement;
}

export function renderWorkbenchArtifactState(
  elements: WorkbenchElements,
  itemID: number,
) {
  renderPaperArtifactState(
    elements.researchBriefButton,
    elements.contributionsButton,
    elements.limitationsButton,
    elements.followUpsButton,
    elements.saveWorkbenchNoteButton,
    elements.saveWorkbenchCollectionButton,
    elements.clearWorkbenchButton,
    elements.statusElement,
    elements.cardsElement,
    itemID,
  );
}

export function setPaperArtifactState(
  itemID: number,
  state: {
    running: boolean;
    status: string;
    activeKind?: PaperArtifactKind;
    cards: PaperArtifactCard[];
  },
) {
  addon.data.paperArtifactStates?.set(itemID, state);
}

/** Why Workbench requests cannot start right now, if they cannot. */
export function getWorkbenchBlockForItem(itemID: number) {
  return getWorkbenchActionBlock({
    ownRunActive: getPaperArtifactState(itemID).running,
    readerBusy: isReaderChatBusy(itemID),
    discoveryRunning: Boolean(
      addon.data.relatedRecommendationStates?.get(itemID)?.running,
    ),
    highlightRunning: Boolean(
      addon.data.autoHighlightStates?.get(itemID)?.running,
    ),
  });
}

/**
 * Card "Find prior work" buttons follow the same block as the request
 * buttons, so a click on a busy paper cannot replace the typed concern.
 */
function applyCardPriorWorkAvailability(
  cardsElement: HTMLElement,
  itemID: number,
) {
  const block = getWorkbenchBlockForItem(itemID);
  for (const button of Array.from(
    cardsElement.querySelectorAll?.("button[data-card-prior-work]") ?? [],
  ) as HTMLButtonElement[]) {
    const unavailable = button.dataset.unavailableReason;
    const reason = unavailable || (block.blocked ? block.reason : undefined);
    button.disabled = Boolean(reason);
    button.title = reason ?? "";
  }
}

function applyWorkbenchRequestAvailability(
  buttons: HTMLButtonElement[],
  statusElement: HTMLElement,
  itemID: number,
) {
  const state = getPaperArtifactState(itemID);
  const block = getWorkbenchBlockForItem(itemID);
  const reason = block.blocked ? block.reason : undefined;
  for (const button of buttons) {
    button.disabled = block.blocked;
    button.title = reason ?? "";
  }
  const status = reason ?? state.status;
  statusElement.style.display = status ? "block" : "none";
  statusElement.textContent = status;
}

/**
 * Refreshes only the request buttons and status. The pane calls this on every
 * run event, so the buttons never look usable while the paper is busy.
 */
export function renderWorkbenchBusyState(
  elements: WorkbenchElements,
  itemID: number,
) {
  applyWorkbenchRequestAvailability(
    [
      elements.researchBriefButton,
      elements.contributionsButton,
      elements.limitationsButton,
      elements.followUpsButton,
    ],
    elements.statusElement,
    itemID,
  );
  applyCardPriorWorkAvailability(elements.cardsElement, itemID);
}

export function renderPaperArtifactState(
  researchBriefButton: HTMLButtonElement,
  contributionsButton: HTMLButtonElement,
  limitationsButton: HTMLButtonElement,
  followUpsButton: HTMLButtonElement,
  saveWorkbenchNoteButton: HTMLButtonElement,
  saveWorkbenchCollectionButton: HTMLButtonElement,
  clearWorkbenchButton: HTMLButtonElement,
  statusElement: HTMLElement,
  cardsElement: HTMLElement,
  itemID: number,
) {
  const state = getPaperArtifactState(itemID);
  applyWorkbenchRequestAvailability(
    [
      researchBriefButton,
      contributionsButton,
      limitationsButton,
      followUpsButton,
    ],
    statusElement,
    itemID,
  );
  saveWorkbenchNoteButton.disabled = state.running || !state.cards.length;
  saveWorkbenchCollectionButton.disabled = state.running || !state.cards.length;
  clearWorkbenchButton.disabled = state.running || !state.cards.length;

  cardsElement.replaceChildren();
  if (!state.cards.length) {
    cardsElement.style.display = "none";
    return;
  }

  cardsElement.style.display = "flex";
  const doc = cardsElement.ownerDocument;
  const discovery = getDiscoveryAvailability(getModeForItem(itemID));
  const discoveryUnavailableReason = discovery.available
    ? undefined
    : discovery.reason;
  for (const card of state.cards) {
    cardsElement.appendChild(
      buildPaperArtifactCardElement(doc, card, itemID, {
        discoveryUnavailableReason,
      }),
    );
  }
}

export function buildPaperArtifactCardElement(
  doc: Document,
  card: PaperArtifactCard,
  itemID: number,
  options: { discoveryUnavailableReason?: string } = {},
) {
  const offersPriorWork =
    card.kind === "extract-limitations" || card.kind === "suggest-follow-ups";
  const root = doc.createElement("section");
  root.className = "pp-artifact-card";

  const titleRow = doc.createElement("div");
  titleRow.className = "pp-artifact-card__header";
  const title = doc.createElement("div");
  title.textContent = card.title;
  title.className = "pp-artifact-card__title";
  const updated = doc.createElement("div");
  updated.textContent = new Date(card.updatedAt).toLocaleTimeString("en-US");
  updated.className = "pp-artifact-card__time";
  titleRow.append(title, updated);
  root.appendChild(titleRow);

  const summary = doc.createElement("div");
  summary.textContent = card.summary;
  summary.className = "pp-artifact-card__summary";
  root.appendChild(summary);

  const sourceLabel = doc.createElement("div");
  sourceLabel.textContent = card.sourceLabel;
  sourceLabel.className = "pp-artifact-card__source";
  root.appendChild(sourceLabel);

  for (const section of card.sections) {
    const sectionRoot = doc.createElement("div");
    sectionRoot.className = "pp-artifact-card__section";

    const headingRow = doc.createElement("div");
    headingRow.className = "pp-artifact-card__section-header";

    const heading = doc.createElement("div");
    heading.textContent = section.heading;
    heading.className = "pp-artifact-card__section-heading";
    headingRow.appendChild(heading);

    if (section.evidence) {
      // The raw tag ("explicit") read as a code value. Show what it means.
      const presentation = getPaperArtifactEvidencePresentation(
        section.evidence,
      );
      const evidence = doc.createElement("span");
      evidence.textContent = presentation.shortLabel;
      evidence.title = presentation.label;
      evidence.dataset.tone = presentation.tone;
      evidence.className = "pp-artifact-card__evidence";
      headingRow.appendChild(evidence);
    }

    const list = doc.createElement("ul");
    list.className = "pp-artifact-card__list";
    for (const item of section.items) {
      const bullet = doc.createElement("li");
      const itemText = doc.createElement("span");
      itemText.textContent = item;
      bullet.appendChild(itemText);
      if (offersPriorWork) {
        const findPriorWork = doc.createElement("button");
        findPriorWork.className = "pp-btn pp-btn--ghost";
        findPriorWork.textContent = "Find prior work";
        findPriorWork.dataset.cardPriorWork = "true";
        if (options.discoveryUnavailableReason) {
          findPriorWork.dataset.unavailableReason =
            options.discoveryUnavailableReason;
        }
        const block = getWorkbenchBlockForItem(itemID);
        const reason =
          options.discoveryUnavailableReason ??
          (block.blocked ? block.reason : undefined);
        findPriorWork.disabled = Boolean(reason);
        if (reason) findPriorWork.title = reason;
        findPriorWork.addEventListener("click", () => {
          if (getWorkbenchBlockForItem(itemID).blocked) return;
          const tabID = readerTabID(findPriorWork);
          addon.data.pendingDiscoveryConcerns?.set(itemID, {
            tabID,
            sessionId: sessionStore.getOrCreate(itemID, getModeForItem(itemID))
              .sessionId,
            text: item,
            origin:
              card.kind === "extract-limitations" ? "limitation" : "follow_up",
            updatedAt: new Date().toISOString(),
          });
          void getItemBridge(
            addon.data.applyReaderActionToPane,
            itemID,
            tabID,
          )?.();
        });
        bullet.appendChild(findPriorWork);
      }
      list.appendChild(bullet);
    }

    sectionRoot.append(headingRow, list);
    root.appendChild(sectionRoot);
  }

  if (offersPriorWork && options.discoveryUnavailableReason) {
    const note = doc.createElement("div");
    note.className = "pp-artifact-card__source";
    note.setAttribute("role", "note");
    note.textContent = `Find prior work: ${options.discoveryUnavailableReason}`;
    root.appendChild(note);
  }

  if (card.searchQueries?.length) {
    const queriesHeading = doc.createElement("div");
    queriesHeading.textContent = "Search queries";
    queriesHeading.className = "pp-artifact-card__section-heading";
    root.appendChild(queriesHeading);

    const list = doc.createElement("ul");
    list.className = "pp-artifact-card__list";
    for (const query of card.searchQueries) {
      const bullet = doc.createElement("li");
      bullet.textContent = query.rationale
        ? `${query.query} — ${query.rationale}`
        : query.query;
      list.appendChild(bullet);
    }
    root.appendChild(list);
  }

  return root;
}
