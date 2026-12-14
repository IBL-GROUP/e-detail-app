/**
 * DINFO-DATA-006 — which synced device copies of doctor profiles the server no
 * longer has. Pure, so it is unit-tested on its own (tests/staleProfileCopies.test.cjs).
 *
 * A copy is stale only when ALL hold:
 *  - it has synced (a copy still waiting to sync is never dropped);
 *  - the server's assigned list has that doctor and says NOT filled;
 *  - that list was REQUESTED after the copy synced, so it cannot be an answer
 *    the server gave before it had the profile;
 *  - the list was fetched in this session (`requestedAt` known) — a list
 *    restored from the saved cache after a restart never drops anything.
 */
export interface StaleCheckCopy {
  clientLocalId: string;
  syncedAt: string | null;
  pmdcNumber: unknown;
}

export interface StaleCheckRow {
  pmdcNumber: unknown;
  filled?: boolean | null;
}

export const pmdcKey = (value: unknown) => String(value ?? '').trim().toUpperCase();

export function staleSyncedCopies<T extends StaleCheckCopy>(
  copies: T[],
  serverRows: StaleCheckRow[] | undefined | null,
  requestedAt: number | undefined | null,
): T[] {
  if (!serverRows || !requestedAt || !Number.isFinite(requestedAt)) return [];
  const filledByPmdc = new Map<string, boolean>();
  for (const row of serverRows) {
    const key = pmdcKey(row.pmdcNumber);
    if (!key) continue;
    // A doctor listed twice counts as filled if any row says so.
    filledByPmdc.set(key, Boolean(filledByPmdc.get(key)) || row.filled === true);
  }
  return copies.filter((copy) => {
    if (copy.syncedAt == null) return false;
    const synced = Date.parse(copy.syncedAt);
    if (!Number.isFinite(synced) || requestedAt <= synced) return false;
    const key = pmdcKey(copy.pmdcNumber);
    return Boolean(key) && filledByPmdc.has(key) && filledByPmdc.get(key) === false;
  });
}
