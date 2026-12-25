/**
 * Multiple reader tabs can show the same paper, including in different
 * windows. Retain the latest pane for callers without a tab. A tab-bound
 * action must wait for its own pane, even if another pane is ready.
 */
type Registration = { value: unknown; tabID?: string };
const registrations = new WeakMap<
  Map<number, unknown>,
  Map<number, Registration[]>
>();

export function getItemBridge<T>(
  bridges: Map<number, T> | undefined,
  itemID: number,
  tabID?: string,
): T | undefined {
  if (!bridges || !tabID) return bridges?.get(itemID);
  const stack = registrations.get(bridges)?.get(itemID);
  return stack?.find((entry) => entry.tabID === tabID)?.value as T | undefined;
}

export function registerItemBridge<T>(
  bridges: Map<number, T> | undefined,
  itemID: number,
  value: T,
  tabID?: string,
): () => void {
  if (!bridges) return () => undefined;
  let byItem = registrations.get(bridges as Map<number, unknown>);
  if (!byItem) {
    byItem = new Map();
    registrations.set(bridges as Map<number, unknown>, byItem);
  }
  const stack = byItem.get(itemID) ?? [];
  const registration = { value, tabID };
  stack.unshift(registration);
  byItem.set(itemID, stack);
  bridges.set(itemID, value);

  let registered = true;
  return () => {
    if (!registered) return;
    registered = false;
    const current = byItem.get(itemID) ?? [];
    const remaining = current.filter((entry) => entry !== registration);
    if (remaining.length) byItem.set(itemID, remaining);
    else byItem.delete(itemID);
    if (bridges.get(itemID) !== value) return;
    if (remaining.length) bridges.set(itemID, remaining[0].value as T);
    else bridges.delete(itemID);
  };
}
