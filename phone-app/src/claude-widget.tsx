import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { Check, CircleCheck, Loader, ShieldQuestion, X } from 'lucide-react-native';
import { usePcConnection, type ClaudeLimit, type ClaudeSession, type ClaudeUsage } from './connection';
import { Pressable } from './motion';
import { Entrance, haptic, usePrefs } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';
import { useInnerFill } from './widget-fill';

const STATUS: Record<ClaudeSession['status'], string> = { working: 'Working', waiting: 'Needs you', done: 'Done' };
const ORDER: Record<ClaudeSession['status'], number> = { waiting: 0, working: 1, done: 2 };
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const tokens = (n?: number) => n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
function duration(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
const ago = (ms: number) => ms < 60000 ? 'just now' : `${duration(ms)} ago`;
function resetText(at: number | undefined, now: number) {
  if (!at) return '';
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `${day} · in ${duration(at - now)}`;
}

type Pace = { elapsed: number; tone: 'calm' | 'fast' | 'over' | ''; text: string };
/** Compares how much of the limit is used with how much of its window has gone by. */
function paceOf(limit: ClaudeLimit, now: number): Pace | null {
  if (!limit.resetsAt || !limit.windowSec) return null;
  const window = limit.windowSec * 1000;
  const left = limit.resetsAt - now;
  const elapsed = Math.min(1, Math.max(0, 1 - left / window));
  if (limit.percent >= 100) return { elapsed, tone: 'over', text: 'Limit reached' };
  if (elapsed < 0.04 || limit.percent < 1) return { elapsed, tone: 'calm', text: 'Plenty left' };
  const toFull = (100 - limit.percent) / (limit.percent / (elapsed * window));
  if (toFull < left) return { elapsed, tone: 'over', text: `Full in ${duration(toFull)}` };
  const ahead = limit.percent - elapsed * 100;
  if (ahead > 10) return { elapsed, tone: 'fast', text: 'Ahead of pace' };
  if (ahead < -10) return { elapsed, tone: 'calm', text: 'Plenty left' };
  return { elapsed, tone: '', text: 'On pace' };
}

/** The clock, moved on every 30 s so ages, resets and pace stay current. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** A value that eases to `to` whenever it changes (straight there when motion is off). */
function useEased(to: number) {
  const { motion } = usePrefs();
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!motion) { value.setValue(to); return; }
    const animation = Animated.timing(value, { toValue: to, duration: 900, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [to, motion, value]);
  return value;
}

/** A looping 0→1 value while `on` (and motion is allowed); still otherwise. */
function useLoop(on: boolean, duration: number, ease = true) {
  const { motion } = usePrefs();
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!on || !motion) { value.setValue(0); return; }
    const loop = Animated.loop(ease
      ? Animated.sequence([Animated.timing(value, { toValue: 1, duration: duration / 2, easing: Easing.inOut(Easing.sin), useNativeDriver: true }), Animated.timing(value, { toValue: 0, duration: duration / 2, easing: Easing.inOut(Easing.sin), useNativeDriver: true })])
      : Animated.timing(value, { toValue: 1, duration, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); value.setValue(0); };
  }, [on, motion, duration, ease, value]);
  return value;
}

function limitColor(limit: ClaudeLimit, colors: Colors) {
  return limit.percent >= 95 || limit.severity === 'critical' ? colors.red : limit.percent >= 80 || limit.severity === 'warning' ? colors.warnFill : colors.accent;
}
function paceColor(pace: Pace | null, colors: Colors) {
  return pace?.tone === 'over' ? colors.red : pace?.tone === 'fast' ? colors.warnFill : pace?.tone === 'calm' ? colors.mint : colors.muted;
}

/** A ring that fills to the percentage, with a tick for how far through its window the limit is. */
function Ring({ percent, color, track, size, stroke = 7, elapsed, tick, children }: { percent: number; color: string; track: string; size: number; stroke?: number; elapsed?: number; tick?: string; children?: ReactNode }) {
  const radius = 50 - stroke / 2 - 1;
  const circumference = 2 * Math.PI * radius;
  const fill = useEased(Math.max(0, Math.min(100, percent)));
  const offset = fill.interpolate({ inputRange: [0, 100], outputRange: [circumference, 0] });
  const angle = elapsed == null ? null : elapsed * 2 * Math.PI;
  const point = (r: number) => angle == null ? [0, 0] : [50 + Math.cos(angle) * r, 50 + Math.sin(angle) * r];
  const [x1, y1] = point(radius - stroke), [x2, y2] = point(radius + stroke / 2 + 1);
  return <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
    <Svg width={size} height={size} viewBox="0 0 100 100" style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
      <Circle cx={50} cy={50} r={radius} stroke={track} strokeWidth={stroke} fill="none" />
      <AnimatedCircle cx={50} cy={50} r={radius} stroke={color} strokeWidth={stroke} fill="none" strokeLinecap="round" strokeDasharray={`${circumference} ${circumference}`} strokeDashoffset={offset} />
      {angle == null ? null : <Line x1={x1} y1={y1} x2={x2} y2={y2} stroke={tick ?? color} strokeWidth={2.5} strokeLinecap="round" />}
    </Svg>
    {children}
  </View>;
}

/** A thin bar that fills to the share. */
function Meter({ share, color, track, height = 4 }: { share: number; color: string; track: string; height?: number }) {
  const fill = useEased(Math.max(0, Math.min(1, share)) * 100);
  return <View style={{ height, borderRadius: height, backgroundColor: track, overflow: 'hidden' }}>
    <Animated.View style={{ height, borderRadius: height, backgroundColor: color, width: fill.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }) }} />
  </View>;
}

/** The session's state: a turning loader while it works, a breathing mark while it waits for you. */
function StatusMark({ session, color, size }: { session: ClaudeSession; color: string; size: number }) {
  const spin = useLoop(session.status === 'working' && !session.ask, 1400, false);
  const breathe = useLoop(!!session.ask, 1600);
  const Icon = session.ask ? ShieldQuestion : session.status === 'working' ? Loader : CircleCheck;
  return <Animated.View style={{ opacity: session.ask ? breathe.interpolate({ inputRange: [0, 1], outputRange: [1, 0.45] }) : 1, transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
    <Icon size={size} color={color} strokeWidth={2} />
  </Animated.View>;
}

/** A glowing status dot: pulses while Claude works or waits on you. */
function Dot({ session, colors }: { session: ClaudeSession; colors: Colors }) {
  const color = session.ask ? colors.red : session.status === 'working' ? colors.warnFill : colors.faint;
  const pulse = useLoop(session.status !== 'done' || !!session.ask, session.ask ? 1100 : 1800);
  return <View style={{ width: 10, height: 10, alignItems: 'center', justifyContent: 'center' }}>
    <Animated.View style={{ position: 'absolute', width: 10, height: 10, borderRadius: 5, backgroundColor: color, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0, 0.45] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.2] }) }] }} />
    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
  </View>;
}

type Styles = ReturnType<typeof makeStyles>;

/** A request's command or file, with Deny and Hold to allow. */
function AskBox({ session, answer, styles, colors }: { session: ClaudeSession & { ask: NonNullable<ClaudeSession['ask']> }; answer: (askId: string, allow: boolean) => void; styles: Styles; colors: Colors }): ReactNode {
  const { ask } = session;
  return <>
    <Text style={styles.detail} numberOfLines={3}><Text style={styles.tool}>{ask.tool}</Text>{ask.detail ? `  ${ask.detail}` : ''}</Text>
    <View style={styles.buttons}>
      <Pressable style={[styles.button, styles.deny]} onPress={() => answer(ask.id, false)} accessibilityRole="button" accessibilityLabel={`Deny ${ask.tool} in ${session.project}`}>
        <X size={15} color={colors.text} strokeWidth={2.2} /><Text style={styles.buttonText}>Deny</Text>
      </Pressable>
      <Pressable style={[styles.button, styles.allow]} onLongPress={() => answer(ask.id, true)} delayLongPress={400} accessibilityRole="button" accessibilityLabel={`Allow ${ask.tool} in ${session.project}`} accessibilityHint="Hold to allow" accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={() => answer(ask.id, true)}>
        <Check size={15} color={colors.onAccent} strokeWidth={2.2} /><Text style={[styles.buttonText, { color: colors.onAccent }]}>Hold to allow</Text>
      </Pressable>
    </View>
  </>;
}

const asking = (session: ClaudeSession) => session.ask ? { ...session, ask: session.ask } : null;
/** "Opus 5.5 · 182.4k" or the status when the PC hasn't read the transcript yet. */
const metaOf = (session: ClaudeSession) => [session.model, session.totalTokens != null ? `${tokens(session.totalTokens)} tokens` : null].filter(Boolean).join(' · ') || STATUS[session.status];
const contextShare = (session: ClaudeSession) => session.lastInputTokens != null && session.contextWindow ? session.lastInputTokens / session.contextWindow : null;

/** "1 working · 1 waiting · 2 done" */
function summaryOf(sessions: ClaudeSession[]) {
  const count = (status: ClaudeSession['status']) => sessions.filter((session) => session.status === status).length;
  return [count('working') && `${count('working')} working`, count('waiting') && `${count('waiting')} waiting`, count('done') && `${count('done')} done`].filter(Boolean).join(' · ');
}

/** Every fact about one session, with its prompt if it has one. */
function Details({ session, onClose, answer, now, styles, colors }: { session: ClaudeSession; onClose: () => void; answer: (askId: string, allow: boolean) => void; now: number; styles: Styles; colors: Colors }) {
  const at = (seconds?: number) => seconds ? ago(now - seconds * 1000) : null;
  const share = contextShare(session);
  const rows: [string, string | null][] = [
    ['Folder', session.project || null],
    ['Status', STATUS[session.status]],
    ['Started', at(session.startedAt)],
    ['Last activity', at(session.since ?? session.updated)],
    ['Current turn', session.status !== 'done' && session.turnStartedAt ? duration(now - session.turnStartedAt * 1000) : null],
    ['Model', session.model ?? null],
    ['Session tokens', session.totalTokens != null ? tokens(session.totalTokens) : null],
    ['Input / output', session.inputTokens != null || session.outputTokens != null ? `${tokens(session.inputTokens)} / ${tokens(session.outputTokens)}` : null],
    ['Cached input', session.cachedInputTokens != null ? tokens(session.cachedInputTokens) : null],
    ['Context', session.lastInputTokens != null && session.contextWindow ? `${tokens(session.lastInputTokens)} / ${tokens(session.contextWindow)}` : null],
    ['Context left', session.lastInputTokens != null && session.contextWindow ? tokens(Math.max(0, session.contextWindow - session.lastInputTokens)) : null],
    ['Recent tool', session.lastTool ?? null],
  ];
  const open = asking(session);
  return <Modal transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
    <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close session details" />
    <View style={styles.sheet}>
      <View style={styles.grabber} />
      <View style={styles.row}>
        <Text style={[styles.mark, { fontSize: 15 }]}>✳</Text>
        <Text style={styles.sheetKind}>Claude Code</Text>
        <Pressable style={styles.close} onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close"><X size={16} color={colors.text} /></Pressable>
      </View>
      <Text style={styles.sheetTitle} numberOfLines={2}>{session.project || 'Session'}</Text>
      <ScrollView contentContainerStyle={styles.sheetBody}>
        {open ? <View style={[styles.card, styles.cardAsk]}><AskBox session={open} answer={answer} styles={styles} colors={colors} /></View> : null}
        {share != null ? <View style={styles.sheetContext}>
          <View style={styles.row}><Text style={styles.cellLabel}>Context window</Text><Text style={styles.cellValue}>{Math.round(share * 100)}% used</Text></View>
          <Meter share={share} color={share > 0.85 ? colors.red : share > 0.65 ? colors.warnFill : colors.accent} track={colors.border} height={6} />
        </View> : null}
        <View style={styles.cells}>
          {rows.filter((row): row is [string, string] => row[1] != null).map(([label, value]) => <View key={label} style={styles.cell}>
            <Text style={styles.cellLabel}>{label}</Text><Text style={styles.cellValue} numberOfLines={2}>{value}</Text>
          </View>)}
        </View>
        {session.totalTokens != null ? <Text style={styles.note}>Token totals are for this session, not your plan’s allowance.</Text> : null}
      </ScrollView>
    </View>
  </Modal>;
}

/** The plan's limits as rings, each with its reset time and pace (the "Usage" design). */
function UsageCard({ usage, now, styles, colors, size }: { usage: ClaudeUsage | null; now: number; styles: Styles; colors: Colors; size: number }) {
  if (!usage || (!usage.limits.length && !usage.error)) return <View style={styles.center}><Text style={styles.muted}>Plan usage shows here once the PC has read it from your Claude sign-in.</Text></View>;
  return <View style={styles.usage}>
    <View style={styles.row}>
      <Text style={styles.mark}>✳</Text>
      <Text style={styles.usageName}>Claude</Text>
      {usage.plan ? <Text style={styles.plan}>{usage.plan}</Text> : null}
      {usage.updatedAt ? <Text style={styles.updated}>{ago(now - usage.updatedAt)}</Text> : null}
    </View>
    <View style={styles.rings}>
      {usage.limits.map((limit, index) => {
        const pace = paceOf(limit, now);
        return <Entrance key={limit.label} index={index} style={styles.ringItem}>
          <Ring percent={limit.percent} color={limitColor(limit, colors)} track={colors.border} size={size} elapsed={pace?.elapsed} tick={colors.text}>
            <Text style={[styles.pct, { fontSize: Math.max(14, size * 0.24) }]}>{Math.round(limit.percent)}<Text style={styles.pctUnit}>%</Text></Text>
          </Ring>
          <Text style={styles.ringLabel} numberOfLines={1}>{limit.label}</Text>
          <Text style={styles.left}>{Math.max(0, Math.round(100 - limit.percent))}% left</Text>
          <Text style={styles.reset} numberOfLines={1}>{resetText(limit.resetsAt, now)}</Text>
          {pace ? <Text style={[styles.pace, { color: paceColor(pace, colors) }]}>{pace.text}</Text> : null}
        </Entrance>;
      })}
    </View>
    {usage.extra || usage.error ? <View style={styles.foot}>
      <Text style={[styles.reset, usage.extra?.startsWith('Limit') && { color: colors.red }]}>{usage.extra ?? ''}</Text>
      {usage.error ? <Text style={[styles.reset, { color: colors.red, flexShrink: 1 }]} numberOfLines={1}>{usage.error}</Text> : null}
    </View> : null}
  </View>;
}

/** Thin bars for the limits: the strip over the sessions in the Cards and Overview designs. */
function UsageStrip({ usage, now, styles, colors }: { usage: ClaudeUsage | null; now: number; styles: Styles; colors: Colors }) {
  if (!usage?.limits.length) return null;
  return <View style={styles.strip}>
    {usage.limits.slice(0, 3).map((limit) => {
      const pace = paceOf(limit, now);
      return <View key={limit.label} style={styles.stripItem}>
        <View style={styles.row}>
          <Text style={styles.stripLabel} numberOfLines={1}>{limit.label.replace('5-hour session', '5h').replace('Weekly', 'Week')}</Text>
          <Text style={[styles.stripPct, { color: limitColor(limit, colors) }]}>{Math.round(limit.percent)}%</Text>
        </View>
        <Meter share={limit.percent / 100} color={limitColor(limit, colors)} track={colors.border} />
        {pace ? <Text style={[styles.stripPace, { color: paceColor(pace, colors) }]} numberOfLines={1}>{pace.text}</Text> : null}
      </View>;
    })}
  </View>;
}

/**
 * Claude Code on the PC: its sessions (tap one for the model, tokens and context), the plan's usage, and Allow /
 * Deny for permission prompts. Allow needs a hold and sits apart from Deny, so a brushed screen never says yes.
 * Designs: Cards, Compact (rows), Grid, Usage (rings), Ring (one big ring) and Overview (usage over the rows).
 */
export function ClaudeWidget({ connected, face = 'cards' }: { connected: boolean; face?: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { claudeSessions, claudeUsage, decideClaude } = usePcConnection();
  const now = useNow();
  const fill = useInnerFill();
  const [openId, setOpenId] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const sessions = [...claudeSessions].sort((a, b) => (a.ask ? -1 : 0) - (b.ask ? -1 : 0) || ORDER[a.status] - ORDER[b.status] || b.updated - a.updated);
  const opened = sessions.find((session) => session.id === openId);
  const answer = (askId: string, allow: boolean) => { haptic.select(); decideClaude(askId, allow); };
  const show = (session: ClaudeSession) => { haptic.select(); setOpenId(session.id); };
  const summary = summaryOf(sessions);

  const empty = !connected ? <View style={styles.center}><Text style={styles.muted}>Connect to see Claude Code on this PC</Text></View>
    : <View style={styles.center}><Text style={styles.muted}>No Claude Code sessions yet. Turn on “Claude Code on your phone” in the PC app’s settings.</Text></View>;

  const rowOf = (session: ClaudeSession, index: number, tile = false) => {
    const open = asking(session);
    const share = contextShare(session);
    return <Entrance key={session.id} index={index} style={tile ? styles.tileWrap : undefined}>
      <Pressable style={[styles.line, fill, tile && styles.tile, open && styles.lineAsk]} onPress={() => show(session)} accessibilityRole="button" accessibilityLabel={`${session.project || 'Session'}, ${STATUS[session.status]}. Show details`}>
        <View style={styles.row}>
          <Dot session={session} colors={colors} />
          <Text style={styles.mark}>✳</Text>
          <View style={styles.lineMain}>
            <Text style={styles.lineProject} numberOfLines={1}>{session.project || 'Session'}</Text>
            <Text style={styles.lineMeta} numberOfLines={1}>{metaOf(session)}</Text>
          </View>
          <Text style={styles.age}>{duration(now - (session.since ?? session.updated) * 1000)}</Text>
        </View>
        {tile && share != null ? <Meter share={share} color={colors.accent} track={colors.border} height={3} /> : null}
        {open ? <AskBox session={open} answer={answer} styles={styles} colors={colors} /> : null}
      </Pressable>
    </Entrance>;
  };

  const cardOf = (session: ClaudeSession, index: number) => {
    const tint = session.ask ? colors.accent : session.status === 'done' ? colors.muted : colors.text;
    const open = asking(session);
    const share = contextShare(session);
    return <Entrance key={session.id} index={index}>
      <Pressable style={[styles.card, fill, open && styles.cardAsk]} onPress={() => show(session)} accessibilityRole="button" accessibilityLabel={`${session.project || 'Session'}, ${STATUS[session.status]}. Show details`}>
        <View style={styles.row}>
          <StatusMark session={session} color={tint} size={15} />
          <Text style={styles.project} numberOfLines={1}>{session.project || 'Session'}</Text>
          {session.model ? <Text style={styles.chip}>{session.model}</Text> : null}
          <Text style={[styles.status, { color: tint }]}>{STATUS[session.status]}</Text>
        </View>
        {share != null ? <View style={styles.contextRow}>
          <View style={styles.fill}><Meter share={share} color={share > 0.85 ? colors.red : colors.accent} track={colors.border} /></View>
          <Text style={styles.contextText}>{tokens(Math.max(0, (session.contextWindow ?? 0) - (session.lastInputTokens ?? 0)))} left</Text>
        </View> : null}
        <Text style={styles.lineMeta} numberOfLines={1}>{[session.totalTokens != null ? `${tokens(session.totalTokens)} tokens` : null, session.lastTool, duration(now - (session.since ?? session.updated) * 1000)].filter(Boolean).join(' · ')}</Text>
        {open ? <AskBox session={open} answer={answer} styles={styles} colors={colors} /> : null}
      </Pressable>
    </Entrance>;
  };

  let body: ReactNode;
  if (face === 'usage') body = <UsageCard usage={claudeUsage} now={now} styles={styles} colors={colors} size={Math.max(56, Math.min(150, size.height * 0.48, (size.width / Math.max(1, claudeUsage?.limits.length ?? 2)) - 16))} />;
  else if (face === 'ring') {
    const limit = claudeUsage?.limits[0];
    const pace = limit ? paceOf(limit, now) : null;
    const ring = Math.max(64, Math.min(size.width, size.height - 64) * 0.86);
    body = !limit ? <UsageCard usage={claudeUsage} now={now} styles={styles} colors={colors} size={ring} /> : <View style={styles.center}>
      <Ring percent={limit.percent} color={limitColor(limit, colors)} track={colors.border} size={ring} stroke={8} elapsed={pace?.elapsed} tick={colors.text}>
        <Text style={[styles.pct, { fontSize: Math.max(18, ring * 0.22) }]}>{Math.round(limit.percent)}<Text style={styles.pctUnit}>%</Text></Text>
        <Text style={styles.reset}>{Math.max(0, Math.round(100 - limit.percent))}% left</Text>
      </Ring>
      <Text style={styles.ringLabel}><Text style={styles.mark}>✳ </Text>Claude · {limit.label}</Text>
      <Text style={[styles.reset, pace?.tone === 'over' && { color: colors.red }]}>{resetText(limit.resetsAt, now)}</Text>
      {claudeUsage?.limits.slice(1, 3).map((other) => <Text key={other.label} style={styles.reset}>{other.label} {Math.round(other.percent)}%</Text>)}
    </View>;
  } else if (!connected || sessions.length === 0) body = <>{face === 'overview' || face === 'cards' ? <UsageStrip usage={claudeUsage} now={now} styles={styles} colors={colors} /> : null}{empty}</>;
  else if (face === 'compact') body = <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>{sessions.map((session, index) => rowOf(session, index))}</ScrollView>;
  else if (face === 'grid') body = <ScrollView style={styles.fill} contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false} nestedScrollEnabled>{sessions.map((session, index) => rowOf(session, index, true))}</ScrollView>;
  else if (face === 'overview') body = <>
    <UsageStrip usage={claudeUsage} now={now} styles={styles} colors={colors} />
    <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>{sessions.map((session, index) => rowOf(session, index))}</ScrollView>
  </>;
  else body = <>
    <UsageStrip usage={claudeUsage} now={now} styles={styles} colors={colors} />
    <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>{sessions.map(cardOf)}</ScrollView>
  </>;

  const sessionsFace = face !== 'usage' && face !== 'ring';
  return <View style={styles.root} onLayout={(event) => { const { width, height } = event.nativeEvent.layout; setSize((old) => old.width === width && old.height === height ? old : { width, height }); }}>
    {sessionsFace ? <View style={styles.row}>
      <Text style={styles.title} numberOfLines={1}>Claude Code</Text>
      <Text style={styles.summary} numberOfLines={1}>{summary}</Text>
    </View> : null}
    {body}
    {opened ? <Details session={opened} onClose={() => setOpenId(null)} answer={answer} now={now} styles={styles} colors={colors} /> : null}
  </View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  root: { flex: 1, width: '100%', gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { color: colors.muted, fontSize: 11, fontWeight: '600', letterSpacing: 0.6, textTransform: 'uppercase' },
  summary: { flex: 1, textAlign: 'right', color: colors.faint, fontSize: 11 },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, gap: 4 },
  muted: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  list: { gap: 6 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tileWrap: { flexGrow: 1, flexBasis: 150 },
  mark: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  line: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7, gap: 6, backgroundColor: colors.bg, borderWidth: 1, borderColor: 'transparent' },
  tile: { minHeight: 52, justifyContent: 'center' },
  lineAsk: { borderColor: colors.red, backgroundColor: colors.pressed },
  lineMain: { flex: 1, minWidth: 0 },
  lineProject: { color: colors.text, fontSize: 12.5, fontWeight: '600' },
  lineMeta: { color: colors.muted, fontSize: 10.5 },
  age: { color: colors.faint, fontSize: 10.5, fontVariant: ['tabular-nums'] },
  card: { borderRadius: 10, padding: 10, gap: 7, backgroundColor: colors.bg },
  cardAsk: { borderWidth: 1, borderColor: colors.accent },
  project: { flex: 1, color: colors.text, fontSize: 13, fontWeight: '600' },
  chip: { color: colors.accent, fontSize: 10.5, fontWeight: '700', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 7, backgroundColor: colors.pressed, overflow: 'hidden' },
  status: { fontSize: 11, fontWeight: '600' },
  contextRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  contextText: { color: colors.muted, fontSize: 10.5, fontVariant: ['tabular-nums'] },
  tool: { color: colors.text, fontWeight: '700' },
  detail: { color: colors.muted, fontSize: 12, fontFamily: 'monospace' },
  // Wide apart and tall enough to hit on purpose.
  buttons: { flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  button: { flex: 1, minHeight: 44, borderRadius: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  deny: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border },
  allow: { backgroundColor: colors.accent },
  buttonText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  usage: { flex: 1, gap: 8 },
  usageName: { color: colors.text, fontSize: 15, fontWeight: '700' },
  plan: { color: colors.accent, fontSize: 11, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 7, backgroundColor: colors.pressed, overflow: 'hidden' },
  updated: { marginLeft: 'auto', color: colors.faint, fontSize: 11 },
  rings: { flex: 1, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', gap: 8 },
  ringItem: { flex: 1, alignItems: 'center', minWidth: 0 },
  pct: { color: colors.text, fontWeight: '500', letterSpacing: -0.4, fontVariant: ['tabular-nums'] },
  pctUnit: { fontSize: 12, color: colors.muted },
  ringLabel: { color: colors.text, fontSize: 12, fontWeight: '600', marginTop: 5, textAlign: 'center' },
  left: { color: colors.mint, fontSize: 11, fontWeight: '600' },
  reset: { color: colors.muted, fontSize: 11, textAlign: 'center' },
  pace: { fontSize: 11, marginTop: 2, textAlign: 'center' },
  foot: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  strip: { flexDirection: 'row', gap: 10, paddingVertical: 2 },
  stripItem: { flex: 1, gap: 3, minWidth: 0 },
  stripLabel: { flex: 1, color: colors.muted, fontSize: 10.5, fontWeight: '600' },
  stripPct: { fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  stripPace: { fontSize: 9.5 },
  scrim: { flex: 1, backgroundColor: colors.scrim },
  sheet: { maxHeight: '82%', paddingHorizontal: 18, paddingBottom: 22, borderTopLeftRadius: 26, borderTopRightRadius: 26, backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: colors.glassBorder },
  grabber: { alignSelf: 'center', width: 38, height: 4, borderRadius: 2, marginTop: 9, marginBottom: 12, backgroundColor: colors.borderStrong },
  sheetKind: { flex: 1, color: colors.muted, fontSize: 13, fontWeight: '600' },
  close: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel },
  sheetTitle: { color: colors.text, fontSize: 20, fontWeight: '700', marginVertical: 6 },
  sheetBody: { gap: 12, paddingVertical: 6 },
  sheetContext: { gap: 6 },
  cells: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cell: { flexGrow: 1, flexBasis: '45%', borderRadius: 12, padding: 10, gap: 2, backgroundColor: colors.panel },
  cellLabel: { flex: 1, color: colors.muted, fontSize: 11 },
  cellValue: { color: colors.text, fontSize: 14, fontWeight: '600' },
  note: { color: colors.faint, fontSize: 11 },
});
