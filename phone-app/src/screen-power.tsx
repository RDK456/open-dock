import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, StyleSheet, Text, TextInput, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Pressable } from './motion';
import Storage from 'expo-sqlite/kv-store';
import * as Brightness from 'expo-brightness';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { setAppLock, useAppLockEnabled } from './app-lock';
import { ARRIVALS, PRESSES, setPrefs, TURNS, usePrefs } from './prefs';
import { darkColors, DESIGNS, isNewLook, keyLook, lightColors, LOOK_THEMES, type NewLook, tileAt } from './theme-colors';
import { typedHex } from './look-pending';
import { ACCENTS, CORNERS, LOOKS, setAccent, setCorners, setLook, setThemeMode, useAccent, useCorners, useLook, useStyles, useThemeMode, useTheme, type Colors, type Look, type ThemeMode } from './theme';
import { clearWallpaperImage, GRADIENTS, ICON_STYLES, ORIENTATIONS, pickWallpaperImage, setWallpaperSettings, SWATCHES, useWallpaperSettings, WALLPAPERS } from './wallpaper';
import { sendWallpaperMatch, useDesktopWallpapers } from './desktop-wallpaper-feed';
import { usePcConnection } from './connection';
import { shareLook } from './phone-look-sync';
import { REST_STYLES, restStyle, type RestStyle } from './gesture-rules';
import { pickIdlePhotos, useIdlePhotos } from './idle-photos';
import { RestScreen, useBurnInShift } from './rest-screen';
import { LANGUAGES } from './translate';

const LOOK_HINTS: Record<Exclude<Look, NewLook>, string> = {
  classic: 'Plain keys in light or dark, with a wallpaper of your choice.',
  studio: 'A precise dark tool: hairline keys, one violet accent and quick, quiet motion.',
  atelier: 'Editorial and warm: paper and ink, serif labels and slow fades.',
  signal: 'Black and white like a device: a dot grid, monospace capitals and stepped motion.',
  glass: 'Frosted glass over a moving aurora that lights up where you touch.',
  funk: 'Neon keys with thick outlines and a hard shadow, on deep purple.',
  dock: 'Bare icons with no key boxes, on a deep gradient, like a phone dock.',
};

// The screen is a deck's biggest power draw. These settings decide whether the deck keeps it on and
// whether it dims when nobody is touching it. (Expo Go keeps the screen on while developing anyway.)
export type ScreenSettings = { keepAwake: boolean; dimAfterMin: 0 | 1 | 2 | 5; ambientAfterMin: 0 | 1 | 2 | 5; rest: RestStyle };
const KEY = 'opendock.screen';
const DEFAULTS: ScreenSettings = { keepAwake: false, dimAfterMin: 0, ambientAfterMin: 0, rest: 'auto' };
const DIM_LEVEL = 0.05;

let settings = DEFAULTS;
const listeners = new Set<() => void>();
void Storage.getItem(KEY).then((saved) => {
  try {
    const value = saved ? JSON.parse(saved) as Partial<ScreenSettings> : {};
    settings = {
      keepAwake: value.keepAwake === true,
      dimAfterMin: ([0, 1, 2, 5] as const).find((minutes) => minutes === value.dimAfterMin) ?? 0,
      ambientAfterMin: ([0, 1, 2, 5] as const).find((minutes) => minutes === value.ambientAfterMin) ?? 0,
      rest: restStyle(value.rest),
    };
    listeners.forEach((listener) => listener());
  } catch { /* defaults */ }
});
export function setScreenSettings(patch: Partial<ScreenSettings>) {
  settings = { ...settings, ...patch };
  listeners.forEach((listener) => listener());
  void Storage.setItem(KEY, JSON.stringify(settings));
}
export function useScreenSettings(): ScreenSettings {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => settings);
}

/** How long the PC has to be gone, with nobody touching the phone, before the resting screen stands in for the deck. */
const PC_GONE_MS = 20_000;

/**
 * Applies the screen settings while the deck is open. Spread `touchProps` on the deck's root view
 * and render `overlay` last inside it: once dimmed, the first tap only brightens the screen again.
 * The ambient screen (clock and now playing) comes in after its own idle time, under the dimming.
 * Smart dock: `smartPage` is a page the PC chose for the moment, which the resting screen must not cover, and
 * `pcGone` shows the resting screen while the PC is off.
 */
export function useDeckScreenPower({ smartPage, pcGone }: { smartPage: boolean; pcGone: boolean }) {
  const { keepAwake, dimAfterMin, ambientAfterMin, rest } = useScreenSettings();
  // A deck kept on shows the same keys for hours.
  const shift = useBurnInShift(keepAwake);
  const [dimmed, setDimmed] = useState(false);
  const [ambient, setAmbient] = useState(false);
  const ambientTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [gone, setGone] = useState(false);
  const goneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saved = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!keepAwake) return;
    void activateKeepAwakeAsync('open-dock-deck');
    return () => { void deactivateKeepAwake('open-dock-deck'); };
  }, [keepAwake]);

  const restore = () => {
    if (saved.current !== null) void Brightness.setBrightnessAsync(saved.current).catch(() => {});
    saved.current = null;
    setDimmed(false);
  };
  const dim = async () => {
    try {
      saved.current = await Brightness.getBrightnessAsync();
      await Brightness.setBrightnessAsync(Math.min(saved.current, DIM_LEVEL));
      setDimmed(true);
    } catch { saved.current = null; }
  };
  // Every touch restarts the idle countdown.
  const poke = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = dimAfterMin ? setTimeout(() => void dim(), dimAfterMin * 60_000) : null;
    if (ambientTimer.current) clearTimeout(ambientTimer.current);
    ambientTimer.current = ambientAfterMin ? setTimeout(() => setAmbient(true), ambientAfterMin * 60_000) : null;
    if (goneTimer.current) clearTimeout(goneTimer.current);
    goneTimer.current = pcGone ? setTimeout(() => setGone(true), PC_GONE_MS) : null;
  };
  useEffect(() => {
    poke();
    // Leaving the deck or the app gives the screen its brightness back; iOS would otherwise keep it.
    const subscription = AppState.addEventListener('change', (state) => { if (state !== 'active') restore(); else poke(); });
    return () => {
      subscription.remove();
      if (timer.current) clearTimeout(timer.current);
      if (ambientTimer.current) clearTimeout(ambientTimer.current);
      if (goneTimer.current) clearTimeout(goneTimer.current);
      setGone(false);
      restore();
    };
    // poke/restore read refs and the current setting; re-run only when the setting changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dimAfterMin, ambientAfterMin, pcGone]);

  const resting = (ambient && !(smartPage && !pcGone)) || (pcGone && gone);
  const overlay = <>
    {resting ? <RestScreen rest={rest} onRest={(next) => setScreenSettings({ rest: next })} onWake={() => { setAmbient(false); setGone(false); poke(); }} /> : null}
    {dimmed ? <Pressable style={StyleSheet.absoluteFill} onPress={() => { restore(); poke(); }} accessibilityRole="button" accessibilityLabel="Screen dimmed. Tap to brighten" /> : null}
  </>;
  return { touchProps: { onTouchStart: poke }, overlay, shift, resting, rest: () => setAmbient(true) };
}

function Choice<T extends string | number | boolean>({ options, value, onChange }: { options: [T, string][]; value: T; onChange: (value: T) => void }) {
  const styles = useStyles(makeStyles);
  return <View style={styles.segments}>
    {options.map(([option, label]) => <Pressable key={String(option)} style={[styles.segment, option === value && styles.segmentActive]} onPress={() => onChange(option)} accessibilityRole="button" accessibilityState={{ selected: option === value }}>
      <Text style={[styles.segmentText, option === value && styles.segmentTextActive]}>{label}</Text>
    </Pressable>)}
  </View>;
}

/** One of many, as chips that wrap. */
export function Chips<T extends string>({ label, options, value, onChange }: { label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void }) {
  const styles = useStyles(makeStyles);
  return <View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel={label}>
    {options.map(([option, name]) => <Pressable key={option} style={[styles.chip, option === value && styles.chipOn]} onPress={() => onChange(option)} hitSlop={4} accessibilityRole="radio" accessibilityState={{ selected: option === value }}>
      <Text style={[styles.segmentText, option === value && styles.segmentTextActive]}>{name}</Text>
    </Pressable>)}
  </View>;
}

// Colours for the two ends of a gradient: a tap picks one, or type any #rrggbb.
/** Every design as a small picture of itself: its background and three of its keys. */
function LookGallery({ value, onChange }: { value: Look; onChange: (look: Look) => void }) {
  const styles = useStyles(makeStyles);
  const { scheme, colors } = useTheme();
  return <View style={styles.swatches} accessibilityRole="radiogroup">
    {LOOKS.map(([id, name]) => {
      const own = id === 'classic' ? (scheme === 'light' ? lightColors : darkColors) : LOOK_THEMES[id][scheme];
      const key = keyLook(id, own, scheme);
      return <Pressable key={id} onPress={() => onChange(id)} accessibilityRole="radio" accessibilityLabel={name} accessibilityState={{ selected: value === id }} style={styles.lookCard}>
        <View style={[styles.lookShot, { backgroundColor: own.bg }, value === id && { borderColor: colors.accent }]}>
          {[0, 1, 2].map((order) => <View key={order} style={{ width: 20, height: 20, borderRadius: Math.min(10, key.radius / 2.4), borderWidth: Math.min(2, key.borderWidth), borderColor: key.border, backgroundColor: key.iconOnly ? own.accent : tileAt(key.tiles, order)?.[0] ?? key.bg, boxShadow: key.shadow }} />)}
        </View>
        <Text style={[styles.lookName, value === id && { color: colors.text }]} numberOfLines={1}>{name}</Text>
      </Pressable>;
    })}
  </View>;
}

function ColorPick({ label, value, onPick }: { label: string; value: string; onPick: (color: string) => void }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  // Typing applies as soon as the code is whole: tapping the sheet's Done never fires the keyboard's own.
  const [bad, setBad] = useState(false);
  const type = (text: string) => { const next = typedHex(text); if (next) { setBad(false); onPick(next); } };
  return <>
    <Text style={styles.label}>{label}</Text>
    <View style={styles.swatches}>
      {SWATCHES.map((color) => <Pressable key={color} onPress={() => onPick(color)} accessibilityRole="button" accessibilityLabel={`${label} ${color}`} accessibilityState={{ selected: value === color }} style={[styles.dot, { backgroundColor: color }, value === color && styles.swatchOn]} />)}
      <TextInput key={value} defaultValue={value} placeholder="#rrggbb" placeholderTextColor={colors.faint} autoCapitalize="none" autoCorrect={false} maxLength={7} returnKeyType="done" accessibilityLabel={`${label} as a hex code`} style={[styles.hex, bad && { borderColor: colors.red }]}
        onChangeText={type} onEndEditing={(event) => setBad(!!event.nativeEvent.text.trim() && !typedHex(event.nativeEvent.text))} />
    </View>
    {bad ? <Text accessibilityLiveRegion="polite" style={[styles.label, { color: colors.red }]}>Use six digits 0–9 or a–f, like 1e90ff</Text> : null}
  </>;
}

/** The Appearance section of the settings tab: light, dark, or this phone's own setting. */
export function AppearanceSection() {
  const styles = useStyles(makeStyles);
  const mode = useThemeMode();
  const look = useLook();
  const accent = useAccent();
  const corners = useCorners();
  const { wallpaper, motion, image, imageOpacity, gradient, keyOpacity, orientation, gradientFrom, gradientTo, keyBorders, widgetBorders, iconStyle } = useWallpaperSettings();
  const { match } = useDesktopWallpapers();
  // A colour or light/dark picked here would be hidden by "Match PC wallpaper", so picking one turns that off.
  const unmatch = () => { if (match) sendWallpaperMatch(false); };
  const paint = (from: string, to: string) => { setWallpaperSettings({ gradientFrom: from, gradientTo: to }); shareLook({ gradientFrom: from, gradientTo: to }); };
  const options: [ThemeMode, string][] = [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']];
  return <View style={styles.card}>
    <Text style={styles.title}>Appearance</Text>
    <Text style={styles.label}>Look</Text>
    <LookGallery value={look} onChange={(value) => { setLook(value); shareLook({ look: value }); }} />
    <Text style={styles.hint}>{isNewLook(look) ? DESIGNS[look].hint : LOOK_HINTS[look]}</Text>
    <Text style={styles.label}>Accent colour</Text>
    <Choice options={ACCENTS} value={accent} onChange={(value) => { unmatch(); setAccent(value); shareLook({ accent: value }); }} />
    <Text style={styles.label}>Corners</Text>
    <Choice options={CORNERS} value={corners} onChange={(value) => { setCorners(value); shareLook({ corners: value }); }} />
    <Text style={styles.label}>Orientation</Text>
    <Choice options={ORIENTATIONS} value={orientation} onChange={(value) => { setWallpaperSettings({ orientation: value }); shareLook({ orientation: value }); }} />
    <Text style={styles.hint}>Auto turns with the phone. You can set this from the PC too.</Text>
    <Text style={styles.label}>Light or dark</Text>
    <Choice options={options} value={mode} onChange={(value) => { unmatch(); setThemeMode(value); shareLook({ mode: value }); }} />
    <Text style={styles.hint}>{"System follows this phone's setting. Your PC has its own."}</Text>
    {look === 'classic' ? <>
    <Text style={styles.label}>Wallpaper</Text>
    <Choice options={WALLPAPERS} value={wallpaper} onChange={(value) => { setWallpaperSettings({ wallpaper: value }); shareLook({ wallpaper: value }); }} />
    <Text style={styles.label}>Wallpaper motion</Text>
    <Choice options={[[false, 'Still'], [true, 'Drift']]} value={motion} onChange={(value) => { setWallpaperSettings({ motion: value }); shareLook({ motion: value }); }} />
    <Text style={styles.hint}>Shows behind the Deck and Touch screens. Drift also stops when Motion is off below.</Text>
    </> : null}
    {look !== 'signal' ? <>
    <Text style={styles.label}>Background gradient</Text>
    <View style={styles.swatches}>
      {GRADIENTS.map(([from, to, name]) => <Pressable key={name} onPress={() => paint(from, to)} accessibilityRole="button" accessibilityLabel={`${name} gradient`} accessibilityState={{ selected: gradientFrom === from && gradientTo === to }} style={[styles.swatch, gradientFrom === from && gradientTo === to && styles.swatchOn]}>
        {from ? <Svg width="100%" height="100%"><Defs><LinearGradient id={`g${name.replace(' ', '')}`} x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor={from} /><Stop offset="1" stopColor={to} /></LinearGradient></Defs><Rect width="100%" height="100%" fill={`url(#g${name.replace(' ', '')})`} /></Svg> : <Text style={styles.segmentText}>Look</Text>}
      </Pressable>)}
    </View>
    <ColorPick label="Start colour" value={gradientFrom} onPick={(color) => paint(color, gradientTo || color)} />
    <ColorPick label="End colour" value={gradientTo} onPick={(color) => paint(gradientFrom || color, color)} />
    </> : null}
    <Text style={styles.label}>Key borders</Text>
    <Choice options={[[true, 'Bordered'], [false, 'Borderless']]} value={keyBorders} onChange={(value) => { setWallpaperSettings({ keyBorders: value }); shareLook({ keyBorders: value }); }} />
    <Text style={styles.label}>Widget borders</Text>
    <Choice options={[[true, 'Bordered'], [false, 'Borderless']]} value={widgetBorders} onChange={(value) => { setWallpaperSettings({ widgetBorders: value }); shareLook({ widgetBorders: value }); }} />
    <Text style={styles.label}>Icon style</Text>
    <Choice options={ICON_STYLES} value={iconStyle} onChange={(value) => { setWallpaperSettings({ iconStyle: value }); shareLook({ iconStyle: value }); }} />
    <Text style={styles.label}>Key transparency</Text>
    <Choice options={[[1, 'Solid'], [0.55, 'Glass'], [0.25, 'Clear'], [0, 'Hidden']]} value={keyOpacity} onChange={(value) => { setWallpaperSettings({ keyOpacity: value }); shareLook({ keyOpacity: value }); }} />
    {look !== 'signal' ? <>
    <Text style={styles.label}>Your own background</Text>
    <View style={styles.segments}>
      <Pressable style={styles.segment} onPress={() => void pickWallpaperImage()} accessibilityRole="button"><Text style={styles.segmentText}>{image ? 'Change image' : 'Choose image'}</Text></Pressable>
      {image ? <Pressable style={styles.segment} onPress={clearWallpaperImage} accessibilityRole="button"><Text style={styles.segmentText}>Remove</Text></Pressable> : null}
    </View>
    {image ? <>
    <Text style={styles.label}>Image opacity</Text>
    <Choice options={[[0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [1, '100%']]} value={imageOpacity} onChange={(value) => { setWallpaperSettings({ imageOpacity: value }); shareLook({ imageOpacity: value }); }} />
    <Text style={styles.label}>Gradient over image</Text>
    <Choice options={[[0, 'Off'], [0.35, 'Low'], [0.65, 'Medium'], [1, 'High']]} value={gradient} onChange={(value) => { setWallpaperSettings({ gradient: value }); shareLook({ gradient: value }); }} />
    </> : null}
    </> : null}
  </View>;
}

/** The Match PC wallpaper section: the accent follows the PC wallpaper's colour, the background its picture, light/dark its brightness. */
export function MatchPcSection() {
  const styles = useStyles(makeStyles);
  const { match, color, items, current } = useDesktopWallpapers();
  const { status } = usePcConnection();
  const connected = status === 'connected';
  const title = items.find((item) => item.id === current)?.title;
  return <View style={styles.card}>
    <Text style={styles.title}>Match PC wallpaper</Text>
    <Text style={styles.label}>Colours and background</Text>
    <Choice options={[[false, 'Off'], [true, 'On']]} value={match} onChange={(value) => { if (connected) sendWallpaperMatch(value); }} />
    <Text style={styles.hint}>{!connected ? 'Connect to your PC to change this. ' : ''}{match && color ? `Using ${color}${title ? ` from “${title}”` : ''}. ` : ''}The accent colour, background and light or dark keys follow the wallpaper on your PC&apos;s main display. Same switch as the PC&apos;s Settings › Appearance.</Text>
  </View>;
}

/** The Feel section of the settings tab: a buzz on key presses, and whether anything moves. */
export function LanguageSection() {
  const styles = useStyles(makeStyles);
  const { language } = usePrefs();
  return <View style={styles.card}>
    <Text style={styles.title}>Language</Text>
    <Chips label="Language" options={[['', 'Same as this phone'], ...LANGUAGES]} value={language} onChange={(value) => setPrefs({ language: value })} />
    <Text style={styles.hint}>Some text may still be in English.</Text>
  </View>;
}

export function FeelSection() {
  const styles = useStyles(makeStyles);
  const { haptics, motion, turn, arrive, press } = usePrefs();
  return <View style={styles.card}>
    <Text style={styles.title}>Feel</Text>
    <Text style={styles.label}>Haptics on key presses</Text>
    <Choice options={[[false, 'Off'], [true, 'On']]} value={haptics} onChange={(value) => setPrefs({ haptics: value })} />
    <Text style={styles.label}>Motion</Text>
    <Choice options={[[false, 'Off'], [true, 'On']]} value={motion} onChange={(value) => setPrefs({ motion: value })} />
    {motion ? <>
    <Text style={styles.label}>Page change</Text>
    <Chips label="Page change" options={TURNS.map((id) => [id, id])} value={turn} onChange={(value) => setPrefs({ turn: value })} />
    <Text style={styles.label}>Keys arrive</Text>
    <Chips label="Keys arrive" options={ARRIVALS.map((id) => [id, id === 'Auto' ? 'Look’s own' : id])} value={arrive} onChange={(value) => setPrefs({ arrive: value })} />
    <Text style={styles.label}>Key press</Text>
    <Chips label="Key press" options={PRESSES.map((id) => [id, id === 'Auto' ? 'Look’s own' : id])} value={press} onChange={(value) => setPrefs({ press: value })} />
    </> : null}
    <Text style={styles.hint}>Off keeps screens, pages and keys still. This switch is Open Dock&apos;s own; it does not follow the phone&apos;s animation setting.</Text>
  </View>;
}

/** The Privacy section of the settings tab: an optional lock using the phone's own fingerprint, face or PIN. */
export function PrivacySection() {
  const styles = useStyles(makeStyles);
  const locked = useAppLockEnabled();
  const [note, setNote] = useState('');
  return <View style={styles.card}>
    <Text style={styles.title}>Privacy</Text>
    <Text style={styles.label}>Lock Open Dock</Text>
    <Choice options={[[false, 'Off'], [true, 'On']]} value={locked} onChange={(value) => { void setAppLock(value).then((problem) => setNote(problem ?? '')); }} />
    <Text style={styles.hint}>{note || "Asks for your fingerprint, face or phone PIN when you open the app, or come back after 15 seconds away. Pairing and your deck stay as they are."}</Text>
  </View>;
}

/** The Screen section of the settings tab. */
export function ScreenSettingsSection() {
  const styles = useStyles(makeStyles);
  const { keepAwake, dimAfterMin, ambientAfterMin, rest } = useScreenSettings();
  const photos = useIdlePhotos();
  return <View style={styles.card}>
    <Text style={styles.title}>Screen</Text>
    <Text style={styles.label}>Keep screen on while the deck is open</Text>
    <Choice options={[[false, 'Off'], [true, 'On']]} value={keepAwake} onChange={(value) => setScreenSettings({ keepAwake: value })} />
    <Text style={styles.label}>Dim when idle</Text>
    <Choice options={[[0, 'Off'], [1, '1 min'], [2, '2 min'], [5, '5 min']]} value={dimAfterMin} onChange={(value) => setScreenSettings({ dimAfterMin: value })} />
    <Text style={styles.label}>Resting screen when idle</Text>
    <Choice options={[[0, 'Off'], [1, '1 min'], [2, '2 min'], [5, '5 min']]} value={ambientAfterMin} onChange={(value) => setScreenSettings({ ambientAfterMin: value })} />
    <Text style={styles.label}>Resting screen shows</Text>
    <Chips label="Resting screen shows" options={REST_STYLES} value={rest} onChange={(value) => setScreenSettings({ rest: value })} />
    {rest === 'photos' ? <View style={styles.segments}><Pressable style={styles.segment} onPress={() => void pickIdlePhotos()} accessibilityRole="button"><Text style={styles.segmentText}>{photos.length ? `Change photos (${photos.length})` : 'Choose photos'}</Text></Pressable></View> : null}
    <Text style={styles.hint}>{"The screen uses the most battery on a deck. Dimming brings it back on your first tap, which won't press a button. Swipe sideways on the resting screen for the next one. It moves a few pixels every minute, and so does a deck kept on, so nothing burns in."}</Text>
  </View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  card: { marginTop: 14, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 7, backgroundColor: colors.panel },
  title: { color: colors.text, fontSize: 13, fontWeight: '500' },
  label: { color: colors.muted, fontSize: 12, marginTop: 11 },
  segments: { flexDirection: 'row', marginTop: 6, padding: 3, gap: 3, borderRadius: 5, backgroundColor: colors.bg },
  segment: { flex: 1, height: 31, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  segmentActive: { backgroundColor: colors.pressed },
  segmentText: { color: colors.muted, fontSize: 13 },
  segmentTextActive: { color: colors.text, fontWeight: '500' },
  hint: { color: colors.faint, fontSize: 12, marginTop: 9, lineHeight: 15 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  swatch: { width: 56, height: 40, borderRadius: 8, overflow: 'hidden', borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: colors.border },
  swatchOn: { borderColor: colors.accent, borderWidth: 3 },
  lookCard: { width: 94, gap: 5 },
  lookShot: { height: 56, borderRadius: 12, borderWidth: 3, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  lookName: { color: colors.muted, fontSize: 12, fontWeight: '600', textAlign: 'center' },
  chip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 18, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.pressed, borderColor: colors.accent },
  hex: { minWidth: 92, height: 34, paddingHorizontal: 10, paddingVertical: 0, borderRadius: 8, borderWidth: 1, borderColor: colors.borderStrong, color: colors.text, fontSize: 13 },
});
