// What the PC sends the Audio and Music widgets, read field by field so nothing unexpected reaches the screen.
// Checked by scripts/check-audio-state.ts.
export type Device = { id: string; name: string; direction: 'output' | 'input'; volume: number; muted: boolean; peak: number; channels?: [number, number]; defaultFor: number[] };
export type App = { app: string; volume: number; muted: boolean; peak: number; active: boolean };
export type Pad = { id: string; kind: string; label: string; playing: boolean };
export type AudioState = {
  available: boolean; devices: Device[]; apps: App[]; pads: Pad[]; profiles: { id: string; label: string }[];
  ducking: number | null; sleep: { player: string; at: number }[]; micsToUnmute: number; allowListening: boolean;
  player: string | null; shuffle: boolean | null; repeat: 'none' | 'track' | 'list' | null; routing: boolean;
};
export type Track = { id: string; name: string; artist?: string; image?: string };
export type Service = { connected: boolean; error?: string; playing?: boolean; current: Track | null; queue: Track[] };

export const num = (value: unknown, max = 100) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : 0;
export const str = (value: unknown, max = 200) => typeof value === 'string' ? value.slice(0, max) : '';

/** Reads what the PC sent, keeping only the fields the widgets draw. */
export function readAudioState(raw: Record<string, unknown>): AudioState {
  const list = (value: unknown) => Array.isArray(value) ? value.slice(0, 64).filter((item) => item && typeof item === 'object') as Record<string, unknown>[] : [];
  return {
    available: raw.available === true,
    devices: list(raw.devices).map((d) => ({ id: str(d.id, 512), name: str(d.name, 120), direction: d.direction === 'input' ? 'input' : 'output', volume: num(d.volume), muted: d.muted === true, peak: num(d.peak, 1), channels: Array.isArray(d.channels) && d.channels.length === 2 ? [num(d.channels[0]), num(d.channels[1])] : undefined, defaultFor: Array.isArray(d.defaultFor) ? d.defaultFor.filter((r): r is number => typeof r === 'number') : [] })),
    apps: list(raw.apps).map((a) => ({ app: str(a.app, 64), volume: num(a.volume), muted: a.muted === true, peak: num(a.peak, 1), active: a.active === true })),
    pads: list(raw.pads).map((p) => ({ id: str(p.id, 64), kind: str(p.kind, 24), label: str(p.label, 60), playing: p.playing === true })),
    profiles: list(raw.profiles).map((p) => ({ id: str(p.id, 64), label: str(p.label, 60) })),
    ducking: typeof raw.ducking === 'number' ? num(raw.ducking) : null,
    sleep: list(raw.sleep).map((s) => ({ player: str(s.player, 256), at: num(s.at, Number.MAX_SAFE_INTEGER) })),
    micsToUnmute: num(raw.micsToUnmute, 64),
    allowListening: raw.allowListening === true,
    player: typeof raw.player === 'string' ? raw.player.slice(0, 256) : null,
    shuffle: typeof raw.shuffle === 'boolean' ? raw.shuffle : null,
    repeat: raw.repeat === 'none' || raw.repeat === 'track' || raw.repeat === 'list' ? raw.repeat : null,
    routing: raw.routing === true,
  };
}

export function readService(raw: Record<string, unknown> | null): Service {
  const track = (value: unknown): Track | null => {
    if (!value || typeof value !== 'object') return null;
    const t = value as Record<string, unknown>;
    const image = str(t.image, 200);
    return typeof t.id === 'string' ? { id: t.id.slice(0, 128), name: str(t.name), artist: str(t.artist) || undefined, image: image.startsWith('https://i.scdn.co/image/') ? image : undefined } : null;
  };
  if (!raw) return { connected: false, error: 'The PC did not answer', current: null, queue: [] };
  return { connected: raw.connected === true, error: str(raw.error) || undefined, playing: raw.playing === true, current: track(raw.current), queue: Array.isArray(raw.queue) ? raw.queue.slice(0, 30).map(track).filter((t): t is Track => !!t) : [] };
}
