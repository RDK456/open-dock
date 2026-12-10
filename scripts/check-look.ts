// Run: node scripts/check-look.ts
import assert from 'node:assert/strict';
import { mergePending } from '../phone-app/src/look-pending.ts';

// A choice made here survives the PC's older copy.
assert.deepEqual(mergePending({ mode: 'dark', look: 'glass' }, { mode: 'light' }), { apply: { look: 'glass' }, pending: { mode: 'light' } });
// Once the PC has it, it stops waiting and the PC may change it again.
assert.deepEqual(mergePending({ mode: 'light' }, { mode: 'light' }), { apply: { mode: 'light' }, pending: {} });
assert.deepEqual(mergePending({ mode: 'dark' }, {}), { apply: { mode: 'dark' }, pending: {} });
console.log('look ok');
