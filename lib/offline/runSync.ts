import { notifyManager } from "@tanstack/react-query";
import { persistQueryClientSave } from "@tanstack/react-query-persist-client";

import { queryClient } from "@/providers/QueryProvider";
import {
  filePersister,
  CACHE_BUSTER,
  shouldPersistQuery,
} from "@/lib/offline/persister";
import {
  plannedDoctorsKey,
  doctorsKey,
  type DoctorDataResponse,
} from "@/api/doctor";
import {
  forcingContentKey,
  forcingImageUrls,
  offlineDeckKey,
  offlineDeckOfKey,
  normalizeTeamBrands,
  teamBrandImageUrls,
  teamBrandsKey,
  type ForcingContentResponse,
} from "@/api/content";
import { getDailySync } from "@/api/sync";
import { teamSkusKey } from "@/api/sku";
import {
  syncImages,
  loadImageManifest,
  type ContentCacheState,
} from "./imageCache";
import type { SyncProgress } from "./syncProgress";
import { setSyncMeta } from "./syncMeta";
import { inSlices, yieldToUi } from "./slices";
import type { SyncDownload } from "@/lib/usage/syncNetwork";

export interface RunSyncParams {
  mieId: string;
  teamId: number;
  /** Where the sync is, for the progress bar (SYNC-FR-015). */
  onProgress?: (progress: SyncProgress) => void;
  /** How the day's data download went, or how far it got (for the usage log). */
  onDownload?: (download: SyncDownload) => void;
}

/**
 * The actual sync work, usable from both the React SyncProvider (foreground /
 * catch-up) and the headless background task.
 *
 * Makes ONE bundled `/sync/daily` call, seeds the React Query cache under the
 * exact keys the screens already use (so the app renders from cache offline
 * with no screen changes), downloads the slide images, force-persists the
 * cache, and stamps the server-authoritative workday.
 */
export async function runSync({
  mieId,
  teamId,
  onProgress,
  onDownload,
}: RunSyncParams): Promise<ContentCacheState> {
  await loadImageManifest();

  onProgress?.({ phase: "download", done: 0, total: 0 });
  const payload = await getDailySync({
    teamId,
    mieId,
    onDownload,
    onBytes: (done, total) => onProgress?.({ phase: "download", done, total: total ?? 0 }),
  });
  onProgress?.({ phase: "prepare", done: 0, total: 0 });

  // Let the screen handle any tap that queued during the download above before
  // the heavy part starts.
  await yieldToUi();

  // Filled in slices (lib/offline/slices.ts) so the screen keeps answering taps:
  // the lists first, then the slide decks a few at a time, each slice one
  // notification batch. The save to disk takes one snapshot per burst of
  // changes (AppQueryProvider), not one per change — one per change, ~1,200
  // for ~600 decks, was what froze the app mid-sync.
  //
  // The lists go in one at a time, with the screen served between them: each
  // one redraws whatever screen shows it (the Doctors list, the e-Detailing
  // tab…), and all of them in one go made one long freeze (SYNC-NFR-003). The
  // screens update in place as each arrives — the rep keeps the old data on
  // screen until the new one replaces it.
  const imageUrls: string[] = [];
  notifyManager.batch(() => {
    // 1) Seed the planned-doctors infinite query (one page with the full set).
    const doctorsPage: DoctorDataResponse = {
      success: true,
      count: payload.doctors.length,
      totalCount: payload.doctors.length,
      offset: 0,
      limit: payload.doctors.length,
      hasMore: false,
      data: payload.doctors,
    };
    queryClient.setQueryData(plannedDoctorsKey(teamId, mieId, undefined), {
      pages: [doctorsPage],
      pageParams: [0],
    });
  });
  await yieldToUi();

  // No pool when unplanned calls are off (unplanned=none): nothing to seed.
  if (payload.unplannedDoctors.length > 0) notifyManager.batch(() => {
    // Seed the team's unplanned doctor pool (default, no-search key) so the
    // Unplanned tab works offline too.
    const unplannedPage: DoctorDataResponse = {
      success: true,
      count: payload.unplannedDoctors.length,
      totalCount: payload.unplannedDoctors.length,
      offset: 0,
      limit: payload.unplannedDoctors.length,
      hasMore: false,
      data: payload.unplannedDoctors,
    };
    queryClient.setQueryData(doctorsKey(teamId, undefined, undefined), {
      pages: [unplannedPage],
      pageParams: [0],
    });
  });
  await yieldToUi();

  notifyManager.batch(() => {
    // Seed the team's SKUs for the call summary "Samples Provided" picker.
    queryClient.setQueryData(teamSkusKey(teamId), payload.teamSkus ?? []);

    // Seed the team's brands + SKUs for the Content Viewing screen.
    // Normalised exactly as the live query does it, and its images queued for
    // download below — the Content screen used to show blank tiles offline,
    // because only the call decks' images were ever put on the device.
    const teamBrands = normalizeTeamBrands(payload.teamBrands ?? []);
    queryClient.setQueryData(teamBrandsKey(teamId), teamBrands);
    imageUrls.push(...teamBrandImageUrls(teamBrands));
  });

  await yieldToUi();

  // 2) Save the slide decks + collect their image URLs (as the slides will
  //    request them, so the cached file keys match).
  //
  //    Each specialty's deck is saved ONCE, with a list of which deck each
  //    doctor plays; the call screen looks a doctor's deck up through it
  //    (useForcingSlides). One copy per doctor, up to 1,000 of them, was ~116 MB
  //    and ran the phone out of memory (3 Dec 2026). The per-doctor copies an
  //    earlier sync left behind are dropped so the saved cache shrinks too.
  // Never one a screen is showing (a sync can run during a call).
  queryClient.removeQueries({
    queryKey: ["forcing-content", teamId],
    predicate: (query) => query.getObserversCount() === 0,
  });
  const toResponse = (doctorId: string, rows: ForcingContentResponse["data"]): ForcingContentResponse => ({
    success: true,
    count: rows.length,
    teamId,
    doctorId,
    data: rows,
  });
  if (payload.decks) {
    const decks = Object.entries(payload.decks);
    const deckOf = payload.deckOf ?? {};
    await inSlices(
      decks.length,
      (i) => {
        const [specialtyId, rows] = decks[i];
        queryClient.setQueryData(offlineDeckKey(teamId, specialtyId), rows);
        imageUrls.push(...forcingImageUrls(toResponse("", rows)));
        onProgress?.({ phase: "prepare", done: i + 1, total: decks.length });
      },
      (run) => notifyManager.batch(run),
    );
    // After the decks, so a doctor never points at a deck not yet saved.
    queryClient.setQueryData(offlineDeckOfKey(teamId, mieId), deckOf);
  } else {
    // A server from before decks=specialty: a copy per doctor, as it sends them.
    const decks = Object.entries(payload.forcing ?? {});
    await inSlices(
      decks.length,
      (i) => {
        const [doctorId, rows] = decks[i];
        const response = toResponse(doctorId, rows);
        // mieId must be in this key, and must match what the call screen asks for.
        queryClient.setQueryData(forcingContentKey(teamId, doctorId, undefined, mieId), response);
        imageUrls.push(...forcingImageUrls(response));
        onProgress?.({ phase: "prepare", done: i + 1, total: decks.length });
      },
      (run) => notifyManager.batch(run),
    );
  }

  // Same again before the long download, and before the final save.
  await yieldToUi();

  // 3) Download the slide images for offline playback. Files that still fail
  //    do not fail the sync: they are reported and fetched later (SYNC-FR-010).
  const content = await syncImages([...new Set(imageUrls)], (p) =>
    onProgress?.({ phase: "content", done: p.done, total: p.total }),
  );

  await yieldToUi();
  onProgress?.({ phase: "save", done: 0, total: 0 });

  // 4) Persist the seeded cache (provider auto-persist doesn't run headless),
  //    then stamp the server's workday.
  await persistQueryClientSave({
    queryClient,
    persister: filePersister,
    buster: CACHE_BUSTER,
    dehydrateOptions: {
      shouldDehydrateQuery: shouldPersistQuery,
    },
  });

  await setSyncMeta({
    lastSyncedFor: payload.workdayDate,
    lastSyncedAt: new Date().toISOString(),
    syncVersion: payload.syncVersion ?? null,
  });
  return content;
}

/** The content result as usage-log fields (SYNC-FR-011). */
export const contentLogFields = (content: ContentCacheState) => ({
  content_total: content.total,
  content_missing: content.missing,
  content_low_storage: content.lowStorage,
  // SYNC-FR-016: what this sync actually downloaded besides the day's data.
  content_downloaded: content.downloadedFiles ?? 0,
  content_bytes: content.downloadedBytes ?? 0,
});
