declare const addon: any;

export function clearAgyPollerForItem(itemID: number) {
  const poller = addon.data.agyRunPollers?.get(itemID);
  if (poller) {
    clearInterval(poller);
    addon.data.agyRunPollers?.delete(itemID);
  }
}

/** Clears `poller` only while it is still the item's registered poller. */
export function clearAgyPollerIfOwned(
  itemID: number,
  poller: ReturnType<typeof setInterval>,
) {
  clearInterval(poller);
  if (addon.data.agyRunPollers?.get(itemID) === poller)
    addon.data.agyRunPollers?.delete(itemID);
}
