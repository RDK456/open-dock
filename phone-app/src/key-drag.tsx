import { useEffect, useRef, useState } from 'react';
import { Animated, PanResponder, StyleSheet, Text, View } from 'react-native';
import type { DeckButton } from './connection';
import { haptic } from './prefs';
import { useStyles, type Colors } from './theme';

type Rect = { x: number; y: number; width: number; height: number };
const inside = (rect: Rect, x: number, y: number) => x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height;

/** The page tabs on screen, so a dragged key can be dropped on one. */
export const pageTabs = new Map<string, View>();

type Options = {
  enabled: boolean;
  /** Where the grid starts on screen, and a call to look again. */
  at: { x: number; y: number };
  place: () => void;
  grid: { rows: number; columns: number; cellWidth: number; cellHeight: number; gap: number };
  buttonAt: (row: number, column: number) => DeckButton | null;
  pageId?: string;
  pageName: (id: string) => string;
  onDrop: (button: DeckButton, to: { page: string } | { cell: [number, number] }) => void;
};

/** While editing: drag a key to another cell, or onto a page's tab. Spread `handlers` around the grid and draw `ghost` over the screen. */
export function useKeyDrag(options: Options) {
  const styles = useStyles(makeStyles);
  const [held, setHeld] = useState<{ button: DeckButton; over: string } | null>(null);
  const [at] = useState(() => new Animated.ValueXY());
  const latest = useRef(options);
  // The label is drawn in the deck's own area, which starts beside the rail in landscape.
  const sheet = useRef<View>(null);
  // eslint-disable-next-line react-hooks/refs
  latest.current = options;
  // PanResponder calls these after render, when the refs hold the live props.
  // eslint-disable-next-line react-hooks/refs
  const [{ responder, measure }] = useState(() => {
    let sheetAt = { x: 0, y: 0 }, tabs: [string, Rect][] = [], button: DeckButton | null = null, over = '';
    const cell = (x: number, y: number): [number, number] | null => {
      const { grid, at: origin } = latest.current;
      const column = Math.floor((x - origin.x) / (grid.cellWidth + grid.gap)), row = Math.floor((y - origin.y) / (grid.cellHeight + grid.gap));
      return row >= 0 && column >= 0 && row < grid.rows && column < grid.columns ? [row, column] : null;
    };
    const measure = () => {
      latest.current.place();
      sheet.current?.measureInWindow((x, y) => { sheetAt = { x, y }; });
      const found: typeof tabs = [];
      pageTabs.forEach((tab, id) => tab.measureInWindow((x, y, width, height) => { found.push([id, { x, y, width, height }]); tabs = found; }));
    };
    const end = () => { button = null; over = ''; setHeld(null); };
    const responder = PanResponder.create({
      onStartShouldSetPanResponderCapture: () => {
        if (latest.current.enabled) measure();
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_, g) => {
        if (!latest.current.enabled || g.numberActiveTouches !== 1 || Math.hypot(g.dx, g.dy) < 10) return false;
        // x0 and y0 are only set once the drag is granted.
        const from = cell(g.moveX - g.dx, g.moveY - g.dy);
        button = from && latest.current.buttonAt(...from);
        return !!button;
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (_, g) => { haptic.select(); at.setValue({ x: g.moveX - sheetAt.x, y: g.moveY - sheetAt.y }); if (button) setHeld({ button, over: '' }); },
      onPanResponderMove: (_, g) => {
        at.setValue({ x: g.moveX - sheetAt.x, y: g.moveY - sheetAt.y });
        const tab = tabs.find(([id, rect]) => id !== latest.current.pageId && inside(rect, g.moveX, g.moveY))?.[0] ?? '';
        if (button && tab !== over) { over = tab; if (tab) haptic.select(); setHeld({ button, over }); }
      },
      onPanResponderRelease: (_, g) => {
        const moved = button, page = over, spot = cell(g.moveX, g.moveY);
        end();
        if (moved && page) latest.current.onDrop(moved, { page });
        else if (moved && spot && latest.current.buttonAt(...spot)?.id !== moved.id) latest.current.onDrop(moved, { cell: spot });
      },
      onPanResponderTerminate: end,
    });
    return { responder, measure };
  });
  // Measuring answers a moment later; a quick drag must not find nothing and turn the page instead.
  const { enabled, pageId, grid: { cellWidth, cellHeight } } = options;
  useEffect(() => {
    if (!enabled) return;
    const settled = setTimeout(measure, 50);
    return () => clearTimeout(settled);
  }, [enabled, pageId, cellWidth, cellHeight, measure]);
  return {
    handlers: responder.panHandlers,
    ghost: enabled ? <View ref={sheet} collapsable={false} pointerEvents="none" style={StyleSheet.absoluteFill}>{held ? <Animated.View style={[styles.ghost, held.over !== '' && styles.ghostOver, { transform: at.getTranslateTransform() }]}>
      <Text style={styles.name} numberOfLines={1}>{held.over ? `Move to ${options.pageName(held.over)}` : held.button.label}</Text>
    </Animated.View> : null}</View> : null,
  };
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  ghost: { position: 'absolute', left: -70, top: -58, width: 140, minHeight: 44, paddingHorizontal: 10, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panelRaised, borderWidth: 1.5, borderColor: colors.accent, zIndex: 50 },
  ghostOver: { backgroundColor: colors.accent },
  name: { color: colors.text, fontSize: 14, fontWeight: '600' },
});
