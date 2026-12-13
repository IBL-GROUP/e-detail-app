/**
 * localStorage writes for the web build that never lose a call silently.
 *
 * The browser gives a site about 5 MB. The web build also keeps the whole
 * React Query cache and each rep's planned-doctor list there, so the space
 * can run out. A write that fails was swallowed before, which dropped the call
 * before it was ever sent.
 *
 * Here a failed write first frees the space held by data that can be fetched
 * again (the query cache and the planned lists), then tries once more. If it
 * still fails it THROWS, so the caller knows the call was not stored.
 */

/** Keys holding data the app can download again. Safe to remove. */
const REBUILDABLE_PREFIXES = [
  'e-detail-offline:react-query-cache',
  'e_detail_app_planned_bulk',
];

function freeRebuildableSpace(): boolean {
  let freed = false;
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const key = localStorage.key(i);
    if (key && REBUILDABLE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      localStorage.removeItem(key);
      freed = true;
    }
  }
  return freed;
}

export function setItemOrThrow(key: string, value: string): void {
  if (typeof localStorage === 'undefined') {
    throw new Error('localStorage is not available');
  }
  try {
    localStorage.setItem(key, value);
    return;
  } catch (error) {
    if (!freeRebuildableSpace()) throw error;
    console.warn('[storage] browser storage was full; cleared cached data to save the call');
  }
  // Second and last try. Throws if the space is still not enough.
  localStorage.setItem(key, value);
}
