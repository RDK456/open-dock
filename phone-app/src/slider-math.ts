// How a finger moves a dial: by how far it travels, never jumping to where it lands, so a stray touch changes nothing.
export type Axis = 'x' | 'y' | 'both';

/** Movement before a touch counts as a drag (px). */
export const SLOP = 8;

/** Whether this movement is a drag of the dial (and not a tap, or a page swipe across it). */
export const isDrag = (axis: Axis, dx: number, dy: number) =>
  axis === 'x' ? Math.abs(dx) > SLOP && Math.abs(dx) > Math.abs(dy) * 1.2
    : axis === 'y' ? Math.abs(dy) > SLOP && Math.abs(dy) > Math.abs(dx) * 1.2
      : Math.hypot(dx, dy) > SLOP;

/** The level (0–1) after moving (dx, dy) from `start`; `length` px of travel covers the whole range. */
export function dragged(axis: Axis, start: number, dx: number, dy: number, length: number) {
  const travel = axis === 'x' ? dx : axis === 'y' ? -dy : dx - dy;
  return Math.round(Math.max(0, Math.min(1, start + travel / Math.max(1, length))) * 100) / 100;
}
