// The ready-made pages; the PC builds them from pc-companion/src/deck-templates.json (scripts/check-look.ts keeps the two alike).
export const DECK_TEMPLATES: [id: string, name: string, hint: string][] = [
  ['music', 'Music', 'Now playing, volume knob and transport keys'],
  ['meeting', 'Meeting', 'Mic and speaker levels with a big mute key'],
  ['work', 'Work', 'Clock, copy and paste, screenshot, lock'],
  ['monitor', 'PC monitor', 'CPU, memory, graphics and network at a glance'],
];
