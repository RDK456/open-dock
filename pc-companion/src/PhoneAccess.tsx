import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { QRCodeSVG } from "qrcode.react";

type Pc = { host: string; deviceName: string; port: number };

/** Settings › Phones: a media-only pairing code for guests, and what phones did lately. */
export function PhoneAccess({ pc }: { pc: Pc | null }) {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [log, setLog] = useState<string[] | null>(null);
  useEffect(() => { void invoke<string | null>("guest_key").then(setKey, () => {}); }, []);
  const set = (on: boolean) => {
    setError("");
    invoke<string | null>("set_guest_access", { on }).then(setKey, (cause) => setError(String(cause)));
  };
  return <div className="phone-access">
    <p>A guest phone gets play, skip and volume. Nothing else on this PC.</p>
    <div className="setup-tools-row">
      <button type="button" className="secondary-button" onClick={() => set(!key)}>{key ? "Turn off guest access" : "Make a guest code"}</button>
      <button type="button" className="secondary-button" aria-expanded={log !== null} onClick={() => log ? setLog(null) : void invoke<string[]>("phone_actions").then(setLog)}>Phone activity</button>
    </div>
    {key && pc ? <div className="guest-qr"><QRCodeSVG value={JSON.stringify({ type: "open-dock-pair", version: 1, transport: "wifi", host: pc.host, deviceName: pc.deviceName, port: pc.port, token: key })} size={176} marginSize={2} aria-label="Guest pairing QR code" /></div> : null}
    {error ? <p role="alert">{error}</p> : null}
    {log ? (log.length ? <ul className="phone-log">{log.map((line, index) => {
      const [at, who, what] = line.split("\t");
      return <li key={index}><time>{new Date(Number(at) * 1000).toLocaleString()}</time><span>{who}</span><b>{what}</b></li>;
    })}</ul> : <p>No phone has pressed anything yet.</p>) : null}
  </div>;
}
