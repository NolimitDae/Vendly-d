import React from 'react';
import { Animated, Easing, Linking, Pressable, View, Text, StyleSheet } from 'react-native';
import { DarkTheme, NavigationContainer, type Theme } from '@react-navigation/native';
import { useAuth } from '../context/AuthContext';
import { COLORS, DARK, FONTS } from '../constants/colors';
import Svg, { Defs, LinearGradient as SvgGradient, Path, Stop } from 'react-native-svg';
import { StatusBar } from 'expo-status-bar';
import { GradientButton, LOGO_LENGTH, LOGO_PATH } from '../components/brand';
import { useReduceMotion } from '../hooks/useReduceMotion';
import { usePushNotifications } from '../hooks/usePushNotifications';
import { navigationRef } from './navigationRef';
import { OnboardingProvider } from '../context/OnboardingContext';
import OnboardingPopup from '../components/OnboardingPopup';

import AuthScreens from './AuthScreens';
import GuestScreens from './GuestScreens';
import CustomerTabs from './CustomerTabs';
import VendorTabs from './VendorTabs';
import EventPlannerTabs from './EventPlannerTabs';

/**
 * The app's dark colours for the navigators, so what shows behind a page while it slides in or
 * lays out (and where the menu bar was) is the app's background, not the default near-white.
 */
const APP_THEME: Theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: DARK.bg, card: DARK.bg, primary: DARK.accent, border: 'transparent' },
};

export default function RootNavigator() {
  const { user, loading } = useAuth();
  usePushNotifications(user?.type);
  // at launch the full logo plays before the app opens (about 4.7s); a timer makes sure a stalled
  // animation can never keep the app on this screen
  const [logoDone, setLogoDone] = React.useState(false);
  React.useEffect(() => {
    const t = setTimeout(() => setLogoDone(true), 8000);
    return () => clearTimeout(t);
  }, []);

  // Once the logo has played and sign-in is known, the first screen opens under the launch screen,
  // which zooms toward you and fades away to show it (Reduce Motion: a plain fade).
  const ready = !loading && logoDone;
  const app = <AppScreens />;
  const reduceMotion = useReduceMotion();
  const [splashGone, setSplashGone] = React.useState(false);
  const [exit] = React.useState(() => new Animated.Value(0));
  React.useEffect(() => {
    if (!ready) return;
    // a moment for the first screen to draw under the launch screen before it's shown
    const t = setTimeout(() => {
      Animated.timing(exit, {
        toValue: 1,
        duration: reduceMotion ? 300 : 700,
        easing: Easing.bezier(0.4, 0, 0.2, 1),
        useNativeDriver: true,
      }).start(() => setSplashGone(true));
    }, 120);
    return () => clearTimeout(t);
  }, [ready, reduceMotion, exit]);
  const [motion] = React.useState(() => ({
    // the launch screen fades out a little faster than it grows, so the first screen shows early
    splashOpacity: exit.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 0.15, 0] }),
    logoScale: exit.interpolate({ inputRange: [0, 1], outputRange: [1, 4] }),
    // the first screen comes forward from a touch smaller
    appScale: exit.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }),
  }));

  return (
    <View style={{ flex: 1, backgroundColor: DARK.bg }}>
      {ready && (
        <Animated.View style={{ flex: 1, transform: [{ scale: reduceMotion || splashGone ? 1 : motion.appScale }] }}>
          {app}
        </Animated.View>
      )}
      {!splashGone && (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: motion.splashOpacity }]} pointerEvents={ready ? 'none' : 'auto'}>
          <LaunchLogo onDone={() => setLogoDone(true)} zoom={reduceMotion ? undefined : motion.logoScale} />
        </Animated.View>
      )}
    </View>
  );
}

/** The app itself, by who is signed in. */
function AppScreens() {
  const { user, guest } = useAuth();
  return (
    // Keyed on the role: switching roles starts the new role's tabs fresh, instead of carrying the
    // old screen history (e.g. the Switch role screen) into them.
    <NavigationContainer ref={navigationRef} theme={APP_THEME} key={user ? `role-${user.type}` : guest ? 'guest' : 'signed-out'}>
      {!user ? (
        // browsing without an account (App Store 5.1.1), or the sign-in screens
        guest ? <GuestScreens /> : <AuthScreens />
      ) : user.type === 'CUSTOMER' || user.type === 'CLIENT' ? (
        // The website registers customers as CLIENT; both are the same kind of account.
        <WithOnboarding><CustomerTabs /></WithOnboarding>
      ) : user.type === 'VENDOR' ? (
        <WithOnboarding><VendorTabs /></WithOnboarding>
      ) : user.type === 'EVENT_PLANNER' ? (
        <WithOnboarding><EventPlannerTabs /></WithOnboarding>
      ) : user.type === 'ADMIN' ? (
        <AdminNotice />
      ) : (
        <EventPlannerTabs />
      )}
    </NavigationContainer>
  );
}

const WEB = (process.env.EXPO_PUBLIC_WEB_URL ?? 'https://vendlymarketplace.com').replace(/\/+$/, '');

/** Admins use the website's dashboard; here they can open it or sign out (and sign in as someone else). */
function AdminNotice() {
  const { logout } = useAuth();
  return (
    <View style={s.adminMsg}>
      <StatusBar style="light" />
      <Text style={s.adminTitle}>Admin dashboard</Text>
      <Text style={s.adminSub}>The admin dashboard is on the website. Sign out here to use the app as a customer, vendor or planner.</Text>
      <GradientButton title="Open the dashboard" onPress={() => Linking.openURL(`${WEB}/dashboard`).catch(() => {})} style={{ alignSelf: 'stretch' }} />
      <Pressable onPress={() => logout()} style={s.adminOut} accessibilityRole="button">
        <Text style={s.adminOutText}>Sign out</Text>
      </Pressable>
    </View>
  );
}

/**
 * The launch screen, on the light brand pink: the V draws, a beat, then the rest of the M; "Vendly"
 * rises in under it, then "MARKETPLACE", and the full logo holds a moment before the app opens.
 * With Reduce Motion on, the still logo shows for that moment.
 */
function LaunchLogo({ onDone, zoom }: { onDone: () => void; zoom?: Animated.AnimatedInterpolation<number> }) {
  const reduceMotion = useReduceMotion();
  // starts a little past the full length: a dash ending exactly at the path's start can leave a round-cap dot
  const offset = React.useRef(new Animated.Value(LOGO_LENGTH + 30)).current;
  const name = React.useRef(new Animated.Value(0)).current;
  const tagline = React.useRef(new Animated.Value(0)).current;
  const done = React.useRef(onDone);
  done.current = onDone;

  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hold = () => {
      timer = setTimeout(() => done.current(), LOGO_HOLD_MS);
    };
    if (reduceMotion) {
      offset.setValue(0);
      name.setValue(1);
      tagline.setValue(1);
      hold();
      return () => clearTimeout(timer);
    }
    const ease = Easing.bezier(0.65, 0, 0.35, 1);
    const fadeIn = (value: Animated.Value, delay: number, duration: number) =>
      Animated.timing(value, { toValue: 1, delay, duration, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    const anim = Animated.parallel([
      // SVG props can't use the native driver; the JS thread is mostly idle while the app loads
      Animated.sequence([
        Animated.delay(250),
        Animated.timing(offset, { toValue: LOGO_LENGTH - V_LENGTH, duration: 1000, easing: ease, useNativeDriver: false }),
        Animated.delay(400),
        Animated.timing(offset, { toValue: 0, duration: 800, easing: ease, useNativeDriver: false }),
      ]),
      fadeIn(name, 2550, 650),
      fadeIn(tagline, 2900, 600),
    ]);
    anim.start(({ finished }) => finished && hold());
    return () => {
      anim.stop();
      clearTimeout(timer);
    };
  }, [reduceMotion, offset, name, tagline]);

  // made once: new ones on a re-render (the app finishing its sign-in check) would make the words blink
  const [rise] = React.useState(() => ({
    name: name.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }),
    tagline: tagline.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }),
  }));
  return (
    <View style={s.splash}>
      <StatusBar style="dark" />
      <Animated.View style={[s.logo, zoom && { transform: [{ scale: zoom }] }]} accessible accessibilityLabel="Vendly Marketplace">
        <LaunchMark offset={offset} />
        <Animated.Text style={[s.wordmark, { opacity: name, transform: [{ translateY: rise.name }] }]}>Vendly</Animated.Text>
        <Animated.Text style={[s.tagline, { opacity: tagline, transform: [{ translateY: rise.tagline }] }]}>MARKETPLACE</Animated.Text>
      </Animated.View>
    </View>
  );
}

/**
 * The mark, drawn up to `offset`. It redraws itself with each new value: on the phone, handing the
 * animated value straight to the SVG doesn't reliably update it, and the logo showed up undrawn.
 */
function LaunchMark({ offset }: { offset: Animated.Value }) {
  const [dash, setDash] = React.useState(LOGO_LENGTH + 30);
  React.useEffect(() => {
    const id = offset.addListener(({ value }) => setDash(value));
    return () => offset.removeListener(id);
  }, [offset]);
  return (
    <Svg width={(MARK_HEIGHT * 360) / 220} height={MARK_HEIGHT} viewBox="0 0 360 220">
      <Defs>
        <SvgGradient id="launchMark" x1="0" y1="0" x2="360" y2="0" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor="#4A1650" />
          <Stop offset="0.5" stopColor="#7A2A82" />
          <Stop offset="1" stopColor="#A84AB0" />
        </SvgGradient>
      </Defs>
      <Path
        d={LOGO_PATH}
        fill="none"
        stroke="url(#launchMark)"
        strokeWidth={57}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={[LOGO_LENGTH, LOGO_LENGTH * 2]}
        strokeDashoffset={dash}
      />
    </Svg>
  );
}

/** The mark's height on the launch screen. */
const MARK_HEIGHT = 80;
/** Length of the logo path's first two strokes (the V), drawn before the pause. */
const V_LENGTH = 2 * Math.hypot(78, 163);
/** How long the full logo stays up before the app opens. */
const LOGO_HOLD_MS = 1200;

/** The role's "get set up" checklist (shown in notifications) and its welcome / all-set popups. */
function WithOnboarding({ children }: { children: React.ReactNode }) {
  return (
    <OnboardingProvider>
      {children}
      <OnboardingPopup />
    </OnboardingProvider>
  );
}

const s = StyleSheet.create({
  splash: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    // Matches the native splash (app.json) so the hand-off is seamless.
    backgroundColor: COLORS.primaryBg,
  },
  logo: { alignItems: 'center' },
  wordmark: { color: '#3A1040', fontSize: 50, fontFamily: FONTS.extrabold, letterSpacing: -1, marginTop: 14 },
  tagline: { color: '#3A1040', fontSize: 16, fontFamily: FONTS.medium, letterSpacing: 6.7, paddingLeft: 6.7, marginTop: 4 },
  adminMsg: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16, backgroundColor: DARK.bg },
  adminTitle: { fontSize: 24, fontFamily: FONTS.bold, color: '#fff' },
  adminSub: { fontSize: 15, fontFamily: FONTS.regular, color: DARK.muted, textAlign: 'center', lineHeight: 22, marginBottom: 8 },
  adminOut: { height: 48, alignSelf: 'stretch', borderRadius: 24, borderWidth: 1, borderColor: DARK.border, alignItems: 'center', justifyContent: 'center' },
  adminOutText: { color: '#fff', fontSize: 16, fontFamily: FONTS.semibold },
});
