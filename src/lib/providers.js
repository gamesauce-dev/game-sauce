// Metadata providers. Each provider takes ({ title, platform, hashes }) and returns
// a normalised record or null. Providers are tried in order; the first hit wins and
// its name is stored in roms.meta_source.
//
// Nothing here is required for the app to work: with no credentials configured the
// remote providers report `enabled: false` and the library falls back to filename
// parsing plus anything you edit by hand.
//
// Results are cached in metadata_cache keyed by (provider, platform, hashes|title)
// so a rescan or a "refresh all" does not burn API quota re-fetching the same game.

import db from '../db.js';
// Credentials can come from the environment or from the UI (stored encrypted).
// settings.js is the single source of truth for which.
import { providerEnv } from '../settings.js';
// Empty-string env vars (compose passes "" for every unset key) must never
// shadow the database — reuse the same trim-and-ignore-empty helper.
const _envVal = (key) => {
  const raw = process.env[key];
  if (raw == null) return undefined;
  return String(raw).trim() === '' ? undefined : raw;
};
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { launchboxReady, launchboxFind, launchboxSearch } from './launchbox.js';
import { ratingItem } from './ratingscale.js';
import { tgdbNamer, repairNumberNames } from './tgdbnames.js';
import { sniffProviderImage } from './coverzip.js';
import { fetchRemote } from './safefetch.js';
import { emumovies, registerVideoSource, titleKey as gameTitleKey } from './emumovies.js';

const TIMEOUT_MS = Number(process.env.META_TIMEOUT_MS || 15000);
const CACHE_TTL_HOURS = Number(process.env.META_CACHE_TTL_HOURS || 168);
const MIN_INTERVAL_MS = Number(process.env.SS_MIN_INTERVAL_MS || 1200);

/** Credential lookup: typed value (env pin or DB) first, then the baked-in
 * shared default from SS_DEV_ID_SHARED / SS_DEV_PASSWORD_SHARED.
 * Empty-string env (what compose passes when .env omits a key) never wins. */
function cred(key) {
  const raw = _envVal(key) ?? providerEnv()[key] ?? null;
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim();
  const sharedEnvKey = { SS_DEV_ID: 'SS_DEV_ID_SHARED', SS_DEV_PASSWORD: 'SS_DEV_PASSWORD_SHARED' }[key];
  if (sharedEnvKey) {
    const shared = _envVal(sharedEnvKey);
    if (typeof shared === 'string' && shared.trim() !== '') return shared.trim();
  }
  return null;
}

/* ─────────────────────────── helpers ─────────────────────────── */

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { 'User-Agent': 'game-sauce/0.2 (+https://github.com/game-sauce)', ...(options.headers || {}) }
    });
    const text = await res.text();
    if (!res.ok) {
      // ScreenScraper returns its error text in French in the body; keep it so the
      // UI can say *why* rather than just "403".
      const body = text.slice(0, 300).replace(/\s+/g, ' ').trim();
      return { error: `HTTP ${res.status}${body ? ` — ${body}` : ''}`, status: res.status, body };
    }
    try {
      return { data: JSON.parse(text) };
    } catch {
      return { error: `unexpected response: ${text.slice(0, 200).replace(/\s+/g, ' ')}`, body: text.slice(0, 300) };
    }
  } catch (err) {
    return { error: err.name === 'AbortError' ? 'timeout' : err.message };
  } finally {
    clearTimeout(timer);
  }
}

function cacheGet(key) {
  const row = db.prepare(`
    SELECT payload FROM metadata_cache
    WHERE key = ? AND fetched_at > datetime('now', ?)
  `).get(key, `-${CACHE_TTL_HOURS} hours`);
  if (!row) return null;
  try { return JSON.parse(row.payload); } catch { return null; }
}

function cacheSet(key, provider, payload) {
  db.prepare(`
    INSERT INTO metadata_cache (key, provider, payload, fetched_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, fetched_at = datetime('now')
  `).run(key, provider, JSON.stringify(payload));
}

function cacheKey(provider, platform, hashes, title) {
  const id = hashes?.sha1 || hashes?.crc32 || (title || '').toLowerCase();
  return `${provider}:${platform.slug || 'any'}:${id}`;
}

/* ─────────────────────── media cache ─────────────────────── */

const mediaDir = () => path.resolve(process.env.GAMESAUCE_STORAGE_DIR || 'storage', 'media');
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

/**
 * Download a provider image once and keep it on disk. Returns the absolute path,
 * or null. Cached by URL hash, so the same box art is never fetched twice and the
 * library still shows covers when the provider is offline.
 */
export async function cacheMedia(url, kind = 'box2d') {
  if (!url || !/^https?:/i.test(url)) return null;
  const MEDIA_DIR = mediaDir();
  fs.mkdirSync(MEDIA_DIR, { recursive: true });

  const hash = crypto.createHash('sha1').update(url).digest('hex');
  const existing = fs.readdirSync(MEDIA_DIR).find((f) => f.startsWith(`${kind}-${hash}.`));
  if (existing) {
    // Trust a cached file only if it really has content; an empty leftover (a failed write) is downloaded again.
    try { if (fs.statSync(path.join(MEDIA_DIR, existing)).size > 0) return path.join(MEDIA_DIR, existing); } catch { /* download again */ }
  }

  try {
    // A busy image server (rate limit, 5xx, a dropped connection) is retried a couple of times before giving up, so one bad
    // moment during a big run does not leave a game matched but without its picture.
    // The bytes are checked as well: an error page sent with a success code, or a cut-off download, is not a picture. It is retried
    // like a busy server and never saved, so a game is not left pointing at something that cannot be shown.
    let buf = null, type = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetchRemote(ssSign(url), { maxBytes: MAX_MEDIA_BYTES, userAgent: 'game-sauce/0.2' });
        if (res.ok) {
          if (res.body.length && (type = sniffProviderImage(res.body))) { buf = res.body; break; }
        } else if (res.status !== 429 && res.status < 500) break;
      } catch (err) { if (err.blocked || err.tooBig) break; }   // asking again would not change either
      if (attempt < 2) await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
    if (!buf) return null;

    const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : type === 'image/gif' ? 'gif' : 'jpg';
    const dest = path.join(MEDIA_DIR, `${kind}-${hash}.${ext}`);
    fs.writeFileSync(dest, buf);
    // Read it back: the file must be on disk at the size that arrived, or it is removed and counts as a failed download.
    if (!fs.existsSync(dest) || fs.statSync(dest).size !== buf.length) { try { fs.unlinkSync(dest); } catch { /* gone already */ } return null; }
    return dest;
  } catch {
    return null;
  }
}

/* ─────────────────────── ScreenScraper ─────────────────────── */

// ScreenScraper enforces a per-account request rate. Requests are serialised
// through this queue with a minimum gap, so a bulk refresh cannot get the
// account throttled or banned.
let ssQueue = Promise.resolve();
let ssLastCall = 0;
let ssQuota = null; // { today, max, raw }

function ssThrottle(fn) {
  const run = async () => {
    const wait = Math.max(0, ssLastCall + MIN_INTERVAL_MS - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    ssLastCall = Date.now();
    return fn();
  };
  const p = ssQueue.then(run, run);
  ssQueue = p.catch(() => {});
  return p;
}

function pickLocalized(arr, lang = 'en') {
  if (!Array.isArray(arr)) return null;
  return arr.find((x) => x.langue === lang)?.text
    || arr.find((x) => x.langue === 'en')?.text
    || arr[0]?.text
    || null;
}

/** A system's name from the systems list: ScreenScraper sends its names as an object (nom_eu, nom_us, nom_jp ...), games' names as a list. Both are read. */
export function systemName(noms) {
  if (Array.isArray(noms)) return pickLocalized(noms);
  if (noms && typeof noms === 'object') {
    for (const k of ['nom_eu', 'nom_us', 'nom_wor', 'nom_jp']) if (typeof noms[k] === 'string' && noms[k].trim()) return noms[k].trim();
    const first = Object.entries(noms).find(([k, v]) => k.startsWith('nom_') && typeof v === 'string' && v.trim());
    if (first) return first[1].trim();
  }
  return null;
}

function ssMedia(game, type, preferredRegions = ['us', 'eu', 'wor', 'jp']) {
  const media = (game.medias || []).filter((m) => m.type === type && m.url);
  if (!media.length) return null;
  for (const region of preferredRegions) {
    const hit = media.find((m) => (m.region || '').toLowerCase() === region);
    if (hit) return ssClean(hit.url);
  }
  return ssClean(media[0].url);
}

const SS_API = () => (process.env.SS_API_BASE || 'https://api.screenscraper.fr/api2').replace(/\/+$/, '');
const SS_SECRET_PARAMS = ['devid', 'devpassword', 'softname', 'ssid', 'sspassword'];
const isSsHost = (u) => /(^|\.)screenscraper\.fr$/i.test(u.hostname) || (process.env.SS_API_BASE && u.host === new URL(process.env.SS_API_BASE).host);
/**
 * ScreenScraper's media links can carry the credentials of whoever asked (developer id and password, account name and password). A link like that must never be stored
 * (the database, the cache, an API answer): this takes them out, and ssSign puts them back at the moment a file is downloaded.
 */
export function ssClean(url) {
  try { const u = new URL(url); if (!isSsHost(u)) return url; for (const k of SS_SECRET_PARAMS) u.searchParams.delete(k); return u.toString(); } catch { return url; }
}
function ssSign(url) {
  try {
    const u = new URL(url); if (!isSsHost(u)) return url;
    u.searchParams.set('devid', cred('SS_DEV_ID') || ''); u.searchParams.set('devpassword', cred('SS_DEV_PASSWORD') || ''); u.searchParams.set('softname', 'game-sauce');
    u.searchParams.set('ssid', cred('SS_USER') || ''); u.searchParams.set('sspassword', cred('SS_PASSWORD') || '');
    return u.toString();
  } catch { return url; }
}

const SS_ASSET_TYPES = { cover: 'box-2D', back: 'box-2D-back', spine: 'box-2D-side', disc: 'support-2D', manual: 'manuel', logo: 'wheel', marquee: 'screenmarquee', fanart: 'fanart' };   // logo, marquee and fanart are for Library games (Big Screen)
/** Which region's picture to prefer for a game on a shelf (its own region first). */
function ssRegionOrder(region) {
  const r = String(region || '').toLowerCase();
  if (/ntsc-?u|\bus\b|usa|north america|canada/.test(r)) return ['us', 'wor', 'eu', 'jp'];
  if (/pal|europe|\beu\b|\buk\b|aus/.test(r)) return ['eu', 'wor', 'us', 'jp'];
  if (/ntsc-?j|japan|asia|\bjp\b/.test(r)) return ['jp', 'wor', 'us', 'eu'];
  return ['us', 'eu', 'wor', 'jp'];
}
const ssAuth = () => ({ softname: 'game-sauce', output: 'json', devid: cred('SS_DEV_ID'), devpassword: cred('SS_DEV_PASSWORD'), ssid: cred('SS_USER'), sspassword: cred('SS_PASSWORD') });

/**
 * What a failed ScreenScraper answer means, in plain English: null = the game is simply not there (it answers in French, "Rom/Iso/Dossier non trouvée"), otherwise a safe message.
 * The answer's own text is never passed on (it is French, and a login error can echo what was sent).
 */
function ssProblem(result) {
  const body = String(result.body || '');
  if (/quota|limite|max/i.test(body) && result.status !== 404) { ssQuota = { exceeded: true, message: 'daily allowance used up' }; return "ScreenScraper's allowance for this account is used up for today; try again later"; }
  if (result.status === 404 || /non trouv/i.test(body)) return null;
  if (result.status === 403 || /identifiants|login|connexion/i.test(body)) return 'ScreenScraper did not accept the login: check the account username (not the email address) and the developer ID and password';
  if (result.status === 429 || /trop|thread/i.test(body)) return 'ScreenScraper is busy (too many requests); try again in a moment';
  return `ScreenScraper answered ${result.status ? 'HTTP ' + result.status : result.error || 'with an error'}`;
}

/**
 * Find a game by its TITLE (a ROM file name is what jeuInfos' romnom wants, so a bare title does not match there): ScreenScraper's name search first, then the game's own page by id.
 * Only a result whose title is the same title (ignoring brackets, case and punctuation) is taken, so another game is never attached. Returns { game }, { game: null } for "not there"
 * or { error } (a safe message).
 */
async function ssGameByTitle(title, systemeid) {
  const want = gameTitleKey(title);
  if (!want || !systemeid) return { game: null, why: 'this platform has no ScreenScraper system number yet' };
  const search = new URLSearchParams({ ...ssAuth(), systemeid: String(systemeid), recherche: String(title) });
  const found = await ssThrottle(() => fetchJson(`${SS_API()}/jeuRecherche.php?${search}`));
  if (found.error) { const p = ssProblem(found); return p ? { error: p } : { game: null, why: `its search on system ${systemeid} found nothing for "${String(title).slice(0, 60)}"` }; }
  const hits = (found.data?.response?.jeux || []).filter((g) => g && g.id);
  const names = (g) => (g.noms || []).map((n) => gameTitleKey(n.text)).filter(Boolean);
  const hit = hits.find((g) => names(g).includes(want)) || (hits.length === 1 && names(hits[0]).some((n) => n.startsWith(want) || want.startsWith(n)) ? hits[0] : null);
  if (!hit) {
    const seen = hits.map((g) => (g.noms || [])[0]?.text).filter(Boolean).slice(0, 4);
    return { game: null, why: `its search on system ${systemeid} found no game titled "${String(title).slice(0, 60)}"${seen.length ? ` (it found: ${seen.join('; ')})` : ''}` };
  }
  const info = new URLSearchParams({ ...ssAuth(), systemeid: String(systemeid), gameid: String(hit.id) });
  const got = await ssThrottle(() => fetchJson(`${SS_API()}/jeuInfos.php?${info}`));
  if (got.error) { const p = ssProblem(got); return p ? { error: p } : { game: null, why: 'it has no page for that game' }; }
  if (got.data?.response?.ssuser) { const u = got.data.response.ssuser; ssQuota = { today: Number(u.requeststoday) || null, max: Number(u.maxrequestsperday) || null, threads: Number(u.maxthreads) || null }; }
  return { game: got.data?.response?.jeu || null };
}

const screenscraper = {
  id: 'screenscraper',
  label: 'ScreenScraper',
  docs: 'https://www.screenscraper.fr/membreinscription.php',
  // ScreenScraper always requires a developer id/password pair (issued free via
  // its forum), and the account login adds the account's own quota on top. All
  // four are required for the provider to count as configured.
  get enabled() {
    const dev = Boolean(cred('SS_DEV_ID') && cred('SS_DEV_PASSWORD'));
    const acct = Boolean(cred('SS_USER') && cred('SS_PASSWORD'));
    // Accidental whitespace in typed credentials is the common false 403, so
    // the check is on trimmed values.
    return Boolean(dev && acct);
  },
  get quota() {
    return ssQuota;
  },

  async lookup({ title, platform, hashes, filename }) {
    if (!this.enabled) return null;
    if (!platform.screenscraper_id) {
      return { error: `ScreenScraper has no system id for "${platform.slug}"` };
    }

    // MAME-style romsets: the zip NAME (e.g. sf2.zip) is the identifier; hashes
    // of the zip itself match nothing, so match on romnom only.
    const byName = ARCADE_NAME_MATCH.has(platform.slug) && filename;
    if (byName) hashes = null;
    const key = byName ? `ss-romnom:${platform.slug}:${String(filename).toLowerCase()}` : cacheKey('screenscraper', platform, hashes, title);
    const cached = cacheGet(key);
    if (cached) return { ...cached, cached: true };

    const titleOnly = !byName && !hashes?.crc32 && !hashes?.md5 && !hashes?.sha1;
    let game = null;
    if (titleOnly) {   // a bare title: found by name search, not by romnom (that wants a file name)
      const f = await ssGameByTitle(title, platform.screenscraper_id);
      if (f.error) return { error: f.error };
      game = f.game;
      if (!game) return { error: 'no match for this ROM on ScreenScraper' };
    } else {
    const params = new URLSearchParams({
      softname: 'game-sauce',
      output: 'json',
      devid: cred('SS_DEV_ID'),
      devpassword: cred('SS_DEV_PASSWORD'),
      systemeid: String(platform.screenscraper_id),
      romtype: 'rom',
      ssid: cred('SS_USER'),
      sspassword: cred('SS_PASSWORD')
    });
    // Hashes are far more reliable than names: pass every one we have.
    if (hashes?.crc32) params.set('crc', hashes.crc32);
    if (hashes?.md5) params.set('md5', hashes.md5);
    if (hashes?.sha1) params.set('sha1', hashes.sha1);
    if (byName) {
      params.set('romnom', filename);
    } else if (!hashes?.crc32 && !hashes?.md5 && !hashes?.sha1) {
      params.set('romnom', title);
    }

    const result = await ssThrottle(() =>
      fetchJson(`${SS_API()}/jeuInfos.php?${params}`)
    );

    if (result.error) {
      const body = result.body || '';
      if (/quota|limite|max/i.test(body)) ssQuota = { exceeded: true, message: body.slice(0, 200) };

      // ScreenScraper answers "Vérifier les identifiants utilisateurs" for a bad
      // login. Its API always requires developer credentials (devid/devpassword)
      // plus the account login, so a 403 on *every* call almost always means the
      // developer pair is missing/wrong (not the site password): check the dev
      // fields, then the account fields.
      if (result.status === 403) {
        const isLoginError = /identifiants|login|connexion/i.test(body);
        return {
          error: isLoginError
            ? 'ScreenScraper rejected the login (HTTP 403 — "check your login details". Your site password can be 100% correct and this still fails: the usual cause is the DEVELOPER ID/password half missing or wrong, not the site password. You need all four fields: devid + devpassword from a forum request, plus site username + password). The username is your ScreenScraper username (pseudo), not the email address you may log in to the website with.'
            : result.error,
          needsDeveloperCredentials: isLoginError
        };
      }
      return { error: result.error };
    }

    const data = result.data;
    if (data?.response?.ssuser) {
      const u = data.response.ssuser;
      ssQuota = {
        today: Number(u.requeststoday) || null,
        max: Number(u.maxrequestsperday) || null,
        threads: Number(u.maxthreads) || null
      };
    }

    game = data?.response?.jeu;
    if (!game) {
      const header = data?.header != null ? ` (api message: ${data.header})` : '';
      return { error: `no match for this ROM on ScreenScraper${header}` };
    }
    }

    const media = {
      box2d: ssMedia(game, 'box-2D'),
      box2dBack: ssMedia(game, 'box-2D-back'),
      screenshot: ssMedia(game, 'ss'),
      fanart: ssMedia(game, 'fanart'),
      wheel: ssMedia(game, 'wheel'),
      marquee: ssMedia(game, 'wheel-hd') || ssMedia(game, 'screenmarquee'),
      video: ssMedia(game, 'video'),
      videoNormalized: ssMedia(game, 'video-normalized'),
      manual: ssMedia(game, 'manuel')
    };

    const record = {
      title: pickLocalized(game.noms) || title,
      developer: pickLocalized(game.developpeur),
      publisher: pickLocalized(game.editeur),
      genre: game.genres?.map((g) => pickLocalized(g.noms)).filter(Boolean).join(', ') || null,
      release_year: Number((game.dates || []).find((d) => /us|wor|eu/i.test(d.region || ''))?.text?.slice(0, 4))
        || Number(game.dates?.[0]?.text?.slice(0, 4)) || null,
      players: Number(game.joueurs) || null,
      rating: game.note ? Number(game.note) / 20 : null,
      description: pickLocalized(game.synopsis),
      cover_url: media.box2d,
      media,
      source: 'screenscraper',
      source_id: game.id ? String(game.id) : null
    };

    cacheSet(key, 'screenscraper', record);
    return record;
  },

  /**
   * The video snap ScreenScraper has for a game, by its title and Library platform: null when it has none, or { url, signUrl, throttle } (the link carries no credential;
   * signUrl adds it when the file is downloaded, and the download waits its turn like every other ScreenScraper request). Throws a safe message on a service problem.
   */
  async videoFor({ title, platform: slug, force = false }) {
    if (!this.enabled) return null;
    const row = db.prepare('SELECT slug, screenscraper_id FROM platforms WHERE slug = ?').get(slug);
    if (!row?.screenscraper_id) return { none: 'this platform has no ScreenScraper system number yet' };
    const key = `ss-video2:${slug}:${gameTitleKey(title)}`;   // (an earlier build kept answers without their reason under another name: they are not used)
    let url = force ? undefined : cacheGet(key)?.url;   // Try again asks ScreenScraper afresh
    if (url === undefined) {
      const f = await ssGameByTitle(title, row.screenscraper_id);
      if (f.error) throw new Error(f.error);
      url = f.game ? (ssMedia(f.game, 'video-normalized') || ssMedia(f.game, 'video')) : null;
      const why = f.game ? 'it has the game but no video for it' : f.why;
      cacheSet(key, 'screenscraper', { url, why });   // a game with no video is remembered too, with the reason
      if (!url) return { none: why };
    }
    if (!url) return { none: cacheGet(key)?.why || 'it has no video for this game' };
    return { url, signUrl: ssSign, throttle: ssThrottle };
  },

  /**
   * Everything ScreenScraper keeps for a game that game-sauce can use: { urls: { cover, back, spine, disc, manual, video }, why } (a kind it has none of is left out; why says so
   * when it has nothing). The links carry no credential (ssSign adds them when a file is fetched). The answer is remembered; force asks afresh. Throws a safe message on a service problem.
   */
  async assetsFor({ title, platform: slug, region = '', force = false }) {
    if (!this.enabled) return null;
    const row = db.prepare('SELECT slug, screenscraper_id FROM platforms WHERE slug = ?').get(slug);
    if (!row?.screenscraper_id) return { urls: {}, why: 'this platform has no ScreenScraper system number yet' };
    const order = ssRegionOrder(region), key = `ss-assets2:${slug}:${gameTitleKey(title)}:${order[0]}`;
    let rec = force ? null : cacheGet(key);
    if (!rec) {
      const f = await ssGameByTitle(title, row.screenscraper_id);
      if (f.error) throw new Error(f.error);
      const urls = {};
      if (f.game) {
        for (const [kind, type] of Object.entries(SS_ASSET_TYPES)) { const u = ssMedia(f.game, type, order); if (u) urls[kind] = u; }
        const v = ssMedia(f.game, 'video-normalized', order) || ssMedia(f.game, 'video', order); if (v) urls.video = v;
      }
      rec = { urls, why: f.game ? (Object.keys(urls).length ? null : 'it has the game but none of these assets') : f.why };
      cacheSet(key, 'screenscraper', rec);
      // the video lookup shares what was just learned: one search serves both
      cacheSet(`ss-video2:${slug}:${gameTitleKey(title)}`, 'screenscraper', { url: urls.video || null, why: urls.video ? null : (rec.why || 'it has the game but no video for it') });
    }
    return rec;
  },

  /** One file from ScreenScraper (a picture or a manual): signed at this moment, waits its turn, and refuses anything over maxBytes. Throws a safe message. */
  async fetchFile(url, maxBytes) {
    const res = await ssThrottle(() => fetchRemote(ssSign(url), { maxBytes, timeoutMs: 60000 }));
    if (!res.ok) throw new Error(`ScreenScraper's file answered HTTP ${res.status}`);
    if (!res.body.length) throw new Error('the file was empty');
    return res.body;
  },

  /** Ask ScreenScraper how much of today's quota is left. */
  async accountInfo() {
    if (!this.enabled) return null;
    const params = new URLSearchParams({
      softname: 'game-sauce',
      output: 'json',
      devid: cred('SS_DEV_ID'),
      devpassword: cred('SS_DEV_PASSWORD'),
      ssid: cred('SS_USER'),
      sspassword: cred('SS_PASSWORD')
    });
    const result = await ssThrottle(() => fetchJson(`${SS_API()}/ssuserInfos.php?${params}`));
    const u = result.data?.response?.ssuser;
    if (!u) return { error: result.error || 'no user info' };   // never the raw answer: it can repeat what was sent
    ssQuota = {
      today: Number(u.requeststoday) || null,
      max: Number(u.maxrequestsperday) || null,
      threads: Number(u.maxthreads) || null
    };
    return ssQuota;
  },

  /** Enumerate systems the account can see; used to verify our id table. */
  async systemList() {
    if (!this.enabled) return null;
    const params = new URLSearchParams({
      softname: 'game-sauce',
      output: 'json',
      devid: cred('SS_DEV_ID'),
      devpassword: cred('SS_DEV_PASSWORD'),
      ssid: cred('SS_USER'),
      sspassword: cred('SS_PASSWORD')
    });
    const result = await ssThrottle(() => fetchJson(`${SS_API()}/systemesListe.php?${params}`));
    const systems = result.data?.response?.systemes;
    if (!Array.isArray(systems)) return null;
    return systems.map((s) => ({
      id: Number(s.id),
      name: systemName(s.noms) || `System ${s.id}`,
      short: s.nomcourt || null,
      extensions: s.extensions || null
    }));
  },

  /** Every system with its number, name and pictures in one request: [{ id, name, short, medias: [{ type, url, region }] }] or null. The links are cleaned of any credentials. */
  async systemCatalog() {
    if (!this.enabled) return null;
    const params = new URLSearchParams({ softname: 'game-sauce', output: 'json', devid: cred('SS_DEV_ID'), devpassword: cred('SS_DEV_PASSWORD'), ssid: cred('SS_USER'), sspassword: cred('SS_PASSWORD') });
    const result = await ssThrottle(() => fetchJson(`${SS_API()}/systemesListe.php?${params}`));
    const systems = result.data?.response?.systemes;
    if (!Array.isArray(systems)) return null;
    return systems.map((s) => ({
      id: Number(s.id), name: systemName(s.noms) || `System ${s.id}`, short: s.nomcourt || null,
      medias: (Array.isArray(s.medias) ? s.medias : []).filter((m) => m && m.type && m.url).map((m) => ({ type: String(m.type), url: ssClean(m.url), region: String(m.region || '') }))
    }));
  },

  /** The systems with their pictures (logos and so on), for platform art. [{ id, medias: [{ type, url, region }] }] or null. The links are cleaned of any credentials. */
  async systemArt() {
    if (!this.enabled) return null;
    const params = new URLSearchParams({ softname: 'game-sauce', output: 'json', devid: cred('SS_DEV_ID'), devpassword: cred('SS_DEV_PASSWORD'), ssid: cred('SS_USER'), sspassword: cred('SS_PASSWORD') });
    const result = await ssThrottle(() => fetchJson(`${SS_API()}/systemesListe.php?${params}`));
    const systems = result.data?.response?.systemes;
    if (!Array.isArray(systems)) return null;
    return systems.map((s) => ({ id: Number(s.id), medias: (Array.isArray(s.medias) ? s.medias : []).filter((m) => m && m.type && m.url).map((m) => ({ type: String(m.type), url: ssClean(m.url), region: String(m.region || '') })) }));
  }
};

/* ─────────────────────── TheGamesDB ─────────────────────── */

/** TheGamesDB's own list of consoles: [{ id, name, alias }]. Used to check and fill in our platform ids. */
async function tgdbPlatformList() {
  const result = await fetchJson(`https://api.thegamesdb.net/v1/Platforms?apikey=${encodeURIComponent(cred('TGDB_API_KEY'))}`);
  if (result.error) return { error: result.error };
  const raw = result.data?.data?.platforms;
  if (!raw || typeof raw !== 'object') return { error: 'TheGamesDB sent no platform list' };
  return { list: Object.values(raw).map((x) => ({ id: Number(x.id), name: String(x.name || ''), alias: x.alias || null })).filter((x) => Number.isFinite(x.id) && x.name) };
}

// Query variants for name search, most specific first. Filenames carry region
// tags, revisions and disc numbers that providers don't index, so the first
// query often misses while a stripped one hits. Each lookup tries them in
// order and stops at the first hit — the cached key stays the *original*
// query so a later manual search isn't polluted by a fallback.
/** "Game [Disc 1]", "Game (Disc 2 of 3)", "Game - Disc 1", "Game [CD2]" -> "Game": which disc you hold is not part of the game's name. */
export function stripDiscTags(title) {
  return String(title || '')
    .replace(/\s*[\[(]\s*(?:disc|disk|cd|dvd|side|tape|part)\s*[a-z0-9]+(?:\s*(?:of|\/)\s*\d+)?\s*[\])]/gi, ' ')
    .replace(/\s*[-–,:]\s*(?:disc|disk|cd|side|tape)\s*[a-z0-9]+(?:\s*of\s*\d+)?\s*$/i, '')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ') // leftover [tags] ([!], [USA], [b1]...) are never part of a title
    .replace(/\s+/g, ' ').trim();
}

export function titleVariants(title) {
  const base = stripDiscTags(title) || String(title || '').trim();
  if (!base) return [];
  const out = [base];
  const push = (t) => {
    const s = t.replace(/\s+/g, ' ').trim().replace(/[\s\-–—:;,.]+$/, '').trim();
    if (s && s.length >= 2 && !out.includes(s)) out.push(s);
  };
  // "Name (USA, Europe) (Rev 1)" -> "Name"
  push(base.replace(/\s*\([^)]*\)\s*/g, ' '));
  // "Name - Disc 2", "Name, Disc 1", "Name Disc 1 (USA)" -> "Name"
  push(base.replace(/\s*[(\-–,]\s*(disc|disk|tape|side|part)\s*[a-z0-9]*\s*[)\]]?\s*$/i, ''));
  push(base.replace(/\s+(disc|disk|tape|side|part)\s*[a-z0-9]+\s*(\([^)]*\))?\s*$/i, ''));
  // Trailing region word without brackets: "Name USA", "Name Europe"
  push(base.replace(/\s*\b(USA|Europe|Japan|World|EUR|JPN|AUS|UK|Germany|France|Italy|Spain)\b\s*(\([^)]*\))?\s*$/i, ''));
  // Trailing revision / version: "Name Rev A", "Name v1.2", "Name r1"
  push(base.replace(/\s*\b(rev\s*[a-z0-9]+|r\d+|v\d+(\.\d+)*)\s*(\([^)]*\))?\s*$/i, ''));
  // Subtitles / alternates: "Ace Driver: Racing Evolution" -> "Ace Driver",
  // "Name / Other Name" -> "Name". Safe only because arcade lookups (below) verify
  // the hit's title against the query before accepting it.
  {
    const bare = base.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
    for (const sep of [/\s*:\s+/, /\s+\/\s+/, /\s+-\s+/]) {
      const left = bare.split(sep)[0];
      if (left && left !== bare && left.length >= 3) push(left);
    }
    // "Puzzle Bobble / Bust-A-Move": the part after a slash is the same game's other name (often the one a database uses).
    for (const alt of bare.split(/\s+\/\s+/).slice(1)) {
      if (alt && alt.length >= 3) push(alt);
    }
    push(bare.replace(/&/g, 'and'));
    push(bare.replace(/['’`]/g, ''));
  }
  // Strip parentheticals one at a time from the right for stacked tags:
  // "Name (En) (Rev A)" -> "Name (En)" -> "Name"
  let cur = base;
  for (let i = 0; i < 3; i++) {
    const next = cur.replace(/\s*\([^()]*\)\s*$/, '').trim();
    if (!next || next === cur || next.length < 2) break;
    push(next);
    cur = next;
  }
  return out;
}

/** Arcade (romset) lookups must not accept a loose hit: "sf2"-style wrong covers came
 *  from taking items[0]. Accept a hit only when its title matches the query
 *  (normalised: case, punctuation, "&"/"and"), and only if it has art — otherwise
 *  fall through to the next variant / provider. */
const normTitle = (t) => String(t || '').toLowerCase().replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
// The same words in a different order ("2020 Super Baseball" / "Super Baseball 2020"): identical once the words are sorted.
// Needs at least two words and some length, so a lone word never matches by accident.
const wordKey = (t) => {
  const words = String(t || '').toLowerCase().replace(/&/g, ' and ').replace(/^the\s+/, '').split(/[^a-z0-9]+/).filter(Boolean);
  return words.length >= 2 ? words.slice().sort().join(' ') : null;
};
// Roman numerals count as digits ("Crossed Swords II" = "Crossed Swords 2"). X is left alone: "Mega Man X" is not "Mega Man 10".
const ROMAN = { ii: 2, iii: 3, iv: 4, vi: 6, vii: 7, viii: 8, ix: 9, v: 5 };
const romanToDigits = (t) => String(t || '').toLowerCase().replace(/\b(viii|vii|iii|ii|iv|vi|ix|v)\b/g, (m) => String(ROMAN[m]));
/**
 * Choose the provider's hit that really is this game. Best first: the exact title; the same title with roman numerals
 * read as digits; the same words in another order; a longer/shorter title that starts the same way (a subtitle).
 * An exact title always beats a looser one, and when several are equally good the one released in the year we
 * already know (from the names CSV) wins. A hit must have cover art to be chosen.
 */
export function pickArcadeHit(items, q, year = null) {
  const nq = normTitle(q);
  if (nq.length < 3) return null;
  const nqNum = normTitle(romanToDigits(q));
  const wq = wordKey(romanToDigits(q));
  const tierOf = (i) => {
    const n = normTitle(i.title);
    if (n === nq) return 0;
    if (normTitle(romanToDigits(i.title)) === nqNum) return 1;
    if (wq && wq.length >= 8 && wordKey(romanToDigits(i.title)) === wq) return 2;
    if (nq.length >= 5 && (n.startsWith(nq) || nq.startsWith(n)) && n.length >= 5) return 3;
    return -1;
  };
  const scored = (items || []).map((i) => ({ i, tier: tierOf(i) })).filter((x) => x.tier >= 0);
  if (!scored.length) return null;
  const best = Math.min(...scored.map((x) => x.tier));
  // Same title found but without art: say no match rather than settle for a looser title that has art.
  const pool = scored.filter((x) => (best <= 2 ? x.tier <= 2 : true) && x.i.cover_url);
  if (!pool.length) return null;
  const top = Math.min(...pool.map((x) => x.tier));
  const same = pool.filter((x) => x.tier === top);
  const y = Number(year) || null;
  if (y) same.sort((a, b) => Math.abs((a.i.release_year || 9999) - y) - Math.abs((b.i.release_year || 9999) - y));
  return same[0].i;
}

/* ───────── is a web provider's hit this game? (consoles and computers; arcade has its own rule above) ───────── */

const withoutTags = (t) => String(t || '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
/** The words of a title: no capitals, accents, apostrophes or punctuation, no leading "the", and roman numerals as digits. */
const titleWords = (t) => romanToDigits(String(t || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’`]/g, ''))
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '').split(' ').filter(Boolean);
const sameKey = (t) => titleWords(withoutTags(t)).join('');
/** Words that name an edition of the same game. */
const EDITION = /^(?:(?:the|edition|game of the year|game of year|goty|definitive|complete|deluxe|ultimate|gold|platinum|special|limited|collectors|anniversary|launch|day one|day 1|standard|premium|royal|directors cut|legendary|enhanced|remastered|hd)(?: |$))+$/;
const isEdition = (words) => words.length > 0 && EDITION.test(words.join(' '));

/**
 * How well a hit's title is the wanted one: 0 the same title; 1 the same but for an edition name on either; 2 the wanted title with a subtitle added
 * after a colon or dash; null another game. A number after the title is a sequel, never a match, and the wanted title never loses its own subtitle.
 */
function titleGrade(hit, want) {
  const a = titleWords(withoutTags(hit)), b = titleWords(withoutTags(want));
  if (!a.length || !b.length) return null;
  if (a.join('') === b.join('')) return 0;
  const [short, long] = a.length > b.length ? [b, a] : [a, b];
  const startsWith = short.every((w, i) => long[i] === w);
  const extra = long.slice(short.length);
  if (startsWith && isEdition(extra)) return 1;
  if (a.length <= b.length) return null;
  const parts = withoutTags(hit).split(/\s*:\s*|\s+[-–—]\s+/);
  for (let i = 1; i < parts.length; i++) {
    if (sameKey(parts.slice(0, i).join(' ')) !== b.join('')) continue;
    return /^\d/.test(titleWords(parts[i])[0] || '') ? null : 2;
  }
  return null;
}

/**
 * Choose the web provider's hit that really is the game with this title, or none: providers hand back their best guess, so the first hit is not
 * taken on trust ("Destroy All Humans! 2" ahead of "Destroy All Humans!", or another game altogether). The same title beats another edition, which
 * beats an added subtitle; among equals one with art, then the known year. When only subtitles match and they name different games, none is chosen
 * unless the year settles it. A person can still pick any hit under Identify.
 */
export function pickBestHit(items, title, year = null) {
  const wants = launchboxVariants(title);   // the title and the other ways of writing the same one (never cut short)
  const graded = (items || []).map((i) => ({ i, grade: Math.min(...wants.map((w) => titleGrade(i.title, w) ?? 9)) })).filter((x) => x.grade < 9);
  if (!graded.length) return null;
  const best = Math.min(...graded.map((x) => x.grade));
  let pool = graded.filter((x) => x.grade === best).map((x) => x.i);
  const y = Number(year) || null;
  if (best === 2 && new Set(pool.map((i) => sameKey(i.title))).size > 1) {
    pool = y ? pool.filter((i) => i.release_year === y) : [];
    if (new Set(pool.map((i) => sameKey(i.title))).size !== 1) return null;
  }
  return [...pool].sort((a, b) =>
    (b.cover_url ? 1 : 0) - (a.cover_url ? 1 : 0)
    || (y ? Math.abs((a.release_year || 9999) - y) - Math.abs((b.release_year || 9999) - y) : 0))[0];
}

/** Searches that came back with games, none of them this one, before a lookup stops asking: each one spends the account's allowance. */
const MAX_MISSED_SEARCHES = 2;

const tgdbGet = (path) => fetchJson(`https://api.thegamesdb.net/v1/${path}${path.includes('?') ? '&' : '?'}apikey=${encodeURIComponent(cred('TGDB_API_KEY'))}`);

const thegamesdb = {
  id: 'thegamesdb',
  label: 'TheGamesDB',
  docs: 'https://thegamesdb.net/',
  get enabled() {
    return Boolean(cred('TGDB_API_KEY'));
  },
  async platformList() { return this.enabled ? tgdbPlatformList() : null; },
  async lookup({ title, platform, hashes, year }) {
    if (!this.enabled) return null;

    // "-v2": answers kept before hits were checked against the title are not used again
    const key = cacheKey('thegamesdb-v2', platform, hashes, title);
    const cached = cacheGet(key);
    if (cached) return { ...cached, cached: true };

    // v1/ByGameName returns only the stub fields (id, title, date, platform…).
    // overview/boxart/genres/players only appear if explicitly requested via
    // `fields`, and box art only arrives when `include=boxart` is set — without
    // both params the response has no art at all, which is why lookups used to
    // "match" games but never produce covers.
    //
    // Name queries are strict: try the full title, then progressively stripped
    // variants (region tags, disc numbers, revisions). First hit wins and the
    // winning query is reported so the UI can show what actually matched.
    let lastError = null, missed = 0;
    const strict = ARCADE_NAME_MATCH.has(platform.slug);
    for (const q of titleVariants(title)) {
      const hits = await this.search(q, platform);
      if (hits.error) { lastError = hits.error; continue; }
      if (!hits.items?.length) continue;
      // a hit that says it is for another console is never taken
      const here = strict || !platform.tgdb_id ? hits.items : hits.items.filter((i) => i.platform_id == null || Number(i.platform_id) === Number(platform.tgdb_id));
      // a shortened search only finds candidates: they must still be the whole title
      const pick = strict ? pickArcadeHit(here, q, year) : pickBestHit(here, title, year);
      if (!pick) { if (!strict && ++missed >= MAX_MISSED_SEARCHES) break; continue; }
      const record = { ...pick, media: { box2d: pick.cover_url }, matched_query: q };
      cacheSet(key, 'thegamesdb', record);
      return record;
    }
    if (lastError) return { error: lastError };
    return null;
  },

  /**
   * Name search returning a ranked candidate list for manual matching.
   * Each item carries everything needed to preview and apply it in one step:
   * normalised fields, cover + art flag, TheGamesDB id, and the exact game row
   * (restricted to safe fields) so the UI can show year/platform/coverage.
   * Capped at 10: the API paginates, but a human picks from the first screen.
   */
  async search(query, platform = {}) {
    if (!this.enabled) return { error: 'TheGamesDB API key is required', items: [] };
    const q = String(query || '').trim();
    if (!q) return { error: 'Empty search query', items: [] };

    const params = new URLSearchParams({
      apikey: cred('TGDB_API_KEY'),
      name: q,
      fields: 'players,publishers,genres,overview,rating',
      include: 'boxart'
    });
    if (platform.tgdb_id) params.set('filter[platform]', String(platform.tgdb_id));

    const result = await fetchJson(`https://api.thegamesdb.net/v1/Games/ByGameName?${params}`);
    if (result.error) return { error: result.error, items: [] };

    const games = result.data?.data?.games || [];
    const base = result.data?.include?.boxart?.base_url?.original;
    const artData = result.data?.include?.boxart?.data || {};

    const named = await tgdbNamer(games.slice(0, 10), tgdbGet);   // genres and publishers arrive as id numbers
    const items = games.slice(0, 10).map((game) => {
      const artFor = artData[String(game.id)];
      const artRows = Array.isArray(artFor) ? artFor : artFor ? [artFor] : [];
      const front = artRows.find((a) => a?.side === 'front' && a?.filename) || artRows.find((a) => a?.filename);

      const { genre, publisher } = named(game);

      return {
        title: game.game_title || q,
        developer: null,
        publisher,
        genre,
        release_year: Number(game.release_date?.slice(0, 4)) || null,
        players: game.players ? Number(game.players) || null : null,
        rating: null,   // TheGamesDB has no score: its "rating" is an ESRB age rating, as text ("T - Teen")
        age_ratings: [ratingItem('esrb', game.rating, 'thegamesdb')].filter(Boolean),
        description: game.overview || null,
        cover_url: base && front ? `${base}${front.filename}` : null,
        has_cover: Boolean(base && front),
        platform_id: game.platform ?? null,
        game_id: game.id ? String(game.id) : null,
        source: 'thegamesdb'
      };
    });

    return { items };
  }
};

/* ─────────────────────── IGDB (Twitch) ─────────────────────── */

// IGDB is the metadata-heavyweight fallback: huge catalogue, strong on modern
// systems where TheGamesDB/DAT coverage is weakest. Auth is OAuth2 client
// credentials against Twitch: POST id.twitch.tv/oauth2/token with the app's
// Client ID + Secret, cache the bearer token until near expiry, then call
// api.igdb.com/v4/games with a tiny Apicalypse query. No user login involved.
let igdbToken = null; // { access_token, expires_at }

async function igdbTokenValid() {
  if (igdbToken && Date.now() < igdbToken.expires_at - 60_000) return igdbToken.access_token;
  igdbToken = null;

  const id = cred('IGDB_CLIENT_ID');
  const secret = cred('IGDB_CLIENT_SECRET');
  if (!id || !secret) return null;

  const body = new URLSearchParams({
    client_id: id,
    client_secret: secret,
    grant_type: 'client_credentials'
  });
  const res = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  }).catch(() => null);
  if (!res || !res.ok) return null;

  const data = await res.json().catch(() => null);
  if (!data?.access_token) return null;
  igdbToken = {
    access_token: data.access_token,
    expires_at: Date.now() + Number(data.expires_in || 3600) * 1000
  };
  return igdbToken.access_token;
}

async function igdbFetch(path, apicalypse) {
  const token = await igdbTokenValid();
  if (!token) return { error: 'IGDB Client ID/secret rejected by Twitch (check both values)' };
  return fetchJson(`https://api.igdb.com/v4/${path}`, {
    method: 'POST',
    body: apicalypse,
    headers: {
      'Client-ID': cred('IGDB_CLIENT_ID'),
      Authorization: `Bearer ${token}`,
      'Content-Type': 'text/plain'
    }
  });
}

// IGDB artwork lives on images.igdb.com; size suffixes pick the rendition.
// t_cover_big (264x352) is the right tile size; t_1080p for the detail view.
const igdbImg = (url, size = 't_cover_big') => {
  if (!url) return null;
  if (url.startsWith('//')) return `https:${url.replace(/t_thumb\b/, size)}`;
  return url;
};

// Minimal slug map for the platforms people actually scan. IGDB identifies
// platforms by id; unknown slugs simply search unfiltered rather than failing.
const IGDB_PLATFORMS = {
  nes: 18, snes: 19, n64: 4, gamecube: 21, wii: 5, wiiu: 41,
  switch: 130, gb: 33, gbc: 22, gba: 24, nds: 20, '3ds': 37,
  virtualboy: 87, ps1: 7, ps2: 8, ps3: 9, ps4: 48, ps5: 167,
  psp: 38, psvita: 39, xbox: 11, xbox360: 12, xbla: 12, xboxone: 49,
  xboxseries: 169, genesis: 29, mastersystem: 64, gamegear: 67,
  saturn: 32, dreamcast: 23, atari2600: 59, lynx: 61, jaguar: 62,
  turbografx16: 86, dos: 13,
  pc: '6,14,3',   // Windows, Mac and Linux
  // Arcade systems. (Neo Geo used to map to 24, which is Game Boy Advance: every Neo Geo lookup searched GBA games.)
  // IGDB files Neo Geo games under Arcade (52), Neo Geo MVS (79) and Neo Geo AES (80) alike, so search all three.
  arcade: '52', mame: '52', fba: '52', cps1: '52', cps2: '52', cps3: '52', naomi: '52', atomiswave: '52', coinop: '52',
  neogeo: '52,79,80,136' // + Neo Geo CD (some games, like Crossed Swords II, exist only there)
};

/** Platforms whose IGDB number is asked of IGDB by name (and kept) rather than written here. */
const IGDB_BY_NAME = { switch2: 'Nintendo Switch 2' };
async function igdbPlatformId(slug) {
  if (IGDB_PLATFORMS[slug] || !IGDB_BY_NAME[slug]) return IGDB_PLATFORMS[slug] || null;
  const key = `igdb-platform:${slug}`;
  const kept = cacheGet(key);
  if (kept?.id) return kept.id;
  const result = await igdbFetch('platforms', `fields id; where name = "${IGDB_BY_NAME[slug]}"; limit 1;`);
  const id = Number(result?.data?.[0]?.id) || null;
  if (id) cacheSet(key, 'igdb', { id });
  return id;
}

const igdb = {
  id: 'igdb',
  label: 'IGDB',
  docs: 'https://api-docs.igdb.com/#getting-started',
  get enabled() {
    return Boolean(cred('IGDB_CLIENT_ID') && cred('IGDB_CLIENT_SECRET'));
  },
  async lookup({ title, platform, hashes, year }) {
    if (!this.enabled) return null;
    const strict = ARCADE_NAME_MATCH.has(platform.slug);
    const key = cacheKey(strict ? 'igdb' : 'igdb-v2', platform, hashes, title);
    const cached = cacheGet(key);
    if (cached) return { ...cached, cached: true };
    // a platform whose IGDB number cannot be found out is not matched by itself: the search could not be held to it
    if (IGDB_BY_NAME[platform.slug] && !(await igdbPlatformId(platform.slug))) return null;

    let lastError = null, missed = 0;
    for (const q of titleVariants(title)) {
      const hits = await this.search(q, platform);
      if (hits.error) { lastError = hits.error; continue; }
      if (!hits.items?.length) continue;
      const pick = strict ? pickArcadeHit(hits.items, q, year) : pickBestHit(hits.items, title, year);
      if (!pick) { if (!strict && ++missed >= MAX_MISSED_SEARCHES) break; continue; }
      const record = { ...pick, media: pick.media || { box2d: pick.cover_url }, matched_query: q };
      cacheSet(key, 'igdb', record);
      return record;
    }
    if (lastError) return { error: lastError };
    return null;
  },
  /**
   * Name search returning ranked candidates for manual matching. Same shape
   * contract as thegamesdb.search so the UI can mix both providers' rows.
   * Tries the full title then stripped variants (region tags, disc numbers);
   * the lookup() path leans on this loop, while manual search passes the
   * user's already-clean query and typically hits on the first try.
   */
  async search(query, platform = {}) {
    if (!this.enabled) return { error: 'IGDB Client ID/secret required', items: [] };
    const variants = titleVariants(query);
    if (!variants.length) return { error: 'Empty search query', items: [] };

    const plat = await igdbPlatformId(platform.slug);
    let games = [];
    let usedQuery = variants[0];
    for (const safe of variants) {
      const apicalypse = `search "${safe}"; fields name,summary,first_release_date,rating,cover.url,artworks.url,screenshots.url,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,genres.name,game_modes.name,platforms.slug,age_ratings.organization.name,age_ratings.rating_category.rating; limit 10;${plat ? ` where platforms = (${plat});` : ''}`;

      const result = await igdbFetch('games', apicalypse);
      if (result.error) return { error: result.error, items: [] };
      if (Array.isArray(result.data) && result.data.length) {
        games = result.data;
        usedQuery = safe;
        break;
      }
    }
    const items = games.slice(0, 10).map((g) => {
      const year = g.first_release_date
        ? new Date(Number(g.first_release_date) * 1000).getUTCFullYear() || null
        : null;
      const companies = Array.isArray(g.involved_companies) ? g.involved_companies : [];
      const dev = companies.find((c) => c.developer)?.company?.name || null;
      const pub = companies.find((c) => c.publisher)?.company?.name
        || companies.find((c) => !c.developer)?.company?.name || null;
      const genres = Array.isArray(g.genres)
        ? g.genres.map((x) => x?.name).filter(Boolean).join(', ') || null
        : null;
      const cover = g.cover?.url ? igdbImg(g.cover.url) : null;
      const shots = [
        ...(Array.isArray(g.artworks) ? g.artworks : []),
        ...(Array.isArray(g.screenshots) ? g.screenshots : [])
      ].map((m) => m?.url).filter(Boolean).slice(0, 4).map((u) => igdbImg(u, 't_1080p'));

      return {
        title: g.name || usedQuery,
        developer: dev,
        publisher: pub,
        genre: genres,
        release_year: year,
        players: null,
        rating: g.rating ? Math.round((Number(g.rating) / 20) * 10) / 10 : null,
        description: g.summary || null,
        age_ratings: (Array.isArray(g.age_ratings) ? g.age_ratings : []).map((a) => ratingItem(a?.organization?.name, a?.rating_category?.rating, 'igdb')).filter(Boolean),
        cover_url: cover,
        has_cover: Boolean(cover),
        media: { box2d: cover, ...(shots[0] ? { screenshot: shots[0] } : {}) },
        platform_id: platform.slug || null,
        game_id: g.id ? String(g.id) : null,
        source: 'igdb',
        matched_query: usedQuery
      };
    });

    return { items };
  }
};

/** Does IGDB know this platform? An age rating is only asked for when the search can be held to the game's own platform. */
export const igdbKnowsPlatform = (slug) => Boolean(IGDB_PLATFORMS[slug]);

/* ─────────────────────── LaunchBox (local database) ─────────────────────── */

/**
 * Names to try against LaunchBox, in order. Unlike the web providers this lookup is EXACT, so a variant must be the
 * same game: region tags, disc numbers, revisions and an "A / B" alternate name are fine; cutting a subtitle off
 * ("Ratchet & Clank: Size Matters" -> "Ratchet & Clank") is not, because that is a different game.
 */
export function launchboxVariants(title) {
  const base = stripDiscTags(title) || String(title || '').trim();
  if (!base) return [];
  const out = [];
  const push = (t) => { const s = String(t || '').replace(/\s+/g, ' ').trim().replace(/[\s\-–—:;,.]+$/, '').trim(); if (s.length >= 2 && !out.includes(s)) out.push(s); };
  push(base);
  const bare = base.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  push(bare);
  push(bare.replace(/\s*\b(USA|Europe|Japan|World|EUR|JPN|AUS|UK)\b\s*$/i, ''));
  push(bare.replace(/\s*\b(rev\s*[a-z0-9]+|r\d+|v\d+(\.\d+)*)\s*$/i, ''));
  for (const alt of bare.split(/\s+\/\s+/)) push(alt); // "Puzzle Bobble / Bust-A-Move": either name
  return out;
}

const launchbox = {
  id: 'launchbox',
  label: 'LaunchBox',
  docs: 'https://gamesdb.launchbox-app.com/',
  get enabled() { return launchboxReady(); },
  async lookup({ title, platform, year }) {
    if (!this.enabled) return null;
    return launchboxFind(launchboxVariants(title), platform.slug, year);
  },
  async search(query, platform = {}) { return launchboxSearch(query, platform.slug || null); }
};

/* ─────────────────────── SteamGridDB (art fallback) ─────────────────────── */

// Art-only provider: no metadata, just images. Used ONLY as a cover fallback —
// never as a title/genre source — when a metadata match has no art of its own.
// Free key from the user's own SteamGridDB profile; grids are community uploads.
const steamgriddb = {
  id: 'steamgriddb',
  label: 'SteamGridDB',
  docs: 'https://www.steamgriddb.com/profile/preferences/api',
  get enabled() {
    return Boolean(cred('SGDB_API_KEY'));
  },
  // Not a metadata source: lookup always yields nothing so enrich() skips it.
  async lookup() { return null; },
  async search() { return { error: 'SteamGridDB is art-only — no title search', items: [] }; },
  /**
   * Best-effort cover for an already-identified game. Returns a direct image
   * URL or null; never throws, never caches misses as records.
   */
  async coverFor(title) {
    if (!this.enabled) return null;
    const q = String(title || '').trim();
    if (!q) return null;
    try {
      const searchRes = await fetchJson(
        `https://www.steamgriddb.com/api/v2/search/autocomplete/${encodeURIComponent(q)}`,
        { headers: { Authorization: `Bearer ${cred('SGDB_API_KEY')}` } }
      );
      const game = searchRes.data?.data?.[0];
      if (!game?.id) return null;
      const gridsRes = await fetchJson(
        `https://www.steamgriddb.com/api/v2/grids/game/${game.id}?dimensions=600x900&limit=1`,
        { headers: { Authorization: `Bearer ${cred('SGDB_API_KEY')}` } }
      );
      const grid = gridsRes.data?.data?.[0];
      return grid?.url || null;
    } catch {
      return null;
    }
  }
};

const PROVIDERS = [screenscraper, thegamesdb, igdb, launchbox, steamgriddb, emumovies];

export function providerStatus() {
  return PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    enabled: p.enabled,
    docs: p.docs,
    quota: p.id === 'screenscraper' ? ssQuota : null
  }));
}

/** Romset platforms matched by zip filename (romnom). For these only
 *  ScreenScraper participates: TheGamesDB/IGDB/SteamGridDB search by TITLE, and a
 *  short name like "sf2" matches the wrong games (duplicate covers). */
// Platforms where the file is a romset zip: a hit must really be that game (strict title match), IGDB is tried
// before TheGamesDB, and a lookup only runs once the title is trusted (from a name list or a names CSV).
export const ARCADE_NAME_MATCH = new Set(['mame', 'neogeo', 'cps1', 'cps2', 'cps3', 'naomi', 'atomiswave', 'fba', 'arcade', 'coinop']);

/** A provider that is simply out of allowance or unreachable right now (monthly limit, rate limit, timeout). */
const isUnavailable = (msg) => /HTTP 429|HTTP 5\d\d|allowance|quota|rate limit|too many|timeout/i.test(String(msg || ''));

export async function enrich({ title, platform, hashes, filename, titleTrusted = false, year = null }) {
  const errors = [];
  let answered = false; // at least one provider answered cleanly (a hit OR a real "no such game")
  let best = null;

  // Arcade romsets: IGDB goes before TheGamesDB (whose monthly quota runs out on big sets).
  // Consoles: the local LaunchBox database goes FIRST. It only answers when a name matches exactly, whereas the web
  // providers hand back their best guess ("Micro Machines" -> "Micro Machines V4"), so a guess must never get in first.
  const order = ARCADE_NAME_MATCH.has(platform.slug) ? [screenscraper, igdb, thegamesdb, launchbox, steamgriddb] : [launchbox, ...PROVIDERS.filter((p) => p !== launchbox)];
  for (const provider of order) {
    if (!provider.enabled) continue;
    // steamgriddb is art-only: it never participates in metadata matching.
    if (provider.id === 'steamgriddb' || provider.id === 'emumovies') continue;
    // Title search is only safe once the title is real (from the MAME name list).
    if (ARCADE_NAME_MATCH.has(platform.slug) && !titleTrusted && provider.id !== 'screenscraper') continue;
    // Romset zips: the zip's own hashes mean nothing to title providers, and an earlier
    // wrong match is cached under that SHA1 — key the lookup on the real title instead.
    const lookupHashes = ARCADE_NAME_MATCH.has(platform.slug) && provider.id !== 'screenscraper' ? null : hashes;
    const result = await provider.lookup({ title, platform, hashes: lookupHashes, filename, year });
    if (result?.error) { errors.push({ provider: provider.id, message: result.error }); continue; }
    answered = true;
    if (result) {
      if (!best) best = result;
      // A hit WITH a cover wins outright; a bare metadata hit is kept as a
      // fallback while later providers are tried for art.
      if (result.cover_url || result.media?.box2d) { best = result; break; }
    }
  }

  // Cover fallback: if the winning metadata has no art, ask SteamGridDB for
  // just an image and attach it without touching any text fields. 404s and
  // misses are silent — a missing cover is not an enrichment failure.
  if (best && !best.cover_url && !best.media?.box2d && (titleTrusted || !ARCADE_NAME_MATCH.has(platform.slug))) {
    try {
      const art = await steamgriddb.coverFor(best.title || title);
      if (art) {
        best = { ...best, cover_url: art, media: { ...(best.media || {}), box2d: art }, cover_source: 'steamgriddb' };
      }
    } catch { /* art fallback must never fail enrichment */ }
  }

  if (best) return best;
  // One provider being out of allowance is not a failure of the lookup when another provider answered:
  // "IGDB has no such game" must not be reported as "TheGamesDB is over quota".
  const real = errors.filter((e) => !(answered && isUnavailable(e.message)));
  return real.length ? { error: real.map((e) => `${e.provider}: ${e.message}`).join('; ') } : null;
}

// ScreenScraper is the first place a video is looked for (it works with the account already set up); EmuMovies fills what it lacks.
registerVideoSource({ id: 'screenscraper', label: 'ScreenScraper', enabled: () => screenscraper.enabled, find: ({ title, platform, force }) => screenscraper.videoFor({ title, platform, force }) });

/** Put names where genres or publishers were saved as TheGamesDB's id numbers (run when the server starts; it asks only when there are some). */
export const repairTgdbNumbers = () => repairNumberNames(thegamesdb.enabled ? tgdbGet : null);

export { screenscraper, thegamesdb, igdb, launchbox, steamgriddb, emumovies, PROVIDERS };
