import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import db from '../db.js';
import { parseFilename, sortTitle } from './metadata.js';
import {
  PLATFORM_BY_SLUG, candidatePlatforms, detectPlatform, folderNamesFor, extensionAllowed
} from './platforms.js';
import { hashFile } from './hash.js';
import { applyDatMatch } from '../dats.js';
import { applyMameNames, mameTitleTrusted, ARCADE_ROMSET } from './mamenames.js';

/** Files that are part of a disc set but are not the game itself. */
const SIDECAR_EXT = new Set(['cue', 'gdi', 'ccd', 'm3u', 'dat', 'sbi', 'sub', 'toc']);
const IGNORED_DIRS = new Set(['.git', '.svn', '__macosx', 'system volume information', '$recycle.bin', '.trash', 'node_modules']);
const IGNORED_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/**
 * Each platform's file types as set in Settings > Platforms, slug → Set. Before any platform is stored (a bare test database), the built-in lists.
 */
export function configuredTypes() {
  const out = new Map();
  try {
    for (const r of db.prepare('SELECT slug, extensions FROM platforms').all()) {
      out.set(r.slug, new Set(String(r.extensions || '').split(',').map((e) => e.trim().toLowerCase().replace(/^\./, '')).filter(Boolean)));
    }
  } catch { /* table missing in odd test setups */ }
  if (!out.size) for (const p of PLATFORM_BY_SLUG.values()) out.set(p.slug, new Set([...(p.extensions || []), ...(p.aliases || [])]));
  return out;
}

/** The platforms whose configured list has this type: the built-in ones in their usual order, then any an admin added it to. */
function claimants(ext, types) {
  const usual = candidatePlatforms(ext).filter((slug) => types.get(slug)?.has(ext));
  const added = [...types.keys()].filter((slug) => types.get(slug).has(ext) && !usual.includes(slug));
  return { all: [...usual, ...added], added };
}

/** The folder names that mean a platform: the built-in spellings, or for a platform of the admin's own, its id. */
const folderSpellings = (slug) => { const known = folderNamesFor(slug); return known.length ? known : [slug]; };

/**
 * Guess a platform from the folder names between the source root and the file.
 * "D:/roms/ps4/Game.pkg" -> ps4, even though .pkg is shared by PS3/4/5.
 * Returns { slug, confidence: 'hint' | 'folder' | 'extension' | 'none' }.
 */
const XBLA_PACKED_EXT = new Set(['zip', '7z', 'rar', 'iso', 'xex']);
const XBLA_TAG = /(xbla)/i;
export function resolvePlatform({ filename, relativePath, sourceHint, types = configuredTypes() }) {
  const ext = (filename.split('.').pop() || '').toLowerCase();

  // 0. An Xbox Live Arcade package is its own platform (its emulator needs other settings than a disc game's), even inside a source that says Xbox 360.
  if (ext === 'xbla' && (!sourceHint || sourceHint === 'xbox360' || sourceHint === 'xbla')) return { slug: 'xbla', confidence: sourceHint ? 'hint' : 'extension' };

  // 0b. A zipped or imaged Xbox Live Arcade game is XBLA too: one in a folder named for it (XBLA, Xbox Live Arcade) or with the "(XBLA)" tag in its name, in a source that says Xbox 360 or nothing.
  //     (A disc of arcade games named "Xbox Live Arcade (USA)..." has neither, so it stays Xbox 360.)
  if ((!sourceHint || sourceHint === 'xbox360') && XBLA_PACKED_EXT.has(ext)) {
    const dirs = String(relativePath || '').split(/[\/]/).slice(0, -1).map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const names = new Set([...folderNamesFor('xbla'), 'xbla']);
    if (dirs.some((d) => names.has(d)) || XBLA_TAG.test(filename)) return { slug: 'xbla', confidence: 'folder' };
  }

  // 1. An explicit hint on the source always wins — the user told us.
  if (sourceHint && (PLATFORM_BY_SLUG.has(sourceHint) || db.prepare('SELECT 1 FROM platforms WHERE slug = ?').get(String(sourceHint)))) {
    return { slug: sourceHint, confidence: 'hint' };
  }

  const { all: candidates, added } = claimants(ext, types);

  // 2. A folder name that matches a platform slug/short name disambiguates
  //    shared extensions: .../PlayStation 4/..., .../PS5/..., .../switch/...
  const segments = String(relativePath || '').split(/[\\/]/).slice(0, -1);
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i].toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!seg) continue;
    for (const slug of candidates) {
      if (folderSpellings(slug).includes(seg)) return { slug, confidence: 'folder' };
    }
    // Family folders: ".../Sony/", ".../Nintendo/" — narrow by family.
    for (const slug of candidates) {
      const p = PLATFORM_BY_SLUG.get(slug);
      if (p?.family && p.family.toLowerCase().replace(/[^a-z0-9]/g, '') === seg) {
        return { slug, confidence: 'folder' };
      }
    }
  }

  // 3. Unambiguous extension.
  const byExt = detectPlatform(filename);
  if (byExt && types.get(byExt)?.has(ext) && !added.length) return { slug: byExt, confidence: 'extension' };

  // 4. One candidate only (after aliases) — safe enough.
  if (candidates.length === 1) return { slug: candidates[0], confidence: 'extension' };

  return { slug: 'other', confidence: 'none', candidates };
}

/* Xbox Live Arcade games (and other content) from a console's hard drive are one extensionless file with a long hex name, kept like
   <Game name>/<title id>/000D0000/<hex name>  (the title id folder is not always there). 000D0000 is the "Xbox Live Arcade" content type; title updates, DLC and
   Games on Demand (00007000, a package plus a .data folder) live in other folders and are not picked up. The file is a game when it is an STFS package. */
const XBLA_CONTENT_TYPE = '000d0000';
const STFS_MAGIC = new Set(['CON ', 'LIVE', 'PIRS']);
export function isStfsPackage(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(4);
    return fs.readSync(fd, b, 0, 4, 0) === 4 && STFS_MAGIC.has(b.toString('latin1'));
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}
/** The game's name for a package at relPath (under a source folder called rootName): the folder above the title id folder, or above 000D0000 when there is none. */
export function xblaGameName(relPath, rootName = '') {
  const segs = String(relPath || '').split(/[\\/]/).filter(Boolean);
  if (segs.length < 2 || segs[segs.length - 2].toLowerCase() !== XBLA_CONTENT_TYPE) return null;
  let j = segs.length - 3;
  if (j >= 0 && /^[0-9a-f]{8}$/i.test(segs[j])) j--;
  return (j >= 0 ? segs[j] : rootName) || null;
}

function matchIgnore(relPath, globs) {
  if (!globs?.length) return false;
  const name = path.basename(relPath).toLowerCase();
  return globs.some((g) => {
    const pat = g.trim().toLowerCase();
    if (!pat) return false;
    if (pat.startsWith('*.')) return name.endsWith(pat.slice(1));
    // "temp.*" — prefix glob
    if (pat.endsWith('.*')) return name.startsWith(pat.slice(0, -1));
    if (pat.includes('*')) {
      const rx = new RegExp('^' + pat.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      return rx.test(name);
    }
    return name === pat || relPath.toLowerCase().includes(pat);
  });
}

/**
 * Walk a source folder. Returns entries for ROM-ish files, skipping sidecars
 * whose disc image is present in the same directory.
 */
/** Every folder a source covers: its own, then any extra ones added later. */
export function sourceRoots(source) {
  // A source that is not in the database (a bare { path } object) has no extra folders.
  const extra = source.id == null ? [] : db.prepare('SELECT path FROM source_paths WHERE source_id = ? ORDER BY id').all(source.id).map((r) => r.path);
  return [source.path, ...extra].filter(Boolean);
}

/**
 * keep: paths already in the library, which are never dropped for their type (changing a platform's list must not make games "missing").
 * skippedTypes counts the files left out because of their type.
 */
export function walkSource(source, { keep = new Set() } = {}) {
  const walk = walkRoots(source, { keep });
  let step = walk.next();
  while (!step.done) step = walk.next();
  return step.value;
}

/** walkSource one folder at a time: says which folder comes next, so a scan can report it and let the server answer in between. */
function* walkRoots(source, { keep }) {
  const given = sourceRoots(source);
  const roots = given.map((p) => path.resolve(p));
  const found = [];
  const seen = [];
  const done = new Set();
  const types = configuredTypes();
  const skippedTypes = new Map();
  for (const root of roots) {
    if (done.has(root)) continue; // the same folder listed twice, or one folder inside another: walked once
    done.add(root);
    yield { root, given: given.filter((_, i) => roots[i] === root), index: done.size, count: new Set(roots).size };   // given: the folder as the source has it written
    const part = walkOneRoot(source, root, { types, keep, skippedTypes });
    // A file reachable from two of the folders is one game.
    const have = new Set(found.map((f) => f.path));
    for (const f of part.found) if (!have.has(f.path)) found.push({ ...f, root });
    seen.push(...part.errors);
  }
  return { found, errors: seen, skippedTypes };
}

/**
 * Does a scan of this source take this file? A source set to a platform takes that platform's types only; one with none (or with a platform that has no
 * list at all) takes any type some platform lists. An Xbox Live Arcade game in an Xbox 360 source also goes by Xbox Live Arcade's list.
 */
function takes(source, relativePath, filename, ext, types) {
  const hint = source.platform_hint;
  // a platform that is no longer stored (removed) has only its built-in list to go by
  const builtIn = hint && !types.has(hint) ? PLATFORM_BY_SLUG.get(hint) : null;
  const own = builtIn ? new Set([...(builtIn.extensions || []), ...(builtIn.aliases || [])]) : hint ? types.get(hint) : null;
  if (!own?.size) return [...types.values()].some((list) => list.has(ext));
  if (own.has(ext)) return true;
  const as = resolvePlatform({ filename, relativePath, sourceHint: hint, types }).slug;
  return as !== hint && Boolean(types.get(as)?.has(ext));
}

function walkOneRoot(source, root, { types, keep, skippedTypes }) {
  const ignoreGlobs = source.ignore_globs ? String(source.ignore_globs).split(',') : [];
  const found = [];
  const seen = [];
  const visit = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      seen.push({ dir, error: err.code || err.message });
      return;
    }

    const present = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()));

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);

      if (entry.isDirectory()) {
        if (!source.recursive) continue;
        if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
        if (depth > 24) continue;
        visit(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      const lower = entry.name.toLowerCase();
      if (IGNORED_FILES.has(lower)) continue;
      if (lower.startsWith('._')) continue; // macOS resource forks
      if (matchIgnore(rel, ignoreGlobs)) continue;

      // An Xbox Live Arcade package: a file with no extension under a 000D0000 folder, named after the game's folder. It is kept as "<Game name>.xbla" in the library
      // (the real file is still the one on disk), so the title and the rest read like any other game.
      let xbla = null;
      if (!lower.includes('.') && path.basename(dir).toLowerCase() === XBLA_CONTENT_TYPE && (!source.platform_hint || source.platform_hint === 'xbox360' || source.platform_hint === 'xbla')) {
        const name = xblaGameName(rel, path.basename(root));
        if (name && isStfsPackage(full)) xbla = name;
      }
      const ext = xbla ? 'xbla' : (lower.split('.').pop() || '');
      const filename = xbla ? `${xbla}.xbla` : entry.name;
      // Only the types set for the platform in Settings > Platforms. Strict platforms (MAME = .zip only) take nothing else whatever the list says.
      if (!keep.has(full) && (!takes(source, rel, filename, ext, types) || (!xbla && source.platform_hint && !extensionAllowed(source.platform_hint, entry.name)))) {
        const label = lower.includes('.') ? ext : '';
        skippedTypes.set(label, (skippedTypes.get(label) || 0) + 1);
        continue;
      }

      // A .cue/.gdi/.m3u next to its .bin/.iso/.chd is a descriptor, not a game.
      if (SIDECAR_EXT.has(ext)) {
        const base = entry.name.slice(0, entry.name.length - ext.length - 1).toLowerCase();
        const siblings = [...present].filter((n) => !SIDECAR_EXT.has(n.split('.').pop()));
        const hasImage = siblings.some((n) => n.startsWith(base) || base.startsWith(n.split('.')[0]));
        if (hasImage && !lower.endsWith('.m3u')) continue;
      }

      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.size === 0) continue;

      found.push({
        path: full,
        relativePath: rel,
        filename,
        ext,
        size: stat.size,
        mtimeMs: Math.round(stat.mtimeMs)
      });
    }
  };

  visit(root, 0);
  return { found, errors: seen };
}

/** A game already in the library does not lose its platform because a list in Settings > Platforms no longer has its type: the built-in lists answer then. */
function platformOfKnown(file) {
  const now = resolvePlatform(file);
  if (now.slug !== 'other') return now;
  return resolvePlatform({ ...file, types: new Map([...PLATFORM_BY_SLUG.values()].map((p) => [p.slug, new Set([...(p.extensions || []), ...(p.aliases || [])])])) });
}

/**
 * Re-apply filename parsing to an existing row. Titles from a metadata provider
 * are never overwritten — only titles we derived from the filename ourselves.
 */
function refreshFromFilename(existing, filename, source, romId, relativePath = '') {
  const parsed = parseFilename(filename);
  const platform = platformOfKnown({ filename, relativePath: relativePath || path.basename(filename), sourceHint: source.platform_hint });
  const platformRow = db.prepare('SELECT id FROM platforms WHERE slug = ?').get(platform.slug)
    || db.prepare("SELECT id FROM platforms WHERE slug = 'other'").get();

  // Only a title the app read from the file name itself is read again. A name from a CSV (title_locked), the MAME list, a DAT, a provider
  // or the person stays: this runs on every scan, including the unattended ones.
  const renameTitle = !existing.title_locked && [null, '', 'filename', 'seed'].includes(existing.title_source);
  db.prepare(`
    UPDATE roms SET
      title = CASE WHEN ? THEN ? ELSE title END,
      sort_title = CASE WHEN ? THEN ? ELSE sort_title END,
      region = COALESCE(?, region),
      revision = COALESCE(?, revision),
      release_year = COALESCE(?, release_year),
      platform_id = ?,
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    renameTitle ? 1 : 0, parsed.title, renameTitle ? 1 : 0, sortTitle(parsed.title),
    parsed.region, parsed.revision, parsed.year,
    platformRow.id, romId
  );
}

/** Cheap identity for a file so a rescan can skip hashing unchanged files. */
function quickKey(sourceId, relPath, size, mtimeMs) {
  return crypto.createHash('sha1')
    .update(`${sourceId}:${relPath}:${size}:${mtimeMs}`)
    .digest('hex');
}

/* ── live progress ──────────────────────────────────────────────────────────
   In-memory, per source. The scan request itself stays a single blocking POST;
   the UI polls getScanProgress() while it is in flight (and on page load, so a
   refresh mid-scan shows the bar again). Lost on restart — a rescan resumes
   cheaply because unchanged files are skipped. */
const PROGRESS = new Map();
export function getScanProgress(sourceId) {
  return PROGRESS.get(Number(sourceId)) || null;
}
export function getAllScanProgress() {
  return [...PROGRESS.values()];
}

import { clearDuplicateCache } from './duplicates.js';

// A scan reads folders and writes the database without ever waiting, which would leave the server unable to answer anything (the progress bar's
// own questions included) until it finished. So it stops for a moment a few times a second.
const BREATHE_MS = 100;
const breathe = () => new Promise((resolve) => setImmediate(resolve));

export async function scanSource(sourceId, opts = {}) {
  try { return await scanSourceInner(sourceId, opts); } finally { clearDuplicateCache(); }
}

async function scanSourceInner(sourceId, { hash = true, deferHash = false, enrich = null, onProgress = null, run = null } = {}) {
  const source = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId);
  if (!source) throw new Error('Source not found');

  // Auto-metadata: run enrichment on the newly added ROMs after the scan (the
  // UI's "scan" button also passes enrich=true). Serial per-ROM; token-bucket
  // inside enrich() keeps provider quotas safe.
  const enrichNew = async (ids) => {
    if (!ids.length || !enrich) return { updated: 0, failed: 0, skipped: 0 };
    prog.phase = 'enriching'; prog.total = ids.length; prog.done = 0; prog.folder = null;
    try {
      const { enrich: enrichImpl } = await import('./providers.js');
      const out = { updated: 0, failed: 0, skipped: 0 };
      for (const id of ids) {
        prog.done++;
        const rom = db.prepare(`
          SELECT r.*, p.slug AS platform_slug, p.screenscraper_id, p.tgdb_id
          FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.id = ?
        `).get(id);
        if (!rom) { out.skipped++; continue; }
        const meta = await enrichImpl({
          filename: rom.filename,
          titleTrusted: mameTitleTrusted(rom.platform_slug, rom.filename),
          title: rom.title,
          platform: { slug: rom.platform_slug, screenscraper_id: rom.screenscraper_id, tgdb_id: rom.tgdb_id },
          hashes: { crc32: rom.crc32, md5: rom.md5, sha1: rom.sha1 }
        }).catch(() => null);
        if (!meta || meta.error) { out.failed++; continue; }
        const { applyMetadataRecord } = await import('../routes/roms.js');
        await applyMetadataRecord(id, meta);
        out.updated++;
      }
      return out;
    } catch { return { updated: 0, failed: ids.length, skipped: 0 }; }
  };

  const started = Date.now();
  const existingRun = PROGRESS.get(Number(sourceId));
  if (existingRun && existingRun.phase !== 'done') throw Object.assign(new Error('A scan of this source is already running'), { status: 409 });
  const prog = { source_id: Number(sourceId), source: source.name, phase: 'finding', total: 0, done: 0, added: 0, skipped: 0, failed: 0, file: '', started_at: started, run, folder: null };
  PROGRESS.set(Number(sourceId), prog);
  try {
  const log = db.prepare('INSERT INTO scan_log (source_id) VALUES (?)').run(sourceId);
  const logId = Number(log.lastInsertRowid);

  let rootExists = true;
  try {
    rootExists = fs.statSync(source.path).isDirectory();
  } catch {
    rootExists = false;
  }

  // Further folders: an unplugged one must not be mistaken for "its games were deleted". Games under a folder that cannot be
  // read right now are left exactly as they were (neither added nor flagged missing), and the scan says which folder it was.
  const extraDown = [];
  for (const p of sourceRoots(source).slice(1)) {
    try { if (!fs.statSync(p).isDirectory()) extraDown.push(p); } catch { extraDown.push(p); }
  }

  if (!rootExists) {
    db.prepare("UPDATE scan_log SET finished_at = datetime('now'), error = ? WHERE id = ?")
      .run('Source folder is not reachable', logId);
    db.prepare(`UPDATE sources SET last_scan_at = datetime('now'), last_scan_error = ? WHERE id = ?`)
      .run('Source folder is not reachable', sourceId);
    return { found: 0, added: 0, updated: 0, missing: 0, skipped: 0, error: 'Source folder is not reachable' };
  }

  const inLibrary = db.prepare('SELECT source_path FROM roms WHERE source_path IS NOT NULL AND (source_id = ? OR (source_id IS NULL AND in_place = 1))').all(sourceId);
  const walk = walkRoots(source, { keep: new Set(inLibrary.map((r) => r.source_path)) });
  const folders = new Map();   // folder → its place in the source ("2 of 3"), and how many files were found in it
  let step = walk.next();
  while (!step.done) {
    folders.set(step.value.root, { path: step.value.root, given: step.value.given, index: step.value.index, count: step.value.count, done: 0, total: 0, added: 0, skipped: 0, failed: 0 });
    prog.folder = { ...folders.get(step.value.root) };
    prog.folders = [...folders.values()];   // each folder's own bar on the Sources page
    await breathe();
    step = walk.next();
  }
  const { found, errors, skippedTypes } = step.value;
  for (const f of found) folders.get(f.root).total++;
  const unlisted = [...skippedTypes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([ext, count]) => ({ ext, count }));
  for (const d of extraDown) errors.push({ dir: d, error: 'folder not reachable' });
  prog.phase = 'importing'; prog.total = found.length;
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);

  const known = new Map(
    db.prepare('SELECT id, source_path, scanned_size, scanned_mtime, sha1, title, meta_source AS title_source, title_locked FROM roms WHERE source_id = ?')
      .all(sourceId)
      .map((r) => [r.source_path, r])
  );

  let added = 0, updated = 0, skipped = 0, failed = 0, firstFailure = null;
  const touched = new Set();
  const addedRoms = [];
  let breathed = Date.now();

  // What happened to the file before belongs to the folder it came from: each folder's box shows its own counts.
  const counted = { added: 0, skipped: 0, failed: 0 };
  const tally = () => {
    const now = { added, skipped, failed };
    for (const k of Object.keys(counted)) { if (prog.folder) prog.folder[k] += now[k] - counted[k]; counted[k] = now[k]; }
  };

  for (const file of found) {
    tally();
    if (Date.now() - breathed >= BREATHE_MS) { await breathe(); breathed = Date.now(); }
    prog.folder = folders.get(file.root);
    prog.folder.done++;
   // One bad file (e.g. a UNIQUE clash on identical content) must never abort
   // the other hundreds: count it, remember the first message, carry on.
   try {
    prog.done++; prog.file = file.filename; prog.added = added; prog.skipped = skipped; prog.failed = failed;
    const existing = known.get(file.path);

    // Unchanged on disk: no hashing, but still re-derive the filename metadata so
    // that parser fixes reach the existing catalogue instead of only new files.
    if (existing && existing.scanned_size === file.size && existing.scanned_mtime === file.mtimeMs) {
      refreshFromFilename(existing, file.filename, source, existing.id, file.relativePath);
      // Found on disk again: clear a stale 'missing' flag (set while a drive/share was
      // offline). Without this an unchanged file stayed flagged missing forever, because
      // only the changed-file path below reset it.
      db.prepare("UPDATE roms SET missing = 0, last_seen_at = ? WHERE id = ? AND missing = 1").run(now, existing.id);
      touched.add(existing.id);
      skipped++;
      continue;
    }

    const platform = (existing ? platformOfKnown : resolvePlatform)({
      filename: file.filename,
      relativePath: file.relativePath,
      sourceHint: source.platform_hint
    });
    const platformRow = db.prepare('SELECT * FROM platforms WHERE slug = ?').get(platform.slug)
      || db.prepare("SELECT * FROM platforms WHERE slug = 'other'").get();

    // A game that lost its source (the source was removed while the game was locked with Keep) is still in the library with no source.
    // When a source covers its folder again and finds the very same file, it is taken back (not skipped as a "duplicate" of itself):
    // same entry, same id, same locks, now belonging to this source again.
    const lost = db.prepare('SELECT id FROM roms WHERE source_id IS NULL AND in_place = 1 AND source_path = ?').get(file.path);
    if (lost) {
      db.prepare(`
        UPDATE roms SET source_id = ?, source_hidden = ?, platform_id = ?, size_bytes = ?, scanned_size = ?, scanned_mtime = ?, missing = 0, last_seen_at = ?,
          storage_path = ?, source_path = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(sourceId, source.hide_games ? 1 : 0, platformRow.id, file.size, file.size, file.mtimeMs, now, file.path, file.path, lost.id);
      touched.add(lost.id);
      updated++;
      continue;
    }

    const parsed = parseFilename(file.filename);

    let hashes = { crc32: null, md5: null, sha1: null };
    if (hash) {
      try {
        hashes = await hashFile(file.path);
      } catch {
        // Unreadable file (permissions, network drop) — still catalog it by path.
      }
    }

    if (existing) {
      // Parsing rules improve over time, so re-derive the fields that come purely
      // from the filename whenever the file itself is re-processed.
      refreshFromFilename(existing, file.filename, source, existing.id, file.relativePath);
      db.prepare(`
        UPDATE roms SET
          platform_id = ?, size_bytes = ?, scanned_size = ?, scanned_mtime = ?,
          missing = 0, last_seen_at = ?, storage_path = ?, source_path = ?,
          crc32 = COALESCE(?, crc32), md5 = COALESCE(?, md5), sha1 = COALESCE(?, sha1),
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        platformRow.id, file.size, file.size, file.mtimeMs, now, file.path, file.path,
        hashes.crc32, hashes.md5, hashes.sha1, existing.id
      );
      // A changed file waits for new fingerprints from the background job: the old ones no longer describe it.
      if (deferHash) db.prepare("UPDATE roms SET crc32 = NULL, md5 = NULL, sha1 = NULL, hash_failed = 0 WHERE id = ?").run(existing.id);
      touched.add(existing.id);
      updated++;
      continue;
    }

    // New file. Guard against the same content living in two sources: if a ROM
    // with this SHA1 exists elsewhere we keep the existing row and record the
    // extra path rather than creating a second entry the user did not ask for.
    if (hashes.sha1) {
      // Any existing row with this SHA1 (same source or another): the schema has a
      // UNIQUE index on sha1, so inserting would throw.
      const dupe = db.prepare('SELECT id, title FROM roms WHERE sha1 = ?').get(hashes.sha1);
      if (dupe) {
        skipped++;
        continue;
      }
    }

    const info = db.prepare(`
      INSERT INTO roms (
        platform_id, title, sort_title, filename, storage_path, source_path,
        source_id, in_place, size_bytes, scanned_size, scanned_mtime, last_seen_at,
        region, revision, release_year, crc32, md5, sha1, meta_source, source_hidden
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'filename', ?)
    `).run(
      platformRow.id, parsed.title, sortTitle(parsed.title), file.filename,
      file.path, file.path, sourceId, file.size, file.size, file.mtimeMs, now,
      parsed.region, parsed.revision, parsed.year, hashes.crc32, hashes.md5, hashes.sha1, source.hide_games ? 1 : 0
    );

    const romId = Number(info.lastInsertRowid);
    if (ARCADE_ROMSET.has(platformRow.slug)) applyMameNames(romId);   // named from the name list (MAME's, or a names CSV) as it is added
    added++;
    touched.add(romId);
    addedRoms.push(romId);

    // Local DAT match first: it is free, offline, and exact. A hit also gives
    // any later provider lookup a canonical title to search for.
    if (hashes.sha1 || hashes.crc32) {
      const inserted = db.prepare(`
        SELECT r.id, r.title, r.filename, r.sha1, r.crc32, r.size_bytes, r.meta_source, p.slug AS platform
        FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.id = ?
      `).get(romId);
      if (inserted) applyDatMatch(inserted);
    }

    if (parsed.tags.length) {
      const insertTag = db.prepare('INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING');
      const findTag = db.prepare('SELECT id FROM tags WHERE name = ?');
      const link = db.prepare('INSERT OR IGNORE INTO rom_tags (rom_id, tag_id) VALUES (?, ?)');
      for (const t of parsed.tags) {
        insertTag.run(t);
        const tag = findTag.get(t);
        if (tag) link.run(romId, tag.id);
      }
    }

    onProgress?.({ added, found: found.length, file: file.filename });
   } catch (err) {
    failed++;
    if (!firstFailure) firstFailure = `${file.filename}: ${err.message}`;
   }
  }

  tally();

  // Anything we knew about in this source but did not see is now missing —
  // flagged, not deleted, because a drive being unplugged is not a delete.
  const underDown = (p) => extraDown.some((d) => { const rel = path.relative(path.resolve(d), path.resolve(p || '')); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); });
  const stale = db.prepare('SELECT id, source_path FROM roms WHERE source_id = ? AND missing = 0').all(sourceId)
    .filter((r) => !touched.has(r.id) && !underDown(r.source_path))
    .map((r) => r.id);
  const markMissing = db.prepare("UPDATE roms SET missing = 1, updated_at = datetime('now') WHERE id = ?");
  db.transaction(() => { for (const id of stale) markMissing.run(id); })();

  const elapsed = Date.now() - started;
  db.prepare(`
    UPDATE scan_log SET finished_at = datetime('now'), found = ?, added = ?, updated = ?, missing = ?, skipped = ?,
      error = ? WHERE id = ?
  `).run(found.length, added, updated, stale.length, skipped,
    [errors.length ? `${errors.length} folder(s) unreadable` : null, failed ? `${failed} file(s) failed (first: ${firstFailure})` : null].filter(Boolean).join('; ') || null, logId);

  db.prepare(`
    UPDATE sources SET last_scan_at = datetime('now'), last_scan_ms = ?, last_scan_found = ?,
      last_scan_added = ?, last_scan_error = ? WHERE id = ?
  `).run(elapsed, found.length, added, errors.length ? `${errors.length} folder(s) unreadable` : null, sourceId);

  // Auto-enrich the ROMs this scan just added (opt-in via `enrich` option).
  // Runs after the scan bookkeeping so the row is fully committed even if a
  // provider call fails; failures are counted, never fatal to the scan result.
  prog.added = added; prog.skipped = skipped; prog.failed = failed;
  const enrichOut = await enrichNew(addedRoms);
  prog.phase = 'done'; prog.done = prog.total; prog.file = '';
  setTimeout(() => { if (PROGRESS.get(Number(sourceId)) === prog) PROGRESS.delete(Number(sourceId)); }, 15000).unref?.();
  return {
    found: found.length, added, updated, missing: stale.length, skipped, failed, first_failure: firstFailure,
    errors: errors.length, elapsed_ms: elapsed, added_rom_ids: addedRoms, unlisted,
    enriched: enrichOut.updated, enrich_failed: enrichOut.failed, enrich_skipped: enrichOut.skipped
  };
  } finally {
    // Error or early return (unreachable folder): never leave a stuck 'running' entry.
    if (prog.phase !== 'done' && PROGRESS.get(Number(sourceId)) === prog) PROGRESS.delete(Number(sourceId));
  }
}

export async function scanAll({ hash = true, deferHash = false, enrich = false, onSource = null } = {}) {
  const sources = db.prepare('SELECT id, name FROM sources WHERE enabled = 1').all();
  const results = [];
  for (const [i, s] of sources.entries()) {
    // Sequential on purpose: hashing many large files in parallel thrashes disks.
    onSource?.({ id: s.id, name: s.name });
    results.push({ source_id: s.id, source: s.name, ...(await scanSource(s.id, { hash, deferHash, enrich, run: { index: i + 1, count: sources.length } })) });
  }
  return results;
}

