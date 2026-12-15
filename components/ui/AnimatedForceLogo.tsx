import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Polyline } from 'react-native-svg';

/**
 * The OneForce logo with its emblem alive: the three chevrons light up and
 * rise in turn, bottom to top, the same motion as the admin console's sign-in
 * (e-detail-admin-fe ForceEmblem, login.css `of-rise`).
 *
 * Drawn as the wordmark (assets/logo/OneForce_wordmark.svg, the logo without
 * its chevrons) with the three chevrons laid over it exactly where the logo
 * has them, so it is the same picture as OneForce_logo.svg when still.
 *
 * Opacity and position only, on the native driver; the loop is not an
 * "interaction", so it never holds back afterInteractions work. Reduced motion
 * shows the logo still.
 */

// The full logo's canvas, and the emblem's box inside it (OneForce_logo.svg).
const LOGO_W = 994;
const LOGO_H = 523;
const EMBLEM = { x: 345, y: 9, w: 285, h: 274 };

// Bottom chevron first, then the middle, then the top (delays in ms).
const CHEVRONS = [
  { y: 229.25, colour: '#3A74B7', delay: 0 },
  { y: 146.75, colour: '#8DA4D0', delay: 450 },
  { y: 64.25, colour: '#C4D5E9', delay: 900 },
];

const CYCLE_MS = 2700;
/** How far a chevron rises at its peak, in the logo's own units (~2px at 216px wide). */
const RISE = 10;

function Chevron({ y, colour }: { y: number; colour: string }) {
  const x = 487.5;
  return (
    <Polyline
      points={`${x - 120.5},${y + 32.75} ${x},${y - 32.75} ${x + 120.5},${y + 32.75}`}
      fill="none"
      stroke={colour}
      strokeWidth={21.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => alive && setReduce(on));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

export function AnimatedForceLogo({ width = 216 }: { width?: number }) {
  const height = (width * LOGO_H) / LOGO_W;
  const scale = width / LOGO_W;
  const reduce = useReduceMotion();

  // 0 → 1 → 0 over the first 60% of a cycle, then rest: the of-rise keyframes.
  const phases = useRef(CHEVRONS.map(() => new Animated.Value(0))).current;

  useEffect(() => {
    if (reduce) {
      phases.forEach((phase) => phase.setValue(0));
      return;
    }
    const rise = CYCLE_MS * 0.25;
    const fall = CYCLE_MS * 0.35;
    const rest = CYCLE_MS - rise - fall;
    const loops = phases.map((phase, i) =>
      Animated.sequence([
        Animated.delay(CHEVRONS[i].delay),
        Animated.loop(
          Animated.sequence([
            Animated.timing(phase, {
              toValue: 1,
              duration: rise,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver: true,
              isInteraction: false,
            }),
            Animated.timing(phase, {
              toValue: 0,
              duration: fall,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver: true,
              isInteraction: false,
            }),
            Animated.delay(rest),
          ]),
        ),
      ]),
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [reduce, phases]);

  const emblemStyle = {
    left: EMBLEM.x * scale,
    top: EMBLEM.y * scale,
    width: EMBLEM.w * scale,
    height: EMBLEM.h * scale,
  };

  return (
    <View
      style={{ width, height }}
      accessible
      accessibilityRole="image"
      accessibilityLabel="ONEForce"
    >
      <Image
        source={require('@/assets/logo/OneForce_wordmark.svg')}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
      />
      {CHEVRONS.map((chevron, i) => (
        <Animated.View
          key={chevron.y}
          pointerEvents="none"
          style={[
            styles.layer,
            emblemStyle,
            {
              opacity: phases[i].interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }),
              transform: [
                {
                  translateY: phases[i].interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, -RISE * scale],
                  }),
                },
              ],
            },
          ]}
        >
          <Svg
            width="100%"
            height="100%"
            viewBox={`${EMBLEM.x} ${EMBLEM.y} ${EMBLEM.w} ${EMBLEM.h}`}
          >
            <Chevron y={chevron.y} colour={chevron.colour} />
          </Svg>
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    position: 'absolute',
    overflow: 'visible',
  },
});
