// "Get my PC games": the launcher on a person's PC reads the store launchers' own files (launcher/pcgames.mjs) and sends the list here. Nothing is
// saved until the person has seen what would change and said yes. Saving only adds and updates: no game is ever removed, and a title, cover or note
// the person has changed is left as it is. Only titles, the store's product ids, play time, last
// played and what is installed arrive: no accounts, paths or files.
import { knownOs } from './pcos.js';
import db from '../db.js';
import { hashToken, randomToken } from './auth.js';
import { titleIdentity, freeAppId, withoutMarks, withoutMachine, machineNamed } from './titleid.js';
import { startDetailsJob } from './consoles.js';
import { forgetCollected, moveCollected } from './digitalcollect.js';

const LINK_MS = 5 * 60 * 1000;     // from pressing the button to the launcher's answer
const HELD_MS = 30 * 60 * 1000;    // how long a list waits to be looked at
const MAX_GAMES = 15000, MAX_LINKS = 200, MAX_HELD = 50, MAX_INSTALLED = 3000, MAX_PCS = 10;
const PC_ID = /^[a-f0-9]{32}$/;

/** Where a sent game is filed. GOG and Epic have their own store and badge; an Xbox game's console is not known, and it is filed as that. */
const SOURCES = { gog: { store: 'gog', platform: 'gog', label: 'GOG' }, epic: { store: 'epic', platform: 'epic', label: 'Epic Games' }, xbox: { store: 'xbox', platform: 'xboxany', label: 'Xbox' },
  own: { store: 'pc', platform: 'pc', label: 'Added on this PC' } };

const links = new Map();   // hashToken(token) -> { userId, expires }
const held = new Map();    // userId -> { games, problems, at, expires }

const prune = (map, max) => {
  const now = Date.now();
  for (const [k, v] of map) if (v.expires <= now) map.delete(k);
  while (map.size >= max) map.delete(map.keys().next().value);
};

/** A one-time token the page hands to the launcher (gamesauce://library?...). */
export function mintLibraryToken(userId, pc) {
  prune(links, MAX_LINKS);
  const token = randomToken(32);
  links.set(hashToken(token), { userId: Number(userId), pc: PC_ID.test(String(pc || '')) ? String(pc) : null, expires: Date.now() + LINK_MS });
  return { token, expires_in: LINK_MS / 1000 };
}

/** GOG lists a game claimed through Amazon beside the same game bought: one game. */
const cleanName = (source, name) => {
  const t = withoutMarks(name).slice(0, 200);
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

/**
 * Remember what is installed on one PC. Saved as it arrives (it only decides where a Play button shows), and only for the stores the
 * launcher could read, so a store it could not read keeps what it had. A game listed twice by a store is marked under both of its ids.
 */
export function saveInstalled(userId, pc, games, installed, read) {
  const stores = (Array.isArray(read) ? read : []).filter((x) => x === 'gog' || x === 'epic' || x === 'own' || x === 'steam');
  if (!pc || !stores.length) return 0;
  const list = (Array.isArray(installed) ? installed.slice(0, MAX_INSTALLED) : []).filter((g) => g && stores.includes(g.source) && /^[\w.-]{1,120}$/.test(String(g.id)));
  const ids = new Map();
  for (const g of list) {
    const all = games.find((x) => x.source === g.source && x.ids.includes(String(g.id)))?.ids || [String(g.id)];
    for (const id of all) ids.set(id, g.source);
  }
  const now = Date.now();
  db.transaction(() => {
    for (const s of stores) db.prepare('DELETE FROM digital_installed WHERE user_id = ? AND pc = ? AND source = ?').run(userId, pc, s);
    const put = db.prepare('INSERT OR REPLACE INTO digital_installed (user_id, pc, source, source_id, updated) VALUES (?, ?, ?, ?, ?)');
    for (const [id, source] of ids) put.run(userId, pc, source, id, now);
    // Noted even when no Steam game is installed: from then on this PC's Steam Play buttons follow the list, not the hand-set switch.
    if (stores.includes('steam')) put.run(userId, pc, 'steam', '', now);
    // A browser whose storage was cleared makes a new id: only the PCs heard from most recently are kept.
    for (const old of db.prepare('SELECT pc FROM digital_installed WHERE user_id = ? GROUP BY pc ORDER BY MAX(updated) DESC LIMIT -1 OFFSET ?').all(userId, MAX_PCS)) {
      db.prepare('DELETE FROM digital_installed WHERE user_id = ? AND pc = ?').run(userId, old.pc);
    }
  })();
  // Steam's own tools and runtimes are installed too: only games in the person's list are counted.
  const mine = new Set(db.prepare("SELECT app_id FROM digital_games WHERE user_id = ? AND store = 'steam'").all(userId).map((r) => r.app_id));
  return list.filter((g) => g.source !== 'steam' || mine.has(String(g.id))).length;
}

/**
 * Remember where each of your own games sits in one PC's launcher list, so it can be found there again. Replaced whole each time, because
 * removing one game moves all those after it: a game no longer in the list is left with no number.
 */
export function savePositions(userId, pc, games, read) {
  if (!pc || !(Array.isArray(read) && read.includes('own'))) return;
  const list = (Array.isArray(games) ? games.slice(0, MAX_GAMES) : []).filter((g) => g?.source === 'own' && /^[\w.-]{1,120}$/.test(String(g.id)) && whole(g.position, MAX_GAMES));
  const now = Date.now();
  db.transaction(() => {
    db.prepare('DELETE FROM digital_positions WHERE user_id = ? AND pc = ?').run(userId, pc);
    const put = db.prepare('INSERT OR IGNORE INTO digital_positions (user_id, pc, source_id, position, updated) VALUES (?, ?, ?, ?, ?)');
    for (const g of list) put.run(userId, pc, String(g.id), whole(g.position, MAX_GAMES), now);
    for (const old of db.prepare('SELECT pc FROM digital_positions WHERE user_id = ? GROUP BY pc ORDER BY MAX(updated) DESC LIMIT -1 OFFSET ?').all(userId, MAX_PCS)) {
      db.prepare('DELETE FROM digital_positions WHERE user_id = ? AND pc = ?').run(userId, old.pc);
    }
  })();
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
  const installed = saveInstalled(link.userId, link.pc, games, req.body?.installed, req.body?.installed_read);
  savePositions(link.userId, link.pc, req.body?.games, req.body?.installed_read);
  held.delete(link.userId);
  prune(held, MAX_HELD);
  held.set(link.userId, { games, problems, installed, os: knownOs(req.body?.os), at: new Date().toISOString(), expires: Date.now() + HELD_MS });
  res.json({ ok: true, games: games.length });
}

const waiting = (userId) => { const h = held.get(Number(userId)); return h && h.expires > Date.now() ? h : null; };
export const discardHeld = (userId) => { held.delete(Number(userId)); };

/** Where a sent game is filed. An Xbox one whose title ends in its machine goes to that console (or to PC). */
function filedAs(source, name) {
  const platform = source === 'xbox' ? machineNamed(name) : null;
  return platform ? { store: platform === 'pc' ? 'pc' : 'xbox', platform } : SOURCES[source];
}

/** Which saved game each sent one is: by the store's id first (the person may have renamed it), then by title. Each saved game is used once. */
function place(userId, games) {
  const rows = new Map();
  for (const store of [...Object.values(SOURCES).map((x) => x.store), 'pc']) {
    rows.set(store, db.prepare('SELECT store, app_id, name, minutes, last_played, source_id FROM digital_games WHERE user_id = ? AND store = ?').all(userId, store));
  }
  const used = new Set(), found = new Map();
  const at = (r) => r.store + '\n' + r.app_id;
  const take = (g, row) => { if (row) { found.set(g.key, row); used.add(at(row)); } };
  // An Xbox game may have been filed under PC: by the id it came with, or (when its title says PC) one already listed there.
  const free = (g) => {
    const mine = rows.get(SOURCES[g.source].store);
    if (g.source !== 'xbox') return mine.filter((r) => !used.has(at(r)));
    const forPc = filedAs(g.source, g.name).store === 'pc';
    return [...mine, ...rows.get('pc').filter((r) => forPc || g.ids.includes(r.source_id))].filter((r) => !used.has(at(r)));
  };
  const imported = db.prepare("SELECT store, app_id, name, minutes, last_played, source_id FROM digital_games WHERE user_id = ? AND store != 'steam' AND source_id IS NOT NULL").all(userId);
  for (const g of games) take(g, imported.find((r) => g.ids.includes(r.source_id) && !used.has(at(r))));
  for (const g of games) {
    if (found.has(g.key)) continue;
    take(g, free(g).find((r) => titleIdentity(r.name) === g.identity || (r.store === 'pc' && titleIdentity(r.name) === titleIdentity(withoutMachine(g.name)))));
  }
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
  return { waiting: true, at: h.at, stores, problems: h.problems, installed: h.installed };
}

/** Save the waiting list: only the stores ticked, leaving out any game keys given. */
export function apply(userId, { sources = [], skip = [] } = {}) {
  const h = waiting(userId);
  if (!h) throw Object.assign(new Error('The list has expired. Press Get my PC games again.'), { status: 410 });
  const wanted = new Set(Array.isArray(sources) ? sources : []), left = new Set(Array.isArray(skip) ? skip : []);
  const games = h.games.filter((g) => wanted.has(g.source) && !left.has(g.key));
  if (!games.length) throw Object.assign(new Error('Tick at least one store to bring in.'), { status: 400 });
  let added = 0, updated = 0;
  // The system a PC game is for, where it is known: your own games run on the PC that sent them (an older launcher does not say),
  // and an Xbox title filed under PC is a Windows game. Only ever fills a blank, so what a person recorded stays.
  const systemOf = (source) => (source === 'own' ? h.os : source === 'xbox' ? 'Windows' : null);
  const fillOs = db.prepare("UPDATE digital_games SET os = ? WHERE user_id = ? AND store = 'pc' AND platform = 'pc' AND app_id = ? AND COALESCE(os, '') = ''");
  db.transaction(() => {
    const { rows, found } = place(userId, games);
    const taken = new Map([...rows].map(([store, list]) => [store, new Set(list.map((r) => r.app_id))]));
    const ins = db.prepare('INSERT INTO digital_games (user_id, store, app_id, name, platform, minutes, last_played, source_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const upd = db.prepare('UPDATE digital_games SET minutes = ?, last_played = ?, source_id = ? WHERE user_id = ? AND store = ? AND app_id = ?');
    for (const g of games) {
      const { store, platform } = filedAs(g.source, g.name);
      const row = found.get(g.key);
      if (!row) {
        const ids = taken.get(store), appId = freeAppId(g.name, store, (id) => ids.has(id));
        ids.add(appId);
        ins.run(userId, store, appId, g.name, platform, g.minutes, g.last_played || null, g.ids[0]);
        forgetCollected(userId, store, appId);
        if (systemOf(g.source)) fillOs.run(systemOf(g.source), userId, appId);
        added++;
        continue;
      }
      if (changes(g, row)) updated++;
      const id = g.ids.includes(row.source_id) ? row.source_id : g.ids[0];
      upd.run(Math.max(row.minutes, g.minutes), Math.max(row.last_played || 0, g.last_played) || null, id, userId, row.store, row.app_id);
      if (row.store === 'pc' && systemOf(g.source)) fillOs.run(systemOf(g.source), userId, row.app_id);
    }
  })();
  held.delete(Number(userId));
  if (added) startDetailsJob();
  return { added, updated };
}

/**
 * Once: Xbox games imported before titles were read for their console are filed by it now. The game keeps its id, marks, cover and
 * details. A console the person chooses afterwards is left alone.
 */
export function fileImportedByTitle() {
  const done = 'pcgames_filed_by_title';
  if (db.prepare('SELECT 1 FROM app_settings WHERE key = ?').get(done)) return 0;
  let moved = 0;
  db.transaction(() => {
    for (const g of db.prepare("SELECT user_id, app_id, name FROM digital_games WHERE store = 'xbox' AND platform = 'xboxany' AND source_id IS NOT NULL").all()) {
      const platform = machineNamed(g.name);
      if (!platform) continue;
      const store = platform === 'pc' ? 'pc' : 'xbox';
      if (store === 'pc' && db.prepare("SELECT 1 FROM digital_games WHERE user_id = ? AND store = 'pc' AND app_id = ?").get(g.user_id, g.app_id)) continue;
      db.prepare("UPDATE digital_games SET store = ?, platform = ? WHERE user_id = ? AND store = 'xbox' AND app_id = ?").run(store, platform, g.user_id, g.app_id);
      if (store === 'pc') {
        for (const t of ['digital_marks', 'digital_user_meta']) db.prepare(`UPDATE ${t} SET store = 'pc' WHERE user_id = ? AND store = 'xbox' AND app_id = ?`).run(g.user_id, g.app_id);
        moveCollected(g.user_id, 'xbox', g.app_id, 'pc', g.app_id);
        db.prepare(`INSERT OR IGNORE INTO digital_details (store, app_id, json, fetched_at, found, cover_path)
          SELECT 'pc', app_id, json, fetched_at, found, cover_path FROM digital_details WHERE store = 'xbox' AND app_id = ?`).run(g.app_id);
      }
      moved++;
    }
    db.prepare("INSERT INTO app_settings (key, value) VALUES (?, '1')").run(done);
  })();
  return moved;
}
