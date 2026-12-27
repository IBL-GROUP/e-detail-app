---
id: SPEC-DOMAIN-TEL
title: Usage Telemetry and Crash Reporting
type: domain
status: Draft
owner: E-Detailing app tech lead
last_reviewed: 2026-11-06
---

# Usage Telemetry and Crash Reporting

> Reverse-engineered from the code at commit `e4f6eda`. Reports are viewed in the admin
> console under `/access/app-usage`.

## 1. Overview

The app records how it is used (time open, time per screen, online/offline time, syncs,
sign-ins and sign-outs) and how it fails (JS errors, fatal crashes, unexpected exits). Events
are queued on the device and uploaded in batches when there is a real session and a network.

## 2. Goals and Scope

**In scope:** the event types and fields, the on-device queue, upload, and crash capture.
**Out of scope:** the backend usage reports.

## 3. Actors

| Actor | Description |
|---|---|
| Medical Rep | Subject of the events. No UI for this domain. |
| Admin / support | Reads the usage and crash reports in the admin console. |

## 4. Functional Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| TEL-FR-001 | While a rep is signed in, the app records time spans. `app_session` covers foreground time, with battery and charging state at start and end. `screen` records the screen key and owning tab. `network` records the online/offline state. Spans end as `switched`, `background`, `signed_out` or `app_killed` (recovered at the next launch). Spans shorter than 1 s are dropped. | Implemented | `components/UsageTracker.tsx`, `lib/usage/usageLog.ts` | TEL-TC-001 |
| TEL-FR-002 | One-off events: `login` (mode online/offline); `logout` (reason user / session_expired / credentials_rejected); `sync` (trigger manual/auto, source, outcome, duration, error). | Implemented | `lib/usage/usageLog.ts`, `providers/AuthProvider.tsx`, `providers/SyncProvider.tsx`, `lib/offline/backgroundSync.ts` | TEL-TC-001 |
| TEL-FR-003 | Crash capture (native only). Each non-fatal JS error is queued immediately as `js_error`, at most 20 per run. A fatal error is written to a run marker and reported at the next launch as `js_fatal`. A release-build run that ended on screen with no crash is reported as `unexpected_exit`. The message is capped at 1000 characters and the stack at 4000. | Implemented | `lib/crash/crashReporter.ts`, `app/_layout.tsx` | TEL-TC-002 |
| TEL-FR-004 | Events are uploaded with `POST /usage/app-events`, along with device info: id, platform, OS, app version and model. Uploads go in up to 10 rounds of 200 events. They run on open, every 5 minutes while active, on reconnect, on backgrounding and after a sync. Upload needs a real server token. On failure the events are kept; the server de-duplicates by event id. | Implemented | `lib/usage/usageLog.ts`, `components/UsageTracker.tsx` | TEL-TC-003 |
| TEL-FR-005 | The app sends a "still alive" note to `POST /app/heartbeat` WITHOUT a sign-in (shared `x-app-key`): device, app version, the rep on the tablet, session (online / offline / signed out), calls and doctor profiles waiting, the last successful upload and the last upload error (server message and HTTP status), the last sync and the tablet's time. Sent on open and on every sign-in or sign-out, and — at most every 30 minutes — on reconnect, on coming to the front and every 3 hours. So a tablet that cannot upload (e.g. stuck signed in offline) still shows on the usage report's stuck-tablets list (user, 26 Dec 2026). | Implemented | `lib/health/heartbeat.ts`, `lib/health/uploadHealth.ts`, `components/AppHealth.tsx`, `lib/offline/outbox.ts`, `lib/offline/doctorProfileOutbox.ts` | TEL-TC-004 |
| TEL-FR-006 | When the tablet's clock is more than 10 minutes off the server's time (from the "still alive" note's answer, TEL-FR-005), a window says how far ahead or behind it is (calls are stamped with the tablet's time) and opens Date & time settings; "Later" hides it for an hour. The app never asks the rep to update: the tablets are updated by admin (user, 26 Dec 2026); the note's app version lets the usage report show which tablets still need it. | Implemented | `components/AppHealth.tsx`, `lib/health/heartbeat.ts` | TEL-TC-005 |
| TEL-FR-007 | Crash reports with the exact place in the code go to Sentry when the build has `EXPO_PUBLIC_SENTRY_DSN`: JS errors, native crashes and app hangs, with the app version as the release, the build environment, the tablet model and the signed-in rep (user id, MIE id, name; never the password). No performance tracing or screen recording. Without the DSN Sentry is off and the app behaves as before. The app's own crash report to the usage log stays and chains to Sentry's handler. Source maps upload only once SENTRY_AUTH_TOKEN / SENTRY_ORG / SENTRY_PROJECT are set on EAS and SENTRY_DISABLE_AUTO_UPLOAD is removed from eas.json. | Implemented | `lib/crash/sentry.ts`, `app/_layout.tsx`, `components/AppHealth.tsx`, `eas.json`, `app.json` | TEL-TC-006 |
| TEL-FR-008 | The phone's "calls made today" (the `calls` usage event: `calls_made`, `calls_unsent`) counts visits the way the server counts calls: a completed call to the same doctor that starts within 5 minutes of the end of another (and ends no earlier than 5 minutes before its start) is the same visit and is not counted again — the server joins it to the first as `merged` and never counts it (user, 27 Dec 2026: Rimsha Javaid's phone said 7, the server 6 + 1 joined, and the report showed "1 lost"). A visit is unsent while its first call is not on the server. | Implemented | `lib/usage/callCounts.ts` | TEL-TC-007 |

## 5. Business Rules

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| TEL-BR-001 | The queue holds at most 5000 events, dropping the oldest first. Progress is checkpointed every 30 s. | Unconfirmed | `lib/usage/usageLog.ts` | TEL-TC-003 |

## 6. Data Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| TEL-DATA-001 | Every event has `id` (UUID), `type`, `at` and user fields (`user_id`, `user_name`, `display_name`, `mie_id`, `team_id`). The queue is `documentDirectory/e-detail-usage-log.json` (web: `localStorage` `e_detail_usage_log`). The run marker is `e-detail-run-marker.json`. | Implemented | `lib/usage/usageLog.ts`, `lib/crash/crashReporter.ts` | TEL-TC-003 |

## 7. API and Interface Contracts

Operation `postUsageEvents` in [openapi.json](../api/openapi.json).

## 8. Error Handling

| Condition | Behaviour | User message |
|---|---|---|
| Upload fails | Events kept for next attempt | — (silent) |
| Fatal JS error | Recorded, then the default handler runs | OS crash dialog |

## 9. Security Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| TEL-SEC-001 | Telemetry contains no passwords, patient data or call content. It carries user identity, screen names, battery state and error messages and stacks. | Unconfirmed | `lib/usage/usageLog.ts`, `lib/crash/crashReporter.ts` | TEL-TC-001 |

## 10. Acceptance Criteria

| ID | Criterion | Verifies |
|---|---|---|
| TEL-AC-001 | Given a rep uses the app offline all day, when they come online, then all of the day's sessions, screens and syncs are uploaded once each. | TEL-FR-001, TEL-FR-004 |

## 11. Testing Requirements

| ID | Scenario | Expected | Verifies |
|---|---|---|---|
| TEL-TC-001 | Sign in, visit three screens, sign out; inspect the queued events. | `login`, `app_session`, three `screen` spans and `logout`, with user fields and nothing sensitive. | TEL-FR-001, TEL-FR-002, TEL-SEC-001 |
| TEL-TC-002 | Release build: throw a non-fatal error, then force a fatal one and relaunch. | `js_error` queued at once; `js_fatal` queued on relaunch. | TEL-FR-003 |
| TEL-TC-003 | Queue events offline; go online. | Batches posted; queue empties; a server failure keeps them. | TEL-FR-004, TEL-BR-001, TEL-DATA-001 |
| TEL-TC-004 | Sign in offline with calls queued, restart, turn internet on; also break uploads on the server. | Within a minute the usage report's stuck-tablets list shows the tablet (after 24 h without upload) with the reason; the note reaches the server without a sign-in. | TEL-FR-005 |
| TEL-TC-005 | Set the tablet clock 2 days ahead and open the app; also set APP_MIN_VERSION above the installed version. | "Tablet date or time is wrong … 2 days ahead" with Open date & time settings and Later. No update prompt appears. | TEL-FR-006 |
| TEL-TC-006 | Build with EXPO_PUBLIC_SENTRY_DSN set; sign in and force an error; then build without it. | With the DSN the error is in Sentry with the version and MIE id; without it nothing is sent and the app works as before. | TEL-FR-007 |
| TEL-TC-007 | `npm run test:call-counts`: Rimsha's 7 calls of 26 Dec (one a repeat to the same doctor 4 minutes later); the same doctor 7 minutes later; a visit with unsent calls. | 6 made, 0 unsent; 2 calls; 2 made, 1 unsent. | TEL-FR-008 |

## 12. Dependencies

- Backend `/usage/app-events`; `expo-battery`, `expo-crypto`, `expo-file-system`.

## 13. Known Gaps and Open Questions

| ID | Observation | Status |
|---|---|---|
| TEL-GAP-001 | Screen keys are missing for `doctor-profiles`, `doctor-profile` and `explore`, which are filed as `other`. | Open |
| TEL-GAP-002 | Error messages and stacks may contain data from the failing context. No scrubbing is applied. Confirm this is acceptable. | Open |
