import * as Sentry from '@sentry/react-native';
import { APP_VERSION_WITH_BUILD } from '@/lib/appVersion';

/**
 * TEL-FR-007: crash reports with the exact place in the code (Sentry).
 *
 * Off unless the build has EXPO_PUBLIC_SENTRY_DSN (the Sentry project's DSN),
 * so a build without it behaves exactly as before. With it, every JS error,
 * native crash (Java/Kotlin, e.g. expo-image's "JavaCallback was already
 * settled") and app hang goes to Sentry with the tablet model, app version and
 * the rep's MIE id. The app's own crash report to the usage log
 * (lib/crash/crashReporter.ts) keeps working beside it: init runs first, and
 * that reporter chains to Sentry's handler.
 *
 * Readable stack traces need the source maps uploaded at build time: set
 * SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT on EAS and remove
 * SENTRY_DISABLE_AUTO_UPLOAD from eas.json.
 */
const DSN = (process.env.EXPO_PUBLIC_SENTRY_DSN ?? '').trim();
let started = false;

export function initSentry(): void {
  if (started || !DSN) return;
  started = true;
  try {
    Sentry.init({
      dsn: DSN,
      environment: process.env.EXPO_PUBLIC_BUILD_ENV || 'production',
      release: APP_VERSION_WITH_BUILD,
      // Errors and crashes only: no performance tracing, no screen recording.
      tracesSampleRate: 0,
      enableNativeCrashHandling: true,
      enableAppHangTracking: true,
      sendDefaultPii: false,
    });
  } catch (error) {
    console.warn('[sentry] could not start', error);
  }
}

/** Who is signed in, so a crash shows the rep (MIE id and name, no password). */
export function setSentryUser(user: { userId?: string | number; username?: string; name?: string; mieId?: string } | null): void {
  if (!started) return;
  try {
    Sentry.setUser(
      user
        ? { id: String(user.userId ?? ''), username: user.username, mie_id: user.mieId, name: user.name }
        : null,
    );
  } catch {
    // never let reporting break the app
  }
}
