import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * AUTH-FR-014: the ID and password typed for an OFFLINE sign-in, kept so the
 * session can switch to an online one by itself as soon as the server answers
 * — also after the app is closed or the tablet restarts. Without this, the
 * password lived in memory only, a restart lost it, and the tablet stayed
 * offline-signed-in: every upload went without a token and nothing synced
 * (Hamza Naeem, 372 calls stuck for 10 days, 26 Dec 2026).
 *
 * Kept in the phone's encrypted keychain (expo-secure-store: Android Keystore),
 * never in plain app storage. Deleted when the session becomes online, when
 * the rep logs out, and when the server refuses the password.
 *
 * Web is only used for local testing; it has no keychain, so the pair lives in
 * sessionStorage for the tab.
 */
export interface ResumeCredentials {
  username: string;
  password: string;
}

const KEY = 'e_detail_offline_resume_credentials';

export async function readResumeCredentials(): Promise<ResumeCredentials | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? typeof sessionStorage !== 'undefined'
          ? sessionStorage.getItem(KEY)
          : null
        : await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ResumeCredentials;
    return parsed?.username && parsed?.password ? parsed : null;
  } catch (error) {
    console.warn('[auth] could not read the saved offline sign-in', error);
    return null;
  }
}

export async function saveResumeCredentials(credentials: ResumeCredentials): Promise<void> {
  try {
    const raw = JSON.stringify(credentials);
    if (Platform.OS === 'web') {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(KEY, raw);
      return;
    }
    await SecureStore.setItemAsync(KEY, raw);
  } catch (error) {
    // Not fatal: the session still upgrades while the app stays open, and
    // Sync Details offers "Sign in and sync" (AUTH-FR-013) after a restart.
    console.warn('[auth] could not save the offline sign-in', error);
  }
}

export async function clearResumeCredentials(): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(KEY);
      return;
    }
    await SecureStore.deleteItemAsync(KEY);
  } catch (error) {
    console.warn('[auth] could not clear the saved offline sign-in', error);
  }
}
