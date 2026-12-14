/**
 * Whether a call screen is open (SYNC-FR-019). The "server data changed" sync
 * waits while one is: it could replace the doctor's deck and prune slide images
 * the open call is showing. It runs on the next return to the app instead.
 */
let openCalls = 0;

export function markCallOpen(): () => void {
  openCalls += 1;
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    openCalls = Math.max(0, openCalls - 1);
  };
}

export function isCallOpen(): boolean {
  return openCalls > 0;
}
