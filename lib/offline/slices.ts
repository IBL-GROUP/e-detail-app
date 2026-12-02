/**
 * Sync work in small slices, so the app never freezes while it runs.
 *
 * Sync shares the JS thread with the screen: taps, scrolling and renders all
 * wait while it works. So the heavy steps (reading the day's data, filling the
 * cache, saving it) are cut into slices of at most SLICE_MS, with the thread
 * handed back to the screen between them. A tap waits a few milliseconds at
 * most, which the rep cannot feel (user, 25 Nov 2026: "no freezing at all").
 */

/** Longest one slice of sync work may hold the JS thread. */
export const SLICE_MS = 8;

/** Hands the JS thread back to the screen for one turn. */
export const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Runs `step(i)` for every i from 0 to count − 1, in order, at most SLICE_MS
 * at a time, yielding to the screen between slices. `slice` wraps each slice
 * (e.g. a React Query notification batch) and defaults to running it as is.
 */
export async function inSlices(
  count: number,
  step: (i: number) => void,
  slice: (run: () => void) => void = (run) => run(),
): Promise<void> {
  let i = 0;
  while (i < count) {
    const startedAt = Date.now();
    slice(() => {
      do {
        step(i);
        i += 1;
      } while (i < count && Date.now() - startedAt < SLICE_MS);
    });
    if (i < count) await yieldToUi();
  }
}
