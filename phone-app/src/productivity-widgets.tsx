import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Animated, Easing, ScrollView, StyleSheet, Text, TextInput, Vibration, View } from 'react-native';
import { BatteryCharging, Check, ChevronLeft, ChevronRight, Circle as Dot, Lock, Minus, MonitorOff, Moon, Pause, Play, Plus, Power, RotateCcw, Square, Sun } from 'lucide-react-native';
import { useBatteryLevel, useBatteryState, BatteryState } from 'expo-battery';
import Svg, { Circle, Path } from 'react-native-svg';
import { WebView } from 'react-native-webview';
import { usePcConnection } from './connection';
import { Field, getJson, InfoFace, makeStyles, Options, Shell, Size, Status, useRemote, useSaved, useScale, weatherOf } from './info-widgets';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { PRAYERS, prayerTimes } from './prayer-times';
import { useStyles, useTheme } from './theme';
import { fade } from './wallpaper';
import { useInnerFill } from './widget-fill';
import { own } from './translate';

// Productivity and system tiles (PhoneBox parity, group D). The first half lives on the phone alone; the second asks
// the PC (pc-companion/src-tauri/src/productivity) and runs only what was set up there, by id.

const FACES = ['worldclock', 'progress', 'pomodoro', 'focuslog', 'water', 'forecast', 'sunmoon', 'air', 'note', 'checklist', 'counter', 'breathe', 'label', 'battery', 'month', 'stack', 'meetingtimer', 'prayer', 'pages',
  'agenda', 'processes', 'meters', 'batteries', 'computers', 'rules', 'powerplans', 'desktops', 'systemkeys', 'power', 'presentation', 'html', 'push',
  'tasks', 'devservers', 'scripts', 'services', 'snippets', 'projects', 'layouts', 'displays', 'focusmodes', 'meetings'] as const;
export const isProductivityFace = (face?: string) => !!face && (FACES as readonly string[]).includes(face);

const useOptions = () => useContext(Options);
const useStyle = (fallback: string) => useOptions().style ?? fallback;
const items = (options: { items?: string[] }) => options.items ?? [];
const today = (at = new Date()) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
const pad = (n: number) => String(n).padStart(2, '0');
const mmss = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
const bytes = (n: number) => n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;

function useNow(every: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), every); return () => clearInterval(id); }, [every]);
  return now;
}

/** A thin progress bar in theme colours. */
function Bar({ value, color }: { value: number; color?: string }) {
  const { colors } = useTheme();
  return <View style={[local.bar, { backgroundColor: colors.border }]}><View style={[local.barFill, { width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`, backgroundColor: color ?? colors.accent }]} /></View>;
}

function Ring({ value, size, color, children }: { value: number; size: number; color?: string; children?: React.ReactNode }) {
  const { colors } = useTheme();
  const stroke = Math.max(4, size / 14), radius = (size - stroke) / 2, around = 2 * Math.PI * radius;
  return <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
    <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
      <Circle cx={size / 2} cy={size / 2} r={radius} stroke={colors.border} strokeWidth={stroke} fill="none" />
      <Circle cx={size / 2} cy={size / 2} r={radius} stroke={color ?? colors.accent} strokeWidth={stroke} fill="none" strokeLinecap="round" strokeDasharray={`${around} ${around}`} strokeDashoffset={around * (1 - Math.min(1, Math.max(0, value)))} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </Svg>
    {children}
  </View>;
}

function Button({ label, onPress, onLongPress, active, icon, disabled, grow }: { label: string; onPress?: () => void; onLongPress?: () => void; active?: boolean; icon?: React.ReactNode; disabled?: boolean; grow?: boolean }) {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  const { colors } = useTheme();
  return <Pressable style={[styles.chip, fill, local.button, grow && local.grow, active && { backgroundColor: colors.pressed }, disabled && local.disabled]} disabled={disabled} onPress={onPress ? () => { haptic.select(); onPress(); } : undefined} onLongPress={onLongPress} delayLongPress={700} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }}>
    {icon}<Text style={[styles.chipText, active && { color: colors.text }]} numberOfLines={1}>{label}</Text>
  </Pressable>;
}

// --- Time -------------------------------------------------------------------------------------------------------

const ZONES = ['America/New_York', 'Europe/London', 'Asia/Tokyo'];
function WorldClock() {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  const scale = useScale();
  const options = useOptions();
  const style = useStyle('list');
  const [config, save] = useSaved('worldclock', { zones: ZONES.join(', ') });
  const [editing, setEditing] = useState(false);
  const now = useNow(10_000);
  // "Tokyo=Asia/Tokyo" names a zone; a bare zone shows its city.
  const zones = (items(options).length ? items(options) : config.zones.split(',')).map((entry) => entry.trim()).filter(Boolean).slice(0, 8).map((entry) => {
    const [name, zone] = entry.includes('=') ? entry.split('=').map((part) => part.trim()) : [entry.split('/').pop()!.replace(/_/g, ' '), entry];
    try {
      const time = new Date(now).toLocaleTimeString(undefined, { timeZone: zone, hour: '2-digit', minute: '2-digit' });
      const day = new Date(now).toLocaleDateString(undefined, { timeZone: zone, weekday: 'short' });
      return { name, time, day };
    } catch { return { name, time: '—', day: 'unknown zone' }; }
  });
  return <Shell title="World clocks" onEdit={items(options).length ? undefined : () => setEditing(!editing)} editing={editing}>
    {editing ? <View style={styles.center}><Text style={styles.muted}>Time zones, comma separated</Text><Field label="Time zones" value={config.zones} placeholder="Europe/Paris, Asia/Kolkata" onSave={(zones) => { save({ zones }); setEditing(false); }} /></View>
      : <ScrollView style={styles.fill} contentContainerStyle={style === 'cards' ? styles.tiles : undefined} nestedScrollEnabled showsVerticalScrollIndicator={false}>
        {zones.map((zone) => style === 'cards'
          ? <View key={zone.name} style={[styles.tile, fill]}><Text style={styles.faint} numberOfLines={1}>{zone.name}</Text><Text style={[styles.big, { fontSize: Math.round(26 * scale) }]}>{zone.time}</Text><Text style={styles.faint}>{zone.day}</Text></View>
          : <View key={zone.name} style={styles.quoteRow}><Text style={styles.symbol} numberOfLines={1}>{zone.name}</Text><Text style={styles.faint}>{zone.day}</Text><Text style={[styles.small, { fontSize: Math.round(16 * scale) }]}>{zone.time}</Text></View>)}
      </ScrollView>}
  </Shell>;
}

function TimeProgress() {
  const styles = useStyles(makeStyles);
  const style = useStyle('bars');
  const scale = useScale();
  const now = new Date(useNow(60_000));
  const span = (from: Date, to: Date) => (now.getTime() - from.getTime()) / (to.getTime() - from.getTime());
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const monday = new Date(y, m, d - ((now.getDay() + 6) % 7));
  const parts: [string, number][] = [
    ['Day', span(new Date(y, m, d), new Date(y, m, d + 1))],
    ['Week', span(monday, new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7))],
    ['Month', span(new Date(y, m, 1), new Date(y, m + 1, 1))],
    ['Year', span(new Date(y, 0, 1), new Date(y + 1, 0, 1))],
  ];
  if (style === 'rings') return <Shell title="Time progress"><View style={[styles.center, styles.row, { flexWrap: 'wrap' }]}>{parts.map(([name, value]) => <View key={name} style={styles.team}>
    <Ring value={value} size={Math.round(52 * scale)}><Text style={styles.small}>{Math.floor(value * 100)}%</Text></Ring><Text style={styles.faint}>{name}</Text>
  </View>)}</View></Shell>;
  return <Shell title="Time progress"><View style={[styles.fill, { justifyContent: 'space-around' }]}>{parts.map(([name, value]) => <View key={name} style={{ gap: 3 }}>
    <View style={[styles.row, { justifyContent: 'space-between' }]}><Text style={styles.muted}>{name}</Text><Text style={styles.small}>{(value * 100).toFixed(name === 'Year' ? 1 : 0)}%</Text></View><Bar value={value} />
  </View>)}</View></Shell>;
}

type Pomodoro = { phase: 'focus' | 'break' | 'long'; round: number; endsAt: number | null; left: number };
function PomodoroTile() {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  const { colors } = useTheme();
  const scale = useScale();
  const { width, height } = useContext(Size);
  const style = useStyle('ring');
  // Minutes from the PC: focus, break, long break, rounds before the long break.
  const [focus = 25, short = 5, long = 15, every = 4] = items(useOptions()).map(Number).map((n) => Number.isFinite(n) && n > 0 ? Math.min(180, n) : undefined);
  const length = (phase: Pomodoro['phase']) => (phase === 'focus' ? focus : phase === 'break' ? short : long) * 60_000;
  const [state, save] = useSaved<Pomodoro>('pomodoro', { phase: 'focus', round: 1, endsAt: null, left: focus * 60_000 });
  const [log, saveLog] = useSaved<{ days: Record<string, number> }>('focuslog', { days: {} });
  const now = useNow(500);
  const left = state.endsAt === null ? state.left : Math.max(0, state.endsAt - now);
  useEffect(() => {
    if (state.endsAt === null || now < state.endsAt) return;
    Vibration.vibrate([0, 400, 200, 400]);
    if (state.phase === 'focus') { const key = today(); saveLog({ days: { ...Object.fromEntries(Object.entries(log.days).slice(-30)), [key]: (log.days[key] ?? 0) + focus } }); }
    const next: Pomodoro['phase'] = state.phase !== 'focus' ? 'focus' : state.round % every === 0 ? 'long' : 'break';
    // The next step starts at once, like a kitchen timer flipping over.
    save({ phase: next, round: state.phase === 'focus' ? state.round : state.round + 1, endsAt: Date.now() + length(next), left: length(next) });
  });
  const running = state.endsAt !== null;
  const toggle = () => { haptic.select(); save(running ? { endsAt: null, left } : { endsAt: Date.now() + (left || length(state.phase)) }); };
  const reset = () => { haptic.impact(); save({ phase: 'focus', round: 1, endsAt: null, left: length('focus') }); };
  const skip = () => { haptic.select(); save({ endsAt: Date.now() }); };
  const label = state.phase === 'focus' ? `Focus · round ${state.round}` : state.phase === 'long' ? 'Long break' : 'Break';
  const tone = state.phase === 'focus' ? colors.red : colors.mint;
  const controls = <View style={styles.row}>
    <Pressable style={[styles.round, fill]} onPress={toggle} accessibilityRole="button" accessibilityLabel={running ? 'Pause' : 'Start'}>{running ? <Pause size={18} color={colors.text} /> : <Play size={18} color={colors.text} />}</Pressable>
    <Pressable style={[styles.round, fill]} onPress={skip} accessibilityRole="button" accessibilityLabel="Skip to the next step"><ChevronRight size={18} color={colors.text} /></Pressable>
    <Pressable style={[styles.round, fill]} onPress={reset} accessibilityRole="button" accessibilityLabel="Reset"><RotateCcw size={18} color={colors.text} /></Pressable>
  </View>;
  if (style === 'classic') return <Shell title="Pomodoro"><View style={styles.center}><Text style={[styles.muted, { color: tone }]}>{label}</Text><Text style={[styles.huge, { fontSize: Math.round(44 * scale) }]}>{mmss(left)}</Text>{controls}</View></Shell>;
  const size = Math.max(60, Math.min(width, height - 90));
  return <Shell title="Pomodoro"><View style={styles.center}>
    <Ring value={1 - left / length(state.phase)} size={size} color={tone}><Text style={[styles.huge, { fontSize: Math.round(size / 4.5) }]}>{mmss(left)}</Text><Text style={styles.faint}>{label}</Text></Ring>
    {controls}
  </View></Shell>;
}

function FocusLog() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const [log] = useSaved<{ days: Record<string, number> }>('focuslog', { days: {} });
  useNow(60_000);
  const days = Array.from({ length: 7 }, (_, index) => { const at = new Date(); at.setDate(at.getDate() - 6 + index); return { label: at.toLocaleDateString(undefined, { weekday: 'narrow' }), minutes: log.days[today(at)] ?? 0 }; });
  const top = Math.max(25, ...days.map((day) => day.minutes));
  const total = days.reduce((sum, day) => sum + day.minutes, 0);
  return <Shell title="Focus this week"><Text style={styles.muted}>{Math.floor(total / 60)} h {total % 60} min</Text>
    <View style={[styles.fill, styles.row, { alignItems: 'flex-end' }]}>{days.map((day, index) => <View key={index} style={[local.grow, { alignItems: 'center', gap: 3, height: '100%', justifyContent: 'flex-end' }]}>
      <Text style={styles.faint}>{day.minutes || ''}</Text>
      <View style={{ width: '70%', height: `${Math.max(3, (day.minutes / top) * 70)}%`, borderRadius: 3, backgroundColor: index === 6 ? colors.accent : colors.borderActive }} />
      <Text style={styles.faint}>{day.label}</Text>
    </View>)}</View>
  </Shell>;
}

function Water() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const style = useStyle('glass');
  const goal = Math.min(10_000, Math.max(250, Number(items(useOptions())[0]) || 2000));
  const [log, save] = useSaved('water', { day: '', ml: 0 });
  const ml = log.day === today() ? log.ml : 0;
  const add = (amount: number) => { haptic.select(); save({ day: today(), ml: Math.max(0, ml + amount) }); };
  const buttons = <View style={styles.row}><Button label="−250" onPress={() => add(-250)} icon={<Minus size={14} color={colors.muted} />} /><Button label="+250 ml" onPress={() => add(250)} icon={<Plus size={14} color={colors.muted} />} /></View>;
  if (style === 'compact') return <Shell title="Water"><View style={[styles.center, { alignItems: 'stretch' }]}><Text style={[styles.big, { fontSize: Math.round(26 * scale) }]}>{ml} <Text style={styles.muted}>/ {goal} ml</Text></Text><Bar value={ml / goal} color={colors.blue} />{buttons}</View></Shell>;
  return <Shell title="Water"><View style={[styles.center, styles.row]}>
    <View style={[local.glass, { borderColor: colors.borderStrong }]}><View style={[local.water, { height: `${Math.min(100, (ml / goal) * 100)}%`, backgroundColor: fade(colors.blue, 0.6) }]} /></View>
    <View style={{ gap: 6 }}><Text style={[styles.big, { fontSize: Math.round(28 * scale) }]}>{ml}</Text><Text style={styles.muted}>of {goal} ml{ml >= goal ? ' · done' : ''}</Text>{buttons}</View>
  </View></Shell>;
}

function Month() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const now = new Date(useNow(60_000));
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, index) => index - offset + 1);
  return <Shell title={now.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}>
    <View style={[styles.fill, local.grid]}>
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => <Text key={`h${index}`} style={[styles.faint, local.cell]}>{day}</Text>)}
      {cells.map((day, index) => <View key={index} style={[local.cell, day === now.getDate() && { backgroundColor: colors.accent, borderRadius: 99 }]}>
        <Text style={[styles.small, day === now.getDate() && { color: colors.onAccent, fontWeight: '700' }]}>{day > 0 && day <= days ? day : ''}</Text>
      </View>)}
    </View>
  </Shell>;
}

function MeetingTimer() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const minutes = Math.min(600, Math.max(1, Number(items(useOptions())[0]) || 30));
  const [run, save] = useSaved<{ since: number | null }>('meetingtimer', { since: null });
  const now = useNow(1000);
  const elapsed = run.since === null ? 0 : now - run.since;
  const over = elapsed > minutes * 60_000;
  return <Shell title="Meeting"><Pressable style={styles.pageArea} onPress={() => { haptic.select(); save({ since: run.since === null ? Date.now() : null }); }} accessibilityRole="button" accessibilityLabel={run.since === null ? 'Start the meeting timer' : 'Stop the meeting timer'}>
    <Text style={[styles.huge, { fontSize: Math.round(44 * scale) }, over && { color: colors.red }]}>{mmss(elapsed)}</Text>
    <Text style={[styles.muted, over && { color: colors.red }]}>{run.since === null ? `${minutes} min · tap to start` : over ? `${mmss(elapsed - minutes * 60_000)} over` : `${mmss(minutes * 60_000 - elapsed)} left`}</Text>
    <Bar value={elapsed / (minutes * 60_000)} color={over ? colors.red : colors.mint} />
  </Pressable></Shell>;
}

// --- Weather and sky --------------------------------------------------------------------------------------------

/** The PC's city (first line), else the Weather tile's city on this phone. */
function useCity(): string {
  const options = useOptions();
  const [weather] = useSaved('weather', { city: '' });
  return items(options)[0] ?? options.city ?? weather.city;
}
async function place(city: string) {
  const found = (await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`)).results?.[0];
  if (!found) throw new Error('city');
  return found as { name: string; latitude: number; longitude: number };
}
function NeedCity({ name }: { name: string }) {
  const styles = useStyles(makeStyles);
  return <Shell title={name}><View style={styles.center}><Text style={styles.muted}>Set your city in a Weather tile first</Text></View></Shell>;
}

function ForecastTile({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const style = useStyle('hourly');
  const city = useCity();
  const { data, error, retry } = useRemote(async () => {
    const where = await place(city);
    const json = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${where.latitude}&longitude=${where.longitude}&hourly=temperature_2m,weather_code,precipitation_probability&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=7`);
    const hour = new Date().getHours();
    const start = (json.hourly.time as string[]).findIndex((time) => new Date(time).getTime() >= Date.now() - 3_600_000);
    return {
      place: where.name,
      hours: (json.hourly.time as string[]).slice(Math.max(0, start), Math.max(0, start) + 12).map((time, index) => ({ label: index === 0 ? 'Now' : `${pad((hour + index) % 24)}`, code: json.hourly.weather_code[start + index], temp: Math.round(json.hourly.temperature_2m[start + index]), rain: json.hourly.precipitation_probability[start + index] ?? 0 })),
      days: (json.daily.time as string[]).map((date, index) => ({ label: index === 0 ? 'Today' : new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' }), code: json.daily.weather_code[index], temp: Math.round(json.daily.temperature_2m_max[index]), low: Math.round(json.daily.temperature_2m_min[index]), rain: json.daily.precipitation_probability_max[index] ?? 0 })),
    };
  }, city, 30 * 60_000, on && !!city);
  if (!city) return <NeedCity name="Forecast" />;
  const rows = style === 'daily' ? data?.days : data?.hours;
  return <Shell title={data ? `${data.place} · ${style === 'daily' ? 'week' : 'next hours'}` : 'Forecast'}>
    {!rows ? <Status error={error === 'city' ? undefined : error} retry={retry} hint={error === 'city' ? `No city called “${city}”` : undefined} />
      : <ScrollView horizontal={style !== 'daily'} style={styles.fill} contentContainerStyle={style === 'daily' ? undefined : { gap: 10, alignItems: 'center' }} nestedScrollEnabled showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
        {rows.map((row, index) => { const Icon = weatherOf(row.code)[2]; return style === 'daily'
          ? <View key={index} style={styles.quoteRow}><Text style={[styles.small, local.day]}>{row.label}</Text><Icon size={16} color={colors.muted} /><Text style={styles.faint}>{row.rain}%</Text><Text style={styles.small}>{row.temp}° <Text style={styles.faint}>{'low' in row ? `${row.low}°` : ''}</Text></Text></View>
          : <View key={index} style={styles.day}><Text style={styles.faint}>{row.label}</Text><Icon size={18} color={colors.muted} /><Text style={styles.small}>{row.temp}°</Text><Text style={styles.faint}>{row.rain}%</Text></View>; })}
      </ScrollView>}
  </Shell>;
}

/** The moon's age in days (0 new, ~14.8 full) from a known new moon. */
const SYNODIC = 29.530588853;
export const moonAge = (at: number) => (((at - Date.UTC(2000, 0, 6, 18, 14)) / 86_400_000) % SYNODIC + SYNODIC) % SYNODIC;
const moonLit = (age: number) => (1 - Math.cos((2 * Math.PI * age) / SYNODIC)) / 2;
const moonName = (age: number) => ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'][Math.floor(((age / SYNODIC) * 8 + 0.5) % 8)];

function MoonDrawing({ age, size }: { age: number; size: number }) {
  const { colors } = useTheme();
  const r = size / 2, phase = age / SYNODIC;
  // The lit edge: a half circle, and an ellipse whose width follows how much is lit.
  const k = Math.cos(2 * Math.PI * phase) * r;
  const waxing = phase < 0.5;
  const sweep = waxing ? 1 : 0;
  const d = `M ${r} 0 A ${r} ${r} 0 0 ${sweep} ${r} ${size} A ${Math.abs(k)} ${r} 0 0 ${k > 0 ? 1 - sweep : sweep} ${r} 0 Z`;
  return <Svg width={size} height={size}><Circle cx={r} cy={r} r={r} fill={colors.border} /><Path d={d} fill={colors.text} /></Svg>;
}

function SunMoon({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const style = useStyle('sun');
  const city = useCity();
  const now = useNow(60_000);
  const { data, error, retry } = useRemote(async () => {
    const where = await place(city);
    const json = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${where.latitude}&longitude=${where.longitude}&daily=sunrise,sunset,uv_index_max&timezone=auto&forecast_days=1`);
    return { place: where.name, rise: new Date(json.daily.sunrise[0]).getTime(), set: new Date(json.daily.sunset[0]).getTime(), uv: Math.round(json.daily.uv_index_max[0] ?? 0) };
  }, `${city}-${today()}`, 60 * 60_000, on && !!city && style === 'sun');
  const age = moonAge(now);
  if (style === 'moon') {
    const toFull = ((SYNODIC / 2 - age) + SYNODIC) % SYNODIC, toNew = SYNODIC - age;
    return <Shell title="Moon"><View style={[styles.center, styles.row]}>
      <MoonDrawing age={age} size={Math.round(70 * scale)} />
      <View style={{ gap: 3 }}><Text style={styles.small}>{moonName(age)}</Text><Text style={styles.muted}>{Math.round(moonLit(age) * 100)}% lit</Text>
        <Text style={styles.faint}>{toFull < toNew ? `Full in ${Math.round(toFull)} d` : `New in ${Math.round(toNew)} d`}</Text></View>
    </View></Shell>;
  }
  if (!city) return <NeedCity name="Sun" />;
  if (!data) return <Shell title="Sun"><Status error={error} retry={retry} /></Shell>;
  const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const daylight = Math.max(0, data.set - Math.max(now, data.rise));
  return <Shell title={data.place}><View style={[styles.fill, { justifyContent: 'space-around' }]}>
    <View style={[styles.row, { justifyContent: 'space-between' }]}><View style={styles.row}><Sun size={18} color={colors.star} /><Text style={styles.small}>{time(data.rise)}</Text></View><View style={styles.row}><Moon size={16} color={colors.muted} /><Text style={styles.small}>{time(data.set)}</Text></View></View>
    <Bar value={(now - data.rise) / (data.set - data.rise)} color={colors.star} />
    <Text style={styles.muted}>{now > data.set ? 'The sun has set' : `${Math.floor(daylight / 3_600_000)} h ${Math.floor((daylight % 3_600_000) / 60_000)} min of daylight left`} · UV {data.uv}</Text>
    <View style={styles.row}><MoonDrawing age={age} size={Math.round(18 * scale)} /><Text style={styles.faint}>{moonName(age)} · {Math.round(moonLit(age) * 100)}%</Text></View>
  </View></Shell>;
}

const AQI: [number, string][] = [[20, 'Good'], [40, 'Fair'], [60, 'Moderate'], [80, 'Poor'], [100, 'Very poor'], [Infinity, 'Extremely poor']];
function AirQuality({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const style = useStyle('classic');
  const city = useCity();
  const { data, error, retry } = useRemote(async () => {
    const where = await place(city);
    const json = await getJson(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${where.latitude}&longitude=${where.longitude}&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone`);
    return { place: where.name, aqi: Math.round(json.current.european_aqi ?? 0), parts: [['PM2.5', json.current.pm2_5], ['PM10', json.current.pm10], ['NO₂', json.current.nitrogen_dioxide], ['O₃', json.current.ozone]] as [string, number][] };
  }, city, 30 * 60_000, on && !!city);
  if (!city) return <NeedCity name="Air quality" />;
  if (!data) return <Shell title="Air quality"><Status error={error} retry={retry} /></Shell>;
  const label = AQI.find(([max]) => data.aqi <= max)![1];
  const tone = data.aqi <= 40 ? colors.mint : data.aqi <= 60 ? colors.warn : colors.red;
  if (style === 'compact') return <Shell title=""><View style={[styles.center, styles.row]}><Text style={[styles.big, { color: tone, fontSize: Math.round(32 * scale) }]}>{data.aqi}</Text><Text style={styles.muted}>{label}{'\n'}{data.place}</Text></View></Shell>;
  return <Shell title={`Air · ${data.place}`}>
    <View style={styles.row}><Text style={[styles.huge, { color: tone, fontSize: Math.round(40 * scale) }]}>{data.aqi}</Text><Text style={styles.muted}>{label}{'\n'}European AQI</Text></View>
    <View style={styles.tiles}>{data.parts.map(([name, value]) => <View key={name} style={local.pollutant}><Text style={styles.faint}>{name}</Text><Text style={styles.small}>{value === null || value === undefined ? '—' : Math.round(value)} µg/m³</Text></View>)}</View>
  </Shell>;
}

// --- Personal ---------------------------------------------------------------------------------------------------

function Note() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const style = useStyle('paper');
  const fromPc = items(useOptions()).join('\n');
  const [note, save] = useSaved('note', { text: '' });
  const [text, setText] = useState(note.text || fromPc);
  return <Shell title={style === 'paper' ? '' : 'Note'}>
    <TextInput value={text} onChangeText={setText} onEndEditing={() => save({ text })} multiline placeholder="Write something…" placeholderTextColor={colors.faint} accessibilityLabel="Note"
      style={[styles.fill, { color: colors.text, fontSize: Math.round(15 * scale), textAlignVertical: 'top' }, style === 'paper' && { backgroundColor: fade(colors.star, 0.14), borderRadius: 8, padding: 10 }]} />
  </Shell>;
}

function Checklist() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const options = useOptions();
  const daily = (options.style ?? 'list') === 'daily';
  const [list, save] = useSaved<{ added: string[]; ticked: string[]; day: string }>('checklist', { added: [], ticked: [], day: '' });
  const [adding, setAdding] = useState(false);
  // A daily list starts fresh each morning.
  const ticked = daily && list.day !== today() ? [] : list.ticked;
  const all = [...items(options), ...list.added];
  const toggle = (item: string) => { haptic.select(); save({ day: today(), ticked: ticked.includes(item) ? ticked.filter((t) => t !== item) : [...ticked, item] }); };
  return <Shell title={`Checklist · ${ticked.filter((t) => all.includes(t)).length}/${all.length}`} onEdit={() => setAdding(!adding)} editing={adding}>
    {adding ? <Field label="New item" value="" placeholder="Add an item" onSave={(text) => { if (text) save({ added: [...list.added, text.slice(0, 80)].slice(-20) }); setAdding(false); }} /> : null}
    <ScrollView style={styles.fill} nestedScrollEnabled showsVerticalScrollIndicator={false}>{all.map((item, index) => {
      const done = ticked.includes(item);
      return <Pressable key={`${index}-${item}`} style={[styles.row, { minHeight: 34 }]} onPress={() => toggle(item)} onLongPress={index >= items(options).length ? () => save({ added: list.added.filter((a) => a !== item) }) : undefined} accessibilityRole="checkbox" accessibilityState={{ checked: done }}>
        {done ? <Check size={16} color={colors.mint} /> : <Dot size={16} color={colors.faint} />}<Text style={[styles.small, done && { color: colors.faint, textDecorationLine: 'line-through' }]} numberOfLines={2}>{item}</Text>
      </Pressable>;
    })}{all.length ? null : <Text style={styles.muted}>Tap the gear to add items</Text>}</ScrollView>
  </Shell>;
}

function Counter() {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  const { colors } = useTheme();
  const scale = useScale();
  const options = useOptions();
  const daily = (options.style ?? 'big') === 'daily';
  const [label, stepText] = items(options);
  const step = Math.max(1, Math.min(1000, Number(stepText) || 1));
  const [count, save] = useSaved('counter', { value: 0, day: '' });
  const value = daily && count.day !== today() ? 0 : count.value;
  const change = (by: number) => { haptic.select(); save({ value: Math.max(0, value + by), day: today() }); };
  return <Shell title={label || 'Counter'}><View style={[styles.center, styles.row, { gap: 14 }]}>
    <Pressable style={[styles.round, fill]} onPress={() => change(-step)} onLongPress={() => { haptic.impact(); save({ value: 0, day: today() }); }} accessibilityRole="button" accessibilityLabel={`Minus ${step}`} accessibilityHint="Hold to reset"><Minus size={18} color={colors.text} /></Pressable>
    <Pressable onPress={() => change(step)} accessibilityRole="button" accessibilityLabel={`Count ${value}, tap to add ${step}`}><Text style={[styles.huge, { fontSize: Math.round(52 * scale) }]}>{value}</Text></Pressable>
    <Pressable style={[styles.round, fill]} onPress={() => change(step)} accessibilityRole="button" accessibilityLabel={`Plus ${step}`}><Plus size={18} color={colors.text} /></Pressable>
  </View></Shell>;
}

const PATTERNS: Record<string, [string, number][]> = {
  box: [['Breathe in', 4], ['Hold', 4], ['Breathe out', 4], ['Hold', 4]],
  relax: [['Breathe in', 4], ['Hold', 7], ['Breathe out', 8]],
  even: [['Breathe in', 5], ['Breathe out', 5]],
};
function Breathe() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { width, height } = useContext(Size);
  const pattern = PATTERNS[useStyle('box')] ?? PATTERNS.box;
  const [running, setRunning] = useState(false);
  const [step, setStep] = useState(0);
  const [grow] = useState(() => new Animated.Value(0.4));
  useEffect(() => {
    if (!running) { grow.setValue(0.4); return; }
    const [name, seconds] = pattern[step % pattern.length];
    const target = name === 'Breathe in' ? 1 : name === 'Breathe out' ? 0.4 : undefined;
    if (target !== undefined) Animated.timing(grow, { toValue: target, duration: seconds * 1000, easing: Easing.inOut(Easing.sin), useNativeDriver: true }).start();
    const id = setTimeout(() => { haptic.select(); setStep((s) => s + 1); }, seconds * 1000);
    return () => clearTimeout(id);
  }, [running, step, pattern, grow]);
  const size = Math.max(50, Math.min(width, height - 40) - 10);
  return <Shell title="Breathe"><Pressable style={styles.pageArea} onPress={() => { haptic.select(); setRunning(!running); setStep(0); }} accessibilityRole="button" accessibilityLabel={running ? 'Stop breathing exercise' : 'Start breathing exercise'}>
    <Animated.View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: fade(colors.blue, 0.28), transform: [{ scale: grow }], position: 'absolute' }} />
    <Text style={styles.small}>{running ? pattern[step % pattern.length][0] : 'Tap to start'}</Text>
    <Text style={styles.faint}>{pattern.map(([, s]) => s).join('-')}</Text>
  </Pressable></Shell>;
}

function Label() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const banner = useStyle('heading') === 'banner';
  const text = items(useOptions()).join(' ') || 'Label';
  return <View style={[styles.center, banner && { backgroundColor: colors.accent, borderRadius: 8 }]}>
    <Text style={[styles.big, { fontSize: Math.round(26 * scale), fontWeight: '700' }, banner && { color: colors.onAccent }]} numberOfLines={2} adjustsFontSizeToFit accessibilityRole="header">{text}</Text>
  </View>;
}

function PhoneBattery() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const level = useBatteryLevel();
  const charging = useBatteryState() === BatteryState.CHARGING;
  const percent = level < 0 ? null : Math.round(level * 100);
  const tone = percent !== null && percent <= 20 && !charging ? colors.red : colors.mint;
  const label = percent === null ? '—' : `${percent}%`;
  if (useStyle('ring') === 'bar') return <Shell title="This phone"><View style={[styles.center, { alignItems: 'stretch' }]}><Text style={[styles.big, { fontSize: Math.round(30 * scale) }]}>{label}{charging ? ' ⚡' : ''}</Text><Bar value={level} color={tone} /></View></Shell>;
  return <Shell title="This phone"><View style={styles.center}><Ring value={Math.max(0, level)} size={Math.round(80 * scale)} color={tone}>{charging ? <BatteryCharging size={16} color={colors.muted} /> : null}<Text style={styles.small}>{label}</Text></Ring></View></Shell>;
}

function Stack({ focused }: { focused: boolean }) {
  const { colors } = useTheme();
  const options = useOptions();
  const showDots = (options.style ?? 'dots') === 'dots';
  const faces = items(options).filter((face) => face !== 'stack' && /^[a-z]{1,24}$/.test(face)).slice(0, 8);
  const list = faces.length ? faces : ['worldclock', 'progress', 'sunmoon'];
  const [index, setIndex] = useState(0);
  useEffect(() => { if (list.length < 2) return; const id = setInterval(() => setIndex((i) => (i + 1) % list.length), 10_000); return () => clearInterval(id); }, [list.length]);
  const face = list[index % list.length];
  return <View style={local.grow}>
    {/* Each face reads its own design default; the stack's own options are not passed on. */}
    <Options.Provider value={{}}><View style={local.grow}><InfoFace face={face} focused={focused} /></View></Options.Provider>
    {showDots && list.length > 1 ? <Pressable style={local.dots} onPress={() => { haptic.select(); setIndex((i) => (i + 1) % list.length); }} accessibilityRole="button" accessibilityLabel="Next widget in the stack">
      {list.map((name, i) => <View key={name + i} style={[local.dot, { backgroundColor: i === index % list.length ? colors.text : colors.borderActive }]} />)}
    </Pressable> : null}
  </View>;
}

// --- Asked of the PC --------------------------------------------------------------------------------------------

/** Asks the PC for `face` now and every `every` ms while `on`; `act` presses one of its buttons and refreshes. */
function usePc<T>(face: string, on: boolean, every = 10_000, id = '') {
  const { productivity, status } = usePcConnection();
  const connected = status === 'connected';
  const [state, setState] = useState<{ data?: T; error?: string; busy?: string }>({});
  const load = useCallback(async () => {
    const reply = await productivity({ face, op: 'list', id });
    setState((old) => reply === null ? { ...old, error: 'offline' } : reply.ok ? { data: reply.data as T, busy: old.busy } : { ...old, error: reply.error });
  }, [productivity, face, id]);
  useEffect(() => {
    if (!on || !connected) return;
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), every);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [on, connected, load, every]);
  const act = useCallback(async (op: string, target = '', value?: unknown) => {
    setState((old) => ({ ...old, busy: target || op }));
    const reply = await productivity({ face, op, id: target, value });
    haptic.notify(!!reply?.ok);
    setState((old) => ({ ...old, busy: undefined, error: reply?.ok ? undefined : reply?.error ?? 'No answer from the PC' }));
    void load();
    return reply;
  }, [productivity, face, load]);
  return { ...state, connected, act, retry: load };
}

function PcStatus({ error, connected, retry, empty }: { error?: string; connected: boolean; retry: () => void; empty?: string }) {
  const styles = useStyles(makeStyles);
  if (!connected) return <View style={styles.center}><Text style={styles.muted}>Connect to your PC</Text></View>;
  if (empty) return <View style={styles.center}><Text style={[styles.muted, { textAlign: 'center' }]}>{empty}</Text></View>;
  return <Status error={error} retry={retry} hint={error === 'offline' ? 'Your PC isn’t answering (update Open Dock on the PC)' : error} />;
}

function ErrorLine({ error }: { error?: string }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  return error && error !== 'offline' ? <Text style={[styles.faint, { color: colors.red }]} numberOfLines={2}>{error}</Text> : null;
}

type AgendaEvent = { title: string; start: number; end: number; allDay: boolean; location?: string; calendar: string; color: string };
function Agenda({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const options = useOptions();
  const style = options.style ?? 'list';
  const { data, error, connected, retry } = usePc<{ events: AgendaEvent[]; errors: string[]; configured: boolean }>('agenda', on, 60_000);
  const now = useNow(30_000);
  const only = items(options).map((name) => name.toLowerCase());
  const events = (data?.events ?? []).filter((event) => event.end > now && (!only.length || only.includes(event.calendar.toLowerCase())));
  const when = (event: AgendaEvent) => {
    const start = new Date(event.start), day = today(start) === today() ? 'Today' : today(start) === today(new Date(now + 86_400_000)) ? 'Tomorrow' : start.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    if (event.allDay) return `${day} · all day`;
    if (event.start <= now) return `Now · ${Math.ceil((event.end - now) / 60_000)} min left`;
    if (event.start - now < 3_600_000) return `In ${Math.ceil((event.start - now) / 60_000)} min`;
    return `${day} · ${start.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  };
  if (!data) return <Shell title="Agenda"><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  if (!data.configured) return <Shell title="Agenda"><PcStatus connected retry={retry} empty="Add a calendar's ICS address in Open Dock › Settings › Productivity" /></Shell>;
  const next = events.find((event) => !event.allDay) ?? events[0];
  if (style === 'next') return <Shell title="Next up">{next ? <View style={styles.center}>
    <Text style={[styles.headline, { fontSize: Math.round(18 * scale) }]} numberOfLines={2}>{own(next.title)}</Text>
    <Text style={[styles.small, { color: colors.accent, fontWeight: '600' }]}>{when(next)}</Text>
    {next.location ? <Text style={styles.faint} numberOfLines={1}>{next.location}</Text> : null}
  </View> : <View style={styles.center}><Text style={styles.muted}>Nothing coming up</Text></View>}</Shell>;
  return <Shell title="Agenda"><ErrorLine error={data.errors[0]} />
    <ScrollView style={styles.fill} nestedScrollEnabled showsVerticalScrollIndicator={false}>{events.length ? events.slice(0, 30).map((event, index) => <View key={`${event.start}-${index}`} style={[styles.row, styles.story]}>
      <View style={[local.stripe, { backgroundColor: /^#[0-9a-f]{6}$/i.test(event.color) ? event.color : colors.accent }]} />
      <View style={styles.grow}><Text style={styles.small} numberOfLines={1}>{own(event.title)}</Text><Text style={styles.faint} numberOfLines={1}>{when(event)}{event.location ? ` · ${event.location}` : ''}</Text></View>
    </View>) : <Text style={styles.muted}>Nothing in the next two weeks</Text>}</ScrollView>
  </Shell>;
}

type App = { name: string; cpu: number; memory: number; count: number };
function Processes({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const sort = useStyle('cpu');
  const { data, error, connected, retry, act, busy } = usePc<{ apps: App[]; canEnd: boolean }>('processes', on, 4000, sort);
  const [picked, setPicked] = useState<string | null>(null);
  if (!data) return <Shell title="Top processes"><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  return <Shell title={`Top processes · ${sort === 'memory' ? 'memory' : 'CPU'}`}><ErrorLine error={error} />
    <ScrollView style={styles.fill} nestedScrollEnabled showsVerticalScrollIndicator={false}>{data.apps.map((app) => <View key={app.name}>
      <Pressable style={styles.quoteRow} onPress={() => { haptic.select(); setPicked(picked === app.name ? null : app.name); }} accessibilityRole="button" accessibilityLabel={`${app.name}, ${app.cpu.toFixed(0)}% CPU, ${bytes(app.memory)}`}>
        <Text style={[styles.symbol, styles.grow]} numberOfLines={1}>{app.name}{app.count > 1 ? <Text style={styles.faint}> ×{app.count}</Text> : null}</Text>
        <Text style={[styles.small, sort !== 'memory' && { fontWeight: '700' }]}>{app.cpu.toFixed(1)}%</Text><Text style={[styles.faint, sort === 'memory' && { color: colors.text, fontWeight: '700' }]}>{bytes(app.memory)}</Text>
      </Pressable>
      {picked === app.name ? <View style={[styles.row, { paddingVertical: 4 }]}>{data.canEnd
        ? <Button label={busy === app.name ? 'Ending…' : `Hold to end ${app.count > 1 ? `all ${app.count}` : app.name}`} onLongPress={() => { haptic.impact(); void act('end', app.name); setPicked(null); }} icon={<Square size={12} color={colors.red} />} />
        : <Text style={styles.faint}>Ending apps is off on the PC</Text>}</View> : null}
    </View>)}</ScrollView>
  </Shell>;
}

function Meters({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { data, error, connected, retry } = usePc<{ ram: { used: number; total: number }; swap: { used: number; total: number }; disks: { name: string; mount: string; used: number; total: number }[]; uptime: number }>('meters', on, 5000);
  if (!data) return <Shell title="Memory and disks"><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  const rows: [string, number, number][] = [['RAM', data.ram.used, data.ram.total], ...(data.swap.total ? [['Swap', data.swap.used, data.swap.total] as [string, number, number]] : []), ...data.disks.map((disk): [string, number, number] => [disk.mount.replace(/\\$/, '') || disk.name, disk.used, disk.total])];
  const up = data.uptime;
  return <Shell title={`Up ${Math.floor(up / 86400) ? `${Math.floor(up / 86400)} d ` : ''}${Math.floor((up % 86400) / 3600)} h ${Math.floor((up % 3600) / 60)} min`}>
    <ScrollView style={styles.fill} contentContainerStyle={{ gap: 7 }} nestedScrollEnabled showsVerticalScrollIndicator={false}>{rows.map(([name, used, total]) => <View key={name} style={{ gap: 3 }}>
      <View style={[styles.row, { justifyContent: 'space-between' }]}><Text style={styles.muted}>{name}</Text><Text style={styles.faint}>{bytes(used)} / {bytes(total)}</Text></View>
      <Bar value={used / total} color={used / total > 0.9 ? colors.red : undefined} />
    </View>)}</ScrollView>
  </Shell>;
}

type BatteryRow = { name: string; level: number; charging?: boolean; kind: string };
function Batteries({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const rings = useStyle('list') === 'rings';
  const phone = useBatteryLevel();
  const phoneCharging = useBatteryState() === BatteryState.CHARGING;
  const { data, error, connected, retry } = usePc<BatteryRow[]>('batteries', on, 60_000);
  const rows: BatteryRow[] = [...(data ?? []), ...(phone >= 0 ? [{ name: 'This phone', level: Math.round(phone * 100), charging: phoneCharging, kind: 'phone' }] : [])];
  const tone = (row: BatteryRow) => row.level <= 20 && !row.charging ? colors.red : colors.mint;
  return <Shell title="Batteries">{!data && connected ? <ErrorLine error={error} /> : null}{!connected && !rows.length ? <PcStatus connected={false} retry={retry} /> : null}
    <ScrollView style={styles.fill} contentContainerStyle={rings ? styles.tiles : undefined} nestedScrollEnabled showsVerticalScrollIndicator={false}>{rows.map((row) => rings
      ? <View key={row.name} style={[styles.team, { width: Math.round(76 * scale) }]}><Ring value={row.level / 100} size={Math.round(52 * scale)} color={tone(row)}><Text style={styles.faint}>{row.level}%</Text></Ring><Text style={styles.faint} numberOfLines={1}>{row.name}</Text></View>
      : <View key={row.name} style={[styles.quoteRow, { gap: 8 }]}><Text style={[styles.small, styles.grow]} numberOfLines={1}>{row.name}</Text><View style={{ width: '30%' }}><Bar value={row.level / 100} color={tone(row)} /></View><Text style={styles.small}>{row.level}%{row.charging ? ' ⚡' : ''}</Text></View>)}
      {connected && data && !data.length ? <Text style={styles.faint}>No Bluetooth device on the PC reports a battery</Text> : null}
    </ScrollView>
  </Shell>;
}

function Computers({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { connection, pairedDevices, connect } = usePcConnection();
  const { data, act, busy, error } = usePc<{ id: string; name: string }[]>('computers', on, 60_000);
  return <Shell title="Computers"><ErrorLine error={error} />
    <ScrollView style={styles.fill} nestedScrollEnabled showsVerticalScrollIndicator={false}>
      {pairedDevices.map((pc) => { const current = pc.host === connection?.host && pc.port === connection?.port; return <Pressable key={`${pc.host}:${pc.port}`} style={styles.quoteRow} disabled={current} onPress={() => { haptic.select(); void connect(pc); }} accessibilityRole="button" accessibilityLabel={`Switch to ${pc.deviceName ?? pc.host}`} accessibilityState={{ selected: current }}>
        <Text style={[styles.symbol, styles.grow]} numberOfLines={1}>{pc.deviceName ?? pc.host}</Text><Text style={[styles.faint, current && { color: colors.mint }]}>{current ? 'Connected' : 'Switch'}</Text>
      </Pressable>; })}
      {(data ?? []).map((pc) => <View key={pc.id} style={styles.quoteRow}><Text style={[styles.small, styles.grow]} numberOfLines={1}>{pc.name}</Text><Button label={busy === pc.id ? 'Waking…' : 'Wake'} onPress={() => void act('wake', pc.id)} icon={<Power size={12} color={colors.muted} />} /></View>)}
    </ScrollView>
  </Shell>;
}

function Rules({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { data, error, connected, retry, act } = usePc<{ pausedUntil?: number; rules: { id: string; name: string; enabled: boolean; active: boolean; detail?: string }[] }>('rules', on, 5000);
  if (!data) return <Shell title="Rules"><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  if (!data.rules.length) return <Shell title="Rules"><PcStatus connected retry={retry} empty="Add rules in Open Dock › Settings › Productivity" /></Shell>;
  return <Shell title={data.pausedUntil ? `Paused until ${new Date(data.pausedUntil).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : 'Rules'}>
    <ScrollView style={styles.fill} nestedScrollEnabled showsVerticalScrollIndicator={false}>{data.rules.map((rule) => <View key={rule.id} style={[styles.row, styles.story]}>
      <View style={[local.led, { backgroundColor: rule.active ? colors.mint : colors.border }]} />
      <View style={styles.grow}><Text style={[styles.small, !rule.enabled && { color: colors.faint }]} numberOfLines={1}>{rule.name}</Text>{rule.detail ? <Text style={styles.faint} numberOfLines={1}>{rule.detail}</Text> : null}</View>
    </View>)}</ScrollView>
    <Button label={data.pausedUntil ? 'Resume' : 'Pause for an hour'} onPress={() => void act('pause', '', data.pausedUntil ? 0 : 60)} icon={data.pausedUntil ? <Play size={12} color={colors.muted} /> : <Pause size={12} color={colors.muted} />} />
  </Shell>;
}

function PowerPlans({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { data, error, connected, retry, act, busy } = usePc<{ id: string; name: string; active: boolean }[]>('powerplans', on, 30_000);
  if (!data) return <Shell title="Power plan"><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  return <Shell title="Power plan"><ErrorLine error={error} /><View style={styles.tiles}>{data.map((plan) => <Button key={plan.id} grow label={busy === plan.id ? '…' : plan.name} active={plan.active} onPress={() => void act('set', plan.id)} />)}</View></Shell>;
}

function Desktops({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { data, error, connected, retry, act } = usePc<{ index: number; count: number }>('desktops', on, 3000);
  if (!data) return <Shell title="Desktops"><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  return <Shell title={`Desktop ${data.index + 1} of ${data.count}`}><View style={[styles.center, styles.row]}>
    <Pressable style={styles.round} onPress={() => void act('prev')} accessibilityRole="button" accessibilityLabel="Previous desktop"><ChevronLeft size={20} color={colors.text} /></Pressable>
    {Array.from({ length: Math.min(data.count, 9) }, (_, index) => <Pressable key={index} hitSlop={6} onPress={() => void act('go', '', index)} accessibilityRole="button" accessibilityLabel={`Desktop ${index + 1}`} accessibilityState={{ selected: index === data.index }}>
      <View style={[local.desk, { borderColor: colors.borderStrong }, index === data.index && { backgroundColor: colors.accent, borderColor: colors.accent }]} />
    </Pressable>)}
    <Pressable style={styles.round} onPress={() => void act('next')} accessibilityRole="button" accessibilityLabel="Next desktop"><ChevronRight size={20} color={colors.text} /></Pressable>
  </View></Shell>;
}

function SystemKeys() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { act, error, connected } = usePc('systemkeys', false);
  return <Shell title="This PC"><ErrorLine error={error} /><View style={[styles.center, styles.row]}>
    <Button grow label="Lock" disabled={!connected} onPress={() => void act('lock')} icon={<Lock size={14} color={colors.muted} />} />
    <Button grow label="Screens off" disabled={!connected} onPress={() => void act('displays')} icon={<MonitorOff size={14} color={colors.muted} />} />
  </View></Shell>;
}

function PowerControls({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { data, act, error, connected, retry } = usePc<{ allowed: boolean }>('power', on, 60_000);
  const lease = useRef<{ id: string; code: string } | null>(null);
  if (!data) return <Shell title="Power"><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  if (!data.allowed) return <Shell title="Power"><PcStatus connected retry={retry} empty="Turn on Power controls in Open Dock › Settings › Productivity" /></Shell>;
  // Pressing arms the action on the PC; only a full hold runs it.
  const arm = (id: string) => { void act('arm', id).then((reply) => { lease.current = reply?.ok && typeof reply.data === 'string' ? { id, code: reply.data } : null; }); };
  const fire = (id: string) => { haptic.impact(); if (lease.current?.id === id) void act('run', id, lease.current.code); lease.current = null; };
  return <Shell title="Power · hold to confirm"><ErrorLine error={error} /><View style={[styles.center, styles.row]}>
    {([['sleep', 'Sleep'], ['restart', 'Restart'], ['shutdown', 'Shut down']] as const).map(([id, label]) => <Pressable key={id} style={[styles.chip, local.button, local.grow, { minHeight: 44 }]} onPressIn={() => arm(id)} onLongPress={() => fire(id)} delayLongPress={1200} accessibilityRole="button" accessibilityLabel={label} accessibilityHint="Hold to confirm">
      <Power size={14} color={id === 'shutdown' ? colors.red : colors.muted} /><Text style={styles.chipText}>{label}</Text>
    </Pressable>)}
  </View></Shell>;
}

function Presentation() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { act, error, connected } = usePc('presentation', false);
  const press = (op: string) => void act(op);
  return <Shell title="Presentation"><ErrorLine error={error} />
    <View style={[styles.fill, styles.row]}>
      <Pressable style={[styles.chip, local.grow, local.slide]} disabled={!connected} onPress={() => { haptic.select(); press('prev'); }} accessibilityRole="button" accessibilityLabel="Previous slide"><ChevronLeft size={28} color={colors.text} /></Pressable>
      <Pressable style={[styles.chip, local.grow, local.slide, { flexGrow: 2 }]} disabled={!connected} onPress={() => { haptic.select(); press('next'); }} accessibilityRole="button" accessibilityLabel="Next slide"><ChevronRight size={36} color={colors.text} /></Pressable>
    </View>
    <View style={styles.row}><Button grow label="Start" onPress={() => press('start')} /><Button grow label="Black" onPress={() => press('blank')} /><Button grow label="End" onPress={() => press('end')} /></View>
  </Shell>;
}

const LIST_TITLES: Record<string, [string, string]> = {
  tasks: ['Build & test', 'Add tasks'], devservers: ['Dev servers', 'Add dev servers'], scripts: ['Scripts', 'Add scripts'], services: ['Services', 'Add services'],
  snippets: ['Snippets', 'Add snippets'], projects: ['Projects', 'Add projects'], layouts: ['Window layouts', 'Add window layouts'], displays: ['Display profiles', 'Add display profiles'],
  focusmodes: ['Focus', 'Add focus profiles'], meetings: ['Meeting', 'Add meeting profiles or keys'],
};
type ActionItem = { id: string; label: string; kind: string; state?: string; output?: string };
function ActionList({ face, on }: { face: string; on: boolean }) {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  const { colors } = useTheme();
  const options = useOptions();
  const grid = (options.style ?? 'list') === 'grid';
  const [title, empty] = LIST_TITLES[face];
  const long = ['tasks', 'devservers', 'scripts', 'services'].includes(face);
  const { data, error, connected, retry, act, busy } = usePc<ActionItem[]>(face, on, long ? 3000 : 30_000);
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Shell title={title}><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  const only = items(options);
  const list = only.length ? only.flatMap((id) => data.filter((item) => item.id === id)) : data;
  if (!list.length) return <Shell title={title}><PcStatus connected retry={retry} empty={`${empty} in Open Dock › Settings › Productivity`} /></Shell>;
  const running = (item: ActionItem) => item.state === 'Running' || item.state === 'Starting';
  const tone = (item: ActionItem) => running(item) ? colors.mint : item.state?.startsWith('Failed') || item.state === 'Timed out' ? colors.red : colors.faint;
  const press = (item: ActionItem) => void act(item.kind === 'service' ? (running(item) ? 'stop' : 'start') : running(item) ? 'stop' : 'run', item.id);
  return <Shell title={title}><ErrorLine error={error} />
    <ScrollView style={styles.fill} contentContainerStyle={grid ? styles.tiles : undefined} nestedScrollEnabled showsVerticalScrollIndicator={false}>{list.map((item) => grid
      ? <Pressable key={item.id} style={[styles.tile, fill, { minHeight: 56, justifyContent: 'center' }, running(item) && { backgroundColor: colors.pressed }]} onPress={() => { haptic.select(); press(item); }} accessibilityRole="button" accessibilityLabel={`${item.label}${item.state ? `, ${item.state}` : ''}`}>
        <Text style={styles.symbol} numberOfLines={2}>{busy === item.id ? '…' : item.label}</Text>{item.state ? <Text style={[styles.faint, { color: tone(item) }]}>{item.state}</Text> : null}
      </Pressable>
      : <View key={item.id}>
        <View style={styles.quoteRow}>
          <Pressable style={styles.grow} onPress={() => setOpen(open === item.id ? null : item.id)} disabled={!item.output} accessibilityRole="button" accessibilityLabel={`${item.label}${item.output ? ', show output' : ''}`}>
            <Text style={styles.small} numberOfLines={1}>{item.label}</Text>{item.state ? <Text style={[styles.faint, { color: tone(item) }]}>{item.state}</Text> : null}
          </Pressable>
          <Button label={busy === item.id ? '…' : item.kind === 'service' ? (running(item) ? 'Stop' : 'Start') : running(item) ? 'Stop' : 'Run'} onPress={() => press(item)} icon={running(item) ? <Square size={12} color={colors.muted} /> : <Play size={12} color={colors.muted} />} />
        </View>
        {open === item.id && item.output ? <Text style={[styles.faint, local.output]} numberOfLines={12}>{item.output}</Text> : null}
      </View>)}</ScrollView>
  </Shell>;
}

/** Custom HTML from the PC, fed with the pushed values: window.opendock.values, and an "opendock" event on each change. */
function CustomHtml({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const clear = useStyle('plain') === 'clear';
  const id = items(useOptions())[0] ?? '';
  const page = usePc<{ name: string; html: string }>('html', on, 5 * 60_000, id);
  const values = usePc<Record<string, { value: unknown; at: number }>>('push', on, 5000);
  const view = useRef<WebView>(null);
  const feed = JSON.stringify(values.data ?? {});
  useEffect(() => { view.current?.injectJavaScript(`window.opendock={values:${feed}};window.dispatchEvent(new Event('opendock'));true;`); }, [feed]);
  if (!id) return <Shell title="Custom HTML"><PcStatus connected={page.connected} retry={page.retry} empty="Pick which HTML widget this tile shows in Open Dock" /></Shell>;
  if (!page.data) return <Shell title="Custom HTML"><PcStatus error={page.error} connected={page.connected} retry={page.retry} /></Shell>;
  return <View style={styles.fill}>
    <WebView ref={view} originWhitelist={['about:blank']} source={{ html: page.data.html }} injectedJavaScriptBeforeContentLoaded={`window.opendock={values:${feed}};true;`}
      // Links and navigation stay out: the page is a widget, not a browser.
      onShouldStartLoadWithRequest={(request) => request.url === 'about:blank' || request.url.startsWith('data:')} setSupportMultipleWindows={false}
      scrollEnabled={false} style={[styles.fill, clear && local.clear]} containerStyle={clear ? local.clear : undefined} />
  </View>;
}

function Pushed({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const scale = useScale();
  const style = useStyle('number');
  const [key = '', unit = '', minText, maxText] = items(useOptions());
  const { data, error, connected, retry } = usePc<{ value: unknown; at: number } | null>('push', on && !!key, 5000, key);
  const now = useNow(30_000);
  if (!key) return <Shell title="Pushed value"><PcStatus connected={connected} retry={retry} empty="Choose the value's key in Open Dock" /></Shell>;
  if (data === undefined) return <Shell title={key}><PcStatus error={error} connected={connected} retry={retry} /></Shell>;
  if (data === null) return <Shell title={key}><PcStatus connected retry={retry} empty={`Nothing pushed to “${key}” yet`} /></Shell>;
  const raw = data.value !== null && typeof data.value === 'object' && 'value' in (data.value as object) ? (data.value as { value: unknown }).value : data.value;
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  const number = typeof raw === 'number' ? raw : Number(raw);
  const age = Math.round((now - data.at) / 60_000);
  const footer = <Text style={styles.faint}>{age < 1 ? 'just now' : `${age} min ago`}</Text>;
  if (style === 'gauge' && Number.isFinite(number)) {
    const min = Number(minText) || 0, max = Number(maxText) || 100;
    return <Shell title={key}><View style={styles.center}><Ring value={(number - min) / (max - min)} size={Math.round(84 * scale)}><Text style={styles.small}>{number}{unit}</Text></Ring>{footer}</View></Shell>;
  }
  return <Shell title={key}><View style={styles.center}>
    <Text style={[style === 'text' ? styles.small : styles.huge, { fontSize: Math.round((style === 'text' ? 16 : 44) * scale), color: colors.text, textAlign: 'center' }]} numberOfLines={style === 'text' ? 6 : 1} adjustsFontSizeToFit={style !== 'text'}>{text}{unit && style !== 'text' ? <Text style={styles.muted}> {unit}</Text> : null}</Text>
    {footer}
  </View></Shell>;
}

/** Prayer times worked out on the phone; only the city is looked up. Lines: city, method (mwl, isna, egypt, makkah, karachi), hanafi. */
function Prayer({ on }: { on: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const lines = items(useOptions());
  const city = useCity();
  const now = useNow(60_000);
  const { data, error, retry } = useRemote(() => place(city), city, 24 * 60 * 60_000, on && !!city);
  if (!city) return <NeedCity name="Prayer times" />;
  if (!data) return <Shell title="Prayer times"><Status error={error} retry={retry} /></Shell>;
  const times = prayerTimes(new Date(now), data.latitude, data.longitude, lines[1], lines[2] === 'hanafi');
  const next = times.findIndex((at, index) => index !== 1 && at.getTime() > now);
  const time = (at: Date) => Number.isNaN(at.getTime()) ? '—' : at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return <Shell title={data.name}><View style={[styles.fill, { justifyContent: 'space-around' }]}>
    {PRAYERS.map((name, index) => <View key={name} style={[styles.row, { justifyContent: 'space-between' }]}>
      <Text style={[index === next ? styles.small : styles.muted, index === next && { color: colors.accent }]}>{name}</Text>
      <Text style={[index === next ? styles.small : styles.muted, index === next && { color: colors.accent }]}>{time(times[index])}</Text>
    </View>)}
  </View></Shell>;
}

/** The current profile's pages as buttons, the open one marked. */
function PageButtons() {
  const styles = useStyles(makeStyles);
  const fill = useInnerFill();
  const { colors } = useTheme();
  const { deckConfig, selectedProfileId, selectedPageId, selectPage } = usePcConnection();
  const profile = deckConfig?.profiles.find((item) => item.id === selectedProfileId) ?? deckConfig?.profiles.find((item) => item.id === deckConfig.activeProfileId);
  if (!profile) return <Shell title="Pages"><View style={styles.center}><Text style={styles.muted}>Not connected</Text></View></Shell>;
  const open = selectedPageId ?? profile.activePageId;
  return <Shell title={profile.name}><ScrollView contentContainerStyle={[styles.chips, { flexWrap: 'wrap' }]} nestedScrollEnabled>
    {profile.pages.map((page) => <Pressable key={page.id} style={[styles.chip, fill, page.id === open && { backgroundColor: colors.pressed }]} onPress={() => { haptic.select(); selectPage(page.id); }} accessibilityRole="button" accessibilityState={{ selected: page.id === open }}>
      <Text style={[styles.chipText, page.id === open && { color: colors.text }]}>{page.name}</Text>
    </Pressable>)}
  </ScrollView></Shell>;
}

// --- The face -----------------------------------------------------------------------------------------------------

export function ProductivityFace({ face, focused }: { face: string; focused: boolean }) {
  switch (face) {
    case 'worldclock': return <WorldClock />;
    case 'progress': return <TimeProgress />;
    case 'pomodoro': return <PomodoroTile />;
    case 'focuslog': return <FocusLog />;
    case 'water': return <Water />;
    case 'forecast': return <ForecastTile on={focused} />;
    case 'sunmoon': return <SunMoon on={focused} />;
    case 'air': return <AirQuality on={focused} />;
    case 'note': return <Note />;
    case 'checklist': return <Checklist />;
    case 'counter': return <Counter />;
    case 'breathe': return <Breathe />;
    case 'label': return <Label />;
    case 'battery': return <PhoneBattery />;
    case 'month': return <Month />;
    case 'stack': return <Stack focused={focused} />;
    case 'meetingtimer': return <MeetingTimer />;
    case 'prayer': return <Prayer on={focused} />;
    case 'pages': return <PageButtons />;
    case 'agenda': return <Agenda on={focused} />;
    case 'processes': return <Processes on={focused} />;
    case 'meters': return <Meters on={focused} />;
    case 'batteries': return <Batteries on={focused} />;
    case 'computers': return <Computers on={focused} />;
    case 'rules': return <Rules on={focused} />;
    case 'powerplans': return <PowerPlans on={focused} />;
    case 'desktops': return <Desktops on={focused} />;
    case 'systemkeys': return <SystemKeys />;
    case 'power': return <PowerControls on={focused} />;
    case 'presentation': return <Presentation />;
    case 'html': return <CustomHtml on={focused} />;
    case 'push': return <Pushed on={focused} />;
    default: return <ActionList face={face} on={focused} />;
  }
}

const local = StyleSheet.create({
  bar: { height: 6, borderRadius: 3, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 3 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  grow: { flex: 1 },
  disabled: { opacity: 0.45 },
  glass: { width: 34, height: '80%', maxHeight: 110, borderWidth: 2, borderTopWidth: 0, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, justifyContent: 'flex-end', overflow: 'hidden' },
  water: { width: '100%' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'space-around' },
  cell: { width: `${100 / 7}%`, aspectRatio: 1.4, alignItems: 'center', justifyContent: 'center', textAlign: 'center' },
  day: { width: 52 },
  pollutant: { flexBasis: '45%', flexGrow: 1, gap: 1 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 5, paddingTop: 4, minHeight: 16, alignItems: 'center' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  stripe: { width: 3, alignSelf: 'stretch', borderRadius: 2 },
  led: { width: 8, height: 8, borderRadius: 4 },
  desk: { width: 16, height: 12, borderRadius: 3, borderWidth: 1.5 },
  slide: { minHeight: 64, alignItems: 'center', justifyContent: 'center' },
  output: { fontFamily: 'monospace', fontSize: 10, paddingVertical: 4 },
  clear: { backgroundColor: 'transparent' },
});

