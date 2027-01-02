import { chooseLanguage } from '../i18n';
import { useEffect, useMemo } from 'react';
import { recordCrashes } from '../phone-shortcuts';
import { PhoneAlertFlash } from '../phone-alert';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { Platform } from 'react-native';
import { AppLockGate } from '../app-lock';
import { FirstRunTour } from '../first-run';
import { SetupPicker } from '../setup-picker';
import { ConnectionProvider } from '../connection';
import { HandsFreeProvider } from '../hands-free';
import { usePrefs } from '../prefs';
import { setLyricsUserAgent } from '../lyrics';
import { useTheme } from '../theme';
import { lockOrientation } from '../wallpaper';

if (Platform.OS === 'android') {
  setLyricsUserAgent('Open Dock/1.0 (https://github.com/RDK456/open-dock)');
}

recordCrashes();

export default function RootLayout() {
  const { colors, scheme } = useTheme();
  const { language } = usePrefs();
  // Before anything below is drawn; the key draws it all again in the new language.
  useMemo(() => chooseLanguage(language), [language]);
  // The navigation container's own colors follow the look too, so a screen change never flashes the other one.
  const navigationTheme = useMemo(() => {
    const base = scheme === 'light' ? DefaultTheme : DarkTheme;
    return { ...base, colors: { ...base.colors, background: colors.bg, card: colors.panel, border: colors.border, text: colors.text } };
  }, [colors, scheme]);
  // The window behind the app (seen while rotating, with the keyboard, or past the end of a list) follows the look.
  useEffect(() => { void SystemUI.setBackgroundColorAsync(colors.bg); }, [colors.bg]);
  useEffect(() => { void lockOrientation(); }, []);
  return (
    <ThemeProvider key={language} value={navigationTheme}>
      <ConnectionProvider>
        <HandsFreeProvider>
          <StatusBar style="auto" />
          <AppLockGate>
            <PhoneAlertFlash />
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
              <Stack.Screen name="(tabs)" />
            </Stack>
            <FirstRunTour />
            <SetupPicker />
          </AppLockGate>
        </HandsFreeProvider>
      </ConnectionProvider>
    </ThemeProvider>
  );
}
