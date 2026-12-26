---
id: SPEC-PROCESS-RELEASE-CHECKLIST
title: Checklist Before Every App Build Goes to Tablets
type: process
status: Draft
owner: E-Detailing app tech lead
last_reviewed: 2026-12-26
---

# Checklist before every app build goes to tablets

Run this on a real Android tablet with the new APK, against **sandbox**, before
admin installs the build on reps' tablets. Each step says what you should see.
If a step fails, the build does not go out.

Use a test rep account (for example 020222) that has planned doctors.

## 1. Sign-in and sync

| # | Do this | You should see |
|---|---|---|
| 1.1 | Internet on. Sign in. | Home opens; Sync Details shows today's data. |
| 1.2 | Make 2 calls. Open Sync Details. | Both calls go up; "Pending" goes to 0. |
| 1.3 | Airplane mode on. Sign out, sign in again. | Offline sign-in works; doctors and slides are still there. |
| 1.4 | Still offline: make 3 calls and fill 1 doctor profile. | Sync Details shows 3 calls and 1 profile waiting. |
| 1.5 | **Close the app fully** (swipe it away), then turn airplane mode off and open the app. | Within a minute, with no typing, the calls and the profile upload (AUTH-FR-014). |
| 1.6 | Repeat 1.3–1.5, but change the rep's password on the server before going online. | Sign-in screen says "Your password has changed…"; after signing in, the waiting calls upload. |
| 1.7 | Log out with calls waiting, sign in again. | The waiting calls are still there and upload. |

## 2. Slow and broken internet

| # | Do this | You should see |
|---|---|---|
| 2.1 | Use a weak signal or a phone hotspot limited to 3G. Make 10 calls offline, then connect. | The bar counts calls one by one with KB sent; all arrive; no crash. |
| 2.2 | Turn internet off halfway through an upload. | Nothing lost; the rest goes up when internet is back. |
| 2.3 | Open a doctor's detail page while the internet goes off and on. | No crash (expo-image fix). |

## 3. Wrong date or time on the tablet

| # | Do this | You should see |
|---|---|---|
| 3.1 | Turn off automatic date and time; set the date 2 days ahead. Open the app online. | "Tablet date or time is wrong … 2 days ahead" with Open date & time settings (TEL-FR-006). |
| 3.2 | Make a call with the wrong date, sync it. | The call appears under "calls with a date in the future" on the usage report (backend rule on future-dated calls). |
| 3.3 | Set the date back to automatic. | The warning no longer appears. |

## 4. Reports see the tablet

| # | Do this | You should see |
|---|---|---|
| 4.1 | Open the sandbox usage report (dev-oneforce …/access/app-usage) after the steps above. | The test tablet is reporting in the tablets panel, with its app version (TEL-FR-005). |
| 4.2 | Leave a call waiting while signed in offline for 24 hours (or check with an older upload). | The tablet is listed as stuck with the reason. |
| 4.3 | If Sentry is set up: force a test error. | It appears in Sentry with the app version and MIE id (TEL-FR-007). |

## 5. The build itself

| # | Check | You should see |
|---|---|---|
| 5.1 | Settings → version. | The new version and build number. |
| 5.2 | The APK calls the right server. | Sandbox build: dev-oneforce.searlecompany.com; prod build: login.oneforce.searlecompany.com. No IP address. |
| 5.3 | Install over the previous build (do not uninstall). | Old waiting calls survive the update and upload. |

Only after all of this passes on sandbox is the **prod** build made and given to admin.
