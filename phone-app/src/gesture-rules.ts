// The rules behind the deck's gestures and resting screen. Plain functions, checked by scripts/check-gestures.ts.

/** What two fingers are doing, from how far they moved together and how much the gap between them changed (px); null while undecided. */
export function readTwoFingers(dx: number, dy: number, gapChange: number): 'pinch' | 'sideways' | 'upright' | null {
  const travel = Math.hypot(dx, dy), pinch = Math.abs(gapChange);
  if (Math.max(travel, pinch) < 22) return null;
  if (pinch >= travel) return 'pinch';
  return Math.abs(dx) > Math.abs(dy) ? 'sideways' : 'upright';
}

/** Whether a touch is a two-finger one: from the second finger landing until the last has lifted, as fingers rarely lift together. */
export function fingerCount() {
  let two = false;
  return {
    start: (touches: number) => { two = touches === 2 || (two && touches > 1); return two; },
    move: (touches: number) => two || touches === 2,
  };
}

type Reading = { x: number; y: number; z: number; at: number };

/** Feed it accelerometer readings (in g); true on the third hard change of pull within 0.8 s, then quiet for 1.5 s. Looks every 50 ms: quicker readings hardly differ from one another. */
export function shakeDetector() {
  let last: Reading | null = null, hits: number[] = [], quietUntil = 0;
  return (now: Reading) => {
    if (last && now.at - last.at < 50) return false;
    const jerk = last ? Math.hypot(now.x - last.x, now.y - last.y, now.z - last.z) : 0;
    last = now;
    if (now.at < quietUntil || jerk < 1.1) return false;
    hits = [...hits.filter((at) => now.at - at < 800), now.at];
    if (hits.length < 3) return false;
    hits = [];
    quietUntil = now.at + 1500;
    return true;
  };
}

/** True on the second of two short knocks on the phone's back: a spike along z while x and y stay calm. */
export function backTapDetector() {
  let calm: Reading | null = null, firstAt = 0, lastSpike = 0;
  return (now: Reading) => {
    if (!calm) { calm = now; return false; }
    const z = Math.abs(now.z - calm.z), side = Math.hypot(now.x - calm.x, now.y - calm.y);
    // Follows the way the phone is held slowly, so a knock stands out and a turn does not.
    calm = { x: calm.x + (now.x - calm.x) * 0.2, y: calm.y + (now.y - calm.y) * 0.2, z: calm.z + (now.z - calm.z) * 0.2, at: now.at };
    if (side > 0.35) { firstAt = 0; return false; }
    if (z < 0.3 || now.at - lastSpike < 90) return false;
    lastSpike = now.at;
    if (firstAt && now.at - firstAt < 480) { firstAt = 0; return true; }
    firstAt = now.at;
    return false;
  };
}

const SHIFTS = [[0, 0], [2, 1], [3, 0], [2, -2], [0, -3], [-2, -2], [-3, 0], [-2, 1]] as const;
/** Where still content sits in a given minute, in px: never far, and never twice running in one place. */
export const burnInShift = (minute: number): readonly [number, number] => SHIFTS[((minute % SHIFTS.length) + SHIFTS.length) % SHIFTS.length];

/** What the resting screen can show: the clock with what is playing, your photos, or a clock face filling the screen. */
export const REST_STYLES = [
  ['auto', 'Clock and music'], ['photos', 'My photos'], ['water', 'Tilt Water'], ['fireflies', 'Fireflies'], ['tank', 'Fish Tank'], ['rain', 'Digital Rain'],
  ['warp', 'Star Warp'], ['bouncer', 'Bouncer'], ['daymap', 'Day and Night'], ['blocks', 'Falling Blocks'], ['balls', 'Ball Seconds'], ['hands', 'Colour Hands'],
  ['cells', 'Living Cells'], ['builders', 'Tiny Builders'], ['year', 'Year Dots'], ['flip', 'Flip'], ['aurora', 'Aurora'], ['lava', 'Lava'], ['swarm', 'Swarm'], ['clockclock', 'Clock of Clocks'],
] as const;
export type RestStyle = (typeof REST_STYLES)[number][0];
export const restStyle = (value: unknown): RestStyle => REST_STYLES.find(([id]) => id === value)?.[0] ?? 'auto';

/** How far the screen leans, -1 (left side down) to 1 (right side down), from Android's accelerometer, which reads +1 along the axis pointing up. */
export const leanOf = (x: number, y: number, landscape: boolean) => Math.max(-1, Math.min(1, landscape ? (x < 0 ? -y : y) : -x));
