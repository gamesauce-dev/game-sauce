// Brings what was filed before titles in any script were told apart up to date, once: the sort_title of ROM Library and shelf games, and videos.
// Only titles the old rules lost letters or numbers of are touched. Nothing is removed.
//
// Splitting wrongly grouped ROMs must not let a limited account see anything it could not see before:
//   blocks       are on record under each file's own name already, so every game keeps its own
//   age ratings  a rating a game only had from a game it is no longer grouped with becomes its own, for an admin to change
// Titles that now compare as one (full-width and ordinary letters) share blocks and the strictest rating, which only holds more back.
import db from '../db.js';
import { sortTitle, oldSortTitle } from './metadata.js';
import { fileKey, ratingsBefore, holdRatings } from './ratings.js';
import { flushRecords } from './restrictions.js';
import { titleKey, oldTitleKey } from './titlekey.js';
import { siblingPlatforms } from './emumovies.js';
import { CONSOLE_PLATFORMS } from './consoles.js';

const DONE = 'titles_any_script';

/** The rows whose sort_title is to change, each with its new one as `next`. */
const toRefile = (sql) => db.prepare(sql).all()
  .map((r) => ({ ...r, next: sortTitle(r.title) }))
  .filter((r) => r.next !== oldSortTitle(r.title) && r.next !== r.sort_title);

function refileRoms() {
  flushRecords();   // every game's rating and blocks are on record as the old grouping had them
  const changed = toRefile('SELECT id, platform_id, title, sort_title FROM roms');
  if (!changed.length) return 0;

  const groups = new Map();   // the old groups being taken apart, by platform and old sort_title
  const rated = new Map();
  const noteRatings = (id) => { for (const was of ratingsBefore(id)) rated.set(was.id, was); };
  for (const r of changed) {
    if (!r.sort_title) { noteRatings(r.id); continue; }   // an empty sort_title never grouped anything
    const key = `${r.platform_id}|${r.sort_title}`;
    if (!groups.has(key)) { groups.set(key, r); noteRatings(r.id); }
  }
  const members = db.prepare('SELECT r.id, r.filename, r.source_path, r.storage_path, p.slug FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.platform_id = ? AND r.sort_title = ?');
  const apart = [...groups.values()].map((g) => ({ oldSort: g.sort_title, members: members.all(g.platform_id, g.sort_title) }));

  const write = db.prepare('UPDATE roms SET sort_title = ? WHERE id = ?');
  for (const r of changed) write.run(r.next, r.id);

  // Unblocking a game also takes blocks off by sort_title, to reach versions that have since been removed. Whose such a record was can no longer
  // be told, so it loses the old sort_title (it still holds by file name and fingerprint); the games still here get their present one.
  const forget = db.prepare('UPDATE game_blocks SET sort_title = NULL WHERE platform = ? AND sort_title = ?');
  const now = db.prepare('SELECT sort_title FROM roms WHERE id = ?');
  const point = db.prepare('UPDATE game_blocks SET sort_title = ? WHERE platform = ? AND file_key = ?');
  for (const g of apart) if (g.members.length) forget.run(g.members[0].slug, g.oldSort);
  for (const g of apart) for (const m of g.members) point.run(now.get(m.id).sort_title || null, m.slug, fileKey(m));

  flushRecords();
  holdRatings([...rated.values()]);
  return changed.length;
}

function refilePhysical() {
  const changed = toRefile('SELECT id, title, sort_title FROM physical_games');
  const write = db.prepare('UPDATE physical_games SET sort_title = ? WHERE id = ?');
  for (const r of changed) write.run(r.next, r.id);
  return changed.length;
}

/** Every title a video can have been kept for, from every list and account, by the key it was kept under then. */
function claimsByOldKey() {
  const titles = [
    ...db.prepare('SELECT p.slug AS platform, r.title FROM roms r JOIN platforms p ON p.id = r.platform_id').all(),
    ...db.prepare("SELECT p.slug AS platform, r.long_title AS title FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.long_title <> ''").all(),
    ...db.prepare('SELECT platform, title FROM physical_games').all(),
    ...db.prepare("SELECT platform, name AS title FROM digital_games WHERE store <> 'steam'").all()
      .map((g) => ({ ...g, platform: CONSOLE_PLATFORMS[g.platform]?.meta?.[0] || g.platform }))
  ];
  const claims = new Map();
  for (const t of titles) {
    const old = oldTitleKey(t.title);
    if (!old) continue;
    if (!claims.has(old)) claims.set(old, []);
    claims.get(old).push({ platform: t.platform, key: titleKey(t.title) });
  }
  return claims;
}

/**
 * A video kept under a key its title no longer has is copied (the record, not the file) to the title's new key, when one title alone used it.
 * When several different titles did, there is no telling whose it is: it stays where it is. No record is removed.
 */
function carryVideos() {
  const claims = claimsByOldKey();
  const copy = {
    game_videos: db.prepare(`INSERT INTO game_videos (platform, title_key, path, bytes, source, fetched_at, tried_at)
      VALUES (@platform, @key, @path, @bytes, @source, @fetched_at, @tried_at)
      ON CONFLICT(platform, title_key) DO UPDATE SET path = excluded.path, bytes = excluded.bytes, source = excluded.source,
        fetched_at = excluded.fetched_at, tried_at = excluded.tried_at WHERE game_videos.path IS NULL`),
    theme_videos: db.prepare('INSERT OR IGNORE INTO theme_videos (platform, title_key, path, bytes) VALUES (@platform, @key, @path, @bytes)'),
    game_music: db.prepare('INSERT OR IGNORE INTO game_music (platform, title_key, path, bytes) VALUES (@platform, @key, @path, @bytes)')
  };
  let carried = 0;
  for (const [table, insert] of Object.entries(copy)) {
    const rows = db.prepare(`SELECT * FROM ${table} WHERE path IS NOT NULL`).all();
    const kept = new Set(rows.map((r) => `${r.platform}\n${r.title_key}`));
    for (const row of rows) {
      // A gameplay video also plays for the same title on a console of the same generation that has none of its own.
      const borrowers = table === 'game_videos' ? siblingPlatforms(row.platform).filter((s) => !kept.has(`${s}\n${row.title_key}`)) : [];
      const keys = new Set((claims.get(row.title_key) || []).filter((c) => c.platform === row.platform || borrowers.includes(c.platform)).map((c) => c.key));
      if (keys.size !== 1) continue;
      const [key] = keys;
      if (key && key !== row.title_key) carried += insert.run({ ...row, key }).changes;
    }
  }
  return carried;
}

/** Runs once for a database (a restored older backup is brought up to date at the next start). Returns what changed, or null when done before. */
export function upgradeTitleKeys() {
  if (db.prepare('SELECT 1 FROM meta WHERE key = ?').get(DONE)) return null;
  return db.transaction(() => {
    const done = { roms: refileRoms(), physical: refilePhysical(), videos: carryVideos() };
    db.prepare("INSERT INTO meta (key, value) VALUES (?, '1')").run(DONE);
    return done;
  })();
}
