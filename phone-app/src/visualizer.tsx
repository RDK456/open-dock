import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useMediaState } from './connection';
import { useBands } from './audio-bands';
import { usePrefs } from './prefs';
import { useTheme } from './theme';

const VISUALIZERS = ['sphere', 'halo', 'dots', 'ribbon'];
export const isVisualizer = (face: string) => VISUALIZERS.includes(face);

const TAU = Math.PI * 2;
const f = (value: number) => value.toFixed(1);
const dot = (x: number, y: number, r: number) => `M${f(x - r)},${f(y)}a${f(r)},${f(r)} 0 1,0 ${f(2 * r)},0a${f(r)},${f(r)} 0 1,0 ${f(-2 * r)},0`;
/** `count` levels from 0 to 1, each the loudest of the bands it covers; all quiet before the first sound. */
const spread = (bands: number[], count: number) => Array.from({ length: count }, (_, i) => Math.max(0, ...bands.slice(Math.floor(i * bands.length / count), Math.max(Math.floor(i * bands.length / count) + 1, Math.floor((i + 1) * bands.length / count)))) / 100);

// Points spread evenly over a ball (a Fibonacci sphere), each listening to one band.
const BALL = Array.from({ length: 190 }, (_, i) => {
  const y = 1 - 2 * (i + 0.5) / 190, ring = Math.sqrt(1 - y * y), turn = i * 2.39996;
  return { x: Math.cos(turn) * ring, y, z: Math.sin(turn) * ring, band: i % 16 };
});

/** What the PC plays as a full-tile picture. Draws no background of its own, so the tile's shows through. */
export function Visualizer({ face, live }: { face: string; live: boolean }) {
  const { colors } = useTheme();
  const { motion } = usePrefs();
  const { artworkDataUrl } = useMediaState();
  const { bands, peaks } = useBands(live);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  // The ball keeps turning between songs, so its angle is time, not sound.
  const [angle, setAngle] = useState(0.6);
  const turning = face === 'sphere' && live && motion;
  useEffect(() => {
    if (!turning) return;
    const started = Date.now();
    const timer = setInterval(() => setAngle(0.6 + (Date.now() - started) / 2200), 66);
    return () => clearInterval(timer);
  }, [turning]);

  const short = Math.min(width, height), X = width / 2, Y = height / 2;
  const paths: { d: string; opacity: number; stroke?: number; color?: string }[] = [];
  let art = 0;
  if (short > 0 && face === 'sphere') {
    const levels = spread(bands, 16), bass = (levels[0] + levels[1] + levels[2]) / 3, near = ['', '', ''];
    const sin = Math.sin(angle), cos = Math.cos(angle);
    for (const point of BALL) {
      const r = short * 0.3 * (1 + bass * 0.2 + levels[point.band] * 0.32);
      const x = point.x * cos - point.z * sin, z = point.x * sin + point.z * cos;
      near[z < -0.33 ? 0 : z < 0.33 ? 1 : 2] += dot(X + x * r * (1 + z * 0.12), Y + point.y * r * (1 + z * 0.12), short * (0.008 + (z + 1) * 0.006));
    }
    near.forEach((d, i) => paths.push({ d, opacity: [0.28, 0.6, 1][i] }));
  } else if (short > 0 && face === 'halo') {
    art = short * 0.46;
    // Mirrored left to right, low notes at the bottom.
    const half = spread(bands, 30), inner = art / 2 + short * 0.03, reach = short / 2 - inner - 3;
    let d = '';
    for (let i = 0; i < 60; i++) {
      const turn = Math.PI + (i + 0.5) / 60 * TAU, level = half[i < 30 ? i : 59 - i], end = inner + Math.max(short * 0.012, level * reach);
      d += `M${f(X + Math.sin(turn) * inner)},${f(Y - Math.cos(turn) * inner)}L${f(X + Math.sin(turn) * end)},${f(Y - Math.cos(turn) * end)}`;
    }
    paths.push({ d, opacity: 1, stroke: Math.max(1.5, inner * TAU / 60 * 0.55) });
  } else if (short > 0 && face === 'dots') {
    const cell = Math.max(6, short / 13), columns = Math.max(1, Math.floor((width - 8) / cell)), rows = Math.max(1, Math.floor((height - 8) / cell));
    const levels = spread(bands, columns), tops = spread(peaks, columns), ox = (width - columns * cell) / 2, oy = (height - rows * cell) / 2;
    let on = '', off = '', top = '';
    for (let c = 0; c < columns; c++) for (let r = 0; r < rows; r++) {
      const mark = dot(ox + (c + 0.5) * cell, oy + (rows - r - 0.5) * cell, cell * 0.34);
      if (r < Math.round(levels[c] * rows)) on += mark; else if (tops[c] > 0.02 && r === Math.min(rows - 1, Math.round(tops[c] * rows))) top += mark; else off += mark;
    }
    paths.push({ d: off, opacity: 0.14 }, { d: on, opacity: 1 }, { d: top, opacity: 0.9, color: colors.text });
  } else if (short > 0) {
    // Two mirrored waves through the same levels, the back one taller and fainter.
    const count = Math.max(6, Math.min(20, Math.round(width / 18))), levels = spread(bands, count);
    const wave = (scale: number) => {
      const edge = (side: 1 | -1) => levels.map((level, i) => [width * (i + 0.5) / count, Y - side * Math.max(1.2, level * (height / 2 - 4) * scale * Math.sin((i + 0.5) / count * Math.PI) ** 0.5)]);
      const top = [[0, Y], ...edge(1), [width, Y]], bottom = [[0, Y], ...edge(-1), [width, Y]].reverse();
      const smooth = (points: number[][]) => points.slice(1).map(([x, y], i) => { const [px, py] = points[i], mid = (px + x) / 2; return `C${f(mid)},${f(py)} ${f(mid)},${f(y)} ${f(x)},${f(y)}`; }).join('');
      return `M0,${f(Y)}${smooth(top)}${smooth(bottom)}Z`;
    };
    paths.push({ d: wave(1), opacity: 0.35 }, { d: wave(0.6), opacity: 1 });
  }

  return <View style={styles.fill} onLayout={(event) => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })} accessible accessibilityRole="image" accessibilityLabel={live ? 'Sound from this PC, as a moving picture' : 'Connect to see what this PC plays'}>
    {short > 0 ? <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
      {paths.map(({ d, opacity, stroke, color }, i) => d ? <Path key={i} d={d} opacity={opacity} fill={stroke ? 'none' : color ?? colors.accent} stroke={stroke ? color ?? colors.accent : undefined} strokeWidth={stroke} strokeLinecap="round" /> : null)}
    </Svg> : null}
    {art && artworkDataUrl ? <Image source={{ uri: artworkDataUrl }} style={{ position: 'absolute', left: X - art / 2, top: Y - art / 2, width: art, height: art, borderRadius: art / 2 }} accessibilityIgnoresInvertColors /> : null}
    {live ? null : <Text style={[styles.note, { color: colors.muted }]}>Connect to see what this PC plays</Text>}
  </View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignSelf: 'stretch', overflow: 'hidden' },
  note: { position: 'absolute', left: 8, right: 8, bottom: 6, textAlign: 'center', fontSize: 12 },
});
