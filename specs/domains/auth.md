---
id: SPEC-DOMAIN-AUTH
title: Authentication and Session
type: domain
status: Draft
owner: E-Detailing app tech lead
last_reviewed: 2026-11-06
---

# Authentication and Session

> Reverse-engineered from the code at commit `e4f6eda` (branch `merge/doctor-info-gathering`).
> Status `Draft` until reviewed. See [CONVENTIONS](../CONVENTIONS.md) for ID and status meanings.

## 1. Overview

Field reps (TSO/MIE) sign in with their employee number and password. The app must work
offline, so it can sign a rep in against on-device data when the server is unreachable. Such
an *offline session* can use cached data but cannot sync until it is upgraded to a real server
session. This spec also covers session persistence and expiry, sign-out, and password change
(online and queued offline).

## 2. Goals and Scope

**In scope:** sign-in (online and offline), the on-device login mirror, session persistence
and expiry, 401 handling, sign-out, and password change.
**Out of scope:** what a signed-in rep may see, which is covered by [permissions.md](permissions.md),
and server-side authentication, which is owned by the backend.

## 3. Actors

| Actor | Description |
|---|---|
| Medical Rep | A TSO/MIE. The only role the app surfaces (`rep`). |
| Backend auth service | `POST /auth/login`, `/auth/offline-users`, `/auth/change-password` (see [openapi.json](../api/openapi.json)). |

## 4. Functional Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| AUTH-FR-001 | The rep signs in with their employee number. If the input has no `@`, the app appends the company domain (`EXPO_PUBLIC_LOGIN_EMAIL_DOMAIN`, default `@ff.searlecompany.com`); otherwise it uses the input as typed. | Implemented | `providers/AuthProvider.tsx`, `app/login.tsx` | AUTH-TC-001 |
| AUTH-FR-002 | Online sign-in calls `POST /auth/login` with a 12 s timeout. The sign-in fails unless the response has `success`, `user` and `token`, and the user has both `mieId` and `teamId`. Without those it shows "This account is not registered as a field rep (MIE)…". | Implemented | `providers/AuthProvider.tsx` | AUTH-TC-001, AUTH-TC-002 |
| AUTH-FR-003 | The app falls back to offline sign-in only when the server cannot be reached (no HTTP response, an answer that is not our server's such as a mobile network proxy's refusal, or the device reports it is offline; AUTH-FR-015). A 401/403 from the server is shown as an error and never falls back. Offline sign-in checks, in order: (1) the login mirror (bcrypt); (2) this device's last online user (salted hash). If both fail, it shows "You appear to be offline and no saved login was found on this device…". | Implemented | `providers/AuthProvider.tsx`, `lib/offline/offlineUsers.ts`, `lib/offline/offlineAuth.ts` | AUTH-TC-003, AUTH-TC-004 |
| AUTH-FR-004 | An offline session holds a placeholder token `offline-<userId>-<timestamp>` that is never sent to the API. While it lasts, the app retries the real sign-in every 30 s and on reconnect, using the credentials typed this session (held in memory only). Only a rejection of the credentials ends it (reason `credentials_rejected`): a 401 or 403 from `/auth/login`, or an account that is not a field rep. Anything else — no network, a timeout, a server error, 429, a proxy's error page while the connection comes back — keeps the offline session, and it tries again (user, 24 Dec 2026: reps were sent back to sign-in when the internet returned). After an app restart it cannot upgrade itself, and the rep must sign in again to sync. | Implemented | `providers/AuthProvider.tsx`, `lib/auth/tokenStore.ts` | AUTH-TC-005 |
| AUTH-FR-005 | On app open the app downloads the active-user login mirror (`POST /auth/offline-users`, header `x-app-key`, 8 s timeout). It skips the download when the device is offline. Sign In waits for the download only when the device holds no mirror yet. | Implemented | `providers/AuthProvider.tsx`, `config/app-sync.ts` | AUTH-TC-003 |
| AUTH-FR-006 | The session (token and user) persists across restarts. On launch, a stored JWT that has expired (or expires within 30 s) is discarded and the rep is sent to sign-in. An offline placeholder is exempt from this expiry check. | Implemented | `providers/AuthProvider.tsx`, `lib/auth/tokenStore.ts`, `app/_layout.tsx` | AUTH-TC-006 |
| AUTH-FR-007 | Only a 401 whose body `code` is `TOKEN_EXPIRED`, `TOKEN_INVALID` or `TOKEN_MISSING` ends the session, never for `/auth/login`, and only when the request was sent with the session's current token: a request sent before the session changed (for example without a token in an offline session, answered after the session upgraded when the internet came back) keeps the session (user, 24 Dec 2026). In an offline session such a 401 triggers a sign-in retry instead. Any other 401 (for example a wrong `x-app-key`) keeps the session. | Implemented | `config/axios.ts` | AUTH-TC-007 |
| AUTH-FR-008 | Sign-out (by the rep, on token expiry, or on credential rejection) clears only the session. It keeps all offline data: query cache, images, call/patient/profile queues, login mirror and planned bulk. | Implemented | `providers/AuthProvider.tsx` | AUTH-TC-007, AUTH-TC-008 |
| AUTH-FR-009 | Online password change calls `POST /auth/change-password` with `{userId, username, currentPassword, newPassword}`. A server refusal shows the server's message. On success the on-device credentials switch to the new password. | Implemented | `providers/AuthProvider.tsx`, `app/(tabs)/settings.tsx` | AUTH-TC-009 |
| AUTH-FR-013 | When the device is online but the rep is in an offline sign-in session that cannot upgrade by itself (the app was restarted, so the password typed offline is gone), Sync Details shows a yellow box "Signed in offline — nothing can be sent" with a password field and a "Sign in and sync" button, and Sync Data Now is disabled. On success the session becomes online and queued calls and doctor profiles upload at once; on failure the server's message shows. Queued data stays on the device either way. | Implemented | `providers/AuthProvider.tsx`, `views/settings/SyncDetailsModal.tsx` | AUTH-TC-012 |
| AUTH-FR-014 | An offline sign-in keeps the typed ID and password in the phone's encrypted keychain (expo-secure-store), so the session switches to online by itself as soon as the server answers, also after the app is closed or the tablet restarts. The saved pair is deleted when the session becomes online, on logout, and when the server refuses it. A refusal ends the session and the sign-in screen says "Your password has changed. Please sign in again — your calls and profiles are kept on this tablet." Queued data is never touched. | Implemented | `lib/auth/resumeCredentials.ts`, `providers/AuthProvider.tsx`, `app/login.tsx` | AUTH-TC-013 |
| AUTH-FR-015 | A weak or unstable connection signs in OFFLINE instead of refusing (user, 28 Dec 2026: "instead of showing low… we will make an offline login"). When the device reports a connection but `POST /auth/login` gets no answer within the sign-in wait, or an answer that is not our server's (no message of ours, below 500), the app checks the ID and password on the tablet exactly as with no internet (AUTH-FR-003): the saved login list, then this tablet's last online user; a match starts an offline session (usage `login` event `mode: offline`, `reason: weak_network`) that goes online by itself once the server answers (AUTH-FR-004, AUTH-FR-014). A proxy's 403 is not a credential rejection. If the ID is known on the tablet but the password does not match → "Your ID or password is not correct…". On the tablet's FIRST sign-in — nobody has ever signed in online on it (no saved credential; it is kept through logout) — it is never signed in offline on a weak connection, even if part of the login list downloaded (user, 28 Dec 2026), and the app shows the message below; the same message is shown when the ID was never seen on this tablet (not in the saved list, not its last user). Message: "You are signing in for the first time with a weak connection. Please connect to a strong internet connection to sign in for the first time." | Implemented | `providers/AuthProvider.tsx`, `lib/auth/loginMessages.ts`, `lib/offline/offlineUsers.ts`, `lib/offline/offlineAuth.ts` | AUTH-TC-014 |
| AUTH-FR-016 | On app open, an offline session with no saved sign-in in the keychain (started on a build before AUTH-FR-014, so it could never go online by itself) is signed out at once (user, 28 Dec 2026: a rep on 1.0.49 met "Signed in offline — nothing can be sent" asking for the password, with 99 calls and 64 profiles waiting). Usage `logout` event with `ended_reason: no_saved_sign_in`. As with any sign-out (AUTH-FR-008) every queued call, profile and offline data stays on the tablet. The sign-in screen shows "Please sign in again to send your saved work. Your calls and doctor profiles are kept on this tablet and upload after you sign in." Online, the next sync uploads them; on a weak or no connection the rep signs in offline (AUTH-FR-003, AUTH-FR-015) with the sign-in now saved, so the session goes online by itself. | Implemented | `providers/AuthProvider.tsx` | AUTH-TC-015 |
| AUTH-FR-010 | Offline password change works as follows. The current password is checked against the on-device copies. The new password takes effect for offline sign-in immediately. The change is queued and sent once a real session exists, and again on reconnect. If the server accepts, the rep sees "Password updated". If it refuses, the device reverts to the old password and explains why. One change is queued at a time; a second change keeps the original current password. | Implemented | `providers/AuthProvider.tsx`, `lib/auth/pendingPasswordChange.ts` | AUTH-TC-010 |
| AUTH-FR-011 | While an offline change is queued, signing in online with the new password retries with the queued old password; the queue then delivers the new one. | Implemented | `providers/AuthProvider.tsx` | AUTH-TC-010 |
| AUTH-FR-012 | A failed sign-in shows a plain-words message, never a technical one (user, 2 and 9 Dec 2026). Empty fields or 400 → "Please enter your ID and password."; 401, or a success without a user → "Your ID or password is not correct. Please check them and try again."; 5xx, or a success without a token → "We could not sign you in right now. Please try again in a few minutes."; WEAK NETWORK — online but no answer in time, or an answer without our server's message below 500 (a mobile network's proxy refusing it, often 403 or 410) → offline sign-in (AUTH-FR-015); only when this ID was never seen on the tablet → "You are signing in for the first time with a weak connection. Please connect to a strong internet connection to sign in for the first time."; OFFLINE — the phone checks the ID and password against its saved login list: with the list present, no match → "Your ID or password is not correct. Please check them and try again." (user, 9 Dec 2026); with no list ever downloaded → "You are signing in with no internet connection. Please turn on mobile data or Wi-Fi and try again."; an account with no MIE or team → "ID not found. Please contact your manager or the IT team."; anything unexpected → "Something went wrong. Please try again." The technical cause goes to the console only. | Implemented | `lib/auth/loginMessages.ts`, `providers/AuthProvider.tsx`, `app/login.tsx` | AUTH-TC-011 |

## 5. Business Rules

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| AUTH-BR-001 | Password change form rules, in order: current password required ("Enter your current password."); new password at least 6 characters; confirmation must match; new must differ from current. | Unconfirmed | `app/(tabs)/settings.tsx` | AUTH-TC-009 |
| AUTH-BR-002 | Only users resolving to an MIE (`mieId`) and a team (`teamId`) may use the app; the role shown is always "Medical Rep". | Implemented | `providers/AuthProvider.tsx` | AUTH-TC-002 |
| AUTH-BR-003 | Offline sign-in matches the mirror case-insensitively on user name or email. Accounts are never locked (9 Dec 2026), so there is no lock check. | Implemented | `lib/offline/offlineUsers.ts` | AUTH-TC-003 |
| AUTH-BR-004 | Token lifetime is set by the server (the JWT `exp` claim). Code comments say the token expires at the end of Sunday (Asia/Karachi). The app does not refresh tokens. | Unconfirmed | `lib/auth/tokenStore.ts` | AUTH-TC-006 |

## 6. Data Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| AUTH-DATA-001 | `AuthUser` = `{userId, username, name, email?, role:'rep', team?, mieId (string, tso_staff.tsoid), teamId (number)}`. | Implemented | `providers/AuthProvider.tsx` | AUTH-TC-001 |
| AUTH-DATA-002 | Storage. Session: `documentDirectory/e-detail-app-session.json` (web: `localStorage` `e_detail_app_session`). Last-user credential: `e-detail-app-offline-cred.json` (salt and SHA-256 hash). Login mirror: `e-detail-app-offline-users.json` (server bcrypt hashes). Pending password change: SecureStore key `e_detail_pending_password_change` (web: `sessionStorage`). | Implemented | `providers/AuthProvider.tsx`, `lib/offline/offlineAuth.ts`, `lib/offline/offlineUsers.ts`, `lib/auth/pendingPasswordChange.ts` | AUTH-TC-008 |

## 7. API and Interface Contracts

Operations `login`, `getOfflineUsers` and `changePassword` in [openapi.json](../api/openapi.json).

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| AUTH-API-001 | Every request carries `X-Client: e-detail-app` and `X-App-Version`. Requests carry `Authorization: Bearer <token>` when a server token exists. Default timeout is 30 s; call batch uploads wait 60 s (CALL-API-001). | Implemented | `config/axios.ts` | AUTH-TC-001 |
| AUTH-API-002 | The API base URL is `EXPO_PUBLIC_API_BASE_URL` for deployed builds. In development it is derived from the Metro host (Android emulator: `10.0.2.2`), falling back to `EXPO_PUBLIC_NATIVE_API_BASE_URL` / `EXPO_PUBLIC_LOCAL_API_BASE_URL`. | Implemented | `config/api-base-url.ts` | AUTH-TC-001 |

## 8. Error Handling

| Condition | Behaviour | User message |
|---|---|---|
| Wrong credentials (server reachable) | No offline fallback | "Your ID or password is not correct. Please check them and try again." (AUTH-FR-012) |
| No internet, ID or password does not match the logins saved on the phone | Sign-in refused | "Your ID or password is not correct. Please check them and try again." |
| No internet, and the phone has never downloaded the login list | Sign-in refused | "You are signing in with no internet connection. Please turn on mobile data or Wi-Fi and try again." |
| Weak internet (no answer in time, or the network refuses the request), ID and password match the tablet | Offline session; goes online by itself when the server answers (AUTH-FR-015) | none |
| Weak internet, ID known on the tablet but password does not match | Sign-in refused | "Your ID or password is not correct. Please check them and try again." |
| Weak internet on the tablet's first sign-in (nobody ever signed in online here, even if part of the login list downloaded), or an ID never seen on this tablet | Sign-in refused | "You are signing in for the first time with a weak connection. Please connect to a strong internet connection to sign in for the first time." |
| Server error / unexpected failure | Sign-in refused | "We could not sign you in right now. Please try again in a few minutes." / "Something went wrong. Please try again." |
| Token expired mid-session | Session ends; queued work kept | Rep returned to sign-in |
| Offline password change, wrong current | Refused | "Current password is incorrect." |
| Queued password change refused later | Device reverts to old password | "Password change not applied" + server reason |

## 9. Security Requirements

| ID | Requirement | Status | Implementation | Verification |
|---|---|---|---|---|
| AUTH-SEC-001 | Plaintext passwords are never written to plain app storage. The one exception is a queued offline password change, whose current and new passwords are kept in the OS keychain (SecureStore) until the server answers. | Implemented | `lib/auth/pendingPasswordChange.ts`, `lib/offline/offlineAuth.ts` | AUTH-TC-010 |
| AUTH-SEC-002 | The offline placeholder token is never sent to the API. | Implemented | `config/axios.ts`, `lib/auth/tokenStore.ts` | AUTH-TC-005 |
| AUTH-SEC-003 | Credentials typed for an offline sign-in are held in memory only, and are cleared on upgrade or sign-out. | Implemented | `providers/AuthProvider.tsx` | AUTH-TC-005 |

Cross-cutting security concerns are in [security.md](../standards/security.md).

## 10. Acceptance Criteria

| ID | Criterion | Verifies |
|---|---|---|
| AUTH-AC-001 | Given a rep with a valid account and network, when they enter their number and password, then they reach the dashboard, and the next app launch skips sign-in. | AUTH-FR-001, AUTH-FR-002, AUTH-FR-006 |
| AUTH-AC-002 | Given the server is unreachable and the device holds the login mirror, when a rep signs in with the right password, then they get an offline session that never calls the API with a token. When the network returns, it upgrades within about 30 s. | AUTH-FR-003, AUTH-FR-004, AUTH-SEC-002 |
| AUTH-AC-003 | Given a signed-in rep with queued calls, when their token expires, then they are signed out and their queued calls upload after the next sign-in. | AUTH-FR-007, AUTH-FR-008 |

## 11. Testing Requirements

There are no automated tests for this domain yet (see [migration-plan.md](../process/migration-plan.md)). Manual cases:

| ID | Scenario | Expected | Verifies |
|---|---|---|---|
| AUTH-TC-001 | Online, sign in with a numeric ID and the correct password. | Dashboard shown; request goes to `/auth/login` with `<id>@ff.searlecompany.com`; headers include `X-Client`. | AUTH-FR-001, AUTH-FR-002, AUTH-DATA-001, AUTH-API-001, AUTH-API-002 |
| AUTH-TC-002 | Sign in with an account that has no MIE or team. | "This account is not registered as a field rep (MIE)…" | AUTH-FR-002, AUTH-BR-002 |
| AUTH-TC-003 | Fresh install online (mirror downloads), then airplane mode, then sign in as another active rep. | Offline session starts. | AUTH-FR-003, AUTH-FR-005, AUTH-BR-003 |
| AUTH-TC-004 | Online, wrong password. | Error shown; no offline session created. | AUTH-FR-003 |
| AUTH-TC-005 | Offline session, then restore network without restarting. | Within about 30 s the session becomes online, sync runs, and no request carried an `offline-` token. The rep is never sent to sign-in: also not when `/auth/login` answers 500 or 429 at that moment (the session stays offline and retries), nor when a request sent without a token answers 401 `TOKEN_MISSING` after the upgrade. | AUTH-FR-004, AUTH-SEC-002, AUTH-SEC-003 |
| AUTH-TC-006 | Set the device clock past the token `exp` and relaunch. | Sign-in screen shown. | AUTH-FR-006, AUTH-BR-004 |
| AUTH-TC-007 | With calls queued offline, make the backend return 401 `TOKEN_EXPIRED`. | Signed out; after sign-in the queued calls upload. A 401 without a token code keeps the session. | AUTH-FR-007, AUTH-FR-008 |
| AUTH-TC-008 | Sign out, go offline, sign in again. | Cached doctors, content and pending calls are still present. | AUTH-FR-008, AUTH-DATA-002 |
| AUTH-TC-009 | Change password online: (a) wrong current, (b) 5-character new, (c) valid. | (a) server message; (b) "Password must be at least 6 characters."; (c) "Password updated successfully." | AUTH-FR-009, AUTH-BR-001 |
| AUTH-TC-012 | Sign in offline, restart the app, turn internet on, open Sync Details: (a) wrong password, (b) right password. | Box shown and Sync Data Now disabled; (a) server message, nothing lost; (b) box goes away and the pending calls and profiles upload. | AUTH-FR-013 |
| AUTH-TC-013 | Sign in offline with calls queued, close the app fully, turn internet on, open the app. Then repeat after changing the password on the server. | (1) Within a minute the session is online with no typing and the calls upload. (2) Sign-in screen shows the password-changed message; the calls are still queued and upload after signing in. | AUTH-FR-014 |
| AUTH-TC-010 | Offline: change password, sign out, sign in with the new password (offline), then go online. | Offline sign-in accepts the new password. Online, "Password updated" is shown and the server accepts the new password. | AUTH-FR-010, AUTH-FR-011, AUTH-SEC-001 |
| AUTH-TC-011 | Sign in (a) with a wrong password, (b) with the backend stopped while online, (c) offline with an ID never used on the phone, (d) with blank fields. | (a) "Your ID or password is not correct…"; (b) "Your internet connection is weak…" or "We could not sign you in right now…"; (c) "No internet connection. Please turn on mobile data or Wi-Fi…" (no login list yet), or "Your ID or password is not correct…" (list present); (d) "Please enter your ID and password." No status codes or technical words in any of them. | AUTH-FR-012 |
| AUTH-TC-014 | With Wi-Fi on but no internet behind it (or a throttled connection), sign in (a) as a rep in the saved list with the right password, (b) same rep, wrong password, (c) on a fresh install that never downloaded the list. Automated: `npm run test:login-messages` (a proxy refusal is a weak connection, never a rejection). | (a) Offline session after the wait, online by itself once the internet works; (b) "Your ID or password is not correct…"; (c) "You are signing in for the first time with a weak connection…". | AUTH-FR-015, AUTH-FR-003 |
| AUTH-TC-015 | On a build before 1.0.42, sign in offline and record calls; install the new build over it and open the app. | Sign-in screen with "Please sign in again to send your saved work…"; after signing in online the queued calls and profiles upload; the yellow "Signed in offline — nothing can be sent" box is not shown. | AUTH-FR-016, AUTH-FR-008 |

## 12. Dependencies

- Backend endpoints `/auth/login`, `/auth/offline-users`, `/auth/change-password`. The backend's `OFFLINE_SYNC_KEY` must match the app's `x-app-key`.
- `expo-secure-store`, `expo-crypto`, `bcryptjs`, `@react-native-community/netinfo`.

## 13. Known Gaps and Open Questions

| ID | Observation | Status |
|---|---|---|
| AUTH-GAP-001 | The login mirror sends the bcrypt password hashes of **every active user** to every device. It is protected only by a shared key whose default is compiled into the app (`config/app-sync.ts`). A stolen device or an extracted APK exposes every user's hash to offline cracking. Owner: security / backend lead. | Open |
| AUTH-GAP-002 | The session file (including the bearer token) and the last-user credential hash are plain JSON in the app's documents directory, not in SecureStore. | Open |
| AUTH-GAP-003 | The Change Password button shows "Updating…" but is not disabled, so a double tap can submit twice. | Open |
| AUTH-GAP-004 | `userId` is sent as received (number or string) online, but always as a string from the offline queue. Confirm the backend accepts both. | Open |
| AUTH-GAP-005 | The server's password policy is unknown. The client enforces only "at least 6 characters" (AUTH-BR-001). Confirm the real policy. | Open |
