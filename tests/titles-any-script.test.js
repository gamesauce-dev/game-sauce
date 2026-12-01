// Digital and Physical: titles in any script, and games saved before ids and title matching could read them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-titles-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'tadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 't-admin-password-1';

let db, con, phys, ids, users = 0;
before(async () => {
  const { prepareApp } = await import('../src/app.js');
  await prepareApp();
  db = (await import('../src/db.js')).default;
  con = await import('../src/lib/consoles.js');
  phys = await import('../src/lib/physical.js');
  ids = await import('../src/lib/titleid.js');
});
after(() => { try { db?.close(); } catch { /* shared */ } try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ } });

/** A person of their own for each test, so no test sees another's games. */
const person = () => Number(db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, 'x', 'user')").run(`titles${++users}`).lastInsertRowid);
const digital = (uid) => db.prepare('SELECT store, app_id, name, platform FROM digital_games WHERE user_id = ? ORDER BY id').all(uid);
const shelf = (uid) => db.prepare('SELECT id, title, notes, dedupe_key, digital_app_id FROM physical_games WHERE user_id = ? ORDER BY id').all(uid);
const status = (n) => (err) => err.status === n;
/** A Digital game as an earlier version saved it. */
const saved = (uid, appId, name, platform = 'ps5', store = 'playstation') => db.prepare('INSERT INTO digital_games (user_id, store, app_id, name, platform) VALUES (?, ?, ?, ?, ?)').run(uid, store, appId, name, platform);
const csv = (rows, head = 'Platform,Game Title') => [head, ...rows].join('\n') + '\n';

test('plain Latin titles get the ids they always got', () => {
  for (const [title, id] of [['Ratchet & Clank: Rift Apart', 'ratchet-and-clank-rift-apart'], ['Pokémon', 'pokemon'], ['Ōkami', 'okami'], ["Baldur's Gate 3", 'baldur-s-gate-3'],
    ['Baldur´s Gate', 'baldur-s-gate'], ['  NieR:Automata™ ', 'nier-automata'], ['Heart ❤️ Beat', 'heart-beat'], ['İnside', 'inside'], ['1942', '1942'], ['ＦＩＮＡＬ　ＦＡＮＴＡＳＹ', 'final-fantasy']]) {
    assert.equal(ids.appIdFor(title), id, title);
  }
});

test('titles in any script have an id of their own, and only titles with no letter or number have none', () => {
  const titles = ['ゼルダの伝説', 'メトロイド', '塞尔达传说', 'Тетрис', '젤다의 전설', 'ポケモン Red', 'デジモン Red', 'Red', 'ドラゴンクエスト 2', 'ファイナルファンタジー 2', '2',
    'カメ', 'ガメ', 'Мои', 'Мой', 'Все', 'Всё', 'Æon Flux', 'on flux', 'Straße', 'Stra e', 'A'.repeat(130) + ' one', 'A'.repeat(130) + ' two'];
  const made = titles.map(ids.appIdFor);
  assert.equal(new Set(made).size, titles.length, made.join(' '));
  for (const id of made) assert.match(id, /^[a-z0-9~-]{1,120}$/);
  assert.equal(ids.appIdFor('ゼルダの伝説'), ids.appIdFor(' ゼルダの伝説！ '), 'the same title, the same id');
  assert.equal(ids.appIdFor('ﾎﾟｹﾓﾝ'), ids.appIdFor('ポケモン'), 'half-width and full-width kana are one title');
  for (const t of ['', '   ', '！！！', '???', '🎮', '❤️']) assert.equal(ids.appIdFor(t), '', JSON.stringify(t));
});

test('Digital: titles in any script are added, told apart and refused only when they are the same', () => {
  const uid = person();
  for (const title of ['ゼルダの伝説', 'メトロイド', 'ポケモン Red', 'デジモン Red', 'Red']) con.addConsoleGame(uid, { platform: 'ps5', title });
  assert.equal(digital(uid).length, 5);
  assert.throws(() => con.addConsoleGame(uid, { platform: 'ps5', title: 'ポケモン  RED' }), status(409));
  assert.throws(() => con.addConsoleGame(uid, { platform: 'ps5', title: '！！！' }), status(400));
  const other = person();
  assert.equal(con.addConsoleGame(other, { platform: 'ps5', title: 'ゼルダの伝説' }).app_id, digital(uid)[0].app_id, 'looked-up details are shared by id');
});

test('Digital: a game saved under an older id keeps it, and a title that only shared the id is another game', () => {
  const uid = person();
  saved(uid, 'red-ps5', 'ポケモン Red'); saved(uid, 'on-flux-ps5', 'Æon Flux');
  assert.throws(() => con.addConsoleGame(uid, { platform: 'ps5', title: 'ポケモン Red' }), status(409));
  const dlc = con.addConsoleGame(uid, { platform: 'ps5', title: 'Æon Flux', dlc_title: 'Season Pass' });
  assert.equal(dlc.app_id, 'on-flux-ps5');
  assert.equal(dlc.game_added, false);
  const red = con.addConsoleGame(uid, { platform: 'ps5', title: 'Red' });
  assert.notEqual(red.app_id, 'red-ps5');
  const digimon = con.addConsoleGame(uid, { platform: 'ps5', title: 'デジモン Red' });
  assert.deepEqual(digital(uid).map((g) => [g.app_id, g.name]), [['red-ps5', 'ポケモン Red'], ['on-flux-ps5', 'Æon Flux'], [red.app_id, 'Red'], [digimon.app_id, 'デジモン Red']]);
});

test('Digital: an old file imported again neither adds nor merges, then new rows in any script are separate games', () => {
  const uid = person();
  saved(uid, 'red-ps5', 'ポケモン Red'); saved(uid, 'on-flux-ps5', 'Æon Flux'); saved(uid, 'halo', 'Halo', null, 'xbox');
  const old = csv(['PS5,ポケモン Red', 'PS5,Æon Flux', 'Xbox One,Halo']);
  const again = con.importConsoleCsv(uid, old, { apply: true });
  assert.deepEqual([again.added, again.differing, again.removed], [0, 0, 0]);
  assert.deepEqual(digital(uid).map((g) => g.app_id), ['red-ps5', 'on-flux-ps5', 'halo']);
  const more = csv(['PS5,デジモン Red', 'PS5,Red', 'PS5,モンスター 2', 'PS5,ドラゴン 2', 'PS5,塞尔达传说', 'PS5,ポケモン Red']);
  const first = con.importConsoleCsv(uid, more, { apply: true, overwrite: true });
  assert.deepEqual([first.added, first.differing, first.duplicates, first.skipped], [5, 0, 0, 0]);
  assert.equal(digital(uid).find((g) => g.app_id === 'red-ps5').name, 'ポケモン Red', 'not renamed by a row about another game');
  const second = con.importConsoleCsv(uid, more, { apply: true, overwrite: true });
  assert.deepEqual([second.added, second.differing], [0, 0]);
  assert.equal(digital(uid).length, 8);
});

test('Digital: the same new file gives the same games whatever order its rows are in', () => {
  for (const rows of [['PS5,Red', 'PS5,ポケモン Red'], ['PS5,ポケモン Red', 'PS5,Red']]) {
    const uid = person();
    saved(uid, 'red-ps5', 'ポケモン Red');
    const r = con.importConsoleCsv(uid, csv(rows), { apply: true, overwrite: true });
    assert.deepEqual([r.added, r.differing], [1, 0]);
    assert.deepEqual(digital(uid).map((g) => g.name).sort(), ['Red', 'ポケモン Red']);
    assert.equal(digital(uid).find((g) => g.name === 'ポケモン Red').app_id, 'red-ps5');
  }
});

test('Digital: removing what a file leaves out keeps games saved under older ids', () => {
  const uid = person();
  saved(uid, 'red-ps5', 'ポケモン Red'); saved(uid, 'gone-ps5', 'Gone');
  const r = con.importConsoleCsv(uid, csv(['PS5,ポケモン Red']), { apply: true, replace: true });
  assert.equal(r.removed, 1);
  assert.deepEqual(digital(uid).map((g) => g.app_id), ['red-ps5']);
});

test('Digital: a game whose name changed without its id is still found, and a row with its old title is added beside it', () => {
  const uid = person();
  saved(uid, 'old-name-ps5', 'New Name');
  assert.throws(() => con.addConsoleGame(uid, { platform: 'ps5', title: 'Old Name' }), status(409), 'as before');
  const one = con.importConsoleCsv(uid, csv(['PS5,Old Name']), {});
  assert.deepEqual([one.added, one.differing], [0, 1], 'as before: a difference in the title');
  const both = con.importConsoleCsv(uid, csv(['PS5,Old Name', 'PS5,New Name']), { apply: true, overwrite: true });
  assert.deepEqual([both.added, both.differing], [1, 0]);
  assert.equal(digital(uid).find((g) => g.app_id === 'old-name-ps5').name, 'New Name');
});

test('Digital: renaming moves a game only when the title or console changes', () => {
  const uid = person();
  saved(uid, 'red-ps5', 'ポケモン Red');
  db.prepare("INSERT INTO digital_purchases (user_id, store, app_id, bought_from) VALUES (?, 'playstation', 'red-ps5', 'Shop')").run(uid);
  const boughtAt = () => db.prepare('SELECT app_id FROM digital_purchases WHERE user_id = ?').all(uid).map((p) => p.app_id);
  assert.equal(con.renameConsoleGame(uid, 'playstation', 'red-ps5', { name: 'ポケモン Red', platform: 'ps5' }).app_id, 'red-ps5');
  assert.equal(con.renameConsoleGame(uid, 'playstation', 'red-ps5', { name: 'ポケモン RED!' }).app_id, 'red-ps5');
  const red = con.addConsoleGame(uid, { platform: 'ps5', title: 'Red' });
  assert.throws(() => con.renameConsoleGame(uid, 'playstation', red.app_id, { name: 'ポケモン Red' }), status(409));
  const moved = con.renameConsoleGame(uid, 'playstation', 'red-ps5', { name: 'デジモン Red' });
  assert.equal(moved.app_id, ids.appIdFor('デジモン Red') + '-ps5');
  assert.deepEqual(boughtAt(), [moved.app_id], 'what was recorded moves with the game');
  assert.equal(con.renameConsoleGame(uid, 'playstation', moved.app_id, { platform: 'ps4' }).app_id, ids.appIdFor('デジモン Red') + '-ps4');
  assert.throws(() => con.renameConsoleGame(uid, 'playstation', red.app_id, { name: '！！！' }), status(400));
});

test('Physical: titles in any script are added, edited and searched', () => {
  const uid = person();
  const zelda = phys.addPhysical(uid, { platform: 'PS2', title: 'ゼルダの伝説' });
  for (const title of ['ポケモン Red', 'デジモン Red', '塞尔达传说']) phys.addPhysical(uid, { platform: 'PS2', title });
  assert.throws(() => phys.addPhysical(uid, { platform: 'PS2', title: 'ゼルダの伝説' }), status(409));
  assert.throws(() => phys.addPhysical(uid, { platform: 'PS2', title: '！！！' }), status(400));
  assert.equal(phys.updatePhysical(uid, zelda.id, { title: 'メトロイド' }).title, 'メトロイド');
  assert.throws(() => phys.updatePhysical(uid, zelda.id, { title: '！！！' }), status(400));
  const found = (q) => phys.listPhysical(uid, { q }).items.map((g) => g.title).sort();
  assert.deepEqual(found('メトロイド'), ['メトロイド']);
  assert.deepEqual(found('传说'), ['塞尔达传说']);
  assert.deepEqual(found('ポケモン red'), ['ポケモン Red']);
  assert.equal(found('見つからない').length, 0);
  assert.equal(found('!!').length, 4, 'punctuation alone filters nothing, as before');
});

test('Physical: a file never pairs a row with a different game, and importing it again changes nothing', () => {
  const uid = person();
  const old = db.prepare('INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key) VALUES (?, ?, ?, ?, ?)');
  old.run(uid, 'ps2', 'ポケモン Red', 'red', 'red|');   // as an earlier version saved it
  const file = csv(['PS2,デジモン Red,b', 'PS2,Red,c', 'PS2,塞尔达传说,d', 'PS2,ゼルダの伝説,e'], 'Platform,Game Title,Notes');
  const first = phys.importPhysicalCsv(uid, file, { apply: true, overwrite: true });
  assert.deepEqual([first.added, first.updated, first.differing, first.skipped, first.identical], [4, 0, 0, 0, 0]);
  const second = phys.importPhysicalCsv(uid, file, { apply: true, overwrite: true });
  assert.deepEqual([second.added, second.unchanged], [0, 4]);
  assert.deepEqual(shelf(uid).map((g) => g.title), ['ポケモン Red', 'デジモン Red', 'Red', '塞尔达传说', 'ゼルダの伝説']);
  assert.equal(shelf(uid)[0].dedupe_key, 'red|', 'a saved key is left alone');
  const own = phys.importPhysicalCsv(uid, csv(['PS2,ポケモン Red,a'], 'Platform,Game Title,Notes'), { apply: true });
  assert.deepEqual([own.added, own.updated], [0, 1]);
  assert.equal(shelf(uid)[0].notes, 'a');
});

test('Physical: an Xbox disc takes its own Digital counterpart, never one for another game', () => {
  const uid = person();
  saved(uid, 'red-xone', 'ポケモン Red', 'xone', 'xbox');
  const digimon = phys.addPhysical(uid, { platform: 'xboxone', title: 'デジモン Red', digital: true });
  const pokemon = phys.addPhysical(uid, { platform: 'xboxone', title: 'ポケモン Red', digital: true });
  const link = (id) => shelf(uid).find((g) => g.id === id).digital_app_id;
  assert.equal(link(pokemon.id), 'red-xone');
  assert.equal(link(digimon.id), ids.appIdFor('デジモン Red') + '-xone');
  assert.equal(digital(uid).length, 2);
});
