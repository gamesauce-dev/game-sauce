// A new install has its video folder from the first start, apart from the pictures and manuals.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-videodefault-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'vdadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'vd-admin-password-1';
let db;
after(() => { db?.close(); try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ } });

test('the first start creates storage/videos with its note; a later start with its drive away puts nothing in its place', async () => {
  const { prepareApp } = await import('../src/app.js');
  await prepareApp();
  db = (await import('../src/db.js')).default;
  const { NOTE_NAME, folderAvailable, librarySummary } = await import('../src/lib/videostore.js');
  const videos = path.join(TMP, 'storage', 'videos');
  assert.ok(fs.existsSync(path.join(videos, NOTE_NAME)));
  assert.deepEqual(fs.readdirSync(videos), [NOTE_NAME], 'the video folder holds only videos and its note');
  assert.equal(librarySummary().folder, videos);
  db.prepare("INSERT INTO game_videos (platform, title_key, path, bytes, source) VALUES ('snes', 'a game', 'snes/gameplay/a-game.mp4', 1, 'folder')").run();
  fs.rmSync(videos, { recursive: true });
  await prepareApp();
  assert.ok(!fs.existsSync(videos));
  assert.equal(folderAvailable(), false);
});
