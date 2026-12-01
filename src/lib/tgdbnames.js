// TheGamesDB sends a game's genres and publishers as its own id numbers. This turns them into names. Each name is asked for once and kept (the
// account has a monthly allowance), and a number with no name is left out: a number is never shown. It also repairs details saved as numbers before.
import db from '../db.js';

const KEYS = { genres: 'tgdb_genres', publishers: 'tgdb_publishers' };
const DAY_MS = 86400000;

const get = (key) => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
const set = (key, value) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
const known = (kind) => { try { return JSON.parse(get(KEYS[kind]) || '{}') || {}; } catch { return {}; } };

const isId = (v) => (typeof v === 'number' && Number.isInteger(v)) || (typeof v === 'string' && /^\d+$/.test(v.trim()));

/**
 * The names kept for these ids, asking TheGamesDB for any that are not kept yet. apiGet(path) answers like fetchJson ({ data } or { error });
 * without it only what is kept is used. Genres come as one list (asked for at most once a day); publishers are asked for by id, all in one request.
 * An id TheGamesDB has no name for is kept as '' so it is not asked for again.
 */
async function ensure(kind, ids, apiGet) {
  const names = known(kind);
  const missing = [...new Set(ids.map(Number))].filter((id) => !Object.hasOwn(names, id));
  if (!missing.length || !apiGet) return names;
  if (kind === 'genres' && Date.now() - Number(get('tgdb_genres_asked') || 0) < DAY_MS) return names;
  const result = await apiGet(kind === 'genres' ? 'Genres' : `Publishers/ByPublisherID?id=${missing.slice(0, 100).join(',')}`);
  const list = result?.data?.data?.[kind];
  if (!list || typeof list !== 'object') return names;   // no answer: asked again another time
  for (const x of Object.values(list)) if (isId(x?.id) && x.name) names[Number(x.id)] = String(x.name);
  if (kind === 'genres') set('tgdb_genres_asked', String(Date.now()));
  else for (const id of missing.slice(0, 100)) if (!Object.hasOwn(names, id)) names[id] = '';
  set(KEYS[kind], JSON.stringify(names));
  return names;
}

/** One value of a game's genres or publishers (a number, a name, or an object) as a name, or null. */
const nameOf = (v, names) => {
  if (v && typeof v === 'object') return v.name || v.genre || (isId(v.id) ? names[Number(v.id)] || null : null);
  if (isId(v)) return names[Number(v)] || null;
  return v ? String(v) : null;
};

/** For a page of search results: returns (game) → { genre, publisher } in words. Only the first publisher is shown. */
export async function tgdbNamer(games, apiGet) {
  const listOf = (v) => (Array.isArray(v) ? v : []);
  const genres = await ensure('genres', games.flatMap((g) => listOf(g.genres).filter(isId)), apiGet);
  const publishers = await ensure('publishers', games.map((g) => listOf(g.publishers)[0]).filter(isId), apiGet);
  return (game) => ({
    genre: Array.isArray(game.genres) ? game.genres.map((v) => nameOf(v, genres)).filter(Boolean).join(', ') || null : (typeof game.genres === 'string' ? game.genres : null),
    publisher: nameOf(listOf(game.publishers)[0], publishers)
  });
}

/* ───────── details saved as numbers ───────── */

const NUMBERS = /^\s*\d+(\s*,\s*\d+)*\s*$/;
const idsIn = (text) => String(text).split(',').map((x) => Number(x.trim()));

/**
 * Every saved genre or publisher that is only numbers and came from TheGamesDB, as { kind, ids, write(names) }. Text anyone typed is never matched,
 * and details from another provider or edited by hand (their source is not TheGamesDB) are left alone.
 */
function savedNumbers() {
  const found = [];
  for (const table of ['roms', 'physical_games']) {
    for (const [column, kind] of [['genre', 'genres'], ['publisher', 'publishers']]) {
      for (const r of db.prepare(`SELECT id, ${column} AS v FROM ${table} WHERE meta_source LIKE 'thegamesdb%' AND ${column} GLOB '[0-9]*'`).all()) {
        if (!NUMBERS.test(r.v)) continue;
        found.push({ kind, ids: idsIn(r.v), write: (names) => db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ? AND ${column} = ?`).run(names.join(', ') || null, r.id, r.v) });
      }
    }
  }
  // Digital keeps these as lists inside the stored details: the shared ones, and a person's own copy of a match they picked.
  const stored = [
    ['digital_details', db.prepare('SELECT rowid AS id, json, NULL AS source FROM digital_details WHERE json IS NOT NULL').all()],
    ['digital_user_meta', db.prepare('SELECT rowid AS id, json, source FROM digital_user_meta WHERE json IS NOT NULL').all()]
  ];
  for (const [table, rows] of stored) {
    for (const r of rows) {
      let j; try { j = JSON.parse(r.json); } catch { continue; }
      if (!String(r.source || j?.source || '').startsWith('thegamesdb')) continue;
      for (const kind of ['genres', 'publishers']) {
        const list = j[kind];
        if (!Array.isArray(list) || !list.length || !list.every((v) => NUMBERS.test(String(v)))) continue;
        found.push({ kind, ids: list.flatMap(idsIn), write: (names) => {
          const now = JSON.parse(db.prepare(`SELECT json FROM ${table} WHERE rowid = ?`).get(r.id).json);
          now[kind] = names;
          db.prepare(`UPDATE ${table} SET json = ? WHERE rowid = ?`).run(JSON.stringify(now), r.id);
        } });
      }
    }
  }
  return found;
}

/** Put names in place of saved numbers. A value is only rewritten once every number in it has been answered for. Returns how many were rewritten. */
export async function repairNumberNames(apiGet = null) {
  let todo = savedNumbers();
  if (!todo.length) return 0;
  const names = {};
  for (const kind of Object.keys(KEYS)) {
    const ids = [...new Set(todo.filter((x) => x.kind === kind).flatMap((x) => x.ids))];
    names[kind] = await ensure(kind, ids, apiGet);
    for (let i = 100; kind === 'publishers' && i < ids.length; i += 100) names[kind] = await ensure(kind, ids.slice(i), apiGet);
  }
  const listed = Boolean(get('tgdb_genres_asked'));
  todo = savedNumbers();   // the answers took a moment: look again before writing
  let done = 0;
  db.transaction(() => {
    for (const x of todo) {
      const have = names[x.kind];
      // a genre number missing from a list we did receive has no name
      if (!x.ids.every((id) => Object.hasOwn(have, id) || (x.kind === 'genres' && listed))) continue;
      x.write(x.ids.map((id) => have[id]).filter(Boolean));
      done++;
    }
  })();
  return done;
}
