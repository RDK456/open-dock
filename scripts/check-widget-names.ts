// Run: node scripts/check-widget-names.ts
// The phone refuses a whole deck when one widget name fails its pattern, so every name the PC can save must pass.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const rust = read('../pc-companion/src-tauri/src/lib.rs'), phone = read('../phone-app/src/connection.tsx');
const names = (list: string) => [...rust.match(new RegExp(`const ${list}: &\\[&str\\] = &\\[([^\\]]+)\\]`))![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
// The pattern in the block of validDeckWidget that handles each type.
const pattern = (type: string) => {
  const from = phone.indexOf(`widget.type === '${type}'`, phone.indexOf('function validDeckWidget'));
  return new RegExp(phone.slice(from).match(/\/(\^\[a-z[^/]*\$)\//)![1]);
};
let count = 0;
for (const [type, list] of [['clock', 'CLOCK_FACES'], ['pc_stats', 'PC_STATS_STYLES'], ['clipboard', 'CLIPBOARD_FACES'], ['info', 'INFO_FACES'], ['wallpaper', 'WALLPAPER_FACES'], ['slider', 'SLIDER_LOOKS'], ['audio', 'AUDIO_FACES'], ['music', 'MUSIC_FACES']]) {
  for (const name of names(list)) { assert.match(name, pattern(type), `the phone would refuse a deck with a ${type} widget "${name}"`); count++; }
}
console.log(`widget names ok (${count})`);
