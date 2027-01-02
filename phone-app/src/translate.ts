// Copied by scripts/sync-translations.ts from pc-companion/src/i18n. Do not edit.
// Both apps are written in English. Their text is looked up here as it is drawn, so no screen has to know about
// languages, and anything without a translation stays in English. Edit translations.json here, then run
// scripts/sync-translations.ts to copy both files to the phone app.
import { createElement, Fragment, type ReactNode } from 'react';

import translations from './translations.json';

export const LANGUAGES = [['en', 'English'], ['es', 'Español'], ['pt', 'Português (Brasil)'], ['de', 'Deutsch'], ['hi', 'हिन्दी']] as const;
export type Language = (typeof LANGUAGES)[number][0];

const PROPS = ['placeholder', 'title', 'alt', 'aria-label', 'accessibilityLabel', 'accessibilityHint'];
let exact: Map<string, string> | null = null;
let patterns: [RegExp, string][] = [];
let remembered = new Map<string, string | null>();

/** The saved choice, or the first of the system's languages there is a translation for. */
export function pickLanguage(saved: string | null | undefined, system: readonly string[]): Language {
  const known = (code: string) => LANGUAGES.find(([id]) => id === code.toLowerCase().split('-')[0])?.[0];
  return (saved ? known(saved) : undefined) ?? known(system[0] ?? '') ?? 'en';
}

export function setLanguage(language: Language) {
  const column = LANGUAGES.findIndex(([id]) => id === language) - 1;
  remembered = new Map();
  patterns = [];
  exact = null;
  if (column < 0) return;
  exact = new Map();
  for (const [english, row] of Object.entries(translations as Record<string, string[]>)) {
    if (!english.includes('{0}')) exact.set(english, row[column]);
    // "{0} volume" matches "Spotify volume", and its {0} is put back in the translation.
    else patterns.push([new RegExp(`^${english.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\d\}/g, '(.+?)')}$`), row[column]]);
  }
}

function lookUp(text: string): string | null {
  const found = exact!.get(text);
  if (found !== undefined) return found;
  for (const [pattern, translated] of patterns) {
    const parts = pattern.exec(text);
    if (parts) return translated.replace(/\{(\d)\}/g, (_, index: string) => exact!.get(parts[Number(index) + 1]) ?? parts[Number(index) + 1]);
  }
  return null;
}

function find(text: string): string | null {
  const known = remembered.get(text);
  if (known !== undefined) return known;
  const core = text.trim();
  const found = /[A-Za-z]{2}/.test(core) ? lookUp(core.replace(/\s+/g, ' ')) : null;
  const result = found === null ? null : text.replace(core, () => found);
  // Clocks and readings change all the time; do not keep every one of them.
  if (remembered.size > 4000) remembered.clear();
  remembered.set(text, result);
  return result;
}

/** `text` in the chosen language, or as it is. */
export const t = (text: string) => (exact ? find(text) ?? text : text);

/** Someone's own words (a song title, a message, a clip): drawn as written, never translated. Null when there are none. */
export const own = (text: string | null | undefined): ReactNode => (text ? createElement(Fragment, null, text) : null);

function children(value: unknown): unknown {
  if (typeof value === 'string') return t(value);
  if (!Array.isArray(value)) return value;
  const parts = value.filter((part) => part !== null && part !== undefined && typeof part !== 'boolean');
  // {count} items is two children; the sentence is looked up whole first.
  if (parts.length > 1 && parts.every((part) => typeof part === 'string' || typeof part === 'number')) {
    const whole = find(parts.join(''));
    if (whole !== null) return whole;
  }
  return value.some((part) => typeof part === 'string') ? value.map((part) => (typeof part === 'string' ? t(part) : part)) : value;
}

/** Called for every element either app draws. */
export function translateProps<P>(props: P): P {
  if (!exact || !props) return props;
  const from = props as Record<string, unknown>;
  let to = from;
  const set = (name: string, value: unknown) => { if (value !== from[name]) { if (to === from) to = { ...from }; to[name] = value; } };
  set('children', children(from.children));
  for (const name of PROPS) if (typeof from[name] === 'string') set(name, t(from[name]));
  return to as P;
}
