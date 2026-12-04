// Run: node scripts/check-finishes.ts
// Every finish must keep its text readable (light and dark), and the Rust list must match.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { darkColors, finishColors, lightColors, WIDGET_FINISHES } from '../phone-app/src/theme-colors.ts';

const channel = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * channel(n >> 16 & 255) + 0.7152 * channel(n >> 8 & 255) + 0.0722 * channel(n & 255); };
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const [name, base] of [['dark', darkColors], ['light', lightColors]] as const) {
  for (const [id] of WIDGET_FINISHES.filter(([id]) => !['default', 'outline', 'glass'].includes(id))) {
    const c = finishColors(id, base);
    for (const [label, fg, min] of [['text', c.text, 4.5], ['muted', c.muted, 4.5], ['faint', c.faint, 3], ['accent', c.accent, 3]] as const) {
      assert.ok(contrast(fg, c.panel) >= min, `${name}/${id}: ${label} ${fg} on ${c.panel} is ${contrast(fg, c.panel).toFixed(2)}:1, needs ${min}`);
    }
  }
}

// The PC build can't read phone-app (its tsconfig needs the phone's packages), so it keeps a copy.
// Refresh it with: cp phone-app/src/theme-colors.ts pc-companion/src/phone-colors.ts
const text = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8').split(String.fromCharCode(13)).join('');
assert.equal(text('pc-companion/src/phone-colors.ts'), text('phone-app/src/theme-colors.ts'), 'pc-companion/src/phone-colors.ts is out of date');

const rust = readFileSync(join(import.meta.dirname, '..', 'pc-companion/src-tauri/src/lib.rs'), 'utf8');
const listed = rust.match(/const WIDGET_FINISHES: &\[&str\] = &\[([^\]]*)\]/)?.[1].match(/"[a-z]+"/g)?.map((id) => id.slice(1, -1));
assert.deepEqual(listed, WIDGET_FINISHES.map(([id]) => id).filter((id) => id !== 'default'), 'lib.rs WIDGET_FINISHES differs');
console.log(`finishes ok (${WIDGET_FINISHES.length})`);
