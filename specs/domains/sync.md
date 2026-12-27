---
id: SPEC-DOMAIN-SYNC
title: Daily Sync and Offline Data
type: domain
status: Draft
owner: E-Detailing app tech lead
last_reviewed: 2026-11-06
---

# Daily Sync and Offline Data

> Reverse-engineered from the code at commit `e4f6eda`. Upload queues for calls, patients and
> profiles are specified in their own domains. This spec covers *downloading* data and keeping
> it on the device.

## 1. Overview

Reps work in places with little or no signal, so the app downloads each day's working set in
one bundled request. That set is the planned doctors, the team's doctor pool, SKUs, brands and
the slide deck for each doctor. The app seeds it into the React Query cache under the keys the
screens already read, downloads every slide image to the phone, and writes the cache to disk.
Screens are online-first: when connected they fetch live, and when offline they render from
the saved cache.

## 2. Goals and Scope

**In scope:** daily sync and its triggers, the background task, the first-run gate and status
banner, the planned-list bulk bootstrap, the image cache, and query-cache persistence.
**Out of scope:** upload queues ([calls.md](calls.md), [patients.md](patients.md),
[doctor-info.md](doctor-info.md)) and the Analytics prefetch ([analytics.md](analytics.md)).

## 3. Actors

| Actor | Description |
|---|---|
| Medical Rep | Can trigger a sync manually; otherwise sync runs automatically. |
| OS background scheduler | Runs the headless background sync task (`expo-background-task`). |

## 4. Functional Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| SYNC-FR-001 | A sync calls `GET /sync/daily?teamId&mieId` once. It then: (1) seeds the planned doctors, the team's unplanned doctor pool, team SKUs, team brands and each doctor's forcing deck into the cache under the screens' own keys; (2) downloads every slide and content image; (3) writes the cache to disk; (4) records the server's `workdayDate` and the sync time. | Implemented | `lib/offline/runSync.ts`, `api/sync.ts` | SYNC-TC-001 |
| SYNC-FR-002 | Sync runs: (a) once per signed-in user per app process, on sign-in or app open, when online; (b) the new-day catch-up: **once a day per rep**, the first time the app is open and online that day while the cached data is not for today. It does not run again that day, whether it succeeded or failed, and an app restart does not reset it (the day is kept on the device, `day-auto-sync`); any sync that succeeds that day also counts as the day's catch-up. Without working internet it has not run yet, and runs when the internet returns. (Product owner, 23 Dec 2026: it re-armed after every success, and a phone whose date differed from the server's synced every two seconds, up to 4,948 times a rep-day on prod.) (c) on demand from Settings › Sync now, the first-run gate, the status banner and Sync Details. Only one sync runs at a time. | Implemented | `providers/SyncProvider.tsx`, `lib/offline/syncMeta.ts` | SYNC-TC-002 |
| SYNC-FR-003 | A background task (minimum interval 6 h, as scheduled by the OS) runs the same sync headlessly. It does nothing if no rep with team and MIE is signed in; with today's data already present it only uploads (SYNC-FR-012). | Implemented | `lib/offline/backgroundSync.ts`, `app/_layout.tsx` | SYNC-TC-003 |
| SYNC-FR-004 | No sync runs in an offline session (there is no server token). It runs as soon as the session is upgraded. | Implemented | `providers/SyncProvider.tsx` | SYNC-TC-004 |
| SYNC-FR-005 | With no data on the phone, the app is blocked by a full-screen gate. While syncing it reads "Preparing today's calls…" with the stage, a progress bar and a percentage (SYNC-FR-015). When idle it reads "No offline data yet" with Download now (online) or Retry (offline); in an offline session it explains that a server sign-in is needed. With data present, a thin banner appears only while offline, while syncing, or in an offline session that is online. | Implemented | `components/ui/SyncGate.tsx` | SYNC-TC-004 |
| SYNC-FR-006 | On app open and after sign-in, the app downloads every rep's planned list (`GET /doctor/planned-all`, header `x-app-key`) and stores each rep's list separately. That list fills the planned screen when its cache is empty, so a rep who has never synced on this phone still sees their doctors offline. A rep missing from the response has their stored list deleted. | Implemented | `lib/offline/plannedBulk.ts`, `providers/AuthProvider.tsx`, `providers/SyncProvider.tsx` | SYNC-TC-005 |
| SYNC-FR-007 | Images are downloaded to `documentDirectory/offline-images/` (3 at a time); files no longer referenced are deleted. Screens use the local copy first. On web this is skipped. | Implemented | `lib/offline/imageCache.ts`, `components/ui/OfflineImage.tsx` | SYNC-TC-001 |
| SYNC-FR-008 | Settings › Offline Data shows connection state, last synced time (or "Never") and a Sync now button. Sync Details shows the app version, the last sync and the pending uploads. | Implemented | `app/(tabs)/settings.tsx`, `views/settings/SyncDetailsModal.tsx` | SYNC-TC-002 |
| SYNC-FR-009 | A content file that fails to download is tried up to 3 times in all, 1 s and then 3 s apart. An answer of 4xx (other than 408 or 429) is final and not retried. An error answer never leaves a file behind; a cut-off download keeps what arrived only to resume it (SYNC-FR-018). A file that still fails does not fail the sync. A failure with no HTTP answer while the phone has no internet ends the whole run at once (no retries for the remaining files), so a lost connection never holds the sync on "Saving slides…"; the top-up fetches the rest when the internet returns (SYNC-FR-010). Each download's progress listener is removed when it ends. | Implemented | `lib/offline/imageCache.ts` | SYNC-TC-008 |
| SYNC-FR-010 | The phone keeps the list of the last sync's content files. Files on it that are not on the phone are counted as missing and fetched again, without a full sync, when the internet comes back, when the app returns to the foreground, and from Sync Details › Download. Never while a sync runs. | Implemented | `lib/offline/imageCache.ts`, `providers/SyncProvider.tsx` | SYNC-TC-008 |
| SYNC-FR-012 | The background task (SYNC-FR-003) first uploads everything queued on the phone — calls, then patients, then doctor profiles — on every run, even when today's data is already present; one queue failing does not stop the others. With the app closed it loads the stored session's token itself (skipping an offline session or an expired token), since nothing else has. | Implemented | `lib/offline/backgroundSync.ts` | SYNC-TC-010 |
| SYNC-FR-013 | While the app is open and a server token is held, queued calls, patients and profiles are retried by themselves: when the app returns to the foreground, and on a timer 1, 2, 5, 10, then every 15 minutes, restarting from 1 once the queues empty. This is in addition to the existing tries on start, sign-in, reconnect and Sync Details. | Implemented | `providers/OutboxProvider.tsx` | SYNC-TC-011 |
| SYNC-FR-014 | When the app leaves the foreground, and whenever queued calls reach the server, the app records a `calls` usage event — the rep's completed calls today on this phone (`calls_made`, from the call ledger, by the call's start date on the phone) and how many are not yet accepted (`calls_unsent`) — only when those figures changed. The usage report puts them beside the calls the server received (e-detailing-be usage spec, calls made vs received). | Implemented | `lib/usage/callCounts.ts`, `components/UsageTracker.tsx` | SYNC-TC-012 |
| SYNC-FR-015 | While a sync runs with data on the phone, the app stays usable and the banner reads the stage and overall percentage — "Downloading today's data…", "Preparing doctors' slides…", "Saving slides N/M", "Finishing…" — followed by "· you can keep working", with a thin bar under it that fills as it goes (download 0–50 %, preparing 50–60 %, slides 60–95 %, finishing 95–100 %; the download measured against the server's X-Sync-Raw-Bytes). The first-run gate shows the same stage, bar and percentage. | Implemented | `components/ui/SyncGate.tsx`, `lib/offline/syncProgress.ts`, `lib/offline/runSync.ts`, `api/sync.ts` | SYNC-TC-013 |
| SYNC-FR-016 | Each sync records what it brought down besides the day's data: the content files it actually downloaded (`content_downloaded`; files already on the phone, or joined from a running preload, are not counted) and their bytes (`content_bytes`, from Content-Length, else the file's size on disk). Logged on the sync's usage event with the day's data size (`bytes`), so the usage report can show how much each rep syncs, per sync and in total. | Implemented | `lib/offline/imageCache.ts`, `lib/offline/runSync.ts` | SYNC-TC-014 |
| SYNC-FR-017 | Queued uploads — call, patient and doctor-profile batches and usage events — are sent gzip-compressed (`Content-Encoding: gzip`, level 6) when their JSON is between 1 KB and 1 MB; smaller or larger bodies go as plain JSON. Packing never decides delivery: a packed upload that fails for any reason except a refused sign-in (401/403), including a network error, is sent again at once as plain JSON, and once plain JSON has gone through after a packed failure, packing is off for the rest of the app session. (1.0.21 retried only after a 415; every upload over 1 KB then failed on the phone, so completed calls stayed "started" on the server and usage events, syncs included, never arrived.) Every batch endpoint de-duplicates, so a resend never doubles a row. | Implemented | `lib/net/compressedPost.ts`, `api/calls.ts`, `lib/offline/patientOutbox.ts`, `lib/offline/doctorProfileOutbox.ts`, `lib/usage/usageLog.ts` | SYNC-TC-015 |
| SYNC-FR-018 | On Android a content file whose download is cut off resumes from where it stopped. Bytes are written to `<file>.part`; the next try (a retry, the next sync, or the top-up) sends `Range: bytes=<part size>-` and appends the rest. A resumed answer must be 206 and, when it gives `Content-Range` with the full size, the finished file must be that size; a 200 to a resume (the server sent the whole file), a 416, or a wrong size discards the part and starts the file again. Only a complete file is moved into place and used. Parts of content no longer used are deleted with the rest of the prune. Other platforms start a cut-off file again. | Implemented | `lib/offline/imageCache.ts` | SYNC-TC-016 |
| SYNC-FR-019 | Server data changed. The daily payload carries `syncVersion` (the server's data version), kept with the sync meta. Each time the app comes back to the foreground (not app open, which already syncs), signed in with a server token and online, at most once a minute, and no call screen is open (a call waits; the next return checks again), it asks `GET /sync/version?teamId=<rep's team>` (8 s timeout); when the answer differs from the kept version, or none is kept (data from 1.0.21 or older), it syncs in the background with the usual banner, logged as source `server_updated`. No answer (offline, an older server) changes nothing. | Implemented | `providers/SyncProvider.tsx`, `api/sync.ts`, `lib/offline/callActive.ts`, `views/planned-calls/call-screen/index.tsx`, `lib/offline/runSync.ts`, `lib/offline/syncMeta.ts` | SYNC-TC-017 |
| SYNC-FR-020 | While queued calls upload, Sync Details' Pending changes card shows a progress bar (user, 24 Dec 2026): "Sending calls: N of M", the percentage, the calls' data as "x KB of y KB" (y = the size of every queued call when the upload started; x moves with N), and underneath the packed bytes actually sent "over the network" (user, 24 Dec 2026: the packed figure alone stayed near 2 KB whatever was queued). Counted per call as the card counts them (a call queued offline is two phases): M = the calls queued when the upload started. N moves one call at a time (user, 24 Dec 2026: the bar sat at 0 and then jumped to 100%): while a batch is on its way it steps one call every 0.4 s, never past the batch's last call before the server confirms it; when the server answers it catches up call by call within about a second. The calls in the batch on its way show "Sending…" in Calls waiting to sync instead of "Pending". Calls the server did not accept this time are shown as "not accepted". When it ends it shows "Upload finished" (green) or "Upload stopped" with the request's error (red) for 4 s, then hides. | Implemented | `lib/offline/outbox.ts`, `lib/offline/useUploadProgress.ts`, `lib/net/compressedPost.ts`, `api/calls.ts`, `views/settings/SyncDetailsModal.tsx` | SYNC-TC-019 |
| SYNC-FR-022 | Doctor profiles upload in the SAME run as calls, with one progress bar (user, 26 Dec 2026): the bar counts calls and profiles together ("Sending x of y", with "n calls · m doctor profiles" under it), the data includes each card photo, and a profile row shows "Sending…" while its card or its batch is on its way. Profiles still go 25 per request after their card photos. | Implemented | `lib/offline/outbox.ts`, `lib/offline/doctorProfileOutbox.ts`, `lib/offline/visitingCards.ts`, `views/settings/SyncDetailsModal.tsx` | Manual: queue calls and profiles offline, go online, open Sync Details |
| SYNC-FR-023 | The app times its uploads — call batches, doctor-profile batches and visiting-card photos — from the request's start to the last byte leaving the phone (the server's answer not counted), and records an `upload_speed` usage event with `kind`, `bytes`, `upload_ms`, `up_kbps` and the connection (`net_type`, `net_gen`: Wi-Fi, or mobile data by generation). Every upload is timed, however small or quick — no minimum (user, 27 Dec 2026); the bytes are the body's real size on the network (packed or plain), and when the phone's progress reports fell short of it (1.0.46 logged "1 byte" for a batch of calls) the upload is timed to the server's answer. A speed never rounds down to 0. The usage report shows it beside the download speed, per connection (the backend's usage report; user, 26 Dec 2026). | Implemented | `lib/usage/uploadSpeed.ts`, `lib/offline/outbox.ts`, `lib/offline/doctorProfileOutbox.ts`, `components/UsageTracker.tsx` | Manual: upload calls on Wi-Fi and on mobile data; the usage report's Internet speed card shows ↑ Upload |
| SYNC-FR-024 | On Wi-Fi, syncs and upload-speed events also carry the CONNECTION's own speed as the phone reports it (Android): `net_link_mbps`, and on syncs `net_rx_mbps` / `net_tx_mbps` (receive / transmit), in Mbps — what the link is rated at, not what the app gets over it. Mobile data reports no such figure; `net_gen` (3g / 4g / 5g) stands for the connection (user, 26 Dec 2026). | Implemented | `lib/usage/syncNetwork.ts`, `lib/usage/uploadSpeed.ts` | Manual: sync on Wi-Fi; the usage report's Internet speed card shows the Wi-Fi connection speed |
| SYNC-FR-011 | Sync Details shows an Offline Slides card ("All N slides are saved for offline use", or "M of N slides are not on this phone yet" with a Download button), and Settings › Offline Data an "Offline slides" row ("All saved", "M missing", "M missing · storage full"). A successful sync logs `content_total`, `content_missing` and `content_low_storage` on its usage event. | Implemented | `views/settings/SyncDetailsModal.tsx`, `app/(tabs)/settings.tsx`, `lib/offline/runSync.ts` | SYNC-TC-008, SYNC-TC-009 |

## 5. Business Rules

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| SYNC-BR-001 | Data is *stale* when the stored `workdayDate` differs from today's date on the device (`YYYY-MM-DD`, device local time). | Implemented | `lib/offline/syncMeta.ts`, `providers/SyncProvider.tsx` | SYNC-TC-002 |
| SYNC-BR-002 | Each slide deck is keyed by team, doctor and rep, exactly as the call screen asks for it. A deck seeded under any other key cannot be found offline. | Implemented | `lib/offline/runSync.ts`, `api/content.ts` | SYNC-TC-001 |
| SYNC-BR-003 | Content downloads stop while the phone has less than 200 MB of free storage (checked before downloading and again every 10 files). A phone whose free storage cannot be read is treated as having enough. | Implemented | `lib/offline/imageCache.ts` | SYNC-TC-009 |

## 6. Data Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| SYNC-DATA-001 | The query cache is saved to a device file (`react-query-cache` key) and kept for 7 days. Only successful queries are saved, at most once every 4 s and after interactions. Cache version `v3`: bump `CACHE_BUSTER` whenever a cached response shape changes. | Implemented | `lib/offline/persister.ts`, `providers/QueryProvider.tsx` | SYNC-TC-006 |
| SYNC-DATA-002 | Key–value storage is one JSON file per key, `documentDirectory/e-detail-offline-<key>.json` (web: `localStorage` prefix `e-detail-offline:`). Keys include `react-query-cache`, `sync-meta`, `image-manifest`, `image-wanted` (the last sync's content files) and `permissions-<userId>`. Planned bulk is stored per rep under `e_detail_app_planned_bulk:<mieId>`. | Implemented | `lib/offline/fileStore.ts`, `lib/offline/syncMeta.ts`, `lib/offline/plannedBulk.ts` | SYNC-TC-006 |

## 7. API and Interface Contracts

Operations `getDailySync` and `getPlannedAll` in [openapi.json](../api/openapi.json). Slide
images are plain GETs of the URLs in the payload, sent without auth headers.

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| SYNC-API-001 | Asset URLs are normalised to the API origin: `localhost`/`127.0.0.1` hosts and relative `/uploads/` paths are rewritten, and backslashes become `/`. | Implemented | `api/content.ts` | SYNC-TC-001 |

## 8. Error Handling

| Condition | Behaviour | User message |
|---|---|---|
| Sync request fails | Status `error`; cached data stays; automatic catch-up re-arms on reconnect or foreground | Sync Details: "The last sync didn't finish. Check your connection and try again." |
| First run, offline | Gate blocks the app | "No offline data yet — Connect to the internet to download today's content." |
| Image download fails | Retried (SYNC-FR-009); if it still fails, counted as missing and fetched later (SYNC-FR-010); shown from the server URL meanwhile | Sync Details: "M of N slides are not on this phone yet" |
| Phone low on storage | Content downloads stop (SYNC-BR-003); the sync still succeeds | Sync Details: "Phone storage is almost full. Free up some space and they will download automatically." |

## 9. Security Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| SYNC-SEC-001 | Cached data is keyed by rep (`mieId`/`teamId`), so a different rep signing in on the same phone does not read another rep's cached lists. | Implemented | `api/doctor.ts`, `api/content.ts`, `providers/AuthProvider.tsx` | SYNC-TC-007 |

## 10. Non-Functional Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| SYNC-NFR-001 | Screens are online-first. Queries refetch on mount and on reconnect (fresh for 5 min, 1 retry); offline they pause and render the saved cache. | Implemented | `providers/QueryProvider.tsx` | SYNC-TC-006 |
| SYNC-NFR-002 | Sync must not freeze the UI. Cache writes are batched into one notification, the sync yields to the UI between heavy steps, and progress updates at most 4 times a second. The day's data is read, the cache filled and the cache serialised in slices of at most 8 ms with the UI served in between, and the cache is saved once per burst of changes (gathered for 1 s), one save at a time. The planned doctors, the unplanned pool and the SKUs/brands are handed to the screens one at a time with the UI served in between, so the screens showing them update in place as each arrives. | Implemented | `lib/offline/runSync.ts`, `providers/SyncProvider.tsx`, `lib/offline/slices.ts`, `lib/offline/persister.ts`, `providers/QueryProvider.tsx`, `api/sync.ts` | SYNC-TC-001 |
| SYNC-NFR-003 | Every foreground sync measures how long the screen was held up: a 50 ms timer that fires late means the JS thread was busy that long. The longest hold and the stage it began in (`download`, `prepare`, `content`, `save`) are logged on the sync's usage event as `max_block_ms` and `max_block_step` (and in development as a console warning from 200 ms), so freezes on real phones can be found and fixed. | Implemented | `lib/offline/syncProgress.ts`, `providers/SyncProvider.tsx` | SYNC-TC-013 |

## 11. Acceptance Criteria

| ID | Criterion | Verifies |
|---|---|---|
| SYNC-AC-001 | Given a fresh install, when the rep signs in online, then the gate shows progress, and afterwards in airplane mode every planned doctor, deck and content image is available. | SYNC-FR-001, SYNC-FR-005, SYNC-FR-007 |
| SYNC-AC-002 | Given yesterday's data, when the rep opens the app online, then a sync runs automatically without any tap. | SYNC-FR-002, SYNC-BR-001 |

## 12. Testing Requirements

| ID | Scenario | Expected | Verifies |
|---|---|---|---|
| SYNC-TC-001 | Fresh install, sign in online, then go to airplane mode and open several doctors' decks and Content. | All slides and content images render from the phone; no network errors. | SYNC-FR-001, SYNC-FR-007, SYNC-BR-002, SYNC-API-001, SYNC-NFR-002 |
| SYNC-TC-002 | Set the stored `sync-meta` to yesterday (or wait past midnight) and open the app online; also tap Settings › Sync now. | Automatic sync runs once; Last synced updates; a second tap during a sync does nothing. Close and reopen the app, and set the phone's date a few hours ahead: the new-day catch-up (`source=stale_catchup`) does not run again that day. | SYNC-FR-002, SYNC-FR-008, SYNC-BR-001 |
| SYNC-TC-003 | Android: run the background task via `adb shell cmd jobscheduler run` with stale data. | Sync runs headless; a usage event `sync` with `source=background` is queued. | SYNC-FR-003 |
| SYNC-TC-004 | Offline session on a fresh install, then the network comes back. | Gate explains a server sign-in is needed; after the upgrade the sync runs. | SYNC-FR-004, SYNC-FR-005 |
| SYNC-TC-005 | Fresh install, online at the sign-in screen (bulk downloads), then sign in offline as a rep who never used this phone. | Their planned doctors are listed. | SYNC-FR-006 |
| SYNC-TC-006 | Use the app online, kill it, reopen offline. | Previously viewed screens render from the cache. | SYNC-NFR-001, SYNC-DATA-001, SYNC-DATA-002 |
| SYNC-TC-007 | Rep A syncs and signs out; rep B signs in on the same phone. | B never sees A's doctor lists. | SYNC-SEC-001 |
| SYNC-TC-008 | Sync while blocking the uploads host part-way through the slide downloads, then restore the network. | The sync succeeds; Sync Details shows how many slides are missing; they download by themselves once online (or on Download) until it reads "All … saved". | SYNC-FR-009, SYNC-FR-010, SYNC-FR-011 |
| SYNC-TC-010 | Android: make a call offline, close the app, restore the network, run the background task (`adb shell cmd jobscheduler run`). | The call reaches the server without opening the app; the daily download (when stale) succeeds, not 401. | SYNC-FR-012, SYNC-FR-003 |
| SYNC-TC-011 | With the app open and online, make the server reject uploads (stop it), make a call, then start the server again. | Within about a minute (or on returning to the app) the call uploads with no tap. | SYNC-FR-013 |
| SYNC-TC-012 | Make two calls offline, send the app to the background, then go online. | The usage report shows 2 made / 0 received with "2 waiting"; after the upload, 2 / 2. | SYNC-FR-014 |
| SYNC-TC-013 | With data on the phone, tap Sync now and keep scrolling and switching tabs until it ends. | The banner shows the stage, percentage and a filling bar; taps keep working; lists update in place; the sync's report row shows how long the screen froze, if at all, and while doing what. | SYNC-FR-015, SYNC-NFR-003 |
| SYNC-TC-014 | Have head office add a slide, then sync; sync again. | The first sync's report row shows the day's data size and "1 file · N KB" under Slides downloaded; the second shows "None new"; the rep's Data synced total adds both. | SYNC-FR-016 |
| SYNC-TC-015 | Make 10 calls offline, go online, and watch the upload in a proxy (or the server log). | `POST /calls/batch` carries `Content-Encoding: gzip`, a body much smaller than its JSON, and every call is saved. | SYNC-FR-017 |
| SYNC-TC-016 | Android: upload a large video to a brand, sync, and turn on airplane mode half-way through that file; turn it off. | The video carries on from where it stopped (the server log shows a `Range` request answered 206) instead of starting again, and plays in the call. | SYNC-FR-018 |
| SYNC-TC-017 | Sync, leave the app in the background, redeploy the backend (or change a forcing row in the admin), then bring the app back. | Within a minute the sync banner runs and the usage report logs a sync with source "Auto · server data changed"; bringing it back again with nothing changed starts no sync. | SYNC-FR-019 |
| SYNC-TC-018 | Android release build: complete a call with slides, go online. | The call reaches the server as `completed` (not left `started`); the usage report shows the phone's syncs and screens. | SYNC-FR-017 |
| SYNC-TC-019 | Queue about 10 calls offline (some started and completed offline), open Settings › Sync Details and go online, or tap Sync Data Now. | The Pending changes card shows "Sending calls: N of M" with a bar that counts up one call at a time (never a jump from 0 to 100%), "x KB of y KB" moving with it (y grows with what is queued), the packed bytes over the network underneath, and "Sending…" on the calls going up, counting calls as the card does (M = the calls queued, not their phases); it ends "Upload finished: M of M sent" in green for a few seconds, or "Upload stopped" in red with the reason when a request fails. | SYNC-FR-020 |
| SYNC-TC-009 | Fill the phone to under 200 MB free and sync; then free space and return to the app. | The sync succeeds; downloads stop; Sync Details says storage is almost full and Settings shows "M missing · storage full". After freeing space the slides download. | SYNC-BR-003, SYNC-FR-011 |

## 13. Dependencies

- Backend `/sync/daily` and `/doctor/planned-all`. The backend's `OFFLINE_SYNC_KEY` must match.
- `@tanstack/react-query` and `react-query-persist-client`, `expo-file-system`, `expo-background-task`, `expo-task-manager`, NetInfo.

## 14. Known Gaps and Open Questions

| ID | Observation | Status |
|---|---|---|
| SYNC-GAP-001 | The stale check compares the server's `workdayDate` with the device's local date. A device clock or time zone that differs from the server's flips staleness around midnight (noted as a TODO in `lib/offline/syncMeta.ts`). Resolved 23 Dec 2026 for the loop it caused: the new-day catch-up runs once a day per rep (SYNC-FR-002 b), so a wrong device date or time zone can no longer make it repeat. | Resolved |
| SYNC-GAP-002 | `doctors`, `unplannedDoctors` and `forcing` in `/sync/daily` have no fallback, so if the backend omits one the whole sync fails. The `imageUrls` field the backend sends is ignored. | Open |
| SYNC-GAP-003 | Neither the background task nor `runSync` flushes the upload queues, so queued calls upload only while the app is open. Confirm whether the overnight task should also upload. Resolved 2 Dec 2026: it uploads every queue on every run (SYNC-FR-012). | Resolved |
| SYNC-GAP-004 | `/doctor/planned-all` puts **every** rep's planned list on every phone, behind the shared app key (see AUTH-GAP-001). Confirm this is acceptable from a data-privacy standpoint. | Open |
| SYNC-GAP-005 | `clearImageCache()` is documented as "used on logout" but is never called, so images persist across reps on a shared phone. This may be intentional, given AUTH-FR-008. | Open |
| SYNC-GAP-006 | The sync speed logging built on `sandbox` (the phone speed test `measurePhoneSpeed` in `api/sync.ts` calling `GET /sync/speedtest`, packed-size speed, longer limits) came in when `merge/doctor-info-gathering` was merged into `sandbox` (2026-11-17), with no requirement here. The call is in the API contract, citing the backend's rule (e-detailing-be SYNC-NFR-001). Write the app requirements for it. | Open |
