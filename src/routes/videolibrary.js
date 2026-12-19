// The Game Videos screen: the video folder and what goes into it (src/lib/videostore.js, src/lib/videoimport.js).
// Choosing the folder and bringing in videos recorded elsewhere are an admin's. Anyone may Copy videos from a listed folder into games that have none.
import express from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { requireAdmin } from './auth.js';
import { librarySummary, previewFolder, setFolder, missingRecords, forgetMissing, NOTE_NAME } from '../lib/videostore.js';
import { previewVideoImport, startVideoImport, previewAdopt, startAdopt, videoJobStatus, videoJobRunning } from '../lib/videoimport.js';
import { downloadsRunning } from '../lib/emumovies.js';
import { folderFromLabel, getArtFolders } from '../lib/artimport.js';
import { exportFiles, exportSummary } from '../lib/videoexport.js';
import { zipFiles } from '../lib/bigzip.js';
import { migrationStatus, checkMigration, startMigration, stopMigration, removeOldCopies, keepOldCopies } from '../lib/videomigrate.js';

const router = express.Router();
const fail = (res, next, err) => (err.status ? res.status(err.status).json({ error: err.message }) : next(err));
const handle = (fn) => async (req, res, next) => { try { res.json(await fn(req)); } catch (err) { fail(res, next, err); } };

router.get('/', handle((req) => {
  const s = librarySummary();
  if (req.user?.role === 'admin') return { ...s, note_name: NOTE_NAME, can_manage: true };
  return { available: s.available, low_space: s.low_space, can_manage: false };   // members are not told where things are on the server
}));

// body: { folder } ('' for the default). Without apply: what choosing it would find. With apply: chooses it.
router.post('/folder', requireAdmin, handle((req) => {
  const folder = String(req.body?.folder || '').slice(0, 1000);
  if (req.body?.apply !== true) return previewFolder(folder, getArtFolders());
  if (videoJobRunning() || downloadsRunning()) throw Object.assign(new Error('Wait for the videos being added or downloaded to finish, then choose the folder.'), { status: 409 });
  const out = setFolder(folder, getArtFolders());
  req.auditDetail = { video_folder: out.folder, found: out.found, missing: out.missing };
  return out;
}));

const importOptions = (req) => ({
  folder: folderFromLabel(String(req.body?.folder || '')), mode: String(req.body?.mode || ''), replace: req.body?.replace === true,
  cut: String(req.body?.cut || '').slice(0, 200), kind: String(req.body?.kind || ''), platform: String(req.body?.platform || '').slice(0, 60),
  confirm_move: req.body?.confirm_move === true, confirm_replace: req.body?.confirm_replace === true,
  only: req.body?.only === 'music' ? ['music'] : null   // Game Music brings in music and nothing else; Game Videos never brings in music
});

// body: { folder, mode: 'move' | 'copy', replace, cut, kind, platform, apply }. Without apply: what it would do.
// Videos and music are shared by everyone, so only an admin brings them in (a member could otherwise add anything the server's listed folders hold).
router.post('/import', requireAdmin, handle(async (req) => {
  const opts = importOptions(req);
  if (req.body?.apply !== true) return previewVideoImport(req.user, opts);
  req.auditDetail = { mode: opts.mode, replace: opts.replace };
  return startVideoImport(req.user, opts);
}));

// Videos recorded outside the video folder: earlier downloads, and videos linked from a folder before.
router.post('/adopt', requireAdmin, handle((req) => {
  const group = String(req.body?.group || ''), mode = String(req.body?.mode || '');
  if (req.body?.apply !== true) return previewAdopt(group, mode);
  req.auditDetail = { group, mode: group === 'downloads' ? 'move' : mode };
  return startAdopt(req.user, { group, mode, confirm_move: req.body?.confirm_move === true });
}));

router.get('/job', handle((req) => videoJobStatus(req.user)));

// Records of videos from before the video folder whose files are gone. Without apply: what would be forgotten.
router.post('/forget-missing', requireAdmin, handle((req) => {
  if (req.body?.apply !== true) return missingRecords();
  if (videoJobRunning()) throw Object.assign(new Error('Videos are already being added. Wait for that to finish.'), { status: 409 });
  const removed = forgetMissing({ confirm: req.body?.confirm === true });
  req.auditDetail = { forgot_videos: removed.video, forgot_theme_videos: removed.theme };
  return removed;
}));

// Moving the video folder to a new location (src/lib/videomigrate.js). All of it an admin's.
router.get('/migration', requireAdmin, handle(() => migrationStatus()));
router.post('/migration/check', requireAdmin, handle((req) => checkMigration(String(req.body?.to || '').slice(0, 1000), getArtFolders())));
router.post('/migration/start', requireAdmin, handle((req) => {
  const out = startMigration({ to: String(req.body?.to || '').slice(0, 1000), accept_missing: req.body?.accept_missing === true }, getArtFolders());
  req.auditDetail = { from: out.from, to: out.to, videos: out.total };
  return out;
}));
router.post('/migration/stop', requireAdmin, handle(() => stopMigration()));
router.post('/migration/remove-old', requireAdmin, handle((req) => {
  const out = removeOldCopies({ confirm: req.body?.confirm === true });
  req.auditDetail = { old_location: out.from };
  return out;
}));
router.post('/migration/keep-old', requireAdmin, handle(() => keepOldCopies()));

// Settings > Backups > Videos and music: the folder's files as one zip (admin, read only). ?platform=a,b (blank = all), ?kinds=video,theme,music (blank = all).
const exportOpts = (q) => ({
  platforms: String(q.platform || '').split(',').map((x) => x.trim()).filter(Boolean),
  kinds: String(q.kinds || '').split(',').map((x) => x.trim()).filter(Boolean)
});
router.get('/export/summary', requireAdmin, handle((req) => exportSummary(exportOpts(req.query))));
router.get('/export.zip', requireAdmin, async (req, res, next) => {
  const entries = exportFiles(exportOpts(req.query));
  if (!entries.length) return res.status(404).json({ error: 'No videos or music to export for that choice' });
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="game-sauce-videos-music-${stamp}.zip"`);
  req.auditDetail = { files: entries.length };
  try { await pipeline(Readable.from(zipFiles(entries)), res); } catch (err) { if (!res.headersSent) next(err); else res.destroy(err); }
});

export default router;
