import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { useAuth } from '@/providers/AuthProvider';
import { useSync } from '@/providers/SyncProvider';
import { AppButton } from '@/components/ui/AppButton';
import { StatusBannerProvider } from '@/components/ui/ScreenTopInset';
import { syncPercent, syncPhaseText } from '@/lib/offline/syncProgress';

function formatDate(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Gates the authenticated app on offline-sync state:
 * - First run / no cached data + syncing  -> full "Preparing today's calls" screen.
 * - No cached data + offline               -> blocking "connect to download" screen.
 * - Otherwise renders the app, with a thin banner when offline / stale / syncing.
 */
export function SyncGate({ children }: { children: ReactNode }) {
  const { isAuthenticated, isOfflineSession, canResumeOnline, logout } = useAuth();
  const insets = useSafeAreaInsets();
  const { status, progress, lastSyncedFor, isOnline, hasNoData, syncNow } =
    useSync();

  // Login flow and unauthenticated screens get no sync chrome.
  if (!isAuthenticated) {
    return <>{children}</>;
  }

  // Nothing cached yet — must download before the app is usable.
  if (hasNoData) {
    if (status === 'syncing') {
      return (
        <View style={styles.fullScreen}>
          <ActivityIndicator size="large" color={Colors.primary} />
          <Text style={styles.title}>Preparing today&apos;s calls…</Text>
          <Text style={styles.subtitle}>{syncPhaseText(progress)}</Text>
          {/* SYNC-FR-015 */}
          <View style={styles.gateTrack}>
            <View style={[styles.gateFill, { width: `${Math.max(3, syncPercent(progress))}%` }]} />
          </View>
          <Text style={styles.percent}>{syncPercent(progress)}%</Text>
        </View>
      );
    }

    // Online but signed in offline: a download needs a server token first.
    if (isOfflineSession && isOnline) {
      return (
        <View style={styles.fullScreen}>
          {canResumeOnline ? <ActivityIndicator size="large" color={Colors.primary} /> : null}
          <Text style={styles.title}>No offline data yet</Text>
          <Text style={styles.subtitle}>
            {canResumeOnline
              ? 'Signed in offline. Connecting to the server to download today’s content…'
              : 'Signed in offline. Sign in again to download today’s content.'}
          </Text>
          {canResumeOnline ? null : (
            <View style={styles.action}>
              <AppButton label="Sign in again" onPress={() => void logout()} />
            </View>
          )}
        </View>
      );
    }

    return (
      <View style={styles.fullScreen}>
        <Text style={styles.title}>No offline data yet</Text>
        <Text style={styles.subtitle}>
          {isOnline
            ? 'Tap below to download today’s content.'
            : 'Connect to the internet to download today’s content.'}
        </Text>
        <View style={styles.action}>
          <AppButton
            label={isOnline ? 'Download now' : 'Retry'}
            onPress={() => void syncNow('sync_gate_button')}
          />
        </View>
      </View>
    );
  }

  // Has data: show the app, plus a status banner when relevant.
  // Signed in offline but the network is up: sync is held until the session
  // gets a server token, so say so rather than offering a sync that can't run.
  const bannerSignIn = isOfflineSession && isOnline;
  // Online, the bar is only up while a sync is actually running; once it
  // finishes it goes. Old data alone no longer keeps a bar on screen — the app
  // re-syncs it by itself (SyncProvider), and Settings shows the last sync.
  const showBanner = bannerSignIn || !isOnline || status === 'syncing';
  const bannerSyncing = status === 'syncing' || (bannerSignIn && canResumeOnline);

  let bannerText: string;
  let onBannerPress = () => void syncNow('status_banner');
  if (bannerSignIn && canResumeOnline) {
    bannerText = 'Signed in offline · connecting to server…';
  } else if (bannerSignIn) {
    // After an app restart the typed password is gone, so the session cannot
    // upgrade itself. Signing out keeps all offline data and queued calls.
    bannerText = 'Signed in offline · tap to sign in again and sync';
    onBannerPress = () => void logout();
  } else if (bannerSyncing) {
    // SYNC-FR-015: the stage and how far along; the app stays usable meanwhile.
    bannerText = `${syncPhaseText(progress)} ${syncPercent(progress)}% · you can keep working`;
  } else {
    bannerText = `Offline · showing data from ${formatDate(lastSyncedFor)}`;
  }

  const bannerStyle = [
    styles.banner,
    // The app draws edge-to-edge, so the banner sits under the status bar.
    // Pad it by the inset: the colour fills in behind the clock and battery
    // and the text starts below them. The screens below are told the banner
    // is there (StatusBannerProvider) so their headers drop their own
    // status-bar padding — otherwise it is counted twice.
    { paddingTop: insets.top + 6 },
    bannerSyncing ? styles.bannerInfo : styles.bannerOffline,
  ];

  return (
    <View style={styles.flex}>
      {showBanner ? (
        <View>
          <View style={bannerStyle}>
            {/* Light icons on the coloured banner; unmounting restores the
                root StatusBar's own style. */}
            <StatusBar style="light" />
            {bannerSyncing ? (
              <ActivityIndicator size="small" color={Colors.textOnDark} />
            ) : null}
            <Text style={styles.bannerText} onPress={onBannerPress}>
              {bannerText}
            </Text>
          </View>
          {status === 'syncing' ? (
            <View style={styles.bannerTrack}>
              <View style={[styles.bannerFill, { width: `${Math.max(2, syncPercent(progress))}%` }]} />
            </View>
          ) : null}
        </View>
      ) : null}
      <StatusBannerProvider value={showBanner}>
        <View style={styles.flex}>{children}</View>
      </StatusBannerProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  fullScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 24,
    backgroundColor: Colors.background,
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: Colors.text,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 14,
    color: Colors.textMuted,
    textAlign: 'center',
  },
  action: {
    marginTop: 12,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  bannerInfo: { backgroundColor: Colors.primary },
  // SYNC-FR-015: a thin bar under the banner, filling as the sync goes.
  bannerTrack: { height: 3, backgroundColor: Colors.primary, opacity: 0.95 },
  bannerFill: { height: 3, backgroundColor: Colors.textOnDark },
  gateTrack: {
    width: 240,
    height: 6,
    borderRadius: 3,
    marginTop: 6,
    backgroundColor: Colors.border,
    overflow: 'hidden',
  },
  gateFill: { height: 6, borderRadius: 3, backgroundColor: Colors.primary },
  percent: { fontSize: 12, color: Colors.textMuted },
  bannerOffline: { backgroundColor: Colors.danger },
  bannerText: {
    color: Colors.textOnDark,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
});
