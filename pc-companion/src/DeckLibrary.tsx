import { t } from './i18n/translate';
import { useState } from 'react';
import { PRODUCTIVITY_ENTRIES } from './info/productivity';
import { ChevronDown, Clapperboard, Plus, AppWindow, Bot, Clock, Disc3, Volume2, ClipboardList, File, FolderClosed, FolderOpen, Gauge, Globe, Image as ImageIcon, Info, Keyboard, Layers, Layers2, ListOrdered, MicVocal, Music, Package, Play, Search, Settings2, SlidersHorizontal, Terminal, TextCursorInput } from 'lucide-react';
import { WIDGET_DESIGNS } from './SliderSettings';
import { WIDGET_CATEGORIES, widgetMeta, type WidgetCategory } from './widget-catalog';

/** Info widgets the phone fills in on its own: face, name, what it shows. */
export const INFO_ENTRIES: [string, string, string][] = [
  ['weather', 'Weather', 'Now and the next days for your city'],
  ['news', 'News', 'Top headlines, tap to read'],
  ['stocks', 'Stocks & crypto', 'Prices and daily change'],
  ['sports', 'Sports scores', 'Live and recent scores'],
  ['countdown', 'Countdown', 'Days to a date you pick'],
  ['timer', 'Timer', 'Countdown timer with presets'],
  ['stopwatch', 'Stopwatch', 'Count up, with laps'],
  ['reminders', 'Reminders', 'A tick-off list on your phone'],
  ['quote', 'Quote', 'A new quote each day'],
  ['calendar', 'Next meeting', 'The next event in your phone’s calendar'],
  ...PRODUCTIVITY_ENTRIES,
  ['hackernews', 'Hacker News', 'Top stories, tap to read'],
  ['exchange', 'Exchange rates', 'ECB rates for the currencies you pick'],
  ['crypto', 'Crypto prices', 'Coin prices with a week’s chart'],
  ['github', 'GitHub', 'Pull requests, reviews and workflows (Connections)'],
  ['github_stars', 'GitHub stars', 'Star counts and today’s change'],
  ['docker', 'Docker', 'Containers, start and stop'],
  ['dev', 'Dev', 'Hold to stop a dev server or push a repository'],
  ['home_assistant', 'Home Assistant', 'Entity states and toggles'],
  ['mqtt', 'MQTT', 'Topic values and publish buttons'],
  ['klipper', 'Klipper printer', 'Print progress and temperatures'],
  ['bambu', 'Bambu Lab printer', 'Print progress and temperatures'],
  ['obs', 'OBS', 'Record, stream, scenes, sources and mixer'],
  ['steam', 'Steam friends', 'Who’s online and playing'],
  ['steam_library', 'Steam library', 'Installed games, tap to launch'],
  ['discord', 'Discord', 'Voice status, mute, chat and pings'],
  ['slack', 'Slack', 'Unread mentions and messages'],
  ['feeds', 'RSS feeds', 'Headlines from your feeds'],
  ['photos', 'Photo frame', 'Photos from Immich'],
  ['camera', 'Camera', 'Live pictures from your cameras'],
  ['notifications', 'Notifications', 'Notes sent by scripts on this PC'],
];

export type WidgetChoice = { kind: 'clock' } | { kind: 'now_playing' } | { kind: 'lyrics' } | { kind: 'windows' } | { kind: 'claude' } | { kind: 'clipboard' } | { kind: 'wallpaper' } | { kind: 'info'; face: string } | { kind: 'slider'; face: string } | { kind: 'audio'; face: string } | { kind: 'music'; face: string } | { kind: 'pc_stats' } | { kind: 'pet' } | { kind: 'plugin'; pluginId: string; widgetId: string };
export type ButtonPreset = 'hotkey' | 'media' | 'launch_app' | 'launch_file' | 'launch_folder' | 'type_text' | 'open_url' | 'run_script' | 'sequence' | 'macro' | 'select_page' | 'select_profile';
export type LibraryChoice = WidgetChoice | { kind: 'button'; preset: ButtonPreset } | { kind: 'plugin_action'; pluginId: string; actionId: string } | { kind: 'folder' };

type Entry = { key: string; icon: React.ReactNode; title: string; detail: string; choice: LibraryChoice; disabled?: string };

// What the right-hand panel shows when nothing is selected: every kind of button in one searchable list. The
// widgets are a shelf under the grid (`shelf`), in reach without scrolling.
export function DeckLibrary({ shelf = false, pluginActions, pluginWidgets, targetLabel, inFolder, canSwitchPage, canSwitchProfile, busy, drag, onKeyPick, onClearTarget }: {
  shelf?: boolean;
  pluginActions: { pluginId: string; actionId: string; label: string }[];
  pluginWidgets: { pluginId: string; widgetId: string; label: string }[];
  targetLabel: string | null;
  inFolder: boolean;
  canSwitchPage: boolean;
  canSwitchProfile: boolean;
  busy: boolean;
  // Items are dragged onto the grid with the pointer; a plain click (or Enter) places the item where the page says.
  drag: { start: (event: React.PointerEvent<HTMLButtonElement>, choice: LibraryChoice, label: string) => void; move: (event: React.PointerEvent<HTMLButtonElement>) => void; end: (event: React.PointerEvent<HTMLButtonElement>) => void; cancel: (event: React.PointerEvent<HTMLButtonElement>) => void };
  onKeyPick: (choice: LibraryChoice) => void;
  onClearTarget: () => void;
}) {
  const [query, setQuery] = useState('');
  const buttons: Entry[] = [
    { key: 'hotkey', icon: <Keyboard size={16} />, title: 'Keyboard shortcut', detail: 'Press keys on this PC', choice: { kind: 'button', preset: 'hotkey' } },
    { key: 'media', icon: <Play size={16} />, title: 'Media control', detail: 'Play, pause, skip, volume', choice: { kind: 'button', preset: 'media' } },
    { key: 'launch_app', icon: <AppWindow size={16} />, title: 'Open app', detail: 'Choose an application', choice: { kind: 'button', preset: 'launch_app' } },
    { key: 'launch_file', icon: <File size={16} />, title: 'Open file', detail: 'Choose a file', choice: { kind: 'button', preset: 'launch_file' } },
    { key: 'launch_folder', icon: <FolderOpen size={16} />, title: 'Open folder', detail: 'Choose a folder on this PC', choice: { kind: 'button', preset: 'launch_folder' } },
    { key: 'type_text', icon: <TextCursorInput size={16} />, title: 'Type text', detail: 'A snippet, signature or reply', choice: { kind: 'button', preset: 'type_text' } },
    { key: 'open_url', icon: <Globe size={16} />, title: 'Open website', detail: 'A page in your browser', choice: { kind: 'button', preset: 'open_url' } },
    { key: 'run_script', icon: <Terminal size={16} />, title: 'Run script', detail: 'A local script on this PC', choice: { kind: 'button', preset: 'run_script' } },
    { key: 'sequence', icon: <ListOrdered size={16} />, title: 'Sequence', detail: 'Several steps in a row', choice: { kind: 'button', preset: 'sequence' } },
    { key: 'macro', icon: <Clapperboard size={16} />, title: 'Record a macro', detail: 'Your keys and clicks, played back', choice: { kind: 'button', preset: 'macro' } },
    { key: 'select_page', icon: <Layers size={16} />, title: 'Switch page', detail: 'Jump to another page', choice: { kind: 'button', preset: 'select_page' }, disabled: canSwitchPage ? undefined : 'Needs a second page' },
    { key: 'select_profile', icon: <Layers2 size={16} />, title: 'Switch profile', detail: 'Jump to another profile', choice: { kind: 'button', preset: 'select_profile' }, disabled: canSwitchProfile ? undefined : 'Needs a second profile' },
    { key: 'folder', icon: <FolderClosed size={16} />, title: 'Folder', detail: 'Opens its own grid', choice: { kind: 'folder' }, disabled: inFolder ? 'Folders cannot hold folders' : undefined },
    ...pluginActions.map((item) => ({ key: `${item.pluginId}::${item.actionId}`, icon: <Package size={16} />, title: item.label, detail: 'Plugin action', choice: { kind: 'plugin_action', pluginId: item.pluginId, actionId: item.actionId } as LibraryChoice })),
  ];
  const widgets: Entry[] = [
    { key: 'clock', icon: <Clock size={16} />, title: 'Clock', detail: '26 faces, many with your own color', choice: { kind: 'clock' } },
    { key: 'now_playing', icon: <Music size={16} />, title: 'Now Playing', detail: 'Artwork, controls and volume for this PC', choice: { kind: 'now_playing' } },
    { key: 'pc_stats', icon: <Gauge size={16} />, title: 'PC stats', detail: 'CPU, GPU, RAM and temperatures', choice: { kind: 'pc_stats' } },
    { key: 'pet', icon: <Bot size={16} />, title: 'Pet', detail: 'A little companion that plays and reacts to touch', choice: { kind: 'pet' } },
    { key: 'clipboard', icon: <ClipboardList size={16} />, title: 'Clipboard', detail: 'What you copy on this PC, tap to copy again', choice: { kind: 'clipboard' } },
    { key: 'wallpaper', icon: <ImageIcon size={16} />, title: 'Wallpapers', detail: 'Pick the PC desktop wallpaper (Wallpaper Engine)', choice: { kind: 'wallpaper' } },
    ...INFO_ENTRIES.map(([face, title, detail]): Entry => ({ key: `info-${face}`, icon: <Info size={16} />, title, detail, choice: { kind: 'info', face } })),
    { key: 'slider-volume', icon: <SlidersHorizontal size={16} />, title: 'Volume dial', detail: 'Drag to set this PC’s volume', choice: { kind: 'slider', face: 'volume' } },
    { key: 'slider-brightness', icon: <SlidersHorizontal size={16} />, title: 'Brightness dial', detail: 'Drag to set this PC’s screen brightness (laptop screens)', choice: { kind: 'slider', face: 'brightness' } },
    { key: 'slider-mic', icon: <SlidersHorizontal size={16} />, title: 'Mic dial', detail: 'Your microphone’s level; tap its icon to mute', choice: { kind: 'slider', face: 'mic' } },
    { key: 'slider-app', icon: <SlidersHorizontal size={16} />, title: 'App volume dial', detail: 'The volume of the app you’re using, or one you pick', choice: { kind: 'slider', face: 'app' } },
    { key: 'windows', icon: <AppWindow size={16} />, title: 'Window switcher', detail: 'This PC’s open windows; tap one to bring it to the front', choice: { kind: 'windows' } },
    { key: 'claude', icon: <Bot size={16} />, title: 'Claude Code', detail: 'Claude Code sessions on this PC; allow or deny its requests from the phone', choice: { kind: 'claude' } },
    ...WIDGET_DESIGNS.audio.map(([face, title, detail]): Entry => ({ key: `audio-${face}`, icon: <Volume2 size={16} />, title, detail, choice: { kind: 'audio', face } })),
    ...WIDGET_DESIGNS.music.map(([face, title, detail]): Entry => ({ key: `music-${face}`, icon: <Disc3 size={16} />, title, detail, choice: { kind: 'music', face } })),
    { key: 'lyrics', icon: <MicVocal size={16} />, title: 'Lyrics', detail: 'Synced lyrics for what this PC is playing', choice: { kind: 'lyrics' } },
    ...pluginWidgets.map((item) => ({ key: `${item.pluginId}::${item.widgetId}`, icon: <Package size={16} />, title: item.label, detail: 'Plugin widget', choice: { kind: 'plugin', pluginId: item.pluginId, widgetId: item.widgetId } as LibraryChoice })),
  ];
  const needle = query.trim().toLowerCase();
  const match = (entry: Entry) => !needle || `${entry.title} ${entry.detail} ${t(entry.title)} ${t(entry.detail)}`.toLowerCase().includes(needle);
  const group = (title: string, entries: Entry[]) => {
    const shown = entries.filter(match);
    if (!shown.length) return null;
    return <div className="deck-library-group" key={title}>
      <h3>{title}</h3>
      {shown.map((entry) => <button key={entry.key} type="button" className="deck-library-item" disabled={busy || Boolean(entry.disabled)} title={entry.disabled ?? entry.detail} onPointerDown={(event) => drag.start(event, entry.choice, entry.title)} onPointerMove={drag.move} onPointerUp={drag.end} onPointerCancel={drag.cancel} onClick={(event) => { if (event.detail === 0) onKeyPick(entry.choice); }}>
        <span className="deck-library-icon">{entry.icon}</span>
        <span><strong>{entry.title}</strong><small>{entry.disabled ?? entry.detail}</small></span>
      </button>)}
    </div>;
  };
  if (shelf) return <WidgetShelf widgets={widgets} busy={busy} drag={drag} onKeyPick={onKeyPick} />;
  const groups = [group('Buttons', buttons)].filter(Boolean);
  return <div className="deck-library">
    <div className="properties-heading"><div><h2>Add to {inFolder ? 'folder' : 'page'}</h2><p>{targetLabel ? `Placing in ${targetLabel}` : 'Drag an item onto a cell, or click it to use the first free cell. Widgets are under the grid.'}</p></div>{targetLabel ? <button type="button" className="secondary-button" onClick={onClearTarget}>Clear</button> : null}</div>
    <label className="deck-library-search"><Search size={14} /><input value={query} placeholder="Search buttons" aria-label="Search buttons" onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="deck-library-list">
      {groups.length ? groups : <p className="deck-library-empty">Nothing matches “{query}”.</p>}
    </div>
  </div>;
}

type Drag = Parameters<typeof DeckLibrary>[0]['drag'];

/**
 * The widget shelf under the grid: every widget with its own icon and what it shows, grouped, searchable, and marked
 * when it needs turning on in Settings first. Drag one onto the grid, or press Enter on it to use the first free cell.
 */
function WidgetShelf({ widgets, busy, drag, onKeyPick }: { widgets: Entry[]; busy: boolean; drag: Drag; onKeyPick: (choice: LibraryChoice) => void }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<WidgetCategory | 'all'>('all');
  const items = widgets.map((entry) => ({ entry, meta: widgetMeta(entry.key) }));
  const needle = query.trim().toLowerCase();
  const found = items.filter(({ entry, meta }) => !needle || `${entry.title} ${entry.detail} ${t(entry.title)} ${t(entry.detail)} ${meta.category}`.toLowerCase().includes(needle));
  const counts = new Map<string, number>();
  for (const { meta } of found) counts.set(meta.category, (counts.get(meta.category) ?? 0) + 1);
  const shown = category === 'all' ? found : found.filter(({ meta }) => meta.category === category);
  const order = WIDGET_CATEGORIES.map((group) => group.id as string);
  shown.sort((a, b) => order.indexOf(a.meta.category) - order.indexOf(b.meta.category));
  const hue = (id: string) => WIDGET_CATEGORIES.find((group) => group.id === id)?.hue;
  // Closed it is one bar, so the page being edited has the whole height.
  const [open, setOpen] = useState(() => { try { return localStorage.getItem('opendock.shelf') === 'open'; } catch { return false; } });
  const toggle = (next: boolean) => { setOpen(next); try { localStorage.setItem('opendock.shelf', next ? 'open' : 'closed'); } catch { /* lasts until the app closes */ } };
  return <section className={`widget-shelf ${open ? '' : 'closed'}`} aria-label="Widgets">
    <div className="widget-shelf-bar">
      <button type="button" className="widget-shelf-toggle" aria-expanded={open} onClick={() => toggle(!open)}>{open ? <ChevronDown size={16} aria-hidden /> : <Plus size={16} aria-hidden />}{open ? 'Hide widgets' : 'Add widgets'} <span>{found.length}</span></button>
      {open ? <p>Drag onto the grid · <Settings2 size={11} aria-hidden /> needs setup</p> : null}
      <label className="widget-shelf-search"><Search size={14} aria-hidden /><input value={query} placeholder="Search widgets" aria-label="Search widgets" onChange={(event) => { setQuery(event.target.value); if (event.target.value && !open) toggle(true); }} /></label>
    </div>
    {open ? <div className="widget-shelf-body">
    <div className="widget-shelf-tabs" role="tablist" aria-label="Widget groups" aria-orientation="vertical">
      <button type="button" role="tab" aria-selected={category === 'all'} onClick={() => setCategory('all')}><i aria-hidden />All<span>{found.length}</span></button>
      {WIDGET_CATEGORIES.filter((group) => counts.has(group.id)).map((group) => <button key={group.id} type="button" role="tab" aria-selected={category === group.id} style={{ '--cat': group.hue } as React.CSSProperties} onClick={() => setCategory(group.id)}>
        <i aria-hidden />{group.label}<span>{counts.get(group.id)}</span>
      </button>)}
    </div>
    {shown.length ? <div className="widget-shelf-grid">
      {shown.map(({ entry, meta }, index) => {
        const Icon = meta.icon;
        // In All, each group starts with its name so the long list stays scannable.
        const heading = category === 'all' && meta.category !== shown[index - 1]?.meta.category
          ? <h4 key={`h-${meta.category}`} className="widget-shelf-heading" style={{ '--cat': hue(meta.category) } as React.CSSProperties}><i aria-hidden />{WIDGET_CATEGORIES.find((group) => group.id === meta.category)?.label}</h4> : null;
        return [heading, <button key={entry.key} type="button" className="widget-card deck-library-item" style={{ '--cat': hue(meta.category) } as React.CSSProperties} disabled={busy || Boolean(entry.disabled)}
          title={[entry.disabled ?? entry.detail, meta.setup].filter(Boolean).join(' · ')} aria-description={meta.setup}
          onPointerDown={(event) => drag.start(event, entry.choice, entry.title)} onPointerMove={drag.move} onPointerUp={drag.end} onPointerCancel={drag.cancel}
          onClick={(event) => { if (event.detail === 0) onKeyPick(entry.choice); }}>
          <span className="widget-card-icon"><Icon size={17} strokeWidth={1.8} aria-hidden /></span>
          <span className="widget-card-text"><strong>{entry.title}</strong><small>{entry.disabled ?? entry.detail}</small></span>
          {meta.setup ? <Settings2 className="widget-card-setup" size={13} aria-hidden /> : null}
        </button>];
      })}
    </div> : <p className="widget-shelf-empty">No widget matches “{query}”. Try a shorter word.</p>}
    </div> : null}
  </section>;
}
