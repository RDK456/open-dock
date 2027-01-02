import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Animated, BackHandler, PanResponder, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent, type PanResponderGestureState } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, ChevronsUpDown, X } from 'lucide-react-native';
import type { DeckPage } from './connection';
import { DECK_TEMPLATES } from './deck-templates';
import { Pressable } from './motion';
import { fingerCount, readTwoFingers } from './gesture-rules';
import { haptic } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';

type Phase = 'closed' | 'moving' | 'open';
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const middle = (event: GestureResponderEvent) => {
  const [a, b] = event.nativeEvent.touches;
  return a && b ? { x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2 } : { x: 0, y: 0 };
};
const SWIPE_STEP = 34;

/** What the deck does with fingers that do not pinch: a step of a two-finger swipe, or a tap with two or three. */
export type FingerControl = { twoSwipe: boolean; swipe: (way: 'up' | 'down' | 'left' | 'right') => void; run: (gesture: 'twoTap' | 'threeTap') => unknown };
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
export function usePageOverview(enabled: boolean, fingers?: RefObject<FingerControl | null>) {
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
      // Until the two fingers show whether they pinch or swipe; `most` is how many touched at once.
      let doing: 'pinch' | 'sideways' | 'upright' | null = null, from = { x: 0, y: 0 }, startGap = 0, startedAt = 0, most = 0, steps = 0;
      const count = fingerCount();
      const mine = () => (inward ? latest.current.enabled && latest.current.phase === 'closed' : latest.current.phase === 'open');
      const release = () => {
        if (!start) return;
        start = 0;
        if (inward && doing !== 'pinch') return;
        // A flick decides on its own; otherwise past halfway wins.
        const open = speed > 1.2 ? true : speed < -1.2 ? false : value > 0.5;
        settle(open ? 1 : 0, Math.max(-6, Math.min(6, speed)));
      };
      return PanResponder.create({
        onStartShouldSetPanResponderCapture: (event) => count.start(event.nativeEvent.touches.length) && mine(),
        // The finger left over when the other lifts stays here too, where it does nothing, rather than turning the page.
        onMoveShouldSetPanResponderCapture: (event) => count.move(event.nativeEvent.touches.length) && mine(),
        onPanResponderStart: (event) => { most = Math.max(most, event.nativeEvent.touches.length); },
        onPanResponderGrant: (event) => { doing = null; from = middle(event); startGap = spread(event); startedAt = event.nativeEvent.timestamp; most = event.nativeEvent.touches.length; steps = 0; start = spread(event); value = inward ? 0 : 1; speed = 0; last = { value, at: event.nativeEvent.timestamp }; },
        onPanResponderMove: (event) => {
          if (event.nativeEvent.touches.length < 2) return;
          const now = spread(event);
          if (!start) { start = startGap = now; from = middle(event); return; }
          if (inward && doing !== 'pinch') {
            const at = middle(event), dx = at.x - from.x, dy = at.y - from.y;
            doing ??= readTwoFingers(dx, dy, now - startGap);
            const control = fingers?.current;
            if (doing !== 'pinch') {
              if (!control?.twoSwipe || most > 2) return;
              // Upright turns the volume a step at a time; sideways changes the track once.
              const step = doing === 'upright' ? Math.trunc(-dy / SWIPE_STEP) : doing === 'sideways' && Math.abs(dx) > 70 ? Math.sign(dx) : 0;
              if (doing === 'sideways' ? steps === 0 && step : step !== steps) control.swipe(doing === 'sideways' ? (step < 0 ? 'left' : 'right') : step > steps ? 'up' : 'down');
              if (step) steps = step; else if (doing === 'upright') steps = 0;
              return;
            }
          }
          if (start < 60) { start = now; return; }
          if (latest.current.phase === 'closed') setPhase('moving');
          const moved = inward ? (start - now) / (start * 0.5) : 1 - (now - start) / (start * 0.6);
          value = clamp(moved);
          progress.setValue(value);
          const at = event.nativeEvent.timestamp;
          if (at > last.at) { speed = speed * 0.4 + ((value - last.value) / (at - last.at)) * 1000 * 0.6; last = { value, at }; }
        },
        onPanResponderRelease: (event) => {
          if (inward && start && !doing && event.nativeEvent.timestamp - startedAt < 450) fingers?.current?.run(most > 2 ? 'threeTap' : 'twoTap');
          release();
        },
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
  profiles: { id: string; name: string; pages: DeckPage[] }[];
  profileId?: string;
  activeId?: string;
  onPick: (profileId: string, pageId: string) => void;
  /** The page as the deck draws it, with live widgets, scaled to fit the box. */
  renderPage: (page: DeckPage, width: number, height: number) => ReactNode;
  /** Space kept clear at the bottom, for the tab bar. */
  bottom?: number;
  /** Adds a ready-made page and resolves to an error message, if any. Missing without a PC. */
  onTemplate?: (profileId: string, template: string) => Promise<string | undefined>;
  /** Smart dock: whether it is on, and its switch. Missing without a PC. */
  smart?: { on: boolean; set: (profileId: string, on: boolean) => Promise<string | undefined> };
};

/**
 * Every page as an endless carousel of live miniatures. Left and right go through a profile's pages, up and down
 * through the profiles (through the pages too when there is only one). Tap a page to go there.
 */
export function PageOverview(props: Props) {
  return props.control.phase === 'closed' ? null : <Carousel {...props} />;
}

function Carousel({ control, profiles, profileId, activeId, onPick, renderPage, bottom = 0, onTemplate, smart }: Props) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { progress, phase } = control;
  // Looking at another profile changes nothing until a page in it is tapped.
  const [shown, setShown] = useState(() => Math.max(0, profiles.findIndex((profile) => profile.id === profileId)));
  const profile = profiles[shown] ?? profiles[0];
  const pages = profile?.pages ?? [];
  const canAdd = onTemplate && profile && pages.length < 8 ? onTemplate : undefined;
  // A full profile keeps the card for the Smart dock switch.
  const extras = !!profile && !!(canAdd || smart);
  const [lift] = useState(() => new Animated.Value(0));
  const activeIndex = Math.max(0, pages.findIndex((page) => page.id === activeId));
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);

  const wide = width > height;
  const gap = 18;
  const cardWidth = Math.round(width * (wide ? 0.55 : 0.74));
  // What is left under the header and above the page name and dots.
  const cardHeight = Math.max(160, height - insets.top - bottom - (wide ? 118 : 160));
  const step = cardWidth + gap;
  const side = (width - cardWidth) / 2;
  // The templates card sits after the last page; slots go on forever and wrap round these.
  const count = Math.max(1, pages.length + (extras ? 1 : 0));
  const itemAt = (slot: number) => ((slot % count) + count) % count;
  const [focused, setFocused] = useState(activeIndex);
  const [offset] = useState(() => new Animated.Value(-activeIndex * step));
  const current = itemAt(focused);
  const live = useRef({ step, focused, onTemplates: false, profiles: profiles.length, height: cardHeight });
  useEffect(() => { live.current = { step, focused, onTemplates: !!canAdd && current === pages.length, profiles: profiles.length, height: cardHeight }; });

  // Cards follow the finger, so the focused slot has to follow the offset.
  useEffect(() => {
    const id = offset.addListener(({ value }) => setFocused(Math.round(-value / live.current.step)));
    return () => offset.removeListener(id);
  }, [offset]);
  // Turning the phone changes the card width.
  useEffect(() => { offset.setValue(-live.current.focused * step); }, [offset, step]);

  const go = (slot: number, velocity = 0) => {
    setFocused(slot);
    Animated.spring(offset, { toValue: -slot * live.current.step, velocity, stiffness: 220, damping: 28, mass: 1, useNativeDriver: true }).start();
  };

  const turn = (by: number) => {
    const total = live.current.profiles;
    haptic.select();
    setShown((at) => (at + by + total) % total);
    setFocused(0);
    offset.setValue(0);
    // The next profile comes in from the side the finger left.
    lift.setValue(by * live.current.height * 0.5);
    Animated.spring(lift, { toValue: 0, stiffness: 220, damping: 28, mass: 1, useNativeDriver: true }).start();
  };

  // eslint-disable-next-line react-hooks/refs
  const [swipe] = useState(() => {
    let start = 0, upright = false;
    const wants = (_: GestureResponderEvent, gesture: PanResponderGestureState) => {
      const across = Math.abs(gesture.dx), down = Math.abs(gesture.dy);
      // Read here: the responder starts its distances again from zero once it takes over.
      upright = down > across;
      // The template list keeps its own up and down.
      return gesture.numberActiveTouches === 1 && Math.max(across, down) > 8 && (!live.current.onTemplates || across > down);
    };
    const travelled = (gesture: PanResponderGestureState) => (upright ? gesture.dy : gesture.dx);
    const release = (_: GestureResponderEvent, gesture: PanResponderGestureState) => {
      if (upright && live.current.profiles > 1) {
        if (Math.abs(gesture.dy) > 60 || Math.abs(gesture.vy) > 0.6) turn(gesture.dy < 0 ? 1 : -1);
        else Animated.spring(lift, { toValue: 0, useNativeDriver: true }).start();
        return;
      }
      const speed = upright ? gesture.vy : gesture.vx;
      const from = Math.round(-start / live.current.step);
      const travel = travelled(gesture) + speed * 160;
      // A short swipe moves one card; a long or fast one up to three.
      const cards = Math.abs(travel) < 50 ? 0 : Math.max(1, Math.min(3, Math.round(Math.abs(travel) / live.current.step)));
      go(from - Math.sign(travel) * cards, speed);
    };
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: wants,
      onPanResponderGrant: () => {
        offset.stopAnimation();
        start = -live.current.focused * live.current.step;
      },
      onPanResponderMove: (_, gesture) => (upright && live.current.profiles > 1 ? lift.setValue(gesture.dy) : offset.setValue(start + travelled(gesture))),
      onPanResponderRelease: release,
      onPanResponderTerminate: release,
    });
  });

  const pick = (id: string) => {
    haptic.select();
    // The new page is already under the overview as it zooms back in.
    onPick(profile.id, id);
    control.close();
  };

  return <Animated.View style={[styles.cover, { paddingTop: insets.top + 8, paddingBottom: bottom, opacity: progress.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0.75, 1] }) }]}
    pointerEvents={phase === 'open' ? 'auto' : 'none'} {...control.overviewHandlers}>
    <View style={styles.header}>
      {profiles.length > 1
        ? <Pressable style={styles.profile} onPress={() => turn(1)} accessibilityRole="button" accessibilityLabel={`Profile ${profile?.name}. Show the next profile`}>
          <Text style={styles.heading} numberOfLines={1}>{profile?.name}</Text><ChevronsUpDown size={18} color={colors.muted} />
        </Pressable>
        : <Text style={styles.heading} accessibilityRole="header">All pages</Text>}
      <Pressable style={styles.close} onPress={control.close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close page overview"><X size={18} color={colors.text} /></Pressable>
    </View>
    <Animated.View style={[styles.stage, { transform: [{ translateY: lift }] }]} {...swipe.panHandlers}>
      {[-2, -1, 0, 1, 2].map((away) => {
        const slot = focused + away;
        const index = itemAt(slot);
        const page = pages[index];
        const near = { inputRange: [-(slot + 1) * step, -slot * step, -(slot - 1) * step], extrapolate: 'clamp' as const };
        const rise = progress.interpolate({ inputRange: [0, 1], outputRange: [index === activeIndex ? 1.3 : 1.1, 1] });
        return <Animated.View key={slot} accessibilityElementsHidden={away !== 0} importantForAccessibility={away ? 'no-hide-descendants' : 'auto'}
          style={{ position: 'absolute', left: side, width: cardWidth, opacity: offset.interpolate({ ...near, outputRange: [0.6, 1, 0.6] }), transform: [{ translateX: Animated.add(offset, slot * step) }, { scale: offset.interpolate({ ...near, outputRange: [0.9, 1, 0.9] }) }, { scale: rise }] }}>
          {page ? <Pressable style={[styles.card, { height: cardHeight }, away === 0 && styles.cardActive]} onPress={() => pick(page.id)} accessibilityRole="button" accessibilityState={{ selected: page.id === activeId }} accessibilityLabel={`${page.name}${page.id === activeId ? ', current page' : ''}`}>
            {/* Only the card in front and its neighbours run live widgets. */}
            {Math.abs(away) <= 1 ? <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{renderPage(page, cardWidth - 20, cardHeight - 20)}</View> : null}
          </Pressable> : extras ? <View style={[styles.card, styles.templates, { height: cardHeight }, away === 0 && styles.cardActive]}>
            <ScrollView contentContainerStyle={styles.templateList} showsVerticalScrollIndicator={false}>
              {smart ? <Pressable style={styles.template} disabled={adding} accessibilityRole="switch" accessibilityState={{ checked: smart.on }} accessibilityLabel="Smart dock"
                onPress={() => { haptic.select(); setAdding(true); setNote(''); void smart.set(profile.id, !smart.on).then((error) => { setAdding(false); setNote(error ?? ''); }); }}>
                <Text style={styles.templateName}>{smart.on ? 'Smart dock: on' : 'Smart dock'}</Text>
                <Text style={styles.templateHint}>{smart.on ? 'Pages change by themselves. Tap to turn off.' : 'Shows game stats, the player or your pet by itself'}</Text>
              </Pressable> : null}
              {canAdd ? <Text style={styles.templateHeading} accessibilityRole="header">Add a template</Text> : null}
              {!canAdd ? null : DECK_TEMPLATES.map(([id, name, hint]) => <Pressable key={id} style={styles.template} disabled={adding} accessibilityRole="button" accessibilityLabel={`Add ${name} page`} accessibilityHint={hint}
                onPress={() => { haptic.select(); setAdding(true); setNote('Adding…'); void canAdd(profile.id, id).then((error) => { setAdding(false); setNote(error ?? ''); if (!error) control.close(); }); }}>
                <Text style={styles.templateName}>{name}</Text>
                <Text style={styles.templateHint}>{hint}</Text>
              </Pressable>)}
              {note ? <Text style={styles.templateHint} accessibilityLiveRegion="polite">{note}</Text> : null}
            </ScrollView>
          </View> : null}
        </Animated.View>;
      })}
    </Animated.View>
    <View style={styles.footer}>
      <Text style={styles.name} numberOfLines={1}>{pages[current]?.name ?? 'Templates'}</Text>
      <View style={styles.dotRow}>
        <Pressable onPress={() => go(focused - 1)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Previous page"><ChevronLeft size={18} color={colors.muted} /></Pressable>
        <View style={styles.dots}>{Array.from({ length: count }, (_, index) => <View key={index} style={[styles.dot, index === current && styles.dotOn]} />)}</View>
        <Pressable onPress={() => go(focused + 1)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Next page"><ChevronRight size={18} color={colors.muted} /></Pressable>
      </View>
    </View>
  </Animated.View>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, zIndex: 20, elevation: 20, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  profile: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40 },
  heading: { flexShrink: 1, color: colors.text, fontSize: 20, fontWeight: '700' },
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
  stage: { flex: 1, justifyContent: 'center' },
  dotRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.border },
  dotOn: { width: 18, backgroundColor: colors.accent },
});
