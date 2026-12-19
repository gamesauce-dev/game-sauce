// Game Videos: bringing videos into the video folder (src/lib/videostore.js), by Move or Copy. There is no linking.
// Two jobs, one at a time for the whole server (both write to the one folder):
//   import  videos from a listed folder on the server, only those that match a game (the matching is the asset importer's, src/lib/artimport.js)
//   adopt   videos already recorded somewhere else: earlier downloads (moved) and videos linked from a folder before (moved or copied)
import fs from 'node:fs';
import path from 'node:path';
import db from '../db.js';
import { scanArtFolder, planVideos, clearScanCache } from './artimport.js';
import { setThemeVideo } from './themevideos.js';
import { setGameMusic } from './gamemusic.js';
import {
  addVideoFile, removeReplaced, inUse, videoRows, videoRoot, resolveVideoPath, isInside, isStored, fileThere, requireFolder, requireNotMigrating
} from './videostore.js';
import { measureSpace, NOT_ENOUGH, OUT_OF_ROOM } from './space.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const MODES = ['move', 'copy'];

/* ───────── the job ───────── */

const blank = () => ({ running: false, what: null, mode: null, total: 0, done: 0, added: { video: 0, theme: 0, music: 0 }, removed: 0, left: 0, left_list: [], failed: 0, failures: [], skipped: 0, unmatched: 0, unsupported: 0, error: null, started_by: null, finished_at: null });
let job = blank();
export const videoJobRunning = () => job.running;
/** What a person may see of the run: their own, or any for an admin (it names games and files). Anyone else only learns that one is going. */
export function videoJobStatus(user) {
  if (user?.role === 'admin' || job.started_by === null || job.started_by === Number(user?.id)) return JSON.parse(JSON.stringify(job));
  return { ...blank(), running: job.running, busy: job.running };
}
export const videoJobIdle = async () => { while (job.running) await new Promise((r) => setTimeout(r, 20)); };

/** Why one file failed, fit to show: a message from the file system names full paths, so only its meaning is kept. */
const failureReason = (err) => {
  if (err?.code === 'ENOSPC') return 'there is not enough room in the video folder';
  if (/^E[A-Z]+$/.test(String(err?.code || ''))) return `the file could not be read or saved (${err.code})`;
  return String(err?.message || err).slice(0, 160);
};

function run(base, items, each, after = () => {}) {
  job = { ...blank(), ...base, running: true, total: items.length };
  const mine = job;
  (async () => {
    try {
      for (const item of items) {
        try { requireFolder(); await each(item, mine); }
        catch (err) {
          if (err.code === 'ENOSPC') { mine.error = OUT_OF_ROOM; break; }
          if (err.status === 409) { mine.error = err.message; break; }   // the folder has gone, or the room has: stop, with everything not yet done left where it is
          mine.failed++;
          if (mine.failures.length < 10) mine.failures.push({ title: item.label, kind: item.kind, reason: failureReason(err) });
        }
        mine.done++;
      }
    } catch (err) { mine.error = failureReason(err); }
    finally { after(); mine.running = false; mine.finished_at = new Date().toISOString(); }
  })();
}

function noteResult(j, kind, out, move, label) {
  j.added[kind]++;
  if (!move) return;
  if (out.removed) j.removed++;
  else { j.left++; if (j.left_list.length < 10) j.left_list.push({ title: label, reason: out.left || 'another game still uses the original' }); }
}

/* ───────── sizes and room ───────── */

const statOf = (f) => { try { return fs.statSync(f); } catch { return null; } };
/** How much room the files need in the video folder. A move within one drive needs none. */
function spaceFor(files, move) {
  const root = statOf(videoRoot());
  let total = 0, need = 0, instant = 0;
  for (const f of files) {
    const s = statOf(f);
    if (!s) continue;
    total += s.size;
    if (move && root && s.dev === root.dev) instant++; else need += s.size;
  }
  return { total_bytes: total, same_drive_files: instant, ...measureSpace([{ dir: videoRoot(), bytes: need }]) };
}
/** How many of the originals sit in a folder game-sauce may not remove files from (a read-only share, say). */
function notRemovable(files) {
  const cache = new Map();
  const can = (d) => { if (!cache.has(d)) { try { fs.accessSync(d, fs.constants.W_OK); cache.set(d, true); } catch { cache.set(d, false); } } return cache.get(d); };
  return files.filter((f) => !can(path.dirname(f))).length;
}

/* ───────── import from a listed folder ───────── */

function checkAsk(user, { mode, replace }) {
  if (!MODES.includes(mode)) throw bad('Choose Move or Copy.');
  const admin = user.role === 'admin';
  // Move takes files out of the server's folders and Replace removes a video everyone sees: both are an admin's.
  if (!admin && mode === 'move') throw bad('Only an admin can move videos. Choose Copy.', 403);
  if (!admin && replace) throw bad('Only an admin can replace a video.', 403);
  return admin;
}

async function planImport(userId, { folder, replace = false, cut = '', kind = '', platform = '', admin = false, only = null }, { fresh = false } = {}) {
  const force = ['video', 'theme', 'music'].includes(kind) ? { kind, platform: String(platform || '') } : null;
  const scan = await scanArtFolder(folder, { fresh, force });
  const plan = planVideos(userId, scan, { replace, cut, admin, only }, true);
  plan.items = plan.items.filter((b) => !isInside(b.entry.file, videoRoot()));   // what is in the video folder is game-sauce's already
  return { scan, plan };
}

export async function previewVideoImport(user, opts) {
  const admin = checkAsk(user, opts);
  requireNotMigrating();
  requireFolder();
  const { scan, plan } = await planImport(Number(user.id), { ...opts, admin }, { fresh: true });
  const files = plan.items.map((b) => b.entry.file);
  return {
    mode: opts.mode, scanned: scan.scanned, games: plan.games, matched: plan.matched, will: plan.will, skipped: plan.skipped,
    unmatched: plan.unmatched, unmatched_total: plan.unmatched_total, unknown_platforms: plan.unknown_platforms,
    unsupported_videos: plan.unsupported_videos, unsupported_list: plan.unsupported_list, seen: plan.seen, links: scan.links || [], skipped_video_folders: scan.videoFolders || 0,
    replacing: plan.items.filter((b) => b.replacing).length,
    ...spaceFor(files, opts.mode === 'move'),
    not_removable: opts.mode === 'move' ? notRemovable(files) : 0
  };
}

function recordImported(b, rel, bytes) {
  if (b.kind === 'theme') { setThemeVideo(b.slug, b.key, rel, bytes); return; }
  if (b.kind === 'music') { setGameMusic(b.slug, b.key, rel, bytes); return; }
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source, fetched_at, tried_at) VALUES (?, ?, ?, ?, 'folder', datetime('now'), datetime('now')) ON CONFLICT(platform, title_key) DO UPDATE SET path = excluded.path, bytes = excluded.bytes, source = 'folder', fetched_at = datetime('now'), tried_at = datetime('now')")
    .run(b.slug, b.key, rel, bytes);
}
const TABLE_OF = { video: 'game_videos', theme: 'theme_videos', music: 'game_music' };
const storedFor = (kind, slug, key) => db.prepare(`SELECT path FROM ${TABLE_OF[kind]} WHERE platform = ? AND title_key = ?`).get(slug, key)?.path || null;

/** A real mp4 or webm by its first bytes: its ending, or null. */
function videoExt(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    const n = fs.readSync(fd, head, 0, 16, 0);
    if (n >= 12 && head.toString('latin1', 4, 8) === 'ftyp') return path.extname(file).toLowerCase() === '.m4v' ? 'm4v' : 'mp4';
    if (n >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
    return null;
  } finally { fs.closeSync(fd); }
}

/** A real mp3, ogg, m4a, wav or flac by its first bytes: its ending, or null. */
function audioExt(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(16);
    const n = fs.readSync(fd, head, 0, 16, 0);
    if (n >= 3 && head.toString('latin1', 0, 3) === 'ID3') return 'mp3';
    if (n >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return path.extname(file).toLowerCase() === '.mp3' ? 'mp3' : null;   // a bare frame: only when it is called mp3
    if (n >= 4 && head.toString('latin1', 0, 4) === 'OggS') return 'ogg';
    if (n >= 4 && head.toString('latin1', 0, 4) === 'fLaC') return 'flac';
    if (n >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') return 'wav';
    if (n >= 12 && head.toString('latin1', 4, 8) === 'ftyp') return 'm4a';
    return null;
  } finally { fs.closeSync(fd); }
}

async function importOne(b, move, j, planned) {
  const music = b.kind === 'music';
  const ext = music ? audioExt(b.entry.file) : videoExt(b.entry.file);
  if (!ext) throw new Error(music ? 'not an mp3, ogg, m4a, wav or flac file (convert it first)' : 'not an mp4 or webm video (convert it first)');
  // One may have arrived since the plan was made: looked for before the copy, and again at the moment of saving (copying takes time).
  const taken = () => { const cur = storedFor(b.kind, b.slug, b.key); return !b.replacing && Boolean(cur) && fileThere(resolveVideoPath(cur)); };
  if (taken()) throw new Error(music ? 'this game has music already' : 'this game has a video already');
  let old = null;
  const out = await addVideoFile({
    source: path.resolve(b.entry.file), platform: b.slug, kind: b.kind, key: b.key, ext, move, planned,
    record: (rel, bytes) => {   // nothing waits between this look and the save
      old = storedFor(b.kind, b.slug, b.key);
      if (old !== rel && taken()) throw new Error(music ? 'this game has music already' : 'this game has a video already');
      recordImported(b, rel, bytes);
    },
    keepSource: () => Boolean(inUse(path.resolve(b.entry.file)))
  });
  if (old && old !== out.rel) removeReplaced(old);   // the new one is saved and recorded: the one it replaced goes (only if it was in the video folder)
  noteResult(j, b.kind, out, move, b.label);
}

export async function startVideoImport(user, opts) {
  const admin = checkAsk(user, opts);
  const move = opts.mode === 'move';
  if (move && opts.confirm_move !== true) throw bad('Confirm that the matched videos may be removed from the source folder.');
  if (opts.replace && opts.confirm_replace !== true) throw bad('Confirm that videos you replace may be removed from the video folder.');
  if (job.running) throw bad('Videos are already being added. Wait for that to finish.', 409);
  requireNotMigrating();
  requireFolder();
  const { plan } = await planImport(Number(user.id), { ...opts, admin }, { fresh: true });   // what is in the folder now, not what an earlier look saw
  if (job.running) throw bad('Videos are already being added. Wait for that to finish.', 409);
  const space = spaceFor(plan.items.map((b) => b.entry.file), move);
  if (!space.fits) throw bad(NOT_ENOUGH, 409);
  requireNotMigrating();
  const items = plan.items.map((b) => ({ ...b, label: b.game.title }));
  run({ what: 'import', mode: opts.mode, started_by: Number(user.id), skipped: Object.values(plan.skipped).reduce((a, b) => a + b, 0), unmatched: plan.unmatched_total, unsupported: plan.unsupported_videos },
    items, (b, j) => importOne(b, move, j, space.need_bytes), clearScanCache);   // the folder has changed: the next look reads it again
  return videoJobStatus(user);
}

/* ───────── videos recorded outside the video folder ───────── */

const GROUP_OF = (r) => (r.source === 'folder' ? 'linked' : 'downloads');
const outside = () => videoRows().filter((r) => !isStored(r.path));

export function previewAdopt(group, mode) {
  if (!['downloads', 'linked'].includes(group)) throw bad('Choose which videos to bring in.');
  const move = group === 'downloads' || mode === 'move';
  requireNotMigrating();
  requireFolder();
  const rows = outside().filter((r) => GROUP_OF(r) === group);
  const there = rows.filter((r) => fileThere(r.path));
  const files = [...new Set(there.map((r) => r.path))];
  return { group, count: there.length, missing: rows.length - there.length, ...spaceFor(files, move), not_removable: move ? notRemovable(files) : 0 };
}

async function adoptOne(r, move, j, planned) {
  const table = TABLE_OF[r.kind];
  const ext = videoExt(r.path);
  if (!ext) throw new Error('not an mp4 or webm video (convert it first)');
  const out = await addVideoFile({
    source: r.path, platform: r.platform, kind: r.kind, key: r.title_key, ext, move, planned,
    record: (rel, bytes) => {
      const done = db.prepare(`UPDATE ${table} SET path = ?, bytes = ? WHERE platform = ? AND title_key = ? AND path = ?`).run(rel, bytes, r.platform, r.title_key, r.path);
      if (!done.changes) throw new Error('the record changed while the video was being saved');
    },
    keepSource: () => Boolean(inUse(r.path))   // another game's record still points at the original: it stays for that one
  });
  noteResult(j, r.kind, out, move, r.label);
}

export function startAdopt(user, { group, mode, confirm_move = false }) {
  if (!['downloads', 'linked'].includes(group)) throw bad('Choose which videos to bring in.');
  if (group === 'linked' && !MODES.includes(mode)) throw bad('Choose Move or Copy.');
  const use = group === 'downloads' ? 'move' : mode, move = use === 'move';
  if (group === 'linked' && move && confirm_move !== true) throw bad('Confirm that the videos may be removed from the folders they are in now.');
  if (job.running) throw bad('Videos are already being added. Wait for that to finish.', 409);
  requireNotMigrating();
  requireFolder();
  const items = outside().filter((r) => GROUP_OF(r) === group && fileThere(r.path)).map((r) => ({ ...r, label: `${r.platform}: ${r.title_key}` }));
  const space = spaceFor([...new Set(items.map((r) => r.path))], move);
  if (!space.fits) throw bad(NOT_ENOUGH, 409);
  run({ what: group, mode: use, started_by: Number(user.id) }, items, (r, j) => adoptOne(r, move, j, space.need_bytes));
  return videoJobStatus(user);
}
