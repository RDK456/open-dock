import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Circle, Square } from 'lucide-react';

/** One key press, click or wheel turn, `wait` ms after the one before it (src-tauri/src/macros.rs). */
export type MacroEvent = { kind: 'key'; wait: number; code: number; extended: boolean; down: boolean } | { kind: 'click'; wait: number; button: 'left' | 'right' | 'middle'; x: number; y: number; down: boolean } | { kind: 'wheel'; wait: number; x: number; y: number; turn: number };
export type MacroAction = { type: 'macro'; events: MacroEvent[]; allowOnPc: boolean };

function summary(events: MacroEvent[]) {
  const keys = events.filter((event) => event.kind === 'key' && event.down).length;
  const clicks = events.filter((event) => event.kind === 'click' && event.down).length;
  const seconds = events.reduce((total, event) => total + event.wait, 0) / 1000;
  return `${keys} key ${keys === 1 ? 'press' : 'presses'}, ${clicks} ${clicks === 1 ? 'click' : 'clicks'}, ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
}

/** Records keys and clicks on this PC for a key to play back. */
export function MacroEditor({ action, disabled, canRecord, onChange }: { action: MacroAction; disabled: boolean; canRecord: boolean; onChange: (action: MacroAction) => void }) {
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const recording = count !== null;

  async function start() {
    setError('');
    try { await invoke('macro_start'); setCount(0); } catch (cause) { setError(String(cause)); }
  }
  async function stop() {
    setCount(null);
    const events = await invoke<MacroEvent[]>('macro_stop');
    if (events.length) onChange({ type: 'macro', events, allowOnPc: true });
    else setError('Nothing was recorded. Press Record, then use another window.');
  }

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => void invoke<number | null>('macro_progress').then((next) => (next === null ? void stop() : setCount(next))), 400);
    return () => clearInterval(timer);
    // `stop` only reads the latest recording, so the first render's copy is the right one.
  }, [recording]);
  // Leaving the editor must never leave a recording running.
  useEffect(() => () => { void invoke('macro_stop'); }, []);

  if (!canRecord) return <p className="panel-note">Recording macros works on Windows only.</p>;
  return <>
    <button type="button" className={recording ? 'primary-button' : 'secondary-button'} disabled={disabled && !recording} onClick={() => void (recording ? stop() : start())}>
      {recording ? <><Square size={13} /> Stop ({count} recorded)</> : <><Circle size={13} /> {action.events.length ? 'Record again' : 'Record'}</>}
    </button>
    <p className="panel-note" role="status">{recording ? 'Recording keys and clicks in other windows. Come back here to stop.' : action.events.length ? `${summary(action.events)}. Press the key again while it plays to stop it.` : 'Press Record, do the steps in any window, then come back and press Stop.'}</p>
    {recording ? null : <p className="panel-note">Don’t type passwords while recording: they would be saved in your deck.</p>}
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {action.events.length && !action.allowOnPc ? <label className="widget-screen-toggle"><input type="checkbox" checked={false} disabled={disabled} onChange={() => onChange({ ...action, allowOnPc: true })} /> Allow this macro on this PC (it came from a shared file)</label> : null}
  </>;
}
