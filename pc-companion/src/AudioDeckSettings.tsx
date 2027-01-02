import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { DeckSelect } from './DeckSelect';
import { PanelSection } from './SettingsPanel';

/** Kept on this PC (audio_deck.rs Settings); phones only name these by id. */
type Pad = { id: string; kind: string; label: string; target: string; device: string; value: number };
type Profile = { id: string; label: string; defaults: Record<string, string>; levels: unknown[] };
type Settings = {
  pads: Pad[]; profiles: Profile[]; allowListening: boolean; quietGames: boolean; listenDevice: string; soundVolumeView: string;
  spotifyClientId: string; spotifyDevice: string; plexUrl: string; plexToken: string; plexPlayer: string;
};
type Status = { devices: { id: string; name: string; direction: string }[]; apps: { app: string }[]; midi: string[]; spotify: boolean; redirect: string };

/** Which pads each widget design starts. */
const PAD_KINDS: Record<string, [string, string, string][]> = {
  radio: [['radio', 'Station', 'Stream address (http or https)']],
  soundboard: [['sound', 'Sound', 'Sound file or web address']],
  pads: [['midi', 'MIDI', 'Bytes like B0 07 {value}'], ['osc', 'OSC', 'Address like /mixer/fader1']],
  playlists: [['playlist', 'Spotify playlist', 'spotify:playlist:…']],
  plex_playlists: [['plex_playlist', 'Plex playlist', 'Playlist']],
  routing: [['route', 'App route', 'App, like spotify']],
};

/** What an Audio or Music widget design needs set up on this PC: its pads, profiles, services or listening. */
export function AudioDeckSettings({ face }: { face: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [plexLists, setPlexLists] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    invoke<Settings>('get_audio_deck').then(setSettings).catch((cause) => setError(String(cause)));
    invoke<Status>('audio_deck_status').then(setStatus).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (face === 'plex_playlists' && settings?.plexToken) invoke<{ id: string; name: string }[]>('plex_playlists').then(setPlexLists).catch((cause) => setError(String(cause)));
  }, [face, settings?.plexToken]);
  const signInPlex = () => {
    setSigningIn(true);
    setError(null);
    invoke('plex_sign_in').then(() => invoke<Settings>('get_audio_deck')).then(setSettings).catch((cause) => setError(String(cause))).finally(() => setSigningIn(false));
  };
  if (!settings) return error ? <PanelSection title="Setup"><p className="panel-note">{error}</p></PanelSection> : null;
  const save = (next: Settings) => invoke('save_audio_deck', { settings: next }).then(() => { setSettings(next); setError(null); return true; }).catch((cause) => { setError(String(cause)); return false; });
  const outputs = status?.devices.filter((device) => device.direction === 'output') ?? [];
  const text = (label: string, value: string, onCommit: (value: string) => void, placeholder = '', secret = false) => <div className="panel-field"><span className="clock-settings-label">{label}</span>
    <input key={value} className="panel-input" type={secret ? 'password' : 'text'} defaultValue={value} placeholder={placeholder} onBlur={(event) => { if (event.target.value.trim() !== value) onCommit(event.target.value.trim()); }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
  </div>;
  const kinds = PAD_KINDS[face];
  const note = error ? <p className="panel-note" role="alert">{error}</p> : null;

  if (face === 'profiles') {
    return <PanelSection title="Audio profiles">
      <p className="panel-note">A profile saves every device and app level and the default devices; tapping it on the phone puts them back.</p>
      {settings.profiles.map((profile) => <div key={profile.id} className="panel-field audio-deck-row">
        <input key={profile.label} className="panel-input" defaultValue={profile.label} aria-label="Profile name" onBlur={(event) => save({ ...settings, profiles: settings.profiles.map((p) => p.id === profile.id ? { ...p, label: event.target.value.trim() || p.label } : p) })} />
        <button type="button" className="secondary-button" onClick={() => save({ ...settings, profiles: settings.profiles.filter((p) => p.id !== profile.id) })}>Remove</button>
      </div>)}
      <button type="button" className="secondary-button" onClick={() => invoke<Profile>('capture_audio_profile').then((profile) => save({ ...settings, profiles: [...settings.profiles, { ...profile, label: `Profile ${settings.profiles.length + 1}` }] })).catch((cause) => setError(String(cause)))}>Save current sound as a profile</button>
      {note}
    </PanelSection>;
  }
  if (face === 'listen') {
    return <PanelSection title="Listening">
      <label className="widget-screen-toggle"><input type="checkbox" checked={settings.allowListening} onChange={(event) => save({ ...settings, allowListening: event.target.checked })} /> Let phones listen to this PC’s sound</label>
      <label className="widget-screen-toggle"><input type="checkbox" checked={settings.quietGames} onChange={(event) => save({ ...settings, quietGames: event.target.checked })} /> Do Not Disturb while a game is in front</label>
      <div className="panel-field"><span className="clock-settings-label">Output</span>
        <DeckSelect value={settings.listenDevice} options={[{ value: '', label: 'Default output' }, ...outputs.map((device) => ({ value: device.id, label: device.name }))]} onChange={(value) => save({ ...settings, listenDevice: value })} />
      </div>
      <p className="panel-note">Off until you turn it on. The phone hears what this output plays, over your network.</p>
      {note}
    </PanelSection>;
  }
  if (face === 'queue' || face === 'favorite' || face === 'playlists') {
    return <>
      <PanelSection title="Spotify">
        {text('Client ID', settings.spotifyClientId, (value) => save({ ...settings, spotifyClientId: value }), 'From developer.spotify.com')}
        <button type="button" className="secondary-button" onClick={() => invoke('open_setup_page', { service: 'spotify' }).catch((cause) => setError(String(cause)))}>Open Spotify dashboard</button>
        <p className="panel-note">Make an app at developer.spotify.com with the redirect URI {status?.redirect ?? 'http://127.0.0.1:39421/spotify/callback'}, then paste its Client ID here.</p>
        {status?.spotify
          ? <button type="button" className="secondary-button" onClick={() => invoke('spotify_disconnect').then(() => setStatus({ ...status, spotify: false }))}>Disconnect Spotify</button>
          : <button type="button" className="secondary-button" disabled={!settings.spotifyClientId} onClick={() => invoke('spotify_connect').catch((cause) => setError(String(cause)))}>Connect Spotify</button>}
        {face === 'playlists' ? text('Device id (optional)', settings.spotifyDevice, (value) => save({ ...settings, spotifyDevice: value }), 'Spotify chooses') : null}
        {note}
      </PanelSection>
      {kinds ? <PadList face={face} settings={settings} status={status} save={save} /> : null}
    </>;
  }
  if (face === 'plex_queue' || face === 'plex_playlists') {
    return <>
      <PanelSection title="Plex">
        <button type="button" className="primary-button" disabled={signingIn} onClick={signInPlex}>{signingIn ? 'Waiting for your browser…' : settings.plexToken ? 'Sign in to Plex again' : 'Sign in with Plex'}</button>
        {text('Server', settings.plexUrl, (value) => save({ ...settings, plexUrl: value }), 'http://192.168.1.10:32400')}
        {text('Token', settings.plexToken, (value) => save({ ...settings, plexToken: value }), 'X-Plex-Token', true)}
        {text('Player', settings.plexPlayer, (value) => save({ ...settings, plexPlayer: value }), 'http://127.0.0.1:32500')}
        <p className="panel-note">The player is the Plex app that plays, such as Plexamp, at its own address.</p>
        {note}
      </PanelSection>
      {face === 'plex_playlists' ? <PadList face={face} settings={settings} status={status} save={save} plexLists={plexLists} /> : null}
    </>;
  }
  if (face === 'routing') {
    return <>
      <PanelSection title="App routing">
        <div className="panel-field"><span className="clock-settings-label">SoundVolumeView</span>
          <button type="button" className="secondary-button" onClick={() => open({ filters: [{ name: 'SoundVolumeView', extensions: ['exe'] }] }).then((path) => { if (typeof path === 'string') void save({ ...settings, soundVolumeView: path }); })}>{settings.soundVolumeView ? settings.soundVolumeView.split(/[\\/]/).pop() : 'Choose SoundVolumeView.exe'}</button>
        </div>
        <p className="panel-note">Windows has no public way to send one app to another output; NirSoft’s free SoundVolumeView does it.</p>
        {note}
      </PanelSection>
      <PadList face={face} settings={settings} status={status} save={save} />
    </>;
  }
  if (kinds) return <><PadList face={face} settings={settings} status={status} save={save} />{note ? <PanelSection title="Setup">{note}</PanelSection> : null}</>;
  return null;
}

function PadList({ face, settings, status, save, plexLists = [] }: { face: string; settings: Settings; status: Status | null; save: (next: Settings) => Promise<boolean>; plexLists?: { id: string; name: string }[] }) {
  const kinds = PAD_KINDS[face];
  const mine = settings.pads.filter((pad) => kinds.some(([kind]) => kind === pad.kind));
  const outputs = status?.devices.filter((device) => device.direction === 'output') ?? [];
  const update = (id: string, patch: Partial<Pad>) => save({ ...settings, pads: settings.pads.map((pad) => pad.id === id ? { ...pad, ...patch } : pad) });
  const add = (kind: string, label: string) => {
    const defaults: Partial<Pad> = kind === 'midi' ? { target: 'B0 07 {value}', device: '0', value: 100 } : kind === 'osc' ? { target: '/fader', device: '127.0.0.1:8000', value: 1 }
      : kind === 'radio' || kind === 'sound' ? { value: 80 } : kind === 'route' ? { target: status?.apps[0]?.app ?? 'spotify', device: outputs[0]?.id ?? '' } : kind === 'plex_playlist' ? { target: plexLists[0]?.id ?? '' } : {};
    // A new pad is saved once its target is filled in; empty ones would not pass the PC's check.
    setDraft({ id: `pad-${Date.now().toString(36)}`, kind, label: `${label} ${mine.length + 1}`, target: '', device: '', value: 0, ...defaults });
  };
  const [draft, setDraft] = useState<Pad | null>(null);
  const field = (pad: Pad, commit: (patch: Partial<Pad>) => void) => {
    const input = (key: 'label' | 'target' | 'device', placeholder: string) => <input key={`${key}-${pad[key]}`} className="panel-input" aria-label={placeholder} defaultValue={pad[key]} placeholder={placeholder}
      onBlur={(event) => { if (event.target.value.trim() !== pad[key]) commit({ [key]: event.target.value.trim() }); }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
    const hint = kinds.find(([kind]) => kind === pad.kind)?.[2] ?? '';
    return <div key={pad.id} className="audio-deck-pad">
      {input('label', 'Name')}
      {pad.kind === 'plex_playlist' ? <DeckSelect value={pad.target} options={plexLists.map((list) => ({ value: list.id, label: list.name }))} onChange={(value) => commit({ target: value })} />
        : pad.kind === 'route' ? <DeckSelect value={pad.target} options={[...new Set([pad.target, ...(status?.apps.map((app) => app.app) ?? [])])].filter(Boolean).map((app) => ({ value: app, label: app }))} onChange={(value) => commit({ target: value })} />
        : input('target', hint)}
      {pad.kind === 'sound' && !pad.target.startsWith('http') ? <button type="button" className="secondary-button" onClick={() => open({ filters: [{ name: 'Sounds', extensions: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'wma'] }] }).then((path) => { if (typeof path === 'string') commit({ target: path }); })}>Choose file</button> : null}
      {pad.kind === 'sound' || pad.kind === 'route' ? <DeckSelect value={pad.device} options={[...(pad.kind === 'sound' ? [{ value: '', label: 'Default output' }] : []), ...outputs.map((device) => ({ value: device.id, label: device.name }))]} onChange={(value) => commit({ device: value })} /> : null}
      {pad.kind === 'midi' ? <DeckSelect value={pad.device} options={(status?.midi ?? []).map((name, index) => ({ value: String(index), label: name }))} onChange={(value) => commit({ device: value })} /> : null}
      {pad.kind === 'osc' ? input('device', 'host:port') : null}
      {pad.kind !== 'playlist' && pad.kind !== 'plex_playlist' && pad.kind !== 'route' ? <label className="audio-deck-value">{pad.kind === 'sound' || pad.kind === 'radio' ? 'Volume' : 'Value'}
        <input key={`value-${pad.value}`} className="panel-input" type="number" min={0} max={pad.kind === 'sound' || pad.kind === 'radio' ? 100 : 127} defaultValue={pad.value} onBlur={(event) => { const value = Math.round(Number(event.target.value)); if (Number.isFinite(value) && value !== pad.value) commit({ value }); }} />
      </label> : null}
    </div>;
  };
  return <PanelSection title={kinds.map(([, label]) => label).join(' and ') + ' pads'}>
    {mine.map((pad) => <div key={pad.id}>{field(pad, (patch) => void update(pad.id, patch))}<button type="button" className="secondary-button" onClick={() => void save({ ...settings, pads: settings.pads.filter((p) => p.id !== pad.id) })}>Remove</button></div>)}
    {draft ? <div>{field(draft, (patch) => {
      const next = { ...draft, ...patch };
      setDraft(next);
      if (next.target) void save({ ...settings, pads: [...settings.pads, next] }).then((saved) => { if (saved) setDraft(null); });
    })}<button type="button" className="secondary-button" onClick={() => setDraft(null)}>Cancel</button></div> : null}
    <div className="audio-deck-add">{kinds.map(([kind, label]) => <button key={kind} type="button" className="secondary-button" disabled={!!draft} onClick={() => add(kind, label)}>Add {label}</button>)}</div>
  </PanelSection>;
}
