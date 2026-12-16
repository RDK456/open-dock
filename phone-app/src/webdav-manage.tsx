import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import qrcode from 'qrcode-generator';
import Svg, { Path, Rect } from 'react-native-svg';
import type { WebDavStatus } from '../modules/keep-alive';
import { useStyles, useTheme } from './theme';
import type { Colors } from './theme-colors';

type ServerState = {
  bytes: number;
  accounts: { name: string; password: string }[];
  versions: { id: string; path: string; size: number; time: number }[];
};

const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function qrPath(text: string) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let d = '';
  for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return { d, count };
}

/** Versions, app logins, password and QR for the WebDAV server, managed over its loopback-only endpoints. */
export function WebDavManage({ status, onChange }: { status: WebDavStatus; onChange: () => void }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const [server, setServer] = useState<ServerState | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState<'' | 'qr' | 'versions' | 'logins' | 'away'>('');

  const call = useCallback(async (path: string, method = 'GET') => {
    const response = await fetch(`${status.local}/.opendock/${path}`, {
      method, headers: { Authorization: `Basic ${btoa(`${status.username}:${status.password}`)}` },
    });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }, [status.local, status.username, status.password]);
  const load = useCallback(() => { call('state').then(setServer, () => setServer(null)); }, [call]);
  useEffect(load, [load]);

  const act = (path: string, failed: string) => {
    setError('');
    call(path, 'POST').then(() => { load(); onChange(); }, () => setError(failed));
  };
  const confirm = (title: string, message: string, action: string, run: () => void) =>
    Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: action, style: 'destructive', onPress: run }]);
  const add = () => {
    const wanted = name.trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(wanted) || wanted === status.username) return setError('Use letters, numbers, - or _ for the name.');
    act(`accounts?name=${wanted}`, 'That name is already taken.');
    setName('');
  };

  const button = (label: string, onPress: () => void, expanded?: boolean) => <Pressable key={label} style={styles.button} onPress={onPress} accessibilityRole="button" accessibilityState={expanded === undefined ? {} : { expanded }}>
    <Text style={styles.buttonText}>{label}</Text>
  </Pressable>;
  const section = (id: typeof open, label: string) => button(label, () => { setError(''); setOpen(open === id ? '' : id); }, open === id);

  const address = status.addresses[0] ?? status.local;
  const qr = open === 'qr' ? qrPath(`${address}\n${status.username}\n${status.password}`) : null;

  return <View>
    {section('qr', 'Show as QR code')}
    {qr ? <View style={styles.qr} accessible accessibilityLabel="QR code with the address, username and password">
      <Svg width={220} height={220} viewBox={`-3 -3 ${qr.count + 6} ${qr.count + 6}`}>
        <Rect x={-3} y={-3} width={qr.count + 6} height={qr.count + 6} fill="#ffffff" />
        <Path d={qr.d} fill="#000000" />
      </Svg>
    </View> : null}

    {section('versions', server ? `Older versions (${server.versions.length}), ${size(server.bytes)} used` : 'Older versions')}
    {open === 'versions' ? (server?.versions.length ? server.versions.map((version) => <Pressable key={version.id} style={styles.row} accessibilityRole="button" accessibilityLabel={`Restore ${version.path}`}
      onPress={() => confirm('Restore this version?', `${version.path} goes back to how it was on ${new Date(version.time).toLocaleString()}. What is there now is kept as a version.`, 'Restore', () => act(`restore?id=${version.id}`, 'Could not restore it.'))}>
      <View style={styles.copy}><Text style={styles.value}>{version.path}</Text><Text style={styles.label}>{new Date(version.time).toLocaleString()}, {size(version.size)}</Text></View>
      <Text style={styles.action}>Restore</Text>
    </Pressable>) : <Text style={styles.hint}>Nothing yet. The last 10 versions of every synced file show up here.</Text>) : null}

    {section('logins', 'Logins for single apps')}
    {open === 'logins' ? <>
      <Text style={styles.hint}>An app login has its own files and cannot see the others. Tap one to copy its password.</Text>
      {server?.accounts.map((account) => <View key={account.name} style={styles.row}>
        <Pressable style={styles.copy} accessibilityRole="button" accessibilityLabel={`Copy password for ${account.name}`} onPress={() => void Clipboard.setStringAsync(account.password)}>
          <Text style={styles.label}>{account.name}</Text><Text style={styles.value}>{account.password}</Text>
        </Pressable>
        <Pressable style={styles.remove} accessibilityRole="button" accessibilityLabel={`Remove ${account.name}`}
          onPress={() => confirm(`Remove ${account.name}?`, 'The app using it will stop syncing.', 'Remove', () => act(`accounts/remove?name=${account.name}`, 'Could not remove it.'))}>
          <Text style={styles.action}>Remove</Text>
        </Pressable>
      </View>)}
      <View style={styles.add}>
        <TextInput style={styles.input} value={name} onChangeText={setName} onSubmitEditing={add} placeholder="Name, e.g. tachiredo" placeholderTextColor={colors.faint} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Name for a new app login" />
        <Pressable style={styles.addButton} onPress={add} accessibilityRole="button"><Text style={styles.buttonText}>Add</Text></Pressable>
      </View>
    </> : null}

    {section('away', 'Sync away from home')}
    {open === 'away' ? <Text style={styles.hint}>
      {'1. Install Tailscale (free) on this phone and on the other device.\n2. Sign in to the same account on both.\n3. In Tailscale, copy this phone’s 100.x.x.x address.\n4. Use http://<that address>:39480 in your app.\n\nTailscale encrypts the connection. Do not forward this port on your router: the server is plain HTTP.'}
    </Text> : null}

    {button('Change password', () => confirm('Change the password?', 'Every app using the main login stops syncing until you give it the new one.', 'Change', () => act('password', 'Could not change it.')))}
    {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : null}
  </View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  button: { minHeight: 44, marginTop: 8, paddingHorizontal: 10, borderRadius: 7, borderWidth: 1, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.text, fontSize: 13, fontWeight: '500', textAlign: 'center' },
  qr: { alignItems: 'center', marginTop: 10 },
  row: { minHeight: 52, marginTop: 8, paddingHorizontal: 11, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 7, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg },
  copy: { flex: 1, minHeight: 44, justifyContent: 'center' },
  label: { color: colors.muted, fontSize: 12, marginTop: 2 },
  value: { color: colors.text, fontSize: 13 },
  action: { color: colors.text, fontSize: 12, fontWeight: '500' },
  remove: { minHeight: 44, minWidth: 56, alignItems: 'flex-end', justifyContent: 'center' },
  add: { flexDirection: 'row', gap: 8, marginTop: 8 },
  input: { flex: 1, minHeight: 44, paddingHorizontal: 11, borderRadius: 7, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg, color: colors.text, fontSize: 13 },
  addButton: { minHeight: 44, paddingHorizontal: 16, borderRadius: 7, borderWidth: 1, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  error: { color: colors.text, fontSize: 12, marginTop: 9, lineHeight: 16 },
  hint: { color: colors.faint, fontSize: 12, marginTop: 10, lineHeight: 17 },
});
