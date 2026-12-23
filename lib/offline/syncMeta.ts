import { readJson, writeJson, removeRaw } from './fileStore';

/**
 * Tracks which workday the cached data belongs to. The app compares
 * `lastSyncedFor` against today's workday to decide whether it already has
 * today's data (set during the overnight/background sync) or must catch up.
 *
 * NOTE: today this is computed on-device. When the backend starts returning a
 * "workday date" in the daily payload, stamp that value instead to avoid any
 * before/after-midnight off-by-one.
 */
const META_KEY = 'sync-meta';

export interface SyncMeta {
  lastSyncedFor: string | null; // YYYY-MM-DD workday the data is for
  lastSyncedAt: string | null; // ISO timestamp of the last successful sync
  /** The server's data version that sync came with (SYNC-FR-019); absent before 1.0.22. */
  syncVersion?: string | null;
}

const EMPTY: SyncMeta = { lastSyncedFor: null, lastSyncedAt: null };

/**
 * SYNC-FR-002 (b): the day the new-day catch-up already ran for a user, kept on
 * the device so it runs once a day, the first time the app is open and online
 * that day — not again after an app restart.
 */
const DAY_SYNC_KEY = 'day-auto-sync';

export async function dayCatchupRan(userId: string, day: string): Promise<boolean> {
  const done = await readJson<{ userId: string; day: string }>(DAY_SYNC_KEY);
  return done?.userId === userId && done?.day === day;
}

export async function markDayCatchup(userId: string, day: string): Promise<void> {
  await writeJson(DAY_SYNC_KEY, { userId, day });
}

/** Local workday as YYYY-MM-DD. */
export function todayWorkday(date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export async function getSyncMeta(): Promise<SyncMeta> {
  return (await readJson<SyncMeta>(META_KEY)) ?? EMPTY;
}

export async function setSyncMeta(meta: SyncMeta): Promise<void> {
  await writeJson(META_KEY, meta);
}

export async function clearSyncMeta(): Promise<void> {
  await removeRaw(META_KEY);
}
