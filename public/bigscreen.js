// Big Screen: the Library for a PC on the TV, driven by a gamepad (or the keyboard). Three screens:
//   platforms  a row of family tiles (Sony, Nintendo...), with Favourites and Collections (when you have any) on a row of their own below it; then the platforms of the family chosen;
//   games      the games of a platform, your favourites or one collection as a wheel, the one in the middle large;
//   game       a menu on the left (Play, Favourite, Add to Collection, Broken, Hide), the cover, and the details.
// On top of those: the collection chooser, a keyboard to type a name with the pad, and a question (hide from everyone?).
// The pad is read by public/gamepad.js, which sends what was pressed to this layer as a 'cv-pad' event (the same way the cover carousel is driven).
import { trackLaunch } from './launch-progress.js';   // the progress card for Play on this PC
import { pagedGames } from './paged.js';
import { pcGamesPath, pcGamesOf, pcLaunchUrl } from './pc-id.js';
import { thumb } from './thumb.js';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const HEX = /^#[0-9a-f]{6}$/i;
const PAGE = 500, MAX = 3000;       // games fetched for one platform, a page at a time

/** Where a game sits on the wheel for its distance `o` from the middle one (0 = middle). Pure, so it can be tested. */
export function wheelStyle(o) {
  const a = Math.abs(o);
  return {
    y: o === 0 ? 0 : Math.sign(o) * (13.5 + (a - 1) * 5.4),                       // em, up (-) or down (+) from the middle
    scale: o === 0 ? 1 : Math.max(0.55, 0.8 - (a - 1) * 0.1),
    opacity: a > 4 ? 0 : o === 0 ? 1 : Math.max(0.12, 0.6 - (a - 1) * 0.16)
  };
}

/** A game's own pictures for Big Screen: its logo and its marquee, when it has them. An imported one (logo_url, marquee_url) comes first; a game matched by ScreenScraper also keeps them as "wheel" and "marquee". */
export const gameLogo = (g) => g?.logo_url || (g?.media?.wheel ? `/api/roms/${g.id}/media/wheel` : '');
export const gameMarquee = (g) => g?.marquee_url || (g?.media?.marquee ? `/api/roms/${g.id}/media/marquee` : '');

/** What the wheel shows for a game: its logo (a clear logo looks best), else its marquee (a banner), else the cover. Your own pictures from your folders come first, then fetched ones. */
export const wheelArt = (g) => (g?.art_from?.logo === 'folder' && g.logo_url) || (g?.art_from?.marquee === 'folder' && g.marquee_url) || g?.logo_url || g?.marquee_url || gameLogo(g) || gameMarquee(g);

/** The picture of a game in the PlayStation 3 cross bar. Best available (the default): a clear logo, else a marquee, a screenshot, then the box. Or only logos, only screenshots, only the box. null when it has none. */
export const xmbArt = (g, mode = 'auto') => {
  const logo = wheelArt(g), shot = g?.media?.screenshot ? `/api/roms/${g.id}/media/screenshot` : '', box = g?.cover_url || '';
  const order = mode === 'logo' ? [[logo, 'logo']] : mode === 'screenshot' ? [[shot, 'shot'], [gameBackdrop(g), 'shot'], [box, 'box']] : mode === 'box' ? [[box, 'box']] : [[logo, 'logo'], [shot, 'shot'], [box, 'box']];
  const hit = order.find(([u]) => u);
  return hit ? { src: hit[0], kind: hit[1] } : null;
};

/** The picture behind a game: its own background art (imported, or a ScreenScraper match's fan art), else a screenshot; null when it has neither (the cover is blurred instead). */
export const gameBackdrop = (g) => g?.backdrop_url || (g?.media?.fanart ? `/api/roms/${g.id}/media/fanart` : g?.media?.screenshot ? `/api/roms/${g.id}/media/screenshot` : '');

/** The sounds of Big Screen: short tones made on the spot (no files), switched off with Start, the speaker in the top bar or M. The choice is kept on this device. */
const MUTE_KEY = 'gamesauce_bs_muted';
const muted = () => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } };
let audio = null;
const TONES = { move: [[760, 0.05, 0.3]], select: [[620, 0.07, 0.38], [930, 0.1, 0.38]], back: [[560, 0.07, 0.34], [380, 0.1, 0.34]], error: [[180, 0.2, 0.34]], end: [[440, 0.05, 0.09], [350, 0.09, 0.07]], key: [[1000, 0.04, 0.24]] };   // [pitch in Hz, length in s, volume 0 to 1]
export function sfx(kind) {
  if (muted() || !(TONES[kind] || kind === 'whoosh' || kind === 'pageleft' || kind === 'pageright')) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume?.().catch(() => {});
    let t = audio.currentTime;
    if (kind === 'pageleft' || kind === 'pageright') {   // a blade changing: a page turning, made of two soft strokes of paper-like noise that sweep up (right) or down (left), with a faint low thump at the start
      const up = kind === 'pageright', len = 0.3, n = Math.floor(audio.sampleRate * len), buf = audio.createBuffer(1, n, audio.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) { const x = i / n; d[i] = (Math.random() * 2 - 1) * Math.sin(Math.PI * x) ** 2 * (0.6 + 0.4 * Math.sin(x * 38)); }
      const src = audio.createBufferSource(), hp = audio.createBiquadFilter(), bp = audio.createBiquadFilter(), g = audio.createGain();
      src.buffer = buf; hp.type = 'highpass'; hp.frequency.value = 900; bp.type = 'bandpass'; bp.Q.value = 0.7;
      bp.frequency.setValueAtTime(up ? 2200 : 5200, t); bp.frequency.exponentialRampToValueAtTime(up ? 5200 : 2200, t + len);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      src.connect(hp); hp.connect(bp); bp.connect(g); g.connect(audio.destination); src.start(t);
      const o = audio.createOscillator(), og = audio.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(up ? 150 : 190, t); o.frequency.exponentialRampToValueAtTime(up ? 190 : 150, t + 0.1);
      og.gain.setValueAtTime(0.12, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      o.connect(og); og.connect(audio.destination); o.start(t); o.stop(t + 0.12);
      return;
    }
    if (kind === 'whoosh') {   // a blade changing: a short rush of filtered noise that rises and fades
      const len = 0.22, n = Math.floor(audio.sampleRate * len), buf = audio.createBuffer(1, n, audio.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      const src = audio.createBufferSource(), f = audio.createBiquadFilter(), g = audio.createGain();
      src.buffer = buf; f.type = 'bandpass'; f.Q.value = 0.8; f.frequency.setValueAtTime(500, t); f.frequency.exponentialRampToValueAtTime(2800, t + len);
      g.gain.setValueAtTime(0.16, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      src.connect(f); f.connect(g); g.connect(audio.destination); src.start(t); return;
    }
    for (const [freq, len, vol] of TONES[kind]) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = kind === 'error' ? 'sawtooth' : 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + len + 0.02); t += len * 0.9;
    }
  } catch { /* no audio on this device: Big Screen stays silent */ }
}

/** The menu of the game screen. Pure, so it can be tested. */
export function gameMenu(g, playOnly = false) {   // a play-only account cannot collect, mark or hide games
  const items = [
    { k: 'play', label: 'Play' },
    { k: 'fav', label: 'Favourite', on: Boolean(g?.favorite) },   // a toggle: the word stays, it turns gold when it is on
    { k: 'coll', label: 'Add to Collection' },
    ...(g?.manual_url ? [{ k: 'manual', label: 'Read Manual' }] : []),
    { k: 'broken', label: 'Broken', on: Boolean(g?.broken) },   // a toggle too: the word stays, it turns red when it is on
    { k: 'hide', label: 'Hide' }
  ];
  if (g?.digital) return items.filter((m) => ['play', 'fav'].includes(m.k) && !(playOnly && m.k === 'fav'));   // a PC game from the Digital Library: Play and Favourite
  return playOnly ? items.filter((m) => !['coll', 'broken', 'hide'].includes(m.k)) : items;
}

/** A PC game from the Digital Library (Steam, GOG, Epic or added by hand), shaped like a Library game so the wheel, the cross bar and the game page can show it. Only those that can be started on this PC are listed. */
const PC_STORE_NAMES = { steam: 'Steam', gog: 'GOG', epic: 'Epic Games', pc: 'PC', ea: 'EA', ubisoft: 'Ubisoft', xbox: 'Xbox' };
export function pcGame(d) {
  const store = d.store || 'steam';
  const source = store === 'steam' ? 'steam' : d.pc_play?.store || store;   // the launcher that starts it; 'own' is a game added by hand
  const name = source === 'own' ? 'Added' : PC_STORE_NAMES[source] || 'PC';
  const hours = d.hours ? `${Number(d.hours).toLocaleString()} hours played` : 'Not played yet';
  const last = d.last_played ? ` · last played ${new Date(d.last_played * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : '';
  return { id: store + ':' + d.app_id, digital: true, store, app_id: String(d.app_id), title: d.name, sort_title: d.name, platform: store === 'steam' ? 'steam' : 'pc', source, source_name: name, platform_name: name, platform_accent: '#1b6aa5', genre: name, cover_url: d.cover_url || '', cover_fallback_url: d.cover_fallback_url || '', favorite: Boolean(d.favourite), launch_url: pcLaunchUrl(d), description: `${hours}${last}. ${store === 'steam' ? 'Starts in Steam on this PC.' : 'Starts on this PC.'}`, playable: false, release_year: null };
}

/** The tabs over the PC games grid: everything, your favourites, then each source that has games. Pure, so it can be tested. */
export function pcTabs(games) {
  const count = (f) => games.filter(f).length;
  return [{ id: 'all', name: 'All', n: games.length }, { id: 'fav', name: 'Favourites', n: count((g) => g.favorite) },
    ...['steam', 'gog', 'epic', 'own'].map((id) => ({ id, name: id === 'own' ? 'Added' : PC_STORE_NAMES[id], n: count((g) => g.source === id) }))]
    .filter((t) => t.id === 'all' || t.n > 0);
}
export const pcFilter = (games, tab) => (tab === 'all' ? games : games.filter((g) => (tab === 'fav' ? g.favorite : g.source === tab)));
/** Where the highlight goes in a grid of `n` tiles, `cols` wide. Down from the row above a short last row lands on its last tile. */
export function pcMove(i, dir, cols, n) {
  if (dir === 'left') return Math.max(0, i - 1);
  if (dir === 'right') return Math.min(n - 1, i + 1);
  if (dir === 'up') return i - cols < 0 ? i : i - cols;
  return Math.floor(i / cols) === Math.floor((n - 1) / cols) ? i : Math.min(n - 1, i + cols);
}

/** The on-screen keyboard (to name a collection with the pad), and how the pad moves over it. Pure, so it can be tested. */
export const KEYBOARD = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '-'],
  ['shift', 'z', 'x', 'c', 'v', 'b', 'n', 'm', '.', 'back'],
  ['space', 'cancel', 'done']
];
export function kbMove(r, c, dir) {
  const rows = KEYBOARD;
  if (dir === 'left') return [r, Math.max(0, c - 1)];
  if (dir === 'right') return [r, Math.min(rows[r].length - 1, c + 1)];
  const r2 = dir === 'up' ? Math.max(0, r - 1) : Math.min(rows.length - 1, r + 1);
  if (r2 === r) return [r, c];
  const from = rows[r].length, to = rows[r2].length;
  return [r2, from <= 1 ? 0 : Math.max(0, Math.min(to - 1, Math.round(c * (to - 1) / (from - 1))))];
}

/** Tell public/music.js which game is highlighted ('' for one with no music), and when a game is started on this PC. */
const musicRest = (g) => document.dispatchEvent(new CustomEvent('gs-music-rest', { detail: { key: g?.has_music && !g.digital && g.id != null ? `rom:${g.id}` : '' } }));
/** Sounds off in Big Screen silences the game music too (and on brings it back). */
const musicMute = (on) => document.dispatchEvent(new CustomEvent('gs-music-mute', { detail: { muted: Boolean(on) } }));
const musicStop = () => document.dispatchEvent(new CustomEvent('gs-music-stop'));
let root = null, off = null;

/** Open Big Screen. host: { api, toast, platforms(), user(), openPlayer(rom), platformIcon?(p, size), kiosk?: boolean, start?: { platform } }. */
export function openBigScreen(host) {
  if (root) return;
  const st = { steamCount: 0, screen: 'platforms', level: 0, row: 0, pis: [0, 0], sub: null, fam: null, plat: null, src: null, plats: [], pi: 0, games: [], gi: 0, mi: 0, lp: null, cache: new Map(), peek: new Map(), tok: 0, bg: 0, favCount: 0, colls: [], dirty: false };
  const noLauncher = () => host.user()?.can_download === false;
  const known = () => (noLauncher() ? [] : st.lp);
  const launchable = (slug) => known() === null || known().includes(slug) || (slug === 'xbla' && known().includes('xbox360'));   // an Xbox Live Arcade game starts in the Xbox 360 emulator
  const isAdmin = () => host.user()?.role === 'admin';
  const accent = (p) => (HEX.test(p?.accent || '') ? p.accent : HEX.test(p?.family_colour || '') ? p.family_colour : '#3b82f6');
  // The platforms this PC's emulator setup reports as ready (Set up emulators / Check my PC) show with all their games; a platform with no emulator here still shows if some of its games play in the browser (with just those). An account that cannot use the launcher gets the platforms that play in the browser.
  // Until the launcher has reported once, nothing is known, so every platform shows (and a note says how to narrow it).
  const platList = () => (host.platforms() || [])
    .map((p) => (noLauncher() || !launchable(p.slug) ? { ...p, visible_count: p.playable_count || 0 } : p))   // no emulator for it on this PC: it still shows, with the games that play in the browser
    .filter((p) => count(p) > 0)
    .sort((a, b) => String(a.family || '').localeCompare(String(b.family || '')) || (a.generation || 99) - (b.generation || 99) || String(a.name).localeCompare(b.name));
  const count = (p) => Math.max(0, ((p.visible_count ?? p.count) || 0) - (p.multidisc_count || 0));   // a game on several discs cannot be started from here, so it is not counted
  const famColour = (p) => (HEX.test(p?.family_colour || '') ? p.family_colour : '#6b7280');
  const gameAccent = (g) => (HEX.test(g?.platform_accent || '') ? g.platform_accent : accent(st.plats.find((p) => p.slug === g?.platform)));
  // the first row: Favourites and Collections (when there are any), then the families; then the platforms of one family, or the collections
  const families = () => { const m = new Map(); for (const p of st.plats) { const k = p.family || 'Others'; if (!m.has(k)) m.set(k, { kind: 'family', name: k, colour: famColour(p), logo_v: p.family_logo_v, plate: p.family_logo_plate, plats: [], games: 0 }); const f = m.get(k); f.plats.push(p); f.games += count(p); } return [...m.values()]; };
  const extraItems = () => [...(st.favCount > 0 ? [{ kind: 'fav', name: 'Favourites', colour: '#e11d48', games: st.favCount }] : []), ...(st.steamCount > 0 ? [{ kind: 'steam', name: 'PC games', colour: '#1b6aa5', games: st.steamCount }] : []), ...(st.colls.length ? [{ kind: 'colls', name: 'Collections', colour: '#7c3aed', n: st.colls.length, covers: st.colls.flatMap((c) => (c.covers || []).slice(0, 1)).slice(0, 4) }] : [])];   // the row of their own below the families
  const collItems = () => st.colls.map((c) => ({ kind: 'collection', id: c.id, name: c.name, games: Number(c.count || 0), covers: (c.covers || []).slice(0, 4), colour: '#7c3aed' }));
  const switchRow = (r) => { if (r === st.row || (r === 1 && !extraItems().length)) return false; st.pis[st.row] = st.pi; st.row = r; st.pi = st.pis[r] || 0; return true; };
  const railItems = () => (st.level === 0 ? (st.row === 1 ? extraItems() : families()) : st.sub === 'colls' ? collItems() : (families().find((f) => f.name === st.fam)?.plats || []));
  const item = () => railItems()[st.pi];
  const game = () => st.games[st.gi];

  root = document.createElement('div');
  root.className = 'bs' + (/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) ? ' bs-lite' : '');
  // The look chosen in My account (public/bs-themes.css) applies on its own consoles only: useTheme(slug) puts the class on, or takes it off, as the screens change.
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Big Screen');
  root.innerHTML = `
    <div class="bs-bg" aria-hidden="true"><i class="bs-bgl a"></i><i class="bs-bgl b"></i><i class="bs-shade"></i></div>
    <div class="bs-top"><span class="bs-crumb" id="bs-crumb"></span><span class="bs-right"><button type="button" class="bs-snd" id="bs-snd" title="Navigation sounds (Start or M)"></button><span class="bs-clock" id="bs-clock"></span></span></div>
    <div class="bs-main" id="bs-main"></div>
    <div class="bs-hints" id="bs-hints" aria-hidden="true"></div>
    <div class="bs-toast" id="bs-toast" role="status" aria-live="polite"></div>`;
  document.body.appendChild(root);
  document.body.classList.add('bs-open');
  // Full screen, asked for while the click that opened this still counts (before anything is awaited). Refusal is fine: it fills the window
  // anyway, as when it opens by itself at start-up. Not on Linux, where the web view can stop the whole app when a page goes full screen.
  let wentFull = false;
  if (!(/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)) && document.fullscreenEnabled && !document.fullscreenElement) {
    wentFull = true;
    try { document.documentElement.requestFullscreen().catch(() => { wentFull = false; }); } catch { wentFull = false; }
  }
  const $ = (s) => root.querySelector(s);
  const prevFocus = document.activeElement;

  // ── the top bar and the hints ──
  const tick = () => {
    const el = $('#bs-clock'), d = new Date(); if (el) el.textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const wc = $('#wi-clock'); if (wc) wc.textContent = `${d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' }).replace(',', '')}   ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    const xc = $('#xm-clock'); if (xc) xc.innerHTML = `${esc(d.toLocaleDateString([], { day: '2-digit', month: '2-digit' }))} ${esc(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }))}<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 6.5V12l4 2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
  };
  tick(); const clock = setInterval(tick, 15000);
  const paintSnd = () => { const b = $('#bs-snd'); if (b) { b.textContent = muted() ? '♪ Off' : '♪ On'; b.classList.toggle('off', muted()); } };
  const toggleSound = () => { try { localStorage.setItem(MUTE_KEY, muted() ? '0' : '1'); } catch { /* not kept */ } paintSnd(); musicMute(muted()); say(muted() ? 'Sounds off.' : 'Sounds on.'); sfx('select'); };
  paintSnd(); if (muted()) musicMute(true);   // it opens with sounds already off: the music stays off as well
  const hint = (b, t) => `<span><i data-k="${b}">${b}</i>${t}</span>`;
  const paintHints = () => {
    const h = {
      platforms: [hint('A', 'Select'), st.level === 1 ? hint('B', 'Back') : (host.kiosk ? '' : hint('B', 'Close'))],
      pcgrid: [hint('A', 'Open'), hint('B', 'Back'), hint('LB RB', 'Source'), hint('Y', 'Play on this PC')],
      games: [hint('A', 'Open'), hint('B', 'Back'), hint('LB RB', 'Jump by letter'), hint('X', 'Play in browser'), hint('Y', 'Play on this PC')],
      game: [hint('A', 'Choose'), hint('B', 'Back'), hint('LB RB', 'Previous / next game'), hint('X', 'Play in browser'), hint('Y', 'Play on this PC')],
      pick: [hint('A', 'Add / remove'), hint('B', 'Done')],
      kbd: [hint('A', 'Type'), hint('X', 'Delete'), hint('Y', 'Space'), hint('B', 'Cancel')],
      confirm: [hint('A', 'Choose'), hint('B', 'Cancel')],
      manual: [hint('A', 'Fit the width'), hint('B', 'Close'), hint('LB RB', 'Page up / down'), hint('◀ ▶', 'Zoom'), hint('▲ ▼', 'Scroll')]
    }[st.screen] || [];
    const closeGame = () => '<span class="bs-closehint"><i>Select + Start</i>Hold in a game to close it</span>';   // gamepad.js closes a running game on this
    $('#bs-hints').innerHTML = (['pick', 'kbd', 'confirm', 'manual'].includes(st.screen) ? '' : closeGame()) + h.join('');
  };
  let toastTimer = 0;
  const say = (msg, bad = false) => { const t = $('#bs-toast'); if (!t) return; if (bad) sfx('error'); t.textContent = msg; t.classList.toggle('bad', bad); t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3200); };

  // ── the backdrop: a blurred picture and the platform's colour, crossfaded ──
  const setBackdrop = (url, colour, art = false) => {   // art: the game's own background picture (shown sharper than a blurred cover)
    root.style.setProperty('--ac', colour || '#3b82f6');
    st.bg = 1 - st.bg;
    const on = root.querySelector(st.bg ? '.bs-bgl.a' : '.bs-bgl.b'), offL = root.querySelector(st.bg ? '.bs-bgl.b' : '.bs-bgl.a');
    on.style.backgroundImage = url ? `url("${url}")` : 'none'; on.classList.toggle('art', Boolean(art && url)); on.classList.add('on'); offL.classList.remove('on');
  };

  // ── loading: the games of a platform, of your favourites, or of one collection ──
  const srcKey = (s) => (s.kind === 'platform' ? 'p:' + s.slug : s.kind === 'fav' ? 'fav' : s.kind === 'steam' ? 'steam' : 'c:' + s.id);
  const srcQuery = (s) => (s.kind === 'platform' ? { platform: s.slug } : s.kind === 'fav' ? { favorite: '1' } : { collection: String(s.id) });
  const usable = (g) => !g.missing && !g.multidisc && (g.playable || (!noLauncher() && launchable(g.platform)));   // a game this PC can start, in the browser or with its emulator
  const loadGames = (s) => {
    const key = srcKey(s);
    if (st.cache.has(key)) return st.cache.get(key);
    if (s.kind === 'steam') {   // the PC games that can be started on this PC (their Digital Library): a list of their own, not the Library's
      const sj = host.api(pcGamesPath()).then((d) => pcGamesOf(d).map(pcGame));
      st.cache.set(key, sj); sj.catch(() => st.cache.delete(key));
      return sj;
    }
    const job = pagedGames((offset) => {
      const q = new URLSearchParams({ ...srcQuery(s), sort: 'title', limit: String(PAGE), offset: String(offset) });
      if (s.kind === 'platform' && (host.user()?.play_only || !launchable(s.slug))) q.set('playable', '1');   // no emulator of this platform on this PC: only the games that play in the browser
      return host.api(`/roms?${q}`);
    }, s.kind === 'platform' ? (g) => !g.missing && !g.multidisc : usable, MAX);
    st.cache.set(key, job); job.catch(() => st.cache.delete(key));
    return job;
  };
  const peek = (s) => {   // a few games, for the picture behind a tile
    const key = srcKey(s);
    if (s.kind === 'steam') { if (!st.peek.has(key)) st.peek.set(key, loadGames(s).then((g) => g.filter((x) => x.cover_url).slice(0, 24)).catch(() => [])); return st.peek.get(key); }
    if (!st.peek.has(key)) { const q = new URLSearchParams({ ...srcQuery(s), sort: 'title', limit: '24' }); if (s.kind === 'platform' && (host.user()?.play_only || !launchable(s.slug))) q.set('playable', '1'); st.peek.set(key, host.api(`/roms?${q}`).then((d) => d.items.filter((g) => g.cover_url && !g.missing)).catch(() => [])); }
    return st.peek.get(key);
  };
  const forget = () => { st.cache.clear(); st.peek.clear(); };   // something changed (a favourite, a collection, a hidden game): the lists are fetched again when next opened

  // ── screen 1: the tiles ──
  const pico = (p, size = 56) => (host.platformIcon ? host.platformIcon(p, size) : '');
  const HEART = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
  const PCICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><path d="M10 8.5l4 2-4 2z" fill="currentColor"/></svg>';
  const STACK = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="2.5" width="14" height="9" rx="2" opacity=".35"/><rect x="3.5" y="5.5" width="17" height="10" rx="2" opacity=".6"/><rect x="2" y="9" width="20" height="12.5" rx="2.5"/></svg>';
  const mosaic = (covers) => `<span class="bs-mosaic" aria-hidden="true">${[0, 1, 2, 3].map((n) => `<i${covers?.[n] ? ` style="background-image:url('${esc(covers[n])}')"` : ''}></i>`).join('')}</span>`;
  // A logo set to have a light backing (Settings > Platforms), or every logo when the person asked for it, gets the class a look can draw a plate with.
  const plated = (x) => (x.plate || x.logo_plate || host.plateAll?.() ? ' bs-plate' : '');
  const tileHtml = (x, i, r = 0) => {
    const k = x.kind || 'platform';
    let colour = x.colour, inner, cls = '';
    if (k === 'family') inner = x.logo_v ? `<img${plated(x) ? ' class="bs-plate"' : ''} src="/api/platforms/families/logo?family=${encodeURIComponent(x.name)}&v=${x.logo_v}" alt="" draggable="false" />` : `<b>${esc(x.name)}</b>`;
    else if (k === 'platform') { colour = accent(x); inner = x.logo_v ? `<img${plated(x) ? ' class="bs-plate"' : ''} src="/api/platforms/${encodeURIComponent(x.slug)}/logo?v=${x.logo_v}" alt="" draggable="false" />` : `<span class="bs-pico">${pico(x)}</span><b>${esc(x.name)}</b>`; }
    else if (k === 'fav') { cls = ' bs-t-fav'; inner = `<span data-mos="fav">${mosaic([])}</span><span class="bs-ticon">${HEART}</span><span class="bs-ttxt"><b>Favourites</b><small>${plural(x.games, 'game')}</small></span>`; }
    else if (k === 'steam') { cls = ' bs-t-steam'; inner = `<span data-mos="steam">${mosaic([])}</span><span class="bs-ticon">${PCICON}</span><span class="bs-ttxt"><b>PC games</b><small>${plural(x.games, 'game')}</small></span>`; }
    else if (k === 'colls') { cls = ' bs-t-colls'; inner = `${mosaic(x.covers)}<span class="bs-ticon">${STACK}</span><span class="bs-ttxt"><b>Collections</b><small>${plural(x.n, 'collection')}</small></span>`; }
    else { cls = ' bs-t-coll'; inner = `${mosaic(x.covers)}<span class="bs-ticon">${STACK}</span><span class="bs-ttxt"><b>${esc(x.name)}</b><small>${plural(x.games, 'game')}</small></span>`; }
    return `<div class="bs-ptile${cls}" data-i="${i}" data-r="${r}" style="--pc:${esc(colour)}">${inner}</div>`;
  };
  const drawPlatforms = () => {
    musicStop(); useTheme(null); st.screen = 'platforms'; $('#bs-crumb').textContent = st.level === 0 ? 'Platforms' : st.sub === 'colls' ? 'Collections' : st.fam; paintHints();
    const items = railItems(), extras = st.level === 0 ? extraItems() : [];
    if (!items.length && !extras.length) { $('#bs-main').innerHTML = '<div class="bs-empty">No games in the Library yet.</div>'; return; }
    const two = extras.length > 0;
    if (st.level === 0 && st.row === 1 && !extras.length) st.row = 0;
    const main = st.level === 0 ? families() : items;
    $('#bs-main').className = 'bs-main' + (two ? ' two' : '');
    $('#bs-main').innerHTML = `<div class="bs-hero" id="bs-hero"></div><div class="bs-railwrap" id="bs-rw0"><div class="bs-rail" id="bs-rail">${main.map((x, n) => tileHtml(x, n, 0)).join('')}</div></div>${two ? `<div class="bs-railwrap r2" id="bs-rw1"><div class="bs-rail" id="bs-rail2">${extras.map((x, n) => tileHtml(x, n, 1)).join('')}</div></div>` : ''}`;
    focusPlatform(st.pi);
    if (two) fillMosaics();
  };
  const fillMosaics = () => {   // the covers behind the Favourites tile come from your favourite games
    if (st.steamCount > 0) peek({ kind: 'steam' }).then((g) => { const host_ = $('[data-mos="steam"]'); if (!host_ || !g.length) return; host_.innerHTML = mosaic(g.slice(0, 4).map((x) => x.cover_url)); }).catch(() => {});
    if (st.favCount > 0) peek({ kind: 'fav' }).then((g) => { const host_ = $('[data-mos="fav"]'); if (!host_ || !g.length) return; host_.innerHTML = mosaic(g.slice(0, 4).map((x) => x.cover_url)); }).catch(() => {});
  };
  const plural = (n, w) => `${Number(n).toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
  let heroTimer = 0;
  // A row that fits on the screen is centred as a whole (Favourites and Collections, a family with few platforms); a longer row keeps the chosen tile in the middle.
  const placeRail = (rail, idx) => { if (!rail) return; const tile = rail.querySelector('.bs-ptile'); const w = rail.parentElement.clientWidth, tw = tile?.offsetWidth || 0, step = tw + parseFloat(getComputedStyle(rail).gap || 0), total = rail.scrollWidth; rail.style.transform = `translateX(${Math.round(total > 0 && total <= w ? (w - total) / 2 : w / 2 - (idx * step + tw / 2))}px)`; };
  const focusPlatform = (i) => {
    const items = railItems(); st.pi = Math.max(0, Math.min(items.length - 1, i));
    const x = items[st.pi]; if (!x) return;
    const k = x.kind || 'platform', two = st.level === 0 && Boolean($('#bs-rw1'));
    root.querySelectorAll('.bs-ptile').forEach((t) => t.classList.toggle('on', Number(t.dataset.i) === st.pi && Number(t.dataset.r) === (st.level === 0 ? st.row : 0)));
    $('#bs-rw0')?.classList.toggle('dim', two && st.row === 1); $('#bs-rw1')?.classList.toggle('dim', two && st.row === 0);
    placeRail($('#bs-rail'), st.level === 0 && st.row === 1 ? (st.pis[0] || 0) : st.pi); placeRail($('#bs-rail2'), st.row === 1 ? st.pi : (st.pis[1] || 0));
    const ac = k === 'platform' ? accent(x) : x.colour;
    const logo = k === 'family' ? (x.logo_v ? `/api/platforms/families/logo?family=${encodeURIComponent(x.name)}&v=${x.logo_v}` : '') : k === 'platform' ? (x.logo_v ? `/api/platforms/${encodeURIComponent(x.slug)}/logo?v=${x.logo_v}` : '') : '';
    const pills = k === 'family' ? `<span class="bs-pill">${plural(x.plats.length, 'platform')}</span><span class="bs-pill dim">${plural(x.games, 'game')}</span>`
      : k === 'platform' ? `${x.manufacturer ? `<span class="bs-pill">${esc(x.manufacturer)}</span>` : ''}<span class="bs-pill dim">${plural(count(x), 'game')}</span>`
      : k === 'fav' || k === 'steam' ? `<span class="bs-pill dim">${plural(x.games, 'game')}</span>` : k === 'colls' ? `<span class="bs-pill dim">${plural(x.n, 'collection')}</span>` : `<span class="bs-pill dim">${plural(x.games, 'game')}</span>`;
    const art = k === 'fav' ? HEART : k === 'steam' ? PCICON : k === 'colls' || k === 'collection' ? STACK : '';
    $('#bs-hero').innerHTML = `${art ? `<div class="bs-heroart bs-ha-${k}" style="--pc:${esc(x.colour)}"><span class="bs-heroicon">${art}</span><div class="bs-heroname">${esc(x.name)}</div></div>` : logo ? `<img class="bs-herologo${plated(x)}" src="${logo}" alt="" />` : `<div class="bs-heroname">${esc(x.name)}</div>`}<div class="bs-facts">${pills}</div>`;
    setBackdrop(null, ac);
    clearTimeout(heroTimer);
    const s = k === 'family' ? { kind: 'platform', slug: x.plats[0].slug } : k === 'platform' ? { kind: 'platform', slug: x.slug } : k === 'fav' ? { kind: 'fav' } : k === 'steam' ? { kind: 'steam' } : k === 'collection' ? { kind: 'coll', id: x.id } : null;
    const token = st.pi + ':' + st.level + ':' + st.sub + ':' + st.row;
    if (!s) { if (k === 'colls' && st.colls[0]?.covers?.[0]) setBackdrop(st.colls[0].covers[0], ac); return; }
    heroTimer = setTimeout(async () => { const g = await peek(s); if (!root || st.screen !== 'platforms' || token !== st.pi + ':' + st.level + ':' + st.sub + ':' + st.row || !g.length) return; setBackdrop(g[Math.floor(Math.random() * g.length)].cover_url, ac); if (k === 'platform') loadGames(s).catch(() => {}); }, 350);   // the games load while the person looks at the platform
  };
  const enterSource = (src) => { st.src = src; if (src.kind === 'platform') st.plat = src.plat; st.gi = 0; drawGames(); };
  const leaveGames = () => {   // back from the wheel: to the tile row it came from
    st.screen = 'platforms';
    const s = st.src || { kind: 'platform' };
    if (s.kind === 'fav' || s.kind === 'steam') { st.level = 0; st.sub = null; st.fam = null; st.row = 1; st.pi = Math.max(0, extraItems().findIndex((x) => x.kind === s.kind)); }
    else if (s.kind === 'coll') { st.level = 1; st.sub = 'colls'; st.fam = null; st.pi = Math.max(0, collItems().findIndex((x) => x.id === s.id)); }
    else {
      const f = families().find((x) => x.name === (st.plat?.family || 'Others')) || families()[0];
      if (f && f.plats.length > 1) { st.level = 1; st.sub = 'family'; st.fam = f.name; st.pi = Math.max(0, f.plats.findIndex((p) => p.slug === st.plat?.slug)); } else { st.level = 0; st.sub = null; st.fam = null; st.row = 0; st.pi = Math.max(0, families().findIndex((x) => x.name === f?.name)); }
    }
    drawPlatforms();
  };

  // ── screen 2: the wheel ──
  const drawGames = async () => {
    useTheme(srcSlug()); st.screen = 'games'; $('#bs-crumb').textContent = st.src?.name || 'Games'; paintHints();
    if (st.dirty) { forget(); st.dirty = false; }
    $('#bs-main').innerHTML = '<div class="bs-empty">Loading…</div>';
    const tok = ++st.tok;
    try { st.games = await loadGames(st.src); } catch (err) { if (tok === st.tok) $('#bs-main').innerHTML = `<div class="bs-empty">${esc(err.message || 'Could not load the games')}</div>`; return; }
    if (tok !== st.tok || st.screen !== 'games') return;
    if (st.src.kind === 'steam') { st.pcAll = st.games; return drawPcGrid(); }
    if (!st.games.length) { $('#bs-main').innerHTML = '<div class="bs-empty">No games here yet.</div>'; return; }
    st.gi = Math.min(st.gi, st.games.length - 1);
    if (wii()) { st.els = new Map(); st.wiFocus = st.wiKeep ? 'plat' : null; st.wiKeep = false; $('#bs-main').innerHTML = wiShell(); placeWii(); if (st.slide) { $('.bs-wii')?.classList.add(st.slide > 0 ? 'slide-r' : 'slide-l'); st.slide = 0; } return; }
    if (xmb()) { st.els = new Map(); $('#bs-main').innerHTML = xmbShell(); placeXmb(); if (st.slide) { $('.bs-xm')?.classList.add(st.slide > 0 ? 'slide-r' : 'slide-l'); st.slide = 0; } return; }
    if (blades()) { $('#bs-main').innerHTML = bladesShell(); placeBlades(); if (st.slide) { $('.bs-bl-main')?.classList.add(st.slide > 0 ? 'slide-r' : 'slide-l'); st.slide = 0; } return; }
    st.az = new Map(); st.games.forEach((g, i) => { const l = letter(g); if (!st.az.has(l)) st.az.set(l, i); });   // the first game of each letter
    $('#bs-main').innerHTML = `<div class="bs-wheel" id="bs-wheel"></div><nav class="bs-az" id="bs-az" aria-label="Jump to letter">${AZ.map((l) => `<button type="button" tabindex="-1" data-l="${l}" class="${st.az.has(l) ? 'has' : ''}">${l}</button>`).join('')}</nav><div class="bs-pos" id="bs-pos"></div>`;
    st.els = new Map(); placeWheel();
  };
  // ── PC games: a grid of covers, with a tab for each source along the top ──
  const drawPcGrid = () => {
    useTheme(null); st.screen = 'pcgrid'; $('#bs-crumb').textContent = st.src.name; paintHints();
    const tabs = pcTabs(st.pcAll);
    if (!tabs.some((t) => t.id === st.pcTab)) st.pcTab = 'all';
    st.games = pcFilter(st.pcAll, st.pcTab);
    st.gi = Math.max(0, Math.min(st.games.length - 1, st.gi));
    $('#bs-main').className = 'bs-main';
    $('#bs-main').innerHTML = `<div class="bs-pcg"><div class="bs-pctabs"><i>LB</i>${tabs.map((t) => `<button type="button" tabindex="-1" class="bs-pctab${t.id === st.pcTab ? ' on' : ''}" data-tab="${t.id}">${t.name} <small>${t.n.toLocaleString()}</small></button>`).join('')}<i>RB</i></div>
      <div class="bs-pcscroll">${st.games.length ? `<div class="bs-pcgrid">${st.games.map((g, i) => `<button type="button" tabindex="-1" class="bs-pct" data-pc="${i}"><span class="bs-pcart"><span class="bs-pcname">${esc(g.title)}</span>${g.cover_url ? `<img loading="lazy" src="${esc(thumb(g.cover_url))}" data-fb="${esc(g.cover_fallback_url)}" alt="" draggable="false" />` : ''}<span class="bs-pcsrc s-${esc(g.source)}">${esc(g.source_name)}</span>${g.favorite ? '<span class="bs-pcfav" aria-label="Favourite">★</span>' : ''}</span><span class="bs-pctitle">${esc(g.title)}</span></button>`).join('')}</div>` : '<div class="bs-empty">No PC games are ready to play on this PC yet.</div>'}</div></div>`;
    root.querySelectorAll('.bs-pcart img').forEach((img) => img.addEventListener('error', () => { if (img.dataset.fb) { img.src = img.dataset.fb; img.dataset.fb = ''; } else img.remove(); }));
    paintPcSel();
  };
  const paintPcSel = () => {
    root.querySelectorAll('.bs-pct').forEach((t) => t.classList.toggle('on', Number(t.dataset.pc) === st.gi));
    root.querySelector('.bs-pct.on')?.scrollIntoView({ block: 'nearest' });
    const g = st.games[st.gi]; setBackdrop(g?.cover_url || null, '#1b6aa5');
  };
  const pcColumns = () => { const grid = root.querySelector('.bs-pcgrid'); return grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1; };
  const pcTab = (id) => { st.pcTab = id; st.gi = 0; drawPcGrid(); };
  const pcStepTab = (d) => { const tabs = pcTabs(st.pcAll), i = tabs.findIndex((t) => t.id === st.pcTab); pcTab(tabs[(i + d + tabs.length) % tabs.length].id); };

  const rowHtml = (g) => {
    const logo = wheelArt(g);
    return `<div class="bs-title">${g.favorite && st.src?.kind !== 'fav' ? '<span class="bs-favmark" aria-label="Favourite">★</span>' : ''}${esc(g.title)}${g.broken ? ' <em class="bs-flag">Issues</em>' : ''}</div><div class="bs-mid${logo ? ' has-logo' : ''}">${logo ? `<img class="bs-logo" src="${esc(logo)}" alt="" draggable="false" decoding="async" onerror="this.closest('.bs-mid').classList.remove('has-logo')" />` : ''}<div class="bs-cov${g.cover_url ? ' has-img' : ''}" style="--gc:${esc(HEX.test(g.platform_accent || '') ? g.platform_accent : '#5b6b88')}">${g.cover_url ? `<img src="${esc(g.cover_url)}" alt="" draggable="false" decoding="async" onerror="this.parentElement.classList.remove('has-img')" />` : ''}<span>${esc(g.title)}</span></div></div><div class="bs-year">${esc(st.src?.kind === 'platform' ? (g.release_year || '') : (g.platform_name || g.release_year || ''))}</div>`;
  };
  // ── the Blades layout (the Xbox 360 look): a list of games on the left, the highlighted game's picture and description on the right, a blade at each side ──
  const THEME_CONSOLES = { xbox360: new Set(['xbox', 'xbox360', 'xbla']), ps3: new Set(['ps1', 'ps2', 'ps3', 'psp']), wii: new Set(['gamecube', 'wii', 'wiiu']) };   // the consoles each look is for
  const useTheme = (slug) => {
    const looks = String(host.theme?.() || '').split(',');   // several looks can be on at once: each is used on its own consoles only
    root.classList.remove('bs-bl-on');
    for (const c of [...root.classList]) if (c.startsWith('bs-theme-')) root.classList.remove(c);
    const th = looks.find((t) => /^[a-z0-9]+$/.test(t) && THEME_CONSOLES[t]?.has(slug));
    if (th) root.classList.add('bs-theme-' + th);
  };
  const srcSlug = () => (st.src?.kind === 'platform' ? st.src.slug : null);
  const blades = () => root.classList.contains('bs-theme-xbox360');
  const logoImg = (p, cls) => (p?.logo_v ? `<img class="${cls}${plated(p)}" src="/api/platforms/${encodeURIComponent(p.slug)}/logo?v=${p.logo_v}" alt="${esc(p.name)}" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:this.alt}))" />` : '');
  // The blades are the Xbox platforms in order (Xbox, Xbox 360, Xbox Live Arcade, Xbox One, Series): the current one on the left, joined to the green, the ones before it beside it, the ones after it on the right.
  // Left and right on the controller (or the stick) change blade, as on the dashboard. A band with no platform is only decoration and has no words.
  const bladeModel = () => {
    const themeName = [...root.classList].map((c) => /^bs-theme-(.+)$/.exec(c)?.[1]).find(Boolean) || 'xbox360', sib = st.plats.filter((p) => THEME_CONSOLES[themeName]?.has(p.slug)).sort((a, b) => (a.generation || 99) - (b.generation || 99) || String(a.name).localeCompare(b.name));
    const i0 = sib.findIndex((p) => p.slug === st.src?.slug);
    const pad = (arr, n, front) => (front ? [...Array(Math.max(0, n - arr.length)).fill(null), ...arr] : [...arr, ...Array(Math.max(0, n - arr.length)).fill(null)]);
    if (i0 < 0) return { sib, i0, left: [null, null, { cur: true }], right: [null, null, null] };
    const prev = sib.slice(Math.max(0, i0 - 2), i0).map((p, k, a) => ({ p, i: i0 - a.length + k }));
    const next = sib.slice(i0 + 1, i0 + 4).map((p, k) => ({ p, i: i0 + 1 + k }));
    return { sib, i0, left: [...pad(prev, 2, true), { cur: true, p: sib[i0], i: i0 }], right: pad(next, 3, false) };   // left: outermost first; right: nearest the middle first
  };
  const switchBlade = (to) => { const m = bladeModel(), t = m.sib[to]; if (!t) { sfx('end'); const el = $('.bs-bl-main, .bs-xm, .bs-wii'); if (el) { const c = to > m.i0 ? 'nudge-r' : 'nudge-l'; el.classList.remove('nudge-r', 'nudge-l'); void el.offsetWidth; el.classList.add(c); setTimeout(() => el.classList.remove(c), 260); } return; } st.slide = to > m.i0 ? 1 : -1; sfx(st.slide > 0 ? 'pageright' : 'pageleft'); enterSource({ kind: 'platform', slug: t.slug, name: t.name, plat: t }); };
  // The blades run the whole height of the screen and off both edges, with no end to see. Each is a sheet from the edge of the previous one to its own inner edge, which is one gentle curve
  // (a quadratic) bulging toward the middle of the screen. The outermost sheet is the widest and they get narrower toward the middle; the current blade (left, innermost) is the slimmest, in green.
  // The right blade is the left one mirrored in CSS.
  const EDGE_TOP = [46, 74, 98];   // where each sheet's inner edge meets the top and bottom of the screen (of 120 units)
  const BULGE = 20;                // how far it swings toward the middle halfway down (about 27 px at 720p)
  const SHEET = [['#6d746c', '#a9afa6', '#e3e6e0', '#f6f7f4'], ['#868d84', '#bcc1b9', '#eceee9', '#fafbf9'], ['#9aa197', '#c9cdc6', '#f1f3ee', '#ffffff']];
  const bladeSvg = (left, bands) => {
    const id = left ? 'L' : 'R', draw = left ? bands : [...bands].reverse();   // draw[d]: d = 0 the outermost sheet
    let svg = `<svg class="bl-svg" viewBox="0 0 120 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false"><defs>
      <linearGradient id="bv${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".3"/><stop offset=".22" stop-color="#000" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".14"/><stop offset=".78" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".32"/></linearGradient>
      <filter id="bf${id}" x="-40%" y="-5%" width="180%" height="110%"><feGaussianBlur stdDeviation="3.5"/></filter>
      <linearGradient id="bg${id}" x1="0" x2="1"><stop offset="0" stop-color="#cdf784"/><stop offset=".2" stop-color="#7ccb36"/><stop offset=".6" stop-color="#62b523"/><stop offset="1" stop-color="#5db023"/></linearGradient>
      ${SHEET.map((c, d) => `<linearGradient id="bs${id}${d}" x1="0" x2="1">${[0, .55, .92, 1].map((o, k) => `<stop offset="${o}" stop-color="${c[k]}"/>`).join('')}</linearGradient>`).join('')}</defs>`;
    const curve = (x, down) => (down ? `Q${x + 2 * BULGE},500 ${x},1030` : `Q${x + 2 * BULGE},500 ${x},-30`);   // one quadratic between a little above and a little below the screen
    draw.forEach((b, d) => {
      const cur = Boolean(b?.cur), xt = EDGE_TOP[d], xp = d ? EDGE_TOP[d - 1] - 7 : -12;   // each sheet slightly overlaps the one outside it
      const path = `M${xp},-30 H${xt} ${curve(xt, true)} H${xp} ${d ? curve(xp, false) : `V-30`} Z`;
      const edge = `M${xt},-30 ${curve(xt, true)}`;
      if (cur) svg += `<path d="${path}" fill="#0b2a05" opacity=".38" filter="url(#bf${id})" transform="translate(-5 0)"/>`;   // the active blade casts a soft shadow onto the ones outside it
      svg += `<path d="${path}" fill="${cur ? `url(#bg${id})` : `url(#bs${id}${d})`}"/>${cur ? '' : `<path d="${path}" fill="url(#bv${id})"/>`}`
        + `<path d="${edge}" fill="none" stroke="#fff" stroke-opacity="${cur ? '.7' : '.9'}" stroke-width="2.6"/>`
        + `<path d="${edge}" fill="none" stroke="#2a3a28" stroke-opacity=".22" stroke-width="1" transform="translate(2.2 0)"/>`;
    });
    return svg + '</svg>';
  };
  // The words on the blades. Each is centred on its own strip (found from the curve at the height it stands at), and the names are shortened so they fit.
  const bladeName = (p) => String(p.name).replace(/^microsoft\s+/i, '').replace(/series x\|s/i, 'series').toLowerCase();
  const stripCentre = (d, y) => {   // the middle of sheet d at height y (of 1000), in percent of the blade's width
    const f = 1 - ((y - 500) / 500) ** 2, xl = d ? EDGE_TOP[d - 1] - 7 + BULGE * f : 0, xr = EDGE_TOP[d] + BULGE * f;
    return ((xl + xr) / 2 / 120 * 100).toFixed(1);
  };
  const BLADE_MARKS = {
    xbox: '<text x="65" y="31" text-anchor="middle">xbox</text>',
    xbox360: '<text x="19" y="31">xbox</text><circle cx="101" cy="22" r="13" fill="none" stroke="currentColor" stroke-width="2.5"/><text x="101" y="26.5" text-anchor="middle" class="mk-n">360</text>',
    xbla: '<text x="65" y="31" text-anchor="middle">xbla</text>',
  };
  const bladeLabels = (left, bands) => (left ? bands : [...bands].reverse()).map((b, d) => {
    if (!b?.p) return '';
    const name = esc(bladeName(b.p));
    // A platform that has a logo shows it, turned to read down the band and printed into the metal; one without shows its name
    const text = b.cur ? `<span class="bs-bl-lab cur" style="left:${stripCentre(d, 500)}%">${name}</span>`   // where you are: no tab, nothing to press
      : `<span class="bs-bl-lab d${d}" role="button" data-bi="${b.i}" style="${left ? 'left' : 'right'}:${stripCentre(d, 260)}%">${name}</span>`;
    // The three Xbox blades carry our own drawn marks, not a downloaded logo (those come in every shape and colour): "xbox", "xbox" with a 360 ring, and "xbla"
    const drawn = BLADE_MARKS[b.p.slug];
    if (drawn) return `<svg class="bs-bl-lab bs-bl-mark${b.cur ? ' cur' : ` d${d}`}" viewBox="0 0 130 44" role="${b.cur ? 'img' : 'button'}" aria-label="${name}" ${b.cur ? '' : `data-bi="${b.i}" `}style="left:${left ? '' : 'calc(100% - '}${stripCentre(d, 500)}%${left ? '' : ')'}">${drawn}</svg>`;
    if (!b.p.logo_v || b.p.logo_text) return text;
    // a logo that is nearly square would not fit a slim band when turned, so it gives way to the name (the name waits beside it, hidden)
    const logo = `<img class="bs-bl-lab logo${b.cur ? ' cur' : ` d${d}`}" ${b.cur ? '' : `role="button" data-bi="${b.i}" `}src="/api/platforms/${encodeURIComponent(b.p.slug)}/logo?v=${b.p.logo_v}&trim=1" alt="${name}" draggable="false" onload="var r = this.naturalWidth / this.naturalHeight; if (r < 1.6) this.classList.add('sq'); else if (r < 2.6) this.classList.add('stk')" style="left:${left ? '' : 'calc(100% - '}${stripCentre(d, b.cur ? 500 : 260)}%${left ? '' : ')'}" />`;
    return logo + text.replace('class="bs-bl-lab', 'class="bs-bl-lab alt');
  }).join('');
  const bladesShell = () => {
    const src = st.src || {}, m = bladeModel();
    const btn = (k, label, right) => `<span class="bs-xb${right ? ' r' : ''}">${right ? `${label}<i data-k="${k}">${k}</i>` : `<i data-k="${k}">${k}</i>${label}`}</span>`;
    return `<div class="bs-bl" id="bs-bl">
    <aside class="bs-blade bs-bl-l">${bladeSvg(true, m.left)}${bladeLabels(true, m.left)}</aside>
    <section class="bs-bl-main"><header class="bs-bl-head"><b>Select a Game</b><span class="bs-bl-hr"><span class="bs-pos" id="bs-pos"></span>${(src.kind === 'platform' && logoImg(src.plat, 'bs-bl-hlogo')) || esc(src.name || '')}</span></header>
      <div class="bs-bl-cols"><div class="bs-bl-list" id="bs-bl-list" role="listbox" aria-label="Games"></div><div class="bs-bl-prev" id="bs-bl-prev"></div></div>
      <footer class="bs-bl-btns"><span class="bs-xbl">${btn('Y', 'Play on this PC')}${btn('X', 'Play in browser')}</span><span class="bs-xbm">${m.sib.length > 1 ? '<span><u>◀ ▶</u> Change blade</span>' : ''}</span><span class="bs-xbr">${btn('B', 'Back', true)}${btn('A', 'Open', true)}</span></footer></section>
    <aside class="bs-blade bs-bl-r">${bladeSvg(false, m.right)}${bladeLabels(false, m.right)}</aside></div>`;
  };
  const BL_ROWS = 6;
  const placeBlades = () => {
    const list = $('#bs-bl-list'); if (!list) return;
    root.classList.add('bs-bl-on');
    const n = st.games.length, start = Math.max(0, Math.min(n - BL_ROWS, st.gi - 2));
    let rows = '';
    for (let i = start; i < Math.min(n, start + BL_ROWS); i++) {
      const g = st.games[i], sub = g.publisher || g.developer || (g.release_year ? String(g.release_year) : '');
      rows += `<div class="bs-bl-row${i === st.gi ? ' on' : ''}${g.broken ? ' is-broken' : ''}" role="option" aria-selected="${i === st.gi}" data-i="${i}"><span class="bs-bl-thumb"><em>${esc(String(g.title || '?').slice(0, 1).toUpperCase())}</em>${g.cover_url ? `<img src="${esc(g.cover_url)}" alt="" onerror="this.remove()" />` : ''}</span><span class="bs-bl-text"><b>${g.favorite && st.src?.kind !== 'fav' ? '<span class="bs-favmark">★</span>' : ''}${esc(g.title)}${g.broken ? ' <em class="bs-flag">Issues</em>' : ''}</b><small>${esc(sub)}</small></span><span class="bs-bl-badge${logoImg(st.plats.find((p) => p.slug === g.platform), 'x') ? ' logo' : ''}">${logoImg(st.plats.find((p) => p.slug === g.platform), 'bs-bl-plogo') || esc(g.platform_short || g.platform_name || '')}</span></div>`;
    }
    list.innerHTML = rows; list.classList.toggle('more', start + BL_ROWS < n);
    const g = game(), pic = g.media?.screenshot ? `/api/roms/${g.id}/media/screenshot` : (gameBackdrop(g) || '');
    const chips = [g.genre, g.release_year && String(g.release_year), g.players && `${g.players} player${String(g.players) === '1' ? '' : 's'}`, g.rating && `Rated ${g.rating}`].filter(Boolean);
    const extras = [g.has_video && 'Video', g.manual_url && 'Manual'].filter(Boolean);
    $('#bs-bl-prev').innerHTML = `<div class="bs-bl-shot${pic ? '' : ' cover'}">${pic || g.cover_url ? `<img src="${esc(pic || g.cover_url)}" alt="" onerror="this.remove()" />` : ''}</div>
      <div class="bs-bl-desc" id="bs-bl-scroll"><p id="bs-bl-scrollin">${esc(g.description || 'No description yet.')}</p></div>
      <div class="bs-bl-foot"><span class="bs-bl-chips">${[...chips, ...extras].map((c) => `<i>${esc(c)}</i>`).join('')}</span></div>`;
    autoScroll('#bs-bl-scroll', '#bs-bl-scrollin');
    $('#bs-pos').textContent = `${(st.gi + 1).toLocaleString()} of ${n.toLocaleString()}`;
    root.style.setProperty('--ac', gameAccent(g));
    clearTimeout(st.bgT); st.bgT = setTimeout(() => { const art = gameBackdrop(g); if (root && st.screen === 'games' && game() === g) setBackdrop(art || g.cover_url, gameAccent(g), Boolean(art)); }, 140);
    // a game with a video plays it in the picture's place once the highlight has rested a moment (without sound: the list is for browsing); it fades in over the screenshot
    clearTimeout(st.vidT); musicRest(g);   // the game the highlight rests on may have music (every look says so)
    if (g.has_video || g.has_theme) st.vidT = setTimeout(() => {
      const box = $('#bs-bl-prev .bs-bl-shot'); if (!box || !root || st.screen !== 'games' || game() !== g) return;
      const v = document.createElement('video'); v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto'; v.src = `/api/videos/file?kind=rom&id=${encodeURIComponent(g.id)}${g.has_theme ? '&variant=theme' : ''}`;
      v.addEventListener('playing', () => box.classList.add('video')); v.addEventListener('error', () => v.remove());
      box.appendChild(v); v.play?.().catch(() => v.remove());
    }, 700);
  };
  // ── the cross bar (the PlayStation 3 look): the platforms are a row of icons across the screen and the games are a column under the current one ──
  const xmb = () => root.classList.contains('bs-theme-ps3');
  const XM_COLOURS = { blue: [215, 72, 34], brown: [18, 42, 28], green: [145, 52, 26], violet: [268, 50, 31], red: [352, 58, 30], teal: [185, 62, 27], gold: [38, 62, 29] };
  const XM_MONTH = ['violet', 'red', 'gold', 'green', 'teal', 'blue', 'blue', 'teal', 'green', 'brown', 'brown', 'violet'];   // January to December
  const xmColour = () => { const k = String(host.xmbColour?.() || 'month'); return XM_COLOURS[k] || XM_COLOURS[XM_MONTH[new Date().getMonth()]]; };
  // The backdrop: a few translucent ribbons of light that drift slowly, and tiny specks. Drawn on a canvas that stays while the look is on.
  const xmWaves = () => {
    let cv = root.querySelector('.xm-waves');
    if (!cv) { cv = document.createElement('canvas'); cv.className = 'xm-waves'; cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:0;display:none'; cv.setAttribute('aria-hidden', 'true'); $('.bs-bg').after(cv); }
    if (cv.dataset.on) return;
    cv.dataset.on = '1';
    const x = cv.getContext('2d'), calm = matchMedia('(prefers-reduced-motion: reduce)').matches, lite = root.classList.contains('bs-lite');
    let W = 0, H = 0;
    const fit = () => { const r = cv.getBoundingClientRect(), d = Math.min(window.devicePixelRatio || 1, 1.5); W = r.width; H = r.height; cv.width = W * d; cv.height = H * d; x.setTransform(d, 0, 0, d, 0, 0); };
    fit(); const ro = new ResizeObserver(fit); ro.observe(cv);
    const rib = Array.from({ length: lite ? 3 : 5 }, (_, i) => ({ a: 22 + Math.random() * 30, f: 0.55 + Math.random() * 0.7, s: 0.07 + Math.random() * 0.1, p: Math.random() * 6.28, y: 0.5 + i * 0.045 + Math.random() * 0.05, t: 14 + Math.random() * 26, o: 0.05 + Math.random() * 0.05 }));
    const dust = Array.from({ length: lite ? 40 : 120 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.2, s: 0.004 + Math.random() * 0.012, p: Math.random() * 6.28 }));
    const frame = (ms) => {
      if (!root.isConnected || !xmb()) { delete cv.dataset.on; ro.disconnect(); return; }
      const t = calm ? 0 : ms / 1000, [h, s, l] = xmColour();
      const g = x.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, `hsl(${h}, ${s}%, ${l * 0.8}%)`); g.addColorStop(0.55, `hsl(${h}, ${s}%, ${l * 0.55}%)`); g.addColorStop(1, `hsl(${h}, ${s * 0.9}%, ${l * 0.3}%)`);
      x.globalCompositeOperation = 'source-over'; x.fillStyle = g; x.fillRect(0, 0, W, H);
      x.globalCompositeOperation = 'lighter';
      for (const r of rib) {
        const top = [], bot = [];
        for (let px = 0; px <= W + 8; px += 8) {
          const u = px / W, env = Math.sin(Math.PI * Math.min(1, Math.max(0, u)));
          const y = H * r.y + Math.sin(u * Math.PI * 2 * r.f + t * r.s * 2 + r.p) * r.a * env + Math.sin(u * Math.PI * 5 * r.f - t * r.s * 3 + r.p * 2) * r.a * 0.25 * env;
          const w = (Math.sin(u * Math.PI * 3 + t * r.s + r.p) * 0.5 + 0.5) * r.t * env + 1;
          top.push([px, y - w]); bot.push([px, y + w]);
        }
        const path = () => { x.beginPath(); top.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); for (let i = bot.length - 1; i >= 0; i--) x.lineTo(bot[i][0], bot[i][1]); x.closePath(); };
        path(); x.fillStyle = `hsla(${h + 10}, 70%, 78%, ${r.o})`; x.fill();
        x.save(); x.translate(0, -r.t * 0.25); path(); x.fillStyle = `hsla(${h + 14}, 75%, 86%, ${r.o * 0.8})`; x.fill(); x.restore();
        x.beginPath(); top.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.strokeStyle = `hsla(${h + 20}, 80%, 92%, ${r.o * 2.6})`; x.lineWidth = 1.2; x.stroke();
      }
      for (const d of dust) { const px = ((d.x + t * d.s) % 1) * W, py = (d.y + Math.sin(t * 0.2 + d.p) * 0.01) * H; x.fillStyle = `rgba(255, 255, 255, ${0.25 + 0.35 * Math.sin(t * 0.7 + d.p) ** 2})`; x.beginPath(); x.arc(px, py, d.r, 0, 6.283); x.fill(); }
      if (!calm) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  const XM_NUM = (n) => `<circle cx="24" cy="24" r="19" fill="none" stroke="currentColor" stroke-width="3.5"/><text x="24" y="31" text-anchor="middle" font-size="19" font-weight="700" fill="currentColor" font-family="sans-serif">${n}</text>`;
  const XM_GLYPH = {
    ps1: XM_NUM(1), ps2: XM_NUM(2), ps3: XM_NUM(3),
    psp: '<rect x="3" y="12" width="42" height="24" rx="7" fill="none" stroke="currentColor" stroke-width="3.5"/><rect x="14" y="16" width="20" height="16" rx="2" fill="currentColor" opacity=".55"/><circle cx="8.5" cy="24" r="2.2" fill="currentColor"/><circle cx="39.5" cy="24" r="2.2" fill="currentColor"/>'
  };
  const xmIcon = (p) => (p.logo_v && !p.logo_text
    ? `<img class="xm-logo" src="/api/platforms/${encodeURIComponent(p.slug)}/logo?v=${p.logo_v}" alt="${esc(p.name)}" draggable="false" />`
    : `<svg viewBox="0 0 48 48" aria-hidden="true">${XM_GLYPH[p.slug] || XM_GLYPH.ps3}</svg>`);
  const xmbShell = () => `<div class="bs-xm" id="bs-xm"><div class="xm-clock" id="xm-clock"></div><nav class="xm-cats" id="xm-cats" aria-label="Platforms"></nav><div class="xm-col" id="xm-col" role="listbox" aria-label="Games"></div><div class="xm-info" id="xm-info"></div><div class="xm-vid" id="xm-vid" aria-hidden="true"></div></div>`;
  const XM_STEP = 8.4;   // em between the icons of the row
  const xmY = (d) => (d === 0 ? 0 : d < 0 ? -16 + (d + 1) * 3.5 : 7.6 + (d - 1) * 3.5);   // em from the middle: the ones above sit over the icon row
  const xmArt = (g, on) => {
    const a = xmbArt(g, host.xmbArt?.() || 'auto');
    if (!a) return `<span>${esc(g.title)}</span>`;   // no picture of the chosen kind: the name stands in for it
    return `<img class="k-${a.kind}" src="${esc(a.src)}" alt="" draggable="false" onerror="this.remove()" />`;
  };
  const placeXmb = () => {
    if (!$('#bs-xm')) return;
    xmWaves(); tick();
    const m = bladeModel(), cats = $('#xm-cats');
    if (cats.dataset.at !== String(m.i0)) {
      cats.dataset.at = String(m.i0);
      cats.innerHTML = m.sib.map((p, j) => { const d = j - m.i0, tag = d ? 'button type="button"' : 'div'; return `<${tag} class="xm-cat${d ? ' bs-bl-lab' : ' on'}" ${d ? `data-bi="${j}" ` : ''}style="left: calc(29% + ${d * XM_STEP}em)">${xmIcon(p)}${d || (p.logo_v && !p.logo_text) ? '' : `<span>${esc(String(p.name).replace(/^sony\s+/i, ''))}</span>`}</${d ? 'button' : 'div'}>`; }).join('');
    }
    const col = $('#xm-col'), n = st.games.length, lo = Math.max(0, st.gi - 2), hi = Math.min(n - 1, st.gi + 5);
    for (const [i, el] of st.els) if (i < lo || i > hi) { el.remove(); st.els.delete(i); }
    for (let i = lo; i <= hi; i++) {
      const g = st.games[i], d = i - st.gi, on = d === 0;
      let el = st.els.get(i);
      if (!el) { el = document.createElement('div'); el.className = 'xm-item bs-bl-row'; el.dataset.i = i; el.setAttribute('role', 'option'); col.appendChild(el); st.els.set(i, el); }
      if (el.dataset.on !== String(on)) { el.dataset.on = String(on); el.innerHTML = xmArt(g, on); el.dataset.k = el.querySelector('img')?.className.slice(2) || 'none'; }
      el.classList.toggle('on', on); el.setAttribute('aria-selected', String(on));
      el.style.transform = `translate(-50%, calc(-50% + ${xmY(d)}em))`; el.style.opacity = on ? 1 : String(Math.max(0.3, d < 0 ? 0.85 : 0.9 - (d - 1) * 0.13));
    }
    const g = game(), plat = st.plats.find((p) => p.slug === g.platform), sub = [g.release_year, g.publisher || g.developer].filter(Boolean).join('  ·  ');
    $('#xm-info').innerHTML = `<b>${esc(g.title)}${g.broken ? ' <em class="xm-flag">Issues</em>' : ''}</b><small>${esc(sub)}</small><small>${(st.gi + 1).toLocaleString()} of ${n.toLocaleString()}</small><i class="xm-badge">${esc(plat?.short_name || g.platform_name || '')}</i>`;
    root.style.setProperty('--ac', gameAccent(g));
    // a game with a video plays it beside the picture once the highlight has rested a moment (without sound: the list is for browsing)
    const box = $('#xm-vid'); clearTimeout(st.vidT); musicRest(g); box.classList.remove('on'); box.textContent = '';
    if (g.has_video || g.has_theme) st.vidT = setTimeout(() => {
      if (!root || !xmb() || st.screen !== 'games' || game() !== g) return;
      const v = document.createElement('video'); v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto'; v.src = `/api/videos/file?kind=rom&id=${encodeURIComponent(g.id)}${g.has_theme ? '&variant=theme' : ''}`;
      v.addEventListener('playing', () => box.classList.add('on')); v.addEventListener('error', () => v.remove());
      box.appendChild(v); v.play?.().catch(() => v.remove());
    }, 700);
  };
  // ── the channel grid (the Wii look): landscape tiles, twelve to a page, with the page count and the clock in a curved bar along the bottom ──
  const wii = () => root.classList.contains('bs-theme-wii');
  const WI_COLS = 4, WI_PER = 12;
  const WI_PX = 16.8, WI_PY = 9.5, WI_X0 = 5.6, WI_Y0 = 3.7;   // em: the distance from one tile to the next, and where the first one sits
  const wiPages = () => Math.max(1, Math.ceil(st.games.length / WI_PER));
  const wiArt = (g) => {
    const a = xmbArt(g, host.xmbArt?.() || 'auto');
    if (!a) return `<span class="wi-name">${esc(g.title)}</span>`;
    return `<img class="k-${a.kind}" src="${esc(a.src)}" alt="" draggable="false" decoding="async" onerror="this.remove()" />`;
  };
  const wiShell = () => {
    const m = bladeModel(), p = m.sib[m.i0] || st.src?.plat || {};
    const u = host.user?.() || {}, who = u.display_name || u.username || '';   // the round button at the right is the person: their picture, or their initial
    const face = u.avatar_v ? `<img src="/api/auth/avatar/${u.id}?v=${u.avatar_v}" alt="" draggable="false" />` : `<span>${esc(String(who).slice(0, 1).toUpperCase() || '?')}</span>`;
    return `<div class="bs-wii" id="bs-wii"><div class="wi-grid" id="wi-grid" role="listbox" aria-label="Games"></div>
      <button type="button" class="wi-arrow l" id="wi-al" data-d="-1" aria-label="Previous page"><svg viewBox="0 0 60 90" aria-hidden="true"><path d="M52 6 8 45l44 39z" /></svg><i><b>+</b></i></button>
      <button type="button" class="wi-arrow r" id="wi-ar" data-d="1" aria-label="Next page"><svg viewBox="0 0 60 90" aria-hidden="true"><path d="M8 6l44 39L8 84z" /></svg><i><b>+</b></i></button>
      <div class="wi-bar" id="wi-bar"><svg viewBox="0 0 2000 310" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="wig" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbfcfd"/><stop offset="1" stop-color="#dde2e8"/></linearGradient></defs><path d="M0 8H430C560 8 560 125 700 125H1300C1440 125 1440 8 1570 8H2000V310H0Z" fill="url(#wig)"/><path d="M0 8H430C560 8 560 125 700 125H1300C1440 125 1440 8 1570 8H2000" fill="none" stroke="#49b9e8" stroke-width="5"/></svg>
        <button type="button" class="wi-round l" id="wi-plat" aria-label="Platform"><span style="font-size: ${Math.min(1.8, 8.6 / Math.max(5, String(p.short_name || p.name || 'Wii').length))}em">${esc(p.short_name || p.name || 'Wii')}</span></button>
        <div class="wi-count" id="wi-count"></div><div class="wi-clock" id="wi-clock"></div><div class="wi-keys" id="wi-keys"></div>
        <button type="button" class="wi-round r" id="wi-help" aria-label="${esc(who)} (show the controls)" title="${esc(who)}">${face}</button></div></div>`;
  };
  const placeWii = () => {
    if (!$('#bs-wii')) return;
    tick();
    const grid = $('#wi-grid'), n = st.games.length, pages = wiPages(), page = Math.floor(st.gi / WI_PER);
    const lo = Math.max(0, (page - 2) * WI_PER), hi = Math.min(pages * WI_PER - 1, (page + 3) * WI_PER - 1);   // two pages ready on each side: the next one slides in from off the screen with the rest
    for (const [i, el] of st.els) if (i < lo || i > hi) { el.remove(); st.els.delete(i); }
    for (let i = lo; i <= hi; i++) {
      const g = st.games[i], on = i === st.gi;
      let el = st.els.get(i);
      if (!el) {
        el = document.createElement('div'); el.className = 'wi-tile bs-bl-row' + (g ? '' : ' empty'); el.dataset.i = i; el.setAttribute('role', 'option');
        if (g) { el.innerHTML = `<div class="wi-art">${wiArt(g)}</div>`; el.dataset.k = el.querySelector('img')?.className.slice(2) || 'none'; } else el.innerHTML = '<div class="wi-art"></div>';
        grid.appendChild(el); st.els.set(i, el);
      }
      const col = i % WI_COLS, row = Math.floor((i % WI_PER) / WI_COLS), po = Math.floor(i / WI_PER) - page;
      el.style.transform = `translate(${WI_X0 + (po * WI_COLS + col) * WI_PX}em, ${WI_Y0 + row * WI_PY}em)`;
      el.classList.toggle('on', on && !!g); el.setAttribute('aria-selected', String(on));
      el.querySelector('.wi-bubble')?.remove();
      if (on && g) el.insertAdjacentHTML('beforeend', `<span class="wi-bubble">${esc(g.title)}</span>`);
    }
    $('#wi-count').innerHTML = `<b>${page + 1}</b>/${pages}`;
    $('#wi-al').classList.toggle('off', page <= 0); $('#wi-ar').classList.toggle('off', page >= pages - 1);
    $('#bs-wii').classList.toggle('plat', st.wiFocus === 'plat');
    const m = bladeModel(); $('#wi-keys').textContent = st.wiFocus === 'plat' ? (m.sib.length > 1 ? '◀ ▶  Change platform     ▲ ▼  Back to the games' : '▲ ▼  Back to the games') : '';
    root.style.setProperty('--ac', gameAccent(game()));
    // a game with a video plays it in its tile once the highlight has rested a moment (without sound)
    clearTimeout(st.vidT); $('.wi-tile .wi-vid')?.remove();
    const g = game(); musicRest(g);
    if (g?.has_video || g?.has_theme) st.vidT = setTimeout(() => {
      const t = st.els.get(st.gi); if (!t || !root || !wii() || st.screen !== 'games' || game() !== g) return;
      const v = document.createElement('video'); v.className = 'wi-vid'; v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto'; v.src = `/api/videos/file?kind=rom&id=${encodeURIComponent(g.id)}${g.has_theme ? '&variant=theme' : ''}`;
      v.addEventListener('playing', () => v.classList.add('on')); v.addEventListener('error', () => v.remove());
      t.querySelector('.wi-art').appendChild(v); v.play?.().catch(() => v.remove());
    }, 700);
  };
  // The pad: left and right move along a row and over to the next page, up and down along a column; LB and RB turn the page. Up from the top row reaches the platform button, where left and right change platform.
  const wiGo = (i, sound) => { const n = st.games.length, to = Math.max(0, Math.min(n - 1, i)); if (to === st.gi) return; const turned = Math.floor(to / WI_PER) !== Math.floor(st.gi / WI_PER); if (turned && sound) sfx(to > st.gi ? 'select' : 'back'); st.gi = to; placeGames(); };
  const wiPage = (d) => { const page = Math.floor(st.gi / WI_PER), to = Math.max(0, Math.min(wiPages() - 1, page + d)); if (to === page) { sfx('end'); return; } wiGo(to * WI_PER + (st.gi % WI_PER), true); };
  const wiNav = (a) => {
    const i = st.gi, col = i % WI_COLS, row = Math.floor((i % WI_PER) / WI_COLS), page = Math.floor(i / WI_PER);
    if (st.wiFocus === 'plat') {
      if (a === 'left' || a === 'right') { const m = bladeModel(); if (m.i0 >= 0) { st.wiKeep = true; switchBlade(m.i0 + (a === 'left' ? -1 : 1)); } return true; }
      if (a === 'up' || a === 'down' || a === 'select' || a === 'back') { st.wiFocus = null; placeWii(); return true; }   // back to the games, from whichever side it was reached
      return true;
    }
    if (a === 'left') { if (col > 0) wiGo(i - 1); else if (page > 0) wiGo((page - 1) * WI_PER + row * WI_COLS + WI_COLS - 1, true); else sfx('end'); return true; }
    if (a === 'right') { if (col < WI_COLS - 1 && i + 1 < st.games.length) wiGo(i + 1); else if (page < wiPages() - 1) wiGo((page + 1) * WI_PER + row * WI_COLS, true); else sfx('end'); return true; }
    if (a === 'up') { if (row > 0) wiGo(i - WI_COLS); else { st.wiFocus = 'plat'; placeWii(); } return true; }
    if (a === 'down') {   // a tile below, else the last tile if it sits lower on this page, else the platform button (from the bottom row too)
      const last = st.games.length - 1, lastLower = Math.floor(last / WI_PER) === page && Math.floor((last % WI_PER) / WI_COLS) > row;
      if (row < 2 && i + WI_COLS <= last) wiGo(i + WI_COLS); else if (row < 2 && lastLower) wiGo(last); else { st.wiFocus = 'plat'; placeWii(); }
      return true;
    }
    if (a === 'prev-family') { wiPage(-1); return true; }
    if (a === 'next-family') { wiPage(1); return true; }
    return false;
  };
  const placeGames = () => (blades() ? placeBlades() : xmb() ? placeXmb() : wii() ? placeWii() : placeWheel());
  const placeWheel = () => {
    const wheel = $('#bs-wheel'); if (!wheel) return;
    const n = st.games.length, reach = root.classList.contains('bs-lite') ? 3 : 4;
    const lo = Math.max(0, st.gi - reach), hi = Math.min(n - 1, st.gi + reach);
    for (const [i, el] of st.els) if (i < lo || i > hi) { el.remove(); st.els.delete(i); }
    for (let i = lo; i <= hi; i++) {
      let el = st.els.get(i);
      if (!el) { el = document.createElement('div'); el.className = 'bs-row' + (st.games[i].broken ? ' is-broken' : ''); el.dataset.i = i; el.innerHTML = rowHtml(st.games[i]); st.els.set(i, el); wheel.appendChild(el); }
      const s = wheelStyle(i - st.gi);
      el.style.transform = `translateY(calc(-50% + ${s.y}em)) scale(${s.scale})`; el.style.opacity = s.opacity; el.style.zIndex = 10 - Math.abs(i - st.gi); el.classList.toggle('on', i === st.gi);
    }
    const here = letter(st.games[st.gi]); for (const b of $('#bs-az')?.children || []) b.classList.toggle('on', b.dataset.l === here);
    const g = game(); $('#bs-pos').textContent = `${(st.gi + 1).toLocaleString()} of ${n.toLocaleString()}`; musicRest(g);
    root.style.setProperty('--ac', gameAccent(g));
    clearTimeout(st.bgT); st.bgT = setTimeout(() => { const art = gameBackdrop(g); if (root && st.screen === 'games' && game() === g) setBackdrop(art || g.cover_url, gameAccent(g), Boolean(art)); }, 140);   // the picture follows when the wheel settles
  };
  const goGame = (i) => { if (!st.games.length) return; st.gi = Math.max(0, Math.min(st.games.length - 1, i)); placeGames(); };
  const AZ = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const letter = (g) => (String(g.sort_title || g.title).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^[^\p{L}\p{N}#]+/u, '')[0] || '#').toUpperCase().replace(/[^A-Z]/, '#');
  const jumpLetter = (d) => {
    const here = letter(game()); let i = st.gi;
    while (i + d >= 0 && i + d < st.games.length) { i += d; if (letter(st.games[i]) !== here) break; }
    if (d < 0) { const l = letter(st.games[i]); while (i > 0 && letter(st.games[i - 1]) === l) i--; }   // going back lands on the first game of that letter
    goGame(i);
  };

  // ── screen 3: one game ──
  const drawGame = () => {
    const g = game(); if (!g) return;
    useTheme(g.platform); st.screen = 'game'; st.mi = 0; st.vPaused = false; $('#bs-crumb').textContent = st.src?.kind === 'platform' ? (st.src.name || '') : `${st.src?.name || ''} · ${g.platform_name || ''}`; paintHints();
    const art = gameBackdrop(g); setBackdrop(art || null, gameAccent(g), Boolean(art));
    const shot = g.media?.screenshot ? `/api/roms/${g.id}/media/screenshot` : '';
    const facts = [g.release_year && String(g.release_year), g.players && `${g.players} player${String(g.players) === '1' ? '' : 's'}`, g.rating && `Rated ${g.rating}`, g.developer, g.publisher && g.publisher !== g.developer ? g.publisher : '', g.region].filter(Boolean);
    $('#bs-main').innerHTML = `<div class="bs-game${g.broken ? ' is-broken' : ''}">
      <div class="bs-leftbg" aria-hidden="true">${g.cover_url ? `<i style="background-image:url('${esc(g.cover_url)}')"></i>` : ''}</div>
      <nav class="bs-menu" id="bs-menu" aria-label="${esc(g.title)}"></nav>
      <div class="bs-box"><div class="bs-badges" aria-hidden="true"><span class="bs-favstar${g.favorite ? ' on' : ''}">★</span><span class="bs-brokenicon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h10a4.5 4.5 0 0 1 4.4 5.4l-.8 4a2.6 2.6 0 0 1-4.4 1.2L14 15.5h-4l-2.2 2.1a2.6 2.6 0 0 1-4.4-1.2l-.8-4A4.5 4.5 0 0 1 7 7z"/><path d="M8 10v3M6.5 11.5h3"/><path d="M3.5 3.5l17 17" stroke-width="2.6"/></svg></span></div><div class="bs-boxcover${g.cover_url ? ' has-img' : ''}" style="--gc:${esc(HEX.test(g.platform_accent || '') ? g.platform_accent : '#5b6b88')}">${g.cover_url ? `<img src="${esc(g.cover_url)}" alt="" draggable="false" onerror="this.parentElement.classList.remove('has-img')" />` : ''}<span>${esc(g.title)}</span></div></div>
      <section class="bs-info">
        ${gameMarquee(g) ? `<div class="bs-marquee"><img src="${esc(gameMarquee(g))}" alt="" onerror="this.parentElement.remove()" /></div>` : ''}
        <div class="bs-genre">${esc(g.genre || g.platform_name || '')}${g.broken ? ' <em class="bs-flag">Emulation has issues</em>' : ''}</div>
        <h1 class="bs-name${gameLogo(g) ? ' has-logo' : ''}">${gameLogo(g) ? `<img class="bs-glogo" src="${esc(gameLogo(g))}" alt="" onerror="this.closest('h1').classList.remove('has-logo')" />` : ''}<span>${esc(g.title)}</span></h1>
        <div class="bs-factline">${facts.map((f) => `<span>${esc(f)}</span>`).join('')}</div>
        <div class="bs-scroll" id="bs-scroll"><div class="bs-scrollin" id="bs-scrollin">
          <p class="bs-desc">${esc(g.description || 'No description yet.')}</p>
        </div></div>
        <div class="bs-media" id="bs-media">${g.has_video ? `<video src="/api/videos/file?kind=rom&id=${encodeURIComponent(g.id)}"${shot ? ` poster="${esc(shot)}"` : ''} loop playsinline preload="auto"></video>` : shot ? `<img src="${esc(shot)}" alt="" />` : ''}</div>
      </section>
      <section class="bs-manpane" id="bs-man" hidden></section></div>`;
    const v = $('#bs-media video');
    if (v) {   // the video plays as the page opens, with its sound; if the browser will not start it with sound (nothing has been pressed yet), it plays without
      v.addEventListener('error', () => { const m = $('#bs-media'); if (m) m.innerHTML = shot ? `<img src="${esc(shot)}" alt="" />` : ''; });
      v.muted = false; v.volume = 0.8;
      v.play?.().catch(() => { v.muted = true; v.play?.().catch(() => {}); });
    }
    buildMenu(); autoScroll();
  };
  // The description scrolls slowly when it is longer than the space: a pause, a slow glide to the end, a pause, and back to the top.
  let scrollTimer = 0;
  const autoScroll = (boxSel = '#bs-scroll', innerSel = '#bs-scrollin') => {
    clearInterval(scrollTimer);
    const box = $(boxSel), inner = $(innerSel); if (!box || !inner || reduced()) return;
    const max = inner.offsetHeight - box.clientHeight; if (max < 4) return;
    let phase = 'wait', t0 = Date.now();
    scrollTimer = setInterval(() => {
      if (!inner.isConnected) { clearInterval(scrollTimer); return; }
      const now = Date.now();
      if (phase === 'wait') { if (now - t0 > 5000) { phase = 'go'; t0 = now; } }   // it starts after about five seconds
      else if (phase === 'go') { const y = Math.min(max, (now - t0) / 1000 * 14); inner.style.transform = `translateY(${-y}px)`; if (y >= max) { phase = 'end'; t0 = now; } }
      else if (now - t0 > 3500) { inner.style.transition = 'transform .6s ease'; inner.style.transform = 'translateY(0)'; phase = 'back'; t0 = now; }
      else if (phase === 'back' && now - t0 > 700) { inner.style.transition = ''; phase = 'wait'; t0 = now; }
    }, 40);
  };
  const buildMenu = () => {
    const g = game(), menu = $('#bs-menu'); if (!g || !menu) return;
    menu.innerHTML = '<i class="bs-sel" id="bs-sel" aria-hidden="true"></i>' + gameMenu(g, host.user()?.play_only).map((m) => `<button type="button" class="bs-mi" data-k="${m.k}">${esc(m.label)}</button>`).join('');
    st.selShown = false; paintMenu();
  };
  const paintMenu = () => {   // the labels and the chosen item change in place, so the bar can move
    const g = game(), menu = $('#bs-menu'), sel = $('#bs-sel'); if (!g || !menu || !sel) return;
    const items = gameMenu(g, host.user()?.play_only), btns = [...menu.querySelectorAll('.bs-mi')];
    btns.forEach((b, i) => { if (b.textContent !== items[i].label) b.textContent = items[i].label; b.classList.toggle('on', i === st.mi); b.classList.toggle('fav-on', items[i].k === 'fav' && Boolean(items[i].on)); b.classList.toggle('broken-on', items[i].k === 'broken' && Boolean(items[i].on)); });
    const b = btns[st.mi]; if (!b) return;
    const moved = st.selShown && sel.style.top !== b.offsetTop + 'px';
    sel.style.top = b.offsetTop + 'px'; sel.style.height = b.offsetHeight + 'px'; sel.classList.add('shown'); st.selShown = true;
    if (moved && !reduced()) { sel.classList.remove('moving'); void sel.offsetWidth; sel.classList.add('moving'); }   // shorter while it moves, then back to its full length
  };
  const paintBroken = (g) => {   // a game marked (or cleared) as broken: the ribbon, the note and the heading change in place
    root.querySelector('.bs-game')?.classList.toggle('is-broken', Boolean(g.broken));
    const genre = $('.bs-genre'); if (genre) genre.innerHTML = `${esc(g.genre || g.platform_name || '')}${g.broken ? ' <em class="bs-flag">Emulation has issues</em>' : ''}`;
  };

  // The video on the game page stops while a game is starting or running (an emulator window opens over this one, or the browser player), and while this window is not the one in front;
  // it carries on when the person is back.
  const pageVideo = () => $('#bs-media video');
  const pauseVideo = () => { const v = pageVideo(); if (v && !v.paused) { v.pause(); st.vPaused = true; } };
  const resumeVideo = () => { const v = pageVideo(); if (v && st.vPaused && st.screen === 'game' && !document.querySelector('#player-scrim:not(.hidden)')) { st.vPaused = false; v.play?.().catch(() => {}); } };
  window.addEventListener('blur', pauseVideo); window.addEventListener('focus', resumeVideo);

  // ── playing ──
  const canBrowser = (g) => Boolean(g && g.playable && !g.missing);
  const canLocalPlay = (g) => Boolean(g && host.user()?.can_download !== false && launchable(g.platform));
  const openBrowser = (g) => { if (g?.digital) return say('This game starts on this PC: press Y.', true); if (!canBrowser(g)) return say('This game cannot be played in the browser.', true); pauseVideo(); host.api(`/roms/${g.id}`).then(host.openPlayer).catch((err) => say(err.message, true)); };
  const playPc = (g) => { if (!g.launch_url) return say('This game cannot be started from this PC.', true); pauseVideo(); musicStop(); say(g.store === 'steam' ? 'Starting in Steam…' : 'Starting the game…'); location.href = g.launch_url; };   // steam:// or gamesauce://pcplay: Steam or the launcher on this PC takes it from here
  const playLocal = async (g) => {
    if (g.digital) return playPc(g);
    if (!canLocalPlay(g)) return say('No emulator is set up on this PC for this platform.', true);
    pauseVideo(); musicStop();
    try {
      const j = await host.api(`/roms/${g.id}/launch`, { method: 'POST' });
      const q = new URLSearchParams({ server: location.origin, token: j.token, platform: j.platform, ext: j.ext, title: j.title, file: j.file ?? '', rom: j.id ?? '', fp: j.fp ?? '', lid: j.lid ?? '', size: j.size ?? '' });
      trackLaunch({ api: host.api, launch: j, big: true }); location.href = `gamesauce://launch?${q}`;   // a card with how far it has got (see public/launch-progress.js)
    } catch (err) { say(err.message || 'Could not start the game', true); }
  };
  // a game with issues can often still be played: Play only says so, and starts it
  const play = (g) => { if (!g) return; if (g.digital) return playPc(g); if (g.broken) say('Emulation has issues with this game, so it may not run well. Starting it anyway…'); if (canLocalPlay(g)) return playLocal(g); if (canBrowser(g)) return openBrowser(g); say('This game cannot be started from this PC.', true); };

  // ── the questions on top: a yes/no, the keyboard, the collection chooser ──
  const overlay = (id, html) => { $('#' + id)?.remove(); const d = document.createElement('div'); d.className = 'bs-ov'; d.id = id; d.innerHTML = html; root.appendChild(d); return d; };
  const askConfirm = (title, body, yes) => new Promise((resolve) => {
    const prev = st.screen; st.screen = 'confirm'; st.cf = { i: 0, resolve, prev, yes }; paintHints();
    overlay('bs-cf', `<div class="bs-cfcard"><h2>${esc(title)}</h2><p>${esc(body)}</p><div class="bs-cfbtns"><button type="button" class="bs-cfb" data-i="0">${esc(yes)}</button><button type="button" class="bs-cfb" data-i="1">Cancel</button></div></div>`);
    paintConfirm();
  });
  const paintConfirm = () => root.querySelectorAll('.bs-cfb').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === st.cf.i));
  const endConfirm = (ok) => { const cf = st.cf; $('#bs-cf')?.remove(); st.screen = cf.prev; st.cf = null; paintHints(); cf.resolve(ok); };

  const askText = (title, initial = '') => new Promise((resolve) => {
    const prev = st.screen; st.screen = 'kbd'; st.kb = { v: initial, r: 0, c: 0, shift: !initial, resolve, prev, title }; paintHints();
    overlay('bs-kb', `<div class="bs-kbcard"><h2>${esc(title)}</h2><div class="bs-kbfield" id="bs-kbfield"></div><div class="bs-kbgrid" id="bs-kbgrid"></div></div>`);
    paintKb();
  });
  const keyLabel = (k) => (k === 'shift' ? '⇧' : k === 'back' ? '⌫' : k === 'space' ? 'Space' : k === 'cancel' ? 'Cancel' : k === 'done' ? 'Done' : st.kb.shift ? k.toUpperCase() : k);
  const paintKb = () => {
    const kb = st.kb; if (!kb) return;
    $('#bs-kbfield').innerHTML = `${esc(kb.v)}<i class="bs-caret"></i>`;
    $('#bs-kbgrid').innerHTML = KEYBOARD.map((row, r) => `<div class="bs-kbrow">${row.map((k, c) => `<button type="button" class="bs-key k-${k.length > 1 ? k : 'ch'}${kb.r === r && kb.c === c ? ' on' : ''}${k === 'shift' && kb.shift ? ' lit' : ''}" data-r="${r}" data-c="${c}">${esc(keyLabel(k))}</button>`).join('')}</div>`).join('');
  };
  const kbType = (ch) => { const kb = st.kb; if (kb.v.length >= 60) return; kb.v += kb.shift ? ch.toUpperCase() : ch; if (/[a-z]/i.test(ch)) kb.shift = false; paintKb(); };
  const kbPress = (k) => {
    const kb = st.kb;
    if (k === 'shift') { kb.shift = !kb.shift; paintKb(); }
    else if (k === 'back') { kb.v = kb.v.slice(0, -1); paintKb(); }
    else if (k === 'space') { if (kb.v && !kb.v.endsWith(' ')) { kb.v += ' '; kb.shift = true; paintKb(); } }
    else if (k === 'cancel') endText(null);
    else if (k === 'done') { const t = kb.v.trim(); if (t) endText(t); else say('Type a name first.', true); }
    else kbType(k);
  };
  const endText = (value) => { const kb = st.kb; $('#bs-kb')?.remove(); st.screen = kb.prev; st.kb = null; paintHints(); kb.resolve(value); };

  // the collection chooser: every collection of yours, ticked when the game is in it; choosing one adds or removes the game; the last entry makes a new one
  const openPick = async (g) => {
    let list, mine;
    try { [list, mine] = await Promise.all([host.api('/collections'), host.api(`/roms/${g.id}`)]); } catch (err) { return say(err.message, true); }
    const has = new Set((mine.collections || []).map((c) => c.id));
    st.pk = { g, i: 0, prev: st.screen, items: [...(list.items || list || []).map((c) => ({ id: c.id, name: c.name, count: Number(c.count || 0), has: has.has(c.id) })), { isNew: true, name: '＋ New collection…' }] };
    st.screen = 'pick'; paintHints(); overlay('bs-pick', ''); paintPick();
  };
  const paintPick = () => {
    const pk = st.pk, box = $('#bs-pick'); if (!pk || !box) return;
    box.innerHTML = `<div class="bs-pickcard"><h2>Collections for “${esc(pk.g.title)}”</h2>${pk.items.map((c, i) => `<button type="button" class="bs-pi${i === pk.i ? ' on' : ''}" data-ci="${i}"><span class="bs-tick">${c.isNew ? '' : c.has ? '✓' : ''}</span><span class="bs-pn">${esc(c.name)}</span>${c.isNew ? '' : `<small>${c.count.toLocaleString()}</small>`}</button>`).join('')}</div>`;
    box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  const closePick = () => { const pk = st.pk; $('#bs-pick')?.remove(); st.screen = pk?.prev || 'game'; st.pk = null; paintHints(); };
  const pickChoose = async () => {
    const pk = st.pk, c = pk.items[pk.i]; if (!c) return;
    try {
      if (c.isNew) {
        const name = await askText('Name the new collection');
        if (!name || !st.pk) return;
        const made = await host.api('/collections', { method: 'POST', body: JSON.stringify({ name }) });
        await host.api(`/collections/${made.id}/roms`, { method: 'POST', body: JSON.stringify({ rom_ids: [pk.g.id] }) });
        pk.items.splice(pk.items.length - 1, 0, { id: made.id, name: made.name, count: 1, has: true }); pk.i = pk.items.length - 2;
        st.colls = (await host.api('/collections')).items || st.colls; st.dirty = true; paintPick(); say(`Added to the new collection “${made.name}”.`); return;
      }
      if (c.has) { await host.api(`/collections/${c.id}/roms/${pk.g.id}`, { method: 'DELETE' }); c.has = false; c.count = Math.max(0, c.count - 1); say(`Removed from ${c.name}.`); }
      else { await host.api(`/collections/${c.id}/roms`, { method: 'POST', body: JSON.stringify({ rom_ids: [pk.g.id] }) }); c.has = true; c.count += 1; say(`Added to ${c.name}.`); }
      st.dirty = true; st.colls = (await host.api('/collections')).items || st.colls; paintPick();
    } catch (err) { say(err.message, true); }
  };

  // the manual: read on the right of the game page, where the details were (the menu and the cover stay as they are; nothing opens elsewhere). A PDF is drawn by the app's own reader (public/pdfview.js); a picture is shown as it is.
  const openManual = async (g) => {
    const pane = $('#bs-man');
    if (!g.manual_url) return say('This game has no manual yet.', true);
    if (!pane) return;
    pauseVideo();
    const isPdf = !/^image\//.test(g.manual_type || '');
    st.man = { prev: st.screen, v: null, scroller: null };
    st.screen = 'manual'; paintHints();
    pane.innerHTML = `<div class="bs-manbar" id="bs-manbar"><b>${esc(g.title)} · manual</b></div><div class="bs-manscroll" id="bs-manscroll" tabindex="0"></div>`;
    pane.hidden = false; $('.bs-game')?.classList.add('reading');
    const scroller = $('#bs-manscroll'), bar = $('#bs-manbar'); st.man.scroller = scroller;
    if (!isPdf) { scroller.innerHTML = `<img class="bs-manimg" src="${esc(g.manual_url)}" alt="" />`; return; }
    try {
      const { pdfReady, mountViewer } = await import('./pdfview.js');
      if (!(await pdfReady())) { scroller.innerHTML = `<iframe class="bs-manframe" src="${esc(g.manual_url)}" title="Manual"></iframe>`; return; }
      if (st.man && scroller.isConnected) st.man.v = mountViewer({ url: g.manual_url, scroller, bar });
    } catch { if (scroller.isConnected) scroller.innerHTML = '<p class="bs-empty">The manual could not be shown.</p>'; }
  };
  const closeManual = () => {
    const m = st.man; try { m?.v?.destroy?.(); } catch { /* gone */ }
    const pane = $('#bs-man'); if (pane) { pane.innerHTML = ''; pane.hidden = true; }
    $('.bs-game')?.classList.remove('reading');
    st.screen = m?.prev || 'game'; st.man = null; paintHints(); resumeVideo();
  };
  const manualKey = (key) => st.man?.scroller?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));   // the reader's own keys: + - 0, Page up and down

  // ── the menu's actions ──
  const afterRemoval = () => {   // the game left the list on the wheel (hidden, or no longer a favourite)
    if (!st.games.length) { st.plats = platList(); return leaveGames(); }
    st.gi = Math.min(st.gi, st.games.length - 1); backToWheel();
  };
  const toggleFav = async (g) => {
    if (g.digital) {   // a PC game's favourite is its own mark in the Digital Library
      try { await host.api(`/digital/games/${g.store}/${encodeURIComponent(g.app_id)}/mark`, { method: 'PUT', body: JSON.stringify({ field: 'favourite', value: !g.favorite }) }); g.favorite = !g.favorite; st.dirty = true; paintMenu(); $('.bs-favstar')?.classList.toggle('on', Boolean(g.favorite)); say(g.favorite ? 'Added to your favourites.' : 'Removed from your favourites.'); } catch (err) { say(err.message, true); }
      return;
    }
    try {
      const r = await host.api(`/roms/${g.id}/favorite`, { method: 'POST', body: JSON.stringify({}) });
      g.favorite = r.favorite; st.favCount = Math.max(0, st.favCount + (r.favorite ? 1 : -1)); st.dirty = true; paintMenu(); $('.bs-favstar')?.classList.toggle('on', Boolean(g.favorite));
      say(g.favorite ? 'Added to your favourites.' : 'Removed from your favourites.');
      if (!g.favorite && st.src?.kind === 'fav') { st.games.splice(st.gi, 1); afterRemoval(); }   // on the Favourites wheel it leaves the list
    } catch (err) { say(err.message, true); }
  };
  const toggleBroken = async (g) => { try { const r = await host.api(`/roms/${g.id}/broken`, { method: 'POST', body: JSON.stringify({}) }); g.broken = r.broken; st.dirty = true; paintBroken(g); paintMenu(); say(g.broken ? 'Marked as broken.' : 'No longer marked as broken.'); } catch (err) { say(err.message, true); } };
  const hideGame = async (g) => {
    // Hide is the Library's Hide: for you it takes the game out of your views; for an admin it also hides it from every member, so that is asked first.
    if (isAdmin() && !(await askConfirm(`Hide “${g.title}” from everyone?`, 'As an admin your Hide takes this game away from every member as well. It stays in the Library under Hidden, where you can show it again.', 'Hide from everyone'))) return;
    try {
      await host.api(`/roms/${g.id}/hide`, { method: 'POST', body: JSON.stringify({ hidden: true }) });
      st.games.splice(st.gi, 1); st.dirty = true; say('Hidden. You can show it again from the Library.');
      if (g.favorite) st.favCount = Math.max(0, st.favCount - 1);
      if (st.src?.kind === 'platform') { const p = st.plat; if (p) { if (p.visible_count != null) p.visible_count--; else p.count--; } }   // the platform's count follows
      afterRemoval();
    } catch (err) { say(err.message, true); }
  };
  const runMenu = (k) => {
    const g = game(); if (!g) return;
    if (k === 'play') play(g); else if (k === 'fav') toggleFav(g); else if (k === 'coll') openPick(g); else if (k === 'manual') openManual(g); else if (k === 'broken') toggleBroken(g); else if (k === 'hide') hideGame(g);
  };

  // ── moving between screens ──
  const backToWheel = () => { useTheme(srcSlug()); if (st.src?.kind === 'steam') return drawPcGrid(); st.screen = 'games'; $('#bs-crumb').textContent = st.src?.name || 'Games'; paintHints(); if (wii()) { st.els = new Map(); st.wiFocus = null; $('#bs-main').innerHTML = wiShell(); placeWii(); return; } if (xmb()) { st.els = new Map(); $('#bs-main').innerHTML = xmbShell(); placeXmb(); return; } if (blades()) { $('#bs-main').innerHTML = bladesShell(); placeBlades(); return; } $('#bs-main').innerHTML = '<div class="bs-wheel" id="bs-wheel"></div><div class="bs-pos" id="bs-pos"></div>'; st.els = new Map(); placeWheel(); };
  const close = () => {
    if (!root) return;
    document.removeEventListener('keydown', onKey); window.removeEventListener('blur', pauseVideo); window.removeEventListener('focus', resumeVideo); clearInterval(clock); clearInterval(scrollTimer); clearTimeout(heroTimer); clearTimeout(toastTimer); clearTimeout(st.vidT);
    root.remove(); root = null; document.body.classList.remove('bs-open'); musicStop();
    if (wentFull && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});   // a window that was full screen already stays so
    try { prevFocus?.focus?.(); } catch { /* the opener is gone */ }
  };
  off = close;

  // ── input: the pad (and the keyboard) become the same few actions ──
  const act = (a) => {
    const s = st.screen;
    if (st.vPaused) resumeVideo();   // back from a game: the video carries on at the next press
    if (a === 'menu') { toggleSound(); return; }
    if (s === 'kbd') sfx('key'); else if (['up', 'down', 'left', 'right', 'prev-family', 'next-family'].includes(a)) sfx('move'); else if (a === 'select') sfx('select'); else if (a === 'back') sfx('back');
    if (s === 'kbd') {
      const kb = st.kb;
      if (a === 'up' || a === 'down' || a === 'left' || a === 'right') { [kb.r, kb.c] = kbMove(kb.r, kb.c, a); paintKb(); }
      else if (a === 'select') kbPress(KEYBOARD[kb.r][kb.c]);
      else if (a === 'back') endText(null);
      else if (a === 'browser') kbPress('back');   // X deletes
      else if (a === 'local') kbPress('space');    // Y adds a space
      return;
    }
    if (s === 'manual') {
      const sc = st.man?.scroller;
      if (a === 'up' || a === 'down') sc?.scrollBy({ top: a === 'down' ? 150 : -150 });
      else if (a === 'left') manualKey('-'); else if (a === 'right') manualKey('+');
      else if (a === 'prev-family') manualKey('PageUp'); else if (a === 'next-family') manualKey('PageDown');
      else if (a === 'select') manualKey('0'); else if (a === 'back') closeManual();
      return;
    }
    if (s === 'confirm') {
      if (a === 'left' || a === 'right' || a === 'up' || a === 'down') { st.cf.i = 1 - st.cf.i; paintConfirm(); }
      else if (a === 'select') endConfirm(st.cf.i === 0); else if (a === 'back') endConfirm(false);
      return;
    }
    if (s === 'pick') {
      if (a === 'up' || a === 'down') { st.pk.i = Math.max(0, Math.min(st.pk.items.length - 1, st.pk.i + (a === 'down' ? 1 : -1))); paintPick(); }
      else if (a === 'select') pickChoose(); else if (a === 'back') closePick();
      return;
    }
    if (s === 'platforms') {
      if (a === 'left') focusPlatform(st.pi - 1); else if (a === 'right') focusPlatform(st.pi + 1);
      else if ((a === 'up' || a === 'down') && st.level === 0) { if (switchRow(a === 'down' ? 1 : 0)) focusPlatform(st.pi); }
      else if (a === 'prev-family') focusPlatform(st.pi - 5); else if (a === 'next-family') focusPlatform(st.pi + 5);
      else if (a === 'select' && item()) {
        const x = item(), k = x.kind || 'platform';
        if (k === 'fav') enterSource({ kind: 'fav', name: 'Favourites' });
        else if (k === 'steam') enterSource({ kind: 'steam', name: 'PC games' });
        else if (k === 'colls') { st.pis[1] = st.pi; st.level = 1; st.sub = 'colls'; st.pi = 0; drawPlatforms(); }
        else if (k === 'collection') enterSource({ kind: 'coll', id: x.id, name: x.name });
        else if (k === 'family') { st.pis[0] = st.pi; if (x.plats.length === 1) enterSource({ kind: 'platform', slug: x.plats[0].slug, name: x.plats[0].name, plat: x.plats[0] }); else { st.level = 1; st.sub = 'family'; st.fam = x.name; st.pi = 0; drawPlatforms(); } }
        else enterSource({ kind: 'platform', slug: x.slug, name: x.name, plat: x });
      }
      else if (a === 'back') { if (st.level === 1) { const wasColls = st.sub === 'colls', k = wasColls ? extraItems().findIndex((f) => f.kind === 'colls') : families().findIndex((f) => f.name === st.fam); st.level = 0; st.sub = null; st.fam = null; st.row = wasColls ? 1 : 0; st.pi = Math.max(0, k); drawPlatforms(); } else if (!host.kiosk) close(); }
    } else if (s === 'pcgrid') {
      if (a === 'up' || a === 'down' || a === 'left' || a === 'right') { if (st.games.length) { st.gi = pcMove(st.gi, a, pcColumns(), st.games.length); paintPcSel(); } }
      else if (a === 'prev-family') pcStepTab(-1); else if (a === 'next-family') pcStepTab(1);
      else if (a === 'select') { if (game()) drawGame(); }
      else if (a === 'back') leaveGames();
      else if (a === 'local') { if (game()) playLocal(game()); }
    } else if (s === 'games') {
      if (wii() && wiNav(a)) { /* handled by the grid */ }
      else if ((blades() || xmb()) && (a === 'left' || a === 'right')) { const m = bladeModel(); if (m.i0 >= 0) switchBlade(m.i0 + (a === 'left' ? -1 : 1)); }   // in the Blades look left and right change blade, as on the dashboard
      else if (a === 'up' || a === 'left') goGame(st.gi - (a === 'left' ? 10 : 1)); else if (a === 'down' || a === 'right') goGame(st.gi + (a === 'right' ? 10 : 1));
      else if (a === 'prev-family') jumpLetter(-1); else if (a === 'next-family') jumpLetter(1);
      else if (a === 'select') drawGame();
      else if (a === 'back') leaveGames();
      else if (a === 'browser') openBrowser(game()); else if (a === 'local') playLocal(game());
    } else if (s === 'game') {
      if (a === 'up' || a === 'down') { st.mi = Math.max(0, Math.min(gameMenu(game(), host.user()?.play_only).length - 1, st.mi + (a === 'down' ? 1 : -1))); paintMenu(); }
      else if (a === 'select') runMenu(gameMenu(game(), host.user()?.play_only)[st.mi].k);
      else if (a === 'back') backToWheel();
      else if (a === 'prev-family' || a === 'next-family' || a === 'left' || a === 'right') { const n = st.gi + (a === 'next-family' || a === 'right' ? 1 : -1); if (n >= 0 && n < st.games.length) { st.gi = n; drawGame(); } else say(n < 0 ? 'This is the first game.' : 'This is the last game.'); }
      else if (a === 'browser') openBrowser(game()); else if (a === 'local') playLocal(game());
    }
  };
  root.addEventListener('cv-pad', (e) => act(e.detail?.act));
  const KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'select', Escape: 'back', Backspace: 'back', PageUp: 'prev-family', PageDown: 'next-family' };
  function onKey(e) {
    if (document.querySelector('.player-scrim:not(.hidden), #player-scrim:not(.hidden)')) return;   // a game is open on top: leave the keys to it
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (st.screen === 'kbd') {   // a real keyboard types straight into the name
      if (e.key.length === 1) { e.preventDefault(); const kb = st.kb; if (kb.v.length < 60) { kb.v += e.key; kb.shift = false; paintKb(); } return; }
      if (e.key === 'Backspace') { e.preventDefault(); kbPress('back'); return; }
      if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); kbPress('done'); return; }
    }
    const a = KEYS[e.key] || (e.key === 'x' ? 'browser' : e.key === 'y' ? 'local' : e.key === 'm' ? 'menu' : null);
    if (!a) return;
    e.preventDefault(); act(a);
  }
  document.addEventListener('keydown', onKey);
  root.addEventListener('click', (e) => {
    if (e.target.closest('#bs-snd')) { toggleSound(); return; }
    const t = e.target.closest('.bs-ptile'); if (t && st.screen === 'platforms') { const i = Number(t.dataset.i), r = Number(t.dataset.r || 0); if (st.level === 0 && r !== st.row) { switchRow(r); focusPlatform(i); return; } if (i === st.pi) act('select'); else focusPlatform(i); return; }
    const tab = e.target.closest('.bs-pctab'); if (tab && st.screen === 'pcgrid') { pcTab(tab.dataset.tab); return; }
    const pct = e.target.closest('.bs-pct'); if (pct && st.screen === 'pcgrid') { st.gi = Number(pct.dataset.pc); paintPcSel(); drawGame(); return; }
    const az = e.target.closest('#bs-az button[data-l]'); if (az && st.screen === 'games') { if (st.az?.has(az.dataset.l)) goGame(st.az.get(az.dataset.l)); return; }   // the A-Z rail: straight to that letter
    const wa = e.target.closest('.wi-arrow'); if (wa && st.screen === 'games' && wii()) { wiPage(Number(wa.dataset.d)); return; }
    if (e.target.closest('#wi-plat') && st.screen === 'games' && wii()) { const m = bladeModel(); if (m.sib.length > 1) switchBlade((m.i0 + 1) % m.sib.length); return; }
    if (e.target.closest('#wi-help') && st.screen === 'games' && wii()) { say('A open · B back · LB RB turn the page · up, then left or right, changes platform'); return; }
    const bl = e.target.closest('.bs-bl-lab'); if (bl && st.screen === 'games') { switchBlade(Number(bl.dataset.bi)); return; }
    const r = e.target.closest('.bs-row, .bs-bl-row'); if (r && st.screen === 'games') { const i = Number(r.dataset.i); if (i === st.gi) act('select'); else goGame(i); return; }
    const m = e.target.closest('.bs-mi[data-k]'); if (m && st.screen === 'game') { st.mi = [...m.parentElement.querySelectorAll('.bs-mi')].indexOf(m); paintMenu(); runMenu(m.dataset.k); return; }
    const c = e.target.closest('.bs-pi'); if (c && st.screen === 'pick') { st.pk.i = Number(c.dataset.ci); pickChoose(); return; }
    const k = e.target.closest('.bs-key'); if (k && st.screen === 'kbd') { st.kb.r = Number(k.dataset.r); st.kb.c = Number(k.dataset.c); kbPress(KEYBOARD[st.kb.r][st.kb.c]); return; }
    const b = e.target.closest('.bs-cfb'); if (b && st.screen === 'confirm') { endConfirm(b.dataset.i === '0'); }
  });
  $('#bs-main').addEventListener('wheel', (e) => { if (st.screen !== 'games') return; e.preventDefault(); goGame(st.gi + (e.deltaY > 0 ? 1 : -1)); }, { passive: false });

  // ── start: which platforms this PC can start (the launcher reports it), your favourites and collections, then the tiles ──
  const parseLp = (prefs) => { try { const j = JSON.parse(prefs?.launcher_platforms || 'null'); return j && Array.isArray(j.platforms) ? j : null; } catch { return null; } };
  st.plats = platList();
  const want = st.plats.find((p) => p.slug === host.start?.platform);
  if (want) { st.plat = want; const f = families().find((x) => x.name === (want.family || 'Others')); if (f && f.plats.length > 1) { st.level = 1; st.sub = 'family'; st.fam = f.name; st.pi = f.plats.indexOf(want); } else st.pi = Math.max(0, families().findIndex((x) => x.name === (want.family || 'Others'))); }
  drawPlatforms();
  const refreshTop = () => { if (root && st.screen === 'platforms' && st.level === 0) { const cur = item()?.name; st.pi = Math.max(0, railItems().findIndex((x) => x.name === cur)); drawPlatforms(); } };
  host.api(pcGamesPath()).then((d) => { st.steamCount = pcGamesOf(d).length; refreshTop(); }).catch(() => {});
  host.api('/roms?favorite=1&limit=1').then((d) => { st.favCount = Number(d.total || 0); refreshTop(); }).catch(() => {});
  host.api('/collections').then((d) => { st.colls = d.items || d || []; refreshTop(); }).catch(() => {});
  host.api('/prefs').then((p) => { const lp = parseLp(p); if (!lp && root && !noLauncher()) say('Showing every platform. Run Check my PC in the Carousel so only the ones this PC can start show here.'); if (lp && root) { st.lp = lp.platforms; st.plats = platList(); st.level = 0; st.row = 0; st.sub = null; st.fam = null; st.pi = 0; if (st.screen === 'platforms') drawPlatforms(); } }).catch(() => {});
}

export const closeBigScreen = () => off?.();
