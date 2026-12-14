import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/providers/AuthProvider';
import {
  flushOutbox,
  getPendingCount,
  initOutbox,
  subscribeOutbox,
  subscribeOutboxSynced,
} from '@/lib/offline/outbox';
import {
  flushPatientOutbox,
  getPendingPatientCount,
  initPatientOutbox,
  subscribePatientOutbox,
  subscribePatientsSynced,
} from '@/lib/offline/patientOutbox';
import {
  flushDoctorProfileOutbox,
  getPendingDoctorProfileCount,
  initDoctorProfileOutbox,
  subscribeDoctorProfileOutbox,
  subscribeDoctorProfilesSynced,
} from '@/lib/offline/doctorProfileOutbox';
/** SYNC-FR-013: minutes between automatic retries of queued uploads; the last repeats. */
const RETRY_MINUTES = [1, 2, 5, 10, 15];

/** Prefix of every patient-list query key (one per rep). */
const PATIENTS_QUERY_KEY = ['patients'] as const;
/**
 * Query families a synced doctor profile changes: the rep's profiles, the
 * captured state on the assigned list, and the hospital list (a hospital typed
 * on the form joins the master once the profile lands, DOC-BR-012).
 */
const DOCTOR_PROFILE_QUERY_KEYS = [
  ['doctor-profiles'],
  ['doctor-profile-assigned'],
  ['doctor-profile-master'],
] as const;

interface OutboxContextValue {
  /** Number of call activities still waiting to sync. */
  pendingCount: number;
  /** Number of recorded patients still waiting to sync. */
  pendingPatientCount: number;
  /** Number of captured doctor profiles still waiting to sync. */
  pendingProfileCount: number;
  /** Manually trigger a flush of every queue (e.g. a "Sync now" button). */
  flushNow: () => Promise<void>;
}

const OutboxContext = createContext<OutboxContextValue>({
  pendingCount: 0,
  pendingPatientCount: 0,
  pendingProfileCount: 0,
  flushNow: async () => {},
});

/**
 * Query families read back from `call_tracking`. A call is written to the outbox
 * first and only reaches the server on the next flush, so every one of these is
 * out of date the instant a queued call syncs — the doctor's month summary in
 * particular, which is why a just-made call was missing from the analytics until
 * the cache went stale on its own.
 */
const CALL_DERIVED_QUERY_KEYS = [
  ['doctor-call-summary'],
  ['completed-doctors'],
  ['monthly-call-totals'],
  ['engagement'],
  ['slide-engagement'],
  // The Previous Call Notes card: without this a note written on the call just
  // made stayed off the card until its own 60s staleTime ran out.
  ['last-call-feedback'],
  // Both doctor lists carry VisitCount / LastVisit straight off call_tracking:
  // 'planned-doctors' backs Call Reporting, the Doctor List and the Analytics
  // totals; 'doctors' is the team pool behind the Unplanned tab.
  ['planned-doctors'],
  ['doctors'],
] as const;

export function OutboxProvider({ children }: { children: ReactNode }) {
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingPatientCount, setPendingPatientCount] = useState(0);
  const [pendingProfileCount, setPendingProfileCount] = useState(0);
  const queryClient = useQueryClient();

  const refreshCount = useCallback(async () => {
    try {
      setPendingCount(await getPendingCount());
    } catch {
      // ignore
    }
    try {
      setPendingPatientCount(await getPendingPatientCount());
    } catch {
      // ignore
    }
    try {
      setPendingProfileCount(await getPendingDoctorProfileCount());
    } catch {
      // ignore
    }
  }, []);

  // The list refetch on success is the subscribePatientsSynced effect below —
  // it also covers the flush a save starts on its own.
  const flushPatients = useCallback(() => flushPatientOutbox(), []);
  // Same for doctor profiles — the subscribeDoctorProfilesSynced effect refetches.
  const flushProfiles = useCallback(() => flushDoctorProfileOutbox(), []);

  // Initialize the DBs, do a first flush of both queues, and keep the pending
  // counts live.
  useEffect(() => {
    let mounted = true;
    (async () => {
      await initOutbox();
      await initPatientOutbox();
      // Never let the doctor-profile queue stop the call and patient flushes below.
      try {
        await initDoctorProfileOutbox();
      } catch (error) {
        console.warn('[doctor-profiles] outbox init failed', error);
      }
      if (!mounted) return;
      await refreshCount();
      void flushOutbox().then(refreshCount);
      void flushPatients().then(refreshCount);
      void flushProfiles().then(refreshCount);
    })();
    const unsubscribe = subscribeOutbox(() => {
      void refreshCount();
    });
    const unsubscribePatients = subscribePatientOutbox(() => {
      void refreshCount();
    });
    const unsubscribeProfiles = subscribeDoctorProfileOutbox(() => {
      void refreshCount();
    });
    return () => {
      mounted = false;
      unsubscribe();
      unsubscribePatients();
      unsubscribeProfiles();
    };
  }, [refreshCount, flushPatients, flushProfiles]);

  // A queued call reached the server — drop the caches built from it so the
  // screen the rep is looking at refetches instead of showing pre-call figures.
  useEffect(() => {
    return subscribeOutboxSynced(() => {
      for (const queryKey of CALL_DERIVED_QUERY_KEYS) {
        void queryClient.invalidateQueries({ queryKey });
      }
    });
  }, [queryClient]);

  /**
   * Patients reached the server — refetch the list so the server's copy (real
   * s_no and created_at) replaces the device's placeholder row. The whole
   * family, not one rep's key: this runs outside any screen, so the mieId the
   * list is keyed by isn't in hand here.
   */
  useEffect(() => {
    return subscribePatientsSynced(() => {
      void queryClient.invalidateQueries({ queryKey: PATIENTS_QUERY_KEY });
    });
  }, [queryClient]);

  // Doctor profiles reached the server — refetch every list built from them.
  useEffect(() => {
    return subscribeDoctorProfilesSynced(() => {
      for (const queryKey of DOCTOR_PROFILE_QUERY_KEYS) {
        void queryClient.invalidateQueries({ queryKey });
      }
    });
  }, [queryClient]);

  // Flush whenever connectivity is (re)gained.
  useEffect(() => {
    let wasConnected = true;
    const unsubscribe = NetInfo.addEventListener((state) => {
      const connected = Boolean(state.isConnected);
      if (!wasConnected && connected) {
        void flushOutbox().then(refreshCount);
        void flushPatients().then(refreshCount);
        void flushProfiles().then(refreshCount);
      }
      wasConnected = connected;
    });
    return unsubscribe;
  }, [refreshCount, flushPatients, flushProfiles]);

  // Flush once a server token is in hand — after a sign-in, and in particular
  // when an offline session upgrades to an online one. Calls queued while the
  // session was offline could not upload until then, and connectivity may not
  // have changed at all (a slow network that was "connected" throughout).
  const { token, isOfflineSession } = useAuth();
  const hasServerToken = Boolean(token) && !isOfflineSession;
  useEffect(() => {
    if (!hasServerToken) return;
    void flushOutbox().then(refreshCount);
    void flushPatients().then(refreshCount);
    void flushProfiles().then(refreshCount);
  }, [hasServerToken, refreshCount, flushPatients, flushProfiles]);

  // SYNC-FR-013: anything still queued is retried by itself — when the app
  // comes back to the foreground, and on a timer while the app is open (1, 2,
  // 5, 10, then every 15 minutes, back to 1 once the queues are empty). This
  // covers an upload that failed while the phone stayed online (a server error
  // or a timeout), which no reconnect would ever trigger.
  const pendingTotal = pendingCount + pendingPatientCount + pendingProfileCount;
  const flushAll = useCallback(() => {
    void flushOutbox().then(refreshCount);
    void flushPatients().then(refreshCount);
    void flushProfiles().then(refreshCount);
  }, [refreshCount, flushPatients, flushProfiles]);

  useEffect(() => {
    if (!hasServerToken) return;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && pendingTotal > 0) flushAll();
    });
    return () => subscription.remove();
  }, [hasServerToken, pendingTotal, flushAll]);

  const hasPending = pendingTotal > 0;
  useEffect(() => {
    if (!hasServerToken || !hasPending) return;
    let step = 0;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const minutes = RETRY_MINUTES[Math.min(step, RETRY_MINUTES.length - 1)];
      timer = setTimeout(() => {
        step += 1;
        flushAll();
        schedule();
      }, minutes * 60_000);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [hasServerToken, hasPending, flushAll]);

  const flushNow = useCallback(async () => {
    await flushOutbox();
    await flushPatients();
    await flushProfiles();
    await refreshCount();
  }, [refreshCount, flushPatients, flushProfiles]);

  const value = useMemo<OutboxContextValue>(
    () => ({ pendingCount, pendingPatientCount, pendingProfileCount, flushNow }),
    [pendingCount, pendingPatientCount, pendingProfileCount, flushNow],
  );

  return <OutboxContext.Provider value={value}>{children}</OutboxContext.Provider>;
}

export function useOutbox() {
  return useContext(OutboxContext);
}
