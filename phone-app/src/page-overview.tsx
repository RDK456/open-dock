import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Modal, PanResponder, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from 'react-native';
import { LayoutGrid, X } from 'lucide-react-native';
import type { DeckButton, DeckPage } from './connection';
import { buttonPlacement } from './deck-layout';
import { Pressable } from './motion';
import { haptic } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';

/**
 * Two fingers pinched together on the deck. Only a clear pinch counts (two fingers, at least 60 px apart, closing
 * by more than a third), so a key pressed with one finger, a swipe or a palm brushing the screen never opens it.
 * Once two fingers are down the keys under them let go, so the pinch can't press anything either.
 */
export function usePinchIn(enabled: boolean, onPinch: () => void) {
  // 0 at rest, 1 when the pinch counts: the deck shrinks with the fingers, so the overview grows out of it.
  const [progress] = useState(() => new Animated.Value(0));
  const latest = useRef({ enabled, onPinch });
  useEffect(() => { latest.current = { enabled, onPinch }; });
  // PanResponder calls these after render, when the ref holds the live props.
  // eslint-disable-next-line react-hooks/refs
  const [responder] = useState(() => {
    let start = 0;
    let fired = false;
    const spread = (event: GestureResponderEvent) => {
      const [a, b] = event.nativeEvent.touches;
      return a && b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
    };
    const twoFingers = (event: GestureResponderEvent) => latest.current.enabled && event.nativeEvent.touches.length === 2;
    const settle = () => Animated.spring(progress, { toValue: 0, useNativeDriver: true, speed: 18, bounciness: 4 }).start();
    const reset = () => { start = 0; fired = false; settle(); };
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: twoFingers,
      onMoveShouldSetPanResponderCapture: twoFingers,
      onPanResponderGrant: (event) => { start = spread(event); fired = false; },
      onPanResponderMove: (event) => {
        if (fired || event.nativeEvent.touches.length < 2) return;
        const now = spread(event);
        if (start < 60) { start = now; return; }
        const closed = (start - now) / (start * 0.38);
        progress.setValue(Math.max(0, Math.min(1, closed)));
        if (closed >= 1) {
          fired = true;
          haptic.select();
          latest.current.onPinch();
        }
      },
      onPanResponderRelease: reset,
      onPanResponderTerminate: reset,
      onPanResponderTerminationRequest: () => false,
    });
  });
  // The deck's own look while pinching: a little smaller and dimmer as the fingers close.
  const style = { opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.55] }), transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.86] }) }] };
  return { handlers: responder.panHandlers, style };
}

type Props = {
  visible: boolean;
  pages: DeckPage[];
  activeId?: string;
  onPick: (pageId: string) => void;
  onClose: () => void;
  renderIcon: (button: DeckButton, size: number) => ReactNode;
};

/** Every page of the profile at once, each drawn small but laid out like the real page; tap one to go there. */
export function PageOverview({ visible, pages, activeId, onPick, onClose, renderIcon }: Props) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const [appear] = useState(() => new Animated.Value(0));
  // Fingers still on the glass from the pinch must not choose a page as they lift.
  const ready = useRef(false);
  // Stays mounted after `visible` turns off, until the closing animation ends.
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);
  useEffect(() => {
    if (visible) {
      ready.current = false;
      const timer = setTimeout(() => { ready.current = true; }, 350);
      appear.setValue(0);
      Animated.spring(appear, { toValue: 1, useNativeDriver: true, speed: 16, bounciness: 3 }).start();
      return () => clearTimeout(timer);
    }
    Animated.timing(appear, { toValue: 0, duration: 180, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(({ finished }) => { if (finished) setShown(false); });
  }, [visible, appear]);
  const wide = width > height;
  const perRow = wide ? Math.min(4, Math.max(2, pages.length)) : pages.length > 4 ? 3 : 2;
  const gap = 14;
  const cardWidth = (Math.min(width, 1100) - 32 - gap * (perRow - 1)) / perRow;
  const pick = (id: string) => {
    if (!ready.current) return;
    haptic.select();
    onPick(id);
  };

  return <Modal visible={shown} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
    <Animated.View style={[styles.cover, { opacity: appear, transform: [{ scale: appear.interpolate({ inputRange: [0, 1], outputRange: [1.06, 1] }) }] }]}>
      <View style={styles.header}>
        <Text style={styles.heading} accessibilityRole="header">All pages</Text>
        <Pressable style={styles.close} onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close page overview"><X size={18} color={colors.text} /></Pressable>
      </View>
      <ScrollView contentContainerStyle={[styles.grid, { gap }]} showsVerticalScrollIndicator={false}>
        {pages.map((page, index) => {
          const active = page.id === activeId;
          const columns = Math.max(1, page.columns), rows = Math.max(1, page.rows);
          const inner = cardWidth - 16;
          // Square cells, capped so a tall page doesn't push the rest off screen.
          const cell = Math.min(inner / columns, (inner * 0.9) / rows);
          // Cards settle in one after another, a few pixels apart.
          const lift = appear.interpolate({ inputRange: [0, 1], outputRange: [10 + Math.min(index, 8) * 4, 0] });
          return <Animated.View key={page.id} style={{ width: cardWidth, transform: [{ translateY: lift }] }}>
            <Pressable style={[styles.card, active && styles.cardActive]} onPress={() => pick(page.id)} accessibilityRole="button" accessibilityState={{ selected: active }} accessibilityLabel={`${page.name}${active ? ', current page' : ''}`}>
              <View style={[styles.mini, { width: cell * columns, height: cell * rows }]}>
                {page.widgets.map((widget) => <View key={widget.id} style={[styles.tile, styles.widgetTile, frame(widget.placement, cell)]}>
                  <LayoutGrid size={Math.max(8, cell * 0.32)} color={colors.muted} strokeWidth={1.8} />
                </View>)}
                {page.buttons.map((button, at) => <View key={button.id} style={[styles.tile, frame(buttonPlacement(columns, button, at), cell)]}>
                  {renderIcon(button, Math.max(8, cell * 0.38))}
                </View>)}
              </View>
              <Text style={[styles.name, active && styles.nameActive]} numberOfLines={1}>{page.name}</Text>
            </Pressable>
          </Animated.View>;
        })}
      </ScrollView>
      <Text style={styles.hint}>Tap a page to open it</Text>
    </Animated.View>
  </Modal>;
}

function frame(placement: { row: number; column: number; rowSpan: number; columnSpan: number }, cell: number) {
  const inset = Math.max(1, cell * 0.06);
  return { left: placement.column * cell + inset, top: placement.row * cell + inset, width: placement.columnSpan * cell - inset * 2, height: placement.rowSpan * cell - inset * 2 };
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  cover: { flex: 1, backgroundColor: colors.bg, paddingTop: 44, paddingHorizontal: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  heading: { color: colors.text, fontSize: 20, fontWeight: '700' },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingBottom: 24, alignSelf: 'center', maxWidth: 1100 },
  card: { borderRadius: 16, padding: 8, gap: 8, alignItems: 'center', backgroundColor: colors.panel, borderWidth: 2, borderColor: 'transparent' },
  cardActive: { borderColor: colors.accent },
  mini: { position: 'relative' },
  tile: { position: 'absolute', borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  widgetTile: { backgroundColor: colors.border },
  name: { color: colors.muted, fontSize: 13, fontWeight: '600', maxWidth: '100%' },
  nameActive: { color: colors.text },
  hint: { color: colors.faint, fontSize: 12, textAlign: 'center', paddingVertical: 12 },
});
