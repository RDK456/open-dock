import { DeckSelect } from './DeckSelect';
import { PanelSection } from './SettingsPanel';
import { ColorField } from './clock-faces/ClockSettings';

/** Slider designs; phone-app/src/slider-widget.tsx draws them and lib.rs SLIDER_LOOKS lists the same ids. */
export const SLIDER_LOOKS: [string, string, string][] = [
  ['bar', 'Bar', 'A thin track with a knob'],
  ['pill', 'Pill', 'One wide capsule that fills up'],
  ['vertical', 'Tower', 'A tall capsule that fills from the bottom'],
  ['ring', 'Ring', 'A round gauge; drag up or down to turn it'],
  ['notch', 'Meter', 'Ten blocks that light up'],
  ['knob', 'Knob', 'A hi-fi knob with tick marks; drag to turn it'],
  ['wave', 'Wave', 'A waveform that lights up to the level'],
  ['big', 'Big number', 'A huge level over a rising fill; drag up or down'],
  ['led', 'Lamps', 'A ring of lamps around the level'],
  ['stepper', 'Buttons', 'Only − and +, so nothing changes by accident'],
];

/** Window switcher and Claude Code designs; the phone draws them and lib.rs WINDOWS_FACES / CLAUDE_FACES list the same ids. */
export const WIDGET_DESIGNS: Record<'windows' | 'claude' | 'audio' | 'music', [string, string, string][]> = {
  windows: [['grid', 'Grid', 'App icons in rows'], ['list', 'List', 'Icons with window titles'], ['dock', 'Dock', 'One row of icons that grow when pressed']],
  claude: [
    ['cards', 'Cards', 'A card per session with model, context left and tokens, under a strip of your plan usage'],
    ['compact', 'Compact', 'One line per session with a glowing status dot; requests open up'],
    ['grid', 'Grid', 'Sessions side by side as tiles, each with its context bar'],
    ['overview', 'Overview', 'Plan usage bars over the session lines'],
    ['usage', 'Usage', 'Your plan limits as rings, with reset time, what is left and pace'],
    ['ring', 'Ring', 'One big ring for the 5-hour limit, weekly below'],
    ['agents', 'AI sessions', 'Claude, Codex, Cursor, OpenCode, Pi, Grok and Antigravity sessions in one list'],
    ['quotas', 'AI quotas', 'Every provider’s limits as bars, with the 30-day cost when CodexBar is on'],
    ['quota-ring', 'Quota ring', 'One ring per provider for its tightest limit'],
    ['llama', 'llama-swap', 'Loaded models, speed, today’s tokens and requests in flight'],
  ],
  // lib.rs AUDIO_FACES and MUSIC_FACES list the same ids; phone-app/src/audio-widgets.tsx draws them.
  audio: [
    ['mixer', 'Application mixer', 'Every app playing sound, with its volume, mute and level'],
    ['devices', 'Device volume', 'Every speaker and microphone, with volume, mute and level'],
    ['balance', 'Channel balance', 'Left and right of an output; tap its name for the next one'],
    ['meters', 'Level meters', 'Live levels of every speaker and microphone'],
    ['spectrum', 'Spectrum bars', 'What this PC plays, as bars with falling peaks'],
    ['sphere', 'Sound sphere', 'A turning ball of dots that swells with the music'],
    ['halo', 'Halo', 'Bars burst out around the album cover'],
    ['dots', 'Dot matrix', 'Columns of lit dots, like an old hi-fi'],
    ['ribbon', 'Ribbon', 'A smooth, mirrored wave of sound'],
    ['panic', 'Emergency mute', 'Mutes every speaker and microphone at once'],
    ['mics_off', 'Mics off, camera off', 'Mutes every microphone and stops the OBS virtual camera'],
    ['microphone', 'Microphone', 'Gain, mute, level and hold to talk'],
    ['outputs', 'Output picker', 'Switch speakers, headphones or HDMI'],
    ['inputs', 'Input picker', 'Choose the default microphone'],
    ['profiles', 'Audio profiles', 'Put saved levels and default devices back with one tap'],
    ['ducking', 'Ducking', 'Lowers app sound while your microphone hears you'],
    ['routing', 'App routing', 'Send an app to another output'],
    ['listen', 'Listen to PC', 'Hear this PC’s sound on the phone'],
  ],
  music: [
    ['modes', 'Shuffle and repeat', 'For the player Now Playing follows, when it has them'],
    ['sleep', 'Sleep timer', 'Fades the player out over the last 30 seconds, then pauses'],
    ['queue', 'Spotify queue', 'What plays now and next, with covers; tap a track to play it'],
    ['favorite', 'Spotify favourite', 'Saves what plays to your library'],
    ['playlists', 'Spotify playlists', 'Starts playlists you pick here'],
    ['plex_queue', 'Plex queue', 'What plays now and next on a Plex player; tap to play'],
    ['plex_playlists', 'Plex playlists', 'Starts Plex playlists on a Plex player'],
    ['radio', 'Internet radio', 'Plays stations you add here on this PC; tap again to stop'],
    ['soundboard', 'Soundboard', 'Plays sounds you add here, on the output you choose'],
    ['pads', 'MIDI and OSC pads', 'Sends MIDI or OSC messages you set up here'],
  ],
};

/** The design picker for widgets whose only setting is their look. */
export function DesignSettings({ kind, face, busy, onChange }: { kind: 'windows' | 'claude' | 'audio' | 'music'; face?: string; busy: boolean; onChange: (patch: { face?: string }) => void }) {
  const designs = WIDGET_DESIGNS[kind];
  const info = designs.find(([id]) => id === face) ?? designs[0];
  return <PanelSection title="Appearance">
    <div className="panel-field"><span className="clock-settings-label">Design</span>
      <DeckSelect value={info[0]} disabled={busy} options={designs.map(([id, name]) => ({ value: id, label: name }))} onChange={(value) => onChange({ face: value === designs[0][0] ? undefined : value })} />
      <small className="panel-note">{info[2]}.</small>
    </div>
  </PanelSection>;
}

export function SliderSettings({ look, color, busy, onChange }: { look?: string; color?: string; busy: boolean; onChange: (patch: { look?: string; color?: string }) => void }) {
  const current = look ?? 'bar';
  const info = SLIDER_LOOKS.find(([id]) => id === current) ?? SLIDER_LOOKS[0];
  return <PanelSection title="Appearance">
    <div className="panel-field"><span className="clock-settings-label">Design</span>
      <DeckSelect value={current} disabled={busy} options={SLIDER_LOOKS.map(([id, name]) => ({ value: id, label: name }))} onChange={(value) => onChange({ look: value === 'bar' ? undefined : value })} />
      <small className="panel-note">{info[2]}.</small>
    </div>
    <div className="panel-field"><span className="clock-settings-label">Colour</span>
      <ColorField color={color ?? '#3b82f6'} busy={busy} onPick={(next) => onChange({ color: next })} />
    </div>
  </PanelSection>;
}

/** The editor grid's picture of a slider: its design at about 60%. */
export function SliderPreview({ look, color, label }: { look?: string; color?: string; label: string }) {
  const accent = color ?? 'var(--accent, #3b82f6)';
  const kind = look ?? 'bar';
  const fill = 0.6;
  const track = 'color-mix(in srgb, currentColor 18%, transparent)';
  let art;
  if (kind === 'pill' || kind === 'vertical') {
    const tall = kind === 'vertical';
    art = <div style={{ position: 'relative', width: tall ? 26 : '80%', height: tall ? '80%' : 22, borderRadius: 999, overflow: 'hidden', background: track }}>
      <div style={{ position: 'absolute', left: 0, bottom: 0, background: accent, ...(tall ? { right: 0, height: `${fill * 100}%` } : { top: 0, width: `${fill * 100}%` }) }} />
    </div>;
  } else if (kind === 'ring') {
    const r = 15, arc = 2 * Math.PI * r * 0.75;
    art = <svg width="40" height="40" viewBox="0 0 40 40" style={{ transform: 'rotate(135deg)' }} aria-hidden>
      <circle cx="20" cy="20" r={r} fill="none" stroke={track} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${arc} 999`} />
      <circle cx="20" cy="20" r={r} fill="none" stroke={accent} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${arc * fill} 999`} />
    </svg>;
  } else if (kind === 'knob' || kind === 'led') {
    const count = kind === 'led' ? 13 : 19;
    const point = (share: number, r: number) => { const angle = (135 + share * 270) * Math.PI / 180; return [20 + Math.cos(angle) * r, 20 + Math.sin(angle) * r]; };
    art = <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden>
      {Array.from({ length: count }, (_, index) => {
        const share = index / (count - 1);
        const paint = share <= fill ? accent : track;
        const [x1, y1] = point(share, kind === 'led' ? 17 : 15);
        const [x2, y2] = point(share, 19);
        return kind === 'led' ? <circle key={index} cx={x1} cy={y1} r="1.8" fill={paint} /> : <line key={index} x1={x1} y1={y1} x2={x2} y2={y2} stroke={paint} strokeWidth="1.4" />;
      })}
      {kind === 'knob' ? <><circle cx="20" cy="20" r="11" fill="none" stroke={track} strokeWidth="2" /><line x1="20" y1="20" x2={point(fill, 9)[0]} y2={point(fill, 9)[1]} stroke={accent} strokeWidth="2.5" strokeLinecap="round" /></> : null}
    </svg>;
  } else if (kind === 'wave') {
    art = <div style={{ display: 'flex', alignItems: 'center', gap: 2, height: 22, width: '80%' }}>
      {[0.35, 0.6, 0.45, 0.9, 0.7, 0.5, 1, 0.65, 0.85, 0.55, 0.95, 0.45].map((height, index) => <span key={index} style={{ flex: 1, height: `${height * 100}%`, borderRadius: 2, background: (index + 0.5) / 12 <= fill ? accent : track }} />)}
    </div>;
  } else if (kind === 'big') {
    art = <strong style={{ fontSize: 26, lineHeight: 1, color: accent }}>{Math.round(fill * 100)}</strong>;
  } else if (kind === 'stepper') {
    art = <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      {['−', `${Math.round(fill * 100)}`, '+'].map((text, index) => <span key={index} style={index === 1 ? { fontWeight: 600 } : { width: 20, height: 20, borderRadius: 10, display: 'grid', placeItems: 'center', background: track }}>{text}</span>)}
    </div>;
  } else if (kind === 'notch') {
    art = <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 18, width: '80%' }}>
      {Array.from({ length: 10 }, (_, index) => <span key={index} style={{ flex: 1, height: `${40 + index * 6.6}%`, borderRadius: 2, background: index < fill * 10 ? accent : track }} />)}
    </div>;
  } else {
    art = <div style={{ position: 'relative', width: '80%', height: 4, borderRadius: 2, background: track }}>
      <div style={{ width: `${fill * 100}%`, height: '100%', borderRadius: 2, background: accent }} />
      <span style={{ position: 'absolute', left: `${fill * 100}%`, top: -5, width: 14, height: 14, marginLeft: -7, borderRadius: 7, background: accent, border: '2px solid currentColor' }} />
    </div>;
  }
  return <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%', height: '100%' }}>
    {art}
    <small>{label}</small>
  </div>;
}
