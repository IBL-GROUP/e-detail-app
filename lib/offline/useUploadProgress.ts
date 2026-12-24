import { useEffect, useRef, useState } from 'react';
import { getUploadProgress, subscribeUploadProgress, type UploadProgress } from '@/lib/offline/outbox';

/** SYNC-FR-020: the call upload in progress (or just finished), for a progress bar. */
export function useUploadProgress(): UploadProgress | null {
  const [progress, setProgress] = useState<UploadProgress | null>(() => getUploadProgress());
  useEffect(() => subscribeUploadProgress(setProgress), []);
  return progress;
}

/**
 * SYNC-FR-020: the calls to show as sent, one at a time. A batch goes up in one
 * request, so the real count jumps when the server answers; the rep should see
 * it move instead (user, 24 Dec 2026). While a request is out the count steps
 * one call per PER_CALL_MS, never past the batch's last call before the server
 * confirms it; when the server answers, it catches up call by call, quickly.
 */
const PER_CALL_MS = 400;
const TICK_MS = 120;

export function useShownSent(progress: UploadProgress | null): number {
  const [shown, setShown] = useState(0);
  const latest = useRef(progress);
  latest.current = progress;
  const run = progress?.startedAt ?? null;

  useEffect(() => {
    // A new upload run (or none): count from zero again.
    setShown(0);
    if (run == null) return;
    const timer = setInterval(() => {
      const p = latest.current;
      if (!p) return;
      const sendingCount = p.sending.length;
      const estimate =
        p.sendingSince != null && sendingCount > 0
          ? p.sent + Math.min(sendingCount - 1, Math.floor((Date.now() - p.sendingSince) / PER_CALL_MS))
          : p.sent;
      const target = Math.min(p.total, Math.max(p.sent, estimate));
      setShown((current) => {
        if (current >= target) return current > p.total ? p.total : current;
        return current + Math.max(1, Math.ceil((target - current) / 6));
      });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [run]);

  return shown;
}

/** Bytes as KB or MB, one decimal place for MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
