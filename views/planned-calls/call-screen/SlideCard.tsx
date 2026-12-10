import { Colors } from '@/constants/theme';
import { ZoomableImage } from '@/components/ui/ZoomableImage';
import { Image as ExpoImage } from 'expo-image';
import { useVideoPlayer, VideoView, type VideoContentFit } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveCachedImage } from '@/lib/offline/imageCache';
import {
  ImageSourcePropType,
  Platform,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export interface Slide {
  id: string;
  brand: string;
  // The actual brand + SKU names for this slide (for call recording); the
  // display uses `brand`/`title`/`subtitle` above.
  brandName?: string;
  skuName?: string;
  title: string;
  subtitle: string;
  bullets: string[];
  durationSeconds: number;
  image?: ImageSourcePropType;
  /** The image on the server — the fallback when `image` (the device copy) fails. */
  remoteUri?: string;
  /**
   * What identifies this slide when its time is reported to analytics — the
   * image's path, not the on-device copy behind `image`. Absent on the demo
   * deck, which is never recorded against.
   */
  slideId?: string;
  /** The deck's own play-order value, carried through for the same reason. */
  forcing?: number | null;
}

interface SlideCardProps {
  slide: Slide;
  /**
   * False once the carousel has paged past this slide — the zoom is dropped so
   * coming back to it shows the whole slide again.
   */
  isActive?: boolean;
  /** Raised while the rep has this slide pinched in; the viewer pauses paging. */
  onZoomChange?: (isZoomed: boolean) => void;
}

const webHeroImageStyle = {
  width: '100%',
  height: '100%',
  objectFit: 'contain' as const,
  display: 'block',
};

const webSideImageStyle = {
  width: '45%',
  height: '100%',
  objectFit: 'cover' as const,
  display: 'block',
};

/**
 * Whether a slide asset is video rather than a still.
 *
 * Decided from the EXTENSION, because that is all a slide carries — the deck
 * stores a URL, not a MIME type. The upload route writes a known extension
 * for every accepted type (EXT_BY_MIME in routes.upload.js), so the two lists
 * have to be kept in step.
 *
 * A GIF is deliberately absent: expo-image animates it, so it is a still as
 * far as this file is concerned and needs none of the machinery below.
 */
const VIDEO_EXTENSIONS = /\.(mp4|webm|mov|ogv)(\?|#|$)/i;
const isVideoUri = (uri: string | null) =>
  Boolean(uri) && VIDEO_EXTENSIONS.test(String(uri));

/**
 * A video slide.
 *
 * Its own component because `useVideoPlayer` is a hook and most slides are
 * not video — branching inside SlideCard would make the hook conditional.
 *
 * PLAYS ONLY WHILE THE SLIDE IS THE ONE ON SCREEN. A rep swiping through a
 * deck would otherwise leave a video running underneath the slides after it,
 * audible to the doctor with nothing on screen to explain it. `isActive` is
 * already what the carousel uses to drop the zoom on a slide it has paged
 * past, so the video follows the same signal.
 *
 * Autoplay is deliberate: the rep navigated here to show this, and a slide
 * that sits on a still frame waiting to be pressed reads as broken mid-call.
 * Native controls are on, so pausing and seeking are one tap away.
 */
/**
 * The same thing for the WEB build.
 *
 * expo-video is not used here for the same reason `<img>` is used instead of
 * ExpoImage: the browser already has a perfectly good player, and the web
 * build leans on it.
 *
 * But a bare `<video controls>` is not enough. It sat at 0:00 until someone
 * pressed play, and it kept playing after the rep swiped to the next slide,
 * because nothing connected it to `isActive`. This does both.
 *
 * AUTOPLAY CAN BE REFUSED, and that is fine. Browsers block playback with
 * sound until the page has been interacted with, so the promise from play()
 * is caught rather than left to reject: on a refusal the slide simply shows
 * its controls and waits, which is the behaviour we had before anyway. In a
 * call the rep has already tapped through to get here, so it usually plays.
 */
function SlideVideoWeb({
  uri,
  isActive,
  style,
}: {
  uri: string;
  isActive: boolean;
  style: React.CSSProperties;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (isActive) {
      // Refused autoplay is not an error worth surfacing - the controls are
      // right there.
      void element.play().catch(() => undefined);
    } else {
      element.pause();
    }
  }, [isActive]);

  return <video ref={ref} src={uri} controls playsInline style={style} />;
}

function SlideVideo({
  uri,
  isActive,
  style,
  contentFit = 'contain',
}: {
  uri: string;
  isActive: boolean;
  style: StyleProp<ViewStyle>;
  contentFit?: VideoContentFit;
}) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
  });

  useEffect(() => {
    if (isActive) player.play();
    else player.pause();
  }, [isActive, player]);

  return (
    <VideoView
      player={player}
      style={style}
      contentFit={contentFit}
      nativeControls
      allowsFullscreen
    />
  );
}

function getImageUri(source: ImageSourcePropType | undefined) {
  if (!source || Array.isArray(source) || typeof source === 'number') {
    return null;
  }

  if ('uri' in source && typeof source.uri === 'string') {
    return source.uri;
  }

  return null;
}

/**
 * The slide's image, with a fallback between its two copies.
 *
 * A slide normally shows its on-device copy (downloaded by sync, or preloaded
 * on the doctor screen). If that copy cannot be read — deleted, half-written —
 * it falls back to the server. If it was showing the server copy because the
 * download had not landed yet, and that load fails on a weak connection, it
 * switches to the device copy as soon as one exists. Each copy is tried once.
 */
function useSlideImage(slide: Slide) {
  const primary = getImageUri(slide.image);
  const [uri, setUri] = useState(primary);
  useEffect(() => setUri(primary), [primary]);

  const onError = useCallback(() => {
    setUri((current) => {
      const local = resolveCachedImage(slide.remoteUri);
      if (local && local !== slide.remoteUri && local !== current) return local;
      if (slide.remoteUri && current !== slide.remoteUri) return slide.remoteUri;
      return current;
    });
  }, [slide.remoteUri]);

  const source: ImageSourcePropType | undefined = uri ? { uri } : slide.image;
  return { uri, source, onError };
}

/**
 * A still copy of a slide, drawn behind the carousel (AppCarousel's
 * renderBackdrop). It shows only while the carousel catches up after a
 * rotation, so it must look exactly like the slide does: the same white frame
 * and the same image, fitted the same way. Same source and options as the
 * slide's own image, so it is the same decoded picture from memory, not a
 * second load. A video or text slide gets the plain white frame.
 */
export function SlideStill({ slide }: { slide: Slide }) {
  const { uri, source, onError } = useSlideImage(slide);
  const isHeroImage = Boolean(slide.image) && slide.bullets.length === 0 && !isVideoUri(uri);

  return (
    <View style={[styles.card, styles.heroCard]}>
      {isHeroImage ? (
        <View style={styles.heroImageFrame}>
          {Platform.OS === 'web' && uri ? (
            <img src={uri} alt="" style={webHeroImageStyle} onError={onError} />
          ) : (
            <ExpoImage
              source={source}
              style={styles.heroImage}
              contentFit="contain"
              cachePolicy="memory-disk"
              allowDownscaling={false}
              onError={onError}
            />
          )}
        </View>
      ) : null}
    </View>
  );
}

export function SlideCard({ slide, isActive = true, onZoomChange }: SlideCardProps) {
  const shouldShowHeroImage = Boolean(slide.image) && slide.bullets.length === 0;
  const isWeb = Platform.OS === 'web';
  const { uri: imageUri, source: imageSource, onError: onImageError } = useSlideImage(slide);
  const isVideo = isVideoUri(imageUri);

  if (shouldShowHeroImage) {
    return (
      <View style={[styles.card, styles.heroCard]}>
        <View style={styles.heroImageFrame}>
          {isWeb && imageUri ? (
            // The browser zooms the whole page, so the web build needs nothing
            // of its own here.
            isVideo ? (
              <SlideVideoWeb
                uri={imageUri}
                isActive={isActive}
                style={webHeroImageStyle}
              />
            ) : (
              <img src={imageUri} alt={slide.title} style={webHeroImageStyle} onError={onImageError} />
            )
          ) : isVideo && imageUri ? (
            // No ZoomableImage around it: a video has its own controls and its
            // own fullscreen, and a pinch handler on top would fight them.
            <SlideVideo
              uri={imageUri}
              isActive={isActive}
              style={styles.heroImage}
              contentFit="contain"
            />
          ) : (
            // Tablet: pinch / double-tap into the slide's small print.
            <ZoomableImage
              source={imageSource as ImageSourcePropType}
              onError={onImageError}
              style={styles.heroImage}
              contentFit="contain"
              isActive={isActive}
              onZoomChange={onZoomChange}
            />
          )}
        </View>
        {/* No shadow here: the call screen draws one fixed shade along the
            bottom (SlideViewer), so it doesn't slide or resize with the slide. */}
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <View style={styles.content}>
        <View style={styles.textBlock}>
          <Text style={styles.brand}>{slide.brand}</Text>
          <Text style={styles.title}>{slide.title}</Text>
          <Text style={styles.subtitle}>{slide.subtitle}</Text>
          <View style={styles.bullets}>
            {slide.bullets.map((b, i) => (
              <View key={i} style={styles.bulletRow}>
                <View style={styles.bulletDot} />
                <Text style={styles.bulletText}>{b}</Text>
              </View>
            ))}
          </View>
        </View>

        {slide.image ? (
          isWeb && imageUri ? (
            isVideo ? (
              <SlideVideoWeb
                uri={imageUri}
                isActive={isActive}
                style={webSideImageStyle}
              />
            ) : (
              <img src={imageUri} alt={slide.title} style={webSideImageStyle} onError={onImageError} />
            )
          ) : isVideo && imageUri ? (
            <SlideVideo
              uri={imageUri}
              isActive={isActive}
              style={styles.image}
              contentFit="cover"
            />
          ) : (
            <ExpoImage
              source={imageSource}
              style={styles.image}
              contentFit="cover"
              // Kept in memory and never re-decoded on a resize, like the hero
              // image (ZoomableImage): a rotation resizes the view, and a
              // reload then would flash.
              cachePolicy="memory-disk"
              allowDownscaling={false}
              onError={onImageError}
            />
          )
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
    flex: 1,
    width: '100%',
    height: '100%',
  },
  heroCard: {
    backgroundColor: '#FFFFFF',
  },
  content: {
    flex: 1,
    flexDirection: 'row',
    width: '100%',
    height: '100%',
  },
  textBlock: {
    flex: 1,
    padding: 32,
    justifyContent: 'center',
    gap: 12,
  },
  brand: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  title: {
    fontSize: 28,
    fontWeight: '800',
    color: '#111827',
    lineHeight: 34,
  },
  subtitle: {
    fontSize: 14,
    color: '#6B7280',
    marginTop: -4,
  },
  bullets: {
    gap: 8,
    marginTop: 8,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bulletDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Colors.primary,
  },
  bulletText: {
    fontSize: 14,
    color: '#374151',
    fontWeight: '500',
  },
  image: {
    width: '45%',
    height: '100%',
  },
  heroImageFrame: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroImage: {
    width: '100%',
    height: '100%',
  },
});
