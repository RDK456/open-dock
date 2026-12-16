import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Prefs = { downloads: boolean; gpu: boolean };

/** Connections: what makes a connected phone flash and buzz. */
export function PhoneAlerts() {
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void invoke<Prefs>("get_phone_alerts").then(setPrefs, () => {}); }, []);
  if (!prefs) return null;
  const change = (next: Prefs) => {
    setError("");
    invoke("set_phone_alerts", { prefs: next }).then(() => setPrefs(next), (cause) => setError(String(cause)));
  };
  const row = (key: keyof Prefs, label: string) => <label className="phone-alert-row">
    <input type="checkbox" checked={prefs[key]} onChange={(event) => change({ ...prefs, [key]: event.target.checked })} />
    {label}
  </label>;
  return <div className="phone-alerts">
    {row("downloads", "When a download finishes")}
    {row("gpu", "When the GPU reaches 85°C (NVIDIA)")}
    <p>To flash your phone when a build or test ends, run this after it:</p>
    <code>curl -X POST -H "x-open-dock: 1" "http://127.0.0.1:39421/alert?level=success&amp;text=Tests+passed"</code>
    <p>Use <code>level=error</code> for a red flash.</p>
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
