// A game's videos are shared by everyone. A member may Copy a video to a game that has none, but only an admin may change one, or Move.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-sharedvid-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'svadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'sv-admin-password-1';

const ART = path.join(TMP, 'art');
let server, base, db, admin, member, game;
const call = async (p, { token = admin, method = 'GET', body } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* a video */ }
  return { status: res.status, text, body: json };
};
const mp4 = (mark) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12), Buffer.from(mark)]);
const put = (rel, mark) => { const f = path.join(ART, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, mp4(mark)); return f; };
/** Preview, then add, as the Game Videos screen does. Gives the preview and the finished run, or the refusal. */
const bring = async (token, body) => {
  const folder = (await call('/api/art/folders', { token })).body.folders[0].path;
  const ask = { folder, mode: 'copy', ...body, confirm_replace: true };
  const preview = await call('/api/video-library/import', { token, method: 'POST', body: ask });
  if (preview.status !== 200) return { refused: preview.status };
  assert.equal((await call('/api/video-library/import', { token, method: 'POST', body: { ...ask, apply: true } })).status, 200);
  let job; for (let i = 0; i < 200; i++) { job = (await call('/api/video-library/job', { token })).body; if (!job.running) break; await new Promise((r) => setTimeout(r, 25)); }
  return { preview: preview.body, job };
};
const sees = async (theme = false) => (await call(`/api/videos/file?kind=rom&id=${game}${theme ? '&variant=theme' : ''}`, { token: member })).text.slice(24);
// Two videos for one game; with "cut at" a person can choose the other one.
const OTHER = { replace: true, kind: 'video', platform: 'snes', cut: ' ~' };

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  admin = await login('svadmin', 'sv-admin-password-1');
  await call('/api/auth/users', { method: 'POST', body: { username: 'svmember', password: 'sv-member-pass-12', role: 'user' } });
  member = await login('svmember', 'sv-member-pass-12');
  game = Number(db.prepare("INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes) VALUES ('Plain Game', 'plain game', 'zzq9.sfc', (SELECT id FROM platforms WHERE slug = 'snes'), 'x', 1)").run().lastInsertRowid);
  put('snes/videos/Plain Game.mp4', 'FIRST');
  put('snes/videos/Plain Game ~outtake.mp4', 'OTHER');
  put('snes/theme/Plain Game.mp4', 'THEME-FIRST');
  put('snes/theme/Plain Game ~outtake.mp4', 'THEME-OTHER');
  await call('/api/art/folders', { method: 'PUT', body: { folders: [ART] } });
});
beforeEach(() => {
  db.prepare('DELETE FROM game_videos').run(); db.prepare('DELETE FROM theme_videos').run();
  fs.rmSync(path.join(process.env.GAMESAUCE_STORAGE_DIR, 'videos'), { recursive: true, force: true });
});
after(async () => {
  server?.closeAllConnections(); await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

test('an admin can copy a video to a game that has none, and a member then sees it', async () => {
  const { job } = await bring(admin, {});
  assert.equal(job.failed, 0, JSON.stringify(job));
  assert.equal(await sees(), 'FIRST'); assert.equal(await sees(true), 'THEME-FIRST');
  // the details window is told there is a theme video to play after the gameplay one
  const status = async () => (await call(`/api/videos/status?kind=rom&id=${game}`, { token: member })).body;
  assert.equal((await status()).theme, true);
  // with only a theme video the window still has something to play
  db.prepare('DELETE FROM game_videos').run();
  const only = await status();
  assert.deepEqual([only.available, only.gameplay, only.theme], [true, false, true]);
  db.prepare('DELETE FROM theme_videos').run();
  assert.equal((await status()).available, false);
});

test('a member cannot add, move, replace, or change a video, whatever they send', async () => {
  assert.equal((await bring(member, {})).refused, 403, 'not even a plain copy');
  await bring(admin, {});
  assert.equal((await bring(member, { mode: 'move' })).refused, 403);
  for (const kind of ['video', 'theme']) {
    assert.equal((await bring(member, { ...OTHER, kind })).refused, 403, kind);
    assert.equal((await bring(member, { ...OTHER, kind, replace: false, admin: true })).refused, 403, `${kind}: sending the server's own word for admin changes nothing`);
  }
  assert.equal(await sees(), 'FIRST'); assert.equal(await sees(true), 'THEME-FIRST');
});

test('an admin can still replace both kinds, and only when asked', async () => {
  await bring(admin, {});
  await bring(admin, { ...OTHER, replace: false });
  assert.equal(await sees(), 'FIRST', 'not without Replace');
  await bring(admin, OTHER);
  assert.match(await sees(), /OTHER$/);   // forcing a kind takes every file for that kind, so either folder's other file may be picked
  await bring(admin, { ...OTHER, kind: 'theme' });
  assert.match(await sees(true), /OTHER$/);
});

test("a video that arrives while a run is waiting is kept", async () => {
  const { startVideoImport, videoJobIdle, videoJobStatus } = await import('../src/lib/videoimport.js');
  const { setThemeVideo } = await import('../src/lib/themevideos.js');
  const memberUser = { id: db.prepare("SELECT id FROM users WHERE username = 'svadmin'").get().id, role: 'admin' };
  const started = startVideoImport(memberUser, { folder: ART, mode: 'copy' });
  await started;
  // someone else's arrive after the plan is made and before the files are written
  db.prepare('DELETE FROM game_videos').run(); db.prepare('DELETE FROM theme_videos').run();
  const theirs = put('theirs.mp4', 'THEIRS');
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source, fetched_at, tried_at) VALUES ('snes', 'plain game', ?, 1, 'folder', datetime('now'), datetime('now'))").run(theirs);
  setThemeVideo('snes', 'plain game', theirs, 1);
  await videoJobIdle();
  assert.equal(await sees(), 'THEIRS', JSON.stringify(videoJobStatus(memberUser))); assert.equal(await sees(true), 'THEIRS');
});
