import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { Check, CircleCheck, Loader, MessageSquareText, Reply, Send, ShieldAlert, ShieldQuestion, Wrench, X } from 'lucide-react-native';
import { usePcConnection, type AgentSession, type AiAgents, type ClaudeConversation, type ClaudeLimit, type ClaudeSession, type ClaudeUsage, type QuotaProvider } from './connection';
import { Pressable } from './motion';
import { Entrance, haptic, usePrefs } from './prefs';
import { SolidGround, useStyles, useTheme, type Colors } from './theme';
import { useInnerFill } from './widget-fill';
import { own } from './translate';

const STATUS: Record<ClaudeSession['status'], string> = { working: 'Working', waiting: 'Needs you', done: 'Done' };
const ORDER: Record<ClaudeSession['status'], number> = { waiting: 0, working: 1, done: 2 };
/** Each agent's name; Claude Code's own rows keep the ✳ mark. */
const TOOL: Record<string, string> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode', pi: 'Pi', 'gentle-shell': 'Gentle Shell', grok: 'Grok', antigravity: 'Antigravity' };
const toolName = (tool: string) => TOOL[tool] ?? tool;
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

type Actions = {
  decide: (askId: string, allow: boolean) => void;
  answer: (askId: string, text?: string) => void;
  /** Opens the session sheet, where there's room to type. */
  open: () => void;
};
type Asking = ClaudeSession & { ask: NonNullable<ClaudeSession['ask']> };

/** Seconds until the PC stops waiting, as "1:24". */
function timeLeft(expiresAt: number | undefined, now: number) {
  if (!expiresAt) return null;
  const left = Math.max(0, Math.round((expiresAt - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

/**
 * An open card. A permission shows what it touches with Deny and Allow (a hold when it can change things); a question
 * shows its choices; a reply (Claude finished its turn) takes what Claude should do next. `full` is the sheet, with
 * the whole text and a field to type in; the widget shows a short version and opens the sheet to type.
 */
function AskBox({ session, actions, full = false, now, styles, colors }: { session: Asking; actions: Actions; full?: boolean; now: number; styles: Styles; colors: Colors }): ReactNode {
  const { ask } = session;
  const [text, setText] = useState('');
  const left = timeLeft(ask.expiresAt, now);
  const send = () => { const value = text.trim(); if (value) { actions.answer(ask.id, value); setText(''); } };
  const Icon = ask.kind === 'reply' ? Reply : ask.kind === 'question' ? ShieldQuestion : ask.highRisk ? ShieldAlert : Wrench;
  const head = <View style={styles.row}>
    <Icon size={14} color={ask.kind === 'permission' && ask.highRisk ? colors.red : colors.accent} strokeWidth={2.2} />
    <Text style={styles.askTitle} numberOfLines={1}>{own(ask.title)}</Text>
    {left ? <Text style={styles.askLeft}>{left}</Text> : null}
  </View>;
  const detail = ask.detail ? <Text style={[ask.kind === 'permission' ? styles.detail : styles.prose]} numberOfLines={full ? undefined : 3} selectable={full}>{ask.detail}</Text> : null;
  const note = ask.note ? <Text style={styles.note} numberOfLines={full ? undefined : 1}>{ask.note}</Text> : null;
  const field = (placeholder: string) => full ? <View style={styles.inputRow}>
    <TextInput style={styles.input} value={text} onChangeText={setText} placeholder={placeholder} placeholderTextColor={colors.faint} multiline maxLength={4000} accessibilityLabel={placeholder} />
    <Pressable style={[styles.sendButton, !text.trim() && styles.disabled]} disabled={!text.trim()} onPress={send} accessibilityRole="button" accessibilityLabel="Send to Claude"><Send size={17} color={colors.onAccent} /></Pressable>
  </View> : null;

  if (ask.kind === 'reply') return <>
    {head}{detail}{field('Tell Claude what to do next')}
    <View style={styles.buttons}>
      <Pressable style={[styles.button, styles.deny]} onPress={() => actions.answer(ask.id)} accessibilityRole="button" accessibilityLabel={`Done with ${session.project}`}>
        <Check size={15} color={colors.text} strokeWidth={2.2} /><Text style={styles.buttonText}>Done</Text>
      </Pressable>
      {!full ? <Pressable style={[styles.button, styles.allow]} onPress={actions.open} accessibilityRole="button" accessibilityLabel={`Reply to Claude in ${session.project}`}>
        <Reply size={15} color={colors.onAccent} strokeWidth={2.2} /><Text style={[styles.buttonText, { color: colors.onAccent }]}>Reply</Text>
      </Pressable> : null}
    </View>
  </>;

  if (ask.kind === 'question') return <>
    {head}{detail}
    {ask.choices.length ? <View style={styles.choices}>
      {ask.choices.map((choice) => <Pressable key={choice.label} style={styles.choice} onPress={() => actions.answer(ask.id, choice.label)} accessibilityRole="button" accessibilityLabel={`Answer ${choice.label}`}>
        <Text style={styles.choiceLabel} numberOfLines={full ? undefined : 1}>{choice.label}</Text>
        {full && choice.description ? <Text style={styles.choiceDescription}>{choice.description}</Text> : null}
      </Pressable>)}
    </View> : <Text style={styles.note}>Answer this one on your PC.</Text>}
    {ask.typed ? full ? field('Or type an answer') : <Pressable style={[styles.button, styles.deny]} onPress={actions.open} accessibilityRole="button" accessibilityLabel="Type an answer"><Text style={styles.buttonText}>Type an answer</Text></Pressable> : null}
  </>;

  const allow = () => actions.decide(ask.id, true);
  return <>
    {head}{detail}{note}
    <View style={styles.buttons}>
      <Pressable style={[styles.button, styles.deny]} onPress={() => actions.decide(ask.id, false)} accessibilityRole="button" accessibilityLabel={`Deny ${ask.title} in ${session.project}`}>
        <X size={15} color={colors.text} strokeWidth={2.2} /><Text style={styles.buttonText}>Deny</Text>
      </Pressable>
      {/* Anything that can change things needs a hold, so a brushed screen never says yes. */}
      <Pressable style={[styles.button, styles.allow]} onPress={ask.highRisk ? undefined : allow} onLongPress={ask.highRisk ? allow : undefined} delayLongPress={400} accessibilityRole="button" accessibilityLabel={`Allow ${ask.title} in ${session.project}`} accessibilityHint={ask.highRisk ? 'Hold to allow' : undefined} accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={allow}>
        <Check size={15} color={colors.onAccent} strokeWidth={2.2} /><Text style={[styles.buttonText, { color: colors.onAccent }]}>{ask.highRisk ? 'Hold to allow' : 'Allow'}</Text>
      </Pressable>
    </View>
  </>;
}

/** The session's recent messages and steps, asked of the PC every few seconds while the sheet is open. */
function Conversation({ sessionId, styles, colors }: { sessionId: string; styles: Styles; colors: Colors }) {
  const { claudeConversation } = usePcConnection();
  const [view, setView] = useState<ClaudeConversation | null | undefined>(undefined);
  const [showSteps, setShowSteps] = useState(false);
  const scroll = useRef<ScrollView>(null);
  useEffect(() => {
    let live = true;
    const load = () => void claudeConversation(sessionId).then((next) => { if (live) setView((old) => next ?? old ?? null); });
    load();
    const timer = setInterval(load, 4000);
    return () => { live = false; clearInterval(timer); };
  }, [claudeConversation, sessionId]);

  if (view === undefined) return <Text style={styles.note}>Loading the conversation…</Text>;
  if (view === null) return <Text style={styles.note}>The PC didn’t answer. The conversation shows while it’s connected.</Text>;
  if (!view.enabled) return <View style={styles.convoOff}>
    <MessageSquareText size={16} color={colors.muted} />
    <Text style={[styles.note, styles.fill]}>Turn on “Share the conversation” in the PC app’s Claude Code settings to read this chat here.</Text>
  </View>;
  return <View style={styles.convo}>
    <View style={styles.row}>
      <Text style={[styles.cellLabel, styles.fill]}>Conversation</Text>
      {view.steps.length ? <Pressable onPress={() => setShowSteps((on) => !on)} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: showSteps }}>
        <Text style={styles.link}>{showSteps ? 'Hide steps' : `Steps (${view.steps.length})`}</Text>
      </Pressable> : null}
    </View>
    {showSteps ? <View style={styles.steps}>
      {view.steps.map((step, index) => <View key={`${step.at}-${index}`} style={styles.step}>
        {step.running ? <Loader size={12} color={colors.accent} /> : <Check size={12} color={colors.mint} />}
        <Text style={styles.stepTool}>{step.tool}</Text>
        {step.detail ? <Text style={styles.stepDetail} numberOfLines={1}>{step.detail}</Text> : null}
      </View>)}
    </View> : null}
    {view.messages.length ? <ScrollView ref={scroll} style={styles.bubbles} contentContainerStyle={styles.bubbleList} nestedScrollEnabled onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
      {view.messages.map((message, index) => <View key={`${message.at}-${index}`} style={[styles.bubble, message.role === 'user' ? styles.bubbleUser : styles.bubbleClaude]}>
        {/* shortcut: Markdown shows as plain text; render it if long replies read badly. */}
        <Text style={styles.bubbleText} selectable>{own(message.text)}</Text>
      </View>)}
    </ScrollView> : <Text style={styles.note}>No messages yet.</Text>}
  </View>;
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
function Details({ session, onClose, actions, now }: { session: ClaudeSession; onClose: () => void; actions: Actions; now: number }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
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
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.sheet}>
      <View style={styles.grabber} />
      <View style={styles.row}>
        <Text style={[styles.mark, { fontSize: 15 }]}>✳</Text>
        <Text style={styles.sheetKind}>Claude Code</Text>
        <Pressable style={styles.close} onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close"><X size={16} color={colors.text} /></Pressable>
      </View>
      <Text style={styles.sheetTitle} numberOfLines={2}>{session.project || 'Session'}</Text>
      {session.title ? <Text style={styles.sheetSub} numberOfLines={2}>{own(session.title)}</Text> : null}
      <ScrollView contentContainerStyle={styles.sheetBody}>
        {open ? <View style={[styles.card, styles.cardAsk]}><AskBox session={open} actions={actions} full now={now} styles={styles} colors={colors} /></View> : null}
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
        <Conversation sessionId={session.id} styles={styles} colors={colors} />
      </ScrollView>
    </KeyboardAvoidingView>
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

const AGENT_STATUS: Record<AgentSession['status'], string> = { busy: 'Working', waiting: 'Needs you', idle: 'Idle' };
const OUTCOME: Record<string, string> = { completed: 'Finished', aborted: 'Stopped', failed: 'Failed' };

/** Claude's own plan usage as one more provider, first in the quota designs. */
function quotasOf(usage: ClaudeUsage | null, ai: AiAgents): QuotaProvider[] {
  const claude: QuotaProvider[] = usage && (usage.limits.length || usage.error) ? [{ id: 'claude', name: 'Claude', plan: usage.plan ?? 'Claude', limits: usage.limits, extra: usage.extra, error: usage.error, updatedAt: usage.updatedAt, source: 'local' }] : [];
  return [...claude, ...ai.quotas.filter((provider) => provider.id !== 'claude' || !claude.length)];
}

function money(amount: number, currency: string) {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: amount >= 100 ? 0 : 2 }).format(amount); } catch { return `${currency} ${amount.toFixed(2)}`; }
}

/** Another agent's session as a row: its agent, name, project and what it is doing. */
function AgentRow({ session, now, styles, colors }: { session: AgentSession; now: number; styles: Styles; colors: Colors }) {
  const color = session.status === 'waiting' ? colors.red : session.status === 'busy' ? colors.accent : colors.faint;
  const pulse = useLoop(session.status !== 'idle', 1600);
  const fill = useInnerFill();
  const state = session.status === 'idle' && session.outcome ? OUTCOME[session.outcome] ?? AGENT_STATUS.idle : AGENT_STATUS[session.status];
  const meta = [session.model, session.totalTokens ? `${tokens(session.totalTokens)} tokens` : null, session.lastTool].filter(Boolean).join(' · ') || state;
  return <View style={[styles.line, fill, session.status === 'waiting' && styles.lineAsk]} accessible accessibilityLabel={`${toolName(session.tool)}, ${session.title || session.name || session.project}, ${state}`}>
    <View style={styles.row}>
      <Animated.View style={[styles.agentDot, { backgroundColor: color, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.4] }) }]} />
      <Text style={styles.mark}>{toolName(session.tool)}</Text>
      <View style={styles.lineMain}>
        <Text style={styles.lineProject} numberOfLines={1}>{own(session.title || session.project || session.name)}</Text>
        <Text style={styles.lineMeta} numberOfLines={1}>{session.title ? `${session.project} · ${meta}` : meta}</Text>
      </View>
      <Text style={styles.age}>{duration(now - (session.status === 'busy' && session.turnStartedAt ? session.turnStartedAt : session.since))}</Text>
    </View>
  </View>;
}

/** One provider's limits as bars, with its plan, reset times and CodexBar's pace (the "AI quotas" design). */
function QuotaCard({ provider, now, styles, colors }: { provider: QuotaProvider; now: number; styles: Styles; colors: Colors }) {
  const fill = useInnerFill();
  return <View style={[styles.quota, fill]}>
    <View style={styles.row}>
      <Text style={styles.quotaName} numberOfLines={1}>{provider.name}</Text>
      {provider.plan && provider.plan !== provider.name ? <Text style={styles.plan} numberOfLines={1}>{provider.plan}</Text> : null}
      {provider.updatedAt ? <Text style={styles.updated}>{ago(now - provider.updatedAt)}</Text> : null}
    </View>
    {provider.limits.map((limit) => {
      const pace = limit.paceOnTrack != null || limit.deltaPercent != null
        ? { tone: limit.paceOnTrack === false ? 'over' : (limit.deltaPercent ?? 0) > 10 ? 'fast' : (limit.deltaPercent ?? 0) < -10 ? 'calm' : '', text: limit.paceOnTrack === false ? 'Runs out before reset' : (limit.deltaPercent ?? 0) > 10 ? 'Ahead of pace' : 'On pace', elapsed: 0 } as Pace
        : paceOf(limit, now);
      return <View key={limit.label} style={styles.quotaLimit}>
        <View style={styles.row}>
          <Text style={styles.stripLabel} numberOfLines={1}>{limit.label}</Text>
          <Text style={[styles.stripPct, { color: limitColor(limit, colors) }]}>{Math.round(limit.percent)}%</Text>
        </View>
        <Meter share={limit.percent / 100} color={limitColor(limit, colors)} track={colors.border} />
        <View style={styles.row}>
          <Text style={[styles.stripPace, styles.fill, { color: colors.muted }]} numberOfLines={1}>{limit.resetsAt ? resetText(limit.resetsAt, now) : limit.resetDescription ?? ''}</Text>
          {pace ? <Text style={[styles.stripPace, { color: paceColor(pace, colors) }]} numberOfLines={1}>{pace.text}</Text> : null}
        </View>
      </View>;
    })}
    {provider.extra ? <Text style={[styles.stripPace, { color: provider.extra.startsWith('Limit') ? colors.red : colors.muted }]} numberOfLines={2}>{provider.extra}</Text> : null}
    {provider.error ? <Text style={[styles.stripPace, { color: colors.red }]} numberOfLines={2}>{provider.error}</Text> : null}
  </View>;
}

/** CodexBar's cost over its window: the total, then each provider's share. */
function CostCard({ ai, styles, colors }: { ai: AiAgents; styles: Styles; colors: Colors }) {
  const cost = ai.cost;
  const fill = useInnerFill();
  if (!cost) return null;
  const top = Math.max(...cost.subscriptions.map((sub) => sub.cost), 0.01);
  return <View style={[styles.quota, fill]}>
    <View style={styles.row}>
      <Text style={styles.quotaName}>Last {cost.windowDays} days</Text>
      <Text style={[styles.quotaName, { marginLeft: 'auto', color: colors.accent }]}>{money(cost.totalCost, cost.currencyCode)}</Text>
    </View>
    <Text style={styles.lineMeta}>{tokens(cost.totalTokens)} tokens</Text>
    {cost.subscriptions.slice(0, 5).map((sub) => <View key={sub.id} style={styles.quotaLimit}>
      <View style={styles.row}>
        <Text style={styles.stripLabel} numberOfLines={1}>{sub.name}</Text>
        <Text style={styles.stripPct}>{money(sub.cost, sub.currencyCode)}</Text>
      </View>
      {sub.currencyCode === cost.currencyCode ? <Meter share={sub.cost / top} color={colors.accent} track={colors.border} height={3} /> : null}
    </View>)}
    {cost.topModels.length ? <Text style={styles.lineMeta} numberOfLines={2}>{cost.topModels.slice(0, 3).map((model) => `${model.modelName} ${money(model.cost, cost.currencyCode)}`).join(' · ')}</Text> : null}
  </View>;
}

/** llama-swap: whether it answers, its models, speed, today's totals and the requests running now. */
function LlamaCard({ ai, connected, now, styles, colors }: { ai: AiAgents; connected: boolean; now: number; styles: Styles; colors: Colors }) {
  const llama = ai.llama;
  if (!connected || !llama) return <View style={styles.center}><Text style={styles.muted}>{connected ? 'Set your llama-swap address in the PC app’s settings.' : 'Connect to see llama-swap'}</Text></View>;
  const cells: [string, string][] = [
    ['Speed', llama.genTps != null ? `${llama.genTps.toFixed(1)} tok/s` : '—'],
    ['Requests today', llama.todayRequests != null ? String(llama.todayRequests) : '—'],
    ['Tokens in / out', llama.todayInputTokens != null ? `${tokens(llama.todayInputTokens)} / ${tokens(llama.todayOutputTokens)}` : '—'],
    ['Last request', llama.lastRequestAt ? ago(now - llama.lastRequestAt) : '—'],
  ];
  return <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>
    <View style={styles.row}>
      <View style={[styles.agentDot, { backgroundColor: llama.connected ? colors.mint : colors.red }]} />
      <Text style={styles.quotaName}>{llama.connected ? 'Connected' : 'Offline'}</Text>
      {llama.version ? <Text style={styles.plan}>v{llama.version}</Text> : null}
      {llama.inflight ? <Text style={[styles.status, { marginLeft: 'auto', color: colors.accent }]}>{llama.inflight} running</Text> : null}
    </View>
    {llama.connected ? <>
      <View style={styles.cells}>{cells.map(([label, value]) => <View key={label} style={styles.cell}><Text style={styles.cellLabel}>{label}</Text><Text style={styles.cellValue} numberOfLines={1}>{value}</Text></View>)}</View>
      {llama.loadedModels.length ? <View style={[styles.row, styles.wrap]}>{llama.loadedModels.map((model) => <Text key={model} style={styles.chip} numberOfLines={1}>{model}</Text>)}</View> : <Text style={styles.lineMeta}>No model loaded</Text>}
      {llama.inflightRequests.map((request) => <View key={request.id} style={[styles.line, styles.row]}>
        <Loader size={13} color={colors.accent} />
        <Text style={[styles.lineProject, styles.fill]} numberOfLines={1}>{request.model || 'Request'}</Text>
        <Text style={styles.age}>{Math.round(request.elapsedMs / 1000)}s</Text>
      </View>)}
    </> : <Text style={styles.muted}>{llama.error === 'offline' ? 'llama-swap doesn’t answer at its address.' : llama.error ?? ''}</Text>}
  </ScrollView>;
}

/**
 * Claude Code on the PC: its sessions (tap one for the model, tokens and context), the plan's usage, and Allow /
 * Deny for permission prompts. Allow needs a hold and sits apart from Deny, so a brushed screen never says yes.
 * Designs: Cards, Compact (rows), Grid, Usage (rings), Ring (one big ring) and Overview (usage over the rows); and for
 * every agent: AI sessions, AI quotas, Quota ring (one ring per provider) and llama-swap.
 */
export function ClaudeWidget({ connected, face = 'cards' }: { connected: boolean; face?: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { claudeSessions, claudeUsage, aiAgents, decideClaude, answerClaude } = usePcConnection();
  const now = useNow();
  const fill = useInnerFill();
  const [openId, setOpenId] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const sessions = [...claudeSessions].sort((a, b) => (a.ask ? -1 : 0) - (b.ask ? -1 : 0) || ORDER[a.status] - ORDER[b.status] || b.updated - a.updated);
  const opened = sessions.find((session) => session.id === openId);
  const show = (session: ClaudeSession) => { haptic.select(); setOpenId(session.id); };
  const actionsFor = (session: ClaudeSession): Actions => ({
    decide: (askId, allow) => { haptic.select(); decideClaude(askId, allow); },
    answer: (askId, text) => { haptic.select(); answerClaude(askId, text); },
    open: () => show(session),
  });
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
          <Text style={styles.mark}>{session.tool === 'claude' ? '✳' : toolName(session.tool)}</Text>
          <View style={styles.lineMain}>
            <Text style={styles.lineProject} numberOfLines={1}>{own(session.title || session.project) ?? 'Session'}</Text>
            <Text style={styles.lineMeta} numberOfLines={1}>{metaOf(session)}</Text>
          </View>
          <Text style={styles.age}>{duration(now - (session.since ?? session.updated) * 1000)}</Text>
        </View>
        {tile && share != null ? <Meter share={share} color={colors.accent} track={colors.border} height={3} /> : null}
        {open ? <AskBox session={open} actions={actionsFor(session)} now={now} styles={styles} colors={colors} /> : null}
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
        {open ? <AskBox session={open} actions={actionsFor(session)} now={now} styles={styles} colors={colors} /> : null}
      </Pressable>
    </Entrance>;
  };

  let body: ReactNode;
  const providers = quotasOf(claudeUsage, aiAgents);
  if (face === 'agents') body = !connected || (sessions.length === 0 && aiAgents.sessions.length === 0)
    ? <View style={styles.center}><Text style={styles.muted}>{connected ? 'No AI sessions yet. Turn on the agents you use in the PC app’s settings.' : 'Connect to see the AI agents on this PC'}</Text></View>
    : <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>
      {sessions.map((session, index) => rowOf(session, index))}
      {[...aiAgents.sessions].sort((a, b) => (a.status === 'waiting' ? -1 : 0) - (b.status === 'waiting' ? -1 : 0) || (a.status === 'idle' ? 1 : 0) - (b.status === 'idle' ? 1 : 0) || b.since - a.since).map((session, index) => <Entrance key={session.id} index={sessions.length + index}><AgentRow session={session} now={now} styles={styles} colors={colors} /></Entrance>)}
    </ScrollView>;
  else if (face === 'quotas') body = !connected || (!providers.length && !aiAgents.cost)
    ? <View style={styles.center}><Text style={styles.muted}>{connected ? 'Quotas show here once you turn them on in the PC app’s settings.' : 'Connect to see your AI quotas'}</Text></View>
    : <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>
      {providers.map((provider, index) => <Entrance key={provider.id} index={index}><QuotaCard provider={provider} now={now} styles={styles} colors={colors} /></Entrance>)}
      <CostCard ai={aiAgents} styles={styles} colors={colors} />
    </ScrollView>;
  else if (face === 'quota-ring') {
    const shown = providers.filter((provider) => provider.limits.length);
    const ring = Math.max(56, Math.min(130, size.height * 0.62, size.width / Math.max(1, Math.min(4, shown.length)) - 14));
    body = !connected || !shown.length
      ? <View style={styles.center}><Text style={styles.muted}>{connected ? 'Quotas show here once you turn them on in the PC app’s settings.' : 'Connect to see your AI quotas'}</Text></View>
      : <ScrollView style={styles.fill} contentContainerStyle={[styles.rings, styles.wrap]} showsVerticalScrollIndicator={false} nestedScrollEnabled>
        {shown.map((provider, index) => {
          const limit = provider.limits.reduce((top, item) => item.percent > top.percent ? item : top);
          const pace = paceOf(limit, now);
          return <Entrance key={provider.id} index={index} style={styles.quotaRing}>
            <Ring percent={limit.percent} color={limitColor(limit, colors)} track={colors.border} size={ring} elapsed={pace?.elapsed} tick={colors.text}>
              <Text style={[styles.pct, { fontSize: Math.max(14, ring * 0.24) }]}>{Math.round(limit.percent)}<Text style={styles.pctUnit}>%</Text></Text>
            </Ring>
            <Text style={styles.ringLabel} numberOfLines={1}>{provider.name}</Text>
            <Text style={styles.reset} numberOfLines={1}>{limit.label}{limit.resetsAt ? ` · in ${duration(limit.resetsAt - now)}` : ''}</Text>
          </Entrance>;
        })}
      </ScrollView>;
  } else if (face === 'llama') body = <LlamaCard ai={aiAgents} connected={connected} now={now} styles={styles} colors={colors} />;
  else if (face === 'usage') body = <UsageCard usage={claudeUsage} now={now} styles={styles} colors={colors} size={Math.max(56, Math.min(150, size.height * 0.48, (size.width / Math.max(1, claudeUsage?.limits.length ?? 2)) - 16))} />;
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
  const heading = face === 'agents' ? 'AI sessions' : face === 'quotas' || face === 'quota-ring' ? 'AI quotas' : face === 'llama' ? 'llama-swap' : 'Claude Code';
  const busy = aiAgents.sessions.filter((session) => session.status !== 'idle').length;
  const note = face === 'agents' ? [summary, busy ? `${busy} other${busy === 1 ? '' : 's'} active` : ''].filter(Boolean).join(' · ') : face === 'quotas' || face === 'quota-ring' ? `${providers.length} provider${providers.length === 1 ? '' : 's'}` : face === 'llama' ? '' : summary;
  return <View style={styles.root} onLayout={(event) => { const { width, height } = event.nativeEvent.layout; setSize((old) => old.width === width && old.height === height ? old : { width, height }); }}>
    {sessionsFace ? <View style={styles.row}>
      <Text style={styles.title} numberOfLines={1}>{heading}</Text>
      <Text style={styles.summary} numberOfLines={1}>{note}</Text>
    </View> : null}
    {body}
    {opened ? <SolidGround><Details session={opened} onClose={() => setOpenId(null)} actions={actionsFor(opened)} now={now} /></SolidGround> : null}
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
  askTitle: { flex: 1, color: colors.text, fontSize: 12.5, fontWeight: '700' },
  askLeft: { color: colors.faint, fontSize: 10.5, fontVariant: ['tabular-nums'] },
  prose: { color: colors.text, fontSize: 12.5, lineHeight: 18 },
  choices: { gap: 6 },
  choice: { minHeight: 40, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', gap: 2, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border },
  choiceLabel: { color: colors.text, fontSize: 13, fontWeight: '600' },
  choiceDescription: { color: colors.muted, fontSize: 11.5 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, minHeight: 44, maxHeight: 140, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, color: colors.text, fontSize: 14, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border },
  sendButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent },
  disabled: { opacity: 0.4 },
  sheetSub: { color: colors.muted, fontSize: 13, marginTop: -4, marginBottom: 4 },
  convo: { gap: 8 },
  convoOff: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, padding: 10, backgroundColor: colors.panel },
  link: { color: colors.accent, fontSize: 12, fontWeight: '600' },
  steps: { gap: 4, borderRadius: 12, padding: 10, backgroundColor: colors.panel },
  step: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepTool: { color: colors.text, fontSize: 12, fontWeight: '600' },
  stepDetail: { flex: 1, color: colors.muted, fontSize: 12, fontFamily: 'monospace' },
  bubbles: { maxHeight: 360 },
  bubbleList: { gap: 6 },
  bubble: { maxWidth: '88%', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8 },
  bubbleUser: { alignSelf: 'flex-end', backgroundColor: colors.pressed, borderBottomRightRadius: 4 },
  bubbleClaude: { alignSelf: 'flex-start', backgroundColor: colors.panel, borderBottomLeftRadius: 4 },
  bubbleText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  agentDot: { width: 8, height: 8, borderRadius: 4 },
  quota: { borderRadius: 10, padding: 10, gap: 6, backgroundColor: colors.bg },
  quotaName: { color: colors.text, fontSize: 13, fontWeight: '700' },
  quotaLimit: { gap: 3 },
  quotaRing: { alignItems: 'center', minWidth: 0, flexBasis: 90, flexGrow: 1 },
  wrap: { flexWrap: 'wrap' },
});
