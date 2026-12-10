import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, PanResponder, Text, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { AppWindow, Mic, MicOff, Minus, Plus, Sun, Volume2, VolumeX } from 'lucide-react-native';
import { useMediaState, useSystemMuted, type DeckMediaCommand, type LevelReply } from './connection';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { dragged, isDrag, type Axis } from './slider-math';
import { useTheme } from './theme';
import { sliderShape } from './theme-colors';
import { fade } from './wallpaper';

export const SLIDER_LOOKS = ['bar', 'pill', 'vertical', 'ring', 'notch', 'knob', 'wave', 'big', 'led', 'stepper'] as const;

// Which way a finger turns each design; the stepper is buttons only.
const AXIS: Record<string, Axis | null> = { bar: 'x', pill: 'x', notch: 'x', wave: 'x', vertical: 'y', big: 'y', ring: 'both', knob: 'both', led: 'both', stepper: null };
// The wave design's bar heights (share of the row), a fixed shape so it doesn't jitter.
const WAVE = [0.35, 0.55, 0.45, 0.75, 0.6, 0.9, 0.7, 0.5, 0.8, 1, 0.65, 0.85, 0.55, 0.7, 0.95, 0.6, 0.45, 0.75, 0.5, 0.65];

type Props = {
  face?: string; app?: string; look?: string; color?: string; connected: boolean;
  sendVolume: (value: number) => boolean; sendBrightness: (value: number) => boolean;
  sendAppVolume: (app: string, value: number) => boolean; requestLevel: (target: string, icon?: boolean) => Promise<LevelReply>;
  sendLevel: (target: string, value: number) => boolean; toggleMute: (target: string) => boolean; sendMediaCommand: (command: DeckMediaCommand) => boolean;
};

// A dial for the PC's volume, the microphone, screen brightness or one app's volume, in one of ten designs.
// Dragging changes it by how far the finger moves (a tap changes nothing); wide ones also have − and + for 5% steps.
// Tapping its icon mutes it (not brightness); an app dial shows the app's own icon. Brightness and
// app levels are read from the PC when the dial appears (apps again every 5 s, as they start and stop playing).
// An app dial with no app of its own follows the app in focus on the PC, checked every 1.5 s.
export function SliderWidget({ face, app, look: chosen = 'bar', color, connected, sendVolume, sendBrightness, sendAppVolume, requestLevel, sendLevel, toggleMute, sendMediaCommand }: Props) {
  const { colors, look: design } = useTheme();
  const brightness = face === 'brightness';
  const perApp = face === 'app';
  const mic = face === 'mic';
  const volume = useMediaState().volumePercent;
  const systemMuted = useSystemMuted();
  const [level, setLevel] = useState<number | undefined>(undefined);
  const [readMuted, setReadMuted] = useState<boolean | undefined>(undefined);
  const [appIcon, setAppIcon] = useState<string | undefined>(undefined);
  // The icon is sent once per app: asked for again only when the app in focus changes.
  const iconFor = useRef<string | undefined>(undefined);
  const [focusedApp, setFocusedApp] = useState<string | undefined>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scrub, setScrub] = useState<number | null>(null);
  const dragging = useRef(false);
  // The level just set, shown until the PC reports it back (or 1.5 s pass), so the dial doesn't snap back to a
  // reading taken before the change. Replies to reads sent before the last change are ignored for the same reason.
  const [pending, setPending] = useState<number | null>(null);
  const lastSentAt = useRef(0);
  // The length of the drawn track, so a drag across it covers the whole range.
  const [track, setTrack] = useState(0);
  const target = brightness ? 'brightness' : mic ? 'mic' : perApp ? app ? `app:${app}` : 'app-focused' : null;
  useEffect(() => {
    if (!connected || !target) return;
    let live = true;
    // Not while a finger is on the dial, so a reply doesn't yank it back.
    let wantIcon = perApp;
    const read = () => {
      if (dragging.current) return;
      const askedIcon = wantIcon;
      const askedAt = Date.now();
      void requestLevel(target, askedIcon).then((next) => {
        if (!live) return;
        if (!dragging.current && askedAt > lastSentAt.current) setLevel(next.level ?? undefined);
        setReadMuted(next.muted);
        setFocusedApp(next.app);
        const shownApp = next.app ?? app;
        // One icon request per app: apps without an icon (many games) would otherwise be asked every poll.
        if (askedIcon) { setAppIcon(next.icon ?? undefined); iconFor.current = shownApp; wantIcon = false; }
        else if (perApp && shownApp !== iconFor.current) wantIcon = true;
      });
    };
    read();
    const timer = perApp || mic ? setInterval(read, perApp && !app ? 1500 : 5000) : undefined;
    return () => { live = false; if (timer) clearInterval(timer); };
  }, [connected, target, perApp, mic, app, requestLevel]);
  const muted = target ? readMuted : systemMuted;
  const muteTarget = mic ? 'mic' : perApp ? app ? `app:${app}` : 'app-focused' : null;
  const tapMute = () => {
    if (brightness) return;
    setReadMuted((now) => now === undefined ? now : !now);
    if (muteTarget) toggleMute(muteTarget); else sendMediaCommand('mute');
  };

  const value = target ? level : volume;
  useEffect(() => {
    if (pending === null) return;
    const timer = setTimeout(() => setPending(null), 1500);
    return () => clearTimeout(timer);
  }, [pending]);
  // Once the PC reports the new level, its reading takes over again.
  const held = pending !== null && pending !== value ? pending : null;
  const disabled = !connected || value === undefined;
  const send = (next: number, final = true) => {
    lastSentAt.current = Date.now();
    if (final) setPending(next);
    if (target) setLevel(next);
    // An empty app tells the PC to use the app in focus.
    return brightness ? sendBrightness(next) : mic ? sendLevel('mic', next) : perApp ? sendAppVolume(app ?? '', next) : sendVolume(next);
  };
  const look = sliderShape(design, chosen, size.width, size.height) as typeof chosen;
  const vertical = ['vertical', 'ring', 'knob', 'big', 'led'].includes(look);

  // The responder is made once; it reads what changes through this ref, refreshed after each render.
  const latest = useRef({ size, track, value: held ?? value, disabled, send, look, brightness, lastSent: 0, start: 0 });
  useEffect(() => {
    latest.current = { ...latest.current, size, track, value: held ?? value, disabled, send, look, brightness };
  });
  // PanResponder calls these after render, when the ref holds the live props.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    const at = (dx: number, dy: number) => {
      const { size: area, track: length, look: kind, start } = latest.current;
      const axis = AXIS[kind] ?? 'x';
      return dragged(axis, start, dx, dy, axis === 'both' ? 240 : axis === 'y' ? area.height : length || area.width);
    };
    return PanResponder.create({
      // A touch alone is left to the buttons and the page; only a drag along the dial is taken.
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, gesture) => { const axis = AXIS[latest.current.look] === undefined ? 'x' : AXIS[latest.current.look]; return !latest.current.disabled && !!axis && gesture.numberActiveTouches === 1 && isDrag(axis, gesture.dx, gesture.dy); },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragging.current = true;
        latest.current.start = (latest.current.value ?? 0) / 100;
        setScrub(latest.current.start);
        haptic.select();
      },
      onPanResponderMove: (_, gesture) => {
        const next = at(gesture.dx, gesture.dy);
        setScrub(next);
        // Volume follows the finger (every 100 ms); brightness talks to the monitor, so only on release.
        const now = Date.now();
        if (!latest.current.brightness && now - latest.current.lastSent >= 100) {
          latest.current.lastSent = now;
          latest.current.send(Math.round(next * 100), false);
        }
      },
      onPanResponderRelease: (_, gesture) => {
        dragging.current = false;
        setScrub(null);
        latest.current.send(Math.round(at(gesture.dx, gesture.dy) * 100));
      },
      onPanResponderTerminate: () => { dragging.current = false; setScrub(null); },
    });
  });

  const shown = scrub ?? (held ?? value ?? 0) / 100;
  const percent = value === undefined && scrub === null && held === null ? '—' : `${Math.round(shown * 100)}%`;
  const accent = muted ? colors.muted : color ?? colors.blue;
  // Rows cap the icon and number so the track keeps most of the width.
  const unit = Math.max(22, Math.min(vertical ? size.width / 2 : Math.min(52, size.height), (vertical ? size.height : size.width) / 4) || 40);
  const Icon = brightness ? Sun : mic ? muted ? MicOff : Mic : muted ? VolumeX : perApp ? AppWindow : Volume2;
  const name = perApp ? app ?? focusedApp ?? 'App in focus' : null;
  const label = brightness ? 'PC brightness' : mic ? 'Microphone' : perApp ? `${name} volume` : 'PC volume';
  const glyph = (tint: string) => perApp && appIcon && !muted
    ? <Image source={{ uri: appIcon }} style={{ width: unit * 0.56, height: unit * 0.56 }} accessibilityIgnoresInvertColors />
    : <Icon size={unit * 0.5} color={tint} strokeWidth={1.8} />;
  const icon = (tint: string) => brightness ? glyph(tint)
    : <Pressable onPress={tapMute} disabled={!connected} hitSlop={8} accessibilityRole="button" accessibilityLabel={muted ? `Unmute ${label}` : `Mute ${label}`}>{glyph(tint)}</Pressable>;
  const caption = (tint: string, scale = 1) => <View style={{ alignItems: vertical ? 'center' : 'flex-end' }}>
    <Text allowFontScaling={false} style={{ color: tint, fontSize: unit * 0.34 * scale, fontWeight: '600', fontVariant: ['tabular-nums'], includeFontPadding: false }}>{percent}</Text>
    {name ? <Text allowFontScaling={false} numberOfLines={1} style={{ color: tint, opacity: 0.75, fontSize: unit * 0.22 * scale, maxWidth: unit * 2.4 }}>{name}</Text> : null}
  </View>;

  const step = (by: number) => { if (disabled) return; haptic.select(); send(Math.max(0, Math.min(100, Math.round(shown * 100) + by))); };
  const stepper = (by: number, extent: number) => {
    const Sign = by < 0 ? Minus : Plus;
    return <Pressable onPress={() => step(by)} disabled={disabled} hitSlop={6} accessibilityRole="button" accessibilityLabel={`${label} ${by < 0 ? 'down' : 'up'} 5%`}
      style={({ pressed }) => ({ width: extent, height: extent, borderRadius: extent / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: fade(accent, pressed ? 0.34 : 0.16) })}>
      <Sign size={extent * 0.46} color={colors.text} strokeWidth={2.2} />
    </Pressable>;
  };
  // Rows wide enough for them get − and + at the ends; narrow ones keep the whole width for the track.
  const steps = size.width >= 260;
  const row = (middle: ReactNode, tint: string) => <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: unit * 0.22, paddingHorizontal: unit * 0.25 }}>
    {icon(accent)}
    {steps ? stepper(-5, 36) : null}
    <View onLayout={(event) => setTrack(event.nativeEvent.layout.width)} style={{ flex: 1, alignSelf: 'stretch', justifyContent: 'center' }}>{middle}</View>
    {steps ? stepper(5, 36) : null}
    {caption(tint)}
  </View>;

  let body;
  if (look === 'stepper') {
    const button = Math.max(40, Math.min(64, size.height * 0.62, size.width * 0.26));
    body = <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10 }}>
      {stepper(-5, button)}
      <View style={{ alignItems: 'center', gap: 4 }}>{icon(accent)}{caption(colors.text, 1.2)}</View>
      {stepper(5, button)}
    </View>;
  } else if (look === 'big') {
    // The level as a huge number over a fill that rises from the bottom.
    const digits = Math.max(22, Math.min(size.width * 0.36, size.height * 0.45));
    body = <View style={{ flex: 1, overflow: 'hidden', borderRadius: 12 }}>
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: `${shown * 100}%`, backgroundColor: fade(accent, 0.3) }} />
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: `${shown * 100}%`, height: 3, backgroundColor: accent }} />
      <View style={{ flex: 1, justifyContent: 'space-between', padding: unit * 0.3 }}>
        {icon(accent)}
        <View>
          <Text allowFontScaling={false} style={{ color: colors.text, fontSize: digits, fontWeight: '800', letterSpacing: -digits * 0.04, fontVariant: ['tabular-nums'], includeFontPadding: false }}>{percent.replace('%', '')}</Text>
          <Text allowFontScaling={false} numberOfLines={1} style={{ color: colors.muted, fontSize: Math.max(10, digits * 0.2) }}>{name ?? label}</Text>
        </View>
      </View>
    </View>;
  } else if (look === 'knob' || look === 'led') {
    // A hi-fi knob with ticks, or a ring of lamps that light up.
    // A wide, short tile (deck mode) puts the level beside the dial, so the dial gets the whole height.
    const side = size.width >= size.height * 1.5;
    const extent = Math.max(40, (side ? size.height : Math.min(size.width, size.height - unit * 0.6)) - 8);
    const readout = side ? Math.max(0.9, (size.height * 0.18) / (unit * 0.34)) : 0.9;
    const half = extent / 2;
    const count = look === 'led' ? 21 : 31;
    const point = (share: number, r: number) => { const angle = (135 + share * 270) * Math.PI / 180; return [half + Math.cos(angle) * r, half + Math.sin(angle) * r] as const; };
    const [tipX, tipY] = point(shown, half * 0.5);
    const [baseX, baseY] = point(shown, half * 0.18);
    body = <View style={{ flex: 1, flexDirection: side ? 'row' : 'column', alignItems: 'center', justifyContent: 'center', gap: side ? 16 : 2 }}>
      <View style={{ width: extent, height: extent, alignItems: 'center', justifyContent: 'center' }}>
        <Svg width={extent} height={extent} style={{ position: 'absolute' }}>
          {Array.from({ length: count }, (_, index) => {
            const share = index / (count - 1);
            const lit = share <= shown + 0.001 && shown > 0;
            if (look === 'led') { const [x, y] = point(share, half * 0.86); return <Circle key={index} cx={x} cy={y} r={half * 0.07} fill={lit ? accent : fade(accent, 0.18)} />; }
            const [x1, y1] = point(share, half * 0.8);
            const [x2, y2] = point(share, half * 0.98);
            return <Line key={index} x1={x1} y1={y1} x2={x2} y2={y2} stroke={lit ? accent : fade(accent, 0.2)} strokeWidth={Math.max(1.5, half * 0.035)} strokeLinecap="round" />;
          })}
          {look === 'knob' ? <>
            <Circle cx={half} cy={half} r={half * 0.64} fill={colors.panelRaised} stroke={colors.borderStrong} strokeWidth={1.5} />
            <Line x1={baseX} y1={baseY} x2={tipX} y2={tipY} stroke={accent} strokeWidth={Math.max(3, half * 0.09)} strokeLinecap="round" />
          </> : null}
        </Svg>
        {look === 'led' ? <View style={{ alignItems: 'center', gap: 4 }}>{icon(accent)}{caption(colors.text)}</View> : null}
      </View>
      {look === 'knob' ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{icon(accent)}{caption(colors.text, readout)}</View> : null}
    </View>;
  } else if (look === 'wave') {
    body = row(<View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, height: '70%' }}>
      {WAVE.map((height, index) => <View key={index} style={{ flex: 1, height: `${height * 100}%`, borderRadius: 4, backgroundColor: (index + 0.5) / WAVE.length <= shown ? accent : fade(accent, 0.18) }} />)}
    </View>, colors.text);
  } else if (look === 'pill' || look === 'vertical') {
    // One big capsule that fills as it goes up; icon and level sit inside it.
    const radius = Math.min(size.width, size.height) / 2;
    body = <View style={{ flex: 1, borderRadius: radius, overflow: 'hidden', backgroundColor: fade(accent, 0.18) }}>
      <View style={[{ position: 'absolute', backgroundColor: accent }, look === 'pill' ? { left: 0, top: 0, bottom: 0, width: `${shown * 100}%` } : { left: 0, right: 0, bottom: 0, height: `${shown * 100}%` }]} />
      <View style={{ flex: 1, flexDirection: look === 'pill' ? 'row' : 'column-reverse', alignItems: 'center', justifyContent: 'space-between', padding: unit * 0.35 }}>
        {icon(colors.text)}
        {caption(colors.text)}
      </View>
    </View>;
  } else if (look === 'ring') {
    // A 270° gauge, open at the bottom.
    const box = Math.max(10, Math.min(size.width, size.height) - 8);
    const stroke = Math.max(4, box * 0.09);
    const r = (box - stroke) / 2;
    const arc = 2 * Math.PI * r * 0.75;
    body = <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={box} height={box} style={{ position: 'absolute', transform: [{ rotate: '135deg' }] }}>
        <Circle cx={box / 2} cy={box / 2} r={r} stroke={fade(accent, 0.2)} strokeWidth={stroke} strokeLinecap="round" fill="none" strokeDasharray={`${arc} ${2 * Math.PI * r}`} />
        <Circle cx={box / 2} cy={box / 2} r={r} stroke={accent} strokeWidth={stroke} strokeLinecap="round" fill="none" strokeDasharray={`${Math.max(0.01, arc * shown)} ${2 * Math.PI * r}`} />
      </Svg>
      {icon(accent)}
      {caption(colors.text, 0.9)}
    </View>;
  } else if (look === 'notch') {
    // Ten blocks that light up, like a hi-fi level meter.
    body = row(<View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: unit * 0.8 }}>
      {Array.from({ length: 10 }, (_, index) => <View key={index} style={{ flex: 1, height: `${40 + index * 6.6}%`, borderRadius: 3, backgroundColor: index < Math.round(shown * 10) ? accent : fade(accent, 0.18) }} />)}
    </View>, colors.text);
  } else {
    const rail = Math.max(8, unit * 0.18);
    const knob = Math.max(20, unit * 0.5);
    body = row(<View style={{ height: knob, justifyContent: 'center' }}>
      <View style={{ height: rail, borderRadius: rail / 2, overflow: 'hidden', backgroundColor: colors.border }}><View style={{ height: '100%', width: `${shown * 100}%`, backgroundColor: accent }} /></View>
      <View style={{ position: 'absolute', left: `${shown * 100}%`, width: knob, height: knob, marginLeft: -knob / 2, borderRadius: knob / 2, borderWidth: 2, borderColor: colors.text, backgroundColor: accent }} />
    </View>, colors.muted);
  }

  return <View onLayout={(event) => setSize(event.nativeEvent.layout)} {...responder.panHandlers}
    accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityState={{ disabled }}
    accessibilityValue={{ min: 0, max: 100, now: Math.round(shown * 100) }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={(event) => { if (!disabled) send(Math.max(0, Math.min(100, Math.round(shown * 100) + (event.nativeEvent.actionName === 'increment' ? 5 : -5)))); }}
    style={{ flex: 1, alignSelf: 'stretch', padding: look === 'pill' || look === 'vertical' ? 6 : 0, opacity: disabled ? 0.45 : 1 }}>
    {body}
  </View>;
}
