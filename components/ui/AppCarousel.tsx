import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { PanGesture } from 'react-native-gesture-handler';
import Carousel, { type ICarouselInstance } from 'react-native-reanimated-carousel';

/**
 * How long the carousel stays hidden behind its backdrop after a rotation.
 * The library needs a few frames (layout, then its own offset rescale on the
 * UI thread, then a re-render) to stand on the current item at the new size;
 * this is comfortably more than that on a slow phone, and invisible, because
 * the backdrop shows the same item meanwhile.
 */
const ROTATE_SETTLE_MS = 220;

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
  /**
   * A still copy of the current item, drawn BEHIND the carousel and laid out
   * by plain flex — so it is already the right size in the very first frame
   * after a rotation, before JavaScript has even heard about the new size.
   * While the carousel catches up it is hidden and this is what shows, so a
   * rotation never flashes white or shows the wrong item. Only for opaque
   * items that fill their frame: it would show through transparent ones.
   */
  renderBackdrop?: (info: AppCarouselRenderInfo<T>) => React.ReactElement | null;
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
  renderBackdrop,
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
  const containerSizeRef = useRef(containerSize);
  // True for ROTATE_SETTLE_MS after a rotation: the carousel is hidden and the
  // backdrop (the same item, already at the new size) shows instead.
  const [settling, setSettling] = useState(false);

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

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      const previous = containerSizeRef.current;
      if (previous.width === width && previous.height === height) return;
      containerSizeRef.current = { width, height };

      // A resize of a carousel already on screen = the phone was rotated. Both
      // updates land in ONE React commit, so the carousel is never drawn at the
      // new size before it is hidden: the frames where its pages are still at
      // the old offset (the flicker) are covered by the backdrop.
      if (renderBackdrop && previous.width > 0 && previous.height > 0) setSettling(true);
      setContainerSize({ width, height });
    },
    [renderBackdrop]
  );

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
  // offset itself, a few frames later (an effect, then a UI-thread reaction,
  // then a re-render); until then its pages sit at the old offset. It also
  // chose which pages to mount using the OLD width, which left the current
  // slide unmounted and white — fixed in the library itself
  // (patches/react-native-reanimated-carousel).
  //
  // The carousel stays mounted throughout: rebuilding it on every rotation (an
  // earlier fix) re-created every slide image, which flickered. And it is not
  // faded out to white either (the fix after that): it hides behind the
  // backdrop, which already shows the same slide at the new size. A second
  // size arriving first (rotation can report two) restarts the wait.
  const sizeKey = `${frameWidth}x${frameHeight}`;
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), ROTATE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling, sizeKey]);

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
      {renderBackdrop ? (
        // Percentages, not frameWidth/frameHeight: those come from JavaScript
        // and are a step behind on a rotation; this is laid out natively.
        <View
          pointerEvents="none"
          style={[
            styles.backdrop,
            { width: `${widthRatio * 100}%`, height: `${heightRatio * 100}%` },
          ]}
        >
          {renderBackdrop({ item: data[currentIndex], index: currentIndex })}
        </View>
      ) : null}

      {containerSize.width > 0 && containerSize.height > 0 && (
        <View style={[styles.carouselFrame, settling && styles.hidden]}>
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
        </View>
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
  carouselFrame: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    position: 'absolute',
  },
  hidden: {
    opacity: 0,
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
