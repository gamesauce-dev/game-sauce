// Game music (src/lib/gamemusic.js, src/routes/music.js): brought in by Game Music into the video folder, flagged on tiles, played from /api/music/file,
// and never taken by Game Videos. The player itself (public/music.js) is checked for the rules the person asked for.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-music-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'muadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'mu-admin-password-1';

const PACK = path.join(TMP, 'pack');
const DEFAULT = path.join(TMP, 'storage', 'videos');
let server, base, db, admin, game;

const call = async (p, { token = admin, method = 'GET', body, headers = {} } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null; try { json = JSON.parse(buf.toString()); } catch { /* audio */ }
  return { status: res.status, type: res.headers.get('content-type'), buf, body: json };
};
const post = (p, body, token) => call(p, { method: 'POST', body, token });
const mp3 = (mark) => Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, 0]), Buffer.from(mark)]);
const write = (file, buf) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buf); return file; };
const finished = async () => { for (let i = 0; i < 200; i++) { const j = (await call('/api/video-library/job')).body; if (!j.running) return j; await new Promise((r) => setTimeout(r, 25)); } throw new Error('the run did not finish'); };
const addMusic = async (extra = {}) => {
  const r = await post('/api/video-library/import', { folder: PACK, mode: 'copy', only: 'music', apply: true, ...extra });
  return r.status === 200 ? finished() : r;
};

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'muadmin', password: 'mu-admin-password-1' }) })).json()).token;
  game = Number(db.prepare("INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes) VALUES ('Tune Game', 'tune game', 'tg.sfc', (SELECT id FROM platforms WHERE slug = 'snes'), 'x', 1)").run().lastInsertRowid);
  fs.mkdirSync(PACK, { recursive: true });
  await call('/api/art/folders', { method: 'PUT', body: { folders: [PACK] } });
});
beforeEach(() => {
  db.prepare('DELETE FROM game_music').run(); db.prepare('DELETE FROM game_videos').run();
  db.prepare("DELETE FROM meta WHERE key IN ('video_folder', 'video_folder_id')").run();
  fs.rmSync(DEFAULT, { recursive: true, force: true }); fs.rmSync(PACK, { recursive: true, force: true }); fs.mkdirSync(PACK, { recursive: true });
});
after(async () => {
  server?.closeAllConnections(); await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

test('an mp3 in a platform\'s music folder is matched, copied into the video folder, flagged on the tile and played', async () => {
  const src = write(path.join(PACK, 'snes', 'music', 'Tune Game.mp3'), mp3('TUNE'));
  const preview = await post('/api/video-library/import', { folder: PACK, mode: 'copy', only: 'music' });
  assert.equal(preview.status, 200); assert.equal(preview.body.will.music, 1); assert.equal(preview.body.will.video, undefined, 'only music is looked at');
  const job = await addMusic();
  assert.equal(job.added.music, 1); assert.equal(job.failed, 0);
  assert.ok(fs.existsSync(src), 'Copy keeps the original');
  const row = db.prepare("SELECT path FROM game_music WHERE platform = 'snes' AND title_key = 'tune game'").get();
  assert.equal(row.path, 'snes/music/tune-game.mp3');
  assert.ok(fs.existsSync(path.join(DEFAULT, 'snes', 'music', 'tune-game.mp3')));
  const sum = (await call('/api/video-library')).body;
  assert.equal(sum.music_count, 1); assert.equal(sum.music_bytes, mp3('TUNE').length); assert.equal(sum.in_folder, 0, 'music is counted apart from the videos');
  const list = (await call('/api/roms?platform=snes')).body;
  const item = (list.items || list.roms || list).find((r) => r.id === game);
  assert.equal(item.has_music, true);
  const play = await call(`/api/music/file?kind=rom&id=${game}`);
  assert.equal(play.status, 200); assert.equal(play.type, 'audio/mpeg'); assert.ok(play.buf.toString('latin1').endsWith('TUNE'));
  const part = await call(`/api/music/file?kind=rom&id=${game}`, { headers: { Range: 'bytes=0-2' } });
  assert.equal(part.status, 206, 'the player can seek and loop');
});

test('a game with no music has none to play, and Game Videos never takes music', async () => {
  write(path.join(PACK, 'snes', 'music', 'Tune Game.mp3'), mp3('TUNE'));
  assert.equal((await call(`/api/music/file?kind=rom&id=${game}`)).status, 404);
  const r = await post('/api/video-library/import', { folder: PACK, mode: 'copy', apply: true });
  assert.equal(r.status, 200); await finished();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_music').get().n, 0);
});

test('a file that only says it is an mp3, and a format a browser cannot play, are not taken', async () => {
  write(path.join(PACK, 'snes', 'music', 'Tune Game.mp3'), Buffer.from('this is not audio at all'));
  write(path.join(PACK, 'snes', 'music', 'Other.wma'), Buffer.from('x'));
  const preview = await post('/api/video-library/import', { folder: PACK, mode: 'copy', only: 'music' });
  assert.equal(preview.body.unsupported_videos, 1);
  const job = await addMusic();
  assert.equal(job.added.music, 0); assert.equal(job.failed, 1); assert.match(job.failures[0].reason, /mp3/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_music').get().n, 0);
});

test('a game keeps its music unless an admin replaces it', async () => {
  write(path.join(PACK, 'snes', 'music', 'Tune Game.mp3'), mp3('ONE'));
  await addMusic();
  write(path.join(PACK, 'snes', 'music', 'Tune Game.mp3'), mp3('TWO'));
  const again = await addMusic();
  assert.equal(again.added.music, 0);
  assert.ok((await call(`/api/music/file?kind=rom&id=${game}`)).buf.toString('latin1').endsWith('ONE'));
  const replaced = await addMusic({ replace: true, confirm_replace: true });
  assert.equal(replaced.added.music, 1);
  assert.ok((await call(`/api/music/file?kind=rom&id=${game}`)).buf.toString('latin1').endsWith('TWO'));
});

test('the player follows the rules asked for: a two second rest, a fade, a muted video leaves the music, remembered volume', () => {
  const js = fs.readFileSync(path.resolve('public/music.js'), 'utf8');
  assert.ok(js.includes('REST_MS = 2000'), 'two seconds on a tile');
  assert.ok(js.includes('!v.muted') && js.includes('v.volume > 0'), 'only a video with its sound on silences the music');
  assert.ok(js.includes("closest('.vid-pop')"), 'a muted hover preview never does');
  assert.ok(js.includes('gamesauce_music_volume') && js.includes('gamesauce_music_muted'), 'volume and mute are remembered');
  assert.ok(js.includes("#modern-bar .mb-right"), 'the control sits along the top bar');
  const tiles = ['app.js', 'digital.js', 'physical.js'].map((f) => fs.readFileSync(path.resolve('public', f), 'utf8'));
  assert.ok(tiles.every((s) => s.includes('data-mus=')), 'each kind of tile carries its music');
});

test('the Carousel and Big Screen ask for the highlighted game\'s music, and stop it when a game is started on this PC', () => {
  const js = (f) => fs.readFileSync(path.resolve('public', f), 'utf8');
  const music = js('music.js');
  assert.ok(music.includes("'gs-music-rest'") && music.includes("'gs-music-stop'"), 'music.js listens for both');
  assert.ok(music.includes("'cv-open'") && music.includes("'bs-open'"), 'music is not stopped for want of a tile while either is open');
  const car = js('carousel.js'), big = js('bigscreen.js');
  assert.ok(music.includes("'visibilitychange'") && music.includes("'pagehide'") && /function goAway\(\)/.test(music), 'the music is paused the moment the page is hidden (a phone keeps looping audio otherwise)');
  assert.ok(music.includes("audioSession.type = 'ambient'"), 'on iPhone the music is ambient sound, so it never takes over the phone\'s audio');
  // Big Screen: the music stops on the platform screen and when it closes, and its Sounds off / on switch the music as well
  assert.match(big, /musicStop\(\); useTheme\(null\); st\.screen = 'platforms'/, 'leaving a platform stops the music');
  assert.match(big, /document\.body\.classList\.remove\('bs-open'\); musicStop\(\);/, 'closing Big Screen stops the music');
  assert.ok(big.includes("'gs-music-mute'") && music.includes("'gs-music-mute'") && /paintSnd\(\); musicMute\(muted\(\)\)/.test(big), 'Sounds off mutes the game music too');
  for (const [name, src] of [['carousel', car], ['bigscreen', big]]) {
    assert.ok(src.includes('has_music') && src.includes("'gs-music-rest'") && src.includes("'gs-music-stop'"), `${name} reports the game and the start`);
    assert.ok(src.includes('musicStop();'), `${name} stops the music when a game starts`);
  }
  assert.ok(car.includes('musicRest(g);'), 'the Carousel reports each highlight');
  assert.equal(big.split('musicRest(g)').length - 1, 4, 'each of the four Big Screen looks reports the highlight');
});
