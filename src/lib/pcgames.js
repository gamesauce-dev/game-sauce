// "Get my PC games": the launcher on a person's PC reads the store launchers' own files (launcher/pcgames.mjs) and sends the list here. Nothing is
// saved until the person has seen what would change and said yes. Saving only adds and updates: no game is ever removed, and a title, cover or note
// the person has changed is left as it is. Only titles, the store's product ids, play time and last played arrive: no accounts, paths or files.
import db from '../db.js';
import { hashToken, randomToken } from './auth.js';
import { titleIdentity, freeAppId } from './titleid.js';
import { startDetailsJob } from './consoles.js';
import { forgetCollected } from './digitalcollect.js';

const LINK_MS = 5 * 60 * 1000;     // from pressing the button to the launcher's answer
const HELD_MS = 30 * 60 * 1000;    // how long a list waits to be looked at
const MAX_GAMES = 15000, MAX_LINKS = 200, MAX_HELD = 50;

/** Where a sent game is filed. GOG and Epic have their own store and badge; an Xbox game's console is not known, so it is plain Xbox. */
const SOURCES = { gog: { store: 'gog', platform: 'gog', label: 'GOG' }, epic: { store: 'epic', platform: 'epic', label: 'Epic Games' }, xbox: { store: 'xbox', platform: null, label: 'Xbox' } };

const links = new Map();   // hashToken(token) -> { userId, expires }
const held = new Map();    // userId -> { games, problems, at, expires }

const prune = (map, max) => {
  const now = Date.now();
  for (const [k, v] of map) if (v.expires <= now) map.delete(k);
  while (map.size >= max) map.delete(map.keys().next().value);
};

/** A one-time token the page hands to the launcher (gamesauce://library?...). */
export function mintLibraryToken(userId) {
  prune(links, MAX_LINKS);
  const token = randomToken(32);
  links.set(hashToken(token), { userId: Number(userId), expires: Date.now() + LINK_MS });
  return { token, expires_in: LINK_MS / 1000 };
}

/** GOG lists a game claimed through Amazon beside the same game bought: one game. */
const cleanName = (source, name) => {
  const t = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return source === 'gog' ? t.replace(/ - Amazon (Prime( Gaming)?|Luna)$/i, '') : t;
};
const whole = (v, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 && n <= max ? n : 0; };

/** What the launcher sent, checked and merged: one entry per store and title (the longest play time, the latest last-played). */
export function readGames(list) {
  const games = new Map();
  for (const g of Array.isArray(list) ? list.slice(0, MAX_GAMES) : []) {
    const source = String(g?.source || '');
    if (!Object.hasOwn(SOURCES, source)) continue;
    const name = cleanName(source, g.name), identity = titleIdentity(name), id = String(g.id ?? '');
    if (!identity || !/^[\w.:-]{1,120}$/.test(id)) continue;
    const key = source + '\n' + identity;
    const minutes = whole(g.minutes, 6_000_000), played = whole(g.last_played, 4_102_444_800);
    const had = games.get(key);
    if (!had) games.set(key, { key, source, identity, name, ids: [id], minutes, last_played: played });
    else { had.ids.push(id); had.minutes = Math.max(had.minutes, minutes); had.last_played = Math.max(had.last_played, played); }
  }
  return [...games.values()];
}

/** POST /api/launcher/library: public (the one-time token is the credential): { token, games: [{ source, id, name, minutes?, last_played? }], problems: [] }. */
export function libraryUploadHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const token = req.body?.token;
  const key = typeof token === 'string' && token.length >= 20 && token.length <= 100 ? hashToken(token) : null;
  const link = key ? links.get(key) : null;
  if (!link || link.expires <= Date.now()) return res.status(404).json({ error: 'This link has expired or was already used. Try again from game-sauce.' });
  links.delete(key);
  const games = readGames(req.body?.games);
  const problems = (Array.isArray(req.body?.problems) ? req.body.problems : []).slice(0, 10).map((p) => String(p).slice(0, 200));
  held.delete(link.userId);
  prune(held, MAX_HELD);
  held.set(link.userId, { games, problems, at: new Date().toISOString(), expires: Date.now() + HELD_MS });
  res.json({ ok: true, games: games.length });
}

const waiting = (userId) => { const h = held.get(Number(userId)); return h && h.expires > Date.now() ? h : null; };
export const discardHeld = (userId) => { held.delete(Number(userId)); };

/** Which saved game each sent one is: by the store's id first (the person may have renamed it), then by title. Each saved game is used once. */
function place(userId, games) {
  const rows = new Map();
  for (const { store } of Object.values(SOURCES)) rows.set(store, db.prepare('SELECT app_id, name, minutes, last_played, source_id FROM digital_games WHERE user_id = ? AND store = ?').all(userId, store));
  const used = new Set(), found = new Map();
  const take = (g, row) => { if (row) { found.set(g.key, row); used.add(SOURCES[g.source].store + '\n' + row.app_id); } };
  const free = (g) => rows.get(SOURCES[g.source].store).filter((r) => !used.has(SOURCES[g.source].store + '\n' + r.app_id));
  for (const g of games) take(g, free(g).find((r) => r.source_id && g.ids.includes(r.source_id)));
  for (const g of games) if (!found.has(g.key)) take(g, free(g).find((r) => titleIdentity(r.name) === g.identity));
  return { rows, found };
}
const changes = (g, row) => g.minutes > row.minutes || g.last_played > (row.last_played || 0);

/** The list that is waiting, as the page shows it: per store, what is new (each game, so it can be left out) and how many would change. */
export function preview(userId) {
  const h = waiting(userId);
  if (!h) return { waiting: false };
  const { found } = place(userId, h.games);
  const stores = Object.entries(SOURCES).map(([source, s]) => {
    const mine = h.games.filter((g) => g.source === source);
    const added = mine.filter((g) => !found.has(g.key));
    const updated = mine.filter((g) => found.has(g.key) && changes(g, found.get(g.key))).length;
    return { source, label: s.label, total: mine.length, updated, unchanged: mine.length - added.length - updated,
      new: added.map((g) => ({ key: g.key, name: g.name, minutes: g.minutes })).sort((a, b) => a.name.localeCompare(b.name)) };
  }).filter((s) => s.total > 0);
  return { waiting: true, at: h.at, stores, problems: h.problems };
}

/** Save the waiting list: only the stores ticked, leaving out any game keys given. */
export function apply(userId, { sources = [], skip = [] } = {}) {
  const h = waiting(userId);
  if (!h) throw Object.assign(new Error('The list has expired. Press Get my PC games again.'), { status: 410 });
  const wanted = new Set(Array.isArray(sources) ? sources : []), left = new Set(Array.isArray(skip) ? skip : []);
  const games = h.games.filter((g) => wanted.has(g.source) && !left.has(g.key));
  if (!games.length) throw Object.assign(new Error('Tick at least one store to bring in.'), { status: 400 });
  let added = 0, updated = 0;
  db.transaction(() => {
    const { rows, found } = place(userId, games);
    const taken = new Map([...rows].map(([store, list]) => [store, new Set(list.map((r) => r.app_id))]));
    const ins = db.prepare('INSERT INTO digital_games (user_id, store, app_id, name, platform, minutes, last_played, source_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const upd = db.prepare('UPDATE digital_games SET minutes = ?, last_played = ?, source_id = ? WHERE user_id = ? AND store = ? AND app_id = ?');
    for (const g of games) {
      const { store, platform } = SOURCES[g.source];
      const row = found.get(g.key);
      if (!row) {
        const ids = taken.get(store), appId = freeAppId(g.name, platform || store, (id) => ids.has(id));
        ids.add(appId);
        ins.run(userId, store, appId, g.name, platform, g.minutes, g.last_played || null, g.ids[0]);
        forgetCollected(userId, store, appId);
        added++;
        continue;
      }
      if (changes(g, row)) updated++;
      const id = g.ids.includes(row.source_id) ? row.source_id : g.ids[0];
      upd.run(Math.max(row.minutes, g.minutes), Math.max(row.last_played || 0, g.last_played) || null, id, userId, store, row.app_id);
    }
  })();
  held.delete(Number(userId));
  if (added) startDetailsJob();
  return { added, updated };
}
