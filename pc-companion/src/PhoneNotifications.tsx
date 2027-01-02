import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { own } from "./i18n/translate";

type Note = { key: string; app: string; title: string; text: string; canReply: boolean };

/** Connections: what the phone forwarded, newest first, with a reply box where the phone's app takes replies. */
export function PhoneNotifications() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  useEffect(() => {
    const load = () => void invoke<Note[]>("phone_notifications").then(setNotes, () => {});
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, []);

  const send = (key: string) => {
    const text = drafts[key]?.trim();
    if (!text) return;
    invoke("phone_reply", { key, text }).then(
      () => { setDrafts((all) => ({ ...all, [key]: "" })); setMessage("Sent to your phone."); },
      (error) => setMessage(String(error)),
    );
  };

  if (!notes.length) return <p className="webdav-log-empty">Nothing yet. Turn on Settings, Connection, Notifications on PC in the phone app.</p>;
  return <div className="phone-notes">
    {notes.map((note) => <article key={note.key} className="phone-note">
      <small>{note.app}</small>
      <strong>{own(note.title)}</strong>
      <p>{own(note.text)}</p>
      {note.canReply ? <form onSubmit={(event) => { event.preventDefault(); send(note.key); }}>
        <input value={drafts[note.key] ?? ""} onChange={(event) => setDrafts((all) => ({ ...all, [note.key]: event.target.value }))} placeholder="Reply" aria-label={`Reply to ${note.title || note.app}`} />
        <button type="submit" className="secondary-button">Send</button>
      </form> : null}
    </article>)}
    <p role="status">{message}</p>
    <button type="button" className="secondary-button" onClick={() => void invoke("clear_phone_notifications").then(() => setNotes([]))}>Clear</button>
  </div>;
}
