import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-scanjob-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'sadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 's-admin-password-1';
delete process.env.GAMESAUCE_HASH_MODE;

let server, base, adminTok, userTok, db, sj, hj;
const call = async (p, { method = 'GET', body, token = adminTok } = {}) => {
  const res = await fetch(base + p, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  sj = await import('../src/lib/scanjob.js');
  hj = await import('../src/lib/hashjob.js');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (u, p) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).json()).token;
  adminTok = await login('sadmin', 's-admin-password-1');
  await call('/api/auth/users', { method: 'POST', body: { username: 'sam', password: 'sam-password-123', role: 'user' } });
  userTok = await login('sam', 'sam-password-123');
});
after(() => { server?.close(); try { db?.close(); } catch { /* shared */ } try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ } });

const at = (day, h, m = 0) => new Date(2026, 5, day, h, m);
const sched = (every_hours, extra = {}) => ({ every_hours, at: '03:00', since: at(1, 12).toISOString(), last_at: null, ...extra });

test('scanDue: off, and every few hours counted from when it was switched on or last ran', () => {
  assert.equal(sj.scanDue(sched(0), at(20, 3)), false);
  assert.equal(sj.scanDue(sched(6), at(1, 17, 59)), false, 'switching it on does not start a scan at once');
  assert.equal(sj.scanDue(sched(6), at(1, 18)), true);
  assert.equal(sj.scanDue(sched(1, { last_at: at(2, 10).toISOString() }), at(2, 10, 59)), false);
  assert.equal(sj.scanDue(sched(1, { last_at: at(2, 10).toISOString() }), at(2, 11)), true);
});

test('scanDue: daily and weekly start at the chosen time, and a missed one is caught up once', () => {
  assert.equal(sj.scanDue(sched(24), at(1, 23)), false, 'switched on at noon: today\'s 03:00 has gone and is not a missed run');
  assert.equal(sj.scanDue(sched(24), at(2, 2, 59)), false);
  assert.equal(sj.scanDue(sched(24), at(2, 3)), true);
  const ran = { last_at: at(2, 3).toISOString() };
  assert.equal(sj.scanDue(sched(24, ran), at(2, 20)), false);
  assert.equal(sj.scanDue(sched(24, ran), at(3, 3)), true);
  assert.equal(sj.scanDue(sched(24, ran), at(5, 15)), true, 'the server was off at 03:00');
  assert.equal(sj.scanDue(sched(24, { last_at: at(5, 15).toISOString() }), at(6, 3)), true, 'and the next night is as normal');
  assert.equal(sj.scanDue(sched(168), at(2, 3)), true, 'the first weekly run is at the next chosen time');
  assert.equal(sj.scanDue(sched(168, ran), at(8, 3)), false);
  assert.equal(sj.scanDue(sched(168, ran), at(9, 3)), true);
});

test('the scan schedule is for the admin only, is off by default, refuses nonsense and keeps what is not sent', async () => {
  assert.equal((await call('/api/admin/scan-schedule', { token: userTok })).status, 403);
  assert.equal((await call('/api/admin/scan-schedule', { method: 'PUT', token: userTok, body: { every_hours: 24 } })).status, 403);
  const s = (await call('/api/admin/scan-schedule')).body;
  assert.deepEqual([s.every_hours, s.at, s.last_at], [0, '03:00', null]);
  assert.equal((await call('/api/admin/scan-schedule', { method: 'PUT', body: { every_hours: 5 } })).status, 400);
  assert.equal((await call('/api/admin/scan-schedule', { method: 'PUT', body: { at: '24:00' } })).status, 400);
  const saved = (await call('/api/admin/scan-schedule', { method: 'PUT', body: { every_hours: 24, at: '02:30' } })).body;
  assert.deepEqual([saved.every_hours, saved.at], [24, '02:30']);
  const again = (await call('/api/admin/scan-schedule', { method: 'PUT', body: { every_hours: 24 } })).body;
  assert.deepEqual([again.at, again.since], ['02:30', saved.since], 'saving the same choice does not move the starting point');
});

test('a due scan adds the games a manual scan would, and is not run twice', async () => {
  const dir = path.join(TMP, 'roms'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Alpha.nes'), 'alpha');
  assert.equal((await call('/api/sources', { method: 'POST', body: { path: dir, platform_hint: 'nes' } })).status, 201);
  await call('/api/admin/scan-schedule', { method: 'PUT', body: { every_hours: 1 } });
  assert.equal(await sj.runDueScan(), false, 'not yet due');
  const later = new Date(Date.now() + 2 * 3600 * 1000);
  assert.equal(await sj.runDueScan(later), true);
  await hj.hashJobIdle();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM roms').get().n, 1);
  const s = (await call('/api/admin/scan-schedule')).body;
  assert.deepEqual([s.last_at, s.last_added, s.last_error], [later.toISOString(), 1, null]);
  assert.equal(await sj.runDueScan(later), false);
});

test('an unreachable source folder is reported', async () => {
  fs.rmSync(path.join(TMP, 'roms'), { recursive: true, force: true });
  assert.equal(await sj.runDueScan(new Date(Date.now() + 4 * 3600 * 1000)), true);
  assert.match((await call('/api/admin/scan-schedule')).body.last_error, /not reachable/);
});

test('the manual Scan all and the scheduled scan share one path, and the server starts the scheduler', () => {
  assert.match(read('src/routes/sources.js'), /rescanAll\(/);
  assert.match(read('src/server.js'), /startScanScheduler\(\)/);
});

test('saving the folder settings on the Backups page leaves the schedule alone', async () => {
  await call('/api/backup/settings', { method: 'PUT', body: { interval_hours: 168, keep: 7, dir: '' } });
  const saved = (await call('/api/backup/settings', { method: 'PUT', body: { keep: 3, dir: '' } })).body.settings;
  assert.deepEqual([saved.interval_hours, saved.keep], [168, 3]);
});

test('Settings: a clock tile holds all four schedules, and the other pages link to it', () => {
  const app = read('public/app.js'), html = read('public/index.html');
  assert.match(app, /id: 'schedules', label: 'Schedules',\s+mi: 'clock'/);
  assert.ok(fs.existsSync(new URL('../public/modern/icons/clock.svg', import.meta.url)));
  const panel = html.slice(html.indexOf('id="mod-schedules"'), html.indexOf('id="mod-images"'));
  for (const id of ['sched-backup-interval', 'hash-save', 'sched-imgc-save', 'sched-scan-every']) assert.ok(panel.includes(`id="${id}"`), id);
  for (const id of ['backup-keep', 'backup-to-schedules', 'imgc-save', 'imgc-to-schedules']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(!html.includes('id="backup-interval"') && !html.includes('name="imgc-mode"'), 'timing is set only under Schedules');
  assert.ok(!html.includes('id="mod-hashing"'));
});
