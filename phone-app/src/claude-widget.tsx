import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check, CircleCheck, Loader, ShieldQuestion, X } from 'lucide-react-native';
import { usePcConnection, type ClaudeSession } from './connection';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';

const STATUS: Record<ClaudeSession['status'], string> = { working: 'Working', waiting: 'Needs you', done: 'Done' };

/**
 * Claude Code's sessions on the PC. A session asking permission shows what it wants to run, with Allow and Deny;
 * Allow needs a hold and sits apart from Deny, so a brushed screen never says yes for you.
 */
export function ClaudeWidget({ connected }: { connected: boolean }) {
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
        {claudeSessions.map((session) => {
          const Icon = session.ask ? ShieldQuestion : session.status === 'working' ? Loader : CircleCheck;
          const tint = session.ask ? colors.accent : session.status === 'done' ? colors.muted : colors.text;
          return <View key={session.id} style={[styles.card, session.ask && styles.cardAsk]}>
            <View style={styles.row}>
              <Icon size={15} color={tint} strokeWidth={2} />
              <Text style={styles.project} numberOfLines={1}>{session.project || 'Session'}</Text>
              <Text style={[styles.status, { color: tint }]}>{STATUS[session.status]}</Text>
            </View>
            {session.ask ? <>
              <Text style={styles.detail} numberOfLines={3}><Text style={styles.tool}>{session.ask.tool}</Text>{session.ask.detail ? `  ${session.ask.detail}` : ''}</Text>
              <View style={styles.buttons}>
                <Pressable style={[styles.button, styles.deny]} onPress={() => answer(session.ask!.id, false)} accessibilityRole="button" accessibilityLabel={`Deny ${session.ask.tool} in ${session.project}`}>
                  <X size={15} color={colors.text} strokeWidth={2.2} /><Text style={styles.buttonText}>Deny</Text>
                </Pressable>
                <Pressable style={[styles.button, styles.allow]} onLongPress={() => answer(session.ask!.id, true)} delayLongPress={400} accessibilityRole="button" accessibilityLabel={`Allow ${session.ask.tool} in ${session.project}`} accessibilityHint="Hold to allow" accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={() => answer(session.ask!.id, true)}>
                  <Check size={15} color={colors.onAccent} strokeWidth={2.2} /><Text style={[styles.buttonText, { color: colors.onAccent }]}>Hold to allow</Text>
                </Pressable>
              </View>
            </> : null}
          </View>;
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
