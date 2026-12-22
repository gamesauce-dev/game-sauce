// Game videos (kept by src/lib/emumovies.js) in the interface:
//  * the details window (Library, Physical, Digital): a game's page puts an empty
//      <div class="vid-slot" data-kind="rom|physical|digital" data-id="…" [data-store="xbox"]></div>
//    in it. If the game has a video it plays, looping, in place of the cover at the top (a game with a theme video as well plays the two in turn, and one with only a theme video plays that); if not and EmuMovies is set up, a "Find video"
//    button asks for it. Nothing is downloaded by opening a window.
//  * tiles: a tile of a game that already has a video carries data-vid="rom:12" / "physical:7" / "digital:xbox:halo-infinite-xone"; hovering it
//    for a moment opens a small pop-out window beside it with the video playing: the game's theme video when it has one (data-theme="1"), else its gameplay video. Tiles never download anything: only videos already kept play.
import { t } from './i18n.js';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const query = (slot) => new URLSearchParams({ kind: slot.dataset.kind, id: slot.dataset.id, ...(slot.dataset.store ? { store: slot.dataset.store } : {}) }).toString();
/* Sound is on by default in the details window. If the person turns it off (or on again) with the video's own control, that choice is remembered on this device. */
const MUTE_KEY = 'gamesauce_video_muted';
const wantMuted = () => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } };
const saveMuted = (m) => { try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* not kept */ } };
/** Starts a video with the person's sound choice. A browser may refuse sound before the person has touched the page: it then plays muted (not remembered) and says so. */
function startWithSound(v, onBlocked = () => {}) {
  let expected = wantMuted(); v.muted = expected;
  v.addEventListener('volumechange', () => { if (v.muted !== expected) { expected = v.muted; saveMuted(v.muted); } });   // a change we did not make is the person's
  v.addEventListener('timeupdate', () => { if (!v.isConnected || !v.offsetParent) v.pause(); });   // a video that is no longer on screen (its window or page was left) stops, sound and all
  const go = v.play?.();
  if (go?.catch) go.catch(() => { if (!expected) { expected = true; v.muted = true; v.play?.().catch(() => {}); onBlocked(); } });
}
/** Plays the clips in turn, one after the other, on one video element (so the sound choice carries over). With one clip it just loops. */
function playInTurn(v, clips, start = 0) {
  v.clips = clips; v.loop = clips.length < 2;
  let at = start;
  v.src = clips[at];
  if (clips.length < 2) return;
  const next = () => {
    at = (at + 1) % v.clips.length;
    v.dataset.switching = '1';   // the game music stays faded out while the next clip loads (public/music.js)
    v.src = v.clips[at]; v.play?.().catch(() => {});
  };
  v.addEventListener('ended', next);
  v.addEventListener('playing', () => { delete v.dataset.switching; });
  v.addEventListener('error', () => {   // a clip that will not play is dropped: the other one loops
    if (v.clips.length < 2) return;
    delete v.dataset.switching;
    v.clips = v.clips.filter((_, i) => i !== at); at = 0; v.loop = true;
    v.src = v.clips[0]; v.play?.().catch(() => {});
  });
}
const mb = (b) => `${Math.max(1, Math.round(b / 1048576))} MB`;

async function call(path, options) {
  const res = await fetch(path, { credentials: 'same-origin', headers: options?.body ? { 'Content-Type': 'application/json' } : undefined, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ───────────── details window ───────────── */

/** A soft backdrop for the bars around a video: the game's cover, enlarged and blurred (or, with no cover, the colour gradient the cover box has). `from` is the box that holds the cover. */
function backdropFrom(from) {
  const d = document.createElement('div');
  d.className = 'vid-back'; d.setAttribute('aria-hidden', 'true');
  const img = from?.querySelector?.('img');
  const src = img && img.style.display !== 'none' ? (img.currentSrc || img.getAttribute('src') || '') : '';
  if (src) d.style.backgroundImage = `url("${src.replace(/"/g, '%22')}")`;
  else { const g = from ? getComputedStyle(from).backgroundImage : ''; d.style.backgroundImage = g && g !== 'none' ? g : 'linear-gradient(160deg, #2a2f45, #12141a)'; }
  return d;
}
const EXPAND_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>';
const fullscreen = (el) => { try { (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el); } catch { /* not allowed here */ } };

/** The video in a large overlay over the page (Esc, the close button or a click outside puts it back). It carries on from where the small one was. */
function enlarge(small) {
  if (document.querySelector('.vid-lightbox')) return;
  const wasPlaying = !small.paused; small.pause();
  const box = document.createElement('div');
  box.className = 'vid-lightbox'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Game video');
  const v = document.createElement('video');
  const clips = small.clips, shown = Math.max(0, clips.findIndex((c) => small.src.endsWith(c)));
  playInTurn(v, clips, shown); v.controls = true; v.autoplay = true; v.playsInline = true;
  const from = small.currentTime;
  v.addEventListener('loadedmetadata', () => { try { v.currentTime = from; } catch { /* starts from the beginning */ } }, { once: true });
  v.addEventListener('dblclick', () => fullscreen(v));
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'vid-close'; x.title = 'Close'; x.setAttribute('aria-label', 'Close'); x.textContent = '\u2715';
  box.append(backdropFrom(small.parentElement), v, x); document.body.appendChild(box);
  const onKey = (e) => { if (e.key === 'Escape' && !document.fullscreenElement) { e.stopPropagation(); close(); } };
  const close = () => { document.removeEventListener('keydown', onKey, true); const at = v.currentTime, src = v.src; v.pause(); box.remove();
    const resume = () => { try { small.currentTime = at; } catch { /* kept */ } if (wasPlaying) small.play?.().catch(() => {}); };
    if (small.src === src) resume();
    else { small.clips = v.clips; small.addEventListener('loadedmetadata', resume, { once: true }); small.src = src; }   // the large player had moved on to the other video
  };
  document.addEventListener('keydown', onKey, true);
  x.addEventListener('click', close);
  box.addEventListener('click', (e) => { if (e.target === box) close(); });
  startWithSound(v);
}

/** The video takes the cover's place at the top of the window; the button beside the note puts the cover back (and the video again). */
function playInCover(slot, clips) {
  const cover = slot.closest('#drawer-body')?.querySelector('.detail-cover');
  if (!cover || cover.querySelector('.vid-cover')) return false;
  const v = document.createElement('video');
  v.className = 'vid-cover'; playInTurn(v, clips); v.autoplay = true; v.controls = true; v.playsInline = true; v.preload = 'auto';
  v.setAttribute('aria-label', 'Game video');
  cover.classList.add('has-video'); cover.appendChild(backdropFrom(cover)); cover.appendChild(v);
  const big = document.createElement('button');
  big.type = 'button'; big.className = 'vid-expand'; big.title = 'Enlarge the video'; big.setAttribute('aria-label', 'Enlarge the video'); big.innerHTML = EXPAND_ICON;
  big.addEventListener('click', () => enlarge(v));
  cover.appendChild(big);
  v.addEventListener('dblclick', () => fullscreen(v));   // double-click: the whole screen
  startWithSound(v, () => { const n = slot.querySelector('.vid-note'); if (n && !n.querySelector('.vid-sound')) n.insertAdjacentHTML('beforeend', '<span class="vid-sound">Playing without sound: use the video\'s speaker button for sound.</span>'); });
  return true;
}

/* ───── Find assets: this game's video, covers, spine, disc art, back and manual, whatever is missing (one game, when asked) ───── */
const ASSET_NAME = { video: 'video', cover: 'cover', spine: 'spine', disc: 'disc art', back: 'back', manual: 'manual', logo: 'logo', marquee: 'marquee', fanart: 'background' };
const FIND_TIP = "Look for this game's video, cover, spine, disc art, back and manual, and keep whatever is missing. Nothing you added yourself is replaced.";
const names = (list) => list.map((k) => t(ASSET_NAME[k] || k)).join(', ');
/** "video, cover": the words for what was added, for a message (used by the look-up-again buttons too). */
export const assetWords = (got) => names(got || []);

async function findAssets(slot, btn, msg) {
  btn.disabled = true; msg.textContent = t('looking…');
  try {
    const r = await call('/api/videos/assets?' + query(slot), { method: 'POST', body: JSON.stringify({ force: true }) });
    const got = r.got || [], res = r.results || {};
    const none = Object.keys(res).filter((k) => res[k] === 'none'), failed = Object.keys(res).filter((k) => res[k] === 'failed');
    const parts = [];
    // each part is a whole sentence of its own; a reason from the server is translated on its own
    if (got.length) parts.push(t('Added: {list}.', { list: names(got) }));
    if (failed.length) parts.push(t('Could not keep: {list}.', { list: names(failed) + (r.errors ? ' (' + Object.values(r.errors).map((e) => t(e)).join('; ') + ')' : '') }));
    if (none.length) parts.push(t('Not available: {list}.', { list: names(none) + (r.why ? ' (' + t(r.why) + ')' : '') }));
    const message = parts.length ? parts.join(' ') : t('Nothing is missing.');
    if (got.length) { document.dispatchEvent(new CustomEvent('gs-assets-changed', { detail: { kind: slot.dataset.kind, id: slot.dataset.id, store: slot.dataset.store || '', message } })); return; }   // the window is drawn again with what arrived
    msg.textContent = message; btn.disabled = false;
  } catch (err) { btn.disabled = false; msg.textContent = err.message; }
}

function show(slot, s) {
  if (!slot.isConnected) return;
  const finder = (label, cls = 'btn') => `<button class="${cls} vid-find" type="button" title="${esc(FIND_TIP)}">${label}</button> <span class="hint vid-msg" role="status"></span>`;
  if (s.available) {
    const src = `/api/videos/file?${query(slot)}`;
    const clips = [s.gameplay && src, s.theme && `${src}&variant=theme`].filter(Boolean);
    const inCover = playInCover(slot, clips);
    slot.innerHTML = inCover
      ? `<p class="hint vid-note">${esc(t('Video'))}${s.bytes ? ` (${esc(mb(s.bytes))})` : ''}${s.source ? ` · ${esc(s.source)}` : ''} <button type="button" class="btn btn-sm vid-toggle">Show cover</button> ${s.can_fetch ? finder('Find missing assets', 'btn btn-sm') : ''}</p>`
      : `<div class="section-label">Video</div><video class="vid-player" controls preload="metadata" playsinline></video>${s.bytes ? `<p class="hint">${esc(mb(s.bytes))}${s.source ? ` · ${esc(s.source)}` : ''}</p>` : ''}${s.can_fetch ? `<p class="hint">${finder('Find missing assets', 'btn btn-sm')}</p>` : ''}`;
    const player = slot.querySelector('.vid-player');
    if (player) playInTurn(player, clips);
    const tg = slot.querySelector('.vid-toggle');
    tg?.addEventListener('click', () => {
      const cover = slot.closest('#drawer-body')?.querySelector('.detail-cover'), v = cover?.querySelector('.vid-cover'); if (!cover || !v) return;
      const art = cover.classList.toggle('show-art');
      if (art) v.pause(); else v.play?.().catch(() => {});
      tg.textContent = art ? 'Show video' : 'Show cover';
    });
    const fb = slot.querySelector('.vid-find'); fb?.addEventListener('click', () => findAssets(slot, fb, slot.querySelector('.vid-msg')));
    return;
  }
  if (!s.can_fetch) { slot.innerHTML = ''; return; }   // no source is set up: no empty section
  slot.innerHTML = '';   // nothing to show: "Refresh metadata" (or Look up again) fetches the video and the pictures a game is missing, so there is no empty section here
}

async function fill(slot) {
  if (slot.dataset.vidState) return;
  slot.dataset.vidState = '1';
  try { show(slot, await call('/api/videos/status?' + query(slot))); }
  catch { slot.innerHTML = ''; }   // a quiet failure: the window works without a video
}

const scan = (root) => (root.querySelectorAll ? root.querySelectorAll('.vid-slot') : []).forEach(fill);
new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches?.('.vid-slot')) fill(n); else scan(n); } })
  .observe(document.documentElement, { childList: true, subtree: true });
scan(document);

/* A video in the details window stops when the window is closed. (Closing only hides the window, and a hidden video would otherwise play on, with its sound.) */
const drawerEl = document.getElementById('drawer');
if (drawerEl) new MutationObserver(() => { if (drawerEl.classList.contains('hidden')) drawerEl.querySelectorAll('video').forEach((v) => v.pause()); }).observe(drawerEl, { attributes: true, attributeFilter: ['class'] });

/* ───────────── tile preview on hover ───────────── */

const canHover = window.matchMedia?.('(hover: hover)').matches !== false;
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
let hoverTile = null, hoverTimer = 0, hoverVideo = null;

function srcFor(id, theme = false) {
  const [kind, a, b] = String(id).split(':');
  const q = new URLSearchParams(kind === 'digital' ? { kind, store: a, id: b } : { kind, id: a });
  if (theme) q.set('variant', 'theme');   // the game's theme video
  return `/api/videos/file?${q}`;
}
function stopPreview() {
  clearTimeout(hoverTimer); hoverTimer = 0;
  if (hoverVideo) hoverVideo.pause();
  document.querySelector('.vid-pop')?.remove();
  hoverVideo = null; hoverTile = null;
}
/** A small window beside the tile (to its right, or its left when there is no room) with the video playing. It never takes the mouse, so moving on closes it. */
function startPreview(tile) {
  if (tile.closest('.selecting, .bulk-mode')) return;   // not while picking tiles
  const pop = document.createElement('div');
  pop.className = 'vid-pop'; pop.setAttribute('aria-hidden', 'true');
  const v = document.createElement('video');
  v.src = srcFor(tile.dataset.vid, tile.dataset.theme === '1'); v.muted = true; v.loop = true; v.playsInline = true; v.autoplay = true; v.preload = 'auto';
  const cap = document.createElement('div');
  cap.className = 'vid-pop-cap'; cap.textContent = (tile.querySelector('.card-title')?.textContent || tile.getAttribute('aria-label') || '').trim();
  pop.append(backdropFrom(tile.querySelector('.card-cover, .rl-art')), v, cap);
  v.addEventListener('error', () => { if (hoverVideo === v) stopPreview(); });   // the file has gone: nothing is shown
  v.addEventListener('playing', () => pop.classList.add('on'));
  document.body.appendChild(pop); hoverVideo = v;
  const r = tile.getBoundingClientRect(), w = Math.min(420, Math.round(window.innerWidth * 0.4)), gap = 12;
  const h = Math.round(w * 9 / 16) + (cap.textContent ? 30 : 0);
  pop.style.width = w + 'px';
  const left = r.right + gap + w <= window.innerWidth - 8 ? r.right + gap : Math.max(8, r.left - gap - w);
  pop.style.left = left + 'px';
  pop.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, r.top + r.height / 2 - h / 2)) + 'px';
  v.play?.().catch(() => {});
}
if (canHover) {
  document.addEventListener('mouseover', (e) => {
    const tile = e.target.closest?.('[data-vid]');
    if (tile === hoverTile) return;
    stopPreview();
    if (!tile || calm()) return;
    hoverTile = tile;
    hoverTimer = setTimeout(() => startPreview(tile), 450);   // a moment's rest, so moving across the list starts nothing
  });
  document.addEventListener('mouseleave', stopPreview);
  document.addEventListener('scroll', stopPreview, true);
}
