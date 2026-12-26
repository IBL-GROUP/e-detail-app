import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useDiscardDoctorProfile } from '@/api/doctorProfiles';
import { Colors } from '@/constants/theme';
import { APP_VERSION_WITH_BUILD } from '@/lib/appVersion';
import type { BacklogCall, CallSyncState, SyncBacklog } from '@/lib/offline/useSyncBacklog';
import { requeueCall, type UploadProgress } from '@/lib/offline/outbox';
import { formatBytes, useShownSent, useUploadProgress } from '@/lib/offline/useUploadProgress';
import { useOutbox } from '@/providers/OutboxProvider';
import { useSync } from '@/providers/SyncProvider';
import { useAuth } from '@/providers/AuthProvider';
import { CALL_KIND_LABELS, tallyKeyForStoredKind } from '@/views/planned-calls/callTypes';

interface SyncDetailsModalProps {
  visible: boolean;
  onClose: () => void;
  backlog: SyncBacklog;
}

const timeFormat: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
};

function formatLastSync(iso: string | null): string {
  if (!iso) return 'Never synced';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  const time = date.toLocaleTimeString(undefined, timeFormat);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);

  if (date.toDateString() === today.toDateString()) return `Today at ${time}`;
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday at ${time}`;
  return `${date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })} at ${time}`;
}

/** "12 min", "45s" — whole minutes once past one, as the call list reads best. */
function formatCallLength(seconds?: number) {
  const safe = Math.max(0, Math.floor(seconds ?? 0));
  return safe >= 60 ? `${Math.round(safe / 60)} min` : `${safe}s`;
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

const STATE_BADGE: Record<
  CallSyncState,
  { label: string; icon: keyof typeof Ionicons.glyphMap; color: string; bg: string }
> = {
  synced: { label: 'Synced', icon: 'checkmark-circle', color: Colors.success, bg: Colors.successBg },
  pending: { label: 'Pending', icon: 'sync', color: Colors.warning, bg: Colors.warningBg },
  rejected: { label: 'Rejected', icon: 'alert-circle', color: Colors.danger, bg: Colors.dangerBg },
};

function SectionLabel({ children }: { children: string }) {
  return <Text style={styles.sectionLabel}>{children}</Text>;
}

function StateBadge({ state }: { state: CallSyncState }) {
  const badge = STATE_BADGE[state];
  return (
    <View style={[styles.badge, { backgroundColor: badge.bg }]}>
      <Ionicons name={badge.icon} size={13} color={badge.color} />
      <Text style={[styles.badgeText, { color: badge.color }]}>{badge.label}</Text>
    </View>
  );
}

function CallRow({
  entry,
  onRetry,
  retrying,
  sending = false,
}: {
  entry: BacklogCall;
  onRetry: (entry: BacklogCall) => void;
  retrying: boolean;
  /** In the request on its way to the server now (SYNC-FR-020). */
  sending?: boolean;
}) {
  const { call } = entry;
  const kind = tallyKeyForStoredKind(call.institution_call_type);
  const kindLabel = kind ? CALL_KIND_LABELS[kind] : 'Call';

  const outcome =
    call.call_outcome === 'completed'
      ? `${kindLabel} (${formatCallLength(call.total_call_time_seconds)})`
      : call.call_outcome === 'cancelled'
        ? `${kindLabel} • Cancelled`
        : `${kindLabel} • Not ended`;

  // A stuck call can be days old, so the date is shown unless it is today's.
  const time = entry.at.toLocaleTimeString(undefined, timeFormat);
  const when =
    entry.at.toDateString() === new Date().toDateString()
      ? time
      : `${entry.at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;

  const icon: keyof typeof Ionicons.glyphMap =
    call.call_outcome === 'completed'
      ? 'call'
      : call.call_outcome === 'cancelled'
        ? 'close'
        : 'time-outline';
  const iconColor =
    call.call_outcome === 'cancelled'
      ? Colors.danger
      : call.call_outcome === 'completed'
        ? Colors.primary
        : Colors.textMuted;

  const name =
    call.doctor_name?.trim() || (kind === 'group' ? 'Group call' : 'Doctor not chosen');

  return (
    <View style={styles.callRow}>
      <View style={[styles.callIcon, { backgroundColor: `${iconColor}1A` }]}>
        <Ionicons name={icon} size={16} color={iconColor} />
      </View>
      <View style={styles.callText}>
        <Text style={styles.callName} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.callMeta} numberOfLines={1}>
          {when} • {outcome}
        </Text>
      </View>
      {entry.state === 'rejected' ? (
        <Pressable
          onPress={() => onRetry(entry)}
          disabled={retrying}
          style={({ pressed }) => [
            styles.retryButton,
            retrying && styles.retryButtonBusy,
            pressed && styles.pressed,
          ]}
        >
          {retrying ? (
            <ActivityIndicator size="small" color={Colors.primary} />
          ) : (
            <>
              <Ionicons name="refresh" size={13} color={Colors.primary} />
              <Text style={styles.retryText}>Retry</Text>
            </>
          )}
        </Pressable>
      ) : sending ? (
        <View style={[styles.badge, { backgroundColor: Colors.primaryLight }]}>
          <ActivityIndicator size="small" color={Colors.primary} style={styles.sendingSpinner} />
          <Text style={[styles.badgeText, { color: Colors.primary }]}>Sending…</Text>
        </View>
      ) : (
        <StateBadge state={entry.state} />
      )}
    </View>
  );
}

/**
 * The detail behind Settings' "Sync now": when data last came down, and what
 * this device still owes the server.
 *
 * Only unsynced work is listed. A call made with a connection uploads as it
 * ends and never shows up here, so anything in this list is offline work that
 * has not reached the server yet — which is the only thing worth acting on.
 */
export function SyncDetailsModal({ visible, onClose, backlog }: SyncDetailsModalProps) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isWide = width >= 760;
  const { lastSyncedAt, isOnline, status, syncNow, content, isFetchingContent, downloadContent } = useSync();
  const discardProfile = useDiscardDoctorProfile();
  const { flushNow } = useOutbox();
  const upload = useUploadProgress();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  // AUTH-FR-013: online, but signed in OFFLINE with no way to upgrade (the app
  // was restarted, so the password typed offline is gone): nothing can be sent
  // until the rep signs in online. The app's top banner says so, but this
  // window covers it — and Sync Data Now went through the motions sending
  // nothing (user, 26 Dec 2026: 372 calls stuck for 10 days).
  const { isOfflineSession, canResumeOnline, resumeOnline } = useAuth();
  const needsOnlineSignIn = isOnline && isOfflineSession && !canResumeOnline;
  const [password, setPassword] = useState('');
  const [signInError, setSignInError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const isBusy = isSubmitting || status === 'syncing';
  const canSync = isOnline && !isBusy && !needsOnlineSignIn;
  const {
    pendingCalls,
    rejectedCalls,
    pendingPatients,
    pendingProfiles,
    unsyncedCalls,
    unsyncedTotal,
  } = backlog;
  const showSyncButton = unsyncedTotal > 0 || isBusy;

  // Sign in online, then sync at once: the queue goes up with the new token.
  const handleSignInAndSync = async () => {
    if (!password || signingIn) return;
    setSigningIn(true);
    setSignInError(null);
    try {
      await resumeOnline(password);
      setPassword('');
      setIsSubmitting(true);
      try {
        await flushNow();
        await syncNow('sync_details');
      } finally {
        setIsSubmitting(false);
      }
    } catch (error: any) {
      setSignInError(String(error?.message ?? 'Could not sign in. Please try again.'));
    } finally {
      setSigningIn(false);
    }
  };

  // Upload first, then download — the fresh pull then already reflects the
  // calls that just landed.
  const handleSync = async () => {
    if (!canSync) return;
    setIsSubmitting(true);
    try {
      await flushNow();
      await syncNow('sync_details');
    } catch (error) {
      console.warn('[sync] manual sync failed', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Re-queues a call the outbox discarded. The ledger still holds it, so the
  // only thing missing was a queue row — and whatever the server was refusing
  // may well be fixed by now.
  const handleRetry = async (entry: BacklogCall) => {
    setRetryingId(entry.id);
    try {
      await requeueCall(entry.call);
    } catch (error) {
      console.warn('[sync] retry failed', error);
    } finally {
      setRetryingId(null);
    }
  };

  const pendingParts = [
    pendingCalls > 0 ? plural(pendingCalls, 'call') : null,
    rejectedCalls > 0 ? `${plural(rejectedCalls, 'call')} rejected` : null,
    pendingPatients.length > 0 ? plural(pendingPatients.length, 'patient') : null,
    pendingProfiles.length > 0 ? plural(pendingProfiles.length, 'doctor profile') : null,
  ].filter(Boolean);

  return (
    <Modal
      visible={visible}
      transparent
      animationType={isWide ? 'fade' : 'slide'}
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View style={[styles.backdrop, isWide && styles.backdropWide]}>
        {/* Tap-outside-to-close. A sibling UNDER the sheet rather than a
            Pressable wrapping it, so a tap on the card never has to be stopped
            from bubbling out to the dismiss. Only where there is a backdrop to
            tap: on a phone the sheet is the whole screen. */}
        {isWide ? (
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={onClose}
            accessibilityLabel="Close sync details"
          />
        ) : null}
        <View
          style={[
            styles.sheet,
            isWide
              ? styles.sheetWide
              : [
                  styles.sheetPhone,
                  { paddingTop: insets.top, paddingBottom: insets.bottom },
                ],
          ]}
        >
          <View style={styles.header}>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
              accessibilityLabel="Close sync details"
            >
              <Ionicons name="chevron-back" size={22} color={Colors.secondary} />
            </Pressable>
            <View style={styles.headerText}>
              <Text style={styles.title}>Data Synchronization</Text>
              <Text style={styles.version}>App version {APP_VERSION_WITH_BUILD}</Text>
            </View>
            <View style={[styles.connection, !isOnline && styles.connectionOff]}>
              <View style={[styles.connectionDot, !isOnline && styles.connectionDotOff]} />
              <Text style={[styles.connectionText, !isOnline && styles.connectionTextOff]}>
                {isOnline ? 'Online' : 'Offline'}
              </Text>
            </View>
          </View>

          <ScrollView
            style={[styles.scroll, !isWide && styles.scrollFill]}
            contentContainerStyle={styles.content}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.card}>
              <SectionLabel>LAST SYNC</SectionLabel>
              <View style={styles.infoRow}>
                <Ionicons name="calendar-outline" size={18} color={Colors.primary} />
                <Text style={styles.infoText}>{formatLastSync(lastSyncedAt)}</Text>
              </View>
              {status === 'error' ? (
                <Text style={styles.errorText}>
                  The last sync didn&apos;t finish. Check your connection and try again.
                </Text>
              ) : null}
            </View>

            {content.total > 0 ? (
              <View style={styles.card}>
                <SectionLabel>OFFLINE SLIDES</SectionLabel>
                {/* SYNC-FR-011: what is not on the phone, and why. */}
                <View style={styles.infoRow}>
                  <Ionicons
                    name={content.missing > 0 ? 'images-outline' : 'cloud-done-outline'}
                    size={18}
                    color={content.missing > 0 ? Colors.warning : Colors.success}
                  />
                  <Text style={styles.infoText}>
                    {content.missing > 0
                      ? `${content.missing} of ${content.total} slides are not on this phone yet`
                      : `All ${content.total} slides are saved for offline use`}
                  </Text>
                  {content.missing > 0 && isOnline && !content.lowStorage ? (
                    <Pressable
                      onPress={() => void downloadContent()}
                      disabled={isFetchingContent || status === 'syncing'}
                      accessibilityLabel="Download missing slides"
                      style={({ pressed }) => [
                        styles.retryButton,
                        isFetchingContent && styles.retryButtonBusy,
                        pressed && styles.pressed,
                      ]}
                    >
                      {isFetchingContent ? (
                        <ActivityIndicator size="small" color={Colors.primary} />
                      ) : (
                        <>
                          <Ionicons name="download-outline" size={13} color={Colors.primary} />
                          <Text style={styles.retryText}>Download</Text>
                        </>
                      )}
                    </Pressable>
                  ) : null}
                </View>
                {content.missing > 0 && content.lowStorage ? (
                  <Text style={styles.errorText}>
                    Phone storage is almost full. Free up some space and they will download
                    automatically.
                  </Text>
                ) : content.missing > 0 ? (
                  <Text style={styles.hint}>
                    They download automatically when you are online. Until then those slides
                    need the internet.
                  </Text>
                ) : null}
              </View>
            ) : null}

            {needsOnlineSignIn ? (
              <View style={styles.signInBox}>
                <Text style={styles.signInTitle}>Signed in offline — nothing can be sent</Text>
                <Text style={styles.signInText}>
                  Enter your password to sign in online. Your calls and doctor profiles stay on this
                  tablet and upload straight after.
                </Text>
                <TextInput
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Password"
                  placeholderTextColor={Colors.textMuted}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!signingIn}
                  onSubmitEditing={() => void handleSignInAndSync()}
                  style={styles.signInInput}
                />
                {signInError ? <Text style={styles.errorText}>{signInError}</Text> : null}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void handleSignInAndSync()}
                  disabled={!password || signingIn}
                  style={({ pressed }) => [
                    styles.syncButton,
                    (!password || signingIn) && styles.syncButtonDisabled,
                    pressed && styles.pressed,
                  ]}
                >
                  {signingIn ? (
                    <ActivityIndicator size="small" color={Colors.textOnDark} />
                  ) : (
                    <Ionicons name="log-in-outline" size={18} color={Colors.textOnDark} />
                  )}
                  <Text style={styles.syncButtonText}>{signingIn ? 'Signing in…' : 'Sign in and sync'}</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.card}>
              <SectionLabel>PENDING CHANGES</SectionLabel>
              <View style={styles.infoRow}>
                <Ionicons
                  name={unsyncedTotal > 0 ? 'file-tray-full-outline' : 'cloud-done-outline'}
                  size={18}
                  color={unsyncedTotal > 0 ? Colors.warning : Colors.success}
                />
                <Text style={styles.infoText}>
                  {unsyncedTotal > 0
                    ? `${pendingParts.join(' and ')} queued offline`
                    : 'Nothing pending for sync'}
                </Text>
              </View>

              {upload ? <UploadBar progress={upload} /> : null}

              {pendingPatients.length > 0 ? (
                <View style={styles.patientList}>
                  {pendingPatients.map((p) => (
                    <View key={p.clientPatientId} style={styles.patientRow}>
                      <Ionicons name="person-outline" size={14} color={Colors.textMuted} />
                      <Text style={styles.patientName} numberOfLines={1}>
                        {p.patient.patient_name || 'Unnamed patient'}
                      </Text>
                      <StateBadge state="pending" />
                    </View>
                  ))}
                </View>
              ) : null}

              {/* Doctor profiles queued offline, listed the same way. One the
                  server REFUSED (e.g. already profiled) says so, with its reason
                  and a Discard: sending it again cannot help (DINFO-FR-018). */}
              {pendingProfiles.length > 0 ? (
                <View style={styles.patientList}>
                  {pendingProfiles.map((p) => {
                    const refused = p.attempts > 0 && !!p.lastError;
                    const name = p.profile.doctorName || p.profile.pmdcNumber || 'Doctor profile';
                    return (
                      <View key={p.clientLocalId} style={styles.profileBlock}>
                        <View style={styles.patientRow}>
                          <Ionicons name="id-card-outline" size={14} color={Colors.textMuted} />
                          <Text style={styles.patientName} numberOfLines={1}>
                            {name}
                          </Text>
                          {upload?.sending.includes(p.clientLocalId) ? (
                            <View style={[styles.badge, { backgroundColor: Colors.primaryLight }]}>
                              <ActivityIndicator size="small" color={Colors.primary} style={styles.sendingSpinner} />
                              <Text style={[styles.badgeText, { color: Colors.primary }]}>Sending…</Text>
                            </View>
                          ) : (
                            <StateBadge state={refused ? 'rejected' : 'pending'} />
                          )}
                        </View>
                        {refused ? (
                          <View style={styles.refusedRow}>
                            <Text style={styles.refusedText} numberOfLines={3}>
                              Not accepted: {p.lastError}
                            </Text>
                            <Pressable
                              accessibilityRole="button"
                              onPress={() =>
                                Alert.alert(
                                  'Discard this profile?',
                                  `The server did not accept the profile of ${name}: ${p.lastError}\n\nIt is removed from this tablet only.`,
                                  [
                                    { text: 'Keep', style: 'cancel' },
                                    {
                                      text: 'Discard',
                                      style: 'destructive',
                                      onPress: () => discardProfile.mutate(p.clientLocalId),
                                    },
                                  ],
                                )
                              }
                              style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                            >
                              <Ionicons name="trash-outline" size={14} color={Colors.danger} />
                              <Text style={[styles.retryText, { color: Colors.danger }]}>Discard</Text>
                            </Pressable>
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {rejectedCalls > 0 ? (
                <Text style={styles.errorText}>
                  {plural(rejectedCalls, 'call')} the server refused. Tap Retry below to
                  send again.
                </Text>
              ) : null}

              {/* Only when there is something to send — with nothing pending
                  the button had nothing to do. Kept up while a sync runs, so
                  its progress stays visible until it finishes. The Settings
                  screen's own Sync now still pulls fresh data any time. */}
              {showSyncButton ? (
                <Pressable
                  onPress={() => void handleSync()}
                  disabled={!canSync}
                  style={({ pressed }) => [
                    styles.syncButton,
                    !isOnline && !isBusy && styles.syncButtonDisabled,
                    pressed && styles.pressed,
                  ]}
                >
                  {isBusy ? (
                    <ActivityIndicator size="small" color={Colors.textOnDark} />
                  ) : (
                    <Ionicons
                      name="sync-outline"
                      size={18}
                      color={isOnline ? Colors.textOnDark : Colors.disabledText}
                    />
                  )}
                  <Text
                    style={[
                      styles.syncButtonText,
                      !isOnline && !isBusy && styles.syncButtonTextDisabled,
                    ]}
                  >
                    {isBusy ? 'Syncing…' : 'Sync Data Now'}
                  </Text>
                </Pressable>
              ) : null}
              {!isOnline && unsyncedTotal > 0 ? (
                <Text style={styles.hint}>
                  You&apos;re offline. Pending changes upload automatically when you reconnect.
                </Text>
              ) : null}
            </View>

            {unsyncedCalls.length > 0 ? (
              <View style={styles.card}>
                <SectionLabel>{`CALLS WAITING TO SYNC (${unsyncedCalls.length})`}</SectionLabel>
                <View style={styles.callList}>
                  {unsyncedCalls.map((entry) => (
                    <CallRow
                      key={entry.id}
                      entry={entry}
                      onRetry={(target) => void handleRetry(target)}
                      retrying={retryingId === entry.id}
                      sending={Boolean(upload?.sending.includes(entry.id))}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/**
 * SYNC-FR-020 / SYNC-FR-022: the upload as it runs — calls and doctor profiles
 * together, one bar of items sent out of those queued and the data sent so far
 * (card photos included) — then how it ended, for a few seconds.
 */
function UploadBar({ progress }: { progress: UploadProgress }) {
  const { total, sent, failed, bytes, done, error, dataTotal, callsTotal, profilesTotal } = progress;
  // What is going up: "12 calls · 3 doctor profiles", or just one of them.
  const what = [
    callsTotal > 0 ? plural(callsTotal, 'call') : null,
    profilesTotal > 0 ? plural(profilesTotal, 'doctor profile') : null,
  ]
    .filter(Boolean)
    .join(' · ');
  // Counts up one call at a time (useShownSent), so it is seen to be moving.
  const shown = useShownSent(progress);
  const settled = done && shown >= sent;
  const pct = total > 0 ? Math.round((Math.min(total, shown) / total) * 100) : 0;
  const tone = error && settled ? Colors.danger : settled ? Colors.success : Colors.primary;
  const title = settled
    ? error
      ? `Upload stopped: ${sent} of ${total} sent`
      : `Upload finished: ${sent} of ${total} sent`
    : `Sending ${Math.min(total, Math.max(shown, 1))} of ${total}`;
  return (
    <View style={styles.uploadBox}>
      <View style={styles.uploadHead}>
        <Text style={[styles.uploadTitle, { color: tone }]}>{title}</Text>
        <Text style={styles.uploadPct}>{pct}%</Text>
      </View>
      <View style={styles.uploadTrack}>
        <View style={[styles.uploadFill, { width: `${pct}%`, backgroundColor: tone }]} />
      </View>
      {what ? <Text style={styles.uploadNet}>{what}</Text> : null}
      <Text style={styles.uploadMeta}>
        {`${formatBytes(total > 0 ? Math.round((dataTotal * Math.min(total, shown)) / total) : 0)} of ${formatBytes(dataTotal)}${settled && failed ? ` · ${failed} not accepted` : ''}${settled && error ? ` · ${error}` : ''}`}
      </Text>
      <Text style={styles.uploadNet}>
        {`${formatBytes(bytes)} over the network (packed)`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  sendingSpinner: {
    transform: [{ scale: 0.6 }],
    width: 13,
    height: 13,
  },
  uploadBox: {
    gap: 6,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.surface,
  },
  uploadHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  uploadTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
  },
  uploadPct: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textMuted,
  },
  uploadTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: Colors.border,
    overflow: 'hidden',
  },
  uploadFill: {
    height: 8,
    borderRadius: 4,
  },
  uploadMeta: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.secondary,
  },
  uploadNet: {
    fontSize: 11,
    color: Colors.textMuted,
  },
  backdrop: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  backdropWide: {
    backgroundColor: 'rgba(15,23,42,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  // No `flex` here, and none of the longhands below are set twice: on web a
  // `flex: 1` base overridden by `flex: 0` leaves flexBasis at 0% while
  // dropping flexGrow, which collapses the card to zero height.
  sheet: {
    width: '100%',
    backgroundColor: Colors.background,
  },
  // Phone: the sheet IS the screen.
  sheetPhone: {
    flex: 1,
  },
  // Tablet / web: a centred card that hugs its content, up to 90% of the height.
  sheetWide: {
    maxWidth: 560,
    maxHeight: '90%',
    borderRadius: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.background,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    color: Colors.text,
  },
  version: {
    fontSize: 12,
    color: Colors.textMuted,
    marginTop: 2,
  },
  connection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: Colors.successBg,
  },
  connectionOff: {
    backgroundColor: Colors.disabledBg,
  },
  connectionDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: Colors.success,
  },
  connectionDotOff: {
    backgroundColor: Colors.disabledText,
  },
  connectionText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.success,
  },
  connectionTextOff: {
    color: Colors.textMuted,
  },
  // Hugs its content so the centred tablet card is only as tall as it needs to
  // be (capped by the sheet maxHeight)...
  scroll: {
    flexShrink: 1,
  },
  // ...but fills the remaining height on a phone, where the sheet is the whole
  // screen and a long call list has to scroll rather than run off the bottom.
  // Longhands, not `flex: 1`, for the same shorthand-override reason.
  scrollFill: {
    flexGrow: 1,
    flexBasis: 0,
  },
  content: {
    padding: 16,
    gap: 12,
  },
  card: {
    borderRadius: 14,
    backgroundColor: Colors.surface,
    padding: 16,
    gap: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },

  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: Colors.textMuted,
  },

  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  infoText: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: Colors.secondary,
  },
  signInBox: {
    gap: 10,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: Colors.warning,
    backgroundColor: Colors.warningBg,
  },
  signInTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: Colors.warning,
  },
  signInText: {
    fontSize: 13,
    color: Colors.text,
  },
  signInInput: {
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    color: Colors.text,
    backgroundColor: Colors.surface,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.danger,
  },
  hint: {
    fontSize: 13,
    color: Colors.textMuted,
  },
  patientList: {
    gap: 8,
  },
  patientRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  profileBlock: {
    gap: 6,
  },
  refusedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 22,
  },
  refusedText: {
    flex: 1,
    fontSize: 12,
    color: Colors.danger,
  },
  patientName: {
    flex: 1,
    fontSize: 14,
    color: Colors.text,
  },
  syncButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 46,
    borderRadius: 10,
    backgroundColor: Colors.primary,
  },
  syncButtonDisabled: {
    backgroundColor: Colors.disabledBg,
  },
  syncButtonText: {
    fontSize: 15,
    fontWeight: '800',
    color: Colors.textOnDark,
  },
  syncButtonTextDisabled: {
    color: Colors.disabledText,
  },
  callList: {
    gap: 4,
  },
  callRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  callIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  callText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  callName: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
  },
  callMeta: {
    fontSize: 12,
    color: Colors.textMuted,
  },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minWidth: 74,
    minHeight: 28,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: Colors.primary,
    paddingHorizontal: 10,
  },
  retryButtonBusy: {
    opacity: 0.6,
  },
  retryText: {
    fontSize: 11,
    fontWeight: '800',
    color: Colors.primary,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  pressed: {
    opacity: 0.75,
  },
});
