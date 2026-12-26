import { readJson, writeJson } from '@/lib/offline/fileStore';

/**
 * TEL-FR-005 (app side): when calls or doctor profiles last went up, and the
 * last reason an upload failed — sent in the app's "still alive" note so the
 * usage report can say why a tablet is stuck.
 */
export interface UploadHealth {
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

const KEY = 'upload-health';
let cache: UploadHealth | null = null;

export async function getUploadHealth(): Promise<UploadHealth> {
  if (cache) return cache;
  cache = (await readJson<UploadHealth>(KEY)) ?? { lastOkAt: null, lastError: null, lastErrorAt: null };
  return cache;
}

/** An upload the server answered (calls or profiles accepted). */
export async function recordUploadOk(): Promise<void> {
  const current = await getUploadHealth();
  cache = { ...current, lastOkAt: new Date().toISOString() };
  await writeJson(KEY, cache).catch(() => {});
}

/** An upload that did not get through: the server's reason with its status. */
export async function recordUploadError(error: any, fallback = 'upload failed'): Promise<void> {
  const status = error?.response?.status;
  const fromServer = error?.response?.data?.message;
  const text = String(fromServer || error?.message || fallback);
  const current = await getUploadHealth();
  cache = {
    ...current,
    lastError: (status ? `${text} (HTTP ${status})` : text).slice(0, 300),
    lastErrorAt: new Date().toISOString(),
  };
  await writeJson(KEY, cache).catch(() => {});
}
