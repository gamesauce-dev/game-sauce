// Collector cataloguing: purchase details and DLC in Digital, copies in Physical, the CSV imports' safety rules, dates, and the Country setting.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-collector-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'koladmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'k-admin-password-1';

let server, base, adminTok, annTok, adminId, db, consoles, phys, dates, migrations;
const call = async (p, { method = 'GET', body, token = adminTok } = {}) => {
  const res = await fetch(base + p, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const digital = (csv, extra = {}) => call('/api/digital/consoles/import', { method: 'POST', body: { csv, ...extra } });
const shelf = (csv, extra = {}) => call('/api/physical/import', { method: 'POST', body: { csv, ...extra } });
const mine = async (platform) => (await call(`/api/physical/games?platforms=${platform}&hidden=show`)).body.items;
const game = async (store, id) => (await call(`/api/digital/games/${store}/${id}`)).body;

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  consoles = await import('../src/lib/consoles.js');
  phys = await import('../src/lib/physical.js');
  dates = await import('../src/lib/csvimport.js');
  migrations = await import('../src/migrations.js');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  adminTok = await login('koladmin', 'k-admin-password-1');
  await call('/api/auth/users', { method: 'POST', body: { username: 'kann', password: 'kann-password-12', role: 'user' } });
  annTok = await login('kann', 'kann-password-12');
  adminId = db.prepare("SELECT id FROM users WHERE username = 'koladmin'").get().id;
});
after(async () => {
  await consoles.detailsJobIdle(); await phys.matchJobIdle();
  await new Promise((r) => server.close(r));
  try { db.close(); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
});

/* ───────── dates ───────── */

test('dates: a number over 12 shows which way round a file is; otherwise the person says, and month-first is never assumed', () => {
  const cells = (...t) => t.map((text, i) => ({ line: i + 2, text }));
  assert.equal(dates.analyseDates(cells('03/04/2024', '25/04/2024')).order, 'dmy');
  assert.equal(dates.analyseDates(cells('03/04/2024', '04/25/2024')).order, 'mdy');
  const unsure = dates.analyseDates(cells('03/04/2024'));
  assert.equal(unsure.unsure, true); assert.equal(unsure.order, null); assert.equal(unsure.must_choose, true);
  assert.deepEqual(unsure.examples, [{ text: '03/04/2024', dmy: '2024-04-03', mdy: '2024-03-04' }]);
  assert.equal(dates.analyseDates(cells('03/04/2024'), 'dmy').must_choose, false);
  const mixed = dates.analyseDates(cells('25/04/2024', '04/25/2024'));
  assert.equal(mixed.mixed, true); assert.equal(mixed.must_choose, true); assert.deepEqual([mixed.dmy_lines, mixed.mdy_lines], [[2], [3]]);
  const iso = dates.analyseDates(cells('2024-04-03', ''));
  assert.equal(iso.present, false); assert.equal(iso.must_choose, false);
  assert.equal(dates.analyseDates(cells('05/05/2024')).must_choose, false, 'the same day either way');
  assert.equal(dates.readDate('31.12.2023', 'dmy'), '2023-12-31'); assert.equal(dates.readDate('31/02/2023', 'dmy'), null); assert.equal(dates.readDate('3/4/24', 'dmy'), null, 'a four-digit year is needed');
});

test('dates: an import that could be read either way saves nothing until the person says which', async () => {
  const csv = 'Platform,Game Title,Purchase Date\nPS2,Date Game,03/04/2024\n';
  const pre = (await shelf(csv)).body;
  assert.equal(pre.dates.must_choose, true); assert.equal(pre.problems_total, 0, 'waiting for the choice is not a problem with the row');
  const refused = await shelf(csv, { apply: true });
  assert.equal(refused.status, 409); assert.equal((await mine('ps2')).length, 0);
  assert.equal((await shelf(csv, { apply: true, date_order: 'dmy' })).status, 200);
  assert.equal((await mine('ps2')).find((g) => g.title === 'Date Game').bought_on, '2024-04-03');
});

/* ───────── Country ───────── */

test('Country: the admin saves what they choose; members read it but cannot change it; an existing classification is left alone', async () => {
  const first = (await call('/api/locale')).body;
  assert.equal(first.country, null); assert.equal(first.currency, null); assert.equal(first.system, 'acb'); assert.equal(first.ask, true, 'a new install is asked once');
  assert.equal((await call('/api/locale', { method: 'PUT', body: { country: 'AU' }, token: annTok })).status, 403);
  assert.equal((await call('/api/locale', { method: 'PUT', body: { country: 'XX' } })).status, 400);
  assert.equal((await call('/api/locale', { method: 'PUT', body: { country: 'US', currency: 'nope' } })).status, 400);
  assert.equal((await call('/api/locale')).body.country, null, 'nothing is saved when part of it is refused');
  await call('/api/locale', { method: 'PUT', body: { country: 'US', currency: 'USD' } });
  const now = (await call('/api/locale')).body;
  assert.deepEqual([now.country, now.currency, now.date_order, now.system, now.ask], ['US', 'USD', null, 'acb', false], 'only what was sent changes');
  const member = (await call('/api/locale', { token: annTok })).body;
  assert.equal(member.currency, 'USD'); assert.equal(member.countries, undefined);
  await call('/api/locale', { method: 'PUT', body: { country: 'AU', currency: 'AUD', date_order: 'dmy' } });
  const priced = (await call('/api/physical/games', { method: 'POST', body: { platform: 'snes', title: 'Currency Test', price_paid: 5 } })).body;
  assert.equal(priced.price_currency, 'AUD', 'the system currency, with no personal one saved');
  await call('/api/locale', { method: 'PUT', body: { currency: 'JPY' } });
  assert.equal((await call(`/api/physical/games/${priced.id}`)).body.price_currency, 'AUD', 'a saved price is never converted');
  await call('/api/locale', { method: 'PUT', body: { currency: 'AUD' } });
});

/* ───────── Digital ───────── */

const DIGITAL = 'Platform,Game Title,DLC Title,Purchase Price,Currency,Purchase Date,Purchase Source\n'
  + 'PS5,Elden Ring,,89.95,AUD,2024-02-01,PS Store\n'
  + 'PS5,Elden Ring,Shadow of the Erdtree,59.95,AUD,2024-06-21,PS Store\n'
  + 'PS5,Elden Ring,Costume Pack,5,AUD,,Gift\n'
  + 'PS Vita,Gravity Rush,,,,,\n'
  + 'PSP,Daxter,,,,,\n';

test('Digital CSV: DLC rows are all kept inside their game, and the game is one tile', async () => {
  const pre = (await digital(DIGITAL)).body;
  assert.equal(pre.games, 3); assert.equal(pre.dlc, 2); assert.equal(pre.dlc_added, 2); assert.equal(pre.duplicates, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM digital_dlc').get().n, 0, 'a preview saves nothing');
  await digital(DIGITAL, { apply: true });
  const list = (await call('/api/digital/games?store=playstation')).body.items;
  assert.deepEqual(list.map((g) => g.name).sort(), ['Daxter', 'Elden Ring', 'Gravity Rush']);
  const g = await game('playstation', 'elden-ring-ps5');
  assert.deepEqual([g.purchase.price_paid, g.purchase.price_currency, g.purchase.bought_on, g.purchase.bought_from], [89.95, 'AUD', '2024-02-01', 'PS Store']);
  assert.deepEqual(g.dlc.map((d) => [d.title, d.price_paid]), [['Costume Pack', 5], ['Shadow of the Erdtree', 59.95]]);
  const again = (await digital(DIGITAL, { apply: true })).body;
  assert.deepEqual([again.added, again.dlc_added, again.updated, again.unchanged, again.differing], [0, 0, 0, 3, 0], 'the same file again changes nothing');
});

test('Digital CSV: rows that disagree about the same thing are reported by line, and the first is used', async () => {
  const r = (await digital('Platform,Game Title,DLC Title,Purchase Price,Currency\nXbox One,Twice,Pack,1,AUD\nXbox One,Twice,Pack,2,AUD\n')).body;
  assert.equal(r.dlc, 1);
  assert.ok(r.problems.some((p) => p.line === 3 && /differs from line 2/.test(p.reason)));
});

test('Digital CSV: a saved value is only replaced when asked; empty cells clear nothing', async () => {
  const csv = 'Platform,Game Title,DLC Title,Purchase Price,Currency,Purchase Source\nPS5,Elden Ring,,10,AUD,\nPS5,Elden Ring,Costume Pack,9,AUD,\n';
  const pre = (await digital(csv, { apply: true })).body;
  assert.equal(pre.updated, 0); assert.equal(pre.changes_total, 2);
  assert.ok(pre.changes.some((c) => c.dlc === 'Costume Pack' && c.from === 'AUD 5' && c.to === 'AUD 9'));
  assert.equal((await game('playstation', 'elden-ring-ps5')).purchase.price_paid, 89.95);
  await digital(csv, { apply: true, overwrite: true });
  const g = await game('playstation', 'elden-ring-ps5');
  assert.equal(g.purchase.price_paid, 10); assert.equal(g.purchase.bought_from, 'PS Store', 'the empty cell cleared nothing');
  assert.equal(g.dlc.find((d) => d.title === 'Costume Pack').price_paid, 9); assert.equal(g.dlc.length, 2, 'a DLC the file does not list stays');
});

test('Digital CSV: removing goes by console, says what each game holds, and needs a second confirmation', async () => {
  await digital('Platform,Game Title\nPS4,Keep Me\nPS5,Plain One\n', { apply: true });
  const onlyPs5 = 'Platform,Game Title\nPS5,Plain One\n';
  const pre = (await digital(onlyPs5, { replace: true })).body;
  assert.deepEqual(pre.removals.map((x) => x.title), ['Elden Ring'], 'a file of PS5 games leaves the PS4, Vita and PSP games alone');
  assert.deepEqual(pre.removals[0].holds, ['purchase details', 'DLC']); assert.equal(pre.needs_confirm, true);
  assert.equal((await digital(onlyPs5, { replace: true, apply: true })).status, 409);
  assert.equal((await game('playstation', 'elden-ring-ps5')).dlc.length, 2, 'nothing was removed');
  assert.equal((await digital(onlyPs5, { replace: true, apply: true, confirm_removals: true })).body.removed, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM digital_dlc WHERE app_id = 'elden-ring-ps5'").get().n, 0);
});

test('Digital by hand: a DLC title adds the DLC to a listed game, or adds the game with it', async () => {
  const a = await call('/api/digital/games', { method: 'POST', body: { platform: 'ps5', title: 'Hand Game', dlc_title: 'First DLC', price_paid: 4, price_currency: 'AUD' } });
  assert.deepEqual([a.status, a.body.game_added, a.body.dlc_added], [201, true, true]);
  let g = await game('playstation', 'hand-game-ps5');
  assert.equal(g.purchase.price_paid, null, 'what was paid belongs to the DLC'); assert.equal(g.dlc[0].price_paid, 4);
  const b = await call('/api/digital/games', { method: 'POST', body: { platform: 'ps5', title: 'Hand Game', dlc_title: 'Second DLC' } });
  assert.deepEqual([b.status, b.body.game_added], [201, false]);
  assert.equal((await call('/api/digital/games', { method: 'POST', body: { platform: 'ps5', title: 'Hand Game', dlc_title: 'second dlc' } })).status, 409);
  assert.equal((await call('/api/digital/games', { method: 'POST', body: { platform: 'ps5', title: 'Hand Game' } })).status, 409);
  assert.equal((await call('/api/digital/games', { method: 'POST', body: { platform: 'ps5', title: 'Never Added', price_paid: 'x' } })).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM digital_games WHERE name = 'Never Added'").get().n, 0, 'refused before anything is saved');

  const url = '/api/digital/games/playstation/hand-game-ps5';
  await call(`${url}/purchase`, { method: 'PUT', body: { price_paid: 20, price_currency: 'AUD', bought_from: 'Sale' } });
  const id = (await game('playstation', 'hand-game-ps5')).dlc.find((d) => d.title === 'First DLC').id;
  await call(`${url}/dlc/${id}`, { method: 'PATCH', body: { title: 'First DLC (renamed)', price_paid: '' } });
  assert.equal((await call(`${url}/dlc/${id}`, { method: 'DELETE', token: annTok })).status, 404, 'another person cannot touch it');
  const moved = (await call(url, { method: 'PATCH', body: { name: 'Hand Game Renamed' } })).body;
  g = await game('playstation', moved.app_id);
  assert.equal(g.purchase.price_paid, 20, 'a rename keeps what was paid'); assert.equal(g.dlc.length, 2, 'and the DLC');
  assert.ok((await call('/api/digital/sources')).body.sources.includes('Sale'));
  assert.ok(!(await call('/api/physical/sellers')).body.sellers.includes('Sale'), 'each library keeps its own list of purchase sources');
});

test('Steam: purchase details and DLC survive a refresh and disconnecting, and go with the account', async () => {
  const add = () => db.prepare("INSERT INTO digital_games (user_id, store, app_id, name) VALUES (?, 'steam', '620', 'Portal 2')").run(adminId);
  add();
  assert.equal((await call('/api/digital/games/steam/620/purchase', { method: 'PUT', body: { price_paid: 3, price_currency: 'AUD' } })).status, 200);
  assert.equal((await call('/api/digital/games/steam/620/dlc', { method: 'POST', body: { title: 'Soundtrack' } })).status, 200);
  db.prepare("DELETE FROM digital_games WHERE user_id = ? AND store = 'steam'").run(adminId);   // what a refresh does first
  await call('/api/digital/steam', { method: 'DELETE' });
  add();
  assert.equal(db.prepare("SELECT price_paid FROM digital_purchases WHERE store = 'steam' AND app_id = '620'").get().price_paid, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM digital_dlc WHERE store = 'steam'").get().n, 1);
});

/* ───────── Physical ───────── */

const SHELF = 'Platform,Game Title,Edition,Region,Catalog Number,Medium,Completeness,Grading Company,Grading Score,Condition,Required Hardware,Storage Location,Purchase Price,Currency,Purchase Date,Purchase Source,Estimated Value,Value Currency\n'
  + 'N64,Copy Game,First Print,PAL,NUS-1,Cartridge,Loose,,,Sun-faded; Battery replaced,Expansion Pak,Shelf A,10,AUD,2024-01-05,Market,25,USD\n'
  + 'N64,Copy Game,Platinum,PAL,NUS-2,Cartridge,,WATA,9.4,My own words,,,,,,,,\n'
  + 'N64,Twin Copies,,PAL,,Cartridge,,,,,,,,,,,,\n'
  + 'N64,Twin Copies,,PAL,,Cartridge,,,,,,,,,,,,\n';

test('Physical CSV: every row is a copy, every field is kept, and the same file again adds nothing', async () => {
  const pre = (await shelf(SHELF)).body;
  assert.equal(pre.added, 4); assert.equal(pre.identical, 1); assert.deepEqual(pre.ignored, []);
  await shelf(SHELF, { apply: true });
  const list = await mine('n64');
  assert.equal(list.length, 4);
  const first = list.find((g) => g.catalog_number === 'NUS-1');
  assert.deepEqual([first.edition, first.region, first.medium, first.completeness, first.condition, first.required_hardware, first.storage_location, first.price_paid, first.price_currency, first.bought_on, first.bought_from, first.value_estimate, first.value_currency],
    ['First Print', 'PAL', 'Cartridge', 'Loose', 'Sun-faded; Battery replaced', 'Expansion Pak', 'Shelf A', 10, 'AUD', '2024-01-05', 'Market', 25, 'USD']);
  const graded = list.find((g) => g.catalog_number === 'NUS-2');
  assert.deepEqual([graded.completeness, graded.grading_company, graded.grading_score, graded.condition], ['Graded', 'WATA', '9.4', 'My own words']);
  const again = (await shelf(SHELF, { apply: true })).body;
  assert.deepEqual([again.added, again.updated, again.unchanged], [0, 0, 4]);
  assert.equal((await mine('n64')).length, 4);
});

test('Physical CSV: unknown list values are kept and reported; one bad cell leaves out only that cell; ignored columns are named', async () => {
  const r = (await shelf('Platform,Game Title,Region,Medium,Completeness,Purchase Price,Currency,Purchase Source,Shelf Colour\nSNES,Odd Values,Asia,Laserdisc,Mostly,abc,AUD,Shop,red\n', { apply: true })).body;
  assert.deepEqual(r.ignored, ['Shelf Colour']); assert.equal(r.bad_details, 1);
  assert.ok(r.problems.some((p) => /Region "Asia"/.test(p.reason)) && r.problems.some((p) => /Purchase Price "abc"/.test(p.reason)));
  const g = (await mine('snes')).find((x) => x.title === 'Odd Values');
  assert.deepEqual([g.region, g.medium, g.completeness, g.price_paid, g.bought_from], ['Asia', null, null, null, 'Shop']);
  assert.equal(g.notes, 'Medium: Laserdisc; Completeness: Mostly');
  const twice = (await shelf('Platform,Game Title,Region,Medium,Completeness,Purchase Price,Currency,Purchase Source,Shelf Colour\nSNES,Odd Values,Asia,Laserdisc,Mostly,abc,AUD,Shop,red\n', { apply: true })).body;
  assert.equal(twice.added, 0);
});

test('Physical CSV: an old file fills in a copy without adding another, and an ambiguous row is added and said so', async () => {
  await shelf('Platform,Game,Region\nGameCube,Old Style,PAL\n', { apply: true });
  const filled = (await shelf('Platform,Game,Region,Edition\nGameCube,Old Style,PAL,Platinum\n', { apply: true })).body;
  assert.deepEqual([filled.added, filled.filled], [0, 1]);
  assert.equal((await mine('gamecube'))[0].edition, 'Platinum');
  await shelf('Platform,Game,Region,Edition\nGameCube,Old Style,PAL,Platinum\nGameCube,Old Style,PAL,Steelbook\n', { apply: true });
  const vague = (await shelf('Platform,Game,Region\nGameCube,Old Style,PAL\n')).body;
  assert.deepEqual([vague.added, vague.ambiguous_total], [1, 1]);
});

test('Physical CSV: removing lists what each copy holds and needs a second confirmation', async () => {
  await shelf('Platform,Game Title,Storage Location\nSaturn,Boxed One,Attic\nSaturn,Stays,\n', { apply: true });
  const pre = (await shelf('Platform,Game Title\nSaturn,Stays\n', { replace: true })).body;
  assert.deepEqual(pre.removals.map((x) => x.title), ['Boxed One']); assert.ok(pre.removals[0].holds.includes('collector details')); assert.equal(pre.needs_confirm, true);
  assert.equal((await shelf('Platform,Game Title\nSaturn,Stays\n', { replace: true, apply: true })).status, 409);
  assert.equal((await mine('saturn')).length, 2);
  await shelf('Platform,Game Title\nSaturn,Stays\n', { replace: true, apply: true, confirm_removals: true });
  assert.deepEqual((await mine('saturn')).map((g) => g.title), ['Stays']);
});

test('Physical by hand: a second identical copy is added only when asked; editing keeps an old region and the older ticks', async () => {
  const body = { platform: 'dreamcast', title: 'Second Copy', region: 'PAL', medium: 'Disc' };
  assert.equal((await call('/api/physical/games', { method: 'POST', body })).status, 201);
  const no = await call('/api/physical/games', { method: 'POST', body });
  assert.equal(no.status, 409); assert.equal(no.body.code, 'copy_exists');
  assert.equal((await call('/api/physical/games', { method: 'POST', body: { ...body, another_copy: true } })).status, 201);
  assert.equal((await call('/api/physical/games', { method: 'POST', body: { ...body, edition: 'Steelbook' } })).status, 201, 'another edition is another copy');
  const id = (await mine('dreamcast'))[0].id;
  db.prepare("UPDATE physical_games SET region = 'JP', inc_box = 1 WHERE id = ?").run(id);
  const edited = (await call(`/api/physical/games/${id}`, { method: 'PATCH', body: { region: 'JP', completeness: 'Graded', grading_company: 'VGA', grading_score: '85' } })).body;
  assert.deepEqual([edited.region, edited.inc_box, edited.grading_company], ['JP', 1, 'VGA']);
  assert.equal((await call(`/api/physical/games/${id}`, { method: 'PATCH', body: { completeness: 'CIB' } })).body.grading_company, null);
});

test('disc to digital never deletes a Digital game with DLC or purchase details, and a second copy keeps the link', async () => {
  const add = async (title, extra = {}) => (await call('/api/physical/games', { method: 'POST', body: { platform: 'xboxone', title, digital: true, ...extra } })).body;
  const listed = (id) => Boolean(db.prepare("SELECT 1 FROM digital_games WHERE user_id = ? AND app_id = ?").get(adminId, id));
  const one = await add('Protected Disc');
  await call('/api/digital/games/xbox/protected-disc-xone/dlc', { method: 'POST', body: { title: 'Season Pass' } });
  await call(`/api/physical/games/${one.id}`, { method: 'DELETE' });
  assert.equal(listed('protected-disc-xone'), true);
  assert.equal((await game('xbox', 'protected-disc-xone')).dlc.length, 1);
  const a = await add('Two Discs'), b = await add('Two Discs', { another_copy: true });
  await call(`/api/physical/games/${a.id}`, { method: 'DELETE' });
  assert.equal(listed('two-discs-xone'), true, 'the other copy still has it');
  await call(`/api/physical/games/${b.id}`, { method: 'DELETE' });
  assert.equal(listed('two-discs-xone'), false, 'made by the shelf, nothing recorded: it goes with the last disc');
});

test('PC: one platform with Windows, Mac and Linux ticked on each game, in both libraries', async () => {
  const added = (await call('/api/digital/games', { method: 'POST', body: { platform: 'pc', title: 'Pc Game', os: ['Linux', 'Windows'] } })).body;
  assert.equal(added.app_id, 'pc-game-pc');
  assert.equal((await game('pc', 'pc-game-pc')).game.os, 'Windows; Linux');
  assert.equal((await call('/api/digital')).body.stores.find((s) => s.store === 'pc').label, 'PC');
  const r = (await digital('Platform,Game Title,Operating System\nWindows,Two Rows,\nMac,Two Rows,\nPC,Odd One,Amiga\nPS5,Not Pc,Windows\n', { apply: true })).body;
  assert.equal(r.games, 3);
  assert.equal((await game('pc', 'two-rows-pc')).game.os, 'Windows; Mac', 'rows about one game add their systems together');
  assert.ok(r.problems.some((p) => /Amiga/.test(p.reason)) && r.problems.some((p) => /only recorded for PC/.test(p.reason)));
  assert.equal((await digital('Platform,Game Title,Operating System\nPC,Pc Game,Mac\n', { apply: true })).body.differing, 1, 'a different list of systems is a difference, kept unless asked');
  assert.equal((await game('pc', 'pc-game-pc')).game.os, 'Windows; Linux');
  const moved = (await call('/api/digital/games/pc/pc-game-pc', { method: 'PATCH', body: { platform: 'ps5' } })).body;
  assert.equal((await game('playstation', moved.app_id)).game.os, null, 'another platform has no operating system');

  await shelf('Platform,Game Title,Operating System\nPC,Boxed Pc,Windows\nMac,Boxed Pc,\n', { apply: true });
  const list = await mine('pc');
  assert.deepEqual(list.map((g) => g.os).sort(), ['Mac', 'Windows'], 'copies for different systems are different copies');
  assert.equal((await shelf('Platform,Game Title,Operating System\nPC,Boxed Pc,Windows\nMac,Boxed Pc,\n', { apply: true })).body.added, 0);
  const other = (await call('/api/physical/games', { method: 'POST', body: { platform: 'ps2', title: 'No Os', os: ['Windows'] } })).body;
  assert.equal(other.os, null);
});

test('activation codes: sent only with the game that is opened, never searched, never written into an import preview', async () => {
  const g = (await call('/api/physical/games', { method: 'POST', body: { platform: 'pc', title: 'Keyed', activation_code: 'SECRET-1234-ABCD' } })).body;
  assert.equal(g.activation_code, 'SECRET-1234-ABCD');
  const listed = (await mine('pc')).find((x) => x.id === g.id);
  assert.equal(listed.activation_code, undefined); assert.equal(listed.has_activation_code, true);
  assert.equal((await call('/api/physical/games?q=SECRET-1234')).body.items.length, 0);
  assert.equal((await call(`/api/physical/games/${g.id}`, { token: annTok })).status, 404);
  const pre = (await shelf('Platform,Game Title,Activation Code\nPC,Keyed,OTHER-9999\n')).body;
  assert.equal(pre.changes_total, 1);
  assert.ok(!JSON.stringify(pre).includes('SECRET') && !JSON.stringify(pre).includes('OTHER-9999'));
  await shelf('Platform,Game Title,Activation Code\nPC,Keyed,OTHER-9999\n', { apply: true, overwrite: true });
  assert.equal((await call(`/api/physical/games/${g.id}`)).body.activation_code, 'OTHER-9999');
});

test('conditions: the grades are offered again, and a Sun-faded copy keeps its words', async () => {
  const { CONDITIONS, conditionList } = await import('../src/lib/physicalfields.js');
  assert.ok(['Mint', 'Good', 'Fair', 'Poor'].every((c) => CONDITIONS.includes(c)) && !CONDITIONS.includes('Sun-faded'));
  assert.deepEqual(conditionList('mint; sun-faded'), ['Mint', 'Sun-faded']);
});

test('screens: Sealed ticks New, the platform box can be changed, the code is hidden, and the tour asks for the country', () => {
  const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  const ui = read('public/collect.js'), combo = read('public/identify.js'), app = read('public/app.js');
  assert.ok(ui.includes("completeness.value === 'Sealed' && !fresh.checked") && ui.includes('type="password"') && ui.includes('data-reveal'));
  assert.ok(combo.includes("text.addEventListener('focus', open)") && combo.includes("text.addEventListener('blur', restore)"));
  assert.ok(app.includes("{ id: 'country', title: 'Where are you?'") && app.includes('wireCountryCard'));
});

test('upgrade: details recorded before are carried into the new fields without removing anything', async () => {
  const ins = db.prepare("INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key, condition, inc_box, inc_manual, inc_media, inc_inserts) VALUES (?, 'nes', ?, ?, ?, ?, ?, ?, ?, ?)");
  const mk = (t, c, ...inc) => Number(ins.run(adminId, t, t, t, c, ...inc).lastInsertRowid);
  const ids = [mk('up-a', 'sealed', 1, 1, 1, null), mk('up-b', 'good', 1, 1, 1, 1), mk('up-c', 'mint', 0, 0, 1, null), mk('up-d', 'poor', 1, 0, 1, null), mk('up-e', null, null, null, null, null)];
  migrations.carryCollectorDetails();
  const rows = ids.map((id) => db.prepare('SELECT condition, completeness, inc_box FROM physical_games WHERE id = ?').get(id));
  assert.deepEqual(rows.map((r) => [r.condition, r.completeness]), [['Sealed', 'Sealed'], ['Good', 'CIB'], ['Mint', 'Loose'], ['Poor', null], [null, null]]);
  assert.equal(rows[0].inc_box, 1, 'the ticks stay');
});

test('a file with a Library column: problems are numbered by the lines of the person\'s own file', async () => {
  const { splitByLibrary, ownLines } = await import('../public/csvsplit.js');
  const split = splitByLibrary('Library,Platform,Game Title\nPhysical,PS2,A\nDigital,PS5,B\nPhysical,PS2,C\nDigital,PS5,D\n');
  assert.deepEqual(split.lines, { digital: [3, 5], physical: [2, 4] });
  const r = ownLines({ problems: [{ line: 3, reason: 'Purchase Price differs from line 2, which is about the same thing: line 2 was used.' }], changes: [{ line: 2 }], dates: { dmy_lines: [3], mdy_lines: [] } }, split.lines.digital);
  assert.equal(r.problems[0].line, 5); assert.match(r.problems[0].reason, /from line 3, which is about the same thing: line 3 was used/);
  assert.equal(r.changes[0].line, 3); assert.deepEqual(r.dates.dmy_lines, [5]);
});

test('screens: the wording, the column guide, blank CSV files and the new fields', () => {
  const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  const html = read('public/index.html'), app = read('public/app.js'), dg = read('public/digital.js'), ph = read('public/physical.js'), ui = read('public/collect.js');
  assert.ok(html.includes('<b>Digital</b> (games you own as downloads)')); assert.ok(!html.includes('console games you own'));
  for (const id of ['dgc-overwrite', 'mod-country', 'country-body']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.includes('What it does not do') && html.includes('data-csv-template="digital"') && html.includes('data-csv-template="physical"'));
  assert.ok(app.includes('confirm_removals: confirmed') && app.includes('initCountryPanel') && app.includes('mountCountryCard') && !app.includes('askForCountry'));
  assert.ok(dg.includes('mountRecord(') && dg.includes("${label('DLC Title')}<input name=\"dlc_title\""));
  assert.ok(ph.includes('copyFields(ctx') && ph.includes("err.code !== 'copy_exists'"));
  assert.ok(ui.includes("'Add a new one…'") && ui.includes('data-graded'));
});
