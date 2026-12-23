// The Windows, Mac and Linux chips under PC in the Digital Library.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.GAMESAUCE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-oschips-'));
await import('../src/migrations.js');
const { addConsoleGame } = await import('../src/lib/consoles.js');
const { countStores, listGames } = await import('../src/lib/steam.js');

test('PC games are counted and filtered by the operating system recorded on them', () => {
  addConsoleGame(1, { platform: 'pc', title: 'Both', os: ['Windows', 'Linux'] });
  addConsoleGame(1, { platform: 'pc', title: 'Win only', os: ['Windows'] });
  addConsoleGame(1, { platform: 'pc', title: 'Not said' });
  addConsoleGame(1, { platform: 'x360', title: 'Console one' });
  assert.deepEqual(countStores(1).systems, [{ system: 'Windows', count: 2 }, { system: 'Linux', count: 1 }]);
  const names = (platforms) => listGames(1, { platforms }).map((g) => g.name).sort();
  assert.deepEqual(names(['os-windows']), ['Both', 'Win only']);
  assert.deepEqual(names(['os-linux']), ['Both']);
  assert.deepEqual(names(['os-mac']), []);
  assert.deepEqual(names(['os-nonsense']), []);
  assert.deepEqual(names(['os-linux', 'x360']), ['Both', 'Console one']);
  // the page's list address must let these ids through (a dropped id means no filter at all)
  const route = fs.readFileSync(new URL('../src/routes/digital.js', import.meta.url), 'utf8');
  const allowed = new RegExp(/platforms = list\(req\.query\.platforms\)\.filter\(\(p\) => \/(.*)\/\.test/.exec(route)[1]);
  for (const id of ['os-windows', 'os-mac', 'os-linux', 'ps4']) assert.ok(allowed.test(id), id);
});
