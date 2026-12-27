import { getLocalCalls } from '@/lib/offline/callLedger';
import { todayWorkday } from '@/lib/offline/syncMeta';
import { recordUsageEvent, type UsageUser } from '@/lib/usage/usageLog';

/**
 * SYNC-FR-014: the rep's completed calls today as this phone
 * holds them, and how many of those it has not sent yet — so the usage report
 * can put "made on the phone" next to "received by the server" and show calls
 * still waiting.
 *
 * TEL-FR-008: counted the way the server counts. A repeat call to the same
 * doctor within 5 minutes of a call is the same visit: the server joins it to
 * the first ("merged") and never counts it, so it is not counted here either
 * (Rimsha Javaid, 26 Dec 2026: the phone said 7, the server 6 + 1 joined).
 *
 * Read from the call ledger (every call this phone made, kept after upload).
 * Recorded as a `calls` usage event only when the figures changed since the
 * last one, so it costs nothing when nothing happened.
 */
let lastSent: string | null = null;

/** The server's same-visit window (routes.calls.js SAME_VISIT_MINUTES). */
const SAME_VISIT_MS = 5 * 60 * 1000;

interface Visit {
  doctor: string;
  start: number;
  end: number;
  /** The first call of the visit — the one the server counts — not sent yet. */
  unsent: boolean;
}

/**
 * Folds repeat calls into visits as the server does: same doctor, and the call
 * starts no later than 5 minutes after the visit ends (and ends no earlier than
 * 5 minutes before it starts). Calls are taken in start order.
 */
export function countVisits(
  calls: { doctor: string; start: number; end: number; unsent: boolean }[],
): { made: number; unsent: number } {
  const sorted = [...calls].sort((a, b) => a.start - b.start);
  const visits: Visit[] = [];
  for (const call of sorted) {
    const visit = visits.find(
      (v) =>
        v.doctor === call.doctor &&
        call.start <= v.end + SAME_VISIT_MS &&
        call.end >= v.start - SAME_VISIT_MS,
    );
    if (visit) {
      visit.start = Math.min(visit.start, call.start);
      visit.end = Math.max(visit.end, call.end);
      continue;
    }
    visits.push({ ...call });
  }
  return { made: visits.length, unsent: visits.filter((v) => v.unsent).length };
}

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
    const { made, unsent } = countVisits(
      mine.map(({ call, recordedAt, syncedAt }) => {
        const start = Date.parse(call.call_start_time ?? '') || recordedAt;
        const end = Date.parse(call.call_end_time ?? '') || start;
        return { doctor: String(call.doctorid ?? ''), start, end, unsent: syncedAt == null };
      }),
    );
    const key = `${user.userId}|${today}|${made}|${unsent}`;
    if (key === lastSent) return;
    lastSent = key;
    recordUsageEvent('calls', user, { calls_day: today, calls_made: made, calls_unsent: unsent });
  } catch (error) {
    console.warn('[usage] could not count calls', error);
  }
}
