import { useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';

let tint: string | null = null;
const listeners = new Set<() => void>();

/** Called by the PC connection with the colour of the app in front on the PC. */
export function setAppTint(value: unknown) {
  const next = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
  if (next === tint) return;
  tint = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** A faint wash of that colour behind the deck page. */
export function AppTint() {
  const color = useSyncExternalStore(subscribe, () => tint);
  return color ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity: 0.08 }]} /> : null;
}
