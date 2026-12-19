// Game Videos and the video folder (src/lib/videostore.js, src/lib/videoimport.js): Move and Copy with no links, nothing removed on its own,
// records kept when files cannot be found, and a folder that can be moved and chosen again.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-videolib-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'vladmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'vl-admin-password-1';

const PACK = path.join(TMP, 'pack');
const DEFAULT = path.join(TMP, 'storage', 'videos');
let server, base, db, admin, member, game, store, NOTE;

const call = async (p, { token = admin, method = 'GET', body } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* a video */ }
  return { status: res.status, text, body: json };
};
const post = (p, body, token) => call(p, { method: 'POST', body, token });
const mp4 = (mark) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from(mark)]);
const write = (file, buf) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buf); return file; };
const inPack = (mark = 'PLAY') => write(path.join(PACK, 'snes', 'videos', 'Folder Game.mp4'), mp4(mark));
const finished = async () => { for (let i = 0; i < 200; i++) { const j = (await call('/api/video-library/job')).body; if (!j.running) return j; await new Promise((r) => setTimeout(r, 25)); } throw new Error('the run did not finish'); };
const add = async (extra = {}) => {
  const r = await post('/api/video-library/import', { folder: PACK, mode: 'copy', confirm_move: true, confirm_replace: true, apply: true, ...extra });
  return r.status === 200 ? finished() : r;
};
const row = () => db.prepare("SELECT path, source FROM game_videos WHERE platform = 'snes' AND title_key = 'folder game'").get();
const plays = async () => { const r = await call(`/api/videos/file?kind=rom&id=${game}`); return r.status === 200 ? r.text.slice(24) : r.status; };
const IN_FOLDER = 'snes/gameplay/folder-game.mp4';

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  store = await import('../src/lib/videostore.js');
  NOTE = store.NOTE_NAME;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  admin = await login('vladmin', 'vl-admin-password-1');
  await post('/api/auth/users', { username: 'vlmember', password: 'vl-member-pass-12', role: 'user' });
  member = await login('vlmember', 'vl-member-pass-12');
  game = Number(db.prepare("INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes) VALUES ('Folder Game', 'folder game', 'fg.sfc', (SELECT id FROM platforms WHERE slug = 'snes'), 'x', 1)").run().lastInsertRowid);
  fs.mkdirSync(PACK, { recursive: true });
  await call('/api/art/folders', { method: 'PUT', body: { folders: [PACK] } });
});
beforeEach(() => {
  db.prepare('DELETE FROM game_videos').run(); db.prepare('DELETE FROM theme_videos').run();
  db.prepare("DELETE FROM meta WHERE key IN ('video_folder', 'video_folder_id')").run();
  fs.rmSync(DEFAULT, { recursive: true, force: true }); fs.rmSync(PACK, { recursive: true, force: true }); fs.mkdirSync(PACK, { recursive: true });
});
after(async () => {
  server?.closeAllConnections(); await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

test('Move or Copy must be chosen, and a move must be confirmed', async () => {
  const src = inPack();
  assert.equal((await post('/api/video-library/import', { folder: PACK })).status, 400);
  assert.equal((await post('/api/video-library/import', { folder: PACK, mode: 'link', apply: true })).status, 400, 'there is no linking');
  assert.equal((await post('/api/video-library/import', { folder: PACK, mode: 'move', apply: true })).status, 400);
  assert.equal((await post('/api/video-library/import', { folder: PACK, mode: 'copy', replace: true, apply: true })).status, 400, 'replacing is confirmed too');
  assert.ok(fs.existsSync(src)); assert.equal(row(), undefined);
});

test('Copy keeps the original; the video plays from the video folder, which carries its note', async () => {
  const src = inPack();
  const job = await add();
  assert.equal(job.added.video, 1); assert.equal(job.removed, 0);
  assert.equal(row().path, IN_FOLDER);
  assert.ok(fs.existsSync(src));
  assert.match(fs.readFileSync(path.join(DEFAULT, NOTE), 'utf8'), /Do not delete/);
  fs.rmSync(PACK, { recursive: true });
  assert.equal(await plays(), 'PLAY');
});

test('Move takes only the matched videos out of the source folder', async () => {
  const src = inPack();
  const other = write(path.join(PACK, 'snes', 'videos', 'Nobody Has This.mp4'), mp4('OTHER'));
  const old = write(path.join(PACK, 'snes', 'videos', 'Folder Game.avi'), Buffer.from('RIFF....AVI '));
  const job = await add({ mode: 'move' });
  assert.equal(job.added.video, 1); assert.equal(job.removed, 1); assert.equal(job.unmatched, 1); assert.equal(job.unsupported, 1);
  assert.ok(!fs.existsSync(src), 'the matched one has moved');
  assert.ok(fs.existsSync(other) && fs.existsSync(old), 'the rest is left where it was');
  assert.equal(await plays(), 'PLAY');
});

test('a move that cannot be saved or recorded leaves the original where it is', async () => {
  const src = inPack();
  await assert.rejects(store.addVideoFile({ source: src, platform: 'snes', kind: 'video', key: 'folder game', ext: 'mp4', move: true, record: () => { throw new Error('the database said no'); } }), /database said no/);
  assert.ok(fs.existsSync(src), 'the original stays');
  assert.ok(!fs.existsSync(path.join(DEFAULT, ...IN_FOLDER.split('/'))), 'and nothing is left half done');
  db.exec("CREATE TRIGGER vl_refuse BEFORE INSERT ON game_videos BEGIN SELECT RAISE(ABORT, 'refused'); END");
  try {
    const job = await add({ mode: 'move' });
    assert.equal(job.failed, 1); assert.equal(job.removed, 0);
    assert.ok(fs.existsSync(src));
  } finally { db.exec('DROP TRIGGER vl_refuse'); }
});

test('a copy never overwrites a file already in the folder that is not the same video', async () => {
  inPack('NEW');
  await add(); db.prepare('DELETE FROM game_videos').run();   // a video in the folder that no record names
  inPack('NEWER');
  await add();
  assert.equal(row().path, 'snes/gameplay/folder-game-2.mp4');
  assert.equal(fs.readFileSync(path.join(DEFAULT, ...IN_FOLDER.split('/'))).toString('latin1').slice(24), 'NEW');
});

test('replacing removes the old video only from the video folder, and only after the new one is saved', async () => {
  inPack('FIRST'); await add();
  const first = path.join(DEFAULT, ...row().path.split('/'));
  inPack('SECOND');
  await add();
  assert.equal(await plays(), 'FIRST', 'kept unless asked');
  await add({ replace: true });
  assert.equal(await plays(), 'SECOND');
  assert.ok(!fs.existsSync(first));
  // an older record that points outside the folder: its file is not game-sauce's to remove
  const mine = write(path.join(TMP, 'elsewhere', 'mine.mp4'), mp4('MINE'));
  db.prepare("UPDATE game_videos SET path = ? WHERE title_key = 'folder game'").run(mine);
  await add({ replace: true });
  assert.equal(await plays(), 'SECOND'); assert.ok(fs.existsSync(mine));
});

test('a video whose file cannot be found keeps its record: playing it, asking about it and a search that finds nothing erase nothing', async () => {
  inPack(); await add();
  const theme = write(path.join(TMP, 'gone', 'theme.mp4'), mp4('THEME'));
  const { setThemeVideo, themeVideoFile } = await import('../src/lib/themevideos.js');
  setThemeVideo('snes', 'folder game', theme, 28);
  fs.rmSync(theme); fs.rmSync(path.join(DEFAULT, ...IN_FOLDER.split('/')));
  assert.equal(await plays(), 404);
  assert.equal((await call(`/api/videos/status?kind=rom&id=${game}`)).body.available, false);
  assert.equal(themeVideoFile({ title: 'Folder Game', platform: 'snes' }), null);
  const { ensureVideo, registerVideoSource } = await import('../src/lib/emumovies.js');
  registerVideoSource({ id: 'nothing', label: 'Nothing', enabled: () => true, find: async () => null });
  assert.equal((await ensureVideo({ title: 'Folder Game', platform: 'snes', force: true }, { apiImpl: { findVideo: async () => null } })).status, 'none');
  assert.equal(row().path, IN_FOLDER, 'the record is as it was');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM theme_videos').get().c, 1);
  // putting the file back is all it takes
  write(path.join(DEFAULT, ...IN_FOLDER.split('/')), mp4('BACK'));
  assert.equal(await plays(), 'BACK');
});

test('a folder that is not the real one is unavailable: nothing is written into it and nothing is forgotten', async () => {
  inPack(); await add();
  fs.rmSync(DEFAULT, { recursive: true }); fs.mkdirSync(DEFAULT);   // a drive that is not mounted leaves an empty directory
  assert.equal((await call('/api/video-library')).body.available, false);
  const src = inPack('AGAIN');
  const refused = await post('/api/video-library/import', { folder: PACK, mode: 'move', confirm_move: true, apply: true });
  assert.equal(refused.status, 409); assert.match(refused.body.error, /not available/);
  const { ensureVideo } = await import('../src/lib/emumovies.js');
  const asked = await ensureVideo({ title: 'Some Other Game', platform: 'snes' });
  assert.notEqual(asked.status, 'ready');
  assert.deepEqual(fs.readdirSync(DEFAULT), [], 'nothing written');
  assert.ok(fs.existsSync(src)); assert.equal(row().path, IN_FOLDER);
});

test('the whole folder can be moved and chosen again', async () => {
  inPack(); await add();
  const moved = path.join(TMP, 'my videos');
  fs.renameSync(DEFAULT, moved);
  assert.equal((await call('/api/video-library')).body.available, false);
  const look = await post('/api/video-library/folder', { folder: moved });
  assert.equal(look.status, 200); assert.equal(look.body.found, 1); assert.equal(look.body.missing, 0);
  assert.equal((await call('/api/video-library')).body.available, false, 'looking changes nothing');
  assert.equal((await post('/api/video-library/folder', { folder: moved, apply: true })).status, 200);
  const s = (await call('/api/video-library')).body;
  assert.equal(s.available, true); assert.equal(s.in_folder, 1); assert.equal(s.is_default, false);
  assert.equal(await plays(), 'PLAY');
  const empty = path.join(TMP, 'empty'); fs.mkdirSync(empty, { recursive: true });
  assert.equal((await post('/api/video-library/folder', { folder: empty })).body.missing, 1, 'the wrong folder says what would be missing');
  fs.rmSync(moved, { recursive: true, force: true });
});

test('the folder cannot overlap the folders videos come from or the database, and only an admin chooses it', async () => {
  for (const bad of [PACK, path.join(TMP, 'data'), TMP, path.join(TMP, 'storage'), 'relative/folder', path.join(TMP, 'not there')]) {
    assert.equal((await post('/api/video-library/folder', { folder: bad })).status, 400, bad);
  }
  assert.equal((await post('/api/video-library/folder', { folder: '' }, member)).status, 403);
  const s = (await call('/api/video-library', { token: member })).body;
  assert.equal(s.folder, undefined, 'a member is not told where it is');
  assert.equal(s.can_manage, false);
});

test('earlier downloads are moved into the folder, and linked videos are moved or copied as chosen', async () => {
  const download = write(path.join(DEFAULT, 'snes', 'folder-game.mp4'), mp4('DOWNLOAD'));
  const linked = write(path.join(TMP, 'linked', 'theme.mp4'), mp4('THEME'));
  const gone = path.join(TMP, 'linked', 'gone.mp4');
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', 'folder game', ?, 32, 'screenscraper')").run(download);
  db.prepare("INSERT INTO theme_videos (platform, title_key, path, bytes) VALUES ('snes', 'folder game', ?, 29)").run(linked);
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', 'lost game', ?, 1, 'folder')").run(gone);
  let s = (await call('/api/video-library')).body;
  assert.equal(s.outside_downloads, 1); assert.equal(s.outside_linked, 1); assert.equal(s.outside_missing, 1);
  assert.equal(await plays(), 'DOWNLOAD', 'an older record still plays');

  assert.equal((await post('/api/video-library/adopt', { group: 'downloads' }, member)).status, 403);
  assert.equal((await post('/api/video-library/adopt', { group: 'downloads', apply: true })).status, 200);
  assert.equal((await finished()).added.video, 1);
  assert.equal(row().path, IN_FOLDER); assert.equal(row().source, 'screenscraper');
  assert.ok(!fs.existsSync(download)); assert.equal(await plays(), 'DOWNLOAD');

  assert.equal((await post('/api/video-library/adopt', { group: 'linked', apply: true })).status, 400, 'Move or Copy');
  assert.equal((await post('/api/video-library/adopt', { group: 'linked', mode: 'move', apply: true })).status, 400, 'a move is confirmed');
  await post('/api/video-library/adopt', { group: 'linked', mode: 'copy', apply: true });
  assert.equal((await finished()).added.theme, 1);
  assert.equal(db.prepare('SELECT path FROM theme_videos').get().path, 'snes/theme/folder-game.mp4');
  assert.ok(fs.existsSync(linked), 'a copy keeps the original');
  assert.equal(db.prepare("SELECT path FROM game_videos WHERE title_key = 'lost game'").get().path, gone, 'a missing one keeps its record');
});

test('an original two games share is not removed until neither needs it', async () => {
  const shared = write(path.join(TMP, 'linked', 'shared.mp4'), mp4('SHARED'));
  for (const key of ['folder game', 'twin game']) db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', ?, ?, 30, 'folder')").run(key, shared);
  await post('/api/video-library/adopt', { group: 'linked', mode: 'move', confirm_move: true, apply: true });
  const job = await finished();
  assert.equal(job.added.video, 2); assert.equal(job.removed, 1); assert.equal(job.failed, 0);
  assert.ok(!fs.existsSync(shared));
  for (const r of db.prepare('SELECT path FROM game_videos').all()) assert.ok(fs.existsSync(path.join(DEFAULT, ...r.path.split('/'))), r.path);
});

test('the storage clean-up leaves the video folder alone', async () => {
  const stray = write(path.join(DEFAULT, 'snes', 'gameplay', 'no-record.mp4'), mp4('STRAY'));
  const then = new Date(Date.now() - 3600e3); fs.utimesSync(stray, then, then);
  await post('/api/admin/storage/clear', {});
  assert.ok(fs.existsSync(stray));
});

test('a move between drives copies, checks the copy, and only then removes the original; one that cannot be removed is reported', async () => {
  const fsp = (await import('node:fs/promises')).default;
  const realLink = fsp.link, realUnlink = fsp.unlink;
  fsp.link = async () => { throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' }); };
  try {
    const src = inPack('ACROSS');
    let job = await add({ mode: 'move' });
    assert.equal(job.added.video, 1); assert.equal(job.removed, 1); assert.ok(!fs.existsSync(src)); assert.equal(await plays(), 'ACROSS');
    db.prepare('DELETE FROM game_videos').run(); fs.rmSync(DEFAULT, { recursive: true, force: true });
    const kept = inPack('KEPT');
    fsp.unlink = async () => { throw Object.assign(new Error('read-only'), { code: 'EROFS' }); };
    job = await add({ mode: 'move' });
    assert.equal(job.added.video, 1); assert.equal(job.removed, 0); assert.equal(job.left, 1); assert.match(job.left_list[0].reason, /no permission/);
    assert.ok(fs.existsSync(kept)); assert.equal(await plays(), 'KEPT');
  } finally { fsp.link = realLink; fsp.unlink = realUnlink; }
});

test('a file reached by a second path to the video folder is never removed as an original', async () => {
  inPack(); await add();
  const alias = path.join(TMP, 'alias');
  fs.symlinkSync(path.join(DEFAULT, 'snes', 'gameplay'), alias, 'junction');   // a second way in, as a second mount of one share would be
  try {
    await assert.rejects(store.addVideoFile({ source: path.join(alias, 'folder-game.mp4'), platform: 'snes', kind: 'video', key: 'folder game', ext: 'mp4', move: true, record: () => {} }), /already the one/);
    assert.equal(await plays(), 'PLAY');
  } finally { fs.rmSync(alias, { recursive: true, force: true }); }
  assert.equal(await plays(), 'PLAY');
});

// A second connection to one share can give the same file another number, so only the note can be relied on: these stand-ins are different files.
test('a folder carrying the video folder note is never searched, and nothing in it is removed by a move, whatever its path', async () => {
  const elsewhere = path.join(PACK, 'mounted-again');
  write(path.join(elsewhere, NOTE), 'note');
  const inside = write(path.join(elsewhere, 'videos', 'snes', 'Folder Game.mp4'), mp4('ONLY COPY'));
  const r = await post('/api/video-library/import', { folder: PACK, mode: 'move' });
  assert.equal(r.body.will.video || 0, 0); assert.equal(r.body.skipped_video_folders, 1);
  const job = await add({ mode: 'move', replace: true });
  assert.equal(job.added.video, 0); assert.ok(fs.existsSync(inside));
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', 'folder game', ?, 33, 'folder')").run(inside);   // an older linked record that points into it
  await post('/api/video-library/adopt', { group: 'linked', mode: 'move', confirm_move: true, apply: true });
  const moved = await finished();
  assert.equal(moved.added.video, 0); assert.equal(moved.failed, 1); assert.match(moved.failures[0].reason, /left where it is/);
  assert.ok(fs.existsSync(inside)); assert.equal(row().path, inside);
  await post('/api/video-library/adopt', { group: 'linked', mode: 'copy', apply: true });
  assert.equal((await finished()).added.video, 1, 'a copy removes nothing, so it is allowed');
  assert.ok(fs.existsSync(inside));
});

test('a listed folder that is itself a video folder offers nothing', async () => {
  inPack(); write(path.join(PACK, NOTE), 'note');
  const r = await post('/api/video-library/import', { folder: PACK, mode: 'move' });
  assert.equal(r.body.scanned, 0); assert.equal(r.body.skipped_video_folders, 1);
});

test('an older record pointing at a file another record keeps in the folder does not take it away', async () => {
  inPack(); await add();
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', 'twin game', ?, 1, 'screenscraper')").run(path.join(DEFAULT, ...IN_FOLDER.split('/')));
  await post('/api/video-library/adopt', { group: 'downloads', apply: true });
  const job = await finished();
  assert.equal(job.added.video, 1, JSON.stringify(job));
  assert.equal(await plays(), 'PLAY', 'the first game still has its file');
});

test('Forget missing videos: only older records whose file is certainly gone, only when confirmed, and no file or game with them', async () => {
  inPack(); await add();   // one in the video folder
  const kept = write(path.join(TMP, 'older', 'here.mp4'), mp4('HERE'));
  const blocked = path.join(TMP, 'older', 'blocked.mp4');
  const record = (key, file) => db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', ?, ?, 1, 'folder')").run(key, file);
  record('here game', kept); record('gone game', path.join(TMP, 'deleted pack', 'gone.mp4')); record('blocked game', blocked);
  db.prepare("INSERT INTO theme_videos (platform, title_key, path, bytes) VALUES ('snes', 'gone theme', ?, 1)").run(path.join(TMP, 'deleted pack', 'theme.mp4'));
  fs.rmSync(path.join(DEFAULT, ...IN_FOLDER.split('/')));   // missing from the video folder: not this button's business
  const games = db.prepare('SELECT COUNT(*) c FROM roms').get().c;
  const realStat = fs.statSync;
  fs.statSync = (p, ...rest) => { if (p === blocked) throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); return realStat(p, ...rest); };
  try {
    assert.equal((await post('/api/video-library/forget-missing', {}, member)).status, 403);
    const look = (await post('/api/video-library/forget-missing', {})).body;
    assert.equal(look.video, 1); assert.equal(look.theme, 1); assert.equal(look.folders[0].count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM game_videos').get().c, 4, 'looking removes nothing');
    assert.equal((await post('/api/video-library/forget-missing', { apply: true })).status, 400, 'it is confirmed');
    assert.deepEqual((await post('/api/video-library/forget-missing', { apply: true, confirm: true })).body, { video: 1, theme: 1 });
  } finally { fs.statSync = realStat; }
  assert.deepEqual(db.prepare('SELECT title_key FROM game_videos ORDER BY title_key').all().map((r) => r.title_key), ['blocked game', 'folder game', 'here game']);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM theme_videos').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM roms').get().c, games);
  assert.ok(fs.existsSync(kept));
});

test('a file that has come back by the time of confirming keeps its record', async () => {
  const back = path.join(TMP, 'older', 'returns.mp4');
  fs.rmSync(back, { force: true });
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', 'returning game', ?, 1, 'folder')").run(back);
  assert.equal((await post('/api/video-library/forget-missing', {})).body.video, 1);
  write(back, mp4('BACK'));
  assert.deepEqual((await post('/api/video-library/forget-missing', { apply: true, confirm: true })).body, { video: 0, theme: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM game_videos').get().c, 1);
});

test('only an admin can bring videos or music in: a member is refused, preview and apply alike', async () => {
  for (const apply of [false, true]) {
    const r = await post('/api/video-library/import', { folder: os.tmpdir(), mode: 'copy', apply }, member);
    assert.equal(r.status, 403, `apply=${apply}`);
  }
});
