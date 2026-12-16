import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { notificationsToPc, setNotificationsToPc } from '../modules/keep-alive';
import { useStyles } from './theme';
import type { Colors } from './theme-colors';

/** Settings › This phone (Android): show this phone's notifications on the PC and answer them there. */
export function NotificationsToPc() {
  const styles = useStyles(makeStyles);
  const [state, setState] = useState(notificationsToPc);
  useEffect(() => {
    const timer = setInterval(() => setState(notificationsToPc()), 2000);
    return () => clearInterval(timer);
  }, []);
  if (!state) return null;
  const on = state.enabled && state.allowed;
  return <View style={styles.card}>
    <Text style={styles.title}>Notifications on PC</Text>
    <View style={styles.segments}>
      {([[false, 'Off'], [true, 'On']] as const).map(([value, name]) => <Pressable key={name} style={[styles.segment, on === value && styles.segmentActive]} accessibilityRole="button" accessibilityState={{ selected: on === value }}
        onPress={() => { setNotificationsToPc(value); setState(notificationsToPc()); }}>
        <Text style={[styles.segmentText, on === value && styles.segmentTextActive]}>{name}</Text>
      </Pressable>)}
    </View>
    <Text style={styles.hint}>{state.enabled && !state.allowed ? 'Allow Open Dock under notification access to finish turning this on.' : 'They appear under Connections in Open Dock on your PC, where you can reply. They travel over your Wi-Fi unencrypted, one-time codes included, so turn it on only on a network you trust.'}</Text>
  </View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  card: { marginTop: 14, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 7, backgroundColor: colors.panel },
  title: { color: colors.text, fontSize: 13, fontWeight: '500' },
  segments: { flexDirection: 'row', marginTop: 9, padding: 3, gap: 3, borderRadius: 5, backgroundColor: colors.bg },
  segment: { flex: 1, minHeight: 40, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  segmentActive: { backgroundColor: colors.pressed },
  segmentText: { color: colors.muted, fontSize: 13 },
  segmentTextActive: { color: colors.text, fontWeight: '500' },
  hint: { color: colors.faint, fontSize: 12, marginTop: 10, lineHeight: 16 },
});
