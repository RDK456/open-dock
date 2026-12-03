import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

// Settings › Productivity: what the phone's productivity tiles may run on this PC. Everything here stays on the PC;
// the phone only sees names and runs them by id (src-tauri/src/productivity/mod.rs).

type Config = { allowPower: boolean; allowEndApps: boolean; [key: string]: unknown };

const EXAMPLE = {
  calendars: [{ name: 'Work', url: 'https://calendar.google.com/calendar/ical/…/basic.ics', color: '#2b82ff' }],
  actions: [
    { id: 'build', label: 'Build', kind: 'task', target: 'cargo', args: 'build', cwd: 'C:\\code\\app' },
    { id: 'web', label: 'Web dev server', kind: 'server', target: 'npm', args: 'run dev', cwd: 'C:\\code\\site' },
    { id: 'spooler', label: 'Print spooler', kind: 'service', target: 'Spooler' },
    { id: 'sig', label: 'Signature', kind: 'snippet', target: 'Best regards,\nSam' },
    { id: 'app', label: 'App repo', kind: 'project', target: 'C:\\code\\app', args: 'code' },
    { id: 'left', label: 'Editor left', kind: 'layout', target: 'code', place: 'left' },
    { id: '4k', label: '4K 60 Hz', kind: 'display', target: '\\\\.\\DISPLAY1', mode: { width: 3840, height: 2160, hz: 60 } },
    { id: 'mute', label: 'Teams mute', kind: 'keys', target: 'CTRL+SHIFT+M' },
    { id: 'deep', label: 'Deep work', kind: 'focus', steps: ['left', 'web'] },
  ],
  computers: [{ name: 'Media PC', mac: 'AA:BB:CC:DD:EE:FF', broadcast: '' }],
  rules: [{ id: 'zoom', name: 'Meeting page', when: 'app-in-front', match: 'zoom|teams', then: 'page', page: '<page id>' }],
  html: [{ id: 'status', name: 'Status board', html: '<body style="color:#888"><h3 id=v></h3><script>addEventListener("opendock",()=>v.textContent=JSON.stringify(opendock.values))</script>' }],
};

export function ProductivitySetting() {
  const [config, setConfig] = useState<Config | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [key, setKey] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void invoke<Config>('get_productivity_config').then((loaded) => { setConfig(loaded); const { allowPower: _p, allowEndApps: _e, ...rest } = loaded; setText(JSON.stringify(rest, null, 2)); }).catch((failure) => setError(String(failure)));
  }, []);
  const save = async (next: Config) => {
    setError('');
    setSaved(false);
    try { await invoke('set_productivity_config', { config: next }); setConfig(next); setSaved(true); } catch (failure) { setError(String(failure)); }
  };
  const saveText = () => {
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(text || '{}') as Record<string, unknown>; } catch (failure) { setError(`Not valid JSON: ${String(failure)}`); return; }
    if (config) void save({ ...parsed, allowPower: config.allowPower, allowEndApps: config.allowEndApps });
  };
  if (!config) return error ? <p className="setting-error" role="alert">{error}</p> : null;
  const toggle = (name: 'allowPower' | 'allowEndApps', title: string, detail: string) => <section className="device-navigation-setting setting-nested">
    <div className="device-navigation-copy"><h2>{title}</h2><p>{detail}</p></div>
    <button className={`setting-switch ${config[name] ? 'enabled' : ''}`} type="button" role="switch" aria-checked={config[name]} aria-label={title} onClick={() => void save({ ...config, [name]: !config[name] })}><span /></button>
  </section>;
  return <>
    <section className="device-navigation-setting">
      <div className="device-navigation-copy"><h2>Productivity tiles</h2><p>Calendars, tasks, dev servers, services, snippets, projects, window layouts, display, focus and meeting profiles, computers to wake, rules and custom HTML for the phone’s productivity tiles. Commands, addresses and snippet text stay on this PC.</p></div>
      <button className="secondary-button" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Edit'}</button>
    </section>
    {toggle('allowPower', 'Power controls', 'The Power tile can sleep, restart and shut down this PC. Each needs a long hold on the phone.')}
    {toggle('allowEndApps', 'End apps from the phone', 'The Top processes tile can end an app (all of its processes) with a long hold.')}
    {open ? <section className="device-navigation-setting setting-nested" style={{ display: 'block' }}>
      <textarea className="panel-input" style={{ width: '100%', minHeight: 260, fontFamily: 'monospace', fontSize: 12, boxSizing: 'border-box' }} spellCheck={false} value={text} onChange={(event) => { setText(event.target.value); setSaved(false); }} aria-label="Productivity settings (JSON)" />
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <button className="secondary-button" type="button" onClick={saveText}>Save</button>
        <button className="secondary-button" type="button" onClick={() => setText(JSON.stringify(EXAMPLE, null, 2))}>Fill in an example</button>
        <button className="secondary-button" type="button" onClick={() => void invoke<string | null>('productivity_push_key').then((value) => setKey(value ?? ''))}>Show the push key</button>
        {saved ? <span role="status">Saved</span> : null}
      </div>
      <p className="panel-note">Action kinds: task, server, script, service, snippet, project, layout (place: left, right, top, bottom, center, max), display, keys, app, url, focus and meeting (steps: other ids). Rules: when is app-in-front, process-running, time, cpu-above, idle, push, calendar-event or calendar-soon; then is page or push.</p>
      {key ? <p className="panel-note">Push values with <code>curl -X POST -H "Authorization: Bearer {key}" -d 42 http://&lt;this PC&gt;:39421/push/my.value</code>; <code>GET /push</code> lists them and <code>DELETE /push/&lt;key&gt;</code> removes one.</p> : null}
    </section> : null}
    {error ? <p className="setting-error" role="alert">{error}</p> : null}
  </>;
}
