// Moving the video folder (src/lib/videomigrate.js) and the disk space rule every import follows (src/lib/space.js).
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-videomove-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'vmadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'vm-admin-password-1';

const PACK = path.join(TMP, 'pack');
const DEFAULT = path.join(TMP, 'storage', 'videos');
const NEW = path.join(TMP, 'new drive');
const GAMES = ['Alpha Game', 'Beta Game', 'Gamma Game'];
let server, base, db, admin, member, space, migrate, NOTE, physicalId;

const call = async (p, { token = admin, method = 'GET', body } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* a video */ }
  return { status: res.status, text, body: json };
};
const post = (p, body = {}, token) => call(p, { method: 'POST', body, token });
const mp4 = (mark) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from(mark)]);
const write = (file, buf) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buf); return file; };
const rel = (title) => `snes/gameplay/${title.toLowerCase().replace(/ /g, '-')}.mp4`;
const at = (root, title) => path.join(root, ...rel(title).split('/'));
/** Three videos in the folder in use, each recorded by its place inside it. */
const fill = () => {
  for (const t of GAMES) {
    write(at(DEFAULT, t), mp4(t));
    db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', ?, ?, 1, 'folder')").run(t.toLowerCase(), rel(t));
  }
  assert.ok(write(path.join(DEFAULT, NOTE), noteText()));
};
const noteText = () => {
  let id = db.prepare("SELECT value FROM meta WHERE key = 'video_folder_id'").get()?.value;
  if (!id) { id = '11111111-1111-1111-1111-111111111111'; db.prepare("INSERT INTO meta (key, value) VALUES ('video_folder_id', ?)").run(id); }
  return `note\nFolder id: ${id}\n`;
};
const plays = async (title) => { const g = db.prepare('SELECT id FROM roms WHERE title = ?').get(title).id; const r = await call(`/api/videos/file?kind=rom&id=${g}`); return r.status === 200 ? r.text.slice(24) : r.status; };
const done = async () => { await migrate.migrationIdle(); return (await call('/api/video-library/migration')).body; };
const check = async (to = NEW) => (await post('/api/video-library/migration/check', { to })).body;
const start = (extra = {}) => post('/api/video-library/migration/start', { to: NEW, ...extra });
const folderNow = async () => (await call('/api/video-library')).body.folder;

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  space = await import('../src/lib/space.js');
  migrate = await import('../src/lib/videomigrate.js');
  NOTE = (await import('../src/lib/videostore.js')).NOTE_NAME;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  admin = await login('vmadmin', 'vm-admin-password-1');
  await post('/api/auth/users', { username: 'vmmember', password: 'vm-member-pass-12', role: 'user' });
  member = await login('vmmember', 'vm-member-pass-12');
  for (const t of GAMES) db.prepare("INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes) VALUES (?, ?, ?, (SELECT id FROM platforms WHERE slug = 'snes'), ?, 1)").run(t, t.toLowerCase(), `${t}.sfc`, t);
  fs.mkdirSync(PACK, { recursive: true });
  await call('/api/art/folders', { method: 'PUT', body: { folders: [PACK] } });
  physicalId = (await post('/api/physical/games', { platform: 'snes', title: 'Shelf Game', region: 'USA' })).body.id;
});
beforeEach(() => {
  db.prepare('DELETE FROM game_videos').run(); db.prepare('DELETE FROM theme_videos').run(); db.prepare('DELETE FROM game_music').run();
  db.prepare("DELETE FROM meta WHERE key LIKE 'video_%'").run();
  for (const d of [DEFAULT, NEW, PACK]) fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(NEW, { recursive: true }); fs.mkdirSync(PACK, { recursive: true });
});
afterEach(async () => { await migrate.migrationIdle(); space.setFreeSpaceProbe(); });
after(async () => {
  server?.closeAllConnections(); await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

test('the space rule: what is needed plus 10% must be free, and nothing is added that would eat into the 10%', () => {
  const GB = 1024 ** 3;
  space.setFreeSpaceProbe(() => 110 * GB);
  let m = space.measureSpace([{ dir: TMP, bytes: 100 * GB }]);
  assert.equal(m.required_bytes, 110 * GB); assert.equal(m.fits, true);
  space.setFreeSpaceProbe(() => 110 * GB - 1);
  assert.equal(space.measureSpace([{ dir: TMP, bytes: 100 * GB }]).fits, false);
  space.setFreeSpaceProbe(() => 15 * GB);
  assert.equal(space.roomFor(TMP, 5 * GB, 100 * GB), true, '10 GB would stay free');
  assert.equal(space.roomFor(TMP, 6 * GB, 100 * GB), false);
  space.setFreeSpaceProbe(() => null);
  assert.equal(space.measureSpace([{ dir: TMP, bytes: 1 }]).fits, false, 'unknown free space: nothing is started');
  assert.equal(space.measureSpace([]).fits, true, 'nothing to add');
});

test('the game asset import says what it needs, refuses without it, and stops before eating into the 10%', async () => {
  const { PNG } = (await import('pngjs')).default;
  const img = new PNG({ width: 80, height: 110 }); img.data.fill(170); const png = PNG.sync.write(img);
  write(path.join(PACK, 'snes', 'covers', 'Shelf Game (USA).png'), png);
  write(path.join(PACK, 'snes', 'spines', 'Shelf Game (USA).png'), png);
  const ask = { target: 'physical', folder: PACK };
  space.setFreeSpaceProbe(() => 10 ** 9);
  const p = (await post('/api/art/import', ask)).body;
  assert.equal(p.space.need_bytes, png.length * 2);
  assert.equal(p.space.required_bytes, png.length * 2 + Math.ceil(png.length * 2 * 0.1));
  assert.equal(p.space.fits, true);
  space.setFreeSpaceProbe(() => p.space.required_bytes - 1);
  assert.equal((await post('/api/art/import', ask)).body.space.fits, false);
  const refused = await post('/api/art/import', { ...ask, apply: true });
  assert.equal(refused.status, 409); assert.match(refused.body.error, /10%/);
  // something else fills the drive once it is running: it stops before the 10% goes
  let looks = 0;
  space.setFreeSpaceProbe(() => (++looks <= 2 ? 10 ** 9 : png.length));
  assert.equal((await post('/api/art/import', { ...ask, apply: true })).status, 200);
  const { artJobIdle, artJobStatus } = await import('../src/lib/artimport.js');
  const me = db.prepare("SELECT id FROM users WHERE username = 'vmadmin'").get().id;
  await artJobIdle(me);
  const job = artJobStatus(me);
  assert.match(job.error, /plus 10%/); assert.equal(job.done, 1, 'the first stayed, the second was not added');
  const shelf = (await call('/api/physical/games')).body.items.find((x) => x.id === physicalId);
  assert.equal(Number(Boolean(shelf.has_cover)) + Number(Boolean(shelf.has_spine)), 1);
});

test('adding videos follows the same rule', async () => {
  const src = write(path.join(PACK, 'snes', 'videos', 'Alpha Game.mp4'), mp4('PACK'));
  const size = fs.statSync(src).size;
  space.setFreeSpaceProbe(() => size);
  const p = (await post('/api/video-library/import', { folder: PACK, mode: 'copy' })).body;
  assert.equal(p.need_bytes, size); assert.equal(p.required_bytes, size + Math.ceil(size * 0.1)); assert.equal(p.fits, false);
  assert.equal((await post('/api/video-library/import', { folder: PACK, mode: 'copy', apply: true })).status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM game_videos').get().c, 0);
});

test('a move: checked first, copied and checked, then used; the old copies stay until the admin removes them', async () => {
  fill();
  const c = await check();
  assert.equal(c.ready, true, JSON.stringify(c)); assert.equal(c.count, 3); assert.equal(c.space.required_bytes, c.bytes + Math.ceil(c.bytes * 0.1));
  assert.deepEqual(fs.readdirSync(NEW), [], 'checking writes nothing');
  assert.equal((await start()).status, 200);
  const s = await done();
  assert.equal(s.state, 'switched', JSON.stringify(s)); assert.equal(s.copied, 3); assert.equal(s.checked, 3); assert.equal(s.failed, 0);
  assert.equal(await folderNow(), NEW);
  for (const t of GAMES) { assert.equal(await plays(t), t); assert.ok(fs.existsSync(at(DEFAULT, t)), 'the old copy is still there'); }
  assert.equal((await start({ to: path.join(TMP, 'another') })).status, 409, 'the old copies are dealt with first');
  assert.equal((await post('/api/video-library/migration/remove-old', {})).status, 400, 'removing is confirmed');
  assert.equal((await post('/api/video-library/migration/remove-old', { confirm: true })).status, 200);
  const r = await done();
  assert.equal(r.state, 'removed'); assert.equal(r.removal.removed, 3); assert.equal(r.removal.kept, 0);
  for (const t of GAMES) { assert.ok(!fs.existsSync(at(DEFAULT, t))); assert.equal(await plays(t), t); }
  assert.ok(!fs.existsSync(path.join(DEFAULT, 'snes')) && !fs.existsSync(path.join(DEFAULT, NOTE)), 'the old location is left clean');
});

test('game music in the folder is moved with the videos, and still plays from the new place', async () => {
  fill();
  const tune = 'snes/music/' + GAMES[0].toLowerCase().replace(/ /g, '-') + '.mp3';
  write(path.join(DEFAULT, ...tune.split('/')), Buffer.from('ID3-tune'));
  db.prepare("INSERT INTO game_music (platform, title_key, path, bytes) VALUES ('snes', ?, ?, 8)").run(GAMES[0].toLowerCase(), tune);
  const c = await check();
  assert.equal(c.ready, true, JSON.stringify(c)); assert.equal(c.count, 4, 'the tune counts with the videos');
  assert.equal((await start()).status, 200);
  const s = await done();
  assert.equal(s.state, 'switched', JSON.stringify(s)); assert.equal(s.copied, 4); assert.equal(s.failed, 0);
  assert.ok(fs.existsSync(path.join(NEW, ...tune.split('/'))), 'the music is in the new folder');
  const { musicFile } = await import('../src/lib/gamemusic.js');
  assert.equal(musicFile({ title: GAMES[0], platform: 'snes' })?.path, path.join(NEW, ...tune.split('/')));
});

test('removing the old copies leaves any that differ, and files that are not game-sauce\'s', async () => {
  fill();
  const own = write(path.join(DEFAULT, 'my own notes.txt'), 'mine');
  await start(); await done();
  fs.writeFileSync(at(NEW, 'Beta Game'), mp4('CHANGED'));
  await post('/api/video-library/migration/remove-old', { confirm: true });
  const r = await done();
  assert.equal(r.removal.removed, 2); assert.equal(r.removal.kept, 1); assert.equal(r.removal.other_files, 1);
  assert.ok(fs.existsSync(at(DEFAULT, 'Beta Game')) && fs.existsSync(own));
});

test('the old copies can be kept', async () => {
  fill(); await start(); await done();
  assert.equal((await post('/api/video-library/migration/keep-old')).body.state, 'kept');
  assert.equal((await post('/api/video-library/migration/remove-old', { confirm: true })).status, 409);
  assert.ok(fs.existsSync(at(DEFAULT, 'Alpha Game')));
});

test('a location that will not do is refused with the reason, and nothing starts', async () => {
  fill();
  const refused = async (to, why) => { const c = await check(to); assert.equal(c.ready, false, to); assert.match(c.location.message, why, to); assert.equal((await start({ to })).status, 400, to); };
  await refused(path.join(TMP, 'not there'), /not a folder this server can see/);
  await refused(DEFAULT, /there already/);
  fs.mkdirSync(path.join(DEFAULT, 'inner'));
  await refused(path.join(DEFAULT, 'inner'), /inside the present one/);
  await refused(PACK, /separate from the game asset folders/);
  write(path.join(NEW, 'something.txt'), 'x');
  await refused(NEW, /not empty/);
  const alias = path.join(TMP, 'second way in');
  fs.symlinkSync(DEFAULT, alias, 'junction');
  try { await refused(alias, /not empty|another path/); } finally { fs.rmSync(alias, { recursive: true, force: true }); }
  assert.equal(await folderNow(), DEFAULT);
  for (const t of GAMES) assert.equal(await plays(t), t);
});

test('not enough room: the check says so and the move does not start', async () => {
  fill();
  space.setFreeSpaceProbe(() => 10);
  const c = await check();
  assert.equal(c.ready, false); assert.equal(c.space.fits, false);
  assert.equal((await start()).status, 409);
  assert.deepEqual(fs.readdirSync(NEW), []);
});

test('room running out part way: the old folder stays in use, and carrying on copies only what is left', async () => {
  fill();
  let looks = 0;
  space.setFreeSpaceProbe(() => (++looks <= 2 ? 10 ** 9 : 0));   // the check made by the start, the first video; then the drive is full
  await start();
  let s = await done();
  assert.equal(s.state, 'failed', JSON.stringify(s)); assert.match(s.error, /plus 10%/); assert.equal(s.copied, 1);
  assert.equal(await folderNow(), DEFAULT);
  for (const t of GAMES) assert.equal(await plays(t), t);
  space.setFreeSpaceProbe();
  assert.equal((await check()).ready, true, 'the part-filled folder is accepted for carrying on');
  await start(); s = await done();
  assert.equal(s.state, 'switched'); assert.equal(s.already_there, 1); assert.equal(s.copied, 2);
});

test('a video that cannot be copied: no switch, and it is named in the report', async () => {
  fill();
  const fsp = (await import('node:fs/promises')).default;
  const real = fsp.rename;
  fsp.rename = async (a, b) => { if (String(b).includes('beta-game')) throw Object.assign(new Error('bad sector'), { code: 'EIO' }); return real(a, b); };
  try { await start(); await done(); } finally { fsp.rename = real; }
  const s = await done();
  assert.equal(s.state, 'failed'); assert.equal(s.failed, 1); assert.match(s.failures[0].file, /beta-game/); assert.match(s.failures[0].reason, /EIO/);
  assert.equal(await folderNow(), DEFAULT);
  assert.ok(!fs.readdirSync(path.join(NEW, 'snes', 'gameplay')).some((f) => f.endsWith('.part')));
});

test('stopping, and a restart part way, both leave the old folder in use and can be carried on', async () => {
  fill();
  migrate.startMigration({ to: NEW }, [PACK]);
  migrate.stopMigration();   // at once: over the network, three tiny videos could be moved before the word arrived
  let s = await done();
  assert.equal(s.state, 'stopped'); assert.ok(s.done < 3); assert.equal(await folderNow(), DEFAULT);
  // as it would be found after the server stopped in the middle
  const saved = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'video_migration'").get().value);
  db.prepare("UPDATE meta SET value = ? WHERE key = 'video_migration'").run(JSON.stringify({ ...saved, state: 'copying' }));
  s = (await call('/api/video-library/migration')).body;
  assert.equal(s.state, 'stopped'); assert.equal(s.interrupted, true);
  await start(); s = await done();
  assert.equal(s.state, 'switched'); assert.ok(s.already_there >= 1); assert.equal(s.already_there + s.copied, 3);
});

test('nothing is added while videos are being moved', async () => {
  fill();
  write(path.join(PACK, 'snes', 'videos', 'Shelf Game.mp4'), mp4('LATE'));
  const going = migrate.startMigration({ to: NEW }, [PACK]);
  assert.equal(going.state, 'copying');
  const { ensureVideo } = await import('../src/lib/emumovies.js');
  const { startAdopt } = await import('../src/lib/videoimport.js');
  const { addVideoFile } = await import('../src/lib/videostore.js');
  assert.throws(() => startAdopt({ id: 1, role: 'admin' }, { group: 'downloads' }), /being moved/);
  await assert.rejects(addVideoFile({ source: path.join(PACK, 'snes', 'videos', 'Shelf Game.mp4'), platform: 'snes', kind: 'video', key: 'shelf game', ext: 'mp4', record: () => {} }), /being moved/);
  const asked = await ensureVideo({ title: 'Another Game', platform: 'snes' });
  assert.notEqual(asked.status, 'ready');
  assert.throws(() => migrate.startMigration({ to: NEW }, [PACK]), /already being moved/);
  await done();
});

test('videos that cannot be found, or are still outside the folder, are dealt with before a move', async () => {
  fill();
  fs.rmSync(at(DEFAULT, 'Gamma Game'));
  let c = await check();
  assert.equal(c.missing, 1); assert.deepEqual(c.missing_list, [rel('Gamma Game')]);
  assert.equal((await start()).status, 409, 'only on the admin\'s word');
  const linked = write(path.join(TMP, 'linked', 'old.mp4'), mp4('OLD'));
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', 'old game', ?, 1, 'folder')").run(linked);
  c = await check();
  assert.equal(c.outside, 1); assert.equal(c.ready, false);
  assert.equal((await start({ accept_missing: true })).status, 409);
  db.prepare("DELETE FROM game_videos WHERE title_key = 'old game'").run();
  assert.equal((await start({ accept_missing: true })).status, 200);
  const s = await done();
  assert.equal(s.state, 'switched'); assert.equal(s.total, 2); assert.equal(s.missing, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM game_videos').get().c, 3, 'the missing one keeps its record');
});

test('moving the videos is for admins', async () => {
  for (const [method, url] of [['GET', ''], ['POST', '/check'], ['POST', '/start'], ['POST', '/stop'], ['POST', '/remove-old'], ['POST', '/keep-old']]) {
    assert.equal((await call(`/api/video-library/migration${url}`, { method, token: member, body: method === 'POST' ? {} : undefined })).status, 403, url || 'status');
  }
});
