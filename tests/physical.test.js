import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-physical-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'padmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'p-admin-password-1';

let server, base, adminTok, annTok, db, phys, adminId;
const call = async (p, { method = 'GET', body, token = adminTok } = {}) => {
  const res = await fetch(base + p, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  phys = await import('../src/lib/physical.js');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  adminTok = await login('padmin', 'p-admin-password-1');
  adminId = db.prepare("SELECT id FROM users WHERE username = 'padmin'").get().id;
  await call('/api/auth/users', { method: 'POST', body: { username: 'ann', password: 'ann-password-12', role: 'user' } });
  annTok = await login('ann', 'ann-password-12');
});
after(() => { server?.close(); try { db?.close(); } catch { /* shared */ } try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ } });

test('platform names in a CSV resolve to Library platforms (slugs, names, short names, common spellings)', () => {
  assert.equal(phys.resolvePlatform('SNES'), 'snes');
  assert.equal(phys.resolvePlatform('Super Nintendo'), 'snes');
  assert.equal(phys.resolvePlatform('Mega Drive'), 'genesis');
  assert.equal(phys.resolvePlatform('Sega Genesis / Mega Drive'), 'genesis');
  assert.equal(phys.resolvePlatform('PSX'), 'ps1');
  assert.equal(phys.resolvePlatform('PS2'), 'ps2');
  assert.equal(phys.resolvePlatform('Xbox 360'), 'xbox360');
  assert.equal(phys.resolvePlatform('PS5 Pro'), 'ps5');
  assert.equal(phys.resolvePlatform('Game Boy Advance'), 'gba');
  assert.equal(phys.resolvePlatform('not a console'), null);
  assert.equal(phys.resolvePlatform(''), null);
});

const CSV = 'Platform,Game,Region,Notes\nSNES,Super Mario World,PAL,boxed\nMega Drive,Sonic the Hedgehog,,\nPS2,Gran Turismo 4,PAL,\nSNES,Super Mario World,PAL,duplicate row\nAmiga 9000,Nope,,\nPS2,,,\n';

test('import: the preview saves nothing; applying adds, counts repeats and skips, and a re-import changes nothing', async () => {
  const pre = await call('/api/physical/import', { method: 'POST', body: { csv: CSV } });
  assert.equal(pre.status, 200);
  assert.equal(pre.body.applied, false); assert.equal(pre.body.games, 4); assert.equal(pre.body.added, 4, 'a row is a copy: the second Super Mario World is not merged away');
  assert.equal(pre.body.skipped, 2);
  assert.ok(pre.body.problems.some((p) => /Unknown platform/.test(p.reason)));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM physical_games').get().n, 0);

  const ok = await call('/api/physical/import', { method: 'POST', body: { csv: CSV, apply: true } });
  assert.equal(ok.body.added, 4);
  await phys.matchJobIdle();
  const again = await call('/api/physical/import', { method: 'POST', body: { csv: CSV, apply: true } });
  assert.equal(again.body.added, 0); assert.equal(again.body.unchanged, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM physical_games').get().n, 4);
  // the later tests count one Super Mario World
  db.prepare("DELETE FROM physical_games WHERE notes = 'duplicate row'").run();
});

test('import: a CSV without the right columns is refused with a plain reason', async () => {
  const r = await call('/api/physical/import', { method: 'POST', body: { csv: 'Foo,Bar\n1,2\n' } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Platform and Game Title/);
  assert.equal((await call('/api/physical/import', { method: 'POST', body: { csv: '' } })).status, 400);
});

test('listing: platform chips with counts, platform filter, search, sort and letters', async () => {
  const info = (await call('/api/physical')).body;
  assert.deepEqual(info.platforms.map((p) => p.slug).sort(), ['genesis', 'ps2', 'snes']);
  assert.equal(info.counts.total, 3);
  assert.ok(info.platforms.every((p) => p.family && p.name), 'family and name come from the Library platform table');
  const snes = (await call('/api/physical/games?platforms=snes')).body;
  assert.equal(snes.total, 1); assert.equal(snes.items[0].title, 'Super Mario World');
  assert.equal((await call('/api/physical/games?platforms=snes,ps2')).body.total, 2);
  assert.equal((await call('/api/physical/games?q=sonic')).body.total, 1);
  assert.equal((await call('/api/physical/games?q=pal')).body.total, 2, 'search reads the region');
  const all = (await call('/api/physical/games')).body;
  assert.deepEqual(all.items.map((g) => g.title), ['Gran Turismo 4', 'Sonic the Hedgehog', 'Super Mario World']);
  assert.equal(all.letters.G, 1); assert.equal(all.letters.S, 2);
  assert.equal((await call('/api/physical/games?letter=G')).body.total, 1);
});

test('each person has their own shelf', async () => {
  assert.equal((await call('/api/physical/games', { token: annTok })).body.total, 0);
  const mine = (await call('/api/physical/games')).body.items[0];
  assert.equal((await call(`/api/physical/games/${mine.id}`, { token: annTok })).status, 404);
  assert.equal((await call(`/api/physical/games/${mine.id}`, { method: 'DELETE', token: annTok })).status, 404);
  assert.equal((await call(`/api/physical/games/${mine.id}`, { method: 'PATCH', token: annTok, body: { title: 'Mine now' } })).status, 404);
});

test('adding by hand, editing, favouriting and removing', async () => {
  assert.equal((await call('/api/physical/games', { method: 'POST', body: { platform: 'zzz', title: 'X' } })).status, 400);
  const g = await call('/api/physical/games', { method: 'POST', body: { platform: 'Game Boy', title: 'Tetris', region: 'EU', year: 1989 } });
  assert.equal(g.status, 201); assert.equal(g.body.platform, 'gb'); assert.equal(g.body.release_year, 1989);
  assert.equal((await call('/api/physical/games', { method: 'POST', body: { platform: 'gb', title: 'tetris', region: 'eu' } })).status, 409, 'the same game twice');
  const up = await call(`/api/physical/games/${g.body.id}`, { method: 'PATCH', body: { favourite: true, notes: 'Boxed, manual', rating: 4, genre: 'Puzzle' } });
  assert.equal(up.status, 200); assert.equal(up.body.favourite, true); assert.equal(up.body.rating, 4);
  assert.equal((await call(`/api/physical/games/${g.body.id}`, { method: 'PATCH', body: { rating: 9 } })).status, 400);
  assert.equal((await call('/api/physical/games?favourites=1')).body.total, 1);
  assert.equal((await call(`/api/physical/games/${g.body.id}`, { method: 'DELETE' })).body.removed, true);
  assert.equal((await call(`/api/physical/games/${g.body.id}`)).status, 404);
  await phys.matchJobIdle();
});

test('a chosen match fills the details and the cover; clearing it empties them again', async () => {
  const g = (await call('/api/physical/games?q=sonic')).body.items[0];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const cacheImpl = async () => { const f = path.join(TMP, 'cover.png'); fs.writeFileSync(f, png); return f; };
  const m = await phys.applyMatch(adminId, g.id, { title: 'Sonic The Hedgehog', developer: 'Sonic Team', publisher: 'Sega', genre: 'Platformer', release_year: 1991, players: 1, rating: 4.2, description: 'A fast blue hedgehog.', cover_url: 'http://x/y.png', source: 'thegamesdb' }, { cacheImpl });
  assert.equal(m.matched, true); assert.equal(m.developer, 'Sonic Team'); assert.equal(m.release_year, 1991); assert.equal(m.has_cover, true);
  assert.equal(m.title, 'Sonic the Hedgehog', 'the person\'s own title is kept');
  const res = await fetch(base + m.cover_url, { headers: { Authorization: 'Bearer ' + adminTok } });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type') || '', /image\/png/);
  assert.equal((await fetch(base + m.cover_url, { headers: { Authorization: 'Bearer ' + annTok } })).status, 404, 'a cover is only served to its owner');
  assert.equal((await call('/api/physical/games?nocover=1')).body.total, 2);
  const cleared = await call(`/api/physical/games/${g.id}/match`, { method: 'DELETE' });
  assert.equal(cleared.body.matched, false); assert.equal(cleared.body.has_cover, false); assert.equal(cleared.body.developer, null);
});

test('the route takes the candidate the identify search returns', async () => {
  const g = (await call('/api/physical/games?q=gran')).body.items[0];
  assert.equal((await call(`/api/physical/games/${g.id}/match`, { method: 'POST', body: {} })).status, 400);
  const r = await call(`/api/physical/games/${g.id}/match`, { method: 'POST', body: { candidate: { title: 'Gran Turismo 4', publisher: 'Sony', release_year: 2004, source: 'igdb' } } });
  assert.equal(r.status, 200); assert.equal(r.body.publisher, 'Sony'); assert.equal(r.body.meta_source, 'igdb'); assert.equal(r.body.matched, true);
});

test('the background lookup finds a match, and stamps games nothing was found for so they are not asked again', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const stub = { enrichImpl: async () => null, cacheImpl: async () => null };
  phys.addPhysical(adminId, { platform: 'snes', title: 'Found Game' }); phys.addPhysical(adminId, { platform: 'snes', title: 'Lost Game' });
  await phys.matchJobIdle();   // the run the two adds started (real providers, none configured in a test)
  db.prepare('UPDATE physical_games SET meta_source = NULL, meta_tried_at = NULL, cover_path = NULL').run();
  const asked = [];
  const enrichImpl = async ({ title, platform }) => { asked.push(`${platform.slug}:${title}`); return title === 'Found Game' ? { title, publisher: 'Nintendo', release_year: 1992, source: 'stub' } : null; };
  phys.startMatchJob({ ...stub, enrichImpl });
  await phys.matchJobIdle();
  assert.deepEqual(asked.sort(), ['snes:Found Game', 'snes:Lost Game']);
  const rows = Object.fromEntries(db.prepare('SELECT title, meta_source, meta_tried_at, publisher FROM physical_games').all().map((r) => [r.title, r]));
  assert.equal(rows['Found Game'].meta_source, 'stub'); assert.equal(rows['Found Game'].publisher, 'Nintendo');
  assert.equal(rows['Lost Game'].meta_source, null); assert.ok(rows['Lost Game'].meta_tried_at);
  asked.length = 0;
  phys.startMatchJob({ ...stub, enrichImpl }); await phys.matchJobIdle();
  assert.deepEqual(asked, [], 'nothing is asked twice');
  phys.startMatchJob({ retry: true, ...stub, enrichImpl }); await phys.matchJobIdle();
  assert.deepEqual(asked, ['snes:Lost Game'], 'retry asks about the ones nothing was found for');
});

test('replace removes shelf games the file no longer lists, only on platforms the file names', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  await call('/api/physical/import', { method: 'POST', body: { csv: 'Platform,Game\nSNES,A\nSNES,B\nPS2,C\n', apply: true } });
  await phys.matchJobIdle();
  const r = await call('/api/physical/import', { method: 'POST', body: { csv: 'Platform,Game\nSNES,A\n', apply: true, replace: true } });
  assert.equal(r.body.removed, 1);
  assert.deepEqual(db.prepare('SELECT title FROM physical_games ORDER BY title').all().map((x) => x.title), ['A', 'C']);
  await phys.matchJobIdle();
});

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('the Physical page: nav entries, view, CSV destination choice, shelf and tiles, and the app wiring', () => {
  const html = read('public/index.html'), app = read('public/app.js'), ph = read('public/physical.js'), css = read('public/physical.css'), modern = read('public/modern.js');
  assert.match(html, /data-view="physical"/); assert.match(html, /id="view-physical"/); assert.match(html, /href="\/physical\.css/);
  for (const id of ['ph-chips', 'ph-q', 'ph-sort', 'ph-shelf', 'ph-tiles', 'ph-letters']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /data-ph-density="comfortable"/); assert.match(html, /data-ph-density="compact"/); assert.match(html, /data-ph-view="shelf"/); assert.match(html, /id="ph-top"/);
  assert.match(html, /id="ph-heading"/); assert.doesNotMatch(html, /id="ph-total"/, 'no total above the search: the heading carries it'); assert.doesNotMatch(html, /id="ph-views"/);
  // CSV tools: one box, a Digital / Physical choice
  assert.match(html, /name="dgc-dest" value="digital"/); assert.match(html, /name="dgc-dest" value="physical"/);
  assert.match(app, /\/physical\/import/); assert.match(app, /physical\.importSummary/);
  // wired into the app like Digital: view switch, details window state, previous / next, saved view, Modern bar
  assert.match(app, /import \* as physical from '\.\/physical\.js'/); assert.match(app, /if \(view === 'physical'\) physical\.load\(\);/);
  assert.match(app, /return physical\.step\(dir\);/); assert.match(app, /state\.openPhysical = null; physical\.forgetOpen\(\);/);
  assert.match(app, /'digital', 'physical', 'hardware', 'messages']\.includes\(saved\.view\)/);
  assert.match(modern, /view: 'physical', icon: 'physical-shelf'/); assert.ok(fs.existsSync(new URL('../public/modern/icons/physical-shelf.svg', import.meta.url)));
  assert.match(read('public/styles.css'), /body\.play-only \.nav-item\[data-view="physical"\]/);
  // chips mirror the Library's (families, then platforms of the open family, several at once); identify uses the Library's search
  assert.match(ph, /data-ph-chip-fam/); assert.match(ph, /data-ph-chip-plat/); assert.match(read('public/identify.js'), /'\/metadata\/search'/); assert.match(ph, /wireIdentify\(body, \{ idp: 'ph'/); assert.match(ph, /\/physical\/games\/\$\{id\}\/match/);
  // the shelf: spines that pull out and turn to show the cover, plates by platform, no cover fetched until a game is opened
  assert.match(ph, /classList\.add\('is-open'\)/); assert.match(css, /\.ph-spine\.is-open \{ width: var\(--ow, 118px\);/); assert.match(css, /@keyframes ph-drop/);
  assert.match(css, /prefers-reduced-motion/); assert.match(ph, /ROWS_AT_A_TIME/);
  const spine = ph.slice(ph.indexOf('function spineHtml'), ph.indexOf('const rowHtml'));
  assert.ok(spine.length > 200 && (spine.match(/<img/g) || []).length === 1 && spine.includes('class="ph-sp-art"'), 'the only picture in a spine is its own spine art: covers load only for the opened game');
});

test('Modern: the Physical page uses icons with hover words (reusing the icon set); Classic keeps its words', () => {
  const modern = read('public/modern.js'), mcss = read('public/modern.css'), ph = read('public/physical.js');
  for (const [sel, icon] of [['[data-ph-toggle="fav"]', 'favourite'], ['[data-ph-toggle="nocover"]', 'no-covers-2'], ['[data-ph-toggle="unmatched"]', 'issue'], ['[data-ph-act="lookup"]', 'fetch-metadata-3'], ['[data-ph-act="import"]', 'csv-import'], ['[data-ph-act="add"]', 'game-add'], ['#ph-id-go', 'search']]) {
    assert.ok(modern.includes(`['${sel.startsWith('#ph-') || sel.startsWith('#ph-edit') ? sel : '#view-physical ' + sel}', '${icon}']`), sel);
    assert.ok(fs.existsSync(new URL(`../public/modern/icons/${icon}.svg`, import.meta.url)), icon + '.svg is shipped');
  }
  for (const icon of ['grid', 'grid-condensed', 'physical-shelf', 'back-to-top']) assert.ok(mcss.includes(`url(/modern/icons/${icon}.svg)`), icon);
  assert.match(mcss, /html\[data-theme="light"\] body\.ui-modern \.ph-row \{ background: linear-gradient\(180deg, #e8e9ef, #ffffff/);
  assert.match(mcss, /body\.ui-modern \.ph-pill\[data-mi\] small \{ display: none; \}/);
  // the words are kept for Classic and become the hover text, with the counts
  assert.match(ph, /title="Show favourites \(\$\{n\(c\.favourites\)\}\)">★ Favourites/);
  assert.match(read('public/physical.css'), /#ph-id-q \{ padding-left: 0\.7143rem; \}/);
});

test('a match brings the spine picture; it is served only to its owner, counted, filterable and cleared with the match', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const a = phys.addPhysical(adminId, { platform: 'ps2', title: 'Spine Game' }); const b = phys.addPhysical(adminId, { platform: 'ps2', title: 'Plain Game' });
  await phys.matchJobIdle();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const seen = [];
  const cacheImpl = async (url, kind) => { seen.push(kind + ':' + url); const f = path.join(TMP, kind + '.png'); fs.writeFileSync(f, png); return f; };
  const m = await phys.applyMatch(adminId, a.id, { title: 'Spine Game', publisher: 'X', cover_url: 'http://x/c.png', media: { box2d: 'http://x/c.png', spine: 'http://x/s.png' }, source: 'launchbox' }, { cacheImpl });
  assert.deepEqual(seen.sort(), ['box2d:http://x/c.png', 'spine:http://x/s.png']);
  assert.equal(m.has_spine, true); assert.match(m.spine_url, /^\/api\/physical\/spine\/\d+/);
  const res = await fetch(base + m.spine_url, { headers: { Authorization: 'Bearer ' + adminTok } });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type') || '', /image\/png/);
  assert.equal((await fetch(base + m.spine_url, { headers: { Authorization: 'Bearer ' + annTok } })).status, 404, 'only the owner');
  assert.equal((await call('/api/physical')).body.counts.spines, 1);
  const only = (await call('/api/physical/games?spine=1')).body;
  assert.equal(only.total, 1); assert.equal(only.items[0].title, 'Spine Game');
  assert.equal((await call('/api/physical/games')).body.items.find((g) => g.title === 'Plain Game').has_spine, false);
  const cleared = await call(`/api/physical/games/${a.id}/match`, { method: 'DELETE' });
  assert.equal(cleared.body.has_spine, false); assert.equal((await call('/api/physical')).body.counts.spines, 0);
  assert.equal(b.has_spine, false);
});

test('the lookup run adds a spine to a matched game without touching its details, and asks once', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const g = phys.addPhysical(adminId, { platform: 'snes', title: 'Edited By Hand' });
  await phys.matchJobIdle();
  db.prepare("UPDATE physical_games SET meta_source = 'manual', genre = 'My own genre', spine_path = NULL, spine_tried_at = NULL, spine_url = NULL WHERE id = ?").run(g.id);
  const providers = await import('../src/lib/providers.js');
  const realEnabled = Object.getOwnPropertyDescriptor(providers.launchbox, 'enabled');
  Object.defineProperty(providers.launchbox, 'enabled', { get: () => true, configurable: true });   // as if the LaunchBox database were downloaded
  try {
    const asked = []; let enriched = 0;
    const spineImpl = async (r) => { asked.push(r.title); return 'http://x/spine.png'; };
    const cacheImpl = async () => { const f = path.join(TMP, 'sp2.png'); fs.writeFileSync(f, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')); return f; };
    phys.startMatchJob({ spineImpl, cacheImpl, enrichImpl: async () => { enriched++; return null; } }); await phys.matchJobIdle();
    assert.deepEqual(asked, ['Edited By Hand']); assert.equal(enriched, 0, 'a matched game is not looked up again, only its spine');
    const row = db.prepare('SELECT genre, meta_source, spine_path, spine_tried_at FROM physical_games WHERE id = ?').get(g.id);
    assert.equal(row.genre, 'My own genre'); assert.equal(row.meta_source, 'manual'); assert.ok(row.spine_path && row.spine_tried_at);
    asked.length = 0; phys.startMatchJob({ spineImpl, cacheImpl }); await phys.matchJobIdle();
    assert.deepEqual(asked, [], 'asked once');
    // a game with no spine anywhere is stamped, so it is not asked again either; retry asks again
    db.prepare("UPDATE physical_games SET spine_path = NULL, spine_url = NULL, spine_tried_at = NULL WHERE id = ?").run(g.id);
    const none = async (r) => { asked.push(r.title); return null; };
    phys.startMatchJob({ spineImpl: none, cacheImpl }); await phys.matchJobIdle();
    phys.startMatchJob({ spineImpl: none, cacheImpl }); await phys.matchJobIdle();
    assert.deepEqual(asked, ['Edited By Hand'], 'stamped after one try');
    phys.startMatchJob({ retry: true, spineImpl: none, cacheImpl }); await phys.matchJobIdle();
    assert.deepEqual(asked, ['Edited By Hand', 'Edited By Hand'], 'retry asks again');
  } finally { Object.defineProperty(providers.launchbox, 'enabled', realEnabled); }
});

test('with the LaunchBox database there, a game nothing was found for is still asked about only once, not again with every game added', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const providers = await import('../src/lib/providers.js');
  const realEnabled = Object.getOwnPropertyDescriptor(providers.launchbox, 'enabled');
  const a = phys.addPhysical(adminId, { platform: 'ps3', title: 'Nothing Knows This' });
  await phys.matchJobIdle();
  db.prepare('UPDATE physical_games SET meta_tried_at = NULL, spine_tried_at = NULL, disc_tried_at = NULL, back_tried_at = NULL WHERE id = ?').run(a.id);
  Object.defineProperty(providers.launchbox, 'enabled', { get: () => true, configurable: true });
  try {
    const asked = [];
    const none = async () => null;
    const stub = { enrichImpl: async ({ title }) => { asked.push(title); return null; }, cacheImpl: none, spineImpl: none, discImpl: none, backImpl: none };
    phys.startMatchJob(stub); await phys.matchJobIdle();
    assert.deepEqual(asked, ['Nothing Knows This']);
    db.prepare("INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key) VALUES (?, 'ps3', 'Added Later', 'added later', 'later')").run(adminId);
    asked.length = 0; phys.startMatchJob(stub); await phys.matchJobIdle();
    assert.deepEqual(asked, ['Added Later'], 'only the new one');
    asked.length = 0; phys.startMatchJob(stub); await phys.matchJobIdle();
    assert.deepEqual(asked, []);
    phys.startMatchJob({ ...stub, retry: true }); await phys.matchJobIdle();
    assert.deepEqual(asked.sort(), ['Added Later', 'Nothing Knows This'], 'asking again on purpose still does');
  } finally { Object.defineProperty(providers.launchbox, 'enabled', realEnabled); }
});

test('a cleared match stays cleared: the next lookup run leaves the game alone until it is asked for again', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const a = phys.addPhysical(adminId, { platform: 'ps3', title: 'Matched Wrongly' });
  await phys.matchJobIdle();
  await phys.applyMatch(adminId, a.id, { title: 'Matched Wrongly', publisher: 'Wrong One', source: 'stub' }, { cacheImpl: async () => null });
  phys.clearMatch(adminId, a.id);
  const asked = [];
  const none = async () => null;
  const stub = { enrichImpl: async ({ title }) => { asked.push(title); return { title, publisher: 'Wrong One', source: 'stub' }; }, cacheImpl: none, spineImpl: none, discImpl: none, backImpl: none };
  phys.startMatchJob(stub); await phys.matchJobIdle();
  assert.deepEqual(asked, []);
  const row = () => db.prepare('SELECT meta_source, publisher FROM physical_games WHERE id = ?').get(a.id);
  assert.deepEqual(row(), { meta_source: null, publisher: null });
  phys.startMatchJob({ ...stub, retry: true }); await phys.matchJobIdle();
  assert.deepEqual(asked, ['Matched Wrongly'], 'Look up again for the shelf still asks');
});

test('clearing a match keeps the pictures you uploaded or imported, and removes the ones that came by themselves', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const { PNG } = await import('pngjs');
  const png = (w, h) => { const p = new PNG({ width: w, height: h }); p.data.fill(90); return PNG.sync.write(p); };
  const a = phys.addPhysical(adminId, { platform: 'ps3', title: 'Mine And Theirs' });
  await phys.matchJobIdle();
  const downloaded = path.join(TMP, 'downloaded-spine.png'); fs.writeFileSync(downloaded, png(60, 400));
  await phys.applyMatch(adminId, a.id, { title: 'Mine And Theirs', publisher: 'Wrong One', source: 'stub', media: { spine: 'http://x/s.png' } }, { cacheImpl: async () => downloaded });
  phys.setPhysicalArt(adminId, a.id, 'cover', png(300, 420));
  phys.setPhysicalArt(adminId, a.id, 'back', png(300, 421));
  const get = () => db.prepare('SELECT * FROM physical_games WHERE id = ?').get(a.id);
  // a copy that sharing brought from another account is not one you uploaded
  const copy = path.join(path.dirname(get().cover_path), `physical-${adminId}-${a.id}-disc-1.png`); fs.writeFileSync(copy, png(300, 300));
  db.prepare('UPDATE physical_games SET disc_path = ?, disc_locked = 0 WHERE id = ?').run(copy, a.id);
  const before = get();
  phys.clearMatch(adminId, a.id);
  const after = get();
  assert.equal(after.meta_source, null); assert.equal(after.publisher, null);
  for (const k of ['cover', 'back']) {
    assert.equal(after[`${k}_path`], before[`${k}_path`], `your ${k} stays`);
    assert.equal(after[`${k}_locked`], 1); assert.ok(fs.existsSync(after[`${k}_path`]));
  }
  assert.equal(after.cover_ar, before.cover_ar); assert.ok(after.cover_ar);
  assert.equal(after.spine_path, null); assert.equal(after.spine_ar, null); assert.ok(fs.existsSync(downloaded), 'a downloaded file may be used elsewhere');
  assert.equal(after.disc_path, null); assert.ok(!fs.existsSync(copy), 'the shared copy goes');
  // and you can still change or remove your own afterwards
  phys.setPhysicalArt(adminId, a.id, 'cover', png(300, 422));
  assert.ok(!fs.existsSync(before.cover_path));
  phys.removePhysicalArt(adminId, a.id, 'cover');
  assert.equal(get().cover_path, null);
});

test('Look up again for the shelf asks only about your own games, also while a run is already going', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const annId = db.prepare("SELECT id FROM users WHERE username = 'ann'").get().id;
  const put = (uid, title) => db.prepare("INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key, meta_tried_at) VALUES (?, 'snes', ?, ?, ?, '2020-01-01 00:00:00')").run(uid, title, title.toLowerCase(), title).lastInsertRowid;
  const mine = put(adminId, 'Admin Unmatched'), hers = put(annId, 'Member Unmatched');
  const asked = [];
  const none = async () => null;
  const stub = { enrichImpl: async ({ title }) => { asked.push(title); return null; }, cacheImpl: none, spineImpl: none, discImpl: none, backImpl: none };
  phys.startMatchJob({ ...stub, retry: true, userId: annId }); await phys.matchJobIdle();
  assert.deepEqual(asked, ['Member Unmatched']);
  asked.length = 0; phys.startMatchJob({ ...stub, retry: true, userId: adminId }); await phys.matchJobIdle();
  assert.deepEqual(asked, ['Admin Unmatched'], 'the admin too');
  // a game nobody has looked up yet is still looked up, whoever's it is
  db.prepare('UPDATE physical_games SET meta_tried_at = NULL WHERE id = ?').run(mine);
  asked.length = 0; phys.startMatchJob({ ...stub, retry: true, userId: annId }); await phys.matchJobIdle();
  assert.deepEqual(asked.sort(), ['Admin Unmatched', 'Member Unmatched']);
  // pressed while a run is going: it joins the queue, still for that person only
  db.prepare('UPDATE physical_games SET meta_tried_at = NULL WHERE id = ?').run(hers);
  let release; const held = new Promise((r) => { release = r; });
  asked.length = 0;
  phys.startMatchJob({ ...stub, enrichImpl: async ({ title }) => { asked.push(title); await held; return null; } });
  phys.startMatchJob({ retry: true, userId: adminId });
  release(); await phys.matchJobIdle();
  assert.deepEqual(asked.sort(), ['Admin Unmatched', 'Member Unmatched'], 'her one from the first run, then only the admin\'s again');
  // and the button itself: pressed by the member, the admin's game is left alone
  db.prepare("UPDATE physical_games SET meta_tried_at = '2020-01-01 00:00:00'").run();
  const r = await call('/api/physical/match', { method: 'POST', token: annTok, body: { retry: true } });
  assert.equal(r.status, 200);
  await phys.matchJobIdle();
  const tried = (id) => db.prepare('SELECT meta_tried_at FROM physical_games WHERE id = ?').get(id).meta_tried_at;
  assert.equal(tried(mine), '2020-01-01 00:00:00', 'untouched');
  assert.notEqual(tried(hers), '2020-01-01 00:00:00');
});

test('the shelf draws a real spine when there is one and the drawn spine otherwise', () => {
  const ph = read('public/physical.js'), css = read('public/physical.css'), modern = read('public/modern.js');
  assert.match(ph, /class="ph-sp-art"/); assert.match(ph, /g\.has_spine \? ' has-art' : ''/); assert.match(ph, /function onSpineLoad\(e\)/);
  assert.match(ph, /spine\.classList\.add\('art-ok'\)/); assert.match(ph, /img\.remove\(\); spine\.classList\.remove\('has-art'\)/, 'a picture that fails to load is dropped: the drawn spine stays');
  assert.match(css, /\.ph-spine\.art-ok \.ph-sp-band, \.ph-spine\.art-ok \.ph-sp-title \{ display: none; \}/);
  assert.match(ph, /data-ph-toggle="spine"/); assert.match(ph, /params\.set\('spine', '1'\)/);
  assert.ok(modern.includes("['#view-physical [data-ph-toggle=\"spine\"]', 'covers']"));
  const spine = ph.slice(ph.indexOf('function spineHtml'), ph.indexOf('const rowHtml'));
  assert.ok(spine.includes('loading="lazy"'), 'spine pictures load only as the rows come into view');
});

/** A PNG of a given size (all-black), just big enough for a header reader. */
function pngOf(w, h) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('the shape of a picture is read from its file, and recorded so the shelf can size spines and pulled-out covers exactly', async () => {
  await phys.matchJobIdle();
  const thin = path.join(TMP, 'thin.png'), tall = path.join(TMP, 'tall.png');
  fs.writeFileSync(thin, pngOf(118, 1902)); fs.writeFileSync(tall, pngOf(1164, 1893));
  assert.equal(phys.imageAspect(thin), 0.062); assert.equal(phys.imageAspect(tall), 0.6149);
  assert.equal(phys.imageAspect(path.join(TMP, 'missing.png')), null); assert.equal(phys.imageAspect(__filename_of()), null, 'not a picture');
  db.prepare('DELETE FROM physical_games').run();
  const g = phys.addPhysical(adminId, { platform: 'switch', title: 'Thin Spine' });
  await phys.matchJobIdle();
  const files = { box2d: tall, spine: thin };
  const m = await phys.applyMatch(adminId, g.id, { title: 'Thin Spine', cover_url: 'http://x/c.png', media: { box2d: 'http://x/c.png', spine: 'http://x/s.png' }, source: 'launchbox' }, { cacheImpl: async (url, kind) => files[kind] });
  assert.equal(m.spine_ar, 0.062); assert.equal(m.cover_ar, 0.6149);
  // pictures saved before shapes were recorded get theirs when the list is read, once
  db.prepare('UPDATE physical_games SET cover_ar = NULL, spine_ar = NULL WHERE id = ?').run(g.id);
  const item = (await call('/api/physical/games')).body.items.find((x) => x.id === g.id);
  assert.equal(item.spine_ar, 0.062); assert.equal(item.cover_ar, 0.6149);
  assert.equal(db.prepare('SELECT spine_ar FROM physical_games WHERE id = ?').get(g.id).spine_ar, 0.062, 'kept, not read again');
  const cleared = await call(`/api/physical/games/${g.id}/match`, { method: 'DELETE' });
  assert.equal(cleared.body.spine_ar, null); assert.equal(cleared.body.cover_ar, null);
});

function __filename_of() { return new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'); }

test('the shelf keeps every game of a platform the same size, from a per-platform table, and fits spine pictures to it', () => {
  const ph = read('public/physical.js'), css = read('public/physical.css');
  assert.match(ph, /const CASES = \{ dvd: \[190, 0\.074\]/); assert.match(ph, /switch: \[170, 0\.062\]/); assert.match(ph, /jewel: \[125, 0\.08\]/);
  // Wii, Wii U, Xbox, Xbox 360, GameCube and PS2 share one case, so they stand exactly alike
  assert.match(ph, /wii: 'dvd', wiiu: 'dvd', xbox: 'dvd', xbox360: 'dvd', gamecube: 'dvd', ps2: 'dvd'/);
  // PS3, PS4, PS5, Xbox One and Series are one height; the PlayStation cases are a little thicker than the Xbox ones
  assert.match(ph, /psbd: \[172, 0\.081\], xbbd: \[172, 0\.07\]/); assert.match(ph, /ps3: 'psbd', ps4: 'psbd', ps5: 'psbd', xboxone: 'xbbd', xboxseries: 'xbbd'/);
  assert.match(ph, /CASES\[PLATFORM_CASE\[g\.platform\]\] \|\| BOX_DEFAULT/); assert.match(ph, /S\.shapes\.get\(caseOf\(g\.platform\)\) \|\| share/);
  assert.doesNotMatch(ph.slice(ph.indexOf('function spineOf'), ph.indexOf('function buildRows')), /188 \+/, 'no per-game random height any more');
  assert.match(ph, /ht \* \(Number\(g\.cover_ar\) \|\| OPEN_DEFAULT_AR\)/);   // a pulled-out cover still opens at the cover's own shape
  assert.match(css, /\.ph-sp-art \{[^}]*object-fit: fill;/); assert.match(css, /font-size: clamp\(7px, calc\(var\(--w\) \* 0\.62\), 12\.5px\)/);
});

test('the platforms list carries every spine shape (so a kind of case is sized from the whole shelf), and a cover box takes its picture\'s shape', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const a = phys.addPhysical(adminId, { platform: 'wii', title: 'Shape A' }), b = phys.addPhysical(adminId, { platform: 'wiiu', title: 'Shape B' }); phys.addPhysical(adminId, { platform: 'snes', title: 'No Spine' });
  await phys.matchJobIdle();
  const f1 = path.join(TMP, 'sh1.png'), f2 = path.join(TMP, 'sh2.png'); fs.writeFileSync(f1, pngOf(76, 1000)); fs.writeFileSync(f2, pngOf(70, 1000));
  const files = { spine: f1 };
  await phys.applyMatch(adminId, a.id, { title: 'Shape A', media: { spine: 'http://x/a.png' }, source: 'launchbox' }, { cacheImpl: async () => f1 });
  await phys.applyMatch(adminId, b.id, { title: 'Shape B', media: { spine: 'http://x/b.png' }, source: 'launchbox' }, { cacheImpl: async () => f2 });
  void files;
  const info = (await call('/api/physical')).body;
  const by = Object.fromEntries(info.platforms.map((p) => [p.slug, p.spine_ars]));
  assert.deepEqual(by.wii, [0.076]); assert.deepEqual(by.wiiu, [0.07]); assert.deepEqual(by.snes, []);
  // filtering the list does not change the shapes the shelf has to size by
  assert.equal((await call('/api/physical/games?platforms=snes')).body.total, 1);
  assert.deepEqual((await call('/api/physical')).body.platforms.find((p) => p.slug === 'wii').spine_ars, [0.076]);
  const ph = read('public/physical.js');
  assert.match(ph, /spineShapes\(S\.platforms\)/); assert.match(ph, /aspect-ratio:\$\{g\.cover_ar\}/);
});

test('Physical tiles are the Library\'s standard tile (one size, the cover fills it), like the ROM and Digital libraries', () => {
  const ph = read('public/physical.js'), css = read('public/physical.css');
  const tile = ph.slice(ph.indexOf('const tileHtml'), ph.indexOf('function renderTiles'));
  assert.doesNotMatch(tile, /aspect-ratio|--cover/, 'a tile takes no shape or backdrop of its own');
  assert.doesNotMatch(css, /\.ph-card \.card-cover(?!-)[^{]*\{[^}]*(aspect-ratio|object-fit|filter)/, 'nothing overrides the shared tile\'s cover box');
  // a cover is trimmed from the bottom (in the shared tile), so the logo or banner at the top always shows
  assert.match(read('public/styles.css'), /\.card-cover img \{ width: 100%; height: 100%; object-fit: cover; object-position: top;/, 'the shared tile trims a cover from the bottom, for every library');
  assert.doesNotMatch(css, /\.ph-card \.card-cover img/, 'Physical adds nothing of its own to the cover');
});

test('on the shelf, clicking a pulled-out cover puts it back: the spine slides home and the details window closes', () => {
  const ph = read('public/physical.js');
  assert.ok(ph.includes("if (S.view === 'shelf' && S.openId === id && tile.classList.contains('is-open')) {") && /ctx\.closeDrawer\(\); return;\s+\}/.test(ph), 'a game that is not a disc case goes back at once');
  // closing the window is what puts the spine back (it clears the open spine and slides the shelf back)
  const fo = ph.slice(ph.indexOf('export function forgetOpen'), ph.indexOf('/* ───────────── loading'));
  assert.match(fo, /remove\('nav-current', 'is-open'\)/); assert.match(fo, /slideShelfBack\(\)/);
  assert.match(read('public/app.js'), /physical\.forgetOpen\(\)/);
});

test('the shelves do not re-pack or jump when a game is opened or put back, even with the details window pinned', () => {
  const ph = read('public/physical.js'), css = read('public/physical.css');
  // the width the shelves are packed for is the same with the pinned window open or closed (closed: the room it will take is already left)
  assert.match(ph, /const pinReserve = \(\) => \(ctx\?\.pinned\?\.\(\) && innerWidth > 720 \?/);
  assert.match(ph, /if \(\$\('#drawer'\)\?\.classList\.contains\('hidden'\)\) w -= pinReserve\(\);/);
  assert.match(ph, /host\.style\.maxWidth = pinReserve\(\) \? `\$\{S\.packW \+ 56\}px` : ''/, 'pinned: the shelves end where the window begins, open or closed');
  // a real redraw (a genuine resize, a favourite toggled) keeps your place and does not drop every spine in again
  assert.match(ph, /const rowsNeeded = \(top\) =>/);
  assert.match(ph, /renderShelf\(rowsNeeded\(top\), false\); sc\.scrollTop = top;/, 'a resize keeps the scroll position');
  assert.match(ph, /renderShelf\(keep \? rowsNeeded\(keepTop\) : 0, !keep\)/, 'a reload that keeps your place draws down to it, without the entrance animation');
  assert.match(ph, /host\.classList\.toggle\('no-anim', !animate\)/);
  assert.match(css, /\.ph-shelf\.no-anim \.ph-spine, \.ph-shelf\.no-anim \.ph-plate \{ animation: none; \}/);
  // opening and putting back never redraw: they only mark the spine (the redraw paths above are the only callers of renderShelf)
  const open = ph.slice(ph.indexOf('function pullOut'), ph.indexOf('function markCurrent'));
  assert.doesNotMatch(open, /renderShelf\(/); assert.doesNotMatch(ph.slice(ph.indexOf('export function forgetOpen'), ph.indexOf('/* ───────────── loading')), /renderShelf\(/);
});


test('shelf, disc cases (PS2 to PS5, Xbox to Series X|S): the pulled-out cover comes to the front, then opens (manual left, disc right); any other spine, or the open case, puts it back', () => {
  const ph = read('public/physical.js'), css = read('public/physical.css');
  assert.ok(ph.includes("const DISC = new Set(['ps2', 'ps3', 'ps4', 'ps5', 'xbox', 'xbox360', 'xboxone', 'xboxseries', 'gamecube', 'wii', 'wiiu', 'switch', 'switch2', 'ps1', 'psp', 'saturn', 'dreamcast', 'segacd', 'sega32x', 'genesis', 'mastersystem', '3ds', 'nds', 'psvita', 'gb', 'gbc', 'gba', 'n64']);"), 'exactly the disc-based platforms asked for');
  assert.ok(ph.includes('if (g && isDisc(g.platform) && CASE.id !== id) { showCase(id); return; }'), 'step 2: the pulled-out cover is clicked');
  assert.ok(ph.includes("el.addEventListener('click', onCaseClick)") && / {2}advanceCase\(\);\r?\n\}/.test(ph) && ph.includes("CASE.el.classList.add('is-open')"), 'step 3: the case in front is clicked and opens');
  assert.ok(/else ctx\.closeDrawer\(\);\s+\/\/ closing the details window puts the spine back too/.test(ph), 'the open case, clicked, goes back');
  assert.ok(ph.includes('if (CASE.id != null && CASE.id !== id) closeCase(true);'), 'another spine puts it back at any stage');
  const fo = ph.slice(ph.indexOf('export function forgetOpen'), ph.indexOf('/* ───────────── loading'));
  assert.match(fo, /closeCase\(true\)/); assert.ok(ph.includes('if (changed) closeCase(false);'), 'and so do closing the window and leaving the shelf view');
  // the open case: the cover swings away on its left edge, the manual is inside it (left), the disc is in the tray behind (right)
  for (const f of ['.ph-case.is-open .ph-case-cover { transform: scaleX(0);', '.ph-case.is-open .ph-case-inside { transform: translateX(-100%) scaleX(1);', '.ph-manual {', '.ph-disc {', '.ph-tray {']) assert.ok(css.includes(f), f);
  assert.ok(css.includes('.ph-case.is-open .ph-case-slide { transform: translateX(calc(var(--cw) / 2)); }'), 'the open pair is centred');
  assert.ok(/\.ph-case \{[^}]*z-index: 45;/.test(css), 'above the dimmed page, under the details window');
});

test('disc art: a disc game keeps its LaunchBox disc picture (cached, served only to its owner); other platforms never ask; clearing the match forgets it', async () => {
  const mk = async (platform, title) => (await call('/api/physical/games', { method: 'POST', body: { platform, title } })).body;
  const ps = await mk('ps4', 'Disc Art Test'), sn = await mk('snes', 'Cart Art Test');
  const png = path.join(TMP, 'disc.png'); fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  const kinds = []; const cacheImpl = async (url, kind) => { kinds.push(kind); return png; };
  const asked = []; const discImpl = async (r) => { asked.push(r.title); return 'http://x/disc.png'; };
  assert.equal(await phys.fetchDisc(adminId, ps.id, { cacheImpl, discImpl }), true);
  assert.deepEqual(kinds, ['disc']); assert.deepEqual(asked, ['Disc Art Test']);
  const one = (await call(`/api/physical/games/${ps.id}`)).body;
  assert.equal(one.has_disc, true); assert.match(one.disc_url, /^\/api\/physical\/disc\/\d+/);
  const mine = await fetch(base + one.disc_url, { headers: { Authorization: 'Bearer ' + adminTok } });
  assert.equal(mine.status, 200);
  assert.equal((await fetch(base + `/api/physical/disc/${ps.id}`, { headers: { Authorization: 'Bearer ' + annTok } })).status, 404, 'someone else\'s shelf');
  // a disc picture that arrives with a match for a cartridge game (SNES) is ignored: only disc platforms keep one
  await phys.applyMatch(adminId, sn.id, { title: 'x', media: { disc: 'http://x/d.png' }, source: 'test' }, { cacheImpl });
  assert.equal(db.prepare('SELECT disc_path FROM physical_games WHERE id = ?').get(sn.id).disc_path, null);
  assert.deepEqual(phys.DISC_PLATFORMS, ['ps2', 'ps3', 'ps4', 'ps5', 'xbox', 'xbox360', 'xboxone', 'xboxseries', 'gamecube', 'wii', 'wiiu', 'switch', 'switch2', 'ps1', 'psp', 'saturn', 'dreamcast', 'segacd', 'sega32x', 'genesis', 'mastersystem', '3ds', 'nds', 'psvita', 'gb', 'gbc', 'gba', 'n64']);
  assert.ok(read('public/physical.js').includes("const DISC = new Set(['ps2', 'ps3', 'ps4', 'ps5', 'xbox', 'xbox360', 'xboxone', 'xboxseries', 'gamecube', 'wii', 'wiiu', 'switch', 'switch2', 'ps1', 'psp', 'saturn', 'dreamcast', 'segacd', 'sega32x', 'genesis', 'mastersystem', '3ds', 'nds', 'psvita', 'gb', 'gbc', 'gba', 'n64']);"), 'the shelf and the server agree on which platforms have discs');
  phys.clearMatch(adminId, ps.id);
  const cleared = db.prepare('SELECT disc_path, disc_url, disc_tried_at FROM physical_games WHERE id = ?').get(ps.id);
  assert.deepEqual(cleared, { disc_path: null, disc_url: null, disc_tried_at: null });
  // the open case shows the picture once it has loaded, and the drawn disc is the fallback
  const js = read('public/physical.js'), css = read('public/physical.css');
  assert.ok(js.includes('class=\\"ph-disc-art\\"') || js.includes('class="ph-disc-art"')); assert.ok(css.includes('.ph-disc.has-art'));
});

test('the case closes before it goes back: the cover swings shut, then the case slides to its slot, which stays empty until it arrives', () => {
  const js = read('public/physical.js'), css = read('public/physical.css');
  assert.ok(js.includes("el.classList.remove('is-open'); el.classList.add('is-closing'); setTimeout(fly, 560)"));
  assert.ok(js.includes("fill: 'forwards'") && js.includes("spine?.classList.remove('is-fore')"));
  assert.ok(js.includes(".ph-spine.is-open:not(.is-fore)"), 'the slot keeps its width until the case is home');
  assert.ok(css.includes('.ph-case.is-closing .ph-case-slide'));
});

test('shelf, disc cases: a click on the pulled-out cover still works when the details window is not pinned (its dark layer covers the cover), and on a phone the case comes first', () => {
  const ph = read('public/physical.js');
  assert.ok(ph.includes("e.target.closest?.('#scrim')") && ph.includes("document.addEventListener('click'") && /showCase\(id\);\r?\n\}, true\);/.test(ph), 'a click on the dark layer over the open spine is a click on the cover');
  assert.ok(ph.includes("const narrow = () => matchMedia('(max-width: 720px)').matches"), 'phones are told apart from desktops');
  assert.ok(ph.includes("if (S.view === 'shelf' && narrow())") && ph.includes('closeCase(true); openDetail(id);'), 'phone: the case first, the details on its last tap');
});

test('the back of the case: a Back picture slot (upload, folder import, cut from a wrap), and a flat turn of the closed case to show it', () => {
  const ph = read('public/physical.js'), css = read('public/physical.css'), srv = read('src/lib/physical.js'), mig = read('src/migrations.js'), rt = read('src/routes/physical.js');
  assert.match(mig, /back_path/); assert.match(mig, /schema_version', '4[789]'/);
  assert.ok(srv.includes("back: { path: 'back_path'") && srv.includes('export function physicalBackPath') && srv.includes('has_back: Boolean(r.back_path)'));
  assert.ok(rt.includes("router.get('/back/:id'"));
  assert.ok(ph.includes('class="ph-case-rear"') && ph.includes('class="ph-case-turn"') && ph.includes('function turnCase()') && ph.includes("el.classList.toggle('is-back')"));
  assert.ok(ph.includes("['back', 'Back', g.back_locked"), 'the upload menu offers it for boxed games');
  assert.ok(css.includes('.ph-case.is-turning .ph-tray') && ph.includes("classList.add('is-turning')"), 'the disc tray does not show through while the case turns');
  assert.ok(css.includes('.ph-case.is-back .ph-case-front { transform: scaleX(0)') && css.includes('.ph-case.is-back .ph-case-rear { transform: scaleX(1)') && css.includes('.ph-case.is-open .ph-case-turn { display: none; }'), 'a flat turn, and not while the case is open');
});

test('back art: a boxed game keeps a looked-up back picture (cached, served only to its owner); other platforms never ask; the lookup is not stamped as tried when it found nothing and the database has no backs', async () => {
  const mk = async (platform, title) => (await call('/api/physical/games', { method: 'POST', body: { platform, title } })).body;
  const ps = await mk('ps3', 'Back Art Test'), sn = await mk('snes', 'Box Back Cart');
  const png = path.join(TMP, 'back.png'); fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  const kinds = []; const cacheImpl = async (url, kind) => { kinds.push(kind); return png; };
  assert.equal(await phys.fetchBack(adminId, ps.id, { cacheImpl, backImpl: async () => 'http://x/back.jpg' }), true); assert.deepEqual(kinds, ['back']);
  const one = (await call('/api/physical/games/' + ps.id)).body;
  assert.equal(one.has_back, true); assert.ok(one.back_url.startsWith('/api/physical/back/' + ps.id));
  assert.equal((await fetch(base + one.back_url, { headers: { Authorization: 'Bearer ' + adminTok } })).status, 200);
  assert.equal((await fetch(base + '/api/physical/back/' + ps.id, { headers: { Authorization: 'Bearer ' + annTok } })).status, 404, "someone else's shelf");
  // nothing found, and no LaunchBox database with backs: not stamped, so it is asked again after the database is updated
  const none = await mk('ps4', 'No Back Yet');
  assert.equal(await phys.fetchBack(adminId, none.id, { cacheImpl, backImpl: async () => null }), false);
  assert.equal(db.prepare('SELECT back_tried_at FROM physical_games WHERE id = ?').get(none.id).back_tried_at, null);
  // a back that arrives with a match for a cartridge game is ignored (no case to turn over)
  await phys.applyMatch(adminId, sn.id, { title: 'Box Back Cart', media: { back: 'http://x/b.jpg' }, source: 'test' }, { cacheImpl });
  assert.equal((await call('/api/physical/games/' + sn.id)).body.has_back, false);
  // the screen and the lookup are wired in
  const lbSrc = read('src/lib/physical.js'); assert.ok(lbSrc.includes('async function lookupBackDefault') && lbSrc.includes('export async function fetchBack') && lbSrc.includes('back_tried_at'));
  assert.ok(read('public/app.js').includes('with box backs'));
});

test('an Xbox One / Series disc has a Digital counterpart only when switched on; it leaves with the disc, and an off switch sticks', async () => {
  const mk = async (platform, title, extra = {}) => (await call('/api/physical/games', { method: 'POST', body: { platform, title, region: 'PAL', digital: true, ...extra } })).body;
  const dig = async () => (await call('/api/digital/games?store=xbox&hidden=show')).body.items;
  // nothing is added to Digital unless it is switched on
  const plain = (await call('/api/physical/games', { method: 'POST', body: { platform: 'xboxone', title: 'Twin Default', region: 'PAL' } })).body;
  assert.equal(plain.digital_possible, true); assert.equal(plain.digital_linked, false);
  assert.ok(!(await dig()).some((g) => g.name === 'Twin Default'));
  const a = await mk('xboxone', 'Twin Test One');
  assert.equal(a.digital_possible, true); assert.equal(a.digital_linked, true); assert.equal(a.digital_made, true);
  const row = (await dig()).find((g) => g.name === 'Twin Test One');
  assert.ok(row); assert.equal(row.platform, 'xone'); assert.ok(row.physical); assert.ok(row.disc_linked, 'the tile mark is for a disc linked from Physical');
  // taking the disc off the shelf takes the made counterpart out of Digital
  await call(`/api/physical/games/${a.id}`, { method: 'DELETE' });
  assert.ok(!(await dig()).some((g) => g.name === 'Twin Test One'));

  // a Digital game that was already there is only marked, and stays
  await call('/api/digital/games', { method: 'POST', body: { platform: 'xsx', title: 'Twin Test Two' } });
  const b = await mk('xboxseries', 'Twin Test Two');
  assert.equal(b.digital_linked, true); assert.equal(b.digital_made, false);
  assert.ok((await dig()).find((g) => g.name === 'Twin Test Two').disc_linked);
  await call(`/api/physical/games/${b.id}`, { method: 'DELETE' });
  // still in Digital, but no longer linked to a disc: no mark (a game only marked DISC in Digital never had one)
  const stay = (await dig()).find((g) => g.name === 'Twin Test Two');
  assert.ok(stay); assert.ok(!stay.disc_linked);

  // unticking removes a made one and stays off (bulk does not bring it back); removing it from Digital unlinks the disc
  const c = await mk('xboxone', 'Twin Test Three');
  const off = await call(`/api/physical/games/${c.id}/digital`, { method: 'PUT', body: { on: false } });
  assert.equal(off.body.digital_linked, false);
  assert.ok(!(await dig()).some((g) => g.name === 'Twin Test Three'));
  const bulk = await call('/api/physical/digital/all', { method: 'POST' });
  assert.ok(bulk.body.left_off >= 1);
  assert.ok(!(await dig()).some((g) => g.name === 'Twin Test Three'));
  await call(`/api/physical/games/${c.id}/digital`, { method: 'PUT', body: { on: true } });
  const made = (await dig()).find((g) => g.name === 'Twin Test Three');
  await call(`/api/digital/games/xbox/${made.app_id}`, { method: 'DELETE' });
  assert.equal((await call(`/api/physical/games/${c.id}`)).body.digital_linked, false);
  const ps = await mk('ps4', 'Twin Test Four');
  assert.equal(ps.digital_possible, false);
  assert.equal((await call(`/api/physical/games/${ps.id}/digital`, { method: 'PUT', body: { on: true } })).status, 400);
});

test('Xbox discs on the shelf from before get a counterpart in one go; the CSV option and Digital column decide for imports', async () => {
  const dig = async () => (await call('/api/digital/games?store=xbox&hidden=show')).body.items.map((g) => g.name);
  const add = (title, digital) => call('/api/physical/games', { method: 'POST', body: { platform: 'xboxone', title, digital } });
  await add('Bulk Old A', false); await add('Bulk Old B', false);
  db.prepare("UPDATE physical_games SET digital_off = 0 WHERE title LIKE 'Bulk Old %'").run();   // as if they were on the shelf before this existed
  assert.ok(!(await dig()).includes('Bulk Old A'));
  const all = await call('/api/physical/digital/all', { method: 'POST' });
  assert.ok(all.body.added >= 2);
  const names = await dig(); assert.ok(names.includes('Bulk Old A') && names.includes('Bulk Old B'));

  const csv = ['Platform,Game,Digital', 'Xbox One,Csv Yes One,', 'Xbox One,Csv No One,no', 'PS4,Csv Ps Four,yes', 'Xbox Series X|S,Csv Yes Two,yes'].join('\n');
  const prev = await call('/api/physical/import', { method: 'POST', body: { csv, digital: true } });
  assert.equal(prev.body.digital_on, 2); assert.equal(prev.body.digital_off, 1);
  assert.ok(!(await dig()).includes('Csv Yes One'));   // a preview saves nothing
  await call('/api/physical/import', { method: 'POST', body: { csv, apply: true, digital: true } });
  let after = await dig();
  assert.ok(after.includes('Csv Yes One') && after.includes('Csv Yes Two')); assert.ok(!after.includes('Csv No One')); assert.ok(!after.includes('Csv Ps Four'));
  // option off: nothing is added unless a row says yes
  const csv2 = ['Platform,Game,Digital', 'Xbox One,Csv Opt Off,', 'Xbox One,Csv Opt Yes,yes'].join('\n');
  await call('/api/physical/import', { method: 'POST', body: { csv: csv2, apply: true, digital: false } });
  after = await dig(); assert.ok(!after.includes('Csv Opt Off') && after.includes('Csv Opt Yes'));
});

test('review: only entries the shelf made and nobody touched are offered; nothing goes until confirmed, and only what is chosen', async () => {
  const mk = async (title) => (await call('/api/physical/games', { method: 'POST', body: { platform: 'xboxone', title, region: 'PAL', digital: true } })).body;
  const dig = async () => (await call('/api/digital/games?store=xbox&hidden=show')).body.items;
  const plain = await mk('Review Plain'), other = await mk('Review Other'), liked = await mk('Review Liked');
  await call('/api/digital/games', { method: 'POST', body: { platform: 'xone', title: 'Review Mine' } });
  const mine = await mk('Review Mine');
  assert.equal(mine.digital_made, false);
  const likedRow = (await dig()).find((g) => g.name === 'Review Liked');
  await call(`/api/digital/games/xbox/${likedRow.app_id}/mark`, { method: 'PUT', body: { field: 'favourite', value: true } });

  const rev = (await call('/api/physical/digital/review')).body;
  const offered = rev.remove.map((g) => g.title);
  assert.ok(offered.includes('Review Plain') && offered.includes('Review Other'));
  assert.ok(!offered.includes('Review Liked') && !offered.includes('Review Mine'));
  assert.ok(rev.kept.some((g) => g.title === 'Review Liked' && /favourited/.test(g.why)));
  assert.ok(rev.already_there >= 1);
  // a review changes nothing
  assert.ok((await dig()).some((g) => g.name === 'Review Plain'));

  // only the chosen one goes; ids that were not offered (a liked one, one that was already in Digital) are ignored
  const done = await call('/api/physical/digital/review', { method: 'POST', body: { ids: [plain.id, liked.id, mine.id] } });
  assert.equal(done.body.removed, 1);
  const names = (await dig()).map((g) => g.name);
  assert.ok(!names.includes('Review Plain'));
  assert.ok(names.includes('Review Other') && names.includes('Review Liked') && names.includes('Review Mine'));
  const p = (await call(`/api/physical/games/${plain.id}`)).body;
  assert.equal(p.digital_linked, false);   // the disc stays on the shelf and can be switched on again
  assert.equal(db.prepare('SELECT digital_off FROM physical_games WHERE id = ?').get(plain.id).digital_off, 0);
  // someone else's review never lists these
  assert.equal((await call('/api/physical/digital/review', { token: annTok })).body.remove.length, 0);
  void other;
});

test('bulk delete: several of your own Physical and Digital games at once; never anyone else\'s, and a disc takes its made counterpart with it', async () => {
  const mk = async (title, tok) => (await call('/api/physical/games', { method: 'POST', token: tok, body: { platform: 'xboxone', title, region: 'PAL', digital: true } })).body;
  const a = await mk('Bulk Del A'), b = await mk('Bulk Del B'), theirs = await mk('Bulk Del Theirs', annTok);
  const dig = async (tok) => (await call('/api/digital/games?store=xbox&hidden=show', { token: tok })).body.items.map((g) => g.name);
  assert.ok((await dig()).includes('Bulk Del A'));
  // Ann cannot delete the admin's games with their ids; only her own count
  const sneaky = await call('/api/physical/games/bulk-delete', { method: 'POST', token: annTok, body: { ids: [a.id, theirs.id] } });
  assert.equal(sneaky.body.removed, 1);
  assert.ok((await call(`/api/physical/games/${a.id}`)).body.title === 'Bulk Del A');
  const gone = await call('/api/physical/games/bulk-delete', { method: 'POST', body: { ids: [a.id, b.id, 999999] } });
  assert.equal(gone.body.removed, 2);
  assert.equal((await call(`/api/physical/games/${a.id}`)).status, 404);
  assert.ok(!(await dig()).includes('Bulk Del A') && !(await dig()).includes('Bulk Del B'), 'their made counterparts went with them');

  // Digital: console games go, Steam and unknown stores are ignored, nothing of Ann's is touched
  const d1 = (await call('/api/digital/games', { method: 'POST', body: { platform: 'xone', title: 'Bulk Dig One' } })).body;
  const d2 = (await call('/api/digital/games', { method: 'POST', body: { platform: 'xsx', title: 'Bulk Dig Two' } })).body;
  const dt = (await call('/api/digital/games', { method: 'POST', token: annTok, body: { platform: 'xone', title: 'Bulk Dig Ann' } })).body;
  const r = await call('/api/digital/games/bulk-delete', { method: 'POST', body: { items: [{ store: d1.store, app_id: d1.app_id }, { store: d2.store, app_id: d2.app_id }, { store: 'steam', app_id: '10' }, { store: 'weird', app_id: 'x' }, { store: dt.store, app_id: dt.app_id }] } });
  assert.equal(r.body.removed, 2);
  const names = await dig();
  assert.ok(!names.includes('Bulk Dig One') && !names.includes('Bulk Dig Two'));
  assert.ok((await dig(annTok)).includes('Bulk Dig Ann'));
});

test('a Digital console game can change title and console: marks and own details follow, a clash is refused, a linked disc stays linked for a title change only', async () => {
  const patch = (store, id, body, tok) => call(`/api/digital/games/${store}/${encodeURIComponent(id)}`, { method: 'PATCH', token: tok, body });
  const list = async () => (await call('/api/digital/games?store=xbox&hidden=show')).body.items;
  const g = (await call('/api/digital/games', { method: 'POST', body: { platform: 'xone', title: 'Rename Me' } })).body;
  await call(`/api/digital/games/xbox/${g.app_id}/mark`, { method: 'PUT', body: { field: 'favourite', value: true } });
  await patch('xbox', g.app_id, { developers: 'Some Studio' });

  const t = await patch('xbox', g.app_id, { name: 'Renamed Game' });
  assert.equal(t.status, 200); assert.equal(t.body.app_id, 'renamed-game-xone'); assert.equal(t.body.name, 'Renamed Game');
  let row = (await list()).find((x) => x.app_id === 'renamed-game-xone');
  assert.ok(row && row.favourite, 'the favourite mark moved with it');
  assert.ok(!(await list()).some((x) => x.app_id === g.app_id), 'nothing left under the old id');
  assert.equal((await call(`/api/digital/games/xbox/${g.app_id}`)).status, 404);

  const c = await patch('xbox', 'renamed-game-xone', { platform: 'xsx' });
  assert.equal(c.body.platform, 'xsx'); assert.equal(c.body.app_id, 'renamed-game-xsx');
  row = (await list()).find((x) => x.app_id === 'renamed-game-xsx');
  assert.equal(row.platform, 'xsx');
  assert.equal((await call('/api/digital/games/xbox/renamed-game-xsx')).body.custom?.developers?.[0] ?? (await call('/api/digital/games/xbox/renamed-game-xsx')).body.details?.developers?.[0], 'Some Studio');

  await call('/api/digital/games', { method: 'POST', body: { platform: 'xsx', title: 'Rename Other' } });
  assert.equal((await patch('xbox', 'renamed-game-xsx', { name: 'Rename Other' })).status, 409);
  assert.equal((await patch('xbox', 'renamed-game-xsx', { name: '   ' })).status, 400);
  assert.equal((await patch('xbox', 'renamed-game-xsx', { platform: 'nope' })).status, 400);
  assert.equal((await patch('xbox', 'renamed-game-xsx', { name: 'Hijack' }, annTok)).status, 404);   // someone else's list

  // a linked disc: a title change keeps the link, a console change lets it go
  const d = (await call('/api/physical/games', { method: 'POST', body: { platform: 'xboxone', title: 'Rename Disc', region: 'PAL', digital: true } })).body;
  assert.equal(d.digital_linked, true);
  await patch('xbox', 'rename-disc-xone', { name: 'Rename Disc Two' });
  assert.equal((await call(`/api/physical/games/${d.id}`)).body.digital_linked, true);
  await patch('xbox', 'rename-disc-two-xone', { platform: 'xsx' });
  assert.equal((await call(`/api/physical/games/${d.id}`)).body.digital_linked, false);
});

test('the case turn shows the spine: a spine face is built with the back, and it is drawn flat (no 3D) by script', () => {
  const js = fs.readFileSync(new URL('../public/physical.js', import.meta.url), 'utf8'), css = fs.readFileSync(new URL('../public/physical.css', import.meta.url), 'utf8');
  assert.ok(js.includes('class="ph-case-spine"') && js.includes('function spinCase(') && js.includes("spinCase(el, on ? 'back' : 'front')"));
  assert.ok(js.includes('const ratio = CASES[caseOf('), 'the spine is as thick as that kind of case');
  assert.ok(css.includes('.ph-case.is-spinning .ph-case-spine'));
  const spinCss = css.slice(css.indexOf('The case turning over shows its spine'));
  assert.ok(!/rotateY|preserve-3d|perspective/.test(spinCss), 'flat: some Linux web views draw 3D turns back to front');
  assert.ok(js.slice(js.indexOf('function spinCase(')).includes('reducedMotion()'), 'a person who asked for less motion gets the plain turn');
});

test('a pulled-out case goes away when its game is no longer on the list (another platform chosen, a filter set)', () => {
  const js = fs.readFileSync(new URL('../public/physical.js', import.meta.url), 'utf8');
  const load = js.slice(js.indexOf('export async function load('), js.indexOf('renderChips(); paintLetters(list.letters)'));
  assert.ok(load.includes('if (CASE.el && !CASE.lib && !S.byId.has(CASE.id)) {') && load.includes('closeCase(false);') && load.includes('if (S.openId === gone) ctx.closeDrawer();'), 'load() closes the case, and the details window, of a game that dropped off the list');
});

test('the open case works for more platforms, and from a Library tile with no shelf', () => {
  for (const slug of ['dreamcast', 'n64', '3ds', 'sega32x', 'ps1', 'psp', 'nds', 'gba']) assert.ok(phys.DISC_PLATFORMS.includes(slug), slug + ' has a case that opens');
  const ph = read('public/physical.js'), app = read('public/app.js');
  assert.ok(ph.includes('export function popCase(g, from, opts = {})') && ph.includes('export const hasCase = isDisc;'), 'the case can be brought out from anywhere, and the Library can ask which games have one');
  assert.ok(ph.includes("if (CASE.el && !CASE.lib && !S.byId.has(CASE.id)) {"), 'a Library case is not closed by the shelf reloading');
  assert.ok(ph.includes('else if (CASE.lib) closeCase(true);') && ph.includes("e.key === 'Escape' && CASE.lib"), 'a Library case goes back when clicked open, or on Escape');
  assert.ok(ph.includes('export function putCaseAway()') && app.includes('physical.putCaseAway();   // a case brought to the front'), 'the next and back arrows in the details window put the case away');
  assert.ok(app.includes('physical.hasCase(rom.platform)') && app.includes('data-case="${rom.id}"') && app.includes('physical.popCase('), 'the tile has a case button that brings the case out');
  assert.ok(app.includes("file('spine')") && app.includes("file('back')") && app.includes("file('disc')") && app.includes("file('manual')"), 'the case uses the spine, back, disc and manual kept for the Library game');
});

test('hide and favourite several shelf games at once: hidden games stay out of the list and the counts until Show hidden, and only the owner can change them', async () => {
  await phys.matchJobIdle();
  db.prepare('DELETE FROM physical_games').run();
  const a = phys.addPhysical(adminId, { platform: 'ps2', title: 'Hide Alpha' }), b = phys.addPhysical(adminId, { platform: 'ps2', title: 'Hide Beta' }), c = phys.addPhysical(adminId, { platform: 'snes', title: 'Hide Gamma' });
  await phys.matchJobIdle();
  assert.equal((await call('/api/physical/games/bulk-mark', { method: 'POST', body: { ids: [a.id, b.id], field: 'hidden', value: true } })).body.changed, 2);
  assert.deepEqual((await call('/api/physical/games')).body.items.map((g) => g.title), ['Hide Gamma'], 'hidden games are out of the list');
  assert.deepEqual((await call('/api/physical/games?hidden=show')).body.items.map((g) => g.title).sort(), ['Hide Alpha', 'Hide Beta', 'Hide Gamma'], 'Show hidden adds them');
  assert.deepEqual((await call('/api/physical/games?hidden=only')).body.items.map((g) => g.title).sort(), ['Hide Alpha', 'Hide Beta']);
  const info = (await call('/api/physical')).body;
  assert.equal(info.counts.hidden, 2); assert.equal(info.counts.total, 3, 'a shelf with hidden games is not empty');
  assert.deepEqual(info.platforms.map((p) => [p.slug, p.count]), [['snes', 1]], 'the chips count what shows');
  assert.equal((await call('/api/physical/games/bulk-mark', { method: 'POST', body: { ids: [a.id, b.id], field: 'hidden', value: false } })).body.changed, 2);
  assert.equal((await call('/api/physical/games')).body.items.length, 3, 'shown again');
  assert.equal((await call('/api/physical/games/bulk-mark', { method: 'POST', body: { ids: [a.id, c.id], field: 'favourite', value: true } })).body.changed, 2);
  assert.deepEqual((await call('/api/physical/games?favourites=1')).body.items.map((g) => g.title).sort(), ['Hide Alpha', 'Hide Gamma']);
  await call('/api/physical/games/bulk-mark', { method: 'POST', body: { ids: [a.id], field: 'favourite', value: false } });
  assert.equal((await call('/api/physical/games?favourites=1')).body.items.length, 1, 'turned off again');
  assert.equal((await call('/api/physical/games/bulk-mark', { method: 'POST', body: { ids: [a.id], field: 'title', value: true } })).status, 400, 'only the two marks');
  assert.equal((await call('/api/physical/games/bulk-mark', { method: 'POST', token: annTok, body: { ids: [a.id], field: 'hidden', value: true } })).body.changed, 0, "someone else's games are not touched");
  assert.equal((await call('/api/physical/games?hidden=only')).body.items.length, 0);
});

test('the Digital and Physical bars follow the Library: no ticker, the tools in the bar in the Library order, favourites and hide in the select bar', () => {
  const modern = read('public/modern.js'), css = read('public/modern.css'), html = read('public/index.html'), bulk = read('public/bulk.js'), dg = read('public/digital.js'), ph = read('public/physical.js');
  const order = (s, ids) => ids.map((i) => s.indexOf(i));
  const inc = (arr) => arr.every((v, i) => v > 0 && (i === 0 || v > arr[i - 1]));
  assert.ok(inc(order(modern.slice(modern.indexOf('function retool')), ['id="tl-q"', 'id="tl-reset"', 'id="tl-sort"', 'id="tl-fav"', 'id="tl-hidden"', 'id="tl-nocover"', '${filters}', 'id="tl-select"', '${actions}'])), 'search, clear, sort, favourites, hidden, no cover, the page\'s filters, select, then the page\'s actions');
  assert.match(css, /\.mb-btn\.tl-gap \{ margin-left: 0\.9rem; \}/, 'a little space before the actions');
  const lib = modern.slice(modern.indexOf('function buildLibraryTools'));
  assert.ok(inc(order(lib, ['id="tl-q"', 'id="tl-reset"', 'id="tl-sort"', 'id="tl-fav"', 'id="tl-hidden"', 'id="tl-nocover"', 'id="tl-select"'])), 'the Library has the same order');
  assert.match(css, /mb-tools #dg-bar, body\.ui-modern\.mb-tools #ph-bar \{ display: none; \}/, 'their own bar gives way to the tools in the bar');
  for (const bar of ['dg', 'ph']) {
    const seg = html.slice(html.indexOf(`id="${bar}-bar"`), html.indexOf(`id="${bar}-chips"`));
    assert.ok(inc(order(seg, [`id="${bar}-q"`, `id="${bar}-reset"`, `id="${bar}-sort"`, `id="${bar}-toggles"`, `id="${bar}-toggles-x"`, 'data-bulk-toggle'])), bar + ' bar: the same order in Classic');
  }
  for (const [file, src, toggles] of [['digital', dg, ['Show favourites', 'Show hidden games', 'Show console games with no cover']], ['physical', ph, ['Show favourites', 'Show hidden games', 'Show games with no cover']]]) for (const t of toggles) assert.ok(src.includes(`title="${t}`), `${file}: hover text "${t}"`);
  assert.ok(modern.includes("title=\"Show hidden games\"") && modern.includes('title="Show favourites"'));
  for (const a of ['fav-on', 'fav-off', 'hide', 'unhide']) assert.ok(bulk.includes(`data-bulk="${a}"`) && modern.includes(`.sel-bar [data-bulk="${a}"]`), a);
  assert.ok(bulk.includes('Add the selected games to your favourites') && bulk.includes('Remove the selected games from your favourites') && bulk.includes('Hide the selected games') && bulk.includes('Show the selected hidden games again'));
  assert.ok(dg.includes("'/digital/games/bulk-mark'") && ph.includes("'/physical/games/bulk-mark'"));
});

test('the Physical details window: no spine art row, the manual buttons are drawn once in Modern, and Digital says Platform like Physical', () => {
  const ph = read('public/physical.js'), dg = read('public/digital.js'), css = read('public/modern.css');
  assert.ok(!ph.includes("['Spine art'"), 'no spine row in the details table');
  assert.match(css, /body\.ui-modern \.ph-manual-box \.ibtn > svg \{ display: none; \}/, 'the drawn manual icons give way to the Modern icon set');
  assert.ok(!dg.includes('<span>Console</span>') && dg.includes('<span>Platform</span>${comboHtml('), 'Digital: Platform, not Console');
});

test('the video note in the details window has room above it and between its buttons', () => {
  const css = read('public/styles.css');
  assert.match(css, /#drawer-body \.vid-slot \{ margin-top: 1rem; \}/);
  assert.match(css, /#drawer-body \.vid-slot \.vid-note \{ margin: 0 0 0\.6rem; row-gap: 0\.7rem; \}/);
});


/* ───────── purchase and condition details ───────── */

test('purchase details: added with a game, read back, and the game is "complete in box" only when the box, manual and disc are all there', async () => {
  const r = await call('/api/physical/games', { method: 'POST', body: { platform: 'ps2', title: 'Buy Test One', price_paid: '12.5', price_currency: 'gbp', bought_from: ' CeX ', bought_on: '2024-03-09', condition: 'Good', inc_box: 1, inc_manual: 1, inc_media: 1, inc_inserts: 0 } });
  assert.equal(r.status, 201);
  const g = r.body;
  assert.equal(g.price_paid, 12.5); assert.equal(g.price_currency, 'GBP'); assert.equal(g.bought_from, 'CeX'); assert.equal(g.bought_on, '2024-03-09'); assert.equal(g.condition, 'Good');
  assert.deepEqual([g.inc_box, g.inc_manual, g.inc_media, g.inc_inserts], [1, 1, 1, 0]);
  assert.equal(g.complete, false, 'missing inserts: not complete');
  const p = await call(`/api/physical/games/${g.id}`, { method: 'PATCH', body: { inc_inserts: null } });
  assert.equal(p.body.complete, true, 'inserts not recorded do not count against it');
  const q = await call(`/api/physical/games/${g.id}`, { method: 'PATCH', body: { inc_manual: 0 } });
  assert.equal(q.body.complete, false);
});

test('purchase details: a game with none recorded shows null everywhere, and a plain edit leaves it so', async () => {
  const g = (await call('/api/physical/games', { method: 'POST', body: { platform: 'ps2', title: 'Buy Test Plain' } })).body;
  for (const f of ['price_paid', 'price_currency', 'bought_from', 'bought_on', 'condition', 'inc_box', 'inc_manual', 'inc_media', 'inc_inserts', 'complete']) assert.equal(g[f], null, f);
  const e = await call(`/api/physical/games/${g.id}`, { method: 'PATCH', body: { notes: 'x' } });
  assert.equal(e.body.price_paid, null);
});

test('purchase details: bad values are refused, a price needs a currency, and clearing the price clears its currency', async () => {
  const add = (extra) => call('/api/physical/games', { method: 'POST', body: { platform: 'ps2', title: 'Buy Test Bad ' + Math.random(), ...extra } });
  assert.equal((await add({ price_paid: -1, price_currency: 'GBP' })).status, 400);
  assert.equal((await add({ price_paid: 'abc', price_currency: 'GBP' })).status, 400);
  assert.equal((await add({ price_paid: 5, price_currency: 'XXX' })).status, 400);
  assert.equal((await add({ medium: 'vinyl' })).status, 400);
  assert.equal((await add({ completeness: 'mostly' })).status, 400);
  assert.equal((await add({ bought_on: '2024-02-31' })).status, 400, 'not a real date');
  assert.equal((await add({ bought_on: '2999-01-01' })).status, 400, 'not in the future');
  assert.equal((await add({ inc_box: 'maybe' })).status, 400);
  assert.equal((await add({ price_paid: 5 })).status, 400, 'no currency and no default: refused, not guessed');
  db.prepare("INSERT INTO user_prefs (user_id, key, value) VALUES (?, 'price_currency', 'EUR') ON CONFLICT(user_id, key) DO UPDATE SET value = 'EUR'").run(adminId);
  const g = (await add({ price_paid: '7,99' })).body;
  assert.equal(g.price_paid, 7.99); assert.equal(g.price_currency, 'EUR', 'the default currency fills in');
  const c = (await call(`/api/physical/games/${g.id}`, { method: 'PATCH', body: { price_paid: '' } })).body;
  assert.equal(c.price_paid, null); assert.equal(c.price_currency, null);
  db.prepare("DELETE FROM user_prefs WHERE user_id = ? AND key = 'price_currency'").run(adminId);
});

test('purchase details: the default currency is a preference from the fixed list, and shops are suggested from earlier entries, per person', async () => {
  assert.equal((await call('/api/prefs/price_currency', { method: 'PUT', body: { value: 'USD' } })).status, 200);
  assert.equal((await call('/api/prefs/price_currency', { method: 'PUT', body: { value: 'ZZZ' } })).status, 400);
  assert.equal(phys.defaultCurrency(adminId), 'USD');
  await call('/api/prefs/price_currency', { method: 'PUT', body: { value: null } });
  for (const [t, s] of [['Seller A', 'Retro Shop'], ['Seller B', 'Boot Sale'], ['Seller C', 'Retro Shop']]) await call('/api/physical/games', { method: 'POST', body: { platform: 'snes', title: t, bought_from: s } });
  const mine = (await call('/api/physical/sellers')).body.sellers;
  assert.equal(mine[0], 'Retro Shop', 'most used first');
  assert.ok(mine.includes('Boot Sale'));
  assert.ok(!(await call('/api/physical/sellers', { token: annTok })).body.sellers.includes('Boot Sale'), 'another person does not see these shops');
});

test('purchase details: a CSV can carry them, a filled cell updates and an empty one never wipes, a condition of your own is kept', async () => {
  const csv = 'Platform,Game,Price,Currency,Bought from,Bought on,Condition,Box,Has manual,Disc,Inserts\nSNES,Csv Buy A,£4.50,,Fair Shop,2023-05-01,Mint,yes,yes,yes,\nSNES,Csv Buy B,"3,00",EUR,,,Slightly scuffed,no,,yes,\nSNES,Csv Buy C,5,,,,,,,,\n';
  const prev = await call('/api/physical/import', { method: 'POST', body: { csv } });
  assert.equal(prev.status, 200); assert.equal(prev.body.applied, false);
  assert.equal(prev.body.details, 2, 'C has a price but no currency or default: its details are left out, and said so');
  assert.equal(prev.body.bad_details, 1);
  const r = await call('/api/physical/import', { method: 'POST', body: { csv, apply: true } });
  assert.equal(r.body.added, 3);
  const all = (await call('/api/physical/games?platforms=snes')).body.items;
  const A = all.find((x) => x.title === 'Csv Buy A'), B = all.find((x) => x.title === 'Csv Buy B'), C = all.find((x) => x.title === 'Csv Buy C');
  assert.equal(A.price_paid, 4.5); assert.equal(A.price_currency, 'GBP', 'a pound sign gives the currency'); assert.equal(A.condition, 'Mint'); assert.equal(A.completeness, 'CIB', 'the comes-with ticks give the completeness'); assert.equal(A.bought_from, 'Fair Shop'); assert.equal(A.complete, true);
  assert.equal(B.price_paid, 3); assert.equal(B.price_currency, 'EUR'); assert.equal(B.condition, 'Slightly scuffed'); assert.equal(B.notes, null); assert.equal(B.inc_box, 0); assert.equal(B.inc_media, 1);
  assert.equal(C.price_paid, null);
  const kept = await call('/api/physical/import', { method: 'POST', body: { csv: 'Platform,Game,Condition\nSNES,Csv Buy A,Poor\nSNES,Csv Buy B,\n', apply: true } });
  assert.equal(kept.body.updated, 0); assert.equal(kept.body.differing, 1);
  assert.deepEqual(kept.body.changes, [{ line: 2, title: 'Csv Buy A', platform: 'snes', field: 'Condition', from: 'Mint', to: 'Poor' }]);
  const again = await call('/api/physical/import', { method: 'POST', body: { csv: 'Platform,Game,Condition\nSNES,Csv Buy A,Poor\nSNES,Csv Buy B,\n', apply: true, overwrite: true } });
  assert.equal(again.body.updated, 1);
  const after = (await call('/api/physical/games?platforms=snes')).body.items;
  assert.equal(after.find((x) => x.title === 'Csv Buy A').condition, 'Poor');
  assert.equal(after.find((x) => x.title === 'Csv Buy A').price_paid, 4.5, 'other fields kept');
  assert.equal(after.find((x) => x.title === 'Csv Buy B').price_paid, 3, 'an empty cell wipes nothing');
});

test('the front end and the server agree on the fixed lists, and the new text is translated', async () => {
  const ui = await import('../public/collect.js');
  const server = await import('../src/lib/physicalfields.js');
  for (const list of ['REGIONS', 'MEDIA', 'COMPLETENESS', 'EDITIONS', 'CONDITIONS']) assert.deepEqual(ui[list], server[list], list);
  assert.deepEqual(ui.CURRENCIES, phys.CURRENCIES);
  for (const l of ['de', 'es', 'fr', 'it', 'ja', 'pt', 'zh']) {
    const j = JSON.parse(fs.readFileSync(new URL(`../public/lang/${l}.json`, import.meta.url), 'utf8'));
    for (const k of ['This copy', 'Purchase and value', 'Purchase Price', 'Purchase Source', 'Estimated Value', 'Completeness', 'Storage Location', 'Add a new one…', 'Other (type your own)…']) assert.ok(j[k], `${l}: ${k}`);
  }
});
