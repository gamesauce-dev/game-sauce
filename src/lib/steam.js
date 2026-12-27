// Steam, per person: a member's own Web API key + SteamID64 are kept encrypted, and the owned-games list (with hours played)
// is fetched from Steam's public Web API when they ask. Nothing here touches ROMs, and nothing is shared between members.
import fs from 'node:fs';
import { OPERATING_SYSTEMS, readOs } from './pcos.js';
import path from 'node:path';
import db from '../db.js';
import { encryptSecret, decryptSecret } from '../settings.js';
import { sortTitle } from './metadata.js';
import { refreshSteamArt } from './steamart.js';

/** The name as it files in a list: "The Darkness II" sits under D, like the Library. Digits and symbols fall under #. */
export const fileKey = (name) => sortTitle(String(name || '')) || String(name || '').toLowerCase();
export const bucketOf = (name) => { const c = fileKey(name).charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };

const STEAM = (process.env.GAMESAUCE_STEAM_API_BASE || 'https://api.steampowered.com').replace(/\/+$/, '');
const STORE = (process.env.GAMESAUCE_STEAM_STORE_BASE || 'https://store.steampowered.com').replace(/\/+$/, '');

export const looksLikeKey = (k) => /^[A-Fa-f0-9]{32}$/.test(String(k || '').trim());
export const looksLikeSteamId = (s) => /^7656119\d{10}$/.test(String(s || '').trim());

/** Pull the 17-digit SteamID64 out of what a person pastes: the number itself, or a steamcommunity.com/profiles/<id> link. */
export function parseSteamId(input) {
  const t = String(input || '').trim();
  if (looksLikeSteamId(t)) return t;
  const m = t.match(/steamcommunity\.com\/profiles\/(7656119\d{10})/i);
  return m ? m[1] : null;
}

export function getAccount(userId) {
  const r = db.prepare('SELECT steam_id, key_enc, last_sync, last_error FROM digital_accounts WHERE user_id = ? AND store = ?').get(userId, 'steam');
  return r || null;
}

/** What the page may see: that a key is saved, never the key itself. */
export function describeAccount(userId) {
  const a = getAccount(userId);
  const count = db.prepare("SELECT COUNT(*) AS n FROM digital_games WHERE user_id = ? AND store = 'steam'").get(userId).n;
  return { connected: Boolean(a), steam_id: a?.steam_id || null, last_sync: a?.last_sync || null, last_error: a?.last_error || null, games: count };
}

export function saveAccount(userId, steamId, key) {
  db.prepare(`INSERT INTO digital_accounts (user_id, store, steam_id, key_enc) VALUES (?, 'steam', ?, ?)
    ON CONFLICT(user_id, store) DO UPDATE SET steam_id = excluded.steam_id, key_enc = excluded.key_enc, last_error = NULL`).run(userId, steamId, encryptSecret(key));
}

export function removeAccount(userId) {
  db.prepare("DELETE FROM digital_marks WHERE user_id = ? AND store = 'steam'").run(userId);
  db.prepare("DELETE FROM digital_games WHERE user_id = ? AND store = 'steam'").run(userId);
  db.prepare("DELETE FROM digital_accounts WHERE user_id = ? AND store = 'steam'").run(userId);
}

/** Turn Steam's answer into plain rows. Playtime arrives in minutes. */
export function mapOwned(json) {
  const games = json?.response?.games;
  if (!Array.isArray(games)) return null;   // an empty response means a private profile, not zero games
  return games.filter((g) => Number.isFinite(Number(g.appid))).map((g) => ({
    appid: Number(g.appid),
    name: String(g.name || `App ${g.appid}`).slice(0, 200),
    minutes: Math.max(0, Number(g.playtime_forever) || 0),
    last_played: g.rtime_last_played ? Number(g.rtime_last_played) : null,
    img_icon: g.img_icon_url || null
  }));
}

/** Ask Steam, and store the result for this person. Returns { count } or throws an error whose message says what to do. */
export async function syncSteam(userId, fetchImpl = fetch) {
  const a = getAccount(userId);
  if (!a) throw Object.assign(new Error('Add your Steam key and Steam ID first (My account → Steam).'), { status: 400 });
  const key = decryptSecret(a.key_enc);
  if (!key) throw Object.assign(new Error('The saved key could not be read. Save it again.'), { status: 400 });
  const url = `${STEAM}/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${encodeURIComponent(a.steam_id)}&include_appinfo=1&include_played_free_games=1&format=json`;
  let res;
  try { res = await fetchImpl(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'game-sauce/0.2' } }); }
  catch { return fail(userId, 'Steam could not be reached. Try again in a moment.'); }
  if (res.status === 401 || res.status === 403) return fail(userId, 'Steam refused the key. Check it was copied in full (32 letters and numbers).');
  if (!res.ok) return fail(userId, `Steam answered with an error (${res.status}). Try again later.`);
  let json; try { json = await res.json(); } catch { return fail(userId, 'Steam sent something unreadable. Try again later.'); }
  const rows = mapOwned(json);
  if (!rows) return fail(userId, 'Steam returned no games. In Steam: Profile → Edit profile → Privacy settings, set "Game details" to Public, then try again.');
  const del = db.prepare("DELETE FROM digital_games WHERE user_id = ? AND store = 'steam'");
  const ins = db.prepare("INSERT INTO digital_games (user_id, store, app_id, name, minutes, last_played, img_icon) VALUES (?, 'steam', ?, ?, ?, ?, ?)");
  db.transaction(() => { del.run(userId); for (const g of rows) ins.run(userId, String(g.appid), g.name, g.minutes, g.last_played, g.img_icon); })();
  db.prepare("UPDATE digital_accounts SET last_sync = datetime('now'), last_error = NULL WHERE user_id = ? AND store = 'steam'").run(userId);
  await refreshSteamArt(userId, fetchImpl);
  return { count: rows.length };
}

function fail(userId, message) {
  db.prepare("UPDATE digital_accounts SET last_error = ? WHERE user_id = ? AND store = 'steam'").run(message, userId);
  throw Object.assign(new Error(message), { status: 502 });
}

/** Set one mark on one game: field is 'favourite' | 'hidden' | 'play' | 'physical'. The game must be in this person's list. */
export function setMark(userId, store, appId, field, value) {
  if (!['favourite', 'hidden', 'play', 'physical'].includes(field)) throw Object.assign(new Error('Unknown mark'), { status: 400 });
  const own = db.prepare('SELECT 1 FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
  if (!own) throw Object.assign(new Error('That game is not in your list'), { status: 404 });
  db.prepare(`INSERT INTO digital_marks (user_id, store, app_id, ${field}) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, store, app_id) DO UPDATE SET ${field} = excluded.${field}`).run(userId, store, String(appId), value ? 1 : 0);
  return db.prepare('SELECT favourite, hidden, play, physical FROM digital_marks WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId));
}

/** The person's own list for the page: store chips and tiles. Steam's cover art is a fixed public address per app id.
 *  Hidden games stay out unless asked for (hidden: 'show' adds them, 'only' lists only them); favourites: true lists only favourites. */
const ON_PC = "g.store != 'steam' AND EXISTS (SELECT 1 FROM digital_installed di WHERE di.user_id = g.user_id AND di.pc = ? AND di.source != 'steam' AND di.source_id = g.source_id)";
// Steam's Play: once the launcher has listed a PC's installed Steam games, that list decides it there; on any other PC, the hand-set switch does.
const STEAM_LISTED = "g.store = 'steam' AND EXISTS (SELECT 1 FROM digital_installed sl WHERE sl.user_id = g.user_id AND sl.pc = ? AND sl.source = 'steam')";
const STEAM_HERE = "EXISTS (SELECT 1 FROM digital_installed sh WHERE sh.user_id = g.user_id AND sh.pc = ? AND sh.source = 'steam' AND sh.source_id = g.app_id)";
const PLAY = `(CASE WHEN ${STEAM_LISTED} THEN ${STEAM_HERE} ELSE COALESCE(m.play, 0) END)`;   // takes the PC twice

export function listGames(userId, { store = '', stores = [], platforms = [], q = '', sort = 'name', favourites = false, nocover = false, installed = false, hidden = '', pc = '' } = {}) {
  if (nocover) forgetMissingConsoleCovers();
  const where = ['g.user_id = ?']; const args = [userId];
  if (store) { where.push('g.store = ?'); args.push(store); }
  // A whole store (stores) and / or single consoles (platforms): a game is in the list when it is in either. A console game saved before consoles were told apart has no
  // platform of its own and counts as its store's own console (Xbox).
  if (stores.length || platforms.length) {
    const parts = [];
    if (stores.length) { parts.push(`g.store IN (${stores.map(() => '?').join(',')})`); args.push(...stores); }
    // "os-windows", "os-mac" and "os-linux" are the chips under PC: PC games recorded for that operating system.
    const systems = platforms.map((p) => OPERATING_SYSTEMS.find((o) => p === `os-${o.toLowerCase()}`)).filter(Boolean);
    const consoles = platforms.filter((p) => !p.startsWith('os-'));
    if (consoles.length) { parts.push(`COALESCE(g.platform, CASE WHEN g.store = 'xbox' THEN 'xbox' END) IN (${consoles.map(() => '?').join(',')})`); args.push(...consoles); }
    for (const o of systems) { parts.push("(g.store = 'pc' AND g.os LIKE ?)"); args.push(`%${o}%`); }
    where.push(parts.length ? '(' + parts.join(' OR ') + ')' : '0');
  }
  if (q) {
    // The words match the name, and also the genres and developer Steam gave (from the cached store details; a game whose details have not been
    // fetched yet matches by name only). "action" finds Action games; "valve" finds Valve's.
    const like = '%' + String(q).replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    where.push("(g.name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM digital_details d WHERE d.store = g.store AND d.app_id = g.app_id AND d.found = 1 AND (d.json LIKE ? ESCAPE '\\')))");
    args.push(like, '%"' + String(q).replace(/[\\%_"]/g, (c) => c === '"' ? '' : '\\' + c) + '%');
  }
  if (favourites) where.push('COALESCE(m.favourite, 0) = 1');
  // No cover: console games with no picture yet (a Steam game's cover is Steam's own public picture, so those are never counted here).
  if (nocover) where.push("g.store != 'steam' AND COALESCE(NULLIF(um.cover_path, ''), NULLIF(dd.cover_path, '')) IS NULL");
  // "installed" = a Steam game whose play button is on here, or a PC game the launcher found on the PC this browser is on.
  if (installed) { where.push(`(${PLAY} = 1 OR ${ON_PC})`); args.push(String(pc), String(pc), String(pc)); }
  if (hidden === 'only') where.push('COALESCE(m.hidden, 0) = 1');
  else if (hidden !== 'show') where.push('COALESCE(m.hidden, 0) = 0');
  const order = sort === 'hours' ? 'g.minutes DESC, g.name COLLATE NOCASE' : sort === 'recent' ? 'COALESCE(g.last_played, 0) DESC, g.name COLLATE NOCASE' : sort === 'added' ? 'g.id DESC' : 'g.name COLLATE NOCASE';
  // Console games (PlayStation, Xbox) carry the country of the store they came from, and their cover is the picture downloaded for them.
  const rows = db.prepare(`SELECT g.id AS row_id, g.store, g.app_id, g.name, g.minutes, g.last_played, g.country, g.platform, g.os, COALESCE(um.cover_path, dd.cover_path) AS cover_path, dd.json AS details_json, um.json AS user_json,
      COALESCE(m.favourite, 0) AS favourite, COALESCE(m.hidden, 0) AS hidden, ${PLAY} AS play, (${STEAM_LISTED}) AS play_auto, COALESCE(m.physical, 0) AS physical,
      EXISTS (SELECT 1 FROM physical_games pg WHERE pg.user_id = g.user_id AND pg.digital_app_id = g.app_id AND g.store = 'xbox') AS disc_linked, g.source_id,
      (SELECT di.source FROM digital_installed di WHERE di.user_id = g.user_id AND di.pc = ? AND di.source_id = g.source_id) AS pc_source,
      (SELECT dp.position FROM digital_positions dp WHERE dp.user_id = g.user_id AND dp.pc = ? AND dp.source_id = g.source_id) AS launcher_position,
      sa.cover AS steam_cover, sa.header AS steam_header
    FROM digital_games g LEFT JOIN digital_marks m ON m.user_id = g.user_id AND m.store = g.store AND m.app_id = g.app_id
      LEFT JOIN digital_details dd ON dd.store = g.store AND dd.app_id = g.app_id
      LEFT JOIN digital_user_meta um ON um.user_id = g.user_id AND um.store = g.store AND um.app_id = g.app_id
      LEFT JOIN steam_art sa ON g.store = 'steam' AND sa.app_id = g.app_id
    WHERE ${where.join(' AND ')} ORDER BY ${order}`).all(String(pc), String(pc), String(pc), String(pc), String(pc), ...args);
  const byName = (a, b) => fileKey(a.name).localeCompare(fileKey(b.name), 'en', { numeric: true }) || String(a.name).localeCompare(String(b.name));
  // The year a game came out: the person's own correction first, then what the store or provider said ("16 Nov, 2004", "2019"). None sorts last.
  const yearOf = (r) => { for (const j of [r.user_json, r.details_json]) { try { const m = /(\d{4})/.exec(String(JSON.parse(j || 'null')?.release || '')); if (m) return Number(m[1]); } catch { /* not JSON */ } } return 9999; };
  if (sort === 'name') rows.sort(byName);
  else if (sort === '-name') rows.sort((a, b) => byName(b, a));
  else if (sort === 'platform') rows.sort((a, b) => String(a.platform || a.store).localeCompare(String(b.platform || b.store)) || byName(a, b));
  else if (sort === 'year') rows.sort((a, b) => yearOf(a) - yearOf(b) || byName(a, b));
  return rows.map(({ cover_path: coverPath, details_json: _dj, user_json: _uj, row_id: _id, source_id: sourceId, pc_source: pcSource, steam_cover: steamCover, steam_header: steamHeader, ...r }) => ({
    ...r,
    hours: Math.round((r.minutes / 60) * 10) / 10,
    cover_url: r.store === 'steam' ? steamCover || `https://cdn.cloudflare.steamstatic.com/steam/apps/${r.app_id}/library_600x900.jpg`
      : coverPath ? `/api/digital/cover/${encodeURIComponent(r.store)}/${encodeURIComponent(r.app_id)}?v=${encodeURIComponent(path.basename(coverPath))}` : null,
    cover_fallback_url: r.store === 'steam' ? steamHeader || `https://cdn.cloudflare.steamstatic.com/steam/apps/${r.app_id}/header.jpg` : null,
    // The launch link is only offered where the person switched "play" on for that game (not every game is installed).
    launch_url: r.store === 'steam' && r.play ? `steam://rungameid/${r.app_id}` : null,
    // Installed on the PC this browser is on: the page builds the launcher's link from this.
    pc_play: r.store !== 'steam' && pcSource ? { store: pcSource, id: sourceId } : null
  }));
}

/** Counts for the chips: everything visible, favourites, and hidden. */
/** The chips: for each store, how many (not hidden) games, for each console its own count, and for the PC games each operating system's. */
export function countStores(userId) {
  // GROUP BY 2, not "platform": that name would mean the column, and an Xbox game with no console would get a second XBOX chip.
  const rows = db.prepare(`SELECT g.store, COALESCE(g.platform, CASE WHEN g.store = 'xbox' THEN 'xbox' END) AS platform, COUNT(*) AS n
    FROM digital_games g LEFT JOIN digital_marks m ON m.user_id = g.user_id AND m.store = g.store AND m.app_id = g.app_id
    WHERE g.user_id = ? AND COALESCE(m.hidden, 0) = 0 GROUP BY g.store, 2`).all(userId);
  const stores = {}; const platforms = [];
  for (const r of rows) { stores[r.store] = (stores[r.store] || 0) + r.n; if (r.platform) platforms.push({ store: r.store, platform: r.platform, count: r.n }); }
  // A game for two systems counts under both. Only systems with a game are listed, in the one order.
  const recorded = db.prepare(`SELECT g.os FROM digital_games g LEFT JOIN digital_marks m ON m.user_id = g.user_id AND m.store = g.store AND m.app_id = g.app_id
    WHERE g.user_id = ? AND g.store = 'pc' AND g.os IS NOT NULL AND COALESCE(m.hidden, 0) = 0`).all(userId).map((r) => readOs(r.os).systems);
  const systems = OPERATING_SYSTEMS.map((system) => ({ system, count: recorded.filter((s) => s.includes(system)).length })).filter((s) => s.count);
  return { stores, platforms, systems };
}

/* A console game's cover can be recorded while its picture file is gone from the disk (a cleaned media folder, a restored backup without the media...).
 * The tile then showed nothing, yet the game was missing from the "No cover" filter, its count and "Fetch missing covers", which only looked at the record.
 * Forget the dead records so all three treat it as a game with no cover. The sweep reads each recorded path once, so at most once a minute. */
let lastCoverSweep = 0;
export function forgetMissingConsoleCovers(force = false) {
  if (!force && Date.now() - lastCoverSweep < 60_000) return 0;
  lastCoverSweep = Date.now();
  let n = 0;
  for (const table of ['digital_details', 'digital_user_meta']) {
    const clear = db.prepare(`UPDATE ${table} SET cover_path = NULL WHERE rowid = ?`);
    for (const r of db.prepare(`SELECT rowid AS id, cover_path FROM ${table} WHERE cover_path IS NOT NULL AND cover_path != ''`).all()) if (!fs.existsSync(r.cover_path)) { clear.run(r.id); n++; }
  }
  return n;
}

export function countGames(userId, pc = '') {
  forgetMissingConsoleCovers();
  const r = db.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN COALESCE(m.hidden, 0) = 0 THEN 1 ELSE 0 END) AS visible,
      SUM(CASE WHEN COALESCE(m.favourite, 0) = 1 AND COALESCE(m.hidden, 0) = 0 THEN 1 ELSE 0 END) AS favourites,
      SUM(CASE WHEN (${PLAY} = 1 OR (${ON_PC})) AND COALESCE(m.hidden, 0) = 0 THEN 1 ELSE 0 END) AS installed,
      SUM(CASE WHEN COALESCE(m.hidden, 0) = 1 THEN 1 ELSE 0 END) AS hidden,
      SUM(CASE WHEN g.store != 'steam' AND COALESCE(m.hidden, 0) = 0 AND COALESCE(NULLIF(um.cover_path, ''), NULLIF(dd.cover_path, '')) IS NULL THEN 1 ELSE 0 END) AS nocover
    FROM digital_games g LEFT JOIN digital_marks m ON m.user_id = g.user_id AND m.store = g.store AND m.app_id = g.app_id
      LEFT JOIN digital_details dd ON dd.store = g.store AND dd.app_id = g.app_id
      LEFT JOIN digital_user_meta um ON um.user_id = g.user_id AND um.store = g.store AND um.app_id = g.app_id
    WHERE g.user_id = ?`).get(String(pc), String(pc), String(pc), userId);
  return { total: r.total || 0, visible: r.visible || 0, favourites: r.favourites || 0, nocover: r.nocover || 0, installed: r.installed || 0, hidden: r.hidden || 0 };
}

/* ───────── store details (public; no key needed) ───────── */

const strip = (html) => String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+\n/g, '\n').trim();

/** Steam's appdetails answer, reduced to what the panel shows. Returns null when Steam has no store page for the app (delisted, DLC...). */
export function mapDetails(json, appId) {
  const e = json?.[String(appId)];
  if (!e || e.success !== true || !e.data) return null;
  const d = e.data;
  return {
    name: d.name || null,
    description: strip(d.short_description || d.about_the_game || '').slice(0, 1500),
    developers: (d.developers || []).slice(0, 4),
    publishers: (d.publishers || []).slice(0, 4),
    release: d.release_date?.date || null,
    genres: (d.genres || []).map((g) => g.description).slice(0, 8),
    categories: (d.categories || []).map((g) => g.description).slice(0, 8),
    metacritic: d.metacritic?.score || null,
    price: d.is_free ? 'Free' : (d.price_overview?.final_formatted || null),
    header: d.header_image || null,
    background: d.background_raw || d.background || null,
    screenshots: (d.screenshots || []).slice(0, 8).map((x) => x.path_thumbnail || x.path_full).filter(Boolean),
    platforms: Object.entries(d.platforms || {}).filter(([, v]) => v).map(([k]) => k),
    website: d.website || null
  };
}

/** Cached details for an app: fresh for 30 days (a game Steam has no page for is retried after a day). Fetched once, then shared. */
export async function getDetails(appId, fetchImpl = fetch) {
  const id = String(appId);
  if (!/^\d{1,10}$/.test(id)) throw Object.assign(new Error('Bad app id'), { status: 400 });
  const row = db.prepare("SELECT json, found, fetched_at, (julianday('now') - julianday(fetched_at)) AS age FROM digital_details WHERE store = 'steam' AND app_id = ?").get(id);
  if (row && row.age < (row.found ? 30 : 1)) return row.found ? JSON.parse(row.json) : null;
  let res;
  try { res = await fetchImpl(`${STORE}/api/appdetails?appids=${id}&l=english`, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'game-sauce/0.2' } }); }
  catch { if (row?.found) return JSON.parse(row.json); throw Object.assign(new Error('The Steam store could not be reached. Try again in a moment.'), { status: 502 }); }
  if (res.status === 429) { if (row?.found) return JSON.parse(row.json); throw Object.assign(new Error('Steam asked us to slow down. Try again in a minute.'), { status: 429 }); }
  if (!res.ok) { if (row?.found) return JSON.parse(row.json); throw Object.assign(new Error(`The Steam store answered with an error (${res.status}).`), { status: 502 }); }
  let json; try { json = await res.json(); } catch { throw Object.assign(new Error('The Steam store sent something unreadable.'), { status: 502 }); }
  const d = mapDetails(json, id);
  db.prepare("INSERT INTO digital_details (store, app_id, json, fetched_at, found) VALUES ('steam', ?, ?, datetime('now'), ?) ON CONFLICT(store, app_id) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at, found = excluded.found")
    .run(id, d ? JSON.stringify(d) : null, d ? 1 : 0);
  return d;
}
