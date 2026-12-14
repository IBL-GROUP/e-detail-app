import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { readStoredSession } from '@/providers/AuthProvider';
import {
  getAccessToken,
  isOfflineSessionToken,
  isTokenExpired,
  setAccessToken,
} from '@/lib/auth/tokenStore';
import { flushOutbox, initOutbox } from '@/lib/offline/outbox';
import { flushPatientOutbox, initPatientOutbox } from '@/lib/offline/patientOutbox';
import { flushDoctorProfileOutbox, initDoctorProfileOutbox } from '@/lib/offline/doctorProfileOutbox';
import { contentLogFields, runSync } from '@/lib/offline/runSync';
import { measurePhoneSpeed } from '@/api/sync';
import { getSyncMeta, todayWorkday } from '@/lib/offline/syncMeta';
import { flushUsageToDisk, recordUsageEvent } from '@/lib/usage/usageLog';
import {
  hasWorkingInternet,
  syncErrorCode,
  syncNetworkFields,
  syncSpeedFields,
  type SyncDownload,
} from '@/lib/usage/syncNetwork';

export const BACKGROUND_SYNC_TASK = 'e-detail-background-sync';

// Hint to the OS for how often the task may run (minutes). The OS decides the
// actual timing — overnight, on charger + WiFi, it tends to fire. A few hours
// keeps it eligible across the night; the "already synced today?" guard stops
// redundant work. The app-open catch-up remains the real guarantee.
const MINIMUM_INTERVAL_MINUTES = 6 * 60;

// Defined at module load (must be registered in global scope before the OS can
// invoke it — this file is imported early from the root layout).
/**
 * SYNC-FR-012: everything the rep recorded that is still on the phone goes up —
 * calls, then patients, then doctor profiles. One queue failing never stops
 * the others; what fails stays queued for the next try.
 */
async function uploadQueues(): Promise<void> {
  const steps: [string, () => Promise<unknown>][] = [
    ['calls', async () => { await initOutbox(); await flushOutbox(); }],
    ['patients', async () => { await initPatientOutbox(); await flushPatientOutbox(); }],
    ['doctor profiles', async () => { await initDoctorProfileOutbox(); await flushDoctorProfileOutbox(); }],
  ];
  for (const [name, step] of steps) {
    try {
      await step();
    } catch (error) {
      console.warn(`[background] ${name} upload failed`, error);
    }
  }
}

TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
  try {
    // Need a signed-in rep with a team + MIE id to sync anything.
    const session = await readStoredSession();
    const user = session?.user ?? null;
    if (!session?.token || !user?.mieId || !user?.teamId) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }
    // An offline session or an expired token cannot reach the server; the app
    // signs in again when it is opened.
    if (isOfflineSessionToken(session.token) || isTokenExpired(session.token)) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }
    // With the app closed, nothing has loaded the token yet (AuthProvider does
    // that on screen): without it every request below is sent unsigned and
    // answered 401. SYNC-FR-003.
    if (!getAccessToken()) setAccessToken(session.token);

    // No working internet: nothing to sync with — not a sync, not logged. The
    // OS runs the task again later, and the app-open catch-up still covers it.
    // (No retry here, unlike the foreground: the OS gives a background task
    // little time, and a 10s wait would spend it.)
    if (!(await hasWorkingInternet())) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    // Uploads first, every run: they are the rep's own work (SYNC-FR-012).
    await uploadQueues();

    // Skip the download if we already have today's data.
    const meta = await getSyncMeta();
    if (meta.lastSyncedFor === todayWorkday()) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    // Logged for the usage report as an automatic sync. The event waits in the
    // on-device queue and is uploaded the next time the app is open and online.
    const startedAt = Date.now();
    // The connection as it starts and the speed of the day's data, as the
    // foreground sync records them (SyncProvider).
    const network = syncNetworkFields();
    let download: SyncDownload | null = null;
    // `endedAt`: when the sync itself ended (see SyncProvider's logSync).
    const logSync = async (
      outcome: 'success' | 'error',
      error?: unknown,
      extra: Record<string, unknown> = {},
      endedAt = Date.now(),
    ) => {
      const seconds = Math.round((endedAt - startedAt) / 1000);
      return recordUsageEvent('sync', user, {
        trigger: 'auto',
        source: 'background',
        outcome,
        started_at: new Date(startedAt).toISOString(),
        seconds,
        error: error ? String((error as Error)?.message ?? error).slice(0, 300) : null,
        error_code: error ? syncErrorCode(error) : null,
        attempts: 1,
        ...(await network),
        ...syncSpeedFields(download),
        ...extra,
      });
    };
    let content;
    try {
      content = await runSync({ mieId: user.mieId, teamId: user.teamId, onDownload: (d) => { download = d; } });
    } catch (error) {
      // The phone's own internet speed, as the foreground sync logs it.
      const endedAt = Date.now();
      await logSync('error', error, await measurePhoneSpeed(), endedAt);
      await flushUsageToDisk();
      throw error;
    }
    await logSync('success', undefined, contentLogFields(content));
    // A headless run ends when this returns — write now, not after a delay.
    await flushUsageToDisk();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (error) {
    console.warn('[bg-sync] failed', error);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/** Register the periodic background sync (idempotent). Call once on app start. */
export async function registerBackgroundSync(): Promise<void> {
  try {
    const status = await BackgroundTask.getStatusAsync();
    if (status === BackgroundTask.BackgroundTaskStatus.Restricted) {
      // Background execution disabled by the OS / user settings.
      return;
    }

    const isRegistered = await TaskManager.isTaskRegisteredAsync(
      BACKGROUND_SYNC_TASK,
    );
    if (!isRegistered) {
      await BackgroundTask.registerTaskAsync(BACKGROUND_SYNC_TASK, {
        minimumInterval: MINIMUM_INTERVAL_MINUTES,
      });
    }
  } catch (error) {
    console.warn('[bg-sync] registration failed', error);
  }
}
