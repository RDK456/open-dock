import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Storage from 'expo-sqlite/kv-store';
import { usePcConnection } from './connection';
import { DECK_TEMPLATES } from './deck-templates';
import { Pressable } from './motion';
import { useStyles, type Colors } from './theme';

// Shown once, the first time a phone connects: add ready-made pages for how the PC is used.
const KEY = 'opendock.setup-picked';
const SETUPS: [label: string, pages: string[]][] = [
  ['Streamer', ['meeting', 'music', 'monitor']],
  ['Coder', ['coding', 'windows', 'browser']],
  ['Gamer', ['gaming', 'music', 'monitor']],
  ['Desk', ['work', 'desk', 'night']],
];

export function SetupPicker() {
  const styles = useStyles(makeStyles);
  const { status, deckConfig, selectedProfileId, addTemplate } = usePcConnection();
  const [done, setDone] = useState(() => { try { return Storage.getItemSync(KEY) === 'yes'; } catch { return true; } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const profileId = selectedProfileId ?? deckConfig?.profiles[0]?.id;
  if (done || status !== 'connected' || !profileId) return null;
  const close = () => { try { Storage.setItemSync(KEY, 'yes'); } catch { /* asks again next launch */ } setDone(true); };
  const pick = async (pages: string[]) => {
    setBusy(true);
    setError('');
    // Pages are added one after another: each reply carries the new revision the next one needs.
    for (const page of pages) {
      const { error: failed } = await addTemplate(profileId, page);
      if (failed) { setError(failed); setBusy(false); return; }
    }
    setBusy(false);
    close();
  };
  return (
    <View style={styles.cover} accessibilityViewIsModal>
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">How do you use your PC?</Text>
        <Text style={styles.body}>Pick one and Open Dock adds ready-made pages. You can change them any time.</Text>
        {SETUPS.map(([label, pages]) => (
          <Pressable key={label} style={styles.option} disabled={busy} accessibilityRole="button" accessibilityLabel={`${label}: ${pages.map((id) => DECK_TEMPLATES.find(([t]) => t === id)?.[1] ?? id).join(', ')}`} onPress={() => void pick(pages)}>
            <Text style={styles.optionTitle}>{label}</Text>
            <Text style={styles.optionHint}>{pages.map((id) => DECK_TEMPLATES.find(([t]) => t === id)?.[1] ?? id).join(', ')}</Text>
          </Pressable>
        ))}
        {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
        <Pressable style={styles.skip} disabled={busy} onPress={close} accessibilityRole="button"><Text style={styles.skipText}>Not now</Text></Pressable>
      </View>
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  cover: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 420, gap: 12 },
  title: { color: colors.text, fontSize: 22, fontWeight: '700', textAlign: 'center' },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22, textAlign: 'center', marginBottom: 6 },
  option: { minHeight: 64, borderRadius: 14, backgroundColor: colors.panel, paddingHorizontal: 18, paddingVertical: 12, justifyContent: 'center' },
  optionTitle: { color: colors.text, fontSize: 17, fontWeight: '600' },
  optionHint: { color: colors.muted, fontSize: 13, marginTop: 2 },
  error: { color: colors.warn, fontSize: 14, textAlign: 'center' },
  skip: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  skipText: { color: colors.muted, fontSize: 15, fontWeight: '600' },
});
