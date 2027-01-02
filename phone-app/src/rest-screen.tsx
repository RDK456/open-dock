import { useEffect, useRef, useState } from 'react';
import { Animated, Image, PanResponder, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { AmbientView } from './ambient';
import { useMediaState } from './connection';
import { burnInShift, REST_STYLES, type RestStyle } from './gesture-rules';
import { useIdlePhotos } from './idle-photos';
import { haptic, motionOn } from './prefs';
import { useStyles, useTheme, type Colors } from './theme';
import { WebWidgetLayer } from './web-widgets';
import { own } from './translate';

/** The time, renewed on the minute, so nothing wakes every second. */
function useMinute(on = true) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    let timer = setTimeout(function tick() { setNow(new Date()); timer = setTimeout(tick, 60_000 - (Date.now() % 60_000)); }, 60_000 - (Date.now() % 60_000));
    return () => clearTimeout(timer);
  }, [on]);
  return now;
}

/** Burn-in protection: a style that moves what it is put on a few pixels every minute. */
export function useBurnInShift(on: boolean) {
  const now = useMinute(on);
  const [x, y] = burnInShift(on ? Math.floor(now.getTime() / 60_000) : 0);
  return { transform: [{ translateX: x }, { translateY: y }] };
}

const PHOTO_MS = 20_000;
const EDGE = 4;

/**
 * What the deck turns into when nobody touches it: the clock with what is playing, your photos, or a clock face
 * filling the screen. A tap goes back to the deck, a sideways swipe shows the next one.
 */
export function RestScreen({ rest, onRest, onWake }: { rest: RestStyle; onRest: (next: RestStyle) => void; onWake: () => void }) {
  const styles = useStyles(makeStyles);
  const shift = useBurnInShift(true);
  const live = useRef({ rest, onRest, onWake });
  useEffect(() => { live.current = { rest, onRest, onWake }; });
  // eslint-disable-next-line react-hooks/refs
  const [touch] = useState(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 24 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) < 40) { if (Math.abs(g.dx) + Math.abs(g.dy) < 12) live.current.onWake(); return; }
      const at = REST_STYLES.findIndex(([id]) => id === live.current.rest);
      haptic.select();
      live.current.onRest(REST_STYLES[(at + (g.dx < 0 ? 1 : -1) + REST_STYLES.length) % REST_STYLES.length][0]);
    },
  }));
  return <View style={[StyleSheet.absoluteFill, styles.root]} {...touch.panHandlers} accessible={rest !== 'auto'} accessibilityRole="button" accessibilityLabel="Resting screen. Tap to go back to the deck" onAccessibilityTap={onWake}>
    <Animated.View style={[styles.stage, shift]}>
      {rest === 'auto' ? <AmbientView onWake={onWake} /> : rest === 'photos' ? <Photos /> : <Face face={rest} />}
    </Animated.View>
  </View>;
}

function Face({ face }: { face: string }) {
  const styles = useStyles(makeStyles);
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const media = useMediaState();
  const w = width + 2 * EDGE, h = height + 2 * EDGE;
  const inset = Math.round(Math.min(w, h) * 0.08);
  return <>
    <WebWidgetLayer widgets={[{ id: `rest-${face}`, kind: 'clock', face, panel: colors.bg, x: inset, y: inset, width: w - 2 * inset, height: h - 2 * inset, full: { x: 0, y: 0, width: w, height: h, radius: 0 } }]} />
    {media.playbackState === 'playing' && media.title ? <Text numberOfLines={1} style={styles.playing}>{own(media.title + (media.artist ? ` · ${media.artist}` : ''))}</Text> : null}
  </>;
}

/** One picture at a time, each fading into the next, with the time in a corner that changes with every picture. */
function Photos() {
  const styles = useStyles(makeStyles);
  const photos = useIdlePhotos();
  const now = useMinute();
  const [at, setAt] = useState(0);
  const [fade] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (photos.length < 2) return;
    const timer = setInterval(() => {
      setAt((was) => was + 1);
      if (!motionOn()) return;
      fade.setValue(0);
      Animated.timing(fade, { toValue: 1, duration: 1400, useNativeDriver: true }).start();
    }, PHOTO_MS);
    return () => clearInterval(timer);
  }, [photos.length, fade]);
  if (!photos.length) return <View style={styles.none}><Text style={styles.noneText}>Pick photos in Settings › This phone › Screen.</Text></View>;
  const corner = [{ left: 28, bottom: 32 }, { right: 28, bottom: 32 }, { right: 28, top: 36 }, { left: 28, top: 36 }][at % 4];
  return <>
    {at > 0 ? <Image source={{ uri: photos[(at - 1) % photos.length] }} style={styles.photo} resizeMode="cover" /> : null}
    <Animated.Image source={{ uri: photos[at % photos.length] }} style={[styles.photo, { opacity: fade }]} resizeMode="cover" />
    <Text allowFontScaling={false} style={[styles.corner, corner]}>{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>
  </>;
}

const makeStyles = (colors: Colors) => StyleSheet.create({
  root: { backgroundColor: colors.bg, overflow: 'hidden', zIndex: 30, elevation: 30 },
  // A little larger than the screen, so moving it never shows an edge.
  stage: { position: 'absolute', top: -EDGE, left: -EDGE, right: -EDGE, bottom: -EDGE },
  playing: { position: 'absolute', alignSelf: 'center', top: 24, maxWidth: '80%', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16, overflow: 'hidden', backgroundColor: 'rgba(0,0,0,0.6)', color: '#f4f4f5', fontSize: 14 },
  photo: { ...StyleSheet.absoluteFill },
  corner: { position: 'absolute', color: '#ffffff', fontSize: 34, fontWeight: '300', fontVariant: ['tabular-nums'], textShadowColor: 'rgba(0,0,0,0.7)', textShadowRadius: 10 },
  none: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  noneText: { color: colors.muted, fontSize: 15, textAlign: 'center' },
});
