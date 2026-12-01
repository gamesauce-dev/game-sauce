// Tools > Collection Reports, and the details added for them: serial number, missing parts and the day a value was recorded.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-collreports-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'radmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'r-admin-password-1';

let server, base, adminTok, annTok, db, phys, fields, migrations;
const call = async (p, { method = 'GET', body, token = adminTok } = {}) => {
  const res = await fetch(base + p, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* a CSV */ }
  return { status: res.status, body: json, text, headers: res.headers };
};
const add = async (b, token) => { const r = await call('/api/physical/games', { method: 'POST', body: b, token }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
const report = async (name, q = '', token) => (await call(`/api/physical/reports/${name}${q}`, { token })).body;

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  phys = await import('../src/lib/physical.js');
  fields = await import('../src/lib/physicalfields.js');
  migrations = await import('../src/migrations.js');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  adminTok = await login('radmin', 'r-admin-password-1');
  await call('/api/auth/users', { method: 'POST', body: { username: 'rann', password: 'rann-password-12', role: 'user' } });
  annTok = await login('rann', 'rann-password-12');
});
after(async () => {
  await phys.matchJobIdle();
  await new Promise((r) => server.close(r));
  try { db.close(); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
});

test('missing parts belong to a loose or incomplete copy; older ticks answer until the person does', async () => {
  const g = await add({ platform: 'snes', title: 'Partly', completeness: 'Incomplete', missing_parts: ['Manual', 'box', 'nonsense'] });
  assert.equal(g.missing_parts, 'Box; Manual');
  assert.equal((await call(`/api/physical/games/${g.id}`, { method: 'PATCH', body: { completeness: 'CIB' } })).body.missing_parts, null);
  assert.equal((await add({ platform: 'snes', title: 'Sealed One', completeness: 'Sealed', missing_parts: ['Box'] })).missing_parts, null);
  const old = await add({ platform: 'snes', title: 'Old Ticks', completeness: 'Loose' });
  db.prepare('UPDATE physical_games SET inc_box = 0, inc_manual = 0, inc_media = 1 WHERE id = ?').run(old.id);
  assert.equal((await call(`/api/physical/games/${old.id}`)).body.missing_parts, 'Box; Manual');
  const cleared = (await call(`/api/physical/games/${old.id}`, { method: 'PATCH', body: { missing_parts: [] } })).body;
  assert.equal(cleared.missing_parts, null, 'unticking them all stays unticked');
});

test('upgrade: a copy with its box and disc but no manual becomes Incomplete, only where nothing was recorded', async () => {
  const mk = (t, completeness, box, manual, media) => Number(db.prepare("INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key, completeness, inc_box, inc_manual, inc_media) VALUES (999, 'nes', ?, ?, ?, ?, ?, ?, ?)").run(t, t, t, completeness, box, manual, media).lastInsertRowid);
  const ids = [mk('i-a', null, 1, 0, 1), mk('i-b', 'CIB', 1, 0, 1), mk('i-c', null, 0, 0, 1), mk('i-d', null, 1, 1, 1)];
  migrations.carryIncomplete();
  assert.deepEqual(ids.map((id) => db.prepare('SELECT completeness FROM physical_games WHERE id = ?').get(id).completeness), ['Incomplete', 'CIB', null, null]);
});

test('the day a value is recorded: set when it is entered or changed, kept otherwise, unknown for older values', async () => {
  const now = fields.today();
  const g = await add({ platform: 'ps2', title: 'Dated', value_estimate: 50, value_currency: 'AUD' });
  assert.equal(g.value_dated, now);
  db.prepare("UPDATE physical_games SET value_dated = '2020-01-01' WHERE id = ?").run(g.id);
  const patch = async (body) => (await call(`/api/physical/games/${g.id}`, { method: 'PATCH', body })).body;
  assert.equal((await patch({ notes: 'x', value_estimate: 50, value_currency: 'AUD' })).value_dated, '2020-01-01', 'saving the same value again keeps its date');
  assert.equal((await patch({ value_estimate: 60 })).value_dated, now);
  assert.equal((await patch({ value_estimate: '' })).value_dated, null);
  db.prepare("UPDATE physical_games SET value_estimate = 5, value_currency = 'AUD' WHERE id = ?").run(g.id);
  assert.equal((await call(`/api/physical/games/${g.id}`)).body.value_dated, null);
  await call('/api/physical/import', { method: 'POST', body: { csv: 'Platform,Game Title,Estimated Value,Value Currency\nPS2,Csv Dated,9,AUD\n', apply: true } });
  assert.equal(db.prepare("SELECT value_dated FROM physical_games WHERE title = 'Csv Dated'").get().value_dated, now);
  db.prepare('DELETE FROM physical_games').run();
});

test('CSV: serial numbers tell copies apart; missing parts are read, or kept in Notes where they cannot apply', async () => {
  const csv = 'Platform,Game Title,Serial Number,Completeness,Missing Parts\nN64,Serial Game,AAA1,,Manual; Inserts\nN64,Serial Game,BBB2,Loose,Box\nN64,Whole Game,,CIB,Manual\n';
  await call('/api/physical/import', { method: 'POST', body: { csv, apply: true } });
  const list = (await call('/api/physical/games?platforms=n64')).body.items;
  assert.deepEqual(list.map((g) => [g.title, g.serial_number, g.completeness, g.missing_parts]).sort(), [
    ['Serial Game', 'AAA1', 'Incomplete', 'Manual; Inserts'], ['Serial Game', 'BBB2', 'Loose', 'Box'], ['Whole Game', null, 'CIB', null]]);
  assert.equal(list.find((g) => g.title === 'Whole Game').notes, 'Missing: Manual');
  assert.equal((await call('/api/physical/import', { method: 'POST', body: { csv, apply: true } })).body.added, 0);
  db.prepare('DELETE FROM physical_games').run();
});

test('insurance: threshold in one currency, totals per currency, nothing converted, gaps counted, hidden included', async () => {
  const mk = (title, v, vc, p, pc, extra = {}) => add({ platform: 'ps2', title, ...(v != null ? { value_estimate: v, value_currency: vc } : {}), ...(p != null ? { price_paid: p, price_currency: pc } : {}), activation_code: 'NEVER-IN-A-REPORT', ...extra });
  await mk('Big', 500, 'AUD', 100, 'AUD', { serial_number: '=SN1', storage_location: 'Safe' });
  const hidden = await mk('Hidden Gem', 150, 'AUD', 200, 'AUD');
  await call(`/api/physical/games/${hidden.id}`, { method: 'PATCH', body: { hidden: true } });
  await mk('Mixed', 120, 'AUD', 80, 'USD');
  await mk('Cheap', 20, 'AUD', null);
  await mk('Foreign', 900, 'JPY', 500, 'JPY');
  await mk('Unvalued', null, null, 10, 'AUD');
  const r = await report('insurance', '?threshold=100&currency=AUD');
  assert.deepEqual(r.items.map((g) => g.title), ['Big', 'Hidden Gem', 'Mixed']);
  assert.deepEqual(r.items.map((g) => g.difference), [400, -50, null]);
  assert.equal(r.items[1].hidden, true);
  const aud = r.listed.currencies.find((c) => c.currency === 'AUD');
  assert.deepEqual([aud.value, aud.cost, aud.compared, aud.difference], [770, 300, 2, 350]);
  assert.deepEqual([r.listed.mixed_currency, r.other_currency, r.shelf.copies, r.shelf.no_value, r.shelf.no_price], [1, 1, 6, 1, 1]);
  assert.equal(r.shelf.currencies.find((c) => c.currency === 'JPY').value, 900);
  assert.equal((await report('insurance')).threshold, 100, 'the amount starts at 100');
  const csv = await call('/api/physical/reports/insurance/csv?threshold=100&currency=AUD');
  assert.match(csv.headers.get('content-disposition'), /attachment; filename="game-sauce-insurance-\d{4}-\d\d-\d\d\.csv"/);
  assert.ok(csv.text.includes("'=SN1"), 'a spreadsheet never runs a cell');
  assert.ok(csv.text.includes('Serial Number') && !csv.text.includes('NEVER-IN-A-REPORT') && !JSON.stringify(r).includes('NEVER-IN-A-REPORT'));
});

test('reports are each person\'s own: another account sees only its shelf, whoever it is', async () => {
  await add({ platform: 'gb', title: 'Anns Own', value_estimate: 1000, value_currency: 'AUD' }, annTok);
  assert.deepEqual((await report('insurance', '?currency=AUD', annTok)).items.map((g) => g.title), ['Anns Own']);
  assert.ok(!JSON.stringify(await report('insurance', '?currency=AUD')).includes('Anns Own'));
  for (const name of ['completeness', 'storage', 'duplicates']) assert.ok(!JSON.stringify(await report(name)).includes('Anns Own'), name);
  assert.equal((await call('/api/physical/reports/constructor')).status, 404);
  db.prepare('DELETE FROM physical_games').run();
});

test('completeness: loose and incomplete copies, whether a complete one is owned, and the unrecorded apart', async () => {
  await add({ platform: 'snes', title: 'Zelda', completeness: 'Loose', missing_parts: ['Box'] });
  await add({ platform: 'snes', title: 'Zelda', completeness: 'CIB', edition: 'Platinum' });
  await add({ platform: 'ps2', title: 'Ico', completeness: 'Incomplete', missing_parts: ['Manual'] });
  await add({ platform: 'ps2', title: 'Okami' });
  const r = await report('completeness');
  assert.deepEqual(r.items.map((g) => [g.title, g.have_complete]).sort(), [['Ico', false], ['Zelda', true]]);
  assert.deepEqual(r.not_recorded.map((g) => g.title), ['Okami']);
  const one = await report('completeness', '?platform=ps2');
  assert.deepEqual([one.items.length, one.not_recorded.length, one.platforms.length], [1, 1, 2]);
  db.prepare('DELETE FROM physical_games').run();
});

test('storage: levels add up under their place, text without ">" stays as written, and the unrecorded are counted', async () => {
  const mk = (title, platform, storage_location) => add({ platform, title, ...(storage_location ? { storage_location } : {}) });
  await mk('A', 'ps2', 'Bookcase A > Shelf 1'); await mk('B', 'ps2', 'bookcase a>Shelf 2'); await mk('C', 'snes', 'Bookcase A > Shelf 10');
  await mk('D', 'ps2', 'Bookcase A, Shelf 1'); await mk('E', 'snes', '');
  const r = await report('storage');
  assert.deepEqual(r.places.map((p) => [p.depth, p.path, p.count]), [
    [0, 'Bookcase A', 3], [1, 'Bookcase A > Shelf 1', 1], [1, 'Bookcase A > Shelf 2', 1], [1, 'Bookcase A > Shelf 10', 1], [0, 'Bookcase A, Shelf 1', 1]]);
  assert.deepEqual(r.places[0].platforms.map((p) => p.count), [2, 1]);
  assert.equal(r.not_recorded.count, 1);
  assert.ok((await call('/api/physical/locations')).body.locations.includes('Bookcase A, Shelf 1'));
  db.prepare('DELETE FROM physical_games').run();
});

test('duplicates: same title and platform, with what differs, the most complete, and break-even', async () => {
  await add({ platform: 'snes', title: 'Mario', region: 'PAL', completeness: 'CIB', price_paid: 80, price_currency: 'AUD', value_estimate: 100, value_currency: 'AUD' });
  await add({ platform: 'snes', title: 'MARIO!', region: 'NTSC-U', completeness: 'Loose', price_paid: 30, price_currency: 'AUD' });
  await add({ platform: 'nes', title: 'Mario' });
  await add({ platform: 'ps2', title: 'Only One' });
  const r = await report('duplicates');
  assert.equal(r.groups.length, 1); assert.equal(r.extra_copies, 1);
  const g = r.groups[0];
  assert.deepEqual(g.differs, ['Region']);
  assert.deepEqual(g.copies.map((c) => [c.completeness, c.most_complete, c.break_even, c.difference]).sort(), [['CIB', true, 80, 20], ['Loose', false, 30, null]]);
  assert.ok((await call('/api/physical/reports/duplicates/csv')).text.includes('Break-even'));
});

test('titles in any script with serial numbers: different titles stay apart, and copies of one are told apart by serial', async () => {
  db.prepare('DELETE FROM physical_games').run();
  const base = { platform: 'ps2', medium: 'Disc' };
  await add({ ...base, title: 'ポケモン Red', serial_number: 'A1' });
  await add({ ...base, title: 'デジモン Red', serial_number: 'A1', completeness: 'Loose' });
  await add({ ...base, title: 'ポケモン Red', serial_number: 'B2', completeness: 'CIB' });
  const twin = await call('/api/physical/games', { method: 'POST', body: { ...base, title: 'ポケモン Red', serial_number: 'a-1' } });
  assert.equal(twin.status, 409, 'the same title and serial number is the same copy');
  const d = await report('duplicates');
  assert.deepEqual(d.groups.map((g) => [g.title, g.count]), [['ポケモン Red', 2]]);
  const r = await report('completeness');
  assert.equal(r.items.find((g) => g.title === 'デジモン Red').have_complete, false, 'a complete copy of another game does not count');
  const csv = 'Platform,Game Title,Serial Number\nPS2,ゼルダの伝説,Z1\nPS2,ゼルダの伝説,Z2\nPS2,塞尔达传说,Z1\n';
  const first = (await call('/api/physical/import', { method: 'POST', body: { csv, apply: true } })).body;
  assert.equal(first.added, 3);
  const again = (await call('/api/physical/import', { method: 'POST', body: { csv, apply: true } })).body;
  assert.deepEqual([again.added, again.updated, again.unchanged], [0, 0, 3]);
  const found = async (q) => (await call('/api/physical/games?q=' + encodeURIComponent(q))).body.items.map((g) => g.title).sort();
  assert.deepEqual(await found('デジモン'), ['デジモン Red']);
  assert.deepEqual(await found('B2'), ['ポケモン Red']);
  // vowel signs are part of a word: these two Thai titles are different games
  await add({ platform: 'snes', title: 'กิน' }); await add({ platform: 'snes', title: 'กัน' });
  assert.equal((await report('duplicates')).groups.length, 2, 'only the two real pairs');
  db.prepare('DELETE FROM physical_games').run();
});

test('screens: the Tools entry, the new fields, and printing only the report', () => {
  const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  const app = read('public/app.js'), ui = read('public/collreports.js'), css = read('public/reports.css'), html = read('public/index.html'), fieldsUi = read('public/collect.js');
  assert.ok(app.includes("{ id: 'collreports', label: 'Collection Reports'") && app.includes('renderCollectionReports('));
  assert.ok(html.includes('id="mod-collreports"') && html.includes('<code>Serial Number</code>') && html.includes('<code>Missing Parts</code>'));
  assert.ok(fieldsUi.includes('name="activation_code" type="password" data-no-reveal'), 'one way to show the code, not two');
  for (const id of ['insurance', 'completeness', 'storage', 'duplicates']) assert.ok(ui.includes(`['${id}',`), id);
  assert.ok(ui.includes('Download CSV') && ui.includes('window.print()') && css.includes('body.cr-printing > :not(#cr-print) { display: none !important; }'));
  assert.ok(fieldsUi.includes('data-missing') && fieldsUi.includes('name="storage_location" maxlength="120" list="gs-places"') && fieldsUi.includes("'serial_number'"));
});
