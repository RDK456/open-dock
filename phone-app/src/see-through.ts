// How widgets look when their tile is partly or fully see-through. Plain functions, so scripts/check-see-through.ts can run them.
import type { Colors, Scheme } from './theme-colors';

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const isHex6 = (value: string) => /^#[0-9a-f]{6}$/i.test(value);
const blend = (a: string, b: string, amount: number) => (isHex6(a) && isHex6(b) ? `#${channels(a).map((v, i) => Math.round(v + (channels(b)[i] - v) * amount).toString(16).padStart(2, '0')).join('')}` : a);
const alpha = (hex: string, share: number) => (isHex6(hex) ? `${hex}${Math.round(Math.max(0, Math.min(1, share)) * 255).toString(16).padStart(2, '0')}` : hex);

/** How solid a colour is, 0 to 1: #rrggbb, #rrggbbaa, rgb(), rgba() or 'transparent'. */
export function solidity(color: string): number {
  if (color === 'transparent') return 0;
  const long = /^#[0-9a-f]{6}([0-9a-f]{2})$/i.exec(color);
  if (long) return parseInt(long[1], 16) / 255;
  const parts = /^rgba\((.+)\)$/.exec(color)?.[1].split(',');
  return parts ? Number(parts[3]) : 1;
}

/** How bright a #rrggbb colour looks as a grey, 0 to 1. */
export const greyOf = (hex: string) => (isHex6(hex) ? channels(hex).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0) / 255 : 0);
const luminance = (grey: number) => (grey <= 0.03928 ? grey / 12.92 : ((grey + 0.055) / 1.055) ** 2.4);
const contrast = (a: number, b: number) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

/** Text in each scheme, for anything drawn straight on the backdrop. */
export const INK = { dark: '#fafafa', light: '#18181b' } as const;

/**
 * The scheme to draw a widget in when its own text would not read over what shows through the tile, else null.
 * `behind` is how bright that is (0 to 1); the tile covers `share` of it with `panel`.
 */
export function inkOver(behind: number, share: number, panel: string, text: string): Scheme | null {
  if (share >= 1) return null;
  const seen = behind * (1 - share) + greyOf(panel) * share;
  if (contrast(greyOf(text), seen) >= 4.5) return null;
  return contrast(greyOf(INK.dark), seen) >= contrast(greyOf(INK.light), seen) ? 'dark' : 'light';
}

/** The palette inside a tile that is only `share` solid: surfaces fade with it, and lines, tracks and quiet text come from the text colour. */
export function seeThrough(colors: Colors, share: number): Colors {
  if (share >= 1) return colors;
  const ink = (amount: number) => alpha(colors.text, amount);
  return {
    ...colors,
    bg: alpha(colors.bg, share * 0.9), panel: alpha(colors.panel, share),
    panelRaised: ink(0.1), pressed: ink(0.16), border: ink(0.22), borderStrong: ink(0.34), floatSoft: ink(0.14),
    muted: blend(colors.muted, colors.text, 0.5), faint: colors.muted,
  };
}

/** The picture's brightness as a `side` by `side` grid, and its width divided by its height. */
export type Tones = { uri: string; aspect: number; side: number; grid: number[] };

/** How bright the picture is under a rectangle (fractions of a screen of that shape), when it fills the screen and is cropped to fit. */
export function toneUnder({ aspect, side, grid }: Tones, screenAspect: number, x: number, y: number, width: number, height: number): number {
  const [w, h] = aspect > screenAspect ? [screenAspect / aspect, 1] : [1, aspect / screenAspect];
  const cell = (value: number) => Math.max(0, Math.min(side - 1, Math.floor(value * side)));
  const [left, right, top, bottom] = [cell((1 - w) / 2 + x * w), cell((1 - w) / 2 + (x + width) * w - 1e-6), cell((1 - h) / 2 + y * h), cell((1 - h) / 2 + (y + height) * h - 1e-6)];
  let sum = 0, count = 0;
  for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) { sum += grid[row * side + column]; count++; }
  return sum / count;
}
