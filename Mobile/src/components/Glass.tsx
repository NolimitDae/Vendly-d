import React from 'react';
import { Animated, StyleSheet, View, useWindowDimensions } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';
import { useReduceMotion } from '../hooks/useReduceMotion';

// The app's glass look, drawn with gradients: real background blur needs a native module the
// App Store build doesn't include, so these only use what every installed version has.

/** The highlight across the top of a glass surface. Put it first inside; `radius` is the surface's inner corner. */
export function GlassSheen({ radius, height, strong }: { radius: number; height?: number; strong?: boolean }) {
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[`rgba(255,255,255,${strong ? 0.24 : 0.12})`, 'rgba(255,255,255,0.02)', 'rgba(255,255,255,0)']}
      locations={[0, 0.5, 1]}
      style={{ position: 'absolute', top: 0, left: 0, right: 0, height: height ?? '100%', borderRadius: radius }}
    />
  );
}

/** The soft plum and orchid glow behind a main screen, for its glass cards to pick up. Put it first inside the screen. */
export const Glow = React.memo(function Glow() {
  const { width } = useWindowDimensions();
  const id = React.useId().replace(/:/g, '');
  const height = 760;
  return (
    <View pointerEvents="none" style={[s.glow, { height }]}>
      <Svg width={width} height={height}>
        <Defs>
          <RadialGradient id={`${id}a`} cx={width * 0.95} cy={40} r={width * 0.95} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#A84AB0" stopOpacity={0.42} />
            <Stop offset="1" stopColor="#A84AB0" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${id}b`} cx={0} cy={400} r={width * 0.9} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#7A2A82" stopOpacity={0.4} />
            <Stop offset="1" stopColor="#7A2A82" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width={width} height={height} fill={`url(#${id}a)`} />
        <Rect width={width} height={height} fill={`url(#${id}b)`} />
      </Svg>
    </View>
  );
});

/** Settles a card into place when it first appears, each one just after the last. Still with Reduce Motion on. */
export function Rise({ index = 0, children }: { index?: number; children: React.ReactNode }) {
  const reduceMotion = useReduceMotion();
  const [at] = React.useState(() => new Animated.Value(0));
  React.useEffect(() => {
    if (reduceMotion) return at.setValue(1);
    // only the first few are on screen; later ones mustn't keep anyone waiting
    const anim = Animated.spring(at, { toValue: 1, delay: Math.min(index, 5) * 55, stiffness: 150, damping: 19, mass: 1, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [at, index, reduceMotion]);
  return (
    <Animated.View style={{ opacity: at, transform: [{ translateY: at.interpolate({ inputRange: [0, 1], outputRange: [18, 0] }) }] }}>
      {children}
    </Animated.View>
  );
}

const s = StyleSheet.create({ glow: { position: 'absolute', top: 0, left: 0, right: 0 } });
