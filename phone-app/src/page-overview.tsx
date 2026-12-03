import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, BackHandler, PanResponder, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppWindow, Bot, Clipboard, Clock, Disc3, Cpu, Image as ImageIcon, Info, Music, PawPrint, Puzzle, Quote, SlidersHorizontal, Volume2, X, type LucideIcon } from 'lucide-react-native';
import type { DeckButton, DeckPage, DeckWidget } from './connection';
import { buttonPlacement } from './deck-layout';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';

type Phase = 'closed' | 'moving' | 'open';
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const spread = (event: GestureResponderEvent) => {
  const [a, b] = event.nativeEvent.touches;
  return a && b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
};

/**
 * Pinch the deck to zoom out to every page, pinch the overview apart to zoom back in. One value runs it all
 * (0 = deck, 1 = overview) and follows the fingers; on release it settles by where it got to and how fast it
 * was going, like a launcher's pinch-to-overview. Only two fingers at least 60 px apart count, so a key press,
 * a swipe or a brushed palm never starts it.
 */
export function usePageOverview(enabled: boolean) {
  const [progress] = useState(() => new Animated.Value(0));
  const [phase, setPhase] = useState<Phase>('closed');
  const latest = useRef({ enabled, phase });
  useEffect(() => { latest.current = { enabled, phase }; });

  // PanResponder and the settle callback run after render, when the ref holds live values.
  // eslint-disable-next-line react-hooks/refs
  const [control] = useState(() => {
    const settle = (to: 0 | 1, velocity = 0) => {
      setPhase('moving');
      if (to === 1) haptic.select();
      Animated.spring(progress, { toValue: to, velocity, stiffness: 240, damping: 26, mass: 1, restDisplacementThreshold: 0.002, restSpeedThreshold: 0.01, useNativeDriver: true })
        .start(({ finished }) => { if (finished) setPhase(to ? 'open' : 'closed'); });
    };
    /** `inward`: fingers closing opens the overview; otherwise fingers opening closes it. */
    const pinch = (inward: boolean) => {
      let start = 0, value = 0, last = { value: 0, at: 0 }, speed = 0;
      const twoFingers = (event: GestureResponderEvent) => event.nativeEvent.touches.length === 2
        && (inward ? latest.current.enabled && latest.current.phase === 'closed' : latest.current.phase === 'open');
      const release = () => {
        if (!start) return;
        start = 0;
        // A flick decides on its own; otherwise past halfway wins.
        const open = speed > 1.2 ? true : speed < -1.2 ? false : value > 0.5;
        settle(open ? 1 : 0, Math.max(-6, Math.min(6, speed)));
      };
      return PanResponder.create({
        onStartShouldSetPanResponderCapture: twoFingers,
        onMoveShouldSetPanResponderCapture: twoFingers,
        onPanResponderGrant: (event) => { start = spread(event); value = inward ? 0 : 1; speed = 0; last = { value, at: event.nativeEvent.timestamp }; },
        onPanResponderMove: (event) => {
          if (event.nativeEvent.touches.length < 2) return;
          const now = spread(event);
          if (start < 60) { start = now; return; }
          if (latest.current.phase === 'closed') setPhase('moving');
          const moved = inward ? (start - now) / (start * 0.5) : 1 - (now - start) / (start * 0.6);
          value = clamp(moved);
          progress.setValue(value);
          const at = event.nativeEvent.timestamp;
          if (at > last.at) { speed = speed * 0.4 + ((value - last.value) / (at - last.at)) * 1000 * 0.6; last = { value, at }; }
        },
        onPanResponderRelease: release,
        onPanResponderTerminate: release,
        onPanResponderTerminationRequest: () => false,
      });
    };
    return { settle, deck: pinch(true), overview: pinch(false) };
  });

  // Back closes the overview.
  useEffect(() => {
    if (phase !== 'open') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { control.settle(0); return true; });
    return () => subscription.remove();
  }, [phase, control]);

  // The deck shrinks and fades as the overview takes its place.
  const deckStyle = {
    opacity: progress.interpolate({ inputRange: [0, 0.6, 1], outputRange: [1, 0.35, 0] }),
    transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.72] }) }],
  };
  return { progress, phase, handlers: control.deck.panHandlers, overviewHandlers: control.overview.panHandlers, deckStyle, open: () => control.settle(1), close: () => control.settle(0) };
}

type Props = {
  control: ReturnType<typeof usePageOverview>;
  pages: DeckPage[];
  activeId?: string;
  onPick: (pageId: string) => void;
  renderIcon: (button: DeckButton, size: number) => ReactNode;
  /** Space kept clear at the bottom, for the tab bar. */
  bottom?: number;
};

const WIDGET_ICONS: Record<DeckWidget['type'], LucideIcon> = {
  clock: Clock, now_playing: Music, windows: AppWindow, claude: Bot, lyrics: Quote, wallpaper: ImageIcon, info: Info,
  clipboard: Clipboard, pet: PawPrint, pc_stats: Cpu, slider: SlidersHorizontal, audio: Volume2, music: Disc3, plugin: Puzzle,
};

/** Every page of the profile at once, each drawn small but laid out like the real page; tap one to go there. */
export function PageOverview({ control, pages, activeId, onPick, renderIcon, bottom = 0 }: Props) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { progress, phase } = control;
  if (phase === 'closed') return null;

  const wide = width > height;
  const perRow = wide ? Math.min(4, Math.max(2, pages.length)) : pages.length > 4 ? 3 : 2;
  const gap = 14;
  const cardWidth = (Math.min(width, 1100) - 32 - gap * (perRow - 1)) / perRow;
  const activeIndex = Math.max(0, pages.findIndex((page) => page.id === activeId));
  const pick = (id: string) => {
    haptic.select();
    // The new page is already under the overview as it zooms back in.
    onPick(id);
    control.close();
  };

  return <Animated.View style={[styles.cover, { paddingTop: insets.top + 12, paddingBottom: bottom, opacity: progress.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0.75, 1] }) }]}
    pointerEvents={phase === 'open' ? 'auto' : 'none'} {...control.overviewHandlers}>
    <View style={styles.header}>
      <Text style={styles.heading} accessibilityRole="header">All pages</Text>
      <Pressable style={styles.close} onPress={control.close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close page overview"><X size={18} color={colors.text} /></Pressable>
    </View>
    <ScrollView contentContainerStyle={[styles.grid, { gap }]} showsVerticalScrollIndicator={false}>
      {pages.map((page, index) => {
        const active = index === activeIndex;
        const columns = Math.max(1, page.columns), rows = Math.max(1, page.rows);
        const inner = cardWidth - 16;
        // Square-ish cells, capped so a tall page doesn't push the rest off screen.
        const cell = Math.min(inner / columns, (inner * 0.9) / rows);
        // The page you were on comes in first and from biggest; the others follow by distance from it.
        const order = Math.abs(index - activeIndex);
        const from = Math.min(0.55, 0.12 + order * 0.08);
        const appear = progress.interpolate({ inputRange: [0, from, 1], outputRange: [0, 0, 1], extrapolate: 'clamp' });
        const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [active ? 1.35 : 1.12, 1] });
        return <Animated.View key={page.id} style={{ width: cardWidth, opacity: active ? progress : appear, transform: [{ scale }] }}>
          <Pressable style={[styles.card, active && styles.cardActive]} onPress={() => pick(page.id)} accessibilityRole="button" accessibilityState={{ selected: active }} accessibilityLabel={`${page.name}${active ? ', current page' : ''}`}>
            <View style={[styles.mini, { width: cell * columns, height: cell * rows }]}>
              {page.widgets.map((widget) => {
                const Icon = WIDGET_ICONS[widget.type] ?? Puzzle;
                return <View key={widget.id} style={[styles.tile, styles.widgetTile, frame(widget.placement, cell)]}>
                  <Icon size={Math.max(9, Math.min(22, cell * 0.36))} color={colors.accent} strokeWidth={1.8} />
                </View>;
              })}
              {page.buttons.map((button, at) => <View key={button.id} style={[styles.tile, frame(buttonPlacement(columns, button, at), cell)]}>
                {renderIcon(button, Math.max(8, Math.min(20, cell * 0.4)))}
              </View>)}
            </View>
            <View style={styles.nameRow}>
              <Text style={[styles.number, active && styles.numberActive]}>{index + 1}</Text>
              <Text style={[styles.name, active && styles.nameActive]} numberOfLines={1}>{page.name}</Text>
            </View>
          </Pressable>
        </Animated.View>;
      })}
    </ScrollView>
    <Text style={styles.hint}>Tap a page to open it · pinch out to go back</Text>
  </Animated.View>;
}

function frame(placement: { row: number; column: number; rowSpan: number; columnSpan: number }, cell: number) {
  const inset = Math.max(1, cell * 0.06);
  return { left: placement.column * cell + inset, top: placement.row * cell + inset, width: placement.columnSpan * cell - inset * 2, height: placement.rowSpan * cell - inset * 2 };
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, zIndex: 20, elevation: 20, backgroundColor: colors.bg, paddingHorizontal: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  heading: { color: colors.text, fontSize: 20, fontWeight: '700' },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingBottom: 24, alignSelf: 'center', maxWidth: 1100 },
  card: { borderRadius: 16, padding: 8, gap: 8, alignItems: 'center', backgroundColor: colors.panel, borderWidth: 2, borderColor: 'transparent' },
  cardActive: { borderColor: colors.accent },
  mini: { position: 'relative' },
  tile: { position: 'absolute', borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  widgetTile: { borderColor: colors.accent, borderWidth: 1, opacity: 0.9 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  number: { minWidth: 18, height: 18, borderRadius: 9, overflow: 'hidden', textAlign: 'center', lineHeight: 18, fontSize: 11, fontWeight: '700', color: colors.muted, backgroundColor: colors.bg },
  numberActive: { color: colors.onAccent, backgroundColor: colors.accent },
  name: { color: colors.muted, fontSize: 13, fontWeight: '600', flexShrink: 1 },
  nameActive: { color: colors.text },
  hint: { color: colors.faint, fontSize: 12, textAlign: 'center', paddingVertical: 12 },
});
