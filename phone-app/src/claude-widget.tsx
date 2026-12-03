import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check, CircleCheck, Loader, ShieldQuestion, X } from 'lucide-react-native';
import { usePcConnection, type ClaudeSession } from './connection';
import { Pressable } from './motion';
import { Entrance, haptic, usePrefs } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';

const STATUS: Record<ClaudeSession['status'], string> = { working: 'Working', waiting: 'Needs you', done: 'Done' };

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

/** The session's state: a turning loader while it works, a breathing mark while it waits for you. */
function StatusMark({ session, color, size }: { session: ClaudeSession; color: string; size: number }) {
  const spin = useLoop(session.status === 'working' && !session.ask, 1400, false);
  const breathe = useLoop(!!session.ask, 1600);
  const Icon = session.ask ? ShieldQuestion : session.status === 'working' ? Loader : CircleCheck;
  return <Animated.View style={{ opacity: session.ask ? breathe.interpolate({ inputRange: [0, 1], outputRange: [1, 0.45] }) : 1, transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
    <Icon size={size} color={color} strokeWidth={2} />
  </Animated.View>;
}

/** A request's command or file, with Deny and Hold to allow. */
function AskBox({ session, answer, styles, colors }: { session: ClaudeSession & { ask: NonNullable<ClaudeSession['ask']> }; answer: (askId: string, allow: boolean) => void; styles: ReturnType<typeof makeStyles>; colors: Colors }): ReactNode {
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

/**
 * Claude Code's sessions on the PC. A session asking permission shows what it wants to run, with Allow and Deny;
 * Allow needs a hold and sits apart from Deny, so a brushed screen never says yes for you.
 */
export function ClaudeWidget({ connected, face = 'cards' }: { connected: boolean; face?: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { claudeSessions, decideClaude } = usePcConnection();
  const waiting = claudeSessions.filter((session) => session.ask);
  const answer = (askId: string, allow: boolean) => { haptic.select(); decideClaude(askId, allow); };
  return <View style={styles.root}>
    <Text style={styles.title} numberOfLines={1}>Claude Code{waiting.length ? ` · ${waiting.length} waiting` : ''}</Text>
    {!connected ? <View style={styles.center}><Text style={styles.muted}>Connect to see Claude Code on this PC</Text></View>
      : claudeSessions.length === 0 ? <View style={styles.center}><Text style={styles.muted}>No Claude Code sessions yet. Turn on “Claude Code on your phone” in the PC app’s settings.</Text></View>
      : <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>
        {claudeSessions.map((session, index) => {
          const tint = session.ask ? colors.accent : session.status === 'done' ? colors.muted : colors.text;
          const asking = session.ask ? { ...session, ask: session.ask } : null;
          if (face === 'compact') return <Entrance key={session.id} index={index}>
            <View style={[styles.line, asking && styles.cardAsk]}>
              <View style={styles.row}>
                <StatusMark session={session} color={tint} size={13} />
                <Text style={styles.lineProject} numberOfLines={1}>{session.project || 'Session'}</Text>
                <Text style={[styles.status, { color: tint }]}>{STATUS[session.status]}</Text>
              </View>
              {asking ? <AskBox session={asking} answer={answer} styles={styles} colors={colors} /> : null}
            </View>
          </Entrance>;
          return <Entrance key={session.id} index={index}>
            <View style={[styles.card, asking && styles.cardAsk]}>
              <View style={styles.row}>
                <StatusMark session={session} color={tint} size={15} />
                <Text style={styles.project} numberOfLines={1}>{session.project || 'Session'}</Text>
                <Text style={[styles.status, { color: tint }]}>{STATUS[session.status]}</Text>
              </View>
              {asking ? <AskBox session={asking} answer={answer} styles={styles} colors={colors} /> : null}
            </View>
          </Entrance>;
        })}
      </ScrollView>}
  </View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  root: { flex: 1, width: '100%', gap: 6 },
  title: { color: colors.muted, fontSize: 11, fontWeight: '600', letterSpacing: 0.6, textTransform: 'uppercase' },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  muted: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  list: { gap: 8 },
  line: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, gap: 6, backgroundColor: colors.bg },
  lineProject: { flex: 1, color: colors.text, fontSize: 12, fontWeight: '600' },
  card: { borderRadius: 10, padding: 10, gap: 8, backgroundColor: colors.bg },
  cardAsk: { borderWidth: 1, borderColor: colors.accent },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  project: { flex: 1, color: colors.text, fontSize: 13, fontWeight: '600' },
  status: { fontSize: 11, fontWeight: '600' },
  tool: { color: colors.text, fontWeight: '700' },
  detail: { color: colors.muted, fontSize: 12, fontFamily: 'monospace' },
  // Wide apart and tall enough to hit on purpose.
  buttons: { flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  button: { flex: 1, minHeight: 44, borderRadius: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  deny: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border },
  allow: { backgroundColor: colors.accent },
  buttonText: { color: colors.text, fontSize: 13, fontWeight: '600' },
});
