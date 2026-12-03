import { useSyncExternalStore } from 'react';
import Storage from 'expo-sqlite/kv-store';

// What the PC's services (GitHub, Docker, Home Assistant, OBS, ...) last reported, for their info tiles. Kept outside
// the connection context so an update redraws only the tiles of that service. Pushed notifications are kept here too,
// on this phone, until cleared.
export type ServiceData = Record<string, any>;
export type Note = { title: string; text: string; level: string; at: number };

let services: Record<string, ServiceData | undefined> = {};
const NOTES_KEY = 'opendock.notes';
let notes: Note[] = (() => { try { const saved = Storage.getItemSync(NOTES_KEY); return saved ? (JSON.parse(saved) as Note[]).slice(0, 50) : []; } catch { return []; } })();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const isObject = (value: unknown): value is ServiceData => !!value && typeof value === 'object' && !Array.isArray(value);
const saveNotes = () => { try { Storage.setItemSync(NOTES_KEY, JSON.stringify(notes)); } catch { /* kept until the app closes */ } };

/** Called by the connection for "services" (everything) and "service" (one face) messages. */
export function receiveServices(message: { type?: string; services?: unknown; id?: unknown; data?: unknown }) {
  if (message.type === 'services' && isObject(message.services)) {
    services = Object.fromEntries(Object.entries(message.services).filter(([, data]) => isObject(data)));
  } else if (message.type === 'service' && typeof message.id === 'string') {
    if (message.id === 'notify') {
      const note = message.data as Partial<Note> | null;
      if (!note || typeof note.at !== 'number') return;
      notes = [{ title: String(note.title ?? '').slice(0, 200), text: String(note.text ?? '').slice(0, 2000), level: String(note.level ?? 'info'), at: note.at }, ...notes].slice(0, 50);
      saveNotes();
    } else {
      services = { ...services, [message.id]: isObject(message.data) ? message.data : undefined };
    }
  } else return;
  changed();
}

export function clearServices() { services = {}; changed(); }
export function clearNotes() { notes = []; saveNotes(); changed(); }

export const useService = (face: string) => useSyncExternalStore(subscribe, () => services[face]);
export const useNotes = () => useSyncExternalStore(subscribe, () => notes);

type Send = (message: Record<string, unknown>) => void;
let sender: Send | null = null;
/** Called by the connection: `send` once it's ready, null when it closes. */
export function setServiceSender(send: Send | null) { sender = send; }

/** A tile's button. The PC runs it only for a tile with "Allow control" on; false when the phone isn't connected. */
export function sendServiceAction(face: string, action: string, id?: string, value?: number): boolean {
  if (!sender) return false;
  sender({ type: 'service_action', face, action, ...(id === undefined ? {} : { id }), ...(value === undefined ? {} : { value }) });
  return true;
}
