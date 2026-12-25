import { completedDoctorIdsKey, useCompletedDoctorIds } from '@/api/calls';
import { useInfinitePlannedDoctors } from '@/api/doctor';
import { AppSearchInput } from '@/components/ui/AppSearchInput';
import { ClassFilterGroup, classesIn, matchesClassFilter, ALL_CLASSES } from '@/components/ui/ClassFilter';
import {
  DOCTOR_FILTERS,
  DoctorFilterGroup,
  matchesDoctorFilter,
  type DoctorFilter,
} from '@/components/ui/VisitFilter';
import { ScreenLayout } from '@/components/ui/ScreenLayout';
import { AppSkeleton } from '@/components/ui/AppSkeleton';
import { useAfterInteractions } from '@/hooks/use-after-interactions';
import { Colors } from '@/constants/theme';
import { savePlannedForMie, seedPlannedFromBulk } from '@/lib/offline/plannedBulk';
import { useAuth } from '@/providers/AuthProvider';
import { useFocusEffect } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { CallKindSelector } from './CallKindSelector';
import { CALL_KIND_LABELS, type CallKind } from './callTypes';
import { DoctorCard } from './DoctorCard';
import { InstitutionCallPanel } from './InstitutionCallPanel';
import { mapDoctorRows } from './mapDoctor';
import { startLocationWarmup } from '@/lib/location/captureArrival';

// Doctors revealed per scroll, sliced from the fully-cached list (no network).
const LIST_PAGE = 30;

/**
 * The visit filter. Labels stay short because all three sit on screen at once
 * beside the Completed switch — "Unvisited Doctors" three times over would push
 * the group wider than the row it lives in.
 */

export default function PlannedCalls() {
  const { user } = useAuth();
  const listReady = useAfterInteractions();
  // The call kind is chosen per visit and defaults to the everyday chamber
  // (single-doctor) flow. All three kinds are available regardless of the
  // territory/institution mode, which lives in Settings only.
  const [callKind, setCallKind] = useState<CallKind>('chamber');
  const queryClient = useQueryClient();
  // Doctor ids the rep has RECORDED a call for today (server call_tracking,
  // with this device's not-yet-uploaded calls already folded in).
  const { data: serverCompletedIds } = useCompletedDoctorIds(user?.mieId);
  // On = doctors finished for the selected call kind; off = still to do.
  /**
   * Which slice of the book the list is showing. One control, four exclusive
   * choices — see DoctorFilterGroup.
   */
  const [doctorFilter, setDoctorFilter] = useState<DoctorFilter>(
    DOCTOR_FILTERS.all
  );
  /**
   * Narrows the list by whether the rep has called this doctor AT ALL this
   * month — not whether their quota is met, which is what the Completed toggle
   * already answers.
   *
   * An A2 doctor with 0 of 2 calls is UNVISITED; the same doctor at 1 of 2 is
   * visited but still outstanding. That distinction is the point of the filter:
   * it separates "not started" from "in progress".
   */

  const [classFilter, setClassFilter] = useState<string>(ALL_CLASSES);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery.trim());
  // How many of the cached doctors are currently shown (client-side paging).
  const [visibleCount, setVisibleCount] = useState(LIST_PAGE);
  // No search query is sent to the API — the full list is cached by the sync
  // and we filter it locally (offline-first; the screen never calls the API).
  const doctorsQuery = useInfinitePlannedDoctors({
    mieId: user?.mieId,
    teamId: user?.teamId,
  });

  // The raw planned rows currently in cache (from online fetch, sync, or bulk).
  const plannedRows = useMemo(
    () => doctorsQuery.data?.pages.flatMap((page) => page.data) ?? [],
    [doctorsQuery.data?.pages]
  );

  // Persist this rep's loaded planned list locally so it survives logout and is
  // restored on the next login — even offline. Keyed by mieId.
  useEffect(() => {
    if (user?.mieId && plannedRows.length > 0) {
      void savePlannedForMie(String(user.mieId), plannedRows);
    }
  }, [user?.mieId, plannedRows]);

  // If the list is empty (e.g. just re-logged in offline after logout cleared
  // the cache), restore it from the on-device bulk store. seedPlannedFromBulk
  // only fills an empty cache, so this is safe to run alongside online fetches.
  useEffect(() => {
    if (user?.mieId && user?.teamId && plannedRows.length === 0) {
      void seedPlannedFromBulk(Number(user.teamId), String(user.mieId));
    }
  }, [user?.mieId, user?.teamId, plannedRows.length]);

  // Restart paging when the search, the toggle, or the call kind changes.
  useEffect(() => {
    setVisibleCount(LIST_PAGE);
  }, [deferredSearchQuery, doctorFilter, callKind, classFilter]);

  // Coming back from a call: refetch the server-side counts, so a call that just
  // synced shows its new visit tally rather than the figures this screen was
  // rendered with before the call. Calls that HAVEN'T synced need no refetch —
  // the call ledger already merges them into these queries.
  // Start the GPS while the rep is picking a doctor, so that by the time they
  // tap Arrived there is usually a fix already — offline, an unassisted GPS
  // can take 10s or more to find one from cold. Stops when the screen does.
  useFocusEffect(useCallback(() => startLocationWarmup(), []));

  useFocusEffect(
    useCallback(() => {
      void queryClient.invalidateQueries({ queryKey: ['planned-doctors'] });
      void queryClient.invalidateQueries({
        queryKey: completedDoctorIdsKey(user?.mieId),
      });
    }, [queryClient, user?.mieId])
  );

  // A doctor is DONE only when the month's class quota is met — an A4 doctor
  // needs four calls, not one. The server decides that (doctor_tso_class_monthly_visit).
  const completedSet = useMemo(
    () => new Set<string>(serverCompletedIds ?? []),
    [serverCompletedIds]
  );

  const doctors = useMemo(() => {
    let mappedDoctors = mapDoctorRows(
      doctorsQuery.data?.pages.flatMap((page) => page.data) ?? []
    );

    const search = deferredSearchQuery.toLowerCase();
    if (search) {
      mappedDoctors = mappedDoctors.filter((doctor) =>
        [doctor.name, doctor.specialty].some(
          (value) => value?.toLowerCase().includes(search)
        )
      );
    }

    return mappedDoctors
      .map((doctor) => {
        // visitCount already includes this device's offline calls — the doctor
        // rows are merged with the call ledger before they reach this screen.
        const visitCount = doctor.visitCount ?? 0;

        // Done ONLY when the month's quota is met — an A2 doctor needs 2 calls,
        // an A4 needs 4. A doctor with no quota falls back to "called at all".
        const quotaMet = doctor.maxVisits
          ? visitCount >= doctor.maxVisits
          : completedSet.has(doctor.id);

        return {
          ...doctor,
          visitCount,
          status: quotaMet ? ('completed' as const) : ('pending' as const),
        };
      })
      .sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed'));
  }, [completedSet, deferredSearchQuery, doctorsQuery.data?.pages]);

  /**
   * Completed FOR THE SELECTED CALL KIND: the doctor's monthly quota has to be
   * met AND they must actually have a call of this kind on record. So an A4
   * doctor with 2 chamber + 1 group + 1 parking shows as completed under all
   * three, while one still at 3/4 shows under none.
   */
  const isCompletedForKind = useCallback(
    (doctor: (typeof doctors)[number]) => {
      if (doctor.status !== 'completed') return false;

      const byKind: Record<CallKind, number> = {
        chamber: doctor.visitsChamber ?? 0,
        group: doctor.visitsGroup ?? 0,
        parking: doctor.visitsParking ?? 0,
        join: doctor.visitsJoin ?? 0,
      };

      return (byKind[callKind] ?? 0) > 0;
    },
    [callKind]
  );

  /**
   * Still owed a call — the month's quota isn't met yet.
   *
   * Independent of the call kind, unlike the Completed side. A doctor who
   * finished their four calls in the chamber owes nothing under Parking either,
   * and listing them as outstanding there meant tapping into a doctor with no
   * Start Call button on the other side.
   */
  const isOutstanding = useCallback(
    (doctor: (typeof doctors)[number]) => doctor.status !== 'completed',
    []
  );

  /**
   * Visited = the rep has made AT LEAST ONE call on this doctor this month.
   *
   * Deliberately not "quota met" — visitCount already folds in calls still
   * sitting in this device's outbox, so a call made minutes ago with no signal
   * moves the doctor out of Unvisited straight away.
   */
  /**
   * Group is one call whose attendees are picked at the end, so its list is
   * every assigned doctor rather than a per-doctor worklist — "has this one
   * been visited" isn't a question it answers. The control is hidden there, and
   * a hidden control must not go on filtering: a rep who left it on Unvisited
   * would otherwise find rows missing from Group with nothing on screen to
   * explain why.
   */
  const showVisitFilter = callKind !== 'group';

  // Switching to Group with Visited selected would leave the list narrowed by
  // a control that is no longer on screen.
  useEffect(() => {
    if (showVisitFilter) return;
    setDoctorFilter((current) =>
      current === DOCTOR_FILTERS.visited || current === DOCTOR_FILTERS.unvisited
        ? DOCTOR_FILTERS.all
        : current
    );
  }, [showVisitFilter]);

  const isCompletedView = doctorFilter === DOCTOR_FILTERS.completed;
  // All is every doctor — visited, unvisited AND completed (user, 25 Dec 2026:
  // a completed doctor could not be found under All). Visited and Unvisited
  // stay worklists of doctors still owed a call; Completed is the done ones.
  const showsCompleted = isCompletedView || doctorFilter === DOCTOR_FILTERS.all;

  const matchesRowFilters = useCallback(
    (doctor: (typeof doctors)[number]) =>
      matchesDoctorFilter(doctor, doctorFilter, isCompletedForKind) &&
      matchesClassFilter(doctor, classFilter),
    [doctorFilter, isCompletedForKind, classFilter]
  );

  /**
   * Offered from the WHOLE book, not the filtered list — narrowing to A2
   * would otherwise leave A2 as the only button and strand the rep there.
   */
  // From every loaded doctor, NOT the search results: a search matching one
  // class used to hide the Class buttons altogether (user, 25 Dec 2026).
  const classes = useMemo(
    () => classesIn(mapDoctorRows(doctorsQuery.data?.pages.flatMap((page) => page.data) ?? [])),
    [doctorsQuery.data?.pages]
  );

  /**
   * Group is set up as ONE call whose attendees are chosen at the end, so its
   * list isn't a per-doctor worklist the way Chamber and Parking are — every
   * assigned doctor can be added. Its badge therefore counts all of them.
   */
  const activeCount = useMemo(
    () =>
      // The badge counts what the list actually shows, so narrowing the filter
      // can't leave it claiming rows that aren't there.
      callKind === 'group' || showsCompleted
        ? doctors.filter(matchesRowFilters).length
        : doctors.filter((doctor) => isOutstanding(doctor) && matchesRowFilters(doctor))
            .length,
    [callKind, showsCompleted, doctors, isOutstanding, matchesRowFilters]
  );

  /**
   * Completed shows the doctors who are DONE; every other choice is a
   * worklist, so it keeps only the ones still owed a call.
   *
   * The outstanding test is independent of the call kind, unlike the
   * completed one: a doctor who finished their four calls in the chamber owes
   * nothing under Parking either, and listing them there meant tapping into a
   * doctor with no Start Call button on the other side.
   */
  const filteredDoctors = useMemo(
    () =>
      doctors.filter(
        (doctor) =>
          (showsCompleted || isOutstanding(doctor)) &&
          matchesRowFilters(doctor)
      ),
    [doctors, showsCompleted, isOutstanding, matchesRowFilters]
  );

  const visibleDoctors = useMemo(
    () => filteredDoctors.slice(0, visibleCount),
    [filteredDoctors, visibleCount]
  );

  const totalLoaded = doctors.length;
  const hasActiveSearch = deferredSearchQuery.length > 0;
  const sourceLabel = doctorsQuery.data?.pages[0]?.source;

  const handleLoadMore = () => {
    // Reveal the next chunk from the already-cached (filtered) list — no API
    // call, so it works the same offline.
    setVisibleCount((count) =>
      count < filteredDoctors.length ? count + LIST_PAGE : count
    );
  };

  // Group calls replace the doctor listing with their own panel. Chamber,
  // parking and join all run the doctor-by-doctor flow below — identical apart
  // from the kind recorded against the call. The Call Type selector sits above
  // either view so the rep can switch without leaving the screen.
  // A group call is set up through its own panel (doctors are picked at the End
  // of the call, not before it). But its COMPLETED doctors are an ordinary list,
  // so the toggle swaps the panel out for one — otherwise Group was the only
  // kind where turning the toggle on showed a count and nothing else.
  const showInstitutionPanel = callKind === 'group' && !isCompletedView;

  const kindLabel = CALL_KIND_LABELS[callKind].toLowerCase();

  // Mirrors the conditions inside the list header below.
  const listHeaderVisible =
    doctorsQuery.isLoading ||
    doctorsQuery.isError ||
    totalLoaded === 0 ||
    sourceLabel === 'temporary-fallback' ||
    filteredDoctors.length === 0 ||
    hasActiveSearch;

  // Pinned above the Call Type selector: the count, the Completed toggle and
  // the search stay put while the list scrolls under them.
  const stickyHeader = (
    <View style={styles.stickyHeader}>
      <View style={styles.stickyTop}>
        <View style={styles.stickyTitleBlock}>
          <View style={styles.stickyTitleRow}>
            <Text style={styles.stickyTitle}>Assigned Doctors</Text>
            {/* Chamber and Parking count what's still OWED, so they carry the
                total to be a fraction of. Group's list is every assigned doctor
                and Completed is a plain tally — neither is out of anything. */}
            <View
              style={[styles.stickyCount, isCompletedView && styles.stickyCountDone]}
            >
              <Text
                style={[
                  styles.stickyCountText,
                  isCompletedView && styles.stickyCountTextDone,
                ]}
              >
                {activeCount}
                {!isCompletedView && callKind !== 'group' ? (
                  <Text style={styles.stickyCountTotal}> / {totalLoaded}</Text>
                ) : null}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.stickyControls}>
          {/* Only while a list is actually on screen. A group call picks its
              attendees at the end, so until Completed is chosen there are no
              rows for a class to narrow. */}
          {showInstitutionPanel ? null : (
            <ClassFilterGroup
              classes={classes}
              value={classFilter}
              onChange={setClassFilter}
            />
          )}
          {/* Always. On a group call this is the All / Completed switch, and
              hiding it would leave no way to reach the completed list at all. */}
          <DoctorFilterGroup
            value={doctorFilter}
            onChange={setDoctorFilter}
            visitStates={showVisitFilter}
          />
        </View>
      </View>

      {/* Dead for the same reason: there is no list under it to search. */}
      {showInstitutionPanel ? null : (
        <AppSearchInput
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search doctors by name or specialty"
        />
      )}
    </View>
  );

  if (showInstitutionPanel) {
    return (
      // Same non-scrolling shell as the other kinds: ScreenLayout's scrollable
      // mode adds its own 16px padding, which double-inset the pinned header and
      // the Call Type card here but nowhere else. The panel scrolls on its own.
      <ScreenLayout title="e-Detailing" notificationCount={1} scrollable={false}>
        {stickyHeader}

        <CallKindSelector
          value={callKind}
          onChange={setCallKind}
          style={styles.callKindSelector}
        />

        <ScrollView
          style={styles.panelScroll}
          contentContainerStyle={styles.panelContent}
          showsVerticalScrollIndicator={false}
        >
          <InstitutionCallPanel />
        </ScrollView>
      </ScreenLayout>
    );
  }

  return (
    <ScreenLayout title="e-Detailing" notificationCount={1} scrollable={false}>
      {stickyHeader}

      <CallKindSelector
        value={callKind}
        onChange={setCallKind}
        style={styles.callKindSelector}
      />
      {/* The tab appears the moment it is tapped; the doctor list — the heavy
          part — draws right after, with placeholders in the meantime. */}
      {!listReady ? (
        <View style={styles.content}>
          {[0, 1, 2, 3, 4].map((row) => (
            <AppSkeleton key={row} height={92} radius={14} style={styles.skeletonCard} />
          ))}
        </View>
      ) : (
      <FlatList
        data={visibleDoctors}
        keyExtractor={(doctor) => doctor.id}
        renderItem={({ item }) => (
          <DoctorCard doctor={item} callType="planned" callKind={callKind} onPress={() => {}} />
        )}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        onEndReached={handleLoadMore}
        onEndReachedThreshold={0.35}
        // Only when it has something to say: an empty header still took a
        // margin and a list gap, which doubled the space under Call Type
        // compared with the Group view.
        ListHeaderComponent={
          listHeaderVisible ? (
          <View style={styles.section}>
            {doctorsQuery.isLoading ? (
              <View style={styles.stateCard}>
                <ActivityIndicator color={Colors.primary} />
                <Text style={styles.stateTitle}>Loading doctors...</Text>
                <Text style={styles.stateText}>
                  Fetching the doctor list for {user?.name ?? 'your account'}.
                </Text>
              </View>
            ) : null}

            {doctorsQuery.isError ? (
              <View style={styles.stateCard}>
                <Text style={styles.stateTitle}>Unable to load doctors</Text>
                <Text style={styles.stateText}>
                  {doctorsQuery.error instanceof Error ? doctorsQuery.error.message : 'Unknown error'}
                </Text>
              </View>
            ) : null}

            {!doctorsQuery.isLoading && !doctorsQuery.isError && totalLoaded === 0 ? (
              <View style={styles.stateCard}>
                <Text style={styles.stateTitle}>No doctors assigned</Text>
                <Text style={styles.stateText}>
                  We did not find doctor records for {user?.name ?? 'this rep'} yet.
                </Text>
              </View>
            ) : null}

            {sourceLabel === 'temporary-fallback' ? (
              <Text style={styles.sourceHint}>
                Temporary planned list from the rep doctor pool.
              </Text>
            ) : null}

            {!doctorsQuery.isLoading &&
            !doctorsQuery.isError &&
            totalLoaded > 0 &&
            filteredDoctors.length === 0 ? (
              <View style={styles.stateCard}>
                <Text style={styles.stateTitle}>
                  {isCompletedView
                    ? `No completed ${kindLabel} calls yet`
                    : 'No doctors left to call'}
                </Text>
                <Text style={styles.stateText}>
                  {isCompletedView
                    ? `Doctors finish here once their month's calls are done and one was a ${kindLabel} call.`
                    : 'Every assigned doctor has finished their calls for the month.'}
                </Text>
              </View>
            ) : null}

            {hasActiveSearch ? (
              <Text style={styles.searchHint}>
                Search results for &quot;{deferredSearchQuery}&quot;
              </Text>
            ) : null}
          </View>
          ) : null
        }
      />
      )}
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  skeletonCard: {
    marginBottom: 12,
  },
  callKindSelector: {
    marginHorizontal: 16,
    marginTop: 14,
  },
  content: {
    padding: 16,
    // The same 16 as the other sides: a gap under the last item, nothing extra.
    paddingBottom: 16,
    gap: 10,
  },
  section: {
    gap: 12,
    // The list's own 10 gap already separates it from the first card.
  },
  // Pinned above the Call Type selector, so the count, toggle and search stay
  // reachable while the doctor list scrolls beneath them. Raised on its own
  // surface with a shadow — a flat strip just blended into the page.
  stickyHeader: {
    gap: 16,
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 4,
    paddingHorizontal: 16,
    paddingVertical: 18,
    borderRadius: 14,
    backgroundColor: Colors.surface,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
    zIndex: 5,
  },
  stickyTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // The title plus the controls outgrow a phone's width, so they drop onto
    // their own lines there instead of squeezing each other.
    flexWrap: 'wrap',
    gap: 12,
  },
  // The filter and the Completed switch travel together as one group.
  stickyControls: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    // Three controls now, so they wrap among themselves on a narrow screen
    // rather than pushing the row wider than it can go.
    flexWrap: 'wrap',
    gap: 14,
  },

  // flexGrow, NOT flex:1. `flex: 1` sets flexBasis to 0, so the title block
  // contributes nothing to the wrap calculation — the row never wrapped, the
  // block was squeezed to whatever the controls left, and `minWidth: 0` let it
  // shrink below its own content until the count badge sat under the filters.
  // With an auto basis and no shrink, the controls drop to their own line
  // instead.
  stickyTitleBlock: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    gap: 5,
  },
  stickyTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stickyTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.text,
  },
  stickyCount: {
    minWidth: 24,
    alignItems: 'center',
    borderRadius: 6,
    backgroundColor: Colors.primaryLight,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  // Green while the Completed toggle is on, matching the toggle itself.
  stickyCountDone: {
    backgroundColor: Colors.successBg,
  },
  stickyCountText: {
    fontSize: 14,
    fontWeight: '800',
    color: Colors.secondary,
  },
  stickyCountTextDone: {
    color: Colors.success,
  },
  // Same size and weight as the numerator — only the colour separates them.
  // Sizing them differently made the pair look misaligned rather than ranked.
  stickyCountTotal: {
    color: Colors.text,
  },
  panelScroll: {
    flex: 1,
  },
  // No horizontal padding here: InstitutionCallPanel already applies its own
  // 16px, and adding a second one inset its cards past the Call Type selector.
  panelContent: {
    paddingBottom: 16,
  },
  sourceHint: {
    fontSize: 12,
    color: Colors.primary,
    fontWeight: '700',
  },
  searchHint: {
    fontSize: 12,
    color: Colors.primary,
    fontWeight: '700',
  },
  stateCard: {
    borderRadius: 16,
    backgroundColor: Colors.surface,
    padding: 18,
    gap: 8,
    alignItems: 'flex-start',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  stateTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.text,
  },
  stateText: {
    fontSize: 13,
    lineHeight: 19,
    color: Colors.textMuted,
  },
  footerLoader: {
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  footerText: {
    fontSize: 13,
    color: Colors.textMuted,
    fontWeight: '600',
  },
});
