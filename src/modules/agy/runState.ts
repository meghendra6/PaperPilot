declare const addon: any;

export interface AgyRunState {
  processId?: string;
}

export function setAgyRunStateForItem(itemID: number, state: AgyRunState) {
  addon.data.agyRunStates?.set(itemID, state);
}

export function getAgyRunStateForItem(itemID: number) {
  return addon.data.agyRunStates?.get(itemID);
}

export function isAgyRunActiveForItem(itemID: number) {
  return Boolean(
    addon.data.agyRunPollers?.has(itemID) ||
      getAgyRunStateForItem(itemID)?.processId,
  );
}

export function clearAgyRunStateForItem(itemID: number) {
  addon.data.agyRunStates?.delete(itemID);
}
