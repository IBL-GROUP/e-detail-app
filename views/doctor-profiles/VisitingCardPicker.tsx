import { useEffect, useState } from 'react';
import { Alert, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';

import { Colors } from '@/constants/theme';
import { toDataUrl } from '@/lib/offline/patientAttachments';
import { shrinkCardForWeb } from '@/lib/offline/visitingCards';
import { checkCardPhoto, preloadCardCheck } from '@/lib/visitingCardCheck';
import { ImageViewerModal } from '@/views/patients/ImageViewerModal';

/**
 * The doctor's visiting card — one photo, mandatory (BRD).
 *
 * The patient form's AttachmentPicker, cut down to a single image and to the
 * camera, as the Searle app has it: the card is photographed at the clinic.
 * On web, where there is no camera API, the browser's file picker stands in.
 * Compressed the same way, because it travels base64 on a clinic connection.
 *
 * Each new photo is first checked on the device to be a visiting card
 * (DINFO-FR-019); a photo that is not one is refused and the rep retakes it
 * (DINFO-BR-020).
 */

const IMAGE_QUALITY = 0.5;

const REJECTED_TITLE = 'Not A Visiting Card';
const REJECTED_MESSAGE = "This photo doesn't look like a visiting card.";

function RejectedNote() {
  return (
    <View style={styles.rejectNote} accessibilityRole="alert">
      <Ionicons name="alert-circle" size={18} color={Colors.danger} />
      <View style={styles.rejectTextWrap}>
        <Text style={styles.rejectTitle}>{REJECTED_TITLE}</Text>
        <Text style={styles.rejectText}>{REJECTED_MESSAGE}</Text>
      </View>
    </View>
  );
}

export function VisitingCardPicker({
  value,
  onChange,
  invalid = false,
}: {
  /** A local file URI, or the uploaded card's URL. Empty when none. */
  value: string;
  onChange: (next: string) => void;
  invalid?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);

  // Warm the model while the rep is on this step, so the check is quick.
  useEffect(() => {
    preloadCardCheck();
  }, []);

  // DINFO-BR-020: not a visiting card -> refuse it; the earlier card stays and
  // a red note says why, right under the card (no pop-up).
  const passesCardCheck = async (uri: string) => {
    setChecking(true);
    const check = await checkCardPhoto(uri);
    setChecking(false);
    setRejected(!check.accepted);
    return check.accepted;
  };

  const capture = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (Platform.OS === 'web') {
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: IMAGE_QUALITY,
        });
        const uri = !result.canceled ? result.assets[0]?.uri : undefined;
        if (uri && !(await passesCardCheck(uri))) return;
        // The browser hands back a blob: URL, which dies on reload. The form
        // and its draft outlive that, and Save then failed with "Failed to
        // fetch" — so keep the image itself (a data URL) from the start,
        // shrunk so it fits the browser's small storage.
        if (uri) onChange(await shrinkCardForWeb(await toDataUrl(uri)));
        return;
      }

      // Asked at the moment of use, never on mount.
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          'Camera permission needed',
          "Allow camera access in Settings to photograph the doctor's visiting card.",
        );
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: IMAGE_QUALITY,
      });
      const uri = !result.canceled ? result.assets[0]?.uri : undefined;
      if (!uri) return;

      if (!(await passesCardCheck(uri))) return;
      onChange(uri);
    } catch (error) {
      console.warn('[visiting-card] camera failed', error);
      Alert.alert('Could not take the photo', 'Please try again.');
    } finally {
      setChecking(false);
      setBusy(false);
    }
  };

  if (value) {
    return (
      <View style={styles.wrap}>
        <View style={styles.preview}>
          <Pressable
            onPress={() => setViewerOpen(true)}
            style={({ pressed }) => [styles.imageWrap, pressed && styles.pressed]}
          >
            <Image source={{ uri: value }} style={styles.image} resizeMode="cover" />
            <View style={styles.viewBadge}>
              <Ionicons name="expand-outline" size={12} color={Colors.textOnDark} />
            </View>
          </Pressable>
          <View style={styles.previewActions}>
            <Pressable onPress={capture} hitSlop={8} style={styles.action}>
              <Ionicons name="camera-reverse-outline" size={16} color={Colors.primary} />
              <Text style={styles.actionText}>Retake</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setRejected(false);
                onChange('');
              }}
              hitSlop={8}
              style={styles.action}
            >
              <Ionicons name="trash-outline" size={16} color={Colors.danger} />
              <Text style={[styles.actionText, styles.removeText]}>Remove</Text>
            </Pressable>
          </View>
          <ImageViewerModal
            images={[value]}
            startIndex={viewerOpen ? 0 : null}
            onClose={() => setViewerOpen(false)}
          />
        </View>
        {rejected ? <RejectedNote /> : null}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={capture}
        style={({ pressed }) => [
          styles.addArea,
          (invalid || rejected) && styles.addAreaInvalid,
          pressed && styles.pressed,
        ]}
      >
        <Ionicons name="camera-outline" size={22} color={Colors.primary} />
        <Text style={styles.addText}>
          {checking ? 'Checking photo…' : busy ? 'Opening camera…' : 'Capture visiting card'}
        </Text>
      </Pressable>
      {rejected ? <RejectedNote /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 10,
  },
  rejectNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.danger,
    backgroundColor: Colors.dangerBg,
  },
  rejectTextWrap: {
    flex: 1,
    gap: 2,
  },
  rejectTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.danger,
  },
  rejectText: {
    fontSize: 13,
    color: Colors.danger,
  },
  // The patient form's drop area, unchanged.
  addArea: {
    width: '100%',
    minHeight: 88,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: Colors.primary,
    backgroundColor: Colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 14,
  },
  addAreaInvalid: {
    borderColor: Colors.danger,
  },
  addText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
  },
  pressed: {
    opacity: 0.7,
  },
  preview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  // A card is landscape, so the thumbnail is too.
  imageWrap: {
    width: 140,
    height: 88,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.background,
  },
  image: {
    width: '100%',
    height: '100%',
  },
  viewBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    width: 20,
    height: 20,
    borderRadius: 5,
    backgroundColor: 'rgba(2, 6, 23, 0.62)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewActions: {
    gap: 12,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  actionText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
  },
  removeText: {
    color: Colors.danger,
  },
});
