// Run: node scripts/check-see-through.ts
// Text must stay readable on a see-through tile, whatever is behind it.
import assert from 'node:assert/strict';
import { inkOver, seeThrough, solidity, toneUnder } from '../phone-app/src/see-through.ts';
import { darkColors, finishColors, lightColors, WIDGET_FINISHES } from '../phone-app/src/theme-colors.ts';

const lum = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const grey = (hex: string) => [1, 3, 5].reduce((sum, at, i) => sum + parseInt(hex.slice(at, at + 2), 16) * [0.2126, 0.7152, 0.0722][i], 0) / 255;
const ratio = (a: number, b: number) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

// A light and a dark ink meet at about 4.2:1 on mid grey, so that is the worst case any choice can reach.
for (const base of [darkColors, lightColors]) for (const [finish] of WIDGET_FINISHES) {
  const own = finishColors(finish, base);
  for (let behind = 0; behind <= 1.001; behind += 0.05) for (const share of [0, 0.25, 0.5, 0.75]) {
    const scheme = inkOver(behind, share, own.panel, own.text);
    const text = scheme ? (scheme === 'dark' ? darkColors : lightColors).text : own.text;
    const got = ratio(grey(text), behind * (1 - share) + grey(own.panel) * share);
    assert.ok(got >= 4.1, `${finish} at ${share} over ${behind.toFixed(2)}: ${got.toFixed(2)}:1`);
  }
}
assert.equal(inkOver(1, 1, '#000000', '#000000'), null, 'a solid tile keeps its own colours');
assert.equal(seeThrough(darkColors, 1), darkColors);
assert.equal(solidity(seeThrough(darkColors, 0).bg), 0);
assert.deepEqual([solidity('#112233'), solidity('rgba(1, 2, 3, 0.5)'), solidity('transparent')], [1, 0.5, 0]);

// Left half black, right half white, twice as wide as the screen: only its middle half shows.
const split = { uri: '', aspect: 2, side: 4, grid: Array.from({ length: 16 }, (_, i) => (i % 4 < 2 ? 0 : 1)) };
assert.equal(toneUnder(split, 1, 0, 0, 0.5, 1), 0);
assert.equal(toneUnder(split, 1, 0.5, 0, 0.5, 1), 1);
assert.equal(toneUnder(split, 1, 0, 0, 1, 1), 0.5);
console.log('see-through ok');
