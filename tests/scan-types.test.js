import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A scan takes the file types set for each platform in Settings > Platforms, and never loses a game it already has because of that list.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-scantypes-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_PASSWORD = 'scan-admin-pass-1';

let db, scanner, platforms;
const list = (slug) => db.prepare('SELECT extensions FROM platforms WHERE slug = ?').get(slug).extensions.split(',').filter(Boolean);
const setList = (slug, value) => db.prepare('UPDATE platforms SET extensions = ? WHERE slug = ?').run(value, slug);
const folder = (name, files) => {
  const dir = path.join(TMP, name);
  for (const [i, f] of files.entries()) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), `${name} ${i} ${f}`); }
  return dir;
};
const taken = (dir, hint) => scanner.walkSource({ path: dir, recursive: 1, platform_hint: hint }).found.map((f) => f.filename).sort();

before(async () => {
  await (await import('../src/app.js')).prepareApp();
  db = (await import('../src/db.js')).default;
  scanner = await import('../src/lib/scanner.js');
  platforms = await import('../src/lib/platforms.js');
});
after(() => { try { db.close(); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ } });

test('default lists gain the types that were only found because another platform listed them', () => {
  assert.ok(['sfc', 'zip', '7z'].every((e) => list('snes').includes(e)));
  assert.ok(list('saturn').includes('m3u') && list('genesis').includes('bin') && list('xbla').includes('zip'));
  assert.deepEqual(list('mame'), ['zip'], 'MAME stays .zip only');
  assert.deepEqual(list('other'), []);
});

test('the addition happens once, and never to a list somebody edited; an earlier version\'s default counts as unedited', () => {
  setList('snes', 'sfc'); platforms.addScanTypes(db);
  assert.deepEqual(list('snes'), ['sfc']);
  db.prepare("DELETE FROM meta WHERE key = 'scan_types_added'").run();
  setList('nes', 'nes,mine'); setList('xbox360', 'iso,god,xex,zar,xbla');
  platforms.addScanTypes(db);
  assert.deepEqual(list('snes'), ['sfc']); assert.deepEqual(list('nes'), ['nes', 'mine']);
  assert.ok(list('xbox360').includes('zip'));
});

test('a source set to a platform takes that platform\'s types only, and counts what it leaves out', () => {
  setList('snes', 'sfc');
  const dir = folder('one', ['Game A.sfc', 'Game B.smc', 'Disc.iso', 'Readme.dat', 'Cartridge.gb', 'Packed.zip', 'cover.jpg', 'second.jpg']);
  assert.deepEqual(taken(dir, 'snes'), ['Game A.sfc']);
  const { skippedTypes } = scanner.walkSource({ path: dir, recursive: 1, platform_hint: 'snes' });
  assert.equal(skippedTypes.get('jpg'), 2); assert.equal(skippedTypes.get('smc'), 1);
});

test('a source with no platform goes by the lists too, including a type and a platform of your own', () => {
  setList('snes', 'sfc,mytype');
  db.prepare("INSERT INTO platforms (slug, name, short_name, family, extensions) VALUES ('mine', 'Mine', 'MINE', 'Others', 'zzz')").run();
  const dir = folder('two', ['a.mytype', 'b.zzz', 'c.jpg']);
  assert.deepEqual(taken(dir, null), ['a.mytype', 'b.zzz']);
  assert.equal(scanner.resolvePlatform({ filename: 'a.mytype', relativePath: 'a.mytype' }).slug, 'snes');
  assert.equal(scanner.resolvePlatform({ filename: 'b.zzz', relativePath: 'b.zzz' }).slug, 'mine');
  assert.equal(scanner.resolvePlatform({ filename: 'x.zip', relativePath: 'mine/x.zip' }).slug, 'other', 'its folder does not make it take a type it does not list');
  setList('gb', '');
  assert.equal(scanner.resolvePlatform({ filename: 'a.gb', relativePath: 'a.gb' }).slug, 'other', 'a type taken out of the list no longer names the platform');
});

test('changing a list never makes a game that is already there go missing or change platform', async () => {
  setList('gb', 'gb');
  const dir = folder('three', ['Keeper.gb', 'Stays.gb']);
  const source = Number(db.prepare("INSERT INTO sources (name, path, recursive) VALUES ('three', ?, 1)").run(dir).lastInsertRowid);
  assert.equal((await scanner.scanSource(source)).added, 2);
  setList('gb', 'gbx');
  fs.writeFileSync(path.join(dir, 'New.gb'), 'new');
  const again = await scanner.scanSource(source);
  assert.deepEqual([again.added, again.missing], [0, 0]);
  assert.deepEqual(again.unlisted, [{ ext: 'gb', count: 1 }]);
  const rows = db.prepare('SELECT r.missing, p.slug FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.source_id = ?').all(source);
  assert.deepEqual(rows, [{ missing: 0, slug: 'gb' }, { missing: 0, slug: 'gb' }]);
  fs.rmSync(path.join(dir, 'Keeper.gb'));
  assert.equal((await scanner.scanSource(source)).missing, 1, 'a file that really went is still noticed');
});
