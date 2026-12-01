import { useEffect, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppWindow } from 'lucide-react-native';
import { usePcConnection, type OpenWindow } from './connection';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';

/** The PC's open windows as a grid of app icons; tapping one brings it to the front on the PC. */
export function WindowsWidget({ connected, focused }: { connected: boolean; focused: boolean }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { listWindows, focusWindow } = usePcConnection();
  const [windows, setWindows] = useState<OpenWindow[] | null>(null);
  const [width, setWidth] = useState(0);
  // Icons arrive once per app; the PC is told which apps the phone already has.
  const known = useRef(new Set<string>());
  const [icons, setIcons] = useState<Record<string, string | undefined>>({});
  const [check, setCheck] = useState(0);
  useEffect(() => {
    if (!connected || !focused) return;
    let live = true;
    const read = () => void listWindows([...known.current]).then((list) => {
      if (!live || !list) return;
      const fresh = list.filter((window) => !known.current.has(window.app));
      for (const window of fresh) known.current.add(window.app);
      if (fresh.length) setIcons((current) => ({ ...current, ...Object.fromEntries(fresh.map((window) => [window.app, window.icon])) }));
      setWindows(list);
    });
    const first = setTimeout(read, check ? 400 : 0);
    const timer = setInterval(read, 3000);
    return () => { live = false; clearTimeout(first); clearInterval(timer); };
  }, [connected, focused, listWindows, check]);

  const tile = 68;
  const perRow = Math.max(1, Math.floor((width + 8) / (tile + 8)));
  const size = width ? (width - (perRow - 1) * 8) / perRow : tile;
  return <View style={styles.root} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
    <Text style={styles.title} numberOfLines={1}>Windows</Text>
    {!connected ? <View style={styles.center}><Text style={styles.muted}>Connect to see this PC’s windows</Text></View>
      : windows === null ? <View style={styles.center}><Text style={styles.muted}>Loading…</Text></View>
      : windows.length === 0 ? <View style={styles.center}><Text style={styles.muted}>No open windows</Text></View>
      : <ScrollView style={styles.fill} contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false} nestedScrollEnabled>
        {windows.map((window) => {
          const icon = icons[window.app];
          return <Pressable key={window.id} style={[styles.tile, { width: size }]} onPress={() => { haptic.select(); if (focusWindow(window.id)) setCheck((count) => count + 1); }} accessibilityRole="button" accessibilityLabel={`Switch to ${window.title}`}>
            {icon ? <Image source={{ uri: icon }} style={styles.icon} accessibilityIgnoresInvertColors /> : <View style={styles.iconEmpty}><AppWindow size={20} color={colors.muted} strokeWidth={1.8} /></View>}
            <Text style={styles.label} numberOfLines={1}>{window.title}</Text>
          </Pressable>;
        })}
      </ScrollView>}
  </View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  root: { flex: 1, width: '100%', gap: 6 },
  title: { color: colors.muted, fontSize: 11, fontWeight: '600', letterSpacing: 0.6, textTransform: 'uppercase' },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { minHeight: 64, alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 6, borderRadius: 10, backgroundColor: colors.bg },
  icon: { width: 30, height: 30 },
  iconEmpty: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  label: { color: colors.text, fontSize: 11, maxWidth: '92%' },
});
