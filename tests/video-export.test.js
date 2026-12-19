// Settings > Backups > Videos and music (src/lib/videoexport.js, src/lib/bigzip.js): the folder's files as one zip, read only, admin only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-vexport-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'veadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 've-admin-password-1';
const ROOT = path.join(TMP, 'storage', 'videos');

let server, base, db, admin, member;
const call = async (p, token = admin) => {
  const res = await fetch(base + p, { headers: { Authorization: `Bearer ${token}` } });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null; try { json = JSON.parse(buf.toString()); } catch { /* a zip */ }
  return { status: res.status, type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition'), buf, body: json };
};
const put = (rel, bytes) => { const f = path.join(ROOT, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, bytes); };

/** A small zip64 reader for what bigzip.js writes: name -> bytes, checking each checksum. */
function readZip(buf) {
  const eocd = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocd), 0x06054b50, 'ends with the end record');
  const loc = eocd - 20; assert.equal(buf.readUInt32LE(loc), 0x07064b50, 'zip64 locator');
  const e64 = Number(buf.readBigUInt64LE(loc + 8)); assert.equal(buf.readUInt32LE(e64), 0x06064b50, 'zip64 end record');
  const n = Number(buf.readBigUInt64LE(e64 + 32)), cdSize = Number(buf.readBigUInt64LE(e64 + 40)); let at = Number(buf.readBigUInt64LE(e64 + 48));
  assert.equal(at + cdSize, e64, 'the directory ends where the end record starts');
  const out = {};
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const crc = buf.readUInt32LE(at + 16), nl = buf.readUInt16LE(at + 28), xl = buf.readUInt16LE(at + 30);
    const name = buf.toString('utf8', at + 46, at + 46 + nl);
    const x = at + 46 + nl; assert.equal(buf.readUInt16LE(x), 1, 'zip64 extra');
    const size = Number(buf.readBigUInt64LE(x + 4)), off = Number(buf.readBigUInt64LE(x + 20));
    const lnl = buf.readUInt16LE(off + 26), lxl = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnl + lxl, off + 30 + lnl + lxl + size);
    assert.equal(zlib.crc32(data) >>> 0, crc, `${name}: checksum`);
    const dd = off + 30 + lnl + lxl + size; assert.equal(buf.readUInt32LE(dd), 0x08074b50, `${name}: data descriptor`);
    assert.equal(buf.readUInt32LE(dd + 4), crc);
    out[name] = data;
    at += 46 + nl + xl;
  }
  return out;
}

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  admin = await login('veadmin', 've-admin-password-1');
  await fetch(`${base}/api/auth/users`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin}` }, body: JSON.stringify({ username: 'vemember', password: 've-member-pass-12', role: 'user' }) });
  member = await login('vemember', 've-member-pass-12');
  const big = Buffer.alloc(2500000, 7); big.write('BIGVIDEO', 0);   // more than two read pieces
  put('snes/gameplay/Mario.mp4', big);
  put('snes/theme/Mario.mp4', Buffer.from('THEME-MARIO'));
  put('snes/music/Mario.mp3', Buffer.from('MUSIC-MARIO'));
  put('nes/gameplay/Zelda.mp4', Buffer.from('VIDEO-ZELDA'));
  const ins = db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source, fetched_at, tried_at) VALUES (?, ?, ?, ?, 'folder', datetime('now'), datetime('now'))");
  ins.run('snes', 'mario', 'snes/gameplay/Mario.mp4', big.length); ins.run('nes', 'zelda', 'nes/gameplay/Zelda.mp4', 11);
  const { setThemeVideo } = await import('../src/lib/themevideos.js');
  setThemeVideo('snes', 'mario', 'snes/theme/Mario.mp4', 11);
  db.prepare('INSERT INTO game_music (platform, title_key, path, bytes) VALUES (?, ?, ?, ?)').run('snes', 'mario', 'snes/music/Mario.mp3', 11);
  db.prepare('INSERT INTO game_videos (platform, title_key, path, bytes, source, fetched_at, tried_at) VALUES (?, ?, ?, 1, ?, datetime(\'now\'), datetime(\'now\'))').run('snes', 'gone', 'snes/gameplay/Gone.mp4', 'folder');   // recorded, file missing: left out
});
after(async () => {
  server?.closeAllConnections(); await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

test('only an admin can ask for the summary or the zip', async () => {
  for (const p of ['/api/video-library/export/summary', '/api/video-library/export.zip']) assert.equal((await call(p, member)).status, 403, p);
});

test('the summary counts what is really there, by platform, and follows the choice', async () => {
  const all = (await call('/api/video-library/export/summary')).body;
  assert.equal(all.files, 4, 'the missing file is not counted'); assert.equal(all.videos, 2); assert.equal(all.theme, 1); assert.equal(all.music, 1);
  assert.deepEqual(all.platforms.map((p) => [p.slug, p.files]).sort(), [['nes', 1], ['snes', 3]]);
  const nes = (await call('/api/video-library/export/summary?platform=nes')).body;
  assert.equal(nes.files, 1); assert.equal(nes.platforms.length, 2, 'the picker still lists every platform');
  const music = (await call('/api/video-library/export/summary?kinds=music')).body;
  assert.equal(music.files, 1); assert.equal(music.bytes, 11);
});

test('the zip holds every file in the folder layout the scanner reads, with good checksums, and changes nothing', async () => {
  const before = fs.readdirSync(ROOT, { recursive: true }).sort().join('|');
  const r = await call('/api/video-library/export.zip');
  assert.equal(r.status, 200); assert.equal(r.type, 'application/zip'); assert.match(r.disposition, /attachment; filename="game-sauce-videos-music-\d{4}-\d\d-\d\d\.zip"/);
  const z = readZip(r.buf);
  assert.deepEqual(Object.keys(z).sort(), ['nes/videos/Zelda.mp4', 'snes/music/Mario.mp3', 'snes/theme/Mario.mp4', 'snes/videos/Mario.mp4']);
  assert.equal(z['snes/videos/Mario.mp4'].length, 2500000); assert.equal(z['snes/videos/Mario.mp4'].toString('latin1', 0, 8), 'BIGVIDEO');
  assert.equal(z['snes/music/Mario.mp3'].toString(), 'MUSIC-MARIO');
  assert.equal(fs.readdirSync(ROOT, { recursive: true }).sort().join('|'), before, 'nothing in the folder changed');
});

test('a platform and a kind narrow the zip, and an empty choice says so', async () => {
  const z = readZip((await call('/api/video-library/export.zip?platform=snes&kinds=music,theme')).buf);
  assert.deepEqual(Object.keys(z).sort(), ['snes/music/Mario.mp3', 'snes/theme/Mario.mp4']);
  assert.equal((await call('/api/video-library/export.zip?platform=ps2')).status, 404);
});

test('the Backups page has the picker, the kinds and the download', () => {
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8'), app = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  const box = html.slice(html.indexOf('id="mod-backup"'), html.indexOf('id="mod-names"'));
  for (const id of ['vexport-platform', 'vexport-video', 'vexport-theme', 'vexport-music', 'vexport-zip', 'vexport-summary']) assert.ok(box.includes(`id="${id}"`), id);
  assert.match(app, /\/video-library\/export\.zip\?/); assert.match(app, /if \(id === 'backup'\) \{ initVideoExport\(\)/);
});
