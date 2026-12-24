import { useEffect, useState } from 'react';
import { getUploadProgress, subscribeUploadProgress, type UploadProgress } from '@/lib/offline/outbox';

/** SYNC-FR-020: the call upload in progress (or just finished), for a progress bar. */
export function useUploadProgress(): UploadProgress | null {
  const [progress, setProgress] = useState<UploadProgress | null>(() => getUploadProgress());
  useEffect(() => subscribeUploadProgress(setProgress), []);
  return progress;
}

/** Bytes as KB or MB, one decimal place for MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
