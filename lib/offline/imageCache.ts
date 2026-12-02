import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { readJson, writeJson } from './fileStore';
import { hasWorkingInternet } from '@/lib/usage/syncNetwork';

/**
 * Downloads slide images to the device so they can be shown offline, and maps
 * each remote URL to its local file URI. The manifest is held in memory for
 * synchronous lookup (slides resolve their image during a React Query `select`).
 */
const MANIFEST_KEY = 'image-manifest';
const IMAGES_DIR = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}offline-images/`
  : null;

type Manifest = Record<string, string>; // remoteUrl -> localUri

let manifest: Manifest = {};
let loaded = false;

function hashUrl(url: string): string {
  let hash = 0;
  for (let i = 0; i < url.length; i += 1) {
    hash = (hash * 31 + url.charCodeAt(i)) | 0;
  }
  const match = url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  const ext = match ? match[1].toLowerCase() : 'img';
  return `${Math.abs(hash).toString(36)}.${ext}`;
}

/** Load the manifest into memory. Call once at startup before resolving. */
export async function loadImageManifest(): Promise<void> {
  if (loaded) return;
  manifest = (await readJson<Manifest>(MANIFEST_KEY)) ?? {};
  loaded = true;
}

/** Synchronous: returns the local URI if cached, otherwise the original URL. */
export function resolveCachedImage(url: string | undefined): string | undefined {
  if (!url) return url;
  return manifest[url] ?? url;
}

async function ensureDir(): Promise<void> {
  if (!IMAGES_DIR) return;
  const info = await FileSystem.getInfoAsync(IMAGES_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(IMAGES_DIR, { intermediates: true });
  }
}

/** Downloads already running, so two screens asking at once fetch an image once. */
const inFlight = new Map<string, Promise<unknown>>();
/** Parallel downloads — a few at once, so the first slides land first. */
const PRELOAD_CONCURRENCY = 3;

/** A server answer that will not change on a retry (the file is gone, or not allowed). */
class PermanentDownloadError extends Error {}

/**
 * The phone has no internet: the rest of the run stops at once instead of
 * trying every remaining file 3 times. In 1.0.21 a connection lost early in the
 * slide phase kept the sync on "Saving slides…" for minutes (≈4 s per file) —
 * on a first sync behind the full-screen gate. What is left is fetched by the
 * top-up when the internet comes back (SYNC-FR-010).
 */
class OfflineDownloadError extends Error {}

/** A file's size on disk; 0 when it is not there. */
async function sizeOnDisk(uri: string): Promise<number> {
  try {
    const info = await FileSystem.getInfoAsync(uri);
    return info.exists && typeof info.size === 'number' ? info.size : 0;
  } catch {
    return 0;
  }
}

/** A response header, whatever case the platform gives its name in. */
function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  return Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
}

/** Bytes of a file still being downloaded: kept when cut off, so the next try resumes it. */
const PART_SUFFIX = '.part';

/**
 * SYNC-FR-018: a cut-off download resumes from where it stopped. Android keeps
 * what arrived in `<file>.part`; the next try (a retry, the next sync, or the
 * top-up when the internet returns) asks only for the rest (HTTP Range) and
 * appends it. Other platforms cannot resume and start the file again.
 */
const CAN_RESUME = Platform.OS === 'android';

/** Downloads one file unless it is already on the phone; returns the bytes downloaded now (0 when it was there). */
async function downloadOne(url: string): Promise<number> {
  if (!IMAGES_DIR) return 0;
  const existing = manifest[url];
  if (existing) {
    const info = await FileSystem.getInfoAsync(existing);
    if (info.exists) return 0;
  }
  const target = `${IMAGES_DIR}${hashUrl(url)}`;
  const part = `${target}${PART_SUFFIX}`;
  const dropPart = () => FileSystem.deleteAsync(part, { idempotent: true }).catch(() => undefined);

  const resumeFrom = CAN_RESUME ? await sizeOnDisk(part) : 0;
  if (!CAN_RESUME) await dropPart();
  const task = FileSystem.createDownloadResumable(
    url,
    part,
    {},
    undefined,
    resumeFrom > 0 ? String(resumeFrom) : undefined,
  );

  let result: FileSystem.FileSystemDownloadResult | undefined;
  try {
    result = await task.downloadAsync();
  } catch (error) {
    // Cut off: on Android what arrived stays in the .part file for next time.
    if (!CAN_RESUME) await dropPart();
    throw error;
  } finally {
    // downloadAsync() subscribes a progress listener that only pause/cancel
    // remove, so every finished download left one behind: hundreds per sync,
    // each run on every later progress event. Remove it ourselves.
    try {
      (task as unknown as { removeSubscription?: () => void }).removeSubscription?.();
    } catch {
      // Never let the cleanup fail a download.
    }
  }
  if (!result) throw new Error('download stopped');

  const { status } = result;
  if (resumeFrom > 0 && status === 200) {
    // The server sent the whole file instead of the rest, and it was added
    // after the part already here — the file is wrong. Start it again.
    await dropPart();
    throw new Error('resume not supported by the server; starting the file again');
  }
  if (status === 416) {
    // The part no longer fits the file on the server: start it again.
    await dropPart();
    throw new Error('HTTP 416');
  }
  if (status < 200 || status >= 300) {
    // The body of an error answer was written to the file: never keep it.
    await dropPart();
    const transient = status >= 500 || status === 408 || status === 429;
    const error = `HTTP ${status}`;
    throw transient ? new Error(error) : new PermanentDownloadError(error);
  }

  // Complete? A resumed file must be as long as the server says the whole is
  // (Content-Range "bytes 1000-4999/5000"); anything else is started again.
  const size = await sizeOnDisk(part);
  const total = Number(header(result.headers, 'content-range')?.match(/\/(\d+)\s*$/)?.[1]);
  if (status === 206 && Number.isFinite(total) && total > 0 && size !== total) {
    await dropPart();
    throw new Error(`incomplete file (${size} of ${total} bytes)`);
  }
  await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
  await FileSystem.moveAsync({ from: part, to: target });
  manifest[url] = target;
  return Math.max(0, size - resumeFrom);
}

/**
 * SYNC-FR-009: a content file that fails is tried up to 3 times in all, 1 s and
 * then 3 s apart. A 4xx answer (other than 408 / 429) is final: it is not retried.
 */
const RETRY_DELAYS_MS = [1_000, 3_000];

async function downloadWithRetry(url: string): Promise<number> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await downloadOne(url);
    } catch (error) {
      if (error instanceof PermanentDownloadError) throw error;
      // No answer at all (not an HTTP status we threw): is the phone offline?
      const httpAnswer = /^HTTP \d|resume not supported|incomplete file/.test(String((error as Error)?.message));
      if (!httpAnswer && !(await hasWorkingInternet())) throw new OfflineDownloadError('offline');
      if (attempt >= RETRY_DELAYS_MS.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/**
 * SYNC-BR-003: content downloads stop while the phone has less than this much
 * free storage, so offline slides never fill the phone.
 */
export const MIN_FREE_BYTES = 200 * 1024 * 1024;
/** Free storage is read again after this many downloads. */
const SPACE_CHECK_EVERY = 10;

/** True when the phone is known to be below MIN_FREE_BYTES. Unknown counts as enough. */
async function storageTooLow(): Promise<boolean> {
  try {
    return (await FileSystem.getFreeDiskStorageAsync()) < MIN_FREE_BYTES;
  } catch {
    return false;
  }
}

export interface DownloadProgress {
  total: number;
  done: number;
}

/** How complete the offline content is (SYNC-FR-010). */
export interface ContentCacheState {
  /** Content files the day's data uses. */
  total: number;
  /** Of those, how many are not on the phone yet. */
  missing: number;
  /** Downloads stopped because the phone is low on storage (SYNC-BR-003). */
  lowStorage: boolean;
  /** This run only (SYNC-FR-016): files actually downloaded, and their bytes. */
  downloadedFiles?: number;
  downloadedBytes?: number;
}

/** The content files of the last sync, so missing ones can be fetched later. */
const WANTED_KEY = 'image-wanted';
let wantedUrls: string[] = [];
let wantedLoaded = false;
let lowStorage = false;

async function loadWanted(): Promise<void> {
  if (wantedLoaded) return;
  wantedUrls = (await readJson<string[]>(WANTED_KEY)) ?? [];
  wantedLoaded = true;
}

/** Synchronous, after loadContentCacheState(): what the screens show. */
export function contentCacheState(): ContentCacheState {
  if (Platform.OS === 'web' || !IMAGES_DIR) return { total: 0, missing: 0, lowStorage: false };
  return {
    total: wantedUrls.length,
    missing: wantedUrls.filter((url) => !manifest[url]).length,
    lowStorage,
  };
}

/** Loads the manifest and the last sync's file list, then reports the state. */
export async function loadContentCacheState(): Promise<ContentCacheState> {
  await loadImageManifest();
  await loadWanted();
  return contentCacheState();
}

/**
 * Downloads every URL not yet on the phone, a few at a time, each with retries
 * (SYNC-FR-009), stopping when storage runs low (SYNC-BR-003). A download the
 * doctor screen's preload already started is joined, not repeated (inFlight).
 */
async function downloadMissing(
  urls: string[],
  onProgress?: (progress: DownloadProgress) => void,
): Promise<{ files: number; bytes: number }> {
  const total = urls.length;
  let done = 0;
  // What this run actually downloaded (a file already on the phone, or one a
  // preload was already fetching, adds nothing).
  const got = { files: 0, bytes: 0 };
  let sinceCheck = 0;
  lowStorage = await storageTooLow();
  const queue = lowStorage ? [] : [...urls];

  const worker = async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      if (++sinceCheck >= SPACE_CHECK_EVERY) {
        sinceCheck = 0;
        if (await storageTooLow()) {
          lowStorage = true;
          queue.length = 0;
        }
      }
      if (lowStorage) break;
      try {
        const joined = inFlight.get(url);
        if (joined) {
          await joined;
        } else {
          const job = downloadWithRetry(url).finally(() => inFlight.delete(url));
          inFlight.set(url, job);
          const bytes = await job;
          if (bytes > 0) {
            got.files += 1;
            got.bytes += bytes;
          }
        }
      } catch (error) {
        if (error instanceof OfflineDownloadError) {
          // Offline: stop this run; the top-up fetches the rest when back online.
          queue.length = 0;
        } else {
          console.warn('[offline] content download failed', url, error);
        }
      } finally {
        done += 1;
        onProgress?.({ total, done });
      }
    }
  };
  await Promise.all(Array.from({ length: PRELOAD_CONCURRENCY }, worker));
  // Stopped early: say the count is complete, so a progress bar finishes.
  if (done < total) onProgress?.({ total, done: total });
  return got;
}

/**
 * Ensures every URL in `urls` is available locally and prunes images that are
 * no longer needed. Web has no file system download, so it is a no-op there
 * (the browser/expo-image cache handles it). A failed file never fails the
 * sync: it is counted as missing and fetched later (SYNC-FR-010).
 */
export async function syncImages(
  urls: string[],
  onProgress?: (progress: DownloadProgress) => void,
): Promise<ContentCacheState> {
  await loadImageManifest();
  await loadWanted();

  if (Platform.OS === 'web' || !IMAGES_DIR) {
    return contentCacheState();
  }

  await ensureDir();

  const wanted = [...new Set(urls.filter(Boolean))];
  wantedUrls = wanted;
  await writeJson(WANTED_KEY, wantedUrls);

  // Download anything missing (or whose file vanished), a few at a time —
  // one after another made a big deck take minutes on a slow connection.
  const got = await downloadMissing(wanted, onProgress);

  // Prune cached images no longer referenced.
  const keep = new Set(wanted);
  for (const url of Object.keys(manifest)) {
    if (!keep.has(url)) {
      const localUri = manifest[url];
      delete manifest[url];
      try {
        const info = await FileSystem.getInfoAsync(localUri);
        if (info.exists) await FileSystem.deleteAsync(localUri, { idempotent: true });
      } catch {
        // ignore prune errors
      }
    }
  }

  // A half-downloaded file (SYNC-FR-018) for content no longer used is dropped
  // too; one still wanted is kept, so it resumes.
  try {
    const keepParts = new Set(wanted.map((url) => `${hashUrl(url)}${PART_SUFFIX}`));
    for (const name of await FileSystem.readDirectoryAsync(IMAGES_DIR)) {
      if (name.endsWith(PART_SUFFIX) && !keepParts.has(name)) {
        await FileSystem.deleteAsync(`${IMAGES_DIR}${name}`, { idempotent: true });
      }
    }
  } catch {
    // ignore prune errors
  }

  await writeJson(MANIFEST_KEY, manifest);
  return { ...contentCacheState(), downloadedFiles: got.files, downloadedBytes: got.bytes };
}

/** Only one top-up at a time. */
let topUp: Promise<ContentCacheState> | null = null;

/**
 * SYNC-FR-010: fetches the last sync's content files that are still not on the
 * phone, without a full sync — when the internet comes back, when the app
 * returns to the foreground, or from Sync Details. Prunes nothing.
 */
export function downloadMissingContent(
  onProgress?: (progress: DownloadProgress) => void,
): Promise<ContentCacheState> {
  topUp ??= (async () => {
    await loadContentCacheState();
    if (Platform.OS === 'web' || !IMAGES_DIR) return contentCacheState();
    const missing = wantedUrls.filter((url) => !manifest[url]);
    if (missing.length > 0) {
      await ensureDir();
      await downloadMissing(missing, onProgress);
      await writeJson(MANIFEST_KEY, manifest);
    }
    return contentCacheState();
  })().finally(() => {
    topUp = null;
  });
  return topUp;
}

/**
 * Makes sure these images are on the device, downloading only the missing
 * ones, in deck order. Unlike syncImages it prunes nothing — it tops up the
 * cache for one deck. Used to preload a call's slides while the rep is still
 * on the doctor's screen, so a deck that changed since the last sync (or
 * whose download failed then) does not have to come over a weak connection
 * once the call has started. Best-effort: a failed download is skipped.
 */
export async function ensureImagesCached(urls: string[]): Promise<void> {
  await loadImageManifest();
  if (Platform.OS === 'web' || !IMAGES_DIR) return;
  await ensureDir();

  // downloadOne skips anything already on disk, so every URL can go in.
  const queue = [...new Set(urls.filter(Boolean))];
  let added = false;

  const worker = async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      const had = manifest[url];
      let job = inFlight.get(url);
      if (!job) {
        job = downloadOne(url)
          .catch((error) => console.warn('[offline] preload failed', url, error))
          .finally(() => inFlight.delete(url));
        inFlight.set(url, job);
      }
      await job;
      if (manifest[url] && manifest[url] !== had) added = true;
    }
  };
  await Promise.all(Array.from({ length: PRELOAD_CONCURRENCY }, worker));

  if (added) await writeJson(MANIFEST_KEY, manifest);
}

/** Wipe all cached images + manifest (used on logout). */
export async function clearImageCache(): Promise<void> {
  manifest = {};
  loaded = true;
  wantedUrls = [];
  wantedLoaded = true;
  lowStorage = false;
  await writeJson(MANIFEST_KEY, manifest);
  await writeJson(WANTED_KEY, wantedUrls);
  if (Platform.OS !== 'web' && IMAGES_DIR) {
    try {
      const info = await FileSystem.getInfoAsync(IMAGES_DIR);
      if (info.exists) await FileSystem.deleteAsync(IMAGES_DIR, { idempotent: true });
    } catch {
      // ignore
    }
  }
}
