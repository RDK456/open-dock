import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { pageTabs } from './key-drag';
import { haptic, motionOn, setPrefs, TURNS, usePrefs } from './prefs';
import { WidgetInk, type Scheme, useStyles, useTheme, type Colors } from './theme';

type Page = { id: string; name: string };

/** The pages by name; tap one to show it. */
export function PageChips({ pages, index, onChange, onLongPress, style }: { pages: Page[]; index: number; onChange: (next: number) => void; onLongPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles(makeStyles);
  const { surface, look, colors } = useTheme();
  // Console draws pages as plain tabs with a line under the current one.
  const plain = look === 'faceplate';
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.chipScroll, style]} contentContainerStyle={styles.chips}>
    {pages.map((page, at) => <Pressable key={page.id} ref={(tab) => { if (tab) pageTabs.set(page.id, tab); else pageTabs.delete(page.id); }} style={[styles.chip, { borderRadius: surface.chipRadius >= 100 ? 999 : surface.chipRadius + 7 }, at === index && styles.chipOn, plain && { borderRadius: 0, backgroundColor: 'transparent', paddingHorizontal: 6, borderBottomWidth: 3, borderBottomColor: at === index ? colors.accent : 'transparent' }]} onPress={() => { if (at !== index) { haptic.select(); onChange(at); } }} onLongPress={onLongPress} accessibilityRole="tab" accessibilityLabel={`${page.name}, page ${at + 1} of ${pages.length}`} accessibilityState={{ selected: at === index }}>
      <Text style={[styles.chipText, at === index && styles.chipTextOn, plain && at === index && { color: colors.text }]} numberOfLines={1}>{page.name}</Text>
    </Pressable>)}
  </ScrollView>;
}

const STYLES = TURNS.filter((style) => style !== 'Mix');

/**
 * Turns pages with a sideways swipe, in the style chosen in settings; any other page change, like opening a
 * folder, zooms the new page in. `onUpright` also takes swipes up (1) and down (-1). Spread `handlers` on the page.
 */
export function usePageTurn({ id, index, count, onChange, onUpright, enabled = true, from = 14 }: { id?: string; index: number; count: number; onChange: (next: number) => void; onUpright?: (by: 1 | -1) => void; enabled?: boolean; from?: number }) {
  const { turn } = usePrefs();
  const style = turn === 'Mix' ? STYLES[Math.max(0, index) % STYLES.length] : turn;
  const [x] = useState(() => new Animated.Value(0));
  const [rise] = useState(() => new Animated.Value(1));
  const [enterFrom] = useState(() => new Animated.Value(0));
  const [zoomIn] = useState(() => new Animated.Value(1));
  const width = useRef(1);
  const [span, setSpan] = useState(1);
  const state = useRef({ index, count, onChange, onUpright, enabled, from, style, dealing: false });
  useEffect(() => { state.current = { ...state.current, index, count, onChange, onUpright, enabled, from, style }; });

  useEffect(() => {
    if (state.current.dealing) { state.current.dealing = false; return; }
    if (!motionOn()) return;
    zoomIn.setValue(0);
    Animated.timing(zoomIn, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [id, zoomIn]);

  // The responder is made once; it reads the current page through the ref inside touch handlers only.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    let upright = false;
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => {
        const { enabled: on, from: least, onUpright: vertical } = state.current;
        if (!on || g.numberActiveTouches > 1) return false;
        upright = !!vertical && Math.abs(g.dy) > 38 && Math.abs(g.dy) > Math.abs(g.dx) * 1.4;
        return upright || (Math.abs(g.dx) > least && Math.abs(g.dx) > Math.abs(g.dy) * 1.4);
      },
      // Pages loop: past the last comes the first again, so only a single page resists the swipe.
      onPanResponderMove: (_, g) => { if (!upright) x.setValue(state.current.count < 2 ? g.dx * 0.25 : g.dx); },
      onPanResponderRelease: (_, g) => {
        if (upright) { state.current.onUpright?.(g.dy < 0 ? 1 : -1); return; }
        const { index: at, count: pages, onChange: change } = state.current;
        const reduce = !motionOn();
        const direction = g.dx < 0 ? 1 : -1;
        const flung = Math.abs(g.dx) > width.current * 0.22 || Math.abs(g.vx) > 0.55;
        if (!flung || pages < 2 || at < 0) {
          Animated.spring(x, { toValue: 0, useNativeDriver: true, speed: 18, bounciness: 8 }).start();
          return;
        }
        const deal = () => {
          state.current.dealing = true;
          haptic.impact();
          change((at + direction + pages) % pages);
          x.setValue(0);
          enterFrom.setValue(direction * width.current);
          rise.setValue(reduce ? 1 : 0);
          Animated.spring(rise, { toValue: 1, useNativeDriver: true, speed: 16, bounciness: ['Flip', 'Cube', 'Fade'].includes(state.current.style) ? 2 : 6 }).start();
        };
        if (reduce) return deal();
        Animated.timing(x, { toValue: -direction * width.current * 1.25, duration: 170, useNativeDriver: true }).start(deal);
      },
      onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: true }).start(),
    });
  });

  const leaving = x.interpolate({ inputRange: [-span, 0, span], outputRange: [1, 0, 1], extrapolate: 'clamp' });
  const enter = (from0: number | string, to: number | string) => rise.interpolate({ inputRange: [0, 1], outputRange: [from0, to] as string[] });
  const sway = (left: string, right: string) => x.interpolate({ inputRange: [-span, 0, span], outputRange: [left, '0deg', right], extrapolate: 'clamp' });
  // Where the page is across the screen, leaving and arriving alike.
  const across = Animated.add(x, Animated.multiply(Animated.subtract(1, rise), enterFrom));
  // Each style has its own exit (driven by the drag) and entrance (driven by `rise`).
  const motion = (): object[] => {
    switch (style) {
      case 'Slide': return [{ translateX: across }];
      case 'Flip': return [{ perspective: 900 }, { translateX: Animated.multiply(x, 0.35) }, { rotateY: sway('70deg', '-70deg') }, { rotateY: enter('-80deg', '0deg') }];
      case 'Zoom': return [{ translateX: Animated.multiply(x, 0.4) }, { scale: Animated.multiply(leaving.interpolate({ inputRange: [0, 1], outputRange: [1, 1.12] }), enter(0.8, 1)) }];
      case 'Cube': return [{ perspective: 1100 }, { translateX: across }, { rotateY: across.interpolate({ inputRange: [-span, 0, span], outputRange: ['-75deg', '0deg', '75deg'], extrapolate: 'clamp' }) }];
      case 'Stack': return [{ translateX: x }, { rotate: sway('-10deg', '10deg') }, { translateY: enter(40, 0) }, { scale: enter(0.8, 1) }];
      case 'Fade': return [{ translateX: Animated.multiply(x, 0.08) }];
      case 'Drop': return [{ translateX: Animated.multiply(x, 0.5) }, { translateY: Animated.add(leaving.interpolate({ inputRange: [0, 1], outputRange: [0, span * 1.4] }), enter(-span * 1.2, 0)) }, { rotate: sway('-16deg', '16deg') }];
      default: return [{ translateX: x }, { rotate: x.interpolate({ inputRange: [-400, 0, 400], outputRange: ['-7deg', '0deg', '7deg'], extrapolate: 'clamp' }) }, { translateY: enter(24, 0) }, { scale: enter(0.93, 1) }];
    }
  };
  const goes = { Zoom: 0.2, Flip: 0.2, Fade: 0, Cube: 0.4 }[style as string], comes = { Zoom: 0.2, Flip: 0.2, Fade: 0, Stack: 0, Cube: 0.4 }[style as string];
  const opacity = Animated.multiply(zoomIn, Animated.multiply(leaving.interpolate({ inputRange: [0, 1], outputRange: [1, goes ?? 1] }), enter(comes ?? 1, 1)));
  return {
    handlers: responder.panHandlers,
    onWidth: (next: number) => { width.current = Math.max(1, next); setSpan(width.current); },
    style: { opacity, transform: [...motion(), { scale: zoomIn.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) }] as never },
  };
}

/** The deck's pages: named chips on top, the page under them. Long-press a chip for the next page-change style. */
export function DeckStack({ pages, index, onChange, onPlace, hideChips, chipInk, children }: { pages: Page[]; index: number; onChange: (next: number) => void; onPlace?: (at: { x: number; y: number }) => void; hideChips?: boolean; chipInk?: Scheme | null; children: ReactNode }) {
  const styles = useStyles(makeStyles);
  const { turn } = usePrefs();
  const page = usePageTurn({ id: pages[index]?.id, index, count: pages.length, onChange });
  const cycle = () => { haptic.select(); setPrefs({ turn: TURNS[(TURNS.indexOf(turn) + 1) % TURNS.length] }); };
  return (
    <View style={styles.wrap} onLayout={(event) => page.onWidth(event.nativeEvent.layout.width)}>
      {hideChips ? null : <WidgetInk.Provider value={chipInk ?? null}><PageChips pages={pages} index={index} onChange={onChange} onLongPress={cycle} style={styles.chipRow} /></WidgetInk.Provider>}
      <Animated.View style={[styles.body, page.style]} onLayout={(event) => onPlace?.(event.nativeEvent.layout)} {...page.handlers}>
        {children}
      </Animated.View>
    </View>
  );
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  wrap: { flex: 1 },
  chipScroll: { flexGrow: 0, flexShrink: 0 },
  chipRow: { marginBottom: 12 },
  chips: { flexDirection: 'row', gap: 8 },
  chip: { minHeight: 36, maxWidth: 180, justifyContent: 'center', paddingHorizontal: 16, backgroundColor: colors.glass },
  chipOn: { backgroundColor: colors.accent },
  chipText: { color: colors.muted, fontSize: 14, fontWeight: '600' },
  chipTextOn: { color: colors.onAccent },
  body: { flex: 1 },
});
