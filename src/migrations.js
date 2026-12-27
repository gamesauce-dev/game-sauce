import fs from 'node:fs';
import { withoutMarks } from './lib/titleid.js';
import path from 'node:path';
import db from './db.js';
import { decodeEntities, parseFilename, sortTitle } from './lib/metadata.js';
import { scrubStoredSsLinks } from './lib/ssscrub.js';

// Bump when the schema changes in a way that needs an explicit migration step.
const SCHEMA_VERSION = 7;

db.exec(`
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

const version = Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0);

/* ── platforms: new columns for provider ids, family grouping and extensions ── */
const platformCols = new Set(db.prepare('PRAGMA table_info(platforms)').all().map((c) => c.name));
for (const [name, ddl] of [
  ['family', 'TEXT'],
  ['screenscraper_id', 'INTEGER'],
  ['tgdb_id', 'INTEGER'],
  ['extensions', 'TEXT']
]) {
  if (!platformCols.has(name)) db.exec(`ALTER TABLE platforms ADD COLUMN ${name} ${ddl}`);
}

/* ── roms: where the file actually lives ── */
const romCols = new Set(db.prepare('PRAGMA table_info(roms)').all().map((c) => c.name));
const romAdditions = [
  // A ROM can be owned in place (a folder we scan) or imported into our own storage.
  ['source_id', 'INTEGER REFERENCES sources(id) ON DELETE SET NULL'],
  // Original absolute path, preserved verbatim for in-place libraries.
  ['source_path', 'TEXT'],
  ['in_place', 'INTEGER NOT NULL DEFAULT 0'],
  ['missing', 'INTEGER NOT NULL DEFAULT 0'],
  ['last_seen_at', 'TEXT'],
  ['scanned_size', 'INTEGER'],
  ['scanned_mtime', 'INTEGER'],
  ['provider_media', 'TEXT'], // JSON: extra media (screenshot, fanart, wheel…)
  ['broken', 'INTEGER NOT NULL DEFAULT 0'], // 1 = marked as one the emulator cannot run (Big Screen: Mark as broken)
  ['multidisc_override', 'INTEGER'] // 1 = part of a multi-disc set, 0 = not, NULL = go by the file name (src/lib/multidisc.js)
];
for (const [name, ddl] of romAdditions) {
  if (!romCols.has(name)) db.exec(`ALTER TABLE roms ADD COLUMN ${name} ${ddl}`);
}

/* ── sources: the folders the user points us at ──
   Also created in db.js (before the roms.source_id column is added, because
   SQLite resolves that REFERENCES clause immediately). This block keeps the
   definition here for databases created before that reordering. */
db.exec(`
CREATE TABLE IF NOT EXISTS sources (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  path          TEXT NOT NULL UNIQUE,
  platform_hint TEXT,
  enabled       INTEGER NOT NULL DEFAULT 1,
  watch         INTEGER NOT NULL DEFAULT 1,
  recursive     INTEGER NOT NULL DEFAULT 1,
  ignore_globs  TEXT,
  last_scan_at  TEXT,
  last_scan_ms  INTEGER,
  last_scan_found INTEGER NOT NULL DEFAULT 0,
  last_scan_added INTEGER NOT NULL DEFAULT 0,
  last_scan_error TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// roms.source_id references sources, which is created after roms — SQLite allows
// the forward reference in ALTER TABLE, but the index has to come after both.
db.exec('CREATE INDEX IF NOT EXISTS idx_roms_source ON roms(source_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_roms_source_path ON roms(source_path)');

db.exec(`
CREATE TABLE IF NOT EXISTS scan_log (
  id         INTEGER PRIMARY KEY,
  source_id  INTEGER REFERENCES sources(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  found      INTEGER NOT NULL DEFAULT 0,
  added      INTEGER NOT NULL DEFAULT 0,
  updated    INTEGER NOT NULL DEFAULT 0,
  missing    INTEGER NOT NULL DEFAULT 0,
  skipped    INTEGER NOT NULL DEFAULT 0,
  error      TEXT
);
`);

/* ── provider cache, so a rescan does not burn API quota ── */
db.exec(`
CREATE TABLE IF NOT EXISTS metadata_cache (
  key         TEXT PRIMARY KEY,
  provider    TEXT NOT NULL,
  payload     TEXT NOT NULL,
  fetched_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
  .run(String(SCHEMA_VERSION));

export { SCHEMA_VERSION };
export default db;

/* ── v3: hidden ROMs ── */
const romColsV3 = new Set(db.prepare('PRAGMA table_info(roms)').all().map((c) => c.name));
for (const [name, ddl] of [
  // Separate from `favorite`: "show me this" and "keep this out of the way" are
  // different questions and a user may well want both.
  ['hidden', 'INTEGER NOT NULL DEFAULT 0'],
  ['hidden_at', 'TEXT']
]) {
  if (!romColsV3.has(name)) db.exec(`ALTER TABLE roms ADD COLUMN ${name} ${ddl}`);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_roms_hidden ON roms(hidden)');

/* ── DAT tables: datfiles + dat_entries live here (not dats.js) so every fresh
   database — app boot, tests, scripts — gets them even when nothing imports
   the DAT helpers first. dats.js only adds rows/queries, never schema. */
db.exec(`
CREATE TABLE IF NOT EXISTS datfiles (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  source        TEXT,
  version       TEXT,
  system_name   TEXT,
  platform_slug TEXT REFERENCES platforms(slug) ON DELETE SET NULL,
  filename      TEXT,
  entries       INTEGER NOT NULL DEFAULT 0,
  imported_at   TEXT NOT NULL DEFAULT (datetime('now')),
  imported_by   INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS dat_entries (
  id            INTEGER PRIMARY KEY,
  datfile_id    INTEGER NOT NULL REFERENCES datfiles(id) ON DELETE CASCADE,
  platform_slug TEXT NOT NULL,
  title         TEXT NOT NULL,
  rom_name      TEXT,
  size          INTEGER,
  crc32         TEXT,
  md5           TEXT,
  sha1          TEXT,
  status        TEXT NOT NULL DEFAULT 'verified',
  cloneof       TEXT
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_dat_sha1 ON dat_entries(sha1)');
db.exec('CREATE INDEX IF NOT EXISTS idx_dat_crc_size ON dat_entries(crc32, size)');
db.exec('CREATE INDEX IF NOT EXISTS idx_dat_datfile ON dat_entries(datfile_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_dat_platform ON dat_entries(platform_slug)');

/* ── v4: harden dedupe — sha1 UNIQUE index (SQLite treats NULLs as distinct,
   so rows without hashes are unaffected) + a dat_entries sha1 index ── */
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_roms_sha1_unique ON roms(sha1)');
db.exec('CREATE INDEX IF NOT EXISTS idx_dat_entries_sha1 ON dat_entries(sha1)');

/* ── v5: emulator vault — your own emulator installers, catalogued like ROMs.
   Binaries enter only by YOUR hand (manual upload or "save official release"
   from the guide's GitHub). game-sauce never ships or fetches them itself. */
db.exec(`
CREATE TABLE IF NOT EXISTS emulators (
  id            INTEGER PRIMARY KEY,
  platform_slug TEXT,
  name          TEXT NOT NULL,
  version       TEXT,
  os            TEXT,
  arch          TEXT,
  source        TEXT NOT NULL DEFAULT 'upload',
  source_url    TEXT,
  filename      TEXT NOT NULL,
  storage_path  TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  sha1          TEXT,
  notes         TEXT,
  downloaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (sha1)
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_emulators_platform ON emulators(platform_slug)');

/* ── v6: per-user favourites + download attribution.
   Favourites were a single global flag (roms.favorite). Keep that column as the
   legacy/system value, but track per-user stars in `favorites` so the "★ mine"
   stat is honest on a shared box. Downloads likewise gain user_id so "most
   downloaded" survives per-row, while existing rows stay attributed to nobody. */
db.exec(`
CREATE TABLE IF NOT EXISTS favorites (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rom_id     INTEGER NOT NULL REFERENCES roms(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, rom_id)
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_favorites_rom ON favorites(rom_id)');
const dlCols = new Set(db.prepare('PRAGMA table_info(downloads)').all().map((c) => c.name));
if (!dlCols.has('user_id')) db.exec('ALTER TABLE downloads ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
// v7: kind column — separates manual downloads ('download') from browser-play
// streams ('play'). "Most downloaded" counts only kind='download'; old rows
// have NULL kind (counted as legacy/manual before the split).
if (!dlCols.has('kind')) db.exec("ALTER TABLE downloads ADD COLUMN kind TEXT");
db.exec("CREATE INDEX IF NOT EXISTS idx_downloads_kind ON downloads(kind)");
db.exec('CREATE INDEX IF NOT EXISTS idx_downloads_user ON downloads(user_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_downloads_rom ON downloads(rom_id)');

db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '7') ON CONFLICT(key) DO UPDATE SET value = '7'").run();

/* ── v8: per-user save states + battery saves (browser play).
   Rows belong to (user, rom); bytes live on disk under storage/saves/<user>/<rom>/.
   Rows cascade with user/ROM deletion; lib/saves.js removes the files. One
   battery save per (user, rom); states are capped per game (oldest dropped). */
db.exec(`
CREATE TABLE IF NOT EXISTS save_states (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rom_id     INTEGER NOT NULL REFERENCES roms(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('state','battery')),
  core       TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  file_path  TEXT NOT NULL,
  shot_path  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_save_states_user_rom ON save_states(user_id, rom_id)');
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_save_battery_one ON save_states(user_id, rom_id) WHERE kind = 'battery'");

db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '8') ON CONFLICT(key) DO UPDATE SET value = '8'").run();

/* ── v9: MAME short-name list (mame -listxml): zip name -> real title. */
db.exec(`
CREATE TABLE IF NOT EXISTS mame_names (
  name         TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  year         INTEGER,
  manufacturer TEXT,
  cloneof      TEXT,
  isbios       INTEGER NOT NULL DEFAULT 0,
  isdevice     INTEGER NOT NULL DEFAULT 0
);
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '9') ON CONFLICT(key) DO UPDATE SET value = '9'").run();

/* ── v10: small per-user key/value preferences (e.g. favourite match provider). */
db.exec(`
CREATE TABLE IF NOT EXISTS user_prefs (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key     TEXT NOT NULL,
  value   TEXT,
  PRIMARY KEY (user_id, key)
);
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '10') ON CONFLICT(key) DO UPDATE SET value = '10'").run();

/* ── v11: per-game browser-play override. NULL = platform/year default,
   1 = force Play on (if the platform has a core), 0 = force Play off. */
const romColsV11 = new Set(db.prepare('PRAGMA table_info(roms)').all().map((c) => c.name));
if (!romColsV11.has('play_override')) db.exec('ALTER TABLE roms ADD COLUMN play_override INTEGER');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '11') ON CONFLICT(key) DO UPDATE SET value = '11'").run();

/* ── v12: cover_locked — set when a person uploads their own cover; provider refreshes keep it. */
const romColsV12 = new Set(db.prepare('PRAGMA table_info(roms)').all().map((c) => c.name));
if (!romColsV12.has('cover_locked')) db.exec('ALTER TABLE roms ADD COLUMN cover_locked INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '12') ON CONFLICT(key) DO UPDATE SET value = '12'").run();

/* ── v13: keep_override — a person's choice in the duplicate finder. NULL = automatic, 1 = keep this copy, 0 = do not keep. */
const romColsV13 = new Set(db.prepare('PRAGMA table_info(roms)').all().map((c) => c.name));
if (!romColsV13.has('keep_override')) db.exec('ALTER TABLE roms ADD COLUMN keep_override INTEGER');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '13') ON CONFLICT(key) DO UPDATE SET value = '13'").run();

/* ── v14: is_system — BIOS / device / non-arcade entries. Kept (and downloadable) but out of the main library and out of metadata lookups. */
const romColsV14 = new Set(db.prepare('PRAGMA table_info(roms)').all().map((c) => c.name));
if (!romColsV14.has('is_system')) db.exec('ALTER TABLE roms ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '14') ON CONFLICT(key) DO UPDATE SET value = '14'").run();

/* ── v15: favourites are per person only. The old global roms.favorite flag is no longer read or written. */
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '15') ON CONFLICT(key) DO UPDATE SET value = '15'").run();

/* ── v16: hiding is per person. A person's hidden games are theirs alone; System (admin) is the system-wide way to tuck games away.
   Existing shared hides are handed to the oldest admin so nothing changes for them and nothing leaks to other people. */
db.exec(`
CREATE TABLE IF NOT EXISTS hidden_roms (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rom_id     INTEGER NOT NULL REFERENCES roms(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, rom_id)
);
CREATE INDEX IF NOT EXISTS idx_hidden_roms_user ON hidden_roms(user_id);
`);
if (!db.prepare("SELECT value FROM meta WHERE key = 'hide_migrated'").get()) {
  // A brand-new database has no users table yet (it is created later); there is nothing to hand over then.
  const haveUsers = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  const admin = haveUsers ? db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() : null;
  if (admin) db.prepare('INSERT OR IGNORE INTO hidden_roms (user_id, rom_id) SELECT ?, id FROM roms WHERE hidden = 1').run(admin.id);
  // Only mark done when there really was something to decide: with no admin yet, shared hides (if any) stay for the next start.
  if (admin || !haveUsers) db.prepare("INSERT INTO meta (key, value) VALUES ('hide_migrated', '1') ON CONFLICT(key) DO NOTHING").run();
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '16') ON CONFLICT(key) DO UPDATE SET value = '16'").run();

/* ── v17: tidy web-page codes ("&amp;") that earlier provider matches and name lists left in titles and details. */
if (!db.prepare("SELECT value FROM meta WHERE key = 'entities_cleaned'").get()) {
  const rows = db.prepare("SELECT id, title, developer, publisher, genre, description FROM roms WHERE title LIKE '%&%;%' OR developer LIKE '%&%;%' OR publisher LIKE '%&%;%' OR genre LIKE '%&%;%' OR description LIKE '%&%;%'").all();
  const upd = db.prepare('UPDATE roms SET title = ?, developer = ?, publisher = ?, genre = ?, description = ? WHERE id = ?');
  db.transaction(() => { for (const r of rows) upd.run(decodeEntities(r.title), decodeEntities(r.developer), decodeEntities(r.publisher), decodeEntities(r.genre), decodeEntities(r.description), r.id); })();
  for (const r of db.prepare("SELECT name, title, manufacturer FROM mame_names WHERE title LIKE '%&%;%' OR manufacturer LIKE '%&%;%'").all()) {
    db.prepare('UPDATE mame_names SET title = ?, manufacturer = ? WHERE name = ?').run(decodeEntities(r.title), decodeEntities(r.manufacturer), r.name);
  }
  db.prepare("INSERT INTO meta (key, value) VALUES ('entities_cleaned', '1') ON CONFLICT(key) DO NOTHING").run();
}
// The DAT list counts, for every DAT file, the games that matched one of its entries. Without an index on the game's
// dat_entry_id that count scanned the whole library for every entry (tens of seconds on a real collection, and the server
// answers one request at a time, so everything else stalled behind it).
// (The column itself is added by dats.js, which on a brand-new database loads after this file: an existing database gets
// the index here, a new one gets it from dats.js right after the column is created.)
if (db.prepare('PRAGMA table_info(roms)').all().some((c) => c.name === 'dat_entry_id')) {
  db.exec('CREATE INDEX IF NOT EXISTS idx_roms_dat_entry ON roms(dat_entry_id)');
}
/* ── v19: hidden_all — an admin can hide a game from EVERYONE (members cannot see or open it; the admin finds it under Hidden). Personal hiding (hidden_roms) is unchanged. */
if (!db.prepare('PRAGMA table_info(roms)').all().some((c) => c.name === 'hidden_all')) db.exec('ALTER TABLE roms ADD COLUMN hidden_all INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '19') ON CONFLICT(key) DO UPDATE SET value = '19'").run();

/* ── v20: a source can have several folders. A collection is often split across drives; the source keeps its single name and
   platform, its own folder stays in sources.path, and any further folders live here. */
db.exec(`
CREATE TABLE IF NOT EXISTS source_paths (
  id         INTEGER PRIMARY KEY,
  source_id  INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_id, path)
);
CREATE INDEX IF NOT EXISTS idx_source_paths_source ON source_paths(source_id);
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '20') ON CONFLICT(key) DO UPDATE SET value = '20'").run();

/* ── v21: platforms.icon — which pictogram a platform shows (console, handheld, disc, arcade...). NULL = the built-in default for
   that platform (see public/platform-icons.js). */
if (!db.prepare('PRAGMA table_info(platforms)').all().some((c) => c.name === 'icon')) db.exec('ALTER TABLE platforms ADD COLUMN icon TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '21') ON CONFLICT(key) DO UPDATE SET value = '21'").run();

/* ── v22: an admin's Hide now hides the game from members too, so every game an admin had already hidden for themselves is
   hidden from everyone (admins still see them under Hidden). */
if (Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0) < 22) try {
  db.exec("UPDATE roms SET hidden_all = 1 WHERE hidden_all = 0 AND id IN (SELECT hr.rom_id FROM hidden_roms hr JOIN users u ON u.id = hr.user_id WHERE u.role = 'admin')");
} catch { /* a brand-new database has no users yet: nothing to carry over */ }
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '22') ON CONFLICT(key) DO UPDATE SET value = '22'").run();

/* ── v23: collections belong to the person who made them. Each one gets a user_id; the name is unique per person (two people can
   both have "Favourites"). Collections that already exist go to the oldest admin. The table is rebuilt with foreign keys off, so
   the game links (collection_roms) are not wiped by the drop. */
if (Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0) < 23
    && !db.prepare('PRAGMA table_info(collections)').all().some((c) => c.name === 'user_id')) {
  let owner = null;
  try {   // a brand-new database has no users table yet: nothing to hand over, collections start empty
    owner = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get()?.id
      ?? db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()?.id ?? null;
  } catch { /* no users yet */ }
  db.pragma('foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(`
      CREATE TABLE collections_new (
        id          INTEGER PRIMARY KEY,
        user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        description TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (user_id, name)
      );`);
    db.prepare('INSERT INTO collections_new (id, user_id, name, description, created_at) SELECT id, ?, name, description, created_at FROM collections').run(owner);
    db.exec('DROP TABLE collections; ALTER TABLE collections_new RENAME TO collections; CREATE INDEX IF NOT EXISTS idx_collections_user ON collections(user_id);');
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
  finally { db.pragma('foreign_keys = ON'); }
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '23') ON CONFLICT(key) DO UPDATE SET value = '23'").run();

/* ── v24: a source can hide its games. sources.hide_games is the switch; roms.source_hidden is its mark on each game, kept in step
   (set when the switch is flipped, when a scan adds a game to that source, and cleared if the source is removed). Every list, count and
   search leaves marked games out; flipping the switch back shows them again, nothing is lost. Separate from sources.enabled (scanning). */
if (!db.prepare('PRAGMA table_info(sources)').all().some((c) => c.name === 'hide_games')) db.exec('ALTER TABLE sources ADD COLUMN hide_games INTEGER NOT NULL DEFAULT 0');
if (!db.prepare('PRAGMA table_info(roms)').all().some((c) => c.name === 'source_hidden')) db.exec('ALTER TABLE roms ADD COLUMN source_hidden INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '24') ON CONFLICT(key) DO UPDATE SET value = '24'").run();

/* ── v25: a colour per platform family, used for the family chips (and as the fallback for a platform that has no colour of its own).
   A family is only a label (platforms.family), so its colour lives in its own small table keyed by the family name. */
db.exec(`CREATE TABLE IF NOT EXISTS family_colours (
  family TEXT PRIMARY KEY,
  colour TEXT NOT NULL
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '25') ON CONFLICT(key) DO UPDATE SET value = '25'").run();

/* ── v26: platform logos. An admin can upload a picture per platform (nothing is supplied by the system). Kept in the database, like
   profile pictures, so a backup carries them; a separate table so the big picture never rides along with the platform list. */
db.exec(`CREATE TABLE IF NOT EXISTS platform_logos (
  slug    TEXT PRIMARY KEY,
  data    BLOB NOT NULL,
  type    TEXT NOT NULL,
  updated INTEGER NOT NULL
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '26') ON CONFLICT(key) DO UPDATE SET value = '26'").run();

/* ── v27: a logo per platform FAMILY (shown in the Library when several platforms of one family are picked; a family such as Arcade can
   carry a generic logo). Same rules as platform logos; keyed by the family name. */
db.exec(`CREATE TABLE IF NOT EXISTS family_logos (
  family  TEXT PRIMARY KEY,
  data    BLOB NOT NULL,
  type    TEXT NOT NULL,
  updated INTEGER NOT NULL
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '27') ON CONFLICT(key) DO UPDATE SET value = '27'").run();

/* ── v28: "light backing in dark mode" per logo. A logo drawn in black (many official ones) vanishes on the dark theme; with this set, the
   Library shows it on a light plate when the theme is dark. Off by default; one flag per platform logo and per family logo. */
for (const t of ['platform_logos', 'family_logos']) {
  if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'plate')) db.exec(`ALTER TABLE ${t} ADD COLUMN plate INTEGER NOT NULL DEFAULT 0`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '28') ON CONFLICT(key) DO UPDATE SET value = '28'").run();

/* ── v29: Digital (owned games from online stores), per person. Steam first. The key is stored encrypted (same scheme as provider keys). ── */
db.exec(`
  CREATE TABLE IF NOT EXISTS digital_accounts (
    user_id INTEGER NOT NULL, store TEXT NOT NULL, steam_id TEXT, key_enc TEXT, last_sync TEXT, last_error TEXT,
    PRIMARY KEY (user_id, store)
  );
  CREATE TABLE IF NOT EXISTS digital_games (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, store TEXT NOT NULL, app_id TEXT NOT NULL, name TEXT NOT NULL,
    minutes INTEGER NOT NULL DEFAULT 0, last_played INTEGER, img_icon TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_digital_user ON digital_games (user_id, store);
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '29') ON CONFLICT(key) DO UPDATE SET value = '29'").run();

/* ── v30: Digital marks (favourite / hidden / play button on), kept apart from the games list: a refresh replaces the list but keeps these. ── */
db.exec(`
  CREATE TABLE IF NOT EXISTS digital_marks (
    user_id INTEGER NOT NULL, store TEXT NOT NULL, app_id TEXT NOT NULL,
    favourite INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, play INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, store, app_id)
  );
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '30') ON CONFLICT(key) DO UPDATE SET value = '30'").run();

/* ── v31: cached Steam store details (description, developer, genres, screenshots...). Public information, shared by everyone. ── */
db.exec(`
  CREATE TABLE IF NOT EXISTS digital_details (
    store TEXT NOT NULL, app_id TEXT NOT NULL, json TEXT, fetched_at TEXT NOT NULL DEFAULT (datetime('now')), found INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (store, app_id)
  );
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '31') ON CONFLICT(key) DO UPDATE SET value = '31'").run();

/* ── v32: console games in Digital (PlayStation 4 / 5, Xbox), brought in from a CSV. Each game remembers the country of the store it was
   bought from, and the cached details keep the cover picture downloaded for it (Steam's covers come from Steam's own address instead). ── */
if (!db.prepare('PRAGMA table_info(digital_games)').all().some((c) => c.name === 'country')) db.exec('ALTER TABLE digital_games ADD COLUMN country TEXT');
if (!db.prepare('PRAGMA table_info(digital_details)').all().some((c) => c.name === 'cover_path')) db.exec('ALTER TABLE digital_details ADD COLUMN cover_path TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '32') ON CONFLICT(key) DO UPDATE SET value = '32'").run();


/* ── v33: Xbox games are told apart by console (Xbox, Xbox 360, Xbox One, Xbox Series X|S). Games imported before this have no console until
   the CSV is imported again, which fills it in. ── */
if (!db.prepare('PRAGMA table_info(digital_games)').all().some((c) => c.name === 'platform')) db.exec('ALTER TABLE digital_games ADD COLUMN platform TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '33') ON CONFLICT(key) DO UPDATE SET value = '33'").run();

/* ── v34: one PlayStation chip. PlayStation 4 and 5 games (stores 'ps4' and 'ps5') move to the one 'playstation' store, each keeping its console as its
   platform; their ids gain the console ("astro-bot" → "astro-bot-ps5") like Xbox's, so a title on both consoles is two games. Marks and the cached
   details move with them. Nintendo needs nothing here: it is new. ── */
mergePlaystationStores();
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '34') ON CONFLICT(key) DO UPDATE SET value = '34'").run();

/* ── v35: console games can be marked as owned on a physical disc or cartridge (a switch on the tile, private to the person like the other marks). ── */
if (!db.prepare('PRAGMA table_info(digital_marks)').all().some((c) => c.name === 'physical')) db.exec('ALTER TABLE digital_marks ADD COLUMN physical INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '35') ON CONFLICT(key) DO UPDATE SET value = '35'").run();

/* ── v36: Physical: games on the shelf (boxed discs, cartridges) with no ROM behind them. Each person's own list, filed under a Library
   platform slug; details and covers come from the same providers as the Library (matched automatically, or picked by hand). ── */
db.exec(`
  CREATE TABLE IF NOT EXISTS physical_games (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, platform TEXT NOT NULL,
    title TEXT NOT NULL, sort_title TEXT NOT NULL, dedupe_key TEXT NOT NULL,
    region TEXT, notes TEXT, release_year INTEGER, developer TEXT, publisher TEXT, genre TEXT, players INTEGER, rating REAL, description TEXT,
    cover_url TEXT, cover_path TEXT, meta_source TEXT, meta_synced_at TEXT, meta_tried_at TEXT,
    favourite INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, platform, dedupe_key)
  );
  CREATE INDEX IF NOT EXISTS idx_physical_user ON physical_games (user_id, platform);
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '36') ON CONFLICT(key) DO UPDATE SET value = '36'").run();

/* ── v37: Physical games can carry a spine picture (from the LaunchBox database) for the shelf view. ── */
for (const [col, type] of [['spine_url', 'TEXT'], ['spine_path', 'TEXT'], ['spine_tried_at', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} ${type}`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '37') ON CONFLICT(key) DO UPDATE SET value = '37'").run();

/* ── v38: the shape (width / height) of a Physical game's cover and spine pictures, so the shelf can size a spine and a pulled-out cover exactly. ── */
for (const col of ['cover_ar', 'spine_ar']) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} REAL`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '38') ON CONFLICT(key) DO UPDATE SET value = '38'").run();

/* ── v39: a person's own corrections to a console game's details (a hand match from the identify search, or edits), kept apart from the
   cached details everyone shares, so one person's change never alters another's list. ── */
db.exec(`
  CREATE TABLE IF NOT EXISTS digital_user_meta (
    user_id INTEGER NOT NULL, store TEXT NOT NULL, app_id TEXT NOT NULL, json TEXT, cover_path TEXT, source TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, store, app_id)
  );
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '39') ON CONFLICT(key) DO UPDATE SET value = '39'").run();

/* ── v40: Messages: a private one-to-one chat (each message can be deleted by either person for themselves, and recalled by its sender for a few minutes), and notices from
   the admin to everyone. See src/lib/messages.js for the rules. ── */
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL,
    body TEXT NOT NULL DEFAULT '', game TEXT, reply_to INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), read_at TEXT, recalled_at TEXT,
    del_sender INTEGER NOT NULL DEFAULT 0, del_recipient INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_messages_recipient ON messages (recipient_id, read_at);
  CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages (sender_id, recipient_id);
  CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT, author_id INTEGER, body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT
  );
  CREATE TABLE IF NOT EXISTS notice_state (
    user_id INTEGER NOT NULL, notice_id INTEGER NOT NULL, read_at TEXT, dismissed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, notice_id)
  );
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '40') ON CONFLICT(key) DO UPDATE SET value = '40'").run();

/* ── v41: a notice can be meant for the admins only ('admins'), such as "a new game-sauce is available". The default, 'all', is what an admin's own notices are. ── */
if (!db.prepare('PRAGMA table_info(notices)').all().some((c) => c.name === 'audience')) db.exec("ALTER TABLE notices ADD COLUMN audience TEXT NOT NULL DEFAULT 'all'");
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '41') ON CONFLICT(key) DO UPDATE SET value = '41'").run();

/** Move any 'ps4' / 'ps5' Digital rows to the one 'playstation' store (safe to run again: it does nothing when none are left). */
export function mergePlaystationStores() {
  db.transaction(() => {
    for (const old of ['ps4', 'ps5']) {
      db.prepare(`UPDATE digital_games SET platform = ?, app_id = app_id || '-' || ?, store = 'playstation' WHERE store = ?`).run(old, old, old);
      db.prepare(`UPDATE OR IGNORE digital_marks SET app_id = app_id || '-' || ?, store = 'playstation' WHERE store = ?`).run(old, old);
      db.prepare(`DELETE FROM digital_marks WHERE store = ?`).run(old);
      db.prepare(`UPDATE OR IGNORE digital_details SET app_id = app_id || '-' || ?, store = 'playstation' WHERE store = ?`).run(old, old);
      db.prepare(`DELETE FROM digital_details WHERE store = ?`).run(old);
    }
  })();
}

/* ── v42: platforms.badge — the text on that platform's cover badges and chips, when an admin wants something other than the default (Settings > Platforms). NULL = the default. ── */
if (!db.prepare('PRAGMA table_info(platforms)').all().some((c) => c.name === 'badge')) db.exec('ALTER TABLE platforms ADD COLUMN badge TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '42') ON CONFLICT(key) DO UPDATE SET value = '42'").run();

/* ── v43: Physical games can carry a disc picture (from the LaunchBox database) for the open case on the shelf. ── */
for (const [col, type] of [['disc_url', 'TEXT'], ['disc_path', 'TEXT'], ['disc_tried_at', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} ${type}`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '43') ON CONFLICT(key) DO UPDATE SET value = '43'").run();

/* ── v44: a Physical game can have a manual: a web link, or a file the person uploaded (src/lib/manuals.js). ── */
for (const [col, type] of [['manual_link', 'TEXT'], ['manual_path', 'TEXT'], ['manual_name', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} ${type}`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '44') ON CONFLICT(key) DO UPDATE SET value = '44'").run();

/* ── v45: a cover a person uploaded for a Physical game is kept (cover_locked): a later automatic match does not replace it. Picking a match by hand does. ── */
if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === 'cover_locked')) db.exec('ALTER TABLE physical_games ADD COLUMN cover_locked INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '45') ON CONFLICT(key) DO UPDATE SET value = '45'").run();

/* ── v46: a spine or disc picture a person uploaded is kept too (spine_locked, disc_locked): the background lookups never replace it. ── */
for (const col of ['spine_locked', 'disc_locked']) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '46') ON CONFLICT(key) DO UPDATE SET value = '46'").run();

/* ── v47: a Physical game can carry the back of its case (an upload, a folder import, or cut from a full wrap): shown when the case on the shelf is turned over. ── */
for (const [col, type] of [['back_url', 'TEXT'], ['back_path', 'TEXT'], ['back_tried_at', 'TEXT'], ['back_locked', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} ${type}`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '47') ON CONFLICT(key) DO UPDATE SET value = '47'").run();

/* ── v48: a Physical Xbox One / Series disc can have a counterpart in Digital. digital_app_id is that Digital game; digital_made says the shelf
   created it (so taking the disc off the shelf takes it out of Digital too; a Digital game that was already there is only marked, never removed). ── */
for (const [col, type] of [['digital_app_id', 'TEXT'], ['digital_made', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} ${type}`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '48') ON CONFLICT(key) DO UPDATE SET value = '48'").run();

/* ── v49: digital_off: a person untoggled this disc's Digital counterpart, so adding or importing discs never switches it back on by itself. ── */
if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === 'digital_off')) db.exec('ALTER TABLE physical_games ADD COLUMN digital_off INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '49') ON CONFLICT(key) DO UPDATE SET value = '49'").run();

/* ── v50: videos kept for games (src/lib/emumovies.js): one per platform and title, shared by everyone who has that game. path NULL = looked for and not found (asked again after a week). ── */
db.exec(`CREATE TABLE IF NOT EXISTS game_videos (
  platform TEXT NOT NULL, title_key TEXT NOT NULL, path TEXT, bytes INTEGER, source TEXT, fetched_at TEXT, tried_at TEXT,
  PRIMARY KEY (platform, title_key)
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '50') ON CONFLICT(key) DO UPDATE SET value = '50'").run();

/* ── v52: extra files for a Library game beyond its cover: a spine, a disc, a back and a manual (src/lib/romfiles.js), brought in by the picture importer. ── */
db.exec(`CREATE TABLE IF NOT EXISTS rom_files (
  rom_id INTEGER NOT NULL REFERENCES roms(id) ON DELETE CASCADE, kind TEXT NOT NULL, path TEXT NOT NULL, name TEXT, type TEXT, bytes INTEGER,
  PRIMARY KEY (rom_id, kind)
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '52') ON CONFLICT(key) DO UPDATE SET value = '52'").run();

/* ── v53: ScreenScraper media links stored by earlier builds may carry the credentials of whoever asked: they are taken out, once (src/lib/ssscrub.js). ── */
if (!db.prepare("SELECT 1 FROM meta WHERE key = 'ss_links_scrubbed'").get()) {
  scrubStoredSsLinks(db);
  db.prepare("INSERT INTO meta (key, value) VALUES ('ss_links_scrubbed', '1')").run();
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '53') ON CONFLICT(key) DO UPDATE SET value = '53'").run();

/* ── v54: ScreenScraper's number for the Xbox 360 is 33 (the stored 56 searched another system, so no Xbox 360 game matched). Only a value still at the old built-in 56 is changed; one an admin set is left. ── */
db.prepare("UPDATE platforms SET screenscraper_id = 33 WHERE slug = 'xbox360' AND screenscraper_id = 56").run();
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '54') ON CONFLICT(key) DO UPDATE SET value = '54'").run();

/* ── v55: ScreenScraper does not list the PS5, Xbox One or Xbox Series as systems (the stored 388, 392 and 391 were guesses that are not on its list), so a lookup for them could only fail and spend the day's allowance. Cleared, only where still at those guesses. ── */
db.prepare("UPDATE platforms SET screenscraper_id = NULL WHERE (slug = 'ps5' AND screenscraper_id = 388) OR (slug = 'xboxone' AND screenscraper_id = 392) OR (slug = 'xboxseries' AND screenscraper_id = 391)").run();
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '55') ON CONFLICT(key) DO UPDATE SET value = '55'").run();

/* ── v56: the games the "fill the gaps" run for Big Screen art (logos, marquees, backgrounds) has already asked ScreenScraper about, so a game it had nothing for is not asked again at once (src/lib/assets.js). ── */
db.exec(`CREATE TABLE IF NOT EXISTS rom_assets_tried (rom_id INTEGER PRIMARY KEY REFERENCES roms(id) ON DELETE CASCADE, tried_at TEXT NOT NULL)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '56') ON CONFLICT(key) DO UPDATE SET value = '56'").run();

/* ── v57: where a game's file came from: 'folder' (brought in from the person's own artwork folder) or 'screenscraper' (fetched). NULL = before this was recorded. The import replaces a fetched picture with the person's own, and Big Screen shows the person's own first. ── */
if (!db.prepare('PRAGMA table_info(rom_files)').all().some((c) => c.name === 'source')) db.exec('ALTER TABLE rom_files ADD COLUMN source TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '57') ON CONFLICT(key) DO UPDATE SET value = '57'").run();

/* ── v58: a game on the Physical shelf can be hidden (the person's own mark, like Digital's): it stays out of the shelf and the counts until Show hidden is on. ── */
if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === 'hidden')) db.exec('ALTER TABLE physical_games ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '58') ON CONFLICT(key) DO UPDATE SET value = '58'").run();

/* ── v59: a daily snapshot of the headline collection counts (Settings > Reports), so trends can be shown from the day it started. ── */
db.exec(`CREATE TABLE IF NOT EXISTS report_snapshots (day TEXT PRIMARY KEY, json TEXT NOT NULL)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '59') ON CONFLICT(key) DO UPDATE SET value = '59'").run();

/* ── v60: optional purchase and condition details on a Physical game, for reports later: what was paid (a number, with a currency code), where and when it was bought, its condition (a short fixed word) and what comes with it (box, manual, disc or cartridge, inserts: 1 = yes, 0 = no, NULL = not recorded). ── */
for (const [col, type] of [['price_paid', 'REAL'], ['price_currency', 'TEXT'], ['bought_from', 'TEXT'], ['bought_on', 'TEXT'], ['condition', 'TEXT'], ['inc_box', 'INTEGER'], ['inc_manual', 'INTEGER'], ['inc_media', 'INTEGER'], ['inc_inserts', 'INTEGER']]) {
  if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} ${type}`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '60') ON CONFLICT(key) DO UPDATE SET value = '60'").run();

/* ── v61: a game whose file could not be fingerprinted in the background (1: unreadable, 2: a duplicate that was kept, 3: bigger than the size limit the admin set) is not tried again until the file changes. ── */
if (!db.prepare('PRAGMA table_info(roms)').all().some((c) => c.name === 'hash_failed')) db.exec('ALTER TABLE roms ADD COLUMN hash_failed INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '61') ON CONFLICT(key) DO UPDATE SET value = '61'").run();

/* ── v62: a platform logo can be set to "show the name on the Big Screen blades instead" (an awkward logo does not suit a slim band) */
if (!db.prepare('PRAGMA table_info(platform_logos)').all().some((c) => c.name === 'blade_text')) db.exec('ALTER TABLE platform_logos ADD COLUMN blade_text INTEGER NOT NULL DEFAULT 0');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '62') ON CONFLICT(key) DO UPDATE SET value = '62'").run();

/* ── v63: the sets of a DAT by name. An arcade game is a zip named for its set (pacman.zip), and a checksum of the zip never equals the checksums of the chips a DAT lists,
   so a DAT's machines are also kept by name: one row per <machine>, whatever its chips are shared with. */
db.exec(`CREATE TABLE IF NOT EXISTS dat_sets (
  id            INTEGER PRIMARY KEY,
  datfile_id    INTEGER NOT NULL REFERENCES datfiles(id) ON DELETE CASCADE,
  platform_slug TEXT NOT NULL,
  set_name      TEXT NOT NULL,
  title         TEXT NOT NULL,
  cloneof       TEXT,
  status        TEXT NOT NULL DEFAULT 'verified'
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_dat_sets_name ON dat_sets(set_name)');
db.exec('CREATE INDEX IF NOT EXISTS idx_dat_sets_datfile ON dat_sets(datfile_id)');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '63') ON CONFLICT(key) DO UPDATE SET value = '63'").run();

/* ── v64: which BIOS (or parent) a MAME set borrows ROMs from (romof in MAME's own list), so "Play locally" can send the BIOS set with the game. Filled the next time the MAME name list is imported. */
if (!db.prepare('PRAGMA table_info(mame_names)').all().some((c) => c.name === 'romof')) db.exec('ALTER TABLE mame_names ADD COLUMN romof TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '64') ON CONFLICT(key) DO UPDATE SET value = '64'").run();

/* ── v65: the devices a MAME set uses that have ROMs of their own (a split or merged set keeps them in their own zips), so "Play locally" can send those zips too. Filled the next time the MAME name list is imported. */
if (!db.prepare('PRAGMA table_info(mame_names)').all().some((c) => c.name === 'devices')) db.exec('ALTER TABLE mame_names ADD COLUMN devices TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '65') ON CONFLICT(key) DO UPDATE SET value = '65'").run();

/* ── v66: the BIOS a DAT's set borrows ROMs from (romof), kept with the set, so a FinalBurn Neo or CPS DAT can teach "Play locally" which BIOS to send as well as the MAME list. */
if (!db.prepare('PRAGMA table_info(dat_sets)').all().some((c) => c.name === 'romof')) db.exec('ALTER TABLE dat_sets ADD COLUMN romof TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '66') ON CONFLICT(key) DO UPDATE SET value = '66'").run();

/* ── v67: a game's long name ("Initial D Arcade Stage (Export)") beside its short one ("Initial D Arcade Stage"). title stays the short name; each person chooses which one they see (Preferences > Game names). */
if (!db.prepare('PRAGMA table_info(roms)').all().some((c) => c.name === 'long_title')) db.exec('ALTER TABLE roms ADD COLUMN long_title TEXT');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '67') ON CONFLICT(key) DO UPDATE SET value = '67'").run();

/* ── v68: theme videos (src/lib/themevideos.js): one short looping video per platform and title, linked from a folder, kept apart from the gameplay videos. A tile's hover plays it first. ── */
db.exec(`CREATE TABLE IF NOT EXISTS theme_videos (
  platform TEXT NOT NULL, title_key TEXT NOT NULL, path TEXT NOT NULL, bytes INTEGER,
  PRIMARY KEY (platform, title_key)
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '68') ON CONFLICT(key) DO UPDATE SET value = '68'").run();

/* ── v69: the journal of stored pictures converted to WebP (src/lib/webpjob.js): where each came from, so it can be put back while the original is kept. ── */
db.exec(`CREATE TABLE IF NOT EXISTS image_conversions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, old_path TEXT NOT NULL, new_path TEXT NOT NULL, kept_path TEXT,
  old_bytes INTEGER, new_bytes INTEGER, quality INTEGER, converted_at TEXT NOT NULL DEFAULT (datetime('now')),
  restored_at TEXT, purged_at TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_imgconv_new ON image_conversions(new_path)');
db.exec('CREATE TABLE IF NOT EXISTS image_skips (path TEXT PRIMARY KEY, bytes INTEGER NOT NULL, reason TEXT)');   // pictures that would not shrink: not tried again unless the file changes
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '69') ON CONFLICT(key) DO UPDATE SET value = '69'").run();

/* ── v70: pictures that sharing has copied, and pictures the admin has stopped (src/lib/artmoderation.js). A picture is known by the fingerprint of its file; the forms a converted picture takes share one block_id. ── */
db.exec(`CREATE TABLE IF NOT EXISTS art_shared (
  hash TEXT PRIMARY KEY, bytes INTEGER NOT NULL, title TEXT NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL, shared_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE TABLE IF NOT EXISTS art_blocked (
  hash TEXT PRIMARY KEY, block_id TEXT NOT NULL, title TEXT NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL, blocked_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '70') ON CONFLICT(key) DO UPDATE SET value = '70'").run();

/* ── v71: a save's screenshot counts towards its owner's save space, so its size is kept with the save (src/lib/saves.js). Those already there are measured once. ── */
if (!db.prepare('PRAGMA table_info(save_states)').all().some((c) => c.name === 'shot_bytes')) {
  db.exec('ALTER TABLE save_states ADD COLUMN shot_bytes INTEGER NOT NULL DEFAULT 0');
  const measured = db.prepare('UPDATE save_states SET shot_bytes = ? WHERE id = ?');
  for (const r of db.prepare('SELECT id, shot_path FROM save_states WHERE shot_path IS NOT NULL').all()) {
    try { measured.run(fs.statSync(r.shot_path).size, r.id); } catch { /* the picture is gone: it takes no room */ }
  }
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '71') ON CONFLICT(key) DO UPDATE SET value = '71'").run();

/* ── v72: ROM Library age ratings (src/lib/ratings.js). game_ratings is kept apart from the games, by platform and file name and by fingerprint, so a rating outlives its game entry. The age_* columns
   on roms are a copy of it; the triggers note each game that is added, removed, retitled, moved or fingerprinted, and flushRatings() brings the copy up to date. ── */
db.exec(`CREATE TABLE IF NOT EXISTS game_ratings (
  id INTEGER PRIMARY KEY, platform TEXT NOT NULL, file_key TEXT NOT NULL, sha1 TEXT,
  admin_level INTEGER, admin_board TEXT, admin_at TEXT,
  evidence TEXT, level INTEGER, board TEXT, source TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (platform, file_key)
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_game_ratings_sha1 ON game_ratings(sha1)');
for (const [col, ddl] of [['age_level', 'INTEGER'], ['age_board', 'TEXT'], ['age_source', 'TEXT'], ['age_inherited', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(roms)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE roms ADD COLUMN ${col} ${ddl}`);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_roms_versions ON roms(platform_id, sort_title)');
db.exec('CREATE INDEX IF NOT EXISTS idx_roms_filename ON roms(platform_id, lower(filename))');
db.exec(`CREATE TABLE IF NOT EXISTS rating_dirty (seq INTEGER PRIMARY KEY AUTOINCREMENT, rom_id INTEGER, platform_id INTEGER, sort_title TEXT, from_platform_id INTEGER)`);
db.exec(`CREATE TRIGGER IF NOT EXISTS roms_rating_added AFTER INSERT ON roms BEGIN
  INSERT INTO rating_dirty (rom_id, platform_id, sort_title) VALUES (new.id, new.platform_id, new.sort_title);
END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS roms_rating_changed AFTER UPDATE OF platform_id, sort_title, filename, sha1 ON roms
  WHEN old.platform_id IS NOT new.platform_id OR old.sort_title IS NOT new.sort_title OR old.filename IS NOT new.filename OR old.sha1 IS NOT new.sha1 BEGIN
  INSERT INTO rating_dirty (rom_id, platform_id, sort_title, from_platform_id) VALUES (new.id, old.platform_id, old.sort_title, old.platform_id);
END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS roms_rating_removed AFTER DELETE ON roms BEGIN
  INSERT INTO rating_dirty (rom_id, platform_id, sort_title) VALUES (old.id, old.platform_id, old.sort_title);
END`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '72') ON CONFLICT(key) DO UPDATE SET value = '72'").run();

/* ── v73: age restrictions (src/lib/restrictions.js). game_blocks and game_hides are kept apart from the games, by platform and file name and by fingerprint, so a block or "hidden from everyone" outlives
   its game entry. rom_blocks is a copy of the blocks by game number. The triggers note what happens to each game, and flushRecords() acts on the notes. (Groups and limits are with the accounts: src/auth.js.) ── */
{
  const first = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'game_hides'").get();
  db.exec('CREATE TABLE IF NOT EXISTS game_hides (platform TEXT NOT NULL, file_key TEXT NOT NULL, sha1 TEXT, PRIMARY KEY (platform, file_key))');
  db.exec('CREATE INDEX IF NOT EXISTS idx_game_hides_sha1 ON game_hides(sha1)');
  db.exec(`CREATE TABLE IF NOT EXISTS game_blocks (
    kind TEXT NOT NULL, subject_id INTEGER NOT NULL, platform TEXT NOT NULL, file_key TEXT NOT NULL, sha1 TEXT, sort_title TEXT,
    UNIQUE (kind, subject_id, platform, file_key)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_game_blocks_name ON game_blocks(platform, file_key)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_game_blocks_sha1 ON game_blocks(sha1)');
  db.exec('CREATE TABLE IF NOT EXISTS rom_blocks (rom_id INTEGER NOT NULL, kind TEXT NOT NULL, subject_id INTEGER NOT NULL, PRIMARY KEY (rom_id, kind, subject_id))');
  db.exec('CREATE TABLE IF NOT EXISTS memory_dirty (seq INTEGER PRIMARY KEY AUTOINCREMENT, rom_id INTEGER NOT NULL, event TEXT NOT NULL, from_platform_id INTEGER)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS roms_memory_added AFTER INSERT ON roms BEGIN
    INSERT INTO memory_dirty (rom_id, event) VALUES (new.id, 'added');
  END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS roms_memory_hidden AFTER UPDATE OF hidden_all ON roms WHEN old.hidden_all IS NOT new.hidden_all BEGIN
    INSERT INTO memory_dirty (rom_id, event) VALUES (new.id, CASE WHEN new.hidden_all = 1 THEN 'hidden' ELSE 'shown' END);
  END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS roms_memory_changed AFTER UPDATE OF platform_id, sort_title, filename, sha1 ON roms
    WHEN old.platform_id IS NOT new.platform_id OR old.sort_title IS NOT new.sort_title OR old.filename IS NOT new.filename OR old.sha1 IS NOT new.sha1 BEGIN
    INSERT INTO memory_dirty (rom_id, event, from_platform_id) VALUES (new.id, CASE WHEN old.sha1 IS NOT new.sha1 THEN 'printed' ELSE 'changed' END, old.platform_id);
  END`);
  // a game number can be given out again, so nothing may stay behind under it
  db.exec(`CREATE TRIGGER IF NOT EXISTS roms_memory_removed AFTER DELETE ON roms BEGIN
    DELETE FROM rom_blocks WHERE rom_id = old.id;
    DELETE FROM memory_dirty WHERE rom_id = old.id;
  END`);
  // what an admin had hidden from everyone before this was remembered
  if (first) db.exec("INSERT INTO memory_dirty (rom_id, event) SELECT id, 'hidden' FROM roms WHERE hidden_all = 1");
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '73') ON CONFLICT(key) DO UPDATE SET value = '73'").run();

/* ── v74: the note of a removed game says that it was removed, so the versions that took their age rating from it keep that rating (src/lib/ratings.js). ── */
if (!db.prepare('PRAGMA table_info(rating_dirty)').all().some((c) => c.name === 'removed')) {
  db.exec('ALTER TABLE rating_dirty ADD COLUMN removed INTEGER NOT NULL DEFAULT 0');
  db.exec('DROP TRIGGER IF EXISTS roms_rating_removed');
  db.exec(`CREATE TRIGGER roms_rating_removed AFTER DELETE ON roms BEGIN
    INSERT INTO rating_dirty (rom_id, platform_id, sort_title, removed) VALUES (old.id, old.platform_id, old.sort_title, 1);
  END`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '74') ON CONFLICT(key) DO UPDATE SET value = '74'").run();

/* ── v75: the Emulators vault also keeps BIOS and firmware files (src/routes/emulators.js): kind is 'emulator' or 'bios'. ── */
if (!db.prepare('PRAGMA table_info(emulators)').all().some((c) => c.name === 'kind')) {
  db.exec("ALTER TABLE emulators ADD COLUMN kind TEXT NOT NULL DEFAULT 'emulator'");
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '75') ON CONFLICT(key) DO UPDATE SET value = '75'").run();

/* ── v76: collector cataloguing. More details on a Physical copy; what was paid for a Digital game; and a Digital game's DLC. The Digital ones are tables
   of their own, not columns on digital_games, because a Steam refresh replaces those rows. The first time only, details recorded earlier are carried into
   the new fields: a "sealed" condition or the "comes with" ticks fill an empty Completeness (the ticks themselves stay), and the old condition words get a
   capital letter. Nothing is removed. ── */
{
  const first = !db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === 'completeness');
  for (const [col, type] of [['edition', 'TEXT'], ['catalog_number', 'TEXT'], ['medium', 'TEXT'], ['completeness', 'TEXT'], ['grading_company', 'TEXT'], ['grading_score', 'TEXT'],
    ['required_hardware', 'TEXT'], ['storage_location', 'TEXT'], ['value_estimate', 'REAL'], ['value_currency', 'TEXT']]) {
    if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} ${type}`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS digital_purchases (
    user_id INTEGER NOT NULL, store TEXT NOT NULL, app_id TEXT NOT NULL, price_paid REAL, price_currency TEXT, bought_on TEXT, bought_from TEXT,
    PRIMARY KEY (user_id, store, app_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS digital_dlc (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, store TEXT NOT NULL, app_id TEXT NOT NULL, title TEXT NOT NULL, title_key TEXT NOT NULL,
    price_paid REAL, price_currency TEXT, bought_on TEXT, bought_from TEXT,
    UNIQUE (user_id, store, app_id, title_key)
  )`);
  if (first) carryCollectorDetails();
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '76') ON CONFLICT(key) DO UPDATE SET value = '76'").run();

/** What was recorded before v76, carried into the new fields (it only fills an empty Completeness and capitalises the old condition words). */
export function carryCollectorDetails() {
  db.transaction(() => {
    const none = "(completeness IS NULL OR completeness = '')";
    db.exec(`UPDATE physical_games SET completeness = 'Sealed' WHERE ${none} AND condition = 'sealed'`);
    db.exec(`UPDATE physical_games SET completeness = 'CIB' WHERE ${none} AND inc_box = 1 AND inc_manual = 1 AND inc_media = 1 AND COALESCE(inc_inserts, 1) <> 0`);
    db.exec(`UPDATE physical_games SET completeness = 'Loose' WHERE ${none} AND inc_media = 1 AND inc_box = 0 AND inc_manual = 0`);
    for (const word of ['sealed', 'mint', 'good', 'fair', 'poor']) db.prepare('UPDATE physical_games SET condition = ? WHERE condition = ?').run(word[0].toUpperCase() + word.slice(1), word);
  })();
}

/* ── v77: the operating systems of a PC game (Digital and Physical), and a Physical copy's activation code. ── */
// The store's own product id, for a game brought in by "Get my PC games": a refresh finds it again even after it has been renamed.
if (!db.prepare('PRAGMA table_info(digital_games)').all().some((c) => c.name === 'source_id')) db.exec('ALTER TABLE digital_games ADD COLUMN source_id TEXT');
// Xbox games brought in from GOG Galaxy were first saved with no console, which showed them as original Xbox.
db.exec("UPDATE digital_games SET platform = 'xboxany' WHERE store = 'xbox' AND platform IS NULL AND source_id LIKE 'xboxone!_%' ESCAPE '!'");
// Titles imported from a PC's launchers no longer carry trade mark signs (only those rows: a title typed by hand is left alone).
for (const g of db.prepare("SELECT id, name FROM digital_games WHERE source_id IS NOT NULL AND (instr(name, char(8482)) OR instr(name, char(174)) OR instr(name, char(169)))").all()) {
  db.prepare('UPDATE digital_games SET name = ? WHERE id = ?').run(withoutMarks(g.name) || g.name, g.id);
}
// Which GOG and Epic games are installed on which of a person's PCs (pc is a random id the browser on that PC keeps).
db.exec(`CREATE TABLE IF NOT EXISTS digital_installed (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pc TEXT NOT NULL,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, pc, source_id)
)`);
for (const [table, col] of [['physical_games', 'os'], ['physical_games', 'activation_code'], ['digital_games', 'os']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '77') ON CONFLICT(key) DO UPDATE SET value = '77'").run();

/* ── v78: for the collection reports: a copy's serial number, which parts a loose or incomplete copy is missing, and the day its estimated value was
   entered or last changed (blank for values from before, which have no known date). The first time only, a copy recorded earlier as having its box and
   disc but not its manual or inserts gets the new completeness "Incomplete" where it had none. ── */
{
  const first = !db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === 'value_dated');
  for (const col of ['serial_number', 'missing_parts', 'value_dated']) {
    if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE physical_games ADD COLUMN ${col} TEXT`);
  }
  if (first) carryIncomplete();
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '78') ON CONFLICT(key) DO UPDATE SET value = '78'").run();

export function carryIncomplete() {
  db.exec("UPDATE physical_games SET completeness = 'Incomplete' WHERE (completeness IS NULL OR completeness = '') AND inc_box = 1 AND inc_media = 1 AND (inc_manual = 0 OR inc_inserts = 0)");
}

/* ── v79: Hardware: the consoles, controllers and other equipment a person owns. Each person's own list (nobody else sees it), in a new table; nothing that exists
   is changed. A receipt is one file kept in storage/receipts/<person>/ (receipt_path), shown under the name the person gave it. ── */
db.exec(`
  CREATE TABLE IF NOT EXISTS hardware (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
    hw_type TEXT NOT NULL, type_other TEXT, name TEXT NOT NULL, model_number TEXT, serial_number TEXT,
    any_platform INTEGER NOT NULL DEFAULT 0, platforms TEXT,
    price_paid REAL, price_currency TEXT, bought_on TEXT, bought_from TEXT,
    condition TEXT, notes TEXT,
    receipt_path TEXT, receipt_name TEXT, receipt_type TEXT, receipt_bytes INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_hardware_user ON hardware (user_id);
`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '79') ON CONFLICT(key) DO UPDATE SET value = '79'").run();

/* ── v80: Hardware: an estimated value (with its currency and the day it was recorded), and up to two pictures of a thing: the person's own photo and an official picture
   they uploaded, with a choice of which one is shown. Pictures are files in storage/hardware-photos/<person>/. Nothing that exists is changed. ── */
for (const [col, type] of [['value_estimate', 'REAL'], ['value_currency', 'TEXT'], ['value_dated', 'TEXT'], ['photo_mine_path', 'TEXT'], ['photo_mine_name', 'TEXT'],
  ['photo_official_path', 'TEXT'], ['photo_official_name', 'TEXT'], ['photo_show', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(hardware)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE hardware ADD COLUMN ${col} ${type}`);
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '80') ON CONFLICT(key) DO UPDATE SET value = '80'").run();

/* ── v81: a Physical copy's Required Hardware can point at an item on the person's Hardware list (the words stay as they are; the link is only added when one is picked,
   and is let go, with the words kept, when that item is deleted). ── */
if (!db.prepare('PRAGMA table_info(physical_games)').all().some((c) => c.name === 'required_hardware_id')) db.exec('ALTER TABLE physical_games ADD COLUMN required_hardware_id INTEGER');
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '81') ON CONFLICT(key) DO UPDATE SET value = '81'").run();

/* ── v82: a name imported from a names CSV is kept (title_locked). Once only, too: rescans used to put the file name back over MAME list names, so
   those games get their list name again. CSV names that were already lost come back by importing the CSV once more. ── */
if (!db.prepare('PRAGMA table_info(roms)').all().some((c) => c.name === 'title_locked')) {
  db.exec('ALTER TABLE roms ADD COLUMN title_locked INTEGER NOT NULL DEFAULT 0');
  const lost = db.prepare(`SELECT r.id, r.title, r.filename, m.title AS listed FROM roms r
    JOIN mame_names m ON m.name = lower(substr(r.filename, 1, length(r.filename) - CASE WHEN lower(r.filename) LIKE '%.7z' THEN 3 ELSE 4 END))
    WHERE r.meta_source = 'mame-list' AND (lower(r.filename) LIKE '%.zip' OR lower(r.filename) LIKE '%.7z')`).all();
  const restore = db.prepare('UPDATE roms SET title = ?, sort_title = ? WHERE id = ?');
  db.transaction(() => {
    for (const r of lost) {
      if (r.title.toLowerCase() !== parseFilename(r.filename).title.toLowerCase()) continue;
      const i = r.listed.indexOf('(');
      const short = (i > 0 ? r.listed.slice(0, i) : r.listed).trim() || r.listed;
      restore.run(short, sortTitle(short), r.id);
    }
  })();
}
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '82') ON CONFLICT(key) DO UPDATE SET value = '82'").run();

/* ── The Nintendo Switch was listed as generation 9; it is generation 8. Done once, and only to the old built-in value, so a number an admin
   chooses afterwards stays. No new table or column, so the schema version stays as it is. ── */
if (!db.prepare("SELECT 1 FROM meta WHERE key = 'switch_generation_8'").get()) {
  db.prepare("UPDATE platforms SET generation = 8 WHERE slug = 'switch' AND generation = 9").run();
  db.prepare("INSERT INTO meta (key, value) VALUES ('switch_generation_8', '1')").run();
}

/* ── v83: game music (src/lib/gamemusic.js): one tune per platform and title, brought into the video folder by Game Music (src/lib/videoimport.js). A tile plays it after a rest. ── */
db.exec(`CREATE TABLE IF NOT EXISTS game_music (
  platform TEXT NOT NULL, title_key TEXT NOT NULL, path TEXT NOT NULL, bytes INTEGER,
  PRIMARY KEY (platform, title_key)
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '83') ON CONFLICT(key) DO UPDATE SET value = '83'").run();

/* ── v84: where each of your own PC games sits in the launcher's list on one PC (src/lib/pcgames.js), shown on the game in Digital. ── */
db.exec(`CREATE TABLE IF NOT EXISTS digital_positions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pc TEXT NOT NULL,
  source_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, pc, source_id)
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '84') ON CONFLICT(key) DO UPDATE SET value = '84'").run();

/* ── v85: where Steam keeps each game's artwork (src/lib/steamart.js). Public information, shared by everyone. ── */
db.exec(`CREATE TABLE IF NOT EXISTS steam_art (
  app_id TEXT PRIMARY KEY, cover TEXT, header TEXT, fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '85') ON CONFLICT(key) DO UPDATE SET value = '85'").run();
