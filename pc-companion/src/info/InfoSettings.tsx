import { useState } from 'react';
import { DeckSelect } from '../DeckSelect';
import { PanelSection } from '../SettingsPanel';
import { PRODUCTIVITY_ITEMS } from './productivity';
import { INFO_CITIES, INFO_DONE, INFO_LEAGUES, INFO_STOCK_PRESETS, infoStyles, type InfoOptions } from '.';

const CUSTOM = '__custom';

// Sidebar settings for a selected info widget: its design, plus what weather, stocks, sports and reminders show.
export function InfoSettings({ face, info = {}, busy, onChange }: { face?: string; info?: InfoOptions; busy: boolean; onChange: (info: InfoOptions) => void }) {
  const styles = infoStyles(face);
  const style = styles.find(([id]) => id === info.style) ?? styles[0];
  const set = (patch: Partial<InfoOptions>) => {
    const next: InfoOptions = { ...info, ...patch };
    // Leave unset fields out so the saved config stays small.
    for (const key of Object.keys(next) as (keyof InfoOptions)[]) if (next[key] === undefined || next[key] === '') delete next[key];
    onChange(next);
  };
  return <>
    <PanelSection title="Design">
      <div className="panel-field"><span className="clock-settings-label">Style</span>
        <DeckSelect value={style[0]} disabled={busy} options={styles.map(([id, name]) => ({ value: id, label: name }))} onChange={(value) => set({ style: value === styles[0][0] ? undefined : value })} />
        <small className="panel-note">{style[2]}.</small>
      </div>
    </PanelSection>
    {face === 'weather' ? <WeatherOptions info={info} busy={busy} set={set} /> : null}
    {face === 'stocks' ? <StockOptions info={info} busy={busy} set={set} /> : null}
    {face === 'sports' ? <PanelSection title="League">
      <div className="panel-field"><DeckSelect value={info.league ?? 'nba'} disabled={busy} options={INFO_LEAGUES.map(([value, label]) => ({ value, label }))} onChange={(value) => set({ league: value === 'nba' ? undefined : value })} /></div>
    </PanelSection> : null}
    {face === 'reminders' ? <ReminderOptions info={info} busy={busy} set={set} /> : null}
    {face && PRODUCTIVITY_ITEMS[face] ? <ItemOptions key={face} face={face} info={info} busy={busy} set={set} /> : null}
    {face === 'exchange' || face === 'crypto' ? <TextOption key={`${face}-symbols`} title={face === 'exchange' ? 'Currencies' : 'Coins'} value={info.symbols} busy={busy} placeholder={face === 'exchange' ? 'USD, GBP, JPY' : 'bitcoin, ethereum, solana'} note={face === 'exchange' ? 'Up to 8 currency codes.' : 'Up to 8 CoinGecko coin ids.'} clean={(text) => text.replace(/[^A-Za-z0-9\-, ]/g, '').slice(0, 120).trim()} onSave={(symbols) => set({ symbols })} /> : null}
    {TARGETS[face ?? ''] ? <TextOption key={`${face}-target`} title={TARGETS[face!][0]} value={info.target} busy={busy} placeholder={TARGETS[face!][1]} note={TARGETS[face!][2]} lines={TARGETS[face!][3]} clean={(text) => text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').slice(0, 1000).trim()} onSave={(target) => set({ target })} /> : null}
    {face && CONTROL.includes(face) ? <PanelSection title="Control">
      <label className="panel-field service-check"><input type="checkbox" checked={info.control === true} disabled={busy} onChange={(event) => set({ control: event.target.checked || undefined })} /> Allow control from the phone</label>
      <small className="panel-note">Off: the tile only shows. On: its buttons act on this PC{face === 'home_assistant' || face === 'mqtt' ? ', for the items listed above (all when empty)' : ''}.</small>
    </PanelSection> : null}
  </>;
}

type Part = { info: InfoOptions; busy: boolean; set: (patch: Partial<InfoOptions>) => void };

function WeatherOptions({ info, busy, set }: Part) {
  const known = !info.city || INFO_CITIES.includes(info.city);
  const [custom, setCustom] = useState(!known);
  const [text, setText] = useState(info.city ?? '');
  return <PanelSection title="City">
    <div className="panel-field">
      <DeckSelect value={custom ? CUSTOM : info.city ?? ''} disabled={busy} options={[{ value: '', label: 'Set on the phone' }, ...INFO_CITIES.map((city) => ({ value: city, label: city })), { value: CUSTOM, label: 'Other city…' }]} onChange={(value) => { setCustom(value === CUSTOM); if (value !== CUSTOM) set({ city: value || undefined }); }} />
      {custom ? <input className="panel-input" value={text} maxLength={60} disabled={busy} placeholder="City name" onChange={(event) => setText(event.target.value)} onBlur={() => set({ city: text.trim() || undefined })} onKeyDown={(event) => { if (event.key === 'Enter') set({ city: text.trim() || undefined }); }} /> : null}
      <small className="panel-note">Looked up by name. When set here, the phone uses this city.</small>
    </div>
  </PanelSection>;
}

function StockOptions({ info, busy, set }: Part) {
  const preset = INFO_STOCK_PRESETS.find(([, symbols]) => symbols === info.symbols);
  const [custom, setCustom] = useState(Boolean(info.symbols) && !preset);
  const [text, setText] = useState(info.symbols ?? '');
  const clean = (value: string) => value.toUpperCase().replace(/[^A-Z0-9.^=,\- ]/g, '').slice(0, 120).trim();
  return <PanelSection title="Symbols">
    <div className="panel-field">
      <DeckSelect value={custom ? CUSTOM : info.symbols ?? ''} disabled={busy} options={[{ value: '', label: 'Set on the phone' }, ...INFO_STOCK_PRESETS.map(([label, symbols]) => ({ value: symbols, label })), { value: CUSTOM, label: 'Custom…' }]} onChange={(value) => { setCustom(value === CUSTOM); if (value !== CUSTOM) { setText(value); set({ symbols: value || undefined }); } }} />
      {custom ? <input className="panel-input" value={text} disabled={busy} placeholder="AAPL, BTC-USD, ^GSPC" onChange={(event) => setText(event.target.value)} onBlur={() => set({ symbols: clean(text) || undefined })} onKeyDown={(event) => { if (event.key === 'Enter') set({ symbols: clean(text) || undefined }); }} /> : null}
      <small className="panel-note">{info.symbols ? info.symbols : 'Up to 8 Yahoo Finance symbols.'}</small>
    </div>
  </PanelSection>;
}

/** Lines a productivity tile reads (zones, items, ids, a key…); what they mean depends on the face. */
function ItemOptions({ face, info, busy, set }: Part & { face: string }) {
  const [label, placeholder, note] = PRODUCTIVITY_ITEMS[face];
  const [text, setText] = useState((info.items ?? []).join('\n'));
  const save = () => {
    const items = text.split('\n').map((line) => line.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)).filter(Boolean).slice(0, 20);
    set({ items: items.length ? items : undefined });
  };
  return <PanelSection title="Options">
    <div className="panel-field"><span className="clock-settings-label">{label}</span>
      <textarea className="panel-input" rows={4} value={text} disabled={busy} placeholder={placeholder} onChange={(event) => setText(event.target.value)} onBlur={save} />
      {note ? <small className="panel-note">{note}</small> : null}
    </div>
  </PanelSection>;
}

function ReminderOptions({ info, busy, set }: Part) {
  const [text, setText] = useState((info.items ?? []).join('\n'));
  const save = () => {
    const items = text.split('\n').map((line) => line.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)).filter(Boolean).slice(0, 20);
    set({ items: items.length ? items : undefined });
  };
  return <PanelSection title="Reminders">
    <div className="panel-field"><span className="clock-settings-label">From this PC, one per line</span>
      <textarea className="panel-input" rows={5} value={text} disabled={busy} placeholder={'Stand up and stretch\nDrink water'} onChange={(event) => setText(event.target.value)} onBlur={save} />
      <small className="panel-note">Shown with any you add on the phone. Up to 20.</small>
    </div>
    <div className="panel-field"><span className="clock-settings-label">Ticked reminders</span>
      <DeckSelect value={info.done ?? 'show'} disabled={busy} options={INFO_DONE.map(([value, label]) => ({ value, label }))} onChange={(value) => set({ done: value === 'show' ? undefined : value })} />
    </div>
  </PanelSection>;
}

/** Faces whose tile picks what it shows: section title, placeholder, note, one per line. */
const TARGETS: Record<string, [string, string, string, boolean]> = {
  exchange: ['Base currency', 'EUR', 'Rates are for 1 of this currency.', false],
  crypto: ['Prices in', 'usd', 'A currency code, like usd or eur.', false],
  github: ['Repositories', 'owner/name', 'For the Workflows design, one per line, up to 4.', true],
  github_stars: ['Repositories', 'owner/name', 'Public repositories, one per line, up to 8.', true],
  home_assistant: ['Entities', 'light.desk', 'Entity ids, one per line.', true],
  mqtt: ['Values and buttons', 'temperature', 'Keys of subscriptions and ids of buttons from Settings › Services › MQTT, one per line; empty shows all.', true],
  klipper: ['Printers', 'Voron', 'Printer names, one per line; empty shows all.', true],
  bambu: ['Printers', 'X1C', 'Printer names, one per line; empty shows all.', true],
  feeds: ['Feeds or categories', 'Tech', 'Feed names or categories, one per line; empty shows all.', true],
  camera: ['Cameras', 'Front door', 'Camera names, one per line; empty shows all.', true],
};
const CONTROL = ['github', 'docker', 'home_assistant', 'mqtt', 'obs', 'steam_library', 'discord', 'feeds', 'photos'];

function TextOption({ title, value, busy, placeholder, note, lines, clean, onSave }: { title: string; value?: string; busy: boolean; placeholder: string; note: string; lines?: boolean; clean: (text: string) => string; onSave: (value: string | undefined) => void }) {
  const [text, setText] = useState(value ?? '');
  const save = () => onSave(clean(text) || undefined);
  return <PanelSection title={title}>
    <div className="panel-field">
      {lines ? <textarea className="panel-input" rows={4} value={text} disabled={busy} placeholder={placeholder} onChange={(event) => setText(event.target.value)} onBlur={save} />
        : <input className="panel-input" value={text} disabled={busy} placeholder={placeholder} onChange={(event) => setText(event.target.value)} onBlur={save} onKeyDown={(event) => { if (event.key === 'Enter') save(); }} />}
      <small className="panel-note">{note}</small>
    </div>
  </PanelSection>;
}
