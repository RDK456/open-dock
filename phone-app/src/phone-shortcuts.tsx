import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { listenToMotion } from './accelerometer';
import { backTapDetector, shakeDetector } from './gesture-rules';
import { haptic } from './prefs';
import { onVolumeKey, pcAction, setVolumeKeys } from '../modules/keep-alive';
import type { DeckMediaCommand } from './connection';
import { Chips } from './screen-power';
import { useStyles } from './theme';
import type { Colors } from './theme-colors';

const ACTIONS = [['off', 'Off'], ['play_pause', 'Play or pause'], ['next_track', 'Next track'], ['previous_track', 'Previous track'], ['mute', 'Mute PC'], ['mic', 'Mute mic'], ['lock', 'Lock PC'], ['fullscreen', 'Full screen'], ['pages', 'All pages'], ['rest', 'Resting screen']] as const;
export type GestureAction = (typeof ACTIONS)[number][0];
const GESTURES = [
  ['twoTap', 'Two-finger tap', 'Tap the deck with two fingers.'],
  ['threeTap', 'Three-finger tap', 'Tap the deck with three fingers.'],
  ['doubleTap', 'Double-tap an empty spot', 'Anywhere on the deck without a key.'],
  ['shake', 'Shake the phone', 'While the deck is open.'],
  ['backTap', 'Double-tap the back (experimental)', 'Two knocks on the back. How well it works depends on the phone and its case.'],
] as const;
export type Gesture = (typeof GESTURES)[number][0];
type Options = { volumeKeys: boolean; faceDown: boolean; twoSwipe: boolean } & Record<Gesture, GestureAction>;
const action = (value: unknown): GestureAction => ACTIONS.find(([id]) => id === value)?.[0] ?? 'off';
const KEY = 'opendock.shortcuts';
let current: Options = { volumeKeys: false, faceDown: false, twoSwipe: true, twoTap: 'off', threeTap: 'off', doubleTap: 'off', shake: 'off', backTap: 'off' };
const listeners = new Set<() => void>();
const apply = (next: Options) => { current = next; listeners.forEach((listener) => listener()); };
void SecureStore.getItemAsync(KEY).then((saved) => {
  if (!saved) return;
  const value = JSON.parse(saved) as Partial<Options>;
  apply({ volumeKeys: value.volumeKeys === true, faceDown: value.faceDown === true, twoSwipe: value.twoSwipe !== false, twoTap: action(value.twoTap), threeTap: action(value.threeTap), doubleTap: action(value.doubleTap), shake: action(value.shake), backTap: action(value.backTap) });
}).catch(() => {});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
function useOptions() {
  return useSyncExternalStore(subscribe, () => current);
}

/**
 * Runs the phone's hardware shortcuts while the deck is on screen and connected, and returns what the deck's own
 * gestures do: `run` does what was chosen for a gesture (false when that is nothing), `swipe` is one step of a two-finger swipe.
 */
export function usePhoneShortcuts(active: boolean, sendMedia: (command: DeckMediaCommand) => unknown, screen: Record<'fullscreen' | 'pages' | 'rest', () => void>) {
  const { volumeKeys, faceDown, twoSwipe, shake, backTap } = useOptions();
  const latest = useRef({ active, sendMedia, screen });
  useEffect(() => { latest.current = { active, sendMedia, screen }; });
  const [control] = useState(() => {
    let emptyAt = 0;
    const run = (gesture: Gesture) => {
      const chosen = current[gesture];
      if (chosen === 'off') return false;
      haptic.impact();
      if (chosen === 'fullscreen' || chosen === 'pages' || chosen === 'rest') latest.current.screen[chosen]();
      else if (!latest.current.active) return true;
      else if (chosen === 'mic' || chosen === 'lock') pcAction(chosen);
      else latest.current.sendMedia(chosen);
      return true;
    };
    const swipe = (way: 'up' | 'down' | 'left' | 'right') => {
      haptic.select();
      if (latest.current.active) latest.current.sendMedia(({ up: 'volume_up', down: 'volume_down', left: 'next_track', right: 'previous_track' } as const)[way]);
    };
    /** A tap on an empty spot: the second within 0.3 s runs the double-tap gesture; true when it did. */
    const tapEmpty = () => {
      const now = Date.now(), twice = now - emptyAt < 300;
      emptyAt = twice ? 0 : now;
      return twice && run('doubleTap');
    };
    return { run, swipe, tapEmpty };
  });
  useEffect(() => {
    if (!active || (shake === 'off' && backTap === 'off')) return;
    const shaken = shakeDetector(), tapped = backTapDetector();
    try {
      // A knock is over in a few hundredths of a second, so the back tap needs a quick sensor.
      return listenToMotion(backTap === 'off' ? 60 : 20, (reading) => {
        const now = { ...reading, at: Date.now() };
        if (shake !== 'off' && shaken(now)) control.run('shake');
        else if (backTap !== 'off' && tapped(now)) control.run('backTap');
      });
    } catch { return undefined; }
  }, [active, shake, backTap, control]);
  const keys = Platform.OS === 'android' && active && volumeKeys;
  useEffect(() => {
    if (!keys) return;
    setVolumeKeys(true);
    const subscription = onVolumeKey((up) => { sendMedia(up ? 'volume_up' : 'volume_down'); });
    return () => { subscription?.remove(); setVolumeKeys(false); };
  }, [keys, sendMedia]);

  const flip = Platform.OS === 'android' && active && faceDown;
  useEffect(() => {
    if (!flip) return;
    // Each settled flip sets the PC's microphone: face down mutes it, picking the phone up unmutes it.
    let down = false;
    let since = 0;
    return listenToMotion(250, ({ z }) => {
      const now = z < -0.85 ? true : z > -0.3 ? false : down;
      if (now === down) { since = 0; return; }
      if (!since) { since = Date.now(); return; }
      if (Date.now() - since < 700) return;
      down = now;
      since = 0;
      pcAction(down ? 'mic_off' : 'mic_on');
    });
  }, [flip]);
  return { ...control, twoSwipe };
}

/** Settings › This phone (Android). */
export function ShortcutSettings() {
  const styles = useStyles(makeStyles);
  const options = useOptions();
  const [crash, setCrash] = useState<string | null>(null);
  useEffect(() => { void SecureStore.getItemAsync(CRASH_KEY).then(setCrash).catch(() => {}); }, []);
  const change = (next: Options) => { apply(next); void SecureStore.setItemAsync(KEY, JSON.stringify(next)); };
  const row = (key: 'volumeKeys' | 'faceDown' | 'twoSwipe', title: string, hint: string) => <View>
    <Text style={styles.title}>{title}</Text>
    <View style={styles.segments}>
      {([[false, 'Off'], [true, 'On']] as const).map(([value, name]) => <Pressable key={name} style={[styles.segment, options[key] === value && styles.segmentActive]} accessibilityRole="button" accessibilityState={{ selected: options[key] === value }} onPress={() => change({ ...options, [key]: value })}>
        <Text style={[styles.segmentText, options[key] === value && styles.segmentTextActive]}>{name}</Text>
      </Pressable>)}
    </View>
    <Text style={styles.hint}>{hint}</Text>
  </View>;
  return <>
    <View style={styles.card}>
      {row('volumeKeys', 'Volume buttons control the PC', 'While the deck is open and connected.')}
      <View style={styles.gap} />
      {row('faceDown', 'Face down mutes the PC mic', 'Turn the phone over to mute, pick it up to unmute. While the deck is open.')}
      <View style={styles.gap} />
      {row('twoSwipe', 'Swipe the deck with two fingers', 'Up and down is the PC’s volume, sideways the next or previous track. Pinching still shows all pages.')}
      {GESTURES.map(([id, title, hint]) => <View key={id}>
        <View style={styles.gap} />
        <Text style={styles.title}>{title}</Text>
        <Chips label={title} options={ACTIONS} value={options[id]} onChange={(value) => change({ ...options, [id]: value })} />
        <Text style={styles.hint}>{hint}</Text>
      </View>)}
      <View style={styles.gap} />
      <Text style={styles.title}>NFC sticker for a profile</Text>
      <Text style={styles.hint}>Write this link to a sticker with any NFC writer app, using your profile’s name. Tapping it opens that profile.</Text>
      <Text style={styles.code} selectable>opendock://profile?name=Gaming</Text>
    </View>
    {crash ? <View style={styles.card}>
      <Text style={styles.title}>Last crash</Text>
      <Text style={styles.code} numberOfLines={8} selectable>{crash}</Text>
      <Text style={styles.hint}>Kept on this phone. It is only sent if you share it.</Text>
      <View style={styles.segments}>
        <Pressable style={styles.segment} accessibilityRole="button" onPress={() => void Share.share({ message: crash })}><Text style={styles.segmentTextActive}>Share</Text></Pressable>
        <Pressable style={styles.segment} accessibilityRole="button" onPress={() => { setCrash(null); void SecureStore.deleteItemAsync(CRASH_KEY); }}><Text style={styles.segmentTextActive}>Delete</Text></Pressable>
      </View>
    </View> : null}
  </>;
}

const CRASH_KEY = 'opendock.lastCrash';

/** Keeps the message and top of the stack of a JavaScript crash, then lets the crash carry on as before. */
export function recordCrashes() {
  const utils = (globalThis as { ErrorUtils?: { getGlobalHandler(): (error: unknown, fatal?: boolean) => void; setGlobalHandler(handler: (error: unknown, fatal?: boolean) => void): void } }).ErrorUtils;
  if (!utils) return;
  const previous = utils.getGlobalHandler();
  utils.setGlobalHandler((error, fatal) => {
    if (fatal) {
      const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
      try { SecureStore.setItem(CRASH_KEY, `${new Date().toISOString()}\n${detail}`.slice(0, 1800)); } catch { /* nothing more to do while crashing */ }
    }
    previous(error, fatal);
  });
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  card: { marginTop: 14, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 7, backgroundColor: colors.panel },
  gap: { height: 18 },
  title: { color: colors.text, fontSize: 13, fontWeight: '500' },
  segments: { flexDirection: 'row', marginTop: 9, padding: 3, gap: 3, borderRadius: 5, backgroundColor: colors.bg },
  segment: { flex: 1, minHeight: 40, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  segmentActive: { backgroundColor: colors.pressed },
  segmentText: { color: colors.muted, fontSize: 13 },
  segmentTextActive: { color: colors.text, fontWeight: '500' },
  hint: { color: colors.faint, fontSize: 12, marginTop: 8, lineHeight: 16 },
  code: { color: colors.text, fontSize: 12, marginTop: 8, fontFamily: 'monospace' },
});
