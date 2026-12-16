import { useEffect, useState } from 'react';
import { PermissionsAndroid, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Check, Copy } from 'lucide-react-native';
import { askToRunUnrestricted, runsUnrestricted, setWebDav, webDavStatus } from '../modules/keep-alive';
import { useStyles, useTheme } from './theme';
import { WebDavManage } from './webdav-manage';
import type { Colors } from './theme-colors';

/** Settings › WebDAV (Android): a small sync server that runs on this phone, for apps that sync over WebDAV. */
export function WebDavSection() {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const [state, setState] = useState(webDavStatus);
  const [copied, setCopied] = useState('');
  const [unrestricted, setUnrestricted] = useState(runsUnrestricted);
  useEffect(() => {
    const timer = setInterval(() => { setState(webDavStatus()); setUnrestricted(runsUnrestricted()); }, 2000);
    return () => clearInterval(timer);
  }, []);
  if (!state) return <View style={styles.card}><Text style={styles.hint}>Update Open Dock to use the WebDAV server.</Text></View>;

  const turn = async (on: boolean) => {
    // The server runs without it; the permission only lets Android show the "server is on" notification.
    if (on) await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS').catch(() => null);
    setWebDav(on);
    setState(webDavStatus());
  };
  const row = (label: string, value: string) => <Pressable key={label + value} style={styles.row} accessibilityRole="button" accessibilityLabel={`Copy ${label}`}
    onPress={() => { void Clipboard.setStringAsync(value).then(() => setCopied(value)); }}>
    <View style={styles.copy}><Text style={styles.label}>{label}</Text><Text style={styles.value}>{value}</Text></View>
    {copied === value ? <Check size={16} color={colors.mint} /> : <Copy size={16} color={colors.muted} />}
  </Pressable>;

  return <View style={styles.card}>
    <Text style={styles.title}>WebDAV server</Text>
    <View style={styles.segments}>
      {([[false, 'Off'], [true, 'On']] as const).map(([value, name]) => <Pressable key={name} style={[styles.segment, state.enabled === value && styles.segmentActive]} onPress={() => void turn(value)} accessibilityRole="button" accessibilityState={{ selected: state.enabled === value }}>
        <Text style={[styles.segmentText, state.enabled === value && styles.segmentTextActive]}>{name}</Text>
      </Pressable>)}
    </View>
    {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
    {state.enabled ? <>
      {state.addresses.length ? state.addresses.map((address) => row('Address for your PC and other devices', address)) : <Text style={styles.hint}>Connect to Wi-Fi to get an address for other devices.</Text>}
      {row('Address for apps on this phone', state.local)}
      {row('Username', state.username)}
      {row('Password', state.password)}
      {!unrestricted ? <Pressable style={styles.button} onPress={askToRunUnrestricted} accessibilityRole="button"><Text style={styles.buttonText}>Let it run in the background</Text></Pressable> : null}
      {state.running ? <WebDavManage status={state} onChange={() => setState(webDavStatus())} /> : null}
    </> : null}
    <Text style={styles.hint}>Point an app that syncs over WebDAV at this phone. It keeps running with Open Dock closed and after a restart. Free, and nothing leaves your network. It is plain HTTP, so use it on Wi-Fi you trust.</Text>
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
  row: { minHeight: 52, marginTop: 8, paddingHorizontal: 11, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 7, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg },
  copy: { flex: 1 },
  label: { color: colors.muted, fontSize: 12 },
  value: { color: colors.text, fontSize: 14, marginTop: 3 },
  button: { minHeight: 44, marginTop: 10, borderRadius: 7, borderWidth: 1, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.text, fontSize: 13, fontWeight: '500' },
  error: { color: colors.text, fontSize: 12, marginTop: 9, lineHeight: 16 },
  hint: { color: colors.faint, fontSize: 12, marginTop: 10, lineHeight: 16 },
});
