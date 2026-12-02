import type { Query } from '@tanstack/react-query';
import type { Persister, PersistedClient } from '@tanstack/react-query-persist-client';
import { afterInteractions } from '@/lib/afterInteractions';
import { readJson, writeRaw, removeRaw } from './fileStore';
import { inSlices } from './slices';

/**
 * Persists the React Query cache to the device so the doctor lists, forcing
 * rows and other JSON survive app restarts and remain available offline.
 * Writes are throttled to avoid hammering the file system.
 */
const CLIENT_KEY = 'react-query-cache';
/**
 * How often, at most, the whole cache is written. Each write turns the ENTIRE
 * cache — every doctor, every deck, Content, Analytics — into one JSON string on
 * the JS thread, which is the thread taps run on. At 1.5s a tab switch (which
 * refreshes that screen's data) reliably set a write going just as the next tap
 * landed, and the tap waited for it. Fewer writes, and only once the UI is idle
 * (see flush), keep it out of the way. Sync still saves explicitly at its end.
 */
const WRITE_THROTTLE_MS = 4000;

// Bump when the cached data shape changes, to invalidate stale caches.
// Shared by the React provider and the headless background sync.
// v2: doctor rows gained pmdc / class / last-visit (and dropped the GPS
// "location" field), so any v1 cache must be discarded on upgrade.
// v3: the sales summary gained byBrand, byCustomer and the monthly target. A v2
// cache holds responses from before those existed, and because sales is held for
// 30 minutes those stale rows kept rendering an empty Sales by Brand chart long
// after the backend started returning brands.
// v4: doctor profiles gained practiceSites, every practice location
// (DINFO-DATA-003); a v3 cache only holds primary/secondary.
// v5: assigned doctors and profiles gained their approval status, reason and
// note (DINFO-DATA-005); a v4 cache would show "Captured" until refetched.
export const CACHE_BUSTER = 'v5';

/**
 * The cache as JSON text, built a few queries per slice (lib/offline/slices.ts)
 * rather than in one JSON.stringify: the whole cache — every deck — at once
 * held the JS thread long enough to freeze the screen. Same text either way.
 */
async function serializeInSlices(client: PersistedClient): Promise<string> {
  const { queries } = client.clientState;
  const parts: string[] = new Array(queries.length);
  await inSlices(queries.length, (i) => {
    parts[i] = JSON.stringify(queries[i]);
  });
  const MARK = '"__queries__"';
  const skeleton = JSON.stringify({
    ...client,
    clientState: { ...client.clientState, queries: '__queries__' },
  });
  // A function, not a string: a replacement STRING reads $&, $', $` and $$ in
  // the cached data as patterns and would corrupt the saved file.
  const list = `[${parts.join(',')}]`;
  return skeleton.replace(MARK, () => list);
}

export function createFilePersister(): Persister {
  let pending: PersistedClient | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Writes one after another, so a slower, older write can never land after a
  // newer one and leave stale data on disk.
  let writing: Promise<void> = Promise.resolve();

  const flush = () => {
    timer = null;
    // After any transition or touch handling in progress — never in the middle
    // of one — and never more than 1.5s later, so the write always happens.
    afterInteractions(() => {
      if (pending) {
        const toWrite = pending;
        pending = null;
        writing = writing
          .then(async () => writeRaw(CLIENT_KEY, await serializeInSlices(toWrite)))
          .catch((error) => console.warn('[offline] cache save failed', error));
      }
    });
  };

  return {
    persistClient(client) {
      pending = client;
      if (!timer) {
        timer = setTimeout(flush, WRITE_THROTTLE_MS);
      }
    },
    async restoreClient() {
      return (await readJson<PersistedClient>(CLIENT_KEY)) ?? undefined;
    },
    async removeClient() {
      pending = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      // A save still running would otherwise put the cache back after this.
      await writing;
      await removeRaw(CLIENT_KEY);
    },
  };
}

// Single shared instance used by both the React provider and the headless
// background sync (so they read/write the same cache file).
export const filePersister = createFilePersister();

/**
 * Which queries are written to the device: any that HOLDS DATA. A refresh that
 * fails (no signal, or a 410 from a network in the way) marks the query
 * 'error' but keeps its data — saving only 'success' ones used to drop that
 * data from disk on the next save, so after the app restarted a doctor's slides
 * were gone ("The content for this call is not on the phone yet") although the
 * last sync had put them there. Nothing without data — loading, never fetched
 * — is saved, as before.
 */
export const shouldPersistQuery = (query: Query): boolean => query.state.data !== undefined;
