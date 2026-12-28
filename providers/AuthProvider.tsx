import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Alert, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import NetInfo from '@react-native-community/netinfo';
import axios, { setOfflineSessionHandler, setUnauthorizedHandler } from '@/config/axios';
import {
  getAccessToken,
  setAccessToken,
  isTokenExpired,
  isOfflineSessionToken,
  OFFLINE_TOKEN_PREFIX,
} from '@/lib/auth/tokenStore';
import {
  hasAnyOfflineCredential,
  hasOfflineCredentialFor,
  saveOfflineCredential,
  verifyOfflineCredential,
} from '@/lib/offline/offlineAuth';
import {
  getOfflineUsersCount,
  isInOfflineUsers,
  patchOfflineUserPassword,
  saveOfflineUsers,
  verifyOfflineUser,
  withPasswordOverride,
  type OfflineUserRecord,
} from '@/lib/offline/offlineUsers';
import {
  clearPendingPasswordChange,
  pendingChangeFor,
  readPendingPasswordChange,
  savePendingPasswordChange,
} from '@/lib/auth/pendingPasswordChange';
import { bootstrapPlannedBulk } from '@/lib/offline/plannedBulk';
import {
  clearResumeCredentials,
  readResumeCredentials,
  saveResumeCredentials,
} from '@/lib/auth/resumeCredentials';
import { OFFLINE_SYNC_KEY } from '@/config/app-sync';
import { recordUsageEvent } from '@/lib/usage/usageLog';
import { loadPermissions, resetPermissions } from '@/lib/auth/permissions';
import { LOGIN_MESSAGES, friendlyError, loginResponseError } from '@/lib/auth/loginMessages';

/**
 * The mobile app is used exclusively by TSOs / MIEs (field reps), so the only
 * role we surface here is 'rep'. Login is authenticated against the shared
 * `user_validation` backend (POST /api/auth/login).
 */
export type UserRole = 'rep';

export const ROLE_LABELS: Record<UserRole, string> = {
  rep: 'Medical Rep',
};

export interface AuthUser {
  userId: number | string;
  username: string;
  name: string;
  email?: string;
  role: UserRole;
  /** Team name (display), e.g. "TITANS EXTOR". */
  team?: string;
  /** tso_staff.tsoid — used as the MIE id by the sync/planned flows. */
  mieId?: string;
  /** new_teams.teamid the TSO belongs to. */
  teamId?: number;
}

interface PersistedSession {
  token: string;
  user: AuthUser;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isHydrated: boolean;
  role: UserRole | null;
  canEdit: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  /**
   * Changes the password. Online it goes straight to the server; offline it is
   * applied on this phone at once and queued for the server — `queued` says
   * which happened.
   */
  changePassword: (currentPassword: string, newPassword: string) => Promise<{ queued: boolean }>;
  /** True while the on-open offline login mirror download is in progress. */
  isSyncingOfflineUsers: boolean;
  /**
   * Signed in against the on-device mirror, with no server token. The app is
   * usable on cached data, but nothing can sync until a real sign-in succeeds.
   */
  isOfflineSession: boolean;
  /**
   * The offline session can upgrade itself: the password typed at sign-in is
   * held in memory and the real login is retried in the background. False after
   * an app restart, when the rep has to sign in again to sync.
   */
  canResumeOnline: boolean;
  /**
   * AUTH-FR-014: why the last session ended when the rep did not choose it
   * (the server refused the saved password) — shown on the sign-in screen.
   */
  signOutNotice: string | null;
  /**
   * AUTH-FR-013: sign the CURRENT rep in online with their password, without
   * signing out — for an offline session that cannot upgrade itself (the app was
   * restarted, so the password typed offline is gone). Throws the friendly
   * sign-in error (wrong password, weak network…).
   */
  resumeOnline: (password: string) => Promise<void>;
}

/** How often an offline session retries the real login while it can. */
const ONLINE_RETRY_MS = 30_000;
/**
 * How long the background retry that upgrades an offline session waits for
 * the server — short, so it never holds anything up.
 */
const LOGIN_TIMEOUT_MS = 12_000;
/**
 * How long a sign-in the rep tapped waits for the server while the phone HAS a
 * connection. A slow connection is still a connection: 12s used to give up on
 * it and switch the rep to the offline sign-in although the server would have
 * answered. Offline sign-in is now only for a phone with no internet.
 */
const SIGN_IN_TIMEOUT_MS = 60_000;
/** Same idea for the login-list download that runs when the app opens. */
const OFFLINE_USERS_TIMEOUT_MS = 8_000;

/**
 * True only when the phone itself says there is no internet. Unknown (null,
 * e.g. right after start-up) counts as maybe-online, so a real request decides.
 */
async function isDefinitelyOffline(): Promise<boolean> {
  try {
    const net = await NetInfo.fetch();
    return net.isConnected === false || net.isInternetReachable === false;
  } catch {
    return false;
  }
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

interface LoginResponse {
  success: boolean;
  message?: string;
  /** Signed by the backend; sent as `Authorization: Bearer <token>` thereafter. */
  token: string;
  /** Human-readable lifetime, e.g. '3d 4h (end of Sunday, Asia/Karachi)'.
   *  Informational only — the real expiry is the token's own `exp` claim. */
  expiresIn?: string;
  user: {
    userId: number | string;
    username: string;
    displayName?: string;
    email?: string;
    teamId?: number | string | null;
    teamName?: string | null;
    mieId?: number | string | null;
  };
  roles: { id: number; name: string }[];
}

const SESSION_STORAGE_KEY = 'e_detail_app_session';
const sessionFileUri = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}e-detail-app-session.json`
  : null;

/**
 * Authenticate against the shared backend. Only TSO/MIE users can use the app,
 * so we require the login to resolve a `mieId` (tso_staff.tsoid) + `teamId`;
 * otherwise the account isn't a field rep and can't sync any doctors.
 */
async function apiLogin(
  username: string,
  password: string,
  timeout: number = LOGIN_TIMEOUT_MS,
): Promise<PersistedSession> {
  let payload: LoginResponse;
  try {
    // The axios response interceptor already unwraps `response.data`.
    payload = (await axios.post(
      '/auth/login',
      { username: username.trim(), password },
      { timeout },
    )) as unknown as LoginResponse;
  } catch (error: any) {
    // No `response` means the request never reached the server (offline /
    // unreachable), as opposed to a real 401/403 from the backend. The caller
    // turns that into an offline sign-in or the weak-network message.
    if (!error?.response) throw friendlyError(LOGIN_MESSAGES.WEAK_NETWORK, { isNetworkError: true });
    // An answer: in plain words, never the server's technical text (AUTH-FR-012).
    const status = error.response.status;
    // AUTH-FR-004: only "these credentials will not do" (401/403) is a rejection.
    // 5xx, 429 or a proxy's error page while the network comes back is not.
    const answered = loginResponseError(status, error.response.data?.message);
    // A proxy's 403 (no message of ours) is the signal, not a rejection.
    throw Object.assign(answered, {
      rejected: !answered.isNetworkError && (status === 401 || status === 403),
    });
  }

  if (!payload?.success || !payload.user) {
    throw friendlyError(LOGIN_MESSAGES.WRONG);
  }
  // Without a token nothing else in the API is reachable, so treat it as a
  // failed sign-in rather than letting the rep into an app that can't sync.
  if (!payload.token) {
    throw friendlyError(LOGIN_MESSAGES.SERVER);
  }

  const { user: u } = payload;
  if (u.mieId == null || u.teamId == null) {
    throw friendlyError(LOGIN_MESSAGES.NOT_FIELD_REP, { rejected: true });
  }

  const user: AuthUser = {
    userId: u.userId,
    username: u.username,
    name: u.displayName || u.username,
    email: u.email ?? undefined,
    role: 'rep',
    team: u.teamName ?? undefined,
    mieId: String(u.mieId),
    teamId: Number(u.teamId),
  };

  return { token: payload.token, user };
}

interface OfflineUsersResponse {
  success: boolean;
  count: number;
  users: OfflineUserRecord[];
}

/**
 * Pull the ACTIVE user login mirror and cache it on-device so ANY active user
 * can sign in offline — even before anyone has signed in on this device. Uses
 * the shared app key (no user credentials needed) so it can run on app open.
 * Best-effort: when offline or on error it silently keeps the existing mirror.
 */
export async function bootstrapOfflineUsers(): Promise<void> {
  if (!OFFLINE_SYNC_KEY) return;
  // Offline, the request could only wait out its timeout — skip it.
  if (await isDefinitelyOffline()) return;
  try {
    const payload = (await axios.post(
      '/auth/offline-users',
      {},
      { headers: { 'x-app-key': OFFLINE_SYNC_KEY }, timeout: OFFLINE_USERS_TIMEOUT_MS },
    )) as unknown as OfflineUsersResponse;
    if (payload?.success && Array.isArray(payload.users)) {
      // A password changed offline has not reached the server yet, so the
      // server's list still holds the OLD hash for that rep. Keep the new one on
      // top until the change lands, or offline sign-in would flip back to the old.
      const pending = await readPendingPasswordChange();
      await saveOfflineUsers(
        pending?.newPasswordHash
          ? withPasswordOverride(payload.users, pending.identifiers, pending.newPasswordHash)
          : payload.users,
      );
    }
  } catch (error) {
    console.warn('[Auth] Failed to sync offline users mirror', error);
  }
}

/** Build a rep session from a mirrored user record (throws if not a field rep). */
function offlineRecordToSession(rec: OfflineUserRecord): PersistedSession {
  if (rec.mieId == null || rec.teamId == null) {
    throw friendlyError(LOGIN_MESSAGES.NOT_FIELD_REP);
  }
  const user: AuthUser = {
    userId: rec.userId,
    username: rec.username,
    name: rec.displayName || rec.username,
    email: rec.email ?? undefined,
    role: 'rep',
    team: rec.teamName ?? undefined,
    mieId: String(rec.mieId),
    teamId: Number(rec.teamId),
  };
  // No server-issued token exists offline. The placeholder marks the session as
  // local-only: it unlocks the app (whose data is all cached on-device) but is
  // never sent to the API, and the rep must sign in online to sync again.
  return { token: `${OFFLINE_TOKEN_PREFIX}${user.userId}-${Date.now()}`, user };
}

export async function readStoredSession(): Promise<PersistedSession | null> {
  try {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SESSION_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as PersistedSession) : null;
    }

    if (!sessionFileUri) {
      return null;
    }

    const fileInfo = await FileSystem.getInfoAsync(sessionFileUri);
    if (!fileInfo.exists) {
      return null;
    }

    const raw = await FileSystem.readAsStringAsync(sessionFileUri);
    return raw ? (JSON.parse(raw) as PersistedSession) : null;
  } catch (error) {
    console.warn('[Auth] Failed to read stored session', error);
    return null;
  }
}

async function writeStoredSession(session: PersistedSession | null): Promise<void> {
  try {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      if (session) {
        localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(SESSION_STORAGE_KEY);
      }
      return;
    }

    if (!sessionFileUri) {
      return;
    }

    if (session) {
      await FileSystem.writeAsStringAsync(sessionFileUri, JSON.stringify(session));
      return;
    }

    const fileInfo = await FileSystem.getInfoAsync(sessionFileUri);
    if (fileInfo.exists) {
      await FileSystem.deleteAsync(sessionFileUri, { idempotent: true });
    }
  } catch (error) {
    console.warn('[Auth] Failed to persist session', error);
  }
}

// Reps sign in with just their numeric ID (e.g. "020222"); the app appends the
// company email domain to form the real login identifier (user_validation.email_id,
// e.g. "020222@ff.searlecompany.com"). Overridable via EXPO_PUBLIC_LOGIN_EMAIL_DOMAIN.
export const LOGIN_EMAIL_DOMAIN =
  process.env.EXPO_PUBLIC_LOGIN_EMAIL_DOMAIN || '@ff.searlecompany.com';

function toLoginIdentifier(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return trimmed;
  // If the rep already typed a full email, use it as-is; otherwise append the domain.
  return trimmed.includes('@') ? trimmed : `${trimmed}${LOGIN_EMAIL_DOMAIN}`;
}

/** AUTH-FR-016: shown on the sign-in screen after the start-up sign-out. */
const SIGN_IN_AGAIN_NOTICE =
  'Please sign in again to send your saved work. Your calls and doctor profiles are kept on this tablet and upload after you sign in.';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  // Starts true so the login screen's Sign In stays disabled until the on-open
  // offline mirror download finishes (or fails fast when offline).
  const [isSyncingOfflineUsers, setIsSyncingOfflineUsers] = useState(true);
  // The credentials typed for an OFFLINE sign-in, kept in memory only (never
  // persisted) so the session can be upgraded to a real token once the server
  // answers. Cleared on upgrade and on logout.
  const pendingCredentialsRef = useRef<{ username: string; password: string } | null>(
    null,
  );
  const [canResumeOnline, setCanResumeOnline] = useState(false);
  const [signOutNotice, setSignOutNotice] = useState<string | null>(null);
  const upgradingRef = useRef(false);
  // The signed-in rep, for the usage log's sign-out event. The 401 and
  // upgrade handlers are registered once, so they cannot read `user` directly.
  const userRef = useRef<AuthUser | null>(null);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    let isMounted = true;

    const hydrate = async () => {
      const storedSession = await readStoredSession();

      if (!isMounted) {
        return;
      }

      const storedToken = storedSession?.token ?? null;
      // A token past its expiry (end of Sunday) is dead — drop the session so the
      // rep is asked to sign in rather than meeting a 401 on their first call.
      // An offline placeholder is exempt: it was never a server token, and the
      // rep may still be offline with a full day's cached data to work from.
      const expired =
        storedToken != null &&
        !isOfflineSessionToken(storedToken) &&
        isTokenExpired(storedToken);

      if (expired) {
        await writeStoredSession(null);
        setAccessToken(null);
        setToken(null);
        setUser(null);
      } else {
        // AUTH-FR-014: an offline session survives a restart WITH the saved
        // sign-in, so it still switches to online by itself.
        if (isOfflineSessionToken(storedToken)) {
          const saved = await readResumeCredentials();
          if (!isMounted) return;
          if (saved) {
            pendingCredentialsRef.current = saved;
            setCanResumeOnline(true);
          } else {
            // AUTH-FR-016 (user, 28 Dec 2026): an offline session with no saved
            // sign-in (started on a build before AUTH-FR-014) could never go
            // online by itself — it only asked for the password in Sync
            // Details. Sign out at once instead; every queued call and profile
            // stays on the tablet and uploads after the next sign-in.
            void recordUsageEvent('logout', storedSession?.user ?? null, { ended_reason: 'no_saved_sign_in' });
            await writeStoredSession(null);
            setAccessToken(null);
            setToken(null);
            setUser(null);
            setSignOutNotice(SIGN_IN_AGAIN_NOTICE);
            setIsHydrated(true);
            return;
          }
        }
        setAccessToken(storedToken);
        setToken(storedToken);
        setUser(storedSession?.user ?? null);
      }
      setIsHydrated(true);
    };

    void hydrate();
    // On app open, pull the login mirror + all reps' planned lists so a user who
    // has never signed in on this device can still log in AND see their planned
    // calls offline. Best-effort: no-ops when offline (keeps last cached copy).
    // The login screen keeps Sign In disabled while the mirror download runs.
    //
    // Sign In only WAITS for that download when the phone has no login list at
    // all (its very first run). A phone that already holds one can sign anyone
    // in from it straight away, so the refresh carries on in the background —
    // it used to hold Sign In for up to 30s on every open, offline included.
    void (async () => {
      try {
        if ((await getOfflineUsersCount()) > 0) {
          if (isMounted) setIsSyncingOfflineUsers(false);
          void bootstrapOfflineUsers();
          return;
        }
        await bootstrapOfflineUsers();
      } finally {
        if (isMounted) setIsSyncingOfflineUsers(false);
      }
    })();
    void bootstrapPlannedBulk();

    return () => {
      isMounted = false;
    };
  }, []);

  const login = async (rawId: string, password: string) => {
    // Reps enter just their ID; sign in with the derived company email
    // (matched against user_validation.email_id, online and offline).
    const username = toLoginIdentifier(rawId);
    try {
      // Known to be offline: go straight to the on-device check below instead
      // of waiting for the server request to time out first.
      if (await isDefinitelyOffline()) {
        throw Object.assign(new Error('offline'), { isNetworkError: true });
      }
      // The phone has a connection: try the server first (SIGN_IN_TIMEOUT_MS).
      let signedIn;
      try {
        signedIn = await startOnlineSessionHonouringPending(username, password, SIGN_IN_TIMEOUT_MS);
      } catch (error: any) {
        // AUTH-FR-015 (user, 28 Dec 2026): a weak or unstable connection that
        // never got an answer signs in OFFLINE below, as with no internet; the
        // offline session goes online by itself once the server answers.
        if (error?.isNetworkError && !(await isDefinitelyOffline())) {
          throw Object.assign(error, { weakNetwork: true });
        }
        throw error;
      }
      void recordUsageEvent('login', signedIn, { mode: 'online' });
    } catch (error: any) {
      // Offline sign-in for a phone with no internet, or with a connection
      // that got no answer (AUTH-FR-015). A real 401/403 from our server still
      // surfaces as an invalid-credentials error. The offline session upgrades
      // itself once the server answers (see upgradeOfflineSession).
      if (error?.isNetworkError) {
        // 1) Any active user via the on-device login mirror.
        // AUTH-FR-015: the tablet's first sign-in (nobody ever signed in online
        // here) needs a strong connection — even if part of the login list
        // got through, it is not signed in offline.
        if (error?.weakNetwork && !(await hasAnyOfflineCredential())) {
          throw friendlyError(LOGIN_MESSAGES.WEAK_FIRST_SIGN_IN, { isNetworkError: true });
        }
        const reason = error?.weakNetwork ? 'weak_network' : 'no_network';
        const mirrorRecord = await verifyOfflineUser(username, password);
        if (mirrorRecord) {
          const session = offlineRecordToSession(mirrorRecord);
          await startOfflineSession(session, username, password);
          void recordUsageEvent('login', session.user, { mode: 'offline', reason });
          return;
        }
        // 2) Fallback: this device's last online user (salted-hash cache).
        const offlineSession = await verifyOfflineCredential(username, password);
        if (offlineSession) {
          await startOfflineSession(offlineSession, username, password);
          void recordUsageEvent('login', offlineSession.user, { mode: 'offline', reason });
          return;
        }
        // Weak connection and this ID was never seen on this tablet (not in the
        // saved list, not its last user): nothing to check offline, so it is
        // the first sign-in here and needs the internet (AUTH-FR-015).
        if (error?.weakNetwork && !(await isInOfflineUsers(username)) && !(await hasOfflineCredentialFor(username))) {
          throw friendlyError(LOGIN_MESSAGES.WEAK_FIRST_SIGN_IN, { isNetworkError: true });
        }
        // The phone holds every active login (the mirror), so with it present a
        // failed check means the ID or password is wrong — say so (user,
        // 9 Dec 2026). Only a phone that never downloaded it can't check.
        throw friendlyError(
          (await getOfflineUsersCount()) > 0 ? LOGIN_MESSAGES.WRONG : LOGIN_MESSAGES.NO_NETWORK,
        );
      }
      throw error;
    }
  };

  async function startOnlineSession(username: string, password: string, timeout?: number) {
    const nextSession = await apiLogin(username, password, timeout);
    pendingCredentialsRef.current = null;
    setCanResumeOnline(false);
    setSignOutNotice(null);
    void clearResumeCredentials();
    setAccessToken(nextSession.token);
    setToken(nextSession.token);
    setUser(nextSession.user);
    await writeStoredSession(nextSession);
    // Cache a verifiable credential so this user can log in offline later.
    await saveOfflineCredential(username, password, nextSession.user);
    // Refresh the login mirror + planned bulk after a successful online login
    // (best-effort; doesn't block the login).
    void bootstrapOfflineUsers();
    void bootstrapPlannedBulk();
    return nextSession.user;
  }

  /**
   * startOnlineSession, aware of a password changed offline that the server has
   * not got yet: the rep types their NEW password, the server still knows the
   * OLD one. Sign in with the old one (it is in the queued change) and let the
   * queue deliver the new one right after.
   */
  async function startOnlineSessionHonouringPending(username: string, password: string, timeout?: number) {
    try {
      return await startOnlineSession(username, password, timeout);
    } catch (error: any) {
      if (error?.isNetworkError) throw error;
      const pending = await pendingChangeFor(username);
      if (!pending || pending.newPassword !== password) throw error;
      return startOnlineSession(username, pending.currentPassword, timeout);
    }
  }

  async function startOfflineSession(
    session: PersistedSession,
    username: string,
    password: string,
  ) {
    pendingCredentialsRef.current = { username, password };
    setCanResumeOnline(true);
    setSignOutNotice(null);
    await saveResumeCredentials({ username, password });
    setAccessToken(session.token);
    setToken(session.token);
    setUser(session.user);
    await writeStoredSession(session);
  }

  /**
   * Swap an offline session for a real one by retrying the login with the
   * credentials typed this session. Only a real rejection — the server says the
   * password or account will not do (AUTH-FR-004) — ends it. Anything else (no
   * network, a timeout, a server error, a busy server, a proxy's error page as
   * the connection comes back) keeps the offline session and tries again later:
   * ending it then sent reps back to sign-in for the server's trouble.
   */
  async function upgradeOfflineSession() {
    const credentials = pendingCredentialsRef.current;
    if (!credentials || upgradingRef.current) return;
    if (!isOfflineSessionToken(getAccessToken())) return;

    upgradingRef.current = true;
    try {
      await startOnlineSessionHonouringPending(credentials.username, credentials.password);
      console.log('[Auth] offline session upgraded to an online session');
    } catch (error: any) {
      if (error?.rejected) {
        console.warn('[Auth] server rejected the offline credentials — signing out', error);
        await endSession('credentials_rejected');
      } else {
        console.log('[Auth] could not sign in online yet — staying signed in offline', error?.message);
      }
    } finally {
      upgradingRef.current = false;
    }
  }

  // Why a session ended, for the usage log: the rep tapped Log out, the token
  // expired (401), or the server no longer accepts the offline credentials.
  const endSession = async (reason: 'user' | 'session_expired' | 'credentials_rejected') => {
    void recordUsageEvent('logout', userRef.current, { ended_reason: reason });
    pendingCredentialsRef.current = null;
    setCanResumeOnline(false);
    void clearResumeCredentials();
    setSignOutNotice(
      reason === 'credentials_rejected'
        ? 'Your password has changed. Please sign in again — your calls and profiles are kept on this tablet.'
        : null,
    );
    // Logout only drops the session — it intentionally KEEPS all offline data:
    // the React Query cache (doctors / forcing / SKUs / unplanned pool), the
    // downloaded slide images, planned bulk, sync metadata, login mirror, and
    // the call outbox. This way the rep gets their full dataset back on the next
    // login — even offline, and even after the app was killed. Queries are keyed
    // per rep (mieId/teamId), so a different rep signing in here won't see this
    // rep's cached data (they fetch/sync their own). When online, screens
    // refetch the latest.
    setAccessToken(null);
    setToken(null);
    setUser(null);
    await writeStoredSession(null);
  };

  /** The rep signing out themselves (the Log out / Sign in again buttons). */
  const logout = () => endSession('user');

  // AUTH-FR-013: online sign-in for the rep already on this tablet. Every queued
  // call, profile and the offline data stay as they are; once the session has a
  // server token the next sync uploads them.
  const resumeOnline = async (password: string) => {
    const current = userRef.current;
    if (!current?.username) throw new Error('No one is signed in on this tablet.');
    await startOnlineSessionHonouringPending(current.username, password);
  };

  // The backend rejected our token (expired at the weekly Sunday boundary, or
  // invalid). End the session so the rep is taken to the login screen.
  //
  // The call outbox is deliberately NOT touched: queued calls stay on disk and
  // upload on the next flush once they sign back in. A 401 arrives as a thrown
  // request error, which the flush treats as a retryable failure — rows are kept,
  // never dropped — so an expired token can't cost a rep their day's calls.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      void endSession('session_expired');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // An offline session found the server reachable (a request came back 401
  // TOKEN_MISSING) — retry the real login now instead of logging out.
  // upgradeOfflineSession reads only refs and stable setters, so registering it
  // once is safe.
  useEffect(() => {
    setOfflineSessionHandler(() => {
      void upgradeOfflineSession();
    });
    return () => setOfflineSessionHandler(null);
  }, []);

  // While an offline session can upgrade itself, retry on reconnect and on a
  // timer. The timer matters on a slow network: NetInfo reports "connected"
  // throughout, so there is no offline -> online transition to react to.
  const isOfflineSession = isOfflineSessionToken(token);
  useEffect(() => {
    if (!isOfflineSession || !canResumeOnline) return;

    const attempt = async () => {
      const net = await NetInfo.fetch();
      if (net.isConnected) await upgradeOfflineSession();
    };

    const unsubscribe = NetInfo.addEventListener((state) => {
      if (state.isConnected) void upgradeOfflineSession();
    });
    const timer = setInterval(() => void attempt(), ONLINE_RETRY_MS);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [isOfflineSession, canResumeOnline]);

  /** Every name this rep signs in with, lower-cased — user name and email. */
  const signInNamesOf = (u: AuthUser) => [
    ...new Set([u.username, u.email].filter(Boolean).map((v) => String(v).trim().toLowerCase())),
  ];

  // Change the signed-in user's password.
  //
  // ONLINE: the server checks the current password and applies the new one;
  // the on-device sign-in data is then switched to it.
  //
  // OFFLINE (or the server cannot be reached): this used to fail with a network
  // error and change nothing anywhere — the rep believed it was done and had to
  // do it again online. Now the current password is checked against this
  // phone's copy, offline sign-in switches to the new password at once, and the
  // change is queued (encrypted — lib/auth/pendingPasswordChange) for the
  // server, which gets it as soon as there is a real online session.
  const changePassword = async (currentPassword: string, newPassword: string) => {
    if (!user) throw new Error('You are not signed in.');
    const names = signInNamesOf(user);
    const credentialName = String(user.email ?? user.username).trim().toLowerCase();

    if (!isOfflineSessionToken(token) && !(await isDefinitelyOffline())) {
      try {
        // The backend verifies currentPassword before applying the change.
        await axios.post('/auth/change-password', {
          userId: user.userId,
          username: user.username,
          currentPassword,
          newPassword,
        });
        await saveOfflineCredential(credentialName, newPassword, user);
        await patchOfflineUserPassword(names, newPassword);
        await clearPendingPasswordChange();
        return { queued: false };
      } catch (error: any) {
        // The server answered and said no (wrong current password, too short…):
        // that IS the answer. Only an unreachable server falls through.
        if (error?.response) {
          throw new Error(
            error.response.data?.message || 'Failed to change password. Please try again.',
          );
        }
      }
    }

    // Offline: the current password has to match what this phone knows.
    let currentOk = false;
    for (const name of names) {
      if (
        (await verifyOfflineUser(name, currentPassword)) ||
        (await verifyOfflineCredential(name, currentPassword))
      ) {
        currentOk = true;
        break;
      }
    }
    if (!currentOk) throw new Error('Current password is incorrect.');

    const newPasswordHash = (await patchOfflineUserPassword(names, newPassword)) ?? '';
    await saveOfflineCredential(credentialName, newPassword, user);

    // A second offline change keeps the FIRST current password — that is still
    // the one the server has.
    const earlier = await readPendingPasswordChange();
    await savePendingPasswordChange({
      userId: String(user.userId),
      username: user.username,
      identifiers: names,
      currentPassword:
        earlier && earlier.userId === String(user.userId) ? earlier.currentPassword : currentPassword,
      newPassword,
      newPasswordHash,
      queuedAt: new Date().toISOString(),
    });
    return { queued: true };
  };

  /**
   * Sends a queued offline password change once there is a real online session.
   * Accepted: done, and the rep is told. Refused (changed or reset elsewhere in
   * the meantime): the phone goes back to the password the server has, and the
   * rep is told why. Unreachable: kept for next time.
   */
  const flushingPasswordRef = useRef(false);
  const flushPendingPasswordChange = async () => {
    const current = userRef.current;
    const liveToken = getAccessToken();
    if (!current || flushingPasswordRef.current) return;
    if (!liveToken || isOfflineSessionToken(liveToken)) return;
    const pending = await readPendingPasswordChange();
    if (!pending || pending.userId !== String(current.userId)) return;

    flushingPasswordRef.current = true;
    const credentialName = String(current.email ?? current.username).trim().toLowerCase();
    try {
      await axios.post('/auth/change-password', {
        userId: pending.userId,
        username: pending.username,
        currentPassword: pending.currentPassword,
        newPassword: pending.newPassword,
      });
      await clearPendingPasswordChange();
      await saveOfflineCredential(credentialName, pending.newPassword, current);
      void bootstrapOfflineUsers();
      Alert.alert('Password updated', 'The password you changed offline is now active everywhere.');
    } catch (error: any) {
      if (!error?.response) return; // still unreachable — try again later
      await clearPendingPasswordChange();
      await saveOfflineCredential(credentialName, pending.currentPassword, current);
      await patchOfflineUserPassword(pending.identifiers, pending.currentPassword);
      const reason = error.response.data?.message ? `${error.response.data.message}. ` : '';
      Alert.alert(
        'Password change not applied',
        reason +
          'The password you changed offline could not be saved, so your previous password is still the one to use.',
      );
    } finally {
      flushingPasswordRef.current = false;
    }
  };
  const flushPasswordRef = useRef(flushPendingPasswordChange);
  flushPasswordRef.current = flushPendingPasswordChange;

  // The rep's dashboard permissions (lib/auth/permissions): from the device
  // cache at once, then from the server whenever there is a real session — on
  // sign-in, app open, an offline session upgrading, and on reconnect.
  const permissionsUserId = user ? String(user.userId) : null;
  useEffect(() => {
    if (!permissionsUserId) {
      resetPermissions();
      return;
    }
    const online = Boolean(token) && !isOfflineSessionToken(token);
    void loadPermissions(permissionsUserId, online);
    if (!online) return;
    return NetInfo.addEventListener((state) => {
      if (state.isConnected) void loadPermissions(permissionsUserId, true);
    });
  }, [permissionsUserId, token]);

  // Deliver a queued change as soon as a real session exists, and on reconnect.
  useEffect(() => {
    if (!token || isOfflineSessionToken(token)) return;
    void flushPasswordRef.current();
    return NetInfo.addEventListener((state) => {
      if (state.isConnected) void flushPasswordRef.current();
    });
  }, [token]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      isAuthenticated: Boolean(token),
      isHydrated,
      role: user?.role ?? null,
      canEdit: false,
      login,
      logout,
      changePassword,
      isSyncingOfflineUsers,
      isOfflineSession,
      canResumeOnline,
      signOutNotice,
      resumeOnline,
    }),
    [isHydrated, token, user, isSyncingOfflineUsers, isOfflineSession, canResumeOnline, signOutNotice],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
}
