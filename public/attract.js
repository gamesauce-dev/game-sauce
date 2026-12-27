// Attract mode: after a while without use, game videos play full screen with the game's background picture, clear logo and cover.
// Off until switched on, per device (Settings, My account). Only games that have all four are shown, and it needs at least MIN of them.
// Any key, click or controller button goes back to where you were. Sound follows the game music button (public/music.js). With "music takes
// precedence" on, a game that has music plays it over its muted video, and the video's own sound takes over if the music ends first.

const KEY = 'gamesauce_attract', MUSIC_KEY = 'gamesauce_attract_music';
const IDLE_MS = 5 * 60 * 1000, CLIP_MIN_MS = 15000, CLIP_MAX_MS = 60000, CLOSE_MS = 500, SLIDE_MS = 650;
export const MIN = 10;

const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* not kept */ } } };
export const isOn = () => store.get(KEY) === '1';
export function setOn(on) { store.set(KEY, on ? '1' : '0'); last = Date.now(); document.dispatchEvent(new CustomEvent('gs-music-changed')); }

export const musicFirst = () => store.get(MUSIC_KEY) === '1';
export function setMusicFirst(on) { store.set(MUSIC_KEY, on ? '1' : '0'); }

let host = null;          // { api, signedIn() }
let tune = null;          // the music playing over a muted video
let last = Date.now();    // when the person last did something
let layer = null, starting = false, closing = 0;
let wentFull = false;       // the Preview button put the page in full screen, so ending the preview takes it out again
let queue = [], at = 0, failed = 0, shownAt = 0, clipTimer = 0, swapTimer = 0, leaving = false;

const hidden = (id) => { const el = document.getElementById(id); return !el || el.classList.contains('hidden'); };
const audibleVideo = () => [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended && !v.muted && v.volume > 0);
/** Not while a game is being played, files are going up, a tour is running, a video is being watched, or the page is not in front. */
const quietEnough = () => host?.signedIn() && document.visibilityState === 'visible' && document.hasFocus() && hidden('player-scrim')
  && !document.body.classList.contains('uploading') && !document.getElementById('tour') && !document.getElementById('welcome') && !audibleVideo();

function sound(player) {
  const v = store.get('gamesauce_music_volume'), volume = v === null ? 0.5 : Number(v);
  player.volume = volume >= 0 && volume <= 1 ? volume : 0.5;
  player.muted = store.get('gamesauce_music_muted') === '1' || player.volume === 0;
}

/** The video's own sound, at the game music button's level. A browser may refuse sound on a page nobody has touched: then it plays without. */
function videoSound(video) {
  sound(video);
  video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
}

function stopMusic() {
  const old = tune;
  tune = null;
  if (old) { old.pause(); old.removeAttribute('src'); old.load(); }
}

/** Plays the game's music over the muted video. When the music ends, or cannot be played, the video's sound takes over. */
function startMusic(g, video) {
  const audio = tune = new Audio(`/api/music/file?kind=rom&id=${encodeURIComponent(g.id)}`);
  sound(audio);
  const handOver = () => { if (tune !== audio) return; stopMusic(); videoSound(video); };
  audio.addEventListener('ended', handOver);
  audio.addEventListener('error', handOver);
  video.muted = true;
  video.play().catch(() => {});
  audio.play().catch(handOver);
}

function show() {
  if (!layer) return;
  clearTimeout(clipTimer);
  leaving = false;
  const g = queue[at % queue.length];
  shownAt = Date.now();
  layer.querySelector('.at-bg').src = g.backdrop_url;
  layer.querySelector('.at-logo').src = g.logo_url;
  layer.querySelector('.at-logo').alt = g.title;
  layer.querySelector('.at-cover').src = g.cover_url;
  const info = [g.platform_name, g.release_year].filter(Boolean).join('  ·  ');
  layer.querySelector('.at-info').textContent = info;
  const video = layer.querySelector('video');
  video.style.removeProperty('--ar');
  video.src = `/api/videos/file?kind=rom&id=${encodeURIComponent(g.id)}${g.theme ? '&variant=theme' : ''}`;
  stopMusic();
  if (g.music && musicFirst()) startMusic(g, video);
  else videoSound(video);
  clipTimer = setTimeout(next, CLIP_MAX_MS);
  // The pieces start off the screen: a moment later they slide in.
  const shown = layer;
  setTimeout(() => shown.classList.remove('away'), 60);
}
/** The pieces slide out, and the next game's slide in. */
function next() {
  if (!layer || leaving) return;
  leaving = true;
  clearTimeout(clipTimer);
  stopMusic();
  layer.classList.add('away');
  swapTimer = setTimeout(async () => {
    at++;
    // Every game in the list has had a turn: ask for a fresh one, so a large library is not the same few hundred over and over.
    if (at >= queue.length) {
      const shown = layer;
      try { const data = await host.api('/roms/attract'); if (data.items?.length) queue = data.items; } catch { /* the same list again */ }
      if (layer !== shown) return;
      at = 0;
    }
    show();
  }, SLIDE_MS);
}

function build() {
  layer = document.createElement('div');
  layer.id = 'attract';
  layer.className = 'away';
  layer.innerHTML = `<img class="at-bg" alt="" /><img class="at-logo" alt="" />
    <div class="at-window"><video playsinline preload="auto"></video></div>
    <img class="at-cover" alt="" /><div class="at-info"></div><div class="at-hint">Press any key or click to return</div>`;
  const video = layer.querySelector('video');
  video.addEventListener('loadedmetadata', () => { if (video.videoWidth && video.videoHeight) video.style.setProperty('--ar', String(video.videoWidth / video.videoHeight)); });   // the frame takes the video's own shape
  video.addEventListener('playing', () => { failed = 0; });
  video.addEventListener('ended', () => { if (Date.now() - shownAt < CLIP_MIN_MS) { video.currentTime = 0; video.play().catch(next); } else next(); });
  video.addEventListener('error', () => { if (!layer) return; if (++failed >= Math.min(5, queue.length)) stop(); else next(); });
  (document.fullscreenElement || document.body).append(layer);   // Big Screen in full screen only draws what is inside it
}

/** Starts now. `asked` is the Preview button: it does not wait for the person to be idle. */
export async function start(asked = false) {
  if (layer || starting || !host) return;
  starting = true;
  const since = last;
  // A browser only allows full screen straight from a click, so only the Preview button can ask for it.
  if (asked && canFull() && !document.fullscreenElement) { wentFull = true; document.documentElement.requestFullscreen().catch(() => { wentFull = false; }); }
  try {
    const data = await host.api('/roms/attract');
    if (data.count < MIN || !data.items?.length) return;
    if (!asked && (last !== since || !quietEnough())) return;   // the person came back while the list was being read
    queue = data.items; at = 0; failed = 0;
    build();
    document.dispatchEvent(new CustomEvent('gs-music-stop'));   // music left playing from a tile would sound under the videos
    clearTimeout(closing);
    document.body.classList.add('attract-on');
    show();
  } catch { /* not signed in any more, or the server is away: try again after another wait */ }
  finally { starting = false; last = Date.now(); if (!layer) leaveFull(); }
}

export function stop() {
  if (!layer) return;
  clearTimeout(clipTimer);
  clearTimeout(swapTimer);
  const gone = layer;
  layer = null;
  stopMusic();
  const video = gone.querySelector('video');
  video.pause(); video.removeAttribute('src'); video.load();
  last = Date.now();
  leaveFull();
  // Left up for a moment, so the click or the controller press that ended it does not also act on the page underneath.
  gone.classList.add('closing');
  closing = setTimeout(() => { gone.remove(); document.body.classList.remove('attract-on'); }, CLOSE_MS);
}

const canFull = () => Boolean(document.fullscreenEnabled);   // not on an iPhone
function leaveFull() { if (!wentFull) return; wentFull = false; if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }

/** The full screen buttons ([data-fullscreen]): the whole app, which Attract mode then fills too. Escape leaves it, as the browser does. */
function initFullScreen() {
  if (!canFull()) { document.body.classList.add('no-fullscreen'); return; }
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('[data-fullscreen]')) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  });
  // Escape in full screen leaves it without the page hearing the key: the preview ends with it.
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && wentFull) { wentFull = false; stop(); } });
}

const padPressed = () => [...(navigator.getGamepads?.() || [])].some((p) => p && (p.buttons.some((b) => b.pressed || b.value > 0.5) || (p.axes || []).slice(0, 2).some((a) => Math.abs(a) > 0.6)));

export function initAttract(h) {
  host = h;
  initFullScreen();
  const act = () => { last = Date.now(); };
  for (const ev of ['pointermove', 'pointerdown', 'wheel', 'touchstart', 'scroll']) window.addEventListener(ev, act, { passive: true, capture: true });
  window.addEventListener('keydown', (e) => { act(); if (document.body.classList.contains('attract-on')) { e.preventDefault(); e.stopImmediatePropagation(); stop(); } }, true);
  window.addEventListener('click', (e) => { if (e.target.closest?.('#attract')) { e.preventDefault(); e.stopImmediatePropagation(); stop(); } }, true);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stop(); });
  setInterval(() => {
    if (padPressed()) { act(); stop(); }
  }, 100);
  setInterval(() => {
    if (!layer && isOn() && Date.now() - last >= IDLE_MS && quietEnough()) start();
  }, 5000);
}
