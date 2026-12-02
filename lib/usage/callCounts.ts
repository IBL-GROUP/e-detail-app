import { getLocalCalls } from '@/lib/offline/callLedger';
import { todayWorkday } from '@/lib/offline/syncMeta';
import { recordUsageEvent, type UsageUser } from '@/lib/usage/usageLog';

/**
 * SYNC-FR-014: the rep's completed calls today as this phone
 * holds them, and how many of those it has not sent yet — so the usage report
 * can put "made on the phone" next to "received by the server" and show calls
 * still waiting, or lost on the way.
 *
 * Read from the call ledger (every call this phone made, kept after upload).
 * Recorded as a `calls` usage event only when the figures changed since the
 * last one, so it costs nothing when nothing happened.
 */
let lastSent: string | null = null;

/** A call's day on this phone (its local date, as todayWorkday). */
function dayOf(iso: string | undefined, fallbackMs: number): string {
  const ms = iso ? Date.parse(iso) : NaN;
  return todayWorkday(new Date(Number.isFinite(ms) ? ms : fallbackMs));
}

export async function recordCallCounts(user: UsageUser | null | undefined): Promise<void> {
  if (!user?.mieId) return;
  try {
    const today = todayWorkday();
    const mine = (await getLocalCalls()).filter(
      ({ call, recordedAt }) =>
        String(call.tsoid) === String(user.mieId) &&
        call.call_outcome === 'completed' &&
        dayOf(call.call_start_time, recordedAt) === today,
    );
    const made = mine.length;
    const unsent = mine.filter(({ syncedAt }) => syncedAt == null).length;
    const key = `${user.userId}|${today}|${made}|${unsent}`;
    if (key === lastSent) return;
    lastSent = key;
    recordUsageEvent('calls', user, { calls_day: today, calls_made: made, calls_unsent: unsent });
  } catch (error) {
    console.warn('[usage] could not count calls', error);
  }
}
