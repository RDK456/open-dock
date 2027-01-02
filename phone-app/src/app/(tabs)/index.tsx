import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { AppTint } from '../../app-tint';
import { usePhoneShortcuts } from '../../phone-shortcuts';
import { appIsOpen, SlowRing, useOpenApps } from '../../key-state';
import { useIsFocused, useRouter } from 'expo-router';
import { Alert, Animated, BackHandler, Easing, Image, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { haptic, usePrefs } from '../../prefs';
import { WindowsWidget } from '../../windows-widget';
import { AudioWidget, MusicWidget } from '../../audio-widgets';
import { ClaudeWidget } from '../../claude-widget';
import { PageOverview, usePageOverview, type FingerControl } from '../../page-overview';
import { useTones } from '../../backdrop-tones';
import { greyOf, INK, inkOver, solidity, toneUnder } from '../../see-through';
import { AppWindow, ChevronLeft, ChevronRight, FolderClosed, Command, File, FolderOpen, Globe, Headphones, Keyboard, Layers2, Clapperboard, ListOrdered, Maximize2, Mic, MicOff, Minimize2, Monitor, Music, Package, Palette, Pencil, Check, Plus, TextCursorInput, PanelsTopLeft, Pause, Play, SkipBack, SkipForward, Volume, Volume1, Volume2, VolumeX, Wifi, Ellipsis, LayoutGrid } from 'lucide-react-native';
import { StatusBar } from 'expo-status-bar';
import * as Haptics from 'expo-haptics';
import { NavigationBar } from 'expo-navigation-bar';
import { SvgXml } from 'react-native-svg';
import { DeckButton, DeckMediaCommand, DeckPlacement, DeckWidget, PlaybackState, SystemMediaState, livePositionMs, useMediaState, usePcConnection, useSystemMuted } from '../../connection';
import { nowPlayingLayout, NowPlayingRow } from '../../now-playing-layout';
import { ClipboardWidget } from '../../clipboard-widget';
import { LyricsWidget } from '../../lyrics-widget';
import { WallpaperWidget } from '../../desktop-wallpaper-card';
import { InfoWidget } from '../../info-widgets';
import { SliderWidget } from '../../slider-widget';
import { sendWidgetTouch, WebWidgetLayer, type WebWidget, type WidgetTouch } from '../../web-widgets';
import { countRender, PerfOverlay } from '../../perf-overlay';
import { AppearanceSection, useDeckScreenPower } from '../../screen-power';
import { FinishDecor } from '../../finish-decor';
import { Vinyl } from '../../vinyl';
import { DockBackdrop, fade, lockOrientation, useWallpaperSettings, Wallpaper } from '../../wallpaper';
import { ButtonEditor, type EditTarget } from '../../button-editor';
import { useKeyDrag } from '../../key-drag';
import { DeckStack, PageChips, usePageTurn } from '../../deck-stack';
import { PuckRail, usePins } from '../../puck-rail';
import { buttonPlacement, centeringShift, surfaceOccupancy, type SurfaceItem } from '../../deck-layout';
import { useStyles, useTheme, WidgetFill, WidgetFinish, WidgetInk, type Colors } from '../../theme';
import { inkIcon, inkIconAs } from '../../theme-colors';
import { finishColors, finishTile, lookFinish, tileAt } from '../../theme-colors';
import { DotTime, Grille } from '../../console-bits';
import { TabBarHiddenContext } from '../../navigation/tab-bar-context';
import { useTabBarClearance } from '../../tab-inset';
import { MediaToastView, PlayerSheet, SourceChip, useMediaSource } from '../../media-source';
import { playerColor, type PlayersState } from '../../media-players';
import { own } from '../../translate';
// Breathing room around every widget's content, so it stays centred in a tile that is a little off-size.
const WIDGET_PAD = 8;
// Widget keys inset their content by a 1 px border plus that padding.
const widgetKeyInset = 1 + WIDGET_PAD;

const appIcon = require('../../../assets/favicon.png') as number;

const shortcutIcons: Record<string, typeof Command> = {
  command: Command,
  monitor: Monitor,
  music: Music,
  mic: Mic,
  headphones: Headphones,
  'app-window': AppWindow,
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const TOUCH_LIGHT = 130;

// How each look's keys move. arrive: ms to deal a key in (0 is a spring), stagger: ms between keys, rise: px they
// travel up, grow: the scale they start at, depth: how far a press sinks, press: ms to sink (0 is instant or a spring).
const KEY_MOTION = {
  spring: { arrive: 0, stagger: 28, rise: 14, grow: 0.92, depth: 0.93, press: 0, easing: Easing.linear },
  glide: { arrive: 220, stagger: 18, rise: 6, grow: 1, depth: 0.97, press: 110, easing: Easing.out(Easing.cubic) },
  slow: { arrive: 720, stagger: 60, rise: 16, grow: 0.99, depth: 0.985, press: 280, easing: Easing.bezier(0.16, 1, 0.3, 1) },
  // A display redrawing: keys blink in over four hard steps.
  step: { arrive: 300, stagger: 40, rise: 0, grow: 1, depth: 0.95, press: 0, easing: (t: number) => Math.floor(t * 4) / 4 },
};

// The arrivals chosen in settings, over the look's own: where a key starts (px, degrees, scale) and how it lands.
const ARRIVE: Record<string, { x?: number; y?: number; turn?: number; grow?: number; stagger: number; speed: number; bounce: number }> = {
  Deal: { x: 140, y: 90, turn: 24, grow: 0.9, stagger: 45, speed: 12, bounce: 5 },
  Drop: { y: -160, stagger: 40, speed: 10, bounce: 14 },
  Spin: { turn: -180, grow: 0.3, stagger: 35, speed: 9, bounce: 8 },
  Scatter: { x: 170, y: 170, turn: 70, grow: 0.5, stagger: 12, speed: 8, bounce: 6 },
  Wave: { y: 34, grow: 0.96, stagger: 60, speed: 9, bounce: 12 },
  Pop: { grow: 0, stagger: 30, speed: 14, bounce: 16 },
};

/** A deck key that sinks under the finger and springs back, animated on the native thread. */
function SpringKey({ style, launch, order = 0, onPress, children, ...props }: Omit<ComponentProps<typeof Pressable>, 'style' | 'children'> & { style: StyleProp<ViewStyle>; launch?: boolean; order?: number; children?: ReactNode }) {
  const { colors, key: design } = useTheme();
  const { arrive, press, motion: moves } = usePrefs();
  const [scale] = useState(() => new Animated.Value(1));
  const [bloom] = useState(() => new Animated.Value(1));
  // Jelly: wide and flat under the finger, then wobbling back.
  const [squash] = useState(() => new Animated.Value(0));
  const [touched, setTouched] = useState({ x: 0, y: 0 });
  // Glass: a soft light sits under the finger and follows it across the key.
  const [lightAt] = useState(() => new Animated.ValueXY());
  const [lit] = useState(() => new Animated.Value(0));
  const follow = (x: number, y: number) => lightAt.setValue({ x: x - TOUCH_LIGHT / 2, y: y - TOUCH_LIGHT / 2 });
  const light = (on: boolean) => Animated.timing(lit, { toValue: on ? 1 : 0, duration: on ? 120 : 420, useNativeDriver: true }).start();
  // Keys arrive one after another when a page appears, like cards dealt onto the table.
  const [appear] = useState(() => new Animated.Value(0));
  const motion = KEY_MOTION[design.motion];
  const own = ARRIVE[arrive];
  useEffect(() => {
    if (!moves) { appear.setValue(1); return; }
    const delay = Math.min(order, 12) * (own ?? motion).stagger;
    const animation = own ? Animated.spring(appear, { toValue: 1, delay, useNativeDriver: true, speed: own.speed, bounciness: own.bounce })
      : motion.arrive ? Animated.timing(appear, { toValue: 1, delay, duration: motion.arrive, easing: motion.easing, useNativeDriver: true })
      : Animated.spring(appear, { toValue: 1, delay, useNativeDriver: true, speed: 14, bounciness: 7 });
    // A new choice in settings plays at once.
    appear.setValue(0);
    animation.start();
    return () => animation.stop();
  }, [appear, order, motion, own, moves]);
  // Scatter sends each key its own way; the others start from one side.
  const way = arrive === 'Scatter' ? [Math.cos(order * 2.4), Math.sin(order * 2.4)] : [1, 1];
  const coming = (from: number, to: number) => appear.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  const arriving = own
    ? [{ translateX: coming((own.x ?? 0) * way[0], 0) }, { translateY: coming((own.y ?? 0) * way[1], 0) }, { rotate: appear.interpolate({ inputRange: [0, 1], outputRange: [`${(own.turn ?? 0) * way[0]}deg`, '0deg'] }) }]
    : [{ translateY: coming(motion.rise, 0) }];
  const to = (toValue: number) => {
    if (!moves) return;
    if (press === 'Jelly') return Animated.spring(squash, { toValue: toValue < 1 ? 1 : 0, useNativeDriver: true, speed: toValue < 1 ? 40 : 6, bounciness: toValue < 1 ? 0 : 20 }).start();
    return (design.motion === 'spring' ? Animated.spring(scale, { toValue, useNativeDriver: true, speed: 40, bounciness: 7 })
      : Animated.timing(scale, { toValue, duration: motion.press, easing: Easing.out(Easing.cubic), useNativeDriver: true })).start();
  };
  const ring = press === 'Shockwave';
  const blooms = moves && (launch || press === 'Ripple' || ring || press === 'Glow');
  const fire: typeof onPress = (event) => {
    // Opening an app, file, folder or site: a ripple blooms from the key while the PC opens it.
    if (blooms) {
      bloom.setValue(0);
      Animated.timing(bloom, { toValue: 1, duration: press === 'Glow' ? 700 : 560, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    }
    haptic.select();
    onPress?.(event);
  };
  const bloomAt: ViewStyle = press === 'Ripple' ? { left: touched.x - 80, top: touched.y - 80 } : { alignSelf: 'center', top: '50%', marginTop: -80 };
  return <AnimatedPressable {...props} onPress={fire} style={[style, { opacity: appear, transform: [...arriving, { scale: Animated.multiply(scale, coming(own ? own.grow ?? 1 : motion.grow, 1)) }, { scaleX: squash.interpolate({ inputRange: [0, 1], outputRange: [1, 1.07] }) }, { scaleY: squash.interpolate({ inputRange: [0, 1], outputRange: [1, 0.86] }) }] }]}
    onPressIn={(event) => { const { locationX: x, locationY: y } = event.nativeEvent; to(motion.depth); if (press === 'Ripple') setTouched({ x, y }); if (design.touchLight) { follow(x, y); light(true); } }}
    onPressOut={() => { to(1); if (design.touchLight) light(false); }}
    onTouchMove={design.touchLight ? (event) => follow(event.nativeEvent.locationX, event.nativeEvent.locationY) : undefined}>
    {design.touchLight ? <Animated.View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: TOUCH_LIGHT, height: TOUCH_LIGHT, borderRadius: TOUCH_LIGHT / 2, backgroundColor: design.touchLight, boxShadow: `0px 0px 40px 24px ${design.touchLight}`, opacity: lit.interpolate({ inputRange: [0, 1], outputRange: [0, 0.5] }), transform: lightAt.getTranslateTransform() }} /> : null}
    {blooms ? press === 'Glow'
      ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: design.radius, borderWidth: 2, borderColor: colors.accent, boxShadow: `0px 0px 18px 4px ${colors.accent}, inset 0px 0px 22px 2px ${colors.accent}`, opacity: bloom.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 1, 0] }) }]} />
      : <Animated.View pointerEvents="none" style={{ position: 'absolute', width: 160, height: 160, borderRadius: 80, ...bloomAt, ...(ring ? { borderWidth: 5, borderColor: colors.accent } : { backgroundColor: colors.accent }), opacity: bloom.interpolate({ inputRange: [0, 1], outputRange: [ring ? 0.9 : 0.35, 0] }), transform: [{ scale: bloom.interpolate({ inputRange: [0, 1], outputRange: [0.1, ring ? 1.5 : 1.6] }) }] }} /> : null}
    {children}
  </AnimatedPressable>;
}

function controlIcon(button: DeckButton, playback: PlaybackState, muted?: boolean, micMuted?: boolean) {
  const { action } = button;
  if (button.icon !== 'auto' && !button.appIconData) return shortcutIcons[button.icon] ?? Command;
  if (action.type === 'media') {
    const media: Record<DeckMediaCommand, typeof Command> = {
      previous_track: SkipBack,
      play_pause: playback === 'playing' ? Pause : Play,
      next_track: SkipForward,
      volume_down: Volume1,
      volume_up: Volume2,
      // Shows the sound's state when the PC reports it; a speaker with no waves while it is on.
      mute: muted === false ? Volume : VolumeX,
    };
    return media[action.command];
  }
  if (action.type === 'system' && action.command === 'mic_mute') return micMuted === false ? Mic : MicOff;
  if (action.type === 'launch_app') return AppWindow;
  if (action.type === 'launch_file') return File;
  if (action.type === 'launch_folder') return FolderOpen;
  if (action.type === 'run_script') return File;
  if (action.type === 'plugin_action') return Package;
  if (action.type === 'sequence') return ListOrdered;
  if (action.type === 'macro') return Clapperboard;
  if (action.type === 'select_profile') return Layers2;
  if (action.type === 'select_page') return PanelsTopLeft;
  if (action.type === 'open_folder') return FolderClosed;
  if (action.type === 'type_text') return TextCursorInput;
  if (action.type === 'open_url') return Globe;
  return Keyboard;
}

function PluginTextWidget({ widget, immersive = false }: { widget: Extract<DeckWidget, { type: 'plugin' }>; immersive?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const title = widget.values.title?.trim() ?? '';
  const body = widget.values.body?.trim() ?? '';
  const contentHeight = Math.max(20, (size.height || 84) - 12);
  const charsPerLine = Math.max(8, Math.floor((size.width || 92) / 8));
  const titleLines = title ? Math.min(2, Math.ceil(title.length / charsPerLine)) : 0;
  const bodyLines = body ? Math.min(6, Math.ceil(body.length / charsPerLine)) : 0;
  const lineHeight = Math.max(9, (contentHeight - (titleLines && bodyLines ? 4 : 0)) / Math.max(1, titleLines + bodyLines));
  const titleSize = Math.max(8, Math.min(24, (size.width || 92) * 0.09, lineHeight / 1.12));
  const bodySize = Math.max(7, Math.min(17, (size.width || 92) * 0.065, lineHeight / 1.2));
  if (widget.renderType !== 'text') return <View style={styles.pluginWidgetContent}><Package size={20} color={colors.muted} /><Text style={styles.pluginWidgetUnavailable}>Widget unavailable</Text></View>;
  return <View onLayout={(event) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((current) => Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1 ? current : { width, height });
  }} style={[styles.pluginWidgetContent, immersive && styles.immersivePluginWidgetContent]}>
    {title ? <Text allowFontScaling={false} numberOfLines={2} adjustsFontSizeToFit style={[styles.pluginWidgetTitle, { fontSize: titleSize, lineHeight: titleSize * 1.12 }]}>{title}</Text> : null}
    {body ? <Text allowFontScaling={false} numberOfLines={immersive ? 4 : 6} adjustsFontSizeToFit style={[styles.pluginWidgetBody, { fontSize: bodySize, lineHeight: bodySize * 1.2 }]}>{body}</Text> : null}
    {!title && !body ? <Text style={styles.pluginWidgetUnavailable}>Text widget</Text> : null}
  </View>;
}

function mediaTimeLabel(milliseconds: number | undefined) {
  if (milliseconds === undefined || !Number.isFinite(milliseconds) || milliseconds < 0) return '--:--';
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const clampUnit = (value: number) => Math.max(0, Math.min(1, value));

type ScrubBarProps = {
  value: number;
  disabled: boolean;
  height: number;
  trackHeight: number;
  knobSize: number;
  alwaysShowKnob?: boolean;
  hitSlop?: { top: number; bottom: number };
  accessibilityLabel: string;
  accessibilityValue: { min: number; max: number; now: number };
  accessibilityStep: number;
  onScrub?: (value: number) => void;
  onCommit: (value: number) => boolean;
};

// A bar you press and drag along; values are 0–1. Once it has the touch it refuses to hand it
// over, so the widget page swipe and the portrait scroll view can't cancel a scrub halfway.
function ScrubBar({ value, disabled, height, trackHeight, knobSize, alwaysShowKnob = false, hitSlop, accessibilityLabel, accessibilityValue, accessibilityStep, onScrub, onCommit }: ScrubBarProps) {
  const styles = useStyles(makeStyles);
  const [width, setWidth] = useState(1);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; value: number } | null>(null);
  // The responder is created once, so it reads the latest props through this ref.
  const latest = useRef({ width, disabled, onScrub, onCommit });
  useEffect(() => {
    latest.current = { width, disabled, onScrub, onCommit };
  });
  // After a release, keep showing the chosen value until the PC reports it (or 1.5 s pass).
  useEffect(() => {
    if (dragging || dragValue === null) return;
    const timeout = setTimeout(() => setDragValue(null), 1500);
    return () => clearTimeout(timeout);
  }, [dragValue, dragging]);
  // PanResponder calls these after render, when the refs hold the live gesture and props.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    const update = (next: number) => {
      if (!drag.current) return;
      drag.current.value = next;
      setDragValue(next);
      latest.current.onScrub?.(next);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => !latest.current.disabled,
      onMoveShouldSetPanResponder: () => !latest.current.disabled,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (event) => {
        const startX = event.nativeEvent.locationX;
        drag.current = { startX, value: 0 };
        setDragging(true);
        update(clampUnit(startX / latest.current.width));
      },
      // Track the finger from where it landed plus how far it moved; locationX alone jumps
      // when the finger slides over another view or off the bar.
      onPanResponderMove: (_, gesture) => {
        if (drag.current) update(clampUnit((drag.current.startX + gesture.dx) / latest.current.width));
      },
      onPanResponderRelease: () => {
        const finished = drag.current;
        drag.current = null;
        setDragging(false);
        if (finished && !latest.current.onCommit(finished.value)) setDragValue(null);
      },
      onPanResponderTerminate: () => {
        drag.current = null;
        setDragging(false);
        setDragValue(null);
      },
    });
  });
  const shown = dragValue !== null && (dragging || Math.abs(dragValue - value) >= 0.01) ? dragValue : value;
  const rail = dragging ? trackHeight * 1.8 : trackHeight;
  return <View accessibilityRole="adjustable" accessibilityLabel={accessibilityLabel} accessibilityValue={accessibilityValue} accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={(event) => {
    setDragValue(null);
    onCommit(clampUnit(value + (event.nativeEvent.actionName === 'increment' ? accessibilityStep : -accessibilityStep)));
  }} hitSlop={hitSlop} onLayout={(event) => setWidth(Math.max(1, event.nativeEvent.layout.width))} {...responder.panHandlers} style={[styles.scrubBar, { height }]}>
    <View pointerEvents="none" style={[styles.scrubRail, { height: rail, borderRadius: rail / 2 }]}><View style={[styles.scrubFill, { width: `${shown * 100}%` }]} /></View>
    {alwaysShowKnob || dragging ? <View pointerEvents="none" style={[styles.scrubKnob, { left: `${shown * 100}%`, width: knobSize, height: knobSize, marginLeft: -knobSize / 2, borderRadius: knobSize / 2 }]} /> : null}
  </View>;
}

function SystemVolumeSlider({ value, disabled, height, controlSize, labelSize, onChange, onInteract, onClose }: { value?: number; disabled: boolean; height: number; controlSize: number; labelSize: number; onChange: (value: number) => boolean; onInteract: () => void; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const lastSent = useRef(0);
  return <View style={[styles.nowPlayingVolume, { height, gap: controlSize * 0.3 }, disabled && styles.nowPlayingVolumeDisabled]}>
    <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Hide volume" style={[styles.nowPlayingControl, styles.nowPlayingVolumeClose, { width: controlSize, height: controlSize }]}>
      <Volume2 size={controlSize * 0.5} color={colors.blue} strokeWidth={1.8} />
    </Pressable>
    <View style={styles.nowPlayingVolumeTrack}><ScrubBar value={(value ?? 0) / 100} disabled={disabled} height={height} trackHeight={5} knobSize={Math.max(12, height * 0.36)} alwaysShowKnob accessibilityLabel="System volume" accessibilityValue={{ min: 0, max: 100, now: Math.round((scrubValue ?? (value ?? 0) / 100) * 100) }} accessibilityStep={0.05} onScrub={(next) => {
      setScrubValue(next);
      onInteract();
      // Live volume while scrubbing, at most every 100 ms; the release always sends the final value.
      const now = Date.now();
      if (now - lastSent.current >= 100) {
        lastSent.current = now;
        onChange(Math.round(next * 100));
      }
    }} onCommit={(next) => {
      setScrubValue(null);
      onInteract();
      return onChange(Math.round(next * 100));
    }} /></View>
    <Text allowFontScaling={false} style={[styles.nowPlayingVolumeLabel, { fontSize: labelSize, minWidth: labelSize * 3.4 }]}>{value === undefined ? '—' : `${Math.round(scrubValue !== null ? scrubValue * 100 : value)}%`}</Text>
  </View>;
}

// The PC sends the play position when it changes (play/pause, seek, track) and as a correction every
// ~10 s; in between, this counts it forward locally, re-rendering only Now Playing once a second.
function useLivePosition(media: SystemMediaState) {
  const playing = media.playbackState === 'playing';
  // A clock that only the timer moves; each report carries its own arrival time (receivedAt).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!playing) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [playing]);
  // Right after a report `now` can be older than it; livePositionMs then shows the report as is.
  return livePositionMs(media, now);
}

function NowPlayingWidget({ media, face, connected, sendCommand, sendVolume, seekMedia, source }: { media: SystemMediaState; face?: string; connected: boolean; sendCommand: (command: DeckMediaCommand) => boolean; sendVolume: (volumePercent: number) => boolean; seekMedia: (positionMs: number) => boolean; source?: { players: PlayersState | null; multiple: boolean; interactive: boolean; onPress: () => void } }) {
  const { colors, look } = useTheme();
  const styles = useStyles(makeStyles);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scrubPosition, setScrubPosition] = useState<number | null>(null);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const volumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Every size decision comes from the shared layout, which the desktop preview also uses.
  const layout = nowPlayingLayout(size.width || 92, size.height || 92);
  const hideVolume = useCallback(() => {
    if (volumeTimer.current) clearTimeout(volumeTimer.current);
    volumeTimer.current = null;
    setVolumeOpen(false);
  }, []);
  // The slider hides after 5 seconds without a touch; each interaction restarts the countdown.
  const keepVolumeOpen = useCallback(() => {
    if (volumeTimer.current) clearTimeout(volumeTimer.current);
    volumeTimer.current = setTimeout(hideVolume, 5000);
  }, [hideVolume]);
  useEffect(() => () => {
    if (volumeTimer.current) clearTimeout(volumeTimer.current);
  }, []);
  // Who is playing: the player the PC says the controls follow, else the app named in the media state.
  const controlled = source?.players?.players.find((player) => player.id === source.players?.controlling);
  const sourceName = controlled?.name ?? media.sourceName;
  const sourceInfo = source && sourceName ? { name: sourceName, color: playerColor(controlled?.id ?? media.sourceAppId ?? sourceName) } : null;
  const on = (row: NowPlayingRow) => layout.show.includes(row);
  const cover = face === 'cover' && !!media.artworkDataUrl;
  const stacked = layout.mode !== 'row';
  const share = useContext(WidgetFill);
  const textAlign = stacked ? 'center' : 'left';
  const hasTrack = Boolean(media.title || media.artist || media.album);
  const supportingText = media.artist || media.album || (media.playbackState === 'unavailable' ? 'Waiting for media' : media.playbackState === 'paused' ? 'Paused' : 'System media');
  const duration = media.durationMs && media.durationMs > 0 ? media.durationMs : 0;
  const livePosition = useLivePosition(media);
  const currentPosition = duration ? Math.max(0, Math.min(duration, livePosition)) : livePosition;
  const progress = duration ? currentPosition / duration : 0;
  const canSeek = connected && Boolean(media.canSeek) && duration > 0;
  const artRadius = Math.max(5, layout.artSize * 0.13);
  const controlItems: { command: DeckMediaCommand; icon: typeof SkipBack; label: string; prominent?: boolean }[] = [
    { command: 'previous_track', icon: SkipBack, label: 'Previous track' },
    { command: 'play_pause', icon: media.playbackState === 'playing' ? Pause : Play, label: media.playbackState === 'playing' ? 'Pause' : 'Play', prominent: true },
    { command: 'next_track', icon: SkipForward, label: 'Next track' },
  ];
  return <View onLayout={(event) => {
    const { width: nextWidth, height: nextHeight } = event.nativeEvent.layout;
    setSize((current) => Math.abs(current.width - nextWidth) < 1 && Math.abs(current.height - nextHeight) < 1 ? current : { width: nextWidth, height: nextHeight });
  }} style={styles.nowPlayingWidget}>
    {media.artworkDataUrl ? <>
      <View pointerEvents="none" style={[styles.nowPlayingBackdropFrame, cover ? null : { opacity: share }]}><Image source={{ uri: media.artworkDataUrl }} style={[styles.nowPlayingBackdrop, cover && { opacity: 1 }]} blurRadius={cover ? 0 : 24} resizeMode="cover" /></View>
      <View pointerEvents="none" style={[styles.nowPlayingBackdropTint, { opacity: share }]} />
    </> : null}
    {sourceInfo && size.width >= 150 && size.height >= 90 ? <View pointerEvents="box-none" style={styles.sourceChipWrap}><SourceChip name={sourceInfo.name} color={sourceInfo.color} multiple={source?.multiple ?? false} interactive={source?.interactive ?? false} onPress={source!.onPress} /></View> : null}
    <View style={[styles.nowPlayingContent, { flexDirection: stacked ? 'column' : 'row', padding: layout.padding, gap: layout.gap }, cover && { justifyContent: 'flex-end' }]}>
      {cover || face === 'minimal' ? null : look === 'faceplate' && (!face || face === 'standard') && hasTrack ? <DotTime text={mediaTimeLabel(scrubPosition ?? currentPosition)} color={colors.accent} size={layout.artSize * 0.55} maxWidth={layout.artSize} /> : face === 'vinyl' ? <Vinyl size={layout.artSize} art={media.artworkDataUrl} spinning={media.playbackState === 'playing'} /> : media.artworkDataUrl ? <Image source={{ uri: media.artworkDataUrl }} style={[styles.nowPlayingArtwork, { width: layout.artSize, height: layout.artSize, borderRadius: artRadius }]} resizeMode="cover" /> : <View style={[styles.nowPlayingFallback, { width: layout.artSize, height: layout.artSize, borderRadius: artRadius }]}><Music size={Math.max(12, layout.artSize * 0.43)} color={colors.blue} strokeWidth={1.7} /></View>}
      <View style={[styles.nowPlayingColumn, cover || stacked ? styles.nowPlayingColumnStacked : styles.nowPlayingColumnRow, { gap: layout.gap }, cover && styles.nowPlayingOver]}>
        <Text allowFontScaling={false} numberOfLines={1} style={[styles.nowPlayingTitle, { fontSize: layout.titleSize, lineHeight: layout.titleSize * 1.25, textAlign }]}>{hasTrack ? own(media.title || media.artist || media.album) : 'No media'}</Text>
        {on('detail') ? <Text allowFontScaling={false} numberOfLines={1} style={[styles.nowPlayingDetail, { fontSize: layout.detailSize, lineHeight: layout.detailSize * 1.3, textAlign }]}>{own(supportingText)}</Text> : null}
        {on('album') && media.album && media.album !== supportingText ? <Text allowFontScaling={false} numberOfLines={1} style={[styles.nowPlayingAlbum, { fontSize: layout.detailSize, lineHeight: layout.detailSize * 1.3, textAlign }]}>{own(media.album)}</Text> : null}
        {on('progress') ? canSeek
          // Seeks once on release; the time label follows the finger while dragging.
          ? <ScrubBar value={progress} disabled={false} height={layout.barHeight + 2} trackHeight={layout.barHeight} knobSize={Math.max(12, layout.barHeight * 3)} hitSlop={{ top: 12, bottom: 12 }} accessibilityLabel="Playback position" accessibilityValue={{ min: 0, max: Math.round(duration / 1000), now: Math.round((scrubPosition ?? currentPosition) / 1000) }} accessibilityStep={Math.min(1, 10_000 / duration)} onScrub={(next) => setScrubPosition(next * duration)} onCommit={(next) => {
            setScrubPosition(null);
            return seekMedia(next * duration);
          }} />
          : <View style={[styles.nowPlayingProgressRow, { height: layout.barHeight + 2 }]}><View style={[styles.nowPlayingProgressTrack, { height: layout.barHeight }]}><View style={[styles.nowPlayingProgress, { width: `${progress * 100}%` }]} /></View></View> : null}
        {on('times') && duration > 0 ? <View style={styles.nowPlayingTimeLabels}>
          <Text allowFontScaling={false} style={[styles.nowPlayingTimeLabel, { fontSize: layout.timeSize, lineHeight: layout.timeSize * 1.3 }]}>{mediaTimeLabel(scrubPosition ?? currentPosition)}</Text>
          <Text allowFontScaling={false} style={[styles.nowPlayingTimeLabel, { fontSize: layout.timeSize, lineHeight: layout.timeSize * 1.3 }]}>{mediaTimeLabel(duration)}</Text>
        </View> : null}
        {on('controls') ? volumeOpen && layout.volumeButton
          ? <SystemVolumeSlider value={media.volumePercent} disabled={!connected || media.volumePercent === undefined} height={layout.primaryControlSize} controlSize={layout.controlSize} labelSize={layout.timeSize * 1.1} onChange={sendVolume} onInteract={keepVolumeOpen} onClose={hideVolume} />
          : <View style={[styles.nowPlayingControls, { height: layout.primaryControlSize, gap: layout.gap * 1.3 }]}>
            {controlItems.map(({ command, icon: Icon, label, prominent }) => {
              const box = prominent ? layout.primaryControlSize : layout.controlSize;
              return <Pressable key={command} onPress={() => sendCommand(command)} disabled={!connected} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.nowPlayingControl, prominent && styles.nowPlayingPrimaryControl, { width: box, height: box }, pressed && connected && styles.nowPlayingControlPressed, !connected && styles.nowPlayingControlDisabled]}>
                <Icon size={box * (prominent ? 0.55 : 0.5)} color={prominent ? colors.text : colors.muted} strokeWidth={1.8} />
              </Pressable>;
            })}
            {layout.volumeButton ? <Pressable onPress={() => { setVolumeOpen(true); keepVolumeOpen(); }} disabled={!connected} accessibilityRole="button" accessibilityLabel="Volume" style={({ pressed }) => [styles.nowPlayingControl, { width: layout.controlSize, height: layout.controlSize }, pressed && connected && styles.nowPlayingControlPressed, !connected && styles.nowPlayingControlDisabled]}>
              <Volume2 size={layout.controlSize * 0.5} color={colors.muted} strokeWidth={1.8} />
            </Pressable> : null}
          </View> : null}
      </View>
    </View>
  </View>;
}

// These subscribe to media state directly, so a position update re-renders them and nothing else.
function LiveNowPlaying(props: Omit<Parameters<typeof NowPlayingWidget>[0], 'media'>) {
  countRender('nowPlaying');
  return <NowPlayingWidget media={useMediaState()} {...props} />;
}
function LiveLyrics(props: Omit<Parameters<typeof LyricsWidget>[0], 'media'>) {
  countRender('lyrics');
  return <LyricsWidget media={useMediaState()} {...props} />;
}

// A row of pill buttons, scrolled so the selected one is in view (profiles and pages can be many).
function ChipRow({ label, items, selectedId, onSelect }: { label: string; items: { id: string; name: string }[]; selectedId?: string; onSelect: (id: string) => void }) {
  const styles = useStyles(makeStyles);
  const scroller = useRef<ScrollView>(null);
  const positions = useRef(new Map<string, number>());
  useEffect(() => {
    const x = selectedId ? positions.current.get(selectedId) : undefined;
    if (x !== undefined) scroller.current?.scrollTo({ x: Math.max(0, x - 18), animated: true });
  }, [selectedId]);
  return <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} style={styles.pageTabsScroll} contentContainerStyle={styles.pageTabs} accessibilityLabel={label}>
    {items.map((item) => <Pressable key={item.id} style={[styles.pageTab, item.id === selectedId && styles.pageTabActive]} onLayout={(event) => { positions.current.set(item.id, event.nativeEvent.layout.x); }} onPress={() => onSelect(item.id)} accessibilityRole="button" accessibilityLabel={`${label} ${item.name}`} accessibilityState={{ selected: item.id === selectedId }}>
      <Text style={[styles.pageTabText, item.id === selectedId && styles.pageTabTextActive]} numberOfLines={1}>{item.name}</Text>
    </Pressable>)}
  </ScrollView>;
}

export default function DeckScreen() {
  const { colors, scheme, look, key: design } = useTheme();
  const { keyOpacity, keyBorders, widgetBorders, iconStyle, image, imageOpacity, gradient, gradientFrom, gradientTo } = useWallpaperSettings();
  const tones = useTones(look === 'signal' ? null : image);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const short = useWindowDimensions().height < 500;
  // A key's surface in the chosen look; Bento deals its saturated blocks out to the keys in turn.
  const keySurface = (order: number, dock = false, plate = false) => {
    const tile = tileAt(design.tiles, order);
    // Immersive mode: frosted squircle plates with a lit top edge, an accent LED and a label under the icon.
    if (plate) return { ink: design.ink, style: { borderRadius: 28, borderWidth: 1, borderColor: colors.glassBorder, backgroundColor: fade(colors.panel, keyOpacity), boxShadow: `inset 0px 1px 0px ${colors.glassBorder}`, overflow: 'hidden' as const } };
    // The Dock look's own keys are bare icons on the backdrop, no key box.
    if (dock) return { ink: design.ink, style: { borderRadius: design.radius, borderWidth: 0, backgroundColor: 'transparent' } };
    return {
      ink: tile?.[1] ?? design.ink,
      style: { borderRadius: design.radius, borderWidth: design.borderWidth, borderColor: design.border, backgroundColor: tile?.[0] ?? fade(design.bg, keyOpacity), boxShadow: design.shadow, overflow: design.touchLight ? 'hidden' as const : undefined },
    };
  };
  // Icons the PC saved as SVG are drawn in the dark deck's light ink; give them the key's ink.
  const svgInk = (svg: string, ink: string) => (look === 'classic' ? inkIcon(svg, scheme) : inkIconAs(svg, ink));
  const styles = useStyles(makeStyles);
  countRender('deck');
  const router = useRouter();
  const isFocused = useIsFocused();
  const setTabBarHidden = useContext(TabBarHiddenContext);
  const { connection, status, playbackState, actionError, deckConfig, independentNavigation, selectedProfileId, selectedPageId, sendButton, editButton, sendMediaCommand, sendSystemVolume, sendBrightness, sendAppVolume, requestLevel, sendLevel, toggleMute, seekMedia, selectPage, selectProfile, reportWidgetSurface, setSmartDock, addTemplate, listWindows, busyButtons } = usePcConnection();
  const [feedback, setFeedback] = useState('');
  const [immersive, setImmersive] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [showImmersiveTools, setShowImmersiveTools] = useState(false);
  const [immersiveSize, setImmersiveSize] = useState({ width: 0, height: 0 });
  // The folder open on each page, by `profile:page`. Folders open and close on this phone only.
  const [openFolders, setOpenFolders] = useState<Record<string, string>>({});
  const [regularGridWidth, setRegularGridWidth] = useState(0);
  const [regularGridHeight, setRegularGridHeight] = useState(0);
  // Where the grid sits on screen, for judging what is behind each tile.
  const deckRow = useRef<View>(null);
  const inRow = useRef({ area: { x: 0, y: 0 }, page: { x: 0, y: 0 } });
  const [gridAt, setGridAt] = useState({ x: 14, y: 120 });
  // Android measures an animated view where its last animation started, so measure the still row and add the layout inside it.
  const placeGrid = () => deckRow.current?.measureInWindow((rowX, rowY) => {
    const { area, page } = inRow.current, x = rowX + area.x + page.x, y = rowY + area.y + page.y;
    if (Number.isFinite(y)) setGridAt((current) => Math.abs(current.x - x) + Math.abs(current.y - y) < 1 ? current : { x, y });
  });
  // The deck fills the screen down to the dock (or the edge, beside a rail): no breathing room under it.
  const bottomClearance = useTabBarClearance(0);
  const window = useWindowDimensions();
  // How bright the backdrop is under a part of the screen (fractions of it), 0 to 1.
  const brightnessAt = (x: number, y: number, width: number, height: number) => {
    const ground = gradientFrom && look !== 'signal' ? (greyOf(gradientFrom) + greyOf(gradientTo || gradientFrom)) / 2 : greyOf(colors.bg);
    if (!tones) return ground;
    const picture = toneUnder(tones, window.width / window.height, x, y, width, height) * imageOpacity + ground * (1 - imageOpacity);
    return picture * (1 - gradient) + ground * gradient;
  };
  // The header, page names and borderless keys sit straight on the backdrop, so they take the ink that reads there.
  const headInk = inkOver(brightnessAt(0, 0, 1, 0.14), 0, colors.bg, colors.text);
  const head = useTheme(headInk).colors;
  const headStyles = useMemo(() => makeStyles(head), [head]);
  // Sideways there is no height to spare, so the rail stands beside the card instead of under it.
  const wide = window.width > window.height;
  const mediaSource = useMediaSource();
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const immersiveToolsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeProfile = deckConfig?.profiles.find((profile) => profile.id === (independentNavigation ? selectedProfileId : deckConfig.activeProfileId));
  const activePage = activeProfile?.pages.find((page) => page.id === (independentNavigation ? selectedPageId : activeProfile.activePageId));
  // Smart dock: a page the PC chose stays lit, and the resting screen stands in while the PC is off.
  const power = useDeckScreenPower({ smartPage: !!deckConfig?.smartDock && !!activePage?.moment, pcGone: !!deckConfig?.smartDock && status !== 'connected' });
  const activePageIndex = activeProfile?.pages.findIndex((page) => page.id === activePage?.id) ?? -1;
  const pageKey = `${activeProfile?.id}:${activePage?.id}`;
  const folder = activePage?.folders.find((entry) => entry.id === openFolders[pageKey]);
  // What is drawn: the open folder, else the page.
  const surface = folder ?? activePage;
  const openFolder = (folderId: string) => setOpenFolders((current) => ({ ...current, [pageKey]: folderId }));
  const closeFolder = useCallback(() => setOpenFolders((current) => { const { [pageKey]: _closed, ...rest } = current; return rest; }), [pageKey]);

  useEffect(() => () => {
    if (feedbackTimer.current) {
      clearTimeout(feedbackTimer.current);
      feedbackTimer.current = null;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const setOrientation = async () => {
      try {
        // Full screen keeps the Orientation setting: portrait gives a tall deck, landscape a wide one.
        await lockOrientation();
      } catch {
        if (alive && immersive) {
          setImmersive(false);
          setFeedback('Full screen is unavailable on this device');
        }
      }
    };
    void setOrientation();
    return () => { alive = false; };
  }, [immersive]);

  useEffect(() => {
    setTabBarHidden(immersive || power.resting);
    return () => setTabBarHidden(false);
  }, [immersive, power.resting, setTabBarHidden]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    NavigationBar.setHidden(immersive);
    return () => NavigationBar.setHidden(false);
  }, [immersive]);

  // Android's back button closes an open folder before it does anything else.
  useEffect(() => {
    if (!folder || immersive || !isFocused) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { closeFolder(); return true; });
    return () => subscription.remove();
  }, [folder, immersive, isFocused, closeFolder]);

  useEffect(() => {
    if (!immersive) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setImmersive(false);
      setShowImmersiveTools(false);
      return true;
    });
    return () => subscription.remove();
  }, [immersive]);

  useEffect(() => () => {
    if (immersiveToolsTimer.current) clearTimeout(immersiveToolsTimer.current);
    void lockOrientation();
  }, []);

  const revealImmersiveTools = () => {
    setShowImmersiveTools(true);
    if (immersiveToolsTimer.current) clearTimeout(immersiveToolsTimer.current);
    immersiveToolsTimer.current = setTimeout(() => {
      immersiveToolsTimer.current = null;
      setShowImmersiveTools(false);
    }, 2800);
  };

  // Pinching the deck shows every page at once.
  const fingers = useRef<FingerControl | null>(null);
  const pinch = usePageOverview(!folder && !editing && (activeProfile?.pages.length ?? 0) > 0, fingers);
  // Full screen: sideways moves between pages, up and down between profiles.
  const bigPage = usePageTurn({
    id: immersive ? folder?.id ?? activePage?.id ?? '' : '', index: activePageIndex, count: activeProfile?.pages.length ?? 0, enabled: immersive && !folder, from: 24,
    onChange: (at) => { const page = activeProfile?.pages[at]; if (page) void selectPage(page.id); },
    onUpright: (by) => {
      const profiles = deckConfig?.profiles ?? [];
      const at = profiles.findIndex((profile) => profile.id === activeProfile?.id);
      if (profiles.length > 1 && at >= 0) void selectProfile(profiles[(at + by + profiles.length) % profiles.length].id);
    },
  });
  const connected = status === 'connected';
  const isPlaying = playbackState === 'playing';
  const muted = useSystemMuted();
  // A Mute mic key shows whether the mic is muted; the PC is asked while one is on the page.
  const hasMicKey = !!surface?.buttons.some((button) => button.action.type === 'system' && button.action.command === 'mic_mute');
  const [micMuted, setMicMuted] = useState<boolean | undefined>(undefined);
  const [micCheck, setMicCheck] = useState(0);
  const gestures = usePhoneShortcuts(isFocused && connected, sendMediaCommand, {
    fullscreen: () => { setShowImmersiveTools(false); setImmersive((on) => !on); }, pages: () => pinch.open(), rest: power.rest,
  });
  useEffect(() => { fingers.current = gestures; });
  const { tapEmpty } = gestures;
  const openApps = useOpenApps(deckConfig, status === 'connected', listWindows);
  useEffect(() => {
    if (!connected || !hasMicKey) return;
    let live = true;
    const read = () => { void requestLevel('mic').then((reply) => { if (live) setMicMuted(reply.muted); }).catch(() => {}); };
    const first = setTimeout(read, micCheck ? 250 : 0);
    const timer = setInterval(read, 4000);
    return () => { live = false; clearTimeout(first); clearInterval(timer); };
  }, [connected, hasMicKey, requestLevel, micCheck]);
  const columns = surface?.columns ?? 3;
  const rows = surface?.rows ?? 2;
  const occupied = surface ? surfaceOccupancy(surface) : new Map<number, SurfaceItem>();
  const hasItems = occupied.size > 0;
  const regularGap = 9;
  // Keys share the card's height, so a page fits without scrolling on any phone, tablet or rotation;
  // below 54 px a key gets too small to hit, and the card scrolls instead.
  const fitCellHeight = regularGridHeight > 0 ? (regularGridHeight - regularGap * (rows - 1)) / rows : 100;
  const regularCellHeight = Math.min(150, Math.max(54, fitCellHeight));
  const [pins, togglePin] = usePins(activeProfile?.id);
  const profileButtons = activeProfile?.pages.flatMap((page) => [...page.buttons, ...page.folders.flatMap((entry) => entry.buttons)]) ?? [];
  const pinnedButtons = pins.flatMap((id) => profileButtons.filter((button) => button.id === id && button.action.type !== 'open_folder'));
  const regularCellWidth = Math.max(0, (regularGridWidth - regularGap * (Math.max(1, columns) - 1)) / Math.max(1, columns));
  const immersiveGap = 10;
  const immersiveAvailableHeight = Math.max(0, immersiveSize.height - 24);
  const immersiveCellWidth = Math.max(0, (immersiveSize.width - 24 - immersiveGap * (columns - 1)) / columns);
  const immersiveCellHeight = Math.max(1, (immersiveAvailableHeight - 24 - immersiveGap * (rows - 1)) / rows);
  const immersiveIconSize = Math.min(64, Math.max(26, Math.min(immersiveCellHeight, immersiveCellWidth) * (immersiveCellHeight >= 84 ? 0.4 : 0.5)));
  const immersiveSurfaceWidth = immersiveSize.width - 24;
  const immersiveSurfaceHeight = immersiveAvailableHeight - 24;
  // Reported for every page, widgets or not: the desktop draws its preview in the same shape and orientation.
  const portrait = !wide;
  useEffect(() => {
    if (immersive) {
      if (immersiveSurfaceWidth > 0 && immersiveSurfaceHeight > 0) reportWidgetSurface({ width: immersiveSurfaceWidth, height: immersiveSurfaceHeight, gap: immersiveGap, inset: widgetKeyInset, fixedRowHeight: null, portrait });
    } else if (regularGridWidth > 0) {
      reportWidgetSurface({ width: regularGridWidth, height: 0, gap: regularGap, inset: widgetKeyInset, fixedRowHeight: regularCellHeight, portrait });
    }
  }, [immersive, immersiveSurfaceHeight, immersiveSurfaceWidth, reportWidgetSurface, regularGridWidth, regularCellHeight, portrait]);
  const actionErrorText = actionError === 'accessibility_permission_required' ? 'Allow Open Dock in Mac Accessibility settings'
    : actionError === 'app_launch_failed' ? 'PC could not launch this app. Check its target path'
    : actionError === 'stale_revision' ? 'Deck changed. Wait for sync, then try again'
    : actionError === 'unknown_button' ? 'Button is out of date. Refresh the deck and try again'
    : actionError ? 'PC could not perform control' : '';

  const press = (button: DeckButton, label: string, longPress = false) => {
    if (button.action.type === 'open_folder') {
      openFolder(button.action.folderId);
      return;
    }
    if (!connected && status !== 'connecting') {
      router.push('/connect');
      return;
    }
    if (sendButton(button.id, longPress)) {
      if (button.action.type === 'system' && button.action.command === 'mic_mute') setMicCheck((count) => count + 1);
      setFeedback(connected ? `${label} sent` : `${label} waits for your PC`);
      if (feedbackTimer.current) {
        clearTimeout(feedbackTimer.current);
      }
      feedbackTimer.current = setTimeout(() => {
        feedbackTimer.current = null;
        setFeedback('');
      }, 1600);
    } else {
      setFeedback('PC connection lost');
    }
  };

  const enterImmersive = () => setImmersive(true);

  // The pet lives in the web layer, which ignores touches; its native tile passes every finger on to it.
  const petTouches = (id: string) => {
    const send = (kind: WidgetTouch['kind']) => (event: GestureResponderEvent) => sendWidgetTouch({ id, kind, x: event.nativeEvent.locationX - widgetKeyInset, y: event.nativeEvent.locationY - widgetKeyInset });
    return { onTouchStart: send('down'), onTouchMove: send('move'), onTouchEnd: send('up'), onTouchCancel: send('cancel') };
  };

  // Items stay in the middle of the grid when a whole edge row or column is empty; editing keeps the real grid.
  const centred = surface && !editing ? centeringShift(surface) : { rows: 0, columns: 0 };
  // A page too tall to fit scrolls, so centring it would only push keys below the fold.
  const shift = !immersive && fitCellHeight < 54 ? { ...centred, rows: 0 } : centred;
  const keyDrag = useKeyDrag({
    enabled: editing && !immersive && !folder && connected && fitCellHeight >= 54,
    at: gridAt,
    place: placeGrid,
    grid: { rows, columns, cellWidth: regularCellWidth, cellHeight: regularCellHeight, gap: regularGap },
    buttonAt: (row, column) => { const item = occupied.get(row * columns + column); return item?.type === 'button' ? item.button : null; },
    pageId: activePage?.id,
    pageName: (id) => activeProfile?.pages.find((page) => page.id === id)?.name ?? '',
    onDrop: (button, to) => {
      if (!activePage) return;
      void editButton({ pageId: activePage.id, moveId: button.id, ...('page' in to ? { moveTo: to.page } : { moveTo: activePage.id, moveCell: to.cell }) })
        .then((error) => error && Alert.alert('That key did not move', error));
    },
  });
  const cellFrame = (row: number, column: number, rowSpan = 1, columnSpan = 1, cellWidth = regularCellWidth, cellHeight = regularCellHeight, gap = regularGap, inset = 0, offsetY = 0, by = shift) => ({
    position: 'absolute' as const,
    left: inset + (column + by.columns) * (cellWidth + gap),
    top: offsetY + inset + (row + by.rows) * (cellHeight + gap),
    width: cellWidth * columnSpan + gap * (columnSpan - 1),
    height: cellHeight * rowSpan + gap * (rowSpan - 1),
  });

  // shortcut: ignores how far a page too tall for the screen is scrolled; add the scroll offset if ink ever looks wrong there.
  const behindTile = (box: { left: number; top: number; width: number; height: number }) => {
    const offset = immersive ? { x: 0, y: 12 } : gridAt;
    return brightnessAt((offset.x + box.left) / window.width, (offset.y + box.top) / window.height, box.width / window.width, box.height / window.height);
  };

  // How a widget's tile is painted, and how what is on it should look: `share` is how solid the tile is, `panel` its
  // colour, `ink` the light or dark drawing it needs when its own would not read on the backdrop behind it.
  const widgetTile = (widget: DeckWidget, box: { left: number; top: number; width: number; height: number }) => {
    const plugin = widget.type === 'plugin';
    // Plugins keep their own colours.
    const worn = plugin ? undefined : lookFinish(look, widget.finish);
    const own = finishColors(worn, colors);
    const base = design.tiles ? { borderRadius: design.radius, borderWidth: 0, backgroundColor: colors.panel } : keySurface(0).style;
    const dressed = { ...base, ...finishTile(worn, colors) };
    const bare = !widgetBorders || widget.borderless === true;
    const asked = plugin ? undefined : widget.opacity;
    const style = {
      ...dressed,
      ...(asked === undefined || asked >= 100 ? null : { backgroundColor: fade(own.panel, asked / 100), borderColor: 'transparent', boxShadow: 'none' }),
      ...(bare ? worn ? { borderWidth: 0, borderBottomWidth: 0, boxShadow: 'none' } : { borderWidth: 0, backgroundColor: 'transparent', boxShadow: 'none' } : null),
    };
    const share = solidity(style.backgroundColor);
    const panel = /^#[0-9a-f]{6}/i.exec(style.backgroundColor)?.[0] ?? own.panel;
    return { worn, style, share, panel, ink: inkOver(behindTile(box), share, panel, own.text), light: greyOf(own.text) < 0.5 };
  };

  // Clock and PC stats widgets are drawn by one WebView layer over the widget area (web-widgets.tsx);
  // their tiles provide only the border and background. Each rectangle is a tile's content area.
  const webWidgets = (frame: (placement: DeckPlacement) => { left: number; top: number; width: number; height: number }, of = surface): WebWidget[] =>
    (of?.widgets ?? []).flatMap((widget): WebWidget[] => {
      if (widget.type !== 'clock' && widget.type !== 'pc_stats' && widget.type !== 'pet') return [];
      const box = frame(widget.placement);
      const { style, share, panel, ink, light } = widgetTile(widget, box);
      const drawn = ink ?? (light ? 'light' : 'dark');
      const edge = style.borderWidth, foot = 'borderBottomWidth' in style ? style.borderBottomWidth ?? edge : edge;
      // A scene keeps its own plate until the Background slider is used.
      const scenic = widget.type === 'clock' && style.backgroundColor !== 'transparent' && (widget.opacity ?? 100) >= 100;
      const dress = {
        opacity: share < 1 ? 0 : 100,
        ...(panel === colors.panel ? null : { panel }), ...(drawn === scheme ? null : { scheme: drawn } as const),
        ...(scenic ? { full: { x: box.left + edge, y: box.top + edge, width: Math.max(1, box.width - 2 * edge), height: Math.max(1, box.height - edge - foot), radius: Math.max(0, style.borderRadius - edge) } } : null),
      };
      const rect = { id: widget.id, ...dress, x: box.left + widgetKeyInset, y: box.top + widgetKeyInset, width: Math.max(1, box.width - 2 * widgetKeyInset), height: Math.max(1, box.height - 2 * widgetKeyInset) };
      return widget.type === 'clock' || widget.type === 'pet'
        ? [{ ...rect, kind: widget.type, face: widget.face, color: widget.color, ...(widget.type === 'pet' ? { pet: widget.pet } : {}) }]
        : [{ ...rect, kind: 'stats', face: widget.face, metric: widget.metric, color: widget.color, gpu: widget.gpu, columns: widget.placement.columnSpan, rows: widget.placement.rowSpan }];
    });

  // Every cell of the grid, buttons and widgets alike. `big` draws it for landscape mode.
  // Not a default written in the parameter list: the body reuses these names, and the compiled code would read them empty.
  const deckBoard = { surface, columns, rows, occupied, shift, width: regularCellWidth, height: regularCellHeight };
  const bigBoard = { ...deckBoard, width: immersiveCellWidth, height: immersiveCellHeight };
  const renderCells = (big: boolean, board = big ? bigBoard : deckBoard) => {
    const { surface, columns, rows, occupied, shift: by } = board;
    const cellWidth = board.width;
    const cellHeight = board.height;
    const gap = big ? immersiveGap : regularGap;
    const inset = big ? 12 : 0;
    const iconSize = big ? immersiveIconSize : design.iconOnly ? Math.min(64, Math.max(28, Math.min(regularCellHeight, regularCellWidth) * 0.46)) : 21;
    const frame = (placement: DeckPlacement) => cellFrame(placement.row, placement.column, placement.rowSpan, placement.columnSpan, cellWidth, cellHeight, gap, inset, 0, by);
    return Array.from({ length: rows * columns }, (_, index) => {
      const row = Math.floor(index / columns);
      const column = index % columns;
      const item = occupied.get(index);
      if (!item) {
        const emptyFrame = cellFrame(row, column, 1, 1, cellWidth, cellHeight, gap, inset, 0, by);
        return big
          ? <Pressable key={`empty-${index}`} onPress={() => { if (!tapEmpty()) revealImmersiveTools(); }} style={[styles.immersiveEmptyKey, emptyFrame]} accessibilityLabel="Empty deck slot. Tap to show deck controls" />
          : editing && activePage
            ? <Pressable key={`empty-${index}`} style={[styles.key, styles.emptyKey, styles.addCell, emptyFrame]} onPress={() => setEditTarget({ pageId: activePage.id, folderId: folder?.id, placement: { row, column, rowSpan: 1, columnSpan: 1 } })} accessibilityRole="button" accessibilityLabel="Add a button here"><Plus size={20} color={colors.muted} /></Pressable>
            : <Pressable key={`empty-${index}`} accessible={false} onPress={tapEmpty} style={[styles.key, styles.emptyKey, emptyFrame]} />;
      }
      if (item.type === 'widget') {
        const placement = item.widget.placement;
        if (placement.row !== row || placement.column !== column) return null;
        const place = frame(placement);
        const { worn, style: tileStyle, share, ink } = widgetTile(item.widget, place);
        return <View key={item.widget.id} {...(item.widget.type === 'pet' ? petTouches(item.widget.id) : {})} style={[big ? styles.immersiveKey : styles.key, styles.clockWidgetKey, place, tileStyle, worn === 'window' && styles.windowTile]}><WidgetFinish.Provider value={worn}><WidgetFill.Provider value={item.widget.type === 'plugin' ? 1 : share}><WidgetInk.Provider value={item.widget.type === 'plugin' ? null : ink}>{'finish' in item.widget ? <FinishDecor finish={item.widget.finish} /> : null}{item.widget.type === 'clock' || item.widget.type === 'pc_stats' || item.widget.type === 'pet' ? null : item.widget.type === 'clipboard' ? <ClipboardWidget connected={connected} focused={isFocused} face={item.widget.face} scroll={item.widget.scroll} color={item.widget.color} immersive={big} /> : item.widget.type === 'wallpaper' ? <WallpaperWidget connected={connected} focused={isFocused} face={item.widget.face} /> : item.widget.type === 'slider' ? <SliderWidget face={item.widget.face} app={item.widget.app} look={item.widget.look} color={item.widget.color} connected={connected} sendVolume={sendSystemVolume} sendBrightness={sendBrightness} sendAppVolume={sendAppVolume} requestLevel={requestLevel} sendLevel={sendLevel} toggleMute={toggleMute} sendMediaCommand={sendMediaCommand} /> : item.widget.type === 'windows' ? <WindowsWidget connected={connected} focused={isFocused} face={item.widget.face} /> : item.widget.type === 'claude' ? <ClaudeWidget connected={connected} face={item.widget.face} /> : item.widget.type === 'audio' ? <AudioWidget connected={connected} focused={isFocused} face={item.widget.face} /> : item.widget.type === 'music' ? <MusicWidget connected={connected} focused={isFocused} face={item.widget.face} /> : item.widget.type === 'info' ? <InfoWidget face={item.widget.face} info={item.widget.info} focused={isFocused} /> : item.widget.type === 'now_playing' ? <LiveNowPlaying face={item.widget.face} connected={connected} sendCommand={sendMediaCommand} sendVolume={sendSystemVolume} seekMedia={seekMedia} source={{ players: mediaSource.players, multiple: mediaSource.multiple, interactive: mediaSource.canSwitch, onPress: mediaSource.openSheet }} /> : item.widget.type === 'lyrics' ? <LiveLyrics connected={connected} focused={isFocused} seekMedia={seekMedia} /> : <PluginTextWidget widget={item.widget} immersive={big} />}</WidgetInk.Provider></WidgetFill.Provider></WidgetFinish.Provider></View>;
      }
      const button = item.button;
      const placement = buttonPlacement(columns, button, surface?.buttons.indexOf(button) ?? 0);
      if (placement.row !== row || placement.column !== column) return null;
      const isFolder = button.action.type === 'open_folder';
      const isMediaKey = button.action.type === 'media' && ['play_pause', 'next_track', 'previous_track'].includes(button.action.command);
      const dynamicPlay = button.icon === 'auto' && button.action.type === 'media' && button.action.command === 'play_pause';
      const label = dynamicPlay ? (isPlaying ? 'Pause' : 'Play') : button.label;
      const Icon = controlIcon(button, playbackState, muted, micMuted);
      const mutedKey = (muted === true && button.action.type === 'media' && button.action.command === 'mute') || (micMuted === true && button.action.type === 'system' && button.action.command === 'mic_mute');
      const order = placement.row * columns + placement.column;
      const bare = !keyBorders || button.borderless === true;
      const surfaceLook = keySurface(order, !!design.iconOnly || bare, big && !bare);
      // Without a key box, a tile look's dark ink would vanish into the background.
      const lit = mutedKey && !bare ? design.lit : undefined;
      const onDrop = bare ? inkOver(behindTile(frame(placement)), 0, colors.bg, colors.text) : null;
      const ink = lit?.[1] ?? (bare ? onDrop ? INK[onDrop] : colors.text : surfaceLook.ink);
      const glyphInk = iconStyle === 'badge' ? colors.onAccent : iconStyle === 'glow' ? colors.accent : ink;
      // A short key (landscape, many rows) shrinks its icon so the name still fits under it.
      const keyHeight = cellHeight * placement.rowSpan;
      const tight = !big && keyHeight < 80;
      const iconBox = tight ? Math.max(18, Math.min(iconSize * 1.7, keyHeight - 24)) : iconSize * 1.7;
      const glyph = tight ? Math.min(iconSize, iconBox * (iconStyle === 'plain' ? 1 : 0.6)) : iconSize;
      const dressed = iconStyle === 'plain' || button.appIconData ? null : { width: iconBox, height: iconBox, borderRadius: iconBox / 2, alignItems: 'center' as const, justifyContent: 'center' as const, ...(iconStyle === 'badge' ? { backgroundColor: colors.accent } : iconStyle === 'ring' ? { borderWidth: 2, borderColor: colors.accent } : { backgroundColor: fade(colors.accent, 0.14), boxShadow: `0px 0px 18px 0px ${fade(colors.accent, 0.55)}` }) };
      const plateLabel = big && immersiveCellHeight >= 84;
      return <SpringKey key={button.id} order={order} launch={!editing && ['launch_app', 'launch_file', 'launch_folder', 'open_url', 'open_folder'].includes(button.action.type)} style={[big ? styles.immersiveKey : styles.key, surfaceLook.style, bare && styles.bare, mutedKey && { borderColor: colors.accent, borderWidth: 2 }, lit && { backgroundColor: lit[0] }, tight && { padding: 2, gap: 2 }, design.iconOnly && styles.iconOnlyKey, frame(placement), editing && !big && styles.editingKey, !connected && !isFolder && styles.keyDisabled]} onPress={() => editing && !big && activePage ? setEditTarget({ pageId: activePage.id, folderId: folder?.id, button, placement }) : press(button, label)} onLongPress={editing && !big && !isFolder ? () => { haptic.impact(Haptics.ImpactFeedbackStyle.Medium); togglePin(button.id); } : button.longPress && connected ? () => { haptic.impact(Haptics.ImpactFeedbackStyle.Medium); press(button, label, true); } : isMediaKey && connected && mediaSource.canSwitch ? mediaSource.openSheet : undefined} delayLongPress={450} disabled={!connected && !isFolder} accessibilityRole="button" accessibilityState={mutedKey ? { selected: true } : undefined} accessibilityLabel={isFolder ? `${label}, folder` : mutedKey ? `${label}, on` : label} accessibilityHint={isMediaKey && mediaSource.multiple ? 'Long press to choose a media player' : undefined}>
        {isMediaKey && mediaSource.multiple ? <View pointerEvents="none" style={styles.mediaKeyDot} /> : null}
        {button.action.type === 'launch_app' && appIsOpen(openApps, button.label, button.action.app) ? <View pointerEvents="none" style={styles.mediaKeyDot} /> : null}
        {busyButtons.has(button.id) ? <SlowRing color={colors.accent} /> : null}
        {editing && !big && pins.includes(button.id) ? <View pointerEvents="none" style={styles.pinDot} /> : null}
        {button.appIconData && button.icon === 'image' ? <Image source={{ uri: button.appIconData }} style={[StyleSheet.absoluteFill, { borderRadius: design.radius }]} resizeMode="cover" /> : button.appIconData ? <Image source={{ uri: button.appIconData }} style={big || design.iconOnly ? { width: iconSize, height: iconSize, borderRadius: iconSize * 0.22 } : [styles.appIcon, tight && { width: iconBox, height: iconBox }]} resizeMode="contain" /> : <View style={dressed}>{button.iconSvg && button.icon !== 'auto' ? <SvgXml xml={svgInk(button.iconSvg, glyphInk)} width={iconSize} height={iconSize} /> : <Icon size={glyph} color={glyphInk} strokeWidth={design.iconStroke} />}</View>}
        {big ? <View pointerEvents="none" style={[styles.plateLed, { backgroundColor: colors.accent }]} /> : null}
        {plateLabel ? <Text numberOfLines={1} style={[styles.plateLabel, { color: ink, fontFamily: design.font }]}>{design.caps ? label.toUpperCase() : label}</Text> : null}
        {big || design.iconOnly ? null : <Text style={[styles.keyLabel, button.icon === 'image' && { marginTop: 'auto', textShadowColor: colors.scrim, textShadowRadius: 4 }, { color: ink, fontFamily: design.font, fontSize: design.labelSize, fontWeight: design.labelWeight, lineHeight: Math.round(design.labelSize * 1.2), letterSpacing: design.tracking ?? (design.tiles ? -0.4 : 0) }]} numberOfLines={tight ? 1 : 2}>{design.caps ? label.toUpperCase() : label}</Text>}
      </SpringKey>;
    });
  };

  // A whole page for the overview: drawn at the deck's own size, then scaled, so every widget stays live and legible.
  const renderPage = (page: NonNullable<typeof surface>, maxWidth: number, maxHeight: number) => {
    const columns = Math.max(1, page.columns), rows = Math.max(1, page.rows);
    // Deck mode previews its own full-screen geometry; the tab previews the grid under the header.
    const gap = immersive ? immersiveGap : regularGap;
    const inset = immersive ? 12 : 0;
    const fullWidth = (immersive ? immersiveSize.width : regularGridWidth) || window.width - 28;
    const space = (immersive ? immersiveAvailableHeight : regularGridHeight) || window.height * 0.65;
    const width = Math.max(1, (fullWidth - 2 * inset - gap * (columns - 1)) / columns);
    const fit = (space - 2 * inset - gap * (rows - 1)) / rows;
    const height = immersive ? Math.max(1, fit) : Math.min(150, Math.max(54, fit));
    const by = centeringShift(page);
    const tall = rows * height + (rows - 1) * gap + 2 * inset;
    const scale = Math.min(1, maxWidth / fullWidth, maxHeight / tall);
    return <View style={{ width: fullWidth * scale, height: tall * scale }}>
      <View style={{ width: fullWidth, height: tall, transform: [{ scale }], transformOrigin: 'left top' }}>
        {renderCells(immersive, { surface: page, columns, rows, occupied: surfaceOccupancy(page), shift: by, width, height })}
        <WebWidgetLayer focused={isFocused} widgets={webWidgets((p) => cellFrame(p.row, p.column, p.rowSpan, p.columnSpan, width, height, gap, inset, 0, by), page)} />
      </View>
    </View>;
  };

  const showPage = (profileId: string, pageId: string) => {
    if (profileId !== activeProfile?.id) void selectProfile(profileId);
    void selectPage(pageId);
  };

  // Templates need the PC; it builds the page.
  const addTemplatePage = connected
    ? async (profileId: string, template: string) => (await addTemplate(profileId, template)).error
    : undefined;
  const smart = connected ? { on: !!deckConfig?.smartDock, set: async (profileId: string, on: boolean) => (await setSmartDock(profileId, on)).error } : undefined;

  if (immersive) {
    return <>
      <StatusBar hidden style="auto" />
      <SafeAreaView {...power.touchProps} style={styles.immersiveSafe} edges={['top', 'right', 'bottom', 'left']} onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setImmersiveSize((current) => current.width === width && current.height === height ? current : { width, height });
      }}>
        {look === 'signal' ? <Wallpaper /> : <DockBackdrop />}
        <AppTint />
          <Pressable style={styles.immersiveBackdrop} onPress={() => { if (!tapEmpty()) revealImmersiveTools(); }} accessibilityLabel="Deck background. Tap for controls" />
        <Animated.View style={[styles.immersiveGrid, pinch.deckStyle]} pointerEvents="box-none" {...pinch.handlers}>
          {surface ? <Animated.View style={[styles.immersiveDeckCanvas, { top: 12, height: immersiveAvailableHeight }, bigPage.style, { transform: [...power.shift.transform, ...(bigPage.style.transform as object[])] as never }]} onLayout={(event) => bigPage.onWidth(event.nativeEvent.layout.width)} {...bigPage.handlers}>
            {renderCells(true)}
            <WebWidgetLayer focused={isFocused && !power.resting} widgets={webWidgets((p) => cellFrame(p.row, p.column, p.rowSpan, p.columnSpan, immersiveCellWidth, immersiveCellHeight, immersiveGap, 12, 0))} />
          </Animated.View> : null}
        </Animated.View>
        {showImmersiveTools ? <View style={styles.immersiveTools}>
          {folder ? <Pressable style={styles.immersiveExit} onPress={() => { closeFolder(); revealImmersiveTools(); }} accessibilityRole="button" accessibilityLabel="Close folder"><ChevronLeft size={19} color={colors.text} /></Pressable> : null}
          {deckConfig && deckConfig.profiles.length > 1 ? <Text style={[styles.pageTabText, styles.pageTabTextActive]} numberOfLines={1} accessibilityHint="Swipe up or down for another profile">{activeProfile?.name}</Text> : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.immersivePageTools}>
            {(activeProfile?.pages ?? []).map((page, index) => <Pressable key={page.id} onPress={() => { selectPage(page.id); revealImmersiveTools(); }} style={[styles.immersivePageButton, index === activePageIndex && styles.pageTabActive]} accessibilityRole="button" accessibilityLabel={`Show ${page.name} page`} accessibilityState={{ selected: index === activePageIndex }}>
              <Text style={[styles.pageTabText, index === activePageIndex && styles.pageTabTextActive]}>{page.name}</Text>
            </Pressable>)}
          </ScrollView>
          {!folder ? <Pressable style={styles.immersiveExit} onPress={() => { setShowImmersiveTools(false); pinch.open(); }} accessibilityRole="button" accessibilityLabel="Pages and templates"><LayoutGrid size={19} color={colors.text} /></Pressable> : null}
          <Pressable style={styles.immersiveExit} onPress={() => { setImmersive(false); setShowImmersiveTools(false); }} accessibilityRole="button" accessibilityLabel="Exit immersive mode"><Minimize2 size={19} color={colors.text} /></Pressable>
        </View> : null}
        <MediaToastView toast={mediaSource.toast} bottom={12} onSwitch={(player) => mediaSource.choose(player.id, player.name)} onDismiss={mediaSource.dismissToast} />
        <PlayerSheet visible={mediaSource.sheetOpen} landscape={wide} state={mediaSource.players} onChoose={mediaSource.choose} onClose={mediaSource.closeSheet} />
      </SafeAreaView>
      <PageOverview control={pinch} profiles={deckConfig?.profiles ?? []} profileId={activeProfile?.id} activeId={activePage?.id} onPick={showPage} renderPage={renderPage} onTemplate={addTemplatePage} smart={smart} />
      <PerfOverlay />
      {power.overlay}
    </>;
  }

  return (
    <SafeAreaView {...power.touchProps} style={styles.safe} edges={['top']}>
      <StatusBar hidden={power.resting} style="auto" />
      <Wallpaper />
      <AppTint />
      <View style={[styles.screen, { paddingBottom: bottomClearance + 6 }]}>
        <View style={[styles.header, short && styles.headerShort]}>
          <Pressable style={headStyles.connectionPill} onPress={() => router.push('/connect')} accessibilityRole="button" accessibilityLabel={`PC ${connected ? 'connected' : 'disconnected'}. Open connection settings`}>
            <View style={[styles.dot, connected ? styles.dotOnline : styles.dotOffline]} />
            <Text style={headStyles.connectionText} numberOfLines={1}>{connected ? (connection?.deviceName ?? 'Connected') : 'Connect PC'}</Text>
            <ChevronRight size={14} color={head.faint} />
          </Pressable>
          {/* Sideways on a phone there is no height to spare: the pages move up into this row. */}
          {short && !folder && activeProfile ? <WidgetInk.Provider value={headInk}><PageChips pages={activeProfile.pages} index={Math.max(0, activePageIndex)} onChange={(at) => { const page = activeProfile.pages[at]; if (page) void selectPage(page.id); }} style={styles.headerPages} /></WidgetInk.Provider> : null}
          {look === 'faceplate' && !short ? <Grille color={head.text} /> : null}
          <View style={styles.headerActions}>
          {editing && connected && activePage ? <Pressable style={[headStyles.immersiveToggle, styles.editToggleOn]} hitSlop={5} onPress={() => setEditing(false)} accessibilityRole="button" accessibilityLabel="Done editing"><Check size={17} color={colors.onAccent} /></Pressable> : null}
          <Pressable style={headStyles.immersiveToggle} hitSlop={5} onPress={() => setMenuOpen(true)} accessibilityRole="button" accessibilityLabel="Edit, appearance and full screen"><Ellipsis size={20} color={head.text} /></Pressable>
          </View>
        </View>

        {deckConfig && deckConfig.profiles.length > 1 ? <WidgetInk.Provider value={headInk}><ChipRow label="Profile" items={deckConfig.profiles} selectedId={activeProfile?.id} onSelect={(id) => void selectProfile(id)} /></WidgetInk.Provider> : null}
        {!connected && <Pressable style={headStyles.connectBanner} onPress={() => router.push('/connect')} accessibilityRole="button">
          <Monitor size={18} color={head.muted} />
          <View style={styles.bannerCopy}><Text style={headStyles.bannerTitle}>Connect your PC</Text><Text style={headStyles.bannerSub}>Scan the QR code in Open Dock for desktop</Text></View>
          <ChevronRight size={16} color={head.faint} />
        </Pressable>}

        {folder ? <View style={styles.sectionRow}>
          <Pressable style={styles.backButton} onPress={closeFolder} accessibilityRole="button" accessibilityLabel={`Back to ${activePage?.name}`}><ChevronLeft size={16} color={colors.muted} /><Text style={styles.backText} numberOfLines={1}>{activePage?.name}</Text></Pressable>
        </View> : null}
        {editing ? <Text style={styles.editHint}>Tap a key to change it, drag it to move it (or onto a page’s name), + to add one, long-press to pin it to the rail.</Text> : null}
        <View ref={deckRow} collapsable={false} onLayout={placeGrid} style={[styles.deckRow, wide && styles.deckRowWide, power.shift]}>
        <Animated.View style={[styles.stackArea, pinch.deckStyle]} onLayout={(event) => { inRow.current.area = event.nativeEvent.layout; placeGrid(); }} {...pinch.handlers}>
          {surface ? <DeckStack hideChips={short} chipInk={headInk} pages={(folder ? [{ id: folder.id, name: folder.name }] : activeProfile?.pages ?? [])} index={folder ? 0 : Math.max(0, activePageIndex)} onChange={(at) => { const page = activeProfile?.pages[at]; if (page && !folder) void selectPage(page.id); }} onPlace={(at) => { inRow.current.page = at; placeGrid(); }}>
            <ScrollView scrollEnabled={fitCellHeight < 54} showsVerticalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1 }} onLayout={(event) => {
              const height = event.nativeEvent.layout.height;
              setRegularGridHeight((current) => Math.abs(current - height) < 0.5 ? current : height);
              placeGrid();
            }}>
              {hasItems || editing ? <View collapsable={false} {...keyDrag.handlers} style={[styles.grid, { height: rows * regularCellHeight + Math.max(0, rows - 1) * regularGap }]} onLayout={(event) => {
                const width = event.nativeEvent.layout.width;
                setRegularGridWidth((current) => Math.abs(current - width) < 0.5 ? current : width);
                placeGrid();
              }}>
                {renderCells(false)}
                <WebWidgetLayer focused={isFocused && !power.resting} widgets={webWidgets((p) => cellFrame(p.row, p.column, p.rowSpan, p.columnSpan, regularCellWidth, regularCellHeight))} />
              </View> : <View style={styles.emptyDeck}><Command size={20} color={colors.faint} /><Text style={styles.emptyDeckText}>{folder ? 'This folder is empty.' : 'This page is empty.'}{'\n'}Tap the pencil to add keys.</Text></View>}
            </ScrollView>
          </DeckStack> : <View style={styles.emptyDeck}><Command size={20} color={colors.faint} /><Text style={styles.emptyDeckText}>{connected ? 'The desktop has no active deck page.' : 'Connect to a PC to load its deck.'}</Text></View>}
        </Animated.View>
        {/* A Now Playing widget already has these controls; keep the rail only for pinned keys or without one. */}
        {pinnedButtons.length === 0 && surface?.widgets.some((widget) => widget.type === 'now_playing') ? null : <View style={[styles.railRow, wide && styles.railSide]}>
          <PuckRail vertical={wide} pinned={pinnedButtons} playing={isPlaying} connected={connected} sendMedia={(command) => { sendMediaCommand(command); }} onPress={(button) => press(button, button.label)}
            renderIcon={(button, size) => { const Icon = controlIcon(button, playbackState, muted, micMuted); return button.appIconData ? <Image source={{ uri: button.appIconData }} style={{ width: size, height: size }} resizeMode="contain" /> : <Icon size={size} color={colors.text} strokeWidth={1.8} />; }} />
        </View>}
        </View>
        {wide || !(actionError || feedback) ? null : <View style={[styles.feedbackRow, styles.feedbackCompact]}>
          {actionError ? <><Wifi size={13} color={colors.faint} /><Text style={styles.feedbackText}>{actionErrorText}</Text></> : <><View style={styles.feedbackDot} /><Text style={styles.feedbackText}>{feedback}</Text></>}
        </View>}
      </View>
      <MediaToastView toast={mediaSource.toast} bottom={bottomClearance} onSwitch={(player) => mediaSource.choose(player.id, player.name)} onDismiss={mediaSource.dismissToast} />
      {keyDrag.ghost}
      {editTarget ? <ButtonEditor key={editTarget.button?.id ?? `${editTarget.placement.row}-${editTarget.placement.column}`} target={editTarget} onClose={() => setEditTarget(null)} /> : null}
      <PlayerSheet visible={mediaSource.sheetOpen} landscape={wide} state={mediaSource.players} onChoose={mediaSource.choose} onClose={mediaSource.closeSheet} />
      <PageOverview control={pinch} profiles={deckConfig?.profiles ?? []} profileId={activeProfile?.id} activeId={activePage?.id} onPick={showPage} bottom={bottomClearance} renderPage={renderPage} onTemplate={addTemplatePage} smart={smart} />
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={styles.menuAway} onPress={() => setMenuOpen(false)} accessibilityRole="button" accessibilityLabel="Close menu">
          <View style={styles.menu}>
            {([connected && activePage ? [editing ? 'Done editing' : 'Edit deck', Pencil, () => setEditing((on) => !on)] : null, ['Theme and appearance', Palette, () => setAppearanceOpen(true)], (activeProfile?.pages.length ?? 0) > 0 && !folder && !editing ? ['Pages and templates', LayoutGrid, pinch.open] : null, ['Full screen', Maximize2, enterImmersive]] as ([string, typeof Pencil, () => void] | null)[]).map((row) => {
              if (!row) return null;
              const [label, Icon, run] = row;
              return <Pressable key={label} style={styles.menuRow} onPress={() => { setMenuOpen(false); run(); }} accessibilityRole="button"><Icon size={18} color={colors.text} /><Text style={styles.menuText}>{label}</Text></Pressable>;
            })}
          </View>
        </Pressable>
      </Modal>
      <Modal visible={appearanceOpen} transparent animationType="slide" onRequestClose={() => setAppearanceOpen(false)}>
        <Pressable style={styles.sheetAway} onPress={() => setAppearanceOpen(false)} accessibilityRole="button" accessibilityLabel="Close appearance" />
        <View style={styles.sheet}>
          <ScrollView contentContainerStyle={styles.sheetContent} keyboardShouldPersistTaps="handled"><AppearanceSection /></ScrollView>
          <Pressable style={styles.sheetDone} onPress={() => setAppearanceOpen(false)} accessibilityRole="button"><Text style={styles.sheetDoneText}>Done</Text></Pressable>
        </View>
      </Modal>
      <PerfOverlay />
      {power.overlay}
    </SafeAreaView>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  immersiveSafe: { flex: 1, backgroundColor: colors.bg },
  immersiveBackdrop: { ...StyleSheet.absoluteFill },
  immersiveGrid: { ...StyleSheet.absoluteFill },
  immersiveDeckCanvas: { position: 'absolute', left: 0, right: 0 },
  iconOnlyKey: { alignItems: 'center', justifyContent: 'center' },
  immersiveKey: { borderRadius: 16, borderWidth: 1, borderColor: colors.glassBorder, backgroundColor: colors.glass, alignItems: 'center', justifyContent: 'center', gap: 6 },
  plateLabel: { maxWidth: '88%', fontSize: 11, fontWeight: '600', opacity: 0.8, includeFontPadding: false },
  plateLed: { position: 'absolute', bottom: 7, alignSelf: 'center', width: 16, height: 3, borderRadius: 2, opacity: 0.75 },
  bare: { borderWidth: 0, backgroundColor: 'transparent', boxShadow: 'none' },
  // Room for the window finish's three dots.
  windowTile: { paddingTop: 18 },
  clockWidgetKey: { overflow: 'hidden', padding: WIDGET_PAD, alignItems: 'center', justifyContent: 'center' },
  pluginWidgetContent: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 3, overflow: 'hidden' },
  immersivePluginWidgetContent: { gap: 7, paddingHorizontal: 8 },
  pluginWidgetTitle: { width: '100%', flexShrink: 1, color: colors.text, fontWeight: '600', textAlign: 'center', includeFontPadding: false },
  pluginWidgetBody: { width: '100%', flexShrink: 1, color: colors.muted, textAlign: 'center', includeFontPadding: false },
  pluginWidgetUnavailable: { color: colors.muted, fontSize: 11, textAlign: 'center' },
  sourceChipWrap: { position: 'absolute', top: 6, right: 6, zIndex: 5 },
  mediaKeyDot: { position: 'absolute', top: 7, right: 7, width: 7, height: 7, borderRadius: 4, backgroundColor: colors.star },
  nowPlayingWidget: { flex: 1, width: '100%', minWidth: 0, minHeight: 0 },
  nowPlayingContent: { flex: 1, minWidth: 0, minHeight: 0, alignItems: 'center', justifyContent: 'center' },
  // The artwork reaches the tile's edge, past its padding; the tile clips it.
  nowPlayingBackdropFrame: { position: 'absolute', top: -WIDGET_PAD, left: -WIDGET_PAD, right: -WIDGET_PAD, bottom: -WIDGET_PAD, overflow: 'hidden' },
  nowPlayingBackdrop: { ...StyleSheet.absoluteFill, opacity: colors.artOpacity },
  nowPlayingBackdropTint: { position: 'absolute', top: -WIDGET_PAD, left: -WIDGET_PAD, right: -WIDGET_PAD, bottom: -WIDGET_PAD, backgroundColor: colors.tint },
  nowPlayingArtwork: { flexShrink: 0, backgroundColor: colors.panelRaised },
  nowPlayingFallback: { flexShrink: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: colors.border },
  nowPlayingOver: { padding: 8, borderRadius: 14, backgroundColor: colors.tint },
  nowPlayingColumn: { minWidth: 0, justifyContent: 'center' },
  nowPlayingColumnStacked: { width: '100%' },
  nowPlayingColumnRow: { flex: 1 },
  nowPlayingTitle: { width: '100%', color: colors.text, fontWeight: '600', includeFontPadding: false },
  nowPlayingDetail: { width: '100%', color: colors.muted, includeFontPadding: false },
  nowPlayingAlbum: { width: '100%', color: colors.faint, includeFontPadding: false },
  nowPlayingProgressRow: { width: '100%', justifyContent: 'center' },
  nowPlayingProgressTrack: { width: '100%', overflow: 'hidden', borderRadius: 3, backgroundColor: colors.border },
  nowPlayingProgress: { height: '100%', borderRadius: 3, backgroundColor: colors.blue },
  nowPlayingTimeLabels: { width: '100%', flexDirection: 'row', justifyContent: 'space-between' },
  nowPlayingTimeLabel: { color: colors.faint, fontVariant: ['tabular-nums'], includeFontPadding: false },
  nowPlayingControls: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  nowPlayingControl: { alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  nowPlayingPrimaryControl: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panelRaised },
  nowPlayingControlPressed: { backgroundColor: colors.border },
  nowPlayingControlDisabled: { opacity: 0.4 },
  nowPlayingVolume: { width: '100%', flexDirection: 'row', alignItems: 'center' },
  nowPlayingVolumeDisabled: { opacity: 0.45 },
  nowPlayingVolumeClose: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panelRaised },
  scrubBar: { alignSelf: 'stretch', justifyContent: 'center' },
  nowPlayingVolumeTrack: { flex: 1 },
  scrubRail: { width: '100%', overflow: 'hidden', backgroundColor: colors.border },
  scrubFill: { height: '100%', backgroundColor: colors.blue },
  scrubKnob: { position: 'absolute', borderWidth: 2, borderColor: colors.text, backgroundColor: colors.blue },
  nowPlayingVolumeLabel: { color: colors.muted, fontVariant: ['tabular-nums'], textAlign: 'right', includeFontPadding: false },
  immersiveEmptyKey: { borderRadius: 10, backgroundColor: 'transparent' },
  immersiveEmptyDeck: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  immersiveTools: { position: 'absolute', top: 8, left: 20, right: 20, minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 8, padding: 5, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.float },
  immersivePageTools: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  immersivePageButton: { height: 30, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 5 },
  immersiveExit: { width: 34, height: 34, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border },
  content: { flexGrow: 1, paddingHorizontal: 18, paddingBottom: 24 },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  headerShort: { minHeight: 52 },
  headerPages: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  headerActions: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  immersiveToggle: { flexShrink: 0, width: 40, height: 40, borderRadius: 20, backgroundColor: colors.glass, alignItems: 'center', justifyContent: 'center' },
  connectionPill: { flexShrink: 1, minWidth: 0, backgroundColor: colors.glass, borderRadius: 20, paddingHorizontal: 14, minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotOnline: { backgroundColor: colors.mint },
  dotOffline: { backgroundColor: colors.faint },
  connectionText: { flexShrink: 1, minWidth: 0, fontSize: 15, color: colors.text, fontWeight: '600' },
  titleRow: { marginTop: 18, marginBottom: 15 },
  title: { color: colors.text, fontWeight: '600', fontSize: 23, letterSpacing: -0.3 },
  subtitle: { color: colors.muted, fontSize: 14, marginTop: 5 },
  subtitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  managePages: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 5, paddingHorizontal: 7, borderRadius: 5, borderWidth: 1, borderColor: colors.border },
  managePagesText: { color: colors.muted, fontSize: 12 },
  pageTabsScroll: { flexGrow: 0, flexShrink: 0 },
  pageTabs: { flexDirection: 'row', gap: 6, paddingBottom: 16 },
  pageTab: { minHeight: 29, maxWidth: 180, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 15, borderWidth: 1, borderColor: colors.glassBorder, backgroundColor: colors.glass },
  pageTabActive: { backgroundColor: colors.pressed, borderColor: colors.borderActive },
  pageTabText: { color: colors.muted, fontSize: 13, fontWeight: '500' },
  pageTabTextActive: { color: colors.text },
  connectBanner: { minHeight: 57, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 12, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.glassBorder, flexDirection: 'row', alignItems: 'center', gap: 11 },
  bannerCopy: { flex: 1 },
  bannerTitle: { color: colors.text, fontSize: 14, fontWeight: '600' },
  bannerSub: { color: colors.muted, fontSize: 12, marginTop: 4 },
  sectionTitle: { flexShrink: 1, color: colors.muted, fontSize: 14, fontWeight: '500' },
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 },
  backButton: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 4, paddingRight: 8 },
  backText: { flexShrink: 1, maxWidth: 140, color: colors.muted, fontSize: 14 },
  grid: { position: 'relative' },
  key: { borderRadius: 20, borderWidth: 1, borderColor: colors.glassBorder, backgroundColor: colors.glass, padding: 8, alignItems: 'center', justifyContent: 'center', gap: 8 },
  menuAway: { flex: 1, backgroundColor: colors.scrim, alignItems: 'flex-end', paddingTop: 70, paddingHorizontal: 14 },
  menu: { minWidth: 230, backgroundColor: colors.bg, borderRadius: 16, borderWidth: 1, borderColor: colors.border, paddingVertical: 6 },
  menuRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  menuText: { color: colors.text, fontSize: 15, fontWeight: '500' },
  sheetAway: { flex: 1 },
  sheet: { height: '58%', backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  sheetContent: { paddingHorizontal: 14, paddingBottom: 12 },
  sheetDone: { margin: 12, height: 46, borderRadius: 12, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  sheetDoneText: { color: colors.onAccent, fontSize: 15, fontWeight: '600' },
  emptyKey: { borderStyle: 'dashed', backgroundColor: 'transparent', opacity: 0.45 },
  appIcon: { width: 23, height: 23 },
  keyDisabled: { opacity: 0.52 },
  editingKey: { borderWidth: 1.5, borderColor: colors.accent },
  pinDot: { position: 'absolute', top: 8, right: 8, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  screen: { flex: 1, paddingHorizontal: 16 },
  stackArea: { flex: 1, marginTop: 6, marginBottom: 8 },
  railRow: { paddingTop: 4 },
  railSide: { paddingTop: 0, justifyContent: 'center' },
  deckRow: { flex: 1 },
  deckRowWide: { flexDirection: 'row', gap: 12 },
  addCell: { alignItems: 'center', justifyContent: 'center', borderStyle: 'dashed', borderColor: colors.borderStrong },
  editToggleOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  editHint: { color: colors.muted, fontSize: 13, marginBottom: 10 },
  keyLabel: { color: colors.text, fontSize: 13, fontWeight: '500', lineHeight: 16, textAlign: 'center' },
  shortcutHint: { color: colors.faint, fontSize: 11, marginTop: -4 },
  addKey: { alignItems: 'flex-start', justifyContent: 'space-between', borderStyle: 'dashed', backgroundColor: 'transparent' },
  addLabel: { color: colors.muted, fontSize: 13, fontWeight: '500' },
  feedbackCompact: { minHeight: 24, marginTop: 6 },
  feedbackRow: { minHeight: 40, marginTop: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  emptyDeckText: { color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  emptyDeck: { minHeight: 150, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 24, paddingVertical: 28, borderWidth: 1, borderColor: colors.border, borderRadius: 7, backgroundColor: colors.panel },
  feedbackDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.mint },
  feedbackText: { color: colors.faint, fontSize: 13 },
});
