import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

// Connections: the PC-side integrations behind the phone's service tiles. Each is off until turned on here;
// keys and passwords are saved on this PC (services.json) and only sent to the service they belong to.

type Value = string | number | boolean | Value[] | { [key: string]: Value };
type Settings = Record<string, Value>;
type Config = Record<string, Settings>;

const SERVICES: [string, string, string][] = [
  ['github', 'GitHub', 'Pull requests, reviews, notifications and workflows through the GitHub CLI (gh) signed in on this PC.'],
  ['githubStars', 'GitHub stars', 'Star counts of public repositories, read from api.github.com without a sign-in.'],
  ['docker', 'Docker', 'Containers from the docker (or podman) command on this PC.'],
  ['dev', 'Dev servers and git', 'Dev servers listening on this PC, and the repository folders you type into a Dev tile.'],
  ['homeAssistant', 'Home Assistant', 'Entity states and toggles. Use a long-lived access token from your Home Assistant profile.'],
  ['mqtt', 'MQTT', 'Values from topics you subscribe to, and buttons that publish. {value} in a slider payload is replaced by the number.'],
  ['klipper', 'Klipper printers', 'Print progress from Moonraker. The API key is only needed if Moonraker asks for one.'],
  ['bambu', 'Bambu Lab printers', 'Print progress over LAN mode MQTT with the printer’s access code. Fingerprint pins its certificate (SHA-256, hex); leave it empty to pin the first one seen.'],
  ['obs', 'OBS', 'Scenes, sources, mixer, recording and streaming through OBS’s WebSocket server (Tools › WebSocket Server Settings).'],
  ['steam', 'Steam', 'Installed games are read from this PC. Friends need a Steam Web API key and your SteamID64.'],
  ['discord', 'Discord', 'Voice status and controls over Discord’s local RPC. Needs a Discord application’s client ID and secret; Discord asks you to allow it once.'],
  ['slack', 'Slack', 'Unread mentions and direct messages, with a user token (xoxp-) that has search:read.'],
  ['feeds', 'RSS and Atom feeds', 'Headlines from the feeds you list. The phone can ask this PC to open a story.'],
  ['immich', 'Immich photo frame', 'Photos from your Immich server, from an album (its id) or the whole library.'],
  ['cameras', 'Cameras', 'RTSP streams (needs ffmpeg) or http(s) JPEG snapshot addresses.'],
  ['notify', 'Notifications', 'Lets scripts on this PC send notes to the phone’s Notifications tile.'],
];

/** An empty item for each list, since a list with nothing in it has nothing to copy. */
const ITEMS: Record<string, Record<string, Settings>> = {
  klipper: { printers: { name: '', host: '', port: 7125, apiKey: '' } },
  bambu: { printers: { name: '', host: '', serial: '', accessCode: '', fingerprint: '' } },
  mqtt: { subscriptions: { key: '', topic: '', field: '', title: '', unit: '' }, actions: { id: '', name: '', kind: 'button', topic: '', payload: '', payloadOff: '', stateKey: '', min: 0, max: 100, qos: 0, retain: false } },
  feeds: { feeds: { name: '', url: '', category: '' } },
  cameras: { cameras: { name: '', url: '' } },
};

/** Services whose key or app is made on an official page, with that button's words. */
const PAGES: Record<string, string> = { github: 'Get GitHub CLI', docker: 'Get Docker', steam: 'Get Web API key', discord: 'Create Discord app', slack: 'Create Slack app', homeAssistant: 'Get access token' };

const SECRET = /token|secret|password|apikey|accesscode/i;
const label = (key: string) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (first) => first.toUpperCase()).replace(/\bUrl\b/, 'URL').replace(/\bId\b/, 'ID').replace(/\bApi\b/, 'API');

function Field({ name, value, onChange }: { name: string; value: Value; onChange: (value: Value) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  if (typeof value === 'boolean') return <label className="panel-field service-check"><input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} /> {label(name)}</label>;
  const commit = () => { const next = typeof value === 'number' ? Number(text) || 0 : text.trim(); if (next !== value) onChange(next); };
  return <label className="panel-field"><span className="clock-settings-label">{label(name)}</span>
    <input className="panel-input" type={SECRET.test(name) ? 'password' : typeof value === 'number' ? 'number' : 'text'} autoComplete="off" spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') commit(); }} />
  </label>;
}

function Fields({ service, settings, onChange }: { service: string; settings: Settings; onChange: (settings: Settings) => void }) {
  return <>{Object.entries(settings).map(([key, value]) => {
    if (key === 'enabled') return null;
    if (Array.isArray(value)) {
      const blank = ITEMS[service]?.[key];
      return <div key={key} className="service-list"><span className="clock-settings-label">{label(key)}</span>
        {value.map((item, index) => <div key={index} className="service-item">
          <Fields service={service} settings={item as Settings} onChange={(next) => onChange({ ...settings, [key]: value.map((old, at) => (at === index ? next : old)) })} />
          <button type="button" className="secondary-button" onClick={() => onChange({ ...settings, [key]: value.filter((_, at) => at !== index) })}>Remove</button>
        </div>)}
        {blank ? <button type="button" className="secondary-button" onClick={() => onChange({ ...settings, [key]: [...value, { ...blank }] })}>Add</button> : null}
      </div>;
    }
    if (typeof value === 'object') return null;
    return <Field key={key} name={key} value={value} onChange={(next) => onChange({ ...settings, [key]: next })} />;
  })}</>;
}

export function ServicesSettings() {
  const [config, setConfig] = useState<Config | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [found, setFound] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  useEffect(() => { void invoke<{ service: string; note: string }[]>('detect_services').then((list) => setFound(Object.fromEntries(list.map((item) => [item.service, item.note])))).catch(() => {}); }, []);
  useEffect(() => { void invoke<Config>('get_services_config').then(setConfig).catch((failure) => setError(String(failure))); }, []);
  useEffect(() => { if (open === 'notify' && !key) void invoke<string | null>('notify_key').then((value) => setKey(value ?? '')).catch(() => {}); }, [open, key]);
  if (!config) return error ? <p className="setting-error" role="alert">{error}</p> : null;
  const save = async (service: string, settings: Settings) => {
    const next = { ...config, [service]: settings };
    setConfig(next);
    setError('');
    try { await invoke('set_services_config', { config: next }); } catch (failure) { setError(String(failure)); }
  };
  /** Takes this PC's sign-in for each service, one after the other so their saves don't cross. */
  const connect = async (services: string[]) => {
    setError('');
    for (const service of services) {
      try {
        const note = await invoke<string>('connect_service', { service });
        setNotes((before) => ({ ...before, [service]: note }));
      } catch (failure) { setError(String(failure)); }
    }
    await invoke<Config>('get_services_config').then(setConfig).catch((failure) => setError(String(failure)));
  };
  const waiting = Object.keys(found).filter((service) => config[service]?.enabled !== true);
  return <>
    {waiting.length ? <section className="device-navigation-setting">
      <div className="device-navigation-copy"><h2>Found on this PC</h2><p>{waiting.map((service) => SERVICES.find(([id]) => id === service)?.[1]).join(', ')}. Connects with the sign-ins already here.</p></div>
      <button type="button" className="primary-button" onClick={() => void connect(waiting)}>Connect all</button>
    </section> : null}
    {SERVICES.map(([service, title, about]) => {
      const settings = config[service] ?? { enabled: false };
      const enabled = settings.enabled === true;
      const hasFields = Object.keys(settings).some((name) => name !== 'enabled');
      return <section key={service} className="device-navigation-setting service-row">
        <div className="device-navigation-copy"><h2>{title}</h2><p>{about}</p>{notes[service] || found[service] ? <p role="status"><strong>{notes[service] ?? found[service]}</strong></p> : null}</div>
        <div className="service-actions">
          {found[service] && !enabled ? <button type="button" className="primary-button" onClick={() => void connect([service])}>Connect</button> : null}
          {PAGES[service] && !found[service] ? <button type="button" className="secondary-button" onClick={() => void invoke('open_setup_page', { service }).catch((failure) => setError(String(failure)))}>{PAGES[service]}</button> : null}
          {service === 'steam' && found.steam && !settings.apiKey ? <button type="button" className="secondary-button" onClick={() => void invoke('open_setup_page', { service }).catch((failure) => setError(String(failure)))}>{PAGES.steam}</button> : null}
          {hasFields || service === 'notify' ? <button type="button" className="secondary-button" aria-expanded={open === service} onClick={() => setOpen(open === service ? null : service)}>{open === service ? 'Done' : 'Set up'}</button> : null}
          <button className={`setting-switch ${enabled ? 'enabled' : ''}`} type="button" role="switch" aria-checked={enabled} aria-label={title} onClick={() => void save(service, { ...settings, enabled: !enabled })}><span /></button>
        </div>
        {open === service ? <div className="service-fields">
          <Fields service={service} settings={settings} onChange={(next) => void save(service, next)} />
          {service === 'notify' && key ? <p className="panel-note">From this PC: <code>{`curl -X POST http://127.0.0.1:39421/notify -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" -d "{\\"title\\":\\"Build\\",\\"text\\":\\"Done\\",\\"level\\":\\"success\\"}"`}</code> Keep the key private.</p> : null}
        </div> : null}
      </section>;
    })}
    {error ? <p className="setting-error" role="alert">{error}</p> : null}
  </>;
}
