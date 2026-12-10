// Run: node scripts/check-slider.ts
import assert from 'node:assert/strict';
import { dragged, isDrag } from '../phone-app/src/slider-math.ts';

assert.equal(isDrag('x', 0, 0), false, 'a tap changes nothing');
assert.equal(isDrag('x', 5, 0), false, 'a small slip is not a drag');
assert.equal(isDrag('x', 30, 4), true);
assert.equal(isDrag('x', 10, 40), false, 'a vertical swipe passes a horizontal dial');
assert.equal(isDrag('y', 40, 10), false, 'a page swipe passes a vertical dial');
assert.equal(dragged('x', 0.5, 0, 0, 200), 0.5);
assert.equal(dragged('x', 0.5, 50, 0, 200), 0.75);
assert.equal(dragged('y', 0.5, 0, -50, 200), 0.75, 'up is louder');
assert.equal(dragged('x', 0.9, 500, 0, 200), 1);
assert.equal(dragged('x', 0.1, -500, 0, 200), 0);
console.log('slider ok');
