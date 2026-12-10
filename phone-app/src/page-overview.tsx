import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, BackHandler, PanResponder, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import type { DeckPage } from './connection';
import { DECK_TEMPLATES } from './deck-templates';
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
  /** The page as the deck draws it, with live widgets, scaled to fit the box. */
  renderPage: (page: DeckPage, width: number, height: number) => ReactNode;
  /** Space kept clear at the bottom, for the tab bar. */
  bottom?: number;
  /** Adds a ready-made page and resolves to an error message, if any. Missing when no page can be added. */
  onTemplate?: (template: string) => Promise<string | undefined>;
};

/** Every page of the profile as a carousel of live miniatures; swipe between them and tap one to go there. */
export function PageOverview(props: Props) {
  return props.control.phase === 'closed' ? null : <Carousel {...props} />;
}

function Carousel({ control, pages, activeId, onPick, renderPage, bottom = 0, onTemplate }: Props) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { progress, phase } = control;
  const activeIndex = Math.max(0, pages.findIndex((page) => page.id === activeId));
  const [focused, setFocused] = useState(activeIndex);
  const [scrollX] = useState(() => new Animated.Value(0));
  const scroller = useRef<ScrollView>(null);
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);

  const wide = width > height;
  const gap = 18;
  const cardWidth = Math.round(width * (wide ? 0.55 : 0.74));
  // What is left under the header and above the page name and dots.
  const cardHeight = Math.max(160, height - insets.top - bottom - (wide ? 118 : 160));
  const step = cardWidth + gap;
  const side = (width - cardWidth) / 2;
  // The templates card sits after the last page.
  const current = Math.max(0, Math.min(pages.length - (onTemplate ? 0 : 1), focused));
  const pick = (id: string) => {
    haptic.select();
    // The new page is already under the overview as it zooms back in.
    onPick(id);
    control.close();
  };

  return <Animated.View style={[styles.cover, { paddingTop: insets.top + 8, paddingBottom: bottom, opacity: progress.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0.75, 1] }) }]}
    pointerEvents={phase === 'open' ? 'auto' : 'none'} {...control.overviewHandlers}>
    <View style={styles.header}>
      <Text style={styles.heading} accessibilityRole="header">All pages</Text>
      <Pressable style={styles.close} onPress={control.close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close page overview"><X size={18} color={colors.text} /></Pressable>
    </View>
    <Animated.ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} snapToInterval={step} decelerationRate="fast"
      contentContainerStyle={{ paddingHorizontal: side, gap, alignItems: 'center' }} scrollEventThrottle={16}
      onLayout={() => scroller.current?.scrollTo({ x: current * step, animated: false })}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], { useNativeDriver: true, listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => setFocused(Math.round(event.nativeEvent.contentOffset.x / step)) })}>
      {pages.map((page, index) => {
        const near = { inputRange: [(index - 1) * step, index * step, (index + 1) * step], extrapolate: 'clamp' as const };
        const rise = progress.interpolate({ inputRange: [0, 1], outputRange: [index === activeIndex ? 1.3 : 1.1, 1] });
        return <Animated.View key={page.id} style={{ width: cardWidth, opacity: scrollX.interpolate({ ...near, outputRange: [0.6, 1, 0.6] }), transform: [{ scale: scrollX.interpolate({ ...near, outputRange: [0.9, 1, 0.9] }) }, { scale: rise }] }}>
          <Pressable style={[styles.card, { height: cardHeight }, index === current && styles.cardActive]} onPress={() => pick(page.id)} accessibilityRole="button" accessibilityState={{ selected: page.id === activeId }} accessibilityLabel={`${page.name}${page.id === activeId ? ', current page' : ''}`}>
            {/* Only the card in front and its neighbours run live widgets. */}
            {Math.abs(index - current) <= 1 ? <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{renderPage(page, cardWidth - 20, cardHeight - 20)}</View> : null}
          </Pressable>
        </Animated.View>;
      })}
      {onTemplate ? <View style={[styles.card, styles.templates, { width: cardWidth, height: cardHeight }, current === pages.length && styles.cardActive]}>
        <ScrollView contentContainerStyle={styles.templateList} showsVerticalScrollIndicator={false}>
          <Text style={styles.templateHeading} accessibilityRole="header">Add a template</Text>
          {DECK_TEMPLATES.map(([id, name, hint]) => <Pressable key={id} style={styles.template} disabled={adding} accessibilityRole="button" accessibilityLabel={`Add ${name} page`} accessibilityHint={hint}
            onPress={() => { haptic.select(); setAdding(true); setNote('Adding…'); void onTemplate(id).then((error) => { setAdding(false); setNote(error ?? ''); if (!error) control.close(); }); }}>
            <Text style={styles.templateName}>{name}</Text>
            <Text style={styles.templateHint}>{hint}</Text>
          </Pressable>)}
          {note ? <Text style={styles.templateHint} accessibilityLiveRegion="polite">{note}</Text> : null}
        </ScrollView>
      </View> : null}
    </Animated.ScrollView>
    <View style={styles.footer}>
      <Text style={styles.name} numberOfLines={1}>{pages[current]?.name ?? 'Templates'}</Text>
      <View style={styles.dots}>{[...pages.map((page) => page.id), ...(onTemplate ? ['templates'] : [])].map((id, index) => <View key={id} style={[styles.dot, index === current && styles.dotOn]} />)}</View>
    </View>
  </Animated.View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, zIndex: 20, elevation: 20, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  heading: { color: colors.text, fontSize: 20, fontWeight: '700' },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel },
  card: { borderRadius: 28, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: colors.panelRaised, borderWidth: 2, borderColor: colors.border },
  cardActive: { borderColor: colors.accent },
  templates: { alignItems: 'stretch' },
  templateList: { flexGrow: 1, justifyContent: 'center', gap: 8, padding: 14 },
  templateHeading: { color: colors.text, fontSize: 16, fontWeight: '700' },
  template: { minHeight: 56, justifyContent: 'center', gap: 2, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.panel },
  templateName: { color: colors.text, fontSize: 15, fontWeight: '600' },
  templateHint: { color: colors.muted, fontSize: 12 },
  footer: { alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16 },
  name: { color: colors.text, fontSize: 15, fontWeight: '600' },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.border },
  dotOn: { width: 18, backgroundColor: colors.accent },
});
