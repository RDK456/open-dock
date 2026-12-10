// Run: node scripts/check-look.ts
import assert from 'node:assert/strict';
import { readableOn } from '../phone-app/src/theme-colors.ts';
import { mergePending, typedHex } from '../phone-app/src/look-pending.ts';

// A choice made here survives the PC's older copy.
assert.deepEqual(mergePending({ mode: 'dark', look: 'glass' }, { mode: 'light' }), { apply: { look: 'glass' }, pending: { mode: 'light' } });
// Once the PC has it, it stops waiting and the PC may change it again.
assert.deepEqual(mergePending({ mode: 'light' }, { mode: 'light' }), { apply: { mode: 'light' }, pending: {} });
assert.deepEqual(mergePending({ mode: 'dark' }, {}), { apply: { mode: 'dark' }, pending: {} });
console.log('look ok');
assert.equal(typedHex('#1E90FF'), '#1e90ff');
assert.equal(typedHex(' 00ff00 '), '#00ff00');
for (const bad of ['', '#', '#12345', '1234567', 'zz<scr', '##12345', 'red']) assert.equal(typedHex(bad), null);
// A picked background never swallows the text, and a dark one is left exactly as chosen.
assert.equal(readableOn('#0f172a', '#ffffff', '#000000'), '#0f172a');
assert.notEqual(readableOn('#ffffff', '#ffffff', '#000000'), '#ffffff');
assert.notEqual(readableOn('#000000', '#111111', '#ffffff'), '#000000');

{
  const { dotCells, sliderShape } = await import('../phone-app/src/theme-colors.ts');
  const assert = (await import('node:assert/strict')).default;
  assert.equal(dotCells('1:06').columns, 13);
  assert.equal(dotCells('8').cells.length, 13);
  assert.deepEqual(dotCells('x-'), { cells: [], columns: 0 });
  assert.equal(sliderShape('faceplate', 'bar', 175, 208), 'knob');
  assert.equal(sliderShape('faceplate', 'bar', 358, 99), 'bar');
  assert.equal(sliderShape('classic', 'bar', 175, 208), 'bar');
  assert.equal(sliderShape('faceplate', 'ring', 175, 208), 'ring');
}

{
  const assert = (await import('node:assert/strict')).default;
  const { readFileSync } = await import('node:fs');
  const { DECK_TEMPLATES } = await import('../phone-app/src/deck-templates.ts');
  const pages = JSON.parse(readFileSync(new URL('../pc-companion/src/deck-templates.json', import.meta.url), 'utf8')) as { id: string; name: string; hint: string }[];
  assert.deepEqual(DECK_TEMPLATES, pages.map((page) => [page.id, page.name, page.hint]));
}

{
  const assert = (await import('node:assert/strict')).default;
  const { darkColors, keyLook, lightColors, LOOK_THEMES, LOOKS, tileAt } = await import('../phone-app/src/theme-colors.ts');
  // The design galleries draw three keys of every look: a look with fewer tiles once blanked the whole screen.
  for (const [id] of LOOKS) {
    for (const scheme of ['dark', 'light'] as const) {
      const key = keyLook(id, id === 'classic' ? (scheme === 'light' ? lightColors : darkColors) : LOOK_THEMES[id][scheme], scheme);
      for (const order of [0, 1, 2, 7]) assert.equal(!!tileAt(key.tiles, order), !!key.tiles, `${id} ${scheme} key ${order}`);
    }
  }
}
