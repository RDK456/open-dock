// Run: node scripts/sync-translations.ts
// Copies the translator and its table (pc-companion/src/i18n) into the phone app.
import { readFileSync, writeFileSync } from 'node:fs';

for (const name of ['translate.ts', 'translations.json']) {
  const source = readFileSync(new URL(`../pc-companion/src/i18n/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  writeFileSync(new URL(`../phone-app/src/${name}`, import.meta.url), name.endsWith('.ts') ? `// Copied by scripts/sync-translations.ts from pc-companion/src/i18n. Do not edit.\n${source}` : source);
}
console.log('phone-app/src/translate.ts and translations.json updated');
