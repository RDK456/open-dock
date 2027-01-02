import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Storage from 'expo-sqlite/kv-store';
import * as SecureStore from 'expo-secure-store';
import { PAIRED_KEY, usePcConnection } from './connection';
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
  const { status, deckConfig, selectedProfileId, addTemplate, setSmartDock } = usePcConnection();
  const [done, setDone] = useState(() => { try { return Storage.getItemSync(KEY) === 'yes'; } catch { return true; } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Someone who had already paired before this existed has their deck set up; the saved list is read before anything shows.
  const [neverPaired, setNeverPaired] = useState(false);
  useEffect(() => {
    if (done) return;
    void SecureStore.getItemAsync(PAIRED_KEY).then((saved) => setNeverPaired(!saved || saved === '[]')).catch(() => setNeverPaired(false));
  }, [done]);
  const revision = deckConfig?.revision;
  const latest = useRef({ addTemplate, revision });
  useEffect(() => { latest.current = { addTemplate, revision }; }, [addTemplate, revision]);
  const profileId = selectedProfileId ?? deckConfig?.profiles[0]?.id;
  if (done || !neverPaired || status !== 'connected' || !profileId) return null;
  const close = () => { try { Storage.setItemSync(KEY, 'yes'); } catch { /* asks again next launch */ } setDone(true); };
  const pick = async (pages: string[]) => {
    setBusy(true);
    setError('');
    // The PC refuses an edit made against an old deck, so each page waits for the deck the one before it made.
    for (const page of pages) {
      const before = latest.current;
      const { error: failed } = await before.addTemplate(profileId, page);
      if (failed) { setError(failed); setBusy(false); return; }
      for (let tries = 0; tries < 50 && latest.current.revision === before.revision; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    setBusy(false);
    close();
  };
  const smart = async () => {
    setBusy(true);
    setError('');
    const { error: failed } = await setSmartDock(profileId, true);
    setBusy(false);
    if (failed) setError(failed); else close();
  };
  return (
    <ScrollView style={styles.cover} contentContainerStyle={styles.content} accessibilityViewIsModal>
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">How do you use your PC?</Text>
        <Text style={styles.body}>Pick one and Open Dock adds ready-made pages. You can change them any time.</Text>
        <Pressable style={styles.option} disabled={busy} accessibilityRole="button" accessibilityLabel="Smart: changes pages by itself" onPress={() => void smart()}>
          <Text style={styles.optionTitle}>Smart</Text>
          <Text style={styles.optionHint}>Changes by itself: game stats, player, pet</Text>
        </Pressable>
        {SETUPS.map(([label, pages]) => (
          <Pressable key={label} style={styles.option} disabled={busy} accessibilityRole="button" accessibilityLabel={`${label}: ${pages.map((id) => DECK_TEMPLATES.find(([t]) => t === id)?.[1] ?? id).join(', ')}`} onPress={() => void pick(pages)}>
            <Text style={styles.optionTitle}>{label}</Text>
            <Text style={styles.optionHint}>{pages.map((id) => DECK_TEMPLATES.find(([t]) => t === id)?.[1] ?? id).join(', ')}</Text>
          </Pressable>
        ))}
        {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
        <Pressable style={styles.skip} disabled={busy} onPress={close} accessibilityRole="button"><Text style={styles.skipText}>Not now</Text></Pressable>
      </View>
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  cover: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg },
  // Scrolls on a phone held sideways, where the choices are taller than the screen.
  content: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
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
