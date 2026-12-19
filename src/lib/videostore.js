// The video folder: every video game-sauce has added lives here, downloaded or brought in from a pack, laid out as <platform>/gameplay/ and <platform>/theme/.
// The admin may choose the folder; without a choice it is storage/videos.
//
// A video in the folder is recorded by its place INSIDE it (a relative path), so the whole folder can be moved and chosen again. An absolute path is a record from before
// the folder existed (a download, or a video linked where it sat): it keeps playing, and can be brought into the folder. No new ones are made.
//
// Two rules this file holds:
//   * Nothing here is removed on its own. The one removal is of a video that was just replaced, on the admin's word, after the new one is saved.
//   * A drive that is not mounted often leaves an empty directory behind, so "the directory is there" proves nothing. The folder carries a note file with the folder's id;
//     without that file the folder counts as unavailable, and nothing is written into it.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import db from '../db.js';
import { freeOn, roomFor, outOfRoom } from './space.js';

export const NOTE_NAME = 'GAME-SAUCE VIDEOS - DO NOT DELETE.txt';
export const LOW_SPACE_BYTES = 5 * 1024 ** 3;
export const KINDS = { video: 'gameplay', theme: 'theme', music: 'music' };
const TABLES = { video: 'game_videos', theme: 'theme_videos', music: 'game_music' };

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const metaGet = (k) => db.prepare('SELECT value FROM meta WHERE key = ?').get(k)?.value || '';
const metaSet = (k, v) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

const dataDir = () => process.env.GAMESAUCE_DATA_DIR || path.resolve('data');
const storageRoot = () => path.resolve(process.env.GAMESAUCE_STORAGE_DIR || 'storage');
export const defaultVideoRoot = () => path.join(storageRoot(), 'videos');
export const chosenVideoFolder = () => metaGet('video_folder');
export const videoRoot = () => chosenVideoFolder() || defaultVideoRoot();

/** True when `child` is `parent` or inside it. */
export function isInside(child, parent) {
  const r = path.relative(path.resolve(parent), path.resolve(child));
  return r === '' || (!r.startsWith(`..${path.sep}`) && r !== '..' && !path.isAbsolute(r));
}

/** Where a recorded video is on disk: a place inside the video folder, or (an older record) a full path. */
export const resolveVideoPath = (stored) => (path.isAbsolute(stored) ? stored : path.join(videoRoot(), ...stored.split('/')));
export const isStored = (stored) => Boolean(stored) && !path.isAbsolute(stored);
export const fileThere = (p) => { try { return Boolean(p) && fs.statSync(p).isFile(); } catch { return false; } };

/** Every recorded video: { kind, platform, title_key, path, bytes, source }. */
export function videoRows() {
  return [
    ...db.prepare("SELECT 'video' AS kind, platform, title_key, path, bytes, source FROM game_videos WHERE path IS NOT NULL").all(),
    ...db.prepare("SELECT 'theme' AS kind, platform, title_key, path, bytes, 'folder' AS source FROM theme_videos").all(),
    ...db.prepare("SELECT 'music' AS kind, platform, title_key, path, bytes, 'folder' AS source FROM game_music").all()
  ];
}

/* ───────── is the folder there ───────── */

const noteText = (id) => `game-sauce uses the videos in this folder. Do not delete them.

You may move the whole folder, keeping everything inside it as it is. Then choose its new place in game-sauce: Settings, Game assets, Game Videos.
Renaming or rearranging the files inside it stops game-sauce finding them.

Folder id: ${id}
`;
const readNoteId = (root) => { try { return /^Folder id: ([0-9a-f-]{36})\s*$/m.exec(fs.readFileSync(path.join(root, NOTE_NAME), 'utf8'))?.[1] || ''; } catch { return ''; } };
const writeNote = (root, id) => fs.writeFileSync(path.join(root, NOTE_NAME), noteText(id));
function folderId() {
  let id = metaGet('video_folder_id');
  if (!id) { id = crypto.randomUUID(); metaSet('video_folder_id', id); }
  return id;
}

/**
 * True when a file sits in a video folder reached by a path the app does not know as its own: the same share mounted twice, a linked folder, another install's folder.
 * The note says so whatever the path. Two connections to one share may not agree on a file's number, so comparing files cannot be relied on for this.
 * The folder in use and the default one are known by their paths: older downloads are sorted from inside them.
 */
export function inAnotherPathToAVideoFolder(file) {
  const abs = path.resolve(file);
  if (isInside(abs, videoRoot()) || isInside(abs, defaultVideoRoot())) return false;
  for (let dir = path.dirname(abs); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, NOTE_NAME))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}
export const PROTECTED = 'that file is in a game-sauce video folder, so it was left where it is';

/** True when the video folder is the real one and can be used. The default folder is set up on first use; a chosen one only when it is chosen. */
export function folderAvailable() {
  const root = videoRoot(), id = folderId();
  if (readNoteId(root) === id) return true;
  if (chosenVideoFolder() || videoRows().some((r) => isStored(r.path))) return false;   // it should be there already: an empty stand-in is not it
  try { fs.mkdirSync(root, { recursive: true }); writeNote(root, id); return true; } catch { return false; }
}

export const UNAVAILABLE = 'The video folder is not available, so nothing can be added to it. Check its drive or share, or choose its new place under Settings, Game assets, Game Videos.';
export function requireFolder() { if (!folderAvailable()) throw bad(UNAVAILABLE, 409); }

export const freeBytes = (dir = videoRoot()) => freeOn(dir);

/* While the video folder is being moved (src/lib/videomigrate.js) nothing is added to it, so what was counted is what gets moved. */
let migrating = false;
export const setMigrating = (on) => { migrating = on; };
export const isMigrating = () => migrating;
export const MIGRATING = 'The videos are being moved to a new location. Adding and downloading videos waits until that has finished.';
export function requireNotMigrating() { if (migrating) throw bad(MIGRATING, 409); }

/** What the Game Videos screen shows about the folder and what is recorded. */
export function librarySummary() {
  const available = folderAvailable();
  const c = { in_folder: 0, in_folder_bytes: 0, in_folder_missing: 0, outside_downloads: 0, outside_linked: 0, outside_missing: 0, outside_bytes: { downloads: 0, linked: 0 } };
  const counted = new Set();   // two records can share one file: its size counts once
  const music = { music_count: 0, music_bytes: 0, music_missing: 0 };   // music is kept in the same folder but counted on its own, for Game Music
  for (const r of videoRows()) {
    const there = fileThere(resolveVideoPath(r.path));
    if (r.kind === 'music') {
      if (!there) music.music_missing++;
      else { music.music_count++; if (!counted.has(r.path)) { counted.add(r.path); music.music_bytes += fs.statSync(resolveVideoPath(r.path)).size; } }
      continue;
    }
    if (isStored(r.path)) {
      c[there ? 'in_folder' : 'in_folder_missing']++;
      if (there && !counted.has(r.path)) { counted.add(r.path); c.in_folder_bytes += fs.statSync(resolveVideoPath(r.path)).size; }
    }
    else if (!there) c.outside_missing++;
    else {
      const k = r.source === 'folder' ? 'linked' : 'downloads';
      c[`outside_${k}`]++;
      if (!counted.has(r.path)) { counted.add(r.path); c.outside_bytes[k] += fs.statSync(r.path).size; }
    }
  }
  const free = available ? freeBytes() : null;
  return { folder: videoRoot(), is_default: !chosenVideoFolder(), available, free_bytes: free, low_space: free !== null && free < LOW_SPACE_BYTES, ...c, ...music };
}

/* ───────── forgetting videos that are gone for good ───────── */

/** Only "there is no such file" counts. A file that cannot be looked at (no permission, a failing drive, a share that has stopped answering) may well still exist. */
function goneForSure(file) {
  try { fs.statSync(file); return false; } catch (err) { return err.code === 'ENOENT' || err.code === 'ENOTDIR'; }
}
/** Records from before the video folder (full paths) whose file is not there. Records of videos kept in the video folder are never among them. */
const goneRecords = () => videoRows().filter((r) => !isStored(r.path) && goneForSure(r.path));

/** What "Forget missing videos" would remove, for the person to judge: how many of each kind, and the folders they point to. */
export function missingRecords() {
  const folders = new Map();
  const out = { video: 0, theme: 0, folders: [], more_folders: 0 };
  for (const r of goneRecords()) {
    out[r.kind]++;
    const dir = path.dirname(r.path);
    folders.set(dir, (folders.get(dir) || 0) + 1);
  }
  const all = [...folders].sort((a, b) => b[1] - a[1]);
  out.folders = all.slice(0, 50).map(([folder, count]) => ({ folder, count }));
  out.more_folders = Math.max(0, all.length - 50);
  return out;
}

/** Remove those records, on an admin's word. Each file is looked for again as its record is removed. No file and no game is touched. */
export function forgetMissing({ confirm = false } = {}) {
  requireNotMigrating();
  if (confirm !== true) throw bad('Confirm that these videos are gone for good.');
  const removed = { video: 0, theme: 0 };
  db.transaction(() => {
    for (const r of goneRecords()) {
      removed[r.kind] += db.prepare(`DELETE FROM ${TABLES[r.kind]} WHERE platform = ? AND title_key = ? AND path = ?`).run(r.platform, r.title_key, r.path).changes;
    }
  })();
  return removed;
}

/* ───────── choosing the folder ───────── */

export function checkCandidate(raw, artFolders) {
  const given = String(raw || '').trim();
  if (!given) return { root: defaultVideoRoot(), chosen: '' };
  if (!path.isAbsolute(given)) throw bad('Give the full path of the folder (it must start with / or a drive letter such as D:\\).');
  const root = path.resolve(given);
  if (root === defaultVideoRoot()) return { root, chosen: '' };
  if (root === path.parse(root).root) throw bad('Choose a folder, not a whole drive.');
  let ok = false; try { ok = fs.statSync(root).isDirectory(); } catch { /* missing */ }
  if (!ok) throw bad('That is not a folder this server can see. Create it first.');
  const data = path.resolve(dataDir());
  if (isInside(root, data) || isInside(data, root)) throw bad('The video folder cannot be inside the database folder, or hold it.');
  if (isInside(root, storageRoot()) || isInside(storageRoot(), root)) {
    if (!isInside(root, defaultVideoRoot())) throw bad('Inside game-sauce storage only the videos folder can hold videos. Choose it, or a folder somewhere else.');
  }
  if (artFolders.some((f) => isInside(root, f) || isInside(f, root))) throw bad('The video folder must be separate from the game asset folders you import from: choose another folder.');
  try { const probe = path.join(root, `.gamesauce-write-test-${process.pid}`); fs.writeFileSync(probe, 'x'); fs.rmSync(probe, { force: true }); }
  catch { throw bad('game-sauce cannot write to that folder. Give the account it runs as permission to add files there.'); }
  return { root, chosen: root };
}

/** What choosing a folder would mean: how many of the videos kept in the video folder are found there, and how many are not. Nothing is changed. */
export function previewFolder(raw, artFolders = []) {
  const { root, chosen } = checkCandidate(raw, artFolders);
  let found = 0, missing = 0;
  for (const r of videoRows()) {
    if (!isStored(r.path)) continue;
    if (fileThere(path.join(root, ...r.path.split('/')))) found++; else missing++;
  }
  return { folder: root, is_default: !chosen, found, missing, free_bytes: freeBytes(root), current: videoRoot() };
}

/** Make `root` the video folder. `chosen` is what is remembered ('' for the default). */
export function useFolder(root, chosen) {
  fs.mkdirSync(root, { recursive: true });
  const id = readNoteId(root) || folderId();   // a moved folder brings its id with it
  writeNote(root, id);
  metaSet('video_folder_id', id);
  metaSet('video_folder', chosen);
}
/** Mark `root` as a video folder of this library before anything is copied into it: from then on no import reads it. */
export const markFolder = (root) => writeNote(root, folderId());
export const folderMarked = (root) => readNoteId(root) === folderId();

export function setFolder(raw, artFolders = []) {
  requireNotMigrating();
  const { root, chosen } = checkCandidate(raw, artFolders);
  const preview = previewFolder(raw, artFolders);
  useFolder(root, chosen);
  return preview;
}

/* ───────── putting a video in the folder ───────── */

const fileSlug = (s) => String(s).replace(/[^a-z0-9_-]/gi, '_');
/** A file name made from a key: at most 120 characters, and short enough in bytes for Linux (255), which letters of other scripts reach sooner. */
export function fileStem(key) {
  let stem = '';
  for (const c of String(key).replace(/ /g, '-')) {
    if (stem.length + c.length > 120 || Buffer.byteLength(stem + c) > 180) break;
    stem += c;
  }
  return stem;
}

export async function sha1Of(file) {
  const h = crypto.createHash('sha1');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
export const sameFile = (a, b) => { try { const x = fs.statSync(a), y = fs.statSync(b); return x.ino !== 0 && x.ino === y.ino && x.dev === y.dev; } catch { return false; } };

/** A place in the folder for this game's video that overwrites nothing: { rel, abs, have } (have: the very same video is there already). */
export async function placeFor({ platform, kind, key, ext, source = null }) {
  const dir = [fileSlug(platform), KINDS[kind]];
  for (let n = 1; ; n++) {
    const rel = [...dir, `${fileStem(key)}${n > 1 ? `-${n}` : ''}.${ext}`].join('/');
    const abs = path.join(videoRoot(), ...rel.split('/'));
    if (!fs.existsSync(abs)) return { rel, abs, have: false };
    if (source && fileThere(abs) && fs.statSync(abs).size === fs.statSync(source).size && await sha1Of(abs) === await sha1Of(source)) return { rel, abs, have: true };
  }
}

/** A copy that is proved: written beside its place, read back and compared with what was read from the source, and only then given its name. */
export async function checkedCopy(source, dest) {
  const part = `${dest}.part`;
  const read = crypto.createHash('sha1');
  try {
    await pipeline(fs.createReadStream(source), new Transform({ transform(chunk, _e, done) { read.update(chunk); done(null, chunk); } }), fs.createWriteStream(part));
    const handle = await fsp.open(part, 'r+');
    try { await handle.sync(); } finally { await handle.close(); }
    if (await sha1Of(part) !== read.digest('hex') || (await fsp.stat(part)).size !== (await fsp.stat(source)).size) throw new Error('the saved copy did not match the original');
    await fsp.rename(part, dest);
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Put a video file into the folder, call record(relativePath, bytes) and, for a move, remove the original, in that order: until the video is saved, checked and recorded the original is
 * not touched, and anything that fails leaves it where it is. A move on one drive makes a second name for the same file (instant, no extra room); otherwise it is copied and checked.
 * keepSource() true keeps the original even in a move (another record still needs it). Returns { rel, bytes, removed, left } (left: why a move could not remove the original).
 */
export async function addVideoFile({ source, platform, kind, key, ext, move = false, record, keepSource = () => false, planned = 0 }) {
  requireNotMigrating();
  requireFolder();
  if (move && inAnotherPathToAVideoFolder(source)) throw new Error(PROTECTED);
  const bytes = (await fsp.stat(source)).size;
  const place = await placeFor({ platform, kind, key, ext, source });
  if (path.resolve(source) === path.resolve(place.abs)) throw new Error('that file is already the one in the video folder');
  // One file reached by two paths (two mounts of one share, a linked folder) has a single name: "removing the original" would remove the only copy.
  // A second name of its own (a move that was cut short) counts two, and is safe to finish.
  if (place.have && sameFile(source, place.abs) && fs.statSync(source).nlink < 2) throw new Error('that file is already the one in the video folder');
  let made = false;
  if (!place.have) {
    await fsp.mkdir(path.dirname(place.abs), { recursive: true });
    let linked = false;
    if (move) { try { await fsp.link(source, place.abs); linked = true; } catch { /* another drive, or one without such links: copy */ } }
    if (!linked) {
      if (!roomFor(videoRoot(), bytes, planned)) throw outOfRoom();
      await checkedCopy(source, place.abs);
    } else if (!sameFile(source, place.abs) && (await fsp.stat(place.abs)).size !== bytes) {
      await fsp.rm(place.abs, { force: true });
      throw new Error('the saved copy did not match the original');
    }
    made = true;
  }
  try {
    requireFolder();   // the drive may have gone while copying
    record(place.rel, bytes);
  } catch (err) {
    if (made) await fsp.rm(place.abs, { force: true }).catch(() => {});
    throw err;
  }
  let removed = false, left = '';
  // Asked again at the moment of removing: copying takes time. And a file a record keeps by its place in the folder is that record's video, not an original.
  const kept = () => keepSource() || (isInside(source, videoRoot()) && inUse(path.relative(videoRoot(), path.resolve(source)).split(path.sep).join('/')));
  if (move && inAnotherPathToAVideoFolder(source)) left = PROTECTED;
  else if (move && !kept()) {
    try { await fsp.unlink(source); removed = true; }
    catch (err) { left = err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS' ? 'game-sauce has no permission to remove it' : 'it could not be removed'; }
  }
  return { rel: place.rel, bytes, removed, left };
}

/** True while any record points at this path. */
export const inUse = (stored) => Object.values(TABLES).some((t) => db.prepare(`SELECT 1 FROM ${t} WHERE path = ?`).get(stored));

/** Remove a replaced video, and only one that is in the video folder and that nothing points at any more. An older record's file is not game-sauce's to remove. */
export function removeReplaced(stored) {
  if (!isStored(stored) || inUse(stored)) return false;
  try { fs.unlinkSync(resolveVideoPath(stored)); return true; } catch { return false; }
}
