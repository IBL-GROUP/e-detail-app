/**
 * Where a sync is (SYNC-FR-015) and whether it held the screen up (SYNC-NFR-003).
 */

/** The stages of a sync, in order. */
export type SyncPhase = 'download' | 'prepare' | 'content' | 'save';

export interface SyncProgress {
  phase: SyncPhase;
  /** Bytes (download), decks (prepare) or files (content) done; 0 for save. */
  done: number;
  /** Their total, or 0 when not known yet. */
  total: number;
}

/** Each stage's share of the bar, as [start, end] percent. */
const SPAN: Record<SyncPhase, [number, number]> = {
  download: [0, 50],
  prepare: [50, 60],
  content: [60, 95],
  save: [95, 100],
};

/** The whole sync as 0–100 for the progress bar. */
export function syncPercent(progress: SyncProgress | null): number {
  if (!progress) return 0;
  const [start, end] = SPAN[progress.phase];
  const part = progress.total > 0 ? Math.min(1, progress.done / progress.total) : 0;
  return Math.round(start + (end - start) * part);
}

/** What the rep reads next to the bar. */
export function syncPhaseText(progress: SyncProgress | null): string {
  switch (progress?.phase) {
    case 'prepare':
      return 'Preparing doctors’ slides…';
    case 'content':
      return progress.total > 0
        ? `Saving slides ${progress.done}/${progress.total}`
        : 'Saving slides…';
    case 'save':
      return 'Finishing…';
    default:
      return 'Downloading today’s data…';
  }
}

/** How often the freeze meter ticks. */
const TICK_MS = 50;

/**
 * SYNC-NFR-003: measures how long the screen was held up during a sync. A
 * timer ticks every 50 ms; when it fires late, the JS thread (the one taps and
 * drawing run on) was busy for that long. Keeps the longest hold and the stage
 * it happened in, for the sync's usage event and the dev console.
 */
export function watchFreezes() {
  let phase: SyncPhase = 'download';
  // The stage when the last tick ran: a hold started there.
  let tickPhase: SyncPhase = phase;
  let longest = 0;
  let longestPhase: SyncPhase | null = null;
  let last = Date.now();
  let result: { max_block_ms: number; max_block_step: SyncPhase | null } | null = null;
  const timer = setInterval(() => {
    const now = Date.now();
    const held = now - last - TICK_MS;
    if (held > longest) {
      longest = held;
      longestPhase = tickPhase;
    }
    last = now;
    tickPhase = phase;
  }, TICK_MS);

  return {
    setPhase(next: SyncPhase) {
      phase = next;
    },
    /** Stops the meter (once; later calls return the same); the longest hold as usage-log fields. */
    stop() {
      if (result) return result;
      clearInterval(timer);
      const ms = Math.max(0, Math.round(longest));
      if (__DEV__ && ms >= 200) console.warn(`[sync] the screen froze for ${ms} ms while: ${longestPhase}`);
      result = { max_block_ms: ms, max_block_step: longestPhase };
      return result;
    },
  };
}
