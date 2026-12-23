import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Alert, AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';

import { useAuth } from '@/providers/AuthProvider';
import {
  downloadMissingContent,
  loadContentCacheState,
  type ContentCacheState,
} from '@/lib/offline/imageCache';
import { watchFreezes, type SyncProgress } from '@/lib/offline/syncProgress';
import { getSyncMeta, todayWorkday } from '@/lib/offline/syncMeta';
import { contentLogFields, runSync } from '@/lib/offline/runSync';
import { getServerSyncVersion, measurePhoneSpeed } from '@/api/sync';
import { isCallOpen } from '@/lib/offline/callActive';
import { seedPlannedFromBulk } from '@/lib/offline/plannedBulk';
import { flushUsage, recordUsageEvent } from '@/lib/usage/usageLog';
import {
  SYNC_RETRY_DELAY_MS,
  hasWorkingInternet,
  isRetryableSyncError,
  syncErrorCode,
  syncNetworkFields,
  syncSpeedFields,
  type SyncDownload,
} from '@/lib/usage/syncNetwork';
import { prefetchAnalytics } from '@/lib/offline/prefetchAnalytics';

type SyncStatus = 'idle' | 'syncing' | 'success' | 'error';

/**
 * Where a sync came from, for the usage log. The first four are the rep
 * pressing something; the rest the app deciding to sync by itself (the
 * overnight background task logs "background" from lib/offline/backgroundSync).
 */
export type SyncSource =
  | 'settings_button'
  | 'sync_gate_button'
  | 'status_banner'
  | 'sync_details'
  | 'login_or_open'
  | 'stale_catchup'
  | 'server_updated';

const MANUAL_SOURCES = new Set<SyncSource>([
  'settings_button',
  'sync_gate_button',
  'status_banner',
  'sync_details',
]);

interface SyncContextValue {
  status: SyncStatus;
  /** Where a running sync is (SYNC-FR-015); null when none runs. */
  progress: SyncProgress | null;
  lastSyncedFor: string | null;
  lastSyncedAt: string | null;
  isOnline: boolean;
  isHydrated: boolean;
  /** True when there is cached data, but it is not for today's workday. */
  isStale: boolean;
  /** True when there is no synced data at all. */
  hasNoData: boolean;
  /** Runs a sync. `source` says what asked for it — see SyncSource. */
  syncNow: (source: SyncSource) => Promise<void>;
  /** How many of the day's content files are on the phone (SYNC-FR-010). */
  content: ContentCacheState;
  /** True while missing content files are being fetched outside a sync. */
  isFetchingContent: boolean;
  /** Fetches the missing content files now, without a full sync. */
  downloadContent: () => Promise<void>;
}

const NO_CONTENT: ContentCacheState = { total: 0, missing: 0, lowStorage: false };

const SyncContext = createContext<SyncContextValue | undefined>(undefined);

/** Slowest the sync progress counter may update. */
const PROGRESS_INTERVAL_MS = 250;
/** At most one server-version check per this long (SYNC-FR-019). */
const VERSION_CHECK_GAP_MS = 60_000;

export function SyncProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated: isSignedIn, isOfflineSession } = useAuth();
  // Syncing needs a server token. An offline session has none, so every sync
  // request would only come back 401 — hold off until it upgrades to a real one,
  // at which point the effects below fire the sync it missed.
  const isAuthenticated = isSignedIn && !isOfflineSession;
  const [status, setStatus] = useState<SyncStatus>('idle');
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [lastSyncedFor, setLastSyncedFor] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [isHydrated, setIsHydrated] = useState(false);
  const [content, setContent] = useState<ContentCacheState>(NO_CONTENT);
  const [isFetchingContent, setIsFetchingContent] = useState(false);
  const runningRef = useRef(false);
  // Guards the auto catch-up so a failing sync doesn't retry in a tight loop.
  // Re-armed only when connectivity returns (offline -> online).
  const autoSyncAttemptedRef = useRef(false);
  // SYNC-FR-002 (b), SYNC-GAP-001: the device day on which a catch-up succeeded
  // but the data was still "not for today" — the phone's date or time zone
  // differs from the server's workday. The catch-up then waits for the device's
  // date to change: re-running it only repeats the same answer, which looped
  // up to 4,948 times a day on prod (Dec 2026).
  const dayMismatchForRef = useRef<string | null>(null);
  const wasOnlineRef = useRef(true);
  // The user id we've already run a login/app-open sync for this process, so we
  // pull fresh data once per user without re-syncing on every render.
  const loginSyncedForRef = useRef<string | null>(null);

  // Load persisted manifest + sync metadata on startup.
  useEffect(() => {
    let mounted = true;
    (async () => {
      const cached = await loadContentCacheState();
      const meta = await getSyncMeta();
      if (!mounted) return;
      setContent(cached);
      setLastSyncedFor(meta.lastSyncedFor);
      setLastSyncedAt(meta.lastSyncedAt);
      setIsHydrated(true);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Track connectivity for the UI (React Query's onlineManager is wired
  // separately in QueryProvider).
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      // Online = internet that works: a network known to have none (Wi-Fi with
      // no internet, a captive portal) is not online. When it starts working
      // this flips to true, which re-runs the auto syncs below.
      const next = Boolean(state.isConnected) && state.isInternetReachable !== false;
      // On reconnect, allow one fresh auto catch-up attempt.
      if (!wasOnlineRef.current && next) {
        autoSyncAttemptedRef.current = false;
      }
      wasOnlineRef.current = next;
      setIsOnline(next);
    });
    return unsubscribe;
  }, []);

  // Coming back to the app is when a new day shows up: re-render so the stale
  // check below sees today's date, and allow one more catch-up attempt.
  const [foregroundTick, setForegroundTick] = useState(0);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      autoSyncAttemptedRef.current = false;
      setForegroundTick((tick) => tick + 1);
    });
    return () => subscription.remove();
  }, []);

  // Seed the Planned screen from the on-device bulk cache as soon as we know the
  // rep, so their planned calls render offline even if they never synced
  // individually. Only fills an empty cache (won't clobber a fresh online fetch).
  useEffect(() => {
    if (!isHydrated || !user?.mieId || !user?.teamId) return;
    void seedPlannedFromBulk(Number(user.teamId), String(user.mieId));
  }, [isHydrated, user?.mieId, user?.teamId]);

  const syncNow = useCallback(async (source: SyncSource) => {
    // A press while a sync is already running is not a second sync, and is
    // not logged as one.
    if (runningRef.current) return;
    const mieId = user?.mieId;
    const teamId = user?.teamId;
    if (!mieId || !teamId || !isAuthenticated) return;

    runningRef.current = true;
    // No working internet: a sync can only fail, so none is started — not a
    // sync, not logged. A rep who tapped Sync is told why instead; their work
    // is already on the phone and goes up when the internet is back.
    if (!(await hasWorkingInternet())) {
      runningRef.current = false;
      if (MANUAL_SOURCES.has(source)) {
        Alert.alert(
          "You're offline",
          'Connect to Wi-Fi or mobile data to sync. Your work is saved on this phone and will sync when you are back online.',
        );
      }
      // Re-arm the login and catch-up syncs below, so they run when the
      // internet comes back (isOnline flipping true re-runs them).
      loginSyncedForRef.current = null;
      autoSyncAttemptedRef.current = false;
      return;
    }
    setStatus('syncing');
    setProgress(null);
    const startedAt = Date.now();
    // 1, or 2 when the first try got no answer and the retry below ran.
    let attempts = 0;
    // The connection as the sync starts, and the speed the day's data came at —
    // so the report can say whether failures are the network (Wi-Fi or mobile
    // data, how fast) or something else.
    const network = syncNetworkFields();
    let download: SyncDownload | null = null;
    // `endedAt`: when the sync itself ended — a failed one is logged after the
    // phone speed test below, whose seconds are not the sync's.
    const logSync = (
      outcome: 'success' | 'error',
      error?: unknown,
      extra: Record<string, unknown> = {},
      endedAt = Date.now(),
    ) => {
      const seconds = Math.round((endedAt - startedAt) / 1000);
      void network.then((net) => recordUsageEvent('sync', user, {
        trigger: MANUAL_SOURCES.has(source) ? 'manual' : 'auto',
        source,
        outcome,
        started_at: new Date(startedAt).toISOString(),
        seconds,
        error: error ? String((error as Error)?.message ?? error).slice(0, 300) : null,
        error_code: error ? syncErrorCode(error) : null,
        attempts,
        ...net,
        ...syncSpeedFields(download),
        ...extra,
      }));
    };

    // SYNC-NFR-003: how long the screen was held up, and in which stage.
    const freezes = watchFreezes();
    try {
      // At most a few progress updates a second (and always a new stage or the
      // last one): each one re-renders everything reading this context, and a
      // per-image update on a big deck was enough on its own to make the app
      // feel stuck.
      let lastProgressAt = 0;
      let lastPhase: SyncProgress['phase'] | null = null;
      const onProgress = (next: SyncProgress) => {
        freezes.setPhase(next.phase);
        const now = Date.now();
        const newPhase = next.phase !== lastPhase;
        if (!newPhase && next.done < next.total && now - lastProgressAt < PROGRESS_INTERVAL_MS) return;
        lastPhase = next.phase;
        lastProgressAt = now;
        setProgress(next);
      };
      const attempt = () => {
        attempts += 1;
        return runSync({ mieId, teamId, onProgress, onDownload: (d) => { download = d; } });
      };
      let synced: ContentCacheState;
      try {
        synced = await attempt();
      } catch (first) {
        // No answer or timed out: try once more after a short wait, if the
        // phone still has internet. Logged as ONE sync, with `attempts`.
        if (!isRetryableSyncError(first)) throw first;
        await new Promise((resolve) => setTimeout(resolve, SYNC_RETRY_DELAY_MS));
        if (!(await hasWorkingInternet())) throw first;
        synced = await attempt();
      }
      const meta = await getSyncMeta();
      setLastSyncedFor(meta.lastSyncedFor);
      setLastSyncedAt(meta.lastSyncedAt);
      setContent(synced);
      setStatus('success');
      logSync('success', undefined, { ...contentLogFields(synced), ...freezes.stop() });
      // A good moment to upload the usage queue: the network just worked.
      void flushUsage();
      // And to fetch this month's Analytics, so that screen works offline too.
      prefetchAnalytics(mieId);
      // Re-arm the day catch-up below. It used to stay spent after the first
      // success, so an app left open overnight never pulled the next day's
      // data and sat on yesterday's until it was restarted.
      autoSyncAttemptedRef.current = false;
      // ...unless the data is still not for the device's today: then the
      // server's day and the phone's differ, and another catch-up would get
      // the same data (SYNC-FR-002 b).
      dayMismatchForRef.current = meta.lastSyncedFor === todayWorkday() ? null : todayWorkday();
    } catch (error) {
      console.warn('[sync] failed', error);
      setStatus('error');
      // Was it the phone's internet or the server? The sync's own speed is 0
      // when the server was too slow to send anything, so time a download that
      // never waits on the server's database, and log it with the failure.
      const endedAt = Date.now();
      const froze = freezes.stop();
      void measurePhoneSpeed().then((probe) => logSync('error', error, { ...probe, ...froze }, endedAt));
    } finally {
      // Safe twice: a stopped meter just stops again.
      freezes.stop();
      setProgress(null);
      runningRef.current = false;
    }
  }, [user, isAuthenticated]);

  const isStale = isHydrated && lastSyncedFor !== todayWorkday();
  const hasNoData = isHydrated && lastSyncedFor === null;

  // Sync once per user on login / app open when online — REGARDLESS of staleness.
  // The stale check alone can't refresh data whose SHAPE changed on the same
  // workday (e.g. after a backend deploy that adds columns), which otherwise
  // leaves the app rendering yesterday's cached rows all day. Image downloads are
  // skipped when already cached, so this is cheap when nothing new arrived. Also
  // covers "sync when the internet comes back" (re-runs when isOnline flips true).
  useEffect(() => {
    const uid = user?.userId != null ? String(user.userId) : null;
    if (!uid) {
      // Logged out — allow the next login to trigger a fresh sync.
      loginSyncedForRef.current = null;
      return;
    }
    if (!isHydrated || !isAuthenticated || !isOnline) return;
    if (!user?.mieId || !user?.teamId) return;
    if (loginSyncedForRef.current === uid) return;

    loginSyncedForRef.current = uid;
    void syncNow('login_or_open');
  }, [
    isHydrated,
    isAuthenticated,
    isOnline,
    user?.userId,
    user?.mieId,
    user?.teamId,
    syncNow,
  ]);

  // App-open catch-up + auto-sync on reconnect: if signed in and online but the
  // cached data isn't for today, sync. This is the real guarantee for a rep who
  // opens the app at 8 AM after the device was off all night.
  useEffect(() => {
    if (
      isHydrated &&
      isAuthenticated &&
      isOnline &&
      isStale &&
      status !== 'syncing' &&
      !autoSyncAttemptedRef.current &&
      dayMismatchForRef.current !== todayWorkday()
    ) {
      // Fire at most once until it succeeds or connectivity is regained, so a
      // failing sync (e.g. server unreachable) can't loop.
      autoSyncAttemptedRef.current = true;
      void syncNow('stale_catchup');
    }
  }, [isHydrated, isAuthenticated, isOnline, isStale, status, syncNow]);

  // SYNC-FR-019: the server's data changed. Coming back to the app on the same
  // day used to keep the morning's data until the app was closed, so a backend
  // deploy or an admin's content change did not reach a rep who kept it open.
  // Each time the app comes to the front, one tiny request asks for the
  // server's data version; when it differs from the version the last sync came
  // with, the app syncs again in the background (the usual non-blocking
  // banner). App open itself is left to the login_or_open sync above.
  const versionCheckedAtRef = useRef(0);
  useEffect(() => {
    if (foregroundTick === 0) return;
    if (!isHydrated || !isAuthenticated || !isOnline) return;
    if (!user?.mieId || !user?.teamId || runningRef.current) return;
    // Mid-call: wait. The next return to the app checks again.
    if (isCallOpen()) return;
    const now = Date.now();
    if (now - versionCheckedAtRef.current < VERSION_CHECK_GAP_MS) return;
    versionCheckedAtRef.current = now;
    // The rep's team: the version covers only that team's data.
    const teamId = user.teamId;
    void (async () => {
      const [server, meta] = await Promise.all([getServerSyncVersion(teamId), getSyncMeta()]);
      // No answer (offline, an older server): keep what we have.
      if (!server || server === meta.syncVersion || isCallOpen()) return;
      void syncNow('server_updated');
    })();
  }, [foregroundTick, isHydrated, isAuthenticated, isOnline, user?.mieId, user?.teamId, syncNow]);

  // SYNC-FR-010: content files the last sync could not save are fetched again,
  // without a full sync. Never while a sync runs (it downloads them itself).
  const contentFetchRef = useRef(false);
  const downloadContent = useCallback(async () => {
    if (runningRef.current || contentFetchRef.current) return;
    contentFetchRef.current = true;
    setIsFetchingContent(true);
    try {
      setContent(await downloadMissingContent());
    } catch (error) {
      console.warn('[sync] content top-up failed', error);
    } finally {
      contentFetchRef.current = false;
      setIsFetchingContent(false);
    }
  }, []);

  // Automatically: when the internet comes back and when the app returns to
  // the foreground (storage may have been freed in the meantime).
  useEffect(() => {
    if (!isHydrated || !isOnline || content.missing === 0 || status === 'syncing') return;
    void downloadContent();
    // content.missing is left out on purpose: a failed top-up must not loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated, isOnline, foregroundTick, status, downloadContent]);

  const value = useMemo<SyncContextValue>(
    () => ({
      status,
      progress,
      lastSyncedFor,
      lastSyncedAt,
      isOnline,
      isHydrated,
      isStale,
      hasNoData,
      syncNow,
      content,
      isFetchingContent,
      downloadContent,
    }),
    [
      status,
      progress,
      lastSyncedFor,
      lastSyncedAt,
      isOnline,
      isHydrated,
      isStale,
      hasNoData,
      syncNow,
      content,
      isFetchingContent,
      downloadContent,
    ],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync() {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync must be used within a SyncProvider');
  }
  return ctx;
}
