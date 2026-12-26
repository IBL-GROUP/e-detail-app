import { useEffect, useRef, useState } from 'react';
import { AppState, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/constants/theme';
import { useAuth } from '@/providers/AuthProvider';
import {
  INSTALLED_VERSION,
  compareVersions,
  fetchVersionPolicy,
  sendHeartbeat,
  type ServerAnswer,
} from '@/lib/health/heartbeat';

/**
 * TEL-FR-005 / TEL-FR-006 (app side), mounted once for the whole run.
 *
 * - Sends the "still alive" note on open, on sign-in / sign-out, on reconnect,
 *   on coming to the front and every 3 hours (the sender keeps 30 minutes
 *   between notes except on open and sign-in).
 * - Asks the rep to update when this app is older than the server's minimum
 *   version. "Later" closes it; it comes back the next time the app comes to
 *   the front after an hour. The app keeps working, offline included, so no
 *   call is lost while they update.
 * - Warns when the tablet's date/time is more than 10 minutes off the server's:
 *   calls are stamped with the tablet's time.
 */
const EVERY_MS = 3 * 60 * 60 * 1000;
const ASK_AGAIN_MS = 60 * 60 * 1000;
const CLOCK_LIMIT_MIN = 10;

export function AppHealth() {
  const { user, isHydrated } = useAuth();
  const userRef = useRef(user);
  userRef.current = user;
  const [answer, setAnswer] = useState<ServerAnswer | null>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const take = (next: ServerAnswer | null) => {
    if (next) setAnswer(next);
  };
  const beat = (force = false) => {
    const u = userRef.current;
    void sendHeartbeat(
      u ? { userId: u.userId, username: u.username, name: u.name, mieId: u.mieId } : null,
      { force },
    ).then(take);
  };

  // Open, and every sign-in / sign-out.
  useEffect(() => {
    if (!isHydrated) return;
    void fetchVersionPolicy().then(take);
    beat(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated, user?.userId]);

  useEffect(() => {
    let wasConnected: boolean | null = null;
    const unsubscribeNet = NetInfo.addEventListener((state) => {
      const connected = Boolean(state.isConnected);
      if (connected && wasConnected === false) beat();
      wasConnected = connected;
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      beat();
      setDismissedAt((at) => (at != null && Date.now() - at > ASK_AGAIN_MS ? null : at));
    });
    const timer = setInterval(() => beat(), EVERY_MS);
    return () => {
      unsubscribeNet();
      sub.remove();
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const outdated =
    Boolean(answer?.minVersion) && Boolean(INSTALLED_VERSION) &&
    compareVersions(INSTALLED_VERSION, answer?.minVersion) < 0;
  const offset = answer?.clockOffsetMin ?? null;
  const clockWrong = offset != null && Math.abs(offset) > CLOCK_LIMIT_MIN;
  const visible = (outdated || clockWrong) && dismissedAt == null;
  if (!visible) return null;

  const hours = offset != null ? Math.abs(offset) / 60 : 0;
  const howFar =
    offset == null ? '' : hours >= 24
      ? `${Math.round(hours / 24)} day${Math.round(hours / 24) === 1 ? '' : 's'}`
      : hours >= 1
        ? `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'}`
        : `${Math.abs(offset)} minutes`;

  const openDateSettings = () => {
    if (Platform.OS === 'android') {
      void Linking.sendIntent('android.settings.DATE_SETTINGS').catch(() => Linking.openSettings());
    } else {
      void Linking.openSettings();
    }
  };

  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => setDismissedAt(Date.now())}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          {outdated ? (
            <View style={styles.section}>
              <View style={styles.titleRow}>
                <Ionicons name="cloud-download-outline" size={22} color={Colors.danger} />
                <Text style={styles.title}>Please update the app</Text>
              </View>
              <Text style={styles.text}>
                This tablet has version {INSTALLED_VERSION}; version {answer?.minVersion} or newer is
                needed. Your calls and doctor profiles stay on the tablet — update, then sign in.
              </Text>
              {answer?.downloadUrl ? (
                <Pressable
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
                  onPress={() => void Linking.openURL(String(answer.downloadUrl))}
                >
                  <Text style={styles.primaryText}>Update now</Text>
                </Pressable>
              ) : (
                <Text style={styles.muted}>Ask your manager or IT for the new version.</Text>
              )}
            </View>
          ) : null}

          {clockWrong ? (
            <View style={styles.section}>
              <View style={styles.titleRow}>
                <Ionicons name="time-outline" size={22} color={Colors.warning} />
                <Text style={styles.title}>Tablet date or time is wrong</Text>
              </View>
              <Text style={styles.text}>
                The tablet&apos;s clock is {howFar} {offset! > 0 ? 'ahead' : 'behind'}. Calls get the
                wrong date. In Date &amp; time, turn on &quot;Automatic date and time&quot;.
              </Text>
              <Pressable
                accessibilityRole="button"
                style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
                onPress={openDateSettings}
              >
                <Text style={styles.secondaryText}>Open date &amp; time settings</Text>
              </Pressable>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            style={({ pressed }) => [styles.later, pressed && styles.pressed]}
            onPress={() => setDismissedAt(Date.now())}
          >
            <Text style={styles.laterText}>Later</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    borderRadius: 18,
    padding: 20,
    gap: 18,
    backgroundColor: Colors.surface,
  },
  section: { gap: 10 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 17, fontWeight: '800', color: Colors.text },
  text: { fontSize: 14, lineHeight: 20, color: Colors.text },
  muted: { fontSize: 13, color: Colors.textMuted },
  primary: {
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primary,
  },
  primaryText: { fontSize: 15, fontWeight: '800', color: Colors.textOnDark },
  secondary: {
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: Colors.warning,
    backgroundColor: Colors.warningBg,
  },
  secondaryText: { fontSize: 15, fontWeight: '700', color: Colors.warning },
  later: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  laterText: { fontSize: 15, fontWeight: '700', color: Colors.textMuted },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
});
