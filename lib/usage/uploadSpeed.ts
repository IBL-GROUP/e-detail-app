import { syncNetworkFields } from '@/lib/usage/syncNetwork';
import { recordUsageEvent, type UsageUser } from '@/lib/usage/usageLog';

/**
 * SYNC-FR-023: how fast the phone UPLOADS, for
 * the usage report's Internet speed card — beside the download speed the
 * syncs already measure, per connection (Wi-Fi, or mobile data by generation).
 *
 * Timed on real uploads (call batches, doctor-profile batches, visiting-card
 * photos): the bytes that left the phone ÷ the time from the request starting
 * to the LAST byte leaving it — the server's answer is not counted, so a slow
 * server does not read as a slow connection.
 */

/** The signed-in rep the speeds belong to (set by UsageTracker). */
let currentUser: UsageUser | null = null;

export function setUploadSpeedUser(user: UsageUser | null): void {
  currentUser = user;
}

/** Below these an upload is too small or too quick to time fairly. */
const MIN_BYTES = 8 * 1024;
const MIN_MS = 200;

export type UploadKind = 'calls' | 'profiles' | 'card';

/**
 * A stopwatch for one upload: pass `progress` as the request's upload-progress
 * callback, then call `record` once it has finished. Never throws.
 */
export function startUploadTimer(kind: UploadKind) {
  const startedAt = Date.now();
  let sentBytes = 0;
  let lastByteAt = startedAt;
  return {
    progress(loaded: number) {
      if (loaded > sentBytes) {
        sentBytes = loaded;
        lastByteAt = Date.now();
      }
    },
    record() {
      const user = currentUser;
      const ms = lastByteAt - startedAt;
      if (!user || sentBytes < MIN_BYTES || ms < MIN_MS) return;
      void syncNetworkFields()
        .then((net) =>
          recordUsageEvent('upload_speed', user, {
            kind,
            bytes: sentBytes,
            upload_ms: ms,
            // bits ÷ milliseconds = kilobits a second.
            up_kbps: Math.round((sentBytes * 8) / ms),
            net_type: (net.net_type as string | null) ?? null,
            net_gen: (net.net_gen as string | null) ?? null,
            net_link_mbps: (net.net_link_mbps as number | null) ?? null,
          }),
        )
        .catch(() => {});
    },
  };
}
