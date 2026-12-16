import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, Vibration } from 'react-native';

type Alerted = { level: 'success' | 'error' | 'info'; text: string; id: number };
let listener: ((alert: Alerted) => void) | null = null;

/** Called by the PC connection for `alert` messages: a build result, a finished download, a hot GPU. */
export function showPhoneAlert(message: { level?: unknown; text?: unknown }) {
  const { level, text } = message;
  if ((level !== 'success' && level !== 'error' && level !== 'info') || typeof text !== 'string' || !text) return;
  Vibration.vibrate(level === 'error' ? [0, 300, 150, 300] : 250);
  listener?.({ level, text: text.slice(0, 200), id: Date.now() });
}

const COLORS = { success: '#0f7a35', error: '#a3151b', info: '#1d4f91' };

/** Fills the screen with the alert's colour for a few seconds; a tap closes it. */
export function PhoneAlertFlash() {
  const [alert, setAlert] = useState<Alerted | null>(null);
  useEffect(() => {
    listener = setAlert;
    return () => { listener = null; };
  }, []);
  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setAlert(null), 4000);
    return () => clearTimeout(timer);
  }, [alert]);
  if (!alert) return null;
  return <Modal visible animationType="fade" statusBarTranslucent onRequestClose={() => setAlert(null)}>
    <Pressable style={[styles.fill, { backgroundColor: COLORS[alert.level] }]} onPress={() => setAlert(null)} accessibilityRole="button" accessibilityLabel={`${alert.text}. Tap to close`}>
      <Text style={styles.text} accessibilityLiveRegion="assertive">{alert.text}</Text>
    </Pressable>
  </Modal>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  text: { color: '#ffffff', fontSize: 28, fontWeight: '600', textAlign: 'center' },
});
