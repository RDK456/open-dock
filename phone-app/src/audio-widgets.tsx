import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, PanResponder, ScrollView, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Headphones, Heart, Mic, MicOff, Pause, Play, Radio, Repeat, Repeat1, Shuffle, Square, Volume2, VolumeX } from 'lucide-react-native';
import { usePcConnection } from './connection';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';
import { useInnerFill } from './widget-fill';
import { num, readAudioState, readService, str, type AudioState, type Device, type Pad, type Service, type Track } from './audio-state';


/** The audio deck's state, read every `every` ms while shown, and a way to act on it. */
function useAudioDeck(connected: boolean, every: number) {
  const { ask } = usePcConnection();
  const [state, setState] = useState<AudioState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    const read = () => void ask('audio_state').then((raw) => { if (live && raw) setState(readAudioState(raw)); });
    read();
    const timer = setInterval(read, every);
    return () => { live = false; clearInterval(timer); };
  }, [connected, every, ask, tick]);
  const act = useCallback(async (kind: string, fields: Record<string, unknown> = {}) => {
    haptic.select();
    const reply = await ask('audio_act', { kind, ...fields });
    setError(reply?.ok === true ? null : str(reply?.error) || 'The PC did not answer');
    if (reply?.ok !== true) haptic.notify(false);
    setTick((count) => count + 1);
    return reply;
  }, [ask]);
  return { state, error, act, ask };
}

/** A horizontal level control: drag or tap along it. */
function Fader({ value, onChange, color, label }: { value: number; onChange: (value: number) => void; color?: string; label: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const [width, setWidth] = useState(1);
  const [dragging, setDragging] = useState<number | null>(null);
  const sentAt = useRef(0);
  const widthRef = useRef(1);
  const change = useRef(onChange);
  useEffect(() => { widthRef.current = width; change.current = onChange; });
  // PanResponder calls these after render, when the refs hold the live values.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    const at = (x: number) => Math.round(Math.max(0, Math.min(1, x / widthRef.current)) * 100);
    const move = (x: number, final: boolean) => {
      const level = at(x);
      setDragging(final ? null : level);
      if (final || Date.now() - sentAt.current > 80) { sentAt.current = Date.now(); change.current(level); }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => move(event.nativeEvent.locationX, false),
      onPanResponderMove: (event) => move(event.nativeEvent.locationX, false),
      onPanResponderRelease: (event) => move(event.nativeEvent.locationX, true),
    });
  });
  const shown = dragging ?? value;
  return <View style={styles.fader} onLayout={(event) => setWidth(Math.max(1, event.nativeEvent.layout.width))} {...responder.panHandlers}
    accessible accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: shown }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={(event) => onChange(Math.max(0, Math.min(100, shown + (event.nativeEvent.actionName === 'increment' ? 5 : -5))))}>
    <View style={[styles.faderFill, { width: `${shown}%`, backgroundColor: color ?? colors.accent }]} />
  </View>;
}

function Meter({ peak }: { peak: number }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const level = Math.min(1, Math.sqrt(peak));
  return <View style={styles.meter}><View style={[styles.meterFill, { width: `${level * 100}%`, backgroundColor: level > 0.9 ? colors.red : level > 0.7 ? colors.warnFill : colors.mint }]} /></View>;
}

function Chip({ label, active, onPress, icon }: { label: string; active?: boolean; onPress: () => void; icon?: ReactNode }) {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  return <Pressable style={[styles.chip, fill, active && styles.chipActive]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!active }} accessibilityLabel={label}>
    {icon}<Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>{label}</Text>
  </Pressable>;
}

function MuteButton({ muted, onPress, label, mic }: { muted: boolean; onPress: () => void; label: string; mic?: boolean }) {
  const { colors } = useTheme();
  const Icon = mic ? (muted ? MicOff : Mic) : (muted ? VolumeX : Volume2);
  return <Pressable onPress={onPress} hitSlop={8} accessibilityRole="switch" accessibilityState={{ checked: muted }} accessibilityLabel={`Mute ${label}`}>
    <Icon size={18} color={muted ? colors.red : colors.text} strokeWidth={2} />
  </Pressable>;
}

function Frame({ title, error, children }: { title: string; error?: string | null; children: ReactNode }) {
  const styles = useStyles(makeStyles);
  return <View style={styles.root}>
    <Text style={styles.title} numberOfLines={1}>{title}</Text>
    {children}
    {error ? <Text style={styles.error} numberOfLines={2}>{error}</Text> : null}
  </View>;
}

function Empty({ text }: { text: string }) {
  const styles = useStyles(makeStyles);
  return <View style={styles.center}><Text style={styles.muted}>{text}</Text></View>;
}

const AUDIO_TITLES: Record<string, string> = {
  mixer: 'Mixer', devices: 'Devices', balance: 'Balance', meters: 'Levels', spectrum: 'Spectrum', panic: 'Emergency mute', mics_off: 'Mics off',
  microphone: 'Microphone', outputs: 'Outputs', inputs: 'Inputs', profiles: 'Audio profiles', ducking: 'Ducking', routing: 'App routing', listen: 'Listen to PC',
};

/** The PC's sound, one PhoneBox control per design. */
export function AudioWidget({ connected, focused, face = 'mixer' }: { connected: boolean; focused: boolean; face?: string }) {
  const live = connected && focused;
  const fast = face === 'meters' || face === 'microphone' || face === 'mixer' || face === 'devices' || face === 'balance';
  const { state, error, act } = useAudioDeck(live && face !== 'spectrum', fast ? 250 : 1500);
  const title = AUDIO_TITLES[face] ?? 'Audio';
  if (face === 'spectrum') return <Frame title={title}><Spectrum live={live} /></Frame>;
  if (!connected) return <Frame title={title}><Empty text="Connect to control this PC’s sound" /></Frame>;
  if (!state) return <Frame title={title}><Empty text="Loading…" /></Frame>;
  if (!state.available) return <Frame title={title}><Empty text="Sound controls need Windows" /></Frame>;
  return <Frame title={title} error={error}><AudioFace face={face} state={state} act={act} /></Frame>;
}

type Act = (kind: string, fields?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;

function AudioFace({ face, state, act }: { face: string; state: AudioState; act: Act }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const fill = useInnerFill();
  const outputs = state.devices.filter((d) => d.direction === 'output');
  const inputs = state.devices.filter((d) => d.direction === 'input');
  const defaultOf = (list: Device[]) => list.find((d) => d.defaultFor.includes(0)) ?? list[0];
  const [chosen, setChosen] = useState<string | null>(null);
  const deviceRow = (device: Device) => <View key={device.id} style={[styles.row, fill]}>
    <View style={styles.rowHead}><MuteButton muted={device.muted} mic={device.direction === 'input'} label={device.name} onPress={() => void act('device', { id: device.id, muted: !device.muted })} /><Text style={styles.rowTitle} numberOfLines={1}>{device.name}</Text><Text style={styles.value}>{device.volume}</Text></View>
    <Fader value={device.volume} label={device.name} onChange={(value) => void act('device', { id: device.id, value })} />
    <Meter peak={device.peak} />
  </View>;
  switch (face) {
    case 'mixer':
      return state.apps.length === 0 ? <Empty text="No app is playing sound" /> : <ScrollView style={styles.fill} contentContainerStyle={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {state.apps.map((app) => <View key={app.app} style={[styles.row, fill]}>
          <View style={styles.rowHead}><MuteButton muted={app.muted} label={app.app} onPress={() => void act('app', { id: app.app, muted: !app.muted })} /><Text style={styles.rowTitle} numberOfLines={1}>{app.app}</Text><Text style={styles.value}>{app.volume}</Text></View>
          <Fader value={app.volume} label={`${app.app} volume`} onChange={(value) => void act('app', { id: app.app, value })} />
          <Meter peak={app.peak} />
        </View>)}
      </ScrollView>;
    case 'devices':
      return <ScrollView style={styles.fill} contentContainerStyle={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>{[...outputs, ...inputs].map(deviceRow)}</ScrollView>;
    case 'meters':
      return <ScrollView style={styles.fill} contentContainerStyle={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {state.devices.map((device) => <View key={device.id} style={styles.meterRow}><Text style={styles.small} numberOfLines={1}>{device.name}</Text><Meter peak={device.muted ? 0 : device.peak} /></View>)}
      </ScrollView>;
    case 'balance': {
      const device = outputs.find((d) => d.id === chosen) ?? defaultOf(outputs);
      if (!device) return <Empty text="No speakers" />;
      const next = () => setChosen(outputs[(outputs.indexOf(device) + 1) % outputs.length].id);
      return <View style={styles.list}>
        <Pressable onPress={next} accessibilityRole="button" accessibilityLabel={`${device.name}; tap for the next output`}><Text style={styles.rowTitle} numberOfLines={1}>{device.name}</Text></Pressable>
        {device.channels ? (['left', 'right'] as const).map((side, index) => <View key={side} style={styles.balanceRow}>
          <Text style={styles.small}>{side === 'left' ? 'L' : 'R'}</Text>
          <View style={styles.fill}><Fader value={device.channels![index]} label={`${side} channel`} onChange={(value) => void act('device', { id: device.id, op: side, value })} /></View>
          <Text style={styles.value}>{device.channels![index]}</Text>
        </View>) : <Text style={styles.muted}>This output has one channel</Text>}
        <Meter peak={device.peak} />
      </View>;
    }
    case 'outputs':
    case 'inputs': {
      const list = face === 'outputs' ? outputs : inputs;
      return list.length === 0 ? <Empty text={face === 'outputs' ? 'No speakers' : 'No microphones'} /> : <ScrollView style={styles.fill} contentContainerStyle={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {list.map((device) => <Chip key={device.id} label={device.name} active={device.defaultFor.includes(0)} onPress={() => void act('default', { id: device.id })}
          icon={face === 'outputs' ? <Headphones size={16} color={device.defaultFor.includes(0) ? colors.onAccent : colors.text} /> : <Mic size={16} color={device.defaultFor.includes(0) ? colors.onAccent : colors.text} />} />)}
      </ScrollView>;
    }
    case 'microphone': {
      const mic = inputs.find((d) => d.id === chosen) ?? defaultOf(inputs);
      if (!mic) return <Empty text="No microphone" />;
      return <View style={styles.list}>
        <Pressable onPress={() => setChosen(inputs[(inputs.indexOf(mic) + 1) % inputs.length].id)} accessibilityRole="button" accessibilityLabel={`${mic.name}; tap for the next microphone`}><Text style={styles.rowTitle} numberOfLines={1}>{mic.name}</Text></Pressable>
        <View style={styles.rowHead}><MuteButton mic muted={mic.muted} label={mic.name} onPress={() => void act('device', { id: mic.id, muted: !mic.muted })} /><View style={styles.fill}><Fader value={mic.volume} label="Microphone gain" onChange={(value) => void act('device', { id: mic.id, value })} /></View><Text style={styles.value}>{mic.volume}</Text></View>
        <Meter peak={mic.muted ? 0 : mic.peak} />
        <TalkButton mic={mic.id} act={act} />
      </View>;
    }
    case 'panic':
    case 'mics_off':
      return <View style={styles.buttons}>
        <Pressable style={[styles.bigButton, styles.danger]} onPress={() => void act(face === 'panic' ? 'panic' : 'mics-off')} accessibilityRole="button" accessibilityLabel={face === 'panic' ? 'Mute every speaker and microphone' : 'Mute every microphone and stop the camera'}>
          {face === 'panic' ? <VolumeX size={22} color={colors.onAccent} /> : <MicOff size={22} color={colors.onAccent} />}
          <Text style={styles.bigText}>{face === 'panic' ? 'Mute everything' : 'Mics off, camera off'}</Text>
        </Pressable>
        {state.micsToUnmute > 0 ? <Chip label={`Unmute ${state.micsToUnmute === 1 ? 'microphone' : `${state.micsToUnmute} microphones`}`} onPress={() => void act('mics-on')} icon={<Mic size={16} color={colors.text} />} /> : null}
      </View>;
    case 'profiles':
      return state.profiles.length === 0 ? <Empty text="Save audio profiles in Open Dock on the PC" /> : <ScrollView style={styles.fill} contentContainerStyle={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {state.profiles.map((profile) => <Chip key={profile.id} label={profile.label} onPress={() => void act('profile', { id: profile.id })} />)}
      </ScrollView>;
    case 'ducking':
      return <View style={styles.list}>
        <Chip label={state.ducking === null ? 'Ducking off' : `Ducking on · apps at ${state.ducking}%`} active={state.ducking !== null} onPress={() => void act('duck', { op: state.ducking === null ? 'on' : 'off', value: state.ducking ?? 25 })} />
        <View style={styles.wrap}>{[10, 25, 50].map((level) => <Chip key={level} label={`${level}%`} active={state.ducking === level} onPress={() => void act('duck', { op: 'on', value: level })} />)}</View>
        <Text style={styles.small}>Lowers app sound while your microphone hears you</Text>
      </View>;
    case 'routing': {
      const routes = state.pads.filter((pad) => pad.kind === 'route');
      return !state.routing ? <Empty text="Choose SoundVolumeView in Open Dock on the PC" /> : routes.length === 0 ? <Empty text="Add app routes in Open Dock on the PC" />
        : <ScrollView style={styles.fill} contentContainerStyle={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>{routes.map((pad) => <Chip key={pad.id} label={pad.label} onPress={() => void act('pad', { id: pad.id })} />)}</ScrollView>;
    }
    case 'listen':
      return <Listen allowed={state.allowListening} />;
    default:
      return <Empty text="Unknown design" />;
  }
}

/** Hold to talk: opens the microphone while held (renewed each second), and puts its mute back on release. */
function TalkButton({ mic, act }: { mic: string; act: Act }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const lease = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [held, setHeld] = useState(false);
  const end = () => {
    setHeld(false);
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    if (lease.current) void act('ptt', { op: 'end', lease: lease.current });
    lease.current = null;
  };
  useEffect(() => end, []); // eslint-disable-line react-hooks/exhaustive-deps
  const begin = async () => {
    setHeld(true);
    const reply = await act('ptt', { op: 'begin', id: mic });
    if (typeof reply?.lease !== 'string') { setHeld(false); return; }
    lease.current = reply.lease;
    timer.current = setInterval(() => { if (lease.current) void act('ptt', { op: 'renew', lease: lease.current }); }, 1000);
  };
  return <Pressable style={[styles.bigButton, held ? styles.danger : styles.accentButton]} onPressIn={() => void begin()} onPressOut={end} accessibilityRole="button" accessibilityLabel="Hold to talk">
    <Mic size={20} color={colors.onAccent} /><Text style={styles.bigText}>{held ? 'Talking…' : 'Hold to talk'}</Text>
  </Pressable>;
}

/** Spectrum bars with falling peak caps. */
function Spectrum({ live }: { live: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { ask } = usePcConnection();
  const [{ bands, peaks }, setFrame] = useState<{ bands: number[]; peaks: number[] }>({ bands: [], peaks: [] });
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!live) return;
    let running = true;
    const loop = async () => {
      while (running) {
        const started = Date.now();
        const reply = await ask('spectrum', {}, 2000);
        const next = Array.isArray(reply?.bands) ? reply.bands.slice(0, 64).map((value) => num(value)) : [];
        if (running) setFrame((last) => ({ bands: next, peaks: next.map((value, index) => Math.max(value, (last.peaks[index] ?? 0) - 2)) }));
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, 66 - (Date.now() - started))));
      }
    };
    void loop();
    return () => { running = false; };
  }, [live, ask]);
  // As many bars as fit at 4 px or wider, each the loudest of the bands it covers.
  const count = Math.max(1, Math.min(bands.length || 1, Math.floor(width / 6)));
  const group = (values: number[]) => Array.from({ length: count }, (_, index) => Math.max(0, ...values.slice(Math.floor(index * values.length / count), Math.floor((index + 1) * values.length / count))));
  const shown = group(bands);
  const caps = group(peaks);
  return <View style={styles.spectrum} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
    {bands.length === 0 ? <Empty text={live ? 'Waiting for sound…' : 'Connect to see what this PC plays'} /> : shown.map((level, index) => <View key={index} style={styles.bandColumn}>
      <View style={[styles.cap, { bottom: `${caps[index]}%`, backgroundColor: colors.text }]} />
      <View style={[styles.band, { height: `${Math.max(2, level)}%`, backgroundColor: colors.accent }]} />
    </View>)}
  </View>;
}

/** Plays this PC's sound on the phone through a WebView audio element, with a one-use ticket from the PC. */
function Listen({ allowed }: { allowed: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { ask, pcAddress } = usePcConnection();
  const [stream, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Turning listening off on the PC ends the stream there; the player goes with it.
  const source = allowed ? stream : null;
  const start = async () => {
    const reply = await ask('listen_ticket');
    if (typeof reply?.ticket !== 'string' || !pcAddress) { setError(str(reply?.error) || 'The PC did not answer'); return; }
    setError(null);
    setSource(`http://${pcAddress}/listen?ticket=${reply.ticket}`);
  };
  if (!allowed) return <Empty text="Turn on listening in Open Dock on the PC" />;
  return <View style={styles.buttons}>
    <Pressable style={[styles.bigButton, styles.accentButton]} onPress={() => (source ? setSource(null) : void start())} accessibilityRole="button" accessibilityLabel={source ? 'Stop listening' : 'Listen to this PC'}>
      {source ? <Square size={20} color={colors.onAccent} /> : <Headphones size={20} color={colors.onAccent} />}
      <Text style={styles.bigText}>{source ? 'Stop listening' : 'Listen'}</Text>
    </Pressable>
    {error ? <Text style={styles.error}>{error}</Text> : null}
    {source ? <WebView style={styles.hidden} originWhitelist={['*']} mediaPlaybackRequiresUserAction={false} allowsInlineMediaPlayback
      source={{ html: `<audio autoplay src="${source}"></audio><script>document.querySelector('audio').onerror=()=>window.ReactNativeWebView.postMessage('error')</script>` }}
      onMessage={() => { setSource(null); setError('The stream stopped'); }} /> : null}
  </View>;
}

const MUSIC_TITLES: Record<string, string> = {
  modes: 'Shuffle and repeat', sleep: 'Sleep timer', queue: 'Up next', favorite: 'Save to library', playlists: 'Playlists', plex_queue: 'Plex', plex_playlists: 'Plex playlists',
  radio: 'Radio', soundboard: 'Soundboard', pads: 'MIDI and OSC',
};

/** Music beyond Now Playing, one PhoneBox control per design. */
export function MusicWidget({ connected, focused, face = 'modes' }: { connected: boolean; focused: boolean; face?: string }) {
  const service = face === 'queue' || face === 'favorite' ? 'spotify' : face === 'plex_queue' ? 'plex' : null;
  const { state, error, act, ask } = useAudioDeck(connected && focused && !service, face === 'sleep' ? 1000 : 2000);
  const title = MUSIC_TITLES[face] ?? 'Music';
  if (!connected) return <Frame title={title}><Empty text="Connect to control this PC’s music" /></Frame>;
  if (service) return <ServiceFace service={service} face={face} live={focused} ask={ask} />;
  if (!state) return <Frame title={title}><Empty text="Loading…" /></Frame>;
  return <Frame title={title} error={error}><MusicFace face={face} state={state} act={act} /></Frame>;
}

function MusicFace({ face, state, act }: { face: string; state: AudioState; act: Act }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (face !== 'sleep') return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [face]);
  const pads = (kinds: string[], empty: string, icon?: (pad: Pad) => ReactNode, op = '') => {
    const list = state.pads.filter((pad) => kinds.includes(pad.kind));
    return list.length === 0 ? <Empty text={empty} /> : <ScrollView style={styles.fill} contentContainerStyle={styles.wrap} nestedScrollEnabled showsVerticalScrollIndicator={false}>
      {list.map((pad) => <Chip key={pad.id} label={pad.label} active={pad.playing} icon={icon?.(pad)} onPress={() => void act('pad', { id: pad.id, op })} />)}
    </ScrollView>;
  };
  switch (face) {
    case 'modes':
      if (!state.player) return <Empty text="Nothing is playing" />;
      if (state.shuffle === null && state.repeat === null) return <Empty text="This player has no shuffle or repeat" />;
      return <View style={styles.wrap}>
        {state.shuffle !== null ? <Chip label={state.shuffle ? 'Shuffle on' : 'Shuffle off'} active={state.shuffle} icon={<Shuffle size={16} color={state.shuffle ? colors.onAccent : colors.text} />} onPress={() => void act('shuffle', { op: state.shuffle ? 'off' : 'on' })} /> : null}
        {state.repeat !== null ? <Chip label={state.repeat === 'track' ? 'Repeat one' : state.repeat === 'list' ? 'Repeat all' : 'Repeat off'} active={state.repeat !== 'none'}
          icon={state.repeat === 'track' ? <Repeat1 size={16} color={colors.onAccent} /> : <Repeat size={16} color={state.repeat === 'list' ? colors.onAccent : colors.text} />}
          onPress={() => void act('repeat', { op: state.repeat === 'none' ? 'list' : state.repeat === 'list' ? 'track' : 'none' })} /> : null}
      </View>;
    case 'sleep': {
      const timer = state.sleep.find((item) => item.player === state.player) ?? state.sleep[0];
      if (timer) {
        const left = Math.max(0, timer.at - now);
        const minutes = Math.floor(left / 60000);
        return <View style={styles.buttons}>
          <Text style={styles.big}>{minutes}:{String(Math.floor(left / 1000) % 60).padStart(2, '0')}</Text>
          <Text style={styles.small}>Fades out over the last 30 seconds, then pauses</Text>
          <Chip label="Cancel" onPress={() => void act('sleep', { id: timer.player, value: 0 })} />
        </View>;
      }
      if (!state.player) return <Empty text="Play something to set a timer" />;
      return <View style={styles.wrap}>{[15, 30, 45, 60, 90].map((minutes) => <Chip key={minutes} label={`${minutes} min`} onPress={() => void act('sleep', { id: state.player, value: minutes })} />)}</View>;
    }
    case 'playlists': return pads(['playlist'], 'Add Spotify playlists in Open Dock on the PC');
    case 'plex_playlists': return pads(['plex_playlist'], 'Add Plex playlists in Open Dock on the PC');
    case 'radio': return pads(['radio'], 'Add radio stations in Open Dock on the PC', (pad) => <Radio size={16} color={pad.playing ? colors.onAccent : colors.text} />, 'toggle');
    case 'soundboard':
      return <View style={styles.fill}>
        {pads(['sound'], 'Add sounds in Open Dock on the PC', (pad) => pad.playing ? <Pause size={16} color={colors.onAccent} /> : <Play size={16} color={colors.text} />)}
        {state.pads.some((pad) => pad.kind === 'sound' && pad.playing) ? <Chip label="Stop sounds" onPress={() => void act('sound-stop')} icon={<Square size={16} color={colors.text} />} /> : null}
      </View>;
    case 'pads': return pads(['midi', 'osc'], 'Add MIDI or OSC pads in Open Dock on the PC');
    default: return <Empty text="Unknown design" />;
  }
}

/** Spotify's or Plex's current item and queue; tap a queued track to play it, or save the current one (Spotify). */
function ServiceFace({ service, face, live, ask }: { service: 'spotify' | 'plex'; face: string; live: boolean; ask: (type: string, payload?: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown> | null> }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const fill = useInnerFill();
  const [state, setState] = useState<Service | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!live) return;
    let running = true;
    const read = () => void ask('music_state', { service }, 12000).then((raw) => { if (running) setState(readService(raw)); });
    read();
    const timer = setInterval(read, 5000);
    return () => { running = false; clearInterval(timer); };
  }, [live, ask, service, tick]);
  const act = async (action: string, id = '') => {
    haptic.select();
    const reply = await ask('music_act', { service, action, id }, 12000);
    setError(reply?.ok === true ? null : str(reply?.error) || 'The PC did not answer');
    setTick((count) => count + 1);
  };
  const title = MUSIC_TITLES[face] ?? 'Music';
  if (!state) return <Frame title={title}><Empty text="Loading…" /></Frame>;
  if (!state.connected) return <Frame title={title}><Empty text={state.error ?? `Connect ${service === 'spotify' ? 'Spotify' : 'Plex'} in Open Dock on the PC`} /></Frame>;
  const cover = (track: Track, size: number) => track.image ? <Image source={{ uri: track.image }} style={{ width: size, height: size, borderRadius: 6 }} accessibilityIgnoresInvertColors /> : null;
  if (face === 'favorite') {
    return <Frame title={title} error={error}>{state.current ? <View style={styles.buttons}>
      {cover(state.current, 56)}
      <Text style={styles.rowTitle} numberOfLines={1}>{state.current.name}</Text>
      {state.current.artist ? <Text style={styles.small} numberOfLines={1}>{state.current.artist}</Text> : null}
      <Chip label="Save to your library" onPress={() => void act('favorite')} icon={<Heart size={16} color={colors.text} />} />
    </View> : <Empty text="Nothing is playing on Spotify" />}</Frame>;
  }
  return <Frame title={title} error={error ?? state.error}>
    {state.current ? <View style={[styles.row, styles.rowHead, fill]}>{cover(state.current, 36)}<View style={styles.fill}><Text style={styles.rowTitle} numberOfLines={1}>{state.current.name}</Text>{state.current.artist ? <Text style={styles.small} numberOfLines={1}>{state.current.artist}</Text> : null}</View></View> : null}
    {state.queue.length === 0 ? <Empty text="Nothing is queued" /> : <ScrollView style={styles.fill} contentContainerStyle={styles.list} nestedScrollEnabled showsVerticalScrollIndicator={false}>
      {state.queue.map((track, index) => <Pressable key={`${track.id}-${index}`} style={[styles.row, styles.rowHead, fill]} onPress={() => void act('play-queued', track.id)} accessibilityRole="button" accessibilityLabel={`Play ${track.name}`}>
        {cover(track, 28)}<View style={styles.fill}><Text style={styles.rowTitle} numberOfLines={1}>{track.name}</Text>{track.artist ? <Text style={styles.small} numberOfLines={1}>{track.artist}</Text> : null}</View>
      </Pressable>)}
    </ScrollView>}
  </Frame>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  root: { flex: 1, width: '100%', gap: 6 },
  title: { color: colors.muted, fontSize: 11, fontWeight: '600', letterSpacing: 0.6, textTransform: 'uppercase' },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  small: { color: colors.muted, fontSize: 11 },
  error: { color: colors.red, fontSize: 11 },
  list: { gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  row: { gap: 5, paddingHorizontal: 8, paddingVertical: 7, borderRadius: 10, backgroundColor: colors.bg },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowTitle: { flex: 1, color: colors.text, fontSize: 13, fontWeight: '600' },
  value: { color: colors.muted, fontSize: 11, minWidth: 24, textAlign: 'right', fontVariant: ['tabular-nums'] },
  fader: { height: 22, borderRadius: 11, backgroundColor: colors.panelRaised, overflow: 'hidden', justifyContent: 'center' },
  faderFill: { height: '100%', borderRadius: 11 },
  meter: { height: 4, borderRadius: 2, backgroundColor: colors.panelRaised, overflow: 'hidden' },
  meterFill: { height: '100%' },
  meterRow: { gap: 3 },
  balanceRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
  chipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.text, fontSize: 13, fontWeight: '600', flexShrink: 1 },
  chipTextActive: { color: colors.onAccent },
  buttons: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  bigButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, alignSelf: 'stretch', paddingVertical: 14, borderRadius: 14 },
  danger: { backgroundColor: colors.red },
  accentButton: { backgroundColor: colors.accent },
  bigText: { color: colors.onAccent, fontSize: 15, fontWeight: '700' },
  big: { color: colors.text, fontSize: 32, fontWeight: '700', fontVariant: ['tabular-nums'] },
  spectrum: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  bandColumn: { flex: 1, height: '100%', justifyContent: 'flex-end' },
  band: { borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  cap: { position: 'absolute', left: 0, right: 0, height: 2 },
  hidden: { width: 1, height: 1, opacity: 0 },
});
