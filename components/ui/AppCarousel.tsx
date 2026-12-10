import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { PanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import Carousel, { type ICarouselInstance } from 'react-native-reanimated-carousel';

/** How long the slides take to fade back in after a rotation. */
const ROTATE_FADE_MS = 160;

/**
 * Paging is a one-finger swipe. Two fingers are a pinch — never a page turn —
 * so a zoom on a slide can't flick the carousel even in the moment before the
 * slide has told it to stand down. Module-level so the carousel's gesture isn't
 * rebuilt on every render.
 */
const configurePanGesture = (gesture: PanGesture) => {
  gesture.maxPointers(1);
};

interface AppCarouselRenderInfo<T> {
  item: T;
  index: number;
}

interface AppCarouselProps<T> {
  data: T[];
  currentIndex: number;
  onIndexChange: (index: number) => void;
  renderItem: (info: AppCarouselRenderInfo<T>) => React.ReactElement;
  style?: StyleProp<ViewStyle>;
  slideStyle?: StyleProp<ViewStyle>;
  widthRatio?: number;
  heightRatio?: number;
  showArrows?: boolean;
  arrowInset?: number;
  enabled?: boolean;
  testID?: string;
}

export function AppCarousel<T>({
  data,
  currentIndex,
  onIndexChange,
  renderItem,
  style,
  slideStyle,
  widthRatio = 0.8,
  heightRatio = 0.78,
  showArrows = true,
  arrowInset = 12,
  enabled = true,
  testID,
}: AppCarouselProps<T>) {
  const carouselRef = useRef<ICarouselInstance>(null);
  const syncedIndexRef = useRef(currentIndex);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  // Rotation: 1 normally, 0 for the frames between the new screen size and the
  // carousel standing on the current slide at that size (see below).
  const rotateFade = useSharedValue(1);
  const fadeStyle = useAnimatedStyle(() => ({ opacity: rotateFade.value }));

  const hasItems = data.length > 0;
  const hasMultipleItems = data.length > 1;
  const canSwipe = enabled && hasMultipleItems;

  const frameWidth = useMemo(
    () => Math.max(1, Math.floor(containerSize.width * widthRatio)),
    [containerSize.width, widthRatio]
  );
  const frameHeight = useMemo(
    () => Math.max(1, Math.floor(containerSize.height * heightRatio)),
    [containerSize.height, heightRatio]
  );

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;

    setContainerSize((previous) => {
      if (previous.width === width && previous.height === height) {
        return previous;
      }
      // A resize of a carousel already on screen = the phone was rotated. Hide
      // the slides at once, before React draws them at the new size, so the
      // in-between frames (old size, or the old offset at the new size) are
      // never seen.
      if (previous.width > 0 && previous.height > 0) rotateFade.value = 0;

      return { width, height };
    });
  }, [rotateFade]);

  const handleSnapToItem = useCallback(
    (index: number) => {
      syncedIndexRef.current = index;

      if (index !== currentIndex) {
        onIndexChange(index);
      }
    },
    [currentIndex, onIndexChange]
  );

  useEffect(() => {
    if (!hasItems || !carouselRef.current) return;
    if (syncedIndexRef.current === currentIndex) return;

    syncedIndexRef.current = currentIndex;
    carouselRef.current.scrollTo({ index: currentIndex, animated: true });
  }, [currentIndex, hasItems]);

  // Rotating the phone changes the page size. The library rescales its scroll
  // offset itself, but not always onto a page: on slide 4 it could land between
  // pages, outside the mounted window, and the slide showed white until the next
  // swipe. So, before the new size is painted, it is put back on the current
  // slide with no animation, and then faded in over ROTATE_FADE_MS.
  //
  // The carousel stays mounted throughout: rebuilding it on every rotation (the
  // earlier fix) re-created every slide image, which flickered.
  const sizeKey = `${frameWidth}x${frameHeight}`;
  const drawnSizeRef = useRef(sizeKey);
  useLayoutEffect(() => {
    if (drawnSizeRef.current === sizeKey) return;
    drawnSizeRef.current = sizeKey;
    if (!hasItems) {
      rotateFade.value = 1;
      return;
    }
    carouselRef.current?.scrollTo({
      index: syncedIndexRef.current,
      animated: false,
    });
    // One frame for the corrected offset to reach the UI thread, then show.
    const frame = requestAnimationFrame(() => {
      rotateFade.value = withTiming(1, { duration: ROTATE_FADE_MS });
    });
    // A second size arriving first (rotation can report two) cancels this
    // fade-in; that size's own pass fades in instead.
    return () => cancelAnimationFrame(frame);
  }, [sizeKey, hasItems, rotateFade]);

  const requestIndexChange = useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0 || nextIndex >= data.length || nextIndex === currentIndex) {
        return;
      }

      onIndexChange(nextIndex);
    },
    [currentIndex, data.length, onIndexChange]
  );

  if (!hasItems) {
    return <View style={[styles.container, style]} />;
  }

  return (
    <View style={[styles.container, style]} onLayout={handleLayout} testID={testID}>
      {containerSize.width > 0 && containerSize.height > 0 && (
        <Animated.View style={[styles.fadeFrame, fadeStyle]}>
          <Carousel
            ref={carouselRef}
            width={frameWidth}
            height={frameHeight}
            data={data}
            loop={false}
            enabled={canSwipe}
            onConfigurePanGesture={configurePanGesture}
            pagingEnabled
            // Only the slide on screen and one either side are mounted (the
            // neighbours peek in at the edges). Left at the library default,
            // EVERY slide mounted at once, and a call opened by decoding its whole
            // deck in the same second — several hundred MB on a 12-slide deck,
            // enough for Android to close the app on a low-memory phone. With
            // loop off, the library mounts [index - (n-1), index + (n-1)].
            windowSize={2}
            overscrollEnabled={false}
            scrollAnimationDuration={280}
            defaultIndex={currentIndex}
            onSnapToItem={handleSnapToItem}
            renderItem={({ item, index }) => (
              <View style={[styles.slideFrame, slideStyle]}>{renderItem({ item, index })}</View>
            )}
          />
        </Animated.View>
      )}

      {showArrows && hasMultipleItems ? (
        <>
          <Pressable
            onPress={() => requestIndexChange(currentIndex - 1)}
            disabled={currentIndex === 0}
            style={[
              styles.arrow,
              styles.arrowLeft,
              { left: arrowInset },
              currentIndex === 0 && styles.arrowHidden,
            ]}
          >
            <Ionicons name="chevron-back" size={22} color="#FFFFFF" />
          </Pressable>

          <Pressable
            onPress={() => requestIndexChange(currentIndex + 1)}
            disabled={currentIndex === data.length - 1}
            style={[
              styles.arrow,
              styles.arrowRight,
              { right: arrowInset },
              currentIndex === data.length - 1 && styles.arrowHidden,
            ]}
          >
            <Ionicons name="chevron-forward" size={22} color="#FFFFFF" />
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  slideFrame: {
    flex: 1,
  },
  fadeFrame: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrow: {
    position: 'absolute',
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(15,23,42,0.52)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  arrowLeft: {
    left: 12,
  },
  arrowRight: {
    right: 12,
  },
  arrowHidden: {
    opacity: 0,
  },
});
