// The random pick on Home, both looks: three reels of game covers spin like a fruit machine and stop one after another; a tile opens its game.
// The two drop-downs and the tick box narrow what can come up, and are remembered on this device. The clicks and the chime follow the
// game music's speaker button (mute and volume, public/music.js). The server picks (GET /api/roms/random), within this person's limits.

import { thumb } from './thumb.js';
import { t } from './i18n.js';

const KEY = 'gamesauce_reels';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const choice = () => { try { return { platform: '', genre: '', playable: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { platform: '', genre: '', playable: false }; } };
const keep = (c) => { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* not kept */ } };
const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

let ctx = null;                       // { api, user(), open(id) }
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
const BLANK = '<span class="rl-blank" aria-hidden="true">?</span>';
// The picture sits over the title, so a game whose cover will not load still says which game it is.
const art = (g) => `<span class="rl-art"><span class="rl-name" translate="no">${esc(g.title)}</span><img src="${esc(thumb(g.cover_url))}" alt="" onerror="this.remove()" /></span>`;

function frame() {
  return `
    <button type="button" class="strip-head" data-strip-toggle="reels" aria-expanded="true" title="Show or hide this row"><span class="strip-caret">▾</span><span class="section-label" style="margin:0">Random pick</span></button>
    <div class="rl-body">
      <div class="rl-machine">
        <div class="rl-reels">${[0, 1, 2].map((i) => `<div class="rl-slot"><button type="button" class="rl-win" data-reel="${i}" disabled aria-label="Random pick">${BLANK}</button><span class="rl-title" translate="no"></span><span class="rl-sub" translate="no"></span></div>`).join('')}</div>
        <div class="rl-controls">
          <select class="select rl-platform" aria-label="Platform"><option value="">Any platform</option></select>
          <select class="select rl-genre" aria-label="Genre"><option value="">Any genre</option></select>
          <label class="rl-check"><input type="checkbox" class="rl-playable" /> <span>Playable here</span></label>
          <button type="button" class="btn btn-primary rl-spin">Spin</button>
        </div>
        <p class="rl-note hidden" aria-live="polite"></p>
      </div>
    </div>`;
}

const query = (c) => '/roms/random?' + new URLSearchParams({ ...(c.platform ? { platform: c.platform } : {}), ...(c.genre ? { genre: c.genre } : {}), ...(c.playable ? { playable: '1' } : {}) });

/** Asks the server with the saved choices. A choice that nothing answers to any more (a genre the platform has not got) goes back to Any. */
async function ask(el) {
  const c = choice();
  let data = await ctx.api(query(c));
  if (c.genre && !data.genres.some((g) => g.name.toLowerCase() === c.genre.toLowerCase())) { c.genre = ''; keep(c); data = await ctx.api(query(c)); }
  if (c.platform && !data.platforms.some((p) => p.slug === c.platform)) { c.platform = ''; c.genre = ''; keep(c); data = await ctx.api(query(c)); }
  const sel = el.querySelector('.rl-platform'), gen = el.querySelector('.rl-genre');
  sel.innerHTML = '<option value="">Any platform</option>' + data.platforms.map((p) => `<option value="${esc(p.slug)}" translate="no">${esc(p.name)} (${p.count.toLocaleString()})</option>`).join('');
  gen.innerHTML = '<option value="">Any genre</option>' + data.genres.map((g) => `<option value="${esc(g.name)}">${esc(g.name)}</option>`).join('');
  sel.value = c.platform; gen.value = data.genres.find((g) => g.name.toLowerCase() === c.genre.toLowerCase())?.name || '';
  const only = Boolean(ctx.user()?.play_only);
  el.querySelector('.rl-check').classList.toggle('hidden', only);   // such an account only ever sees what it can play
  el.querySelector('.rl-playable').checked = c.playable;
  el.querySelector('.rl-spin').disabled = !data.total;
  note(el, data.total);
  return data;
}

function note(el, total) {
  const p = el.querySelector('.rl-note');
  p.textContent = total === 0 ? t('No games match these choices.') : total < 3 ? t('Games that match: {n}', { n: total }) : '';
  p.classList.toggle('hidden', total >= 3);
}

function land(el, i, g) {
  const slot = el.querySelectorAll('.rl-slot')[i], win = slot.querySelector('.rl-win');
  win.innerHTML = g ? art(g) : BLANK;
  win.disabled = !g;
  win.dataset.id = g ? g.id : '';
  win.setAttribute('aria-label', g ? g.title : t('Random pick'));
  win.title = g ? g.title : '';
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
    el.querySelectorAll('.rl-win').forEach((w) => { w.disabled = true; });
    el.querySelectorAll('.rl-title, .rl-sub').forEach((s) => { s.textContent = ''; });
    if (picks.length && !still()) {
      play(stops.slice(0, picks.length));
      await Promise.all([0, 1, 2].map((i) => roll(el, i, picks[i], data.items, times[i])));
    } else [0, 1, 2].forEach((i) => land(el, i, picks[i]));
    last = { user: ctx.user()?.id ?? null, picks };
    button.textContent = t('Spin again');
    button.disabled = !data.total;
  } catch (e) {
    const p = el.querySelector('.rl-note');
    p.textContent = e.message; p.classList.remove('hidden');
    button.disabled = false;
  } finally { spinning = false; }
}

/** Puts the panel in `host` (once) and brings its drop-downs up to date. Hidden while there is no game with a cover to pick from. */
export async function mountReels(host) {
  if (!ctx || !host || spinning) return;
  let el = host.querySelector(':scope > .rl');
  if (!el) {
    el = host.appendChild(document.createElement('div'));
    el.className = 'strip rl hidden'; el.dataset.strip = 'reels';
    el.innerHTML = frame();
    el.querySelector('.rl-spin').onclick = () => spin(el);
    el.querySelectorAll('.rl-platform, .rl-genre, .rl-playable').forEach((input) => {
      input.onchange = () => {
        keep({ platform: el.querySelector('.rl-platform').value, genre: el.querySelector('.rl-genre').value, playable: el.querySelector('.rl-playable').checked });
        ask(el).catch(() => {});
      };
    });
    el.querySelectorAll('.rl-win').forEach((w) => { w.onclick = () => { if (w.dataset.id) ctx.open(Number(w.dataset.id)); }; });
    ctx.applyStrips?.(host, false);
  }
  const user = ctx.user()?.id ?? null;
  if (last.user !== user) { last = { user, picks: [] }; el.querySelector('.rl-spin').textContent = t('Spin'); }   // another person signed in
  [0, 1, 2].forEach((i) => land(el, i, last.picks[i]));
  try {
    const data = await ask(el);
    el.classList.toggle('hidden', !data.platforms.length && !choice().playable);
  } catch { el.classList.add('hidden'); /* never break Home */ }
}
