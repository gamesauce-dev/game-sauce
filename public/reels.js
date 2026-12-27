// The random pick on Home, both looks: three reels of game covers spin like a fruit machine and stop one after another; a tile opens its game.
// The two drop-downs and the hold button (Playable here) narrow what can come up, and are remembered on this device. Resting the mouse on a
// landed game plays its video, as on the tiles (public/video.js). The clicks and the chime follow the
// game music's speaker button (mute and volume, public/music.js). The server picks (GET /api/roms/random), within this person's limits.

import { thumb } from './thumb.js';
import { t } from './i18n.js';
import { pcId } from './pc-id.js';

const KEY = 'gamesauce_reels';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const choice = () => { try { return { platform: '', genre: '', playable: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { platform: '', genre: '', playable: false }; } };
const keep = (c) => { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* not kept */ } };
const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

let ctx = null;                       // { api, user(), open(id), openDigital(store, appId) }
let last = { user: null, picks: [] }; // the picks on show, so coming back to Home finds them again
let spinning = false;

export function initReels(c) { ctx = c; }

/* ── sound ── */
let audio = null;
function loudness() {
  try {
    if (localStorage.getItem('gamesauce_music_muted') === '1') return 0;
    const v = localStorage.getItem('gamesauce_music_volume'), n = v === null ? 0.5 : Number(v);
    return n >= 0 && n <= 1 ? n : 0.5;
  } catch { return 0.5; }
}
function blip(at, freq, length, level, type = 'square') {
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(level, audio.currentTime + at);
  g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + at + length);
  o.connect(g).connect(audio.destination);
  o.start(audio.currentTime + at); o.stop(audio.currentTime + at + length);
}
/** Clicks that slow down, a clunk as each reel stops, and a chime once the last has landed. `stops` are in seconds. */
function play(stops) {
  const v = loudness();
  if (!v) return;
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    audio.resume?.();
    const end = stops[stops.length - 1];
    for (let at = 0, gap = 0.06; at < end - 0.15; at += gap, gap *= 1.045) blip(at, 900, 0.025, 0.05 * v);
    stops.forEach((s) => blip(s, 180, 0.12, 0.3 * v, 'triangle'));
    [660, 880, 1320].forEach((f, i) => blip(end + 0.15 + i * 0.11, f, 0.3, 0.16 * v, 'sine'));
  } catch { /* no sound on this device */ }
}

/* ── the panel ── */
// Before the first spin each reel shows a neon fruit: an apple, a banana and cherries.
const fruit = (shapes) => `<span class="rl-blank" aria-hidden="true"><svg viewBox="0 0 64 64" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg></span>`;
const FRUIT = [
  fruit('<path stroke="#ff3d68" d="M32 21c-4-5-20-6-20 12 0 13 8 23 14 23 3 0 4-2 6-2s3 2 6 2c6 0 14-10 14-23 0-18-16-17-20-12z"/><path stroke="#ff8a2b" d="M32 20c0-6 1-10 5-13"/><path stroke="#4ade80" d="M35 13c3-6 9-7 14-5-2 6-8 8-14 5z"/><path stroke="#ffd1dc" d="M19 31c1-4 3-6 7-6"/>'),
  fruit('<path stroke="#ffe14a" d="M47 11c6 14 3 31-10 39-9 6-20 5-27-1 9-2 17-5 23-13 6-8 8-16 7-24z"/><path stroke="#ffe14a" d="M46 17c1 14-6 29-27 33"/><path stroke="#4ade80" d="M40 12l1-6h6v5"/>'),
  fruit('<circle stroke="#ff3d68" cx="18" cy="45" r="11"/><circle stroke="#ff3d68" cx="45" cy="47" r="11"/><path stroke="#4ade80" d="M19 34c3-12 12-22 25-27-2 10-2 20 1 29"/><path stroke="#4ade80" d="M44 7c-9-3-16 0-18 7 7 3 14 1 18-7z"/><path stroke="#ffd1dc" d="M13 42c1-2 2-3 4-4M40 44c1-2 2-3 4-4"/>')
];
// The picture sits over the title, so a game whose cover will not load still says which game it is.
const art = (g) => `<span class="rl-art"><span class="rl-name" translate="no">${esc(g.title)}</span><img src="${esc(thumb(g.cover_url))}" data-fb="${esc(g.cover_fallback_url || '')}" alt="" onerror="if(this.dataset.fb&&!this.dataset.tried){this.dataset.tried=1;this.src=this.dataset.fb}else{this.remove()}" /></span>`;

function frame() {
  const name = t('Random game picker');
  const reel = (i) => `<div class="rl-slot"><button type="button" class="rl-win" data-reel="${i}" disabled aria-label="Random game picker">${FRUIT[i]}</button><span class="rl-title" translate="no"></span><span class="rl-sub" translate="no"></span></div>`;
  const line = '<span class="rl-div" aria-hidden="true"></span>';
  return `
    <canvas class="rl-sky" aria-hidden="true"></canvas>
    <button type="button" class="strip-head rl-head" data-strip-toggle="reels" aria-expanded="true" title="Show or hide this row"><span class="strip-caret">▾</span><span class="brand-name notranslate" data-text="${esc(name)}"><span class="saucy">${esc(name)}</span></span></button>
    <div class="rl-body">
      <div class="rl-machine">
        <div class="rl-top">
          <button type="button" class="rl-spin">Spin</button>
          <div class="rl-cabinet"><div class="rl-reels">${reel(0)}${line}${reel(1)}${line}${reel(2)}</div></div>
        </div>
        <div class="rl-controls">
          <select class="rl-neon rl-platform" aria-label="Platform"><option value="">Any platform</option></select>
          <select class="rl-neon rl-genre" aria-label="Genre"><option value="">Any genre</option></select>
          <button type="button" class="rl-neon rl-playable" aria-pressed="false">Playable here</button>
        </div>
        <p class="rl-note hidden" aria-live="polite"></p>
      </div>
    </div>`;
}

const query = (c) => '/roms/random?' + new URLSearchParams({ pc: pcId(), ...(c.platform ? { platform: c.platform } : {}), ...(c.genre ? { genre: c.genre } : {}), ...(c.playable ? { playable: '1' } : {}) });

/** Asks the server with the saved choices. A choice that nothing answers to any more (a genre the platform has not got) goes back to Any. */
async function ask(el) {
  const c = choice();
  let data = await ctx.api(query(c));
  if (c.genre && !data.genres.some((g) => g.name.toLowerCase() === c.genre.toLowerCase())) { c.genre = ''; keep(c); data = await ctx.api(query(c)); }
  if (c.platform && !data.platforms.some((p) => p.slug === c.platform)) { c.platform = ''; c.genre = ''; keep(c); data = await ctx.api(query(c)); }
  const sel = el.querySelector('.rl-platform'), gen = el.querySelector('.rl-genre');
  const option = (p) => `<option value="${esc(p.slug)}" translate="no">${esc(p.name)} (${p.count.toLocaleString()})</option>`;
  const stores = data.platforms.filter((p) => p.digital);
  sel.innerHTML = '<option value="">Any platform</option>' + data.platforms.filter((p) => !p.digital).map(option).join('')
    + (stores.length ? `<optgroup label="${esc(t('Digital'))}">${stores.map(option).join('')}</optgroup>` : '');
  gen.innerHTML = '<option value="">Any genre</option>' + data.genres.map((g) => `<option value="${esc(g.name)}">${esc(g.name)}</option>`).join('');
  sel.value = c.platform; gen.value = data.genres.find((g) => g.name.toLowerCase() === c.genre.toLowerCase())?.name || '';
  const only = Boolean(ctx.user()?.play_only);
  const hold = el.querySelector('.rl-playable');
  hold.classList.toggle('hidden', only);   // such an account only ever sees what it can play
  hold.setAttribute('aria-pressed', String(c.playable));
  el.querySelector('.rl-spin').disabled = !data.total;
  note(el, data.total);
  return data;
}

function note(el, total) {
  const p = el.querySelector('.rl-note');
  p.textContent = total === 0 ? t('No games match these choices.') : total < 3 ? t('Games that match: {n}', { n: total }) : '';
  p.classList.toggle('hidden', total >= 3);
}

/** Marks a window for the hover video (public/video.js plays what carries data-vid), or takes the mark off. */
function video(win, g) {
  if (g && (g.video || g.theme)) win.dataset.vid = g.digital ? `digital:${g.digital.store}:${g.digital.app_id}` : `rom:${g.id}`; else delete win.dataset.vid;
  if (g?.theme) win.dataset.theme = '1'; else delete win.dataset.theme;
}

function land(el, i, g) {
  const slot = el.querySelectorAll('.rl-slot')[i], win = slot.querySelector('.rl-win');
  win.innerHTML = g ? art(g) : FRUIT[i];
  win.disabled = !g;
  win.game = g || null;
  win.setAttribute('aria-label', g ? g.title : t('Random game picker'));
  video(win, g);
  slot.querySelector('.rl-title').textContent = g ? g.title : '';
  slot.querySelector('.rl-sub').textContent = g ? [g.platform_name, g.release_year].filter(Boolean).join(' · ') : '';
}

/** Spins one reel: a column of covers runs down past the window, goes a little past the winner and settles back. */
function roll(el, i, g, fillers, ms) {
  if (!g || !fillers.length) { land(el, i, g); return Promise.resolve(); }
  const win = el.querySelectorAll('.rl-win')[i];
  const length = 10 + i * 6;
  const run = Array.from({ length }, (_, n) => fillers[(n * (i + 1) + i) % fillers.length]);
  const column = document.createElement('span');
  column.className = 'rl-column';
  column.innerHTML = [fillers[i % fillers.length], g, ...run].map(art).join('');   // one above the winner, for the overshoot
  const h = win.clientHeight;
  win.innerHTML = ''; win.appendChild(column);
  if (!column.animate) { land(el, i, g); return Promise.resolve(); }
  column.classList.add('rl-fast');
  const clear = setTimeout(() => column.classList.remove('rl-fast'), ms * 0.6);
  const move = column.animate([{ transform: `translateY(${-h * (length + 1)}px)` }, { transform: `translateY(${-h}px)` }], { duration: ms, easing: 'cubic-bezier(.2,.65,.3,1.04)', fill: 'forwards' });
  // the timer is for a page in the background, where the animation does not finish
  return Promise.race([move.finished.catch(() => {}), new Promise((r) => setTimeout(r, ms + 400))]).then(() => { clearTimeout(clear); land(el, i, g); });
}

const ready = (g) => new Promise((done) => {
  const img = new Image();
  img.onload = img.onerror = done; img.src = thumb(g.cover_url);
  setTimeout(done, 2500);
});

async function spin(el) {
  if (spinning) return;
  spinning = true;
  const button = el.querySelector('.rl-spin');
  button.disabled = true;
  const times = [1600, 2300, 3000];
  try {
    const stops = times.map((ms) => ms / 1000);
    if (!still()) { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); }   // woken by the press itself, as phones require
    const data = await ask(el);
    const picks = data.items.slice(0, 3);
    await Promise.all(data.items.map(ready));
    el.querySelectorAll('.rl-win').forEach((w) => { w.disabled = true; video(w, null); });
    el.querySelectorAll('.rl-title, .rl-sub').forEach((s) => { s.textContent = ''; });
    if (picks.length && !still()) {
      play(stops.slice(0, picks.length));
      await Promise.all([0, 1, 2].map((i) => roll(el, i, picks[i], data.items, times[i])));
    } else [0, 1, 2].forEach((i) => land(el, i, picks[i]));
    last = { user: ctx.user()?.id ?? null, picks };
    button.disabled = !data.total;
  } catch (e) {
    const p = el.querySelector('.rl-note');
    p.textContent = e.message; p.classList.remove('hidden');
    button.disabled = false;
  } finally { spinning = false; }
}

/** The sign-in screen's animation behind the panel (public/neon-bg.js). It runs only while the panel is on screen. */
function sky(el) {
  const canvas = el.querySelector('.rl-sky'), bg = window.neonBg?.create?.(canvas);
  if (!bg) return;
  if (!window.IntersectionObserver) { bg.start(); return; }
  new IntersectionObserver((seen) => { if (seen[seen.length - 1].isIntersecting) bg.start(); else bg.stop(); }).observe(canvas);
}

/** Puts the panel in `host` (once) and brings its drop-downs up to date. Hidden while there is no game with a cover to pick from. */
export async function mountReels(host) {
  if (!ctx || !host || spinning) return;
  let el = host.querySelector(':scope > .rl');
  if (!el) {
    el = host.appendChild(document.createElement('div'));
    el.className = 'strip rl hidden'; el.dataset.strip = 'reels';
    el.innerHTML = frame();
    sky(el);
    el.querySelector('.rl-spin').onclick = () => spin(el);
    const hold = el.querySelector('.rl-playable');
    const changed = () => {
      keep({ platform: el.querySelector('.rl-platform').value, genre: el.querySelector('.rl-genre').value, playable: hold.getAttribute('aria-pressed') === 'true' });
      ask(el).catch(() => {});
    };
    el.querySelectorAll('.rl-platform, .rl-genre').forEach((input) => { input.onchange = changed; });
    hold.onclick = () => { hold.setAttribute('aria-pressed', String(hold.getAttribute('aria-pressed') !== 'true')); changed(); };
    el.querySelectorAll('.rl-win').forEach((w) => { w.onclick = () => {
      const g = w.game;
      if (g?.digital) ctx.openDigital(g.digital.store, g.digital.app_id); else if (g) ctx.open(g.id);
    }; });
    ctx.applyStrips?.(host, false);
  }
  const user = ctx.user()?.id ?? null;
  if (last.user !== user) last = { user, picks: [] };   // another person signed in
  [0, 1, 2].forEach((i) => land(el, i, last.picks[i]));
  try {
    const data = await ask(el);
    el.classList.toggle('hidden', !data.platforms.length && !choice().playable);
  } catch { el.classList.add('hidden'); /* never break Home */ }
}
