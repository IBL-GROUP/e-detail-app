import NetInfo from '@react-native-community/netinfo';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { API_BASE_URL } from '@/config/api-base-url';
import { OFFLINE_SYNC_KEY } from '@/config/app-sync';
import { APP_VERSION_WITH_BUILD } from '@/lib/appVersion';
import { getAccessToken, isOfflineSessionToken } from '@/lib/auth/tokenStore';
import { getPendingCount } from '@/lib/offline/outbox';
import { getPendingDoctorProfileCount } from '@/lib/offline/doctorProfileOutbox';
import { getSyncMeta } from '@/lib/offline/syncMeta';
import { readJson, writeJson } from '@/lib/offline/fileStore';
import { getUsageDeviceId, deviceModel } from '@/lib/usage/usageLog';
import { getUploadHealth } from './uploadHealth';

/**
 * TEL-FR-005 / TEL-FR-006 (app side).
 *
 * The "still alive" note: who is on this tablet, how many calls and doctor
 * profiles are waiting, when an upload last worked and why the last one
 * failed. Sent WITHOUT a sign-in (the shared app key), so a tablet stuck
 * signed in offline still reports — the case that hid 372 calls for 10 days.
 * Sent on app open, on reconnect, on coming to the front and every few hours,
 * at most once per MIN_GAP_MS. The answer carries the server time (for the
 * wrong-clock warning) and the version policy (for the update prompt).
 */
export interface HeartbeatUser {
  userId?: string | number;
  username?: string;
  name?: string;
  mieId?: string;
}

export interface ServerAnswer {
  serverTime: string | null;
  minVersion: string | null;
  latestVersion: string | null;
  downloadUrl: string | null;
  /** Minutes the tablet's clock is ahead (+) or behind (−) the server. */
  clockOffsetMin: number | null;
}

const LAST_SENT_KEY = 'heartbeat-last-sent';
const MIN_GAP_MS = 30 * 60 * 1000;
let sending = false;

function answerFrom(body: any, sentAt: number, receivedAt: number): ServerAnswer {
  const serverTime = typeof body?.server_time === 'string' ? body.server_time : null;
  let clockOffsetMin: number | null = null;
  if (serverTime) {
    const server = Date.parse(serverTime);
    if (Number.isFinite(server)) {
      // The tablet's time at the moment the server answered, give or take half the trip.
      const local = (sentAt + receivedAt) / 2;
      clockOffsetMin = Math.round((local - server) / 60000);
    }
  }
  return {
    serverTime,
    minVersion: body?.min_version ?? null,
    latestVersion: body?.latest_version ?? null,
    downloadUrl: body?.download_url ?? null,
    clockOffsetMin,
  };
}

/** Sends the note unless one went in the last 30 minutes (`force` skips that). */
export async function sendHeartbeat(
  user: HeartbeatUser | null,
  { force = false }: { force?: boolean } = {},
): Promise<ServerAnswer | null> {
  if (sending || !OFFLINE_SYNC_KEY) return null;
  try {
    const net = await NetInfo.fetch();
    if (!net.isConnected) return null;
    if (!force) {
      const last = Number((await readJson<{ at: number }>(LAST_SENT_KEY))?.at);
      if (Number.isFinite(last) && Date.now() - last < MIN_GAP_MS) return null;
    }
    sending = true;
    const token = getAccessToken();
    const [pendingCalls, pendingProfiles, health, meta, deviceId] = await Promise.all([
      getPendingCount().catch(() => null),
      getPendingDoctorProfileCount().catch(() => null),
      getUploadHealth(),
      getSyncMeta().catch(() => null),
      getUsageDeviceId(),
    ]);
    const body = {
      device_id: deviceId,
      app_version: APP_VERSION_WITH_BUILD,
      platform: Platform.OS,
      device_model: deviceModel(),
      user_id: user?.userId != null ? String(user.userId) : null,
      username: user?.username ?? null,
      name: user?.name ?? null,
      mie_id: user?.mieId ?? null,
      session: !token ? 'signed_out' : isOfflineSessionToken(token) ? 'offline' : 'online',
      online: true,
      pending_calls: pendingCalls,
      pending_profiles: pendingProfiles,
      last_upload_ok_at: health.lastOkAt,
      last_upload_error: health.lastError,
      last_upload_error_at: health.lastErrorAt,
      last_sync_at: meta?.lastSyncedAt ?? null,
      device_time: new Date().toISOString(),
    };
    const sentAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(`${API_BASE_URL}/app/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-app-key': OFFLINE_SYNC_KEY },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      await writeJson(LAST_SENT_KEY, { at: Date.now() }).catch(() => {});
      return answerFrom(await res.json().catch(() => null), sentAt, Date.now());
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    console.log('[heartbeat] not sent', (error as any)?.message);
    return null;
  } finally {
    sending = false;
  }
}

/** The version policy alone (public, no key) — asked on every app open. */
export async function fetchVersionPolicy(): Promise<ServerAnswer | null> {
  try {
    const sentAt = Date.now();
    const res = await fetch(`${API_BASE_URL}/app/version-policy`);
    if (!res.ok) return null;
    return answerFrom(await res.json(), sentAt, Date.now());
  } catch {
    return null;
  }
}

/** The installed version, e.g. "1.0.44". */
export const INSTALLED_VERSION = String(Constants.expoConfig?.version ?? '');

/** Negative when a < b; compares the dotted version only. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const pa = String(a ?? '').match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
  const pb = String(b ?? '').match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
