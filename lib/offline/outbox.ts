import * as Crypto from 'expo-crypto';
import NetInfo from '@react-native-community/netinfo';

import {
  postCallsBatch,
  type BatchCallItem,
  type CallTrackingInput,
} from '@/api/calls';
import { startUploadTimer } from '@/lib/usage/uploadSpeed';
import {
  openOutbox,
  dbInsert,
  dbCount,
  dbGetBatch,
  dbDelete,
  dbUpdateFailed,
} from './outboxStore';
import { initCallLedger, markLocalCallSynced, recordLocalCall } from './callLedger';
import { recordUploadError, recordUploadOk } from '@/lib/health/uploadHealth';

/**
 * A durable, offline-first write queue for call activity. Every completed call
 * is written here FIRST (even when online), then flushed to the backend. If the
 * device is offline the row simply waits; a flush is retried on reconnect, on
 * app start, and after each enqueue. This guarantees no call is ever lost.
 *
 * Storage is platform-split: expo-sqlite on native, localStorage on web (see
 * outboxStore.ts / outboxStore.web.ts).
 */

// Flush at most this many rows per batch request.
// CALL-API-001: 25 calls a request, so each answer comes well inside the wait.
const FLUSH_BATCH_SIZE = 25;
// A call the server keeps REJECTING (e.g. an invalid/stale doctor id) is dropped
// after this many attempts so it can't block the queue forever.
//
// ONLY a 4xx counts. Neither a transport failure nor a 5xx does, because
// neither says anything about this call: when the backend was querying a
// non-existent table, every upload failed and calls that were perfectly valid
// were discarded for a fault that was entirely ours.
const MAX_REJECT_ATTEMPTS = 5;

/** Did the SERVER judge this row wrong, rather than simply failing? */
function isContentRejection(status?: number) {
  return typeof status === 'number' && status >= 400 && status < 500;
}

let isFlushing = false;
// A flush asked for while one was already running. Dropping it left the call
// that triggered it queued until the next reconnect or app start — long enough
// for the rep to look at the analytics and not find their call there.
let isFlushPending = false;
const listeners = new Set<() => void>();
const syncedListeners = new Set<() => void>();

/** Initialize the store early (called at app start). */
export async function initOutbox(): Promise<void> {
  await openOutbox();
  await initCallLedger();
}

function notify() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  });
}

function notifySynced() {
  syncedListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  });
}

/** Subscribe to queue changes (e.g. to show a pending badge). Returns unsubscribe. */
export function subscribeOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Subscribe to calls actually LANDING on the server (at least one row accepted
 * by a flush). Everything derived from call_tracking — the doctor's month
 * summary, the completed list, the monthly totals — is stale the moment this
 * fires, so this is what tells the app to refetch. Returns unsubscribe.
 */
export function subscribeOutboxSynced(listener: () => void): () => void {
  syncedListeners.add(listener);
  return () => syncedListeners.delete(listener);
}

/**
 * SYNC-FR-020: an upload in progress, for the Sync Details bar. Counted per CALL,
 * as the card counts them (a call made offline queues two rows, its 'started'
 * and 'completed' phases): `total` is the calls queued when it started, `sent`
 * those no longer waiting, `failed` those the server did not accept this time
 * and still waiting, `bytes` the (packed) data sent so far. Kept for a few
 * seconds after it ends (`done`), so the rep sees how it finished.
 */
export interface UploadProgress {
  total: number;
  sent: number;
  failed: number;
  bytes: number;
  done: boolean;
  error: string | null;
  /** The calls in the request on its way now, in the order they are sent. */
  sending: string[];
  /** When that request started (ms), to pace the count while it is out. */
  sendingSince: number | null;
  /** When this upload run started (ms): tells one run from the next. */
  startedAt: number;
  /** The queued calls' data when the run started, in bytes (before packing). */
  dataTotal: number;
  /**
   * SYNC-FR-022: calls and doctor profiles go up in ONE run with one bar — of
   * `total` / `sent` / `failed`, these many are calls and these profiles.
   */
  callsTotal: number;
  callsSent: number;
  profilesTotal: number;
  profilesSent: number;
  profilesFailed: number;
}
let progress: UploadProgress | null = null;
let batchBytes = 0;
// Profiles report their own in-flight bytes: their uploads can overlap a call batch.
let profileBytes = 0;
let failedCalls = new Set<string>();
// The uploaders (calls, profiles) taking part in the current run; it ends when
// the last one leaves.
let runMembers = 0;

function recount(p: UploadProgress) {
  p.total = p.callsTotal + p.profilesTotal;
  p.sent = p.callsSent + p.profilesSent;
}

/** Join the current upload run, or start one. */
function openRun(): UploadProgress {
  if (!progress || progress.done) {
    progress = {
      total: 0, sent: 0, failed: 0, bytes: 0, done: false, error: null, sending: [], sendingSince: null,
      startedAt: Date.now(), dataTotal: 0, callsTotal: 0, callsSent: 0, profilesTotal: 0, profilesSent: 0, profilesFailed: 0,
    };
    batchBytes = 0;
    profileBytes = 0;
    failedCalls = new Set();
    runMembers = 0;
  }
  runMembers += 1;
  return progress;
}

/** Leave the run; the last one out marks it done and clears it a few seconds later. */
function closeRun() {
  runMembers = Math.max(0, runMembers - 1);
  if (runMembers > 0 || !progress || progress.done) return;
  progress.done = true;
  emitProgress();
  const finished = progress;
  setTimeout(() => {
    if (progress === finished) {
      progress = null;
      emitProgress();
    }
  }, DONE_SHOWN_MS);
}

/** SYNC-FR-022: doctor profiles join the upload run (same bar as calls). */
export function joinUploadRunWithProfiles(count: number, dataBytes: number): void {
  const p = openRun();
  if (p.profilesTotal === 0) {
    p.profilesTotal = count;
    p.dataTotal += dataBytes;
  }
  recount(p);
  emitProgress();
}

/** The profiles in the request on its way now (a card, or a batch); [] when none. */
export function reportProfilesSending(ids: string[]): void {
  if (!progress) return;
  progress.sending = ids;
  progress.sendingSince = ids.length ? Date.now() : null;
  emitProgress();
}

/** Bytes of the profile request on its way; `finished` adds them to the run's total. */
export function reportProfileBytes(sentBytes: number, finished = false): void {
  if (!progress) return;
  if (finished) {
    progress.bytes += sentBytes;
    profileBytes = 0;
  } else {
    profileBytes = sentBytes;
  }
  emitProgress();
}

/** After a profile batch: how many are still waiting, and how many of them failed. */
export function reportProfilesSettled(stillWaiting: number, failed: number): void {
  if (!progress) return;
  progress.profilesSent = Math.max(0, progress.profilesTotal - stillWaiting);
  progress.profilesFailed = failed;
  progress.failed = failedCalls.size + failed;
  recount(progress);
  emitProgress();
}

/** Profiles leave the upload run. */
export function leaveUploadRunWithProfiles(): void {
  closeRun();
}
const progressListeners = new Set<(p: UploadProgress | null) => void>();
const DONE_SHOWN_MS = 5_000;

function emitProgress() {
  const snapshot = progress ? { ...progress, bytes: progress.bytes + batchBytes + profileBytes } : null;
  progressListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch (error) {
      console.warn('[outbox] progress listener failed', error);
    }
  });
}

/** A string's size in bytes as UTF-8 (what goes over the wire before packing). */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** The upload running now (or just finished), or null. */
export function getUploadProgress(): UploadProgress | null {
  return progress ? { ...progress, bytes: progress.bytes + batchBytes + profileBytes } : null;
}

/** Subscribe to upload progress. Returns unsubscribe. */
export function subscribeUploadProgress(listener: (p: UploadProgress | null) => void): () => void {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

/** Count of calls still waiting to sync. */
export async function getPendingCount(): Promise<number> {
  return dbCount();
}

// Far above any real backlog; the scan only needs every row's call id.
const QUEUE_SCAN_LIMIT = 10_000;

/**
 * client_call_ids that still have a row waiting to upload.
 *
 * Per CALL, not per row: a call made offline queues both its 'started' and
 * 'completed' phases, so the row count reads every such call twice. A call the
 * ledger holds as unsynced but that is missing from this set was rejected by
 * the server and dropped — it will never upload.
 */
export async function getQueuedCallIds(): Promise<Set<string>> {
  const rows = await dbGetBatch(QUEUE_SCAN_LIMIT);
  const ids = new Set<string>();
  for (const row of rows) {
    try {
      const id = (JSON.parse(row.payload) as CallTrackingInput).client_call_id;
      if (id) ids.add(id);
    } catch {
      // an unreadable row can't name its call
    }
  }
  return ids;
}

/**
 * Queue one completed call. Writes locally, then kicks off a best-effort flush
 * (which is a no-op when offline). Resolves once the row is persisted, so the
 * UI can proceed immediately regardless of connectivity.
 */
export async function enqueueCall(payload: CallTrackingInput): Promise<string> {
  const clientId = Crypto.randomUUID();
  let queued = true;
  try {
    await dbInsert(clientId, JSON.stringify(payload), new Date().toISOString());
  } catch (error) {
    // The device had no room to queue it (the browser's storage is full).
    // Send it straight away instead, so the call is not lost.
    queued = false;
    console.warn('[outbox] could not queue call, sending it directly', error);
  }
  // Also record it in the durable ledger: the outbox row disappears on upload,
  // but the screens still have to report this call for the rest of the month.
  await recordLocalCall(payload);
  notify();
  if (!queued) {
    const response = await postCallsBatch([{ ...payload, clientId }]);
    const result = response.results.find((r) => r.clientId === clientId);
    if (!result?.success) {
      throw new Error(`call not saved: ${result?.message ?? 'no result from server'}`);
    }
    if (payload.client_call_id) await markLocalCallSynced(payload.client_call_id);
    notifySynced();
    return clientId;
  }
  // Fire-and-forget; never block the caller on the network.
  void flushOutbox();
  return clientId;
}

/**
 * Put a call the outbox gave up on back in the queue.
 *
 * A dropped call is gone from the queue but NOT from the ledger, which still
 * holds its full payload — so once whatever the server objected to is fixed,
 * the call can be sent after all. The server upserts on client_call_id, so
 * re-queueing can never duplicate it.
 */
export async function requeueCall(payload: CallTrackingInput): Promise<void> {
  if (!payload?.client_call_id) return;
  // A fresh outbox row id. The old one was deleted, and it is the queue's own
  // key anyway, not the call's.
  await dbInsert(
    Crypto.randomUUID(),
    JSON.stringify(payload),
    new Date().toISOString(),
  );
  notify();
  await flushOutbox();
}

/**
 * Push queued calls to the backend. Safe to call anytime: it does nothing when
 * offline or empty. Successfully synced rows are removed; failures keep their
 * row (attempts incremented) to retry later. A call made WHILE a flush is
 * running doesn't lose its flush — it is replayed once the current one ends.
 */
export async function flushOutbox(): Promise<void> {
  // The calls join the run (or start it) once; the batches this flush drains,
  // and a flush replayed after it, add to it. Doctor profiles may be in the
  // same run (SYNC-FR-022).
  let joined = false;
  if (!isFlushing && (progress == null || progress.done || progress.callsTotal === 0)) {
    const total = (await getQueuedCallIds()).size;
    if (total > 0 && (await NetInfo.fetch()).isConnected) {
      // The data to send, as "x KB of y KB" beside the calls (SYNC-FR-020).
      const rows = await dbGetBatch(QUEUE_SCAN_LIMIT);
      const dataTotal = rows.reduce((sum, row) => sum + utf8Length(row.payload), 0);
      const p = openRun();
      joined = true;
      p.callsTotal = total;
      p.dataTotal += dataTotal;
      recount(p);
      emitProgress();
    }
  }
  try {
    await flushOutboxPass();
  } finally {
    if (joined) closeRun();
  }
}

async function flushOutboxPass(): Promise<void> {
  if (isFlushing) {
    isFlushPending = true;
    return;
  }

  const net = await NetInfo.fetch();
  if (!net.isConnected) return;

  isFlushing = true;
  try {
    // Retry oldest first, in bounded batches.
    const rows = await dbGetBatch(FLUSH_BATCH_SIZE);
    if (rows.length === 0) return;

    const items: BatchCallItem[] = rows.map((row) => ({
      ...(JSON.parse(row.payload) as CallTrackingInput),
      clientId: row.client_id,
    }));

    let response;
    try {
      batchBytes = 0;
      if (progress) {
        progress.sending = [...new Set(items.map((item) => String(item.client_call_id)))];
        progress.sendingSince = Date.now();
        emitProgress();
      }
      const timer = startUploadTimer('calls');
      response = await postCallsBatch(
        items,
        (sentBytes) => {
          batchBytes = sentBytes;
          timer.progress(sentBytes);
          emitProgress();
        },
        timer.bodySize,
      );
      // SYNC-FR-023: how fast these calls went up, for the usage report —
      // every batch, however small (its size when the phone gave no progress).
      timer.record();
      // TEL-FR-005: the server answered — the "still alive" note says so.
      void recordUploadOk();
      if (progress) {
        progress.bytes += batchBytes;
        progress.sending = [];
        progress.sendingSince = null;
      }
      batchBytes = 0;
    } catch (error: any) {
      if (progress) {
        progress.sending = [];
        progress.sendingSince = null;
        progress.bytes += batchBytes;
        progress.error = String(error?.message ?? 'upload failed').slice(0, 120);
      }
      batchBytes = 0;
      // The request itself failed — offline, timeout, 5xx. Record why, but
      // leave `attempts` alone: it counts content rejections, and nothing
      // here was a judgement on these rows.
      const message = String(error?.message ?? 'flush failed').slice(0, 500);
      void recordUploadError(error, 'calls upload failed');
      for (const row of rows) {
        await dbUpdateFailed(row.client_id, row.attempts, message);
      }
      notify();
      return;
    }

    const attemptsByClientId = new Map(rows.map((row) => [row.client_id, row.attempts]));
    // The outbox row id and the call's own client_call_id are different keys —
    // map one to the other so an accepted row can be marked synced in the ledger.
    const callIdByClientId = new Map(
      items.map((item) => [item.clientId, item.client_call_id]),
    );
    let syncedCount = 0;
    for (const result of response.results) {
      if (!result.clientId) continue;
      if (result.success) {
        syncedCount += 1;
        await dbDelete(result.clientId);
        const clientCallId = callIdByClientId.get(result.clientId);
        if (clientCallId) await markLocalCallSynced(clientCallId);
      } else if (!isContentRejection(result.status)) {
        // The server failed on this row rather than refusing it. Keep it
        // queued indefinitely — it costs nothing but a retry.
        await dbUpdateFailed(
          result.clientId,
          attemptsByClientId.get(result.clientId) ?? 0,
          String(result.message ?? 'server error').slice(0, 500),
        );
      } else {
        const nextAttempts = (attemptsByClientId.get(result.clientId) ?? 0) + 1;
        if (nextAttempts >= MAX_REJECT_ATTEMPTS) {
          // Permanently rejected by the server — give up so it can't wedge the queue.
          console.warn(
            `[outbox] dropping call ${result.clientId} after ${nextAttempts} rejections: ${result.message}`,
          );
          await dbDelete(result.clientId);
        } else {
          await dbUpdateFailed(
            result.clientId,
            nextAttempts,
            String(result.message ?? 'rejected').slice(0, 500),
          );
        }
      }
    }
    if (progress) {
      for (const result of response.results) {
        const callId = result.clientId ? callIdByClientId.get(result.clientId) : undefined;
        if (callId && !result.success) failedCalls.add(String(callId));
      }
      const waiting = await getQueuedCallIds();
      progress.callsSent = Math.max(0, progress.callsTotal - waiting.size);
      failedCalls = new Set([...failedCalls].filter((id) => waiting.has(id)));
      progress.failed = failedCalls.size + progress.profilesFailed;
      recount(progress);
      progress.error = null;
      emitProgress();
    }
    notify();
    // The server now holds calls it didn't a moment ago — anything read from
    // call_tracking has to be refetched.
    if (syncedCount > 0) notifySynced();

    // If a full batch synced, there may be more queued — keep draining.
    if (rows.length === FLUSH_BATCH_SIZE) {
      isFlushing = false;
      isFlushPending = false;
      await flushOutbox();
      return;
    }
  } finally {
    isFlushing = false;
  }

  // A call queued mid-flush missed this pass — run it now rather than leaving
  // it for the next reconnect.
  if (isFlushPending) {
    isFlushPending = false;
    await flushOutbox();
  }
}
