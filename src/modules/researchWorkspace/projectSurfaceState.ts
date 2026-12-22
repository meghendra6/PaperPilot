import {
  heldText,
  isUnsavedText,
  markHeld,
  noteReplacedField,
  type TextField,
} from "./unsavedText";

/**
 * Keeps unsaved panel choices, open sections, and keyboard focus across a
 * project rebuild. Controls are matched by a stable key, never by position
 * alone.
 */
const dirtyTrackedRoots = new WeakSet<HTMLElement>();

/** Marks text a reader typed, so a panel rebuild can keep it. */
export function trackDirtyInputs(root: HTMLElement) {
  if (dirtyTrackedRoots.has(root)) return;
  dirtyTrackedRoots.add(root);
  // Text fields, selects (a screening decision), and checkboxes (the
  // analysis scope) all hold unsaved choices.
  const markDirty = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (
      target?.tagName === "TEXTAREA" ||
      target?.tagName === "INPUT" ||
      target?.tagName === "SELECT"
    )
      target.dataset.dirty = "true";
  };
  root.addEventListener("input", markDirty);
  root.addEventListener("change", markDirty);
}

function isToggle(node: HTMLElement) {
  const type = (node as HTMLInputElement).type;
  return node.tagName === "INPUT" && (type === "checkbox" || type === "radio");
}

/**
 * The heading without what a save can change: its "Recommended" badge and a
 * count such as "(2 pending)".
 */
function headingText(heading: Element | null | undefined) {
  return (Array.from(heading?.childNodes ?? []) as Node[])
    .filter((node) => node.nodeType === 3)
    .map((node) => node.textContent ?? "")
    .join("")
    .replace(/\(\d+[^)]*\)\s*$/, "")
    .trim();
}

function asTextField(node: HTMLElement): TextField | undefined {
  return node.tagName === "TEXTAREA" ||
    (node as HTMLInputElement).type === "text"
    ? (node as TextField)
    : undefined;
}

/** True for a text field that was edited back to its saved text. */
function holdsSavedText(node: HTMLElement) {
  const field = asTextField(node);
  return Boolean(field && field.value === field.defaultValue);
}

interface KeyedControl {
  node: HTMLElement;
  key: string;
  index: number;
}

/**
 * Panel controls with a stable key: panel heading, tag, and label, plus
 * the position among equal keys (one "Record decision" per paper row).
 */
function keyedControls(root: HTMLElement, operations?: HTMLElement) {
  const counts = new Map<string, number>();
  const controls: KeyedControl[] = [];
  const nodes = Array.from(
    root.querySelectorAll("button, input, textarea, select, summary"),
  ) as HTMLElement[];
  for (const node of nodes) {
    if (operations?.contains(node)) continue;
    // A source control carries a stable key of source ID and purpose.
    if (node.dataset.restoreKey) {
      controls.push({ node, key: `key:${node.dataset.restoreKey}`, index: 0 });
      continue;
    }
    // A checkbox is named by its wrapping label; a select by its aria-label.
    const label =
      node.getAttribute("aria-label") ||
      (node as HTMLInputElement).placeholder ||
      (isToggle(node)
        ? node.closest("label")?.textContent?.trim()
        : node.textContent?.trim()) ||
      "";
    if (!label) continue;
    // Saved results repeat the same labels, so each one is its own scope.
    const heading =
      node.closest<HTMLElement>("[data-restore-scope]")?.dataset.restoreScope ??
      headingText(node.closest("section")?.querySelector("h3, h2"));
    const key = `${heading}|${node.tagName}|${label}`;
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    controls.push({ node, key, index });
  }
  return controls;
}

export function captureSurfaceState(
  root: HTMLElement,
  operations?: HTMLElement,
) {
  const active = root.ownerDocument.activeElement;
  const controls = keyedControls(root, operations);
  const focused = controls.find((entry) => entry.node === active);
  const field = focused?.node as HTMLInputElement | undefined;
  return {
    focused: focused && {
      key: focused.key,
      index: focused.index,
      // Null for a control without a text cursor, such as a checkbox.
      selectionStart: field?.selectionStart ?? null,
      selectionEnd: field?.selectionEnd ?? null,
    },
    focusWasInPanels: Boolean(
      active && root.contains(active) && !operations?.contains(active),
    ),
    sections: controls
      .filter((entry) => entry.node.tagName === "SUMMARY")
      .map((entry) => ({
        key: entry.key,
        index: entry.index,
        open: (entry.node.parentElement as HTMLDetailsElement).open,
      })),
    dirty: controls
      .filter(
        (entry) =>
          Boolean(entry.node.dataset.dirty) &&
          (entry.node as HTMLInputElement).type !== "file" &&
          !holdsSavedText(entry.node),
      )
      .map((entry) => ({
        key: entry.key,
        index: entry.index,
        field: asTextField(entry.node),
        toggle: isToggle(entry.node),
        value: (entry.node as HTMLInputElement).value,
        checked: Boolean((entry.node as HTMLInputElement).checked),
      })),
  };
}

/** Unsaved text whose field is not on the redrawn page. */
export interface LostText {
  name: string;
  text: string;
}

/** A rebuilt <details> is closed and would hide what is restored in it. */
function openEnclosingDetails(node: HTMLElement) {
  const details = node.closest<HTMLDetailsElement>("details");
  if (details && node.tagName !== "SUMMARY") details.open = true;
}

export function restoreSurfaceState(
  root: HTMLElement,
  operations: HTMLElement | undefined,
  state: ReturnType<typeof captureSurfaceState>,
): LostText[] {
  const lost: LostText[] = [];
  let controls = keyedControls(root, operations);
  const find = (key: string, index: number) =>
    controls.find((entry) => entry.key === key && entry.index === index)?.node;
  for (const section of state.sections) {
    const summary = find(section.key, section.index);
    if (summary)
      (summary.parentElement as HTMLDetailsElement).open = section.open;
  }
  // Values are restored without events, so no change handler (such as an
  // autosave) runs for a choice the reader has not confirmed. A value equal
  // to the fresh render was saved; it stays clean so it neither holds the
  // window on a relaunch nor overwrites a later change made elsewhere.
  for (const entry of state.dirty) {
    const node = find(entry.key, entry.index) as
      | HTMLInputElement
      | HTMLSelectElement
      | undefined;
    if (!node) {
      if (entry.value.trim() && entry.field && isUnsavedText(entry.field))
        lost.push({
          name: entry.field.dataset.typedText ?? "your text",
          text: entry.value,
        });
      continue;
    }
    if (entry.field) noteReplacedField(entry.field, node as TextField);
    if (entry.toggle) {
      const toggle = node as HTMLInputElement;
      if (!isToggle(node) || toggle.disabled) continue;
      if (toggle.checked === entry.checked) continue;
      toggle.checked = entry.checked;
    } else if (node.tagName === "SELECT") {
      const select = node as HTMLSelectElement;
      if (select.value === entry.value) continue;
      if (
        !(Array.from(select.options) as HTMLOptionElement[]).some(
          (option) => option.value === entry.value,
        )
      )
        continue;
      select.value = entry.value;
      // Filters and the template menu draw their result in the change
      // handler, which has no side effects, so it runs again for the restored
      // value. It can replace controls that are restored next.
      const EventClass = root.ownerDocument.defaultView?.Event;
      if (select.dataset.restoreRefresh === "true" && EventClass) {
        select.dispatchEvent(new EventClass("change"));
        controls = keyedControls(root, operations);
      }
    } else {
      if (node.value === entry.value) continue;
      node.value = entry.value;
      const held = entry.field && heldText(entry.field);
      if (held !== undefined) markHeld(node as TextField, held);
    }
    node.dataset.dirty = "true";
    openEnclosingDetails(node);
  }
  if (!state.focusWasInPanels) return lost;
  const target = state.focused
    ? (find(state.focused.key, state.focused.index) as
        | HTMLInputElement
        | undefined)
    : undefined;
  if (target && !target.disabled) {
    openEnclosingDetails(target);
    target.focus();
    // Focus alone puts the cursor at the end of restored text.
    if (state.focused && state.focused.selectionStart !== null)
      target.setSelectionRange(
        state.focused.selectionStart,
        state.focused.selectionEnd,
      );
    return lost;
  }
  // The control is gone (a row was resolved), so focus the status line.
  root.querySelector<HTMLElement>("[data-project-message]")?.focus();
  return lost;
}
