import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-rescan-names-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');

const { db } = await import('../src/db.js');
const { prepareApp } = await import('../src/app.js');
await prepareApp();
const { scanSource } = await import('../src/lib/scanner.js');
const { importNames } = await import('../src/lib/namecsv.js');

after(() => {
  db.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

test('a rescan keeps names from a CSV, the MAME list and the person', async () => {
  const root = path.join(TMP, 'mame');
  fs.mkdirSync(root, { recursive: true });
  for (const n of ['sf2.zip', 'pacman.zip', 'dkong.zip', 'galaga.zip']) fs.writeFileSync(path.join(root, n), `x-${n}`);
  const sourceId = Number(db.prepare("INSERT INTO sources (name, path, platform_hint) VALUES ('m', ?, 'mame')").run(root).lastInsertRowid);
  await scanSource(sourceId, { hash: false });
  const title = (f) => db.prepare('SELECT title FROM roms WHERE filename = ?').get(f).title;
  const fileName = title('galaga.zip');

  importNames({ csvText: 'rom_name,short_game_name\nsf2,Street Fighter II\n', platform: 'mame', apply: true });
  db.prepare("UPDATE roms SET title = 'Puck Man', meta_source = 'mame-list' WHERE filename = 'pacman.zip'").run();
  db.prepare("UPDATE roms SET title = 'My Kong', meta_source = 'manual' WHERE filename = 'dkong.zip'").run();

  await scanSource(sourceId, { hash: false });                        // unchanged files
  fs.appendFileSync(path.join(root, 'sf2.zip'), 'changed');
  await scanSource(sourceId, { hash: false });                        // a changed file

  assert.equal(title('sf2.zip'), 'Street Fighter II');
  assert.equal(title('pacman.zip'), 'Puck Man');
  assert.equal(title('dkong.zip'), 'My Kong');
  assert.equal(title('galaga.zip'), fileName);
});
