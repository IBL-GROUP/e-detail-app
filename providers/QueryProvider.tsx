import { useEffect, useRef, useState } from 'react';
import {
  IsRestoringProvider,
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from '@tanstack/react-query';
import {
  persistQueryClientRestore,
  persistQueryClientSave,
  type PersistQueryClientOptions,
} from '@tanstack/react-query-persist-client';
import NetInfo from '@react-native-community/netinfo';
import { filePersister, CACHE_BUSTER, shouldPersistQuery } from '@/lib/offline/persister';

// Keep cached data for a week so the app works offline across days.
export const WEEK_MS = 1000 * 60 * 60 * 24 * 7;

// Drive React Query's online/offline state from real connectivity, so queries
// and mutations pause when offline and resume on reconnect.
onlineManager.setEventListener((setOnline) => {
  const unsubscribe = NetInfo.addEventListener((state) => {
    setOnline(Boolean(state.isConnected));
  });
  return unsubscribe;
});

// How long fetched data is considered fresh before a background refetch.
const FIVE_MIN_MS = 1000 * 60 * 5;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      // Online-first: when connected, hit the live API and refetch on mount /
      // reconnect. When offline, React Query pauses fetches and the screens keep
      // rendering from the persisted cache (the offline fallback). The cache is
      // still warmed once at login by runSync so the first offline day works.
      staleTime: FIVE_MIN_MS,
      gcTime: WEEK_MS,
      refetchOnMount: true,
      refetchOnReconnect: true,
      refetchOnWindowFocus: false,
      networkMode: 'online',
    },
    mutations: {
      // Call submissions never go through React Query mutations directly — they
      // are written to the SQLite outbox first, then flushed. Keep 'online' so
      // any incidental mutation only runs when connected.
      networkMode: 'online',
    },
  },
});

interface AppQueryProviderProps {
  children: React.ReactNode;
}

const persistOptions: PersistQueryClientOptions = {
  queryClient,
  persister: filePersister,
  maxAge: WEEK_MS,
  buster: CACHE_BUSTER,
  dehydrateOptions: {
    // Every query holding data — a failed refresh must not drop it from
    // the device (see shouldPersistQuery).
    shouldDehydrateQuery: shouldPersistQuery,
  },
};

/**
 * How long cache changes are gathered before ONE snapshot of the cache is
 * taken for saving. The library's own subscription (PersistQueryClientProvider)
 * snapshots the whole cache on EVERY change: a sync seeds ~600 decks, each one
 * two changes, so a sync ended in ~1,200 whole-cache snapshots in one unbroken
 * block on the JS thread — the app froze, taps dead, until it finished. The
 * write itself is throttled again by the persister (lib/offline/persister.ts),
 * which always writes within seconds, so nothing is held back for long.
 */
const SNAPSHOT_GATHER_MS = 1_000;
const CACHE_EVENTS = new Set(['added', 'removed', 'updated']);

/** Saves the cache after changes, one snapshot per burst of them. */
function subscribeCoalesced(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    timer = null;
    void persistQueryClientSave(persistOptions);
  };
  const onEvent = (event: { type: string }) => {
    if (!CACHE_EVENTS.has(event.type) || timer) return;
    timer = setTimeout(save, SNAPSHOT_GATHER_MS);
  };
  const offQueries = queryClient.getQueryCache().subscribe(onEvent);
  const offMutations = queryClient.getMutationCache().subscribe(onEvent);
  return () => {
    offQueries();
    offMutations();
    // A gathered change is still saved, never dropped.
    if (timer) {
      clearTimeout(timer);
      save();
    }
  };
}

/**
 * PersistQueryClientProvider's behaviour (restore the saved cache first, with
 * queries held until then, then save on change), with the saving coalesced.
 */
export function AppQueryProvider({ children }: AppQueryProviderProps) {
  const [isRestoring, setIsRestoring] = useState(true);
  const didRestore = useRef(false);

  useEffect(() => {
    if (!didRestore.current) {
      didRestore.current = true;
      persistQueryClientRestore(persistOptions)
        .catch(() => undefined)
        .finally(() => setIsRestoring(false));
    }
    return isRestoring ? undefined : subscribeCoalesced();
  }, [isRestoring]);

  return (
    <QueryClientProvider client={queryClient}>
      <IsRestoringProvider value={isRestoring}>{children}</IsRestoringProvider>
    </QueryClientProvider>
  );
}

export { queryClient };
