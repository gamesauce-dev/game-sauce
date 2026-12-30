import { platformIconSvg, PLATFORM_ICON_TYPES, iconTypeFor } from './platform-icons.js';
import { groupedOptions, orderPlatforms } from './platform-order.js';   // the one order of every platform picker: families A to Z, Others last, the platforms in each A to Z
import { thumb } from './thumb.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

import * as modern from './modern.js';
import * as physical from './physical.js';
import * as hardware from './hardware.js';
import * as digital from './digital.js';
import { renderArtImport } from './artimport-ui.js';
import { renderGameVideos } from './gamevideos-ui.js';
import { initPcGames } from './pcgames-ui.js';   // Tools > Game Configurator
import { splitByLibrary, importLine, ownLines } from './csvsplit.js';   // Add My Games: the Library column
import { assetWords } from './video.js';   // the video in a game's details window
import * as carousel from './carousel.js';
import * as bigscreen from './bigscreen.js';
import * as messages from './messages.js';
import * as reports from './reports.js';   // Settings > Reports
import { ageLine, fillAgePicker, rateMany, initRatingsPanel } from './ratings-ui.js';
import { initCountryPanel, mountCountryCard } from './country-ui.js';
import { renderCollectionReports } from './collreports.js';
import { initGroupsPanel, userRestrictions, bindUserRestrictions, fillNewUserGroup, fillBlockPicker } from './groups-ui.js';   // age limits, groups and blocks
import { initDownloadWatch } from './download-watch.js';
import { trackLaunch } from './launch-progress.js';   // the progress card for Play on this PC
import { initDescScroll } from './descscroll.js';   // a long description scrolls itself
import './pwreveal.js';   // the eye in password boxes
import { initFilePickers } from './filepick.js';   // file boxes with their words in the chosen language
import { saveFile } from './savefile.js';
import { runTour, welcomeStops, adminStops } from './tour.js';   // the guided tours
import * as attract from './attract.js';
import { initReels, mountReels } from './reels.js';
import { initI18n, LANGS, chosenLanguage, setLanguage, t } from './i18n.js';   // the language of the page (public/lang/*.json)

await initI18n();   // before anything is drawn, so the first screen is already in the person's language
initFilePickers();
initDescScroll();

const state = {
  view: 'library',
  platform: 'all',
  extraPlatforms: [],   // Modern chip row: more platforms picked alongside state.platform
  q: '',
  sort: 'title',
  density: 'comfortable',
  tag: null,
  genre: null,
  favorite: false,
  source: null,
  missing: false,
  hidden: false,
  system: false,
  orphan: false,
  locked: false,   // admin: only games locked with Keep
  unmatched: false,
  datStatus: null,
  cover: null,     // 'with' | 'none': from the Stats totals
  desc: null,      // 'none': games with no description (from Settings > Reports)
  matched: null,   // 'yes' | 'no': from the Stats totals
  incl: null,      // 'all' (hidden and System games too) | 'hidden' (hidden games too): the Stats page counts them, so its links must
  age: null,       // admin: 'unrated' | 'converted' (age ratings)
  selectMode: false,
  selected: new Set(),
  collections: [],
  openCollectionId: null,
  openRomId: null,
  families: {},
  browsePath: null
};

/* Remember where the user is (view, platform, search, filters, sort, density, settings tile)
 * for this browser TAB, so a refresh puts them back instead of on the Library home.
 * sessionStorage: survives reload, not a new tab/browser; cleared on sign-in and sign-out. */
let activeToolsModule = null; // which Tools tile is open
let activeSettingsModule = null; // which Settings tile is open (declared early: saveNav reads it)
const NAV_KEY = 'gamesauce_nav';
const NAV_FIELDS = ['platform', 'extraPlatforms', 'q', 'sort', 'density', 'tag', 'genre', 'favorite', 'source', 'sourceName',
  'missing', 'hidden', 'orphan', 'locked', 'unmatched', 'datStatus', 'cover', 'matched', 'incl', 'age'];
function saveNav() {
  try {
    const snap = { view: state.view, settingsModule: activeSettingsModule, toolsModule: activeToolsModule };
    for (const k of NAV_FIELDS) snap[k] = state[k];
    sessionStorage.setItem(NAV_KEY, JSON.stringify(snap));
  } catch { /* storage unavailable: refresh just starts at the Library */ }
}
function clearNav() { try { sessionStorage.removeItem(NAV_KEY); sessionStorage.removeItem('gamesauce_mview'); } catch { /* ignore */ } }
function readNav() {
  try { return JSON.parse(sessionStorage.getItem(NAV_KEY) || 'null'); } catch { return null; }
}

const fmtBytes = (n) => {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** { busy: true } keeps the message on screen with a spinner until the next toast() replaces it. */
function toast(msg, bad = false, { busy = false } = {}) {
  const el = $('#toast');
  el.textContent = '';
  if (busy) { const sp = document.createElement('span'); sp.className = 'spin'; sp.setAttribute('aria-hidden', 'true'); el.append(sp); }
  el.append(document.createTextNode(msg));
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toast._t);
  if (!busy) toast._t = setTimeout(() => el.classList.remove('show'), 7600);   // long enough to read a message that says what was added (it was 2.6 s)
}

const downloads = initDownloadWatch({ api: (...args) => api(...args), toast, t });

class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

/**
 * In-app confirm dialog — same look as the rest of the UI (no native popup).
 * Resolves true on Confirm, false on Cancel / scrim click / Escape.
 *
 *   const ok = await confirmDialog({ title, body, okLabel, danger });
 *   const ok = await confirmDialog({ title, body, checkLabel }); // resolves { ok, checked }
 */
function confirmDialog({ title = 'Are you sure?', body = '', okLabel = 'Confirm', danger = false, checkLabel = null, options = null, optionsLabel = '' } = {}) {
  const scrim = $('#modal-scrim');
  const titleEl = $('#modal-title');
  const bodyEl = $('#modal-body');
  const okBtn = $('#modal-ok');
  const cancelBtn = $('#modal-cancel');
  const checkWrap = $('#modal-check-wrap');
  const check = $('#modal-check');
  const checkLabelEl = $('#modal-check-label');

  titleEl.textContent = title;
  bodyEl.textContent = body;
  okBtn.textContent = okLabel;
  okBtn.classList.toggle('btn-danger', Boolean(danger));
  okBtn.classList.toggle('btn-primary', !danger);
  const withCheck = Boolean(checkLabel);
  checkWrap.classList.toggle('hidden', !withCheck);
  if (withCheck) { check.checked = false; checkLabelEl.textContent = checkLabel; }
  // With options, a dropdown is shown and the answer is the picked value; OK waits until one is picked.
  const list = $('#modal-select');
  $('#modal-select-wrap').classList.toggle('hidden', !options);
  if (options) {
    $('#modal-select-label').textContent = optionsLabel;
    list.replaceChildren(new Option('Choose…', ''), ...options.map((o) => new Option(o.label, o.value)));
    list.onchange = () => { okBtn.disabled = !list.value; };
    okBtn.disabled = true;
  }

  return new Promise((resolve) => {
    const done = (value) => {
      scrim.classList.add('hidden');
      $('#modal-select-wrap').classList.add('hidden');   // the other popups share this window
      okBtn.disabled = false;
      okBtn.onclick = cancelBtn.onclick = scrim.onclick = list.onchange = null;
      document.removeEventListener('keydown', onKey);
      if (options) value = value && list.value;
      resolve(withCheck ? { ok: value, checked: check.checked } : value);
    };
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    okBtn.onclick = () => done(true);
    cancelBtn.onclick = () => done(false);
    scrim.onclick = (e) => { if (e.target === scrim) done(false); };
    document.addEventListener('keydown', onKey);
    scrim.classList.remove('hidden');
    (options ? list : okBtn).focus();
  });
}

/**
 * In-app "set a password" dialog for an admin resetting someone else's. Shows the password in plain text
 * on purpose (the admin has to pass it on), with Generate and Copy. Resolves the password or null.
 */
function passwordDialog({ username }) {
  const scrim = $('#modal-scrim'), okBtn = $('#modal-ok'), cancelBtn = $('#modal-cancel');
  const wrap = $('#modal-input-wrap'), input = $('#modal-input'), hint = $('#modal-input-hint');
  $('#modal-title').textContent = 'Reset password';
  $('#modal-body').textContent = `Set a new password for ${username}. They are signed out everywhere and any sign-in lockout is cleared. Tell them the new password; they can change it under Settings → Change password.`;
  $('#modal-check-wrap').classList.add('hidden');
  wrap.classList.remove('hidden');
  input.value = ''; hint.textContent = 'At least 10 characters, with a letter and a number.'; hint.classList.add('pw-rule');
  okBtn.textContent = 'Set password'; okBtn.classList.add('btn-primary'); okBtn.classList.remove('btn-danger');
  const generate = () => {
    const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint32Array(14));
    input.value = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('') + '7';
  };
  return new Promise((resolve) => {
    const done = (value) => {
      scrim.classList.add('hidden'); wrap.classList.add('hidden'); input.value = '';
      okBtn.onclick = cancelBtn.onclick = scrim.onclick = input.onkeydown = null;
      $('#modal-input-gen').onclick = $('#modal-input-copy').onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const submit = () => {
      const v = input.value;
      if (v.length < 10 || !/[a-zA-Z]/.test(v) || !/[0-9]/.test(v)) { hint.textContent = 'Needs at least 10 characters, with a letter and a number.'; input.focus(); return; }
      done(v);
    };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    okBtn.onclick = submit; cancelBtn.onclick = () => done(null);
    scrim.onclick = (e) => { if (e.target === scrim) done(null); };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
    $('#modal-input-gen').onclick = () => { generate(); hint.textContent = 'Generated. Copy it before you set it.'; };
    $('#modal-input-copy').onclick = async () => {
      if (!input.value) return;
      try { await navigator.clipboard.writeText(input.value); hint.textContent = 'Copied.'; } catch { input.select(); hint.textContent = 'Press Ctrl+C to copy.'; }
    };
    document.addEventListener('keydown', onKey);
    scrim.classList.remove('hidden');
    input.focus();
  });
}

/**
 * In-app choice dialog: same chrome as confirmDialog, but N named buttons
 * instead of OK/Cancel. Resolves the chosen id, or null on Cancel/scrim/Esc.
 * Used where a native confirm() abused "OK vs Cancel" to mean two different
 * destructive actions (e.g. remove-source keep-vs-purge).
 */
function confirmChoice({ title = 'Choose', body = '', choices = [] } = {}) {
  const scrim = $('#modal-scrim');
  const titleEl = $('#modal-title');
  const bodyEl = $('#modal-body');
  const okBtn = $('#modal-ok');
  const cancelBtn = $('#modal-cancel');
  const checkWrap = $('#modal-check-wrap');
  // Scoped to this dialog: other popups (collections) have their own .modal-actions earlier in the page.
  const actions = $('.modal-actions', scrim);

  titleEl.textContent = title;
  bodyEl.textContent = body;
  checkWrap.classList.add('hidden');

  actions.style.flexWrap = 'wrap';   // many choices (the age ratings) take a second line
  // Swap the stock OK/Cancel for one button per choice + a cancel.
  const original = [...actions.children];
  actions.innerHTML = '';
  // onKey must live out here: cleanup() uses it, and a variable declared inside the Promise below is
  // not visible to it. (That scope slip made cleanup throw, so the popup never closed or answered.)
  let onKey = null;
  const cleanup = () => {
    scrim.classList.add('hidden'); // close first, so a failure below can never leave the popup stuck
    scrim.onclick = null;
    if (onKey) document.removeEventListener('keydown', onKey);
    actions.innerHTML = '';
    for (const el of original) actions.appendChild(el);
  };
  return new Promise((resolve) => {
    onKey = (e) => { if (e.key === 'Escape') { cleanup(); resolve(null); } };
    for (const c of choices) {
      const b = document.createElement('button');
      b.className = `btn${c.danger ? ' btn-danger' : ''}`;
      b.textContent = c.hint ? `${c.label} — ${c.hint}` : c.label;
      b.onclick = () => { cleanup(); resolve(c.id); };
      actions.appendChild(b);
    }
    const cancel = document.createElement('button');
    cancel.className = 'btn btn-ghost';
    cancel.textContent = 'Cancel';
    cancel.onclick = () => { cleanup(); resolve(null); };
    actions.appendChild(cancel);
    scrim.onclick = (e) => { if (e.target === scrim) { cleanup(); resolve(null); } };
    document.addEventListener('keydown', onKey);
    scrim.classList.remove('hidden');
    actions.querySelector('button')?.focus();
  });
}

function authHeader() {
  const token = sessionStorage.getItem('gamesauce_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    headers: options.body instanceof FormData
      ? authHeader()
      : { 'Content-Type': 'application/json', ...authHeader() },
    ...options
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);

  // A dead session anywhere in the app drops straight back to the sign-in card
  // instead of leaving every panel showing a generic error.
  if (res.status === 401 && !path.startsWith('/auth/')) {
    showLogin();   // the sign-in card itself says it; no extra message
    throw new ApiError('Sign in required', 401);
  }
  if (!res.ok) throw Object.assign(new ApiError(data?.error || `Request failed (${res.status})`, res.status), { code: data?.code });
  return data;
}

/* ─────────────────────────── navigation ─────────────────────────── */

// Phone layout: the sidebar is a slide-in panel. Open with the menu button; closes on picking a page/platform, tapping outside, or Escape.
function setSidebar(open) {
  $('.sidebar')?.classList.toggle('open', open);
  $('#side-scrim')?.classList.toggle('show', open);
  $('#mobile-menu')?.setAttribute('aria-expanded', String(open));
}
document.addEventListener('click', (e) => {
  if (e.target.closest('#mobile-menu')) { setSidebar(!$('.sidebar').classList.contains('open')); return; }
  if (e.target.closest('#side-scrim')) { setSidebar(false); return; }
  if ($('.sidebar')?.classList.contains('open') && e.target.closest('.sidebar .nav-item, .sidebar .plat-item[data-platform], .sidebar #settings-gear')) setSidebar(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('.sidebar')?.classList.contains('open')) setSidebar(false); });

/* A list opened from a Settings screen (Show orphans, a Stats total ...) has a way back to that screen: a bar above the games, and the browser's Back button. */
let libBack = null, libBackKeep = false;
function noteLibraryReturn() {
  if (state.view !== 'settings' || !activeSettingsModule) return;
  const m = SETTINGS_MODULES.find((x) => x.id === activeSettingsModule);
  libBack = { module: activeSettingsModule, label: m?.label || 'Settings' }; libBackKeep = true;   // the setView that follows keeps it
  try { history.pushState({ gsBack: true }, ''); } catch { /* no history: the bar still works */ }
}
function paintLibBack() {
  let bar = $('#lib-back');
  if (!libBack || state.view !== 'library') { bar?.remove(); return; }
  if (!bar) {
    bar = document.createElement('div'); bar.id = 'lib-back'; bar.className = 'lib-back';
    $('#view-library').prepend(bar);
    bar.addEventListener('click', (e) => { if (e.target.closest('button')) returnToSettings(); });
  }
  bar.innerHTML = `<button type="button" class="btn btn-sm">← ${esc(t('Back to {name}', { name: t(libBack.label) }))}</button>`;
}
function returnToSettings() {
  if (!libBack) return;
  activeSettingsModule = libBack.module; libBack = null;
  setView('settings', { restore: true });
}
window.addEventListener('popstate', () => { if (libBack && state.view === 'library') returnToSettings(); });

function setView(view, { restore = false } = {}) {
  if (!libBackKeep) libBack = null;   // any move of the person's own ends the way back to Settings
  libBackKeep = false;
  // Opening Settings or Tools from the navigation starts on the first area; only a page refresh puts the person back where they were.
  if (!restore && view === 'settings') { activeSettingsModule = null; for (const k of Object.keys(settingsLastInGroup)) delete settingsLastInGroup[k]; }
  if (!restore && view === 'tools') activeToolsModule = null;
  // A pinned details window stays beside the games, but only the games it belongs to: a Steam game's details do not follow you
  // out of Digital, and a ROM's details do not follow you into it.
  // Physical is the same: its games' details stay in Physical, and a ROM's or a Steam game's do not follow you into it.
  if (!$('#drawer')?.classList.contains('hidden')) {
    const own = state.openDigital ? 'digital' : state.openPhysical != null ? 'physical' : 'library';
    if (own === 'library' ? (view === 'digital' || view === 'physical' || view === 'hardware' || view === 'messages') : view !== own) closeDrawer();
  }
  state.view = view;
  saveNav();
  if (view !== 'home') modern.syncView?.(view);   // Modern follows when the app opens a view by itself (Show orphans, a link to Tools ...); Home is Classic's own page, Modern has another
  $$('.nav-item').forEach((b) => b.classList.toggle('is-active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $(`#view-${view}`).classList.remove('hidden');

  paintLibBack();
  if (view === 'home') loadHome();
  if (view === 'library') loadLibrary();
  if (view === 'collections') { state.openCollectionId = null; loadCollections(); }
  if (view === 'upload') loadUploadPlatforms();
  if (view === 'sources') loadSources();
  if (view === 'settings') loadSettings();
  if (view === 'tools') loadTools();
  if (view === 'emulators') loadEmulators();
  if (view === 'digital') digital.load();
  if (view === 'physical') physical.load();
  if (view === 'hardware') hardware.load();
  if (view === 'messages') messages.load();
}

document.addEventListener('click', (e) => {
  const navBtn = e.target.closest('[data-view]');
  if (navBtn) {
    // The sidebar LIBRARY entry always means the whole library: drop any platform selection.
    if (navBtn.classList.contains('nav-item') && navBtn.dataset.view === 'library' && state.platform !== 'all') {
      state.platform = 'all';
      loadPlatforms();
    }
    if (navBtn.classList.contains('nav-item') && navBtn.dataset.view === 'library') state.libKey = null; // always start from the top
    setView(navBtn.dataset.view);
    // Clicking LIBRARY also goes back to the top of the grid (it scrolls itself, and so can the page around it).
    if (navBtn.classList.contains('nav-item') && navBtn.dataset.view === 'library') {
      const top = () => { const g = $('#grid'); if (g) g.scrollTop = 0; const v = $('#view-library'); if (v) v.scrollTop = 0; };
      top();
      setTimeout(top, 350); // again once the reload has re-rendered the tiles
    }
  }
});

// The cover carousel (full screen): opened from the Library bar, in Classic and in Modern.
// It starts where you are: the platform the Library shows, or the Steam games when you come from Digital.
function openCarouselView() {
  const start = state.view === 'digital' ? 'pc:installed' : (state.platform !== 'all' ? state.platform : null);
  carousel.openCarousel({ api, toast, platforms: () => window.__platformsCache || [], user: () => authState.user, openPlayer, platformIcon: platformIconSvg, start: { platform: start } });
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#open-carousel, [data-open="carousel"]')) return;
  openCarouselView();
});

// Settings > Platforms > Platform art: logos for the platform tiles, fetched from ScreenScraper or read from a folder called Platforms in an artwork folder.
async function fillPlatArtFolders() {
  const sel = $('#plat-art-folder'); if (!sel) return;
  try { const p = await api('/art/platforms'); const fs = $('#plat-fill-platform'); if (fs && !fs.options.length) fs.innerHTML = groupedOptions((p.items || []).map((x) => ({ ...x, family: x.family || (window.__platformsCache || []).find((c) => c.slug === x.slug)?.family }))); } catch { /* the button says what went wrong */ }
  try { paintFill(await api('/art/fill-job')); } catch { /* none running */ }
  try { const r = await api('/art/folders'); sel.innerHTML = (r.folders || []).map((f) => `<option value="${esc(f.path)}">${esc(f.path)}</option>`).join('') || '<option value="">(no artwork folder yet: add one under Artwork folders)</option>'; } catch { /* the buttons say what went wrong */ }
}
// Fill the gaps: a run goes through one platform's games in the background; this shows how far it is.
let fillTimer = 0;
function paintFill(j) {
  const msg = $('#plat-fill-msg'), go = $('#plat-fill-go'), stop = $('#plat-fill-stop'); if (!msg) return;
  if (go) go.disabled = Boolean(j?.running); if (stop) stop.hidden = !j?.running;
  if (j?.message) msg.textContent = j.running ? `${j.platform}: ${j.message}` : j.message;
  clearTimeout(fillTimer);
  if (j?.running) fillTimer = setTimeout(async () => { try { paintFill(await api('/art/fill-job')); } catch { /* try again */ } }, 2000);
  else if (j?.finished && j.games_filled) { loadPlatforms().catch(() => {}); }
}
document.addEventListener('click', async (e) => {
  const goBtn = e.target.closest('#plat-fill-go'), stopBtn = e.target.closest('#plat-fill-stop');
  if (!goBtn && !stopBtn) return;
  const msg = $('#plat-fill-msg');
  try {
    if (goBtn) { const slug = $('#plat-fill-platform')?.value; if (!slug) throw new Error('Choose a platform first.'); paintFill(await api('/art/fill-job', { method: 'POST', body: JSON.stringify({ platform: slug, limit: Number($('#plat-fill-limit')?.value) || 50 }) })); }
    else paintFill(await api('/art/fill-job', { method: 'DELETE' }));
  } catch (err) { if (msg) msg.textContent = err.message || 'That did not work.'; }
});
document.addEventListener('click', async (e) => {
  const fetchBtn = e.target.closest('#plat-art-fetch, #plat-ids-fetch'), impBtn = e.target.closest('#plat-art-import');
  if (!fetchBtn && !impBtn) return;
  // the same fetch is offered under Big Screen art and under Platform ids, each with its own message line and replace tick
  const here = fetchBtn?.id === 'plat-ids-fetch';
  const btn = fetchBtn || impBtn, msg = $(here ? '#plat-ids-msg' : '#plat-art-msg'), replace = Boolean($(here ? '#plat-ids-replace' : '#plat-art-replace')?.checked);
  btn.disabled = true;
  msg.textContent = fetchBtn ? 'Fetching… ScreenScraper is asked for each platform in turn, so this can take a minute.' : 'Reading the folder…';
  try {
    if (fetchBtn) {
      const r = await api('/art/platform-logos/fetch', { method: 'POST', body: JSON.stringify({ replace }) });
      const failed = Object.keys(r.failed || {}).length;
      msg.textContent = r.why ? r.why : `Fetched ${r.got.length} logo${r.got.length === 1 ? '' : 's'}${r.none.length ? `; ScreenScraper has none for ${r.none.length} platform${r.none.length === 1 ? '' : 's'}` : ''}${failed ? `; ${failed} could not be kept` : ''}.`;
    } else {
      const folder = $('#plat-art-folder')?.value;
      if (!folder) throw new Error('Choose an artwork folder first (add one under Artwork folders).');
      const r = await api('/art/platform-logos/import', { method: 'POST', body: JSON.stringify({ folder, replace }) });
      msg.textContent = r.folders.length ? `Read ${r.files} picture${r.files === 1 ? '' : 's'}: ${r.saved.length} platform logo${r.saved.length === 1 ? '' : 's'} saved${r.families.length ? `, ${r.families.length} family logo${r.families.length === 1 ? '' : 's'}` : ''}${r.had.length ? `, ${r.had.length} left as they were` : ''}${r.unmatched.length ? `; no platform named like: ${r.unmatched.slice(0, 5).join(', ')}${r.unmatched.length > 5 ? '…' : ''}` : ''}.` : 'No folder called Platforms (or Systems, Consoles) was found in that folder.';
    }
    try { await loadPlatforms(); } catch { /* the tiles refresh next time */ }
  } catch (err) { msg.textContent = err.message || 'That did not work.'; }
  finally { btn.disabled = false; }
});

// Big Screen: the Library for a TV, played with a gamepad (public/bigscreen.js). Opened from the Library bar and the Modern bar, or at once with #/bigscreen in the address (a kiosk browser, or the desktop app).
/** Does this account land in Big Screen? Its own choice wins; with none, a play-only account does (a pad-and-sofa screen) and everyone else does not. */
const startsInBigScreen = () => (state.prefs?.bs_start ? state.prefs.bs_start === 'on' : Boolean(authState.user?.play_only && !authState.user?.previewing));
async function openBigScreenView(kiosk = false) {
  if (!(window.__platformsCache || []).length) { try { await loadPlatforms(); } catch { /* the page shows what it can */ } }   // opened straight at start-up: the platforms may not be here yet
  bigscreen.openBigScreen({ api, toast, theme: () => state.prefs?.bs_theme || '', xmbColour: () => state.prefs?.bs_xmb_colour || 'month', xmbArt: () => state.prefs?.bs_xmb_art || 'auto', plateAll: () => state.prefs?.chip_plate === 'on', platforms: () => window.__platformsCache || [], user: () => authState.user, openPlayer, platformIcon: platformIconSvg, kiosk, start: { platform: state.platform !== 'all' ? state.platform : null } });
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#open-bigscreen')) return;
  openBigScreenView();
});

/** "Find assets" in a details window (public/video.js) brought something in: say what, and draw the window and the list again. */
document.addEventListener('gs-assets-changed', (e) => {
  const d = e.detail || {};
  if (d.message) toast(d.message);
  if (d.kind === 'rom') { openDetail(Number(d.id)); loadLibrary(); }
  else if (d.kind === 'physical') { physical.openDetail(Number(d.id)); physical.load(true); }
  else if (d.kind === 'digital') { digital.openDigitalDetail(d.store, d.id); digital.loadDigital(true); }
});

/* ─────────────────────────── sidebar ─────────────────────────── */

async function loadPlatforms() {
  const [{ items: all }, stats] = await Promise.all([api('/platforms'), api('/stats')]);
  // A play-only person only ever sees games that can be played in the browser, so the platform list (families and pills) shows only
  // platforms that have some, with counts of just those. Everyone else sees every platform, as before.
  const items = authState.user?.play_only
    ? all.map((p) => ({ ...p, count: p.playable_count || 0, visible_count: p.playable_count || 0 }))
    : all;
  window.__platformsCache = items; // names and colours for the heading above the tiles
  try { modern.renderChips(); } catch { /* Modern chips are optional */ }
  refreshSourcePlatformPicker(items);
  renderLibHeading();
  const list = $('#platform-list') || document.createElement('div');   // Classic no longer has a platform list down the left (the chips above the games do that job): this keeps the code below harmless
  const total = authState.user?.play_only ? items.reduce((n, p) => n + (p.count || 0), 0) : (stats.library.roms || 0);

  // Group the platforms that actually have ROMs under their family, so a
  // 50-platform catalogue stays readable instead of one long flat list.
  // Families and platforms both render A→Z regardless of seed order, so the
  // sidebar matches the dropdowns instead of wandering (Nintendo before
  // Microsoft, Others before Arcade…).
  const sorter = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;
  const families = new Map();
  for (const p of items.filter((x) => x.count > 0)) {
    const fam = p.family || 'Others';
    if (!families.has(fam)) families.set(fam, []);
    families.get(fam).push(p);
  }
  for (const plats of families.values()) plats.sort((a, b) => sorter(a.name, b.name));
  const orderedFamilies = [...families.entries()].sort(([a], [b]) => sorter(a, b));

  // Family rows use the same visual weight as "All platforms" so the groups
  // read as headings you can click, not as faint captions.
  let html = `
    <button class="plat-item plat-all ${state.platform === 'all' ? 'is-active' : ''}" data-platform="all">
      <span class="plat-dot" style="background:linear-gradient(135deg,#7c5cff,#4f2fd6)"></span>
      <span class="plat-name">ALL PLATFORMS</span>
      <span class="plat-count">${total}</span>
    </button>`;

  for (const [family, plats] of orderedFamilies) {
    const collapsed = state.families[family] === false;
    const familyCount = plats.reduce((n, p) => n + p.count, 0);
    html += `
      <button class="plat-item family-head ${collapsed ? 'is-collapsed' : ''}" data-family="${esc(family)}" title="Show/hide ${esc(family)}">
        <span class="chev">${collapsed ? '▸' : '▾'}</span>
        <span class="plat-name">${esc(String(family).toUpperCase())}</span>
        <span class="plat-count">${familyCount}</span>
      </button>
      <div class="family-group ${collapsed ? 'collapsed' : ''}" data-family-group="${esc(family)}">
        ${plats.map((p) => `
          <button class="plat-item ${state.platform === p.slug ? 'is-active' : ''}" data-platform="${p.slug}" title="${esc(p.name)}">
            <span class="plat-ico-wrap">${platformIconSvg(p, 16)}</span>
            <span class="plat-name">${esc(String(p.short_name).toUpperCase())}</span>
            <span class="plat-count">${p.count}</span>
          </button>`).join('')}
      </div>`;
  }

  list.innerHTML = html;

  $$('.plat-item', list).forEach((btn) => btn.addEventListener('click', () => {
    if (btn.dataset.family) {
      // Collapse/expand a family, no filtering.
      const fam = btn.dataset.family;
      state.families[fam] = state.families[fam] === false;
      loadPlatforms();
      return;
    }
    state.platform = btn.dataset.platform;
    state.extraPlatforms = [];   // the sidebar picks one platform; clear any chip-row extras
    loadPlatforms();
    if (state.view !== 'library') setView('library'); else loadLibrary();
  }));

  const usage = $('#storage-usage');
  if (usage) {
    const missing = stats.library.missing || 0;
    const orphaned = stats.library.orphaned || 0;
    const neverEnriched = stats.library.never_enriched || 0;
    window.__orphanCount = orphaned;
    window.__unmatchedCount = neverEnriched;
    usage.innerHTML = `${fmtBytes(stats.library.bytes)} across ${stats.library.roms} ROMs
      <div class="usage-bar"><i style="width:${Math.min(100, (stats.library.bytes / (50 * 1024 ** 3)) * 100)}%"></i></div>`;
  }
  syncOrphanToggle();
  syncUnmatchedToggle();
  document.querySelector('[data-toggle="locked"]')?.classList.toggle('hidden', authState.user?.role !== 'admin');
  $$('[data-toggle="unrated"], [data-toggle="converted"]').forEach((b) => b.classList.toggle('hidden', authState.user?.role !== 'admin'));
  document.querySelector('[data-toggle="missing"]')?.classList.toggle('hidden', authState.user?.role !== 'admin' || !(stats.library.missing || state.missing));
}

/* ─────────────────────────── library ─────────────────────────── */

/** "Nintendo Entertainment System" heading above the tiles when one platform is selected. */
function renderLibHeading() {
  const box = $('#lib-heading');
  if (!box) return;
  const total = ($('#result-count')?.textContent || '').trim();
  // Modern: the heading line above the grid always shows, with the filtered total beside the platform name (Classic keeps its own layout).
  if (document.body.classList.contains('ui-modern') && (state.platform === 'all' || state.orphan || state.unmatched || state.locked)) {
    box.classList.remove('hidden');
    box.innerHTML = `<h2>${state.platform === 'all' ? 'All platforms' : 'Games'}</h2><span class="lib-total">${esc(total)}</span>`;
    return;
  }
  if (state.platform === 'all' || state.orphan || state.unmatched) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const p = (window.__platformsCache || []).find((x) => x.slug === state.platform);
  const cache = window.__platformsCache || [];
  const picked = [state.platform, ...(state.extraPlatforms || [])];
  // One platform picked and it has a logo: show it in a fixed-size box, so the heading never changes height or width with the picture.
  const logoOf = picked.length === 1 && p?.logo_v ? `<span class="lib-logo${p.logo_plate ? ' on-plate' : ''}"><img src="/api/platforms/${encodeURIComponent(p.slug)}/logo?v=${p.logo_v}" alt="" onerror="this.remove()" /></span>` : '';
  const fam = cache.find((x) => x.slug === picked[0])?.family;
  const sameFam = picked.length > 1 && picked.every((s) => cache.find((x) => x.slug === s)?.family === fam);
  const famRow = cache.find((x) => x.slug === picked[0]);
  const famLogo = sameFam && famRow?.family_logo_v ? `<span class="lib-logo${famRow.family_logo_plate ? ' on-plate' : ''}"><img src="/api/platforms/families/logo?family=${encodeURIComponent(fam)}&v=${famRow.family_logo_v}" alt="" onerror="this.remove()" /></span>` : '';
  // Several platforms: the family's logo if the picks are all one family and it has one; otherwise a dot in the family's colour (not the first platform's).
  const dotColour = picked.length > 1 && sameFam ? (famRow?.family_colour || 'var(--accent)') : (p?.accent || 'var(--accent)');
  const famAll = fam ? cache.filter((x) => x.count > 0 && x.family === fam).map((x) => x.slug) : [];
  const wholeFam = picked.length > 1 && famAll.length === picked.length && famAll.every((s) => picked.includes(s));
  const names = picked.map((s) => cache.find((x) => x.slug === s)?.name || s);
  const name = wholeFam ? `${fam} (all platforms)` : names.length > 3 ? `${names.length} platforms` : names.join(' + ');
  box.classList.remove('hidden');
  box.innerHTML = `
    ${logoOf || famLogo || `<span class="lib-dot" style="background:${esc(dotColour)}"></span>`}
    <h2>${esc(name)}</h2>
    <span class="lib-total">${esc(total)}</span>
    <button class="btn btn-sm btn-ghost lib-clear" id="lib-clear-platform" title="Show every platform again">✕ All platforms</button>`;
  $('#lib-clear-platform').onclick = () => { state.platform = 'all'; state.extraPlatforms = []; loadPlatforms(); loadLibrary(); };
}

/** Is anything narrowing the Library right now (a search, a platform, a filter)? Sort and density are looks, not filters. */
function filtersActive() {
  return Boolean(state.q || state.platform !== 'all' || (state.extraPlatforms || []).length || state.tag || state.genre || state.favorite
    || state.source || state.missing || state.hidden || state.system || state.orphan || state.locked || state.unmatched
    || state.datStatus || state.cover || state.desc || state.matched || state.incl || state.age);
}
/** Back to the whole library: search cleared, every platform and filter off. Sort and tile size stay as the person set them. */
async function resetFilters() {
  state.azOffset = 0; state.azLetter = null; state.azFor = null;   // the list starts at its beginning again
  Object.assign(state, { platform: 'all', extraPlatforms: [], q: '', tag: null, genre: null, favorite: false, source: null, sourceName: null,
    missing: false, hidden: false, system: false, orphan: false, locked: false, unmatched: false, datStatus: null, cover: null, desc: null, matched: null, incl: null, age: null, libKey: null });
  const sb = $('#search'); if (sb) sb.value = '';
  const tq = $('#tl-q'); if (tq) tq.value = '';
  const g = $('#grid'); if (g) g.scrollTop = 0;
  await Promise.all([loadLibrary(), loadPlatforms()]);
  window.dispatchEvent(new Event('gs:filters'));
}

function activeFilterChips() {
  renderLibHeading();
  document.querySelector('#reset-filters')?.classList.toggle('hidden', !filtersActive());
  setTimeout(() => window.dispatchEvent(new Event('gs:filters')), 0);
  const chips = [];
  if (state.tag) chips.push({ label: `Tag: ${state.tag}`, clear: () => { state.tag = null; } });
  if (state.genre) chips.push({ label: `Genre: ${state.genre}`, clear: () => { state.genre = null; } });
  if (state.favorite) chips.push({ label: 'Favorites only', clear: () => { state.favorite = false; } });
  if (state.source) chips.push({ label: `Source: ${state.sourceName || state.source}`, clear: () => { state.source = null; state.sourceName = null; } });
  if (state.missing) chips.push({ label: 'Missing files', clear: () => { state.missing = false; } });
  if (state.datStatus) chips.push({ label: `DAT: ${state.datStatus}`, clear: () => { state.datStatus = null; } });
  if (state.incl) chips.push({ label: state.incl === 'all' ? 'Including hidden and System games' : 'Including hidden games', clear: () => { state.incl = null; } });
  if (state.age) chips.push({ label: state.age === 'unrated' ? 'No age rating' : 'Converted age rating', clear: () => { state.age = null; } });
  if (state.cover) chips.push({ label: state.cover === 'none' ? 'No cover' : 'With a cover', clear: () => { state.cover = null; } });
  if (state.desc) chips.push({ label: 'No description', clear: () => { state.desc = null; } });
  if (state.matched) chips.push({ label: state.matched === 'yes' ? 'Matched by a provider or DAT' : 'Name from the file only', clear: () => { state.matched = null; } });
  if (state.hidden) chips.push({ label: 'Hidden only', clear: () => { state.hidden = false; } });
  if (state.system) chips.push({ label: 'System entries', clear: () => { state.system = false; } });
  if (state.unmatched) chips.push({ label: 'Needs match', clear: () => { state.unmatched = false; loadLibrary(); } });
  if (state.locked) chips.push({ label: 'Locked games', clear: () => { state.locked = false; loadLibrary(); } });
  if (state.orphan) chips.push({ label: 'Not in any source', clear: () => { state.orphan = false; loadLibrary(); } });

  const wrap = $('#active-filters');
  wrap.innerHTML = chips.map((c, i) => `<span class="chip">${esc(c.label)}<button data-chip="${i}">✕</button></span>`).join('');
  $$('[data-chip]', wrap).forEach((b) => b.addEventListener('click', () => {
    chips[Number(b.dataset.chip)].clear();
    loadPlatforms();
    loadLibrary();
  }));
}

function cardHtml(rom) {
  const initials = rom.title.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  // Only real files get an <img>. A failed load leaves the initials fallback
  // underneath rather than an empty box.
  const cover = rom.cover_url
    ? `<img loading="lazy" src="${esc(thumb(rom.cover_url))}" alt="" onload="this.previousElementSibling?.classList.add('has-cover')" onerror="this.style.display='none'" />`
    : '';
  return `
    <div class="card" data-rom="${rom.id}"${rom.has_video || rom.has_theme ? ` data-vid="rom:${rom.id}"${rom.has_theme ? ' data-theme="1"' : ''}` : ''}${rom.has_music ? ` data-mus="rom:${rom.id}"` : ''} role="button" tabindex="0">
      <div class="card-cover" style="background:linear-gradient(160deg,${rom.platform_accent}22,#12141a)">
        <div class="card-fallback">${esc(initials)}</div>
        ${cover}
        <span class="card-select" data-select="${rom.id}" role="checkbox" title="${authState.user?.role === 'admin' ? 'Select for bulk actions' : 'Select'}"></span>
        <span class="card-badge" style="background:${rom.platform_accent}cc">${esc(rom.platform_badge ? String(rom.platform_badge).toUpperCase() : rom.platform_short)}</span>
        ${rom.playable ? `<span class="card-play" title="Playable in the browser" aria-label="Playable in the browser">${ICON.gamepad}</span>` : ''}
        ${rom.playable && !rom.missing ? `<button type="button" class="card-playbtn" tabindex="-1" data-play="${rom.id}" title="Play in browser" aria-label="Play ${esc(rom.title)} in browser">▶</button>` : ''}
        ${rom.missing ? '<span class="card-missing">missing</span>' : ''}
        ${rom.dat_status && rom.dat_status !== 'not-in-dat' ? `<span class="badge-dat ${rom.dat_status === 'verified' ? '' : rom.dat_status}" title="DAT: ${rom.dat_status}">${rom.dat_status}</span>` : ''}
        ${rom.keep_override === 1 ? `<span class="card-lock" title="Locked: protected from deletion" aria-label="Locked">${ICON.keepOn}</span>` : ''}
        <button type="button" class="card-fav ${rom.favorite ? 'on' : ''}" data-fav="${rom.id}" tabindex="-1" title="${rom.favorite ? 'Remove from favourites' : 'Add to favourites'}" aria-label="Favourite">${rom.favorite ? ICON.starFill : ICON.star}</button>
        <button type="button" class="card-hide" data-hide="${rom.id}" tabindex="-1" title="${rom.hidden ? 'Unhide' : (authState.user?.role === 'admin' ? 'Hide (members will not see it either)' : 'Hide from your view')}" aria-label="${rom.hidden ? 'Unhide' : 'Hide'}">${rom.hidden ? ICON.eye : ICON.eyeOff}</button>
        ${physical.hasCase(rom.platform) ? `<button type="button" class="card-casebtn" data-case="${rom.id}" tabindex="-1" title="Show the case: open it, turn it over, read the manual" aria-label="${esc(t('Show the case of {title}', { title: rom.title }))}"><span class="case-ico"></span></button>` : ''}
        ${rom.hidden ? '<span class="card-hidden-veil">hidden</span>' : ''}
      </div>
      <div class="card-title">${esc(rom.title)}</div>
      <div class="card-sub">
        ${rom.release_year ? `<span>${esc(rom.release_year)}</span>` : ''}
        ${rom.region ? `<span>·</span><span>${esc(rom.region)}</span>` : ''}
        ${rom.multidisc ? '<span class="card-md" title="Part of a multi-disc set: Play on this PC cannot start it, but it can be downloaded" aria-label="Multi-disc set">DISC SET</span>' : ''}
      </div>
    </div>
  `;
}

async function loadLibrary() {
  saveNav();
  // Orphan-only and unmatched-only modes from the Database tools buttons take
  // over the grid without touching the user's filters — deliberate detours, so
  // normal browsing state is preserved underneath.
  const orphanOnly = state.orphan === true;
  const lockedOnly = state.locked === true && authState.user?.role === 'admin';
  const unmatchedOnly = state.unmatched === true;
  const grid = $('#grid');
  if (!grid.dataset.primed) {
    grid.innerHTML = Array.from({ length: 12 }, () => '<div class="skel skel-card"></div>').join('');
  }

  // The ticker, Continue playing and Recently added live on Home (loadHome), not above the grid.
  if (state.platform === 'all') state.extraPlatforms = [];

  const PAGE = 200; // server caps at 500; further pages load on scroll (see below)
  const params = new URLSearchParams({ sort: state.sort, limit: String(PAGE) });
  if (state.q && !orphanOnly && !unmatchedOnly) params.set('q', state.q);
  if (state.platform !== 'all' && !orphanOnly && !unmatchedOnly) params.set('platform', [state.platform, ...(state.extraPlatforms || [])].join(','));
  if (state.tag) params.set('tag', state.tag);
  if (state.genre) params.set('genre', state.genre);
  if (state.favorite) params.set('favorite', '1');
  if (authState.user?.play_only) params.set('playable', '1'); // a play-only account only ever sees games it can play
  if (state.source && !orphanOnly && !unmatchedOnly) params.set('source', state.source);
  if (state.missing) params.set('missing', '1');
  if (state.datStatus) params.set('dat_status', state.datStatus);
  if (state.incl && !orphanOnly && !unmatchedOnly && !state.system && !state.hidden) { params.set('hidden', 'all'); if (state.incl === 'all') params.set('system', 'all'); }
  if (state.cover) params.set('cover', state.cover === 'none' ? '0' : '1');
  if (state.desc) params.set('desc', '0');
  if (state.age && authState.user?.role === 'admin') params.set('age', state.age);
  if (state.matched) params.set('matched', state.matched === 'yes' ? '1' : '0');
  if (unmatchedOnly) { params.set('unmatched', 'only'); params.set('hidden', 'all'); }
  else if (orphanOnly) { params.set('orphan', 'only'); params.set('hidden', 'all'); }
  else if (lockedOnly) { params.set('locked', '1'); params.set('hidden', 'all'); params.set('system', 'all'); }
  else if (state.system) params.set('system', 'only');
  else if (state.hidden) params.set('hidden', 'only');

  // Remember the active query (minus paging) so Select all can walk the whole result set.
  state.libQuery = new URLSearchParams(params);
  state.libQuery.delete('limit'); state.libQuery.delete('offset');
  // A-Z jump: when a letter was picked for exactly this list, the grid starts at that letter's first game (one request, no scrolling through
  // everything before it). Any other change of search, filter or sort puts the list back at its beginning.
  if (state.azFor !== state.libQuery.toString() + '|' + state.sort) state.azOffset = 0;
  const azBase = state.azOffset || 0;
  if (azBase) params.set('offset', String(azBase));

  // Same filters as the last render (hide, refresh, favourite…): keep the reader's place by reloading
  // as many tiles as were showing and restoring the scroll position afterwards.
  const libKey = state.libQuery.toString() + '|' + azBase;
  const keepPlace = grid.dataset.primed && state.libKey === libKey && (state.libLoadedCount?.() || 0) > 0;
  const wantLoaded = keepPlace ? state.libLoadedCount() : 0;
  state.libKey = libKey;

  // Several loads can be on their way at once (opening the Library starts one, a filter another), and a big list can answer after a small
  // one asked for later. Only the newest may draw, or the grid shows a list that no longer matches the filters.
  const request = (state.libRequest = (state.libRequest || 0) + 1);
  let data;
  try {
    if (keepPlace) {
      // Every block that was showing is fetched before the grid is touched (the server gives 500 at most per request), so the view never passes
      // through a shorter list on its way back to where the reader was.
      const wanted = Math.max(PAGE, wantLoaded);
      const pages = await Promise.all(Array.from({ length: Math.ceil(wanted / 500) }, (_, i) => {
        const page = new URLSearchParams(params);
        page.set('limit', String(Math.min(500, wanted - i * 500)));
        page.set('offset', String(azBase + i * 500));
        return api(`/roms?${page}`);
      }));
      data = { total: pages[0].total, items: pages.flatMap((p) => p.items) };
    } else data = await api(`/roms?${params}`);
    if (request !== state.libRequest) return;
  } catch (err) {
    if (request !== state.libRequest) return;
    grid.innerHTML = '';
    toast(err.message, true);
    return;
  }

  const keepTop = keepPlace ? grid.scrollTop : 0;
  if (!keepPlace) grid.scrollTop = 0;
  grid.dataset.primed = '1';
  grid.className = `grid ${state.density === 'compact' ? 'compact' : ''}${state.selectMode ? ' selecting' : ''}`;
  if (keepPlace) {
    reconcileTiles(grid, data.items);
    grid.scrollTop = keepTop;
  } else {
    const htmls = data.items.map(cardHtml);
    grid.innerHTML = htmls.join('');
    $$('.card', grid).forEach((card, i) => { card.tileHtml = htmls[i]; });
    // Grid interactions are wired per id, so factor the binding out: both the
    // main grid and the recent row reuse it for identical tile behaviour.
    bindCards(grid);
  }
  state.libDrawn = request;

  // Infinite scroll: the old fixed 400-tile request silently hid everything past it.
  // A full-width sentinel at the end loads the next page when it scrolls into view.
  const token = (state.libToken = (state.libToken || 0) + 1);
  state.libObserver?.disconnect();
  state.libObserver = null;
  state.libLoadMore = null;
  state.libRecheck = null;
  let loaded = data.items.length;
  state.libTotal = data.total;
  state.libLoadedCount = () => loaded;
  state.libDrop = (n) => { loaded -= n; state.libTotal -= n; };   // tiles taken out in place: the next block starts that much earlier
  if (azBase + loaded < data.total) {
    const sentinel = document.createElement('div');
    sentinel.style.cssText = 'grid-column:1/-1;height:1px';
    grid.appendChild(sentinel);
    let busy = false;
    let obs = null;
    // Also used by the detail drawer's "next" arrow when it runs off the end of the loaded tiles.
    const loadMore = async () => {
      if (busy || token !== state.libToken) return false;
      busy = true;
      try {
        let more;
        for (;;) {
          await state.gridGate;   // a hide or unhide in progress moves the offset
          const seq = state.gridSeq;
          params.set('offset', String(azBase + loaded));
          more = await api(`/roms?${params}`);
          if (token !== state.libToken) return false; // a newer load replaced this grid
          if (seq === state.gridSeq) break;           // otherwise a tile was hidden while this block was on its way: ask again
        }
        sentinel.before(...more.items.map((rom) => makeTile(cardHtml(rom))));
        loaded += more.items.length;
        syncSelectUI();
        if (!more.items.length || azBase + loaded >= more.total) {
          obs?.disconnect(); sentinel.remove();
          if (state.libLoadMore === loadMore) state.libLoadMore = null;
        }
        return more.items.length > 0;
      } catch (err) { toast(err.message, true); return false; }
      finally { busy = false; }
    };
    obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore();
    }, { root: grid, rootMargin: '0px 0px 600px 0px' }); // root = the scrolling grid, so the look-ahead applies (an implicit root is clipped by the grid and never pre-loads; the pad stalled at the last tile)
    obs.observe(sentinel);
    state.libObserver = obs;
    state.libLoadMore = loadMore;
    // The observer only speaks when the sentinel comes into view, so after tiles are removed it is asked again.
    state.libRecheck = () => { if (sentinel.isConnected) { obs.unobserve(sentinel); obs.observe(sentinel); } };
  }

  paintResultCount(data.total);
  $('#empty').classList.toggle('hidden', data.items.length > 0);

  activeFilterChips();
  syncFilterToggles();
  syncSelectUI();
}

function paintResultCount(total) {
  $('#result-count').textContent = state.locked === true && authState.user?.role === 'admin'
    ? `${total} locked game${total === 1 ? '' : 's'}${state.q ? ` matching “${state.q}”` : ''}`
    : state.orphan
    ? `${total} orphaned ROM${total === 1 ? '' : 's'} (no valid source)`
    : state.unmatched
      ? `${total} unmatched ROM${total === 1 ? '' : 's'} (no provider hit yet)`
      : `${total} ${total === 1 ? 'ROM' : 'ROMs'}${state.q ? ` matching “${state.q}”` : ''}`;
}

/* Changing the grid without redrawing it. Each tile remembers the markup it was made from (tileHtml), so an unchanged game keeps its element
   (and its loaded picture), and the reader's place and focus stay put. */
function makeTile(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const card = tmp.firstElementChild;
  card.tileHtml = html;
  bindCards(tmp);
  return card;
}

const gridCard = (id) => $(`#grid .card[data-rom="${Number(id)}"]`);

/** Where focus goes when these tiles leave: the next one that stays, else the one before. */
function neighbourTile(ids) {
  const cards = $$('#grid .card'), gone = new Set(ids.map(Number)), stays = (c) => !gone.has(Number(c.dataset.rom));
  const at = cards.findIndex((c) => !stays(c));
  return at < 0 ? null : cards.slice(at + 1).find(stays) || cards.slice(0, at).reverse().find(stays) || null;
}

/** Make the grid show exactly `items`, touching only the tiles that differ. */
function reconcileTiles(grid, items) {
  const focused = document.activeElement?.closest?.('#grid .card');
  const focusAt = focused ? $$('.card', grid).indexOf(focused) : -1;
  const old = new Map($$('.card', grid).map((c) => [Number(c.dataset.rom), c]));
  const wanted = new Set(items.map((r) => r.id));
  const skipGone = (el) => { while (el && !wanted.has(Number(el.dataset.rom))) { const next = el.nextElementSibling; el.remove(); el = next; } return el; };
  let at = skipGone(grid.firstElementChild);
  for (const rom of items) {
    const html = cardHtml(rom), had = old.get(rom.id);
    const card = had?.tileHtml === html ? had : makeTile(html);
    if (had && had !== card) { if (had === at) { had.replaceWith(card); at = card; } else had.remove(); }
    if (card === at) at = skipGone(at.nextElementSibling); else grid.insertBefore(card, at);
  }
  while (at) { const next = at.nextElementSibling; at.remove(); at = next; }
  if (focused && !focused.isConnected) {
    const cards = $$('.card', grid);
    (gridCard(focused.dataset.rom) || cards[Math.min(focusAt, cards.length - 1)])?.focus({ preventScroll: true });
  }
}

/** Run a change to some games with the next block of tiles held back until the grid matches again. */
async function gridEdit(change) {
  let done;
  state.gridGate = Promise.all([state.gridGate, new Promise((resolve) => { done = resolve; })]);
  state.gridSeq = (state.gridSeq || 0) + 1;
  try { return await change(); } finally { done(); }
}

/**
 * After a hide or unhide: ask which of these games still belong in the list on screen, take out the ones that do not and redraw the ones that do.
 * Anything this cannot be sure of (a game that is not among the loaded tiles, a list still on its way) reloads the list instead.
 */
async function updateTiles(ids) {
  ids = [...new Set(ids.map(Number))];
  const request = state.libRequest;
  const sure = () => request === state.libRequest && state.libDrawn === request && ids.every(gridCard);
  if (!ids.length || ids.length > 500 || !sure()) return loadLibrary();
  const params = new URLSearchParams(state.libQuery);
  params.set('ids', ids.join(','));
  params.set('limit', '500');
  let data;
  try { data = await api(`/roms?${params}`); } catch { return loadLibrary(); }
  if (!sure()) return loadLibrary();

  const still = new Map(data.items.map((r) => [r.id, r]));
  const gone = ids.filter((id) => !still.has(id));
  const active = document.activeElement;
  const moveFocus = gone.length && (!active || active === document.body || $('#drawer')?.contains(active) || gone.some((id) => gridCard(id).contains(active)));
  const next = moveFocus ? neighbourTile(gone) : null;
  const top = $('#grid').scrollTop;
  for (const [id, rom] of still) {
    const card = gridCard(id), html = cardHtml(rom);
    if (card.tileHtml === html) continue;
    const fresh = makeTile(html), had = card.contains(document.activeElement);
    card.replaceWith(fresh);
    if (had) fresh.focus({ preventScroll: true });
  }
  for (const id of gone) { gridCard(id).remove(); state.selected.delete(id); }
  if (gone.length === 1) $('#grid').scrollTop = top;   // for more, the browser's own scroll anchoring holds the tiles being read
  next?.focus({ preventScroll: true });
  state.libDrop(gone.length);
  paintResultCount(state.libTotal);
  $('#empty').classList.toggle('hidden', Boolean($('#grid .card')) || state.libTotal > 0);
  syncSelectUI();
  state.libRecheck?.();
}

/**
 * Overview banner (library home only): games, platforms, my favourites, total
 * downloads, most-downloaded game (system-wide), and an emulator-update alert,
 * shown ONE AT A TIME in a bordered rounded box that rolls up every few
 * seconds. Favourites/downloads are per-user; most-downloaded is system-wide.
 * The alert names no build — just a nudge to the Emulators view.
 */
let emuUpdatesCache = null;
let overviewTimer = null;

async function renderOverview() {
  const box = $('#lib-overview');
  if (!box) return;
  const stats = await api('/stats');
  const lib = stats.library || {};
  const mine = stats.mine || { favorites: 0 };
  const top = stats.topDownloaded || null;

  // Modern has its own Home page and ticker in the top bar: this Classic Home is never shown there.
  if (document.body.classList.contains('ui-modern')) { clearInterval(overviewTimer); box.innerHTML = ''; box.classList.add('hidden'); paintRecentRow(stats); return; }

  let emuAlert = '';
  try {
    if (!emuUpdatesCache) emuUpdatesCache = api('/emulators/updates').catch(() => ({ updates: [] }));
    const { updates = [] } = await emuUpdatesCache;
    if (updates.length) {
      const n = updates.length;
      const newer = updates.filter((u) => u.kind === 'newer').length;
      emuAlert = `
        <button class="overview-card" data-slide data-view="emulators" title="Head to Emulators to see which builds">
          <span class="ov-ico">🎮</span>
          <span>${t(n === 1 ? '{count} emulator update' : '{count} emulator updates', { count: `<b>${n}</b>` })}${newer ? ` · <span class="ov-sub">${t('{count} newer than vault', { count: newer })}</span>` : ''}</span>
        </button>`;
    }
  } catch { /* GitHub flakiness never breaks the library home */ }

  // Every slide uses the SAME structure/style (the "my favourites" one):
  // icon + bold number + plain label. No per-slide colours or badges.
  const slides = [
    `<div class="overview-card" data-slide><span class="ov-ico">🕹</span><span>${t('{count} games in total', { count: `<b>${lib.roms || 0}</b>` })}</span></div>`,
    `<div class="overview-card" data-slide><span class="ov-ico">▦</span><span>${t('{count} platforms in total', { count: `<b>${lib.platforms || 0}</b>` })}</span></div>`,
    `<button class="overview-card" data-slide data-ov-favs title="Show my favourites"><span class="ov-ico">★</span><span>${t('{count} my favourites', { count: `<b>${mine.favorites || 0}</b>` })}</span></button>`,
    top ? `<button class="overview-card" data-slide data-open-rom="${top.id}" title="Most downloaded game — open it"><span class="ov-ico">⤓</span><span><b>${Number(top.dl_count).toLocaleString()}×</b> ${esc(top.title)} <span class="ov-sub">(${esc(top.platform_short)})</span></span></button>` : '',
    emuAlert
  ].filter(Boolean);

  // One-at-a-time: show only the first slide, then rotate the rest under it.
  box.innerHTML = `
    <div class="overview-trackbox">
      <div class="overview-track" id="ov-track">
        ${slides.join('')}
      </div>
    </div>`;
  box.classList.remove('hidden');

  // Wire slide actions (favs / most-downloaded / emulators nudge).
  $('[data-ov-favs]', box)?.addEventListener('click', () => {
    state.platform = 'all'; state.q = '';
    $('#search').value = '';
    state.favorite = true;
    loadPlatforms(); loadLibrary();
  });
  $('[data-open-rom]', box)?.addEventListener('click', () => openDetail(Number($('[data-open-rom]', box).dataset.openRom)));
  $('[data-view="emulators"]', box)?.addEventListener('click', () => setView('emulators'));

  // Rolling rotation: translate the track up by one slide-height per step and
  // loop. The frame box clips to a single slide (height 40px in styles.css —
  // keep SLIDE_H in sync with that box height).
  const track = $('#ov-track');
  // Measured, not hard-coded: the root font size is fluid (rem), so the slide
  // height changes with the window.
  const cards = $$('.overview-card', track);
  clearInterval(overviewTimer);
  if (cards.length > 1) {
    let i = 0;
    overviewTimer = setInterval(() => {
      i = (i + 1) % cards.length;
      track.style.transform = `translateY(-${i * (cards[0].offsetHeight + parseFloat(getComputedStyle(cards[0]).marginBottom || 0))}px)`;
    }, 3500);
  }

  paintRecentRow(stats);
}

/** The recent-12 row: same tiles as the grid, same behaviour via bindCards. */
function paintRecentRow(stats) {
  const recent = stats.recent || [];
  const wrap = $('#lib-recent-wrap');
  const row = $('#recent-row');
  if (wrap && row) {
    if (!recent.length) wrap.classList.add('hidden');
    else {
      wrap.classList.remove('hidden');
      row.innerHTML = recent.map(cardHtml).join('');
      bindCards(row);
    }
  }
}

/* Collapsible home rows. The open/closed choice is remembered per browser. */
const STRIP_KEY = 'gamesauce_strips';
function stripState(shortWindowDefault = true) {
  let st = {};
  try { st = JSON.parse(localStorage.getItem(STRIP_KEY) || '{}'); } catch { /* ignore */ }
  // Until the user chooses, start collapsed on short windows so the main grid keeps its room.
  if (shortWindowDefault && window.innerHeight < 860) for (const k of ['played', 'recent']) if (!st[k]) st[k] = 'closed';
  return st;
}
// `scope` limits it to one container; on Modern Home there is no grid below to save room for, so a short window does not collapse them.
function applyStrips(scope = document, shortWindowDefault = true) {
  const st = stripState(shortWindowDefault);
  $$('.strip', scope).forEach((el) => {
    const closed = st[el.dataset.strip] === 'closed';
    el.classList.toggle('collapsed', closed);
    $('[data-strip-toggle]', el)?.setAttribute('aria-expanded', closed ? 'false' : 'true');
  });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-strip-toggle]');
  if (!b) return;
  const onModernHome = Boolean(b.closest('.modern-home, #view-home'));   // either Home page: no grid below to save room for
  const st = stripState(!onModernHome);
  const key = b.dataset.stripToggle;
  st[key] = st[key] === 'closed' ? 'open' : 'closed';
  try { localStorage.setItem(STRIP_KEY, JSON.stringify(st)); } catch { /* private mode: still toggles for this page */ }
  applyStrips();
  if (onModernHome) applyStrips(b.closest('.modern-home, #view-home'), false);
});
applyStrips();

/** Classic's Home page: the ticker, then Continue playing and Recently added, one under the other. */
/** Under the two rows of Home, for admins only: games whose file is gone from its folder. (The server only counts them for an admin.) */
function paintHomeNotice(host, stats) {
  if (!host) return;
  const admin = authState.user?.role === 'admin' && !authState.user?.play_only;
  const missing = admin ? Number(stats?.library?.missing || 0) : 0;
  host.classList.toggle('hidden', !missing);
  host.innerHTML = missing ? `<div class="home-notice"><span class="pill warn">${missing.toLocaleString()}</span>
    <span class="home-notice-text"><b>Missing files</b> <span class="hint">These games' files are no longer in their folders.</span></span>
    <button type="button" class="btn btn-sm" data-open-missing title="Show the games whose file is gone from its folder">Show missing</button></div>` : '';
}

async function loadHome() {
  applyStrips($('#view-home'), false);   // there is no grid below to save room for, so a short window does not fold them away
  mountReels($('#home-reels'));
  await Promise.all([renderOverview().catch(() => {}), renderPlayedRow(), api('/stats').then((st) => paintHomeNotice($('#home-notices'), st)).catch(() => {})]);
  const any = ['#lib-played-wrap', '#lib-recent-wrap'].some((s) => $(s) && !$(s).classList.contains('hidden'));
  $('#home-empty')?.classList.toggle('hidden', any);
}

/** "Continue playing": this user's recently played games, newest first. */
async function renderPlayedRow() {
  const wrap = $('#lib-played-wrap');
  const row = $('#played-row');
  if (!wrap || !row) return;
  try {
    const { items } = await api('/roms/recently-played?limit=12');
    if (!items.length) { wrap.classList.add('hidden'); row.innerHTML = ''; return; }
    wrap.classList.remove('hidden');
    row.innerHTML = items.map(cardHtml).join('');
    bindCards(row);
  } catch { wrap.classList.add('hidden'); /* decorative: never break the home page */ }
}

/** The case of a Library game, brought out from its tile (public/physical.js, popCase): the cover, and the spine, disc, back and manual the importer kept for it. There is no shelf here. */
async function openRomCase(id, card) {
  try {
    const rom = await api(`/roms/${id}`);
    const file = (k) => (rom.files || []).find((f) => f.kind === k);
    const m = file('manual');
    let ar = 0;
    if (rom.cover_url) ar = await new Promise((done) => { const im = new Image(); im.onload = () => done(im.naturalHeight ? im.naturalWidth / im.naturalHeight : 0); im.onerror = () => done(0); im.src = rom.cover_url; });
    physical.popCase({
      id: rom.id, title: rom.title, platform: rom.platform, cover_url: rom.cover_url, cover_ar: ar,
      spine_url: file('spine')?.url || '', disc_url: file('disc')?.url || '', back_url: file('back')?.url || '',
      has_manual: Boolean(m), manual: m ? { kind: 'file', url: m.url, name: m.name, type: m.type } : null
    }, card.querySelector('.card-cover')?.getBoundingClientRect() || card.getBoundingClientRect(), { lib: true });
  } catch (err) { toast(err.message, true); }
}

/** Shared tile wiring for the main grid and the recent row. */
function bindCards(root) {
  $$('.card', root).forEach((card) => card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      state.navSnap = null; state.nav = { el: card.closest('#grid, #recent-row, #played-row, .browse-only') || root };
      openDetail(Number(card.dataset.rom));
    }
  }));

  $$('.card', root).forEach((card) => card.addEventListener('click', (e) => {
    const id = Number(card.dataset.rom);
    // The recent row is browse-only: no bulk-select checkboxes there.
    const inRecent = root.id === 'recent-row' || root.id === 'played-row' || root.classList.contains('browse-only');   // Home's rows and its search results: browse-only
    // In select mode a tile tap toggles selection instead of opening detail.
    const selectBox = e.target.closest('[data-select]');
    if ((state.selectMode || selectBox) && !inRecent) {
      e.stopPropagation();
      toggleSelect(id);
      return;
    }
    const play = e.target.closest('[data-play]');
    if (play) {
      e.stopPropagation();
      // Fullscreen must be requested inside the click gesture, so open the
      // overlay first; openPlayer needs the full row (platform name etc.).
      api(`/roms/${id}`).then(openPlayer).catch((err) => toast(err.message, true));
      return;
    }
    const showcase = e.target.closest('[data-case]');
    if (showcase) { e.stopPropagation(); openRomCase(Number(showcase.dataset.case), card); return; }
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      e.stopPropagation();
      toggleFavorite(Number(fav.dataset.fav), fav);
      return;
    }
    const hide = e.target.closest('[data-hide]');
    if (hide) {
      e.stopPropagation();
      toggleHidden(Number(hide.dataset.hide));
      return;
    }
    const openBtn = e.target.closest('[data-open-rom]');
    if (openBtn) return; // handled by its own listener, don't double-open
    // Prev/next walks the list this tile lives in (main grid or the recently-added row).
    state.navSnap = null; state.nav = { el: card.closest('#grid, #recent-row, #played-row, .browse-only') || root };
    openDetail(id);
  }));

  // Most-downloaded overview tile carries its own id (it lives outside .card).
  $$('[data-open-rom]', root).forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    state.navSnap = null; state.nav = null;
    openDetail(Number(btn.dataset.openRom));
  }));
}

/* ─────────────────────────── in-browser play (EmulatorJS) ─────────────────────────── */

/**
 * Optional extra: stream the ROM to the browser and run it in EmulatorJS
 * (libretro cores as WebAssembly). Only offered for BIOS-free platforms.
 *
 * Architecture notes (both learned the hard way):
 *  - EJS_core is the SYSTEM id ('segaMD', 'nes', …), not a core filename.
 *  - EJS_gameUrl must end in the real filename: EmulatorJS sniffs the system
 *    from the URL extension.
 *  - The player lives in a same-origin IFRAME (ejs-player.html), not the main
 *    page. Upstream cannot unload a WASM instance without a page reload, so
 *    closing the overlay only has to drop the frame: the emulator, its audio
 *    context and its cores die with it. No ghost audio, no stale globals.
 *    That page is ours and looks after the saves; the emulator itself (code from
 *    another website) runs one frame further in, cut off from the session
 *    (ejs-frame.html).
 *  - 'latest' CDN channel, not 'stable': carries the upstream gamepad-index
 *    fix (Chrome/Brave leaving slot 0 empty broke all pad input on stable).
 */
let playerFrame = null;

/* Per-user save states + battery saves (stored server-side, scoped to the
 * signed-in user). Shown in the ROM drawer for browser-playable games. */
async function renderSavesSection(rom, drawer) {
  let items = [];
  try { items = (await api(`/roms/${rom.id}/saves`)).items; } catch { return; }
  if (state.openRomId !== rom.id) return;
  const host = document.createElement('div');
  host.className = 'saves-section';
  const fmt = (t) => new Date(t.replace(' ', 'T') + 'Z').toLocaleString();
  host.innerHTML = `
    <div class="section-label">My saves (browser play)</div>
    ${items.length ? items.map((s) => `
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:6px">
        ${s.has_screenshot ? `<img alt="" style="width:64px;height:48px;object-fit:cover;border-radius:4px" src="/api/roms/${rom.id}/saves/${s.id}/screenshot">` : '<div style="width:64px;height:48px;background:#000;border-radius:4px"></div>'}
        <div style="flex:1;font-size:12.5px"><b>${s.kind === 'battery' ? 'In-game save' : 'Save state'}</b><br><span class="note">${esc(fmt(s.updated_at))} · ${Math.round(s.size_bytes / 1024)} KB${s.core ? ` · ${esc(s.core)}` : ''}</span></div>
        <button class="btn btn-sm" data-save-del="${s.id}">Delete</button>
      </div>`).join('') : '<div class="side-empty">No saves yet — use Save state inside the player.</div>'}`;
  const anchor = $('.detail-actions', drawer);
  // In Modern the action icons live inside the header block (.detail-hero); the saves go after the title that follows it, not inside the header.
  const hero = anchor?.closest('.detail-hero');
  if (hero) (hero.nextElementSibling || hero).insertAdjacentElement(hero.nextElementSibling ? 'afterend' : 'afterend', host);
  else anchor?.insertAdjacentElement('afterend', host);
  $$('[data-save-del]', host).forEach((b) => b.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this save?', body: 'This cannot be undone.', okLabel: 'Delete', danger: true });
    if (!ok) return;
    await api(`/roms/${rom.id}/saves/${b.dataset.saveDel}`, { method: 'DELETE' });
    host.remove();
    renderSavesSection(rom, drawer);
  }));
}
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.data?.type !== 'saves-changed') return;
  if (state.openRomId === e.data.rom) {
    const d = $('#drawer');
    $('.saves-section', d)?.remove();
    api(`/roms/${e.data.rom}`).then((r) => renderSavesSection(r, d)).catch(() => {});
  }
});

function closePlayer() {
  // Dropping the frame is the whole teardown: WASM memory, the audio
  // context, the polling loop and the loader globals live inside it.
  // innerHTML='' alone leaves the frame alive — that was the ghost audio.
  if (playerFrame) {
    try { playerFrame.src = 'about:blank'; } catch { /* already gone */ }
    playerFrame.remove();
    playerFrame = null;
  }
  const host = $('#player-game');
  if (host) host.innerHTML = '';
  $('#player-scrim')?.classList.add('hidden');
  if (document.fullscreenElement && document.fullscreenElement === $('#player-scrim')) document.exitFullscreen?.().catch(() => {});   // only the player's own full screen: Big Screen underneath keeps its
  // The game just played moves to the front of "Continue playing".
  if (state.view === 'home') renderPlayedRow?.();
}

async function openPlayer(rom) {
  if (!rom.playable) {
    toast('In-browser play is not available for this platform — use a vault emulator instead', true);
    return;
  }
  const scrim = $('#player-scrim');
  scrim?.classList.remove('hidden');
  // Real fullscreen needs a user gesture; the Play click that got us here is
  // one, so ask now (before any await). Refusal is fine: the overlay already
  // fills the window via CSS.
  // (Not on Linux: the web view there can stop the whole app when a page goes fullscreen; the overlay fills the window anyway.)
  const linuxView = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
  try { if (!linuxView) scrim?.requestFullscreen?.().catch(() => {}); } catch { /* unsupported */ }
  $('#player-title').textContent = `${rom.title} — ${rom.platform_name}`;
  // MAME runs on an old browser core: be upfront that some games won't start.
  const hint = $('#player-hint');
  if (hint) {
    hint.dataset.base ??= hint.innerHTML;
    hint.innerHTML = '<b>Controller:</b> hold <b>Select + Start</b> for a second to close the game. ' + (rom.platform === 'mame' ? '<b>Best effort:</b> browser MAME uses an old core, so some games may not start (a RetroArch menu appears instead) — use desktop MAME for those. ' : '') + hint.dataset.base;
  }
  const host = $('#player-game');
  host.innerHTML = '<div class="side-empty">Loading emulator…</div>';

  // Same-origin iframe: the ROM fetch inside carries the session cookie, so
  // no token in any URL and nothing to leak. Wait for load before clearing
  // the placeholder so a blocked frame still shows a useful message.
  const frame = document.createElement('iframe');
  frame.title = `Play ${rom.title} in browser`;
  frame.allow = 'gamepad *; fullscreen *; autoplay *; screen-wake-lock *';   // passed on to the player's own isolated emulator frame
  frame.style.cssText = 'border:0;width:100%;min-height:0;height:100%;background:#000;border-radius:8px';
  const params = new URLSearchParams({
    id: String(rom.id),
    rom: `/api/roms/${rom.id}/play/${encodeURIComponent(rom.filename)}`,
    title: rom.title,
    core: rom.playable_core || rom.playable
  });
  frame.src = `/ejs-player.html?${params}`;
  playerFrame = frame;

  await new Promise((resolve) => {
    const done = () => { frame.removeEventListener('load', done); resolve(); };
    frame.addEventListener('load', done);
    // A blocked frame (offline CDN aside — the frame itself is same-origin)
    // still resolves: the loader inside reports its own errors.
    setTimeout(resolve, 5000);
  });
  if (playerFrame !== frame) return; // user closed while loading
  host.innerHTML = '';
  host.appendChild(frame);
}

$('#player-close')?.addEventListener('click', closePlayer);
$('#player-scrim')?.addEventListener('click', (e) => {
  if (e.target.id === 'player-scrim') closePlayer();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#player-scrim')?.classList.contains('hidden')) closePlayer();
});

/* Page Up / Page Down / Home / End. The page itself never scrolls here (the games grid and each view scroll inside it), and a browser
   only sends those keys to a panel that has been clicked. So scroll the panel under the pointer, else the one you are looking at. */
let lastPointer = { x: -1, y: -1 };
document.addEventListener('pointermove', (e) => { lastPointer = { x: e.clientX, y: e.clientY }; }, { passive: true });
function keyScroller() {
  const canScroll = (el) => { const o = getComputedStyle(el).overflowY; return (o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight + 1; };
  const up = (el) => { for (; el && el !== document.body; el = el.parentElement) if (canScroll(el)) return el; return null; };
  const under = lastPointer.x >= 0 ? document.elementFromPoint(lastPointer.x, lastPointer.y) : null;
  const hit = up(under);
  if (hit) return hit;
  if (!$('#drawer')?.classList.contains('hidden') && !document.body.classList.contains('details-pinned') ) return up($('#drawer-body')) || $('#drawer');
  const view = $$('.view').find((v) => !v.classList.contains('hidden'));
  if (!view) return null;
  if (view.id === 'view-library') return canScroll($('#grid')) ? $('#grid') : (canScroll(view) ? view : null);
  if (view.id === 'view-digital') return canScroll($('#dg-grid')) ? $('#dg-grid') : (canScroll(view) ? view : null);
  return up(view.firstElementChild) && canScroll(view) ? view : (canScroll(view) ? view : null);
}
document.addEventListener('keydown', (e) => {
  if (!['PageDown', 'PageUp', 'Home', 'End'].includes(e.key)) return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (!$('#player-scrim')?.classList.contains('hidden')) return; // a game is running: the keys belong to it
  if ($('.modal-scrim:not(.hidden)')) return;
  if (!$('#auth-screen')?.classList.contains('hidden')) return;
  const el = keyScroller();
  if (!el) return;
  e.preventDefault();
  const page = Math.max(80, el.clientHeight * 0.9);
  if (e.key === 'Home') el.scrollTo({ top: 0, behavior: 'smooth' });
  else if (e.key === 'End') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  else el.scrollBy({ top: e.key === 'PageDown' ? page : -page, behavior: 'smooth' });
});

/* ─────────────────────────── scan progress bar ─────────────────────────── */

let scanPollTimer = null, scanItems = [];
const scansAsked = new Map();   // the scans this page has asked for and not heard back from (a source id, or 'all') → has the server reported them yet
const PHASE_LABEL = { finding: 'Finding files…', importing: 'Importing', enriching: 'Fetching metadata', done: 'Finishing…' };

/** Call before asking for a scan; call what it returns once the answer (or the error) is in. */
function beginScan(id) {
  const asked = { seen: false };
  scansAsked.set(id, asked);
  startScanPolling();
  return () => { if (scansAsked.get(id) === asked) scansAsked.delete(id); renderScanProgress(scanItems); };
}

function drawScanBar(el, p, heading = '') {
  if (!p) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  // Drawn once and then only updated, so the moving bar does not start again at every answer.
  if (!el.firstElementChild) el.innerHTML = '<div class="scan-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="scan-meta" role="status"></div>';
  el.classList.remove('hidden');
  const pct = p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
  const [bar, meta] = el.children;
  const unknown = p.phase === 'finding';
  bar.classList.toggle('is-unknown', unknown);
  if (unknown) bar.removeAttribute('aria-valuenow'); else bar.setAttribute('aria-valuenow', pct);
  bar.firstElementChild.style.width = unknown ? '' : `${pct}%`;
  const f = p.folder;
  meta.innerHTML = `
    ${heading ? `<span class="scan-file" translate="no"><b>${esc(heading)}</b></span>` : ''}
    <b>${esc(t(PHASE_LABEL[p.phase] || p.phase))}</b>
    ${p.total ? `<span>${p.done} / ${p.total} (${pct}%)</span>` : ''}
    ${p.phase === 'importing' || p.phase === 'enriching' ? `<span>${p.added || 0} added</span><span>${p.skipped || 0} unchanged</span>` : ''}
    ${p.failed ? `<span style="color:var(--warn)">${p.failed} failed</span>` : ''}
    ${f ? `<span class="scan-file" translate="no" title="${esc(f.path)}">${esc(t('Folder {n} of {count}: {path}', { n: f.index, count: f.count, path: f.path }))}${p.phase === 'importing' && f.count > 1 ? ` · ${esc(f.done)} / ${esc(f.total)}` : ''}</span>` : ''}
    ${p.file && p.phase === 'importing' ? `<span class="scan-file" translate="no">${esc(p.file)}</span>` : ''}`;
}

/** A folder's own bar, inside its box on the Sources page: drawn once, then only updated. */
function drawFolderBar(el, s) {
  if (!s) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  if (!el.firstElementChild) el.innerHTML = '<div class="scan-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="scan-meta" role="status"></div>';
  el.classList.remove('hidden');
  const pct = s.total ? Math.min(100, Math.round((s.done / s.total) * 100)) : s.complete ? 100 : 0;
  const [bar, meta] = el.children;
  bar.classList.toggle('is-unknown', Boolean(s.unknown));
  if (s.unknown) bar.removeAttribute('aria-valuenow'); else bar.setAttribute('aria-valuenow', pct);
  bar.firstElementChild.style.width = s.unknown ? '' : `${pct}%`;
  const c = s.counts;
  meta.innerHTML = `
    <b>${esc(s.label)}</b>
    ${s.total ? `<span>${s.done} / ${s.total} (${pct}%)</span>` : ''}
    ${c ? `<span>${c.added || 0} added</span><span>${c.skipped || 0} unchanged</span>${c.failed ? `<span style="color:var(--warn)">${c.failed} failed</span>` : ''}` : ''}
    ${s.file ? `<span class="scan-file" translate="no">${esc(s.file)}</span>` : ''}`;
}

/**
 * One source's scan: a bar in each of its folders' boxes, for that folder's own files. Fetching metadata is for the source as a whole, so with
 * several folders it is shown under them; with one folder it stays in that folder's box.
 */
function drawSourceScan(under, p) {
  const rows = $$('[data-root]', under.closest('.source-card'));
  const whole = p && (p.phase === 'enriching' || p.phase === 'done');
  const known = p?.folders || [];
  rows.forEach((row, i) => {
    const el = $('.folder-scan', row), f = known.find((x) => x.given.includes(row.dataset.root));
    if (!p || row.classList.contains('is-gone')) return drawFolderBar(el, null);
    if (whole && rows.length === 1) return drawFolderBar(el, { label: t(PHASE_LABEL[p.phase]), done: p.done, total: p.total, complete: p.phase === 'done' });
    if (whole) return drawFolderBar(el, f ? { label: t('Scanned'), done: f.total, total: f.total, complete: true } : null);
    if (p.phase === 'finding') {
      if (f && p.folder?.path === f.path) return drawFolderBar(el, { label: t(PHASE_LABEL.finding), unknown: true });
      if (!known.length && i === 0) return drawFolderBar(el, { label: t(PHASE_LABEL.finding), unknown: true });   // asked for, nothing reported yet
      return drawFolderBar(el, { label: t('Waiting') });
    }
    if (!f) return drawFolderBar(el, null);   // the same folder listed twice, or added while the scan ran
    if (f.done >= f.total) return drawFolderBar(el, { label: t('Scanned'), done: f.done, total: f.total, complete: true });
    if (p.folder?.path === f.path) return drawFolderBar(el, { label: t(PHASE_LABEL.importing), done: f.done, total: f.total, counts: f, file: p.file });
    return drawFolderBar(el, { label: t('Waiting'), done: f.done, total: f.total });
  });
  drawScanBar(under, whole && rows.length > 1 ? { ...p, folder: null } : null);
}

function renderScanProgress(items) {
  scanItems = items;
  const byId = new Map(items.map((p) => [p.source_id, p]));
  for (const [id, asked] of scansAsked) if (byId.get(id) && byId.get(id).phase !== 'done') asked.seen = true;
  $$('[data-progress]').forEach((el) => {
    const id = Number(el.dataset.progress);
    const asked = scansAsked.get(id);
    let p = byId.get(id);
    // Asked for but not reported yet (or all that is there is the end of the scan before): say it is starting.
    if (asked && (!p || (p.phase === 'done' && !asked.seen))) p = { phase: 'finding' };
    drawSourceScan(el, p && (asked || p.phase !== 'done') ? p : null);
  });
  // Scan all also reports under its own button: the source being scanned may be further down the list, or folded away.
  const overall = $('#scan-all-progress');
  if (!overall) return;
  const current = items.find((p) => p.run && p.phase !== 'done');
  drawScanBar(overall, current || (scansAsked.has('all') ? { phase: 'finding' } : null),
    current ? t('Source {n} of {count}: {name}', { n: current.run.index, count: current.run.count, name: current.source }) : '');
}

function startScanPolling() {
  if (scanPollTimer) { renderScanProgress(scanItems); return; }
  const tick = async () => {
    let items = scanItems;
    try { items = (await api('/sources/scan/progress')).items || []; } catch { /* transient */ }
    renderScanProgress(items);
    if (!scansAsked.size && !items.some((p) => p.phase !== 'done')) { clearInterval(scanPollTimer); scanPollTimer = null; renderScanProgress([]); }
  };
  scanPollTimer = setInterval(tick, 800);
  renderScanProgress(scanItems);
  tick();
}

/* ─────────────────────────── bulk select + delete ─────────────────────────── */

function toggleSelect(id) {
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  syncSelectUI();
}

function setSelectMode(on) {
  state.selectMode = on;
  if (!on) state.selected.clear();
  syncSelectUI();
  // Re-render so tiles show/hide their checkboxes.
  loadLibrary();
}

function syncSelectUI() {
  const n = state.selected.size;
  const on = state.selectMode;
  $('#bulk-bar')?.classList.toggle('hidden', !on);
  // These two live in the selection bar (not the top row), so the Sort / Fetch / grid controls never move.
  $('#bulk-system-btn')?.classList.toggle('hidden', n === 0 || authState.user?.role !== 'admin');
  $('#bulk-clearmatch-btn')?.classList.toggle('hidden', n === 0 || authState.user?.role !== 'admin');
  $('#bulk-lock-btn')?.classList.toggle('hidden', n === 0 || authState.user?.role !== 'admin');
  $('#bulk-md-btn')?.classList.toggle('hidden', n === 0 || authState.user?.role !== 'admin');
  $('#bulk-rate-btn')?.classList.toggle('hidden', n === 0 || authState.user?.role !== 'admin');
  $$('.bl-label').forEach((l) => { l.textContent = state.locked ? 'Unlock' : 'Lock'; });
  $$('.bs-label').forEach((l) => { l.textContent = state.system ? 'Back to library' : 'Mark as System'; });
  $('#bulk-delete-btn')?.classList.toggle('hidden', n === 0 || authState.user?.role !== 'admin');   // only an admin deletes games
  $('#bulk-hide-btn')?.classList.toggle('hidden', n === 0);
  $$('.bh-label').forEach((l) => { l.textContent = state.hidden ? 'Unhide' : 'Hide'; });
  $('#bulk-addcoll')?.classList.toggle('hidden', n === 0);
  $('#select-toggle')?.classList.toggle('is-active', on);
  const count = $('#bulk-count');
  if (count) count.textContent = t('Selected: {count}', { count: n });
  $$('#grid .card').forEach((card) => {
    const selected = state.selected.has(Number(card.dataset.rom));
    card.classList.toggle('selected', selected);
    const box = card.querySelector('[data-select]');
    if (box) box.setAttribute('aria-checked', selected ? 'true' : 'false');
  });
}

// Clear the metadata match (wrong cover / details) so a game starts fresh. Asks first; nothing on disk is touched.
async function clearMatchFor(ids, { fromDetail = false } = {}) {
  if (!ids.length) return toast('Select some tiles first', true);
  const ok = await confirmDialog({ title: ids.length === 1 ? 'Clear this game\'s match?' : `Clear the match on ${ids.length} games?`,
    body: 'Removes the cover and details a metadata provider gave them (including a wrong match) and goes back to the plain name. A cover you uploaded yourself is kept. Your files are not touched. You can then Fetch metadata or Identify again.', okLabel: 'Clear match' });
  if (!ok) return;
  try {
    const r = await api('/roms/bulk/clear-match', { method: 'POST', body: JSON.stringify({ ids }) });
    toast(t('Matches cleared: {count}', { count: r.cleared }));
    state.selected.clear();
    await Promise.all([loadLibrary(), loadPlatforms()]);
    syncSelectUI();
    if (fromDetail) openDetail(ids[0]);
  } catch (err) { toast(err.message, true); }
}

// Move the selected games to System (BIOS, devices, computers), or back to the library when viewing the System filter.
async function bulkSystemSelected() {
  const ids = [...state.selected];
  if (!ids.length) return toast('Select some tiles first', true);
  const back = !!state.system;
  try {
    await api('/roms/bulk/system', { method: 'POST', body: JSON.stringify({ ids, system: !back }) });
    toast(back ? `${ids.length} game${ids.length === 1 ? '' : 's'} back in the library` : `${ids.length} game${ids.length === 1 ? '' : 's'} marked as System`);
    state.selected.clear();
    await Promise.all([loadLibrary(), loadPlatforms()]);
    syncSelectUI();
  } catch (err) { toast(err.message, true); }
}

// Hide (or, when looking at the Hidden filter, bring back) every selected game. Nothing is deleted.
async function bulkHideSelected() {
  const ids = [...state.selected];
  if (!ids.length) return toast('Select some tiles first', true);
  const unhide = !!state.hidden;
  try {
    await gridEdit(async () => {
      await api('/roms/bulk/hide', { method: 'POST', body: JSON.stringify({ ids, hidden: !unhide }) });
      toast(unhide ? `${ids.length} game${ids.length === 1 ? '' : 's'} back in the library` : `Hid ${ids.length} game${ids.length === 1 ? '' : 's'}`);
      state.selected.clear();
      await Promise.all([updateTiles(ids), loadPlatforms()]);
    });
    syncSelectUI();
  } catch (err) { toast(err.message, true); }
}

async function bulkLockSelected() {
  const ids = [...state.selected];
  if (!ids.length) return toast('Select some tiles first', true);
  const unlock = !!state.locked;
  try {
    const r = await api('/roms/bulk/lock', { method: 'POST', body: JSON.stringify({ ids, locked: !unlock }) });
    toast(unlock ? `Unlocked ${r.changed} game${r.changed === 1 ? '' : 's'}: they can be deleted now` : `Locked ${r.changed} game${r.changed === 1 ? '' : 's'}: protected from deletion`);
    state.selected.clear();
    await Promise.all([loadLibrary(), loadPlatforms()]);
    syncSelectUI();
  } catch (err) { toast(err.message, true); }
}

// Say by hand that the selected games are part of a multi-disc set (the box can say they are not). One game can go back to its file name in its details window.
async function bulkMultiDiscSelected() {
  const ids = [...state.selected];
  if (!ids.length) return toast('Select some tiles first', true);
  const r = await confirmDialog({ title: 'Multi-disc sets', body: `Mark the ${ids.length} selected game${ids.length === 1 ? '' : 's'} as part of a multi-disc set? Play on this PC will not start them and Big Screen leaves them out; they stay in the Library and can be downloaded.`, okLabel: 'Mark as multi-disc', checkLabel: 'Instead: say they are NOT multi-disc sets' });
  if (!r?.ok) return;
  const value = !r.checked;
  try {
    const done = await api('/roms/bulk/multidisc', { method: 'POST', body: JSON.stringify({ ids, value }) });
    toast(`${done.changed} game${done.changed === 1 ? '' : 's'} ${value ? 'marked as multi-disc sets' : 'marked as NOT multi-disc sets'}`);
    state.selected.clear();
    await Promise.all([loadLibrary(), loadPlatforms()]);
    syncSelectUI();
  } catch (err) { toast(err.message, true); }
}

// The admin's age rating for every selected game.
async function bulkRateSelected() {
  const ids = [...state.selected];
  if (!ids.length) return toast('Select some tiles first', true);
  if (!(await rateMany(ids, { api, toast, confirmChoice, confirmDialog }))) return;
  state.selected.clear();
  await loadLibrary();
  syncSelectUI();
}

async function bulkDeleteSelected() {
  const ids = [...state.selected];
  if (!ids.length) return toast('Select some tiles first', true);
  const ok = await confirmDialog({
    title: ids.length === 1 ? 'Delete 1 ROM?' : `Delete ${ids.length} ROMs?`,
    body: 'Removes the catalogue entries. Imported copies in storage/roms go too.\nFiles in your own scanned folders are never touched.',
    okLabel: 'Delete',
    danger: true
  });
  if (!ok) return;
  try {
    let r;
    try { r = await api('/roms/bulk/delete', { method: 'POST', body: JSON.stringify({ ids }) }); }
    catch (err) {
      if (err.status === 409 && err.message.includes('favourites of')) {
        const sure = await confirmDialog({ title: 'Some are favourites', body: `${err.message}\nDelete them anyway?`, okLabel: 'Delete anyway', danger: true });
        if (!sure) return;
        r = await api('/roms/bulk/delete', { method: 'POST', body: JSON.stringify({ ids, confirm_favorites: true }) });
      } else throw err;
    }
    toast(`Deleted ${r.deleted} ROM${r.deleted === 1 ? '' : 's'}${r.protected ? `. ${r.protected} locked game${r.protected === 1 ? ' was' : 's were'} not deleted` : ''}`);
    state.selected.clear();
    setSelectMode(false);
    await Promise.all([loadLibrary(), loadPlatforms()]);
  } catch (err) {
    toast(err.message, true);
  }
}

/** A game just hidden leaves the Home rows (Recently added, Continue playing; Classic and Modern) without waiting for a reload. */
function dropFromHomeRows(id) {
  $$('#mh-recent .card, #mh-played .card, #recent-row .card, #played-row .card').forEach((c) => { if (String(c.dataset.rom) === String(id)) c.remove(); });
}

async function toggleHidden(id) {
  try {
    await gridEdit(async () => {
      const { hidden } = await api(`/roms/${id}/hide`, { method: 'POST' });
      if (hidden) dropFromHomeRows(id);
      toast(hidden ? (authState.user?.role === 'admin' ? 'Hidden (members will not see it either)' : 'Hidden from your view (others still see it)') : 'Back in your library');
      await updateTiles([id]);
    });
    loadPlatforms();
  } catch (err) {
    toast(err.message, true);
  }
}

function syncFilterToggles() {
  $$('[data-toggle]').forEach((btn) => {
    const key = btn.dataset.toggle;
    const on = key === 'favorite' ? state.favorite
      : key === 'hidden' ? state.hidden
      : key === 'system' ? state.system
      : key === 'nocover' ? state.cover === 'none'
      : key === 'orphan' ? state.orphan
      : key === 'locked' ? state.locked
      : key === 'unmatched' ? state.unmatched
      : key === 'unrated' || key === 'converted' ? state.age === key
      : key === 'missing' ? state.missing : false;
    btn.classList.toggle('is-active', Boolean(on));
  });
  syncOrphanToggle();
  syncUnmatchedToggle();
}

// The orphan + unmatched filters are troubleshooting views, not everyday
// filters — keep them tucked away unless there's something to see. But they
// must ALWAYS be discoverable: a user who just imported ROMs with no metadata
// yet may never have tripped the count logic, and asking "where is Needs
// match?" should never depend on a pill that only renders when non-zero.
// So: hidden only while the library stats are still loading (counts
// undefined), visible otherwise.
function syncOrphanToggle() {
  const btn = $('#orphan-toggle');
  if (!btn) return;
  const known = typeof window.__orphanCount === 'number';
  const show = state.orphan || !known || (window.__orphanCount > 0);
  btn.classList.toggle('hidden', !show);
  if (known && !show) btn.title = 'No orphaned ROMs right now — the filter appears when there is something to show';
}

function syncUnmatchedToggle() {
  const btn = document.querySelector('[data-toggle="unmatched"]');
  if (!btn) return;
  const known = typeof window.__unmatchedCount === 'number';
  const show = state.unmatched || !known || (window.__unmatchedCount > 0);
  btn.classList.toggle('hidden', !show);
  if (!show) btn.title = 'Every ROM has a metadata match — the filter appears when something needs matching';
}

$$('[data-toggle]').forEach((btn) => btn.addEventListener('click', () => {
  if (btn.dataset.toggle === 'favorite') state.favorite = !state.favorite;
  else if (btn.dataset.toggle === 'hidden') { state.hidden = !state.hidden; if (state.hidden) state.system = false; }
  else if (btn.dataset.toggle === 'system') { state.system = !state.system; if (state.system) state.hidden = false; }
  else if (btn.dataset.toggle === 'nocover') state.cover = state.cover === 'none' ? null : 'none';
  else if (btn.dataset.toggle === 'unrated' || btn.dataset.toggle === 'converted') state.age = state.age === btn.dataset.toggle ? null : btn.dataset.toggle;
  else if (btn.dataset.toggle === 'orphan') state.orphan = !state.orphan;
  else if (btn.dataset.toggle === 'locked') state.locked = !state.locked;
  else if (btn.dataset.toggle === 'unmatched') state.unmatched = !state.unmatched;
  else if (btn.dataset.toggle === 'missing') { state.missing = !state.missing; if (state.missing) state.hidden = false; }
  if (state.orphan || state.unmatched || state.locked) state.hidden = false;
  if (state.locked && btn.dataset.toggle === 'locked') { state.orphan = false; state.unmatched = false; state.system = false; }
  else if (state.locked && (btn.dataset.toggle === 'orphan' || btn.dataset.toggle === 'unmatched' || btn.dataset.toggle === 'system')) state.locked = false;
  if (state.orphan && state.unmatched) {
    // One troubleshooting lens at a time — the newer click wins.
    if (btn.dataset.toggle === 'orphan') state.unmatched = false;
    else state.orphan = false;
  }
  loadLibrary();
}));

async function toggleFavorite(id, el) {
  try {
    const { favorite } = await api(`/roms/${id}/favorite`, { method: 'POST' });
    const card = el.closest('.card'); if (card) card.tileHtml = null;   // changed by hand: the next reload draws it afresh
    el.classList.toggle('on', Boolean(favorite));
    el.innerHTML = favorite ? ICON.starFill : ICON.star;
    el.title = favorite ? 'Remove from favourites' : 'Add to favourites';
    if (state.favorite) loadLibrary();
  } catch (err) {
    toast(err.message, true);
  }
}

/* ─────────────────────────── detail ─────────────────────────── */

/* Pinned details window: stays open beside the games, with no dark overlay, and clicking another game swaps what it shows.
 * Remembered on this device. */
const pinned = () => localStorage.getItem('gamesauce_pin_details') === '1';
function syncPin() {
  const on = pinned();
  document.body.classList.toggle('details-pinned', on);
  // The grid only makes room while a window is actually open.
  document.body.classList.toggle('details-open', on && !$('#drawer')?.classList.contains('hidden'));
  const b = $('#drawer-pin');
  if (b) { b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); b.title = on ? 'Unpin: the window closes when you click away' : 'Keep this window open beside the games'; }
  // Pinned: no overlay at all, so the games behind stay clickable.
  if (on) $('#scrim')?.classList.add('hidden');
  else if (state.openRomId != null) $('#scrim')?.classList.remove('hidden');
}
$('#drawer-pin')?.addEventListener('click', () => { localStorage.setItem('gamesauce_pin_details', pinned() ? '0' : '1'); syncPin(); });
syncPin();

function closeDrawer() {
  state.detailToken = (state.detailToken || 0) + 1;
  $('#drawer-nav')?.classList.add('hidden');
  $$('.card.nav-current').forEach((c) => c.classList.remove('nav-current'));
  $('#drawer').classList.add('hidden');
  $('#scrim').classList.add('hidden');
  state.openRomId = null; state.openDigital = null; state.openPhysical = null; physical.forgetOpen(); digital.forgetOpen();
  document.body.classList.remove('details-open');
}

/* ── previous / next inside the detail drawer ──
 * The list is whatever the game was opened from: the live tiles of the grid or recent row
 * (state.nav.el, so pages added by scrolling count), or a fixed id list (a collection). */
function navIds() {
  const n = state.nav;
  if (!n) return [];
  if (n.ids) return n.ids;
  return n.el ? [...n.el.querySelectorAll('.card[data-rom]')].map((c) => Number(c.dataset.rom)) : [];
}
// The previous/next bar is pinned to the top of the window by CSS (sticky), so it no longer depends on the genre pills.
function placeDrawerNav() { $('#drawer-nav')?.style.removeProperty('top'); }
window.addEventListener('resize', placeDrawerNav);

function updateDrawerNav(id) {
  const box = $('#drawer-nav');
  if (!box) return;
  let ids = navIds();
  let i = ids.indexOf(id);
  // The list can change under an open game: a match gives it a cover, so it leaves "No cover"; hiding it removes it from the
  // library; unfavouriting leaves Favourites. Keep the list it was opened from, so the previous / next row stays and still works.
  if (i >= 0) state.navSnap = ids.slice();
  else if (state.navSnap && state.navSnap.includes(id)) { state.nav = { ids: state.navSnap }; ids = state.navSnap; i = ids.indexOf(id); }
  const canLoadMore = !!(state.nav?.el && state.nav.el.id === 'grid' && state.libLoadMore);
  box.classList.toggle('hidden', i < 0 || ids.length < 2);
  $('#drawer-prev').disabled = i <= 0;
  $('#drawer-next').disabled = i < 0 || (i >= ids.length - 1 && !canLoadMore);
  const total = state.nav?.el?.id === 'grid' ? (state.libTotal || ids.length) : ids.length;
  $('#drawer-pos').textContent = i < 0 ? '' : `${i + 1} / ${total}`;
  // Keep the matching tile in view behind the drawer, and mark it.
  $$('.card.nav-current').forEach((c) => c.classList.remove('nav-current'));
  const tile = state.nav?.el?.querySelector(`.card[data-rom="${id}"]`);
  if (tile) { tile.classList.add('nav-current'); tile.scrollIntoView({ block: 'nearest' }); }
}
async function stepDetail(dir) {
  physical.putCaseAway();   // a case brought to the front or opened goes back when the details move on to another game
  if (state.openRomId == null && state.openDigital && !$('#drawer').classList.contains('hidden')) return digital.step(dir);
  if (state.openRomId == null && state.openPhysical && !$('#drawer').classList.contains('hidden')) return physical.step(dir);
  const id = state.openRomId;
  if (id == null) return;
  let ids = navIds();
  let i = ids.indexOf(id);
  if (i < 0) return;
  if (dir > 0 && i >= ids.length - 1 && state.libLoadMore && state.nav?.el?.id === 'grid') {
    await state.libLoadMore(); // fetch the next page of tiles, then carry on
    ids = navIds();
    i = ids.indexOf(id);
  }
  const target = ids[i + dir];
  if (target != null) openDetail(target);
}
$('#drawer-prev')?.addEventListener('click', () => stepDetail(-1));
$('#drawer-next')?.addEventListener('click', () => stepDetail(1));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if ($('#drawer')?.classList.contains('hidden') || (state.openRomId == null && !state.openDigital && !state.openPhysical)) return;
  if (!$('#player-scrim')?.classList.contains('hidden')) return; // game is running: keys belong to it
  if ($('.modal-scrim:not(.hidden)')) return; // a dialog is open: leave the keys alone
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  e.preventDefault();
  stepDetail(e.key === 'ArrowRight' ? 1 : -1);
});

/* Detail-window action icons (24px grid, 1.8 stroke). */
const _ic = (p, fill) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const _star = 'M12 3.5l2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6L3.3 9.9l6-.9z';
const ICON = {
  disc: `<svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true"><path d="M4.442 6.537 C4.844 6.537 5.17 6.184 5.17 5.75 C5.17 5.315 4.844 4.963 4.442 4.963 C4.04 4.963 3.715 5.315 3.715 5.75 C3.715 6.184 4.04 6.537 4.442 6.537 M1.047 2.339 C1.047 2.049 1.264 1.814 1.532 1.814 L12.202 1.814 C12.47 1.814 12.687 2.049 12.687 2.339 L12.687 18.081 C12.687 18.371 12.47 18.606 12.202 18.606 L1.532 18.606 C1.264 18.606 1.047 18.371 1.047 18.081 Z M4.927 9.685 L4.927 17.556 L11.717 17.556 L11.717 2.864 L2.017 2.864 L2.017 17.556 L3.957 17.556 L3.957 9.685 C3.957 9.395 4.174 9.161 4.442 9.161 C4.71 9.161 4.927 9.395 4.927 9.685" fill="currentColor"/><path d="M18.369 2.247 L17.552 2.171 L17.476 2.987 L18.293 3.063 Z M19.051 3.809 L19.115 3.126 L18.432 3.063 L18.369 3.745 Z M13.709 5.209 C13.887 6.055 14.485 6.771 15.283 7.106 C17.114 7.87 18.983 6.63 19.151 4.832 L18.089 4.733 C17.984 5.862 16.783 6.63 15.636 6.089 C15.211 5.89 14.891 5.505 14.773 5.051 C14.45 3.824 15.428 2.788 16.555 2.891 L16.556 2.888 L16.559 2.888 L16.658 1.826 C14.855 1.659 13.295 3.266 13.709 5.209 M16.727 3.066 L16.629 4.122 L17.688 4.221 L17.787 3.161 L16.731 3.063 L16.73 3.066 Z" fill="currentColor"/></svg>`,
  download: _ic('<path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M5 20h14"/>'),
  play: _ic('<path d="M7 4.5v15l12-7.5z"/>', true),
  desktop: _ic('<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16.5V20"/><path d="M10.5 8.2v4.6l3.8-2.3z"/>'),
  star: _ic(`<path d="${_star}"/>`),
  starFill: _ic(`<path d="${_star}"/>`, true),
  collection: _ic('<rect x="3.5" y="6" width="13" height="13" rx="2.5"/><path d="M8 3.5h10.5A2 2 0 0 1 20.5 5.5V16"/><path d="M10 9.5v6M7 12.5h6"/>'),
  gamepad: _ic('<path d="M7 7h10a4.5 4.5 0 0 1 4.4 5.4l-.8 4a2.6 2.6 0 0 1-4.4 1.2L14 15.5h-4l-2.2 2.1a2.6 2.6 0 0 1-4.4-1.2l-.8-4A4.5 4.5 0 0 1 7 7z"/><path d="M8 10v3M6.5 11.5h3"/><circle cx="15.5" cy="10.5" r=".6" fill="currentColor"/><circle cx="17.5" cy="12.5" r=".6" fill="currentColor"/>'),
  gamepadOff: _ic('<path d="M7 7h10a4.5 4.5 0 0 1 4.4 5.4l-.8 4a2.6 2.6 0 0 1-4.4 1.2L14 15.5h-4l-2.2 2.1a2.6 2.6 0 0 1-4.4-1.2l-.8-4A4.5 4.5 0 0 1 7 7z" opacity=".55"/><path d="M3 3l18 18"/>'),
  eye: _ic('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: _ic('<path d="M10.6 5.7A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.8M6.5 7.2A15.7 15.7 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/>'),
  refresh: _ic('<path d="M20 11a8 8 0 0 0-14.3-4.5L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.3 4.5L20 15.5"/><path d="M20 20v-4.5h-4.5"/>'),
  image: _ic('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4.5 4"/>'),
  undo: _ic('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
  keep: _ic('<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'),
  keepOn: _ic('<rect x="5" y="10.5" width="14" height="10" rx="2.2" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><circle cx="12" cy="15.5" r="1.4" fill="#0b0c10" stroke="none"/>'),
  more: _ic('<circle cx="5.5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="18.5" cy="12" r="1.5" fill="currentColor"/>'),
  system: _ic('<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/><path d="M10 3v3.5M14 3v3.5M10 17.5V21M14 17.5V21M3 10h3.5M3 14h3.5M17.5 10H21M17.5 14H21"/>'),
  trash: _ic('<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l1 13h9l1-13"/><path d="M10 11v5.5M14 11v5.5"/>')
};

async function openDetail(id) {
  const myOpen = (state.detailToken = (state.detailToken || 0) + 1);
  state.openRomId = id; state.openDigital = null; state.openPhysical = null;
  // Per-user prefs (default match provider). Cached after first fetch; failure is harmless.
  if (!state.prefs) { try { state.prefs = await api('/prefs'); } catch { state.prefs = {}; } }
  const drawer = $('#drawer');
  drawer.classList.remove('hidden');
  syncPin();
  $('#scrim').classList.toggle('hidden', pinned());
  $('#drawer-body').innerHTML = '<div class="skel" style="height:300px"></div>';

  $('#drawer').scrollTop = 0;
  updateDrawerNav(id);

  let rom;
  try {
    rom = await api(`/roms/${id}`);
  } catch (err) {
    if (myOpen !== state.detailToken) return; // user already moved on
    toast(err.message, true);
    return closeDrawer();
  }
  if (myOpen !== state.detailToken) return; // a newer game was opened while this one loaded

  const isAdmin = authState.user?.role === 'admin';
  // text, match and cover: the admin, or a member whose groups allow it. Everything else stays the admin's (the server refuses anyone else).
  const canEdit = isAdmin || Boolean(authState.user?.can_edit);
  const initials = rom.title.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const rows = [
    ['Platform', `${esc(rom.platform_name)}`],
    ['Source', rom.source_name ? `${esc(rom.source_name)}` : (rom.in_place ? 'in place' : 'imported')],
    ['Year', esc(rom.release_year || '—')],
    ['Developer', rom.developer ? esc(rom.developer) : '—'],
    ['Publisher', rom.publisher ? esc(rom.publisher) : '—'],
    ['Genre', rom.genre ? esc(rom.genre) : '—'],
    ['Players', esc(rom.players || '—')],
    ['Region', esc(rom.region || '—')],
    ['Revision', esc(rom.revision || '—')],
    ['Rating', rom.rating ? `${Number(rom.rating).toFixed(1)} / 5` : '—'],
    ['Age rating', ageLine(rom.age)],
    ['File', `<span class="mono">${esc(rom.filename)}</span>`],
    ...(isAdmin ? [['Location', rom.source_path ? `<span class="mono">${esc(rom.source_path)}</span>` : '—']] : []),   // folders on the server are sent to the admin only
    ['Size', fmtBytes(rom.size_bytes)],
    ['CRC32', `<span class="mono">${esc(rom.crc32 || '—')}</span>`],
    ['MD5', `<span class="mono">${esc(rom.md5 || '—')}</span>`],
    ['SHA1', `<span class="mono">${esc(rom.sha1 || '—')}</span>`],
    ['Metadata', rom.meta_source ? esc(rom.meta_source) : 'filename only'],
    ['DAT check', rom.dat_status
      ? `<span class="badge-dat ${rom.dat_status === 'verified' ? '' : rom.dat_status}" style="position:static;display:inline-block">${esc(t(DAT_STATUS_META[rom.dat_status]?.label || rom.dat_status))}</span>`
      : '—'],
    ...(rom.dat_title ? [['Canonical title', esc(rom.dat_title)]] : [])
  ];

  // The game's background art, when it has any: a faded banner in the Classic look, the header's backdrop in Modern (modern.js).
  const backdrop = rom.backdrop_url || (rom.media?.fanart ? `/api/roms/${rom.id}/media/fanart` : '');
  $('#drawer-body').innerHTML = `
    ${genrePills(rom.genre)}
    <div class="detail-cover" style="background:linear-gradient(160deg,${rom.platform_accent}22,#12141a)"${backdrop ? ` data-backdrop="${esc(backdrop)}"` : ''}${rom.media?.screenshot ? ` data-shot="/api/roms/${rom.id}/media/screenshot"` : ''}>
      <div class="card-fallback">${esc(initials)}</div>
      ${rom.cover_url ? `<img src="${esc(rom.cover_url)}" alt="" onload="this.previousElementSibling?.classList.add('has-cover')" onerror="this.style.display='none'" />` : ''}
    </div>

    <div class="detail-head">
      <div style="flex:1">
        <h2 class="detail-title">${esc(rom.title)}</h2>
        ${rom.long_title ? `<p class="hint detail-fullname">${esc(t('Full name: {name}', { name: rom.long_title }))}</p>` : ''}
        <div class="detail-plat"><i style="background:${rom.platform_accent}"></i>${esc(rom.platform_name)}${rom.release_year ? ` · ${esc(rom.release_year)}` : ''}</div>
      </div>
    </div>

    <div class="detail-actions">
      ${authState.user?.can_download === false ? '' : `<a class="ibtn ibtn-primary" href="/api/roms/${rom.id}/download" download data-rom="${rom.id}" data-tip="Download ROM" aria-label="Download ROM">${ICON.download}</a>`}
      ${authState.user?.can_download === false ? '' : `<button class="ibtn${rom.multidisc ? ' is-off' : ''}" data-act="launch-local" ${rom.multidisc ? 'aria-disabled="true" data-tip="Part of a multi-disc set: Play on this PC cannot start it (download the files for an emulator that handles sets)"' : 'data-tip="Play with the emulator installed on this PC"'} aria-label="Play locally">${ICON.desktop}</button>`}
      ${rom.playable ? `<button class="ibtn ibtn-play" data-act="play" data-tip="Play in browser${rom.platform === 'mame' ? ' (best effort)' : ''}" aria-label="Play in browser">${ICON.play}</button>` : ''}
      <button class="ibtn${rom.favorite ? ' is-on fav' : ''}" data-act="favorite" data-tip="${rom.favorite ? 'Remove from favourites' : 'Add to favourites'}" aria-label="Favourite">${rom.favorite ? ICON.starFill : ICON.star}</button>
      <div class="more-wrap">
        <button class="ibtn ibtn-more" id="more-btn" aria-haspopup="true" aria-expanded="false" aria-label="More actions" data-tip="More actions">${ICON.more}</button>
        <div class="more-menu hidden" id="more-menu" role="menu">
          ${authState.user?.role === 'admin' ? `<button class="mi${rom.keep_override === 1 ? ' on' : ''}" role="menuitem" data-act="keep" aria-pressed="${rom.keep_override === 1}">${rom.keep_override === 1 ? ICON.keepOn : ICON.keep}<span><b>${rom.keep_override === 1 ? 'Locked: click to unlock' : 'Lock this game'}</b><small>Protects it from deletion and prefers it in the duplicate finder</small></span></button>` : ''}
          <button class="mi" role="menuitem" data-act="addcoll">${ICON.collection}<span><b>Add to a collection</b></span></button>
          ${authState.user?.role === 'admin' ? `<button class="mi" role="menuitem" data-act="system">${rom.is_system ? ICON.undo : ICON.system}<span><b>${rom.is_system ? 'Back to library' : 'Move to System'}</b><small>${rom.is_system ? 'Shows it in the main library again' : 'For BIOS, devices and computers: kept out of the main library'}</small></span></button>` : ''}
          ${rom.play_capable && authState.user?.role === 'admin' ? `<button class="mi${rom.playable ? ' on' : ''}" role="menuitem" data-act="playtoggle">${rom.playable ? ICON.gamepad : ICON.gamepadOff}<span><b>Browser play: ${rom.playable ? 'on' : 'off'}</b><small>${t('Click to switch for this game')}${rom.play_override !== null && rom.play_override !== undefined ? ` ${t('(overrides the default)')}` : ''}</small></span></button>` : ''}
          ${authState.user?.role === 'admin' ? `<button class="mi${rom.multidisc ? ' on' : ''}" role="menuitem" data-act="multidisc">${ICON.disc || ICON.desktop}<span><b>Multi-disc set: ${rom.multidisc ? 'yes' : 'no'}</b><small>${rom.multidisc_override == null ? 'Decided from its file name. Click to say the opposite' : 'Set by hand. Click to go by its file name again'}</small></span></button>` : ''}
          <button class="mi" role="menuitem" data-act="hide">${rom.hidden ? ICON.eye : ICON.eyeOff}<span><b>${rom.hidden ? (authState.user?.role === 'admin' && rom.hidden_all ? 'Show this game again' : 'Unhide for me') : 'Hide this game'}</b>${rom.hidden ? (authState.user?.role === 'admin' && rom.hidden_all ? '<small>Hidden from members too</small>' : '') : (authState.user?.role === 'admin' ? '<small>Members will not see it either; you find it under Hidden</small>' : '<small>Only from your view; others still see it</small>')}</span></button>
          ${canEdit ? `<button class="mi" role="menuitem" data-act="refresh">${ICON.refresh}<span><b>Refresh metadata</b><small>Look the game up again</small></span></button>` : ''}
          ${authState.user?.role === 'admin' ? `<button class="mi" role="menuitem" data-act="clearmatch">${ICON.undo}<span><b>Clear match</b><small>Remove a wrong cover and details</small></span></button>` : ''}
          ${canEdit ? `<button class="mi" role="menuitem" data-act="cover-upload">${ICON.image}<span><b>${rom.cover_locked ? 'Change your cover' : 'Upload your own cover'}</b><small>JPEG, PNG or WebP, up to 8 MB</small></span></button>` : ''}
          ${canEdit && rom.cover_locked ? `<button class="mi" role="menuitem" data-act="cover-reset">${ICON.undo}<span><b>Back to automatic cover</b></span></button>` : ''}
        </div>
      </div>
      <input type="file" id="cover-file" accept="image/jpeg,image/png,image/webp" class="hidden" />
      ${isAdmin ? `<button class="ibtn ibtn-danger${rom.keep_override === 1 ? ' is-locked' : ''}" data-act="delete" data-tip="${rom.keep_override === 1 ? 'Locked: unlock this game first (⋯ More)' : 'Delete from library'}" aria-label="Delete" aria-disabled="${rom.keep_override === 1}">${ICON.trash}</button>` : ''}
    </div>

    ${rom.multidisc ? `<p class="hint md-note" style="margin:8px 0 0">${t('💿 Part of a multi-disc set. Play on this PC cannot start it, and Big Screen leaves it out, but it stays here and can be downloaded for an emulator that handles multi-disc sets.')} ${t(rom.multidisc_override == null ? '(Decided from its file name.)' : '(Set by hand.)')}</p>` : ''}
    ${canEdit ? `
    <div class="section-label">Identify this game</div>
    <div class="panel" style="padding:12px">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="identify-q" class="search" style="flex:1;min-width:180px" type="search"
          placeholder="Title to search…" value="${esc(rom.short_title ?? rom.title)}" autocomplete="off" />
        <div class="provpick" id="identify-provider" data-value="${esc(state.prefs?.identify_provider || 'thegamesdb')}" title="Which catalogue to search — click ☆ to make one your default"></div>
        <select id="identify-platform" class="select" style="max-width:190px"></select>
        <button class="btn" id="identify-search">Search</button>
      </div>
      <div id="identify-list" class="results" style="margin-top:10px"></div>
    </div>
    ` : ''}

    ${rom.missing ? `<p class="hint" style="color:var(--warn)">This file is not reachable — its drive may be offline. The catalogue entry is kept.</p>` : ''}

    ${rom.description ? `<p class="detail-desc">${esc(rom.description)}</p>` : ''}

    ${(() => {
      // The provider's pictures, then the disc and back (not the spine) an admin imported from a folder.
      const art = [...Object.keys(rom.media || {}).filter((k) => k !== 'spine').map((k) => [k, `/api/roms/${rom.id}/media/${k}`]), ...(rom.files || []).filter((f) => f.kind !== 'manual' && f.kind !== 'spine').map((f) => [f.kind, f.url])];
      return art.length ? `
      <div class="section-label">Artwork</div>
      <div class="media-strip">
        ${art.map(([kind, url]) => `
          <a href="${esc(url)}" target="_blank" rel="noreferrer" title="${esc(kind)}">
            <img loading="lazy" src="${esc(url)}" alt="${esc(kind)}" onerror="this.parentElement.remove()" />
          </a>`).join('')}
      </div>` : '';
    })()}
    ${(rom.files || []).find((f) => f.kind === 'manual') ? `<div class="section-label">Manual</div>
      <div class="panel" style="padding:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button type="button" class="btn btn-sm btn-primary" data-rom-manual title="Read the manual">Read manual</button>
        <a class="btn btn-sm" href="${esc(rom.files.find((f) => f.kind === 'manual').url)}?download=1" download title="Save a copy of this manual">Download</a>
      </div>` : ''}

    ${rom.tags?.length ? `<div class="tags">${rom.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}

    <div class="vid-slot" data-kind="rom" data-id="${rom.id}"></div>

    <div class="section-label">Details</div>
    <dl class="meta-table">
      ${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}
    </dl>

    ${rom.variants?.length ? `
      <div class="section-label">Other regions / revisions</div>
      <div class="results">
        ${rom.variants.map((v) => `
          <button class="result-row ok" data-variant="${v.id}">
            <span class="status"></span>
            <span class="name">${esc(v.title)}</span>
            <span class="note">${esc(v.region || '')} ${esc(v.revision ? t('Rev {rev}', { rev: v.revision }) : '')}</span>
          </button>`).join('')}
      </div>` : ''}

    ${canEdit ? `
    <div class="section-label">Edit</div>
    ${isAdmin ? '<div class="edit-form" id="age-picker" style="margin-bottom:0.9rem"></div><div id="block-picker" style="margin-bottom:0.9rem"></div>' : ''}
    <form class="edit-form" id="edit-form">
      <label class="field"><span>Title</span><input name="title" value="${esc(rom.short_title ?? rom.title)}" /></label>
      <div class="field-row">
        <label class="field"><span>Developer</span><input name="developer" value="${esc(rom.developer || '')}" /></label>
        <label class="field"><span>Publisher</span><input name="publisher" value="${esc(rom.publisher || '')}" /></label>
      </div>
      <div class="field-row">
        <label class="field"><span>Genre</span><input name="genre" value="${esc(rom.genre || '')}" /></label>
        <label class="field"><span>Year</span><input name="release_year" type="number" min="1950" max="2100" value="${esc(rom.release_year || '')}" /></label>
      </div>
      <div class="field-row">
        <label class="field"><span>Players</span><input name="players" type="number" min="1" max="16" value="${esc(rom.players || '')}" /></label>
        <label class="field"><span>Rating (0–5)</span><input name="rating" type="number" step="0.1" min="0" max="5" value="${esc(rom.rating || '')}" /></label>
      </div>
      <label class="field"><span>Region</span><input name="region" value="${esc(rom.region || '')}" /></label>
      <label class="field"><span>Tags (comma separated)</span><input name="tags" value="${esc((rom.tags || []).join(', '))}" /></label>
      <label class="field"><span>Description</span><textarea name="description">${esc(rom.description || '')}</textarea></label>
      <div style="display:flex;gap:8px">
        <button class="btn btn-primary" type="submit">Save changes</button>
        <label class="btn" style="margin-left:auto">Upload cover<input type="file" accept="image/*" id="cover-input" hidden /></label>
      </div>
    </form>
    ` : ''}
    ${backdrop ? `<div class="detail-banner" aria-hidden="true"><img src="${esc(backdrop)}" alt="" onerror="this.parentElement.remove()" /></div>` : ''}
  `;
  downloads.mark();   // a download of this game that is still running keeps its icon turning
  // Cover images and the pills' wrapping change heights after layout: place the nav now and again once images settle.
  placeDrawerNav();
  requestAnimationFrame(placeDrawerNav);
  $('.detail-cover img', drawer)?.addEventListener('load', placeDrawerNav);

    const refresh = async () => { await loadLibrary(); await loadPlatforms(); openDetail(id); };

  // ▶ Play in browser (BIOS-free platforms only). Opens the EmulatorJS
  // overlay; the ROM itself never leaves your server except to your browser.
  $('[data-act="play"]', drawer)?.addEventListener('click', () => openPlayer(rom));
  // 🖥 Play locally: ask the server for a one-time token, then hand it to the game-sauce launcher on this PC through a
  // gamesauce:// link (the browser asks once whether to open it). The emulator and its paths live only in the launcher's own
  // config, never here. See docs/LOCAL-LAUNCH.md.
  $('[data-act="launch-local"]', drawer)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    if (rom.multidisc) { toast('This game is part of a multi-disc set, which Play on this PC cannot start (it sends one file). Download the files and open them in an emulator that handles multi-disc sets.', true); return; }
    btn.disabled = true;
    try {
      const j = await api(`/roms/${rom.id}/launch`, { method: 'POST' });
      const q = new URLSearchParams({ server: location.origin, token: j.token, platform: j.platform, ext: j.ext, title: j.title, file: j.file ?? '', rom: j.id ?? '', fp: j.fp ?? '', lid: j.lid ?? '', size: j.size ?? '' });
      trackLaunch({ api, launch: j });   // a card with how far it has got (see public/launch-progress.js)
      location.href = `gamesauce://launch?${q}`;
    } catch (err) {
      toast(err.message || 'Could not start a local launch', true);
    } finally {
      setTimeout(() => { btn.disabled = false; }, 2000);
    }
  });
  $('[data-act="multidisc"]', drawer)?.addEventListener('click', async () => {
    const value = rom.multidisc_override == null ? !rom.multidisc : null;   // say the opposite of what the name says, or go back to the name
    try {
      const r = await api(`/roms/${id}/multidisc`, { method: 'POST', body: JSON.stringify({ value }) });
      toast(value === null ? `Going by the file name again: ${r.multidisc ? 'part of a multi-disc set' : 'not a multi-disc set'}` : (value ? 'Marked as part of a multi-disc set' : 'Marked as NOT part of a multi-disc set'));
      await Promise.all([loadLibrary(), loadPlatforms()]);
      openDetail(id);
    } catch (err) { toast(err.message, true); }
  });
  $('[data-act="playtoggle"]', drawer)?.addEventListener('click', async () => {
    const want = !rom.playable;
    // Going back to what the default already gives clears the override.
    const value = want === rom.play_default ? null : want;
    try {
      await api(`/roms/${id}/play-override`, { method: 'POST', body: JSON.stringify({ value }) });
      toast(want ? 'Play in browser enabled for this game' : 'Play in browser disabled for this game');
      await loadLibrary();
      openDetail(id);
    } catch (err) { toast(err.message, true); }
  });
  if (rom.playable) renderSavesSection(rom, drawer);

  $('[data-act="favorite"]', drawer).addEventListener('click', async () => {
    await api(`/roms/${id}/favorite`, { method: 'POST' });
    await loadLibrary();
    openDetail(id);
  });

  // "More" menu: open/close, close on outside click / Escape / choosing an item.
  {
    const mb = $('#more-btn', drawer), mm = $('#more-menu', drawer);
    const setOpen = (on) => { mm.classList.toggle('hidden', !on); mb.setAttribute('aria-expanded', String(on)); mb.classList.toggle('is-on', on); };
    mb.addEventListener('click', (e) => { e.stopPropagation(); setOpen(mm.classList.contains('hidden')); });
    mm.addEventListener('click', (e) => { if (e.target.closest('.mi') && !e.target.closest('[data-act="refresh"]')) setOpen(false); });
    drawer.addEventListener('click', (e) => { if (!e.target.closest('.more-wrap')) setOpen(false); });
    drawer.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !mm.classList.contains('hidden')) { e.stopPropagation(); setOpen(false); mb.focus(); } });
  }

  $('[data-act="clearmatch"]', drawer)?.addEventListener('click', () => clearMatchFor([id], { fromDetail: true }));

  $('[data-act="keep"]', drawer)?.addEventListener('click', async () => {
    try {
      const on = rom.keep_override !== 1;
      await api('/admin/duplicates/keep', { method: 'POST', body: JSON.stringify({ id, value: on ? 1 : null }) });
      toast(on ? 'Locked: protected from deletion' : 'Unlocked');
      openDetail(id);
    } catch (err) { toast(err.message, true); }
  });

  $('[data-act="addcoll"]', drawer)?.addEventListener('click', () => {
    openAddToCollection([id], rom.title);
  });

  $('[data-act="system"]', drawer)?.addEventListener('click', async () => {
    const back = !!rom.is_system;
    try {
      await gridEdit(async () => {
        await api('/roms/bulk/system', { method: 'POST', body: JSON.stringify({ ids: [id], system: !back }) });
        toast(back ? '1 game back in the library' : '1 game marked as System');
        if (!back) dropFromHomeRows(id);
        await updateTiles([id]);
      });
      loadPlatforms();
      if (state.openRomId === id && !$('#drawer').classList.contains('hidden')) openDetail(id);
    } catch (err) { toast(err.message, true); }
  });

  $('[data-act="hide"]', drawer).addEventListener('click', async () => {
    await gridEdit(async () => {
      const { hidden } = await api(`/roms/${id}/hide`, { method: 'POST' });
      if (hidden) dropFromHomeRows(id);   // opened from Recently added or Continue playing: the tile goes at once
      closeDrawer();
      await updateTiles([id]);
    });
    loadPlatforms();
  });

  $('[data-act="cover-upload"]', drawer)?.addEventListener('click', () => $('#cover-file', drawer).click());
  $('#cover-file', drawer)?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) return toast('That image is over 8 MB', true);
    const fd = new FormData(); fd.append('cover', file);
    try {
      const res = await fetch(`/api/roms/${id}/cover`, {
        method: 'POST', credentials: 'same-origin',
        headers: { Authorization: `Bearer ${sessionStorage.getItem('gamesauce_token') || ''}` }, body: fd
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      toast('Cover updated');
      await loadLibrary();
      openDetail(id);
    } catch (err) { toast(err.message, true); }
  });
  $('[data-act="cover-reset"]', drawer)?.addEventListener('click', async () => {
    try {
      await api(`/roms/${id}/cover`, { method: 'DELETE' });
      toast('Back to automatic covers. Use Refresh metadata to fetch one.');
      await loadLibrary();
      openDetail(id);
    } catch (err) { toast(err.message, true); }
  });

  $('[data-act="refresh"]', drawer)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    // Modern look: the icon on the details row is a copy of this menu item (public/modern.js, promoteDetailActions); it is the one that shows, so it spins too.
    const promo = () => drawer.querySelector('[data-promo="refresh"]');
    btn.disabled = true;
    btn.classList.add('spin'); promo()?.classList.add('spin');
    try {
      const r = await api(`/metadata/${id}/refresh`, { method: 'POST' });
      const added = r.assets?.got?.length ? t('Added: {list}.', { list: assetWords(r.assets.got) }) : '';   // the refresh also fills what the game is missing
      toast([r.updated ? t('Metadata updated from {source}.', { source: r.source }) : t('No match: {reason}.', { reason: t(r.reason) }), added].filter(Boolean).join(' '), !r.updated && !added);
      if (r.updated || added) await refresh();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.classList.remove('spin'); promo()?.classList.remove('spin');
    }
  });

  $('[data-act="delete"]', drawer)?.addEventListener('click', async () => {
    if (rom.keep_override === 1) return toast('This game is locked. Unlock it first (⋯ More → Locked) if you want to delete it.', true);
    const ok = await confirmDialog({
      title: `Delete “${rom.title}”?`,
      body: rom.in_place
        ? 'Removes the catalogue entry only.\nIts file stays on disk — this ROM came from a scanned folder.'
        : 'Removes the catalogue entry and its imported copy in storage/roms.',
      okLabel: 'Delete',
      danger: true
    });
    if (!ok) return;
    try {
      try { await api(`/roms/${id}`, { method: 'DELETE' }); }
      catch (err) {
        // Someone has this as a favourite: tell the admin who, and let them go ahead on purpose.
        if (err.status === 409 && err.message.includes('favourite of')) {
          const sure = await confirmDialog({ title: 'Someone loves this game', body: `${err.message}\nDelete it anyway?`, okLabel: 'Delete anyway', danger: true });
          if (!sure) return;
          await api(`/roms/${id}?confirm_favorites=1`, { method: 'DELETE' });
        } else throw err;
      }
      const next = neighbourTile([id]);
      closeDrawer();
      toast('ROM deleted');
      next?.focus({ preventScroll: true });
      await loadLibrary();
      await loadPlatforms();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // ── manual identify: search providers, preview candidates, apply one ──
  const identifyQ = $('#identify-q', drawer);
  const identifyPlatform = $('#identify-platform', drawer);
  const identifyProvider = $('#identify-provider', drawer);
  const IDENT_PROVIDERS = [['thegamesdb', 'TheGamesDB'], ['igdb', 'IGDB'], ['launchbox', 'LaunchBox']];
  // Custom dropdown: a native <select> can't hold a clickable star per option.
  // ★ = your default provider (saved per user, pre-selected on every game).
  if (identifyProvider) {
    const fav = () => state.prefs?.identify_provider || null;
    identifyProvider.value = identifyProvider.dataset.value;
    const draw = (open) => {
      const cur = IDENT_PROVIDERS.find(([id]) => id === identifyProvider.value) || IDENT_PROVIDERS[0];
      identifyProvider.innerHTML = `
        <button type="button" class="select provpick-btn" aria-haspopup="listbox" aria-expanded="${open}">${esc(cur[1])}${fav() === cur[0] ? ' ★' : ''} ▾</button>
        ${open ? `<div class="provpick-menu" role="listbox">${IDENT_PROVIDERS.map(([id, label]) => `
          <div class="provpick-opt ${id === identifyProvider.value ? 'is-cur' : ''}" role="option" data-pick="${id}">
            <span class="provpick-name">${esc(label)}</span>
            <button type="button" class="provpick-star ${fav() === id ? 'on' : ''}" data-star="${id}" title="${fav() === id ? 'Default provider — click to clear' : 'Make this my default provider'}" aria-label="Toggle default">${fav() === id ? '★' : '☆'}</button>
          </div>`).join('')}</div>` : ''}`;
      $('.provpick-btn', identifyProvider).onclick = (e) => { e.stopPropagation(); draw(!open); };
      $$('[data-pick]', identifyProvider).forEach((row) => row.addEventListener('click', (e) => {
        if (e.target.closest('[data-star]')) return;
        identifyProvider.value = row.dataset.pick; draw(false);
      }));
      $$('[data-star]', identifyProvider).forEach((b) => b.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = b.dataset.star;
        const next = fav() === id ? null : id;
        try {
          await api('/prefs/identify_provider', { method: 'PUT', body: JSON.stringify({ value: next }) });
          state.prefs = { ...(state.prefs || {}), identify_provider: next };
          if (!next) delete state.prefs.identify_provider;
          if (next) identifyProvider.value = next;
          toast(next ? `${IDENT_PROVIDERS.find(([x]) => x === next)[1]} is now your default provider` : 'Default provider cleared');
          draw(true);
        } catch (err) { toast(err.message, true); }
      }));
    };
    draw(false);
    const closeMenu = (e) => { if (!drawer.contains(e.target) || !identifyProvider.contains(e.target)) { if ($('.provpick-menu', identifyProvider)) draw(false); } };
    document.addEventListener('click', closeMenu);
    new MutationObserver(() => { if (!document.body.contains(identifyProvider)) document.removeEventListener('click', closeMenu); }).observe(document.body, { childList: true, subtree: true });
  }
  const identifyList = $('#identify-list', drawer);

  if (identifyPlatform && !identifyPlatform.dataset.filled) {
    identifyPlatform.dataset.filled = '1';
    try {
      identifyPlatform.innerHTML =
        `<option value="all">Any platform</option>` +
        platformOptions({ selected: rom.platform, excludeOther: true });
    } catch { /* platform list is a nicety, not required */ }
  }

  const runIdentifySearch = async () => {
    const q = identifyQ.value.trim();
    if (!q) return toast('Type a title to search for', true);
    const provider = identifyProvider?.value || 'thegamesdb';
    const label = provider === 'igdb' ? 'IGDB' : provider === 'launchbox' ? 'LaunchBox' : 'TheGamesDB';
    identifyList.innerHTML = `<div class="side-empty">Searching ${label}…</div>`;
    try {
      const data = await api('/metadata/search', {
        method: 'POST',
        body: JSON.stringify({ q, platform: identifyPlatform?.value || 'all', provider })
      });
      if (!data.items?.length) {
        identifyList.innerHTML = `<div class="side-empty">${esc(data.error || 'No matches — try fewer words, another platform, or the other provider.')}</div>`;
        return;
      }
      identifyList.innerHTML = data.items.map((c, i) => `
        <button class="result-row ${c.has_cover ? 'ok' : 'skip'}" data-candidate="${i}">
          <span class="status"></span>
          ${c.cover_url ? `<img class="candidate-cover" loading="lazy" src="${esc(c.cover_url)}" alt="" onerror="this.remove()" />` : ''}
          <span class="name">${esc(c.title)}${c.release_year ? ` <span class="note">(${esc(c.release_year)})</span>` : ''}<span class="note"> · ${esc(c.source === 'igdb' ? 'IGDB' : c.source === 'launchbox' ? 'LaunchBox' : 'TGDB')}</span></span>
          <span class="note">${c.has_cover ? 'art ✓' : 'no art'}</span>
        </button>`).join('');
      $$('[data-candidate]', identifyList).forEach((btn) => btn.addEventListener('click', async () => {
        const cand = data.items[Number(btn.dataset.candidate)];
        btn.disabled = true;
        btn.innerHTML = '<span class="status"></span><span class="name">Applying… downloading cover…</span>';
        try {
          await api(`/metadata/${id}/apply`, { method: 'POST', body: JSON.stringify({ candidate: cand }) });
          toast(`Matched as “${cand.title}”`);
          closeDrawer();
          await Promise.all([loadLibrary(), loadPlatforms()]);
          openDetail(id);
        } catch (err) {
          toast(err.message, true);
          btn.disabled = false;
          runIdentifySearch();
        }
      }));
    } catch (err) {
      identifyList.innerHTML = `<div class="side-empty">${esc(err.message)}</div>`;
    }
  };

  $('[data-rom-manual]', drawer)?.addEventListener('click', () => { const m = (rom.files || []).find((f) => f.kind === 'manual'); if (m) physical.openManual({ title: rom.title, manual: { kind: 'file', url: m.url, name: m.name, type: m.type } }); });
  $('#identify-search', drawer)?.addEventListener('click', runIdentifySearch);
  identifyQ?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); runIdentifySearch(); }
  });

  $$('[data-variant]', drawer).forEach((b) => b.addEventListener('click', () => openDetail(Number(b.dataset.variant))));

  $('#cover-input', drawer)?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('cover', file);
    try {
      await fetch(`/api/roms/${id}/cover`, { method: 'POST', body: fd });
      toast('Cover updated');
      await refresh();
    } catch (err) {
      toast(err.message, true);
    }
  });

  fillAgePicker($('#age-picker', drawer), rom, { api, toast, confirmDialog, onSaved: async () => { await loadLibrary(); openDetail(id); } });
  fillBlockPicker($('#block-picker', drawer), rom, { api, toast });

  $('#edit-form', drawer)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = {};
    for (const [k, v] of fd.entries()) {
      if (k === 'tags') body.tags = String(v).split(',').map((s) => s.trim()).filter(Boolean);
      else if (k === 'release_year' || k === 'players') body[k] = v ? Number(v) : null;
      else if (k === 'rating') body[k] = v ? Number(v) : null;
      else body[k] = v;
    }
    try {
      await api(`/roms/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      toast('Saved');
      await loadLibrary();
      await loadPlatforms();
      openDetail(id);
    } catch (err) {
      toast(err.message, true);
    }
  });
}

$('#drawer-close').addEventListener('click', closeDrawer);
$('#scrim').addEventListener('click', closeDrawer);
// The layer that closes an unpinned details window on a click also takes the mouse wheel, so the list behind it could not be scrolled. Hand the
// wheel on to whatever scrolls under the pointer. (A page that scrolls as a whole needs no help: the browser does that itself.)
$('#scrim').addEventListener('wheel', (e) => {
  if (e.ctrlKey) return;   // pinch or Ctrl+wheel zooms the page
  let el = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.id !== 'scrim' && !x.closest('#drawer'));
  while (el && el !== document.body && el !== document.documentElement
    && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  if (!el || el === document.body || el === document.documentElement) return;
  e.preventDefault();
  const step = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientHeight : 1;   // some browsers count in lines or pages, not pixels
  el.scrollBy(e.deltaX * step, e.deltaY * step);
}, { passive: false });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer();
  if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
    e.preventDefault();
    $('#search').focus();
  }
});

/* ─────────────────────────── sources ─────────────────────────── */

/* Platform dropdowns, shared. The backend now returns platforms sorted by
 * family then name, but the UI re-sorts defensively so seed order or a future
 * API change can never resurrect the "Nintendo before Microsoft" jumble.
 * Group headers render as <optgroup> (family) + flat options (name). */
function platformOptions({ selected = null, excludeOther = false, only = null, label = undefined } = {}) {
  const list = (window.__platformsCache || []).filter((p) => !(excludeOther && p.slug === 'other') && (!only || only(p)));
  return groupedOptions(list, { selected, label });   // a heading for each family, families A to Z with Others last, the platforms in each A to Z (platform-order.js)
}

/** Rebuild the Sources platform picker when the platform list changed (a platform was added, renamed or removed),
 *  keeping the choice the person already made. Cheap to call: it only touches the page when something differs. */
function refreshSourcePlatformPicker(platforms) {
  const sel = $('#source-platform');
  if (!sel || !Array.isArray(platforms)) return;
  const sig = platforms.map((p) => `${p.slug}|${p.name}|${p.family || ''}`).sort().join(';');
  if (sel.dataset.sig === sig && sel.options.length > 1) return;
  const keep = sel.value;
  window.__platformsCache = platforms;
  sel.innerHTML = platformOptions({ selected: keep });
  sel.dataset.sig = sig;
  if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
  else if (sel.options.length) sel.selectedIndex = 0;
}

/** A small dialog to pick a folder on the server (the same listing the Add-a-folder panel uses). Resolves to the path, or null. */
function pickFolderDialog({ title = 'Choose a folder', start = '' } = {}) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'modal-scrim';
    el.innerHTML = `<div class="modal pf" role="dialog" aria-modal="true">
      <h3 class="modal-title">${esc(title)}</h3>
      <div class="wz-bpath mono" id="pf-path"></div>
      <div class="wz-bdirs" id="pf-dirs"><div class="side-empty"><span class="spin" aria-hidden="true"></span>Reading the folder…</div></div>
      <div class="wz-row"><button class="btn btn-sm" type="button" id="pf-up" disabled>↑ Up</button><span class="wz-spacer"></span>
        <button class="btn btn-ghost" type="button" id="pf-cancel">Cancel</button><button class="btn btn-primary" type="button" id="pf-use" disabled>Use this folder</button></div></div>`;
    document.body.append(el);
    let here = null, parent = null, seq = 0;
    const done = (v) => { seq++; document.removeEventListener('keydown', onKey); el.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    document.addEventListener('keydown', onKey);
    el.onclick = (e) => { if (e.target === el) done(null); };
    const browse = async (p) => {
      const mine = ++seq;
      $('#pf-dirs', el).innerHTML = '<div class="side-empty"><span class="spin" aria-hidden="true"></span>Reading the folder…</div>';
      $('#pf-use', el).disabled = true; $('#pf-up', el).disabled = true;
      try {
        const data = await api(`/sources/browse${p ? `?path=${encodeURIComponent(p)}` : ''}`);
        if (mine !== seq) return;
        here = data.path; parent = data.parent;
        $('#pf-path', el).textContent = data.path;
        $('#pf-dirs', el).innerHTML = data.dirs.length
          ? data.dirs.map((d) => `<button type="button" class="browser-dir" data-dir="${esc(d.path)}"><span aria-hidden="true">🗀</span><span class="browser-dir-name">${esc(d.name)}</span><span class="browser-dir-go">›</span></button>`).join('')
          : '<div class="side-empty">No subfolders here: use this folder as it is.</div>';
        $$('#pf-dirs .browser-dir', el).forEach((b) => { b.onclick = () => browse(b.dataset.dir); });
        $('#pf-up', el).disabled = !parent; $('#pf-use', el).disabled = false;
      } catch (err) {
        if (mine !== seq) return;
        $('#pf-dirs', el).innerHTML = `<div class="side-empty">Could not read that folder (${esc(err.message)}). <button class="btn btn-sm" id="pf-retry" type="button">Try again</button></div>`;
        $('#pf-retry', el).onclick = () => browse(p);
        $('#pf-up', el).disabled = !here;
      }
    };
    $('#pf-up', el).onclick = () => { if (parent) browse(parent); };
    $('#pf-cancel', el).onclick = () => done(null);
    $('#pf-use', el).onclick = () => done(here);
    browse(start ? start.replace(/[\\/][^\\/]*$/, '') || start : null);
  });
}

/** Sources page: never leaves the list blank. If the server is busy or the connection drops, say so and offer a retry. */
async function loadSources() {
  const wrap = $('#sources-list');
  if (!wrap) return;
  if (!wrap.children.length) wrap.innerHTML = '<div class="side-empty"><span class="spin" aria-hidden="true"></span>Loading your folders…</div>';
  try {
    await loadSourcesNow();
  } catch (err) {
    if (err?.status === 401) return; // the sign-in card is already showing
    wrap.innerHTML = `<div class="empty" style="padding:30px 0"><h2>Could not load your folders</h2>
      <p>${esc(err?.message || 'The connection failed')}. The server may be busy with something else; give it a moment.</p>
      <button class="btn btn-primary" id="sources-retry" type="button">Try again</button></div>`;
    $('#sources-retry').onclick = () => loadSources();
  }
}

/* Fold a flat list that is "heading, rows, heading, rows...": a chevron on each heading hides the rows up to the next heading.
 * The folded headings are remembered per list (this browser), so a long list stays as the person left it. */
function makeFoldable(container, headSelector, scope, nameOf) {
  if (!container) return;
  const key = 'gamesauce_fold_' + scope;
  let folded; try { folded = new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch { folded = new Set(); }
  const heads = [...container.querySelectorAll(headSelector)];
  const apply = (head, fold) => {
    head.classList.toggle('is-folded', fold);
    head.querySelector('.fold-btn')?.setAttribute('aria-expanded', fold ? 'false' : 'true');
    for (let el = head.nextElementSibling; el && !el.matches(headSelector); el = el.nextElementSibling) el.classList.toggle('fold-hidden', fold);
  };
  for (const head of heads) {
    const name = nameOf(head);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'fold-btn'; btn.title = 'Fold or unfold this group'; btn.setAttribute('aria-label', 'Fold or unfold ' + name);
    head.prepend(btn);
    const toggle = () => {
      const fold = !head.classList.contains('is-folded');
      apply(head, fold); fold ? folded.add(name) : folded.delete(name);
      try { localStorage.setItem(key, JSON.stringify([...folded])); } catch { /* private mode */ }
    };
    btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
    head.querySelector('.fam-name')?.addEventListener('click', toggle);
    if (head.matches('.source-family')) head.addEventListener('click', toggle);
    apply(head, folded.has(name));
  }
}

// What a scan also looked up, as its own sentence after the counts.
const enrichedNote = (n) => (n ? ' ' + t('Enriched: {enriched}.', { enriched: n }) : '');
/** What a scan left out because of its file type, by type (most first). */
const unlistedNote = (r) => {
  const all = r.unlisted || [];
  if (!all.length) return '';
  const list = all.slice(0, 8).map((x) => `${x.ext ? '.' + x.ext : t('no extension')} (${x.count.toLocaleString()})`).join(', ') + (all.length > 8 ? '…' : '');
  return ' ' + t('Files left out because the platform does not list their type (Settings > Platforms): {list}.', { list });
};

async function loadSourcesNow() {
  const [{ items }, roots, plats] = await Promise.all([api('/sources'), api('/sources/roots'), api('/platforms')]);
  const wrap = $('#sources-list');

  // Populate the platform picker once, grouped by family — families and
  // platforms both A→Z, same as the sidebar and the Identify picker. The first
  // platform is pre-selected: platform is REQUIRED at creation (no auto), so
  // the form can never submit an unhinted source by accident.
  refreshSourcePlatformPicker(plats.items);

  if (!items.length) {
    wrap.innerHTML = `
      <div class="empty" style="padding:40px 0">
        <div class="empty-ico">🗀</div>
        <h2>No folders yet</h2>
        <p>Add the folder where your ROMs live. Nothing is copied — they stay exactly where they are.</p>
        <button class="btn btn-primary" id="empty-add-source">Add folder</button>
      </div>`;
    $('#empty-add-source').addEventListener('click', () => showAddSource(roots.roots[0] || ''));
    return;
  }

  // Grouped by the platform family (A to Z), sources A to Z inside each family: the same order as the platform picker.
  const famOf = (s) => (plats.items.find((p) => p.slug === s.platform_hint)?.family) || 'Others';
  const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;
  const ordered = [...items].sort((a, b) => byName(famOf(a), famOf(b)) || byName(a.name, b.name));
  let lastFam = null;
  const famHead = (s) => { const f = famOf(s); if (f === lastFam) return ''; lastFam = f; return `<h3 class="source-family">${esc(f)}</h3>`; };

  wrap.innerHTML = ordered.map((s) => famHead(s) + `
    <div class="source-card ${s.enabled ? '' : 'is-off'} ${s.exists ? '' : 'is-gone'}" data-source="${s.id}">
      <div class="source-top">
        <span class="source-name">${esc(s.name)}</span>
        ${s.exists ? '' : '<span class="pill bad">folder not reachable</span>'}
        ${s.platform_hint ? `<span class="pill accent plat-pill">${platformIconSvg((window.__platformsCache || []).find((x) => x.slug === s.platform_hint) || { slug: s.platform_hint }, 14)}${esc(s.platform_hint)}</span>` : ''}
        ${s.enabled ? '' : '<span class="pill" title="Scanning is paused for this source (its games are still in the library)">scanning paused</span>'}
        ${s.hide_games ? '<span class="pill warn" title="Its games are left out of the library, search and counts until you show them again">games hidden</span>' : ''}
        ${s.last_scan_error ? `<span class="pill warn">${esc(s.last_scan_error)}</span>` : ''}
        <div class="source-actions">
          <button class="btn btn-sm" data-act="scan">↻ Scan</button>
          <button class="btn btn-sm" data-act="toggle" data-enabled="${s.enabled ? 1 : 0}" title="${s.enabled ? 'Pause scanning this source (its games stay in the library)' : 'Resume scanning this source'}">${s.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-sm" data-act="hidegames" data-hidden="${s.hide_games ? 1 : 0}" title="${s.hide_games ? 'Show this source\'s games in the library again' : 'Hide this source\'s games from the library, search and counts (nothing is deleted; show them again any time)'}">${s.hide_games ? 'Show games' : 'Hide games'}</button>
          <button class="btn btn-sm btn-danger" data-act="remove">Remove</button>
        </div>
      </div>
      <div class="source-path" data-root="${esc(s.path)}"><span>${esc(s.path)}</span><div class="folder-scan hidden"></div></div>
      ${(s.extra_paths || []).map((x) => `<div class="source-path source-extra${x.exists ? '' : ' is-gone'}" data-extra="${x.id}" data-root="${esc(x.path)}"><span>${esc(x.path)}${x.exists ? '' : ' <em>(not reachable)</em>'}</span><button class="btn btn-sm btn-ghost" data-act="drop-folder" title="Stop scanning this folder (its games stay in the library)">Remove folder</button><div class="folder-scan hidden"></div></div>`).join('')}
      <div class="source-addfolder"><button class="btn btn-sm btn-ghost" data-act="relocate" title="Folder renamed or moved? Point this source at its new place: every game keeps its details, covers and saves">Folder moved?</button> <button class="btn btn-sm btn-ghost" data-act="add-folder" title="Part of this collection lives on another drive or in another folder? Add it here: same name, same platform.">＋ Add another folder</button></div>
      <div class="scan-progress hidden" data-progress="${s.id}"></div>
      <div class="source-stats">
        <span><b>${s.rom_count}</b> ROMs</span>
        <span><b>${fmtBytes(s.total_bytes)}</b></span>
        ${s.missing_count ? `<span><b style="color:var(--warn)">${s.missing_count}</b> missing</span>` : ''}
        <span>${s.recursive ? 'recursive' : 'top level only'}</span>
        <span>${s.last_scan_at ? `${esc(t('last scan: {time} UTC', { time: s.last_scan_at }))}${s.last_scan_ms ? ` · ${(s.last_scan_ms / 1000).toFixed(1)}s` : ''}` : 'never scanned'}</span>
      </div>
    </div>
  `).join('');
  makeFoldable(wrap, '.source-family', 'sources', (h) => h.textContent.trim());

  startScanPolling(); // picks up a scan already running (e.g. after a page refresh)

  $$('[data-source]', wrap).forEach((card) => {
    const id = Number(card.dataset.source);
    $('[data-act="scan"]', card).addEventListener('click', async (e) => {
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '↻ Scanning…';
      const scanned = beginScan(id);
      try {
        // enrich=true: freshly added ROMs get metadata immediately.
        const r = await api(`/sources/${id}/scan`, {
          method: 'POST',
          body: JSON.stringify({ enrich: true })
        });
        toast(t('Added: {added}. Updated: {updated}. Missing: {missing}. Unchanged: {skipped}.', { added: r.added, updated: r.updated, missing: r.missing, skipped: r.skipped }) + enrichedNote(r.enriched) + unlistedNote(r));
        await Promise.all([loadSources(), loadPlatforms()]);
        loadLibrary();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = '↻ Scan';
      } finally { scanned(); }
    });

    $('[data-act="relocate"]', card).addEventListener('click', async () => {
      const name = card.querySelector('.source-name').textContent;
      const chosen = await pickFolderDialog({ title: `Where is “${name}” now?`, start: card.querySelector('.source-path > span').textContent.trim() });
      if (!chosen) return;
      const ok = await confirmDialog({ title: 'Point this source at the new folder?', body: `${name} will look in ${chosen} from now on. Its games keep their details, covers and saves; nothing on disk is touched.`, okLabel: 'Use this folder' });
      if (!ok) return;
      try {
        const r = await api(`/sources/${id}/relocate`, { method: 'POST', body: JSON.stringify({ path: chosen }) });
        toast(t('Games found in the new folder: {found} of {moved}.', { found: r.found.toLocaleString(), moved: r.moved.toLocaleString() }) + (r.not_found ? ' ' + t('Not there, shown as missing: {missing}.', { missing: r.not_found.toLocaleString() }) : ''));
        await Promise.all([loadSources(), loadPlatforms()]);
        loadLibrary();
      } catch (err) { toast(err.message, true); }
    });

    $('[data-act="add-folder"]', card).addEventListener('click', async () => {
      const chosen = await pickFolderDialog({ title: `Add another folder to “${card.querySelector('.source-name').textContent}”`, start: card.querySelector('.source-path > span').textContent.trim() });
      if (!chosen) return;
      let scanned;
      try {
        const added = await api(`/sources/${id}/paths`, { method: 'POST', body: JSON.stringify({ path: chosen }) });
        toast(`Folder added. Scanning ${added.name}…`, false, { busy: true });
        await loadSources();
        scanned = beginScan(id);
        const r = await api(`/sources/${id}/scan`, { method: 'POST', body: JSON.stringify({ enrich: true }) });
        toast(t('Added: {added}. Unchanged: {skipped}.', { added: r.added, skipped: r.skipped }) + enrichedNote(r.enriched) + unlistedNote(r));
        await Promise.all([loadSources(), loadPlatforms()]);
        loadLibrary();
      } catch (err) { toast(err.message, true); loadSources(); }
      finally { scanned?.(); }
    });
    $$('[data-act="drop-folder"]', card).forEach((b) => b.addEventListener('click', async () => {
      const row = b.closest('[data-extra]');
      const ok = await confirmDialog({ title: 'Remove this folder?', body: 'Nothing on disk is touched. Games found only in this folder stay in the library and show as missing after the next scan; adding the folder back restores them. “Delete missing” under Database maintenance removes missing games, except locked ones.', okLabel: 'Remove folder' });
      if (!ok) return;
      try { await api(`/sources/${id}/paths/${row.dataset.extra}`, { method: 'DELETE' }); toast('Folder removed from this source'); loadSources(); }
      catch (err) { toast(err.message, true); }
    }));

    $('[data-act="toggle"]', card).addEventListener('click', async () => {
      // `card` IS the .source-card, so look at its own class (searching inside it finds nothing).
      const isOff = card.classList.contains('is-off');
      try {
        await api(`/sources/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled: isOff }) });
        toast(isOff ? 'Source enabled' : 'Source disabled');
        loadSources();
      } catch (err) { toast(err.message, true); }
    });

    $('[data-act="hidegames"]', card).addEventListener('click', async (e) => {
      const hiding = e.currentTarget.dataset.hidden !== '1';
      try {
        await api(`/sources/${id}`, { method: 'PATCH', body: JSON.stringify({ hide_games: hiding }) });
        toast(hiding ? 'This source\'s games are hidden from the library' : 'This source\'s games are showing again');
        loadSources(); loadPlatforms(); loadLibrary();
      } catch (err) { toast(err.message, true); }
    });

    $('[data-act="remove"]', card).addEventListener('click', async () => {
      const name = card.querySelector('.source-name').textContent;
      // One dialog, two explicit choices — no double-popup, no "OK means what?".
      const choice = await confirmChoice({
        title: `Remove “${name}”?`,
        body: 'Stop watching this folder. Your files on disk are never deleted. What should happen to its ROMs in the library?',
        choices: [
          { id: 'keep', label: 'Remove source, keep ROMs', hint: 'rows stay as orphans' },
          { id: 'purge', label: 'Remove source + ROMs', hint: 'catalogue rows go too', danger: true }
        ]
      });
      if (!choice) return;
      const removeRoms = choice === 'purge';
      try {
        await api(`/sources/${id}?remove_roms=${removeRoms ? 1 : 0}`, { method: 'DELETE' });
        toast(removeRoms ? 'Source and its ROMs removed from the library' : 'Source removed, ROMs kept');
        await Promise.all([loadSources(), loadPlatforms()]);
        loadLibrary();
      } catch (err) { toast(err.message, true); }
    });

    $('.source-path', card).addEventListener('click', () => {
      state.source = id;
      state.sourceName = card.querySelector('.source-name').textContent;
      setView('library');
    });
  });
}

// Pre-select the platform whose name matches the folder's own name (".../roms/fbneo" -> FinalBurn Neo).
// Exact matches only (after dropping punctuation and case): a folder called "games" or "misc" selects nothing,
// and the person always sees the choice and can change it. Extra spellings people use for folders are listed here.
const FOLDER_ALIASES = {
  fba: ['fbneo', 'fba', 'finalburn', 'finalburnneo', 'finalburnalpha', 'fbalpha'],
  mame: ['mame', 'mamearcade'], neogeo: ['neogeo', 'neogeoaes', 'neogeomvs', 'mvs', 'aes'],
  cps1: ['cps1', 'cpsone', 'capcomcps1'], cps2: ['cps2', 'cpstwo', 'capcomcps2'], cps3: ['cps3', 'cpsthree', 'capcomcps3'],
  ps1: ['psx', 'psone', 'ps1', 'playstation', 'playstation1'], ps2: ['ps2', 'playstation2'], ps3: ['ps3', 'playstation3'], psp: ['psp', 'playstationportable'],
  snes: ['snes', 'sfc', 'supernintendo', 'supernes', 'superfamicom'], nes: ['nes', 'famicom', 'nintendo'], n64: ['n64', 'nintendo64'],
  gb: ['gb', 'gameboy'], gbc: ['gbc', 'gameboycolor'], gba: ['gba', 'gameboyadvance'], nds: ['nds', 'nintendods'],
  genesis: ['genesis', 'megadrive', 'md', 'segagenesis'], sega32x: ['32x', 'sega32x'], saturn: ['saturn', 'segasaturn'], dreamcast: ['dreamcast', 'dc'],
  mastersystem: ['mastersystem', 'sms'], gamegear: ['gamegear', 'gg'], xbox: ['xbox', 'xboxoriginal', 'xboxclassic'], xbox360: ['xbox360', 'x360'],
  wii: ['wii'], wiiu: ['wiiu'], gamecube: ['gamecube', 'gc', 'ngc', 'gcn'], '3do': ['3do'], atomiswave: ['atomiswave', 'aws'], naomi: ['naomi']
};
const folderKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function platformForFolder(path) {
  const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
  const name = folderKey(parts[parts.length - 1]);
  if (!name) return null;
  const list = window.__platformsCache || [];
  // 1) a platform whose slug, short name or full name IS the folder name; 2) a known alias (only if that platform exists here)
  const direct = list.filter((p) => [p.slug, p.short_name, p.name].map(folderKey).includes(name));
  if (direct.length === 1) return direct[0].slug;
  if (direct.length > 1) return null; // ambiguous: don't guess
  for (const [slug, aliases] of Object.entries(FOLDER_ALIASES)) {
    if (aliases.map(folderKey).includes(name) && list.some((p) => p.slug === slug)) return slug;
  }
  return null;
}
function suggestPlatformFromPath() {
  const sel = $('#source-platform');
  if (!sel) return;
  if (sel.dataset.auto !== '1' && sel.dataset.touched === '1') return; // the person chose by hand: leave it alone
  const slug = platformForFolder($('#source-path').value);
  const note = $('#source-platform-note');
  if (slug && [...sel.options].some((o) => o.value === slug)) {
    sel.value = slug;
    if (note) note.textContent = `Picked from the folder name (${sel.options[sel.selectedIndex].text}). Change it if that's wrong.`;
    sel.dataset.auto = '1';
  } else {
    if (note) note.textContent = '';
    // A suggestion made for an earlier folder must not linger: back to the first entry, as when the form opens.
    if (sel.dataset.auto === '1' && sel.options.length) sel.selectedIndex = 0;
    sel.dataset.auto = '';
  }
}

function showAddSource(initialPath) {
  const panel = $('#add-source-panel');
  panel.classList.remove('hidden');
  const input = $('#source-path');
  if (initialPath) input.value = initialPath;
  suggestPlatformFromPath();
  input.focus();
  // Bring the panel into view BELOW the pinned header (scrollIntoView alone slid its title underneath it).
  const view = $('#view-settings'), anchor = $('.settings-anchor');
  if (view && anchor) {
    const gap = 12;
    const top = panel.getBoundingClientRect().top - anchor.getBoundingClientRect().bottom - gap;
    if (top < 0 || top > view.clientHeight * 0.5) view.scrollBy({ top, behavior: 'smooth' });
  }
}

$('#source-platform')?.addEventListener('change', (e) => { if (e.isTrusted) { e.target.dataset.touched = '1'; e.target.dataset.auto = ''; $('#source-platform-note').textContent = ''; } });
$('#add-source').addEventListener('click', () => showAddSource(''));
// A path typed or pasted by hand also suggests its platform (on leaving the field, so half-typed names don't flicker).
$('#source-path')?.addEventListener('change', suggestPlatformFromPath);
$('#cancel-source').addEventListener('click', () => {
  $('#add-source-panel').classList.add('hidden');
  $('#browser').classList.add('hidden');
  $('#browse-source').classList.remove('is-on');
  const ps = $('#source-platform'); if (ps) { ps.dataset.touched = ''; ps.dataset.auto = ''; }
});

$('#create-source').addEventListener('click', async () => {
  const path = $('#source-path').value.trim();
  if (!path) return toast('Enter a folder path', true);
  const platform = $('#source-platform').value;
  if (!platform) return toast('Pick the platform for this folder', true);
  let scanned;
  try {
    // An active folder browser shows its chosen path in the Path field; when
    // the field was filled directly the browser starts hidden — both work.
    toast('Adding folder…', false, { busy: true });
    const created = await api('/sources', {
      method: 'POST',
      body: JSON.stringify({
        path,
        name: $('#source-name').value.trim() || undefined,
        platform_hint: platform,
        recursive: $('#source-recursive').checked
      })
    });
    toast(`Added ${created.name} — scanning…`, false, { busy: true });
    $('#add-source-panel').classList.add('hidden');
    $('#browser').classList.add('hidden');
    $('#source-path').value = '';
    $('#source-name').value = '';
    if ($('#source-platform').options.length) $('#source-platform').selectedIndex = 0;
    $('#source-platform').dataset.touched = ''; $('#source-platform').dataset.auto = ''; $('#source-platform-note').textContent = '';

    await loadSources();   // its card, where the progress shows
    scanned = beginScan(created.id);
    const r = await api(`/sources/${created.id}/scan`, {
      method: 'POST',
      body: JSON.stringify({ enrich: true })
    });
    toast(t('ROMs found in {name}: {added}.', { name: created.name, added: r.added }) + enrichedNote(r.enriched) + unlistedNote(r));
    await Promise.all([loadSources(), loadPlatforms()]);
    loadLibrary();
  } catch (err) {
    toast(err.message, true);
  } finally {
    scanned?.();
  }
});

$('#scan-all').addEventListener('click', async (e) => {
  const btn = e.target;
  btn.disabled = true;
  btn.textContent = '↻ Scanning…';
  const scanned = beginScan('all');
  try {
    const r = await api('/sources/scan', { method: 'POST', body: JSON.stringify({ enrich: true }) });
    const added = r.sources.reduce((n, s) => n + s.added, 0);
    const enriched = r.sources.reduce((n, s) => n + (s.enriched || 0), 0);
    toast(t('Sources scanned: {sources}. New ROMs: {added}.', { sources: r.sources.length, added }) + enrichedNote(enriched));
    await Promise.all([loadSources(), loadPlatforms()]);
    loadLibrary();
  } catch (err) {
    toast(err.message, true);
  } finally {
    scanned();
    btn.disabled = false;
    btn.textContent = '↻ Scan all';
  }
});

$('#browse-source').addEventListener('click', async () => {
  // Toggle; the button keeps its label so the Path row never changes width.
  const br = $('#browser');
  if (!br.classList.contains('hidden')) { state.browseSeq = (state.browseSeq || 0) + 1; br.classList.add('hidden'); $('#browse-source').classList.remove('is-on'); return; }
  $('#browse-source').classList.add('is-on');
  await browseTo($('#source-path').value.trim() || null);
});

async function browseTo(path, { selectOnOpen = false } = {}) {
  const browser = $('#browser');
  browser.classList.remove('hidden');
  // Say so while the server reads the folder (a busy NAS or network share can take a few seconds), and ignore an
  // answer that arrives after a newer request or after the panel was closed.
  const seq = state.browseSeq = (state.browseSeq || 0) + 1;
  $('#browser-dirs').innerHTML = '<div class="side-empty"><span class="spin" aria-hidden="true"></span>Reading the folder…</div>';
  $('#browser-up').disabled = true;
  $('#browser-use').disabled = true;
  // The browser opens below the Add-folder form: bring it into view so the
  // folder list is never silently off-screen with no scrollbar in sight.
  requestAnimationFrame(() => browser.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  try {
    const data = await api(`/sources/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`);
    if (seq !== state.browseSeq) return; // a newer click, or the panel was closed
    $('#browser-use').disabled = false;
    $('#browser-up').disabled = !data.parent;
    state.browsePath = data.path;
    $('#browser-path').textContent = data.path;
    // A folder row both navigates INTO it (double-click / chevron) and selects it
    // (single click highlights + fills the Path field). The explicit button
    // confirms without needing to discover the path-breadcrumb click target.
    $('#browser-dirs').innerHTML = (data.dirs.length
      ? data.dirs.map((d) => `<button class="browser-dir" data-dir="${esc(d.path)}"><span aria-hidden="true">🗀</span><span class="browser-dir-name">${esc(d.name)}</span><span class="browser-dir-go" title="Open">›</span></button>`).join('')
      : '<div class="side-empty">No subfolders — use this folder as-is.</div>');

    $$('.browser-dir', $('#browser-dirs')).forEach((b) => {
      // Single click: select (highlight + fill the Path field immediately).
      b.addEventListener('click', (e) => {
        if (e.target.closest('.browser-dir-go')) return; // handled below
        $$('.browser-dir.is-current', $('#browser-dirs')).forEach((x) => x.classList.remove('is-current'));
        b.classList.add('is-current');
        $('#source-path').value = b.dataset.dir;
        suggestPlatformFromPath();
      });
      // Chevron / double-click: drill in without changing the selection.
      const open = (e) => { e.stopPropagation(); browseTo(b.dataset.dir); };
      $('.browser-dir-go', b)?.addEventListener('click', open);
      b.addEventListener('dblclick', () => browseTo(b.dataset.dir));
    });

    if (selectOnOpen) { $('#source-path').value = data.path; suggestPlatformFromPath(); }

    $('#browser-up').onclick = () => {
      if (data.parent) browseTo(data.parent);
    };

    // Confirm + cancel live under the list so they can't scroll off-screen.
    $('#browser-use').onclick = () => {
      const chosen = $('#source-path').value.trim() || data.path;
      $('#source-path').value = chosen;
      suggestPlatformFromPath();
      browser.classList.add('hidden');
      $('#browse-source').classList.remove('is-on');
      toast(`Path selected: ${chosen}`);
      $('#source-name')?.focus();
    };
    $('#browser-cancel').onclick = () => {
      browser.classList.add('hidden');
      $('#browse-source').classList.remove('is-on');
    };

    // Keep the legacy affordance too: clicking the current path selects it.
    $('#browser-path').onclick = () => {
      $('#source-path').value = data.path;
      suggestPlatformFromPath();
      toast('Path selected');
    };
  } catch (err) {
    if (seq !== state.browseSeq) return;
    // Never leave an empty panel: say what went wrong and offer another try.
    $('#browser-dirs').innerHTML = `<div class="side-empty">Could not read that folder (${esc(err.message)}). <button class="btn btn-sm" id="browser-retry" type="button">Try again</button></div>`;
    $('#browser-retry').onclick = () => browseTo(path, { selectOnOpen });
    $('#browser-up').disabled = !state.browsePath;
    $('#browser-use').disabled = true;
  }
}

/* ─────────────────────────── metadata settings ─────────────────────────── */

/* LaunchBox: a free local database. No key: the admin downloads it once, the server indexes it, lookups are local. */
let lbTimer = null;
async function renderLaunchBox() {
  const box = $('#launchbox-card');
  if (!box) return;
  const canEdit = authState.user?.role === 'admin';
  const s = await api('/metadata/launchbox');
  const running = s.job.state === 'downloading' || s.job.state === 'importing';
  const when = s.imported_at ? new Date(s.imported_at).toLocaleString() : null;
  box.innerHTML = `
    <div class="provider-head">
      <span class="pill ${s.available ? 'ok' : ''}">${s.available ? 'active' : 'not downloaded'}</span>
      <span class="name">LaunchBox</span>
      <a class="docs" href="https://gamesdb.launchbox-app.com/" target="_blank" rel="noreferrer">about ↗</a>
    </div>
    <p class="provider-note">A free game database that lives on this server: no key, no limit, and lookups are instant. It matches by exact name, so it fills in games the other providers cannot find. It is tried after IGDB. Download it once (about 110 MB), then update it whenever you like.</p>
    ${s.available ? `<p class="hint">${esc([t('Games indexed: {games} (with covers {covers})', { games: s.games.toLocaleString(), covers: s.covers.toLocaleString() }),
      s.has_spines ? t('with spine art: {count}', { count: s.spines.toLocaleString() }) : '', s.has_discs ? t('with disc art: {count}', { count: s.discs.toLocaleString() }) : '', s.has_backs ? t('with box backs: {count}', { count: s.backs.toLocaleString() }) : '', s.has_art ? t('with backgrounds: {count}', { count: s.fanarts.toLocaleString() }) : '',
      t('{size} on disk', { size: fmtBytes(s.bytes) }), t('updated {when}', { when })].filter(Boolean).join(' · '))}</p>${s.has_spines && s.has_discs && s.has_backs ? '' : `<p class="hint">${esc(t('This copy was made before all the case pictures (spine, disc and box back) were kept. Press Update database to get them on the Physical shelf.'))}</p>`}${s.has_art ? '' : `<p class="hint">${esc(t('This copy was made before logos, banners and backgrounds were kept. Press Update database to get them for your Library games.'))}</p>`}` : ''}
    ${running ? `
      <div class="lb-progress"><span class="spin" aria-hidden="true"></span><span class="lb-msg">${esc(s.job.message || 'Working…')}</span>
        <div class="lb-bar"><i style="width:${Number(s.job.pct) || 0}%"></i></div><b>${Number(s.job.pct) || 0}%</b></div>`
      : s.job.state === 'error' ? `<p class="provider-banner is-warn">${esc(s.job.message)}</p>`
      : s.job.state === 'done' ? `<p class="provider-banner is-ok">${esc(s.job.message)}</p>` : ''}
    <div class="provider-actions">
      ${canEdit ? `<button class="btn btn-sm btn-primary" data-act="lb-update" ${running ? 'disabled' : ''}>${s.available ? 'Update database' : 'Download database'}</button>` : ''}
      <span class="provider-result"></span>
    </div>`;
  $('[data-act="lb-update"]', box)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = '<span class="spin" aria-hidden="true"></span>Starting…';
    try { await api('/metadata/launchbox/update', { method: 'POST' }); } catch (err) { toast(err.message, true); }
    renderLaunchBox().catch(() => {});
  });
  clearTimeout(lbTimer);
  if (running) lbTimer = setTimeout(() => { if ($('#launchbox-card')) renderLaunchBox().catch(() => {}); }, 2000);
}

/**
 * Credential forms. Secrets are never echoed back — a field shows "set" or
 * "not set", and typing in it replaces the stored value.
 */
function renderProviderForms(config, status = []) {
  const wrap = $('#provider-forms');
  if (!config) return;
  // Server-wide credentials are admin-only end to end — the module itself is
  // hidden for members, and the API enforces requireAdmin on writes/tests.
  const canEdit = authState.user?.role === 'admin';

  wrap.innerHTML = config.providers.map((p) => {
    const isEnabled = status.find((s) => s.id === p.id)?.enabled;
    // ScreenScraper banner depends on BOTH halves of the picture: the shared
    // default flag (server-wide) and which dev/login halves are actually set.
    const fieldByKey = (k) => p.fields.find((f) => f.key === k) || {};
    const isSet = (f) => Boolean(f.set);
    const ssDevId = fieldByKey('SS_DEV_ID');
    const ssDevPw = fieldByKey('SS_DEV_PASSWORD');
    const ssUser = fieldByKey('SS_USER');
    const ssPass = fieldByKey('SS_PASSWORD');
    const usingSharedDev = ssDevId.source === 'shared' || ssDevPw.source === 'shared';
    const hasOwnDev = (isSet(ssDevId) && !usingSharedDev) || (isSet(ssDevPw) && !usingSharedDev);
    const hasLogin = isSet(ssUser) && isSet(ssPass);
    const ssBanner = p.id === 'screenscraper' ? (
      !config.sharedDevDefault && !hasOwnDev
        ? `<p class="provider-banner is-warn">${t('No shared developer credentials on this server, so all four fields are required: leaving the Developer fields blank cannot work here. Get a free dev pair via “get credentials” (a forum request), or ask whoever runs this server to set {first} and {second}.', { first: '<code>SS_DEV_ID_SHARED</code>', second: '<code>SS_DEV_PASSWORD_SHARED</code>' })}</p>`
        : usingSharedDev && !hasLogin
          ? `<p class="provider-banner">${t('Shared developer credentials are active: now add your own screenscraper.fr account username and password below, then Save. (A shared dev pair has a slower shared quota; your own pair later gets your own faster quota.)')}</p>`
          : usingSharedDev
            ? `<p class="provider-banner is-ok">Running on shared developer credentials + your login. Paste your own dev pair any time for your own faster quota.</p>`
            : ''
    ) : '';
    return `
    <div class="provider-block" data-provider="${esc(p.id)}">
      <div class="provider-head">
        <span class="pill ${isEnabled ? 'ok' : ''}">${isEnabled ? 'active' : 'not configured'}</span>
        <span class="name">${esc(p.label)}</span>
        <a class="docs" href="${esc(p.docs)}" target="_blank" rel="noreferrer">get credentials ↗</a>
      </div>
      <p class="provider-note">${esc(t(p.note))}</p>
      ${ssBanner}
      <div class="provider-fields">
        ${p.fields.map((f) => {
          const sharedActive = f.shared && f.source === 'shared';
          return `
          <div class="provider-field">
            <span>${esc(t(f.label))}${f.required && !f.shared ? ' *' : ''}</span>
            <input
              type="${f.secret ? 'password' : 'text'}"
              name="${esc(f.key)}"
              data-secret="${f.secret ? '1' : '0'}"
              placeholder="${
                f.locked_by_env ? 'set by an environment variable'
                : f.set && !sharedActive ? '•••••••• (stored — type to replace)'
                : sharedActive ? 'shared default in use — type yours to override'
                : p.id === 'screenscraper' && f.shared ? 'required — blank only works with a shared pair'
                : (f.required ? 'required' : 'optional')
              }"
              autocomplete="off"
              ${f.locked_by_env || !canEdit ? 'disabled title="Only an admin can change server credentials"' : ''}
            />
            <span class="state">${
              f.locked_by_env ? 'set by environment'
              : sharedActive ? 'shared default'
              : (f.set ? 'stored (yours)' : 'not set')
            }</span>
          </div>`;
        }).join('')}
      </div>
      <div class="provider-actions">
        ${canEdit ? '<button class="btn btn-sm btn-primary" data-act="save-provider">Save</button>' : ''}
        ${canEdit ? '<button class="btn btn-sm" data-act="test-provider">Test connection</button>' : ''}
        <span class="provider-result"></span>
      </div>
      ${canEdit && p.id === 'screenscraper' && (config.sharedDevDefault || p.fields.some((f) => f.source === 'database' && (f.key === 'SS_DEV_ID' || f.key === 'SS_DEV_PASSWORD')))
        ? `<div class="provider-actions" style="margin-top:8px">
             <button class="btn btn-sm btn-ghost" data-act="clear-own-dev">Use shared dev credentials</button>
           </div>`
        : ''}
    </div>`;
  }).join('');

  renderLaunchBox().catch(() => {});
  const keyName = '<code>GAMESAUCE_SECRET_KEY</code>';
  $('#encryption-note').innerHTML = config.encryption.key_source === 'env'
    ? t('Credentials are encrypted at rest (AES-256-GCM) with the key from {name}.', { name: keyName })
    : `${t('Credentials are encrypted at rest (AES-256-GCM).')} <strong>${t('The key is currently kept in {file} next to the database.', { file: '<code>data/secret.key</code>' })}</strong> ${t('That protects against someone reading a copy of the database, not against someone with access to the whole data folder. Set {name} to move the key out.', { name: keyName })}`;

  $$('.provider-block', wrap).forEach((block) => {
    const providerId = block.dataset.provider;

    $('[data-act="save-provider"]', block)?.addEventListener('click', async (e) => {
      const fields = {};
      for (const input of $$('input', block)) {
        // Blank means "leave as it was" unless the user is clearing on purpose,
        // so we only send what was typed.
        if (input.disabled || input.value === '') continue;
        fields[input.name] = input.value;
      }
      if (!Object.keys(fields).length) return toast('Nothing to save — type a value first', true);

      const btn = e.target;
      btn.disabled = true;
      try {
        const res = await api('/metadata/providers', { method: 'PUT', body: JSON.stringify({ fields }) });
        renderProviderForms({ ...res, encryption: res.encryption }, res.status);
        toast(res.rejected?.length ? t('Saved. Fields refused: {count}', { count: res.rejected.length }) : t('Credentials saved'), Boolean(res.rejected?.length));
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    });

    $('[data-act="clear-own-dev"]', block)?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Use shared dev credentials?',
        body: 'Forgets your own dev ID/password and falls back to the shared default. Your site login is untouched.',
        okLabel: 'Use shared',
        danger: true
      });
      if (!ok) return;
      try {
        const res = await api('/metadata/providers', {
          method: 'PUT',
          body: JSON.stringify({ fields: { SS_DEV_ID: '', SS_DEV_PASSWORD: '' } })
        });
        renderProviderForms({ ...res, encryption: res.encryption }, res.status);
        toast('Back on the shared dev credentials');
      } catch (err) {
        toast(err.message, true);
      }
    });

           $('[data-act="test-provider"]', block)?.addEventListener('click', async (e) => {
      const out = $('.provider-result', block);
      out.textContent = 'testing…';
      out.className = 'provider-result';
      try {
        const res = await api('/metadata/providers/test', {
          method: 'POST', body: JSON.stringify({ provider: providerId })
        });
        if (res.ok) {
          out.textContent = providerId === 'screenscraper' && res.detail?.today != null
            ? `works — ${res.detail.today}/${res.detail.max} requests used today`
            : `works${res.detail?.sample ? ` — “${res.detail.sample}”` : ''}${res.detail?.cover === false ? ' (no cover art returned — key valid, art missing for this title)' : ''}`;
          out.classList.add('ok');
        } else {
          out.textContent = res.hint ? `${res.error} — ${res.hint}` : (res.error || 'failed');
          out.classList.add('bad');
          out.style.maxWidth = '420px';
        }
      } catch (err) {
        out.textContent = err.message;
        out.classList.add('bad');
      }
    });
  });
}

/* ─────────────────────────── DAT files ─────────────────────────── */

const DAT_STATUS_META = {
  verified: { label: 'Verified', color: '#34d399' },
  named: { label: 'Matched by name', color: '#38bdf8' },
  bad: { label: 'Bad dump', color: '#f87171' },
  variant: { label: 'Variant', color: '#fbbf24' },
  'not-in-dat': { label: 'Not in DAT', color: '#64748b' },
  unchecked: { label: 'Unchecked', color: '#334155' }
};

async function loadDats() {
  const data = await api('/dats');
  const { coverage } = data;

  // Platform picker, grouped by family.
  const sel = $('#dat-platform');
  if (sel.options.length <= 1) {
    sel.innerHTML = '<option value="auto">Detect platform from the DAT name</option>' + groupedOptions(data.platforms);
  }

  const total = coverage.total || 0;
  const counts = coverage.status || {};
  const order = ['verified', 'named', 'variant', 'bad', 'not-in-dat', 'unchecked'];

  $('#dat-coverage').innerHTML = total ? `
    <div class="coverage-bar">
      ${order.map((k) => {
        const n = counts[k] || 0;
        if (!n) return '';
        return `<i style="width:${(n / total) * 100}%;background:${DAT_STATUS_META[k].color}" title="${t(DAT_STATUS_META[k].label)}: ${n}"></i>`;
      }).join('')}
    </div>
    <div class="coverage-legend">
      ${order.filter((k) => counts[k]).map((k) =>
        `<span><b style="background:${DAT_STATUS_META[k].color}"></b>${t(DAT_STATUS_META[k].label)} ${counts[k]}</span>`).join('')}
      <span style="margin-left:auto">${total} ROMs</span>
    </div>
  ` : '<div class="side-empty">No ROMs yet.</div>';

  // Completeness: for each DAT, the games it lists (the total possible) against the games held (achieved), a game counting once whatever its region.
  const bars = data.items.filter((d) => d.games > 0).sort((a, b) => (b.games_have / b.games) - (a.games_have / a.games));
  const row = (label, segs, text) => `<div class="hbar">
      <span class="hbar-name">${label}</span>
      <span class="hbar-track">${segs.map(([k, n, tot]) => `<i class="${k}" style="width:${(n / tot) * 100}%"></i>`).join('')}</span>
      <span class="hbar-num">${text}</span>
    </div>`;
  const num = (n, tot) => `<b>${n.toLocaleString()}</b> / ${tot.toLocaleString()} <small>${tot ? Math.round((n / tot) * 1000) / 10 : 0}%</small>`;
  $('#dat-chart').innerHTML = bars.length ? `<h3 style="margin:14px 0 8px">${t('Collection completeness')}</h3>
    ${bars.map((d) => `<div class="hbar-group" title="${esc(d.name)}">
      <div class="hbar-title">${esc(d.name)}</div>
      ${row(t('Whole'), [['k-rom', d.games_rom, d.games], ['k-phys', d.games_physical, d.games], ['k-dig', d.games_digital, d.games]], num(d.games_have, d.games))}
      ${d.sets > 0 ? '' : row(t('ROMs'), [['k-rom', d.in_rom, d.games]], num(d.in_rom, d.games)) + row(t('Physical'), [['k-phys', d.in_physical, d.games]], num(d.in_physical, d.games)) + row(t('Digital'), [['k-dig', d.in_digital, d.games]], num(d.in_digital, d.games))}
    </div>`).join('')}
    <div class="hbar-legend"><span><b class="k-rom"></b>ROM library</span><span><b class="k-phys"></b>Physical shelf</span><span><b class="k-dig"></b>Digital</span><span>The whole bar counts a game under the first of these that holds it. A game counts once whatever its region, across everyone on this server.</span></div>` : '';

  $('#dat-list').innerHTML = data.items.length ? data.items.map((d) => {
    const have = d.roms_matched || 0;
    const want = d.missing_count ?? Math.max(0, (d.entries || 0) - have);
    return `
    <div class="source-card" data-dat="${d.id}">
      <div class="source-top">
        <span class="source-name">${esc(d.name)}</span>
        ${d.source ? `<span class="pill accent">${esc(String(d.source).toLowerCase() === 'unknown' ? t('Unknown source') : d.source)}</span>` : ''}
        ${d.platform_short ? `<span class="pill">${esc(d.platform_short)}</span>` : ''}
        <div class="source-actions">
          <button class="btn btn-sm" data-act="have-want">Have/want</button>
          <button class="btn btn-sm btn-danger" data-act="delete-dat">Remove</button>
        </div>
      </div>
      <div class="source-stats">
        ${d.games > 0 && !d.sets ? `<span>${t('Games: {count}', { count: `<b>${d.games.toLocaleString()}</b>` })}</span>
        <span>${t('Have: {count}', { count: `<b style="color:var(--good)">${d.games_have.toLocaleString()}</b>` })}</span>
        <span>${t('Missing: {count}', { count: `<b style="color:var(--warn)">${(d.games - d.games_have).toLocaleString()}</b>` })}</span>
        ${d.games_physical || d.games_digital ? `<span class="note">${[t('As ROMs: {count}', { count: d.games_rom.toLocaleString() }), d.games_physical ? t('On the shelf: {count}', { count: d.games_physical.toLocaleString() }) : '', d.games_digital ? t('In Digital: {count}', { count: d.games_digital.toLocaleString() }) : ''].filter(Boolean).join(' · ')}</span>` : ''}
        <span class="note">${t('Releases: {count}', { count: d.entries.toLocaleString() })}</span>` : `<span>${t('Entries: {count}', { count: `<b>${d.entries.toLocaleString()}</b>` })}</span>
        <span>${t('Have: {count}', { count: `<b style="color:var(--good)">${have.toLocaleString()}</b>` })}</span>
        <span>${t('Missing: {count}', { count: `<b style="color:var(--warn)">${want.toLocaleString()}</b>` })}</span>`}
        ${d.version ? `<span>${esc(t('Version: {version}', { version: d.version }))}</span>` : ''}
        <span>${esc(t('Imported: {when} UTC', { when: d.imported_at }))}</span>
      </div>
    </div>
  `}).join('') : '<div class="side-empty">No DAT files imported yet.</div>';

  $$('[data-dat]').forEach((card) => {
    $('[data-act="delete-dat"]', card).addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Remove this DAT?',
        body: 'ROMs keep their titles but lose its verification.',
        okLabel: 'Remove',
        danger: true
      });
      if (!ok) return;
      try {
        await api(`/dats/${card.dataset.dat}`, { method: 'DELETE' });
        toast('DAT removed');
        await loadDats();
        loadLibrary();
      } catch (err) { toast(err.message, true); }
    });

    $('[data-act="have-want"]', card).addEventListener('click', () => openHaveWant(Number(card.dataset.dat)));
  });
}

/**
 * Have/want: what one DAT lists vs what this library holds. Missing means the
 * DAT knows the dump but nothing in the library matched it.
 */
const hwState = { datId: null, want: 'missing', q: '', offset: 0, total: 0, byGame: true };

async function openHaveWant(datId) {
  hwState.datId = datId;
  hwState.want = 'missing';
  hwState.q = '';
  hwState.offset = 0;
  $('#hw-search').value = '';
  $$('#hw-tabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.hw === 'missing'));
  $('#have-want').classList.remove('hidden');
  await loadHaveWant(true);
  $('#have-want').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadHaveWant(reset = false) {
  if (hwState.datId == null) return;
  if (reset) hwState.offset = 0;

  const params = new URLSearchParams({
    want: hwState.want,
    limit: '100',
    offset: String(hwState.offset)
  });
  if (hwState.q) params.set('q', hwState.q);
  if (hwState.byGame) params.set('group', 'game');   // an arcade DAT is already one line per game, so the server ignores this there

  const data = await api(`/dats/${hwState.datId}/have-want?${params}`);
  hwState.total = data.total;
  $('#hw-bygame-wrap').classList.toggle('hidden', data.datfile.sets > 0);

  const have = data.datfile.roms_matched || 0;
  const want = data.datfile.missing_count ?? Math.max(0, (data.datfile.entries || 0) - have);

  $('#hw-title').textContent = t('Have / want: {name}', { name: data.datfile.name });
  $('#hw-summary').textContent = [
    t('In the DAT: {entries}. Have: {have}. Missing: {missing}.', { entries: data.datfile.entries.toLocaleString(), have: have.toLocaleString(), missing: want.toLocaleString() }),
    t(hwState.want === 'missing'
      ? '“Missing” = in the DAT but matched by nothing in your library.'
      : hwState.want === 'have'
        ? '“Have” = DAT entries matched by a ROM in your library.'
        : 'Everything this DAT lists, flagged by whether you hold it.')].join(' ');

  if (data.group === 'game') {
    $('#hw-summary').textContent = [
      t('Games in the DAT: {games}. Have: {have}. Missing: {missing}.', { games: data.games.toLocaleString(), have: data.games_have.toLocaleString(), missing: (data.games - data.games_have).toLocaleString() }),
      t('A game counts once whatever its region, and is held as a ROM, on the Physical shelf or in Digital (anyone on this server).')].join(' ');
  }
  const items = data.items.map((e) => `
    <div class="result-row ${e.have ? 'ok' : 'err'}">
      <span class="status"></span>
      <span class="name">${esc(e.title)}${e.releases > 1 ? ` <span class="note">(${esc(t('Releases: {count}', { count: e.releases }))})</span>` : ''}${e.rom_name && e.rom_name !== e.title ? ` <span class="note">(${esc(e.rom_name)})</span>` : ''}</span>
      <span class="note">${e.have ? (e.libs || ['rom']).map((l) => `<span class="lib-chip k-${l === 'rom' ? 'rom' : l === 'physical' ? 'phys' : 'dig'}">${l === 'rom' ? 'ROM' : l === 'physical' ? 'Physical' : 'Digital'}</span>`).join(' ') : 'missing'}</span>
    </div>
  `).join('');

  $('#hw-list').innerHTML = (reset ? '' : $('#hw-list').innerHTML) + (items || '');
  if (!$('#hw-list').innerHTML) {
    $('#hw-list').innerHTML = hwState.want === 'missing'
      ? '<div class="side-empty">Nothing missing — you hold every entry in this DAT.</div>'
      : '<div class="side-empty">No entries match.</div>';
  }
  hwState.offset += data.items.length;
  $('#hw-more').classList.toggle('hidden', hwState.offset >= hwState.total);
}

let hwSearchTimer;
$('#hw-search').addEventListener('input', (e) => {
  clearTimeout(hwSearchTimer);
  hwSearchTimer = setTimeout(() => {
    hwState.q = e.target.value.trim();
    loadHaveWant(true);
  }, 200);
});

$$('#hw-tabs button').forEach((b) => b.addEventListener('click', () => {
  hwState.want = b.dataset.hw;
  $$('#hw-tabs button').forEach((x) => x.classList.toggle('is-active', x === b));
  loadHaveWant(true);
}));

$('#hw-bygame').addEventListener('change', (e) => { hwState.byGame = e.target.checked; loadHaveWant(true); });
$('#hw-more').addEventListener('click', () => loadHaveWant(false));
$('#hw-close').addEventListener('click', () => $('#have-want').classList.add('hidden'));

async function rematchDats({ force = false } = {}) {
  try {
    const r = await api('/dats/rematch', { method: 'POST', body: JSON.stringify({ force }) });
    toast([t('ROMs checked: {checked}. Matched: {matched}.', { checked: r.checked, matched: r.matched }),
      r.mame_titled ? t('MAME titles from the name list: {count}.', { count: r.mame_titled }) : '',
      r.renamed ? t('Retitled: {count}.', { count: r.renamed }) : '',
      r.bad ? t('Bad dumps: {count}.', { count: r.bad }) : ''].filter(Boolean).join(' '));
    await loadDats();
    loadLibrary();
  } catch (err) {
    toast(err.message, true);
  }
}

$('#dat-upload').addEventListener('click', async (e) => {
  const file = $('#dat-file').files?.[0];
  if (!file) return toast('Choose a .dat file first', true);

  const btn = e.target;
  btn.disabled = true;
  btn.textContent = 'Importing…';
  try {
    const fd = new FormData();
    fd.append('dat', file);
    fd.append('platform', $('#dat-platform').value);

    const res = await fetch('/api/dats', {
      method: 'POST', credentials: 'same-origin',
      headers: { Authorization: `Bearer ${sessionStorage.getItem('gamesauce_token') || ''}` },
      body: fd
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Import failed');

    toast((data.kind === 'mame-names'
      ? [t('MAME name list loaded. Names: {count}.', { count: data.names.toLocaleString() }),
        t('MAME ROMs titled: {titled} / {total}.', { titled: data.matched, total: data.mame_roms }),
        data.dat_matched !== undefined ? t('Arcade games matched: {count}.', { count: data.dat_matched.toLocaleString() }) : '']
      : [t('Entries imported: {count} ({platform}).', { count: data.entries.toLocaleString(), platform: data.platform_name }),
        data.sets ? t('Sets by name: {count}.', { count: data.sets.toLocaleString() }) : '']).filter(Boolean).join(' '));
    $('#dat-file').value = '';
    await loadDats();
    // A MAME name list is applied server-side already; the checksum re-match would
    // only replace the toast with a misleading "0 matched".
    if (data.kind === 'mame-names') loadLibrary();
    else await rematchDats();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Import';
  }
});

$('#dat-rematch').addEventListener('click', () => rematchDats());
$('#dat-rematch-force').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: 'Overwrite hand-edited titles?',
    body: 'Replaces titles you edited by hand with the DAT canonical titles.',
    okLabel: 'Overwrite',
    danger: true
  });
  if (!ok) return;
  rematchDats({ force: true });
});

/* ─────────────────────────── database tools (admin) ─────────────────────────── */

function renderDbTools(facets) {
  const box = $('#db-health');
  // Whether the panel itself shows is the Settings tiles' business; the counts are only filled in for an admin.
  if (!box || authState.user?.role !== 'admin') return;

  const stats = facets.stats || {};
  const orphaned = stats.orphaned || 0;
  const missingSourced = stats.missing_sourced || 0;
  const neverEnriched = stats.never_enriched || 0;
  const importedSeed = stats.imported_or_seed || 0;

  box.innerHTML = `
    <div><span>Library ROMs (visible)</span><b>${stats.roms || 0}</b></div>
    <div><span>Hidden</span><b>${stats.hidden || 0}</b></div>
    <div><span>Missing files (drive offline)</span><b>${missingSourced}</b></div>
    <div><span>Orphaned (no valid source)</span><b>${orphaned}</b></div>
    <div><span>Never enriched</span><b>${neverEnriched}</b></div>
    <div><span>Added through Add ROMs</span><b>${importedSeed}</b></div>
  `;
}

/**
 * Orphan-only view. Now just flips the orphan flag and reuses the normal
 * library loader (same grid, filters, selection, chips) instead of a bespoke
 * renderer that could drift out of sync.
 */
async function loadLibraryOrphans(options = {}) {
  const keepSelection = options.keepSelection === true;
  const selectedBefore = keepSelection ? [...state.selected] : [];
  state.orphan = true;
  state.platform = 'all';
  if (!keepSelection) { state.q = ''; $('#search').value = ''; }
  if (keepSelection) state.selected = new Set(selectedBefore);
  await loadLibrary();
}

$('#db-health-refresh')?.addEventListener('click', async () => {
  try {
    const facets = await api('/roms/facets');
    renderDbTools(facets);
    toast('Counts refreshed');
  } catch (err) {
    toast(err.message, true);
  }
});

$('#db-show-orphans')?.addEventListener('click', () => openLibraryFor('orphan'));

// Clear cover art for one chosen platform (counts first, then confirms).
async function fillClearCoversPlatforms() {
  const sel = $('#db-clear-covers-platform');
  if (!sel || sel.dataset.filled) return;
  if (!(window.__platformsCache || []).length) {
    try { window.__platformsCache = (await api('/platforms')).items; } catch { return; }
  }
  sel.dataset.filled = '1';
  sel.innerHTML = platformOptions({ selected: 'mame', excludeOther: false });
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-mod="db"], [data-group], #settings-tiles')) setTimeout(fillClearCoversPlatforms, 50); });
$('#db-clear-covers-platform')?.addEventListener('focus', fillClearCoversPlatforms);

$('#db-clear-covers')?.addEventListener('click', async () => {
  await fillClearCoversPlatforms();
  const slug = $('#db-clear-covers-platform')?.value || 'mame';
  const pname = $('#db-clear-covers-platform')?.selectedOptions?.[0]?.textContent || slug;
  try {
    const info = await api('/roms/clear-covers', { method: 'POST', body: JSON.stringify({ platform: slug }) });
    if (!info.would_clear) return toast(`No ${pname} covers to clear`);
    const ok = await confirmDialog({
      title: `Clear covers on ${info.would_clear} ${pname} ROM${info.would_clear === 1 ? '' : 's'}?`,
      body: 'Removes the cover art only. Titles, other metadata and the ROM files are not touched.',
      okLabel: 'Clear covers',
      danger: true
    });
    if (!ok) return;
    const r = await api('/roms/clear-covers', { method: 'POST', body: JSON.stringify({ platform: slug, dry_run: false }) });
    toast(`Cleared covers on ${r.cleared} ${pname} ROM${r.cleared === 1 ? '' : 's'}`);
    loadLibrary();
  } catch (err) { toast(err.message, true); }
});

// Unused files in storage: look first, then clear out what the look found.
let storageScan = null;
async function checkStorage() {
  const box = $('#storage-report'), clr = $('#storage-clear'), rel = $('#storage-reattach'); if (!box) return;
  box.textContent = 'Looking…'; clr?.classList.add('hidden'); rel?.classList.add('hidden');
  try {
    storageScan = await api('/admin/storage/unused');
    const rows = storageScan.groups.filter((g) => g.files);
    const rl = storageScan.relink;
    if (!rows.length && !rl.files) { box.textContent = 'Nothing unused: every file in storage is in use.'; return; }
    const relHtml = rl.files ? `<div><b>${rl.files.toLocaleString()}</b> file${rl.files === 1 ? '' : 's'} (${fmtBytes(rl.bytes)}) belong to a game that has lost track of ${rl.files === 1 ? 'it' : 'them'}: <b>Re-attach</b> gives ${rl.files === 1 ? 'it' : 'them'} back. Clear out leaves ${rl.files === 1 ? 'it' : 'them'} alone.<div style="opacity:.7;font-size:.9em;word-break:break-all">${rl.sample.map(esc).join('<br>')}</div></div>` : '';
    box.innerHTML = `${relHtml}${rows.map((g) => `<div>${esc(g.label)}: <b>${g.files.toLocaleString()}</b> file${g.files === 1 ? '' : 's'}, ${fmtBytes(g.bytes)}${g.sample?.length ? `<div style="opacity:.7;font-size:.9em;word-break:break-all">${g.sample.map(esc).join('<br>')}${g.files > g.sample.length ? `<br>…and ${g.files - g.sample.length} more` : ''}</div>` : ''}</div>`).join('')}<div style="margin-top:4px"><b>${fmtBytes(storageScan.total_bytes)}</b> can be cleared.</div>`;
    clr?.classList.toggle('hidden', !storageScan.total_files); rel?.classList.toggle('hidden', !rl.files);
  } catch (err) { box.textContent = ''; toast(err.message, true); }
}
$('#storage-check')?.addEventListener('click', checkStorage);
$('#storage-reattach')?.addEventListener('click', async () => {
  try {
    const r = await api('/admin/storage/reattach', { method: 'POST', body: JSON.stringify({}) });
    toast(`Gave back ${r.reattached.toLocaleString()} file${r.reattached === 1 ? '' : 's'}${r.skipped ? `; ${r.skipped} skipped` : ''}`);
    await checkStorage();
  } catch (err) { toast(err.message, true); }
});
$('#storage-clear')?.addEventListener('click', async () => {
  if (!storageScan) return;
  const ok = await confirmDialog({ title: 'Clear out unused files?', body: `${storageScan.total_files.toLocaleString()} file${storageScan.total_files === 1 ? '' : 's'} (${fmtBytes(storageScan.total_bytes)}) will be deleted from storage.
This cannot be undone. Games, ROMs, saves and your own folders are not touched.`, okLabel: 'Clear out', danger: true });
  if (!ok) return;
  try {
    const r = await api('/admin/storage/clear', { method: 'POST', body: JSON.stringify({}) });
    toast(`Cleared ${r.removed.toLocaleString()} file${r.removed === 1 ? '' : 's'} (${fmtBytes(r.bytes)})${r.failed ? `; ${r.failed} could not be deleted` : ''}`);
    await checkStorage();
  } catch (err) { toast(err.message, true); }
});

// Games whose file is gone from its folder: look at them, or take them out (admin; locked games stay).
$('#db-show-missing')?.addEventListener('click', () => openLibraryFor('missing'));
document.addEventListener('click', (e) => { if (e.target.closest('[data-open-missing]')) openLibraryFor('missing'); });   // the notice under the Home rows
$('#db-purge-missing')?.addEventListener('click', async () => {
  let info;
  try { info = await api('/roms/missing', { method: 'DELETE' }); } catch (err) { return toast(err.message, true); }
  if (!info.missing) return toast('No missing games: nothing to remove');
  const sample = (info.sample || []).map((s) => s.title).join(', ');
  const ok = await confirmDialog({
    title: info.missing === 1 ? t('Remove 1 missing game?') : t('Remove {count} missing games?', { count: info.missing.toLocaleString() }),
    body: [
      t('Their file is gone from its folder, so they cannot be played. This takes them (and their imported pictures and manuals) out of the library; nothing on disk is touched. A scan that finds a file again would add it back as a new game.'),
      info.locked_kept ? t('Locked games that stay: {count}.', { count: info.locked_kept.toLocaleString() }) : '',
      '\n' + t('For example: {list}', { list: sample + (info.missing > 10 ? '…' : '') })
    ].filter(Boolean).join('\n'),
    okLabel: 'Remove', danger: true
  });
  if (!ok) return;
  try {
    const r = await api('/roms/missing?dry_run=0', { method: 'DELETE' });
    toast(t('Missing games removed: {count}.', { count: r.deleted.toLocaleString() }));
    await Promise.all([loadPlatforms(), checkStorage?.()]).catch(() => {});
    const facets = await api('/roms/facets'); renderDbTools(facets); loadLibrary();
  } catch (err) { toast(err.message, true); }
});

$('#db-purge-orphans')?.addEventListener('click', async () => {
  let info;
  try { info = await api('/roms', { method: 'DELETE' }); } catch (err) { return toast(err.message, true); }   // only counts: the very games it would take out
  if (!info.orphans) return toast('No orphaned ROMs — nothing to purge');
  // One question. (There was a second one about deleting files, whose Cancel did not cancel.)
  const ok = await confirmDialog({
    title: `Purge ${info.orphans} orphaned ROM${info.orphans === 1 ? '' : 's'}?`,
    body: 'This takes these games out of the library, with their saves and imported pictures and manuals. Their game files in your own folders are not touched. Locked games stay.',
    okLabel: 'Purge',
    danger: true
  });
  if (!ok) return;
  try {
    const r = await api('/roms?dry_run=0', { method: 'DELETE' });
    toast(`Purged ${r.deleted} orphaned ROM${r.deleted === 1 ? '' : 's'}`);
    const facets = await api('/roms/facets');
    renderDbTools(facets);
    await Promise.all([loadLibrary(), loadPlatforms()]);
  } catch (err) {
    toast(err.message, true);
  }
});

async function loadSettingsOld() {
  const [meta, facets] = await Promise.all([api('/metadata'), api('/roms/facets')]);
  const stats = facets.stats;

  renderProviderForms(meta.config, meta.providers);
  renderDbTools(facets);
  loadPlatformAdmin().catch((err) => toast(err.message, true));

  const counts = new Map(meta.counts.map((c) => [c.source, c.count]));
  const total = stats.roms || 0;
  const enriched = stats.enriched || 0;

  loadStatsPanel().catch(() => {});

  loadDats().catch((err) => toast(err.message, true));

  const ss = meta.providers.find((p) => p.id === 'screenscraper');
  $('#ss-quota').textContent = ss?.enabled
    ? (ss.quota?.today != null
        ? `ScreenScraper quota used today: ${ss.quota.today} / ${ss.quota.max}.`
        : 'ScreenScraper configured. Quota is reported after the first request.')
    : 'ScreenScraper is not configured yet — covers fall back to filename initials until credentials are set.';
}

// Metadata fetch runs as a SERVER job: it survives page refreshes and closing the tab.
// The UI just starts/stops it and polls; a floating pill shows progress in every view.
let enrichPollTimer = null;
let enrichWasRunning = false;
function renderEnrichJob(j) {
  const btn = $('#bulk-enrich');
  let pill = $('#enrich-pill');
  if (j?.running) {
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'enrich-pill';
      pill.className = 'enrich-pill';
      pill.innerHTML = '<div class="ep-text"></div><div class="ep-bar"><i></i></div><button class="btn btn-sm" id="enrich-stop">Stop</button>';
      document.body.appendChild(pill);
      $('#enrich-stop', pill).addEventListener('click', stopEnrichJob);
    }
    const pct = j.total ? Math.min(100, Math.round((j.done / j.total) * 100)) : 0;
    const platform = j.platform ? ` (${String(j.platform).toUpperCase()})` : '';
    $('.ep-text', pill).textContent = [`${t(j.stop ? 'Stopping…' : j.onlyMissingCovers ? 'Fetching missing covers' : 'Fetching metadata')}${platform} ${j.done} / ${j.total}`,
      t('Updated: {count}', { count: j.updated }), j.failed ? t('Failed: {count}', { count: j.failed }) : ''].filter(Boolean).join(' · ');
    $('.ep-bar i', pill).style.width = pct + '%';
    if (btn) btn.textContent = `✦ Fetching… ${j.done}/${j.total}`;
  } else {
    pill?.remove();
    if (btn) btn.textContent = '✦ Fetch metadata';
  }
}
async function pollEnrichJob() {
  let j = null;
  try { j = await api('/roms/bulk/enrich-job'); } catch { return; }
  renderEnrichJob(j);
  if (j.running) { enrichWasRunning = true; return; }
  clearInterval(enrichPollTimer); enrichPollTimer = null;
  if (enrichWasRunning) {
    enrichWasRunning = false;
    toast(`${j.stop ? 'Stopped: ' : 'Done: '}${j.updated} updated, ${j.skipped} no match/skipped, ${j.failed} failed${j.lastError && j.failed ? ` (e.g. ${String(j.lastError).slice(0, 80)})` : ''}`, !j.updated && j.failed > 0);
    await Promise.all([loadLibrary(), loadPlatforms()]);
  }
}
function startEnrichPolling() {
  if (enrichPollTimer) return;
  enrichPollTimer = setInterval(pollEnrichJob, 1500);
  pollEnrichJob();
}
async function stopEnrichJob() {
  try { renderEnrichJob(await api('/roms/bulk/enrich-job', { method: 'DELETE' })); } catch (err) { toast(err.message, true); }
}
async function bulkEnrich({ onlyMissingCovers = state.view === 'library' && state.cover === 'none' } = {}) {   // the Library's No cover filter on: only those games
  try {
    // With a platform selected in the Library, only that platform's games are looked up.
    const picked = state.view === 'library' && state.platform && state.platform !== 'all' ? [state.platform, ...(state.extraPlatforms || [])] : [];
    // The server looks up one platform per run. With several chips picked, ask which scope to use rather than quietly doing only the first.
    let platform = picked[0] || '';
    if (picked.length > 1) {
      const choice = await confirmChoice({ title: 'Fetch metadata for which games?', body: `You have ${picked.length} platforms selected (${picked.map((s) => s.toUpperCase()).join(', ')}). A metadata run covers one platform or the whole library.`, choices: [{ id: 'first', label: `Just ${picked[0].toUpperCase()}` }, { id: 'all', label: 'Whole library' }] });
      if (!choice) return;
      platform = choice === 'all' ? '' : picked[0];
    }
    const j = await api('/roms/bulk/enrich-job', { method: 'POST', body: JSON.stringify({ only_missing_covers: onlyMissingCovers, platform }) });
    enrichWasRunning = true;
    renderEnrichJob(j);
    startEnrichPolling();
  } catch (err) {
    if (/already in progress/i.test(err.message)) { startEnrichPolling(); toast('A metadata run is already in progress'); }
    else toast(err.message, true);
  }
}

$('#bulk-enrich').addEventListener('click', () => { if (enrichPollTimer && $('#enrich-pill')) stopEnrichJob(); else bulkEnrich(); });

/** Platform ids: check ours against each provider's list, show what is missing or wrong, and let the admin accept the suggested number. */
async function verifyPlatformIds() {
  const box = $('#pid-report'); if (!box) return;
  const PROV = { screenscraper: 'ScreenScraper', thegamesdb: 'TheGamesDB' };
  box.classList.remove('hidden'); box.innerHTML = '<p class="hint">Checking against the providers…</p>';
  let r;
  try { r = await api('/metadata/platform-ids'); } catch (err) { box.innerHTML = `<p class="hint">${esc(err.message)}</p>`; return; }
  const sum = Object.entries(r.counts).map(([k, c]) => `<b>${PROV[k] || k}</b>: ${c.ok} of ${c.checked} fine${c.missing ? `, ${c.missing} with no number` : ''}${c.unresolved ? `, ${c.unresolved} not on its list` : ''}${c.suspicious ? `, ${c.suspicious} that look like the wrong console` : ''}`).join('<br>');
  const label = { missing: 'no number', unresolved: 'number not on the provider\'s list', suspicious: 'number is a different console' };
  const rows = r.rows.map((x, i) => {
    const sug = x.suggestion;
    return `<div class="pid-row" data-i="${i}">
      <div class="pid-what"><b>${esc(x.name)}</b> <span class="note">(${esc(x.slug)}) · ${esc(PROV[x.provider] || x.provider)} · ${label[x.status]}${x.current ? `: ${x.current.id}${x.current.name ? ` = ${esc(x.current.name)}` : ''}` : ''}</span></div>
      <div class="pid-fix">${sug ? `<span class="note">Likely: <b>${sug.id}</b> ${esc(sug.name)} (${sug.score}% alike)</span> <button class="btn btn-sm${x.confident ? ' btn-primary' : ''}" data-pid-use="${i}" title="Save ${sug.id} as this platform's ${esc(PROV[x.provider] || x.provider)} number">Use ${sug.id}</button>${x.candidates.length > 1 ? `<span class="note"> Others: ${x.candidates.slice(1).map((c) => `${c.id} ${esc(c.name)}`).join(' · ')}</span>` : ''}` : '<span class="note">No close match by name: look it up on the provider\'s site and type it into the platform\'s edit form.</span>'}</div>
    </div>`;
  }).join('');
  const sure = r.rows.filter((x) => x.confident && x.suggestion);
  box.innerHTML = `<p class="hint" style="margin-top:10px">${sum}${r.notes?.length ? `<br><span class="note">${r.notes.map(esc).join(' ')}</span>` : ''}</p>
    ${rows ? `${sure.length ? `<div style="margin:6px 0"><button class="btn btn-sm btn-primary" id="pid-apply-all" title="Save every suggestion that is a close name match">Use ${sure.length} close match${sure.length === 1 ? '' : 'es'}</button></div>` : ''}<div class="pid-list">${rows}</div>` : '<p class="hint"><b>Everything checks out.</b></p>'}`;
  const save = async (x) => api(`/platforms/${encodeURIComponent(x.slug)}`, { method: 'PATCH', body: JSON.stringify({ [x.field]: x.suggestion.id }) });
  $$('[data-pid-use]', box).forEach((b) => b.addEventListener('click', async () => {
    const x = r.rows[Number(b.dataset.pidUse)];
    try { await save(x); toast(`${x.name}: ${PROV[x.provider]} number set to ${x.suggestion.id}`); b.closest('.pid-row').classList.add('pid-done'); b.disabled = true; loadPlatformAdmin?.(); loadPlatforms?.(); } catch (err) { toast(err.message, true); }
  }));
  $('#pid-apply-all', box)?.addEventListener('click', async () => {
    let n = 0;
    for (const x of sure) { try { await save(x); n++; } catch { /* the rest still go */ } }
    toast(`Saved ${n} platform number${n === 1 ? '' : 's'}`); loadPlatformAdmin?.(); loadPlatforms?.(); verifyPlatformIds();
  });
}
$('#check-ss-systems').addEventListener('click', verifyPlatformIds);

/**
 * Find ScreenScraper's number for a platform by looking at its logo: ScreenScraper's own list of systems, each with its number, name and logo.
 * Part one sets your platforms' logos beside the ones their saved number gives (a wrong number shows as a different console); part two searches the list.
 */
async function openSsIds() {
  const box = $('#ssid-panel'); if (!box) return;
  box.classList.remove('hidden'); box.innerHTML = `<p class="hint">${esc(t('Asking ScreenScraper for its list of systems…'))}</p>`;
  let cat, plats;
  try { [cat, plats] = await Promise.all([api('/metadata/screenscraper/catalog'), api('/platforms/all')]); } catch (err) { box.innerHTML = `<p class="hint">${esc(err.message)}</p>`; return; }
  const systems = cat.systems, byId = new Map(systems.map((s) => [s.id, s]));
  const items = (plats.items || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const STOP = new Set(['the', 'and', 'of', 'system', 'console', 'sega', 'nintendo', 'sony', 'microsoft', 'atari', 'computer']);
  const words = (x) => String(x || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
  const alike = (a, b) => { const wb = new Set(words(b)); return words(a).some((w) => wb.has(w) || [...wb].some((x) => x.length > 3 && w.length > 3 && (x.includes(w) || w.includes(x)))); };
  // How alike two console names are, 0 to 1: Roman numerals read as numbers, a name with no number taken as number 1, and different numbers never alike.
  const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6' };
  const keyWords = (x) => { let w = String(x || '').toLowerCase().replace(/\([^)]*\)/g, ' ').split(/[^a-z0-9]+/).filter((v) => v && !STOP.has(v)).map((v) => ROMAN[v] || v); return w; };
  const likeness = (a, b) => {
    let wa = keyWords(a), wb = keyWords(b); if (!wa.length || !wb.length) return 0;
    const nums = (w) => w.filter((v) => /^\d+$/.test(v)).join(',');
    let na = nums(wa), nb = nums(wb); if (!na) na = '1'; if (!nb) nb = '1';
    if (na !== nb) return 0;
    const A = new Set(wa.filter((v) => !/^\d+$/.test(v))), B = new Set(wb.filter((v) => !/^\d+$/.test(v)));
    if (!A.size && !B.size) return 1;   // only numbers left ("Nintendo 64" with the brand dropped), and they are the same
    const common = [...A].filter((v) => B.has(v)).length;
    return common ? common / new Set([...A, ...B]).size : 0;
  };
  /** ScreenScraper's systems that read like this name, best first (a short or alternative name counts too). */
  const guess = (name, short) => systems.map((x) => ({ x, sc: Math.max(likeness(name, x.name), likeness(short || '', x.short || ''), likeness(name, x.short || '')) })).filter((g) => g.sc >= 0.5).sort((a, b) => b.sc - a.sc || a.x.id - b.x.id);
  const bestSlug = (sysName) => { let top = null; for (const p of items) { const sc = Math.max(likeness(p.name, sysName), likeness(p.short_name || '', sysName)); if (sc >= 0.5 && (!top || sc > top.sc)) top = { p, sc }; } return top?.p.slug || ''; };
  const logo = (id) => (byId.get(id)?.has_logo ? `<img class="ssid-logo" loading="lazy" src="/api/metadata/screenscraper/system-logo/${id}" alt="" />` : '<span class="ssid-none">no logo</span>');
  const mine = (p) => (p.logo_v ? `<img class="ssid-logo" loading="lazy" src="/api/platforms/${encodeURIComponent(p.slug)}/logo?v=${p.logo_v}" alt="" />` : '<span class="ssid-none">no logo</span>');
  const optionsFor = (pick) => `<option value="">${esc(t('Choose a platform…'))}</option>` + items.map((p) => `<option value="${esc(p.slug)}"${p.slug === pick ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  const save = async (slug, id) => {
    try {
      await api(`/platforms/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify({ screenscraper_id: id }) });
      let msg = `${slug}: ${t('ScreenScraper number set to {n}', { n: id })}`;
      if ($('#ssid-logo')?.checked) {   // the logo it has was fetched for the old number: clear it and fetch the new one
        const r = await api('/art/platform-logos/refresh', { method: 'POST', body: JSON.stringify({ slug }) }).catch((err) => ({ got: false, why: err.message }));
        msg += r.got ? ` ${t('The logo was replaced.')}` : ` ${t('The old logo was cleared. No new logo: {why}', { why: r.why || '' })}`;
      }
      toast(msg); loadPlatformAdmin?.(); loadPlatforms?.(); openSsIds();
    } catch (err) { toast(err.message, true); }
  };
  // Under a row that looks wrong: the ScreenScraper system whose name reads like the platform's, with its logo, and a button to use its number.
  const fixLine = (p) => {
    const g = guess(p.name, p.short_name).filter((x) => x.x.id !== Number(p.screenscraper_id))[0];
    return g
      ? `<span class="ssid-fix"><span class="note">${esc(t('Likely:'))}</span> <span class="ssid-theirs">${logo(g.x.id)}</span> <b>${g.x.id}</b> ${esc(g.x.name)} <button type="button" class="btn btn-sm btn-primary" data-ssid-fix="${esc(p.slug)}" data-ssid-id="${g.x.id}">${esc(t('Fix: use {n}', { n: g.x.id }))}</button></span>`
      : `<span class="ssid-fix"><span class="note">${esc(t('No obvious match.'))}</span> <button type="button" class="btn btn-sm" data-ssid-search="${esc(p.name)}">${esc(t('Search for it'))}</button></span>`;
  };
  const rows = items.filter((p) => p.screenscraper_id != null).map((p) => {
    const s = byId.get(Number(p.screenscraper_id)), ok = s && (alike(p.name, s.name) || alike(p.name, s.short));
    return `<div class="ssid-row${ok ? '' : ' is-off'}"><span class="ssid-mine">${mine(p)}</span><span class="ssid-name"><b>${esc(p.name)}</b> <span class="note">${esc(p.slug)}</span></span>
      <span class="ssid-id">${Number(p.screenscraper_id)}</span><span class="ssid-theirs">${logo(Number(p.screenscraper_id))}</span>
      <span class="ssid-name">${s ? esc(s.name) : esc(t('not on ScreenScraper\'s list'))}${ok ? '' : ` <span class="pill warn">${esc(t('looks different'))}</span>`}</span>${ok ? '' : fixLine(p)}</div>`;
  }).join('');
  box.innerHTML = `<div class="ssid-head"><b>${esc(t('Your platforms and the logo their number gives'))}</b> <button type="button" class="btn btn-sm btn-ghost" id="ssid-close">${esc(t('Close'))}</button></div>
    <label class="policy-row" style="margin:4px 0"><input type="checkbox" id="ssid-logo" checked /> <span>${esc(t('When I fix or use a number, also clear the platform\'s logo and fetch the one ScreenScraper has for the new number'))}</span></label>
    <p class="hint" style="margin:4px 0 8px">${esc(t('On each row: your logo, then ScreenScraper\'s logo and name for the number saved on the platform. Rows that look different are the ones to check.'))}</p>
    <div class="ssid-list">${rows || `<p class="hint">${esc(t('No platform has a ScreenScraper number yet.'))}</p>`}</div>
    <div class="ssid-head" style="margin-top:14px"><b>${esc(t('Find a number'))}</b></div>
    <input id="ssid-q" class="search" type="search" placeholder="${esc(t('Type a system name or number, for example Capcom or 6'))}" style="width:100%;max-width:420px" />
    <div id="ssid-found" class="ssid-list" style="margin-top:8px"></div>`;
  $('#ssid-close').onclick = () => box.classList.add('hidden');
  box.querySelector('.ssid-list').onclick = (e) => {
    const f = e.target.closest('[data-ssid-fix]'); if (f) return save(f.dataset.ssidFix, Number(f.dataset.ssidId));
    const q = e.target.closest('[data-ssid-search]'); if (q) { const inp = $('#ssid-q'); inp.value = q.dataset.ssidSearch; paint(); inp.scrollIntoView({ block: 'center' }); inp.focus(); }
  };
  const found = $('#ssid-found');
  const paint = () => {
    const q = $('#ssid-q').value.trim().toLowerCase();
    const hits = !q ? [] : systems.filter((s) => String(s.id) === q || s.name.toLowerCase().includes(q) || (s.short || '').toLowerCase().includes(q)).slice(0, 30);
    found.innerHTML = !q ? `<p class="hint">${esc(t('Type to search ScreenScraper\'s systems.'))}</p>` : hits.length ? hits.map((s) => `<div class="ssid-row"><span class="ssid-theirs">${logo(s.id)}</span><span class="ssid-id">${s.id}</span><span class="ssid-name">${esc(s.name)}</span>
        <span class="ssid-use"><select class="select" aria-label="${esc(t('Platform to use it for'))}">${optionsFor(bestSlug(s.name))}</select> <button type="button" class="btn btn-sm" data-ssid-use="${s.id}">${esc(t('Use'))}</button></span></div>`).join('') : `<p class="hint">${esc(t('Nothing matches.'))}</p>`;
  };
  $('#ssid-q').oninput = paint; paint();
  found.onclick = (e) => { const b = e.target.closest('[data-ssid-use]'); if (!b) return; const slug = b.parentElement.querySelector('select').value; if (!slug) return toast(t('Choose a platform first.'), true); save(slug, Number(b.dataset.ssidUse)); };
}
$('#find-ss-ids')?.addEventListener('click', openSsIds);
// Links within Platforms (down to Platform ids, and back to the top) scroll the page; they do not change the address.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-jump]'); if (!a) return;
  e.preventDefault();
  if (a.dataset.jump === 'top') {   // the top of the page: the pinned tiles and this screen's heading
    for (let el = a.parentElement; el; el = el.parentElement) { const o = getComputedStyle(el).overflowY; if ((o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight) el.scrollTop = 0; }
    window.scrollTo({ top: 0 });
  } else document.querySelector(a.dataset.jump)?.scrollIntoView({ block: 'start' });
});

/* ─────────────────────────── platforms (admin) ─────────────────────────── */

async function loadPlatformAdmin() {
  const list = $('#platform-admin-list');
  const form = $('#platform-add-form');
  const msg = $('#platform-admin-msg');
  if (!list || !form) return;
  if (authState.user?.role !== 'admin') return;

  // Hide the details form until "Add platform" is clicked; the add button
  // sits uppermost, form next, listing last (order requested).
  form.classList.add('hidden');
  $('#platform-add-toggle')?.addEventListener('click', () => {
    form.classList.remove('hidden');
    // The Settings header is pinned to the top, so leave room for it or the form's first fields sit underneath it.
    const pinned = document.querySelector('.settings-anchor');
    const addBar = document.querySelector('.platform-add-bar'); // the sticky "Add platform" bar sits under the header too
    form.style.scrollMarginTop = ((pinned ? pinned.offsetHeight : 0) + (addBar ? addBar.offsetHeight : 0) + 12) + 'px';
    requestAnimationFrame(() => form.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    form.querySelector('input')?.focus({ preventScroll: true });
  });
  $('#platform-add-cancel')?.addEventListener('click', () => form.classList.add('hidden'));
  // Slug: suggested from the name (lowercase letters and digits) until the person types their own.
  {
    const nameIn = form.querySelector('[name="name"]'), slugIn = form.querySelector('[name="slug"]');
    if (nameIn && slugIn && !nameIn.dataset.slugWired) {
      nameIn.dataset.slugWired = '1';
      slugIn.addEventListener('input', () => { slugIn.dataset.own = slugIn.value ? '1' : ''; });
      nameIn.addEventListener('input', () => { if (!slugIn.dataset.own) slugIn.value = nameIn.value.toLowerCase().replace(/[^a-z0-9]+/g, ''); });
    }
  }

  let items = [], storeLogos = {};
  try {
    const data = await api('/platforms/all');
    items = data.items || []; storeLogos = data.store_logos || {};
  } catch (err) {
    list.innerHTML = `<div class="side-empty">${esc(err.message || 'Could not load platforms')}</div>`;
    return;
  }
  if (!items.length) {
    list.innerHTML = '<div class="side-empty">No platforms in the catalogue.</div>';
    return;
  }

  const byFamily = new Map();
  for (const p of items) {
    const fam = p.family || 'Others';
    if (!byFamily.has(fam)) byFamily.set(fam, []);
    byFamily.get(fam).push(p);
  }

  // What each platform looks like, shown on its row without opening Edit: its colour (the swatch, with the code as the hover text and in the line below) and its logo.
  const hexOk = (c) => /^#[0-9a-f]{6}$/i.test(c || '');
  const logoHtml = (slug, v, plate) => (v ? `<span class="lib-logo plat-logo${plate ? ' on-plate' : ''}"><img src="/api/platforms/${encodeURIComponent(slug)}/logo?v=${v}" alt="" loading="lazy" /></span>` : '<span class="lib-logo plat-logo plat-nologo" title="No logo yet: add one under Edit">no logo</span>');
  const platId = (p) => `<span class="plat-id" data-plat-id>${hexOk(p.accent) ? `<i class="plat-swatch" style="background:${esc(p.accent)}" title="Colour ${esc(p.accent)}" aria-label="Colour ${esc(p.accent)}"></i>` : '<i class="plat-swatch none" title="No colour set" aria-label="No colour set"></i>'}${logoHtml(p.slug, p.logo_v, p.logo_plate)}</span>`;
  const steamLogo = storeLogos.Steam;
  const steamRow = `
    <div class="section-label fam-head" style="margin-top:18px" data-fam="Steam"><span class="fam-name">Steam</span> <span class="note">a Digital store (not a platform): its logo is for the Steam button in the Digital Library</span> <span class="lib-logo fam-logo-box" data-famlogo-box="Steam">${steamLogo ? `<img src="/api/platforms/families/logo?family=Steam&v=${steamLogo.v}" alt="" />` : ''}</span> <label class="btn btn-sm btn-ghost" data-famlogo-pick="Steam" title="A logo for the Steam button in the Digital Library (shown when a person chose logos instead of chips)">Logo<input type="file" accept="image/jpeg,image/png,image/webp,image/svg+xml,.svg" hidden data-famlogo-file="Steam" /></label> <button class="btn btn-sm btn-ghost" data-famlogo-remove="Steam" ${steamLogo ? '' : 'hidden'} title="Remove the Steam logo">Remove logo</button> <label class="policy-row fam-plate" ${steamLogo ? '' : 'hidden'} title="For a logo drawn in black that vanishes on the dark theme: show it on a light plate when the theme is dark" style="margin:0"><input type="checkbox" data-famlogo-plate="Steam" ${steamLogo?.plate ? 'checked' : ''} /> <span>Light backing in dark mode</span></label></div>`;
  list.innerHTML = [...byFamily.entries()].map(([fam, plats]) => `
    <div class="section-label fam-head" style="margin-top:10px" data-fam="${esc(fam)}"><span class="fam-name">${esc(fam)}</span> <input type="color" class="fam-colour" data-fam-colour="${esc(fam)}" value="${esc(/^#[0-9a-f]{6}$/i.test(plats[0]?.family_colour || '') ? plats[0].family_colour : '#6b7280')}" title="The colour of the ${esc(fam)} chip (the platform chips keep their own colours)" aria-label="Colour of the ${esc(fam)} family" /> <button class="btn btn-sm btn-ghost" data-fam-colour-reset="${esc(fam)}" title="Back to the default colour for this family">Reset colour</button> <span class="lib-logo fam-logo-box" data-famlogo-box="${esc(fam)}">${plats[0]?.family_logo_v ? `<img src="/api/platforms/families/logo?family=${encodeURIComponent(fam)}&v=${plats[0].family_logo_v}" alt="" />` : ''}</span> <label class="btn btn-sm btn-ghost" data-famlogo-pick="${esc(fam)}" title="A logo for the ${esc(fam)} family, shown in the Library when several of its platforms are picked (optional; the system supplies none)">Logo<input type="file" accept="image/jpeg,image/png,image/webp,image/svg+xml,.svg" hidden data-famlogo-file="${esc(fam)}" /></label> <button class="btn btn-sm btn-ghost" data-famlogo-remove="${esc(fam)}" ${plats[0]?.family_logo_v ? '' : 'hidden'} title="Remove the family logo">Remove logo</button> <label class="policy-row fam-plate" ${plats[0]?.family_logo_v ? '' : 'hidden'} title="For a logo drawn in black that vanishes on the dark theme: show it on a light plate when the theme is dark" style="margin:0"><input type="checkbox" data-famlogo-plate="${esc(fam)}" ${plats[0]?.family_logo_plate ? 'checked' : ''} /> <span>Light backing in dark mode</span></label> <button class="btn btn-sm btn-ghost" data-fam-rename="${esc(fam)}" title="Rename this family for all ${plats.length} of its platforms (use an existing family's name to merge them)">Rename</button></div>
    ${plats.map((p) => `
      <div class="result-row ok" data-platform="${esc(p.slug)}" style="align-items:flex-start">
        <span class="status"></span>
        ${platId(p)}
        <span class="name">${esc(p.name)}<br /><span class="note">slug: ${esc(p.slug)} · colour: ${esc(hexOk(p.accent) ? p.accent : '—')} · ext: ${esc((p.extensions || []).join(', ') || '—')} · SS: ${p.screenscraper_id ?? '—'} · TGDB: ${p.tgdb_id ?? '—'}</span></span>
        <span class="note">
          <button class="btn btn-sm" data-pact="edit">Edit</button>
          <button class="btn btn-sm btn-danger" data-pact="delete">Delete</button>
        </span>
      </div>
      <div class="plat-edit hidden" data-pedit="${esc(p.slug)}" style="margin:6px 0 10px 18px;display:grid;gap:8px;grid-template-columns:1fr 1fr">
      </div>`).join('')}
  `).join('') + steamRow;

  makeFoldable(list, '.fam-head', 'platforms', (h) => h.dataset.fam);

  // Existing families, offered as suggestions in the Add and Edit forms (typing a new name still works).
  { const dl = $('#family-list'); if (dl) dl.innerHTML = [...byFamily.keys()].map((f) => `<option value="${esc(f)}"></option>`).join(''); }

  // Family colour: pick one and it saves when the picker closes; a colour that could not be seen on both themes is refused with the reason.
  $$('[data-fam-colour]', list).forEach((inp) => inp.addEventListener('change', async () => {
    try { await api('/platforms/families/colour', { method: 'PUT', body: JSON.stringify({ family: inp.dataset.famColour, colour: inp.value }) }); toast(`${inp.dataset.famColour} colour saved`); loadPlatforms(); }
    catch (err) { toast(err.message, true); loadPlatformAdmin(); }
  }));
  $$('[data-fam-colour-reset]', list).forEach((b) => b.addEventListener('click', async () => {
    try { await api('/platforms/families/colour', { method: 'PUT', body: JSON.stringify({ family: b.dataset.famColourReset, colour: '' }) }); toast('Back to the default colour'); loadPlatformAdmin(); loadPlatforms(); }
    catch (err) { toast(err.message, true); }
  }));

  // Family logo: uploads at once; the server's reason is shown if it is refused.
  $$('[data-famlogo-file]', list).forEach((inp) => inp.addEventListener('change', async () => {
    const f = inp.files?.[0]; if (!f) return;
    const fd = new FormData(); fd.append('logo', f); fd.append('family', inp.dataset.famlogoFile);
    try { await api('/platforms/families/logo', { method: 'POST', body: fd }); toast('Family logo saved'); loadPlatformAdmin(); loadPlatforms(); }
    catch (err) { toast(err.message, true); }
    inp.value = '';
  }));
  $$('[data-famlogo-plate]', list).forEach((inp) => inp.addEventListener('change', async () => {
    try { await api('/platforms/families/logo/plate', { method: 'PUT', body: JSON.stringify({ family: inp.dataset.famlogoPlate, plate: inp.checked }) }); toast(inp.checked ? 'Light backing on in dark mode' : 'Light backing off'); loadPlatforms(); }
    catch (err) { inp.checked = !inp.checked; toast(err.message, true); }
  }));
  $$('[data-famlogo-remove]', list).forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/platforms/families/logo?family=${encodeURIComponent(b.dataset.famlogoRemove)}`, { method: 'DELETE' }); toast('Family logo removed'); loadPlatformAdmin(); loadPlatforms(); }
    catch (err) { toast(err.message, true); }
  }));

  // Rename a whole family: the heading turns into a box. Enter saves, Escape cancels.
  $$('[data-fam-rename]', list).forEach((btn) => btn.addEventListener('click', () => {
    const from = btn.dataset.famRename, head = btn.closest('.fam-head');
    head.innerHTML = `<input class="search fam-input" value="${esc(from)}" maxlength="40" aria-label="New name for the ${esc(from)} family" style="max-width:260px" /> <button class="btn btn-sm btn-primary" data-fam-save>Save</button> <button class="btn btn-sm btn-ghost" data-fam-cancel>Cancel</button>`;
    const inp = $('.fam-input', head); inp.focus(); inp.select();
    const done = async () => {
      const to = inp.value.trim();
      if (!to || to === from) { loadPlatformAdmin(); return; }
      try {
        const r = await api('/platforms/families/rename', { method: 'POST', body: JSON.stringify({ from, to }) });
        toast(`${r.changed} platform${r.changed === 1 ? '' : 's'} moved to ${r.to}${r.merged ? ' (joined the existing family)' : ''}`);
        loadPlatformAdmin(); loadPlatforms(); loadSources?.();
      } catch (err) { toast(err.message, true); }
    };
    $('[data-fam-save]', head).onclick = done;
    $('[data-fam-cancel]', head).onclick = () => loadPlatformAdmin();
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } else if (e.key === 'Escape') loadPlatformAdmin(); });
  }));

  const fillEdit = (slug) => {
    const p = items.find((x) => x.slug === slug);
    if (!p) return;
    const host = list.querySelector(`[data-pedit="${CSS.escape(slug)}"]`);
    host.classList.remove('hidden');
    host.innerHTML = `
      <label class="field"><span>Name</span><input data-pf="name" value="${esc(p.name)}" /></label>
      <label class="field"><span>Short name</span><input data-pf="short_name" value="${esc(p.short_name)}" /></label>
      <label class="field"><span>Badge text <span class="note">(optional: the text on this platform's cover badges, in capitals. Empty = the short name, which is also what the chips show. Up to 12 characters)</span></span><input data-pf="badge" maxlength="12" placeholder="${esc(String(p.short_name).toUpperCase())}" value="${esc(p.badge || '')}" /></label>
      <label class="field"><span>Family</span><input data-pf="family" value="${esc(p.family || '')}" list="family-list" autocomplete="off" /></label>
      <label class="field"><span>Manufacturer</span><input data-pf="manufacturer" value="${esc(p.manufacturer || '')}" /></label>
      <label class="field"><span>Extensions (comma separated)</span><input data-pf="extensions" value="${esc((p.extensions || []).join(', '))}" /></label>
      <label class="field"><span>Generation</span><input data-pf="generation" value="${p.generation ?? ''}" /></label>
      <label class="field"><span>ScreenScraper id</span><input data-pf="screenscraper_id" value="${p.screenscraper_id ?? ''}" /></label>
      <label class="field"><span>TheGamesDB id</span><input data-pf="tgdb_id" value="${p.tgdb_id ?? ''}" /></label>
      <label class="field"><span>Accent colour</span><input data-pf="accent" value="${esc(p.accent || '')}" /></label>
      <div class="field" style="grid-column:1/-1"><span>Logo <span class="note">(optional: your own picture, shown beside the platform name in the Library. JPEG, PNG, WebP or SVG, up to 512 KB. The system supplies none.)</span></span>
        <div class="logo-edit" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="lib-logo" data-logo-box>${p.logo_v ? `<img src="/api/platforms/${encodeURIComponent(p.slug)}/logo?v=${p.logo_v}" alt="" />` : '<i class="note">none</i>'}</span>
          <label class="btn btn-sm" data-logo-pick title="Choose a logo picture">Choose logo<input type="file" accept="image/jpeg,image/png,image/webp,image/svg+xml,.svg" data-logo-file hidden /></label>
          <button type="button" class="btn btn-sm btn-ghost" data-logo-remove ${p.logo_v ? '' : 'hidden'} title="Remove this platform's logo">Remove logo</button>
          <label class="policy-row" style="margin:0" ${p.logo_v ? '' : 'hidden'} data-logo-plate-row title="For a logo drawn in black that vanishes on the dark theme: show it on a light plate when the theme is dark"><input type="checkbox" data-logo-plate ${p.logo_plate ? 'checked' : ''} /> <span>Light backing in dark mode</span></label>
          <label class="policy-row" style="margin:0" ${p.logo_v ? '' : 'hidden'} data-logo-text-row title="On the Xbox 360 look of Big Screen the blades show this platform's name instead of its logo (for a logo that does not suit a slim band)"><input type="checkbox" data-logo-text ${p.logo_text ? 'checked' : ''} /> <span>Show the name on Big Screen blades</span></label>
        </div>
      </div>
      <div class="field" style="grid-column:1/-1"><span>Icon</span>
        <div class="icon-pick" data-iconpick>${PLATFORM_ICON_TYPES.map((t) => `<button type="button" class="icon-opt${iconTypeFor(p) === t.id ? ' is-on' : ''}" data-icon="${t.id}" title="${esc(t.label)}" aria-label="${esc(t.label)}">${platformIconSvg({ ...p, icon: t.id }, 22)}<small>${esc(t.label)}</small></button>`).join('')}</div>
        <input type="hidden" data-pf="icon" value="${esc(p.icon || '')}" />
      </div>
      <div style="grid-column:1/-1;display:flex;gap:8px">
        <button class="btn btn-sm btn-primary" data-pact="save">Save</button>
        <button class="btn btn-sm btn-ghost" data-pact="cancel">Cancel</button>
      </div>`;
    host.querySelectorAll('[data-icon]').forEach((b) => b.addEventListener('click', () => {
      host.querySelectorAll('[data-icon]').forEach((x) => x.classList.toggle('is-on', x === b));
      host.querySelector('[data-pf="icon"]').value = b.dataset.icon;
    }));
    // Logo: uploads at once (it is not part of the Save button), with the server's reason if it is refused.
    const logoFile = host.querySelector('[data-logo-file]'), logoBox = host.querySelector('[data-logo-box]'), logoRm = host.querySelector('[data-logo-remove]');
    const repaintRowLogo = (v, plate) => { const t = list.querySelector(`[data-platform="${CSS.escape(slug)}"] .plat-logo`); if (t) t.outerHTML = logoHtml(slug, v, plate); };
    logoFile?.addEventListener('change', async () => {
      const f = logoFile.files?.[0]; if (!f) return;
      const fd = new FormData(); fd.append('logo', f);
      try {
        const j = await api(`/platforms/${encodeURIComponent(slug)}/logo`, { method: 'POST', body: fd });
        logoBox.innerHTML = `<img src="/api/platforms/${encodeURIComponent(slug)}/logo?v=${j.logo_v}" alt="" />`; logoRm.hidden = false; host.querySelector('[data-logo-plate-row]').hidden = false;
        repaintRowLogo(j.logo_v, host.querySelector('[data-logo-plate]')?.checked); toast('Logo saved'); loadPlatforms();
      } catch (err) { toast(err.message, true); }
      logoFile.value = '';
    });
    host.querySelector('[data-logo-plate]')?.addEventListener('change', async (e) => {
      try { await api(`/platforms/${encodeURIComponent(slug)}/logo/plate`, { method: 'PUT', body: JSON.stringify({ plate: e.target.checked }) }); list.querySelector(`[data-platform="${CSS.escape(slug)}"] .plat-logo`)?.classList.toggle('on-plate', e.target.checked); toast(e.target.checked ? 'Light backing on in dark mode' : 'Light backing off'); loadPlatforms(); }
      catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
    });
    host.querySelector('[data-logo-text]')?.addEventListener('change', async (e) => {
      try { await api(`/platforms/${encodeURIComponent(slug)}/logo/bladetext`, { method: 'PUT', body: JSON.stringify({ text: e.target.checked }) }); toast(e.target.checked ? 'The blades show the name' : 'The blades show the logo'); loadPlatforms(); }
      catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
    });
    logoRm?.addEventListener('click', async () => {
      try { await api(`/platforms/${encodeURIComponent(slug)}/logo`, { method: 'DELETE' }); logoBox.innerHTML = '<i class="note">none</i>'; logoRm.hidden = true; host.querySelector('[data-logo-plate-row]').hidden = true; repaintRowLogo(null, false); toast('Logo removed'); loadPlatforms(); }
      catch (err) { toast(err.message, true); }
    });
    host.querySelector('[data-pact="save"]').onclick = async () => {
      const body = {};
      host.querySelectorAll('[data-pf]').forEach((inp) => { body[inp.dataset.pf] = inp.value.trim(); });
      try {
        await api(`/platforms/${slug}`, { method: 'PATCH', body: JSON.stringify(body) });
        toast('Platform updated');
        await loadPlatformAdmin();
        loadPlatforms();
      } catch (err) { toast(err.message, true); }
    };
    host.querySelector('[data-pact="cancel"]').onclick = () => { host.classList.add('hidden'); host.innerHTML = ''; };
  };

  list.querySelectorAll('[data-platform]').forEach((row) => {
    const slug = row.dataset.platform;
    row.querySelector('[data-pact="edit"]').onclick = () => fillEdit(slug);
    row.querySelector('[data-pact="delete"]').onclick = async () => {
      const ok = await confirmDialog({
        title: `Delete platform “${slug}”?`,
        body: 'ROMs on it move to Other unless you purge them first.',
        okLabel: 'Delete',
        danger: true
      });
      if (!ok) return;
      try {
        const r = await api(`/platforms/${slug}?reassign=other`, { method: 'DELETE' });
        toast(r.reassigned ? `Deleted; ${r.reassigned} ROM(s) moved to Other` : 'Platform deleted');
        await loadPlatformAdmin();
        loadPlatforms();
        loadLibrary();
      } catch (err) {
        // Most likely still has ROMs and the caller must decide explicitly.
        if (String(err.message).includes('still has')) {
          const again = await confirmDialog({
            title: 'Platform still has ROMs',
            body: `${err.message}\n\nDelete anyway and move them to Other?`,
            okLabel: 'Move to Other',
            danger: true
          });
          if (!again) return;
          try {
            const r2 = await api(`/platforms/${slug}?reassign=other`, { method: 'DELETE' });
            toast(`Deleted; ${r2.reassigned} ROM(s) moved to Other`);
            await loadPlatformAdmin();
            loadPlatforms();
            loadLibrary();
          } catch (e2) { toast(e2.message, true); }
          return;
        }
        toast(err.message, true);
      }
    };
  });

  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = {};
    for (const [k, v] of fd.entries()) body[k] = String(v).trim();
    if (msg) msg.textContent = 'Adding…';
    try {
      await api('/platforms', { method: 'POST', body: JSON.stringify(body) });
      form.reset();
      form.classList.add('hidden');
      if (msg) msg.textContent = 'Added. It is live in the sidebar now.';
      await loadPlatformAdmin();
      loadPlatforms();
    } catch (err) {
      if (msg) msg.textContent = '';
      toast(err.message, true);
    }
  };
}

/* ─────────────────────────── collections ─────────────────────────── */

/* ─────────────────────────── Digital Library: see public/digital.js ─────────────────────────── */

async function initSteamPanel() {
  const status = $('#steam-status'), id = $('#steam-id'), key = $('#steam-key');
  const paint = (s) => {
    id.value = s.steam_id || '';
    key.value = ''; key.placeholder = s.connected ? 'Saved (leave empty to keep it)' : '32 letters and numbers';
    $('#steam-sync').classList.toggle('hidden', !s.connected); $('#steam-remove').classList.toggle('hidden', !s.connected);
    status.textContent = s.connected
      ? `Connected.${s.last_sync ? ` Last fetched ${s.last_sync} UTC (${s.games.toLocaleString()} games).` : ' Press Fetch my games.'}${s.last_error ? ' Problem: ' + s.last_error : ''}`
      : 'Not connected.';
  };
  try { paint((await api('/digital')).steam); } catch (err) { status.textContent = err.message; }
  $('#steam-form').onsubmit = async (e) => {
    e.preventDefault();
    try { paint(await api('/digital/steam', { method: 'PUT', body: JSON.stringify({ steam_id: id.value, key: key.value }) })); toast('Steam details saved'); }
    catch (err) { toast(err.message, true); }
  };
  $('#steam-sync').onclick = async () => {
    const b = $('#steam-sync'); b.disabled = true;
    try { const r = await api('/digital/steam/sync', { method: 'POST' }); paint(r); toast(`${r.count.toLocaleString()} Steam games fetched`); }
    catch (err) { toast(err.message, true); try { paint((await api('/digital')).steam); } catch { /* keep the message */ } }
    b.disabled = false;
  };
  $('#steam-remove').onclick = async () => {
    if (!(await confirmDialog({ title: 'Remove Steam?', body: 'This removes your Steam key, your games list, and your favourites, hidden games and play-button choices from game-sauce. Nothing changes on Steam.', okLabel: 'Remove', danger: true }))) return;
    try { paint(await api('/digital/steam', { method: 'DELETE' })); toast('Steam removed'); } catch (err) { toast(err.message, true); }
  };
}

// The covers on a collection's card are fanned out like a hand of cards: the newest in the middle and on top, the rest
// alternating to each side. --o is how many places a cover sits from the middle, --d the same without the side.
function fanHtml(covers = []) {
  if (!covers.length) return '<i class="fan-empty"></i>';
  const n = covers.length;
  const places = Array.from({ length: n }, (_, i) => i - (n - 1) / 2).sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
  return covers.map((url, i) => `<img loading="lazy" src="${esc(thumb(url))}" alt="" style="--o:${places[i]};--d:${Math.abs(places[i])};z-index:${10 - Math.round(Math.abs(places[i]) * 2)}" />`).join('');
}

/** The list of collections, or the one that is open (state.openCollectionId), redrawn after anything changes it. */
async function loadCollections() {
  if (state.openCollectionId) return openCollection(state.openCollectionId);
  const { items } = await api('/collections');
  if (state.openCollectionId) return;   // one was opened while the list was on its way
  showCollectionPage(false);
  const wrap = $('#collections');
  wrap.innerHTML = items.length ? items.map((c) => `
    <div class="collection-card" data-collection="${c.id}" role="button" tabindex="0">
      <div class="collection-covers">${fanHtml(c.covers)}</div>
      <div class="collection-name" translate="no">${esc(c.name)}</div>
      ${c.description ? `<div class="collection-desc" translate="no">${esc(c.description)}</div>` : ''}
      <div class="collection-count">${c.count ? `${c.count} ${c.count === 1 ? 'game' : 'games'} →` : 'No games yet →'}</div>
    </div>
  `).join('') : '<div class="empty"><h2>No collections yet</h2><p>Group ROMs into sets like “Co-op nights”.</p></div>';

  $$('[data-collection]', wrap).forEach((el) => {
    const open = () => openCollection(Number(el.dataset.collection));
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

function showCollectionPage(on) {
  $('#collection-page').classList.toggle('hidden', !on);
  $('#collections').classList.toggle('hidden', on);
  $('#view-collections > .toolbar').classList.toggle('hidden', on);
}

function collectionGameHtml(r) {
  const initials = r.title.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return `
    <div class="coll-game">
      <div class="coll-game-art">
        <button type="button" class="coll-game-cover" data-rom-open="${r.id}" aria-label="${esc(r.title)}">
          <span class="coll-game-initials">${esc(initials)}</span>
          ${r.cover_url ? `<img loading="lazy" src="${esc(thumb(r.cover_url))}" alt="" onload="this.previousElementSibling.hidden=true" onerror="this.hidden=true" />` : ''}
        </button>
        <button type="button" class="coll-game-remove" data-coll-remove="${r.id}" title="Remove from this collection (game stays in library)" aria-label="Remove from this collection (game stays in library)">✕</button>
        ${r.playable ? `<button type="button" class="coll-game-play" data-coll-play="${r.id}" title="Play ${esc(r.title)} in the browser" aria-label="Play ${esc(r.title)} in the browser"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg></button>` : ''}
      </div>
      <div class="coll-game-title" translate="no">${esc(r.title)}</div>
      <div class="coll-game-sub" translate="no">${esc(r.platform_short)}${r.release_year ? ` · ${esc(r.release_year)}` : ''}</div>
    </div>`;
}

async function openCollection(id) {
  state.openCollectionId = id;
  let c;
  try { c = await api(`/collections/${id}`); }
  catch (err) { state.openCollectionId = null; toast(err.message, true); return loadCollections(); }
  if (state.openCollectionId !== id) return;   // the person has moved on
  const page = $('#collection-page');
  const fresh = page.dataset.collection !== String(id) || page.classList.contains('hidden');
  page.dataset.collection = id;
  page.innerHTML = `
    <header class="coll-head">
      <button type="button" class="coll-back" data-act="all-collections"><span aria-hidden="true">←</span> <span>Collections</span></button>
      <div class="coll-head-row">
        <div>
          <h1 class="coll-title" translate="no">${esc(c.name)}</h1>
          ${c.description ? `<p class="coll-desc" translate="no">${esc(c.description)}</p>` : ''}
          <div class="coll-number">${c.items.length} ${c.items.length === 1 ? 'game' : 'games'}</div>
        </div>
        <div class="coll-actions">
          <button type="button" class="btn btn-primary btn-sm" data-act="add-games">＋ Add games</button>
          <button type="button" class="btn btn-danger btn-sm" data-act="delete-collection">Delete collection</button>
        </div>
      </div>
    </header>
    ${c.items.length ? `<div class="coll-grid">${c.items.map(collectionGameHtml).join('')}</div>` : '<div class="empty"><h2>Empty collection</h2></div>'}
  `;
  showCollectionPage(true);
  if (fresh) $('#view-collections').scrollTop = page.scrollTop = 0;

  $('[data-act="all-collections"]', page).addEventListener('click', () => { state.openCollectionId = null; loadCollections(); });
  $('[data-act="add-games"]', page).addEventListener('click', () => openCollectionPicker(c));
  $$('[data-rom-open]', page).forEach((b) => b.addEventListener('click', () => {
    state.navSnap = null; state.nav = { ids: c.items.map((r) => r.id) };
    openDetail(Number(b.dataset.romOpen));
  }));
  // Play straight from the collection. Fullscreen must be asked for inside this click, so the player opens first (as on a tile).
  $$('[data-coll-play]', page).forEach((b) => b.addEventListener('click', () => {
    api(`/roms/${b.dataset.collPlay}`).then(openPlayer).catch((err) => toast(err.message, true));
  }));
  $$('[data-coll-remove]', page).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await api(`/collections/${id}/roms/${b.dataset.collRemove}`, { method: 'DELETE' });
      toast('Removed from collection');
      loadCollections();
    } catch (err) { toast(err.message, true); b.disabled = false; }
  }));
  $('[data-act="delete-collection"]', page).addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `Delete collection “${c.name}”?`,
      body: 'ROMs stay in the library.',
      okLabel: 'Delete',
      danger: true
    });
    if (!ok) return;
    await api(`/collections/${id}`, { method: 'DELETE' });
    state.openCollectionId = null;
    loadCollections();
    toast('Collection deleted');
  });
}

/* ─────────────────────────── add games from inside a collection ─────────────────────────── */

/** Search the library and tick the games to put in this collection. Ticks are kept from one search to the next. */
function openCollectionPicker(collection) {
  const scrim = $('#collpick-scrim'), box = $('#collpick-q'), list = $('#collpick-list'), note = $('#collpick-note'), add = $('#collpick-add');
  const inside = new Set(collection.items.map((r) => r.id));
  const picked = new Set();
  let asked = 0, timer = null;

  const close = () => {
    scrim.classList.add('hidden');
    clearTimeout(timer);
    asked++;   // a search still on its way is not drawn
    scrim.onclick = box.oninput = list.onchange = add.onclick = $('#collpick-cancel').onclick = null;
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };

  const search = async () => {
    const mine = ++asked;
    let found;
    try { found = await api(`/roms?${new URLSearchParams({ q: box.value.trim(), limit: '50' })}`); }
    catch (err) { if (mine === asked) note.textContent = err.message; return; }
    if (mine !== asked) return;
    list.innerHTML = found.items.length ? found.items.map((r) => `
      <label class="result-row collpick-row">
        <input type="checkbox" value="${r.id}" ${inside.has(r.id) || picked.has(r.id) ? 'checked' : ''} ${inside.has(r.id) ? 'disabled' : ''} />
        <span class="name" translate="no"><span class="collpick-plat">${esc(r.platform_short)}:</span> ${esc(r.title)}</span>
        ${inside.has(r.id) ? '<span class="note">In this collection</span>' : ''}
      </label>`).join('') : '<div class="side-empty">No games found</div>';
    list.scrollTop = 0;
    note.textContent = found.total > found.items.length ? t('Showing {n} of {total} games. Search to narrow it down.', { n: found.items.length, total: found.total }) : '';
  };

  box.value = ''; list.innerHTML = ''; note.textContent = ''; add.disabled = true;
  scrim.classList.remove('hidden');
  box.focus();
  scrim.onclick = (e) => { if (e.target === scrim) close(); };
  $('#collpick-cancel').onclick = close;
  document.addEventListener('keydown', onKey);
  box.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 200); };
  list.onchange = (e) => {
    const id = Number(e.target.value);
    if (e.target.checked) picked.add(id); else picked.delete(id);
    add.disabled = !picked.size;
  };
  add.onclick = async () => {
    add.disabled = true;
    try {
      await api(`/collections/${collection.id}/roms`, { method: 'POST', body: JSON.stringify({ rom_ids: [...picked] }) });
      close();
      toast(`Added to “${collection.name}”`);
      loadCollections();
    } catch (err) { toast(err.message, true); add.disabled = false; }
  };
  search();
}

/* ─────────────────────────── add-to-collection ─────────────────────────── */

/**
 * In-app dialog listing every collection (plus a "new" shortcut) to drop the
 * given ROM ids into. Reuses the collection-create dialog for the ＋ button.
 */
async function openAddToCollection(romIds, label) {
  const scrim = $('#addcoll-scrim');
  const list = $('#addcoll-list');
  $('#addcoll-sub').textContent = romIds.length === 1
    ? `Pick a collection for ${label ? `“${label}”` : 'this game'}:`
    : `Pick a collection for these ${romIds.length} games:`;

  const close = () => {
    scrim.classList.add('hidden');
    scrim.onclick = null;
    $('#addcoll-cancel').onclick = null;
    $('#addcoll-new').onclick = null;
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  scrim.onclick = (e) => { if (e.target === scrim) close(); };
  $('#addcoll-cancel').onclick = close;
  document.addEventListener('keydown', onKey);

  const render = async () => {
    const { items } = await api('/collections');
    let member = new Set();
    if (romIds.length === 1) {
      const d = await api(`/roms/${romIds[0]}`);
      member = new Set((d.collections || []).map((c) => c.id));
    }
    list.innerHTML = items.length ? items.map((c) => `
      <button class="result-row ok" data-addcoll="${c.id}" data-in="${member.has(c.id) ? 1 : 0}" title="${member.has(c.id) ? 'Already in this collection: click to remove it' : 'Add to this collection'}">
        <span class="status"></span>
        <span class="name">${esc(c.name)} <span class="note">· ${c.count} ${c.count === 1 ? 'game' : 'games'}</span></span>
        <span class="note">${member.has(c.id) ? '✓ in · remove' : 'add'}</span>
      </button>`).join('')
      : '<div class="side-empty">No collections yet — create one with the button below.</div>';
    $$('[data-addcoll]', list).forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const name = items.find((c) => String(c.id) === btn.dataset.addcoll)?.name;
        if (btn.dataset.in === '1') {
          await api(`/collections/${btn.dataset.addcoll}/roms/${romIds[0]}`, { method: 'DELETE' });
          toast(`Removed from “${name}”`);
        } else {
          const r = await api(`/collections/${btn.dataset.addcoll}/roms`, {
            method: 'POST', body: JSON.stringify({ rom_ids: romIds })
          });
          toast(r.added ? `Added to “${name}”` : 'Already in that collection');
        }
        loadCollections();
        await render();
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    }));
  };

  $('#addcoll-new').onclick = async () => {
    const created = await openCollectionDialog();
    if (!created) return;
    try {
      await api(`/collections/${created.id}/roms`, { method: 'POST', body: JSON.stringify({ rom_ids: romIds }) });
      toast(t('Created “{name}”. Games added: {count}', { name: created.name, count: romIds.length }));
      loadCollections();
      close();
    } catch (err) { toast(err.message, true); }
  };

  scrim.classList.remove('hidden');
  await render();
}

/* ─────────────────────────── new collection ─────────────────────────── */

/**
 * In-app dialog instead of prompt(): two stacked native prompts were both
 * ugly and lost the description on a cancel. Resolves the created row, or
 * null when dismissed. Esc / scrim / Cancel close it; empty name blocks.
 */
function openCollectionDialog() {
  const scrim = $('#collection-scrim');
  const form = $('#collection-form');
  const nameEl = $('#collection-name');
  const descEl = $('#collection-desc');

  form.reset();
  // The last collection made left the button switched off while it was being saved.
  Object.assign($('#collection-create'), { disabled: false, textContent: 'Create' });
  scrim.classList.remove('hidden');
  nameEl.focus();

  return new Promise((resolve) => {
    const done = (value) => {
      scrim.classList.add('hidden');
      document.removeEventListener('keydown', onKey);
      scrim.onclick = null;
      $('#collection-cancel').onclick = null;
      form.onsubmit = null;
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    const submit = async (e) => {
      e.preventDefault();
      const name = nameEl.value.trim();
      if (!name) { nameEl.focus(); return; }
      const btn = $('#collection-create');
      btn.disabled = true;
      btn.textContent = 'Creating…';
      try {
        const created = await api('/collections', {
          method: 'POST',
          body: JSON.stringify({ name, description: descEl.value.trim() || null })
        });
        done(created);
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
        btn.textContent = 'Create';
      }
    };
    $('#collection-cancel').onclick = () => done(null);
    scrim.onclick = (e) => { if (e.target === scrim) done(null); };
    form.onsubmit = submit;
    document.addEventListener('keydown', onKey);
  });
}

$('#new-collection').addEventListener('click', async () => {
  const created = await openCollectionDialog();
  if (!created) return;
  loadCollections();
  toast('Collection created');
});

/* ─────────────────────────── upload ─────────────────────────── */

async function loadUploadPlatforms() {
  const { items } = await api('/platforms');
  window.__platformsCache = items;
  const sel = $('#upload-platform');
  if (sel.options.length > 1) return;
  // No "Detect from extension": platform choice is MANDATORY for Add ROMs.
  sel.innerHTML = '<option value="">— pick a platform —</option>' +
    platformOptions();   // grouped by family (a divider and a heading for each), the families and the platforms in each in alphabetical order
}

async function uploadFiles(files) {
  if (!files?.length) return;
  // A folder pick brings along junk (macOS resource forks, desktop files) — drop
  // those before the upload so they never become library entries.
  files = files.filter((f) => {
    const name = (f.webkitRelativePath || f.name || '').split('/').pop();
    return name && !name.startsWith('._') && !/^(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(name);
  });
  if (!files.length) return toast('Nothing uploadable in that selection', true);
  const results = $('#upload-results');
  const progress = $('#upload-progress');
  results.innerHTML = '';
  progress.innerHTML = files.map((f) => `
    <div class="progress-item" data-file="${esc(f.name)}">
      <span class="name" style="flex:0 0 auto;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.name)}</span>
      <span class="bar"><i></i></span>
      <span class="note">${fmtBytes(f.size)}</span>
    </div>`).join('');

  const fd = new FormData();
  for (const f of files) fd.append('roms', f);
  // Platform is MANDATORY for Add ROMs (no auto-detect now).
  const platform = $('#upload-platform').value;
  if (!platform) {
    progress.innerHTML = '';
    return toast('Pick a platform for these ROMs first', true);
  }
  fd.append('platform', platform);
  fd.append('enrich', $('#upload-enrich').checked ? 'true' : 'false');
  document.body.classList.add('uploading');   // Attract mode does not start over an upload

  $$('.progress-item .bar i', progress).forEach((bar) => { bar.style.width = '15%'; });

  try {
    const res = await fetch('/api/roms/upload', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');

    $$('.progress-item .bar i', progress).forEach((bar) => { bar.style.width = '100%'; });
    setTimeout(() => { progress.innerHTML = ''; }, 900);

    const rows = [
      ...data.created.map((r) => `<div class="result-row ok"><span class="status"></span><span class="name">${esc(r.title)}</span><span class="note">${esc(r.platform_short)} · added</span></div>`),
      ...data.skipped.map((s) => `<div class="result-row skip"><span class="status"></span><span class="name">${esc(s.filename)}</span><span class="note">duplicate of “${esc(s.existing_title)}”</span></div>`),
      ...data.errors.map((e) => `<div class="result-row err"><span class="status"></span><span class="name">${esc(e.filename)}</span><span class="note">${esc(e.error)}</span></div>`)
    ];
    results.innerHTML = rows.join('') || '<div class="side-empty">Nothing to add</div>';
    toast(`${data.created.length} added, ${data.skipped.length} duplicate(s)`);
    await loadPlatforms();
  } catch (err) {
    progress.innerHTML = '';
    toast(err.message, true);
  } finally { document.body.classList.remove('uploading'); }
}

/* Two steps, the platform first. Until one is picked the second step is greyed out and its buttons are off; then the drop area names the platform. */
function syncUploadSteps() {
  const view = $('#view-upload'), sel = $('#upload-platform'), title = $('#up-title');
  if (!view || !sel || !title) return;
  const picked = Boolean(sel.value);
  view.classList.toggle('up-picked', picked);
  $('#dropzone').classList.toggle('up-locked', !picked);
  $('#browse').disabled = $('#browse-folder').disabled = !picked;
  // Written only when the English changes: the translation replaces it on screen, and writing it again would undo that.
  const words = picked ? `Drop ${sel.selectedOptions[0].textContent.trim()} files or a folder here` : 'Pick a platform first';
  if (title.dataset.en !== words) { title.dataset.en = words; title.textContent = words; }
}
$('#upload-platform').addEventListener('change', syncUploadSteps);
$('#up-sources').addEventListener('click', (e) => { e.preventDefault(); if (modern.isModern()) modern.go('sources'); else setView('sources'); });

const dz = $('#dropzone');
const fileInput = $('#file-input');
const folderInput = $('#folder-input');
$('#browse').addEventListener('click', () => fileInput.click());
$('#browse-folder').addEventListener('click', () => folderInput.click());
dz.addEventListener('click', (e) => { if (!dz.classList.contains('up-locked') && (e.target === dz || e.target.classList.contains('dz-ico') || e.target.closest('.dz-title'))) fileInput.click(); });
fileInput.addEventListener('change', () => { uploadFiles([...fileInput.files]); fileInput.value = ''; });
folderInput.addEventListener('change', () => {
  const files = [...folderInput.files].filter((f) => !/(^|\/)\./.test(f.webkitRelativePath || f.name));
  uploadFiles(files);
  folderInput.value = '';
  if (!files.length) toast('That folder had no files to upload', true);
});
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragover'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragover'); }));
dz.addEventListener('drop', (e) => uploadFiles([...e.dataTransfer.files]));

/* ─────────────────────────── controls ─────────────────────────── */

let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.q = e.target.value.trim();
    loadLibrary();
  }, 180);
});

$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; loadLibrary(); });

$$('#density button').forEach((b) => b.addEventListener('click', () => {
  state.density = b.dataset.density;
  $$('#density button').forEach((x) => x.classList.toggle('is-active', x === b));
  $('#grid').classList.toggle('compact', state.density === 'compact');
}));

/* ─────────────────────────── bulk select mode ─────────────────────────── */

$('#select-toggle')?.addEventListener('click', () => setSelectMode(!state.selectMode));
$('#bulk-cancel')?.addEventListener('click', () => setSelectMode(false));
// Select every ROM matching the current filters/search (not just loaded tiles):
// pages through the same query 500 at a time, collecting ids.
$('#bulk-selectall')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const q = state.libQuery;
  if (!q) return;
  btn.disabled = true;
  const label = btn.textContent;
  try {
    let offset = 0, total = Infinity;
    while (offset < total) {
      btn.textContent = `Selecting… ${state.selected.size}`;
      const p = new URLSearchParams(q);
      p.set('limit', '500'); p.set('offset', String(offset));
      const page = await api(`/roms?${p}`);
      total = page.total;
      page.items.forEach((r) => state.selected.add(r.id));
      if (!page.items.length) break;
      offset += page.items.length;
    }
    syncSelectUI();
    toast(`Selected all ${state.selected.size} ROM${state.selected.size === 1 ? '' : 's'}`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

$('#bulk-clear')?.addEventListener('click', () => { state.selected.clear(); syncSelectUI(); });
$('#bulk-delete-btn')?.addEventListener('click', bulkDeleteSelected);
$('#bulk-hide-btn')?.addEventListener('click', bulkHideSelected);
$('#reset-filters')?.addEventListener('click', resetFilters);
$('#bulk-lock-btn')?.addEventListener('click', bulkLockSelected);
$('#bulk-md-btn')?.addEventListener('click', bulkMultiDiscSelected);
$('#bulk-rate-btn')?.addEventListener('click', bulkRateSelected);
$('#bulk-system-btn')?.addEventListener('click', bulkSystemSelected);
$('#bulk-clearmatch-btn')?.addEventListener('click', () => clearMatchFor([...state.selected]));
$('#bulk-addcoll')?.addEventListener('click', () => openAddToCollection([...state.selected]));

/* ─────────────────────────── auth ─────────────────────────── */

const authState = { user: null };

// The sign-in screen follows the look this browser last used (Classic or Modern), so a returning person sees what they know.
function paintLoginLook() {
  try {
    const m = localStorage.getItem('gamesauce_last_look') === 'classic' ? 'classic' : 'modern';
    document.body.classList.toggle('login-modern', m === 'modern');
    document.documentElement.dataset.theme = 'dark';   // the sign-in screen is always dark (the light theme comes back after signing in: modern.js, applyMode)
  } catch { /* private mode */ }
}
paintLoginLook();

function showLogin(message = '') {
  paintLoginLook();
  // Remember the last choice of the "keep me signed in" box on this browser.
  try { const r = $('#login-remember'); if (r) r.checked = localStorage.getItem('gamesauce_remember') !== '0'; } catch { /* private mode */ }
  authState.user = null;
  $('#app').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
  // Start the backdrop only now that the screen is visible: a canvas inside a hidden (display:none)
  // element measures 0x0, which left the sign-out screen blank until the page was refreshed.
  window.neonBg?.start();
  const err = $('#login-error');
  if (message) { err.textContent = message; err.classList.remove('hidden'); }
  else err.classList.add('hidden');
  setTimeout(() => $('#login-username')?.focus(), 30);
}

/* ── Profile pictures ── */
// Fills an .avatar element with the person's picture, or their initial when they have none.
function paintAvatar(el, userId, label, v) {
  if (!el) return;
  el.textContent = String(label || '?').slice(0, 1);
  el.style.backgroundImage = v ? `url(/api/auth/avatar/${userId}?v=${v})` : '';
  el.classList.toggle('has-pic', !!v);
}
async function shrinkImage(file, size = 256) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(bmp.width, bmp.height);
  const c = document.createElement('canvas'); c.width = c.height = size;
  c.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not read that image'))), 'image/jpeg', 0.9));
}
/** Every logo button on a light plate, when the person asked (a class on the page; the platform buttons are drawn with or without it). */
function applyChipPlate() { document.body.classList.toggle('chip-plates', state.prefs?.chip_plate === 'on'); }

function initProfilePanel() {
  const u = authState.user; if (!u) return;
  const prev = $('#profile-preview');
  paintAvatar(prev, u.id, u.display_name || u.username, u.avatar_v);
  $('#profile-remove').disabled = !u.avatar_v;
  $('#profile-upload').onclick = () => $('#profile-file').click();
  // Language: follows the browser unless a choice was made. The choice is kept on this device and with the account.
  const langBox = $('#lang-picker');
  if (langBox) {
    const now = chosenLanguage();
    langBox.innerHTML = `<button type="button" class="lang-opt" data-lang="auto" aria-pressed="${now === 'auto'}"><span class="lang-globe" aria-hidden="true">🌐</span><span>Automatic</span></button>`
      + LANGS.map((l) => `<button type="button" class="lang-opt" data-lang="${l.code}" aria-pressed="${now === l.code}"><img src="/flags/${l.flag}.svg" alt="" width="24" height="16"><span class="notranslate">${esc(l.name)}</span></button>`).join('');
    langBox.onclick = (ev) => { const b = ev.target.closest('.lang-opt'); if (!b) return; const v = b.dataset.lang; api('/prefs/lang', { method: 'PUT', body: JSON.stringify({ value: v }) }).catch(() => {}).finally(() => setLanguage(v)); };
  }
  // Big Screen look: the standard one, or a theme (Xbox 360). Kept with the account; Big Screen reads it when it opens.
  const bsBox = $('#bstheme-picker');
  if (bsBox) {
    const BS_LOOKS = [['', 'Standard', 'the Big Screen default'], ['xbox360', 'Xbox 360', 'classic blades on XBOX 360, XBLA, XBOX'], ['ps3', 'PlayStation 3', 'classic XMB for PlayStation 3 and prior consoles'], ['wii', 'Wii', 'channel tiles for Wii, Wii U and GameCube']];
    const looksOn = () => new Set(String(state.prefs?.bs_theme || '').split(',').filter(Boolean));   // the looks switched on: any of them together, none means Standard
    const paintBs = () => { const on = looksOn(); bsBox.innerHTML = BS_LOOKS.map(([k, label, sub]) => `<button type="button" class="lang-opt" data-bstheme="${k}" aria-pressed="${k ? on.has(k) : on.size === 0}"><span>${esc(label)} <small style="opacity:.7">${esc(sub)}</small></span></button>`).join(''); };
    paintBs();
    bsBox.onclick = async (ev) => {
      const b = ev.target.closest('[data-bstheme]'); if (!b) return; const k = b.dataset.bstheme, on = looksOn();
      if (k) { if (on.has(k)) on.delete(k); else on.add(k); } else on.clear();   // a look switches on or off by itself; Standard switches them all off
      const v = ['xbox360', 'ps3', 'wii'].filter((t) => on.has(t)).join(',');
      try { await api('/prefs/bs_theme', { method: 'PUT', body: JSON.stringify({ value: v || null }) }); } catch (err) { return toast(err.message, true); }
      state.prefs = { ...(state.prefs || {}) }; if (v) state.prefs.bs_theme = v; else delete state.prefs.bs_theme;
      paintBs();
    };
  }
  // The pictures of the PlayStation 3 look: the best a game has (a clear logo, a screenshot, the box), or one kind only.
  const xmArtBox = $('#bsxmart-picker');
  if (xmArtBox) {
    const XA = [['auto', 'Best available', 'clear logo, fallback to snap or box art'], ['logo', 'Clear logos', 'fallback game name'], ['screenshot', 'Snaps', 'fallback box art'], ['box', 'Box art', 'as before']];
    const paintXa = () => { const now = state.prefs?.bs_xmb_art || 'auto'; xmArtBox.innerHTML = XA.map(([k, label, sub]) => `<button type="button" class="lang-opt" data-xma="${k}" aria-pressed="${now === k}"><span>${esc(label)} <small style="opacity:.7">${esc(sub)}</small></span></button>`).join(''); };
    paintXa();
    xmArtBox.onclick = async (ev) => {
      const b = ev.target.closest('[data-xma]'); if (!b) return; const v = b.dataset.xma;
      try { await api('/prefs/bs_xmb_art', { method: 'PUT', body: JSON.stringify({ value: v === 'auto' ? null : v }) }); } catch (err) { return toast(err.message, true); }
      state.prefs = { ...(state.prefs || {}) }; if (v === 'auto') delete state.prefs.bs_xmb_art; else state.prefs.bs_xmb_art = v;
      paintXa();
    };
  }
  // The colour of the PlayStation 3 look: it follows the month (as the console did) unless one is chosen.
  const xmBox = $('#bsxmb-picker');
  if (xmBox) {
    const XM = [['month', 'Follows the month'], ['blue', 'Blue'], ['brown', 'Brown'], ['green', 'Green'], ['violet', 'Violet'], ['red', 'Red'], ['teal', 'Teal'], ['gold', 'Gold']];
    const paintXm = () => { const now = state.prefs?.bs_xmb_colour || 'month'; xmBox.innerHTML = XM.map(([k, label]) => `<button type="button" class="lang-opt" data-xmc="${k}" aria-pressed="${now === k}"><span>${esc(label)}</span></button>`).join(''); };
    paintXm();
    xmBox.onclick = async (ev) => {
      const b = ev.target.closest('[data-xmc]'); if (!b) return; const v = b.dataset.xmc;
      try { await api('/prefs/bs_xmb_colour', { method: 'PUT', body: JSON.stringify({ value: v === 'month' ? null : v }) }); } catch (err) { return toast(err.message, true); }
      state.prefs = { ...(state.prefs || {}) }; if (v === 'month') delete state.prefs.bs_xmb_colour; else state.prefs.bs_xmb_colour = v;
      paintXm();
    };
  }
  // Where to land after signing in: Big Screen (the default for a play-only account) or the normal screen.
  const bsStartBox = $('#bsstart-picker');
  if (bsStartBox) {
    const paintStart = () => { const now = startsInBigScreen() ? 'on' : 'off'; bsStartBox.innerHTML = [['on', 'Big Screen', 'starts at once; B leaves it'], ['off', 'Library', 'the normal screen']].map(([k, label, sub]) => `<button type="button" class="lang-opt" data-bsstart="${k}" aria-pressed="${now === k}"><span>${esc(label)} <small style="opacity:.7">${esc(sub)}</small></span></button>`).join(''); };
    paintStart();
    bsStartBox.onclick = async (ev) => {
      const b = ev.target.closest('[data-bsstart]'); if (!b) return; const v = b.dataset.bsstart;
      try { await api('/prefs/bs_start', { method: 'PUT', body: JSON.stringify({ value: v }) }); } catch (err) { return toast(err.message, true); }
      state.prefs = { ...(state.prefs || {}), bs_start: v };
      paintStart();
    };
  }
  // Platform buttons: chips (text and a count) or logos. Kept with the account; the rows above the games are drawn again at once.
  const csBox = $('#chipstyle-picker');
  if (csBox) {
    const paintCs = () => { const now = state.prefs?.chip_style === 'logos' ? 'logos' : 'chips'; csBox.innerHTML = [['chips', 'Chips', 'text and the number of games'], ['logos', 'Logos', 'their pictures; the number shows on hover']].map(([k, label, sub]) => `<button type="button" class="lang-opt" data-chipstyle="${k}" aria-pressed="${now === k}"><span>${esc(label)} <small style="opacity:.7">${esc(sub)}</small></span></button>`).join(''); };
    paintCs();
    csBox.onclick = async (ev) => {
      const b = ev.target.closest('[data-chipstyle]'); if (!b) return; const v = b.dataset.chipstyle;
      try { await api('/prefs/chip_style', { method: 'PUT', body: JSON.stringify({ value: v === 'chips' ? null : v }) }); } catch (err) { return toast(err.message, true); }
      state.prefs = { ...(state.prefs || {}) }; if (v === 'logos') state.prefs.chip_style = 'logos'; else delete state.prefs.chip_style;
      paintCs(); window.dispatchEvent(new Event('gs:chipstyle'));
    };
  }
  // Game names: short or long. Kept with the account; the Library is read again so every tile shows the one chosen.
  const nsBox = $('#namestyle-picker');
  if (nsBox) {
    const paintNs = () => { const now = state.prefs?.name_style === 'long' ? 'long' : 'short'; nsBox.innerHTML = [['short', 'Short', 'drops the bracketed part'], ['long', 'Long', 'the full name']].map(([k, label, sub]) => `<button type="button" class="lang-opt" data-namestyle="${k}" aria-pressed="${now === k}"><span>${esc(label)} <small style="opacity:.7">${esc(sub)}</small></span></button>`).join(''); };
    paintNs();
    nsBox.onclick = async (ev) => {
      const b = ev.target.closest('[data-namestyle]'); if (!b) return; const v = b.dataset.namestyle;
      try { await api('/prefs/name_style', { method: 'PUT', body: JSON.stringify({ value: v === 'short' ? null : v }) }); } catch (err) { return toast(err.message, true); }
      state.prefs = { ...(state.prefs || {}) }; if (v === 'long') state.prefs.name_style = 'long'; else delete state.prefs.name_style;
      paintNs(); loadLibrary();
    };
  }
  const plateBox = $('#chipplate');
  if (plateBox) {
    plateBox.checked = state.prefs?.chip_plate === 'on';
    plateBox.onchange = async () => {
      const on = plateBox.checked;
      try { await api('/prefs/chip_plate', { method: 'PUT', body: JSON.stringify({ value: on ? 'on' : null }) }); } catch (err) { plateBox.checked = !on; return toast(err.message, true); }
      state.prefs = { ...(state.prefs || {}) }; if (on) state.prefs.chip_plate = 'on'; else delete state.prefs.chip_plate;
      applyChipPlate();
    };
  }
  $('#profile-file').onchange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    try {
      const blob = await shrinkImage(file);
      const fd = new FormData(); fd.append('avatar', blob, 'avatar.jpg');
      const data = await api('/auth/avatar', { method: 'POST', body: fd });
      u.avatar_v = data.avatar_v; toast('Profile picture updated');
      paintAvatar($('#user-avatar'), u.id, u.display_name || u.username, u.avatar_v); initProfilePanel();
    } catch (err) { toast(err.message || 'Could not use that image', true); }
  };
  $('#profile-remove').onclick = async () => {
    try {
      await api('/auth/avatar', { method: 'DELETE' });
      u.avatar_v = null; toast('Profile picture removed');
      paintAvatar($('#user-avatar'), u.id, u.display_name || u.username, null); initProfilePanel();
    } catch (err) { toast(err.message, true); }
  };
}

// One pill per genre. The stored field holds them as text ("Shooter, Racing, Arcade"); commas separate genres,
// and a slash inside one name ("Hack and slash/Beat 'em up") is a single genre, so it is kept whole.
function genreList(genre) {
  return [...new Set(String(genre || '').split(',').map((g) => g.trim()).filter(Boolean))];
}
function genrePills(genre) {
  const gs = genreList(genre);
  if (!gs.length) return '';
  return `<div class="genre-pills" aria-label="Genres">${gs.map((g) => `<button type="button" class="genre-pill" data-genre-pill="${esc(g)}" title="Show all ${esc(g)} games">${esc(g)}</button>`).join('')}</div>`;
}
document.addEventListener('click', (e) => {
  const gp = e.target.closest('[data-genre-pill]');
  if (!gp) return;
  Object.assign(state, { genre: gp.dataset.genrePill, q: '', favorite: false, tag: null });
  const s = $('#search'); if (s) s.value = '';
  closeDrawer();
  setView('library');
  loadLibrary();
});

/* Play-only accounts have no sidebar: a slim bar along the top carries the logo, the person and Library. The bar is the same markup
 * as the sidebar's pieces, moved, so every button keeps working. */
function syncTopbar() {
  const on = document.body.classList.contains('play-only');
  const bar = $('#play-topbar');
  if (!bar) return;
  const side = $('.sidebar');
  // Look the pieces up wherever they are right now (the top bar OR the sidebar) and remember them the first time:
  // once they have moved into the bar they are no longer inside the sidebar, and a failed lookup used to put the
  // word "null" on the screen when the account changed from play-only back to the full screen without a refresh.
  const parts = (syncTopbar.parts ||= {
    brand: $('.brand', side), userRow: $('.side-footer .user-row', side), nav: $('#nav'), footer: $('.side-footer', side)
  });
  const { brand, userRow, nav, footer } = parts;
  if (!side || !brand || !userRow || !nav || !footer) { bar.classList.toggle('hidden', !on); return; }
  if (on && !bar.dataset.filled) {
    bar.dataset.filled = '1';
    bar.append(brand, userRow, nav);
  } else if (!on && bar.dataset.filled) {
    delete bar.dataset.filled;
    side.prepend(brand);
    footer.prepend(userRow);
    side.insertBefore(nav, side.querySelector('.side-section'));
  }
  bar.classList.toggle('hidden', !on);
}

function showApp(user, { restore = false } = {}) {
  window.neonBg?.stop();
  // An admin can preview what a play-only person sees. It only changes this tab's screen (the server still treats them as the admin),
  // and it ends when the tab is closed, so it can never lock anyone out.
  try { if (user.role === 'admin' && sessionStorage.getItem('gamesauce_preview_play') === '1') user = { ...user, play_only: true, previewing: true }; } catch { /* private mode */ }
  authState.user = user;
  $('#auth-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');

  // display_name is a friendly label; the username is what was actually typed at
  // the login prompt, so prefer it when there is no separate display name.
  const label = user.display_name || user.username;
  $('#user-name').textContent = label;
  $('#user-role').textContent = user.role === 'admin' ? 'admin' : 'member';
  paintAvatar($('#user-avatar'), user.id, label, user.avatar_v);

  // A play-only account gets the cut-down screen: just games you can play, search and favourites.
  const playOnly = Boolean(user.play_only);
  document.body.classList.toggle('play-only', playOnly);
  if (playOnly) { state.favorite = false; state.hidden = false; state.system = false; state.platform = 'all'; }
  syncTopbar();
  // The look: Classic (default) or Modern, chosen per person. Modern is a preview: it is only used when asked for.
  state.prefs = state.prefs || {};
  physical.initPhysical({ api, toast, confirmDialog, closeDrawer, syncPin, pinned, state, ICON, setView, showToolsModule });
  hardware.initHardware({ api, toast, confirmDialog, state, setView });
  initReels({ api, user: () => authState.user, applyStrips, open: (id) => { state.navSnap = null; state.nav = null; openDetail(id); }, openDigital: (store, appId) => digital.openDigitalDetail(store, appId) });
  messages.initMessages({ api, toast, confirmDialog, state, ICON, user: () => authState.user, openRom: (id) => openDetail(id) });
  digital.initDigital({ api, toast, confirmDialog, closeDrawer, syncPin, pinned, state, ICON, setView, showSettingsModule, showToolsModule, user: () => authState.user });
  modern.initModern({ closeDrawer, resetDigital: digital.reset, resetPhysical: physical.reset, api, user: () => authState.user, state: () => state, setView, openDetail, cardHtml, paintHomeNotice, bindCards, paintAvatar, applyStrips, loadLibrary, loadPlatforms, platformIconSvg, openAccount: () => showSettingsModule('profile'), setPref: (k, v) => { state.prefs = { ...(state.prefs || {}), [k]: v }; }, resetFilters, filtersActive, openCarousel: openCarouselView, openBigScreen: openBigScreenView, openPhysicalDetail: physical.openDetail, openDigitalDetail: digital.openDigitalDetail });
  api('/prefs').then((p) => { state.prefs = p || {}; applyChipPlate(); syncLanguage(p); try { localStorage.setItem('gamesauce_last_look', p?.ui_mode === 'modern' ? 'modern' : 'classic'); } catch { /* private mode */ } document.body.classList.remove('login-modern'); return modern.applyMode(p?.ui_mode === 'modern' ? 'modern' : 'classic', { fresh: !restore }); }).then(() => { if (location.hash === '#/bigscreen' || new URLSearchParams(location.search).has('bigscreen')) openBigScreenView(true); else if (startsInBigScreen()) openBigScreenView(); }).catch(() => {});
  $('#user-role').textContent = user.role === 'admin' ? 'admin' : (playOnly ? 'player' : 'member');

  // Settings/sources nav hidden for members (admin-only on server). The cog
  // in the footer opens Settings; admin-only modules inside stay hidden for
  // members and re-render per role in loadSettings().
  const isAdmin = user.role === 'admin';
  $$('[data-view="sources"]').forEach((b) => b.classList.toggle('hidden', !isAdmin));
  $('#bulk-enrich')?.classList.toggle('hidden', !isAdmin);
  if (isAdmin) startEnrichPolling(); // picks up a metadata run that kept going across a refresh
  // Settings is for everyone (cog in the footer), but admin-only module pills
  // and tiles stay hidden for members; renderSettingsTiles filters by role.
  $$('#view-settings .admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin));

  // First sign-in of a new account: the welcome tour (once; "Run welcome tour again" in My account brings it back).
  if (user.welcomed === false && !restore) setTimeout(() => startWelcome(), 350);

  // Every sign-in starts on the Library home. Signing out only hides the app, so without
  // this you would land back on whatever view (e.g. Settings) was open before.
  try { closeDrawer(); } catch { /* drawer not open */ }
  closePlayer?.();
  // Page refresh with a live session: put the user back where they were. A fresh sign-in
  // (restore=false) always starts on the Library home.
  const saved = restore ? readNav() : null;
  if (saved && $(`#view-${saved.view}`)) {
    for (const k of NAV_FIELDS) if (saved[k] !== undefined) state[k] = saved[k];
    if (!['home', 'library', 'collections', 'sources', 'upload', 'emulators', 'settings', 'tools', 'digital', 'physical', 'hardware', 'messages'].includes(saved.view)) saved.view = 'library';
    if (saved.view === 'home' && document.body.classList.contains('ui-modern')) saved.view = 'library';   // Classic's Home page: Modern shows its own Home on top of the Library
    if (playOnly && saved.view !== 'settings' && saved.view !== 'tools') saved.view = 'library'; // a play-only account lives on the Play screen
    if (state.sort) $('#sort').value = state.sort;
    $('#search').value = state.q || '';
    $$('#density button').forEach((x) => x.classList.toggle('is-active', x.dataset.density === state.density));
    activeSettingsModule = saved.settingsModule || null;
    activeToolsModule = saved.toolsModule || null;
    // Members cannot open admin-only views; fall back to the Library.
    const target = ((saved.view === 'sources' || saved.view === 'upload') && !isAdmin) ? 'library' : saved.view;
    setView(target, { restore: true });
  } else {
    // Fresh start: forget filters from any earlier session in this tab.
    clearNav();
    Object.assign(state, { platform: 'all', q: '', sort: 'title', tag: null, genre: null, favorite: false,
      source: null, sourceName: null, missing: false, hidden: false, system: false, orphan: false, locked: false, unmatched: false, datStatus: null, cover: null, desc: null, matched: null, incl: null, age: null });
    $('#search').value = '';
    $('#sort').value = 'title';
    activeSettingsModule = null;
    setView(document.body.classList.contains('ui-modern') ? 'library' : 'home');   // a fresh sign-in starts on Home (Modern puts its own Home over the Library)
  }
  loadPlatforms();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#login-submit');
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: $('#login-username').value.trim(),
        password: $('#login-password').value,
        remember: $('#login-remember')?.checked !== false
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Sign in failed');
    $('#login-password').value = '';
    try { localStorage.setItem('gamesauce_remember', $('#login-remember')?.checked === false ? '0' : '1'); } catch { /* private mode */ }
    if (data.token) sessionStorage.setItem('gamesauce_token', data.token);
    clearNav();
    showApp(data.user);
  } catch (err) {
    const box = $('#login-error');
    box.textContent = err.message;
    box.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

$('#logout').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: 'Sign out?',
    body: 'You will need to sign in again to manage the library.',
    okLabel: 'Sign out',
    danger: true
  });
  if (!ok) return;
  try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch { /* ignore */ }
  sessionStorage.removeItem('gamesauce_token');
  clearNav();
  try { closeDrawer(); } catch { /* drawer not open */ }
  closePlayer?.();
  activeSettingsModule = null;
  showLogin();
});

// Cog in the footer: the only path to Settings now (nav item removed).
$('#settings-gear')?.addEventListener('click', () => setView('settings'));
$('#ui-modern-try')?.addEventListener('click', () => modern.setUiMode('modern'));

// Play-only screen: the logo is the way back to the whole library (the Library button is gone from the top bar), and the arrow
// beside the count scrolls the games back to the top.
$('#play-topbar')?.addEventListener('click', (e) => {
  if (!e.target.closest('.brand')) return;
  $('#nav .nav-item[data-view="library"]')?.click();
});
$('#play-topbar .brand')?.setAttribute('title', 'Back to the library');
$('#to-top')?.addEventListener('click', () => {
  const g = $('#grid'); if (g) g.scrollTo({ top: 0, behavior: 'smooth' });
  const v = $('#view-library'); if (v) v.scrollTo({ top: 0, behavior: 'smooth' });
});

/* ─────────────────────────── tools hub ─────────────────────────── */

/* Tools: the things a person does for themselves (their emulators and controller, adding their own games and game assets, their Steam). One row of tiles; the tile picked shows its panel. */
const TOOLS_MODULES = [
  { id: 'playpc', label: 'Game Configurator', mi: 'emulators-2' },   // emulators and PC games on this computer
  { id: 'controller', label: 'Controller', mi: 'gamepad' },
  { id: 'addgames', label: 'Add My Games', mi: 'game-add', own: true },
  { id: 'gameassets', label: 'Game Assets', mi: 'game-assets', own: true },
  { id: 'steam', label: 'Steam', mi: 'steam', own: true },
  { id: 'collreports', label: 'Collection Reports', mi: 'stats', ico: '📈', own: true }
];
/** A play-only account has no Digital or Physical list, so it gets the Emulators and the Controller only. */
const toolsVisible = () => TOOLS_MODULES.filter((m) => !m.own || !authState.user?.play_only);
function renderToolsTiles(activeId = activeToolsModule) {
  const wrap = $('#tools-tiles'); if (!wrap) return;
  const ae = document.activeElement, refocus = ae && wrap.contains(ae) ? ae.dataset.tool : null;
  wrap.innerHTML = toolsVisible().map((m) => `
    <button class="tile group${m.id === activeId ? ' is-active' : ''}" data-mi="${m.mi}" data-tool="${m.id}" aria-label="${esc(t(m.label))}" title="${esc(t(m.label))}">
      <span class="tile-ico">${tileIco(m)}</span>
      <span class="tile-label">${esc(t(m.label))}</span>
    </button>`).join('');
  $$('[data-tool]', wrap).forEach((b) => b.addEventListener('click', () => showToolsModule(b.dataset.tool)));
  if (refocus) $(`[data-tool="${refocus}"]`, wrap)?.focus({ preventScroll: true });
}
function showToolsModule(id) {
  const mods = toolsVisible();
  if (!mods.some((m) => m.id === id)) id = mods[0].id;
  $$('#view-tools .panel').forEach((p) => p.classList.add('hidden'));
  activeToolsModule = id;
  renderToolsTiles(id);
  saveNav();
  if (id === 'playpc') {   // the launcher needs the ROM file: an account without downloads is told so, instead of getting a browser error
    const off = authState.user?.can_download === false;
    // The Windows and Linux desktop app registers the launcher it carries, so it offers no download. (On a Mac the app does not, so the download stays.)
    const bundled = ['windows', 'linux'].includes(window.gameSauceDesktop);
    $('#playpc-download')?.classList.toggle('hidden', off || bundled);
    $('#playpc-dl-hint')?.classList.toggle('hidden', bundled);
    $('#playpc-app-hint')?.classList.toggle('hidden', !bundled);
    $('#playpc-dl-note')?.classList.toggle('hidden', !off);
    const playOnly = !!authState.user?.play_only;   // a play-only account has no Digital list to bring PC games into
    $('#mod-pcgames')?.classList.toggle('hidden', playOnly);
    if (!playOnly) initPcGames({ api, toast, onSaved: () => digital.load(true) });
  }
  $(`#mod-${id}`)?.classList.remove('hidden');
  if (id === 'controller') initPadLayoutPanel();
  if (id === 'steam') initSteamPanel();
  if (id === 'addgames') initConsoleImport();
  if (id === 'gameassets') paintGameAssets();
  if (id === 'collreports') renderCollectionReports({ api, toast, state }, $('#cr-body'));
}
function loadTools() { showToolsModule(activeToolsModule || toolsVisible()[0].id); }

/** Game Videos: the video folder, and moving or copying videos into it (public/gamevideos-ui.js). */
function paintGameVideos() {
  renderGameVideos({ api, toast }, $('#gv-body'), { onDone: () => { digital.load(true); physical.load(true); loadLibrary(); } });
}

/** Game Music: the same screen as Game Videos, bringing in mp3 (and ogg, m4a, wav, flac) tunes that tiles play after a rest (public/music.js). */
function paintGameMusic() {
  renderGameVideos({ api, toast }, $('#gm-body'), { music: true, onDone: () => { digital.load(true); physical.load(true); loadLibrary(); document.dispatchEvent(new CustomEvent('gs-music-changed')); } });
}

/** Game Assets: the importer for pictures and manuals from a folder on the server. It matches your Physical shelf and your Digital list in one pass: a game in both gets its cover in both. */
function paintGameAssets() {
  // An admin's import also fills the Library (logos, marquees and backgrounds too); anyone else's is their own Physical shelf and Digital list.
  renderArtImport({ api, toast }, $('#ga-body'), { target: authState.user?.role === 'admin' ? 'all' : 'both', openOptions: true, onDone: () => { digital.load(true); physical.load(true); loadLibrary(); } });
}

/* ─────────────────────────── settings hub ─────────────────────────── */

/* Role-dependent tile grid. Modules render in a fixed order; admins get the
   fully list. Clicking a tile reveals ONLY its module below. */
const SETTINGS_MODULES = [
  { id: 'profile', label: 'Preferences', mi: 'profile-pic', ico: '🖼', adminOnly: false },
  { id: 'welcome', label: 'Welcome tour', mi: 'welcome-tour', ico: '👋', adminOnly: false },
  { id: 'password', label: 'Change password', mi: 'password-reset', ico: '🔑', adminOnly: false },
  { id: 'saves', label: 'My saves', mi: 'game-save', ico: '💾', adminOnly: false },
  { id: 'sessions',  label: 'Active sessions', mi: 'active-sessions', ico: '💻', adminOnly: false },
  { id: 'providers', label: 'Metadata providers', mi: 'providers-2', ico: '🔌', adminOnly: true },
  { id: 'country',   label: 'Country and formats', mi: 'system', ico: '🌏', adminOnly: true },
  { id: 'users',     label: 'User accounts',   mi: 'users', ico: '👥', adminOnly: true },
  { id: 'groups',    label: 'Groups and age limits', mi: 'security', ico: '👪', adminOnly: true },
  { id: 'platforms', label: 'Platforms',       mi: 'Library', ico: '🕹', adminOnly: true },
  { id: 'artfolders', label: 'Artwork folders', mi: 'folder-enable', ico: '📁', adminOnly: true },
  { id: 'gamevideos', label: 'Game Videos', mi: 'game-videos', ico: '🎞', adminOnly: true },
  { id: 'gamemusic', label: 'Game Music', mi: 'game-music', ico: '🎵', adminOnly: true },
  { id: 'bsart', label: 'Big Screen art', mi: 'image-upload', ico: '🖼', adminOnly: true },
  { id: 'db',        label: 'Library maintenance', mi: 'database-maintenance', ico: '🗄️', adminOnly: true },
  { id: 'audit',     label: 'Activity log',    mi: 'activity-log', ico: '📜', adminOnly: true },
  { id: 'names',     label: 'CSV tools', mi: 'game-csv', ico: '🏷', adminOnly: true },
  { id: 'ratings',   label: 'Age ratings', mi: 'security', ico: '🔞', adminOnly: true },
  { id: 'dat',       label: 'DAT files',       mi: 'DAT-files', ico: '💾', adminOnly: true },
  { id: 'backup',    label: 'Backups',         mi: 'database-backup-save', ico: '🛟', adminOnly: true },
  { id: 'duplicates', label: 'Duplicate finder', mi: 'duplicate-finder', ico: '🧬', adminOnly: true },
  { id: 'health',    label: 'Health',          mi: 'heart', ico: '🩺', adminOnly: true },
  { id: 'schedules', label: 'Scheduled tasks', mi: 'clock', ico: '🕒', adminOnly: true },
  { id: 'images',    label: 'WebP tool',       mi: 'rematch', ico: '🖼', adminOnly: true },
  { id: 'reports',   label: 'Reports & stats', mi: 'stats', ico: '📈', adminOnly: true }
];


// Two levels: a few group tiles on top, and under the selected group the individual settings.
const SETTINGS_GROUPS = [
  { id: 'account',  label: 'My account',          mi: 'my-account', ico: '👤', modules: ['profile', 'welcome', 'password', 'saves'] },
  { id: 'tools',    label: 'Library tools',       mi: 'maintenance', ico: '🧰', modules: ['dat', 'names', 'ratings', 'duplicates', 'images'], adminOnly: true },
  { id: 'assets',   label: 'Game assets',         mi: 'game-assets', ico: '🗂', modules: ['artfolders', 'gamevideos', 'gamemusic', 'bsart'], adminOnly: true },
  { id: 'maint',    label: 'Maintenance',         mi: 'database-maintenance', ico: '🛠', modules: ['db', 'backup'], adminOnly: true },
  { id: 'schedules', label: 'Schedules',          mi: 'clock', ico: '🕒', modules: ['schedules'], adminOnly: true },
  { id: 'status',   label: 'System health',       mi: 'health', ico: '🩺', modules: ['health', 'reports'], adminOnly: true },
  { id: 'security', label: 'Security & activity', mi: 'security', ico: '🛡', modules: ['sessions', 'audit'] },
  { id: 'server',   label: 'System setup',        mi: 'system', ico: '⚙', modules: ['country', 'users', 'groups', 'providers', 'platforms'], adminOnly: true }
];
const settingsLastInGroup = {};
const settingsIsAdmin = () => authState.user?.role === 'admin';
const settingsModuleOk = (m) => !m.adminOnly || settingsIsAdmin();
function settingsGroupMods(g) {
  return g.modules.map((id) => SETTINGS_MODULES.find((m) => m.id === id)).filter((m) => m && settingsModuleOk(m));
}
function settingsGroupOf(id) { return SETTINGS_GROUPS.find((g) => g.modules.includes(id)) || null; }
function settingsVisibleGroups() { return SETTINGS_GROUPS.filter((g) => (!g.adminOnly || settingsIsAdmin()) && settingsGroupMods(g).length); }

// The tile pictures are drawn from the same line icons as the Modern look, not from the emoji font: on Linux a newer colour emoji can make the web view stop.
function tileIco(x) { return x.mi ? `<span class="tile-mask" style="-webkit-mask-image:url(/modern/icons/${x.mi}.svg);mask-image:url(/modern/icons/${x.mi}.svg)"></span>` : x.ico; }
function renderSettingsTiles(activeId = activeSettingsModule) {
  const wrap = $('#settings-tiles'), sub = $('#settings-subtiles');
  if (!wrap) return;
  // The tiles are rebuilt on every choice; remember which one had the focus (controller / keyboard) so it can be given back.
  const ae = document.activeElement;
  const refocus = ae && wrap.contains(ae) ? `[data-group="${ae.dataset.group}"]` : (ae && sub.contains(ae) ? `[data-mod="${ae.dataset.mod}"]` : null);
  const groups = settingsVisibleGroups();
  if (!groups.length) return;
  const cur = settingsGroupOf(activeId) || groups[0];
  wrap.innerHTML = groups.map((g) => `
      <button class="tile group${g.id === cur.id ? ' is-active' : ''}"${g.mi ? ` data-mi="${g.mi}"` : ''} data-group="${g.id}" aria-label="${esc(g.label)}" title="${esc(t(g.label))}: ${esc(settingsGroupMods(g).map((m) => t(m.label)).join(', '))}">
        <span class="tile-ico">${tileIco(g)}</span>
        <span class="tile-label">${esc(g.label)}</span>
      </button>`).join('');
  $$('[data-group]', wrap).forEach((t) => t.addEventListener('click', () => {
    const g = SETTINGS_GROUPS.find((x) => x.id === t.dataset.group);
    const mods = settingsGroupMods(g);
    showSettingsModule(mods.find((m) => m.id === settingsLastInGroup[g.id])?.id || mods[0].id);
  }));
  // The second row: the settings inside the chosen group (a group with a single setting needs no second row).
  const mods = settingsGroupMods(cur);
  sub.classList.toggle('hidden', mods.length < 2);
  sub.innerHTML = mods.map((m) => `<button class="subtile${m.id === activeId ? ' is-active' : ''}"${m.mi ? ` data-mi="${m.mi}"` : ''} data-mod="${m.id}" title="${esc(m.label)}"><span class="tile-ico">${tileIco(m)}</span>${esc(m.label)}</button>`).join('');
  $$('[data-mod]', sub).forEach((t) => t.addEventListener('click', () => showSettingsModule(t.dataset.mod)));
  if (refocus) {
    // Choosing a group swaps the row beneath it: keep the focus on the group tile; choosing a tab keeps it on that tab.
    const back = (refocus.startsWith('[data-group') ? $(refocus, wrap) : $(refocus, sub)) || $('.tile.is-active', wrap);
    back?.focus({ preventScroll: true });
  }
}

/** "game-sauce 0.5.1 · database version 53" at the foot of My account, for everyone (it is what to quote when something needs reporting). */
async function loadVersionLine() {
  const el = $('#about-version'); if (!el) return;
  try { const v = await api('/version'); el.textContent = t('game-sauce {version} · database version {schema}', { version: v.version, schema: v.schema }); } catch { el.textContent = ''; }
}

/* ── Fingerprints (on the Scheduled tasks page): the background job that reads new files for their CRC32 / MD5 / SHA1 ── */
let imgcTimer = null;
const imgLog = { offset: 0, limit: 25, total: 0 };
const cmpIds = { orig: '', now: '', big: false };
/** Size both compare pictures together (px). Past 440 px a larger copy of each is loaded, so a bigger view is sharp, not stretched. */
function setCmpSize(px) {
  const card = $('#imgc-compare .imgc-cmp-card'); if (!card) return;
  card.style.setProperty('--cmp-w', `${px}px`); $('#imgc-cmp-px').textContent = `${px} px`;
  const big = px > 440;
  if (!cmpIds.orig || (big === cmpIds.big && $('#imgc-cmp-orig').getAttribute('src'))) return;
  cmpIds.big = big;
  const w = big ? 1200 : 448, t = Date.now();
  $('#imgc-cmp-orig').src = `${cmpIds.orig}?w=${w}&t=${t}`; $('#imgc-cmp-webp').src = `${cmpIds.now}?w=${w}&t=${t}`;
}
/** The converted pictures, a page at a time: which game, which picture, the sizes, and whether the original is still there to compare. */
async function loadImageLog() {
  const list = $('#imgc-log-list'); if (!list) return;
  const q = $('#imgc-log-q').value.trim(), state = $('#imgc-log-state').value;
  const r = await api(`/admin/images/convert/log?offset=${imgLog.offset}&limit=${imgLog.limit}&state=${encodeURIComponent(state)}&q=${encodeURIComponent(q)}`);
  imgLog.total = r.total;
  const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const label = { converted: 'Converted, original kept', final: 'Converted, original gone', restored: 'Returned' };
  list.innerHTML = r.items.length
    ? `<table><thead><tr><th>Game</th><th>Picture</th><th class="num">Before</th><th class="num">After</th><th class="num">Saved</th><th>State</th><th></th></tr></thead><tbody>${r.items.map((i) => `<tr>
        <td>${esc(i.title)}${i.platform ? ` <span class="hint">${esc(i.platform)}${i.list ? `, ${esc(i.list)}` : ''}</span>` : ''}<div class="hint">${esc(i.file)}</div></td>
        <td>${esc(i.kind)}</td><td class="num">${kb(i.old_bytes)}</td><td class="num">${i.state === 'restored' ? '' : kb(i.new_bytes)}</td><td class="num">${i.state === 'restored' ? '' : `${i.saving_pct}%`}</td>
        <td>${esc(label[i.state] || i.state)}<div class="hint">${esc(i.converted_at ? new Date(`${String(i.converted_at).replace(' ', 'T')}Z`).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')}${i.quality ? `, ${esc(t('quality {value}', { value: i.quality }))}` : ''}</div></td>
        <td>${i.can_compare ? `<button type="button" class="btn btn-sm" data-imgc-cmp="${i.id}" data-title="${esc(i.title)}" data-before="${i.old_bytes}" data-after="${i.new_bytes}">Compare</button>` : ''}</td></tr>`).join('')}</tbody></table>`
    : '<p class="hint">Nothing here yet.</p>';
  const from = r.total ? r.offset + 1 : 0, to = Math.min(r.offset + r.items.length, r.total);
  $('#imgc-log-count').textContent = `${from.toLocaleString()}–${to.toLocaleString()} / ${r.total.toLocaleString()}`;
  $('#imgc-log-prev').disabled = r.offset <= 0; $('#imgc-log-next').disabled = r.offset + r.items.length >= r.total;
  $$('[data-imgc-cmp]', list).forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.imgcCmp;
    $('#imgc-cmp-title').textContent = b.dataset.title;
    const orig = `/api/admin/images/convert/log/${id}/original`, now = `/api/admin/images/convert/log/${id}/webp`;
    // The pictures start at the size of a tile; the slider makes both bigger or smaller together (a larger copy is fetched once it goes past 440 px), and a link opens each in full size in a new tab.
    cmpIds.orig = orig; cmpIds.now = now; cmpIds.big = false;
    setCmpSize(224);
    $('#imgc-cmp-range').value = 224;
    $('#imgc-cmp-orig-open').href = orig; $('#imgc-cmp-webp-open').href = now;
    $('#imgc-cmp-orig-cap').textContent = t('Before: {size}', { size: kb(Number(b.dataset.before)) });
    $('#imgc-cmp-webp-cap').textContent = t('Now (WebP): {size}', { size: kb(Number(b.dataset.after)) });
    $('#imgc-compare').classList.remove('hidden'); $('#imgc-cmp-close').focus({ preventScroll: true });
  }));
}
/** A summary as a small table, one fact to a line. */
const factTable = (rows) => `<table class="fact-table"><tbody>${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</tbody></table>`;
async function loadImageConvert(fillForm = true) {
  const box = $('#imgc-status'); if (!box) return;
  clearTimeout(imgcTimer);
  const s = await api('/admin/images/convert');
  const mb = (n) => (n / 1048576).toFixed(1);
  if (fillForm) {
    $('#imgc-keep').value = s.keep_days;
    $$('[name="imgc-keep-mode"]').forEach((r) => { r.checked = r.value === (s.keep_forever ? 'forever' : 'days'); });
  }
  const rows = [], num = (v) => v.toLocaleString();
  if (s.running) {
    rows.push([t('Running'), t('{done} of {total} pictures looked at', { done: num(s.done), total: num(s.total) })], [t('Converted'), num(s.converted)], [t('Left as they were'), num(s.skipped)], [t('Failed'), num(s.failed)], [t('Saved so far'), `${mb(s.bytes_saved)} MB`]);
    if (s.limit) rows.push([t('Trial'), t('Stops after {limit} converted', { limit: num(s.limit) })]);
    if (s.current) rows.push([t('Now'), s.current]);
  } else if (s.mode === 'overnight') {
    rows.push([t('Schedule'), `${s.window_start} – ${s.window_end}`], [t('Server time now'), `${s.server_time} (${s.server_tz})`]);
    if (s.paused) rows.push([t('Status'), t('Stopped for now.')]);
  } else rows.push([t('Schedule'), t('Not scheduled.')]);
  if (!s.running && s.limit_reached) rows.push([t('Last run'), t('Stopped after {count} pictures, as asked', { count: num(s.converted) })]);
  rows.push([t('Pictures converted'), num(s.converted_total)], [t('Size before'), `${mb(s.before_total)} MB`], [t('Size after'), `${mb(s.after_total)} MB`], [t('Space saved'), `${mb(s.saved_total)} MB`],
    [t('Originals being kept'), `${num(s.originals_kept)} (${mb(s.originals_kept_bytes)} MB)`],
    [t('Originals removed'), s.keep_forever ? t('When you remove them') : t('{days} days after conversion', { days: s.keep_days })]);
  box.innerHTML = factTable(rows);
  // The progress bar: a trial counts toward its limit, a full run toward every picture; the time left is worked out from the pace so far.
  const bar = $('#imgc-progress');
  if (s.running) {
    const den = s.limit || s.total, num = s.limit ? s.converted : s.done;
    const pct = den ? Math.min(100, Math.round((100 * num) / den)) : 0;
    const secs = s.started_at ? (Date.now() - new Date(s.started_at).getTime()) / 1000 : 0;
    const left = num > 0 && secs > 3 ? Math.round((secs / num) * (den - num)) : null;
    const span = (n) => (n >= 3600 ? `${Math.floor(n / 3600)} h ${Math.round((n % 3600) / 60)} min` : n >= 60 ? `${Math.round(n / 60)} min` : `${n} s`);   // unit symbols, not words
    bar.classList.remove('hidden'); $('#imgc-bar').value = pct;
    $('#imgc-pct').textContent = left !== null ? t('{pct}%, about {time} left', { pct, time: span(left) }) : `${pct}%`;
  } else bar.classList.add('hidden');
  if (!s.running && $('#imgc-log-box') && !$('#imgc-log-box').classList.contains('hidden')) loadImageLog().catch(() => {});
  $('#imgc-run').disabled = s.running; $('#imgc-restore').disabled = s.running; $('#imgc-remove').disabled = s.running || !s.originals_kept;
  if (!$('#imgc-save').dataset.bound) {
    $('#imgc-save').dataset.bound = '1';
    const say = (m) => { $('#imgc-msg').textContent = m; };
    $('#imgc-save').addEventListener('click', async () => {
      try { await api('/admin/images/convert', { method: 'PUT', body: JSON.stringify({ keep_days: Number($('#imgc-keep').value), keep_forever: ($$('[name="imgc-keep-mode"]').find((r) => r.checked) || {}).value === 'forever' }) }); say(t('Saved.')); loadImageConvert(true); } catch (err) { say(err.message); toast(err.message, true); }
    });
    $('#imgc-to-schedules').addEventListener('click', () => {
      showSettingsModule('schedules');
      setTimeout(() => $('#sched-webp')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 400);   // once the page above it has filled in
    });
    $('#imgc-estimate').addEventListener('click', async () => {
      say(t('Working it out…')); $('#imgc-estimate').disabled = true;
      try {
        const e = await api('/admin/images/convert/estimate');
        say([t('Stored PNG and JPEG pictures: {count}, {size} MB.', { count: e.pictures.toLocaleString(), size: mb(e.bytes) }),
          t('Judging by a sample of {sampled} at quality {quality}, about {pct}% would be converted and the library would shrink by about {saving} MB ({savingPct}%).', { sampled: e.sampled, quality: e.quality, pct: e.would_convert_pct, saving: mb(e.estimated_saving_bytes), savingPct: e.estimated_saving_pct }),
          t('Nothing was changed.')].join(' '));
      } catch (err) { say(err.message); } finally { $('#imgc-estimate').disabled = false; }
    });
    $('#imgc-run').addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Convert the stored pictures now?', body: 'Every stored PNG and JPEG that shrinks by at least 10% is replaced with a WebP at the quality chosen above. The originals are kept for the number of days set here, and Return originals undoes it.', okLabel: 'Convert' });
      if (!ok) return;
      try { await api('/admin/images/convert/run', { method: 'POST', body: JSON.stringify({ limit: Number($('#imgc-limit').value) || 0 }) }); say(''); } catch (err) { toast(err.message, true); }
      loadImageConvert(false);
    });
    $('#imgc-log-toggle').addEventListener('click', () => {
      const box = $('#imgc-log-box'), open = box.classList.toggle('hidden') === false;
      $('#imgc-log-toggle').textContent = open ? 'Hide converted pictures' : 'Show converted pictures';
      if (open) { imgLog.offset = 0; loadImageLog().catch((err) => toast(err.message, true)); }
    });
    let logTimer = null;
    const logAgain = () => { imgLog.offset = 0; $('#imgc-compare').classList.add('hidden'); loadImageLog().catch(() => {}); };
    $('#imgc-log-q').addEventListener('input', () => { clearTimeout(logTimer); logTimer = setTimeout(logAgain, 300); });
    $('#imgc-log-state').addEventListener('change', logAgain);
    $('#imgc-log-prev').addEventListener('click', () => { imgLog.offset = Math.max(0, imgLog.offset - imgLog.limit); loadImageLog().catch(() => {}); });
    $('#imgc-log-next').addEventListener('click', () => { imgLog.offset += imgLog.limit; loadImageLog().catch(() => {}); });
    $('#imgc-cmp-range').addEventListener('input', (e) => setCmpSize(Number(e.target.value)));
    $('#imgc-cmp-reset').addEventListener('click', () => { $('#imgc-cmp-range').value = 224; setCmpSize(224); });
    const closeCmp = () => { $('#imgc-compare').classList.add('hidden'); $('#imgc-cmp-orig').removeAttribute('src'); $('#imgc-cmp-webp').removeAttribute('src'); };
    $('#imgc-cmp-close').addEventListener('click', closeCmp);
    $('#imgc-compare').addEventListener('click', (e) => { if (e.target === $('#imgc-compare')) closeCmp(); });   // a click outside the card closes it
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#imgc-compare').classList.contains('hidden')) closeCmp(); });
    $('#imgc-remove').addEventListener('click', async () => {
      // This one cannot be taken back, so it asks twice, with the figures as they are now (not as they were when the page opened).
      let cur; try { cur = await api('/admin/images/convert'); } catch (err) { toast(err.message, true); return; }
      if (!cur.originals_kept) { say(t('There are no kept originals to remove.')); return; }
      const ok = await confirmDialog({ title: 'Remove the originals?', body: t('Original pictures to be deleted for good: {count} ({size} MB). The WebP pictures stay, and those conversions can no longer be undone.', { count: cur.originals_kept.toLocaleString(), size: mb(cur.originals_kept_bytes) }), okLabel: 'Continue', danger: true });
      if (!ok) return;
      const again = await confirmDialog({ title: 'Are you sure?', body: t('This deletes the kept originals ({count}) and frees {size} MB. There is no recycle bin and no way back. Return originals will no longer work for them.', { count: cur.originals_kept.toLocaleString(), size: mb(cur.originals_kept_bytes) }), okLabel: 'Delete originals', danger: true, checkLabel: 'I understand the originals cannot be recovered' });
      if (!again.ok) return;
      if (!again.checked) { toast('Tick the box to confirm; nothing was removed.', true); return; }
      try { const r = await api('/admin/images/convert/remove-originals', { method: 'POST' }); say(t('Originals removed: {count}, {size} MB freed.', { count: r.removed.toLocaleString(), size: mb(r.bytes) })); } catch (err) { toast(err.message, true); }
      loadImageConvert(true);
    });
    $('#imgc-stop').addEventListener('click', async () => { await api('/admin/images/convert/stop', { method: 'POST' }).catch((e) => toast(e.message, true)); loadImageConvert(false); });
    $('#imgc-restore').addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Return the originals?', body: 'Every converted picture is replaced by its original again, as long as the original is still kept. Pictures whose originals are already gone stay as WebP.', okLabel: 'Return them', danger: true });
      if (!ok) return;
      try { const r = await api('/admin/images/convert/restore', { method: 'POST' }); say([t('Pictures put back: {count}.', { count: r.restored.toLocaleString() }), r.unavailable ? t('Could not be put back (their originals are gone): {count}.', { count: r.unavailable.toLocaleString() }) : ''].filter(Boolean).join(' ')); } catch (err) { toast(err.message, true); }
      loadImageConvert(true);
    });
  }
  if (activeSettingsModule === 'images' && s.running) imgcTimer = setTimeout(() => loadImageConvert(false).catch(() => {}), 3000);
}
/** Settings > Library tools > WebP tool: WebP copies for faster loading (the stored pictures are never changed). */
async function loadImages() {
  const box = $('#img-status'); if (!box) return;
  const s = await api('/admin/images');
  const mb = (n) => (n / 1048576).toFixed(1);
  $('#img-enabled').checked = s.enabled;
  const q = $('#img-quality'); q.min = s.min; q.max = s.max; q.value = s.quality;
  $('#img-qval').textContent = s.quality;
  $('#img-range').textContent = `${s.min}–${s.max}`;
  const saved = s.stats.bytes_in ? Math.round(100 - (100 * s.stats.bytes_out) / s.stats.bytes_in) : 0;
  const st = s.stats, num = (v) => v.toLocaleString();
  if (s.available) {
    const rows = [[t('WebP copies kept'), `${num(s.cache.files)} (${mb(s.cache.bytes)} MB)`],
      [t('Thumbnails made'), num(st.thumbnails)], [t('Full-size pictures converted'), num(st.converted)], [t('Kept as they were'), num(st.kept_original)], [t('Failed'), num(st.failed)]];
    if (st.bytes_in) rows.push([t('Converted pictures are smaller by'), `${saved}% (${mb(st.bytes_in)} MB → ${mb(st.bytes_out)} MB)`]);
    if (st.queued) rows.push([t('Waiting'), num(st.queued)]);
    box.innerHTML = factTable(rows) + `<p class="hint">${esc(t('Thumbnails and pictures are counted since the server started.'))}</p>`;
  } else box.textContent = t('The picture converter could not be loaded on this machine, so pictures are sent as they are.');
  if (!$('#img-save').dataset.bound) {
    $('#img-save').dataset.bound = '1';
    let sample = null, timer = null, seq = 0;
    // The preview: the same middle piece of one real cover, stored and as WebP at the slider's quality. The server holds the floor, so the slider cannot ask for less.
    const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
    const preview = async (another = false) => {
      const mine = ++seq;
      try {
        const info = await api(`/admin/images/preview?quality=${q.value}${sample && !another ? `&rom=${sample}` : ''}`);
        if (mine !== seq) return;
        if (!info.sample) { $('#img-preview').classList.add('hidden'); return; }
        $('#img-preview').classList.remove('hidden');
        sample = info.sample.id;
        $('#img-prev-title').textContent = `${info.sample.title} (${info.width}×${info.height} ${info.format})`;
        const v = `&rom=${sample}&quality=${q.value}&t=${mine}`;
        $('#img-prev-orig').src = `/api/admin/images/preview/original.png?${v}`;
        $('#img-prev-webp').src = `/api/admin/images/preview/webp.png?${v}`;
        $('#img-prev-orig-cap').textContent = t('As stored: {size}', { size: kb(info.original_bytes) });
        const seen = { quality: info.quality, size: kb(info.webp_bytes), pct: Math.abs(info.saving_pct) };
        $('#img-prev-webp-cap').textContent = t(info.would_convert ? 'WebP at {quality}: {size} ({pct}% smaller)'
          : info.saving_pct < 0 ? 'WebP at {quality}: {size} ({pct}% larger): not worth it, so this cover would be left as it is'
            : 'WebP at {quality}: {size} (only {pct}% smaller): not worth it, so this cover would be left as it is', seen);
      } catch (err) { if (mine === seq) { $('#img-prev-note').textContent = err.message; } }
    };
    q.addEventListener('input', () => { $('#img-qval').textContent = q.value; clearTimeout(timer); timer = setTimeout(() => preview(), 300); });
    $('#img-prev-next').addEventListener('click', () => preview(true));
    preview();
    $('#img-save').addEventListener('click', async () => {
      try { await api('/admin/images', { method: 'PUT', body: JSON.stringify({ enabled: $('#img-enabled').checked, quality: Number(q.value) }) }); $('#img-msg').textContent = t('Saved.'); loadImages(); } catch (err) { $('#img-msg').textContent = err.message; toast(err.message, true); }
    });
    $('#img-clear').addEventListener('click', async () => {
      try { await api('/admin/images/clear', { method: 'POST' }); $('#img-msg').textContent = t('The WebP copies were cleared; they are made again as pictures are opened.'); loadImages(); } catch (err) { toast(err.message, true); }
    });
  }
}
let hashTimer = null;
async function loadHashing(fillForm = true) {   // fillForm: put the saved choices into the form (the first time, and after Save); the refreshes while a job runs only touch the status, so a change you are making is not undone
  const box = $('#hash-status'); if (!box) return;
  clearTimeout(hashTimer);
  const s = await api('/admin/hashing');
  const n = (v) => Number(v || 0).toLocaleString();
  const pct = s.running && s.total ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
  const lines = [];
  if (s.paused && !s.running && s.pending) lines.push(`<b>${esc(t('Paused'))}</b>: ${n(s.pending)} ${esc(t('games are waiting. Press Run now to continue.'))}`);
  else if (s.running) lines.push(`<b>${esc(t('Working'))}</b>: ${n(s.done)} ${esc(t('of'))} ${n(s.total)}${s.current ? ` · ${esc(s.current)}` : ''}`);
  else if (s.waiting_for_window) lines.push(`${n(s.pending)} ${esc(t('games are waiting for the overnight window'))} (${esc(s.window_start)}–${esc(s.window_end)}).`);
  else if (s.pending) lines.push(`${n(s.pending)} ${esc(t('games are waiting for their fingerprints.'))}`);
  else lines.push(esc(t('Every game has its fingerprints.')));
  if (s.duplicates_removed) lines.push(`${n(s.duplicates_removed)} ${esc(t('duplicates removed in this run'))}`);
  if (s.skipped_large) lines.push(`${n(s.skipped_large)} ${esc(t('large files skipped (over the size limit)'))}`);
  if (s.unreadable) lines.push(`${n(s.unreadable)} ${esc(t('files could not be read and are skipped until they change'))}`);
  lines.push(`<small class="hint">${esc(t('Server time now'))}: ${esc(s.server_time)} (${esc(s.server_tz)})</small>`);
  box.innerHTML = `${s.running ? `<div class="hash-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>` : ''}<p>${lines.join('<br>')}</p>`;
  if (!$('#hash-save').dataset.wired) {
    $('#hash-save').dataset.wired = '1';
    $('#hash-save').addEventListener('click', async () => {
      const mode = ($('input[name="hash-mode"]:checked') || {}).value;
      try { await api('/admin/hashing', { method: 'PUT', body: JSON.stringify({ mode, window_start: $('#hash-from').value, window_end: $('#hash-to').value, max_gb: $('#hash-max').value }) }); $('#hash-msg').textContent = t('Saved.'); loadHashing(true); }
      catch (err) { $('#hash-msg').textContent = err.message; }
    });
    $('#hash-run').addEventListener('click', async () => { await api('/admin/hashing/run', { method: 'POST' }).catch((e) => toast(e.message, true)); loadHashing(false); });
    $('#hash-stop').addEventListener('click', async () => { await api('/admin/hashing/stop', { method: 'POST' }).catch((e) => toast(e.message, true)); loadHashing(false); });
  }
  if (fillForm) {
    const radio = $(`input[name="hash-mode"][value="${s.mode}"]`); if (radio) radio.checked = true;
    $('#hash-from').value = s.window_start; $('#hash-to').value = s.window_end; $('#hash-max').value = s.max_gb || 0;
  }
  $('#hash-run').disabled = s.running || !s.pending; $('#hash-stop').disabled = !s.running;
  // while this page is open and the job is working (or about to), keep the figures fresh
  if (activeSettingsModule === 'schedules' && (s.running || (s.pending && s.mode !== 'overnight'))) hashTimer = setTimeout(() => loadHashing(false).catch(() => {}), 3000);
}

/* ── Scheduled tasks: backups and WebP conversion share their stored settings with their own pages; each page reads them afresh when it opens ── */
function loadSchedules() {
  const fail = (err) => toast(err.message, true);
  loadHashing().catch(fail);
  loadScheduledBackup().catch(fail);
  loadScheduledConvert().catch(fail);
  loadScanSchedule().catch(fail);
}

async function loadScheduledBackup() {
  const { settings: s } = await api('/backup');
  $('#sched-backup-interval').value = String(s.interval_hours);
  $('#sched-backup-keep').value = s.keep;
  $('#sched-backup-dir').value = s.dir;
  $('#sched-backup-dir').placeholder = s.default_dir;
  $('#sched-backup-status').innerHTML = [
    s.last_at ? esc(t('Last scheduled or server backup: {when}.', { when: new Date(s.last_at).toLocaleString() })) : esc(t('No server backup has run yet.')),
    s.last_error ? `<span style="color:var(--warn)">${esc(t('Last error: {error}', { error: s.last_error }))}</span>` : ''
  ].filter(Boolean).join(' ');
}

async function loadScheduledConvert() {
  const s = await api('/admin/images/convert');
  $$('[name="sched-imgc-mode"]').forEach((r) => { r.checked = r.value === s.mode; });
  $('#sched-imgc-from').value = s.window_start; $('#sched-imgc-to').value = s.window_end; $('#sched-imgc-keep').value = s.keep_days;
  $$('[name="sched-imgc-keep-mode"]').forEach((r) => { r.checked = r.value === (s.keep_forever ? 'forever' : 'days'); });
}

const paintScanAt = () => $('#sched-scan-at-field').classList.toggle('hidden', Number($('#sched-scan-every').value) < 24);
async function loadScanSchedule() {
  const s = await api('/admin/scan-schedule');
  $('#sched-scan-every').value = String(s.every_hours);
  $('#sched-scan-at').value = s.at;
  paintScanAt();
  $('#sched-scan-status').innerHTML = [
    s.running ? esc(t('A scheduled scan is running now.'))
      : s.last_at ? esc(t('Last scheduled scan: {when}. New ROMs: {added}.', { when: new Date(s.last_at).toLocaleString(), added: s.last_added.toLocaleString() })) : esc(t('No scheduled scan has run yet.')),
    s.last_error ? `<span style="color:var(--warn)">${esc(t('Last error: {error}', { error: s.last_error }))}</span>` : '',
    esc(`${t('Server time now')}: ${s.server_time} (${s.server_tz})`)
  ].filter(Boolean).join(' ');
}

$('#sched-scan-every')?.addEventListener('change', paintScanAt);
$('#sched-scan-save')?.addEventListener('click', async () => {
  try {
    await api('/admin/scan-schedule', { method: 'PUT', body: JSON.stringify({ every_hours: Number($('#sched-scan-every').value), at: $('#sched-scan-at').value || undefined }) });
    toast(t('Saved.'));
    await loadScanSchedule();
  } catch (err) { toast(err.message, true); }
});
$('#sched-backup-save')?.addEventListener('click', async () => {
  try {
    await api('/backup/settings', { method: 'PUT', body: JSON.stringify({
      interval_hours: Number($('#sched-backup-interval').value), keep: Number($('#sched-backup-keep').value), dir: $('#sched-backup-dir').value.trim()
    }) });
    toast(t('Backup settings saved'));
    await loadScheduledBackup();
  } catch (err) { toast(err.message, true); }
});
$('#sched-imgc-save')?.addEventListener('click', async () => {
  const picked = (name) => ($$(`[name="${name}"]`).find((r) => r.checked) || {}).value;
  try {
    await api('/admin/images/convert', { method: 'PUT', body: JSON.stringify({ mode: picked('sched-imgc-mode'), window_start: $('#sched-imgc-from').value, window_end: $('#sched-imgc-to').value, keep_days: Number($('#sched-imgc-keep').value), keep_forever: picked('sched-imgc-keep-mode') === 'forever' }) });
    $('#sched-imgc-msg').textContent = t('Saved.');
    await loadScheduledConvert();
  } catch (err) { $('#sched-imgc-msg').textContent = err.message; toast(err.message, true); }
});

/* ── Backups module ── */
/** Settings > Backups > Videos and music: pick a platform and what to include, see how much it is, download it as a zip. */
function initVideoExport() {
  const sel = $('#vexport-platform'), sum = $('#vexport-summary'), zip = $('#vexport-zip');
  if (!sel) return;
  const kinds = () => ['video', 'theme', 'music'].filter((k) => $(`#vexport-${k}`).checked).join(',');
  const qs = () => new URLSearchParams({ ...(sel.value ? { platform: sel.value } : {}), kinds: kinds() }).toString();
  const n = (v) => Number(v || 0).toLocaleString();
  const refresh = async (fill) => {
    if (!kinds()) { sum.textContent = t('Choose at least one of Videos, Theme videos and Music.'); zip.disabled = true; return; }
    try {
      const c = await api('/video-library/export/summary?' + qs());
      if (fill) {
        const keep = sel.value;
        sel.innerHTML = `<option value="">${esc(t('All platforms'))}</option>` + c.platforms.map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${n(p.files)})</option>`).join('');
        sel.value = c.platforms.some((p) => p.slug === keep) ? keep : '';
        return refresh(false);
      }
      zip.disabled = !c.files;
      sum.textContent = c.files ? t('Files: {files} ({size}). Videos: {v}, theme videos: {th}, music: {m}.', { files: n(c.files), size: fmtBytes(c.bytes), v: n(c.videos), th: n(c.theme), m: n(c.music) }) : t('There are no videos or music for that choice.');
    } catch (err) { sum.textContent = err.message; zip.disabled = true; }
  };
  if (!sel.dataset.ready) {
    sel.dataset.ready = '1';
    sel.onchange = () => refresh(false);
    ['video', 'theme', 'music'].forEach((k) => { $(`#vexport-${k}`).onchange = () => refresh(true); });
    // a plain download link: the browser's own downloader handles a big file, and the sign-in cookie goes with it
    zip.onclick = () => { location.href = '/api/video-library/export.zip?' + qs(); };
  }
  refresh(true);
}

async function loadBackups() {
  const data = await api('/backup');
  const s = data.settings;
  $('#backup-keep').value = s.keep;
  $('#backup-dir').value = s.dir;
  $('#backup-dir').placeholder = s.default_dir;
  const path = `<code>${esc(s.default_dir)}</code>`;
  $('#backup-hint').innerHTML = [s.dir ? '' : t('Using the default folder {path}.', { path }),
    t('Point the folder at a network share or a mounted disk so backups survive the machine itself.'),
    s.key_in_env ? `<strong>${t('The encryption key comes from {name} and is not in backups: keep it somewhere safe.', { name: '<code>GAMESAUCE_SECRET_KEY</code>' })}</strong>` : ''].filter(Boolean).join(' ');
  const every = { 0: 'Never (manual only)', 6: 'Every 6 hours', 12: 'Every 12 hours', 24: 'Daily', 168: 'Weekly' }[s.interval_hours];
  $('#backup-status').innerHTML = [
    esc(`${t('Schedule')}: ${t(every)}.`),
    s.last_at ? esc(t('Last scheduled or server backup: {when}.', { when: new Date(s.last_at).toLocaleString() })) : esc(t('No server backup has run yet.')),
    s.last_error ? `<span style="color:var(--warn)">${esc(t('Last error: {error}', { error: s.last_error }))}</span>` : ''
  ].filter(Boolean).join(' ');
  $('#backup-list').innerHTML = data.items.length ? data.items.map((b) => `
    <div class="result-row ok" style="gap:10px">
      <span class="status"></span>
      <span class="name">${esc(b.name)} <span class="note">· ${fmtBytes(b.size)}</span></span>
      <a class="btn btn-sm" href="/api/backup/files/${encodeURIComponent(b.name)}" download>Download</a>
      <button class="btn btn-sm" data-bk-restore="${esc(b.name)}" title="Check this backup and restore it">Restore…</button>
      <button class="btn btn-sm btn-danger" data-bk-del="${esc(b.name)}">Delete</button>
    </div>`).join('') : '<div class="side-empty">No backups in the server folder yet.</div>';
  $$('[data-bk-restore]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true; const label = b.textContent; b.textContent = 'Checking…';
    try {
      const data = await api('/backup/restore/inspect-server', { method: 'POST', body: JSON.stringify({ name: b.dataset.bkRestore }) });
      showRestoreReview(data);
      $('#restore-result')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (err) { toast(err.message, true); }
    finally { b.disabled = false; b.textContent = label; }
  }));
  $$('[data-bk-del]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this backup?', body: b.dataset.bkDel, okLabel: 'Delete', danger: true });
    if (!ok) return;
    await api(`/backup/files/${encodeURIComponent(b.dataset.bkDel)}`, { method: 'DELETE' });
    loadBackups();
  }));
}

$('#backup-save')?.addEventListener('click', async () => {
  try {
    await api('/backup/settings', { method: 'PUT', body: JSON.stringify({
      keep: Number($('#backup-keep').value), dir: $('#backup-dir').value.trim()
    }) });
    toast('Backup settings saved');
    loadBackups();
  } catch (err) { toast(err.message, true); }
});
$('#backup-to-schedules')?.addEventListener('click', () => showSettingsModule('schedules'));
$('#backup-run')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget; btn.disabled = true; const label = btn.textContent; btn.textContent = 'Backing up…';
  try {
    const r = await api('/backup/run', { method: 'POST', body: '{}' });
    toast(`Saved ${r.name} (${fmtBytes(r.size)})${r.pruned?.length ? `, removed ${r.pruned.length} old` : ''}`);
    loadBackups();
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = label; }
});

/* ── Restore ── */
let restoreStaged = null;

async function loadRestoreStatus() {
  try {
    const s = await api('/backup/restore/status');
    const last = s.last;
    $('#restore-last').innerHTML = last
      ? `Last restore: ${esc(new Date(last.at).toLocaleString())}${last.backup_created_at ? ` (backup of ${esc(new Date(last.backup_created_at).toLocaleString())})` : ''}. The data it replaced is kept in <code>${esc(last.previous_data_kept_in)}</code>.`
      : '';
  } catch { /* status is informational */ }
}

$('#restore-inspect')?.addEventListener('click', async (e) => {
  const file = $('#restore-file').files?.[0];
  if (!file) return toast('Choose a backup file first', true);
  const btn = e.currentTarget; btn.disabled = true; const label = btn.textContent; btn.textContent = 'Checking…';
  const box = $('#restore-result');
  try {
    const fd = new FormData(); fd.append('backup', file);
    const res = await fetch('/api/backup/restore/inspect', {
      method: 'POST', credentials: 'same-origin',
      headers: { Authorization: `Bearer ${sessionStorage.getItem('gamesauce_token') || ''}` }, body: fd
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'That file could not be read');
    showRestoreReview(data);
  } catch (err) {
    box.classList.add('hidden');
    toast(err.message, true);
  } finally { btn.disabled = false; btn.textContent = label; }
});

/** Shows what is inside a checked (staged) backup and the confirm-to-restore controls. */
function showRestoreReview(data) {
  const box = $('#restore-result');
  restoreStaged = data;
  const c = data.counts, now = data.current_counts;
  const row = (name, a, b) => `<tr><td>${name}</td><td><b>${a ?? '—'}</b></td><td style="color:var(--dim)">${b ?? '—'}</td></tr>`;
  box.classList.remove('hidden');
  box.innerHTML = `
    <div style="font-weight:650;margin-bottom:6px">This backup is valid${data.source_name ? ` <span class="note" style="font-weight:400">· ${esc(data.source_name)}</span>` : ''}</div>
    <div class="hint" style="margin:0 0 8px">Made ${esc(data.manifest.created_at ? new Date(data.manifest.created_at).toLocaleString() : 'at an unknown time')} · game-sauce ${esc(data.manifest.app_version || '?')}</div>
    <table style="border-collapse:collapse;font-size:13px;margin-bottom:8px">
      <tr style="color:var(--dim)"><td></td><td style="padding-right:24px">In the backup</td><td>On the server now</td></tr>
      ${row('ROMs', c.roms, now.roms)}${row('Users', c.users, now.users)}${row('Collections', c.collections, now.collections)}${row('Saves', c.saves, now.saves)}
    </table>
    ${data.warnings.map((w) => `<p class="hint" style="color:var(--warn);margin:4px 0">⚠ ${esc(w)}</p>`).join('')}
    ${data.restart_supported ? '' : '<p class="hint" style="color:var(--warn);margin:4px 0">⚠ This server cannot restart itself (it is not running under systemd or Docker). After you confirm, restart game-sauce yourself to finish the restore.</p>'}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px">
      <input id="restore-confirm" class="select" placeholder="Type RESTORE to confirm" autocomplete="off" style="width:220px" />
      <button class="btn btn-danger" id="restore-apply">Restore this backup</button>
      <button class="btn btn-ghost" id="restore-cancel">Cancel</button>
    </div>`;
  $('#restore-cancel').onclick = async () => { try { await api('/backup/restore/cancel', { method: 'POST', body: '{}' }); } catch { /* none */ } restoreStaged = null; box.classList.add('hidden'); box.innerHTML = ''; };
  $('#restore-apply').onclick = async () => {
    if ($('#restore-confirm').value.trim() !== 'RESTORE') return toast('Type RESTORE (capitals) to confirm', true);
    const ok = await confirmDialog({
      title: 'Replace the current data with this backup?',
      body: 'A safety backup of the current data is saved first, and the data being replaced is kept. The server will restart and everyone will need to sign in again.',
      okLabel: 'Restore', danger: true
    });
    if (!ok) return;
    try {
      const r = await api('/backup/restore/apply', { method: 'POST', body: JSON.stringify({ token: restoreStaged.token, confirm: 'RESTORE' }) });
      box.innerHTML = r.restarting
        ? `<div style="font-weight:650">Restoring…</div><p class="hint">Safety backup saved as <code>${esc(r.safety_backup)}</code>. The server is restarting; this page will reload when it is back.</p>`
        : `<div style="font-weight:650">Ready to finish</div><p class="hint">Safety backup saved as <code>${esc(r.safety_backup)}</code>. <strong>Restart game-sauce now</strong> (for example <code>systemctl restart game-sauce</code> or <code>docker compose restart</code>) to complete the restore.</p>`;
      if (r.restarting) waitForServerThenReload();
    } catch (err) { toast(err.message, true); }
  };
}

// After a restore the server goes away briefly; poll health, then reload to the sign-in page.
function waitForServerThenReload() {
  sessionStorage.removeItem('gamesauce_token');
  let tries = 0, wentDown = false;
  const t = setInterval(async () => {
    tries++;
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (r.ok && wentDown) { clearInterval(t); location.reload(); return; }
      if (r.ok && tries > 25) { clearInterval(t); location.reload(); }
    } catch { wentDown = true; }
    if (tries > 120) clearInterval(t);
  }, 1000);
}

// The pinned Settings header changes height as its tiles wrap; sticky bars inside a module
// (e.g. Platforms → Add platform) sit just beneath it using this measured offset.
(function trackSettingsAnchor() {
  const anchor = document.querySelector('.settings-anchor');
  if (!anchor || typeof ResizeObserver === 'undefined') return;
  const set = () => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
    document.documentElement.style.setProperty('--settings-anchor-h', `${Math.max(0, anchor.offsetHeight - rem * 1.4286)}px`);
  };
  new ResizeObserver(set).observe(anchor);
  set();
})();

function initExportBox() {
  const sel = $('#export-platform'), hid = $('#export-hidden'), sum = $('#export-summary');
  if (!sel || sel.dataset.ready) return; sel.dataset.ready = '1';
  sel.innerHTML = '<option value="">All platforms</option>' + platformOptions({ only: (p) => p.count, label: (p) => `${p.name} (${p.count})` });
  const qs = () => new URLSearchParams({ ...(sel.value ? { platform: sel.value } : {}), ...(hid.checked ? { hidden: '1' } : {}) }).toString();
  const refresh = async () => { try { const c = await api('/roms/export/summary?' + qs()); sum.textContent = `${c.games.toLocaleString()} game${c.games === 1 ? '' : 's'}, ${c.covers.toLocaleString()} with a cover.`; } catch { sum.textContent = ''; } };
  sel.onchange = refresh; hid.onchange = refresh; refresh();
  // A plain download link: the browser's own downloader handles a big file, and the sign-in cookie goes with it.
  $('#export-csv').onclick = () => saveFile('/api/roms/export/games.csv?' + qs());
  $('#export-covers').onclick = () => { location.href = '/api/roms/export/covers.zip?' + qs(); };
}

function initCoverImport() {
  const zip = $('#covers-zip'), out = $('#covers-result'), applyBtn = $('#covers-apply');
  if (!zip || zip.dataset.ready) return; zip.dataset.ready = '1';
  const cp = $('#covers-platform');
  if (cp.options.length <= 1) cp.innerHTML += platformOptions({ only: (p) => p.count, label: (p) => `${p.name} (${p.count})` });
  cp.onchange = () => { applyBtn.disabled = true; };
  const run = async (apply) => {
    const f = zip.files?.[0];
    if (!f) return toast('Choose a zip file first', true);
    const fd = new FormData();
    fd.append('zip', f); fd.append('platform', $('#covers-platform')?.value || '');
    if ($('#covers-replace').checked) fd.append('replace', '1');
    if (apply) fd.append('apply', '1');
    out.textContent = apply ? 'Saving the pictures…' : 'Reading the zip…';
    applyBtn.disabled = true;
    try {
      const r = await api('/roms/bulk/import-covers', { method: 'POST', body: fd });
      const n = (v) => Number(v || 0).toLocaleString();
      out.innerHTML = apply
        ? `<b>Applied.</b> ${n(r.set)} cover${r.set === 1 ? '' : 's'} saved${r.not_image ? `, ${n(r.not_image)} skipped (not a JPEG, PNG or WebP picture)` : ''}${r.unreadable ? `, ${n(r.unreadable)} could not be read` : ''}.`
        : `${n(r.pictures)} picture${r.pictures === 1 ? '' : 's'} in the zip: ${n(r.matched)} match a game, ${n(r.will_set)} would be saved${r.already_have ? `, ${n(r.already_have)} games already have a cover (tick the box to replace them)` : ''}${r.not_image ? `, ${n(r.not_image)} cannot be used (only JPEG, PNG and WebP pictures are accepted: GIF and SVG are refused because they can carry scripts)` : ''}${r.other_platform ? `, ${n(r.other_platform)} left out (another platform's picture)` : ''}${r.unmatched ? `, ${n(r.unmatched)} match no game${r.unmatched_examples?.length ? ` (for example ${r.unmatched_examples.map(esc).join(', ')})` : ''}` : ''}.`;
      applyBtn.disabled = apply || !r.will_set;
      if (apply) { toast(`${r.set} cover${r.set === 1 ? '' : 's'} saved`); loadLibrary(); }
    } catch (err) { out.textContent = err.message; toast(err.message, true); }
  };
  $('#covers-preview').onclick = () => run(false);
  applyBtn.onclick = () => run(true);
  zip.onchange = () => { applyBtn.disabled = true; out.textContent = ''; };
  $('#covers-replace').onchange = () => { applyBtn.disabled = true; };
}

/* Tools > Add My Games: games from a CSV into the signed-in person's own Digital list and/or onto their Physical shelf. A "Library" column (Digital or Physical) in the file
 * says which list each game goes in; games with no value there (or a file with no such column) go to the list chosen above the file box. */
function initConsoleImport() {
  const file = $('#dgc-file'), out = $('#dgc-result'), applyBtn = $('#dgc-apply');
  if (!file || file.dataset.ready) return;
  file.dataset.ready = '1';
  const n = (v) => Number(v || 0).toLocaleString();
  const dest = () => $('input[name="dgc-dest"]:checked')?.value === 'physical' ? 'physical' : 'digital';
  // The choice (Digital or Physical) decides where games with no Library value go and which help is shown; changing it starts over with a fresh preview.
  const paintDest = () => { $('#dgc-digital-row').style.display = dest() === 'physical' ? '' : 'none'; $('#dgc-physical-help').style.display = dest() === 'physical' ? '' : 'none'; $('#dgc-digital-help').style.display = dest() === 'digital' ? '' : 'none'; applyBtn.disabled = true; };
  $$('input[name="dgc-dest"]').forEach((r) => r.addEventListener('change', paintDest));
  paintDest();
  const platName = (s) => (window.__platformsCache || []).find((p) => p.slug === s)?.name || s;
  // What the last preview showed: the dates choice and any removal to confirm go with the import that follows it.
  let dateOrder = null, shown = [];
  const run = async (apply) => {
    const f = file.files?.[0];
    if (!f) return toast('Choose a CSV file first', true);
    let csv; try { csv = await f.text(); } catch { return toast('The file could not be read', true); }
    let confirmed = false;
    if (apply && shown.some((x) => x.needs_confirm)) {
      const count = shown.reduce((s, x) => s + (x.removals_total || 0), 0);
      confirmed = await confirmDialog({ title: t('Remove games and their details?'), body: t('Games to be removed: {count}. Some have details of their own, or some rows of the file were skipped. They are listed in the preview, and removing them cannot be undone.', { count: n(count) }), okLabel: t('Remove and import'), danger: true });
      if (!confirmed) return;
    }
    try {
      // With a Library column the file is split in two; without one the whole file goes to the chosen list.
      const split = splitByLibrary(csv, dest());
      const parts = split.hasColumn ? { digital: split.digital, physical: split.physical } : { [dest()]: csv };
      const libs = ['digital', 'physical'].filter((lib) => parts[lib]);
      const send = (lib, saving, order) => api(lib === 'physical' ? '/physical/import' : '/digital/consoles/import', { method: 'POST', body: JSON.stringify({
        csv: parts[lib], apply: saving, replace: $('#dgc-replace').checked, overwrite: $('#dgc-overwrite').checked, date_order: order, confirm_removals: confirmed,
        ...(lib === 'physical' ? { digital: $('#dgc-digital').checked } : {}) }) }).then((r) => (split.hasColumn ? ownLines(r, split.lines[lib]) : r));
      // Always look first. One file has one way of writing dates: what one half of a split file shows for certain is used for the other.
      let looks = await Promise.all(libs.map((lib) => send(lib, false, dateOrder)));
      const certain = [...new Set(looks.map((r) => r.dates?.detected).filter(Boolean))];
      const bothWays = certain.length > 1 || looks.some((r) => r.dates?.mixed);
      let order = dateOrder;
      if (!order && certain.length === 1 && !bothWays && looks.some((r) => r.dates?.unsure)) { order = certain[0]; looks = await Promise.all(libs.map((lib) => send(lib, false, order))); }
      const mustChoose = !order && (certain.length > 1 || looks.some((r) => r.dates?.must_choose));
      if (apply && mustChoose) return toast(t('Choose how the dates in this file are written, then import.'), true);
      // What was previewed is what is imported: the same reading of the dates goes with it.
      const used = order || looks.map((r) => r.dates?.order).find(Boolean) || null;
      const results = apply ? [] : looks;
      if (apply) for (const lib of libs) results.push(await send(lib, true, used));
      const notes = [], can = [];
      if (split.problems.length) notes.push(split.problems.map((p) => esc(importLine(p))).join('<br>'));
      libs.forEach((lib, i) => {
        const r = results[i];
        const head = split.hasColumn ? `<b>${t(lib === 'digital' ? 'Digital Library' : 'Physical shelf')}</b> (${t('Games: {count}', { count: n(split.counts[lib]) })}): ` : '';
        notes.push(head + (lib === 'physical' ? physical.importSummary(r, platName) : digital.importSummary(r)));
        if (!apply && (r.added || r.updated || r.removed || r.dlc_added || (lib === 'digital' && (r.physical_on || r.physical_off)))) can.push(lib);
        if (apply) toast(t(lib === 'physical' ? 'Games added to your Physical shelf: {count}' : 'Games added to your Digital Library: {count}', { count: n(r.added) }));
      });
      if (!notes.length) notes.push(t('There are no games in the file.'));
      shown = apply ? [] : looks;
      const dates = apply ? '' : datesBox(looks, used, mustChoose, bothWays);
      out.innerHTML = dates + notes.join('<br><br>') + (apply || !can.length ? '' : `<p class="imp-nothing">${esc(t('Nothing has been saved yet. Press Import games to save it.'))}</p>`);
      $('#dgc-date-order')?.addEventListener('change', (e) => { dateOrder = e.target.value || null; run(false); });
      applyBtn.disabled = apply || !can.length || mustChoose;
    } catch (err) { out.textContent = err.message; toast(err.message, true); }
  };
  /** How the file's dates will be read, with an example written out in words, and the way to say otherwise. Nothing is assumed silently. */
  function datesBox(looks, used, mustChoose, bothWays) {
    const withDates = looks.filter((r) => r.dates?.present && r.dates.examples?.length);
    if (!withDates.length) return '';
    const unsure = withDates.some((r) => r.dates.unsure);
    const ex = (withDates.find((r) => r.dates.unsure) || withDates[0]).dates.examples[0];
    const words = (iso) => (iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString((document.documentElement.lang || 'en').replace(/^en$/, 'en-GB'), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : t('not a date'));
    const option = (value, name, iso) => `<option value="${value}"${used === value && !mustChoose ? ' selected' : ''}>${esc(t('{format}: {text} is {date}', { format: t(name), text: ex.text, date: words(iso) }))}</option>`;
    const lines = (list) => list.join(', ');
    const mixed = withDates.find((r) => r.dates.mixed);
    const why = bothWays
      ? t('This file writes dates in both orders. Choose one: the dates that do not fit it are left out and listed below. It may be better to correct the file first.') + (mixed ? ' ' + t('Day first on lines {day}; month first on lines {month}.', { day: lines(mixed.dates.dmy_lines), month: lines(mixed.dates.mdy_lines) }) : '')
      : unsure ? t('The dates in this file could be read either way, so check this before importing.') : t('The dates in this file show which way round they are written.');
    return `<div class="imp-dates${unsure || bothWays ? ' warn' : ''}"><label class="field"><span>How the dates are read</span>
      <select id="dgc-date-order" class="select">${mustChoose ? `<option value="" selected>${esc(t('Choose…'))}</option>` : ''}${option('dmy', 'Day-Month-Year', ex.dmy)}${option('mdy', 'Month-Day-Year', ex.mdy)}</select></label><p class="hint">${esc(why)}</p></div>`;
  }
  $('#dgc-preview').onclick = () => run(false);
  applyBtn.onclick = () => run(true);
  const stale = () => { applyBtn.disabled = true; shown = []; };
  file.onchange = () => { stale(); dateOrder = null; out.textContent = ''; };
  $('#dgc-replace').onchange = $('#dgc-digital').onchange = $('#dgc-overwrite').onchange = stale;
  $$('[data-csv-template]').forEach((b) => b.addEventListener('click', () => downloadTemplate(b.dataset.csvTemplate)));
}

/** A blank CSV with the column names, to fill in a spreadsheet. */
const CSV_TEMPLATES = {
  digital: ['Platform', 'Game Title', 'Operating System', 'DLC Title', 'Purchase Price', 'Currency', 'Purchase Date', 'Purchase Source', 'Country', 'Media'],
  physical: ['Platform', 'Game Title', 'Operating System', 'Activation Code', 'Serial Number', 'Missing Parts', 'Edition', 'Region', 'Catalog Number', 'Medium', 'Completeness', 'Grading Company', 'Grading Score', 'Condition', 'Required Hardware', 'Storage Location',
    'Purchase Price', 'Currency', 'Purchase Date', 'Purchase Source', 'Estimated Value', 'Value Currency', 'Notes']
};
function downloadTemplate(lib) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + CSV_TEMPLATES[lib].join(',') + '\r\n'], { type: 'text/csv;charset=utf-8' }));   // the mark tells Excel the file is UTF-8
  a.download = `game-sauce-${lib}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function initNamesPanel() {
  initExportBox();
  initCoverImport();
  const sel = $('#names-platform');
  if (!sel.options.length) sel.innerHTML = '<option value="">From the CSV\'s platform column</option>' + platformOptions({ label: (p) => `${p.name}${p.count ? ` (${p.count})` : ''}` });
  const out = $('#names-result'); const applyBtn = $('#names-apply');
  const run = async (apply) => {
    const f = $('#names-file').files?.[0];
    if (!f) return toast('Choose a CSV file first', true);
    const fd = new FormData();
    fd.append('csv', f); fd.append('platform', sel.value);
    const zf = $('#names-covers-zip')?.files?.[0]; if (zf) { fd.append('zip', zf); if ($('#names-covers-replace')?.checked) fd.append('replace_covers', '1'); } fd.append('rom_col', $('#names-rom-col').value); fd.append('name_col', $('#names-name-col').value);
    if (apply) fd.append('apply', '1');
    if ($('#names-flag-system')?.checked) fd.append('flag_system', '1');
    try {
      const r = await api('/roms/bulk/import-names', { method: 'POST', body: fd });
      out.innerHTML = `${r.applied ? '<b>Applied.</b> ' : ''}${r.matched} of ${r.roms_on_platform} games ${r.platform_column || r.platforms > 1 ? `on ${r.platforms} platform${r.platforms === 1 ? '' : 's'}` : 'on this platform'} match the CSV (${r.unmatched} do not; the CSV has ${r.csv_rows} rows).${r.has_system_columns ? ` <b>${r.system_files}</b> of the matches are BIOS, device or non-arcade entries${r.applied && r.flagged ? ' and were marked as System' : $('#names-flag-system')?.checked ? ' and will be marked as System' : ''}.` : ''}${r.sample.length ? '<br>' + r.sample.map((s) => `<code>${esc(s.filename)}</code>: ${esc(s.from)} → <b>${esc(s.title)}</b>`).join('<br>') : ''}${r.applied && r.matched ? '<br>Next: go to the Library, select this platform and press <b>Fetch metadata</b>.' : ''}`;
      if (r.covers) {
        const c = r.covers, n = (v) => Number(v || 0).toLocaleString();
        out.innerHTML += `<br>${r.applied ? '<b>Covers:</b> ' : '<b>Covers:</b> '}${r.applied ? `${n(c.set)} saved${c.not_image ? `, ${n(c.not_image)} skipped (not a JPEG, PNG or WebP picture)` : ''}${c.unreadable ? `, ${n(c.unreadable)} could not be read` : ''}.` : `${c.by_column ? `${n(c.cover_rows)} row${c.cover_rows === 1 ? '' : 's'} name a cover; ` : 'No cover_file column, so the zip\'s pictures were matched by file name; '}${n(c.found)} found in the zip, ${n(c.will_set)} would be saved${c.already_have ? `, ${n(c.already_have)} games already have one (tick the box to replace them)` : ''}${c.not_in_zip ? `, ${n(c.not_in_zip)} not in the zip${c.missing_examples?.length ? ` (for example ${c.missing_examples.map(esc).join(', ')})` : ''}` : ''}.`}`;
      }
      if (r.age_ratings) out.innerHTML += `<br>${esc(t(r.applied ? '{n} age ratings were set.' : '{n} age ratings would be set.', { n: Number(r.age_ratings).toLocaleString() }))}`;
      if (r.bad_age_ratings) out.innerHTML += `<br>${esc(t('{n} values in the age_rating column are not ratings and change nothing, for example: {examples}', { n: Number(r.bad_age_ratings).toLocaleString(), examples: r.bad_age_examples.join(', ') }))}`;
      applyBtn.disabled = apply || !(r.matched || r.covers?.will_set);
      if (apply) { toast(`Renamed ${r.matched} games${r.covers ? `, ${r.covers.set || 0} covers` : ''}`); loadLibrary(); }
    } catch (err) { out.textContent = err.message; toast(err.message, true); }
  };
  $('#names-template').onclick = () => saveFile('/api/roms/export/names-template.csv');   // a plain download: the sign-in cookie goes with it
  $('#names-preview').onclick = () => run(false);
  applyBtn.onclick = () => run(true);
  $('#names-file').onchange = () => { applyBtn.disabled = true; out.textContent = ''; };
  $('#names-covers-zip').onchange = () => { applyBtn.disabled = true; };
  $('#names-covers-replace').onchange = () => { applyBtn.disabled = true; };
}

/* My saves: everything this account has saved from browser play, how much room it takes, and a way to delete it. */
const saveSizeWords = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
async function loadMySaves() {
  const { used, limit, items } = await api('/saves');
  $('#saves-used').textContent = `${saveSizeWords(used)} of ${saveSizeWords(limit)} used`;
  $('#saves-bar').value = Math.min(100, (used / limit) * 100);
  const list = $('#saves-list');
  list.innerHTML = items.map((s) => `<div class="user-list-row">
      <div class="grow">
        <div>${s.title === null ? '<b>A game you can no longer open</b>' : `<b translate="no">${esc(s.title)}</b> <span class="pill" translate="no">${esc(s.platform)}</span>`}</div>
        <div class="sub"><span>${s.kind === 'battery' ? 'In-game save' : 'Save state'}</span> · <span translate="no">${esc(new Date(s.updated_at.replace(' ', 'T') + 'Z').toLocaleString())} · ${esc(saveSizeWords(s.total_bytes))}</span></div>
      </div>
      <button class="btn btn-sm" type="button" data-mysave-del="${Number(s.id)}">Delete</button>
    </div>`).join('') || '<div class="side-empty">No saves yet — use Save state inside the player.</div>';
  $$('[data-mysave-del]', list).forEach((b) => b.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete this save?', body: 'This cannot be undone.', okLabel: 'Delete', danger: true });
    if (!ok) return;
    try { await api(`/saves/${b.dataset.mysaveDel}`, { method: 'DELETE' }); await loadMySaves(); }
    catch (err) { toast(err.message, true); }
  }));
}

function showSettingsModule(id) {
  if (id === 'hashing') id = 'schedules';   // the Fingerprints page moved there
  // A saved or stale module the person may not open (e.g. an admin one after signing in as a member) falls back to the first allowed one.
  if (!SETTINGS_MODULES.some((m) => m.id === id && settingsModuleOk(m))) id = settingsGroupMods(settingsVisibleGroups()[0])[0].id;
  // Only one module at a time.
  $$('#view-settings .panel').forEach((p) => p.classList.add('hidden'));
  $('#view-settings #settings-tiles').classList.remove('hidden');
  activeSettingsModule = id;
  const grp = settingsGroupOf(id);
  if (grp) settingsLastInGroup[grp.id] = id;
  renderSettingsTiles(id);
  saveNav();
  const panel = $(`#mod-${id}`);
  if (!panel) return;
  panel.classList.remove('hidden');
  if (id === 'profile') { initProfilePanel(); loadVersionLine(); paintAttract(); }
  if (id === 'welcome') {
    $('#welcome-again').onclick = () => startWelcome();
    $('#tour-again').onclick = () => startWelcomeTour();
    $('#tour-admin').classList.toggle('hidden', !settingsIsAdmin());
    $('#tour-admin').onclick = () => startAdminTour();
  }
  if (id === 'saves') loadMySaves().catch((err) => toast(err.message, true));
  if (id === 'names') initNamesPanel();
  if (id === 'gamevideos') paintGameVideos();
  if (id === 'gamemusic') paintGameMusic();
  if (id === 'country') initCountryPanel({ api, toast, onChanged: () => loadLibrary() });
  if (id === 'ratings') initRatingsPanel({ api, toast, confirmDialog, platformOptions, openList: openRatingList, onChanged: () => loadLibrary() });
  if (id === 'bsart') fillPlatArtFolders();
  if (id === 'users') loadUsersForModule().catch((err) => toast(err.message, true));   // groups may have changed since Settings was opened
  if (id === 'groups') initGroupsPanel({ api, toast, confirmDialog, openList: openRatingList, onChanged: () => loadUsersForModule().catch(() => {}) });
  if (id === 'health') loadHealth();
  if (id === 'schedules') loadSchedules();
  if (id === 'images') { loadImages().catch((err) => toast(err.message, true)); loadImageConvert().catch((err) => toast(err.message, true)); }
  if (id === 'reports') reports.load($('#reports-box'), { api, t, openLibrary: openLibraryWith }).catch((err) => toast(err.message, true));
  if (id === 'duplicates') loadDuplicates(true);
  if (id === 'backup') { initVideoExport(); loadBackups().catch((err) => toast(err.message, true)); loadRestoreStatus(); }
  // Show the module from its top, under the tile rows. (scrollIntoView with block "nearest" slid a tall panel up by its overhang, which hid the tile rows and the top of the panel.)
  // Only a panel that starts below the fold (a small screen, where the tiles are tall) is scrolled up to just under the pinned header.
  const scroller = (() => { for (let el = panel.parentElement; el; el = el.parentElement) { const o = getComputedStyle(el).overflowY; if ((o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight) return el; } return null; })();
  const anchor = $('.settings-anchor');
  if (scroller) {
    scroller.scrollTop = 0;
    const gap = 12, hdr = anchor ? anchor.getBoundingClientRect().bottom : 0;
    const need = panel.getBoundingClientRect().top - hdr - gap;
    if (need > scroller.clientHeight * 0.6) scroller.scrollBy({ top: need, behavior: 'smooth' });
  } else window.scrollTo({ top: 0 });
}

/* Duplicate finder: groups of different versions of one game, with a suggested keeper. */
const dupState = { offset: 0, groups: [], total: 0, extra: 0, platformsLoaded: false };
async function loadDuplicates(reset = true, keepPlace = false) {
  const list = $('#dup-list'), summary = $('#dup-summary');
  // Refreshing after a click keeps the list and the scroll position: only a fresh look (platform change, Refresh) starts from the top.
  const scroller = (() => { for (let el = list.parentElement; el; el = el.parentElement) { const o = getComputedStyle(el).overflowY; if ((o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight) return el; } return document.scrollingElement; })();
  const keepTop = keepPlace ? scroller.scrollTop : 0;
  const keepCount = keepPlace ? Math.max(50, dupState.groups.length) : 50;
  if (reset && !keepPlace) { dupState.offset = 0; dupState.groups = []; list.innerHTML = '<div class="side-empty">Looking…</div>'; summary.textContent = ''; }
  try {
    if (!dupState.platformsLoaded) {
      const plats = await api('/platforms');
      const sel = $('#dup-platform');
      if (!(window.__platformsCache || []).length) window.__platformsCache = plats.items || plats;
      sel.insertAdjacentHTML('beforeend', platformOptions({ only: (p) => (p.count ?? 0) > 0 }));
      dupState.platformsLoaded = true;
    }
    if (keepPlace) dupState.offset = 0;
    const q = new URLSearchParams({ limit: String(Math.min(keepCount, 200)), offset: String(dupState.offset) });
    if ($('#dup-platform').value) q.set('platform', $('#dup-platform').value);
    const r = await api('/admin/duplicates?' + q);
    dupState.total = r.total; dupState.extra = r.extra;
    dupState.groups = reset ? r.groups : dupState.groups.concat(r.groups);
    renderDuplicates();
    if (keepPlace) { scroller.scrollTop = keepTop; requestAnimationFrame(() => { scroller.scrollTop = keepTop; }); }
  } catch (err) { list.innerHTML = `<div class="side-empty">${esc(err.message)}</div>`; }
}
function renderDuplicates() {
  const list = $('#dup-list');
  const g = dupState.groups;
  $('#dup-summary').textContent = dupState.total ? t('Games with more than one version: {count} (extra copies: {extra})', { count: dupState.total, extra: dupState.extra }) : '';
  $('#dup-hide-all').classList.toggle('hidden', !g.length);
  $('#dup-more').classList.toggle('hidden', g.length >= dupState.total);
  if (!g.length) { list.innerHTML = '<div class="side-empty">No duplicates found. Every game appears once.</div>'; return; }
  const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  list.innerHTML = g.map((grp, gi) => `
    <div class="dup-group" data-gi="${gi}">
      <div class="dup-head"><b>${esc(grp.title)}</b> <span class="pill">${esc(grp.platform_short || grp.platform)}</span>${grp.size_mismatch ? ' <span class="pill warn" title="Same title but very different file sizes: these may be two different games that were given one title">⚠ sizes differ a lot: probably not duplicates</span>' : ''}</div>
      <div class="dup-items">${grp.items.map((it) => `
        <div class="dup-item ${it.keep ? 'keep' : ''}" data-dup-open="${it.id}" title="Open this game">
          <div class="dup-cover">${it.cover_url ? `<img loading="lazy" src="${esc(thumb(it.cover_url))}" alt="" />` : ''}</div>
          <button class="dup-keepbtn" data-dup-hide-one="${it.id}" title="Hide this copy (members will not see it either; you find it under Hidden in the Library)" aria-label="Hide this copy">${ICON.eyeOff}</button>
          <div class="dup-meta">
            <div class="dup-file">${esc(it.filename)}</div>
            ${it.path ? `<div class="dup-path" title="${esc(it.path)}">${esc(it.source_name ? it.source_name + ' · ' : '')}${esc(it.path)}</div>` : ''}
            <div class="sub">${[it.region, it.revision ? 'rev ' + it.revision : '', it.year, size(it.size_bytes), it.dat_status && it.dat_status !== 'not-in-dat' ? 'DAT: ' + it.dat_status : ''].filter(Boolean).map(esc).join(' · ')}</div>
            ${it.tie ? `<div class="dup-tie">⚖ No clear winner: check both</div>` : it.keep ? `<div class="dup-keep">✓ ${it.chosen === 'keep' ? 'Locked: you chose this copy' : esc(t('Suggested to keep: {why}', { why: String(it.why || '').split(', ').map((w) => t(w)).join(', ') }))}</div>` : (it.chosen === 'drop' ? '<div class="sub">Not kept (an older choice). Click the padlock to reset</div>' : '')}
          </div>
        </div>`).join('')}</div>
      <div class="dup-foot"><button class="btn btn-sm" data-dup-hide="${gi}" title="Hide every copy except the suggested one (members will not see them either)">Hide others</button></div>
    </div>`).join('');
}
async function hideDuplicateExtras(groups) {
  const ids = groups.flatMap((grp) => grp.items.filter((i) => !i.keep).map((i) => i.id));
  if (!ids.length) return;
  const ok = await confirmDialog({ title: t('Hide extra copies: {count}?', { count: ids.length }), body: 'Only the suggested copy of each game stays visible; members will not see the others either. Nothing is deleted and no file is touched. You can bring them back any time from the Hidden filter in the Library.', okLabel: 'Hide them' });
  if (!ok) return;
  try { await api('/roms/bulk/hide', { method: 'POST', body: JSON.stringify({ ids, hidden: true }) }); toast(t('Extra copies hidden: {count}', { count: ids.length })); loadDuplicates(true, true); loadPlatforms(); }
  catch (err) { toast(err.message, true); }
}
document.addEventListener('click', (e) => {
  const kb = e.target.closest('[data-dup-hide-one]');
  if (kb) {
    e.stopPropagation();
    api('/roms/bulk/hide', { method: 'POST', body: JSON.stringify({ ids: [Number(kb.dataset.dupHideOne)], hidden: true }) })
      .then(() => { toast('Hidden'); loadDuplicates(true, true); loadPlatforms(); }).catch((err) => toast(err.message, true));
    return;
  }
  const open = e.target.closest('[data-dup-open]');
  if (open) { state.navSnap = null; state.nav = null; openDetail(Number(open.dataset.dupOpen)); return; }
  const one = e.target.closest('[data-dup-hide]');
  if (one) { e.stopPropagation(); hideDuplicateExtras([dupState.groups[Number(one.dataset.dupHide)]]); return; }
  if (e.target.closest('#dup-hide-all')) hideDuplicateExtras(dupState.groups);
  if (e.target.closest('#dup-refresh')) loadDuplicates(true);
  if (e.target.closest('#dup-more')) { dupState.offset = dupState.groups.length; loadDuplicates(false); }
});
document.addEventListener('change', (e) => { if (e.target.id === 'dup-platform') loadDuplicates(true); });

// Requests that took over a second, newest first, with how many others were running when they began: finds why it felt slow.
async function renderSlowRequests() {
  const box = $('#health-slow'); if (!box) return;
  try {
    const r = await api('/admin/slow-requests');
    const sec = (ms) => (ms >= 10000 ? Math.round(ms / 1000) + ' s' : (ms / 1000).toFixed(1) + ' s');
    const clock = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
    const day = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) || d.toDateString() === new Date().toDateString() ? '' : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' '; };
    box.innerHTML = `<h4 style="margin:1.2rem 0 0.4rem">Slow requests <span class="note">(over ${sec(r.threshold_ms)}, since the server last started)</span></h4>` + (r.entries.length
      ? `<div class="slow-list">${r.entries.slice(0, 15).map((e) => `<div class="slow-row"><b>${sec(e.ms)}</b><span class="mono">${esc(e.method)} ${esc(e.path)}${e.query ? '?' + esc(e.query) : ''}</span><span class="note">${esc(day(e.started_at || e.at))}${esc(clock(e.started_at || e.at))} → ${esc(clock(e.ended_at || e.at))}${e.user ? ' · ' + esc(e.user) : ''}${e.others_running ? ' · ' + e.others_running + ' other request' + (e.others_running === 1 ? '' : 's') + ' running' : ''}</span></div>`).join('')}</div>`
      : '<div class="hint">None so far. If something feels slow, it will be listed here with what it was.</div>');
  } catch { box.innerHTML = ''; }
}

/* Settings > Stats: counted straight from the database (see src/lib/stats.js). */
async function loadStatsPanel() {
  const box = $('#meta-counts'); if (!box) return;
  const s = await api('/admin/stats');
  const num = (v) => Number(v || 0).toLocaleString();
  const src = (id) => (s.by_source.find((x) => x.source === id) || {}).count || 0;
  // A total that can be opened as a search is a link: it opens the Library with exactly that filter (the number matches the list).
  const row = (k, v, note = '', go = '') => go
    ? `<a class="stat-link" href="#" data-stat-go="${go}" title="Show these games in the Library"><span>${esc(k)}${note ? ` <small class="note">${esc(note)}</small>` : ''}</span><b>${v}</b></a>`
    : `<div><span>${esc(k)}${note ? ` <small class="note">${esc(note)}</small>` : ''}</span><b>${v}</b></div>`;
  const who = s.most_active_user ? `${esc(s.most_active_user.name)} (${num(s.most_active_user.plays)} plays)` : 'no plays yet';
  const game = s.most_played_game ? `${esc(s.most_played_game.title)} (${num(s.most_played_game.plays)})` : 'no plays yet';
  const by = s.by_source.filter((x) => !['none', 'filename', 'seed'].includes(x.source)).map((x) => `${esc(x.source)} ${num(x.count)}`).join(' · ') || 'none yet';
  box.innerHTML = `<div class="stats-grid">
    <div class="stats-col">
      <h4>Library</h4>
      ${row('Total games', num(s.roms), '', 'all')}${row('Platforms', num(s.platforms))}${row('Sources', num(s.sources))}${row('Users', num(s.users))}${row('System items', num(s.system_items), 'BIOS, devices', 'system')}${row('Favourites', num(s.favourites))}
    </div>
    <div class="stats-col">
      <h4>Metadata</h4>
      ${row('Matched by a provider or DAT', num(s.with_metadata), '', 'matched')}${row('Name from the file only', num(s.filename_only), '', 'unmatched-name')}${row('With covers', num(s.with_covers), '', 'cover')}${row('No cover', num(s.no_covers), 'excluding System', 'nocover')}
      <div class="stats-by"><span>Matched by</span><b>${by}</b></div>
    </div>
    <div class="stats-col">
      <h4>Housekeeping</h4>
      ${row('Orphans', num(s.orphans), 'no source folder', 'orphan')}${row('Missing files', num(s.missing_files), '', 'missing')}${row('Hidden', num(s.hidden), 'by anyone', 'hidden')}
    </div>
    <div class="stats-col">
      <h4>Activity</h4>
      ${row('Plays in the browser', num(s.plays))}${row('Most active user', who)}${row('Most played game', game)}
    </div>
  </div>`;
  $$('[data-stat-go]', box).forEach((el) => el.addEventListener('click', (e) => { e.preventDefault(); openLibraryFor(el.dataset.statGo); }));
}

/** Open the Library on one platform or one genre (from a click in Settings > Reports). */
function openLibraryWith({ platform = 'all', genre = null, cover = null, desc = null } = {}) {
  closeDrawer();
  Object.assign(state, { platform, extraPlatforms: [], q: '', tag: null, genre, favorite: false, source: null, sourceName: null,
    missing: false, hidden: false, system: false, orphan: false, locked: false, unmatched: false, datStatus: null, cover, desc, matched: null, incl: null, age: null });
  const sb = $('#search'); if (sb) sb.value = '';
  state.libKey = null;
  noteLibraryReturn();
  setView('library');
  loadPlatforms();
  loadLibrary();
}

/** Open the Library showing exactly the games behind a total on the Stats page. */
function openLibraryFor(kind) {
  closeDrawer();
  Object.assign(state, { platform: 'all', extraPlatforms: [], q: '', tag: null, genre: null, favorite: false, source: null, sourceName: null,
    missing: false, hidden: false, system: false, orphan: false, locked: false, unmatched: false, datStatus: null, cover: null, desc: null, matched: null, incl: null, age: null });
  const sb = $('#search'); if (sb) sb.value = '';
  // The Stats page counts every game, so the lists these links open include hidden games (and System ones where the total does).
  if (kind === 'all' || kind === 'matched' || kind === 'unmatched-name' || kind === 'cover' || kind === 'missing') state.incl = 'all';
  else if (kind === 'nocover') state.incl = 'hidden';
  if (kind === 'system') state.system = true;
  else if (kind === 'hidden') state.hidden = true;
  else if (kind === 'orphan') state.orphan = true;
  else if (kind === 'missing') state.missing = true;
  else if (kind === 'matched') state.matched = 'yes';
  else if (kind === 'unmatched-name') state.matched = 'no';
  else if (kind === 'cover') state.cover = 'with';
  else if (kind === 'nocover') state.cover = 'none';
  state.libKey = null;
  noteLibraryReturn();
  setView('library');
  loadLibrary();
}

/** The Library showing the games with no age rating, or with a converted one (Settings > Age ratings). Hidden games are counted there, so they show here too. */
async function openRatingList(age) {
  await resetFilters();
  Object.assign(state, { age, incl: 'hidden', libKey: null });
  noteLibraryReturn();
  setView('library');
  loadLibrary();
}

let healthText = '';
async function loadHealth() {
  const overall = $('#health-overall'), checks = $('#health-checks'), sum = $('#health-summary');
  overall.className = 'health-overall'; overall.textContent = 'Checking…'; checks.innerHTML = ''; sum.innerHTML = '';
  try {
    const h = await api('/admin/health');
    healthText = h.diagnostics || '';
    const words = { ok: 'Everything looks healthy', warn: 'Working, with things to look at', bad: 'Something needs attention' };
    overall.className = 'health-overall ' + h.status;
    overall.innerHTML = `<span class="dot"></span>${words[h.status] || h.status}`;
    const s = h.summary || {};
    const gb = (n) => (n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : Math.round(n / 1048576) + ' MB');
    const up = s.uptime_s >= 3600 ? Math.floor(s.uptime_s / 3600) + ' h ' + Math.floor((s.uptime_s % 3600) / 60) + ' min' : Math.floor(s.uptime_s / 60) + ' min';
    sum.innerHTML = [
      ['Version', s.version], ['Database version', s.schema], ['Up for', up], ['ROMs', s.roms], ['With covers', s.with_covers],
      ['Missing files', s.missing_files], ['Sources', s.sources], ['Users', s.users],
      ['Imported storage', gb(s.storage_bytes || 0)], ['Memory', (s.memory_mb || 0) + ' MB'], ['Node', s.node]
    ].map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(String(v ?? '–'))}</b></div>`).join('');
    const icon = { ok: '✓', warn: '!', bad: '✕' };
    const order = { bad: 0, warn: 1, ok: 2 };
    checks.innerHTML = [...h.checks].sort((a, b) => order[a.status] - order[b.status]).map((c) => `
      <div class="health-row ${c.status}">
        <span class="health-ico">${icon[c.status]}</span>
        <div><b>${esc(c.label)}</b><div class="sub">${esc(c.detail)}</div></div>
        ${c.fixable === 'covers' ? '<button class="btn btn-sm" id="health-repair-covers" title="Repair: mark the games whose cover picture is missing as having no cover">Repair</button>' : ''}
      </div>`).join('');
    renderSlowRequests();
  } catch (err) {
    overall.className = 'health-overall bad';
    overall.textContent = 'Could not run the health check: ' + err.message;
  }
}
document.addEventListener('click', async (e) => {
  if (e.target.closest('#health-refresh')) loadHealth();
  if (e.target.closest('#health-repair-covers')) {
    try { const j = await api('/roms/bulk/repair-covers', { method: 'POST' }); toast(`${j.forgotten} game${j.forgotten === 1 ? '' : 's'} marked as having no cover. Turn on the No cover filter in the Library and use Fetch metadata to download them again.`); loadHealth(); }
    catch (err) { toast(err.message, true); }
  }
  if (e.target.closest('#health-copy')) {
    if (!healthText) return;
    // navigator.clipboard only exists on HTTPS or localhost; a server reached by plain http:// on a LAN address has no such thing.
    // So: try it, then the older copy command, and if the browser refuses both, show the report in a box to select and copy.
    let ok = false;
    try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(healthText); ok = true; } } catch { /* fall through */ }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = healthText; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
      document.body.appendChild(ta); ta.focus(); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (ok) toast('Health report copied');
    else {
      let box = $('#health-report-box');
      if (!box) { box = document.createElement('textarea'); box.id = 'health-report-box'; box.className = 'search'; box.readOnly = true; box.rows = 12; box.style.cssText = 'width:100%;margin-top:10px;font-family:monospace;'; $('#health-copy').closest('.panel, section, div')?.appendChild(box); }
      box.value = healthText; box.focus(); box.select();
      toast('Your browser would not copy automatically: the report is selected below, press Ctrl+C', true);
    }
  }
});

function initPadLayoutPanel() {
  const sel = $('#pad-layout'); if (!sel) return;
  try { sel.value = localStorage.getItem('gamesauce_pad_layout') || 'auto'; } catch { /* private mode */ }
  const now = () => {
    const nav = window.gamepadNav;
    const pad = (navigator.getGamepads ? [...navigator.getGamepads()] : []).find((p) => p && p.connected);
    const eff = nav ? nav.layoutFor(pad) : 'xbox';
    $('#pad-layout-now').textContent = (pad ? 'Detected: ' + pad.id.slice(0, 60) + '. ' : 'No controller detected yet (press a button on it). ')
      + 'Using the ' + (eff === 'nintendo' ? 'Nintendo' : 'Xbox') + ' layout.';
  };
  sel.onchange = () => { try { localStorage.setItem('gamesauce_pad_layout', sel.value); } catch { /* ignore */ } now(); toast('Controller layout saved'); };
  now();
}

async function loadSettings() {
  const isAdmin = authState.user?.role === 'admin';

  // Re-render tiles per role (members never get admin modules).
  renderSettingsTiles();

  // Always: password + sessions. Provider credentials are SYSTEM-WIDE and
  // admin-only (the API enforces it) — members never see a providers module.
  const [sessionsRes] = await Promise.all([api('/auth/sessions')]);
  $('#session-list').innerHTML = (sessionsRes.items || []).map((s) => `
    <div class="user-list-row">
      <div class="grow">
        <div>${esc((s.user_agent || 'unknown device').slice(0, 60))} ${s.id === sessionsRes.current ? '<span class="pill ok">this device</span>' : ''}</div>
        <div class="sub">${esc(s.ip || '')} · last seen ${esc(s.last_seen_at)} UTC</div>
      </div>
    </div>`).join('') || '<div class="side-empty">No active sessions</div>';

  // Admin-only modules (providers, users, platforms, coverage, DB, audit, DAT)
  // + the shared provider config only load for admins.
  if (isAdmin) {
    const [meta, facets] = await Promise.all([api('/metadata'), api('/roms/facets')]);
    renderProviderForms(meta.config, meta.providers);
    renderDbTools(facets);
    loadPlatformAdmin().catch((err) => toast(err.message, true));
    const counts = new Map(meta.counts.map((c) => [c.source, c.count]));
    const total = facets.stats.roms || 0;
    const enriched = facets.stats.enriched || 0;
    loadStatsPanel().catch(() => {});
    loadDats().catch((err) => toast(err.message, true));
    const ss = meta.providers.find((p) => p.id === 'screenscraper');
    $('#ss-quota').textContent = ss?.enabled
      ? (ss.quota?.today != null
          ? `ScreenScraper quota used today: ${ss.quota.today} / ${ss.quota.max}.`
          : 'ScreenScraper configured. Quota is reported after the first request.')
      : 'ScreenScraper is not configured yet — covers fall back to filename initials until credentials are set.';
    loadArtFolders().catch(() => {});
    await loadAuditForModule();
    await loadUsersForModule();
  } else {
    // Standard user: only password + sessions. (No providers — those are
    // system-wide and admin-only.)
  }

  // Re-show whichever module was open (default: first avail tile) to avoid a
  // flash of nothing after refresh.
  showSettingsModule(activeSettingsModule || 'profile');
}

/* Game assets (admin): the folders on the server that pictures and manuals can be imported from, and videos added from. */
async function loadArtFolders() {
  const { folders } = await api('/art/folders');
  $('#artfolders-text').value = folders.map((f) => f.path).join('\n');
  $('#artfolders-state').innerHTML = folders.length
    ? folders.map((f) => `${f.exists ? '✓' : '✕'} ${esc(f.path)}${f.exists ? '' : ' <b>(the server cannot see this folder)</b>'}`).join('<br>')
    : 'No folders yet.';
  try { $('#art-share').checked = (await api('/art/sharing')).on; } catch { /* the box stays as it is */ }
}

/* Pictures that have been shared (admin): look at one, take it off every shelf and stop it being copied. The server never says whose it is. */
const ART_KIND = { cover: 'Cover', spine: 'Spine', disc: 'Disc or cartridge', back: 'Back cover' };
const artWhat = (i) => `<div><b translate="no">${esc(i.title)}</b> <span class="pill" translate="no">${esc(i.platform)}</span></div><div class="sub">${esc(ART_KIND[i.kind] || i.kind)}</div>`;
async function loadSharedArt() {
  const { items, blocked } = await api('/art/shared');
  const list = $('#art-shared-list'), stopped = $('#art-blocked-list');
  list.innerHTML = items.map((i, n) => `<div class="user-list-row art-shared-row">
      <a class="art-shared-pic" href="/api/art/shared/${esc(i.id)}/picture" target="_blank" rel="noopener" title="Open the picture"><img src="/api/art/shared/${esc(i.id)}/picture" alt="" loading="lazy" /></a>
      <div class="grow">${artWhat(i)}<div class="sub">On ${Number(i.accounts)} account${i.accounts === 1 ? '' : 's'}</div></div>
      <button class="btn btn-danger" type="button" data-art-remove="${n}">Remove and stop sharing</button>
    </div>`).join('') || '<p class="hint">No picture is on more than one account.</p>';
  stopped.innerHTML = blocked.length ? '<h4 style="margin:1rem 0 0.3rem">Stopped from sharing</h4>' + blocked.map((i, n) => `<div class="user-list-row">
      <div class="grow">${artWhat(i)}</div>
      <button class="btn" type="button" data-art-allow="${n}">Allow sharing again</button>
    </div>`).join('') : '';
  list.querySelectorAll('[data-art-remove]').forEach((btn) => btn.addEventListener('click', async () => {
    const i = items[Number(btn.dataset.artRemove)];
    const ok = await confirmDialog({ title: 'Remove this picture?', body: 'It is taken off every account that has it, including the one it came from, and uploaded copies are deleted. It will not be copied between accounts again. This cannot be undone.', okLabel: 'Remove and stop sharing', danger: true });
    if (!ok) return;
    try {
      const r = await api(`/art/shared/${i.id}/remove`, { method: 'POST' });
      toast(`Removed ${r.removed} picture${r.removed === 1 ? '' : 's'}`);
      stoppedInPlace(btn.closest('.art-shared-row'), i);
    } catch (err) { toast(err.message, true); }
  }));
  stopped.querySelectorAll('[data-art-allow]').forEach((btn) => btn.addEventListener('click', async () => {
    try { await allowArt(blocked[Number(btn.dataset.artAllow)].id); await loadSharedArt(); }
    catch (err) { toast(err.message, true); }
  }));
}
async function allowArt(id) {
  await api(`/art/blocked/${id}`, { method: 'DELETE' });
  toast('That picture can be shared again');
}
// The row of a picture just removed stays where it was, with the way back on it: the list can be long, and loading it again would lose the place.
function stoppedInPlace(row, i) {
  row.classList.remove('art-shared-row');
  row.innerHTML = `<div class="grow">${artWhat(i)}<div class="sub">Stopped from sharing</div></div><button class="btn" type="button">Allow sharing again</button>`;
  row.querySelector('button').addEventListener('click', async () => {
    try { await allowArt(i.id); row.remove(); }
    catch (err) { toast(err.message, true); }
  });
}
$('#art-shared-show')?.addEventListener('click', () => loadSharedArt().catch((err) => toast(err.message, true)));
$('#art-share')?.addEventListener('change', async (e) => {
  try { await api('/art/sharing', { method: 'PUT', body: JSON.stringify({ on: e.target.checked }) }); toast(e.target.checked ? 'Pictures are shared between accounts' : 'Pictures are no longer shared between accounts'); }
  catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
});
// Play on this PC: the launcher's setup page, and "Check my PC" (the launcher reports which platforms have an emulator). Both are links that the launcher on this PC answers.
async function launcherLink(kind) {
  const state = $('#playpc-state');
  if (authState.user?.can_download === false) {
    // The setup page still opens (PC games are set up on it); only what needs a game file from the server is refused.
    if (kind === 'configure') location.href = 'gamesauce://configure?' + new URLSearchParams({ server: location.origin });
    else state.textContent = 'This account cannot play on a local emulator (downloads are turned off for it).';
    return;
  }
  const readAt = async () => { try { return JSON.parse((await api('/prefs')).launcher_platforms || 'null'); } catch { return null; } };
  try {
    const before = (await readAt())?.at || null;
    const { token } = await api('/launcher/sync-token', { method: 'POST' });
    state.textContent = kind === 'configure' ? 'Opening the setup page… (it needs the launcher on this PC: docs/LOCAL-LAUNCH.md)' : 'Asking the launcher on this PC…';
    location.href = `gamesauce://${kind}?${new URLSearchParams({ server: location.origin, token })}`;
    for (let i = 0; i < (kind === 'configure' ? 450 : 20); i++) {
      await new Promise((ok) => setTimeout(ok, 2000));
      if (!state.isConnected) return;
      const lp = await readAt();
      if (lp && lp.at !== before) { state.textContent = lp.platforms.length ? `This PC can start: ${lp.platforms.join(', ')}.` : 'No emulators are set up on this PC yet: only games that play in the browser are offered.'; return; }
    }
    state.textContent = kind === 'configure' ? '' : 'The launcher did not answer. Is it installed on this PC, and is this server listed in its launcher.json?';
  } catch (err) { state.textContent = err.message || 'Could not start'; }
}
$('#playpc-setup')?.addEventListener('click', () => launcherLink('configure'));
$('#playpc-check')?.addEventListener('click', () => launcherLink('sync'));

$('#artfolders-save')?.addEventListener('click', async () => {
  const list = $('#artfolders-text').value.split('\n').map((l) => l.trim()).filter(Boolean);
  try { await api('/art/folders', { method: 'PUT', body: JSON.stringify({ folders: list }) }); toast('Game asset folders saved'); await loadArtFolders(); }
  catch (err) { toast(err.message, true); }
});

async function loadUsersForModule() {
  if (authState.user?.role !== 'admin') return;
  try {
    const pol = await api('/auth/policy');
    const box = $('#policy-members-download');
    if (box) {
      box.checked = !!pol.members_can_download;
      box.onchange = async () => {
        try { const r = await api('/auth/policy', { method: 'PUT', body: JSON.stringify({ members_can_download: box.checked }) }); box.checked = r.members_can_download; toast(r.members_can_download ? 'Members can now download ROM files' : 'Members can no longer download ROM files'); }
        catch (err) { box.checked = !box.checked; toast(err.message, true); }
      };
    }
    const sq = $('#policy-save-quota');
    if (sq) {
      const show = (mb) => { sq.value = String(Math.round((mb / 1024) * 100) / 100); };
      show(pol.save_quota_mb);
      sq.onchange = async () => {
        const mb = Math.round(Number(sq.value) * 1024);
        try { const r = await api('/auth/policy', { method: 'PUT', body: JSON.stringify({ save_quota_mb: mb }) }); pol.save_quota_mb = r.save_quota_mb; show(r.save_quota_mb); toast('Save space changed'); }
        catch (err) { show(pol.save_quota_mb); toast(err.message, true); }
      };
    }
    const av = $('#policy-arcade-verified');
    if (av) {
      av.checked = !!pol.arcade_verified_only;
      av.onchange = async () => {
        try { const r = await api('/auth/policy', { method: 'PUT', body: JSON.stringify({ arcade_verified_only: av.checked }) }); av.checked = r.arcade_verified_only; toast(r.arcade_verified_only ? 'Arcade games are now offered for browser play only once verified' : 'Arcade browser play is back to the standard rules'); }
        catch (err) { av.checked = !av.checked; toast(err.message, true); }
      };
    }
  } catch { /* the list below still works */ }
  const [{ items: users, suggested }, groupInfo] = await Promise.all([api('/auth/users'), api('/groups')]);
  fillNewUserGroup($('#new-user-form'), groupInfo);
  const newColour = $('#new-user-form [name="colour"]'); if (newColour && suggested) newColour.value = suggested;   // the first colour nobody has yet
  $('#user-list').innerHTML = users.map((u) => `
    <div class="user-list-row" data-user="${u.id}" data-name="${esc(u.username)}">
      <div class="grow">
        <div class="user-line"><span class="avatar avatar-sm${u.avatar_v ? ' has-pic' : ''}" style="${u.avatar_v ? `background-image:url(/api/auth/avatar/${u.id}?v=${u.avatar_v})` : ''}">${u.avatar_v ? '' : esc(u.username.slice(0, 1))}</span><span class="user-name">${esc(u.username)}</span>${u.role === 'admin' ? '<span class="pill accent user-badge">admin</span>' : ''}${u.disabled ? '<span class="pill bad user-badge">disabled</span>' : ''}</div>
        <div class="sub">${u.active_sessions} session(s) · last login ${u.last_login_at ? `${esc(u.last_login_at)} UTC` : 'never'}</div>
      </div>
      <label class="dl-pick" title="This person's colour in the chat: their picture, their row in the list and the messages you receive from them. It saves when you close the picker. Green is kept for your own messages."><span>Colour</span>
        <input type="color" class="user-colour" data-act="colour-setting" value="${esc(/^#[0-9a-f]{6}$/i.test(u.colour || '') ? u.colour : '#7c5cff')}" aria-label="Colour of ${esc(u.username)} in the chat" /></label>
      <label class="dl-pick" title="Admins manage the library, sources, providers and people. Members use the library. You cannot change your own role."><span>Role</span>
        <select class="select" data-act="role-setting" ${u.id === (authState.user?.id) ? 'disabled' : ''}><option value="user" ${u.role !== 'admin' ? 'selected' : ''}>Member</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select></label>
      ${u.role === 'admin' ? '' : `<label class="dl-pick" title="What this person sees. Full: the whole app. Play only: a simple screen of games that can be played in the browser, with search and favourites."><span>Screen</span>
        <select class="select" data-act="mode-setting"><option value="full" ${u.mode === 'full' ? 'selected' : ''}>Full</option><option value="play" ${u.mode === 'play' ? 'selected' : ''}>Play only</option></select></label>`}
      ${u.role === 'admin' ? '' : `<label class="dl-pick" title="Whether this person can download ROM files. 'Default' follows the switch above."><span>Downloads</span>
        <select class="select" data-act="download-setting"><option value="default" ${u.download === 'default' ? 'selected' : ''}>Default</option><option value="allow" ${u.download === 'allow' ? 'selected' : ''}>Always allowed</option><option value="deny" ${u.download === 'deny' ? 'selected' : ''}>Never</option></select></label>`}
      ${userRestrictions(u, groupInfo)}
      <button class="btn btn-sm" data-act="reset-password" title="Set a new password for this user" ${u.id === (authState.user?.id) ? 'hidden' : ''}>Reset password</button>
      <button class="btn btn-sm" data-act="toggle-user" data-disabled="${u.disabled ? 1 : 0}">${u.disabled ? 'Enable' : 'Disable'}</button>
      <button class="btn btn-sm btn-danger" data-act="delete-user" ${u.id === (authState.user?.id) ? 'disabled' : ''}>Delete</button>
    </div>`).join('');
  $$('[data-user]').forEach((row) => {
    const id = Number(row.dataset.user);
    bindUserRestrictions(row, id, { api, toast, reload: loadUsersForModule });
    $('[data-act="toggle-user"]', row)?.addEventListener('click', async () => {
      const disabled = row.textContent.includes('disabled');
      try { await api(`/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify({ disabled: !disabled }) }); loadUsersForModule(); }
      catch (err) { toast(err.message, true); }
    });
    $('[data-act="colour-setting"]', row)?.addEventListener('change', async (e) => {
      try { await api(`/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify({ colour: e.target.value }) }); toast(`${row.dataset.name}'s colour saved`); }
      catch (err) { toast(err.message, true); loadUsersForModule(); }   // refused (too dark, too light or green): the reason is shown and the old colour comes back
    });
    $('[data-act="role-setting"]', row)?.addEventListener('change', async (e) => {
      const name = row.dataset.name, role = e.target.value;
      const ok = await confirmDialog({ title: role === 'admin' ? `Make ${name} an admin?` : `Make ${name} a member?`, body: role === 'admin' ? `${name} will be able to manage the library, sources, providers, backups and every other person. Only do this for someone you trust with the whole server.` : `${name} will lose access to Settings, Sources and the admin tools, and keep the normal library.`, okLabel: role === 'admin' ? 'Make admin' : 'Make member', danger: role !== 'admin' });
      if (!ok) { loadUsersForModule(); return; }
      try { await api(`/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify({ role }) }); toast(role === 'admin' ? `${name} is now an admin` : `${name} is now a member`); }
      catch (err) { toast(err.message, true); }
      loadUsersForModule();
    });
    $('[data-act="mode-setting"]', row)?.addEventListener('change', async (e) => {
      const name = row.dataset.name;
      try {
        await api(`/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify({ mode: e.target.value }) });
        toast(e.target.value === 'play' ? `${name} now sees the play-only screen (from their next page load)` : `${name} has the full screen`);
      } catch (err) { toast(err.message, true); loadUsersForModule(); }
    });
    $('[data-act="download-setting"]', row)?.addEventListener('change', async (e) => {
      const name = row.dataset.name;
      try {
        await api(`/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify({ download: e.target.value }) });
        toast(e.target.value === 'allow' ? `${name} can always download` : e.target.value === 'deny' ? `${name} can never download` : `${name} follows the default`);
      } catch (err) { toast(err.message, true); loadUsersForModule(); }
    });
    $('[data-act="reset-password"]', row)?.addEventListener('click', async () => {
      const name = row.dataset.name;
      const pw = await passwordDialog({ username: name });
      if (!pw) return;
      try { await api(`/auth/users/${id}/password`, { method: 'POST', body: JSON.stringify({ password: pw }) }); toast(`Password reset for ${name}`); loadUsersForModule(); }
      catch (err) { toast(err.message, true); }
    });
    $('[data-act="delete-user"]', row)?.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Delete this user?', body: 'Their sessions end immediately.', okLabel: 'Delete', danger: true });
      if (!ok) return;
      try { await api(`/auth/users/${id}`, { method: 'DELETE' }); loadUsersForModule(); }
      catch (err) { toast(err.message, true); }
    });
  });
}

const auditState = { user: '', action: '', since: '', until: '' };
async function loadAuditForModule() {
  if (authState.user?.role !== 'admin') return;
  const q = new URLSearchParams({ limit: '200' });
  if (auditState.user) q.set('username', auditState.user);
  if (auditState.action.trim()) q.set('action', auditState.action.trim());
  if (auditState.since) q.set('since', auditState.since);
  if (auditState.until) q.set('until', auditState.until);
  let data;
  try { data = await api(`/auth/audit?${q}`); } catch (err) { $('#audit-list').innerHTML = `<div class="side-empty">${esc(err.message)}</div>`; return; }
  const sel = $('#audit-user');
  const current = auditState.user;
  const users = [...new Set([...(data.users || []), ...(current ? [current] : [])])].sort();
  sel.innerHTML = '<option value="">All users</option>' +
    users.map((u) => `<option value="${esc(u)}" ${u === current ? 'selected' : ''}>${esc(u)}</option>`).join('');
  const active = [auditState.user && `user ${auditState.user}`, auditState.action.trim() && `“${auditState.action.trim()}”`, auditState.since && `since ${auditState.since}`, auditState.until && `until ${auditState.until}`].filter(Boolean);
  $('#audit-count').textContent = active.length
    ? `${data.items.length} entr${data.items.length === 1 ? 'y' : 'ies'} matching ${active.join(' · ')}`
    : `${data.items.length} latest entries`;
  $('#audit-list').innerHTML = data.items.map((e) => `
    <div class="audit-row">
      <span class="audit-when">${esc(e.created_at)} UTC</span>
      <span class="audit-who">${esc(e.username || '—')}</span>
      <span class="audit-what">${esc(e.summary || e.action)}<span class="audit-raw">${esc(e.action)}${e.target ? ` · ${esc(e.target)}` : ''}${e.ip ? ` · ${esc(e.ip)}` : ''}</span></span>
    </div>`).join('') || '<div class="side-empty">Nothing recorded yet</div>';
}

$('#audit-apply')?.addEventListener('click', () => {
  auditState.user = $('#audit-user').value;
  auditState.action = $('#audit-action').value;
  auditState.since = $('#audit-since').value;
  auditState.until = $('#audit-until').value;
  loadAuditForModule();
});
$('#audit-clear')?.addEventListener('click', () => {
  auditState.user = auditState.action = auditState.since = auditState.until = '';
  $('#audit-user').value = '';
  $('#audit-action').value = '';
  $('#audit-since').value = '';
  $('#audit-until').value = '';
  loadAuditForModule();
});
for (const id of ['#audit-action']) {
  $(id)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#audit-apply').click(); });
}

/* ─────────────────────────── emulators ─────────────────────────── */

const emuState = { guide: [], vault: [], latest: {}, why: {}, latestFetchStarted: false, saving: new Set(), openGroups: new Set() };   // openGroups: the vault's platform headers left open   // saving: releases on their way into the vault

async function loadEmulators() {
  const isAdmin = authState.user?.role === 'admin';
  $$('#view-emulators .admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin));
  try {
    const [guide, vault] = await Promise.all([api('/emulators/guide'), api('/emulators/vault')]);
    emuState.guide = guide.items || [];
    emuState.vault = vault.items || [];
  } catch (err) {
    $('#emu-guide').innerHTML = `<div class="side-empty">${esc(err.message)}</div>`;
    return;
  }

  // Auto-fetch latest releases on view load (once per page, not per visit) so
  // the version picker + download buttons are ready without a manual click.
  if (!emuState.latestFetchStarted) {
    emuState.latestFetchStarted = true;
    fetchEmuLatest().catch(() => { /* retried on manual click */ });
  }

  // Platform picker for vault upload (admin only) + source create + ROM upload:
  // one cache, three dropdowns, and every one of them REQUIRES a platform
  // (.chd and .iso are used by many platforms, so a file type cannot say which).
  const platSel = $('#emu-upload-platform');
  const upSel = $('#upload-platform');
  if ((platSel && platSel.options.length <= 1) || (upSel && upSel.options.length <= 1)) {
    try {
      if (!window.__platformsCache?.length) {
        const { items } = await api('/platforms');
        window.__platformsCache = items;
      }
      if (platSel && platSel.options.length <= 1) platSel.innerHTML = '<option value="">— pick one —</option>' + platformOptions();
      if (upSel && upSel.options.length <= 1) upSel.innerHTML = '<option value="">— pick a platform —</option>' + platformOptions();
    } catch { /* pickers are a nicety */ }
  }

  renderEmuGuide();
  renderEmuVault();
}

/** Why a card has no latest release to show, as a whole sentence in the chosen language. */
function emuWhy(why) {
  if (!why) return t('No GitHub release tracked — use the download page above (often nightly/rolling).');
  if (/nightly\/rolling/.test(why)) return t('This project publishes {what}: use the download page above.', { what: t(why.replace(/^no published latest release \(|\)$/g, '')) });
  return t('Could not get the latest release: {why}. Press “Check latest releases” to try again, or use the download page above.', { why: t(why) });
}

function renderEmuGuide() {
  const wrap = $('#emu-guide');
  if (!emuState.guide.length) {
    wrap.innerHTML = '<div class="side-empty">No recommendations yet.</div>';
    return;
  }
  wrap.innerHTML = emuState.guide.map((e) => {
    // Multi-system picks (RetroArch) have no platform slug — they key off
    // their explicit slug instead.
    const key = e.platforms[0] || e.slug;
    const latest = emuState.latest[key];
    const vaulted = emuState.vault.filter((v) => v.kind !== 'bios' && (
      v.name === e.name || (v.platform_slug && e.platforms.includes(v.platform_slug))));
    return `
    <div class="emu-card" data-emu="${esc(key)}">
      <div class="emu-top">
        <span class="emu-name">${esc(e.name)}</span>
        <span class="emu-plat">${esc(e.platform_label)}</span>
        ${e.bios_needed === 'required' ? '<span class="emu-bios">needs BIOS and/or system files from your console</span>' : ''}
        ${e.bios_needed === 'optional' ? '<span class="emu-bios">BIOS optional — some cores need it</span>' : ''}
		${e.bios_needed === 'firmware' ? '<span class="emu-bios">Needs official Sony PS3 firmware installing</span>' : ''}
		${e.bios_needed === 'wiiu' ? '<span class="emu-bios">Needs title keys from your console</span>' : ''}
		${e.bios_needed === 'retroarch' ? '<span class="emu-bios">Some cores need BIOS files placing in system folder</span>' : ''}
		${e.bios_needed === 'bios' ? '<span class="emu-bios">BIOS files required from your console</span>' : ''}
      </div>
      <p class="emu-note">${esc(t(e.notes))}</p>
      <div class="emu-links">
        <a href="${esc(e.homepage)}" target="_blank" rel="noreferrer">Official site ↗</a>
        <a href="${esc(e.download)}" target="_blank" rel="noreferrer">Download page ↗</a>
        ${e.github ? `<a href="https://github.com/${esc(e.github)}" target="_blank" rel="noreferrer">GitHub ↗</a>` : ''}
      </div>
      <div class="emu-latest" data-latest="${esc(key)}">
        ${!e.github
          ? `<span class="hint">No GitHub release tracked — use the download page above (often nightly/rolling).</span>`
          : latest === undefined
          ? `<span class="hint">Latest release unknown — press “Check latest releases”.</span>`
          : latest
            ? `<span class="tag">${esc(latest.tag || latest.name || t('release'))}</span>
               <span>${esc(latest.published_at ? t('published on {date}', { date: latest.published_at.slice(0, 10) }) : '')}</span>
               <a class="emu-notes" href="${esc(latest.url)}" target="_blank" rel="noreferrer">📄 release notes ↗</a>
               ${latest.assets?.length ? `
                 <span class="emu-assets">
                   <select class="select" data-asset="${esc(key)}" title="Pick the installer for your OS">
                     ${latest.assets.map((a) => `<option value="${esc(a.url)}">${esc(a.name)} (${fmtBytes(a.size)})</option>`).join('')}
                   </select>
                   ${authState.user?.role === 'admin' ? `<button class="btn btn-sm" data-save-release="${esc(key)}"${emuState.saving.has(key) ? ' disabled' : ''}>Save to vault</button>` : ''}
                 </span>` : `<span class="hint">${(e.github && !latest.assets?.length) ? 'Latest release has no downloadable assets — use the download page above.' : ''}</span>`}
               ${vaulted.length ? `<span class="pill ok">${esc(t('in vault: {list}', { list: vaulted.map((v) => v.version || v.filename).join(', ') }))}</span>` : ''}`
            : `<span class="hint">${esc(emuWhy(emuState.why[key]))}</span>`}
        ${latest && emuState.why[key] ? `<span class="hint">${esc(t('(showing the last answer GitHub gave: {why})', { why: t(emuState.why[key]) }))}</span>` : ''}
      </div>
    </div>`;
  }).join('');

  $$('[data-save-release]', wrap).forEach((btn) => btn.addEventListener('click', async () => {
    const key = btn.dataset.saveRelease;
    const sel = wrap.querySelector(`[data-asset="${CSS.escape(key)}"]`);
    if (emuState.saving.has(key)) return;
    emuState.saving.add(key);
    btn.disabled = true;
    // In the Modern look the button is only an icon, so the words go in the message, which stays (with its spinner) until the answer comes.
    toast('Saving to the vault. A large file can take a while.', false, { busy: true });
    try {
      const r = await api('/emulators/vault/from-release', {
        method: 'POST',
        body: JSON.stringify({ platform: key, asset: sel?.value || undefined })
      });
      emuState.openGroups.add(vaultGroupKey(r));
      toast(`Saved ${r.name} ${r.version || ''} to the vault`);
      const vault = await api('/emulators/vault');
      emuState.vault = vault.items || [];
      renderEmuVault();
    } catch (err) {
      toast(err.message, true);
    } finally {
      emuState.saving.delete(key);
      renderEmuGuide();
    }
  }));

  // Asset dropdowns also offer direct download of that exact release file.
  $$('[data-asset]', wrap).forEach((sel) => {
    const opt = document.createElement('option');
    opt.value = '__direct__';
    opt.textContent = '↯ or download directly';
    sel.appendChild(opt);
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm emu-dl';
    btn.textContent = 'Download';
    btn.addEventListener('click', () => {
      if (sel.value === '__direct__') return toast('Pick an exact asset from the list first', true);
      window.open(sel.value, '_blank', 'noopener');
    });
    sel.insertAdjacentElement('afterend', btn);
  });
}

/** One kind of vault entry under a header for each platform, in the order every platform list uses. A header opens and closes its files; they
 *  start closed, and stay as they were left. A search shows what it found. Entries for no one platform (RetroArch) come last. */
const vaultGroupKey = (v) => `${v.kind === 'bios' ? 'bios' : 'emulator'}:${v.platform_slug || ''}`;
function vaultGroups(kind, files, row, searching) {
  const by = new Map();
  for (const v of files) { const slug = v.platform_slug || ''; if (!by.has(slug)) by.set(slug, []); by.get(slug).push(v); }
  const known = new Map((window.__platformsCache || []).map((p) => [p.slug, p]));
  const platforms = orderPlatforms([...by.keys()].filter(Boolean).map((slug) => known.get(slug) || { slug, name: slug }));
  if (by.has('')) platforms.push({ slug: '', name: '' });
  const name = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;
  return platforms.map((p) => {
    // by name, and the newest version of one name first
    const mine = by.get(p.slug).sort((a, b) => name(a.name, b.name) || name(b.version || '', a.version || ''));
    const key = `${kind}:${p.slug}`;
    const open = searching || emuState.openGroups.has(key);
    return `<button type="button" class="emu-group-head" data-vault-group="${esc(key)}" aria-expanded="${open}">
        <span class="chev" aria-hidden="true">${open ? '▾' : '▸'}</span>
        <span class="plat-ico-wrap" aria-hidden="true">${known.has(p.slug) ? platformIconSvg(p, 16) : ''}</span>
        ${p.slug ? `<span class="emu-group-name" translate="no">${esc(p.name)}</span>` : '<span class="emu-group-name">Multi-system</span>'}
        <span class="plat-count">${mine.length}</span>
      </button>
      <div class="emu-group-files"${open ? '' : ' hidden'}>${mine.map(row).join('')}</div>`;
  }).join('');
}

function renderEmuVault() {
  const wrap = $('#emu-vault');
  if (!emuState.vault.length) {
    wrap.innerHTML = '<div class="side-empty">The vault is empty. Upload a file below, or save an official release.</div>';
    return;
  }
  // Client-side search over name/version/OS/filename/platform. The vault is
  // small (tens of rows), so no server round-trip is needed.
  const q = ($('#emu-vault-q')?.value || '').trim().toLowerCase();
  const shown = !q ? emuState.vault : emuState.vault.filter((v) =>
    [v.name, v.version, v.os, v.arch, v.filename, v.platform_slug, v.notes, v.kind === 'bios' ? 'bios firmware' : '']
      .filter(Boolean).some((s) => String(s).toLowerCase().includes(q)));
  if (!shown.length) {
    wrap.innerHTML = `<div class="side-empty">No vault entries match “${esc($('#emu-vault-q').value.trim())}”. <button class="link" id="emu-vault-clear">Clear search</button></div>`;
    $('#emu-vault-clear')?.addEventListener('click', () => { $('#emu-vault-q').value = ''; renderEmuVault(); });
    return;
  }
  const row = (v) => `
    <div class="result-row ok emu-vault-row" data-vault="${v.id}" data-kind="${v.kind === 'bios' ? 'bios' : 'emulator'}">
      <span class="status"></span>
      <span class="name">${esc(v.name)}${v.version ? ` <span class="note">${esc(v.version)}</span>` : ''}${v.os ? ` <span class="note">· ${esc(v.os)}</span>` : ''}
        <br /><span class="note">${esc(v.filename)} · ${fmtBytes(v.size_bytes)} · ${esc(t(v.source === 'github-release' ? 'from a GitHub release' : v.source === 'upload' ? 'uploaded' : v.source))}${v.downloaded_at ? ` · ${esc(t('saved on {date}', { date: v.downloaded_at.slice(0, 10) }))}` : ''}${v.platform_slug ? ` · ${esc(v.platform_slug)}` : ''}${v.notes ? ` — ${esc(v.notes)}` : ''}</span></span>
      <span class="emu-vault-actions">
        <a class="btn btn-sm btn-primary" href="${esc(v.download_url)}">⤓ Download</a>
        ${authState.user?.role === 'admin' ? '<button class="btn btn-sm btn-danger" data-vault-del>Remove</button>' : ''}
      </span>
    </div>`;
  // installers first, then BIOS and firmware files, each under a header for each platform
  const installers = shown.filter((v) => v.kind !== 'bios'), bios = shown.filter((v) => v.kind === 'bios');
  const section = (title, kind, files) => (files.length ? `<h4 class="emu-vault-head">${title}</h4>${vaultGroups(kind, files, row, Boolean(q))}` : '');
  wrap.innerHTML = section('Emulator installers', 'emulator', installers) + section('BIOS and firmware', 'bios', bios);
  $$('[data-vault-group]', wrap).forEach((head) => head.addEventListener('click', () => {
    const key = head.dataset.vaultGroup, open = head.getAttribute('aria-expanded') !== 'true';
    if (open) emuState.openGroups.add(key); else emuState.openGroups.delete(key);
    head.setAttribute('aria-expanded', String(open));
    head.querySelector('.chev').textContent = open ? '▾' : '▸';
    head.nextElementSibling.hidden = !open;
  }));
  $$('[data-vault-del]', wrap).forEach((btn) => btn.addEventListener('click', async () => {
    const id = Number(btn.closest('[data-vault]').dataset.vault);
    const ok = await confirmDialog({
      title: btn.closest('[data-vault]').dataset.kind === 'bios' ? 'Remove this file?' : 'Remove this installer?',
      body: 'Deletes the vault entry and its stored file. Your ROMs are untouched.',
      okLabel: 'Remove',
      danger: true
    });
    if (!ok) return;
    try {
      await api(`/emulators/vault/${id}`, { method: 'DELETE' });
      emuState.vault = emuState.vault.filter((v) => v.id !== id);
      renderEmuGuide();
      renderEmuVault();
      toast('Removed from vault');
    } catch (err) { toast(err.message, true); }
  }));
}

async function fetchEmuLatest({ force = false } = {}) {
  if (!emuState.guide.length) {
    const { items } = await api('/emulators/guide');
    emuState.guide = items || [];
  }
  // Sequential, not parallel: unauthenticated GitHub API calls are
  // rate-limited (60/hr/IP) and a 20-way burst burns the budget.
  for (const g of emuState.guide) {
    // Multi-system picks key off their explicit slug (retroarch), same as
    // renderEmuGuide — /latest resolves either through emulatorFor().
    const key = g.platforms[0] || g.slug;
    if (!g.github || (!force && emuState.latest[key])) continue;
    try {
      const r = await api(`/emulators/latest/${encodeURIComponent(key)}${force ? '?refresh=1' : ''}`);
      // An empty answer never wipes a good one the page already holds: keep it and say why it could not be refreshed.
      if (r.latest) { emuState.latest[key] = r.latest; emuState.why[key] = r.stale || ''; }
      else { emuState.latest[key] = emuState.latest[key] || null; emuState.why[key] = r.reason || 'no answer from GitHub'; }
    } catch (err) {
      emuState.latest[key] = emuState.latest[key] || null;
      emuState.why[key] = err.message || 'could not ask GitHub';
    }
    renderEmuGuide();
  }
  return emuState.latest;
}

$('#emu-refresh-latest')?.addEventListener('click', async (e) => {
  const btn = e.target;
  btn.disabled = true;
  btn.textContent = '↻ Checking…';
  try {
    await fetchEmuLatest({ force: true });
    toast('Latest releases checked');
  } finally {
    btn.disabled = false;
    btn.textContent = '↻ Check latest releases';
  }
});

/** The upload form for the kind of file chosen. BIOS files often come as a set, so several can be chosen at once; each keeps its own file name. */
function syncEmuUploadKind() {
  const form = $('#emu-upload-form'); if (!form) return;
  const bios = $('#emu-upload-kind').value === 'bios';
  const file = form.elements.file, name = form.elements.name;
  file.multiple = bios;
  $('#emu-upload-filelabel').textContent = bios ? 'BIOS or firmware files *' : 'Installer file *';
  const several = bios && file.files.length > 1;
  name.disabled = several;
  name.placeholder = bios ? (several ? 'Each file keeps its own name' : 'Leave empty to use the file name') : 'Dolphin for Windows';
  if (several) name.value = '';
}
$('#emu-upload-kind')?.addEventListener('change', () => { $('#emu-upload-form').elements.file.value = ''; syncEmuUploadKind(); });
$('#emu-upload-form')?.elements.file.addEventListener('change', () => { $('#emu-upload-msg').textContent = ''; syncEmuUploadKind(); });   // the last save's message is not about this file
$('#emu-upload-form')?.addEventListener('reset', () => setTimeout(syncEmuUploadKind));

$('#emu-upload-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const base = new FormData(form);
  const files = [...form.elements.file.files].filter((f) => f.size);
  if (!files.length) return toast('Choose a file first', true);
  if (!String(base.get('platform_slug') || '').trim()) return toast('Pick the platform for this file', true);
  const msg = $('#emu-upload-msg'), button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  const saved = [], there = [], failed = [];
  for (const [i, file] of files.entries()) {
    if (msg) msg.textContent = files.length > 1 ? `Uploading file ${i + 1} of ${files.length}…` : 'Uploading…';
    const fd = new FormData();
    for (const [k, v] of base.entries()) if (k !== 'file') fd.append(k, v);
    fd.append('file', file);
    try {
      const res = await fetch('/api/emulators/vault/upload', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      (data.duplicate ? there : saved).push(data);
      emuState.openGroups.add(vaultGroupKey(data));
    } catch (err) { failed.push(`${file.name}: ${err.message}`); }
  }
  button.disabled = false;
  if (!failed.length) form.reset();
  // what happened, in the order that matters: anything that failed, then a file that was there already (it stays as it was), then success
  const notes = [
    ...failed,
    ...there.map((d) => `Already in the vault as ${d.name} (${d.platform_slug}). It was left as it is.`)
  ];
  if (msg) msg.textContent = notes.join(' ') || (saved.length ? 'Saved to vault.' : '');
  if (failed.length) toast(failed[0], true);
  else if (saved.length === 1) toast(`Saved ${saved[0].name} to the vault`);
  else if (saved.length) toast(`Saved ${saved.length} files to the vault`);
  else if (there.length) toast(notes[0], true);
  try {
    emuState.vault = (await api('/emulators/vault')).items || [];
    renderEmuGuide();
    renderEmuVault();
  } catch (err) { toast(err.message, true); }
});

$('#emu-vault-q')?.addEventListener('input', () => renderEmuVault());

/* ─────────────────────────── account (legacy, unused) ─────────────────────────── */

async function loadAccount() {
  // The Account view no longer exists — replaced by the Settings hub. Keep the
  // function (referenced by old callers) as a no-op that routes to Settings.
  setView('settings');
}

$('#password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const pw = await api('/auth/password', {
      method: 'POST',
      body: JSON.stringify({
        current_password: fd.get('current_password'),
        new_password: fd.get('new_password')
      })
    });
    if (pw?.token) sessionStorage.setItem('gamesauce_token', pw.token); // the old sign-in was replaced
    e.target.reset();
    toast('Password updated — other devices signed out');
    loadSettings();
  } catch (err) {
    toast(err.message, true);
  }
});

$('#revoke-others').addEventListener('click', async () => {
  try {
    await api('/auth/sessions', { method: 'DELETE' });
    toast('Other devices signed out');
    loadSettings();
  } catch (err) { toast(err.message, true); }
});

$('#new-user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  if (authState.user?.role !== 'admin') return;
  try {
    await api('/auth/users', {
      method: 'POST',
      body: JSON.stringify({
        username: String(fd.get('username')).trim(),
        password: fd.get('password'),
        role: fd.get('role'),
        colour: fd.get('colour'),
        groups: fd.get('group') && fd.get('group') !== 'none' ? [Number(fd.get('group'))] : []
      })
    });
    e.target.reset();
    toast('User added');
    loadUsersForModule();
  } catch (err) {
    toast(err.message, true);
  }
});

/* ─────────────────────────── boot ─────────────────────────── */

/* ─────────────────────────── welcome tour ─────────────────────────── */

/* A short set of cards the first time someone signs in: members set a password and a picture; the admin also sets up
 * providers, downloads the LaunchBox database and adds a first folder. Everything in it is also available in Settings,
 * so any card can be skipped, and "Run welcome tour again" in My account brings it back. */
const WELCOME = { step: 0, cards: [], open: false };

function welcomeCards(isAdmin) {
  const cards = [
    { id: 'hello', title: isAdmin ? 'Welcome to game-sauce' : 'Welcome', body: () => `
        <p>${isAdmin
          ? 'This quick tour gets your library ready: your country, your password and picture, where game details come from, and your first folder of games.'
          : 'This takes a minute: set your own password and, if you like, a picture. Then you are ready to browse.'}</p>
        <p class="hint">You can skip any step and find everything later in Settings (the gear icon).</p>` },
    ...(isAdmin ? [{ id: 'country', title: 'Where are you?', body: () => `
        <p>This sets the currency, how dates are shown and which age ratings are used, for everyone on this server.</p>
        <div id="wz-country"></div>
        <div class="wz-row"><button class="btn btn-primary" type="button" id="wz-cty-save">Save</button><span class="hint" id="wz-cty-msg"></span></div>` }] : []),
    { id: 'password', title: 'Choose your own password', body: () => `
        <form class="edit-form" id="wz-password" autocomplete="off">
          <label class="field"><span>Current password</span><input type="password" name="current_password" autocomplete="current-password" required /></label>
          <label class="field"><span>New password</span><input type="password" name="new_password" autocomplete="new-password" required /></label>
          <p class="hint pw-rule">At least 10 characters, with a letter and a number.</p>
          <div class="wz-row"><button class="btn btn-primary" type="submit">Change password</button><span class="hint" id="wz-password-msg"></span></div>
        </form>` },
    { id: 'picture', title: 'Add a picture', body: () => `
        <div class="profile-row">
          <div class="avatar avatar-lg" id="wz-avatar">?</div>
          <div>
            <p class="hint" style="margin-top:0">Shown next to your name. A JPEG, PNG or WebP up to 1 MB; it is shrunk before saving.</p>
            <button class="btn btn-primary" id="wz-pic-btn" type="button">Choose a picture</button>
            <input type="file" id="wz-pic-file" accept="image/jpeg,image/png,image/webp" class="hidden" />
            <span class="hint" id="wz-pic-msg"></span>
          </div>
        </div>` },
    { id: 'steam', title: 'Show your Steam games (optional)', body: () => `
        <p>If you use Steam, your own library can appear on the <b>Digital</b> page with your hours played. Only you see it, and nothing changes on Steam. You can skip this and do it later in Tools &rarr; Steam.</p>
        <ol class="note dg-steps">
          <li>Get a Web API key at <b>steamcommunity.com/dev/apikey</b> (any domain name will do, e.g. <i>localhost</i>).</li>
          <li>Your 17-digit Steam ID (steamid.io shows it), or paste your <b>steamcommunity.com/profiles/&hellip;</b> link.</li>
          <li>In Steam: Profile &rarr; Edit profile &rarr; Privacy settings &rarr; <b>Game details</b> set to <b>Public</b>.</li>
        </ol>
        <form class="edit-form" id="wz-steam" autocomplete="off">
          <label class="field"><span>Steam ID or profile link</span><input type="text" name="steam_id" placeholder="76561197960287930" required /></label>
          <label class="field"><span>Web API key</span><input type="password" name="key" placeholder="32 letters and numbers" autocomplete="new-password" required /></label>
          <div class="wz-row"><button class="btn btn-primary" type="submit">Save and fetch my games</button><span class="hint" id="wz-steam-msg"></span></div>
        </form>` }
  ];
  if (isAdmin) {
    cards.push(
      { id: 'providers', title: 'Where game details come from', body: () => `
        <p>game-sauce looks games up in several places. <b>IGDB</b> is free and the best starting point; the others add coverage.</p>
        <form class="edit-form" id="wz-providers" autocomplete="off">
          <div class="wz-prov"><b>IGDB</b> <a href="https://api-docs.igdb.com/#getting-started" target="_blank" rel="noreferrer">get keys ↗</a>
            <div class="wz-two"><input name="IGDB_CLIENT_ID" placeholder="Client ID" /><input name="IGDB_CLIENT_SECRET" type="password" placeholder="Client secret" /></div></div>
          <div class="wz-prov"><b>TheGamesDB</b> <a href="https://thegamesdb.net/" target="_blank" rel="noreferrer">get a key ↗</a>
            <div class="wz-two"><input name="TGDB_API_KEY" type="password" placeholder="API key" /></div></div>
          <div class="wz-prov"><b>SteamGridDB</b> <span class="hint">(extra covers)</span> <a href="https://www.steamgriddb.com/profile/preferences/api" target="_blank" rel="noreferrer">get a key ↗</a>
            <div class="wz-two"><input name="SGDB_API_KEY" type="password" placeholder="API key" /></div></div>
          <p class="hint">Leave any you do not have blank. ScreenScraper needs a developer account and is set up later in Settings.</p>
          <div class="wz-row"><button class="btn btn-primary" type="submit">Save</button><span class="hint" id="wz-prov-msg"></span></div>
        </form>` },
      { id: 'launchbox', title: 'Download the LaunchBox database', body: () => `
        <p>A free game database that lives on this server. It needs no key, matches by exact name and is very quick. It is the best first step for finding your games, and it takes about a minute. It carries on in the background if you move to the next step.</p>
        <div id="wz-lb"></div>` },
      { id: 'source', title: 'Add your first folder of games', body: () => `
        <p>Point game-sauce at a folder of games for <b>one</b> console. Your files stay exactly where they are.</p>
        <form class="edit-form" id="wz-source" autocomplete="off">
          <label class="field"><span>Folder path on this server</span>
            <div class="wz-path"><input name="path" placeholder="/mnt/games/roms/ps2" required /><button class="btn" type="button" id="wz-browse">Browse…</button></div></label>
          <div class="wz-browser hidden" id="wz-browser">
            <div class="wz-bpath" id="wz-bpath"></div>
            <div class="wz-bdirs" id="wz-bdirs"></div>
            <div class="wz-row"><button class="btn btn-sm" type="button" id="wz-bup">↑ Up</button><button class="btn btn-sm btn-primary" type="button" id="wz-buse">Use this folder</button><button class="btn btn-sm btn-ghost" type="button" id="wz-bcancel">Cancel</button></div>
          </div>
          <label class="field"><span>Platform</span><select name="platform" id="wz-platform"></select></label>
          <div class="wz-row"><button class="btn btn-primary" type="submit">Add and scan</button><span class="hint" id="wz-src-msg"></span></div>
        </form>` }
    );
  }
  cards.push({ id: 'done', title: 'You are all set', body: () => `
      <p>${isAdmin ? 'Your library will fill in as games are found.' : 'Have a look around.'} Settings (the gear icon) has everything this tour covered, and you can run the tour again from <b>My account</b>.</p>` });
  return cards;
}

function closeWelcome() {
  clearTimeout(WELCOME.lbTimer);
  $('#welcome')?.remove();
  WELCOME.open = false;
}

async function finishWelcome(done = true) {
  closeWelcome();
  try { await api('/auth/welcomed', { method: 'POST', body: JSON.stringify({ done }) }); if (authState.user) authState.user.welcomed = done; } catch { /* the tour just shows again next time */ }
  if (done && authState.user?.role === 'admin') { try { await api('/locale/question', { method: 'DELETE' }); } catch { /* it only decides how the country card starts */ } }
}

/** The stops around the screen that follow the setup cards. A new admin is then shown round the admin's side of Settings. */
function startWelcomeTour(thenAdmin = false) {
  setView('library');
  runTour(welcomeStops(settingsIsAdmin()), { onFinish: () => (thenAdmin ? startAdminTour() : setView('library')) });
}

function startAdminTour() {
  if (!settingsIsAdmin()) return;
  runTour(adminStops((id) => { if (state.view !== 'settings') setView('settings'); showSettingsModule(id); }), { onFinish: () => setView('library') });
}

attract.initAttract({ api, signedIn: () => Boolean(authState.user) && !authState.user.play_only });
/** Settings, My account: the switch (this device only) and how many games can be shown. */
async function paintAttract() {
  const box = $('#attract-on'), line = $('#attract-count'), preview = $('#attract-preview');
  if (!box) return;
  box.checked = attract.isOn();
  box.onchange = () => attract.setOn(box.checked);
  const music = $('#attract-music');
  music.checked = attract.musicFirst();
  music.onchange = () => attract.setMusicFirst(music.checked);
  preview.onclick = () => attract.start(true);
  preview.disabled = true;
  line.textContent = '';
  try {
    const { count } = await api('/roms/attract');
    line.textContent = count < attract.MIN ? t('Games that qualify: {n}. At least 10 are needed.', { n: count }) : t('Games that qualify: {n}', { n: count });
    preview.disabled = count < attract.MIN;
  } catch { /* a play-only account, or the server is away: no count */ }
}

function startWelcome() {
  if (WELCOME.open || !authState.user) return;
  WELCOME.firstRun = authState.user.welcomed === false;
  const isAdmin = authState.user.role === 'admin';
  WELCOME.cards = welcomeCards(isAdmin);
  WELCOME.step = 0;
  WELCOME.open = true;
  const el = document.createElement('div');
  el.id = 'welcome';
  el.className = 'modal-scrim';
  el.innerHTML = `<div class="modal wz" role="dialog" aria-modal="true" aria-labelledby="wz-title">
    <div class="wz-dots" id="wz-dots"></div>
    <h3 class="modal-title" id="wz-title"></h3>
    <div id="wz-body"></div>
    <div class="wz-nav">
      <button class="btn btn-ghost" id="wz-skip" type="button">Skip tour</button>
      <span class="wz-spacer"></span>
      <button class="btn" id="wz-back" type="button">← Back</button>
      <button class="btn btn-primary" id="wz-next" type="button">Next →</button>
    </div></div>`;
  document.body.append(el);
  $('#wz-skip', el).onclick = () => finishWelcome(true);
  $('#wz-back', el).onclick = () => { if (WELCOME.step > 0) { WELCOME.step--; paintWelcome(); } };
  $('#wz-next', el).onclick = async () => { if (WELCOME.hold?.()) { WELCOME.guard?.(); return; }   // half a password typed: stay on the card, however the button came to be enabled
    if (WELCOME.cards[WELCOME.step]?.id === 'country' && WELCOME.country?.changed()) {   // what was chosen is not lost by moving on
      try { await WELCOME.country.save(); } catch (err) { toast(err.message, true); return; }
    }
    if (WELCOME.step >= WELCOME.cards.length - 1) {   // Finish goes on to the tour of the screen; Skip tour does not
      const thenAdmin = WELCOME.firstRun && isAdmin;
      await finishWelcome(true);
      return startWelcomeTour(thenAdmin);
    }
    WELCOME.step++; paintWelcome();
  };
  paintWelcome();
}

async function wireCountryCard() {
  const host = $('#wz-country');
  try { WELCOME.country = await mountCountryCard({ api, toast, onChanged: () => loadLibrary() }, host); }
  catch (err) { host.textContent = err.message; return; }
  $('#wz-cty-save').onclick = async () => { try { await WELCOME.country.save(); $('#wz-cty-msg').textContent = t('Saved'); } catch (err) { $('#wz-cty-msg').textContent = err.message; } };
}

function paintWelcome() {
  const card = WELCOME.cards[WELCOME.step];
  const last = WELCOME.step === WELCOME.cards.length - 1;
  clearTimeout(WELCOME.lbTimer); WELCOME.hold = WELCOME.guard = null;
  $('#wz-title').textContent = card.title;
  $('#wz-body').innerHTML = card.body();
  $('#wz-dots').innerHTML = WELCOME.cards.map((c, i) => `<i class="${i === WELCOME.step ? 'on' : i < WELCOME.step ? 'past' : ''}"></i>`).join('');
  $('#wz-back').classList.toggle('hidden', WELCOME.step === 0);
  $('#wz-skip').classList.toggle('hidden', last);
  $('#wz-next').textContent = last ? 'Finish' : (WELCOME.step === 0 ? 'Start →' : 'Next →');
  WELCOME.country = null;
  const wire = { country: wireCountryCard, password: wirePasswordCard, picture: wirePictureCard, steam: wireSteamCard, providers: wireProvidersCard, launchbox: wireLaunchBoxCard, source: wireSourceCard }[card.id];
  if (wire) wire();
}

/** While a card is saving, the person cannot move on: Back / Next / Skip are locked and the message shows a spinner,
 *  so a save is never left unconfirmed. Always call wzBusy(false) when done (use try / finally). */
function wzBusy(on) {
  for (const id of ['#wz-next', '#wz-back', '#wz-skip']) { const b = $(id); if (b) b.disabled = on; }
  $('.modal.wz')?.classList.toggle('is-busy', on);
}
const wzSaying = (el, text) => { if (el) el.innerHTML = `<span class="spin" aria-hidden="true"></span>${esc(text)}`; };

function wirePasswordCard() {
  const form = $('#wz-password'), msg = $('#wz-password-msg');
  // Text in either box means a password change is half done: Next stays off until it is saved (Change password) or the
  // boxes are cleared, so nobody moves on thinking it was changed. The other cards' buttons are not affected.
  const typed = () => [...form.querySelectorAll('input')].some((i) => i.value !== '');
  const guardNext = () => {
    if (!form.isConnected) return;   // the card has been left (a save finishing late must not touch the next card)
    const next = $('#wz-next');
    const hold = typed();
    next.disabled = hold;
    next.title = hold ? 'Press Change password to save it, or clear both boxes to skip this step' : '';
    if (hold && !msg.textContent) msg.textContent = 'Press Change password to save it, or clear both boxes to skip.';
    else if (!hold && msg.textContent.startsWith('Press Change password')) msg.textContent = '';
  };
  WELCOME.hold = typed; WELCOME.guard = guardNext;
  form.addEventListener('keyup', guardNext); form.addEventListener('paste', () => setTimeout(guardNext, 0));
  form.addEventListener('input', guardNext);
  form.addEventListener('change', guardNext);   // a browser's autofill can fill the boxes without typing
  setTimeout(guardNext, 300);                   // ...and it may do so just after the card appears
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    wzSaying(msg, 'Saving… this takes a few seconds');
    wzBusy(true);
    try {
      const res = await api('/auth/password', { method: 'POST', body: JSON.stringify({ current_password: fd.get('current_password'), new_password: fd.get('new_password') }) });
      if (res?.token) sessionStorage.setItem('gamesauce_token', res.token); // the old sign-in was replaced
      form.reset();
      msg.textContent = '✓ Password changed.';
      toast('Password changed');
      wzBusy(false);
      if (WELCOME.step < WELCOME.cards.length - 1) { WELCOME.step++; paintWelcome(); }   // on to the next card, as if Next had been pressed (Enter in the box does this too)
      return;
    } catch (err) { msg.textContent = ''; toast(err.message, true); }
    finally { wzBusy(false); guardNext(); }   // a failed save leaves the text in the boxes, so Next stays off
  };
}

function wireSteamCard() {
  const form = $('#wz-steam'), msg = $('#wz-steam-msg');
  form.onsubmit = async (e) => {
    e.preventDefault();
    wzSaying(msg, 'Saving…'); wzBusy(true);
    try {
      await api('/digital/steam', { method: 'PUT', body: JSON.stringify({ steam_id: form.steam_id.value, key: form.key.value }) });
      wzSaying(msg, 'Fetching your games…');
      const r = await api('/digital/steam/sync', { method: 'POST' });
      form.key.value = '';
      msg.textContent = `✓ ${r.count.toLocaleString()} games found. They are on the Digital page.`;
    } catch (err) { msg.textContent = ''; toast(err.message, true); }
    finally { wzBusy(false); }
  };
}

function wirePictureCard() {
  const u = authState.user;
  paintAvatar($('#wz-avatar'), u.id, u.display_name || u.username, u.avatar_v);
  const file = $('#wz-pic-file');
  $('#wz-pic-btn').onclick = () => file.click();
  file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    wzSaying($('#wz-pic-msg'), 'Uploading…');
    wzBusy(true);
    try {
      const fd = new FormData();
      fd.append('avatar', await shrinkImage(f), 'avatar.jpg');
      const data = await api('/auth/avatar', { method: 'POST', body: fd });
      u.avatar_v = data.avatar_v;
      paintAvatar($('#wz-avatar'), u.id, u.display_name || u.username, data.avatar_v);
      paintAvatar($('#user-avatar'), u.id, u.display_name || u.username, data.avatar_v);
      $('#wz-pic-msg').textContent = '✓ Saved.';
    } catch (err) { $('#wz-pic-msg').textContent = ''; toast(err.message, true); }
    finally { wzBusy(false); }
  };
}

function wireProvidersCard() {
  const form = $('#wz-providers'), msg = $('#wz-prov-msg');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fields = {};
    for (const [k, v] of new FormData(form).entries()) if (String(v).trim()) fields[k] = String(v).trim();
    if (!Object.keys(fields).length) { msg.textContent = 'Nothing to save: fill in at least one, or press Next to skip.'; return; }
    wzSaying(msg, 'Saving…');
    wzBusy(true);
    try {
      const res = await api('/metadata/providers', { method: 'PUT', body: JSON.stringify({ fields }) });
      form.reset();
      msg.textContent = res.rejected?.length ? `Saved; ${res.rejected.length} field(s) refused.` : '✓ Saved. You can test them later in Settings.';
    } catch (err) { msg.textContent = ''; toast(err.message, true); }
    finally { wzBusy(false); }
  };
}

async function wireLaunchBoxCard() {
  const box = $('#wz-lb');
  if (!box) return;
  let s;
  try { s = await api('/metadata/launchbox'); } catch (err) { box.innerHTML = `<p class="hint">${esc(err.message)}</p>`; return; }
  if (!$('#wz-lb')) return;
  const running = s.job.state === 'downloading' || s.job.state === 'importing';
  box.innerHTML = running
    ? `<div class="lb-progress"><span class="spin" aria-hidden="true"></span><span class="lb-msg">${esc(s.job.message || 'Working…')}</span><div class="lb-bar"><i style="width:${Number(s.job.pct) || 0}%"></i></div><b>${Number(s.job.pct) || 0}%</b></div>`
    : s.available
      ? `<p class="provider-banner is-ok">Ready: ${esc(s.games.toLocaleString())} games indexed. Nothing more to do here.</p>`
      : `${s.job.state === 'error' ? `<p class="provider-banner is-warn">${esc(s.job.message)}</p>` : ''}<button class="btn btn-primary" id="wz-lb-go" type="button">Download database (about 110 MB)</button>`;
  $('#wz-lb-go')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    e.currentTarget.innerHTML = '<span class="spin" aria-hidden="true"></span>Starting…';
    try { await api('/metadata/launchbox/update', { method: 'POST' }); } catch (err) { toast(err.message, true); }
    wireLaunchBoxCard();
  });
  if (running) WELCOME.lbTimer = setTimeout(() => { if ($('#wz-lb')) wireLaunchBoxCard(); }, 2000);
}

async function wireSourceCard() {
  const sel = $('#wz-platform');
  try {
    const { items } = await api('/platforms');
    window.__platformsCache = items;
    sel.innerHTML = platformOptions();
  } catch { /* the list stays empty; the message below says so */ }
  const form = $('#wz-source'), msg = $('#wz-src-msg'), browser = $('#wz-browser');
  const guess = () => { const slug = platformForFolder(form.path.value); if (slug && [...sel.options].some((o) => o.value === slug)) sel.value = slug; };
  form.path.addEventListener('input', guess);

  // Folder browser: the same server-side listing the Sources page uses, drawn inside the card.
  let here = null, parent = null;
  const browse = async (p) => {
    try {
      const data = await api(`/sources/browse${p ? `?path=${encodeURIComponent(p)}` : ''}`);
      here = data.path; parent = data.parent;
      $('#wz-bpath').textContent = data.path;
      $('#wz-bdirs').innerHTML = data.dirs.length
        ? data.dirs.map((d) => `<button type="button" class="browser-dir" data-dir="${esc(d.path)}"><span aria-hidden="true">🗀</span><span class="browser-dir-name">${esc(d.name)}</span><span class="browser-dir-go">›</span></button>`).join('')
        : '<div class="side-empty">No subfolders here: use this folder as it is.</div>';
      $$('#wz-bdirs .browser-dir').forEach((b) => { b.onclick = () => browse(b.dataset.dir); });
      $('#wz-bup').disabled = !parent;
      browser.classList.remove('hidden');
    } catch (err) { toast(err.message, true); }
  };
  $('#wz-browse').onclick = () => browse(form.path.value.trim() || null);
  $('#wz-bup').onclick = () => { if (parent) browse(parent); };
  $('#wz-bcancel').onclick = () => browser.classList.add('hidden');
  $('#wz-buse').onclick = () => { if (here) { form.path.value = here; guess(); } browser.classList.add('hidden'); };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const path = form.path.value.trim();
    if (!path || !sel.value) return;
    wzSaying(msg, 'Adding…');
    wzBusy(true);
    let created;
    try {
      created = await api('/sources', { method: 'POST', body: JSON.stringify({ path, platform_hint: sel.value, recursive: true }) });
    } catch (err) { msg.textContent = ''; toast(err.message, true); wzBusy(false); return; }
    // The folder is added; the scan can take minutes on a big collection, so it carries on in the background.
    wzBusy(false);
    msg.textContent = `✓ Added ${created.name}. Scanning in the background: you can carry on.`;
    form.reset();
    api(`/sources/${created.id}/scan`, { method: 'POST', body: JSON.stringify({ enrich: true }) })
      .then((r) => { toast(`${r.added} games found in ${created.name}`); loadPlatforms(); loadLibrary(); })
      .catch((err) => toast(err.message, true));
  };
}

(async function boot() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    const data = await res.json();
    if (data.authenticated) showApp(data.user, { restore: true });
    else { clearNav(); showLogin(); }
  } catch {
    showLogin('Cannot reach the server.');
  }
})();

// The language kept with the account wins on a new device; a choice made before signing in is kept with the account. (Once per tab: it reloads only when the two differ.)
function syncLanguage(p) {
  try {
    const here = chosenLanguage(), kept = p?.lang;
    if (kept && kept !== here && !sessionStorage.getItem('gamesauce_lang_synced')) { sessionStorage.setItem('gamesauce_lang_synced', '1'); setLanguage(kept); }
    else if (!kept && here !== 'auto') api('/prefs/lang', { method: 'PUT', body: JSON.stringify({ value: here }) }).catch(() => {});
  } catch { /* storage blocked */ }
}
