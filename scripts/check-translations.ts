// Run: node scripts/check-translations.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// The apps import JSON the way their bundlers allow; Node wants it marked.
registerHooks({ resolve: (specifier, context, next) => ({ ...next(specifier, context), ...(specifier.endsWith('.json') ? { importAttributes: { type: 'json' } } : {}) }) });
const { LANGUAGES, own, pickLanguage, setLanguage, t, translateProps } = await import('../pc-companion/src/i18n/translate.ts');

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
assert.ok(read('../phone-app/src/translate.ts').endsWith(read('../pc-companion/src/i18n/translate.ts')) && read('../phone-app/src/translations.json') === read('../pc-companion/src/i18n/translations.json'), 'run scripts/sync-translations.ts');

const table = JSON.parse(read('../pc-companion/src/i18n/translations.json')) as Record<string, string[]>;
const holes = (text: string) => (text.match(/\{\d\}/g) ?? []).sort().join();
for (const [english, row] of Object.entries(table)) {
  assert.ok(row.length === LANGUAGES.length - 1 && row.every(Boolean), `every language: ${english}`);
  for (const text of row) assert.equal(holes(text), holes(english), `same {0}: ${english}`);
}

assert.equal(t('Cancel'), 'Cancel');
setLanguage('es');
assert.equal(t('Cancel'), 'Cancelar');
assert.equal(t(' Cancel '), ' Cancelar ');
assert.equal(t('My own key'), 'My own key');
assert.equal(t('Spotify volume'), 'Volumen de Spotify');
assert.equal(t('This page is empty. Tap the pencil to add keys.'), 'Esta página está vacía. Toca el lápiz para añadir teclas.');
assert.equal(t('12:45'), '12:45');
assert.deepEqual(translateProps({ children: ['Stop (', 3, ' recorded)'], title: 'Save', value: 'Save' }), { children: 'Detener (3 grabados)', title: 'Guardar', value: 'Save' });
setLanguage('es');
assert.equal(t('Back to Black'), 'Volver a Black');
assert.notEqual(translateProps({ children: own('Back to Black') }).children, 'Volver a Black', 'a song keeps its name');
const mine = { children: ['mine', null], id: 'x' };
assert.deepEqual(translateProps(mine), mine);
setLanguage('en');
assert.equal(translateProps(mine), mine, 'English costs nothing');
assert.equal(pickLanguage('', ['pt-BR', 'en']), 'pt');
assert.equal(pickLanguage('', ['fr-FR', 'de']), 'en');
assert.equal(pickLanguage('hi', ['de']), 'hi');
console.log(`check-translations: ok (${Object.keys(table).length} texts, ${LANGUAGES.length - 1} languages)`);
