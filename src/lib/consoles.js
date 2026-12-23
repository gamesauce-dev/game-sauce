// Console games in Digital: PlayStation (3, 4, 5), Nintendo (Switch 2, Switch, Wii, Wii U, 3DS, DS) and Xbox. There is no store login to read them from, so a person brings their
// list in from a CSV (platform, game title, country of the store it was bought from). The details and cover art are then looked up
// with the same providers the Library uses for ROMs, in the background, and cached like Steam's store details (shared by everyone,
// keyed by store + game). Nothing here can launch a game: consoles have no play button.
import fs from 'node:fs';
import db from '../db.js';
import { enrich, cacheMedia, steamgriddb } from './providers.js';
import { cleanText, parsePurchase } from './purchase.js';
import { knownOs, readOs, osText } from './pcos.js';
import { dlcKey, insertDlc, writePurchase, moveCollected, forgetCollected } from './digitalcollect.js';
import { decodeEntities } from './metadata.js';
import { titleIdentity, savedByName, placeTitle, freeAppId, withoutMarks, withoutMachine } from './titleid.js';
import { saveCover, dropCustomCover } from './storage.js';
import { sniffImage, MAX_COVER_BYTES } from './coverzip.js';

/** The console stores, one chip each in Digital. `meta` is the default list of Library platforms to search when a game has no console of its own. */
export const CONSOLE_STORES = {
  playstation: { label: 'PlayStation', short: 'PS', meta: ['ps4', 'ps5', 'ps3'] },
  nintendo: { label: 'Nintendo', short: 'NINTENDO', meta: ['switch', 'switch2', 'wii', 'wiiu', '3ds', 'nds'] },
  xbox: { label: 'Xbox', short: 'XBOX', meta: ['xboxseries', 'xboxone'] },
  pc: { label: 'PC', short: 'PC', meta: ['pc'] },
  // PC game stores, filled by "Get my PC games" (src/lib/pcgames.js): PC games, each store with its own chip.
  gog: { label: 'GOG', short: 'GOG', meta: ['pc'] },
  epic: { label: 'Epic Games', short: 'EPIC', meta: ['pc'] },
  ea: { label: 'EA', short: 'EA', meta: ['pc'] },
  ubisoft: { label: 'Ubisoft', short: 'UBISOFT', meta: ['pc'] }
};
export const isConsoleStore = (s) => Object.prototype.hasOwnProperty.call(CONSOLE_STORES, String(s || ''));

/**
 * Each store holds games from several consoles. A game carries the console it is for (its `platform`): that decides its badge and which Library
 * platform it is looked up as (`meta`, in order: a game not found as a PS5 game is tried as a PS4 one, and so on). The ids are unique across stores.
 */
export const CONSOLE_PLATFORMS = {
  ps2: { store: 'playstation', label: 'PlayStation 2', badge: 'PS2', meta: ['ps2'] },
  ps3: { store: 'playstation', label: 'PlayStation 3', badge: 'PS3', meta: ['ps3'] },
  ps4: { store: 'playstation', label: 'PlayStation 4', badge: 'PS4', meta: ['ps4', 'ps5'] },
  ps5: { store: 'playstation', label: 'PlayStation 5', badge: 'PS5', meta: ['ps5', 'ps4'] },
  psp: { store: 'playstation', label: 'PSP', badge: 'PSP', meta: ['psp'] },
  psvita: { store: 'playstation', label: 'PS Vita', badge: 'VITA', meta: ['psvita'] },
  switch2: { store: 'nintendo', label: 'Nintendo Switch 2', badge: 'SWITCH 2', meta: ['switch2', 'switch'] },
  switch: { store: 'nintendo', label: 'Nintendo Switch', badge: 'SWITCH', meta: ['switch', 'switch2'] },
  wii: { store: 'nintendo', label: 'Nintendo Wii', badge: 'WII', meta: ['wii'] },
  wiiu: { store: 'nintendo', label: 'Nintendo Wii U', badge: 'WII U', meta: ['wiiu'] },
  '3ds': { store: 'nintendo', label: 'Nintendo 3DS', badge: '3DS', meta: ['3ds'] },
  ds: { store: 'nintendo', label: 'Nintendo DS', badge: 'DS', meta: ['nds'] },
  xbox: { store: 'xbox', label: 'Xbox', badge: 'XBOX', meta: ['xbox'] },
  x360: { store: 'xbox', label: 'Xbox 360', badge: 'XBOX 360', meta: ['xbox360'] },
  xone: { store: 'xbox', label: 'Xbox One', badge: 'XBOX ONE', meta: ['xboxone', 'xboxseries'] },
  xsx: { store: 'xbox', label: 'Xbox Series X|S', badge: 'X|S', meta: ['xboxseries', 'xboxone'] },
  pc: { store: 'pc', label: 'PC', badge: 'PC', meta: ['pc'] },
  // Brought in from GOG Galaxy's Xbox list, which does not say which console: kept apart from the original Xbox until the person, or a CSV, says.
  xboxany: { store: 'xbox', label: 'Xbox (console unknown)', badge: 'XBOX ?', meta: ['xboxseries', 'xboxone', 'xbox360', 'pc', 'xbox'] },
  gog: { store: 'gog', label: 'GOG', badge: 'GOG', meta: ['pc'] },
  epic: { store: 'epic', label: 'Epic Games', badge: 'EPIC', meta: ['pc'] },
  ea: { store: 'ea', label: 'EA', badge: 'EA', meta: ['pc'] },
  ubisoft: { store: 'ubisoft', label: 'Ubisoft', badge: 'UBISOFT', meta: ['pc'] }
};
/** A Digital console id (xone, xsx, ds...) as the Library platform slug its videos are kept under (xboxone, xboxseries, nds...). */
export const libSlug = (p) => CONSOLE_PLATFORMS[p]?.meta?.[0] || p || '';
const platformOf = (store, platform) => (CONSOLE_PLATFORMS[platform]?.store === store ? CONSOLE_PLATFORMS[platform] : null);
/** The name a game's platform is shown under (an Xbox game from before the consoles were told apart has none, so it is just Xbox). */
export const platformLabel = (store, platform) => platformOf(store, platform)?.label || CONSOLE_STORES[store]?.label || store;
const CONSOLE_LIST = Object.keys(CONSOLE_STORES);

const squash = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

/**
 * What a platform name in the CSV means, as { store, platform } (or null). PlayStation: "PS3", "PlayStation 4", "PS5 Pro"...; Nintendo: "Switch 2",
 * "Switch" (Lite and OLED too), "Wii", "Wii U", "3DS" (2DS and New 3DS too), "DS" (DSi and DS Lite too); Xbox: "Xbox" → xbox, "Xbox 360" → x360,
 * "Xbox One" → xone, "Xbox Series X|S" (or "X|S", "XSX") → xsx. A leading Sony, Nintendo or Microsoft is ignored.
 */
export function platformFor(platformName) {
  const s = squash(platformName).replace(/^(sony|nintendo|microsoft)/, '');
  if (!s) return null;
  const is = (platform) => ({ store: CONSOLE_PLATFORMS[platform].store, platform });
  if (s === 'pc' || knownOs(s)) return is('pc');   // "Windows", "Mac" and "Linux" name the PC and which system
  const ps = /^(?:ps|playstation|psn)([2345])(?:pro|slim)?$/.exec(s);
  if (ps) return is('ps' + ps[1]);
  if (/^(?:psp|pspgo|playstationportable)$/.test(s)) return is('psp');
  if (/^(?:psvita|vita|psv|playstationvita)$/.test(s)) return is('psvita');
  if (/^(?:switch2|ns2)/.test(s)) return is('switch2');
  if (/^(?:switch|ns)(?:lite|oled)?$/.test(s)) return is('switch');
  if (s === 'wiiu') return is('wiiu');
  if (s === 'wii') return is('wii');
  if (/^(?:new)?n?[32]ds(?:xl|ll)?$/.test(s)) return is('3ds');
  if (/^n?dsi?(?:lite|xl|ll)?$/.test(s)) return is('ds');
  if (s.includes('360') || s === 'x360') return is('x360');
  if (s.includes('series') || ['xs', 'xsx', 'xss', 'xsxs', 'xbs'].includes(s)) return is('xsx');
  if (s.includes('one') || ['xb1', 'xone'].includes(s)) return is('xone');
  if (s.startsWith('xbox')) return is('xbox');
  return null;
}
export const storeFor = (platformName) => platformFor(platformName)?.store || null;

/* A game's id inside its store, and when two titles are the same game: src/lib/titleid.js */
export { appIdFor } from './titleid.js';
const savedGames = (userId, store) => db.prepare('SELECT app_id, name, platform FROM digital_games WHERE user_id = ? AND store = ?').all(userId, store);

/* Countries people buy from, with the address each store uses for that country's site. */
const COUNTRIES = {
  AU: ['Australia', 'en-au'], NZ: ['New Zealand', 'en-nz'], US: ['United States', 'en-us'], CA: ['Canada', 'en-ca'], GB: ['United Kingdom', 'en-gb'],
  IE: ['Ireland', 'en-ie'], JP: ['Japan', 'ja-jp'], DE: ['Germany', 'de-de'], FR: ['France', 'fr-fr'], ES: ['Spain', 'es-es'], IT: ['Italy', 'it-it'],
  NL: ['Netherlands', 'nl-nl'], BE: ['Belgium', 'fr-be'], AT: ['Austria', 'de-at'], CH: ['Switzerland', 'de-ch'], PT: ['Portugal', 'pt-pt'],
  SE: ['Sweden', 'sv-se'], DK: ['Denmark', 'da-dk'], NO: ['Norway', 'no-no'], FI: ['Finland', 'fi-fi'], PL: ['Poland', 'pl-pl'],
  BR: ['Brazil', 'pt-br'], MX: ['Mexico', 'es-mx'], AR: ['Argentina', 'es-ar'], CL: ['Chile', 'es-cl'], HK: ['Hong Kong', 'en-hk'],
  SG: ['Singapore', 'en-sg'], MY: ['Malaysia', 'en-my'], IN: ['India', 'en-in'], KR: ['South Korea', 'ko-kr'], TW: ['Taiwan', 'zh-hant-tw'],
  ZA: ['South Africa', 'en-za'], AE: ['United Arab Emirates', 'en-ae'], SA: ['Saudi Arabia', 'en-sa']
};
const COUNTRY_ALIASES = {
  usa: 'US', america: 'US', unitedstatesofamerica: 'US', uk: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', britain: 'GB', greatbritain: 'GB',
  korea: 'KR', southkorea: 'KR', uae: 'AE', holland: 'NL', aus: 'AU', oz: 'AU'
};

/** "Australia", "AU", "au", "AUS" → { code: 'AU', name: 'Australia', locale: 'en-au' }. Unknown text is kept as written, with no store address. */
export function countryFor(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const s = squash(raw);
  let code = null;
  if (/^[a-z]{2}$/.test(s)) code = s.toUpperCase() === 'UK' ? 'GB' : s.toUpperCase();
  if (!COUNTRIES[code]) code = COUNTRY_ALIASES[s] || Object.keys(COUNTRIES).find((k) => squash(COUNTRIES[k][0]) === s) || null;
  if (!code) return { code: null, name: raw.slice(0, 60), locale: null };
  return { code, name: COUNTRIES[code][0], locale: COUNTRIES[code][1] };
}

/** The store's own search page for a game, on that country's site (US when the country is unknown). */
export function storeUrl(store, title, country) {
  const loc = countryFor(country)?.locale || 'en-us';
  const q = encodeURIComponent(String(title || ''));
  if (store === 'playstation') return `https://store.playstation.com/${loc}/search/${q}`;
  if (store === 'xbox') {
    const [lang, ...rest] = loc.split('-');
    return `https://www.xbox.com/${lang}-${rest.join('-').toUpperCase()}/search/results/games?q=${q}`;
  }
  return null;   // Nintendo's shops have no search address that works the same for every country
}

/* ───────── CSV import: src/lib/digitalimport.js ───────── */

export { importConsoleCsv } from './digitalimport.js';
export { digitalHolds } from './digitalcollect.js';
/** The platform names a CSV may use, as the messages list them. */
export const PLATFORM_NAMES_HELP = 'PS3, PS4, PS5, PSP, PS Vita, Switch 2, Switch, Wii, Wii U, 3DS, DS, Xbox, Xbox 360, Xbox One, Xbox Series X|S or PC';

/**
 * Add one console game by hand: a title, a console (an id such as ps5 or a name such as "PS5"), optionally the country of the store, and what was paid.
 * With a DLC title it is the DLC that is being recorded: a game already listed gains the DLC; otherwise the game is added with it, and what was paid
 * belongs to the DLC. Everything is checked before anything is saved.
 */
export function addConsoleGame(userId, { platform, title, country = '', dlc_title: dlcTitle = '', os = null, ...bought } = {}) {
  const pf = CONSOLE_PLATFORMS[platform] ? { store: CONSOLE_PLATFORMS[platform].store, platform } : platformFor(platform);
  if (!pf) throw Object.assign(new Error('Choose a platform from the list.'), { status: 400 });
  const name = decodeEntities(String(title || '').trim()).slice(0, 200);
  if (!titleIdentity(name)) throw Object.assign(new Error('Type the game\'s title.'), { status: 400 });
  const dlc = cleanText(dlcTitle, 200);
  if (String(dlcTitle || '').trim() && !dlcKey(dlc)) throw Object.assign(new Error('Type the DLC\'s title.'), { status: 400 });
  const values = parsePurchase(bought, userId, {});
  const { row: had, appId } = placeTitle(savedGames(userId, pf.store), name, pf.platform);
  if (had && !dlc) throw Object.assign(new Error('That game is already in your Digital list for this console.'), { status: 409 });
  db.transaction(() => {
    if (!had) {
      const c = countryFor(country);
      // a PC game's systems: what was ticked, or what the platform's own name said ("Mac")
      const systems = pf.platform === 'pc' ? osText([...readOs(os).systems, ...readOs(knownOs(platform) ? [platform] : []).systems]) : null;
      db.prepare('INSERT INTO digital_games (user_id, store, app_id, name, country, platform, os) VALUES (?, ?, ?, ?, ?, ?, ?)').run(userId, pf.store, appId, name, c ? (c.code || c.name) : null, pf.platform, systems);
      forgetCollected(userId, pf.store, appId);
    }
    if (dlc) insertDlc(userId, pf.store, appId, dlc, values);
    else writePurchase(userId, pf.store, appId, values);
  })();
  if (!had) startDetailsJob();
  return { store: pf.store, app_id: appId, name: had?.name || name, platform: pf.platform, game_added: !had, dlc_added: Boolean(dlc) };
}

/**
 * Change a console game's title and / or console. Its id in the store is made from both, so a different title or console moves the game to a new id: its marks, the person's own
 * details and cover go with it, and the shared details are looked up again under the new name. A disc on the shelf linked to it stays linked when only the
 * title changed, and is let go when the console changed. Returns the game's new { store, app_id, name, platform }.
 */
export function renameConsoleGame(userId, store, appId, { name, platform, keepCover = false } = {}) {
  const cur = db.prepare('SELECT name, platform FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  if (!cur) throw Object.assign(new Error('That game is not in your list'), { status: 404 });
  const newName = name === undefined ? cur.name : decodeEntities(String(name || '').trim()).slice(0, 200);
  if (!titleIdentity(newName)) throw Object.assign(new Error('The title cannot be empty.'), { status: 400 });
  let pf = { store, platform: cur.platform };
  if (platform && platform !== cur.platform) {
    pf = CONSOLE_PLATFORMS[platform] ? { store: CONSOLE_PLATFORMS[platform].store, platform } : platformFor(platform);
    if (!pf) throw Object.assign(new Error('Choose a console from the list.'), { status: 400 });
  }
  // The same title on the same console stays where it is: its id may be older than the rule that would make one today.
  let newId = String(appId);
  if (pf.store !== store || pf.platform !== cur.platform || titleIdentity(newName) !== titleIdentity(cur.name)) {
    const others = savedGames(userId, pf.store).filter((g) => !(pf.store === store && g.app_id === String(appId)));
    if (savedByName(others, newName, pf.platform)) throw Object.assign(new Error('That game is already in your Digital list for this console.'), { status: 409 });
    const taken = new Set(others.map((g) => g.app_id));
    newId = freeAppId(newName, pf.platform, (id) => taken.has(id));
  }
  const same = pf.store === store && newId === String(appId);
  db.transaction(() => {
    db.prepare('UPDATE digital_games SET store = ?, app_id = ?, name = ?, platform = ? WHERE user_id = ? AND store = ? AND app_id = ?').run(pf.store, newId, newName, pf.platform, userId, store, String(appId));
    if (!same) {
      for (const t of ['digital_marks', 'digital_user_meta']) db.prepare(`UPDATE ${t} SET store = ?, app_id = ? WHERE user_id = ? AND store = ? AND app_id = ?`).run(pf.store, newId, userId, store, String(appId));
      moveCollected(userId, store, appId, pf.store, newId);
      // keepCover (many games moved at once): a cover already found goes along, instead of being looked up again for the new platform
      if (keepCover) db.prepare(`INSERT OR IGNORE INTO digital_details (store, app_id, json, fetched_at, found, cover_path)
        SELECT ?, ?, json, fetched_at, found, cover_path FROM digital_details WHERE store = ? AND app_id = ? AND COALESCE(cover_path, '') != ''`).run(pf.store, newId, store, String(appId));
      if (pf.platform !== 'pc') db.prepare('UPDATE digital_games SET os = NULL WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, pf.store, newId);
      if (pf.platform === cur.platform) db.prepare('UPDATE physical_games SET digital_app_id = ? WHERE user_id = ? AND digital_app_id = ?').run(newId, userId, String(appId));
      else db.prepare('UPDATE physical_games SET digital_app_id = NULL, digital_made = 0 WHERE user_id = ? AND digital_app_id = ?').run(userId, String(appId));
    }
  })();
  if (!same) startDetailsJob();
  return { store: pf.store, app_id: newId, name: newName, platform: pf.platform };
}

/** Remove one console game from a person's list (its marks go too; the shared cached details stay for anyone else who owns it). */
export function removeConsoleGame(userId, store, appId) {
  if (!isConsoleStore(store)) throw Object.assign(new Error('Only console games can be removed here.'), { status: 400 });
  const found = removeConsoleRows(userId, store, appId);
  db.prepare('DELETE FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, store, String(appId));
  if (!found) throw Object.assign(new Error('That game is not in your list'), { status: 404 });
  return { removed: true };
}

/** A game's entry, its marks, what was paid and its DLC. Its own edits and cover are the caller's to decide (an import keeps them, for a game that comes back). */
export function removeConsoleRows(userId, store, appId) {
  const r = db.prepare('DELETE FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, store, String(appId));
  db.prepare('DELETE FROM digital_marks WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, store, String(appId));
  forgetCollected(userId, store, appId);
  db.prepare('UPDATE physical_games SET digital_app_id = NULL, digital_made = 0 WHERE user_id = ? AND digital_app_id = ?').run(userId, String(appId));   // a disc on the shelf no longer has a counterpart
  return r.changes > 0;
}

/* ───────── details and covers ───────── */

const splitList = (s) => String(s || '').split(/\s*[,;/]\s*/).map((x) => x.trim()).filter(Boolean);

/** A provider's record (the shape enrich() returns for ROMs) reduced to what the details window shows, in the same shape as Steam's. */
export function mapRecord(meta, platformSlug) {
  if (!meta || meta.error) return null;
  const txt = (v) => (typeof v === 'string' ? decodeEntities(v).trim() : v) || null;
  const media = meta.media || {};
  const shots = [media.screenshot, media.fanart, ...(Array.isArray(media.screenshots) ? media.screenshots : [])].filter((u) => typeof u === 'string' && /^https?:/i.test(u));
  return {
    name: txt(meta.title),
    description: String(txt(meta.description) || '').slice(0, 1500),
    developers: splitList(txt(meta.developer)).slice(0, 4),
    publishers: splitList(txt(meta.publisher)).slice(0, 4),
    release: meta.release_year ? String(meta.release_year) : null,
    genres: splitList(txt(meta.genre)).slice(0, 8),
    rating: Number.isFinite(Number(meta.rating)) && meta.rating !== null ? Number(meta.rating) : null,
    screenshots: [...new Set(shots)].slice(0, 6),
    source: meta.cover_source && meta.source ? `${meta.source} (cover: ${meta.cover_source})` : (meta.source || null),
    matched_platform: platformSlug,
    cover_url: meta.cover_url || media.box2d || null
  };
}

/** Platform rows as the providers expect them (the ScreenScraper / TheGamesDB ids come from the Library's platform table). */
function platformRow(slug) {
  const p = db.prepare('SELECT slug, name, family, screenscraper_id, tgdb_id FROM platforms WHERE slug = ?').get(slug);
  return p || { slug, name: slug };
}

/** The stores whose titles may end in the machine they are for. */
const MACHINE_STORES = new Set(['xbox', 'pc', 'gog', 'epic', 'ea', 'ubisoft']);

/** Look one console game up: each of its store's platforms in turn, keeping the first match that has a cover (or else the first match). */
export async function lookupConsoleGame(store, name, enrichImpl = enrich, platform = null, artImpl = (title) => steamgriddb.coverFor(title)) {
  let best = null, lastError = null;
  name = withoutMarks(name) || name;
  const slugs = platformOf(store, platform)?.meta || CONSOLE_STORES[store]?.meta || [];
  // The name as it is first. Only when that finds no cover, a PC store's or Xbox game is tried without the machine it names,
  // on that machine before the others.
  const tries = [[name, slugs]], bare = MACHINE_STORES.has(store) ? withoutMachine(name) : name;
  if (bare !== name) {
    const said = name.slice(bare.length).toLowerCase();
    const first = /series/.test(said) ? 'xboxseries' : /xbox one/.test(said) ? 'xboxone' : /win|pc/.test(said) ? 'pc' : null;
    tries.push([bare, slugs.includes(first) ? [first, ...slugs.filter((s) => s !== first)] : slugs]);
  }
  for (const [title, order] of tries) {
    for (const slug of order) {
      const meta = await enrichImpl({ title, platform: platformRow(slug), hashes: {}, filename: title, titleTrusted: true });
      if (meta?.error) { lastError = String(meta.error); continue; }
      const d = mapRecord(meta, slug);
      if (!d) continue;
      if (d.cover_url) return { details: d };
      if (!best) best = d;
    }
  }
  // A PC game no source has a picture for: SteamGridDB is asked by name alone, as it also has art for games that are not PC releases
  // as far as the other sources know (a recompiled console game, a fan game). Only when a key is saved.
  if (slugs.length === 1 && slugs[0] === 'pc') {
    const art = await artImpl(bare);
    if (art) return { details: { ...(best || { name, description: '', developers: [], publishers: [], release: null, genres: [], rating: null, screenshots: [], source: 'steamgriddb' }), cover_url: art } };
  }
  return best ? { details: best } : { details: null, error: lastError };
}

/** Fetch and cache the details for one game; returns what the window shows (or null when no provider knows it). */
export async function refreshConsoleDetails(store, appId, name, { enrichImpl = enrich, cacheImpl = cacheMedia, platform = null } = {}) {
  const { details, error } = await lookupConsoleGame(store, name, enrichImpl, platform);
  let coverPath = null;
  if (details?.cover_url) { try { coverPath = await cacheImpl(details.cover_url, 'box2d'); } catch { coverPath = null; } }
  const json = details ? JSON.stringify({ ...details, cover_url: undefined }) : (error ? JSON.stringify({ error }) : null);
  db.prepare(`INSERT INTO digital_details (store, app_id, json, fetched_at, found, cover_path) VALUES (?, ?, ?, datetime('now'), ?, ?)
    ON CONFLICT(store, app_id) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at, found = excluded.found, cover_path = excluded.cover_path`)
    .run(store, String(appId), json, details ? 1 : 0, coverPath);
  return details ? { ...details, cover_url: undefined } : null;
}

/** Cached details for the window: looked up on the spot when there are none yet, or when nothing was found more than a day ago. */
export async function getConsoleDetails(store, appId, name, opts) {
  const row = db.prepare("SELECT json, found, (julianday('now') - julianday(fetched_at)) AS age FROM digital_details WHERE store = ? AND app_id = ?").get(store, String(appId));
  if (row?.found) return JSON.parse(row.json);
  if (row && row.age < 1) return null;
  return refreshConsoleDetails(store, appId, name, opts);
}

/** Does this person have a cover of their own for the game (uploaded, or came with a match they picked)? */
export function hasOwnConsoleCover(userId, store, appId) {
  const own = db.prepare('SELECT cover_path FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  return Boolean(own?.cover_path && fs.existsSync(own.cover_path));
}

export function consoleCoverPath(store, appId, userId = null) {
  const own = userId == null ? null : db.prepare('SELECT cover_path FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  if (own?.cover_path && fs.existsSync(own.cover_path)) return own.cover_path;   // the cover a person picked by hand beats the shared one
  const row = db.prepare('SELECT cover_path FROM digital_details WHERE store = ? AND app_id = ?').get(store, String(appId));
  return row?.cover_path && fs.existsSync(row.cover_path) ? row.cover_path : null;
}

/* ───────── a person's own corrections to a console game's details ─────────
   Kept in digital_user_meta, apart from the cached details everyone shares. A field the person changed (by hand or through a match picked in the identify search)
   wins for them only; a field they never touched keeps following the shared details. */
const FIELDS = ['description', 'developers', 'publishers', 'release', 'genres', 'rating'];
const LISTS = new Set(['developers', 'publishers', 'genres']);
const userMeta = (userId, store, appId) => db.prepare('SELECT json, cover_path, source, updated_at FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
const sharedJson = (store, appId) => { try { return JSON.parse(db.prepare('SELECT json FROM digital_details WHERE store = ? AND app_id = ? AND found = 1').get(store, String(appId))?.json || 'null'); } catch { return null; } };

/** The shared details with the person's own corrections laid over them (null when there are neither). */
export function mergeDetails(shared, own) {
  let mine = null; try { mine = own?.json ? JSON.parse(own.json) : null; } catch { mine = null; }
  if (!shared && !mine) return null;
  const out = { ...(shared || { screenshots: [], source: null }) };
  for (const f of FIELDS) if (mine && mine[f] !== undefined && mine[f] !== null) out[f] = mine[f];
  if (mine?.source || own?.source) out.source = mine?.source || own.source;
  for (const f of LISTS) if (!Array.isArray(out[f])) out[f] = [];
  return out;
}

export function consoleDetailsFor(userId, store, appId, shared) {
  const own = userMeta(userId, store, appId);
  return { details: mergeDetails(shared ?? sharedJson(store, appId), own), custom: Boolean(own) };
}

const asList = (v) => (Array.isArray(v) ? v : splitList(v)).map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Edit by hand: description, developers, publishers, genres (lists may be comma separated text), release (year or date text), rating 0-5, and the store country. */
export function editConsoleGame(userId, store, appId, body = {}) {
  const game = db.prepare('SELECT 1 FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  if (!game) throw Object.assign(new Error('That game is not in your list'), { status: 404 });
  const shared = sharedJson(store, appId) || {};
  const cur = userMeta(userId, store, appId); let mine = {}; try { mine = cur?.json ? JSON.parse(cur.json) : {}; } catch { mine = {}; }
  for (const f of FIELDS) {
    if (body[f] === undefined) continue;
    let v;
    if (LISTS.has(f)) v = asList(body[f]);
    else if (f === 'rating') { const x = body[f] === null || body[f] === '' ? null : Number(body[f]); if (x !== null && !(Number.isFinite(x) && x >= 0 && x <= 5)) throw Object.assign(new Error('The rating must be between 0 and 5'), { status: 400 }); v = x; }
    else v = String(body[f] ?? '').trim().slice(0, f === 'description' ? 4000 : 40);
    // Only what differs from the shared details is a correction: a field left as it is keeps following the shared details.
    if (same(v, shared[f] ?? (LISTS.has(f) ? [] : (f === 'rating' ? null : '')))) delete mine[f]; else mine[f] = v;
  }
  if (body.os !== undefined) db.prepare("UPDATE digital_games SET os = CASE WHEN platform = 'pc' THEN ? ELSE NULL END WHERE user_id = ? AND store = ? AND app_id = ?").run(osText(body.os), userId, store, String(appId));
  if (body.country !== undefined) {
    const c = countryFor(body.country);
    db.prepare('UPDATE digital_games SET country = ? WHERE user_id = ? AND store = ? AND app_id = ?').run(c ? (c.code || c.name) : null, userId, store, String(appId));
  }
  const empty = !Object.keys(mine).length && !cur?.cover_path;
  if (empty) db.prepare('DELETE FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, store, String(appId));
  else db.prepare(`INSERT INTO digital_user_meta (user_id, store, app_id, json, cover_path, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, store, app_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`).run(userId, store, String(appId), JSON.stringify(mine), cur?.cover_path || null, cur?.source || null);
  return { custom: !empty };
}

/** A match picked in the identify search (the candidate POST /metadata/search returns): its details and cover become this person's own for the game. */
export async function applyConsoleMatch(userId, store, appId, cand, { cacheImpl = cacheMedia } = {}) {
  const game = db.prepare('SELECT 1 FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  if (!game) throw Object.assign(new Error('That game is not in your list'), { status: 404 });
  const c = cand || {};
  const text = (v) => (typeof v === 'string' ? decodeEntities(v).trim() : '') || null;
  const rec = {
    description: text(c.description)?.slice(0, 4000) || null,
    developers: splitList(text(c.developer)).slice(0, 4), publishers: splitList(text(c.publisher)).slice(0, 4), genres: splitList(text(c.genre)).slice(0, 8),
    release: c.release_year ? String(c.release_year) : null,
    rating: Number.isFinite(Number(c.rating)) && c.rating !== null && c.rating !== '' && Number(c.rating) >= 0 && Number(c.rating) <= 5 ? Number(c.rating) : null
  };
  const json = {}; for (const f of FIELDS) { const v = rec[f]; if (v !== null && !(Array.isArray(v) && !v.length)) json[f] = v; }
  const url = c.cover_url || c.media?.box2d || null;
  let coverPath = null; if (url) { try { coverPath = await cacheImpl(url, 'box2d'); } catch { coverPath = null; } }
  const source = String(c.source || 'manual').slice(0, 40);
  db.prepare(`INSERT INTO digital_user_meta (user_id, store, app_id, json, cover_path, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, store, app_id) DO UPDATE SET json = excluded.json, cover_path = COALESCE(excluded.cover_path, digital_user_meta.cover_path), source = excluded.source, updated_at = excluded.updated_at`)
    .run(userId, store, String(appId), JSON.stringify(json), coverPath, source);
  return { custom: true };
}

/** The person's own cover for a console game (a JPEG, PNG or WebP picture, up to 8 MB): theirs alone, and it wins over the shared one. */
export function setConsoleCover(userId, store, appId, buffer) {
  const game = db.prepare('SELECT 1 FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  if (!game) throw Object.assign(new Error('That game is not in your list'), { status: 404 });
  if (!buffer?.length) throw Object.assign(new Error('Choose an image first.'), { status: 400 });
  if (buffer.length > MAX_COVER_BYTES) throw Object.assign(new Error('That image is over 8 MB.'), { status: 400 });
  const type = sniffImage(buffer);
  if (!type) throw Object.assign(new Error('That file is not a JPEG, PNG or WebP image'), { status: 400 });
  const file = saveCover(buffer, `digital-${Number(userId)}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, type);
  dropCustomCover(userMeta(userId, store, appId)?.cover_path, 'digital-');
  db.prepare(`INSERT INTO digital_user_meta (user_id, store, app_id, json, cover_path, source, updated_at) VALUES (?, ?, ?, '{}', ?, NULL, datetime('now'))
    ON CONFLICT(user_id, store, app_id) DO UPDATE SET cover_path = excluded.cover_path, updated_at = excluded.updated_at`).run(userId, store, String(appId), file);
  return { own_cover: true };
}

/** Back to the shared cover: the person's own picture is forgotten (their edits, if any, stay). */
export function removeConsoleCover(userId, store, appId) {
  const cur = userMeta(userId, store, appId);
  if (!cur) return { own_cover: false };
  dropCustomCover(cur.cover_path, 'digital-');
  db.prepare("UPDATE digital_user_meta SET cover_path = NULL, updated_at = datetime('now') WHERE user_id = ? AND store = ? AND app_id = ?").run(userId, store, String(appId));
  let mine = {}; try { mine = cur.json ? JSON.parse(cur.json) : {}; } catch { mine = {}; }
  if (!Object.keys(mine).length && !cur.source) db.prepare('DELETE FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, store, String(appId));
  return { own_cover: false };
}

/** Forget this person's corrections and match: the game follows the shared details and cover again. */
export function clearConsoleMatch(userId, store, appId) {
  dropCustomCover(userMeta(userId, store, appId)?.cover_path, 'digital-');
  const r = db.prepare('DELETE FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, store, String(appId));
  return { cleared: r.changes > 0 };
}

/** Ask the providers about this one game again (the shared details are refreshed, as the Refresh button does for every game). */
export async function lookupConsoleAgain(userId, store, appId, opts) {
  const g = db.prepare('SELECT name, platform FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  if (!g) throw Object.assign(new Error('That game is not in your list'), { status: 404 });
  return refreshConsoleDetails(store, appId, g.name, { ...opts, platform: g.platform });
}



/* One background run at a time looks up every console game (anyone's) that has no details yet. With retry: true, games nothing was
   found for are tried again too (for example after adding a provider key). */
const job = { running: false, total: 0, done: 0, found: 0, again: false, retry: false };
export const detailsJobStatus = () => ({ running: job.running, total: job.total, done: job.done, found: job.found });

const pendingSql = (retry) => `SELECT g.store, g.app_id, MIN(g.name) AS name, MIN(g.platform) AS platform FROM digital_games g
  LEFT JOIN digital_details d ON d.store = g.store AND d.app_id = g.app_id
  WHERE g.store IN (${CONSOLE_LIST.map(() => '?').join(',')}) AND (d.app_id IS NULL${retry ? " OR d.found = 0 OR (d.found = 1 AND COALESCE(d.cover_path, '') = '')" : ''})
  GROUP BY g.store, g.app_id ORDER BY MIN(g.id)`;

export function startDetailsJob({ retry = false, enrichImpl, cacheImpl } = {}) {
  if (job.running) { job.again = true; job.retry = job.retry || retry; return detailsJobStatus(); }
  const todo = db.prepare(pendingSql(retry)).all(...CONSOLE_LIST);
  if (!todo.length) return detailsJobStatus();
  Object.assign(job, { running: true, total: todo.length, done: 0, found: 0, again: false, retry: false });
  (async () => {
    try {
      let list = todo;
      while (list.length) {
        for (const g of list) {
          try { if (await refreshConsoleDetails(g.store, g.app_id, g.name, { enrichImpl, cacheImpl, platform: g.platform })) job.found++; } catch { /* one game must not stop the run */ }
          job.done++;
        }
        // Games imported while this ran are picked up before it ends.
        list = job.again ? db.prepare(pendingSql(job.retry)).all(...CONSOLE_LIST) : [];
        job.total += list.length; job.again = false; job.retry = false;
      }
    } finally { job.running = false; }
  })();
  return detailsJobStatus();
}

/** For tests: wait for the background run to finish. */
export async function detailsJobIdle(timeoutMs = 10000) {
  const until = Date.now() + timeoutMs;
  while (job.running && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
}
