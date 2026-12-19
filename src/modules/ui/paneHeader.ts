import { tr } from "./readerLocale";
import { getPref } from "../../utils/prefs";
import { getStatusLabel } from "../ai/statusLabels";
import type { EngineMode } from "../ai/types";
import {
  getAllowedAgyModels,
  getAgyModelLabel,
  normalizeAgyModel,
  resolveAgyModel,
} from "../agy/modelOptions";
import { getRecentModels } from "../codex/modelHistory";
import {
  CODEX_DEFAULT_MODEL,
  getAllowedCodexModelCatalog,
  getClaudeBuiltInModels,
  getClaudeModelLabel,
  getClaudeReasoningEfforts,
  getCodexReasoningEffortsForModel,
  mergeModelOptions,
  normalizeClaudeModel,
  normalizeClaudeModelList,
  normalizeClaudeReasoningEffort,
  normalizeCodexModel,
  normalizeCodexReasoningEffort,
  parseAllowedModels,
  resolveCodexModel,
} from "../codex/modelOptions";
import { WEB_SEARCH_SETTING_LABEL } from "../discovery/capabilities";
import {
  getEngineSelectionPresentation,
  isModelSelectionDirty,
  shouldShowCodexAuthActions,
} from "./engineSettingsState";
import {
  createNativeSelectClickGuard,
  shouldDismissPopover,
} from "./popoverDismissal";

export interface PaneHeaderHandle {
  root: HTMLElement;
  trigger: HTMLButtonElement;
  modeChip: HTMLElement;
  modeStatus: HTMLElement;
  modeAgyButton: HTMLButtonElement;
  modeClaudeButton: HTMLButtonElement;
  modeCodexButton: HTMLButtonElement;
  modeResetButton: HTMLButtonElement;
  newSessionButton: HTMLButtonElement;
  codexActions: HTMLElement;
  codexAuthButton: HTMLButtonElement;
  codexDeviceAuthButton: HTMLButtonElement;
  codexRecheckButton: HTMLButtonElement;
  modelRow: HTMLElement;
  modelInput: HTMLSelectElement;
  effortInput: HTMLSelectElement;
  modelSaveButton: HTMLButtonElement;
  codexOptionsRow: HTMLElement;
  codexWebSearchToggle: HTMLInputElement;
  modelHistory: HTMLElement;
  setOpen(open: boolean, restoreFocus?: boolean): void;
  /** Records the picked model and effort as saved and announces the save. */
  markModelSaved(): void;
  /** Shows Codex authentication guidance inside the popover. */
  setCodexAuthStatus(text: string): void;
  dispose(): void;
}

/** The saved default each picker shows when no unsaved choice is pending. */
const savedSelectValues = new WeakMap<HTMLSelectElement, string>();
/** The engine whose options each picker currently lists. */
const renderedEngines = new WeakMap<HTMLSelectElement, EngineMode>();

function getSavedSelectValue(select: HTMLSelectElement) {
  return savedSelectValues.get(select);
}

function setSavedSelectValue(select: HTMLSelectElement, value?: string) {
  if (value === undefined) savedSelectValues.delete(select);
  else savedSelectValues.set(select, value);
}

/**
 * A re-render rebuilds the options from the saved prefs. The reader's unsaved
 * choice survives it, so ticking web search or Re-check does not undo a pick.
 * Closing the popover still reverts it on purpose.
 */
export function captureUnsavedSelection(
  select: HTMLSelectElement,
): string | undefined {
  const saved = getSavedSelectValue(select);
  const value = select.value;
  return saved !== undefined && typeof value === "string" && value !== saved
    ? value
    : undefined;
}

export function restoreUnsavedSelection(
  select: HTMLSelectElement,
  pending: string | undefined,
): void {
  if (pending === undefined) return;
  // Zotero's DOM typings list options as plain Elements.
  const values = Array.from(
    select.options ?? [],
    (option) => (option as HTMLOptionElement).value,
  );
  if (values.includes(pending)) select.value = pending;
}

/** An unsaved pick survives a re-render only for the engine it was made in. */
function takeUnsavedSelection(select: HTMLSelectElement, mode: EngineMode) {
  const pending =
    renderedEngines.get(select) === mode
      ? captureUnsavedSelection(select)
      : undefined;
  renderedEngines.set(select, mode);
  return pending;
}

function fillEffortOptions(
  effortInput: HTMLSelectElement,
  efforts: string[],
  selectedEffort: string,
) {
  const doc = effortInput.ownerDocument;
  effortInput.replaceChildren(
    ...efforts.map((effort) => {
      const option = doc.createElement("option");
      option.value = effort;
      option.textContent = effort || "default effort";
      option.selected = effort === selectedEffort;
      return option;
    }),
  );
}

/** Codex efforts depend on the model, so the list follows the model picker. */
function fillCodexEffortOptions(
  effortInput: HTMLSelectElement,
  model: string,
  preferredEffort: string,
) {
  fillEffortOptions(
    effortInput,
    getCodexReasoningEffortsForModel(model),
    normalizeCodexReasoningEffort(preferredEffort, model),
  );
}

function makeButton(
  doc: Document,
  id: string,
  text: string,
  className = "pp-btn pp-btn--ghost",
) {
  const button = doc.createElement("button");
  button.type = "button";
  button.id = id;
  button.className = className;
  button.textContent = text;
  return button;
}

let paneHeaderCounter = 0;

export function createPaneHeader(params: {
  doc: Document;
  mount: HTMLElement;
}): PaneHeaderHandle {
  const { doc } = params;
  const uid = ++paneHeaderCounter;
  const root = doc.createElement("div");
  root.id = "paper-pilot-pane-header";
  root.className = "pp-pane-header";

  const trigger = makeButton(doc, "paper-pilot-engine-trigger", "");
  trigger.className = "pp-pane-header__trigger";
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `paper-pilot-engine-popover-${uid}`);

  const dot = doc.createElement("span");
  dot.className = "pp-pane-header__dot";
  dot.setAttribute("aria-hidden", "true");
  const modeChip = doc.createElement("span");
  modeChip.id = "paper-pilot-mode-chip";
  modeChip.className = "pp-pane-header__label";
  trigger.append(dot, modeChip);

  const newSessionButton = makeButton(
    doc,
    "chat-new-session",
    "+",
    "pp-btn pp-btn--ghost pp-pane-header__new-session",
  );
  newSessionButton.setAttribute("aria-label", "New session");
  newSessionButton.title = "New session";

  const popover = doc.createElement("div");
  popover.id = `paper-pilot-engine-popover-${uid}`;
  popover.className = "pp-pane-header__popover";
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", "AI engine settings");
  popover.tabIndex = -1;
  popover.hidden = true;

  const modeStatus = doc.createElement("div");
  modeStatus.id = "paper-pilot-mode-status";
  modeStatus.className = "pp-pane-header__status";

  const engineLabel = doc.createElement("div");
  engineLabel.id = `paper-pilot-engine-label-${uid}`;
  engineLabel.className = "pp-pane-header__row-label";
  engineLabel.textContent = "Engine for this paper";
  const modeActions = doc.createElement("div");
  modeActions.className = "pp-pane-header__mode-actions";
  modeActions.setAttribute("role", "group");
  modeActions.setAttribute("aria-labelledby", engineLabel.id);
  const modeAgyButton = makeButton(doc, "chat-mode-agy", "AGY");
  modeAgyButton.title = "Antigravity CLI";
  modeAgyButton.setAttribute("aria-pressed", "false");
  const modeClaudeButton = makeButton(doc, "chat-mode-claude", "Claude Code");
  const modeCodexButton = makeButton(doc, "chat-mode-codex", "Codex CLI");
  modeClaudeButton.setAttribute("aria-pressed", "false");
  modeCodexButton.setAttribute("aria-pressed", "false");
  const modeResetButton = makeButton(doc, "chat-mode-reset", "Use default");
  modeActions.append(
    modeClaudeButton,
    modeCodexButton,
    modeAgyButton,
    modeResetButton,
  );

  const modelRow = doc.createElement("div");
  modelRow.id = "paper-pilot-model-row";
  modelRow.className = "pp-model-row";
  const modelLabel = doc.createElement("label");
  modelLabel.htmlFor = `chat-codex-model-${uid}`;
  modelLabel.textContent = "Default model (all papers)";
  const modelInput = doc.createElement("select");
  modelInput.id = `chat-codex-model-${uid}`;
  // Lookups use the class; the ID only names the select for its label.
  modelInput.classList.add("pp-codex-model");
  const modelSaveButton = makeButton(
    doc,
    "chat-codex-model-save",
    "Save",
    "pp-btn pp-btn--primary",
  );
  modelSaveButton.title = "Save as the default model for all papers";
  modelSaveButton.disabled = true;
  // Save closes the popover, so the announcement lives outside it.
  const modelSaveStatus = doc.createElement("span");
  modelSaveStatus.id = "chat-codex-model-save-status";
  modelSaveStatus.className = "pp-visually-hidden";
  modelSaveStatus.setAttribute("role", "status");
  modelSaveStatus.setAttribute("aria-live", "polite");
  const effortInput = doc.createElement("select");
  effortInput.id = "chat-model-effort";
  effortInput.setAttribute("aria-label", "Effort");
  effortInput.hidden = true;
  modelRow.append(modelLabel, modelInput, effortInput, modelSaveButton);

  const codexOptionsRow = doc.createElement("div");
  codexOptionsRow.id = "paper-pilot-codex-options";
  codexOptionsRow.className = "pp-codex-options";
  const webSearchLabel = doc.createElement("label");
  const codexWebSearchToggle = doc.createElement("input");
  codexWebSearchToggle.type = "checkbox";
  codexWebSearchToggle.id = "chat-codex-web-search";
  const webSearchText = doc.createElement("span");
  webSearchText.textContent = WEB_SEARCH_SETTING_LABEL;
  webSearchLabel.append(codexWebSearchToggle, webSearchText);
  codexOptionsRow.append(webSearchLabel);

  const codexActions = doc.createElement("div");
  codexActions.id = "paper-pilot-codex-actions";
  codexActions.className = "pp-codex-actions";
  const codexAuthButton = makeButton(
    doc,
    "chat-codex-auth",
    "How to sign in",
    "pp-btn pp-btn--secondary",
  );
  const codexDeviceAuthButton = makeButton(
    doc,
    "chat-codex-device-auth",
    "Sign in with a device code",
    "pp-btn pp-btn--secondary",
  );
  const codexRecheckButton = makeButton(
    doc,
    "chat-codex-recheck",
    "Re-check status",
    "pp-btn pp-btn--secondary",
  );
  const codexAuthStatus = doc.createElement("div");
  codexAuthStatus.id = "paper-pilot-codex-auth-status";
  codexAuthStatus.className = "pp-codex-actions__status";
  codexAuthStatus.setAttribute("role", "status");
  codexAuthStatus.setAttribute("aria-live", "polite");
  codexActions.style.display = "none";
  codexActions.append(
    codexAuthButton,
    codexDeviceAuthButton,
    codexRecheckButton,
    codexAuthStatus,
  );

  const modelHistory = doc.createElement("div");
  modelHistory.id = "paper-pilot-model-history";
  modelHistory.className = "pp-model-history";
  modelHistory.style.display = "none";

  popover.append(
    modeStatus,
    engineLabel,
    modeActions,
    modelRow,
    codexOptionsRow,
    modelHistory,
    codexActions,
  );
  root.append(trigger, newSessionButton, popover, modelSaveStatus);
  params.mount.replaceWith(root);

  // A Codex model change keeps the picked effort when the new model supports
  // it and otherwise selects that model's default effort.
  const onModelSelectionChange = () => {
    if (renderedEngines.get(effortInput) === "codex_cli") {
      fillCodexEffortOptions(effortInput, modelInput.value, effortInput.value);
    }
    syncModelSaveState(modelInput);
  };
  const onEffortSelectionChange = () => syncModelSaveState(modelInput);
  // Closing the popover discards a selection that was never saved, so the
  // picker and the header chip always show the saved default.
  const resetUnsavedModelSelection = () => {
    const savedModel = getSavedSelectValue(modelInput);
    if (savedModel !== undefined) modelInput.value = savedModel;
    const savedEffort = getSavedSelectValue(effortInput);
    if (savedEffort !== undefined) {
      if (renderedEngines.get(effortInput) === "codex_cli") {
        fillCodexEffortOptions(effortInput, modelInput.value, savedEffort);
      }
      effortInput.value = savedEffort;
    }
    syncModelSaveState(modelInput);
  };
  const setOpen = (open: boolean, restoreFocus = false) => {
    if (!open && !popover.hidden) resetUnsavedModelSelection();
    if (open) modelSaveStatus.textContent = "";
    popover.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    root.classList.toggle("pp-pane-header--open", open);
    if (open) {
      popover.focus();
    } else if (restoreFocus) {
      trigger.focus();
    }
  };
  const onTrigger = () => setOpen(popover.hidden);
  const nativeSelectClickGuard = createNativeSelectClickGuard([
    modelInput,
    effortInput,
  ]);
  const onDocumentPointerDown = (event: PointerEvent) => {
    if (popover.hidden) return;
    nativeSelectClickGuard.notePointerDown(event);
  };
  const onDocumentClick = (event: MouseEvent) => {
    if (popover.hidden) return;
    const preservePopover = nativeSelectClickGuard.consumeClick(
      doc.activeElement,
    );
    if (!preservePopover && shouldDismissPopover(root, event)) {
      setOpen(false);
    }
  };
  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (!popover.hidden && event.key === "Escape") {
      event.preventDefault();
      setOpen(false, true);
    }
  };
  // Tabbing out of the header leaves no open popover behind.
  const onFocusOut = (event: FocusEvent) => {
    if (popover.hidden) return;
    const next = event.relatedTarget as Node | null;
    if (next && !root.contains(next)) setOpen(false);
  };
  trigger.addEventListener("click", onTrigger);
  modelInput.addEventListener("change", onModelSelectionChange);
  effortInput.addEventListener("change", onEffortSelectionChange);
  doc.addEventListener("pointerdown", onDocumentPointerDown, true);
  doc.addEventListener("click", onDocumentClick);
  doc.addEventListener("keydown", onDocumentKeyDown, true);
  root.addEventListener("focusout", onFocusOut);
  let disposed = false;

  return {
    root,
    trigger,
    modeChip,
    modeStatus,
    modeAgyButton,
    modeClaudeButton,
    modeCodexButton,
    modeResetButton,
    newSessionButton,
    codexActions,
    codexAuthButton,
    codexDeviceAuthButton,
    codexRecheckButton,
    modelRow,
    modelInput,
    effortInput,
    modelSaveButton,
    codexOptionsRow,
    codexWebSearchToggle,
    modelHistory,
    setOpen,
    markModelSaved() {
      setSavedSelectValue(modelInput, modelInput.value);
      if (!effortInput.hidden) {
        setSavedSelectValue(effortInput, effortInput.value);
      }
      syncModelSaveState(modelInput);
      modelSaveStatus.textContent = "Default model saved for all papers.";
    },
    setCodexAuthStatus(text: string) {
      setTextWithInlineCode(codexAuthStatus, text);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      trigger.removeEventListener("click", onTrigger);
      modelInput.removeEventListener("change", onModelSelectionChange);
      effortInput.removeEventListener("change", onEffortSelectionChange);
      doc.removeEventListener("pointerdown", onDocumentPointerDown, true);
      doc.removeEventListener("click", onDocumentClick);
      doc.removeEventListener("keydown", onDocumentKeyDown, true);
      root.removeEventListener("focusout", onFocusOut);
    },
  };
}

/** Renders `code` spans from a short instruction without parsing HTML. */
function setTextWithInlineCode(element: HTMLElement, text: string) {
  const doc = element.ownerDocument;
  element.replaceChildren(
    ...text.split("`").map((part, index) => {
      if (index % 2 === 0) return doc.createTextNode(part);
      const code = doc.createElement("code");
      code.textContent = part;
      return code;
    }),
  );
}

/** Enables Save only for an unsaved selection. */
function syncModelSaveState(rowElement: HTMLElement) {
  const row = rowElement.closest?.(".pp-model-row");
  const modelInput = row?.querySelector(
    "select.pp-codex-model",
  ) as HTMLSelectElement | null;
  const effortInput = row?.querySelector(
    "#chat-model-effort",
  ) as HTMLSelectElement | null;
  const saveButton = row?.querySelector(
    "#chat-codex-model-save",
  ) as HTMLButtonElement | null;
  if (!modelInput || !saveButton) return;
  const dirty = isModelSelectionDirty({
    selectedModel: modelInput.value,
    savedModel: getSavedSelectValue(modelInput),
    effortVisible: Boolean(effortInput && !effortInput.hidden),
    selectedEffort: effortInput?.value,
    savedEffort: effortInput ? getSavedSelectValue(effortInput) : undefined,
  });
  saveButton.disabled = !dirty;
}

/** Marks the active engine and labels the reset with the real default. */
export function renderEngineSelection(
  anchor: HTMLElement,
  state: {
    mode: EngineMode;
    defaultMode: EngineMode;
    hasOverride: boolean;
  },
) {
  const root = anchor.closest(".pp-pane-header");
  if (!root) return;
  const presentation = getEngineSelectionPresentation(state);
  root
    .querySelector("#chat-mode-agy")
    ?.setAttribute("aria-pressed", String(presentation.agyPressed));
  root
    .querySelector("#chat-mode-claude")
    ?.setAttribute("aria-pressed", String(presentation.claudePressed));
  root
    .querySelector("#chat-mode-codex")
    ?.setAttribute("aria-pressed", String(presentation.codexPressed));
  const reset = root.querySelector(
    "#chat-mode-reset",
  ) as HTMLButtonElement | null;
  if (reset) {
    reset.textContent = presentation.resetLabel;
    reset.disabled = presentation.resetDisabled;
    reset.title = presentation.resetTitle;
  }
}

/** Authentication controls appear only when Codex needs them. */
export function renderCodexAuthActions(
  codexActions: HTMLElement,
  mode: EngineMode,
  loginState?: string,
) {
  const visible = shouldShowCodexAuthActions(mode, loginState);
  codexActions.style.display = visible ? "flex" : "none";
  if (!visible) {
    codexActions
      .querySelector("#paper-pilot-codex-auth-status")
      ?.replaceChildren();
  }
}

function getModeShortLabel(label: string) {
  if (label.includes("Antigravity")) return "AGY";
  if (label.includes("Claude")) return "Claude";
  return "Codex";
}

function findOptionByValue(select: HTMLSelectElement, value?: string) {
  if (value === undefined) return undefined;
  const options = Array.from(
    select.querySelectorAll("option"),
  ) as unknown as HTMLOptionElement[];
  return options.find((option) => option.value === value);
}

export function renderModeHeader(
  chip: HTMLElement,
  status: HTMLElement,
  label: string,
  providerStatus?: string,
) {
  const root = chip.closest(".pp-pane-header") as HTMLElement | null;
  const modelInput = root?.querySelector(
    "select.pp-codex-model",
  ) as HTMLSelectElement | null;
  // The chip shows the saved default, not an unsaved choice in the picker.
  const modelOption = modelInput
    ? (findOptionByValue(modelInput, getSavedSelectValue(modelInput)) ??
      modelInput.selectedOptions[0])
    : undefined;
  const modelLabel = modelOption?.textContent?.trim();
  const effortInput = root?.querySelector(
    "#chat-model-effort",
  ) as HTMLSelectElement | null;
  const effortValue =
    effortInput && !effortInput.hidden
      ? (getSavedSelectValue(effortInput) ?? effortInput.value)
      : undefined;
  const effortLabel = effortValue || undefined;
  chip.textContent = [getModeShortLabel(label), modelLabel, effortLabel]
    .filter(Boolean)
    .join(" · ");
  if (providerStatus !== undefined) {
    status.textContent = `Status: ${getStatusLabel(providerStatus)}`;
    root?.setAttribute("data-status", providerStatus);
  }
  const trigger = root?.querySelector(
    "#paper-pilot-engine-trigger",
  ) as HTMLButtonElement | null;
  if (trigger) {
    trigger.title = [
      chip.textContent,
      status.textContent,
      tr("Open engine settings", "AI 설정 열기"),
    ]
      .filter(Boolean)
      .join(". ");
    trigger.setAttribute("aria-label", trigger.title);
  }
}

export function renderModelRow(
  modelRow: HTMLElement,
  modelInput: HTMLSelectElement,
  _mode: EngineMode,
) {
  modelRow.style.display = "flex";
  modelInput.disabled = false;
}

export function renderCodexOptionsRow(
  codexOptionsRow: HTMLElement,
  codexWebSearchToggle: HTMLInputElement,
  mode: EngineMode,
) {
  if (mode !== "codex_cli") {
    codexOptionsRow.style.display = "none";
    codexWebSearchToggle.checked = false;
    return;
  }
  codexOptionsRow.style.display = "flex";
  codexWebSearchToggle.checked = Boolean(getPref("codexEnableWebSearch"));
}

export function normalizeModelForMode(mode: EngineMode, model: string) {
  if (mode === "agy_cli") return normalizeAgyModel(model);
  if (mode === "claude_code") return normalizeClaudeModel(model);
  return normalizeCodexModel(model);
}

export function renderModelHistory(
  modelHistory: HTMLElement,
  modelInput: HTMLSelectElement,
  mode: EngineMode,
) {
  const pending = takeUnsavedSelection(modelInput, mode);
  const optionMap = new Map<string, string>();
  let selectedValue: string;
  if (mode === "codex_cli") {
    const allowed = String(getPref("codexAllowedModels") || "");
    selectedValue = resolveCodexModel(
      String(getPref("codexDefaultModel") || CODEX_DEFAULT_MODEL),
      allowed,
    );
    for (const model of getAllowedCodexModelCatalog(allowed)) {
      optionMap.set(model.slug, model.displayName);
    }
  } else if (mode === "agy_cli") {
    const allowed = String(getPref("agyAllowedModels") || "");
    selectedValue = resolveAgyModel(
      String(getPref("agyDefaultModel") || ""),
      allowed,
    );
    for (const model of getAllowedAgyModels(allowed)) {
      optionMap.set(model, getAgyModelLabel(model));
    }
    optionMap.set(selectedValue, getAgyModelLabel(selectedValue));
  } else {
    const builtIn = getClaudeBuiltInModels();
    selectedValue = normalizeClaudeModel(
      String(getPref("claudeDefaultModel") || builtIn[0]),
    );
    const configured = normalizeClaudeModelList(
      parseAllowedModels(String(getPref("claudeAllowedModels") || "")),
    );
    const options = mergeModelOptions(
      normalizeClaudeModelList(getRecentModels(mode)),
      mergeModelOptions(configured, builtIn),
    );
    for (const model of options) {
      optionMap.set(model, getClaudeModelLabel(model));
    }
    optionMap.set(selectedValue, getClaudeModelLabel(selectedValue));
  }

  const doc = modelInput.ownerDocument;
  modelInput.replaceChildren(
    ...[...optionMap.entries()].map(([value, label]) => {
      const option = doc.createElement("option");
      option.value = value;
      option.textContent = label;
      option.selected = value === selectedValue;
      return option;
    }),
  );
  setSavedSelectValue(modelInput, selectedValue);
  restoreUnsavedSelection(modelInput, pending);
  syncModelSaveState(modelInput);
  modelHistory.style.display = "none";
  modelHistory.replaceChildren();
}

/**
 * Antigravity folds effort into its model ID. Claude lists its CLI levels
 * plus the CLI default; Codex lists the levels the picked model supports.
 * Render the model picker first: Codex reads its current value.
 */
export function renderEffortInput(
  effortInput: HTMLSelectElement,
  modelInput: HTMLSelectElement,
  mode: EngineMode,
) {
  const pending = takeUnsavedSelection(effortInput, mode);
  if (mode === "agy_cli") {
    effortInput.replaceChildren();
    effortInput.hidden = true;
    setSavedSelectValue(effortInput, "");
    syncModelSaveState(effortInput);
    return;
  }
  if (mode === "claude_code") {
    const saved = normalizeClaudeReasoningEffort(
      String(getPref("claudeReasoningEffort") || ""),
    );
    fillEffortOptions(effortInput, ["", ...getClaudeReasoningEfforts()], saved);
    effortInput.setAttribute("aria-label", "Claude effort");
    setSavedSelectValue(effortInput, saved);
  } else {
    // Runs read an empty preference as medium, so the picker does too.
    const saved = normalizeCodexReasoningEffort(
      String(getPref("codexReasoningEffort") || "medium"),
      getSavedSelectValue(modelInput) ?? modelInput.value,
    );
    fillCodexEffortOptions(effortInput, modelInput.value, saved);
    effortInput.setAttribute("aria-label", "Codex reasoning effort");
    setSavedSelectValue(effortInput, saved);
  }
  effortInput.hidden = false;
  restoreUnsavedSelection(effortInput, pending);
  syncModelSaveState(effortInput);
}
