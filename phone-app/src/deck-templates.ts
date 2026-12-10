// The ready-made pages; the PC builds them from pc-companion/src/deck-templates.json (scripts/check-look.ts keeps the two alike).
export const DECK_TEMPLATES: [id: string, name: string, hint: string][] = [
  ['music', 'Music', 'Now playing, volume knob and transport keys'],
  ['meeting', 'Meeting', 'Mic and speaker levels with a big mute key'],
  ['work', 'Work', 'Clock, copy and paste, screenshot, lock'],
  ['monitor', 'PC monitor', 'CPU, memory, graphics and network at a glance'],
  ['browser', 'Browser', 'Tabs, back and forward, reload, find'],
  ['coding', 'Coding', 'Editor shortcuts: commands, files, search, comment'],
  ['windows', 'Windows', 'Snap windows, show desktop, Explorer'],
  ['gaming', 'Gaming', 'FPS and temperatures, volume, mic mute'],
  ['desk', 'Desk clock', 'A big clock with what is playing'],
  ['night', 'Night', 'Brightness, volume, lock and sleep'],
];
