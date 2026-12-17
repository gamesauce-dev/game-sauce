// Hiding a game far down a large platform must not move the view or redraw the grid, and the blocks loaded afterwards must neither skip nor
// repeat a game. The browser tests need the test browser (npx playwright install chromium) and are skipped without it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-grid-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'gradmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'gr-admin-password-1';

const GAMES = 2300;
let server, base, db, tok, uid, browser;
const call = async (p, { method = 'GET', body } = {}) => (await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined })).json();

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
  tok = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'gradmin', password: 'gr-admin-password-1' }) })).json()).token;
  uid = db.prepare('SELECT id FROM users').get().id;
  const platform = db.prepare("SELECT id FROM platforms WHERE slug = 'arcade'").get()?.id ?? db.prepare('SELECT id FROM platforms LIMIT 1').get().id;
  const add = db.prepare('INSERT INTO roms (platform_id, title, sort_title, filename, storage_path, size_bytes) VALUES (?, ?, ?, ?, ?, 1)');
  db.transaction(() => { for (let i = 1; i <= GAMES; i++) { const n = String(i).padStart(4, '0'); add.run(platform, `Game ${n}`, `game ${n}`, `g${n}.zip`, `none/g${n}.zip`); } })();
  try { const { chromium } = await import('playwright'); browser = await chromium.launch(); } catch { browser = null; }
});
after(async () => { await browser?.close(); server?.closeAllConnections(); await new Promise((r) => server?.close(r)); db?.close(); try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* temp */ } });

const reset = () => { db.prepare('DELETE FROM hidden_roms').run(); db.prepare('UPDATE roms SET hidden_all = 0').run(); };

test('the list can say which of a few games still belong in it', async () => {
  reset();
  const [a, b] = db.prepare('SELECT id FROM roms ORDER BY id LIMIT 2').all().map((r) => r.id);
  await call(`/api/roms/${a}/hide`, { method: 'POST' });
  const now = await call(`/api/roms?ids=${a},${b}`);
  assert.deepEqual(now.items.map((r) => r.id), [b]);
  assert.equal(now.total, 1);
  assert.deepEqual((await call(`/api/roms?ids=${a},${b}&hidden=only`)).items.map((r) => r.id), [a]);
  assert.equal((await call('/api/roms?ids=')).total, 0, 'an empty list of ids matches nothing, not everything');
  assert.equal((await call('/api/roms?ids=1)%20OR%201=1--')).total, 0, 'only numbers get through');
  reset();
});

async function open(look) {
  await call('/api/prefs/ui_mode', { method: 'PUT', body: { value: look } });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.request.post(base + '/api/auth/login', { data: { username: 'gradmin', password: 'gr-admin-password-1' } });
  await context.route(/^https:\/\//, (route) => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await page.waitForSelector(look === 'modern' ? 'body.ui-modern' : '#view-library, #view-home', { state: 'attached' });
  await page.evaluate(() => { const b = document.querySelector('[data-mview="library"], [data-view="library"]'); b.click(); });
  await page.waitForSelector('#grid .card', { state: 'visible' });
  await page.waitForTimeout(400);
  return { page, context, errors };
}

const tiles = (page) => page.$$eval('#grid .card', (c) => c.map((x) => Number(x.dataset.rom)));
/** Scroll to the bottom until at least `n` tiles are there. */
async function loadTo(page, n) {
  for (let i = 0; i < 40; i++) {
    const have = await page.$$eval('#grid .card', (c) => c.length);
    if (have >= n) return;
    await page.$eval('#grid', (g) => { g.scrollTop = g.scrollHeight; });
    await page.waitForFunction((h) => document.querySelectorAll('#grid .card').length > h, have);
  }
}
/** Put tile `index` in the middle of the view, then start noting every scroll position and every tile taken out of the grid. */
async function watch(page, index) {
  await page.evaluate((i) => document.querySelectorAll('#grid .card')[i].scrollIntoView({ block: 'center' }), index);
  await page.waitForTimeout(700);
  return page.evaluate(() => {
    const g = document.querySelector('#grid');
    window.seen = { tops: [], removed: 0 };
    g.addEventListener('scroll', () => window.seen.tops.push(g.scrollTop));
    window.watcher?.disconnect();
    window.watcher = new MutationObserver((ms) => { for (const m of ms) window.seen.removed += [...m.removedNodes].filter((x) => x.classList?.contains('card')).length; });
    window.watcher.observe(g, { childList: true });
    return g.scrollTop;
  });
}
const still = async (page, top, removed, what) => {
  await page.waitForTimeout(500);
  const got = await page.evaluate(() => ({ top: document.querySelector('#grid').scrollTop, ...window.seen }));
  assert.ok(Math.abs(got.top - top) <= 1, `${what}: the view stayed (${top} -> ${got.top})`);
  assert.ok(got.tops.every((t) => Math.abs(t - top) <= 1), `${what}: and never jumped on the way (${got.tops.join(' ')})`);
  assert.equal(got.removed, removed, `${what}: only the tiles concerned were taken out`);
};
const clickHide = (page, id) => page.$eval(`#grid .card[data-rom="${id}"] [data-hide]`, (b) => { b.focus({ preventScroll: true }); b.click(); });
const gone = (page, id) => page.waitForSelector(`#grid .card[data-rom="${id}"]`, { state: 'detached' });
/** Scroll to the very end: what is on screen must be exactly what the server lists, in order. */
async function endMatches(page, query = '') {
  const want = [];
  for (let off = 0; ; off += 500) { const r = await call(`/api/roms?sort=title&limit=500&offset=${off}${query}`); want.push(...r.items.map((x) => x.id)); if (want.length >= r.total) break; }
  await loadTo(page, want.length);
  assert.deepEqual(await tiles(page), want, 'no game skipped or repeated by the later blocks');
}

for (const look of ['classic', 'modern']) {
  test(`hiding and unhiding far down a large list, ${look} look`, async (t) => {
    if (!browser) return t.skip('no test browser');
    reset();
    db.prepare("UPDATE roms SET title = 'Game ' || substr(filename, 2, 4)").run();
    const { page, context, errors } = await open(look);
    await loadTo(page, 1200);
    const before_ = await tiles(page);
    const top = await watch(page, 1100);
    assert.ok(top > 1000);
    await clickHide(page, before_[1100]);
    await gone(page, before_[1100]);
    await still(page, top, 1, 'hide');
    assert.equal((await tiles(page)).length, before_.length - 1);
    assert.match(await page.textContent('#result-count'), new RegExp(`^${GAMES - 1} `));
    assert.equal(await page.evaluate(() => Number(document.activeElement?.dataset.rom)), before_[1101], 'focus moved to the next game');

    // Actions that reload the list (selection mode here) keep the same tiles where they are.
    const reloadTop = await watch(page, 1100);
    await page.evaluate(() => document.querySelector('#select-toggle').click());
    await page.waitForSelector('#grid.selecting');
    await still(page, reloadTop, 0, 'reload');

    // Several at once, through the selection bar.
    const picked = (await tiles(page)).slice(1098, 1101);
    await page.evaluate((ids) => ids.forEach((id) => document.querySelector(`#grid .card[data-rom="${id}"] [data-select]`).click()), picked);
    const bulkTop = await watch(page, 1105);
    await page.evaluate(() => document.querySelector('#bulk-hide-btn').click());
    await gone(page, picked[2]);
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.seen.removed), 3);
    assert.ok(Math.abs(await page.$eval('#grid', (g) => g.scrollTop) - bulkTop) < 400, 'no jump after hiding several');
    await endMatches(page);

    // One game changed elsewhere: the reload redraws that tile alone.
    const toggleSelectMode = () => page.evaluate(() => document.querySelector('#select-toggle').click());
    const renamed = (await tiles(page))[1000];
    await toggleSelectMode();
    await page.waitForSelector('#grid:not(.selecting)');
    db.prepare("UPDATE roms SET title = 'Renamed' WHERE id = ?").run(renamed);
    const editTop = await watch(page, 1000);
    await toggleSelectMode();
    await page.waitForFunction((id) => document.querySelector(`#grid .card[data-rom="${id}"] .card-title`)?.textContent === 'Renamed', renamed);
    await still(page, editTop, 1, 'edit');

    // Hide from the details window.
    await toggleSelectMode();
    await page.waitForSelector('#grid:not(.selecting)');
    const drawerTop = await watch(page, 900), target = (await tiles(page))[900];
    await page.evaluate((id) => document.querySelector(`#grid .card[data-rom="${id}"]`).click(), target);
    await page.waitForSelector('#drawer [data-act="hide"]', { state: 'attached' });
    await page.evaluate(() => document.querySelector('#drawer [data-act="hide"]').click());
    await gone(page, target);
    await still(page, drawerTop, 1, 'hide from details');

    // Unhide, in the Hidden view.
    await page.evaluate(() => document.querySelector('[data-toggle="hidden"]').click());
    await page.waitForFunction(() => document.querySelectorAll('#grid .card').length === 5);
    const hidden = await tiles(page);
    await watch(page, 0);
    await clickHide(page, hidden[0]);
    await gone(page, hidden[0]);
    assert.deepEqual(await tiles(page), hidden.slice(1));
    assert.equal(await page.evaluate(() => window.seen.removed), 1);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test('a block on its way while a game is hidden is asked for again, so none is skipped', async (t) => {
  if (!browser) return t.skip('no test browser');
  reset();
  const { page, context, errors } = await open('classic');
  let release, seen;
  const held = new Promise((r) => { release = r; }), asked = new Promise((r) => { seen = r; });
  let first = true;
  // The second block is answered from before the hide, but delivered after it.
  await page.route(/\/api\/roms\?.*offset=200/, async (route) => {
    if (!first) return route.continue();
    first = false;
    const response = await route.fetch();
    seen();
    await held;
    await route.fulfill({ response });
  });
  await page.$eval('#grid', (g) => { g.scrollTop = g.scrollHeight; });
  await asked;
  const ids = await tiles(page);
  await clickHide(page, ids[50]);
  await gone(page, ids[50]);
  release();
  await endMatches(page);
  assert.deepEqual(errors, []);
  await context.close();
});

for (const look of ['classic', 'modern']) {
  test(`the list still scrolls behind an unpinned details window, ${look} look`, async (t) => {
    if (!browser) return t.skip('no test browser');
    reset();
    const { page, context, errors } = await open(look);
    await page.evaluate(() => document.querySelector('#grid .card').click());
    await page.waitForSelector('#drawer:not(.hidden)');
    await page.waitForSelector('#scrim:not(.hidden)');
    const box = await page.$eval('#grid', (g) => { const r = g.getBoundingClientRect(); return { x: r.left + 100, y: r.top + 200 }; });
    await page.mouse.move(box.x, box.y);
    await page.mouse.wheel(0, 600);
    await page.waitForFunction(() => document.querySelector('#grid').scrollTop >= 500);
    assert.equal(await page.$eval('#drawer', (d) => d.classList.contains('hidden')), false, 'the window stays open');
    await page.mouse.click(box.x, box.y);
    await page.waitForSelector('#drawer', { state: 'hidden' });
    assert.deepEqual(errors, []);
    await context.close();
  });
}
