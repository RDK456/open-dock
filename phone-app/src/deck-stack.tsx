import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Storage from 'expo-sqlite/kv-store';
import { haptic, motionOn } from './prefs';
import { WidgetInk, type Scheme, useStyles, useTheme, type Colors } from './theme';

type Page = { id: string; name: string };

/** The pages by name; tap one to show it. */
export function PageChips({ pages, index, onChange, onLongPress, style }: { pages: Page[]; index: number; onChange: (next: number) => void; onLongPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles(makeStyles);
  const { surface, look, colors } = useTheme();
  // Console draws pages as plain tabs with a line under the current one.
  const plain = look === 'faceplate';
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.chipScroll, style]} contentContainerStyle={styles.chips}>
    {pages.map((page, at) => <Pressable key={page.id} style={[styles.chip, { borderRadius: surface.chipRadius >= 100 ? 999 : surface.chipRadius + 7 }, at === index && styles.chipOn, plain && { borderRadius: 0, backgroundColor: 'transparent', paddingHorizontal: 6, borderBottomWidth: 3, borderBottomColor: at === index ? colors.accent : 'transparent' }]} onPress={() => { if (at !== index) { haptic.select(); onChange(at); } }} onLongPress={onLongPress} accessibilityRole="tab" accessibilityLabel={`${page.name}, page ${at + 1} of ${pages.length}`} accessibilityState={{ selected: at === index }}>
      <Text style={[styles.chipText, at === index && styles.chipTextOn, plain && at === index && { color: colors.text }]} numberOfLines={1}>{page.name}</Text>
    </Pressable>)}
  </ScrollView>;
}

const STYLES = ['Fling', 'Slide', 'Flip', 'Zoom'] as const;
type SwipeStyle = (typeof STYLES)[number];

/**
 * The deck's pages: named chips on top, the page under them. Swipe sideways to deal the next page, in one of four
 * styles (long-press a chip to change it). Any other page change, like opening a folder, zooms the new page in.
 */
export function DeckStack({ pages, index, onChange, hideChips, chipInk, children }: { pages: Page[]; index: number; onChange: (next: number) => void; hideChips?: boolean; chipInk?: Scheme | null; children: ReactNode }) {
  const styles = useStyles(makeStyles);
  const [x] = useState(() => new Animated.Value(0));
  const [rise] = useState(() => new Animated.Value(1));
  const [enterFrom] = useState(() => new Animated.Value(0));
  const [zoomIn] = useState(() => new Animated.Value(1));
  const [swipe, setSwipe] = useState<SwipeStyle>('Fling');
  const width = useRef(1);
  const [cardWidth, setCardWidth] = useState(1);
  const state = useRef({ index, count: pages.length, onChange, swipe, dealing: false });
  useEffect(() => { state.current = { ...state.current, index, count: pages.length, onChange, swipe }; });

  useEffect(() => {
    void Storage.getItem('opendock.swipe').then((saved) => { if (STYLES.includes(saved as SwipeStyle)) setSwipe(saved as SwipeStyle); });
  }, []);

  const cycle = () => {
    const next = STYLES[(STYLES.indexOf(swipe) + 1) % STYLES.length];
    setSwipe(next);
    haptic.select();
    void Storage.setItem('opendock.swipe', next);
  };

  // A page change that didn't come from a swipe (a folder, a pip, the PC) zooms the card in.
  const currentId = pages[index]?.id;
  useEffect(() => {
    if (state.current.dealing) { state.current.dealing = false; return; }
    if (!motionOn()) return;
    zoomIn.setValue(0);
    Animated.timing(zoomIn, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [currentId, zoomIn]);

  // The responder is made once; it reads the current page through the ref inside touch handlers only.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.numberActiveTouches < 2 && Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4,
    onPanResponderMove: (_, g) => {
      const { count } = state.current;
      // Pages loop: past the last comes the first again, so only a single page resists the swipe.
      x.setValue(count < 2 ? g.dx * 0.25 : g.dx);
    },
    onPanResponderRelease: (_, g) => {
      const { index: at, count, onChange: change } = state.current;
      const reduce = !motionOn();
      const direction = g.dx < 0 ? 1 : -1;
      const next = (at + direction + count) % count;
      const flung = Math.abs(g.dx) > width.current * 0.22 || Math.abs(g.vx) > 0.55;
      if (!flung || count < 2) {
        Animated.spring(x, { toValue: 0, useNativeDriver: true, speed: 18, bounciness: 8 }).start();
        return;
      }
      const deal = () => {
        state.current.dealing = true;
        haptic.impact();
        change(next);
        x.setValue(0);
        enterFrom.setValue(direction * width.current);
        rise.setValue(reduce ? 1 : 0);
        Animated.spring(rise, { toValue: 1, useNativeDriver: true, speed: 16, bounciness: state.current.swipe === 'Flip' ? 2 : 6 }).start();
      };
      if (reduce) return deal();
      Animated.timing(x, { toValue: -direction * width.current * 1.25, duration: 170, useNativeDriver: true }).start(deal);
    },
    onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: true }).start(),
  }));

  const span = Math.max(1, cardWidth);
  const leaving = x.interpolate({ inputRange: [-span, 0, span], outputRange: [1, 0, 1], extrapolate: 'clamp' });
  const zoomScale = zoomIn.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] });
  // Each style has its own exit (driven by the drag) and entrance (driven by `rise`).
  const motion: Record<SwipeStyle, object[]> = {
    Fling: [
      { translateX: x },
      { rotate: x.interpolate({ inputRange: [-400, 0, 400], outputRange: ['-7deg', '0deg', '7deg'], extrapolate: 'clamp' }) },
      { translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) },
      { scale: rise.interpolate({ inputRange: [0, 1], outputRange: [0.93, 1] }) },
    ],
    Slide: [{ translateX: Animated.add(x, Animated.multiply(Animated.subtract(1, rise), enterFrom)) }],
    Flip: [
      { perspective: 900 },
      { translateX: Animated.multiply(x, 0.35) },
      { rotateY: x.interpolate({ inputRange: [-span, 0, span], outputRange: ['70deg', '0deg', '-70deg'], extrapolate: 'clamp' }) },
      { rotateY: rise.interpolate({ inputRange: [0, 1], outputRange: ['-80deg', '0deg'] }) },
    ],
    Zoom: [
      { translateX: Animated.multiply(x, 0.4) },
      { scale: Animated.multiply(leaving.interpolate({ inputRange: [0, 1], outputRange: [1, 1.12] }), rise.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] })) },
    ],
  };
  const fade = swipe === 'Zoom' || swipe === 'Flip' ? Animated.multiply(leaving.interpolate({ inputRange: [0, 1], outputRange: [1, 0.2] }), rise.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1] })) : 1;

  return (
    <View style={styles.wrap} onLayout={(event) => { width.current = event.nativeEvent.layout.width; setCardWidth(width.current); }}>
      {hideChips ? null : <WidgetInk.Provider value={chipInk ?? null}><PageChips pages={pages} index={index} onChange={onChange} onLongPress={cycle} style={styles.chipRow} /></WidgetInk.Provider>}
      <Animated.View style={[styles.body, { opacity: Animated.multiply(fade, zoomIn), transform: [...motion[swipe], { scale: zoomScale }] as never }]} {...responder.panHandlers}>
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
