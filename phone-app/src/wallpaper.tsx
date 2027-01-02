import { useEffect, useState, useSyncExternalStore } from 'react';
import { Animated, Easing, Image, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ScreenOrientation from 'expo-screen-orientation';
import { File, Paths } from 'expo-file-system';
import Svg, { Circle, Defs, LinearGradient, Pattern, RadialGradient, Rect, Stop } from 'react-native-svg';
import Storage from 'expo-sqlite/kv-store';
import { ToneProbe } from './backdrop-tones';
import { usePrefs } from './prefs';
import { useTheme } from './theme';
import { backdrops, DESIGNS, readableOn, isNewLook, wallpaperGlows } from './theme-colors';
export { GRADIENTS, SWATCHES } from './theme-colors';

// Soft light behind the Deck and Touch screens, under glass panels. Kept on this phone only, like the theme.
export type WallpaperId = 'none' | 'aurora' | 'ember' | 'ocean' | 'forest';
// image: a picture of your own (file uri) shown under the gradient; imageOpacity and gradient are 0–1.
// orientation: how the app turns; auto follows the phone.
export type Orientation = 'auto' | 'portrait' | 'landscape';
export type IconStyle = 'plain' | 'badge' | 'ring' | 'glow';
export const ICON_STYLES: [IconStyle, string][] = [['plain', 'Plain'], ['badge', 'Badge'], ['ring', 'Ring'], ['glow', 'Glow']];
export type WallpaperSettings = {
  gradientFrom: string; gradientTo: string; keyBorders: boolean; widgetBorders: boolean; iconStyle: IconStyle; wallpaper: WallpaperId; motion: boolean; image: string | null; imageOpacity: number; gradient: number; keyOpacity: number; ownImage: string | null; orientation: Orientation };

/** A #rrggbb color at the given opacity; anything else (rgba, transparent) is returned as it is. */
export const fade = (color: string, opacity: number) => opacity >= 1 || !/^#[0-9a-f]{6}$/i.test(color) ? color : `${color}${Math.round(opacity * 255).toString(16).padStart(2, '0')}`;

export const WALLPAPERS: [WallpaperId, string][] = [['none', 'None'], ['aurora', 'Aurora'], ['ember', 'Ember'], ['ocean', 'Ocean'], ['forest', 'Forest']];
export const ORIENTATIONS: [Orientation, string][] = [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']];

const KEY = 'opendock.wallpaper';
const DEFAULTS: WallpaperSettings = { wallpaper: 'aurora', motion: true, image: null, imageOpacity: 1, gradient: 0.5, keyOpacity: 0.55, ownImage: null, orientation: 'auto', gradientFrom: '', gradientTo: '', keyBorders: true, widgetBorders: true, iconStyle: 'plain' };
export const isHex = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const unit = (value: unknown, fallback: number) => typeof value === 'number' && value >= 0 && value <= 1 ? value : fallback;

/** Lets the user pick a picture and keeps a copy in the app's own storage, so it outlives the picker's cache. */
export async function pickWallpaperImage() {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
  if (result.canceled) return;
  try {
    const copy = new File(Paths.document, `wallpaper-${Date.now()}.jpg`);
    new File(result.assets[0].uri).copy(copy);
    clearWallpaperImage();
    setWallpaperSettings({ image: copy.uri });
  } catch { setWallpaperSettings({ image: result.assets[0].uri }); }
}

export function clearWallpaperImage() {
  const old = settings.image;
  setWallpaperSettings({ image: null });
  try { if (old && old.startsWith(Paths.document.uri)) new File(old).delete(); } catch { /* already gone */ }
}

const PC_FILE = 'pc-wallpaper-';
const fromPc = (uri: string | null) => !!uri && uri.includes(PC_FILE);
/** Shows the PC's wallpaper (a JPEG data URL) as the background, or with null puts your own picture back. */
export function setPcBackdrop(data: string | null) {
  const old = settings.image;
  if (data) {
    const file = new File(Paths.document, `${PC_FILE}${Date.now()}.jpg`);
    try { file.write(data.slice(data.indexOf(',') + 1), { encoding: 'base64' }); } catch { return; }
    setWallpaperSettings({ image: file.uri, ownImage: fromPc(old) ? settings.ownImage : old });
  } else if (fromPc(old)) setWallpaperSettings({ image: settings.ownImage, ownImage: null });
  else return;
  try { if (fromPc(old) && old!.startsWith(Paths.document.uri)) new File(old!).delete(); } catch { /* already gone */ }
}

function read(): WallpaperSettings {
  try {
    const saved = JSON.parse(Storage.getItemSync(KEY) ?? '{}') as Partial<WallpaperSettings>;
    return {
      gradientFrom: isHex(saved.gradientFrom) ? saved.gradientFrom : '',
      gradientTo: isHex(saved.gradientTo) ? saved.gradientTo : '',
      keyBorders: saved.keyBorders !== false,
      widgetBorders: saved.widgetBorders !== false,
      iconStyle: ICON_STYLES.some(([id]) => id === saved.iconStyle) ? saved.iconStyle as IconStyle : DEFAULTS.iconStyle,
      wallpaper: WALLPAPERS.some(([id]) => id === saved.wallpaper) ? saved.wallpaper as WallpaperId : DEFAULTS.wallpaper,
      motion: typeof saved.motion === 'boolean' ? saved.motion : DEFAULTS.motion,
      image: typeof saved.image === 'string' ? saved.image : null,
      imageOpacity: unit(saved.imageOpacity, DEFAULTS.imageOpacity),
      gradient: unit(saved.gradient, DEFAULTS.gradient),
      keyOpacity: unit(saved.keyOpacity, DEFAULTS.keyOpacity),
      ownImage: typeof saved.ownImage === 'string' ? saved.ownImage : null,
      orientation: ORIENTATIONS.some(([id]) => id === saved.orientation) ? saved.orientation as Orientation : DEFAULTS.orientation,
    };
  } catch {
    return DEFAULTS;
  }
}

let settings = read();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function setWallpaperSettings(next: Partial<WallpaperSettings>) {
  settings = { ...settings, ...next };
  try { Storage.setItemSync(KEY, JSON.stringify(settings)); } catch { /* lasts until the app closes */ }
  listeners.forEach((listener) => listener());
  if (next.orientation) lockOrientation();
}

const LOCKS = { auto: ScreenOrientation.OrientationLock.DEFAULT, portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP, landscape: ScreenOrientation.OrientationLock.LANDSCAPE } as const;
/** Turns the app the way the Orientation setting says. */
export function lockOrientation() { return ScreenOrientation.lockAsync(LOCKS[settings.orientation]).catch(() => undefined); }

export const getWallpaperSettings = () => settings;
export const useWallpaperSettings = () => useSyncExternalStore(subscribe, () => settings);

const useReduceMotion = () => !usePrefs().motion;

/** Fills its parent, behind everything else. Drifts slowly unless motion is off here or on the phone. */
export function Wallpaper() {
  const { scheme, look } = useTheme();
  const settings = useWallpaperSettings();
  // The designed looks bring their own backdrop; Glass is the aurora, always drifting and a little brighter.
  const wallpaper: WallpaperId = look === 'glass' ? 'aurora' : look === 'classic' ? settings.wallpaper : 'none';
  const motion = look === 'glass' || settings.motion;
  const reduceMotion = useReduceMotion();
  const [drift] = useState(() => new Animated.Value(0));
  const moving = motion && !reduceMotion && wallpaper !== 'none';

  useEffect(() => {
    if (!moving) {
      drift.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(drift, { toValue: 1, duration: 14_000, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(drift, { toValue: 0, duration: 14_000, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [drift, moving]);
  // react-native-svg keeps the size its "100%" first resolved to; remount the drawings when the screen
  // changes size (the tab bar hiding, rotation) so the light reaches the bottom edge.
  const [size, setSize] = useState('');

  if (look === 'dock' || isNewLook(look) || ((settings.image || settings.gradientFrom) && look !== 'signal')) return <DockBackdrop />;
  if (look === 'signal') return <DotBackdrop key={size} onSize={setSize} dot={backdrops.signalDot[scheme]} />;
  if (wallpaper === 'none') return null;
  const glows = wallpaperGlows[wallpaper];
  const strength = look === 'glass' ? 0.75 : scheme === 'light' ? 0.32 : 0.5;
  const shift = (amount: number) => drift.interpolate({ inputRange: [0, 1], outputRange: [-amount, amount] });

  return (
    <View pointerEvents="none" style={styles.fill} onLayout={({ nativeEvent: { layout } }) => setSize(`${layout.width}x${layout.height}`)}>
      {glows.map(([color, x, y], index) => (
        <Animated.View key={index} style={[styles.fill, { transform: [{ translateX: shift(index % 2 ? 36 : -28) }, { translateY: shift(index === 1 ? -30 : 24) }, { scale: 1.2 }] }]}>
          <Svg key={size} width="100%" height="100%">
            <Defs>
              <RadialGradient id={`glow${index}`} cx={`${x * 100}%`} cy={`${y * 100}%`} r="55%">
                <Stop offset="0" stopColor={color} stopOpacity={strength} />
                <Stop offset="1" stopColor={color} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#glow${index})`} />
          </Svg>
        </Animated.View>
      ))}
    </View>
  );
}

/** Immersive mode's backdrop: a deep gradient with a soft green light in one corner, so bare icons stand out. */
export function DockBackdrop() {
  const { scheme, look, colors } = useTheme();
  const [size, setSize] = useState('');
  const { image, imageOpacity, gradient, gradientFrom, gradientTo } = useWallpaperSettings();
  const seed = isNewLook(look) ? DESIGNS[look][scheme] : null;
  const [base, end, glow] = seed ? [seed[7], seed[8], seed[9]] : backdrops.dock[scheme];
  // Colours you picked are shown as they are: no lights or dots over them.
  const own = !!gradientFrom;
  // A flat design (same colour at both ends) has no corner light either.
  const lit = !own && !(seed && glow === base);
  const from = gradientFrom ? readableOn(gradientFrom, colors.text, colors.bg) : base;
  const to = gradientFrom ? readableOn(gradientTo || gradientFrom, colors.text, colors.bg) : end;
  // With a picture, the gradient and glows become a veil over it; the level sets how strong.
  const veil = image ? gradient : 1;
  return <View pointerEvents="none" style={[styles.fill, { backgroundColor: from }]} onLayout={measure(setSize)}>
    {image ? <Image source={{ uri: image }} style={[styles.fill, { opacity: imageOpacity }]} resizeMode="cover" /> : null}
    {image ? <ToneProbe key={image} uri={image} /> : null}
    <Svg key={`${size}${from}${to}`} width="100%" height="100%" style={{ opacity: veil }}>
      <Defs>
        <LinearGradient id="dockBase" x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={from} />
          <Stop offset="1" stopColor={to} />
        </LinearGradient>
        <RadialGradient id="dockGlow" cx="12%" cy="0%" r="70%">
          <Stop offset="0" stopColor={glow} stopOpacity={scheme === 'light' ? 0.4 : 0.5} />
          <Stop offset="1" stopColor={glow} stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id="dockGlow2" cx="95%" cy="100%" r="65%">
          <Stop offset="0" stopColor={backdrops.dockGlow2} stopOpacity={scheme === 'light' ? 0.28 : 0.4} />
          <Stop offset="1" stopColor={backdrops.dockGlow2} stopOpacity={0} />
        </RadialGradient>
        <Pattern id="dockGrid" width="28" height="28" patternUnits="userSpaceOnUse">
          <Circle cx="14" cy="14" r="0.9" fill={backdrops.signalDot[scheme]} opacity={0.1} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#dockBase)" />
      {lit ? <Rect width="100%" height="100%" fill="url(#dockGlow)" /> : null}
      {own || seed ? null : <>
        <Rect width="100%" height="100%" fill="url(#dockGlow2)" />
        <Rect width="100%" height="100%" fill="url(#dockGrid)" />
      </>}
    </Svg>
  </View>;
}

type BackdropProps ={ onSize: (size: string) => void };
const measure = (onSize: BackdropProps['onSize']) => ({ nativeEvent: { layout } }: LayoutChangeEvent) => onSize(`${layout.width}x${layout.height}`);

/** Signal: a fine dot grid, like the dots of a matrix display. */
function DotBackdrop({ onSize, dot }: BackdropProps & { dot: string }) {
  return <View pointerEvents="none" style={styles.fill} onLayout={measure(onSize)}>
    <Svg width="100%" height="100%">
      <Defs>
        <Pattern id="dots" width="18" height="18" patternUnits="userSpaceOnUse">
          <Circle cx="9" cy="9" r="1" fill={dot} opacity={0.13} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#dots)" />
    </Svg>
  </View>;
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden' },
});
