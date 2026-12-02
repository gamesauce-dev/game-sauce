// Hardware: each person's own list of consoles, controllers and other equipment, with an optional receipt file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-hardware-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'hadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'h-admin-password-1';

let server, base, db, tok = {}, ids = {};
const call = async (p, { method = 'GET', body, as = 'admin', raw } = {}) => {
  const headers = { Authorization: 'Bearer ' + tok[as] };
  if (!raw) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: raw || (body ? JSON.stringify(body) : undefined) });
  return { status: res.status, body: await res.json().catch(() => null), res };
};
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40)]);
const form = (buf, name = 'Receipt.pdf', extra = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(extra)) f.append(k, v); f.append('receipt', new Blob([buf]), name); return f; };
const add = async (body, as = 'admin') => (await call('/api/hardware', { method: 'POST', as, body })).body;
const storedFor = (user) => { const d = path.join(TMP, 'storage', 'receipts', String(ids[user])); return fs.existsSync(d) ? fs.readdirSync(d) : []; };

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  tok.admin = await login('hadmin', 'h-admin-password-1');
  for (const u of ['ann', 'pat']) await call('/api/auth/users', { method: 'POST', body: { username: u, password: `${u}-password-12`, role: 'user' } });
  tok.ann = await login('ann', 'ann-password-12');
  tok.pat = await login('pat', 'pat-password-12');
  for (const u of ['hadmin', 'ann', 'pat']) ids[u === 'hadmin' ? 'admin' : u] = db.prepare('SELECT id FROM users WHERE username = ?').get(u).id;
  await call(`/api/auth/users/${ids.pat}`, { method: 'PATCH', body: { mode: 'play' } });
});
after(() => { server?.close(); try { db?.close(); } catch { /* shared */ } try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ } });

test('adding hardware needs only a type and a model name; every other field is optional and nothing is guessed', async () => {
  const bare = await call('/api/hardware', { method: 'POST', body: { type: 'Mouse', name: '  G502  ' } });
  assert.equal(bare.status, 201);
  assert.deepEqual({ type: bare.body.type, name: bare.body.name, price: bare.body.price_paid, cur: bare.body.price_currency, cond: bare.body.condition, plats: bare.body.platforms, any: bare.body.any_platform, receipt: bare.body.receipt },
    { type: 'Mouse', name: 'G502', price: null, cur: null, cond: null, plats: [], any: false, receipt: null });
  const noName = await call('/api/hardware', { method: 'POST', body: { type: 'Mouse' } });
  assert.equal(noName.status, 400); assert.match(noName.body.error, /Model Name must be filled in/);
  const noType = await call('/api/hardware', { method: 'POST', body: { name: 'Thing' } });
  assert.equal(noType.status, 400); assert.match(noType.body.error, /Choose a type/);
  assert.equal((await call('/api/hardware', { method: 'POST', body: { type: 'Toaster', name: 'X' } })).status, 400, 'only the listed types');
  assert.equal((await call('/api/hardware', { method: 'POST', body: { type: 'Mouse', name: '   ' } })).status, 400, 'a name of spaces is no name');
});

test('every type in the list is accepted, in any case and spacing; the list is exactly the one asked for', async () => {
  const lib = await import('../src/lib/hardware.js');
  assert.deepEqual(lib.TYPES, ['Console', 'Handheld', 'PC', 'Controller', 'Racing Wheel', 'Camera', 'Dock', 'Keyboard', 'Mouse', 'Light Gun', 'Storage', 'Other']);
  assert.deepEqual(lib.CONDITIONS, ['Mint', 'Good', 'Fair', 'Damaged', 'Needs Repair']);
  for (const t of lib.TYPES) assert.equal((await add({ type: t.toLowerCase().replace(' ', '  '), name: `Test ${t}` })).type, t);
});

test('condition is one of the five choices or blank; a price needs a real amount, a currency from the list and a real date that is not in the future', async () => {
  for (const c of ['Mint', 'good', 'NEEDS REPAIR', 'Damaged']) assert.ok((await add({ type: 'Dock', name: 'Dock ' + c, condition: c })).condition);
  assert.equal((await add({ type: 'Dock', name: 'Dock x', condition: 'needs repair' })).condition, 'Needs Repair');
  const bad = await call('/api/hardware', { method: 'POST', body: { type: 'Dock', name: 'D', condition: 'Pretty good' } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /condition/);
  const ok = await add({ type: 'Dock', name: 'Switch dock', price_paid: '49,95', price_currency: 'aud', bought_on: '2026-11-03', bought_from: 'Local shop' });
  assert.deepEqual([ok.price_paid, ok.price_currency, ok.bought_on, ok.bought_from], [49.95, 'AUD', '2026-11-03', 'Local shop']);
  for (const body of [{ price_paid: -1, price_currency: 'AUD' }, { price_paid: 'abc', price_currency: 'AUD' }, { price_paid: 5, price_currency: 'ZZZ' }, { bought_on: '2031-01-01' }, { bought_on: '03-11-2026' }, { bought_on: '2026-02-31' }])
    assert.equal((await call('/api/hardware', { method: 'POST', body: { type: 'Dock', name: 'D', ...body } })).status, 400, JSON.stringify(body));
});

test('Other can say what it is; any other type forgets those words', async () => {
  const g = await add({ type: 'Other', type_other: 'Capture card', name: 'Elgato HD60' });
  assert.equal(g.type_other, 'Capture card');
  const same = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { name: 'Elgato HD60 X' } });
  assert.equal(same.body.type_other, 'Capture card', 'changing another field leaves it');
  const moved = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { type: 'Camera' } });
  assert.equal(moved.body.type, 'Camera'); assert.equal(moved.body.type_other, null);
  assert.equal((await add({ type: 'Mouse', type_other: 'ignored', name: 'M' })).type_other, null);
});

test('works with: platforms from the Library are kept by their slug, anything else as the person\'s own words; "not platform specific" and a list exclude each other', async () => {
  const g = await add({ type: 'Controller', name: 'DualSense', platforms: ['ps5', 'Sony PlayStation 5', 'PS5', 'Universal', 'universal', 'My weird console'] });
  assert.deepEqual(g.platforms.map((p) => p.slug || p.text), ['ps5', 'Universal', 'My weird console'], 'the same platform twice is one; own words in any case are one');
  assert.equal(g.platforms[0].label, db.prepare("SELECT name FROM platforms WHERE slug = 'ps5'").get().name);
  const any = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { any_platform: true } });
  assert.equal(any.body.any_platform, true); assert.deepEqual(any.body.platforms, [], 'not platform specific clears the list');
  const both = await add({ type: 'Mouse', name: 'Mouse', any_platform: true, platforms: ['ps5'] });
  assert.equal(both.any_platform, true); assert.deepEqual(both.platforms, []);
  const back = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { any_platform: false, platforms: ['switch'] } });
  assert.equal(back.body.any_platform, false); assert.equal(back.body.platforms[0].slug, 'switch');
  const many = await call('/api/hardware', { method: 'POST', body: { type: 'Mouse', name: 'M', platforms: Array.from({ length: 13 }, (_, i) => `Own ${i}`) } });
  assert.equal(many.status, 400); assert.match(many.body.error, /at most 12/);
  const named = await add({ type: 'Controller', name: 'Pad', platforms: 'Xbox 360; Wii U' });
  assert.equal(named.platforms.length, 2, 'a list written with semicolons works too');
});

test('an update changes only the fields given, and an empty value clears one', async () => {
  const g = await add({ type: 'Keyboard', name: 'K70', model_number: 'CH-9109', serial_number: 'SN1', notes: 'Red switches', condition: 'Good', price_paid: 100, price_currency: 'USD', bought_on: '2026-01-02', bought_from: 'Amazon' });
  const r = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { notes: 'Blue switches' } });
  assert.deepEqual([r.body.notes, r.body.model_number, r.body.serial_number, r.body.condition, r.body.price_paid, r.body.price_currency, r.body.bought_from], ['Blue switches', 'CH-9109', 'SN1', 'Good', 100, 'USD', 'Amazon']);
  const cleared = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { serial_number: '', condition: '', price_paid: '' } });
  assert.deepEqual([cleared.body.serial_number, cleared.body.condition, cleared.body.price_paid, cleared.body.price_currency], [null, null, null, null], 'no price, no currency');
  assert.equal(cleared.body.model_number, 'CH-9109');
  assert.equal((await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { name: '' } })).status, 400, 'the name cannot be emptied');
  assert.equal((await call(`/api/hardware/${g.id}`)).body.name, 'K70', 'a refused change changed nothing');
});

test('each person has their own list: nobody else, an admin included, can read, change, delete or take a receipt from it', async () => {
  const g = await add({ type: 'Console', name: 'PlayStation 2 Slim', serial_number: 'PRIVATE-1' }, 'ann');
  const mine = await call('/api/hardware', { as: 'ann' });
  assert.ok(mine.body.items.some((x) => x.id === g.id));
  for (const who of ['admin']) {
    assert.ok(!(await call('/api/hardware', { as: who })).body.items.some((x) => x.id === g.id), 'not in their list');
    assert.equal((await call(`/api/hardware/${g.id}`, { as: who })).status, 404);
    assert.equal((await call(`/api/hardware/${g.id}`, { method: 'PATCH', as: who, body: { name: 'Mine now' } })).status, 404);
    assert.equal((await call(`/api/hardware/${g.id}`, { method: 'DELETE', as: who })).status, 404);
    assert.equal((await call(`/api/hardware/${g.id}/duplicate`, { method: 'POST', as: who })).status, 404);
    assert.equal((await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', as: who, raw: form(PDF) })).status, 404);
    assert.equal((await call(`/api/hardware/${g.id}/receipt`, { as: who })).status, 404);
    assert.deepEqual((await call('/api/hardware/bulk-delete', { method: 'POST', as: who, body: { ids: [g.id] } })).body, { removed: 0 });
  }
  assert.equal((await call(`/api/hardware/${g.id}`, { as: 'ann' })).body.name, 'PlayStation 2 Slim', 'untouched');
  assert.ok(!JSON.stringify((await call('/api/hardware/suggestions')).body).includes('PlayStation 2 Slim'), 'their model names are not suggested to anyone else');
});

test('a play-only account has no Hardware list', async () => {
  for (const [method, p] of [['GET', '/api/hardware'], ['POST', '/api/hardware'], ['GET', '/api/hardware/suggestions']]) assert.equal((await call(p, { method, as: 'pat', body: method === 'POST' ? { type: 'Mouse', name: 'x' } : undefined })).status, 403, p);
});

test('a receipt: a PDF or picture judged by the file itself, kept privately, shown inline, never replaced without saying so, and replaced or removed cleanly', async () => {
  const g = await add({ type: 'Console', name: 'Switch OLED' });
  const up = await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(PDF, 'JB Hi-Fi  receipt.pdf') });
  assert.equal(up.status, 200); assert.equal(up.body.receipt.name, 'JB Hi-Fi receipt.pdf'); assert.equal(up.body.receipt.type, 'application/pdf'); assert.equal(up.body.receipt.missing, false);
  const file = db.prepare('SELECT receipt_path FROM hardware WHERE id = ?').get(g.id).receipt_path;
  assert.ok(file.startsWith(path.join(TMP, 'storage', 'receipts', String(ids.admin))) && fs.existsSync(file), 'kept in the owner\'s own folder');
  const served = await call(up.body.receipt.url);
  assert.equal(served.status, 200); assert.equal(served.res.headers.get('content-type'), 'application/pdf');
  assert.match(served.res.headers.get('content-disposition'), /^inline;/); assert.match(served.res.headers.get('content-security-policy'), /sandbox/);
  assert.match((await call(`/api/hardware/${g.id}/receipt?download=1`)).res.headers.get('content-disposition'), /^attachment;/);
  // the file decides what it is, not its name or the type the browser sent
  const fake = await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(Buffer.from('<html><script>alert(1)</script></html>'), 'x.pdf'), body: undefined });
  assert.equal(fake.status, 400); assert.match(fake.body.error, /PDF or a picture/);
  assert.equal((await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: new FormData() })).status, 400, 'no file at all');
  // a second upload does not silently throw the first away
  const second = await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(PNG, 'photo.png') });
  assert.equal(second.status, 409); assert.equal(second.body.code, 'receipt_exists');
  assert.ok(fs.existsSync(file), 'the first receipt is still there'); assert.equal((await call(`/api/hardware/${g.id}`)).body.receipt.name, 'JB Hi-Fi receipt.pdf');
  const swapped = await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(PNG, 'photo.png', { replace: '1' }) });
  assert.equal(swapped.status, 200); assert.equal(swapped.body.receipt.type, 'image/png');
  assert.ok(!fs.existsSync(file), 'a replaced receipt\'s old file is deleted'); assert.equal(storedFor('admin').filter((n) => n.startsWith(`${g.id}-`)).length, 1);
  // an edit of the item leaves the receipt alone
  assert.equal((await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { notes: 'hi' } })).body.receipt.type, 'image/png');
  const gone = await call(`/api/hardware/${g.id}/receipt`, { method: 'DELETE' });
  assert.equal(gone.body.receipt, null); assert.equal(storedFor('admin').filter((n) => n.startsWith(`${g.id}-`)).length, 0);
  assert.equal((await call(`/api/hardware/${g.id}/receipt`)).status, 404);
});

test('a receipt that is too big is refused and nothing is kept', async () => {
  const g = await add({ type: 'Console', name: 'Big' });
  const big = Buffer.concat([PDF, Buffer.alloc(21 * 1024 * 1024)]);
  const r = await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(big, 'big.pdf') });
  assert.equal(r.status, 400); assert.match(r.body.error, /over 20 MB/);
  assert.equal((await call(`/api/hardware/${g.id}`)).body.receipt, null);
});

test('a receipt file that has gone is reported as missing, not as an error', async () => {
  const g = await add({ type: 'Console', name: 'Gone' });
  await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(PDF) });
  fs.rmSync(db.prepare('SELECT receipt_path FROM hardware WHERE id = ?').get(g.id).receipt_path);
  const now = await call(`/api/hardware/${g.id}`);
  assert.equal(now.status, 200); assert.equal(now.body.receipt.missing, true);
  assert.equal((await call(`/api/hardware/${g.id}/receipt`)).status, 404);
  assert.equal((await call(`/api/hardware/${g.id}/receipt`, { method: 'DELETE' })).body.receipt, null, 'the person can clear the record of it');
});

const pform = (buf, name = 'pic.png', extra = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(extra)) f.append(k, v); f.append('photo', new Blob([buf]), name); return f; };
const photoFiles = (user) => { const d = path.join(TMP, 'storage', 'hardware-photos', String(ids[user])); return fs.existsSync(d) ? fs.readdirSync(d) : []; };

test('two pictures: the person own photo and an official one, each kept privately, a choice of which is shown, never replaced without saying so', async () => {
  const g = await add({ type: 'Console', name: 'Pictured' });
  assert.equal(g.photo, null); assert.deepEqual(g.photos, { mine: null, official: null });
  const mine = await call(`/api/hardware/${g.id}/photo/mine`, { method: 'POST', raw: pform(PNG) });
  assert.equal(mine.status, 200); assert.ok(mine.body.photos.mine && !mine.body.photos.official);
  assert.equal(mine.body.photo, mine.body.photos.mine.url, 'the first picture is shown until a choice is made');
  const off = await call(`/api/hardware/${g.id}/photo/official`, { method: 'POST', raw: pform(PNG, 'official.png') });
  assert.ok(off.body.photos.official); assert.equal(off.body.photo, off.body.photos.mine.url, 'own photo still wins until the other is chosen');
  const chosen = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { photo_show: 'official' } });
  assert.equal(chosen.body.photo_show, 'official'); assert.equal(chosen.body.photo, chosen.body.photos.official.url);
  assert.equal((await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { photo_show: 'nonsense' } })).status, 400);
  assert.equal((await call(`/api/hardware/${g.id}/photo/mine`, { method: 'POST', raw: pform(PNG, 'again.png') })).status, 409, 'not replaced without saying so');
  const before = photoFiles('admin').length;
  assert.equal((await call(`/api/hardware/${g.id}/photo/mine`, { method: 'POST', raw: pform(Buffer.concat([PNG, Buffer.from('x')]), 'again.png', { replace: '1' }) })).status, 200);
  assert.equal(photoFiles('admin').length, before, 'the old file went when it was replaced');
  assert.equal((await call(`/api/hardware/${g.id}/photo/mine`, { method: 'POST', raw: pform(PDF, 'x.pdf', { replace: '1' }) })).status, 400, 'a PDF is not a picture');
  assert.equal((await call(`/api/hardware/${g.id}/photo/side`, { method: 'POST', raw: pform(PNG) })).status, 400);
  // private: nobody else can read, replace or remove it
  for (const who of ['ann']) {
    assert.equal((await call(`/api/hardware/${g.id}/photo/mine`, { as: who })).status, 404);
    assert.equal((await call(`/api/hardware/${g.id}/photo/mine`, { as: who, method: 'DELETE' })).status, 404);
  }
  const res = await fetch(base + chosen.body.photos.official.url, { headers: { Authorization: `Bearer ${tok.admin}` } });
  assert.equal(res.status, 200); assert.equal(res.headers.get('content-type'), 'image/png');
  // removing the chosen one clears the choice; a duplicate carries no pictures; deleting the thing deletes the files
  const gone = await call(`/api/hardware/${g.id}/photo/official`, { method: 'DELETE' });
  assert.equal(gone.body.photos.official, null); assert.equal(gone.body.photo_show, null);
  const dup = await call(`/api/hardware/${g.id}/duplicate`, { method: 'POST' });
  assert.equal(dup.body.photo, null);
  await call(`/api/hardware/${g.id}`, { method: 'DELETE' });
  assert.equal(photoFiles('admin').filter((f) => f.startsWith(`${g.id}-`)).length, 0);
});

test('an estimated value keeps its currency and the day it was recorded, and a change of it moves the day', async () => {
  const g = await add({ type: 'Console', name: 'Valued', value_estimate: '120.5', value_currency: 'EUR' });
  assert.equal(g.value_estimate, 120.5); assert.equal(g.value_currency, 'EUR'); assert.match(g.value_dated, /^\d{4}-\d{2}-\d{2}$/);
  db.prepare("UPDATE hardware SET value_dated = '2020-01-01' WHERE id = ?").run(g.id);
  const same = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { notes: 'x' } });
  assert.equal(same.body.value_dated, '2020-01-01', 'untouched');
  const changed = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { value_estimate: '99' } });
  assert.notEqual(changed.body.value_dated, '2020-01-01');
  assert.equal((await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { value_estimate: '-5' } })).status, 400);
  const cleared = await call(`/api/hardware/${g.id}`, { method: 'PATCH', body: { value_estimate: '' } });
  assert.equal(cleared.body.value_estimate, null); assert.equal(cleared.body.value_currency, null); assert.equal(cleared.body.value_dated, null);
});

test('inside a platform the type counts are of what that platform holds', async () => {
  await add({ type: 'Controller', name: 'Pad A', platforms: ['xboxseries'] });
  await add({ type: 'Controller', name: 'Pad B', platforms: ['xboxseries'] });
  await add({ type: 'Racing Wheel', name: 'Wheel', platforms: ['ps5'] });
  const x = (await call('/api/hardware?platform=xboxseries')).body;
  assert.deepEqual(x.types.map((t) => [t.type, t.n]), [['Controller', 2]]);
  const w = (await call('/api/hardware?platform=ps5&type=Controller')).body;
  assert.equal(w.items.length, 0); assert.ok(w.types.some((t) => t.type === 'Racing Wheel' && t.n === 1), 'the types of the platform stay visible');
});

test('the Hardware collection report: the person own items with totals per currency, nothing converted, what has no value counted, private, and as a spreadsheet', async () => {
  await call('/api/auth/users', { method: 'POST', body: { username: 'rep', password: 'rep-password-12', role: 'user' } });
  tok.rep = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'rep', password: 'rep-password-12' }) })).json()).token;
  await add({ type: 'Console', name: 'Report Box', price_paid: '200', price_currency: 'USD', value_estimate: '300', value_currency: 'USD' }, 'rep');
  await add({ type: 'Controller', name: 'Report Pad', price_paid: '50', price_currency: 'EUR', value_estimate: '40', value_currency: 'USD' }, 'rep');
  await add({ type: 'Dock', name: 'Report Dock' }, 'rep');
  const r = (await call('/api/physical/reports/hardware', { as: 'rep' })).body;
  assert.equal(r.report, 'hardware'); assert.equal(r.items.length, 3);
  assert.equal(r.items[0].name, 'Report Box', 'most valuable first');
  const usd = r.listed.currencies.find((c) => c.currency === 'USD');
  assert.equal(usd.value, 340); assert.equal(usd.cost, 200); assert.equal(usd.compared, 1); assert.equal(usd.difference, 100);
  assert.equal(r.listed.no_value, 1); assert.equal(r.listed.mixed_currency, 1, 'a price and a value in different currencies are not compared');
  const other = (await call('/api/physical/reports/hardware', { as: 'admin' })).body;
  assert.ok(!other.items.some((g) => g.name.startsWith('Report ')), 'nobody else sees it');
  const csv = await fetch(`${base}/api/physical/reports/hardware/csv`, { headers: { Authorization: `Bearer ${tok.rep}` } });
  const text = await csv.text();
  assert.equal(csv.status, 200); assert.match(text, /Model Name,Type,Model Number/); assert.match(text, /Report Box/);
});

test('CSV: the list goes out whole and comes back in without adding anything twice; the file only adds, never deletes, and says what it left out', async () => {
  await call('/api/auth/users', { method: 'POST', body: { username: 'csv', password: 'csv-password-12', role: 'user' } });
  tok.csv = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'csv', password: 'csv-password-12' }) })).json()).token;
  const imp = (csv, extra = {}) => call('/api/hardware/import', { method: 'POST', as: 'csv', body: { csv, ...extra } });
  const file = [
    'Type,Model Name,Model Number,Serial Number,Works With,Purchase Price,Currency,Purchase Date,Purchase Source,Condition,Notes',
    'Controller,DualSense,CFI-ZCT1W,SN1,Sony PlayStation 5; my old TV,69.99,USD,2024-03-01,Amazon,Good,first',
    'controller,DualSense,CFI-ZCT1W,SN2,Sony PlayStation 5,69.99,USD,2024-03-01,Amazon,Mint,second',
    'Mouse,Pointer,,,Not platform specific,,,,,,',
    'Toaster,Nope,,,,,,,,,',
    'Console,,,,,,,,,,',
    'Dock,Bad Date Dock,,,,10,USD,31/02/2024,,,'
  ].join('\r\n');
  const preview = (await imp(file)).body;
  assert.equal(preview.applied, false); assert.equal(preview.added, 4); assert.equal(preview.skipped, 2);
  assert.equal((await call('/api/hardware', { as: 'csv' })).body.total, 0, 'a preview saves nothing');
  assert.ok(preview.problems.some((p) => /Unknown type/.test(p.reason)) && preview.problems.some((p) => /No Model Name/.test(p.reason)));
  const applied = (await imp(file, { apply: true })).body;
  assert.equal(applied.added, 4);
  const list = (await call('/api/hardware', { as: 'csv' })).body;
  assert.equal(list.total, 4);
  const pad = list.items.find((g) => g.serial_number === 'SN1');
  assert.equal(pad.price_paid, 69.99); assert.equal(pad.bought_on, '2024-03-01'); assert.equal(pad.condition, 'Good');
  assert.deepEqual(pad.platforms.map((p) => p.label), ['Sony PlayStation 5', 'my old TV']);
  assert.equal(list.items.find((g) => g.name === 'Pointer').any_platform, true);
  assert.equal(list.items.find((g) => g.name === 'Bad Date Dock').bought_on, null, 'a date that cannot be read is left out, the row is kept');
  // the same file again, and the file we exported: nothing is added
  const again = (await imp(file, { apply: true })).body;
  assert.equal(again.added, 0); assert.equal(again.already_there, 4);
  const exported = await (await fetch(`${base}/api/hardware/export.csv`, { headers: { Authorization: `Bearer ${tok.csv}` } })).text();
  assert.match(exported, /^.?Type,What Is It,Model Name/); assert.match(exported, /DualSense/);
  const back = (await imp(exported.replace(/^﻿/, ''), { apply: true })).body;
  assert.equal(back.added, 0, 'an exported file adds nothing');
  assert.equal((await call('/api/hardware', { as: 'csv' })).body.total, 4);
  // an existing row is left alone unless "update" is ticked, and then only filled from non-empty cells
  const changed = file.replace('first', 'changed note').replace('SN2,Sony PlayStation 5,69.99', 'SN2,Sony PlayStation 5,');
  const left = (await imp(changed, { apply: true })).body;
  assert.equal(left.updated, 0); assert.equal((await call(`/api/hardware/${pad.id}`, { as: 'csv' })).body.notes, 'first');
  const upd = (await imp(changed, { update: true })).body;
  assert.equal(upd.updated, 1); assert.ok(upd.changes.some((c) => c.field === 'Notes'));
  assert.equal((await call(`/api/hardware/${pad.id}`, { as: 'csv' })).body.notes, 'first', 'still a preview');
  await imp(changed, { update: true, apply: true });
  assert.equal((await call(`/api/hardware/${pad.id}`, { as: 'csv' })).body.notes, 'changed note');
  const second = (await call('/api/hardware', { as: 'csv' })).body.items.find((g) => g.serial_number === 'SN2');
  assert.equal(second.price_paid, 69.99, 'an empty cell clears nothing');
  // two identical new rows are both added; a file without the needed columns is refused; the template has only the names
  assert.equal((await imp('Type,Model Name\r\nMouse,Twin\r\nMouse,Twin', { apply: true })).body.added, 2);
  const vc = (await imp('Type,Model Name,Purchase Price,Currency,Estimated Value\r\nMouse,VC,10,EUR,15', { apply: true })).body;
  assert.equal(vc.problems_total, 0, 'a value with no currency of its own takes the price currency');
  assert.equal((await call('/api/hardware?q=VC', { as: 'csv' })).body.items[0].value_currency, 'EUR');
  assert.equal((await imp('Name,Colour\r\nx,y')).status, 400);
  assert.equal((await imp('')).status, 400);
  const blank = await (await fetch(`${base}/api/hardware/template.csv`, { headers: { Authorization: `Bearer ${tok.csv}` } })).text();
  assert.equal(blank.trim().split(/\r?\n/).length, 1);
  // ambiguous dates must be chosen before anything is saved
  const dates = 'Type,Model Name,Purchase Date\r\nMouse,D1,03/04/2024';
  assert.equal((await imp(dates, { apply: true })).status, 409);
  assert.equal((await imp(dates, { apply: true, date_order: 'dmy' })).body.added, 1);
  assert.equal((await call('/api/hardware', { as: 'csv' })).body.items.find((g) => g.name === 'D1').bought_on, '2024-04-03');
  // nobody else's list is touched, and a play-only account has none
  assert.equal((await call('/api/hardware/import', { method: 'POST', as: 'pat', body: { csv: dates } })).status, 403);
});

test('Required Hardware on a Physical game can point at an item on the Hardware list; the words always stay, and the link only ever goes to the person own items', async () => {
  const hw = await add({ type: 'Racing Wheel', name: 'G29 Wheel' }, 'ann');
  const other = await add({ type: 'Dock', name: 'Pat Dock' }, 'admin');
  const game = (await call('/api/physical/games', { method: 'POST', as: 'ann', body: { platform: 'ps5', title: 'Racer', medium: 'Disc', required_hardware: 'G29 Wheel', required_hardware_id: hw.id } })).body;
  assert.equal(game.required_hardware, 'G29 Wheel'); assert.deepEqual(game.required_hardware_link, { id: hw.id, name: 'G29 Wheel' });
  const bad = await call(`/api/physical/games/${game.id}`, { method: 'PATCH', as: 'ann', body: { required_hardware_id: other.id } });
  assert.equal(bad.status, 400, 'somebody else\'s hardware can not be linked');
  assert.equal((await call(`/api/physical/games/${game.id}`, { as: 'ann' })).body.required_hardware_link.id, hw.id, 'and nothing changed');
  const same = await call(`/api/physical/games/${game.id}`, { method: 'PATCH', as: 'ann', body: { storage_location: 'Shelf 1' } });
  assert.equal(same.body.required_hardware_link.id, hw.id, 'other edits keep the link');
  const typed = await call(`/api/physical/games/${game.id}`, { method: 'PATCH', as: 'ann', body: { required_hardware: 'A steering wheel' } });
  assert.equal(typed.body.required_hardware, 'A steering wheel'); assert.equal(typed.body.required_hardware_link, null, 'different words let the link go');
  await call(`/api/physical/games/${game.id}`, { method: 'PATCH', as: 'ann', body: { required_hardware: 'G29 Wheel', required_hardware_id: hw.id } });
  await call(`/api/hardware/${hw.id}`, { method: 'DELETE', as: 'ann' });
  const after = (await call(`/api/physical/games/${game.id}`, { as: 'ann' })).body;
  assert.equal(after.required_hardware, 'G29 Wheel', 'deleting the item keeps the words'); assert.equal(after.required_hardware_link, null);
});

test('deleting a thing deletes its receipt file; so does a delete of several, and only the person\'s own are deleted', async () => {
  const a = await add({ type: 'Mouse', name: 'A' }), b = await add({ type: 'Mouse', name: 'B' }), c = await add({ type: 'Mouse', name: 'C' }), theirs = await add({ type: 'Mouse', name: 'Theirs' }, 'ann');
  for (const g of [a, b, c]) await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(PDF) });
  await call(`/api/hardware/${theirs.id}/receipt`, { method: 'POST', as: 'ann', raw: form(PDF) });
  const files = [a, b, c].map((g) => db.prepare('SELECT receipt_path FROM hardware WHERE id = ?').get(g.id).receipt_path);
  assert.deepEqual((await call(`/api/hardware/${a.id}`, { method: 'DELETE' })).body, { removed: 1 });
  assert.ok(!fs.existsSync(files[0]));
  const many = await call('/api/hardware/bulk-delete', { method: 'POST', body: { ids: [b.id, c.id, theirs.id, 99999, 'x', b.id] } });
  assert.deepEqual(many.body, { removed: 2 }, 'their own two, once each; another person\'s and made-up numbers are ignored');
  assert.ok(!fs.existsSync(files[1]) && !fs.existsSync(files[2]));
  assert.equal((await call(`/api/hardware/${theirs.id}`, { as: 'ann' })).status, 200, 'ann\'s is still there');
  assert.equal((await call(`/api/hardware/${a.id}`)).status, 404);
});

test('another one like this copies everything but the serial number and the receipt', async () => {
  const g = await add({ type: 'Controller', name: 'Xbox Wireless', model_number: '1914', serial_number: 'ABC123', platforms: ['xboxseries', 'pc'], condition: 'Good', price_paid: 80, price_currency: 'AUD', bought_on: '2026-05-05', bought_from: 'EB Games', notes: 'Black' });
  await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', raw: form(PDF) });
  const d = await call(`/api/hardware/${g.id}/duplicate`, { method: 'POST' });
  assert.equal(d.status, 201); assert.notEqual(d.body.id, g.id);
  assert.deepEqual([d.body.name, d.body.model_number, d.body.condition, d.body.price_paid, d.body.bought_from, d.body.notes, d.body.platforms.length], ['Xbox Wireless', '1914', 'Good', 80, 'EB Games', 'Black', 2]);
  assert.equal(d.body.serial_number, null); assert.equal(d.body.receipt, null);
  assert.equal((await call(`/api/hardware/${g.id}`)).body.serial_number, 'ABC123', 'the first is as it was');
});

test('the list: filter by type and platform, search every text field, sort, and counts of everything owned', async () => {
  const keep = ids.pat; void keep;
  await add({ type: 'Racing Wheel', name: 'Logitech G29', model_number: 'G29-X', platforms: ['ps5', 'ps4'], serial_number: 'WHEEL-SN-77', notes: 'clamped to the desk', price_paid: 300, price_currency: 'AUD', bought_on: '2025-02-01', bought_from: 'Wheel Warehouse' }, 'ann');
  await add({ type: 'Light Gun', name: 'GunCon 3', platforms: ['ps3', 'a brand new console'], price_paid: 40, price_currency: 'AUD', bought_on: '2026-03-01' }, 'ann');
  await add({ type: 'Storage', name: 'Samsung T7', any_platform: true, price_paid: 150, price_currency: 'AUD', bought_on: '2024-01-01' }, 'ann');
  const get = (q) => call('/api/hardware' + q, { as: 'ann' });
  const names = (r) => r.body.items.map((x) => x.name);
  const all = await get('');
  assert.ok(all.body.total >= 4 && all.body.types.some((t) => t.type === 'Racing Wheel' && t.n === 1));
  assert.deepEqual(names(await get('?type=Light%20Gun')), ['GunCon 3']);
  assert.deepEqual(names(await get('?platform=ps5')), ['Logitech G29'], 'a platform from the Library');
  assert.deepEqual(names(await get('?platform=~a%20brand%20new%20console')), ['GunCon 3'], 'the person\'s own words');
  assert.deepEqual(names(await get('?platform=__any')), ['Samsung T7'], 'not platform specific');
  for (const q of ['g29', 'WHEEL-SN-77', 'clamped', 'wheel warehouse', 'racing', 'playstation']) assert.ok(names(await get('?q=' + encodeURIComponent(q))).includes('Logitech G29'), q);
  assert.deepEqual(names(await get('?q=nothing-like-this')), []);
  assert.equal((await get('?q=nothing-like-this')).body.total, all.body.total, 'the counts are of everything owned');
  const order = async (sort) => names(await get('?sort=' + sort)).filter((n) => ['Logitech G29', 'GunCon 3', 'Samsung T7'].includes(n));
  assert.deepEqual(await order('name'), ['GunCon 3', 'Logitech G29', 'Samsung T7']);
  assert.deepEqual(await order('price'), ['Logitech G29', 'Samsung T7', 'GunCon 3'], 'dearest first');
  assert.deepEqual(await order('bought'), ['GunCon 3', 'Logitech G29', 'Samsung T7'], 'newest purchase first');
  assert.deepEqual(await order('added'), ['Samsung T7', 'GunCon 3', 'Logitech G29'], 'newest added first');
  assert.deepEqual(await order('type'), ['Racing Wheel', 'Light Gun', 'Storage'].map((t) => ({ 'Racing Wheel': 'Logitech G29', 'Light Gun': 'GunCon 3', Storage: 'Samsung T7' }[t])), 'in the order of the type list');
  assert.ok((await get('?sort=nonsense')).body.items.length, 'an unknown sort is the name');
  const plats = (await get('')).body.platforms;
  assert.ok(plats.some((p) => p.key === 'ps5') && plats.some((p) => p.key === '~a brand new console' && p.n === 1));
});

test('each list suggests only what its own person typed: model names, platform words, kinds, and its own purchase sources, apart from Digital and Physical', async () => {
  await add({ type: 'Other', type_other: 'Arcade stick', name: 'Hori RAP', platforms: ['Own words here'], bought_from: 'Hori Direct Shop' }, 'ann');
  await add({ type: 'Mouse', name: 'Hori RAP' }, 'ann');
  await call('/api/physical/games', { method: 'POST', as: 'ann', body: { platform: 'ps4', title: 'Bloodborne', bought_from: 'Physical Only Store', medium: 'Disc' } });
  const s = (await call('/api/hardware/suggestions', { as: 'ann' })).body;
  assert.equal(s.models.filter((m) => m === 'Hori RAP').length, 1, 'a name used twice is offered once');
  assert.ok(s.kinds.includes('Arcade stick') && s.platforms.includes('Own words here') && s.sources.includes('Hori Direct Shop'));
  assert.ok(!s.sources.includes('Physical Only Store'), 'a shop used for games is not offered for hardware');
  const sellers = (await call('/api/physical/sellers', { as: 'ann' })).body.sellers;
  assert.ok(!sellers.includes('Hori Direct Shop') && sellers.includes('Physical Only Store'), 'and the other way round');
  const mine = (await call('/api/hardware/suggestions')).body;
  assert.ok(!mine.sources.includes('Hori Direct Shop') && !mine.kinds.includes('Arcade stick'), 'nothing of ann\'s is offered to someone else');
});

test('deleting an account deletes its Hardware list and its receipt files', async () => {
  await call('/api/auth/users', { method: 'POST', body: { username: 'bob', password: 'bob-password-12', role: 'user' } });
  const bobId = db.prepare("SELECT id FROM users WHERE username = 'bob'").get().id;
  const bobTok = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'bob', password: 'bob-password-12' }) })).json()).token;
  tok.bob = bobTok; ids.bob = bobId;
  const g = await add({ type: 'Console', name: 'Bob\'s console' }, 'bob');
  await call(`/api/hardware/${g.id}/receipt`, { method: 'POST', as: 'bob', raw: form(PDF) });
  assert.equal(storedFor('bob').length, 1);
  const { deleteUser } = await import('../src/auth.js');
  deleteUser(bobId);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM hardware WHERE user_id = ?').get(bobId).n, 0);
  assert.deepEqual(storedFor('bob'), []);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM hardware').get().n > 0, 'everyone else\'s list is still there');
});

test('the screen: a Hardware entry beside Physical in both looks, hidden from play-only accounts, with the form and the receipt wording the plan agreed', () => {
  const html = read('public/index.html'), app = read('public/app.js'), modern = read('public/modern.js'), css = read('public/styles.css'), ui = read('public/hardware.js');
  assert.match(html, /data-view="hardware"/); assert.match(html, /id="view-hardware"/); assert.match(html, /hardware\.css/);
  assert.match(app, /import \* as hardware from '\.\/hardware\.js'/); assert.match(app, /view === 'hardware'\) hardware\.load\(\)/);
  assert.match(app, /'physical', 'hardware', 'messages'\]\.includes\(saved\.view\)/, 'a refresh puts the person back on Hardware');
  assert.match(modern, /view: 'hardware'/); assert.match(modern, /'digital', 'physical', 'hardware'\]\.includes\(n\.view\)/, 'play-only accounts get no Hardware button in Modern');
  assert.match(css, /body\.play-only \.nav-item\[data-view="hardware"\]/);
  assert.match(ui, /Backups do not include receipts/, 'the form says plainly that backups do not include receipts');
  assert.match(ui, /Not platform specific/); assert.match(ui, /Add another like this/); assert.match(ui, /deletes the old file/);
  // the platform tiles, the pictures, the spreadsheet and the link from a Physical game
  assert.match(ui, /Back to all platforms/); assert.match(ui, /class="hw-plat/); assert.match(ui, /Backups do not include pictures/); assert.match(ui, /Show on the tile/);
  assert.match(ui, /Import hardware from a spreadsheet/); assert.match(ui, /export\.csv/);
  assert.match(read('public/index.html'), /data-hw-act="import"/); assert.match(read('public/index.html'), /data-hw-act="export"/);
  assert.match(read('public/physical.js'), /data-open-hw/); assert.match(read('public/collect.js'), /required_hardware_id/);
});
