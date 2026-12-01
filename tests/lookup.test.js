// Details lookups: the web providers' hits must be the game asked for, on its console; and TheGamesDB's genre and publisher numbers become names.
// Every reply here is made up: nothing is sent anywhere.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-lookup-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'ladmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'l-admin-password-1';
process.env.TGDB_API_KEY = 'made-up-key';
process.env.IGDB_CLIENT_ID = 'made-up-id';
process.env.IGDB_CLIENT_SECRET = 'made-up-secret';

let db, providers, names, adminId;
const realFetch = globalThis.fetch;
let asked = [], reply = () => ({});
const platform = (slug) => db.prepare('SELECT slug, name, family, screenscraper_id, tgdb_id FROM platforms WHERE slug = ?').get(slug);
const games = (...list) => ({ data: { games: list }, include: { boxart: { base_url: { original: 'https://art.invalid/' }, data: {} } } });
const T = (title, extra = {}) => ({ title, cover_url: 'x', ...extra });

before(async () => {
  globalThis.fetch = async (url, options = {}) => {
    asked.push({ url: String(url), body: options.body ? String(options.body) : '' });
    const body = String(url).includes('id.twitch.tv') ? { access_token: 't', expires_in: 3600 } : reply(String(url), options.body ? String(options.body) : '');
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  await (await import('../src/app.js')).prepareApp();
  db = (await import('../src/db.js')).default;
  providers = await import('../src/lib/providers.js');
  names = await import('../src/lib/tgdbnames.js');
  adminId = db.prepare("SELECT id FROM users WHERE username = 'ladmin'").get().id;
});
after(() => { globalThis.fetch = realFetch; try { db.close(); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ } });

test('the title rule: the same game, an edition of it, or one added subtitle; never a sequel or another game', () => {
  const pick = (want, ...titles) => providers.pickBestHit(titles.map((t) => T(t)), want)?.title ?? null;
  assert.equal(pick('Test Game', 'Wheel of Fortune'), null, 'the first hit is not taken on trust');
  assert.equal(pick('Ratchet & Clank: Size Matters', 'Ratchet and Clank - Size Matters'), 'Ratchet and Clank - Size Matters', 'punctuation makes no difference');
  assert.equal(pick('Pokemon', 'Pokémon (USA)'), 'Pokémon (USA)');
  assert.equal(pick('Elden Ring', 'Elden Ring Game of the Year Edition'), 'Elden Ring Game of the Year Edition');
  assert.equal(pick('Ico Platinum Edition', 'Ico'), 'Ico');
  assert.equal(pick('Hollow Knight', 'Hollow Knight: Voidheart Edition'), 'Hollow Knight: Voidheart Edition', 'an added subtitle');
  assert.equal(pick('Halo', 'Halo: Reach', 'Halo'), 'Halo', 'the same title first');
  assert.equal(pick('Halo', 'Halo: Reach', 'Halo: Infinite'), null, 'two different subtitles: it would be a guess');
  assert.equal(providers.pickBestHit([T('Halo: Reach', { release_year: 2010 }), T('Halo: Infinite', { release_year: 2021 })], 'Halo', 2021).title, 'Halo: Infinite');
  assert.equal(pick('Hades', 'Hades II'), null, 'a sequel');
  assert.equal(pick('Devil May Cry', 'Devil May Cry 5: Special Edition'), null);
  assert.equal(pick('Metal Gear Solid', 'Metal Gear Solid: 2'), null);
  assert.equal(pick('Micro Machines', 'Micro Machines V4'), null);
  assert.equal(pick('Doom', 'Doomsday'), null);
  assert.equal(pick('Ratchet & Clank: Size Matters', 'Ratchet & Clank'), null, 'the wanted title keeps its subtitle');
  assert.equal(pick('Mario', 'Super Mario'), null, 'extra words in front are another game');
});

test('TheGamesDB: the four newer consoles have an id, and an id already set is kept', async () => {
  assert.deepEqual(['ps5', 'switch2', 'xboxone', 'xboxseries'].map((s) => platform(s).tgdb_id), [4980, 5021, 4920, 4981]);
  const { seedPlatforms } = await import('../src/lib/platforms.js');
  db.prepare("UPDATE platforms SET tgdb_id = 123 WHERE slug = 'ps5'").run();
  seedPlatforms(db);
  assert.equal(platform('ps5').tgdb_id, 123);
  db.prepare("UPDATE platforms SET tgdb_id = 4980 WHERE slug = 'ps5'").run();
});

test('TheGamesDB: a lookup is limited to the console, refuses another console\'s hit and an unrelated title, and stops after two misses', async () => {
  asked = [];
  reply = (url) => (url.includes('ByGameName') ? games({ id: 1, game_title: 'Wheel of Fortune', platform: 4980 }, { id: 2, game_title: 'Test Game: Deluxe - Extra (EU)', platform: 4971 }) : {});
  const got = await providers.thegamesdb.lookup({ title: 'Test Game: The Long Subtitle (USA)', platform: platform('ps5') });
  assert.equal(got, null);
  const searches = asked.filter((a) => a.url.includes('ByGameName'));
  assert.ok(searches.every((a) => /filter(%5B|\[)platform(%5D|\])=4980/.test(a.url)));
  assert.equal(searches.length, 2, 'no more of the allowance is spent');
  reply = (url) => (url.includes('ByGameName') ? games({ id: 3, game_title: 'Astro Bot', platform: 4971 }) : {});
  assert.equal(await providers.thegamesdb.lookup({ title: 'Astro Bot', platform: platform('ps5') }), null, 'the right name on the wrong console');
});

test('TheGamesDB: genre and publisher numbers become names, asked for once; a number with no name is left out', async () => {
  asked = [];
  reply = (url) => {
    if (url.includes('/Genres?')) return { data: { genres: { 1: { id: 1, name: 'Action' }, 2: { id: 2, name: 'Adventure' }, 4: { id: 4, name: 'Role-Playing' } } } };
    if (url.includes('/Publishers/ByPublisherID')) return { data: { publishers: { 7: { id: 7, name: 'Sega' } } } };
    return games({ id: 1, game_title: 'Named', platform: 4919, genres: [1, 2, 99], publishers: [7] }, { id: 2, game_title: 'Nameless', platform: 4919, genres: [99], publishers: [8] });
  };
  const first = await providers.thegamesdb.search('Named', platform('ps4'));
  assert.deepEqual(first.items.map((i) => [i.genre, i.publisher]), [['Action, Adventure', 'Sega'], [null, null]]);
  await providers.thegamesdb.search('Named again', platform('ps4'));
  assert.equal(asked.filter((a) => a.url.includes('/Genres?')).length, 1);
  assert.equal(asked.filter((a) => a.url.includes('/Publishers/')).length, 1);
});

test('saved numbers are replaced only where the details came from TheGamesDB; text is never touched', async () => {
  const add = (title, genre, publisher, source) => Number(db.prepare("INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key, genre, publisher, meta_source) VALUES (?, 'ps4', ?, ?, ?, ?, ?, ?)").run(adminId, title, title, title, genre, publisher, source).lastInsertRowid);
  const a = add('r-a', '1, 4', '7', 'thegamesdb');
  const b = add('r-b', '1, 2', '7', 'manual');
  const c = add('r-c', 'Action, Puzzle', '505 Games', 'thegamesdb');
  const d = add('r-d', '99', null, 'thegamesdb (cover: steamgriddb)');
  db.prepare("INSERT INTO digital_details (store, app_id, json, found) VALUES ('playstation', 'r-e', ?, 1)").run(JSON.stringify({ source: 'thegamesdb', genres: ['1', '2'], publishers: ['7'], description: 'x' }));
  assert.equal(await names.repairNumberNames(null) >= 3, true, 'from the names already kept');
  const row = (id) => db.prepare('SELECT genre, publisher FROM physical_games WHERE id = ?').get(id);
  assert.deepEqual(row(a), { genre: 'Action, Role-Playing', publisher: 'Sega' });
  assert.deepEqual(row(b), { genre: '1, 2', publisher: '7' });
  assert.deepEqual(row(c), { genre: 'Action, Puzzle', publisher: '505 Games' });
  assert.deepEqual(row(d), { genre: null, publisher: null });
  const j = JSON.parse(db.prepare("SELECT json FROM digital_details WHERE app_id = 'r-e'").get().json);
  assert.deepEqual([j.genres, j.publishers, j.description], [['Action', 'Adventure'], ['Sega'], 'x']);
});

test('saved numbers stay as they are while TheGamesDB gives no answer', async () => {
  const id = Number(db.prepare("INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key, publisher, meta_source) VALUES (?, 'ps4', 'r-f', 'r-f', 'r-f', '4321', 'thegamesdb')").run(adminId).lastInsertRowid);
  await names.repairNumberNames(async () => ({ error: 'HTTP 429' }));
  assert.equal(db.prepare('SELECT publisher FROM physical_games WHERE id = ?').get(id).publisher, '4321');
});

test('IGDB: Switch 2 is asked for by name and searches are held to it; with no answer it is not matched by itself', async () => {
  asked = [];
  reply = (url) => (url.endsWith('/platforms') ? [] : []);
  assert.equal(await providers.igdb.lookup({ title: 'Anything', platform: platform('switch2') }), null);
  assert.equal(asked.filter((a) => a.url.endsWith('/games')).length, 0, 'no search that could not be held to the console');
  asked = [];
  reply = (url) => (url.endsWith('/platforms') ? [{ id: 777 }] : [{ id: 1, name: 'Something Else Entirely' }]);
  assert.equal(await providers.igdb.lookup({ title: 'Mario Kart World', platform: platform('switch2') }), null);
  assert.ok(asked.some((a) => a.url.endsWith('/platforms') && a.body.includes('where name = "Nintendo Switch 2"')));
  assert.ok(asked.filter((a) => a.url.endsWith('/games')).every((a) => a.body.includes('where platforms = (777)')));
});

test('Look up again takes away a wrong shared cover, and leaves a cover the person chose', async () => {
  const consoles = await import('../src/lib/consoles.js');
  db.prepare("INSERT INTO digital_games (user_id, store, app_id, name, platform) VALUES (?, 'playstation', 'unlisted-game-ps5', 'Unlisted Game', 'ps5')").run(adminId);
  const wrong = path.join(TMP, 'wrong.jpg'), mine = path.join(TMP, 'mine.jpg');
  fs.writeFileSync(wrong, 'x'); fs.writeFileSync(mine, 'y');
  db.prepare("INSERT INTO digital_details (store, app_id, json, found, cover_path) VALUES ('playstation', 'unlisted-game-ps5', ?, 1, ?)").run(JSON.stringify({ name: 'Wheel of Fortune', source: 'thegamesdb' }), wrong);
  // an answer cached by the earlier, unchecked matching is not used again
  db.prepare("INSERT INTO metadata_cache (key, provider, payload, fetched_at) VALUES ('thegamesdb:ps5:unlisted game', 'thegamesdb', ?, datetime('now'))").run(JSON.stringify({ title: 'Wheel of Fortune', cover_url: 'https://art.invalid/w.jpg', source: 'thegamesdb' }));
  reply = (url) => (url.includes('ByGameName') ? games({ id: 1, game_title: 'Wheel of Fortune', platform: 4980 }) : url.endsWith('/games') ? [{ id: 1, name: 'Wheel of Fortune' }] : {});
  assert.equal(consoles.consoleCoverPath('playstation', 'unlisted-game-ps5', adminId), wrong);
  await consoles.lookupConsoleAgain(adminId, 'playstation', 'unlisted-game-ps5');
  assert.equal(consoles.consoleCoverPath('playstation', 'unlisted-game-ps5', adminId), null);
  db.prepare("INSERT INTO digital_user_meta (user_id, store, app_id, json, cover_path) VALUES (?, 'playstation', 'unlisted-game-ps5', '{}', ?)").run(adminId, mine);
  await consoles.lookupConsoleAgain(adminId, 'playstation', 'unlisted-game-ps5');
  assert.equal(consoles.consoleCoverPath('playstation', 'unlisted-game-ps5', adminId), mine);
});

test('Identify still shows loose results', async () => {
  reply = (url) => (url.includes('ByGameName') ? games({ id: 1, game_title: 'Wheel of Fortune', platform: 4980 }) : {});
  assert.equal((await providers.thegamesdb.search('Test Game', platform('ps5'))).items.length, 1);
});
