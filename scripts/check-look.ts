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
