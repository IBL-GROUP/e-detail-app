import type { SyncNowResult } from './doctorProfileOutbox';

/**
 * DINFO-FR-007: an upload that never got an answer (no signal, "Network
 * Error", a timeout) — the profile waits as a draft and uploads by itself.
 * A server refusal always carries "(HTTP nnn)" from failureReason.
 */
export function isConnectionFailure(result: SyncNowResult): boolean {
  if (result.synced) return false;
  if (result.offline) return true;
  if (!result.error) return false;
  // Refused and dropped from the queue (syncDoctorProfileNow) says so in words.
  if (/refused/i.test(result.error)) return false;
  return !/\(HTTP \d{3}\)/.test(result.error);
}
