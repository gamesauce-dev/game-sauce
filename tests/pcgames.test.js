// "Get my PC games": the launcher reads made-up GOG Galaxy and Epic files, the server holds the list, and only what is ticked is saved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-pcgames-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'padmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'p-admin-password-1';
process.env.GAMESAUCE_LAUNCHER_LOG = path.join(TMP, 'launcher.log');

const PD = path.join(TMP, 'ProgramData');
function fakeStores() {
  const gog = path.join(PD, 'GOG.com', 'Galaxy', 'storage');
  fs.mkdirSync(gog, { recursive: true });
  const d = new DatabaseSync(path.join(gog, 'galaxy-2.0.db'));
  d.exec(`CREATE TABLE ProductPurchaseDates(gameReleaseKey TEXT); CREATE TABLE GamePieceTypes(id INTEGER, type TEXT);
    CREATE TABLE GamePieces(releaseKey TEXT, gamePieceTypeId INTEGER, value TEXT); CREATE TABLE GameTimes(releaseKey TEXT, minutesInGame INTEGER);
    CREATE TABLE LastPlayedDates(gameReleaseKey TEXT, lastPlayedDate TEXT);
    INSERT INTO GamePieceTypes VALUES (1, 'title'), (2, 'originalTitle'), (3, 'dlcs');`);
  const own = d.prepare('INSERT INTO ProductPurchaseDates VALUES (?)'), piece = d.prepare('INSERT INTO GamePieces VALUES (?, ?, ?)');
  for (const [k, title] of [['gog_1', 'Blade Runner'], ['gog_2', 'Blade Runner - Amazon Prime'], ['gog_3', 'Blade Runner Soundtrack'], ['xboxone_9', 'A Short Hike'], ['steam_5', 'Not Ours']]) {
    own.run(k); piece.run(k, 1, JSON.stringify({ title }));
  }
  piece.run('gog_1', 3, JSON.stringify({ dlcs: ['gog_3'] }));
  d.prepare('INSERT INTO GameTimes VALUES (?, ?)').run('gog_1', 90);
  d.prepare('INSERT INTO LastPlayedDates VALUES (?, ?)').run('gog_1', '2026-01-02 03:04:05');
  d.close();
  const epic = path.join(PD, 'Epic', 'EpicGamesLauncher', 'Data', 'cache', 'prod');
  fs.mkdirSync(epic, { recursive: true });
  const item = (id, title, extra = {}) => ({ item: { id, title, categories: [{ path: 'games' }], ...extra } });
  fs.writeFileSync(path.join(epic, 'catalog-cache.json'), JSON.stringify({ items: {
    a: item('e1', 'Alan Wake 2'), b: item('e2', 'A Costume', { mainGameItem: { id: 'e1' } }), c: item('e3', 'Unreal Engine', { categories: [{ path: 'engines' }] })
  } }));
}

let server, base, admin, db, reader, launcher;
const call = async (p, { method = 'GET', body, token = admin } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
before(async () => {
  fakeStores();
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  reader = await import('../launcher/pcgames.mjs');
  launcher = await import('../launcher/gamesauce-launcher.mjs');
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('/api/auth/login', { method: 'POST', body: { username: 'padmin', password: 'p-admin-password-1' }, token: null })).body.token;
});
after(async () => {
  await (await import('../src/lib/consoles.js')).detailsJobIdle();
  server?.close(); try { db?.close(); } catch { /* shared */ }
  fs.rmSync(TMP, { recursive: true, force: true });
});

const read = () => reader.readPcGames({ root: PD, said: null });
const config = () => { const f = path.join(TMP, 'launcher.json'); fs.writeFileSync(f, JSON.stringify({ servers: [base], emulators: {} })); return f; };
const send = async () => {
  const { token } = (await call('/api/digital/pc/link', { method: 'POST' })).body;
  await launcher.sendLibrary(`gamesauce://library?${new URLSearchParams({ server: base, token })}`, { configFile: config(), read });
  return token;
};
const mine = () => db.prepare("SELECT store, app_id, name, platform, minutes, last_played, source_id FROM digital_games ORDER BY store, name").all();

test('the launcher reads owned games only: no DLC, engines, costumes or other stores', async () => {
  const { games, problems } = await read();
  assert.deepEqual(games.map((g) => `${g.source}:${g.name}`).sort(), ['epic:Alan Wake 2', 'gog:Blade Runner', 'gog:Blade Runner - Amazon Prime', 'xbox:A Short Hike']);
  assert.deepEqual(problems, []);
  assert.equal(games.find((g) => g.name === 'Blade Runner').minutes, 90);
});

test('a store that is missing or changed says so instead of looking empty', async () => {
  const none = await reader.readPcGames({ root: path.join(TMP, 'nowhere'), said: null });
  assert.equal(none.games.length, 0); assert.equal(none.problems.length, 2);
  const odd = path.join(TMP, 'odd', 'Epic', 'EpicGamesLauncher', 'Data', 'cache', 'prod');
  fs.mkdirSync(odd, { recursive: true }); fs.writeFileSync(path.join(odd, 'catalog-cache.json'), 'not json');
  assert.match(reader.readEpic({ root: path.join(TMP, 'odd'), said: null }).problems[0], /could not be read/);
});

test('the list is held as a preview, the link works once, and nothing is saved until asked', async () => {
  const token = await send();
  assert.equal((await call('/api/launcher/library', { method: 'POST', body: { token, games: [] }, token: null })).status, 404, 'used up');
  const p = (await call('/api/digital/pc')).body;
  assert.deepEqual(p.stores.map((s) => [s.source, s.new.length]), [['gog', 1], ['epic', 1], ['xbox', 1]], 'the Amazon copy is the same game');
  assert.equal(mine().length, 0);
});

test('only the ticked stores are saved, and a second run adds nothing and keeps a new name', async () => {
  const first = await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['gog', 'epic'] } });
  assert.deepEqual(first.body, { added: 2, updated: 0 });
  assert.deepEqual(mine().map((g) => [g.store, g.name, g.platform, g.minutes, g.source_id]), [['epic', 'Alan Wake 2', 'epic', 0, 'e1'], ['gog', 'Blade Runner', 'gog', 90, 'gog_1']]);
  db.prepare("UPDATE digital_games SET name = 'Blade Runner (1997)', minutes = 500 WHERE store = 'gog'").run();
  await send();
  const p = (await call('/api/digital/pc')).body;
  assert.deepEqual(p.stores.map((s) => [s.source, s.new.length, s.unchanged]), [['gog', 0, 1], ['epic', 0, 1], ['xbox', 1, 0]]);
  await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['gog', 'epic'] } });
  const gog = mine().find((g) => g.store === 'gog');
  assert.deepEqual([gog.name, gog.minutes, mine().length], ['Blade Runner (1997)', 500, 2], 'the person\'s name stays and hours never go down');
});

test('a game can be left out, and an Xbox game already listed is not listed twice', async () => {
  db.prepare("INSERT INTO digital_games (user_id, store, app_id, name, platform) VALUES ((SELECT id FROM users WHERE username = 'padmin'), 'xbox', 'a-short-hike-xone', 'A Short Hike', 'xone')").run();
  await send();
  assert.equal((await call('/api/digital/pc')).body.stores.find((s) => s.source === 'xbox').new.length, 0);
  db.prepare("DELETE FROM digital_games").run();
  await send();
  const skip = (await call('/api/digital/pc')).body.stores.find((s) => s.source === 'epic').new.map((g) => g.key);
  assert.deepEqual((await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['epic', 'xbox'], skip } })).body, { added: 1, updated: 0 });
  assert.deepEqual(mine().map((g) => [g.store, g.name, g.platform]), [['xbox', 'A Short Hike', 'xboxany']]);
  assert.equal((await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['xbox'] } })).status, 410);
});

test('the launcher sends only to a server listed on that PC, and needs signing in to get a link', async () => {
  assert.equal((await call('/api/digital/pc/link', { method: 'POST', token: null })).status, 401);
  const f = path.join(TMP, 'other.json'); fs.writeFileSync(f, JSON.stringify({ servers: ['http://example.test'], emulators: {} }));
  await assert.rejects(launcher.sendLibrary(`gamesauce://library?${new URLSearchParams({ server: base, token: 'x'.repeat(30) })}`, { configFile: f, read }), /not set up/);
});

test('imported Xbox games have their own chip, apart from the original Xbox, and a CSV that names the console takes one over', async () => {
  const me = "(SELECT id FROM users WHERE username = 'padmin')";
  db.prepare(`INSERT INTO digital_games (user_id, store, app_id, name, platform) VALUES (${me}, 'xbox', 'fable-xbox', 'Fable', 'xbox'), (${me}, 'xbox', 'halo-xbox-old', 'Halo', NULL)`).run();
  const chips = (await call('/api/digital')).body.platforms.filter((p) => p.store === 'xbox').map((p) => [p.platform, p.count]).sort();
  assert.deepEqual(chips, [['xbox', 2], ['xboxany', 1]], 'no console and original Xbox share one chip');
  const csv = 'Platform,Game Title\nXbox Series X|S,A Short Hike';
  const r = (await call('/api/digital/consoles/import', { method: 'POST', body: { csv, apply: true } })).body;
  assert.equal(r.added, 0);
  assert.equal(mine().find((g) => g.name === 'A Short Hike').platform, 'xsx');
});

test('trade mark signs are left out of imported titles and of the cover search; an unknown Xbox console is looked for on each', async () => {
  const { withoutMarks } = await import('../src/lib/titleid.js');
  assert.equal(withoutMarks('Call of Duty\u00ae: Modern Warfare\u2122'), 'Call of Duty: Modern Warfare');
  assert.equal(withoutMarks('FIFA\u212223 (TM)'), 'FIFA 23');
  const consoles = await import('../src/lib/consoles.js');
  const asked = [];
  await consoles.lookupConsoleGame('xbox', 'Halo\u2122', async ({ title, platform }) => { asked.push([title, platform.slug]); return {}; }, 'xboxany');
  assert.deepEqual(asked, ['xboxseries', 'xboxone', 'xbox360', 'pc', 'xbox'].map((s) => ['Halo', s]));
});

test('a title that names its machine is tried as it is, then without it, on that machine first', async () => {
  const { withoutMachine } = await import('../src/lib/titleid.js');
  for (const end of [' Xbox Series X|S', ' Win10', ' PC', ' XBOX ONE', ' - An Xbox One X Enhanced Experience', ' Windows', ' (Win)', ' Windows Edition', ': PC Edition', ' for Windows 10']) {
    assert.equal(withoutMachine('FIFA 22' + end), 'FIFA 22', end);
  }
  for (const keep of ['PC Building Simulator', 'Minecraft: Xbox 360 Edition', 'Windows', 'Must Win', 'Halo']) assert.equal(withoutMachine(keep), keep);
  const consoles = await import('../src/lib/consoles.js');
  const asked = [];
  await consoles.lookupConsoleGame('xbox', 'Forza for Windows 10', async ({ title, platform }) => { asked.push(`${title}@${platform.slug}`); return {}; }, 'xboxany');
  assert.equal(asked[0], 'Forza for Windows 10@xboxseries');
  assert.equal(asked[5], 'Forza@pc');
});

test('an Xbox title that names its machine is filed there, on import and once for those already saved, and is not added twice', async () => {
  const pcgames = await import('../src/lib/pcgames.js');
  const me = db.prepare("SELECT id FROM users WHERE username = 'padmin'").get().id;
  db.prepare('DELETE FROM digital_games').run();
  const games = ['FIFA 22 Xbox Series X|S', 'Ori XBOX ONE', 'Forza (Win)', 'Fable'].map((name, i) => ({ source: 'xbox', id: 'xboxone_' + i, name }));
  const push = async () => {
    const { token } = (await call('/api/digital/pc/link', { method: 'POST' })).body;
    await call('/api/launcher/library', { method: 'POST', body: { token, games }, token: null });
  };
  const filed = () => mine().map((g) => [g.name, g.store, g.platform]);
  const want = [['Forza (Win)', 'pc', 'pc'], ['FIFA 22 Xbox Series X|S', 'xbox', 'xsx'], ['Fable', 'xbox', 'xboxany'], ['Ori XBOX ONE', 'xbox', 'xone']];
  await push();
  assert.deepEqual((await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['xbox'] } })).body, { added: 4, updated: 0 });
  assert.deepEqual(filed(), want);
  await push();
  assert.equal((await call('/api/digital/pc')).body.stores[0].new.length, 0);
  // as they were saved before
  db.prepare("UPDATE digital_games SET store = 'xbox', platform = 'xboxany'").run();
  const forza = mine().find((g) => g.name === 'Forza (Win)').app_id;
  db.prepare("INSERT INTO digital_marks (user_id, store, app_id, favourite) VALUES (?, 'xbox', ?, 1)").run(me, forza);
  db.prepare("DELETE FROM app_settings WHERE key = 'pcgames_filed_by_title'").run();
  assert.equal(pcgames.fileImportedByTitle(), 3);
  assert.deepEqual(filed(), want);
  assert.equal(db.prepare('SELECT store FROM digital_marks WHERE app_id = ?').get(forza).store, 'pc');
  assert.equal(pcgames.fileImportedByTitle(), 0);
});

test('picked games can be moved to another platform together, keep their cover, and are not imported again', async () => {
  db.prepare('DELETE FROM digital_games').run();
  const games = [{ source: 'gog', id: 'gog_7', name: 'Moved One' }, { source: 'xbox', id: 'xboxone_8', name: 'Moved Two' }];
  const push = async () => {
    const { token } = (await call('/api/digital/pc/link', { method: 'POST' })).body;
    await call('/api/launcher/library', { method: 'POST', body: { token, games }, token: null });
  };
  await push();
  await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['gog', 'xbox'] } });
  await (await import('../src/lib/consoles.js')).detailsJobIdle();
  const items = db.prepare('SELECT store, app_id FROM digital_games').all();
  for (const i of items) db.prepare("INSERT OR REPLACE INTO digital_details (store, app_id, json, found, cover_path) VALUES (?, ?, '{}', 1, '/kept.jpg')").run(i.store, i.app_id);
  const r = await call('/api/digital/games/bulk-platform', { method: 'POST', body: { items: [...items, { store: 'steam', app_id: '10' }], platform: 'x360' } });
  assert.deepEqual(r.body, { changed: 2, skipped: 1 });
  assert.deepEqual(mine().map((g) => [g.name, g.store, g.platform]), [['Moved One', 'xbox', 'x360'], ['Moved Two', 'xbox', 'x360']]);
  for (const g of db.prepare('SELECT store, app_id FROM digital_games').all()) assert.equal(db.prepare('SELECT cover_path FROM digital_details WHERE store = ? AND app_id = ?').get(g.store, g.app_id).cover_path, '/kept.jpg');
  await push();
  assert.deepEqual((await call('/api/digital/pc')).body.stores.map((s) => s.new.length), [0, 0]);
  assert.equal((await call('/api/digital/games/bulk-platform', { method: 'POST', body: { items, platform: 'nope' } })).status, 400);
});

test('discs on the shelf can be moved to another platform together', async () => {
  const added = await call('/api/physical/games', { method: 'POST', body: { title: 'Shelf Game', platform: 'xbox360' } });
  const id = added.body.id ?? added.body.game?.id;
  const r = await call('/api/physical/games/bulk-platform', { method: 'POST', body: { ids: [id, 999999], platform: 'xboxone' } });
  assert.deepEqual(r.body, { changed: 1, skipped: 1 });
  assert.equal(db.prepare('SELECT platform FROM physical_games WHERE id = ?').get(id).platform, 'xboxone');
});

/* ───────────── installed games and Play ───────────── */

const PCA = 'a'.repeat(32), PCB = 'b'.repeat(32);
function fakeInstalls() {
  const dir = path.join(TMP, 'Games', 'Blade Runner');
  fs.mkdirSync(dir, { recursive: true });
  const client = path.join(TMP, 'Galaxy'); fs.mkdirSync(client, { recursive: true }); fs.writeFileSync(path.join(client, 'GalaxyClient.exe'), '');
  const data = path.join(PD, 'Epic', 'EpicGamesLauncher', 'Data');
  const entry = (itemId, over = {}) => ({ namespace: 'ns1', itemId, artifactId: 'Heron', dir, complete: true, ...over });
  fs.writeFileSync(path.join(data, 'installations.jsonl'), JSON.stringify({ version: 1, entries: { x: entry('e1'), y: entry('half', { complete: false }), z: entry('gone', { dir: path.join(TMP, 'no-such') }) } }) + '\n');
  return (args) => args[0].endsWith('paths') ? `HKEY_LOCAL_MACHINE\\SOFTWARE\\GOG.com\\GalaxyClient\\paths\n    client    REG_SZ    ${client}\n`
    : `HKEY_LOCAL_MACHINE\\SOFTWARE\\GOG.com\\Games\\1\n    gameID    REG_SZ    1\n    path    REG_SZ    ${dir}\n\nHKEY_LOCAL_MACHINE\\SOFTWARE\\GOG.com\\Games\\77\n    gameID    REG_SZ    77\n    path    REG_SZ    ${path.join(TMP, 'removed')}\n`;
}

test('installed games: only complete ones that are still on disk, with what starts them', () => {
  const query = fakeInstalls(), options = { query, root: PD, said: null };
  options.steamRoot = path.join(TMP, 'no-steam');   // never this computer's own Steam
  assert.deepEqual(reader.readInstalled(options), { installed: [{ source: 'gog', id: 'gog_1' }, { source: 'epic', id: 'e1' }], read: ['gog', 'epic', 'steam'] });
  assert.equal(reader.startCommand('epic', 'e1', options).args[1], 'com.epicgames.launcher://apps/ns1%3Ae1%3AHeron?action=launch&silent=true');
  const gog = reader.startCommand('gog', 'gog_1', options);
  assert.deepEqual(gog.args.slice(0, 2), ['/command=runGame', '/gameId=1']);
  assert.match(gog.args[2], /^\/path=".*Blade Runner"$/);
  assert.equal(reader.startCommand('epic', 'half', options), null);
  assert.equal(reader.startCommand('gog', 'gog_77', options), null);
});

test('the launcher starts a game only for a listed server and only when it is installed', async () => {
  const link = (id, server = base, store = 'epic') => `gamesauce://pcplay?${new URLSearchParams({ server, store, id })}`;
  const started = [], deps = { configFile: config(), platform: 'win32', find: (s, id) => (id === 'e1' ? { command: 'x', args: [] } : null), start: async (c) => started.push(c) };
  await launcher.playPcGame(link('e1'), deps);
  assert.equal(started.length, 1);
  await assert.rejects(launcher.playPcGame(link('e9'), deps), /not installed/);
  await assert.rejects(launcher.playPcGame(link('e1', 'http://elsewhere.example'), deps), /not set up/);
  for (const bad of [link('../x y'), link('e1', base, 'cmd'), link('1', base, 'gog')]) assert.throws(() => launcher.parsePlayUrl(bad), /no valid game/);
});

test('Play shows only in the browser of the PC that has the game, and a new list replaces the old', async () => {
  const sendFrom = async (pc, installed, looked = ['gog', 'epic']) => {
    const { token } = (await call('/api/digital/pc/link', { method: 'POST', body: { pc } })).body;
    await call('/api/launcher/library', { method: 'POST', token: null, body: { token, games: [{ source: 'epic', id: 'p1', name: 'Play Me' }], problems: [], installed, installed_read: looked } });
  };
  const playable = async (pc) => (await call(`/api/digital/games?pc=${pc}&installed=1`)).body.items.map((g) => `${g.name}:${g.pc_play.store}:${g.pc_play.id}`);
  await sendFrom(PCA, [{ source: 'epic', id: 'p1' }]);
  await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['epic'] } });
  assert.deepEqual(await playable(PCA), ['Play Me:epic:p1']);
  assert.deepEqual(await playable(PCB), []);
  assert.equal((await call(`/api/digital?pc=${PCA}`)).body.counts.installed, 1);
  const row = (await call(`/api/digital/games?pc=${PCB}`)).body.items.find((g) => g.name === 'Play Me');
  assert.equal(row.pc_play, null); assert.equal('source_id' in row, false);
  await sendFrom(PCA, [], ['gog']);   // Epic could not be read this time: what it said before stays
  assert.equal((await playable(PCA)).length, 1);
  await sendFrom(PCA, []);
  assert.deepEqual(await playable(PCA), []);
});

test('your own games: added by name, listed under PC with Play, and only the program in this PC\'s settings is started', async () => {
  const program = path.join(TMP, 'My Game.exe'); fs.writeFileSync(program, '');
  const file = path.join(TMP, 'own.json');
  fs.writeFileSync(file, JSON.stringify({ servers: [base], emulators: {}, myGames: [{ name: 'Home Made Game', command: program }, { name: 'Gone Game', command: path.join(TMP, 'gone.exe') }] }));
  const pc = 'c'.repeat(32), id = reader.ownId('Home Made Game');
  const { token } = (await call('/api/digital/pc/link', { method: 'POST', body: { pc } })).body;
  await launcher.sendLibrary(`gamesauce://library?${new URLSearchParams({ server: base, token })}`, { configFile: file, platform: 'linux' });
  const shown = (await call('/api/digital/pc')).body;
  assert.equal(shown.installed, 1, 'a game whose program is gone is not installed');
  assert.doesNotMatch(JSON.stringify(shown), /My Game\.exe/);
  assert.equal((await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['own'] } })).body.added, 2);
  const listed = (await call(`/api/digital?pc=${pc}`)).status;
  assert.equal(listed, 200);
  const row = mine().find((r) => r.name === 'Home Made Game');
  assert.deepEqual([row.store, row.platform, row.source_id], ['pc', 'pc', id]);

  const link = (game) => `gamesauce://pcplay?${new URLSearchParams({ server: base, store: 'own', id: game })}`;
  const started = [];
  await launcher.playPcGame(link(id), { configFile: file, platform: 'linux', start: async (c) => started.push(c) });
  assert.deepEqual([started[0].command, started[0].args, started[0].options.cwd], [program, [], TMP]);
  await assert.rejects(launcher.playPcGame(link(reader.ownId('Gone Game')), { configFile: file }), /was not found/);
  await assert.rejects(launcher.playPcGame(link('own_' + '0'.repeat(16)), { configFile: file }), /not installed/);
  assert.throws(() => launcher.parsePlayUrl(link('C:\\x.exe')), /no valid game/);

  const cfg = { myGames: [{ name: 'A', command: 'C:\\Games\\40,000\\a.lnk' }, { name: 'B', command: 'C:\\b.exe', args: ['-w'] }] }, win = { platform: 'win32', exists: () => true };
  assert.deepEqual(reader.ownStartCommand(cfg, reader.ownId('A'), win).args, ['"C:\\Games\\40,000\\a.lnk"']);
  assert.equal(reader.ownStartCommand(cfg, reader.ownId('B'), win).command, 'C:\\b.exe');
});

test('a PC game no source knows still gets a cover by name from SteamGridDB; consoles are left alone', async () => {
  const { lookupConsoleGame } = await import('../src/lib/consoles.js');
  const asked = [], art = async (t) => { asked.push(t); return 'https://art.example/kz2.png'; };
  const found = await lookupConsoleGame('pc', 'Killzone 2', async () => null, 'pc', art);
  assert.deepEqual([found.details.cover_url, found.details.source, found.details.name], ['https://art.example/kz2.png', 'steamgriddb', 'Killzone 2']);
  assert.equal((await lookupConsoleGame('playstation', 'Killzone 2', async () => null, 'ps3', art)).details, null);
  assert.equal((await lookupConsoleGame('pc', 'Nothing', async () => null, 'pc', async () => null)).details, null);
  assert.deepEqual(asked, ['Killzone 2']);
});

test('a started game is watched so it can be brought to the front, on Windows only', async () => {
  const win = { platform: 'win32', exists: () => true };
  const cfg = { myGames: [{ name: 'E', command: 'C:\\Games\\G\\g.exe' }, { name: 'L', command: 'C:\\Links\\l.lnk' }, { name: 'U', command: 'C:\\Links\\u.url' }] };
  const watchOf = (n) => reader.ownStartCommand(cfg, reader.ownId(n), win).watch;
  assert.deepEqual([watchOf('E'), watchOf('L'), watchOf('U')], [{ folder: 'C:\\Games\\G' }, { shortcut: 'C:\\Links\\l.lnk' }, undefined]);
  const file = path.join(TMP, 'watch.json'); fs.writeFileSync(file, JSON.stringify({ servers: [base], emulators: {} }));
  const watched = [], link = `gamesauce://pcplay?${new URLSearchParams({ server: base, store: 'epic', id: 'e1' })}`;
  const deps = { configFile: file, find: () => ({ command: 'x', args: [], watch: { folder: 'C:\\G' } }), start: async () => {}, watch: async (w) => watched.push(w) };
  await launcher.playPcGame(link, { ...deps, platform: 'linux' }).catch(() => {});
  await launcher.playPcGame(link, { ...deps, platform: 'win32' });
  assert.deepEqual(watched.at(-1), { folder: 'C:\\G' }); assert.equal(watched.length, 1);
});

test('a program Windows will not start directly (it needs administrator rights) is started so Windows can ask', async () => {
  const { EventEmitter } = await import('node:events');
  const { startGame } = await import('../launcher/pcgames.mjs');
  const calls = [];
  const spawner = (command, args, options) => {
    calls.push({ command, options });
    const child = new EventEmitter();
    setImmediate(() => (calls.length % 2 ? child.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' })) : child.emit('close', 0)));
    return child;
  };
  const start = { command: 'C:\\Games\\a.exe', args: ['-windowed', 'D:\\My Saves\\'], options: { cwd: 'C:\\Games' } };
  await startGame(start, { platform: 'win32', spawner });
  assert.equal(calls[1].command, 'powershell.exe');
  assert.equal(calls[1].options.env.GS_PROGRAM, start.command);
  assert.equal(calls[1].options.env.GS_ARGS, '-windowed "D:\\My Saves\\\\"');
  calls.length = 0;
  await assert.rejects(startGame(start, { platform: 'linux', spawner }), /EACCES/);
});

test('a PC game sent by the launcher records its operating system, only where none is recorded', async () => {
  const pcgames = await import('../src/lib/pcgames.js');
  const sendAs = (os, games) => {
    const { token } = pcgames.mintLibraryToken(1, '');
    const res = { setHeader() {}, status() { return this; }, json() {} };
    pcgames.libraryUploadHandler({ body: { token, games, os } }, res);
    pcgames.apply(1, { sources: ['own', 'xbox'] });
  };
  const osOf = (name) => db.prepare("SELECT os FROM digital_games WHERE user_id = 1 AND store = 'pc' AND name = ?").get(name).os;
  const own = { source: 'own', id: 'own_sys1', name: 'Own System Game' };
  sendAs(undefined, [own]);
  assert.equal(osOf(own.name), null, 'an older launcher does not say');
  sendAs('Linux', [own, { source: 'xbox', id: 'xboxone_sys2', name: 'Store System Game (Windows)' }]);
  assert.equal(osOf(own.name), 'Linux', 'filled on the next run');
  assert.equal(osOf('Store System Game (Windows)'), 'Windows');
  sendAs('Mac', [own]);
  assert.equal(osOf(own.name), 'Linux', 'what is recorded stays');
});

test('your own games carry their place in the launcher list, kept per PC and replaced each time', async () => {
  db.prepare('DELETE FROM digital_games').run();
  const pc = 'ab'.repeat(16), exe = path.join(TMP, 'game.exe'), f = path.join(TMP, 'own.json');
  const send = async (names) => {
    fs.writeFileSync(f, JSON.stringify({ servers: [base], emulators: {}, myGames: names.map((name) => ({ name, command: exe })) }));
    const { token } = (await call('/api/digital/pc/link', { method: 'POST', body: { pc } })).body;
    await launcher.sendLibrary(`gamesauce://library?${new URLSearchParams({ server: base, token })}`, { configFile: f, read });
  };
  const at = async (which = pc) => (await call(`/api/digital/games?pc=${which}`)).body.items.map((g) => [g.name, g.launcher_position]);
  const names = Array.from({ length: 12 }, (_, i) => `Own ${String(i + 1).padStart(2, '0')}`);
  await send(names);
  await call('/api/digital/pc/apply', { method: 'POST', body: { sources: ['own'] } });
  assert.deepEqual(await at(), names.map((n, i) => [n, i + 1]));
  assert.equal((await at('cd'.repeat(16)))[0][1], null, 'another PC has its own list');
  await send(names.slice(1));   // the first is removed in the launcher: the rest move up, without pressing Add
  const after = await at();
  assert.deepEqual([after[0], after[1], after[11]], [['Own 01', null], ['Own 02', 1], ['Own 12', 11]]);
});

test('installed Steam games are read from every library folder, and only finished installs count', () => {
  const root = path.join(TMP, 'steam'), other = path.join(TMP, 'steam-other');
  const manifest = (dir, id, state) => { fs.mkdirSync(path.join(dir, 'steamapps'), { recursive: true }); fs.writeFileSync(path.join(dir, 'steamapps', `appmanifest_${id}.acf`), `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"StateFlags"\t\t"${state}"\n}\n`); };
  manifest(root, 220, 4); manifest(root, 400, 1026); manifest(other, 620, 6);
  const q = (p) => `\t\t"path"\t\t"${p.replace(/\\/g, '\\\\')}"\n`;
  fs.writeFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n${q(root)}${q(other)}${q(path.join(TMP, 'unplugged'))}}\n`);
  assert.deepEqual(reader.installedSteam({ steamRoot: root }).map((g) => g.id).sort(), ['220', '620']);
  assert.deepEqual(reader.installedSteam({ steamRoot: path.join(TMP, 'no-steam') }), [], 'no Steam here: nothing is installed');
  assert.equal(reader.installedSteam({ platform: 'linux' }), null, 'not looked for');
});

test('once a PC has listed its Steam games, its Steam Play buttons follow that list; other PCs keep the switch', async () => {
  const me = "(SELECT id FROM users WHERE username = 'padmin')";
  db.prepare(`INSERT INTO digital_games (user_id, store, app_id, name) VALUES (${me}, 'steam', '220', 'Here'), (${me}, 'steam', '400', 'Switched On Elsewhere')`).run();
  db.prepare(`INSERT INTO digital_marks (user_id, store, app_id, play) VALUES (${me}, 'steam', '400', 1)`).run();
  const mac = 'ee'.repeat(16), windows = 'ff'.repeat(16);
  const send = async (installed) => {
    const { token } = (await call('/api/digital/pc/link', { method: 'POST', body: { pc: mac } })).body;
    await call('/api/launcher/library', { method: 'POST', token: null, body: { token, games: [], problems: [], installed, installed_read: ['steam'] } });
  };
  const steam = async (pc, extra = '') => (await call(`/api/digital/games?pc=${pc}&stores=steam${extra}`)).body.items.map((g) => [g.name, Boolean(g.launch_url), Boolean(g.play_auto)]);
  await send([{ source: 'steam', id: '220' }, { source: 'steam', id: '228980' }]);
  assert.equal((await call('/api/digital/pc')).body.installed, 1, 'Steam\'s own tools are not counted');
  assert.deepEqual(await steam(mac), [['Here', true, true], ['Switched On Elsewhere', false, true]]);
  assert.deepEqual(await steam(mac, '&installed=1'), [['Here', true, true]]);
  assert.deepEqual(await steam(windows), [['Here', false, false], ['Switched On Elsewhere', true, false]]);
  await send([]);   // everything uninstalled: still follows the list
  assert.deepEqual(await steam(mac, '&installed=1'), []);
});
