import type { CSSProperties } from 'react';
import { useElementSize } from './useElementSize';

// Sample pictures for widgets whose real content only exists on the phone: one shape per face, drawn at the phone's
// block size and scaled down. Items are "label=value"; a value ending in % also draws a bar or ring.
type Shape = 'rows' | 'bars' | 'rings' | 'big' | 'keys' | 'tiles';
type Sample = [Shape, string];

const SAMPLES: Record<string, Sample> = {
  'windows:grid': ['keys', 'Chrome;Code;Spotify;Slack;Files;OBS'],
  'windows:list': ['rows', 'Chrome=Open Dock – GitHub;Code=App.tsx;Spotify=Night drive;Slack=#general'],
  'windows:dock': ['keys', 'Chrome;Code;Spotify;Slack'],
  'wallpaper:grid': ['keys', 'Aurora;Dunes;City;Forest'],
  'wallpaper:cards': ['tiles', 'Aurora=Playing;Dunes=Tap to set'],
  'wallpaper:carousel': ['big', 'Aurora=Swipe for more'],
  'claude:cards': ['tiles', 'open-dock=62% context;website=18% context'],
  'claude:compact': ['rows', 'open-dock=working;website=waiting;notes=done'],
  'claude:grid': ['tiles', 'open-dock=62%;website=18%;notes=40%;api=7%'],
  'claude:overview': ['rows', '5-hour=42%;Weekly=18%;open-dock=working;website=waiting'],
  'claude:usage': ['rings', '5-hour=42%;Weekly=18%'],
  'claude:ring': ['rings', '5-hour=42%'],
  'claude:agents': ['rows', 'Claude=working;Codex=waiting;Cursor=done;Pi=idle'],
  'claude:quotas': ['rows', 'Claude=42%;Codex=71%;Grok=12%;Antigravity=33%'],
  'claude:quota-ring': ['rings', 'Claude=42%;Codex=71%;Grok=12%'],
  'claude:llama': ['rows', 'qwen3=48 tok/s;Today=1.2M tokens;In flight=2'],
  'audio:mixer': ['rows', 'Spotify=70%;Chrome=45%;Discord=90%;System=30%'],
  'audio:devices': ['rows', 'Speakers=60%;Headphones=35%;Microphone=80%'],
  'audio:balance': ['rows', 'Left=100%;Right=85%'],
  'audio:meters': ['bars', 'Spk=72%;HDMI=10%;Mic=44%;Cam=18%'],
  'audio:spectrum': ['bars', 'a=30%;b=55%;c=82%;d=66%;e=90%;f=48%;g=70%;h=35%;i=52%;j=22%'],
  'audio:sphere': ['bars', 'a=20%;b=45%;c=70%;d=88%;e=96%;f=88%;g=70%;h=45%;i=20%'],
  'audio:halo': ['rings', 'Night drive=70%'],
  'audio:dots': ['bars', 'a=40%;b=60%;c=80%;d=60%;e=90%;f=50%;g=70%;h=30%'],
  'audio:ribbon': ['bars', 'a=15%;b=35%;c=60%;d=80%;e=60%;f=35%;g=55%;h=75%;i=50%;j=20%'],
  'audio:panic': ['big', 'Mute all=Tap to silence everything'],
  'audio:mics_off': ['big', 'Mics off=and the OBS camera'],
  'audio:microphone': ['rows', 'Gain=65%;Level=40%;Hold to talk=ready'],
  'audio:outputs': ['keys', 'Speakers;Headphones;HDMI'],
  'audio:inputs': ['keys', 'Webcam mic;Headset;USB mic'],
  'audio:profiles': ['keys', 'Work;Gaming;Night'],
  'audio:ducking': ['rows', 'Spotify=25%;Chrome=25%;Microphone=talking'],
  'audio:routing': ['rows', 'Spotify=Speakers;Discord=Headset;Chrome=Default'],
  'audio:listen': ['big', '▶=Hear this PC on the phone'],
  'music:modes': ['keys', 'Shuffle;Repeat'],
  'music:sleep': ['keys', '15 min;30 min;60 min'],
  'music:queue': ['rows', 'Night drive=now;Slow tides=next;Glass city=3rd'],
  'music:favorite': ['big', '♥=Night drive'],
  'music:playlists': ['tiles', 'Focus=32 songs;Gym=48 songs;Chill=21 songs;Road=60 songs'],
  'music:plex_queue': ['rows', 'Overture=now;Interlude=next;Finale=3rd'],
  'music:plex_playlists': ['tiles', 'Jazz=40;Scores=18;Mix=75;New=12'],
  'music:radio': ['keys', 'Lofi FM;News 24;Classic;Jazz'],
  'music:soundboard': ['keys', 'Airhorn;Applause;Drum roll;Ding;Boo;Tada'],
  'music:pads': ['keys', 'CC 1;Note 60;/scene/1;/mute'],
  agenda: ['rows', 'Team stand-up=09:30;Design review=11:00;Lunch with Sam=13:00'],
  month: ['keys', 'M;T;W;T;F;S;S;1;2;3;4;5;6;7;8;9;10;11;12;13;14'],
  worldclock: ['rows', 'Tokyo=21:43;London=12:43;New York=07:43'],
  progress: ['rows', 'Day=52%;Week=61%;Month=13%;Year=92%'],
  pomodoro: ['rings', 'Focus 18:20=73%'],
  focuslog: ['bars', 'Mon=60%;Tue=85%;Wed=40%;Thu=95%;Fri=70%;Sat=15%;Sun=25%'],
  meetingtimer: ['big', '12:04=17:56 left'],
  prayer: ['rows', 'Fajr=05:12;Dhuhr=12:05;Asr=15:18;Maghrib=17:49'],
  pages: ['keys', 'Home;Media;Work;Games'],
  water: ['rings', '1250 ml=62%'],
  forecast: ['bars', '9=40%;12=70%;15=80%;18=55%;21=35%'],
  sunmoon: ['big', '17:49=Sunset in 5 h 06 m'],
  air: ['big', '38=Good air'],
  note: ['big', 'Remember=Send the invoice today'],
  checklist: ['rows', 'Stretch=✓;Inbox zero=○;Water plants=○'],
  counter: ['big', '4=Coffees'],
  breathe: ['rings', 'Breathe in=50%'],
  label: ['big', 'Work='],
  battery: ['rings', 'Phone=78%'],
  batteries: ['rows', 'Laptop=82%;Mouse=46%;Headset=63%;Phone=78%'],
  stack: ['tiles', 'World clock=21:43;Progress=52%'],
  processes: ['rows', 'chrome=18%;code=11%;obs=7%;spotify=3%'],
  meters: ['rows', 'RAM=64%;C:=71%;D:=38%'],
  computers: ['rows', 'Desktop=connected;Studio PC=wake;Laptop=switch'],
  rules: ['rows', 'Work hours=on;Gaming=off;Low battery=off'],
  powerplans: ['keys', 'Balanced;High performance;Saver'],
  desktops: ['keys', '1;2;3'],
  systemkeys: ['keys', 'Lock;Screens off'],
  power: ['keys', 'Sleep;Restart;Shut down'],
  presentation: ['keys', '◀ Back;Next ▶'],
  tasks: ['rows', 'Build=passed;Test=failed;Lint=ready'],
  devservers: ['rows', 'web=running;api=stopped;docs=running'],
  scripts: ['keys', 'Deploy;Backup;Open logs;Sync'],
  services: ['rows', 'Docker=running;Postgres=stopped;SSH=running'],
  snippets: ['keys', 'Email sig;Address;Thanks;Standup'],
  projects: ['keys', 'open-dock;website;notes'],
  layouts: ['keys', 'Coding;Writing;Meeting'],
  displays: ['keys', '4K 60;1440p 144;TV'],
  focusmodes: ['keys', 'Deep work;Review;Break'],
  meetings: ['keys', 'Join mode;Mute;Camera'],
  html: ['big', '‹/›=Your own page'],
  push: ['rings', 'ci.build=87%'],
  github: ['rows', 'Pull requests=3;Reviews=1;Notifications=7;CI=passing'],
  github_stars: ['rows', 'open-dock=1,204;website=87'],
  docker: ['rows', 'postgres=2%;redis=1%;web=12%'],
  home_assistant: ['rows', 'Desk lamp=on;Heater=21°;Front door=locked'],
  mqtt: ['rows', 'Temperature=22.4°;Humidity=48%;Pump=off'],
  klipper: ['rows', 'Voron=64%;Nozzle=215°;Bed=60°;Left=1 h 12 m'],
  bambu: ['rows', 'X1C=38%;Nozzle=220°;Bed=55°;Left=2 h 40 m'],
  obs: ['keys', 'Record;Stream;Replay;Scenes'],
  steam: ['rows', 'Sam=Playing;Alex=Online;Priya=Away'],
  steam_library: ['tiles', 'Game one=12 GB;Game two=48 GB;Game three=3 GB;Game four=27 GB'],
  discord: ['rows', 'Voice=General;Mute=off;Sam=speaking'],
  slack: ['rows', '#general=3;#dev=1;Direct=2'],
  feeds: ['rows', 'Release notes published=2m;New post on the blog=1h;Weekly digest=3h'],
  photos: ['big', '▣=Photo from your album'],
  camera: ['tiles', 'Front door=live;Garage=live'],
  // Designs that show different things, not just a different shape.
  'github:reviews': ['rows', 'Fix tray icon=review;Add MIDI pads=review;Docs pass=draft'],
  'github:workflows': ['rows', 'CI=passing;Release=running;Pages=failed'],
  'obs:scenes': ['keys', 'Starting;Gameplay;Camera;Break'],
  'obs:sources': ['rows', 'Webcam=shown;Overlay=shown;Alerts=hidden'],
  'obs:mixer': ['rows', 'Mic=80%;Desktop=55%;Music=30%'],
  'obs:controls': ['keys', 'Replay;Virtual cam;Fade;Cut'],
  'discord:members': ['rows', 'Sam=speaking;Alex=muted;Priya=listening'],
  'discord:chat': ['rows', 'Sam=ready?;Alex=two minutes;Priya=ok'],
  'discord:pings': ['rows', '@you in #dev=2m;DM from Sam=9m'],
  'discord:channels': ['keys', 'General;Gaming;Music;AFK'],
  'steam:activity': ['rows', 'Sam started a game=2m;Alex came online=9m'],
  'sunmoon:moon': ['big', '🌔=Waxing gibbous'],
  'forecast:daily': ['bars', 'Mon=70%;Tue=55%;Wed=35%;Thu=45%;Fri=80%'],
  'processes:memory': ['rows', 'chrome=2.1 GB;code=900 MB;obs=600 MB'],
  'push:number': ['big', '87%=ci.build'],
  'push:text': ['rows', 'ci.build=passed;main @ a1b2c3=2m ago'],
  'note:plain': ['rows', 'Send the invoice today='],
  'label:banner': ['keys', 'Work'],
  'counter:daily': ['big', '2=Coffees today'],
  'checklist:daily': ['rows', 'Stretch=○;Inbox zero=○;Water plants=○'],
  'breathe:relax': ['rings', 'Hold 7=70%'],
  'breathe:even': ['rings', 'Breathe out=35%'],
  'stack:plain': ['big', '21:43=World clock'],
  'html:clear': ['big', '‹/›=See-through page'],
  notifications: ['rows', 'Build finished=1m;Backup done=2h;Disk 90% full=1d'],
};

/** A design's name often says its shape ("tiles", "rings", "compact"); that wins over the face's usual one. */
function shapeFor(shape: Shape, style?: string): Shape {
  if (!style) return shape;
  if (style === 'list' && shape === 'tiles') return 'rows';
  if (['tiles', 'cards', 'covers', 'grid'].includes(style)) return shape === 'keys' ? 'keys' : 'tiles';
  if (['rings', 'ring', 'gauge'].includes(style)) return 'rings';
  if (style === 'bars') return shape === 'bars' ? 'bars' : 'rows';
  if (['big', 'latest', 'compact', 'headline', 'next', 'number'].includes(style)) return 'big';
  return shape;
}

const dim = 'color-mix(in srgb, currentColor 12%, transparent)';
const accent = 'var(--accent, #7c84f5)';
const muted: CSSProperties = { opacity: 0.65, fontSize: 11 };

export function sampleKey(face: string, design?: string) {
  return SAMPLES[`${face}:${design}`] ? `${face}:${design}` : face;
}

/** The picture itself, to fill whatever holds it. */
export function SampleBody({ face, style }: { face: string; style?: string }) {
  const key = sampleKey(face, style);
  const [base, text] = SAMPLES[key] ?? ['big', `${face}=Live on the phone`];
  const items = text.split(';').map((item) => { const [label, value = ''] = item.split('='); const percent = /^(\d+)%$/.exec(value)?.[1]; return { label, value, fill: percent ? Number(percent) : null }; });
  const shape = shapeFor(base, key.includes(':') ? undefined : style);
  if (shape === 'big') {
    const [first] = items;
    const headline = base === 'big' ? first.label : first.value || first.label;
    const caption = base === 'big' ? first.value : first.label;
    return <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, textAlign: 'center' }}><div style={{ fontSize: 34, fontWeight: 600, lineHeight: 1.05, color: accent }}>{headline}</div><div style={muted}>{caption}</div></div>;
  }
  if (shape === 'keys') return <div style={{ flex: 1, display: 'grid', gridTemplateColumns: `repeat(${items.length > 8 ? 7 : items.length > 3 ? 3 : items.length}, minmax(0, 1fr))`, gap: 6, minHeight: 0 }}>{items.map((item, index) => <div key={index} style={{ display: 'grid', placeItems: 'center', borderRadius: 8, background: dim, fontSize: 11, textAlign: 'center', padding: 2, minWidth: 0, overflow: 'hidden', lineHeight: 1.15 }}><span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: items.length > 3 ? 10 : 11 }}>{item.label}</span></div>)}</div>;
  if (shape === 'tiles') return <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6, alignContent: 'center' }}>{items.slice(0, 4).map((item) => <div key={item.label} style={{ borderRadius: 8, background: dim, padding: '4px 8px', minWidth: 0, lineHeight: 1.2 }}><b style={{ fontSize: 12 }}>{item.label}</b><div style={{ fontSize: 14, color: accent }}>{item.value}</div></div>)}</div>;
  if (shape === 'bars') return <div style={{ flex: 1, display: 'flex', alignItems: 'flex-end', gap: 5, minHeight: 0 }}>{items.map((item, index) => <div key={index} style={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', gap: 3 }}><div style={{ width: '100%', height: `${item.fill ?? [60, 35, 80, 50, 70][index % 5]}%`, borderRadius: 4, background: accent }} />{items.length < 8 ? <span style={{ ...muted, fontSize: 9 }}>{item.label}</span> : null}</div>)}</div>;
  if (shape === 'rings') return <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14 }}>{items.slice(0, 3).map((item, index) => { const fill = item.fill ?? [62, 40, 78][index]; return <div key={item.label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}><div style={{ width: 64, height: 64, borderRadius: '50%', background: `conic-gradient(${accent} ${fill}%, ${dim} 0)`, mask: 'radial-gradient(closest-side, transparent 72%, black 74%)' }} /><b style={{ fontSize: 13 }}>{fill}%</b><span style={muted}>{item.label}</span></div>; })}</div>;
  return <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: 0 }}>{items.map((item) => <div key={item.label} style={{ padding: '2px 0', borderBottom: `1px solid ${dim}`, fontSize: 12 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.label}</span><span style={muted}>{item.value}</span></div>
    {item.fill === null ? null : <div style={{ height: 3, marginTop: 3, borderRadius: 2, background: dim }}><div style={{ width: `${item.fill}%`, height: '100%', borderRadius: 2, background: accent }} /></div>}
  </div>)}</div>;
}

export function WidgetSample({ face, design, width, height }: { face: string; design: string; width: number; height: number }) {
  const [frameRef, box] = useElementSize<HTMLDivElement>();
  const scale = box.width && box.height ? Math.min(box.width / width, box.height / height) : 0;
  const frame: CSSProperties = { width, height, left: (box.width - width * scale) / 2, top: (box.height - height * scale) / 2, transform: `scale(${scale})`, visibility: scale ? 'visible' : 'hidden', display: 'flex', flexDirection: 'column', padding: 10, boxSizing: 'border-box', overflow: 'hidden', textAlign: 'left' };
  return <div ref={frameRef} className="clock-face-frame"><div className="clock-face-host" style={frame}><SampleBody face={sampleKey(face, design)} /></div></div>;
}
