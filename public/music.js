// Game music on the tiles (kept by src/lib/gamemusic.js, brought in under Settings, Game assets, Game Music).
//  * A tile of a game that has music carries data-mus="rom:12" / "physical:7" / "digital:xbox:<app id>". Resting on a tile (the pointer, or the keyboard or gamepad focus) for two seconds
//    starts its music, fading in. The Carousel and Big Screen ask for the same thing with gs-music-rest for the game they highlight. Moving to another game's tile for two seconds fades to that game's music, or to silence when it has none. Leaving the list stops it.
//  * Clicking a tile opens the game's details window and its video. While that video is playing WITH sound the music fades out; a muted video leaves it playing. When the video's sound
//    stops (muted, paused, window closed) the music fades back in. The same goes while a game is being played in the browser.
//  * A speaker button with a volume slider sits along the top (in the Modern bar, or at the top of Classic's sidebar). Volume and mute are remembered on this device.
// Nothing is downloaded until a tile has been rested on: music is fetched by the audio element itself.
// On iPhone and iPad, tell the system this is background-style sound ("ambient"): it mixes with other apps, follows the ring/silent switch and does not take over the phone's audio (Now Playing) from them.
try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch { /* an older browser: nothing to set */ }
const REST_MS = 2000, FADE_MS = 1200, TICK_MS = 50, WATCH_MS = 300;
const VOL_KEY = 'gamesauce_music_volume', MUTE_KEY = 'gamesauce_music_muted';
const TILE = '.card[data-rom], .card[data-ph-id], .card[data-dg-app], [data-mus]';

const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* not kept */ } } };
let volume = (() => { const v = Number(store.get(VOL_KEY)); return store.get(VOL_KEY) !== null && v >= 0 && v <= 1 ? v : 0.5; })();
let muted = store.get(MUTE_KEY) === '1';
const level = () => (muted ? 0 : volume);

/* ───────── the voices: one audio element each, faded by a small timer ───────── */

const voices = new Set();   // { audio, gain, target, discard }
let current = null;         // { key, voice }: the music that belongs to the selected game
let ticker = 0;
let away = false;           // the page is hidden (another app, the lock screen, a closed tab): no sound, and a phone's browser keeps looping audio on otherwise

function srcFor(key) {
  const [kind, a, b] = String(key).split(':');
  return `/api/music/file?${new URLSearchParams(kind === 'digital' ? { kind, store: a, id: b } : { kind, id: a })}`;
}
function tick() {
  for (const v of [...voices]) {
    const step = TICK_MS / FADE_MS;
    if (v.gain < v.target) v.gain = Math.min(v.target, v.gain + step);
    else if (v.gain > v.target) v.gain = Math.max(v.target, v.gain - step);
    v.audio.volume = Math.min(1, Math.max(0, v.gain * level()));
    if (v.target > 0 && v.audio.paused && !v.failed && !away) v.audio.play().catch(() => {});
    if (v.target === 0 && v.gain === 0) {
      v.audio.pause();
      if (v.discard) { voices.delete(v); v.audio.removeAttribute('src'); v.audio.load(); }
    }
  }
  if (!voices.size) { clearInterval(ticker); ticker = 0; }
}
/** Silence everything at once when the page goes out of sight; a timer-driven fade would not finish in the background. Coming back, the selected game's music resumes. */
function goAway() {
  away = true;
  for (const v of [...voices]) {
    v.audio.pause();
    if (v.discard) { voices.delete(v); v.audio.removeAttribute('src'); v.audio.load(); }
  }
}
function comeBack() { away = false; if (voices.size) runTicker(); }
document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? goAway() : comeBack()));
window.addEventListener('pagehide', goAway);
window.addEventListener('pageshow', () => { if (document.visibilityState === 'visible') comeBack(); });
const runTicker = () => { if (!ticker) ticker = setInterval(tick, TICK_MS); };

function begin(key) {
  const audio = new Audio();
  audio.loop = true; audio.preload = 'auto'; audio.volume = 0; audio.src = srcFor(key);
  const voice = { audio, gain: 0, target: 1, discard: false, failed: false };
  // A browser may refuse sound before the person has touched the page, and a file may have gone: either way this voice is dropped quietly.
  audio.addEventListener('error', () => { voice.failed = true; voices.delete(voice); if (current?.voice === voice) current = null; });
  if (!away) audio.play().catch((err) => { if (err?.name === 'NotAllowedError' || err?.name === 'NotSupportedError') { voice.failed = true; voices.delete(voice); if (current?.voice === voice) current = null; } });
  voices.add(voice); runTicker();
  return voice;
}
function release(voice) { voice.target = 0; voice.discard = true; runTicker(); }

/* ───────── what is selected, and what the details window is playing ───────── */

let wanted = '';   // the music key of the game the person is on ('' = a game with none)
let ducked = false;

function play(key) {
  if (current?.key === key) { if (!ducked) { current.voice.target = 1; runTicker(); } return; }
  if (current) { release(current.voice); current = null; }
  if (!key || ducked) return;
  current = { key, voice: begin(key) };
}
function select(key) { wanted = key; play(key); }

const tileFor = (key) => [...document.querySelectorAll(`[data-mus="${CSS.escape(key)}"]`)].find((t) => t.offsetParent !== null) || null;
const drawerOpen = () => { const d = document.getElementById('drawer'); return Boolean(d && !d.classList.contains('hidden')); };
/** True while a game is being played in the browser: its own sound is what the person wants. */
const playerOpen = () => { const p = document.getElementById('player-scrim'); return Boolean(p && !p.classList.contains('hidden')); };
/** True while a video is playing with its sound on (a hover preview is always muted). */
const videoAudible = () => [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended && !v.muted && v.volume > 0 && (v.readyState >= 2 || v.dataset.switching) && !v.closest('.vid-pop'));

let restTimer = 0, restKey = null, committed = false;
function rest(key, hold) {
  if (key === restKey) { committed = committed || hold; return; }
  clearTimeout(restTimer); restKey = key; committed = hold;
  if (key === (current?.key || '') && !ducked) { restKey = null; return; }   // that game's music is already the one playing
  restTimer = setTimeout(() => { restKey = null; committed = false; select(key); }, REST_MS);
}
const cancelRest = () => { if (restKey !== null && !committed) { clearTimeout(restTimer); restKey = null; } };
const tileOf = (target) => target?.closest?.(TILE);

document.addEventListener('mouseover', (e) => {
  if (e.target.closest?.('.selecting, .bulk-mode')) return;
  const tile = tileOf(e.target);
  if (!tile) { cancelRest(); return; }
  rest(tile.dataset.mus || '', false);
});
document.addEventListener('focusin', (e) => { const tile = tileOf(e.target); if (tile && !e.target.closest?.('.selecting, .bulk-mode')) rest(tile.dataset.mus || '', true); });
document.addEventListener('click', (e) => { const tile = tileOf(e.target); if (tile && restKey === (tile.dataset.mus || '')) committed = true; });   // a click opens the window: the rest carries on

/* The Carousel and Big Screen have no tiles to rest on: they say which game is highlighted (gs-music-rest, '' for one with no music) and when a game is started on this PC (gs-music-stop). */
document.addEventListener('gs-music-rest', (e) => rest(String(e.detail?.key || ''), true));
document.addEventListener('gs-music-stop', () => {
  clearTimeout(restTimer); restKey = null; committed = false; wanted = '';
  if (current) { release(current.voice); current = null; }
});
/* Big Screen's Sounds off / on switch the game music off / on as well (gs-music-mute). */
document.addEventListener('gs-music-mute', (e) => {
  const on = Boolean(e.detail?.muted);
  if (on === muted) return;
  muted = on; store.set(MUTE_KEY, muted ? '1' : '0');
  if (!muted && volume === 0) volume = 0.5;
  paint();
});
const fullView = () => document.body.classList.contains('cv-open') || document.body.classList.contains('bs-open');

/* Every so often: duck for a video with sound, and stop when the list the music belongs to has gone. */
setInterval(() => {
  const loud = playerOpen() || videoAudible();
  if (loud !== ducked) {
    ducked = loud;
    if (current) { current.voice.target = ducked ? 0 : 1; runTicker(); }
    else if (!ducked && wanted && tileFor(wanted)) play(wanted);   // the video's sound has stopped: this game's music comes back
  }
  if (current && !drawerOpen() && !fullView() && !tileFor(current.key)) { release(current.voice); current = null; wanted = ''; }
}, WATCH_MS);

/* ───────── the control along the top ───────── */

const ICON_ON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
const ICON_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="m16 9.5 5 5m0-5-5 5"/></svg>';
let box = null, btn = null, range = null;

function paint() {
  if (!box) return;
  const off = level() === 0;
  btn.innerHTML = off ? ICON_OFF : ICON_ON;
  btn.setAttribute('aria-pressed', String(muted));
  btn.title = muted ? 'Game music is muted: click to turn it on' : 'Game music: click to mute';
  btn.setAttribute('aria-label', btn.title);
  range.value = String(Math.round(volume * 100));
  range.setAttribute('aria-valuetext', muted ? 'Muted' : `${Math.round(volume * 100)} percent`);
  box.classList.toggle('is-off', off);
  for (const v of voices) v.audio.volume = Math.min(1, Math.max(0, v.gain * level()));
}
function build() {
  box = document.createElement('div');
  box.className = 'gs-music'; box.id = 'gs-music'; box.hidden = true;
  box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Game music volume');
  btn = document.createElement('button'); btn.type = 'button'; btn.className = 'gs-music-btn';
  range = document.createElement('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.step = '1'; range.className = 'gs-music-vol'; range.setAttribute('aria-label', 'Music volume');
  box.append(btn, range);
  btn.addEventListener('click', () => { muted = !muted; if (!muted && volume === 0) volume = 0.5; store.set(MUTE_KEY, muted ? '1' : '0'); store.set(VOL_KEY, String(volume)); paint(); });
  range.addEventListener('input', () => { volume = Number(range.value) / 100; if (muted && volume > 0) { muted = false; store.set(MUTE_KEY, '0'); } store.set(VOL_KEY, String(volume)); paint(); });
  paint();
}
const visible = (el) => Boolean(el && el.offsetParent !== null);
/** The Modern bar's right-hand side, the play-only bar, the top of Classic's sidebar, or else a floating spot at the top right. */
function place() {
  if (!box) build();
  const whole = fullView();   // the Carousel and Big Screen cover the page, bars and all
  const modern = document.querySelector('#modern-bar .mb-right'), play = document.getElementById('play-topbar'), brand = document.querySelector('.sidebar .brand');
  if (whole) {
    if (box.parentElement !== document.body) document.body.append(box);
    box.dataset.where = 'top'; btn.classList.remove('mb-btn');   // top centre: the corners hold those views' own buttons
  } else if (visible(modern)) {
    if (box.parentElement !== modern) modern.prepend(box);
    box.dataset.where = 'bar'; btn.classList.add('mb-btn');
  } else if (visible(play)) {
    if (box.parentElement !== play) play.append(box);
    box.dataset.where = 'bar'; btn.classList.remove('mb-btn');
  } else if (visible(brand)) {   // Classic: under the logo at the top of the sidebar
    if (box.previousElementSibling !== brand) brand.after(box);
    box.dataset.where = 'side'; btn.classList.remove('mb-btn');
  } else {
    if (box.parentElement !== document.body) document.body.append(box);
    box.dataset.where = 'float'; btn.classList.remove('mb-btn');
  }
}

/** The control shows once a game with music has been seen on this page, and stays. */
let seen = false, queued = 0;
function check() {
  queued = 0;
  if (!seen && (document.querySelector('[data-mus]') || fullView() || store.get('gamesauce_attract') === '1')) seen = true;   // Attract mode follows this button, so it is there when that is on
  if (!seen) return;
  place();
  box.hidden = false;
}
const schedule = () => { if (!queued) queued = setTimeout(check, 400); };
new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
new MutationObserver(schedule).observe(document.body, { attributes: true, attributeFilter: ['class'] });   // the Carousel or Big Screen opened or closed
document.addEventListener('gs-music-changed', schedule);
schedule();
