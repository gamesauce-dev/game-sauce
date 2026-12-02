// Physical: the games on a person's shelf (boxed discs and cartridges) that have no ROM file behind them, so the Library cannot hold them.
// Each person has their own list. A game is filed under a Library platform (so the same platform chips work), and its details and cover come
// from the same providers the Library uses: found automatically in the background, or picked by hand in the details window.
import fs from 'node:fs';
import path from 'node:path';
import db from '../db.js';
import { enrich, cacheMedia, launchbox } from './providers.js';
import { launchboxStatus } from './launchbox.js';
import { decodeEntities, sortTitle } from './metadata.js';
import { platformFor, CONSOLE_PLATFORMS, countryFor, removeConsoleGame, startDetailsJob, digitalHolds } from './consoles.js';
import { CURRENCIES, defaultCurrency, cleanText, purchaseSources } from './purchase.js';
import { knownOs, readOs } from './pcos.js';
import { titleIdentity, placeTitle, matchKey } from './titleid.js';
import { CONDITIONS, parseDetails, isComplete, baseKey, identityOf, knownRegion, missingParts, valueDate } from './physicalfields.js';
import { saveManual, deleteManualFile, cleanManualLink, manualType } from './manuals.js';
import { saveCover, dropCustomCover } from './storage.js';
import { isBlockedFile, noteShared } from './artmoderation.js';
import { sniffImage, MAX_COVER_BYTES } from './coverzip.js';

/** { w, h } in pixels of a JPEG, PNG or WebP file, read from its header (null when it cannot be read). */
export function imageSize(file) {
  let b;
  try { const fd = fs.openSync(file, 'r'); try { b = Buffer.alloc(262144); b = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); } } catch { return null; }
  let w = 0, h = 0;
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) { w = b.readUInt32BE(16); h = b.readUInt32BE(20); }
  else if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { h = b.readUInt16BE(i + 5); w = b.readUInt16BE(i + 7); break; }
      i += 2 + b.readUInt16BE(i + 2);
    }
  } else if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const t = b.toString('ascii', 12, 16);
    if (t === 'VP8 ') { w = b.readUInt16LE(26) & 0x3fff; h = b.readUInt16LE(28) & 0x3fff; }
    else if (t === 'VP8L') { const v = b.readUInt32LE(21); w = (v & 0x3fff) + 1; h = ((v >> 14) & 0x3fff) + 1; }
    else if (t === 'VP8X') { w = 1 + b.readUIntLE(24, 3); h = 1 + b.readUIntLE(27, 3); }
  }
  return w > 0 && h > 0 ? { w, h } : null;
}

/** width / height of a JPEG, PNG or WebP file (null when it cannot be read). */
export function imageAspect(file) {
  const d = imageSize(file);
  return d ? Math.round((d.w / d.h) * 10000) / 10000 : null;
}

const squash = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

/* Names people type that are not a Library platform's own name, short name or slug. */
const PLATFORM_ALIASES = {
  windows: 'pc', pcwindows: 'pc', windowspc: 'pc', mac: 'pc', macos: 'pc', macosx: 'pc', osx: 'pc', linux: 'pc',
  megadrive: 'genesis', segagenesis: 'genesis', segamegadrive: 'genesis', md: 'genesis', mdrive: 'genesis', genesismegadrive: 'genesis',
  supernintendo: 'snes', superfamicom: 'snes', sfc: 'snes', supernes: 'snes',
  famicom: 'nes', nintendoentertainmentsystem: 'nes', nintendo64: 'n64', gc: 'gamecube', ngc: 'gamecube', gcn: 'gamecube',
  gameboy: 'gb', gameboycolor: 'gbc', gameboyadvance: 'gba', nintendods: 'nds', ds: 'nds', nintendo3ds: '3ds',
  psx: 'ps1', psone: 'ps1', playstation: 'ps1', playstation1: 'ps1', sonyplaystation: 'ps1', playstation2: 'ps2', playstation3: 'ps3', playstation4: 'ps4', playstation5: 'ps5',
  playstationportable: 'psp', vita: 'psvita', psv: 'psvita', playstationvita: 'psvita',
  originalxbox: 'xbox', xbox360: 'xbox360', x360: 'xbox360', xboxone: 'xboxone', xone: 'xboxone', xb1: 'xboxone', xboxseriesx: 'xboxseries', xsx: 'xboxseries', xboxseriesxs: 'xboxseries',
  mastersystem: 'mastersystem', sms: 'mastersystem', gamegear: 'gamegear', gg: 'gamegear', megacd: 'segacd', sega32x: 'sega32x', sega32: 'sega32x', saturn: 'saturn', segasaturn: 'saturn', dc: 'dreamcast', segadreamcast: 'dreamcast'
};

let platformIndex = null, platformIndexAt = 0;
/** squashed name → slug, over every Library platform's slug, name and short name (rebuilt when the table may have changed). */
function platformLookup() {
  if (platformIndex && Date.now() - platformIndexAt < 5000) return platformIndex;
  const m = new Map();
  const rows = db.prepare('SELECT slug, name, short_name FROM platforms').all();
  for (const p of rows) for (const k of [p.slug, p.name, p.short_name]) { const s = squash(k); if (s && !m.has(s)) m.set(s, p.slug); }
  const known = new Set(rows.map((p) => p.slug));
  for (const [k, slug] of Object.entries(PLATFORM_ALIASES)) if (known.has(slug) && !m.has(k)) m.set(k, slug);
  platformIndex = m; platformIndexAt = Date.now();
  return m;
}

/** What a platform name in a CSV means: a Library platform slug (or null). Slugs, names, short names and common spellings all work. */
export function resolvePlatform(input) {
  const s = squash(input);
  if (!s) return null;
  const idx = platformLookup();
  if (idx.has(s)) return idx.get(s);
  const noMaker = s.replace(/^(sony|nintendo|microsoft|sega)/, '');
  if (noMaker && idx.has(noMaker)) return idx.get(noMaker);
  // PS5 Pro, Switch OLED, Xbox Series X|S ...: the console CSV's reading of the name, taken to the Library platform it is looked up as.
  const pf = platformFor(input);
  const slug = pf && CONSOLE_PLATFORMS[pf.platform]?.meta?.[0];
  return slug && [...idx.values()].includes(slug) ? slug : null;
}

/* ───────── purchase and collector details (src/lib/physicalfields.js) and the CSV import (src/lib/physicalimport.js) ───────── */

export { CURRENCIES, defaultCurrency, CONDITIONS, parseDetails, isComplete };
export { importPhysicalCsv } from './physicalimport.js';

/** The storage places this person has used, to suggest when typing one. */
export const storageLocations = (userId) => db.prepare("SELECT MIN(storage_location) AS name FROM physical_games WHERE user_id = ? AND storage_location IS NOT NULL AND storage_location <> '' GROUP BY lower(storage_location) ORDER BY name COLLATE NOCASE LIMIT 300").all(userId).map((r) => r.name);

/** Where the person has bought shelf games before, to suggest when typing. Digital keeps its own list. */
export const purchaseSellers = (userId) => purchaseSources(userId, 'physical');

const clean = cleanText;

/** The database key for a copy: its details (title, region, edition, medium, catalog number), with "#2", "#3"... for further copies that share them. */
export function freeKey(userId, platform, copy, exceptId = 0) {
  const base = baseKey(copy);
  const taken = db.prepare('SELECT 1 FROM physical_games WHERE user_id = ? AND platform = ? AND dedupe_key = ? AND id <> ?');
  let key = base;
  for (let n = 2; taken.get(userId, platform, key, exceptId); n++) key = `${base}#${n}`;
  return key;
}

/* ───────── the list ───────── */

/* ───────── a disc's counterpart in Digital (Xbox One and Series only) ───────── */

/** Library platform → the Digital console its counterpart is filed under. */
export const DIGITAL_TWIN = { xboxone: 'xone', xboxseries: 'xsx' };

/**
 * Take a disc's counterpart out of Digital. One the shelf created is deleted; one that was already in Digital is kept (only its disc mark is switched off),
 * and so is one the person has since recorded DLC or purchase details on. While another copy of the disc is still linked to it, it stays as it is.
 * Safe to call when nothing is linked or the Digital game is already gone.
 */
export function dropDigital(userId, row) {
  const r = row && own(userId, row.id);
  if (!r?.digital_app_id) return;
  const other = db.prepare('SELECT id FROM physical_games WHERE user_id = ? AND digital_app_id = ? AND id <> ? ORDER BY id').get(userId, r.digital_app_id, r.id);
  if (other) { if (r.digital_made) db.prepare('UPDATE physical_games SET digital_made = 1 WHERE id = ?').run(other.id); }
  else if (r.digital_made && !digitalHolds(userId, 'xbox', r.digital_app_id).any) { try { removeConsoleGame(userId, 'xbox', r.digital_app_id); } catch (err) { if (err.status !== 404) throw err; } }
  else db.prepare("UPDATE digital_marks SET physical = 0 WHERE user_id = ? AND store = 'xbox' AND app_id = ?").run(userId, r.digital_app_id);
  db.prepare('UPDATE physical_games SET digital_app_id = NULL, digital_made = 0 WHERE id = ?').run(r.id);
}

/** Create (or find) the Digital game for a disc row and tie the disc to it. Returns true when something was linked. Does not look at digital_off. */
export function linkDigital(userId, r) {
  const twin = DIGITAL_TWIN[r.platform];
  if (!twin) return false;
  if (r.digital_app_id && db.prepare("SELECT 1 FROM digital_games WHERE user_id = ? AND store = 'xbox' AND app_id = ?").get(userId, r.digital_app_id)) return false;
  db.transaction(() => {
    const { row: had, appId } = placeTitle(db.prepare("SELECT app_id, name, platform FROM digital_games WHERE user_id = ? AND store = 'xbox'").all(userId), r.title, twin);
    if (!had) {
      const c = countryFor(r.region || '');
      db.prepare("INSERT INTO digital_games (user_id, store, app_id, name, country, platform) VALUES (?, 'xbox', ?, ?, ?, ?)").run(userId, appId, r.title, c ? (c.code || c.name) : null, twin);
    }
    db.prepare("INSERT INTO digital_marks (user_id, store, app_id, physical) VALUES (?, 'xbox', ?, 1) ON CONFLICT(user_id, store, app_id) DO UPDATE SET physical = 1").run(userId, appId);
    db.prepare('UPDATE physical_games SET digital_app_id = ?, digital_made = ?, digital_off = 0 WHERE id = ?').run(appId, had ? 0 : 1, r.id);
  })();
  return true;
}

/** Give an Xbox One / Series disc on the shelf a counterpart in Digital (on: true), or take it away (on: false, and it stays off: nothing switches it on again by itself). */
export function setDigitalCounterpart(userId, id, on) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  if (!DIGITAL_TWIN[r.platform]) throw Object.assign(new Error('Only Xbox One and Xbox Series X|S discs can have a Digital counterpart.'), { status: 400 });
  if (!on) { dropDigital(userId, r); db.prepare('UPDATE physical_games SET digital_off = 1 WHERE id = ?').run(r.id); return getPhysical(userId, id); }
  if (linkDigital(userId, r)) startDetailsJob();
  return getPhysical(userId, id);
}

/** Every Xbox One / Series disc on the shelf that is not switched off gets its Digital counterpart (the "all of them" default). */
export function linkAllDigital(userId) {
  let added = 0;
  for (const r of db.prepare("SELECT * FROM physical_games WHERE user_id = ? AND platform IN ('xboxone','xboxseries') AND digital_off = 0").all(userId)) if (linkDigital(userId, r)) added++;
  if (added) startDetailsJob();
  const off = db.prepare("SELECT COUNT(*) AS n FROM physical_games WHERE user_id = ? AND platform IN ('xboxone','xboxseries') AND digital_off = 1").get(userId).n;
  return { added, left_off: off };
}

/** The Hardware item a copy's Required Hardware points at, as { id, name }, or null (none picked, or it has since been deleted). */
const hardwareLink = (r) => (r.required_hardware_id ? db.prepare('SELECT id, name FROM hardware WHERE id = ? AND user_id = ?').get(r.required_hardware_id, r.user_id) || null : null);

const toGame = (r) => ({
  id: r.id, platform: r.platform, title: r.title, region: r.region, notes: r.notes, release_year: r.release_year, developer: r.developer, publisher: r.publisher,
  genre: r.genre, players: r.players, rating: r.rating, description: r.description, favourite: Boolean(r.favourite), hidden: Boolean(r.hidden), matched: Boolean(r.meta_source), meta_source: r.meta_source,
  cover_url: r.cover_path ? `/api/physical/cover/${r.id}?v=${encodeURIComponent(r.updated_at || '')}` : null, has_cover: Boolean(r.cover_path), cover_locked: Boolean(r.cover_locked), created_at: r.created_at,
  cover_ar: r.cover_ar || null, spine_ar: r.spine_ar || null,
  spine_url: r.spine_path ? `/api/physical/spine/${r.id}?v=${encodeURIComponent(r.updated_at || '')}` : null, has_spine: Boolean(r.spine_path), spine_locked: Boolean(r.spine_path && r.spine_locked),
  back_url: r.back_path ? `/api/physical/back/${r.id}?v=${encodeURIComponent(r.updated_at || '')}` : null, has_back: Boolean(r.back_path), back_locked: Boolean(r.back_path && r.back_locked),
  disc_url: r.disc_path ? `/api/physical/disc/${r.id}?v=${encodeURIComponent(r.updated_at || '')}` : null, has_disc: Boolean(r.disc_path), disc_locked: Boolean(r.disc_path && r.disc_locked),
  // a manual: an uploaded file (it wins) or a link the person added; null when there is none
  manual: r.manual_path ? { kind: 'file', name: r.manual_name || 'Manual', type: manualType(r.manual_path), url: `/api/physical/manual/${r.id}?v=${encodeURIComponent(r.updated_at || '')}` }
    : r.manual_link ? { kind: 'link', url: r.manual_link } : null,
  manual_link: r.manual_link || null, has_manual: Boolean(r.manual_path || r.manual_link),
  // what a collector records about this copy (all optional; null = not recorded)
  serial_number: r.serial_number || null, missing_parts: missingParts(r), value_dated: r.value_dated || null,
  os: r.os || null, activation_code: r.activation_code || null, edition: r.edition || null, catalog_number: r.catalog_number || null, medium: r.medium || null, completeness: r.completeness || null, grading_company: r.grading_company || null, grading_score: r.grading_score || null,
  condition: r.condition || null, required_hardware: r.required_hardware || null, required_hardware_id: r.required_hardware_id || null, required_hardware_link: hardwareLink(r), storage_location: r.storage_location || null, value_estimate: r.value_estimate ?? null, value_currency: r.value_currency || null,
  price_paid: r.price_paid ?? null, price_currency: r.price_currency || null, bought_from: r.bought_from || null, bought_on: r.bought_on || null,
  inc_box: r.inc_box ?? null, inc_manual: r.inc_manual ?? null, inc_media: r.inc_media ?? null, inc_inserts: r.inc_inserts ?? null, complete: isComplete(r),
  digital_possible: Boolean(DIGITAL_TWIN[r.platform]), digital_linked: Boolean(r.digital_app_id), digital_made: Boolean(r.digital_app_id && r.digital_made)
});

const bucketOf = (t) => { const c = String(t || '').replace(/^(the|a|an)\s+/i, '').trim().charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };

/** Pictures saved before their shapes were recorded: read the shape once and keep it. */
function backfillShapes(rows) {
  const setAr = db.prepare('UPDATE physical_games SET cover_ar = COALESCE(?, cover_ar), spine_ar = COALESCE(?, spine_ar) WHERE id = ?');
  for (const r of rows) {
    const c = r.cover_path && !r.cover_ar ? imageAspect(r.cover_path) : null, sp = r.spine_path && !r.spine_ar ? imageAspect(r.spine_path) : null;
    if (c || sp) { setAr.run(c, sp, r.id); if (c) r.cover_ar = c; if (sp) r.spine_ar = sp; }
  }
}

/** The person's games, filtered and sorted. platforms: [] = all. */
export function listPhysical(userId, { platforms = [], q = '', sort = 'title', favourites = false, nocover = false, unmatched = false, spine = false, letter = '', hidden = '' } = {}) {
  let rows = db.prepare('SELECT * FROM physical_games WHERE user_id = ?').all(userId);
  backfillShapes(rows);
  // Hidden games stay out unless asked for (hidden: 'show' adds them, 'only' lists only them), as in Digital.
  if (hidden === 'only') rows = rows.filter((r) => r.hidden); else if (hidden !== 'show') rows = rows.filter((r) => !r.hidden);
  if (platforms.length) { const ps = new Set(platforms); rows = rows.filter((r) => ps.has(r.platform)); }
  if (favourites) rows = rows.filter((r) => r.favourite);
  if (nocover) rows = rows.filter((r) => !r.cover_path);
  if (unmatched) rows = rows.filter((r) => !r.meta_source);
  if (spine) rows = rows.filter((r) => r.spine_path);
  const terms = /[\p{L}\p{N}]/u.test(String(q)) ? String(q).toLowerCase().split(/\s+/).filter(Boolean) : [];
  if (terms.length) rows = rows.filter((r) => { const hay = [r.os, r.serial_number, r.title, r.developer, r.publisher, r.genre, r.region, r.edition, r.catalog_number, r.storage_location, r.notes, r.platform].join(' ').toLowerCase(); return terms.every((t) => hay.includes(t)); });
  const letters = {}; for (const r of rows) { const b = bucketOf(r.title); letters[b] = (letters[b] || 0) + 1; }
  if (/^[A-Z#]$/.test(letter)) rows = rows.filter((r) => bucketOf(r.title) === letter);
  const cmp = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;
  const by = {
    title: (a, b) => cmp(a.sort_title, b.sort_title),
    '-title': (a, b) => cmp(b.sort_title, a.sort_title),
    added: (a, b) => b.id - a.id,
    year: (a, b) => (a.release_year || 9999) - (b.release_year || 9999) || cmp(a.sort_title, b.sort_title),
    platform: (a, b) => cmp(a.platform, b.platform) || cmp(a.sort_title, b.sort_title)
  }[sort] || ((a, b) => cmp(a.sort_title, b.sort_title));
  rows.sort(by);
  // an activation code is only sent with the one game that is opened, never with a list
  return { items: rows.map((r) => ({ ...toGame(r), activation_code: undefined, has_activation_code: Boolean(r.activation_code) })), letters };
}

/** Per platform counts for the chips, with what the Library's platform table says about each (name, family, colour). */
export function physicalPlatforms(userId) {
  // Every spine picture's shape, by platform: the shelf sizes a kind of case from the whole shelf, so a game's size never depends on what is filtered.
  backfillShapes(db.prepare('SELECT id, cover_path, cover_ar, spine_path, spine_ar FROM physical_games WHERE user_id = ? AND ((cover_path IS NOT NULL AND cover_ar IS NULL) OR (spine_path IS NOT NULL AND spine_ar IS NULL))').all(userId));
  const ars = {};
  for (const r of db.prepare('SELECT platform, spine_ar FROM physical_games WHERE user_id = ? AND spine_ar IS NOT NULL').all(userId)) (ars[r.platform] ||= []).push(r.spine_ar);
  return db.prepare(`SELECT g.platform AS slug, COUNT(*) AS count, p.name, p.short_name, p.badge, p.family, p.accent FROM physical_games g
    LEFT JOIN platforms p ON p.slug = g.platform WHERE g.user_id = ? AND g.hidden = 0 GROUP BY g.platform`).all(userId)
    .map((r) => ({ ...r, name: r.name || r.slug, short_name: r.short_name || r.slug, spine_ars: ars[r.slug] || [] }));
}

export function physicalCounts(userId) {
  // total is every game (so a shelf with everything hidden is not called empty); the others count the games that show, and hidden counts the ones kept out.
  const r = db.prepare('SELECT COUNT(*) AS total, SUM(hidden) AS hidden, SUM(CASE WHEN hidden = 0 THEN favourite ELSE 0 END) AS favourites, SUM(CASE WHEN hidden = 0 AND cover_path IS NULL THEN 1 ELSE 0 END) AS nocover, SUM(CASE WHEN hidden = 0 AND meta_source IS NULL THEN 1 ELSE 0 END) AS unmatched, SUM(CASE WHEN hidden = 0 AND spine_path IS NOT NULL THEN 1 ELSE 0 END) AS spines FROM physical_games WHERE user_id = ?').get(userId);
  return { total: r.total || 0, hidden: r.hidden || 0, favourites: r.favourites || 0, nocover: r.nocover || 0, unmatched: r.unmatched || 0, spines: r.spines || 0 };
}

const own = (userId, id) => db.prepare('SELECT * FROM physical_games WHERE id = ? AND user_id = ?').get(Number(id), userId);
export function getPhysical(userId, id) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  const p = db.prepare('SELECT name, family, accent, short_name, badge FROM platforms WHERE slug = ?').get(r.platform);
  return { ...toGame(r), platform_name: p?.name || r.platform, platform_short: p?.short_name || r.platform, platform_badge: p?.badge || null, platform_family: p?.family || null, platform_accent: p?.accent || null };
}

export function addPhysical(userId, { platform, title, region = '', notes = '', year = null, digital = false, another_copy: anotherCopy = false, ...rest }) {
  const slug = resolvePlatform(platform);
  if (slug !== 'pc') delete rest.os; else if (knownOs(platform)) rest.os = [...readOs(rest.os).systems, platform];
  if (!slug) throw Object.assign(new Error('Choose a platform from the list.'), { status: 400 });
  const t = clean(title);
  if (!titleIdentity(t)) throw Object.assign(new Error('Type the game\'s title.'), { status: 400 });
  const details = parseDetails(rest, userId);   // refused before anything is saved
  Object.assign(details, valueDate(details));
  const regionText = clean(region, 40);
  const copy = { ...details, title: t, region: knownRegion(regionText) || regionText || null };
  // The same game with the same region, edition, medium and catalog number is most likely a mistake: a second copy is added only when the person says so.
  const ids = identityOf(copy).join('|');
  const twin = db.prepare('SELECT title, region, edition, medium, catalog_number, os, serial_number FROM physical_games WHERE user_id = ? AND platform = ?').all(userId, slug)
    .some((g) => titleIdentity(g.title) === titleIdentity(t) && identityOf(g).join('|') === ids);
  if (twin && anotherCopy !== true) throw Object.assign(new Error('You already have this game on your shelf, with the same region, edition, medium and catalog number.'), { status: 409, code: 'copy_exists' });
  const y = Math.round(Number(year));
  const info = db.prepare('INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key, region, notes, release_year) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, slug, t, sortTitle(t), freeKey(userId, slug, copy), copy.region, clean(notes, 1000) || null, y >= 1950 && y <= 2100 ? y : null);
  const dk = Object.keys(details);
  if (dk.length) db.prepare(`UPDATE physical_games SET ${dk.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...dk.map((k) => details[k]), info.lastInsertRowid);
  // An Xbox One / Series disc is in Digital only when the person switched that on (the icon in its details, or digital: true here).
  if (DIGITAL_TWIN[slug] && (digital === true || digital === 'true') && linkDigital(userId, own(userId, info.lastInsertRowid))) startDetailsJob();
  shareNow(userId, info.lastInsertRowid);   // another account's pictures are already here: no waiting behind the online lookups
  startMatchJob();
  return getPhysical(userId, info.lastInsertRowid);
}

const EDITABLE = { title: 200, region: 40, notes: 1000, developer: 200, publisher: 200, genre: 200, description: 4000 };
/** Edit what a person can change by hand: the fields above, the year, players, rating, favourite. A match from a provider fills the same fields. */
export function updatePhysical(userId, id, body = {}) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  const sets = [], vals = [];
  let region = r.region;
  for (const [f, max] of Object.entries(EDITABLE)) {
    if (body[f] === undefined) continue;
    let v = clean(body[f], max) || null;
    if (f === 'region' && v && v !== r.region) v = knownRegion(v) || v;   // a region saved earlier that is not in the list stays as it is
    if (f === 'region') region = v;
    if (f === 'title') { if (!v || !titleIdentity(v)) throw Object.assign(new Error('The title cannot be empty.'), { status: 400 }); sets.push('title = ?', 'sort_title = ?'); vals.push(v, sortTitle(v)); }
    else { sets.push(`${f} = ?`); vals.push(v); }
  }
  const num = (f, lo, hi, round) => { if (body[f] === undefined) return; const n = body[f] === null || body[f] === '' ? null : Number(body[f]); if (n !== null && !(Number.isFinite(n) && n >= lo && n <= hi)) throw Object.assign(new Error(`${f.replace('_', ' ')} is out of range`), { status: 400 }); sets.push(`${f} = ?`); vals.push(n === null ? null : round ? Math.round(n) : n); };
  num('release_year', 1950, 2100, true); num('players', 1, 16, true); num('rating', 0, 5, false);
  const details = parseDetails(body, userId, r);
  Object.assign(details, valueDate(details, r));
  // operating systems belong to a PC game only
  if ((body.platform !== undefined ? resolvePlatform(body.platform) : r.platform) !== 'pc' && (r.os || details.os !== undefined)) details.os = null;
  for (const [k, v] of Object.entries(details)) { sets.push(`${k} = ?`); vals.push(v); }
  if (body.favourite !== undefined) { sets.push('favourite = ?'); vals.push(body.favourite ? 1 : 0); }
  if (body.hidden !== undefined) { sets.push('hidden = ?'); vals.push(body.hidden ? 1 : 0); }
  if (body.platform !== undefined) { const slug = resolvePlatform(body.platform); if (!slug) throw Object.assign(new Error('Choose a platform from the list.'), { status: 400 }); sets.push('platform = ?'); vals.push(slug); }
  if (sets.length) {
    // The copy's key follows what tells copies apart. It only changes when one of those does.
    const next = { ...r, ...details, region };
    if (body.title !== undefined) next.title = clean(body.title);
    const platformNext = body.platform !== undefined ? resolvePlatform(body.platform) : r.platform;
    if (baseKey(next) !== baseKey(r) || platformNext !== r.platform) { sets.push('dedupe_key = ?'); vals.push(freeKey(userId, platformNext, next, r.id)); }
    sets.push("updated_at = datetime('now')");
    try { db.prepare(`UPDATE physical_games SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...vals, r.id, userId); }
    catch (err) { if (/UNIQUE/.test(err.message)) throw Object.assign(new Error('Another game on your shelf already has that title, region and platform.'), { status: 409 }); throw err; }
    // The Digital counterpart follows its disc: moved to another console it is let go, otherwise it takes the new title, region and console.
    const now0 = own(userId, id);
    if (r.digital_app_id && (now0.title !== r.title || now0.region !== r.region || now0.platform !== r.platform)) {
      const now = own(userId, id), twin = DIGITAL_TWIN[now.platform];
      if (!twin) dropDigital(userId, now);
      else { const c = countryFor(now.region || ''); db.prepare("UPDATE digital_games SET name = ?, country = ?, platform = ? WHERE user_id = ? AND store = 'xbox' AND app_id = ?").run(now.title, c ? (c.code || c.name) : null, twin, userId, r.digital_app_id); }
    }
  }
  return getPhysical(userId, id);
}

export function removePhysical(userId, id) {
  const mine = own(userId, id);
  dropDigital(userId, mine);   // a Digital counterpart the shelf made goes with the disc
  deleteManualFile(mine?.manual_path);   // an uploaded manual goes with its game
  for (const f of [mine?.cover_path, mine?.spine_path, mine?.disc_path, mine?.back_path]) dropCustomCover(f, 'physical-');   // and so do the pictures they uploaded
  const r = db.prepare('DELETE FROM physical_games WHERE id = ? AND user_id = ?').run(Number(id), userId);
  if (!r.changes) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  return { removed: true };   // the cached picture is shared by URL with anyone matched to the same game, so it stays on disk
}

export function physicalSpinePath(userId, id) {
  const f = own(userId, id)?.spine_path;
  return f && fs.existsSync(f) ? f : null;
}

export function physicalBackPath(userId, id) {
  const f = own(userId, id)?.back_path;
  return f && fs.existsSync(f) ? f : null;
}

export function physicalDiscPath(userId, id) {
  const f = own(userId, id)?.disc_path;
  return f && fs.existsSync(f) ? f : null;
}

/* A picture of the person's own for a game: its cover, its spine or its disc (a JPEG, PNG or WebP, up to 8 MB). Kept, and never replaced by a lookup. */
const ART = {
  cover: { path: 'cover_path', url: 'cover_url', ar: 'cover_ar', lock: 'cover_locked', what: 'cover' },
  spine: { path: 'spine_path', url: 'spine_url', ar: 'spine_ar', lock: 'spine_locked', what: 'spine' },
  disc: { path: 'disc_path', url: 'disc_url', ar: null, lock: 'disc_locked', what: 'disc' },
  back: { path: 'back_path', url: 'back_url', ar: null, lock: 'back_locked', what: 'back' }   // the back of the case, shown when it is turned over
};
const bad = (m) => Object.assign(new Error(m), { status: 400 });

/** Is this picture fit for what it is said to be? The file is checked as well as its name: it must really be a JPEG, PNG or WebP of a sensible size and shape. */
export function checkArt(kind, buffer, file) {
  if (!buffer?.length) throw bad('Choose an image first.');
  if (buffer.length > MAX_COVER_BYTES) throw bad('That image is over 8 MB.');
  if (!sniffImage(buffer)) throw bad('That file is not a JPEG, PNG or WebP image');
  const d = imageSize(file);
  if (!d) throw bad('That picture could not be read.');
  if (Math.max(d.w, d.h) > 10000) throw bad('That picture is too large (10,000 pixels on a side at most).');
  const ar = d.w / d.h;
  if ((kind === 'cover' || kind === 'back') && (Math.min(d.w, d.h) < 64 || ar < 0.3 || ar > 3)) throw bad('That does not look like a cover: it is too small, or too long and thin (a cover is at least 64 pixels across).');
  if (kind === 'spine' && (Math.min(d.w, d.h) < 16 || Math.max(d.w, d.h) < 64 || ar > 0.6)) throw bad('A spine picture is tall and narrow: this one is too wide or too small.');
  if (kind === 'disc' && (Math.min(d.w, d.h) < 64 || ar < 0.5 || ar > 2)) throw bad('A disc or cartridge picture should be roughly square (a disc is shown as a circle), at least 64 pixels across.');
  return d;
}

export function setPhysicalArt(userId, id, kind, buffer) {
  const k = ART[kind];
  if (!k) throw bad('Choose cover, spine or disc.');
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  if (kind === 'disc' && !isDiscPlatform(r.platform)) throw bad('Only boxed disc and cartridge games (consoles and handhelds with a case that opens) have a disc or cartridge picture.');
  if (!buffer?.length) throw bad('Choose an image first.');
  if (buffer.length > MAX_COVER_BYTES) throw bad('That image is over 8 MB.');
  const type = sniffImage(buffer);
  if (!type) throw bad('That file is not a JPEG, PNG or WebP image');
  const file = saveCover(buffer, `physical-${Number(userId)}-${r.id}-${kind}-${Date.now()}`, type);
  try { checkArt(kind, buffer, file); } catch (e) { dropCustomCover(file, 'physical-'); throw e; }   // not fit: nothing is kept
  dropCustomCover(r[k.path], 'physical-');
  db.prepare(`UPDATE physical_games SET ${k.path} = ?, ${k.url} = NULL, ${k.ar ? `${k.ar} = ${'?'},` : ''} ${k.lock} = 1, updated_at = datetime('now') WHERE id = ? AND user_id = ?`)
    .run(...[file, ...(k.ar ? [imageAspect(file)] : []), r.id, userId]);
  return getPhysical(userId, r.id);
}

/* ───────── pictures shared between accounts ─────────
   When a game has no picture of some kind, a picture another account already has for the same game (same platform, same title) is copied across, quietly.
   Only the four pictures (cover, spine, disc, back): never a manual, notes, ratings or anything else. The copy is the person's own (a file of their own, not locked, so a lookup
   or an import can still replace it), and changing or removing it never touches the other account's. An admin can turn it off (Settings > Artwork folders). */
export const artSharing = () => (db.prepare("SELECT value FROM meta WHERE key = 'share_art'").get()?.value ?? '1') !== '0';
export function setArtSharing(on) {
  db.prepare("INSERT INTO meta (key, value) VALUES ('share_art', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on ? '1' : '0');
  return artSharing();
}
const artKey = (t) => matchKey(String(t || '').normalize('NFKC').replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
/** Fill the pictures a game is missing from another account's copy of the same game. Returns how many it filled. */
export function reuseArt(userId, id) {
  if (!artSharing()) return 0;
  const r = own(userId, id);
  if (!r) return 0;
  const want = Object.entries(ART).filter(([kind, k]) => (kind === 'disc' || kind === 'back' ? isDiscPlatform(r.platform) : true) && !r[k.lock] && !(r[k.path] && fs.existsSync(r[k.path])));
  if (!want.length) return 0;
  const key = artKey(r.title);
  if (!key) return 0;   // nothing to tell this game by
  const others = db.prepare('SELECT * FROM physical_games WHERE user_id <> ? AND platform = ? AND (cover_path IS NOT NULL OR spine_path IS NOT NULL OR disc_path IS NOT NULL OR back_path IS NOT NULL)').all(userId, r.platform)
    .filter((o) => artKey(o.title) === key)
    .sort((a, b) => (String(b.region || '') === String(r.region || '')) - (String(a.region || '') === String(r.region || '')));   // the same region first
  let filled = 0;
  for (const [kind, k] of want) {
    const from = others.find((o) => o[k.path] && fs.existsSync(o[k.path]) && !isBlockedFile(o[k.path]));   // never one the admin has stopped
    if (!from) continue;
    const src = from[k.path];
    let dest = src;
    if (path.basename(src).startsWith('physical-')) {   // a file somebody uploaded or imported: take a copy, so one account removing theirs never breaks another's
      try { const buf = fs.readFileSync(src), type = sniffImage(buf); if (!type) continue; dest = saveCover(buf, `physical-${Number(userId)}-${r.id}-${kind}-${Date.now()}`, type); } catch { continue; }
    }   // (a picture a provider supplied is a shared cache file: it is safe to point at)
    noteShared(src, { title: r.title, platform: r.platform, kind });   // so the admin can find it if it turns out to be a problem
    db.prepare(`UPDATE physical_games SET ${k.path} = ?, ${k.url} = NULL, ${k.ar ? `${k.ar} = ?, ` : ''}${k.lock} = 0, updated_at = datetime('now') WHERE id = ? AND user_id = ? AND ${k.lock} = 0`)
      .run(...[dest, ...(k.ar ? [imageAspect(dest)] : []), r.id, userId]);
    filled++;
  }
  return filled;
}

/* Sharing for a game just added. The lookup run does it too, but that is a queue: a copy needs no download, so it is not made to wait there. */
const shareNow = (userId, id) => { try { reuseArt(userId, id); } catch { /* sharing must not stop a game being added */ } };
// A whole imported list, one game at a time with room for page requests in between.
export async function shareSoon(userId, ids) {
  for (const id of ids) { shareNow(userId, id); await new Promise((r) => setImmediate(r)); }
}

/** Back to the automatic picture: the uploaded one is forgotten (Look up again fetches one). */
export function removePhysicalArt(userId, id, kind) {
  const k = ART[kind];
  if (!k) throw bad('Choose cover, spine or disc.');
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  dropCustomCover(r[k.path], 'physical-');
  db.prepare(`UPDATE physical_games SET ${k.path} = NULL, ${k.url} = NULL, ${k.ar ? `${k.ar} = NULL,` : ''} ${k.lock} = 0, ${kind === 'cover' ? '' : `${kind}_tried_at = NULL,`} updated_at = datetime('now') WHERE id = ? AND user_id = ?`).run(r.id, userId);
  return getPhysical(userId, r.id);
}

export function physicalManualPath(userId, id) {
  const r = own(userId, id);
  return r?.manual_path && fs.existsSync(r.manual_path) ? { file: r.manual_path, name: r.manual_name || 'manual' } : null;
}

/** Set (or, with an empty value, clear) a game's manual link. An uploaded file, if there is one, is left alone. */
export function setManualLink(userId, id, link) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  db.prepare("UPDATE physical_games SET manual_link = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(cleanManualLink(link), r.id, userId);
  return getPhysical(userId, r.id);
}

/** Keep an uploaded manual (a PDF or pictures) for a game, replacing any file it had. */
export function setManualFile(userId, id, buffer, originalName) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  const m = saveManual(userId, r.id, buffer, originalName);
  if (r.manual_path && r.manual_path !== m.path) deleteManualFile(r.manual_path);
  db.prepare("UPDATE physical_games SET manual_path = ?, manual_name = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(m.path, m.name, r.id, userId);
  return getPhysical(userId, r.id);
}

/** Take a game's manual away: the file and the link. */
export function removeManual(userId, id) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  deleteManualFile(r.manual_path);
  db.prepare("UPDATE physical_games SET manual_link = NULL, manual_path = NULL, manual_name = NULL, updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(r.id, userId);
  return getPhysical(userId, r.id);
}

export function physicalCoverPath(userId, id) {
  const f = own(userId, id)?.cover_path;
  return f && fs.existsSync(f) ? f : null;
}

/* ───────── details and covers ───────── */

/** Put a chosen provider record (the candidate the identify search returns, or what enrich() found) on a game. Blank fields keep what is there. */
export async function applyMatch(userId, id, cand, { cacheImpl = cacheMedia, explicit = false } = {}) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  const c = cand || {};
  const text = (v) => (typeof v === 'string' ? decodeEntities(v).trim() : v) || null;
  // A cover the person uploaded is kept unless they pick a match by hand (explicit): an automatic match never replaces it.
  const url = r.cover_locked && !explicit ? null : (c.cover_url || c.media?.box2d || null);
  let coverPath = null;
  if (url) { try { coverPath = await cacheImpl(url, 'box2d'); } catch { coverPath = null; } }
  const spineUrl = r.spine_locked ? null : (c.media?.spine || c.spine_url || null);   // an uploaded spine is kept
  let spinePath = null;
  if (spineUrl) { try { spinePath = await cacheImpl(spineUrl, 'spine'); } catch { spinePath = null; } }
  const discUrl = r.disc_locked ? null : (c.media?.disc || c.disc_url || null);   // so is an uploaded disc
  let discPath = null;
  if (discUrl && isDiscPlatform(r.platform)) { try { discPath = await cacheImpl(discUrl, 'disc'); } catch { discPath = null; } }
  const backUrl = r.back_locked ? null : (c.media?.back || c.back_url || null);   // an uploaded or imported back is kept; only boxed games have a case to turn over
  let backPath = null;
  if (backUrl && isDiscPlatform(r.platform)) { try { backPath = await cacheImpl(backUrl, 'back'); } catch { backPath = null; } }
  const yr = Math.round(Number(c.release_year)), pl = Math.round(Number(c.players)), rt = Number(c.rating);
  db.prepare(`UPDATE physical_games SET
      developer = COALESCE(?, developer), publisher = COALESCE(?, publisher), genre = COALESCE(?, genre), description = COALESCE(?, description),
      release_year = COALESCE(?, release_year), players = COALESCE(?, players), rating = COALESCE(?, rating),
      cover_url = COALESCE(?, cover_url), cover_path = COALESCE(?, cover_path), spine_url = COALESCE(?, spine_url), spine_path = COALESCE(?, spine_path),
      disc_url = COALESCE(?, disc_url), disc_path = COALESCE(?, disc_path), back_url = COALESCE(?, back_url), back_path = COALESCE(?, back_path),
      cover_ar = COALESCE(?, cover_ar), spine_ar = COALESCE(?, spine_ar),
      cover_locked = CASE WHEN ? IS NOT NULL THEN 0 ELSE cover_locked END,
      meta_source = ?, meta_synced_at = datetime('now'), meta_tried_at = datetime('now'),
      updated_at = datetime('now')
    WHERE id = ? AND user_id = ?`)
    .run(text(c.developer), text(c.publisher), text(c.genre), text(c.description)?.slice(0, 4000) || null,
      yr >= 1950 && yr <= 2100 ? yr : null, pl >= 1 && pl <= 16 ? pl : null, Number.isFinite(rt) && c.rating !== null && c.rating !== '' && rt >= 0 && rt <= 5 ? rt : null,
      url, coverPath, spineUrl, spinePath, discUrl, discPath, backUrl, backPath, coverPath ? imageAspect(coverPath) : null, spinePath ? imageAspect(spinePath) : null, coverPath, String(c.source || c.meta_source || 'manual').slice(0, 40), r.id, userId);
  return getPhysical(userId, id);
}

/** Forget a game's match (wrong cover or details) so it can be matched again. Title, platform, region and notes stay, and so does any picture the person
 *  uploaded or imported (locked): they change or remove those themselves. Pictures that came by themselves (a lookup, or another account's copy) go. */
export function clearMatch(userId, id) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  const gone = Object.values(ART).filter((k) => !(r[k.path] && r[k.lock]));
  for (const k of gone) dropCustomCover(r[k.path], 'physical-');
  const pictures = gone.flatMap((k) => [k.path, k.url, ...(k.ar ? [k.ar] : [])].map((c) => `${c} = NULL`).concat(`${k.lock} = 0`));
  db.prepare(`UPDATE physical_games SET developer = NULL, publisher = NULL, genre = NULL, description = NULL, players = NULL, rating = NULL,
    ${pictures.map((p) => `${p}, `).join('')}spine_tried_at = NULL, disc_tried_at = NULL, back_tried_at = NULL,
    meta_source = NULL, meta_synced_at = NULL, meta_tried_at = datetime('now'),   -- counts as looked up: the next run must not put the cleared match straight back
    updated_at = datetime('now') WHERE id = ? AND user_id = ?`).run(r.id, userId);
  return getPhysical(userId, id);
}

/** The platforms whose games are boxed (a disc, or a cartridge) in a case that opens on the shelf: only these ask for a disc / cartridge picture (it is kept as the "disc"). */
export const DISC_PLATFORMS = ['ps2', 'ps3', 'ps4', 'ps5', 'xbox', 'xbox360', 'xboxone', 'xboxseries', 'gamecube', 'wii', 'wiiu', 'switch', 'switch2', 'ps1', 'psp', 'saturn', 'dreamcast', 'segacd', 'sega32x', 'genesis', 'mastersystem', '3ds', 'nds', 'psvita', 'gb', 'gbc', 'gba', 'n64'];
export const isDiscPlatform = (slug) => DISC_PLATFORMS.includes(slug);

const platformRow = (slug) => db.prepare('SELECT slug, name, family, screenscraper_id, tgdb_id FROM platforms WHERE slug = ?').get(slug) || { slug, name: slug };

/** The spine picture link for a game, from the local LaunchBox database (null when it is not downloaded, or the game has none). */
async function lookupSpineDefault(r) {
  if (!launchbox.enabled) return null;
  const lb = await launchbox.lookup({ title: r.title, platform: platformRow(r.platform), hashes: {}, filename: r.title, year: r.release_year || null });
  return lb?.media?.spine || null;
}

/** The disc picture link for a game, from the local LaunchBox database (null when it is not downloaded, the game is not a disc, or it has none). */
async function lookupDiscDefault(r) {
  if (!launchbox.enabled || !isDiscPlatform(r.platform)) return null;
  const lb = await launchbox.lookup({ title: r.title, platform: platformRow(r.platform), hashes: {}, filename: r.title, year: r.release_year || null });
  return lb?.media?.disc || null;
}

/** The back picture link for a game, from the local LaunchBox database (null when it is not downloaded, the game has no case to turn over, or it has none). */
async function lookupBackDefault(r) {
  if (!launchbox.enabled || !isDiscPlatform(r.platform)) return null;
  const lb = await launchbox.lookup({ title: r.title, platform: platformRow(r.platform), hashes: {}, filename: r.title, year: r.release_year || null });
  return lb?.media?.back || null;
}

/** Look one game up with the Library's providers and keep the answer. A game nothing is found for is stamped as tried, so it is not asked again every run. */
export async function matchOne(userId, id, { enrichImpl = enrich, cacheImpl = cacheMedia, spineImpl = lookupSpineDefault, discImpl = lookupDiscDefault, backImpl = lookupBackDefault } = {}) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  const meta = await enrichImpl({ title: r.title, platform: platformRow(r.platform), hashes: {}, filename: r.title, titleTrusted: true, year: r.release_year || null });
  if (!meta || meta.error) { db.prepare("UPDATE physical_games SET meta_tried_at = datetime('now') WHERE id = ?").run(r.id); return null; }
  // The provider that won may not be LaunchBox: ask it for the spine on its own.
  let spine = meta.media?.spine || null;
  if (!spine) { try { spine = await spineImpl(r); } catch { spine = null; } }
  let disc = meta.media?.disc || null;
  if (!disc) { try { disc = await discImpl(r); } catch { disc = null; } }
  let back = meta.media?.back || null;
  if (!back) { try { back = await backImpl(r); } catch { back = null; } }
  const game = await applyMatch(userId, id, { ...meta, media: { ...(meta.media || {}), ...(spine ? { spine } : {}), ...(disc ? { disc } : {}), ...(back ? { back } : {}) }, source: meta.source || 'provider' }, { cacheImpl });
  if (launchbox.enabled || spine) db.prepare("UPDATE physical_games SET spine_tried_at = datetime('now'), disc_tried_at = datetime('now'), back_tried_at = CASE WHEN ? = 1 OR ? IS NOT NULL THEN datetime('now') ELSE back_tried_at END WHERE id = ?").run(lbHasBacks() ? 1 : 0, back, r.id);
  return game;
}

/** Only the spine, for a game that is already matched: its details (which may have been edited by hand) are left exactly as they are. */
export async function fetchSpine(userId, id, { cacheImpl = cacheMedia, spineImpl = lookupSpineDefault } = {}) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  if (r.spine_locked) return false;   // the person's own spine
  let url = null; try { url = await spineImpl(r); } catch { url = null; }
  let file = null; if (url) { try { file = await cacheImpl(url, 'spine'); } catch { file = null; } }
  db.prepare("UPDATE physical_games SET spine_url = COALESCE(?, spine_url), spine_path = COALESCE(?, spine_path), spine_ar = COALESCE(?, spine_ar), spine_tried_at = datetime('now'), updated_at = CASE WHEN ? IS NULL THEN updated_at ELSE datetime('now') END WHERE id = ?").run(url, file, file ? imageAspect(file) : null, file, r.id);
  return Boolean(file);
}

/** Only the back picture, for a game that is already matched (a case that can be turned over): its details are left exactly as they are. */
export async function fetchBack(userId, id, { cacheImpl = cacheMedia, backImpl = lookupBackDefault } = {}) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  if (r.back_locked) return false;   // the person's own back
  let url = null; try { url = await backImpl(r); } catch { url = null; }
  let file = null; if (url) { try { file = await cacheImpl(url, 'back'); } catch { file = null; } }
  // Stamped as tried only when the database could have answered (it keeps backs), so a copy made before backs were kept is asked again after it is updated.
  db.prepare("UPDATE physical_games SET back_url = COALESCE(?, back_url), back_path = COALESCE(?, back_path), back_tried_at = CASE WHEN ? = 1 OR ? IS NOT NULL THEN datetime('now') ELSE back_tried_at END, updated_at = CASE WHEN ? IS NULL THEN updated_at ELSE datetime('now') END WHERE id = ?").run(url, file, lbHasBacks() ? 1 : 0, file, file, r.id);
  return Boolean(file);
}
const lbHasBacks = () => { try { return Boolean(launchboxStatus().has_backs); } catch { return false; } };

/** Only the disc picture, for a game that is already matched (a disc case on the shelf): its details are left exactly as they are. */
export async function fetchDisc(userId, id, { cacheImpl = cacheMedia, discImpl = lookupDiscDefault } = {}) {
  const r = own(userId, id);
  if (!r) throw Object.assign(new Error('That game is not on your shelf'), { status: 404 });
  if (r.disc_locked) return false;   // the person's own disc
  let url = null; try { url = await discImpl(r); } catch { url = null; }
  let file = null; if (url) { try { file = await cacheImpl(url, 'disc'); } catch { file = null; } }
  db.prepare("UPDATE physical_games SET disc_url = COALESCE(?, disc_url), disc_path = COALESCE(?, disc_path), disc_tried_at = datetime('now'), updated_at = CASE WHEN ? IS NULL THEN updated_at ELSE datetime('now') END WHERE id = ?").run(url, file, file, r.id);
  return Boolean(file);
}

/* One background run at a time looks up every game (anyone's) that has no match yet. With retry: true, games tried before are asked again too
   (for example after adding a provider key): only the games of the person asking (userId), so nobody spends the providers' allowance on someone else's
   shelf or undoes what they decided. Without a userId (code and tests, never a page) it means everyone's. */
const job = { running: false, total: 0, done: 0, found: 0, again: false, retry: new Set() };
export const matchJobStatus = () => ({ running: job.running, total: job.total, done: job.done, found: job.found });
// Games with no match yet, and (when the LaunchBox database is there) matched games that have no spine picture yet, or (a disc case) no disc picture yet.
// The picture checks are for matched games only: a game nothing was found for keeps no "spine looked for" date, and would otherwise be asked about on every run.
const pending = (retry) => db.prepare(`SELECT id, user_id, platform, meta_source IS NOT NULL AS matched FROM physical_games
  WHERE (meta_source IS NULL${retry ? '' : ' AND meta_tried_at IS NULL'})
     OR (meta_source IS NOT NULL AND ? = 1 AND ((spine_path IS NULL${retry ? '' : ' AND spine_tried_at IS NULL'})
                 OR (platform IN (${DISC_PLATFORMS.map((p) => `'${p}'`).join(',')}) AND disc_path IS NULL${retry ? '' : ' AND disc_tried_at IS NULL'}))
          OR (meta_source IS NOT NULL AND ? = 1 AND platform IN (${DISC_PLATFORMS.map((p) => `'${p}'`).join(',')}) AND back_path IS NULL AND back_locked = 0${retry ? '' : ' AND back_tried_at IS NULL'})) ORDER BY id`).all(launchbox.enabled ? 1 : 0, launchbox.enabled && lbHasBacks() ? 1 : 0);

// What a run has to do: what has never been tried (anyone's), and for each person who asked to look again, their own that were.
const EVERYONE = 'everyone';
function toLookUp(retry) {
  const list = new Map(pending(false).map((g) => [g.id, g]));
  if (retry.size) for (const g of pending(true)) if (retry.has(EVERYONE) || retry.has(g.user_id)) list.set(g.id, g);
  return [...list.values()].sort((a, b) => a.id - b.id);
}

export function startMatchJob({ retry = false, userId, enrichImpl, cacheImpl, spineImpl, discImpl, backImpl } = {}) {
  const again = retry ? [userId === undefined ? EVERYONE : Number(userId)] : [];
  if (job.running) { job.again = true; for (const who of again) job.retry.add(who); return matchJobStatus(); }
  const todo = toLookUp(new Set(again));
  if (!todo.length) return matchJobStatus();
  Object.assign(job, { running: true, total: todo.length, done: 0, found: 0, again: false, retry: new Set() });
  (async () => {
    try {
      let list = todo;
      while (list.length) {
        for (const g of list) {
          try {
            try { reuseArt(g.user_id, g.id); } catch { /* sharing must not stop the run */ }   // a picture another account has comes first: nothing to download
            if (g.matched) {
              const gotSpine = await fetchSpine(g.user_id, g.id, { cacheImpl, spineImpl });
              const gotDisc = isDiscPlatform(g.platform) ? await fetchDisc(g.user_id, g.id, { cacheImpl, discImpl }) : false;
              const gotBack = isDiscPlatform(g.platform) ? await fetchBack(g.user_id, g.id, { cacheImpl, backImpl }) : false;
              if (gotSpine || gotDisc || gotBack) job.found++;
            } else if (await matchOne(g.user_id, g.id, { enrichImpl, cacheImpl, spineImpl, discImpl, backImpl })) job.found++;
          } catch { /* one game must not stop the run */ }
          job.done++;
        }
        list = job.again ? toLookUp(job.retry) : [];
        job.total += list.length; job.again = false; job.retry = new Set();
      }
    } finally { job.running = false; }
  })();
  return matchJobStatus();
}

/** For tests: wait for the background run to finish. */
export async function matchJobIdle(timeoutMs = 10000) {
  const until = Date.now() + timeoutMs;
  while (job.running && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
}
