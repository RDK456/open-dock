// Demo deck: made-up data, nothing leaves the browser.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const screen = $('#screen'), track = $('#track'), pages = $$('.page', track);
let page = 0;

// toast: what the PC would have done
let toastTimer;
function say(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1300);
  navigator.vibrate?.(8);
}

// pages, dots, swipe
const dots = $('#dots');
pages.forEach((p, i) => {
  const b = document.createElement('button');
  b.setAttribute('aria-label', `Go to ${p.dataset.name}`);
  b.onclick = () => go(i);
  dots.append(b);
});
function go(i) {
  page = (i + pages.length) % pages.length;
  track.style.transform = `translateX(${-page * 100}%)`;
  $$('button', dots).forEach((b, j) => b.classList.toggle('on', j === page));
  $('#st-page').textContent = pages[page].dataset.name;
}
go(0);
$('#b-prev').onclick = () => go(page - 1);
$('#b-next').onclick = () => go(page + 1);

const pointers = new Map();
let startX = 0, dx = 0, swiping = false, pinchStart = 0;
screen.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.dial')) return;
  pointers.set(e.pointerId, e);
  if (pointers.size === 1) { startX = e.clientX; dx = 0; swiping = false; }
  if (pointers.size === 2) { const [a, b] = pointers.values(); pinchStart = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); swiping = false; track.classList.remove('drag'); go(page); }
});
screen.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, e);
  if (pointers.size === 2) {
    const [a, b] = pointers.values();
    if (pinchStart > 60 && Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) < pinchStart * 0.62) { pointers.clear(); openOverview(); }
    return;
  }
  dx = e.clientX - startX;
  if (!swiping && Math.abs(dx) > 12) { swiping = true; track.classList.add('drag'); screen.setPointerCapture(e.pointerId); }
  if (swiping) track.style.transform = `translateX(calc(${-page * 100}% + ${dx}px))`;
});
const lift = (e) => {
  pointers.delete(e.pointerId);
  if (!swiping) return;
  swiping = false;
  track.classList.remove('drag');
  go(Math.abs(dx) > screen.clientWidth * 0.15 ? page - Math.sign(dx) : page);
};
screen.addEventListener('pointerup', lift);
screen.addEventListener('pointercancel', lift);
// a swipe never also presses a key
screen.addEventListener('click', (e) => { if (Math.abs(dx) > 12) { e.stopPropagation(); e.preventDefault(); dx = 0; } }, true);

// page overview (pinch or the button)
const ov = $('#overview');
function openOverview() {
  const grid = $('#ov-grid');
  grid.replaceChildren(...pages.map((p, i) => {
    const card = document.createElement('button');
    card.className = 'ov-card' + (i === page ? ' on' : '');
    card.style.animationDelay = `${i * 50}ms`;
    const mini = document.createElement('div');
    mini.className = 'ov-mini';
    const copy = p.cloneNode(true);
    copy.removeAttribute('data-name');
    $$('[id]', copy).forEach((n) => n.removeAttribute('id'));
    const holder = document.createElement('div');
    holder.append(copy);
    mini.append(holder);
    card.append(mini, Object.assign(document.createElement('span'), { textContent: p.dataset.name }));
    card.onclick = () => { go(i); closeOverview(); };
    return card;
  }));
  ov.hidden = false;
  requestAnimationFrame(() => $$('.ov-mini', grid).forEach((m) => { m.firstChild.style.transform = `scale(${m.clientWidth / screen.clientWidth})`; }));
}
const closeOverview = () => { ov.hidden = true; };
$('#ov-close').onclick = closeOverview;
$('#b-all').onclick = () => (ov.hidden ? openOverview() : closeOverview());
addEventListener('keydown', (e) => {
  if (e.target.closest('input,textarea')) return;
  if (e.key === 'ArrowRight') go(page + 1);
  else if (e.key === 'ArrowLeft') go(page - 1);
  else if (e.key === 'a' || e.key === 'A') $('#b-all').click();
  else if (e.key === 'Escape') closeOverview();
});

// keys
$$('[data-say]').forEach((b) => b.addEventListener('click', () => say(b.dataset.say)));
$$('[data-toggle]').forEach((b) => {
  if (b.hasAttribute('data-rec')) b.classList.add('rec');
  b.addEventListener('click', () => say(`${b.dataset.toggle} ${b.classList.toggle('on') ? 'on' : 'off'}`));
});

// clock
function tick() {
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  $('#date').textContent = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
}
tick();
setInterval(tick, 1000);

// now playing
let playing = true, prog = 0.3;
$('#np-play').onclick = () => { playing = !playing; $('#np-play use').setAttribute('href', playing ? '#i-pause' : '#i-play'); say(playing ? 'Play' : 'Pause'); };
setInterval(() => { if (playing) { prog = (prog + 0.004) % 1; $('#np-prog').style.width = `${prog * 100}%`; } }, 1000);

// stats with sparklines
const hist = { cpu: [], gpu: [], ram: [] };
const val = { cpu: 18, gpu: 31, ram: 14.2 };
function stats() {
  val.cpu = Math.max(3, Math.min(96, val.cpu + (Math.random() - 0.5) * 14));
  val.gpu = Math.max(5, Math.min(98, val.gpu + (Math.random() - 0.5) * 12));
  val.ram = Math.max(9, Math.min(28, val.ram + (Math.random() - 0.5) * 0.6));
  $('#s-cpu').textContent = `${val.cpu | 0}%`;
  $('#s-gpu').textContent = `${val.gpu | 0}%`;
  $('#s-ram').textContent = `${val.ram.toFixed(1)} GB`;
  $('#st-cpu').textContent = `CPU ${val.cpu | 0}%`;
  for (const k in hist) { hist[k].push(k === 'ram' ? (val.ram / 32) * 100 : val[k]); if (hist[k].length > 30) hist[k].shift(); }
  $$('.spark', track).forEach((c) => {
    const h = hist[c.dataset.k], w = (c.width = c.clientWidth * devicePixelRatio), ht = (c.height = c.clientHeight * devicePixelRatio);
    const g = c.getContext('2d');
    g.beginPath();
    h.forEach((v, i) => g.lineTo((i / 29) * w, ht - (v / 100) * ht));
    g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent');
    g.lineWidth = 2 * devicePixelRatio;
    g.stroke();
  });
}
stats();
setInterval(stats, 1500);

// volume dial: follows the finger
const dial = $('#dial');
let vol = 42;
function setVol(e) {
  const r = $('.dial-bar', dial).getBoundingClientRect();
  vol = Math.round(Math.max(0, Math.min(1, (r.bottom - e.clientY) / r.height)) * 100);
  $('#dial-fill').style.height = `${vol}%`;
  $('#dial-val').textContent = vol;
}
dial.addEventListener('pointerdown', (e) => { dial.setPointerCapture(e.pointerId); setVol(e); });
dial.addEventListener('pointermove', (e) => { if (dial.hasPointerCapture(e.pointerId)) setVol(e); });

// Claude Code sessions
const sessions = [
  { id: 1, project: 'open-dock', status: 'working' },
  { id: 2, project: 'portfolio', status: 'done' },
];
const asks = ['Bash  npm run build', 'Edit  src/app/page.tsx', 'Bash  git push origin main', 'WebFetch  docs.expo.dev'];
let askN = 0;
function renderClaude() {
  const box = $('#sessions');
  const waiting = sessions.filter((s) => s.ask).length;
  $('#cl-count').textContent = waiting ? `· ${waiting} waiting` : '';
  $('#st-claude').textContent = waiting ? `Claude · ${waiting} waiting` : `Claude ${sessions.some((s) => s.status === 'working') ? 'working' : 'idle'}`;
  box.replaceChildren(...sessions.map((s) => {
    const el = document.createElement('div');
    el.className = `sess ${s.ask ? 'ask' : s.status}`;
    el.innerHTML = `<div class="sess-row"><i class="mark"></i><b></b><em>${s.ask ? 'Needs you' : s.status === 'working' ? 'Working' : 'Done'}</em></div>`;
    $('b', el).textContent = s.project;
    if (s.ask) {
      const [tool, detail] = s.ask.split('  ');
      const cmd = Object.assign(document.createElement('div'), { className: 'cmd' });
      cmd.append(Object.assign(document.createElement('b'), { textContent: tool }), `  ${detail}`);
      const btns = Object.assign(document.createElement('div'), { className: 'ask-btns' });
      const deny = Object.assign(document.createElement('button'), { textContent: 'Deny' });
      const allow = Object.assign(document.createElement('button'), { className: 'allow', innerHTML: '<i></i>Hold to allow' });
      deny.onclick = () => answer(s, false);
      let hold;
      const stop = () => { clearTimeout(hold); allow.classList.remove('hold'); };
      allow.onpointerdown = (e) => { e.stopPropagation(); allow.classList.add('hold'); hold = setTimeout(() => { stop(); answer(s, true); }, 400); };
      allow.onpointerup = allow.onpointerleave = allow.onpointercancel = stop;
      allow.onclick = (e) => { if (e.detail === 0) answer(s, true); }; // keyboard
      btns.append(deny, allow);
      el.append(cmd, btns);
    }
    return el;
  }));
}
function answer(s, allow) {
  s.ask = null;
  s.status = allow ? 'working' : 'done';
  say(allow ? 'Allowed' : 'Denied');
  renderClaude();
  if (allow) setTimeout(() => { s.status = 'done'; renderClaude(); }, 4000);
}
$('#b-ask').onclick = () => {
  const s = sessions[0];
  s.status = 'waiting';
  s.ask = asks[askN++ % asks.length];
  closeOverview();
  go(2);
  renderClaude();
};
renderClaude();

// stopwatch
let swStart = 0, swAcc = 0, swRun = false, swTimer;
const fmt = (ms) => `${String((ms / 60000) | 0).padStart(2, '0')}:${String(((ms / 1000) | 0) % 60).padStart(2, '0')}.${((ms / 100) | 0) % 10}`;
const swNow = () => swAcc + (swRun ? performance.now() - swStart : 0);
$('#sw-go').onclick = () => {
  swRun = !swRun;
  if (swRun) { swStart = performance.now(); swTimer = setInterval(() => { $('#sw').textContent = fmt(swNow()); }, 100); }
  else { swAcc = swNow(); clearInterval(swTimer); }
  $('#sw-go').textContent = swRun ? 'Stop' : 'Start';
};
$('#sw-lap').onclick = () => {
  if (!swRun) { swAcc = 0; laps.length = 0; $('#sw').textContent = fmt(0); $('#laps').textContent = ''; return; }
  laps.unshift(`Lap ${laps.length + 1}  ${fmt(swNow())}`);
  $('#laps').textContent = laps.slice(0, 2).join('   ');
};
const laps = [];

// looks: accent and surface per style
const looks = [
  ['Classic', '#d4a85f', '#0f0d0a', '#1a1712', '#221e17', '#332c22', '#f2ebe0'],
  ['Studio', '#6ea8ff', '#0b0e14', '#141924', '#1a2030', '#2a3246', '#e6ecf7'],
  ['Signal', '#5fd48a', '#0a0f0c', '#131a16', '#18221c', '#26342b', '#e3f2e8'],
  ['Funk', '#ff6fb1', '#140a12', '#1f121c', '#2a1826', '#43273c', '#fbe6f2'],
  ['Atelier', '#b8643c', '#f3ede3', '#e9e1d4', '#fbf7f0', '#d8cdbb', '#2a2018'],
];
let lookN = 0;
$('#b-look').onclick = () => {
  const [name, accent, bg, panel, tile, line, text] = looks[++lookN % looks.length];
  const s = document.documentElement.style;
  Object.entries({ accent, bg, panel, tile, line, text }).forEach(([k, v]) => s.setProperty(`--${k}`, v));
  s.setProperty('--mute', `color-mix(in srgb, ${text} 62%, ${bg})`);
  say(`Look: ${name}`);
};
