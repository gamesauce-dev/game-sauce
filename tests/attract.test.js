// Attract mode's list: a game is on it only with a video, a background picture, a clear logo and a cover, and never when it is hidden.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-attract-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'attractadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'attract-admin-password-1';

let server, base, token, db, ids = [];

const call = async (p, { method = 'GET', body } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'attractadmin', password: 'attract-admin-password-1' })
  });
  token = (await login.json()).token;
  ({ db } = await import('../src/db.js'));

  // Five games, each missing something different but the first.
  const fd = new FormData();
  for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']) fd.append('roms', new Blob([`content-of-${name}`]), `${name}.sfc`);
  fd.append('enrich', 'false');
  const upload = await fetch(`${base}/api/roms/upload`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  const made = (await upload.json()).created;
  ids = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((t) => made.find((r) => r.title === t).id);

  const { titleKey } = await import('../src/lib/emumovies.js');
  const has = { cover: [0, 2, 3, 4], logo: [0, 1, 3, 4], fanart: [0, 1, 2, 4], video: [0, 1, 2, 3] };
  for (const i of has.cover) db.prepare('UPDATE roms SET cover_path = ? WHERE id = ?').run(path.join(TMP, `cover${i}.png`), ids[i]);
  for (const kind of ['logo', 'fanart']) for (const i of has[kind]) db.prepare('INSERT INTO rom_files (rom_id, kind, path) VALUES (?, ?, ?)').run(ids[i], kind, path.join(TMP, `${kind}${i}.png`));
  for (const i of has.video) {
    const row = db.prepare('SELECT r.title, p.slug FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.id = ?').get(ids[i]);
    db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes) VALUES (?, ?, 'clip.mp4', 1)").run(row.slug, titleKey(row.title));
  }
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  db.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

test('only a game with a video, a background, a logo and a cover qualifies', async () => {
  const res = await call('/api/roms/attract');
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 1);
  const [g] = res.body.items;
  assert.equal(g.id, ids[0]);
  assert.equal(g.theme, false);
  assert.equal(g.logo_url, `/api/roms/${ids[0]}/file/logo`);
  assert.equal(g.backdrop_url, `/api/roms/${ids[0]}/file/fanart`);
  assert.match(g.cover_url, new RegExp(`^/api/roms/${ids[0]}/cover`));
});

test('a game is listed with or without music, and says when it has some', async () => {
  assert.equal((await call('/api/roms/attract')).body.items[0].music, false);
  const { titleKey } = await import('../src/lib/emumovies.js');
  const row = db.prepare('SELECT r.title, p.slug FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.id = ?').get(ids[0]);
  db.prepare("INSERT INTO game_music (platform, title_key, path, bytes) VALUES (?, ?, 'tune.mp3', 1)").run(row.slug, titleKey(row.title));
  const res = await call('/api/roms/attract');
  assert.deepEqual(res.body.items.map((g) => [g.id, g.music]), [[ids[0], true]]);
});

test('a game with a theme video comes first', async () => {
  const { titleKey } = await import('../src/lib/emumovies.js');
  const row = db.prepare('SELECT r.title, p.slug FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.id = ?').get(ids[1]);
  db.prepare('UPDATE roms SET cover_path = ? WHERE id = ?').run(path.join(TMP, 'cover1.png'), ids[1]);   // Beta now has all four
  db.prepare("INSERT INTO theme_videos (platform, title_key, path, bytes) VALUES (?, ?, 'theme.mp4', 1)").run(row.slug, titleKey(row.title));
  for (let i = 0; i < 8; i++) {
    const res = await call('/api/roms/attract');
    assert.deepEqual(res.body.items.map((g) => [g.id, g.theme]), [[ids[1], true], [ids[0], false]]);
  }
  db.prepare('UPDATE roms SET cover_path = NULL WHERE id = ?').run(ids[1]);
});

test('a hidden game is left out', async () => {
  await call(`/api/roms/${ids[0]}/hide`, { method: 'POST', body: { hidden: true } });
  const res = await call('/api/roms/attract');
  assert.equal(res.body.count, 0);
  assert.deepEqual(res.body.items, []);
});
