// Run: node scripts/check-gestures.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { backTapDetector, burnInShift, fingerCount, leanOf, readTwoFingers, REST_STYLES, restStyle, shakeDetector } from '../phone-app/src/gesture-rules.ts';

// Two fingers: a pinch still opens the overview, a drag does not.
assert.equal(readTwoFingers(4, 6, 8), null);
assert.equal(readTwoFingers(5, 4, -60), 'pinch');
assert.equal(readTwoFingers(3, -50, 10), 'upright');
assert.equal(readTwoFingers(70, 12, -20), 'sideways');

// Lifting one of two fingers first must not leave the other turning the page; the next touch starts afresh.
const many = fingerCount();
assert.deepEqual([many.start(1), many.move(1), many.start(2), many.move(2), many.move(1), many.start(1), many.move(1)], [false, false, true, true, true, false, false]);

const feed = (detect: (r: { x: number; y: number; z: number; at: number }) => boolean, readings: [number, number, number][], step: number) => readings.filter(([x, y, z], i) => detect({ x, y, z, at: 1000 + i * step })).length;
// Shaking fires once; picking the phone up, or lying still, does not.
assert.equal(feed(shakeDetector(), Array.from({ length: 12 }, (_, i) => [i % 2 ? 1.5 : -1.5, 0, 1]), 60), 1);
assert.equal(feed(shakeDetector(), Array.from({ length: 30 }, (_, i) => [0, i / 30, 1 - i / 30]), 60), 0);
assert.equal(feed(shakeDetector(), Array.from({ length: 30 }, () => [0, 0, 1]), 60), 0);
// A real shake is a smooth swing, so at the back tap's quick pace (15 ms) two readings in a row hardly differ.
const swing = (step: number) => Array.from({ length: Math.round(900 / step) }, (_, i): [number, number, number] => [2 * Math.sin((2 * Math.PI * 4 * i * step) / 1000), 0, 1]);
for (const step of [15, 60]) assert.equal(feed(shakeDetector(), swing(step), step), 1, `a shake read every ${step} ms`);
// Android gives apps without this permission 5 readings a second, too few for a knock.
assert.ok(JSON.parse(readFileSync(new URL('../phone-app/app.json', import.meta.url), 'utf8')).expo.android.permissions.includes('android.permission.HIGH_SAMPLING_RATE_SENSORS'));
// Back tap: two knocks fire, one does not, and neither does shaking.
const knocks = (...at: number[]) => Array.from({ length: 60 }, (_, i): [number, number, number] => [0, 0.5, at.includes(i) ? 1.5 : 0.85]);
assert.equal(feed(backTapDetector(), knocks(10, 25), 15), 1);
assert.equal(feed(backTapDetector(), knocks(10), 15), 0);
assert.equal(feed(backTapDetector(), knocks(5, 50), 15), 0);
assert.equal(feed(backTapDetector(), Array.from({ length: 40 }, (_, i) => [i % 2 ? 1.5 : -1.5, 0, i % 2 ? 1.5 : 0.5]), 15), 0);

// The screen's right side going down is positive, upright and turned either way.
assert.ok(leanOf(-0.5, 0.85, false) > 0);
assert.ok(leanOf(0.85, 0.5, true) > 0);
assert.ok(leanOf(-0.85, -0.5, true) > 0);

// Burn-in protection moves every minute and never more than 3 px.
for (let minute = -3; minute < 20; minute++) {
  const [x, y] = burnInShift(minute);
  assert.ok(Math.abs(x) <= 3 && Math.abs(y) <= 3);
  assert.notDeepEqual(burnInShift(minute), burnInShift(minute + 1));
}

// Every resting screen that is a clock face is one the app can draw.
const faces = readFileSync(new URL('../pc-companion/src/clock-faces/clock-faces.js', import.meta.url), 'utf8');
for (const [id] of REST_STYLES) if (id !== 'auto' && id !== 'photos') assert.ok(faces.includes(`id: '${id}', name:`), `no clock face called ${id}`);
assert.equal(restStyle('nope'), 'auto');
console.log(`gestures ok (${REST_STYLES.length} resting screens)`);
