// Moving the video folder to a new location, from inside the app. In this order, and never any other:
//   1. check the new location (it can be seen and written to, it is empty, it is really a different folder) and the room there (the videos, plus 10%);
//   2. copy every video, each copy read back and compared with what was read from the original. The old folder stays in use all along, and nothing is added to it;
//   3. check that every video is there, and only then use the new folder. Any failure leaves the old one in use;
//   4. the old copies stay until an admin asks for them to be removed, and each goes only if the new one is still there and the same.
// Where it has got to is kept in the database, so the screen can report it and a run cut short by a restart can be carried on without copying anything twice.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import db from '../db.js';
import {
  videoRows, videoRoot, isStored, isInside, fileThere, folderAvailable, checkCandidate, useFolder, markFolder, folderMarked, defaultVideoRoot,
  checkedCopy, sha1Of, inUse, setMigrating, requireFolder, NOTE_NAME
} from './videostore.js';
import { measureSpace, roomFor, NOT_ENOUGH } from './space.js';
import { videoJobRunning } from './videoimport.js';
import { downloadsRunning } from './emumovies.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const IGNORED = new Set(['lost+found', '.DS_Store', 'Thumbs.db', 'desktop.ini']);
const LIST_MAX = 50;   // names kept for the report; the counts are always complete

const metaGet = (k) => db.prepare('SELECT value FROM meta WHERE key = ?').get(k)?.value || '';
const metaSet = (k, v) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const load = () => { try { return JSON.parse(metaGet('video_migration') || 'null'); } catch { return null; } };
const save = (s) => metaSet('video_migration', JSON.stringify(s));
const movedList = () => { try { return JSON.parse(metaGet('video_migration_files') || '[]'); } catch { return []; } };

let live = false, stopAsked = false;
export const migrationIdle = async () => { while (live) await new Promise((r) => setTimeout(r, 20)); };

/** The last or present move, for the screen. A run that a restart cut short is said to be "stopped"; a removal cut short can simply be asked for again. */
export function migrationStatus() {
  const s = load();
  if (!s) return { state: 'none' };
  if (!live && (s.state === 'copying' || s.state === 'checking')) return { ...s, state: 'stopped', interrupted: true };
  if (!live && s.state === 'removing') return { ...s, state: 'switched' };
  return s;
}
const canResume = (s) => ['stopped', 'failed'].includes(s.state);

const at = (root, rel) => path.join(root, ...rel.split('/'));
/** The videos kept in the folder, as files: those that are there (with their size) and those that cannot be found. */
function survey(root) {
  const present = [], missing = [];
  for (const rel of new Set(videoRows().filter((r) => isStored(r.path)).map((r) => r.path))) {
    const file = at(root, rel);
    if (fileThere(file)) present.push({ rel, bytes: fs.statSync(file).size }); else missing.push(rel);
  }
  return { present, missing };
}
/** Videos recorded outside the folder that are still there: they would be left behind, so they are brought in first. */
const leftOutside = () => videoRows().filter((r) => !isStored(r.path) && fileThere(r.path)).length;

/** Two paths can be one folder (a share mounted twice, a linked folder). A file made in one must not appear in the other. */
function separateFolders(a, b) {
  const name = `.gamesauce-check-${crypto.randomUUID()}`;
  const probe = path.join(a, name);
  try { fs.writeFileSync(probe, 'x'); return !fs.existsSync(path.join(b, name)); }
  finally { fs.rmSync(probe, { force: true }); }
}

function checkTarget(raw, artFolders, resuming) {
  const from = videoRoot();
  if (!String(raw || '').trim() && from === defaultVideoRoot()) throw bad('Type or choose the new location.');
  if (!String(raw || '').trim()) fs.mkdirSync(defaultVideoRoot(), { recursive: true });
  const target = checkCandidate(raw, artFolders);
  if (target.root === from) throw bad('The videos are there already. Choose a different location.');
  if (isInside(target.root, from) || isInside(from, target.root)) throw bad('The new location cannot be inside the present one, or hold it.');
  // Adding and removing, in a subfolder as the videos will be.
  const trial = path.join(target.root, `.gamesauce-trial-${process.pid}`);
  try { fs.mkdirSync(trial, { recursive: true }); fs.writeFileSync(path.join(trial, 'x'), 'x'); fs.rmSync(path.join(trial, 'x')); fs.rmdirSync(trial); }
  catch { throw bad('game-sauce cannot add and remove files in that folder. Give the account it runs as permission to do both.'); }
  const again = resuming && resuming.to === target.root && folderMarked(target.root);
  if (!again && fs.readdirSync(target.root).some((n) => !IGNORED.has(n))) throw bad('That folder is not empty. Choose an empty folder.');
  if (!separateFolders(target.root, from)) throw bad('That is the folder the videos are in now, reached by another path. Choose a different location.');
  return { ...target, again };
}

/** Room still needed at the new location: what is not there already at the right size. */
const stillNeeded = (root, present) => present.reduce((t, f) => t + (fileThere(at(root, f.rel)) && fs.statSync(at(root, f.rel)).size === f.bytes ? 0 : f.bytes), 0);

/** Everything the screen shows before the move can be started. Nothing is moved. */
export function checkMigration(raw, artFolders = []) {
  const from = videoRoot(), last = migrationStatus();
  const out = { from, to: String(raw || '').trim(), location: { ok: false, message: '' }, count: 0, bytes: 0, missing: 0, missing_list: [], outside: leftOutside(), space: null, available: folderAvailable(), ready: false };
  if (!out.available) return out;
  const { present, missing } = survey(from);
  Object.assign(out, { count: present.length, bytes: present.reduce((t, f) => t + f.bytes, 0), missing: missing.length, missing_list: missing.slice(0, LIST_MAX) });
  let target;
  try { target = checkTarget(raw, artFolders, canResume(last) ? last : null); }
  catch (err) { if (!err.status) throw err; out.location.message = err.message; return out; }
  out.to = target.root;
  out.location.ok = true;
  out.space = measureSpace([{ dir: target.root, bytes: stillNeeded(target.root, present) }]);
  out.ready = out.space.fits && !out.outside;
  return out;
}

export function startMigration({ to, accept_missing = false }, artFolders = []) {
  if (live) throw bad('The videos are already being moved.', 409);
  const last = migrationStatus();
  if (last.state === 'switched') throw bad('First remove or keep the old copies from the last move.', 409);
  if (videoJobRunning() || downloadsRunning()) throw bad('Wait for the videos being added or downloaded to finish, then start the move.', 409);
  requireFolder();
  const check = checkMigration(to, artFolders);
  if (!check.location.ok) throw bad(check.location.message);
  if (check.outside) throw bad('Some older videos are not in the video folder yet. Bring them in first, so none are left behind.', 409);
  if (!check.space.fits) throw bad(NOT_ENOUGH, 409);
  if (check.missing && !accept_missing) throw bad('Some videos cannot be found. Put them back, or confirm that you want to move without them.', 409);
  const from = videoRoot(), target = checkTarget(to, artFolders, canResume(last) ? last : null);
  const { present, missing } = survey(from);
  markFolder(target.root);
  const state = {
    state: 'copying', from, to: target.root, to_chosen: target.chosen, total: present.length, total_bytes: present.reduce((t, f) => t + f.bytes, 0),
    done: 0, done_bytes: 0, copied: 0, already_there: 0, checked: 0, failed: 0, failures: [], missing: missing.length, missing_list: missing.slice(0, LIST_MAX),
    error: null, started_at: new Date().toISOString(), finished_at: null, removal: null
  };
  save(state);
  live = true; stopAsked = false; setMigrating(true);
  copyAll(state, present, stillNeeded(target.root, present))
    .catch((err) => { state.state = 'failed'; state.error = reason(err); })
    .finally(() => { state.finished_at = new Date().toISOString(); save(state); live = false; setMigrating(false); });
  return migrationStatus();
}

const reason = (err) => {
  if (err?.code === 'ENOSPC') return 'The new location ran out of space.';
  if (/^E[A-Z]+$/.test(String(err?.code || ''))) return `A file could not be read or saved (${err.code}).`;
  return String(err?.message || err).slice(0, 200);
};
const noteFailure = (s, rel, why) => { s.failed++; if (s.failures.length < LIST_MAX) s.failures.push({ file: rel, reason: why }); };

async function copyAll(s, present, planned) {
  for (const f of present) {
    if (stopAsked) { s.state = 'stopped'; return; }
    requireFolder();
    if (!folderMarked(s.to)) { s.state = 'failed'; s.error = 'The new location is no longer available.'; return; }
    const source = at(s.from, f.rel), dest = at(s.to, f.rel);
    try {
      if (fileThere(dest) && fs.statSync(dest).size === f.bytes && await sha1Of(dest) === await sha1Of(source)) s.already_there++;
      else {
        if (!roomFor(s.to, f.bytes, planned)) { s.state = 'failed'; s.error = 'Stopped: the new location would not keep enough free space (what is needed, plus 10%).'; return; }
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await checkedCopy(source, dest);
        s.copied++;
      }
    } catch (err) {
      noteFailure(s, f.rel, reason(err));
      if (err.code === 'ENOSPC') { s.state = 'failed'; s.error = reason(err); return; }
    }
    s.done++; s.done_bytes += f.bytes;
    save(s);
  }
  if (stopAsked) { s.state = 'stopped'; return; }
  if (s.failed) { s.state = 'failed'; s.error = 'Some videos could not be copied, so your videos are still used from where they were.'; return; }
  // The result is checked as a whole before anything is switched.
  s.state = 'checking'; save(s);
  for (const f of present) {
    if (fileThere(at(s.to, f.rel)) && fs.statSync(at(s.to, f.rel)).size === f.bytes) s.checked++;
    else noteFailure(s, f.rel, 'It is not complete in the new location.');
  }
  if (s.failed || !folderMarked(s.to)) { s.state = 'failed'; s.error = 'The check of the new location did not pass, so your videos are still used from where they were.'; return; }
  db.transaction(() => { metaSet('video_migration_files', JSON.stringify(present.map((f) => f.rel))); useFolder(s.to, s.to_chosen); })();
  s.state = 'switched';
}

export function stopMigration() {
  if (live) stopAsked = true;
  return migrationStatus();
}

/* ───────── the old copies ───────── */

/** Keep the old copies: the move is closed, and nothing more is offered for them. */
export function keepOldCopies() {
  const s = migrationStatus();
  if (s.state !== 'switched' || live) throw bad('There are no old copies waiting.', 409);
  save({ ...s, state: 'kept' });
  return migrationStatus();
}

/** Remove the videos from the old location. Only an admin's word does it (confirm), and a file goes only when its copy in use is there and the same. */
export function removeOldCopies({ confirm = false }) {
  const s = migrationStatus();
  if (live) throw bad('Wait for the present step to finish.', 409);
  if (s.state !== 'switched') throw bad('There are no old copies waiting.', 409);
  if (confirm !== true) throw bad('Confirm that the old copies may be removed.');
  if (videoRoot() !== s.to) throw bad('The video folder has been changed since this move, so nothing was removed.', 409);
  requireFolder();
  if (!fs.existsSync(s.from)) throw bad('The old location cannot be reached right now.', 409);
  if (!separateFolders(s.from, s.to)) throw bad('The old and new locations are the same folder, so nothing was removed.', 409);
  const files = movedList();
  const state = { ...s, state: 'removing', removal: { total: files.length, done: 0, removed: 0, kept: 0, kept_list: [], other_files: 0, finished_at: null } };
  save(state);
  live = true; stopAsked = false; setMigrating(true);
  removeAll(state, files)
    .catch((err) => { state.state = 'switched'; state.error = reason(err); })
    .finally(() => { save(state); live = false; setMigrating(false); });
  return migrationStatus();
}

async function removeAll(s, files) {
  const r = s.removal;
  const keptFiles = new Set();
  const keep = (rel, why) => { keptFiles.add(at(s.from, rel)); r.kept++; if (r.kept_list.length < LIST_MAX) r.kept_list.push({ file: rel, reason: why }); };
  for (const rel of files) {
    if (stopAsked) { s.state = 'switched'; return; }
    requireFolder();
    const old = at(s.from, rel), now = at(s.to, rel);
    try {
      if (!fileThere(old)) { /* gone already */ }
      else if (inUse(old)) keep(rel, 'A game still uses this copy.');
      else if (!fileThere(now) || await sha1Of(now) !== await sha1Of(old)) keep(rel, 'The copy in the new location is not the same.');
      else { await fs.promises.unlink(old); r.removed++; }
    } catch (err) { keep(rel, reason(err)); }
    r.done++;
    save(s);
  }
  tidy(s.from, r, keptFiles);
  r.finished_at = new Date().toISOString();
  s.state = 'removed';
}

/** Folders the removal emptied go, and the old note with them when nothing else is left. Anything that is not one of the moved videos stays, and is counted. */
function tidy(root, r, keptFiles) {
  let others = 0;
  const walk = (dir) => {
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); try { fs.rmdirSync(p); } catch { /* not empty */ } }
      else if (!(dir === root && e.name === NOTE_NAME) && !IGNORED.has(e.name) && !keptFiles.has(path.resolve(p))) others++;
    }
  };
  walk(root);
  r.other_files = others;
  if (others || r.kept) return;
  try { fs.rmSync(path.join(root, NOTE_NAME), { force: true }); if (root !== defaultVideoRoot()) fs.rmdirSync(root); } catch { /* a drive's top folder stays */ }
}
