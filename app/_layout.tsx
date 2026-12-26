import { DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack, useRootNavigationState, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import 'react-native-reanimated';
import { TamaguiProvider } from '@tamagui/core';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { useFonts } from 'expo-font';

import { Colors } from '@/constants/theme';
import { AuthProvider, useAuth } from '@/providers/AuthProvider';
import { AppQueryProvider } from '@/providers/QueryProvider';
import { SyncProvider } from '@/providers/SyncProvider';
import { OutboxProvider } from '@/providers/OutboxProvider';
import { SyncGate } from '@/components/ui/SyncGate';
import { UsageTracker } from '@/components/UsageTracker';
import { AppHealth } from '@/components/AppHealth';
import { registerBackgroundSync } from '@/lib/offline/backgroundSync';
import { installCrashReporting } from '@/lib/crash/crashReporter';
import { initSentry } from '@/lib/crash/sentry';
import { AppFonts, applyAppFont } from '@/lib/typography';
import config from '../tamagui.config';

// Before anything else can fail: catch JavaScript crashes, and find out whether
// the last run ended while on screen (lib/crash/crashReporter.ts).
// Sentry first (TEL-FR-007, off without a DSN), so the app's own crash
// reporter chains to its handler.
initSentry();
installCrashReporting();

// Patch Text/TextInput once, before any screen renders.
applyAppFont();

export const unstable_settings = {
  anchor: '(tabs)',
};

function AuthGate() {
  const { isAuthenticated, isHydrated } = useAuth();
  const router = useRouter();
  const segments = useSegments();
  const navigationState = useRootNavigationState();

  useEffect(() => {
    if (!isHydrated || !navigationState?.key) {
      return;
    }

    const inLoginRoute = segments[0] === 'login';

    if (!isAuthenticated && !inLoginRoute) {
      router.replace('/login');
    }
  }, [isAuthenticated, isHydrated, navigationState?.key, router, segments]);

  if (!isHydrated) {
    return (
      <View style={styles.loadingShell}>
        <ActivityIndicator size="large" color={Colors.primary} />
      </View>
    );
  }

  return (
    <>
      {/* Time open / per screen / online-offline, for the usage report. Outside
          SyncGate, which swaps its children out for its own screens — the
          tracker must stay mounted for the whole run. */}
      <UsageTracker />
      {/* The "still alive" note, the update prompt and the wrong-clock warning
          (TEL-FR-005/006) — also outside SyncGate, for the whole run. */}
      <AppHealth />
      <SyncGate>
        <Stack>
          <Stack.Screen name="login" options={{ headerShown: false }} />
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'Modal' }} />
          {/* A call in progress is locked — no header back, no swipe-back gesture.
              The hardware back button is blocked in the screen itself. */}
          <Stack.Screen
            name="call/[id]"
            options={{ headerShown: false, gestureEnabled: false }}
          />
        </Stack>
      </SyncGate>
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(AppFonts);

  // Register the unattended overnight sync (best-effort; OS-scheduled).
  useEffect(() => {
    void registerBackgroundSync();
  }, []);

  useEffect(() => {
    if (fontError) console.warn('[fonts] Inter not confirmed; rendering with the system font', fontError);
  }, [fontError]);

  // Hold the first paint until Inter is ready, so text doesn't reflow from the
  // system font a frame later. PLAT-NFR-008: a font that fails or times out
  // (web gives up after 6 s) must not hold the app on this spinner for good —
  // render anyway; the @font-face rule is in place, so Inter still applies
  // once its file arrives.
  if (!fontsLoaded && !fontError) {
    return (
      <View style={styles.loadingShell}>
        <ActivityIndicator size="large" color={Colors.primary} />
      </View>
    );
  }

  return (
    // Required for react-native-gesture-handler: without it, the carousel's
    // swipe gestures (call slides and Content Viewing) do nothing on Android.
    <GestureHandlerRootView style={styles.root}>
      {/* Reads the keyboard inset straight from Android. Edge-to-edge (on by
          default since SDK 54) makes adjustResize a no-op, so nothing in React
          Native itself — KeyboardAvoidingView included — sees the keyboard any
          more, and a Modal never resized for it even before that. */}
      <KeyboardProvider>
        <AppQueryProvider>
          <AuthProvider>
            <OutboxProvider>
              <SyncProvider>
                {/* Light only, whatever the phone is set to: the screens are
                    designed on light surfaces, and following dark mode turned
                    the tab bar and navigation backgrounds black under them
                    and drew white status-bar icons on the white headers. */}
                <TamaguiProvider config={config} defaultTheme="light">
                  <ThemeProvider value={DefaultTheme}>
                    <AuthGate />
                    <StatusBar style="dark" />
                  </ThemeProvider>
                </TamaguiProvider>
              </SyncProvider>
            </OutboxProvider>
          </AuthProvider>
        </AppQueryProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loadingShell: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.background,
  },
});
