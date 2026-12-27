import { gzipSync, strToU8 } from 'fflate';
import axios from '@/config/axios';

/**
 * SYNC-FR-017: uploads the rep's queued work gzip-compressed. Batches of calls,
 * patients, doctor profiles and usage events are JSON that packs to a fraction
 * of its size, so they go up faster and cheaper on a weak mobile connection.
 * The server unpacks them itself (express.json reads Content-Encoding: gzip).
 *
 * Only bodies between MIN and MAX are packed: a tiny body gains nothing, and a
 * very large one (e.g. embedded images, which barely pack) would hold the
 * screen while it is compressed. Those go up as plain JSON, as before.
 *
 * Packing is an optimisation, never a condition of delivery. In 1.0.21 every
 * packed upload failed on the phone and only a 415 fell back to plain JSON, so
 * anything over 1 KB never left: completed calls stayed "started" on the
 * server, and the usage report showed one sign-in and no syncs. Now ANY failed
 * packed upload is sent again as plain JSON, except a refused sign-in (401/403),
 * which plain JSON would only repeat. A network error falls back too: a packed
 * body the phone cannot send looks exactly like being offline, and when the
 * phone really is offline the plain retry fails the same way and the batch
 * stays queued. Every batch endpoint de-duplicates (client_call_id,
 * client_patient_id, client_local_id, event id), so a resend never doubles a row.
 *
 * Once plain JSON has gone through after a packed failure, packing is switched
 * off for the rest of the app session, so a phone that cannot pack does not
 * pay for two requests on every upload.
 */
const MIN_CHARS = 1024;
const MAX_CHARS = 1_000_000;

let packingOff = false;

const statusOf = (error: unknown) =>
  (error as { response?: { status?: number } })?.response?.status;

// `timeout`: how long to wait for the answer, when an upload needs longer than
// the default (call batches: CALL-API-001). `onUploadProgress`: bytes of the
// body sent so far, as they go over the network (SYNC-FR-020).
export async function postCompressed<T>(
  url: string,
  body: unknown,
  {
    timeout,
    onUploadProgress,
    onBodySize,
  }: {
    timeout?: number;
    onUploadProgress?: (sentBytes: number) => void;
    /** SYNC-FR-023: the size of the body that actually goes over the network (packed or plain). */
    onBodySize?: (bytes: number) => void;
  } = {},
): Promise<T> {
  const json = JSON.stringify(body);
  const plainBytes = () => strToU8(json).length;
  const wait = {
    ...(timeout ? { timeout } : {}),
    ...(onUploadProgress ? { onUploadProgress: (e: { loaded: number }) => onUploadProgress(e.loaded) } : {}),
  };
  if (packingOff || json.length < MIN_CHARS || json.length > MAX_CHARS) {
    onBodySize?.(plainBytes());
    return axios.post(url, body, wait) as unknown as Promise<T>;
  }
  try {
    const packed = gzipSync(strToU8(json), { level: 6 });
    onBodySize?.(packed.length);
    return (await axios.post(url, packed, {
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      // Send the packed bytes as they are (axios would otherwise re-encode them).
      transformRequest: [(data) => data],
      ...wait,
    })) as unknown as T;
  } catch (error) {
    const status = statusOf(error);
    if (status === 401 || status === 403) throw error;
    console.warn('[upload] packed upload failed, sending plain JSON', status ?? (error as Error)?.message);
    onBodySize?.(plainBytes());
    const result = (await axios.post(url, body, wait)) as unknown as T;
    packingOff = true;
    return result;
  }
}
