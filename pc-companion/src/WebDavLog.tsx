import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

type Event = { time: number; from: string; method: string; path: string; status: number; count: number };

function describe({ method, status }: Event) {
  if (status === 401) return 'Refused: wrong username or password';
  if (status === 412) return 'Upload refused: another device saved first';
  if (status === 404) return 'Looked for a file that is not there yet';
  if (status === 304) return 'Checked: no changes';
  if (method === 'PUT' && status === 201) return 'Uploaded';
  if (method === 'GET' && status === 200) return 'Downloaded';
  if (method === 'HEAD' && status === 200) return 'Checked for changes';
  if (method === 'MKCOL' && status === 201) return 'Created a folder';
  return `${method}, answered ${status || 'nothing'}`;
}

const saved = (key: string) => localStorage.getItem(`open-dock.webdav.${key}`) ?? '';

/** Connections › what the WebDAV server on the phone has been doing, read from the phone every few seconds. */
export function WebDavLog() {
  const [login, setLogin] = useState(() => ({ address: saved('address'), password: saved('password') }));
  const [draft, setDraft] = useState(login);
  const [events, setEvents] = useState<Event[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!login.address || !login.password) return;
    let live = true;
    let timer = 0;
    const read = async () => {
      try {
        const list = JSON.parse(await invoke<string>('webdav_log', login)) as Event[];
        if (live) { setEvents(list); setError(''); }
      } catch (failure) {
        if (live) setError(String(failure));
      }
      if (live) timer = window.setTimeout(() => void read(), 5000);
    };
    void read();
    return () => { live = false; window.clearTimeout(timer); };
  }, [login]);
  const connect = (event: React.FormEvent) => {
    event.preventDefault();
    localStorage.setItem('open-dock.webdav.address', draft.address.trim());
    localStorage.setItem('open-dock.webdav.password', draft.password.trim());
    setEvents(null);
    setError('');
    setLogin({ address: draft.address.trim(), password: draft.password.trim() });
  };
  return <section className="device-navigation-setting" style={{ display: 'block' }}>
    <div className="device-navigation-copy"><h2>Activity</h2><p>Who synced, what they did and when. Copy the address and password from Open Dock on your phone: Settings › WebDAV.</p></div>
    <form onSubmit={connect} style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
      <input className="panel-input" style={{ flex: 2, minWidth: 200 }} placeholder="http://192.168.1.20:39480" aria-label="WebDAV address" value={draft.address} onChange={(event) => setDraft({ ...draft, address: event.target.value })} />
      <input className="panel-input" style={{ flex: 1, minWidth: 140 }} type="password" placeholder="Password" aria-label="WebDAV password" value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} />
      <button className="secondary-button" type="submit">Show activity</button>
    </form>
    {error ? <p className="setting-error" role="alert">{error}</p> : null}
    {events?.length === 0 ? <p className="panel-note">Connected. Nothing has synced since the server started.</p> : null}
    {events?.length ? <ul style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, maxHeight: 320, overflowY: 'auto' }}>
      {events.map((event) => <li key={`${event.from} ${event.method} ${event.path} ${event.status} ${event.time}`} className="panel-note" style={{ display: 'flex', gap: 10, padding: '6px 0' }}>
        <time style={{ minWidth: 76, fontVariantNumeric: 'tabular-nums' }}>{new Date(event.time).toLocaleTimeString()}</time>
        <span style={{ flex: 1 }}>{describe(event)}{event.count > 1 ? ` (${event.count} times)` : ''}<br /><small>{event.from} {event.path}</small></span>
      </li>)}
    </ul> : null}
  </section>;
}
