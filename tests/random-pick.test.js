// The random pick on Home: only games with a cover that are not hidden, narrowed by platform, genre and "playable here".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-reels-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'reeladmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'reel-admin-password-1';

let server, base, db, token;
const get = async (p) => (await fetch(base + p, { headers: { Authorization: `Bearer ${token}` } })).json();

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  ({ db } = await import('../src/db.js'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'reeladmin', password: 'reel-admin-password-1' }) });
  token = (await login.json()).token;
  const add = (title, platform, genre, cover = true) => db.prepare(`INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes, sha1, meta_source, genre, cover_url)
    VALUES (?,?,?,(SELECT id FROM platforms WHERE slug = ?),?,1,?, 'filename', ?, ?)`)
    .run(title, title.toLowerCase(), `${title}.bin`, platform, path.join(TMP, title), title, genre, cover ? 'https://example.invalid/c.png' : null);
  add('Alpha', 'snes', 'Shooter, Arcade');
  add('Beta', 'snes', 'Puzzle');
  add('Gamma', 'genesis', 'Shooter');
  add('No Cover', 'snes', 'Racing', false);
});
after(async () => {
  await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

const titles = (d) => d.items.map((i) => i.title).sort();

test('the pick leaves out games with no cover, and offers only platforms and genres that have games', async () => {
  const d = await get('/api/roms/random');
  assert.equal(d.total, 3);
  assert.deepEqual(titles(d), ['Alpha', 'Beta', 'Gamma']);
  assert.deepEqual(d.genres.map((g) => [g.name, g.count]), [['Arcade', 1], ['Puzzle', 1], ['Shooter', 2]]);
  assert.equal(d.platforms.length, 2);
});

test('platform and genre narrow it, one genre of several counts, and the genre list follows the platform', async () => {
  const d = await get('/api/roms/random?platform=snes&genre=Shooter');
  assert.deepEqual(titles(d), ['Alpha']);
  assert.deepEqual(d.genres.map((g) => g.name), ['Arcade', 'Puzzle', 'Shooter']);
  assert.equal(d.platforms.length, 2, 'the other platforms stay on offer');
});

test('a game this person hid does not come up', async () => {
  db.prepare("INSERT INTO hidden_roms (user_id, rom_id) SELECT u.id, r.id FROM users u, roms r WHERE u.username = 'reeladmin' AND r.title = 'Beta'").run();
  assert.deepEqual(titles(await get('/api/roms/random')), ['Alpha', 'Gamma']);
});
