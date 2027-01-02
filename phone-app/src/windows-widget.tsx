import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppWindow } from 'lucide-react-native';
import { usePcConnection, type OpenWindow } from './connection';
import { Pressable } from './motion';
import { Entrance, haptic, usePrefs } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';
import { useInnerFill } from './widget-fill';
import { own } from './translate';

/** A dock icon that springs up while pressed, like a dock bar. */
function DockIcon({ icon, label, onPress, size }: { icon: ReactNode; label: string; onPress: () => void; size: number }) {
  const { motion } = usePrefs();
  const [lift] = useState(() => new Animated.Value(0));
  const to = (value: number) => { if (motion) Animated.spring(lift, { toValue: value, useNativeDriver: true, speed: 30, bounciness: 9 }).start(); };
  return <Pressable onPress={onPress} onPressIn={() => to(1)} onPressOut={() => to(0)} accessibilityRole="button" accessibilityLabel={`Switch to ${label}`}>
    <Animated.View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', transform: [{ translateY: lift.interpolate({ inputRange: [0, 1], outputRange: [0, -size * 0.18] }) }, { scale: lift.interpolate({ inputRange: [0, 1], outputRange: [1, 1.28] }) }] }}>{icon}</Animated.View>
  </Pressable>;
}

/**
 * The PC's open windows; tapping one brings it to the front on the PC. Designs: "grid" of app icons, "list" with
 * window titles, or "dock", one row of icons that spring up when pressed.
 */
export function WindowsWidget({ connected, focused, face = 'grid' }: { connected: boolean; focused: boolean; face?: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { listWindows, focusWindow } = usePcConnection();
  const fill = useInnerFill();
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

  const choose = (window: OpenWindow) => { haptic.select(); if (focusWindow(window.id)) setCheck((count) => count + 1); };
  const iconOf = (window: OpenWindow, size: number) => icons[window.app]
    ? <Image source={{ uri: icons[window.app] }} style={{ width: size, height: size }} accessibilityIgnoresInvertColors />
    : <View style={[styles.iconEmpty, { width: size, height: size }]}><AppWindow size={size * 0.66} color={colors.muted} strokeWidth={1.8} /></View>;
  const tile = 68;
  const perRow = Math.max(1, Math.floor((width + 8) / (tile + 8)));
  const size = width ? (width - (perRow - 1) * 8) / perRow : tile;
  return <View style={styles.root} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
    <Text style={styles.title} numberOfLines={1}>Windows</Text>
    {!connected ? <View style={styles.center}><Text style={styles.muted}>Connect to see this PC’s windows</Text></View>
      : windows === null ? <View style={styles.center}><Text style={styles.muted}>Loading…</Text></View>
      : windows.length === 0 ? <View style={styles.center}><Text style={styles.muted}>No open windows</Text></View>
      : face === 'dock' ? <View style={styles.dockWrap}>
        <ScrollView horizontal contentContainerStyle={[styles.dock, fill]} showsHorizontalScrollIndicator={false} nestedScrollEnabled>
          {windows.map((window) => <DockIcon key={window.id} size={44} label={window.title} onPress={() => choose(window)} icon={iconOf(window, 36)} />)}
        </ScrollView>
      </View>
      : face === 'list' ? <ScrollView style={styles.fill} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} nestedScrollEnabled>
        {windows.map((window, index) => <Entrance key={window.id} index={index}>
          <Pressable style={[styles.row, fill]} onPress={() => choose(window)} accessibilityRole="button" accessibilityLabel={`Switch to ${window.title}`}>
            {iconOf(window, 22)}
            <View style={styles.rowText}><Text style={styles.rowTitle} numberOfLines={1}>{own(window.title)}</Text><Text style={styles.rowApp} numberOfLines={1}>{window.app}</Text></View>
          </Pressable>
        </Entrance>)}
      </ScrollView>
      : <ScrollView style={styles.fill} contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false} nestedScrollEnabled>
        {windows.map((window, index) => <Entrance key={window.id} index={index}>
          <Pressable style={[styles.tile, fill, { width: size }]} onPress={() => choose(window)} accessibilityRole="button" accessibilityLabel={`Switch to ${window.title}`}>
            {iconOf(window, 30)}
            <Text style={styles.label} numberOfLines={1}>{own(window.title)}</Text>
          </Pressable>
        </Entrance>)}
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
  iconEmpty: { alignItems: 'center', justifyContent: 'center' },
  list: { gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 7, borderRadius: 10, backgroundColor: colors.bg },
  rowText: { flex: 1 },
  rowTitle: { color: colors.text, fontSize: 13, fontWeight: '600' },
  rowApp: { color: colors.muted, fontSize: 11 },
  dockWrap: { flex: 1, justifyContent: 'center' },
  dock: { alignItems: 'flex-end', gap: 10, paddingHorizontal: 10, paddingTop: 14, paddingBottom: 8, borderRadius: 18, backgroundColor: colors.bg },
  label: { color: colors.text, fontSize: 11, maxWidth: '92%' },
});
