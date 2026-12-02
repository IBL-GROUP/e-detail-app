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
 */
const MIN_CHARS = 1024;
const MAX_CHARS = 1_000_000;

export async function postCompressed<T>(url: string, body: unknown): Promise<T> {
  const json = JSON.stringify(body);
  if (json.length < MIN_CHARS || json.length > MAX_CHARS) {
    return axios.post(url, body) as unknown as Promise<T>;
  }
  const packed = gzipSync(strToU8(json), { level: 6 });
  try {
    return (await axios.post(url, packed, {
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      // Send the packed bytes as they are (axios would otherwise re-encode them).
      transformRequest: [(data) => data],
    })) as unknown as T;
  } catch (error) {
    // 415: a server that does not accept packed bodies — send it plain instead.
    if ((error as { response?: { status?: number } })?.response?.status === 415) {
      return axios.post(url, body) as unknown as Promise<T>;
    }
    throw error;
  }
}
