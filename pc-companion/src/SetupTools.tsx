import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type KeyUse = { label: string; page: string; presses: number };

/** Settings: back up or restore every deck, and see which keys are never pressed. */
export function SetupTools() {
  const [message, setMessage] = useState("");
  const [keys, setKeys] = useState<KeyUse[] | null>(null);
  const run = (command: string, done: string) => {
    setMessage("");
    invoke<boolean>(command).then((ok) => { if (ok) setMessage(done); }, (error) => setMessage(String(error)));
  };
  return <div className="setup-tools">
    <div className="setup-tools-row">
      <button type="button" className="secondary-button" onClick={() => run("backup_setup", "Backup saved.")}>Back up decks…</button>
      <button type="button" className="secondary-button" onClick={() => { if (window.confirm("Replace the decks on this PC with the ones in a backup? Open Dock restarts afterwards.")) run("restore_setup", "Restored."); }}>Restore…</button>
      <button type="button" className="secondary-button" aria-expanded={keys !== null} onClick={() => keys ? setKeys(null) : void invoke<KeyUse[]>("key_usage").then(setKeys)}>Key usage</button>
    </div>
    {message ? <p role="status">{message}</p> : null}
    {keys ? (keys.length ? <ul className="key-usage">
      {keys.map((key, index) => <li key={index}>
        <span>{key.label}<small>{key.page}</small></span>
        <i style={{ width: `${(key.presses / Math.max(1, keys[keys.length - 1].presses)) * 100}%` }} aria-hidden="true" />
        <b>{key.presses ? `${key.presses} ${key.presses === 1 ? "press" : "presses"}` : "Never"}</b>
      </li>)}
    </ul> : <p>No keys on your decks yet.</p>) : null}
  </div>;
}
