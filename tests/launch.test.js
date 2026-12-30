import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-launch-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'lnadmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'ln-admin-password-1';
// The launcher must never touch the real home folder or temp folder while tested.
const LTMP = path.join(TMP, 'launcher-tmp');
fs.mkdirSync(LTMP);
process.env.GAMESAUCE_LAUNCHER_TMP = LTMP;
process.env.GAMESAUCE_LAUNCHER_LOG = path.join(TMP, 'launcher.log');
process.env.GAMESAUCE_LAUNCHER_QUIET = '1';
process.env.GAMESAUCE_LAUNCHER_RESCUE = path.join(TMP, 'rescued');

let server, base, db, adminTok, memberTok, romId, launcher;
const ROM_BYTES = Buffer.from('pretend this is a super nintendo rom');

const call = async (p, { token, method = 'GET', body } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json().catch(() => null) : Buffer.from(await res.arrayBuffer()) };
};
const login = async (u, p) => (await call('/api/auth/login', { method: 'POST', body: { username: u, password: p } })).body.token;
const mint = async (token = adminTok) => (await call(`/api/roms/${romId}/launch`, { token, method: 'POST' }));
const linkFor = (m, extra = {}) => 'gamesauce://launch?' + new URLSearchParams({ server: base, token: m.token, platform: m.platform, ext: m.ext, title: m.title, ...extra });

// A stand-in "emulator": records what it was given, then exits.
const FAKE = path.join(TMP, 'fake-emulator.mjs');
const OUT = path.join(TMP, 'emulator-saw.json');
fs.writeFileSync(FAKE, `
import fs from 'node:fs';
const rom = process.argv[2];
fs.writeFileSync(${JSON.stringify(OUT)}, JSON.stringify({ rom, exists: fs.existsSync(rom), content: fs.existsSync(rom) ? fs.readFileSync(rom, 'utf8') : null, extra: process.argv.slice(3) }));
`);
const writeConfig = (emulators, servers = [base]) => {
  const f = path.join(TMP, `cfg-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(f, JSON.stringify({ servers, emulators }));
  return f;
};
const leftovers = () => fs.readdirSync(LTMP).filter((n) => n.startsWith('gamesauce-launch-'));

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  launcher = await import('../launcher/gamesauce-launcher.mjs');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  adminTok = await login('lnadmin', 'ln-admin-password-1');
  await call('/api/auth/users', { method: 'POST', token: adminTok, body: { username: 'lnmember', password: 'ln-member-pass-12', role: 'user' } });
  memberTok = await login('lnmember', 'ln-member-pass-12');

  const file = path.join(TMP, 'Test Game.sfc');
  fs.writeFileSync(file, ROM_BYTES);
  const snes = db.prepare("SELECT id FROM platforms WHERE slug = 'snes'").get().id;
  romId = db.prepare("INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes, sha1) VALUES ('Test Game','test game','Test Game.sfc',?,?,?,'ln1')")
    .run(snes, file, ROM_BYTES.length).lastInsertRowid;
});
after(async () => {
  await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
});

/* ───────────── server side ───────────── */

test('an admin gets a launch token describing the game; a member without download permission does not', async () => {
  const a = await mint();
  assert.equal(a.status, 200);
  assert.equal(a.body.platform, 'snes');
  assert.equal(a.body.ext, '.sfc');
  assert.equal(a.body.title, 'Test Game');
  assert.ok(a.body.token.length >= 40);
  const m = await mint(memberTok);
  assert.equal(m.status, 403);
  assert.match(m.body.error, /downloads are turned off/);
  assert.equal((await call('/api/roms/999999/launch', { token: adminTok, method: 'POST' })).status, 404);
  assert.equal((await call(`/api/roms/${romId}/launch`, { method: 'POST' })).status, 401, 'signed-out is refused');
});

test('a member allowed to download can get a token', async () => {
  const id = (await call('/api/auth/users', { token: adminTok })).body.users?.find?.((u) => u.username === 'lnmember')?.id
    ?? db.prepare("SELECT id FROM users WHERE username = 'lnmember'").get().id;
  await call(`/api/auth/users/${id}`, { token: adminTok, method: 'PATCH', body: { download: 'allow' } });
  assert.equal((await mint(memberTok)).status, 200);
  await call(`/api/auth/users/${id}`, { token: adminTok, method: 'PATCH', body: { download: 'default' } });
  assert.equal((await mint(memberTok)).status, 403);
});

test('the token fetches the ROM without a session, exactly once', async () => {
  const m = (await mint()).body;
  const first = await call(`/api/launch/${m.token}`);
  assert.equal(first.status, 200);
  assert.equal(first.body.toString(), ROM_BYTES.toString());
  const second = await call(`/api/launch/${m.token}`);
  assert.equal(second.status, 404);
  assert.match(second.body.error, /expired or was already used/);
  assert.equal((await call('/api/launch/not-a-real-token-at-all-0123456789')).status, 404);
});

test('an expired token is refused', async () => {
  const m = (await mint()).body;
  const realNow = Date.now;
  Date.now = () => realNow() + 3 * 60 * 1000;
  try { assert.equal((await call(`/api/launch/${m.token}`)).status, 404); } finally { Date.now = realNow; }
});

test('a launch is logged as its own kind and does not count as a download', async () => {
  const count = (kind) => db.prepare('SELECT COUNT(*) AS n FROM downloads WHERE kind = ?').get(kind).n;
  const dl = count('download'), ln = count('launch');
  await call(`/api/launch/${(await mint()).body.token}`);
  assert.equal(count('launch'), ln + 1);
  assert.equal(count('download'), dl);
});

/* ───────────── launcher: link, config, command ───────────── */

test('parseLaunchUrl accepts a real link and rejects odd ones', () => {
  const ok = launcher.parseLaunchUrl('gamesauce://launch?server=http://Host:3000/&token=' + 'a'.repeat(43) + '&platform=SNES&ext=.sfc&title=Sonic');
  assert.deepEqual(ok, { server: 'http://host:3000', token: 'a'.repeat(43), platform: 'snes', ext: '.sfc', title: 'Sonic', file: '', rom: '', fp: '', lid: '', size: 0 });
  const prog = launcher.parseLaunchUrl('gamesauce://launch?server=http://h:1&token=' + 'a'.repeat(43) + '&platform=snes&ext=.sfc&title=Sonic&lid=' + 'b'.repeat(32) + '&size=734003200');
  assert.equal(prog.lid, 'b'.repeat(32)); assert.equal(prog.size, 734003200, 'the launch id and file size for the progress card');
  const badProg = launcher.parseLaunchUrl('gamesauce://launch?server=http://h:1&token=' + 'a'.repeat(43) + '&platform=snes&lid=..%2F..&size=big');
  assert.equal(badProg.lid, ''); assert.equal(badProg.size, 0, 'a launch id or size that is not plain is dropped');
  const withId = launcher.parseLaunchUrl('gamesauce://launch?server=http://h:1&token=' + 'a'.repeat(43) + '&platform=snes&ext=.sfc&title=Sonic&rom=42&fp=123-456');
  assert.equal(withId.rom, '42'); assert.equal(withId.fp, '123-456');
  const junk = launcher.parseLaunchUrl('gamesauce://launch?server=http://h:1&token=' + 'a'.repeat(43) + '&platform=snes&rom=..%2F..&fp=a%20b');
  assert.equal(junk.rom, ''); assert.equal(junk.fp, '', 'a game id or fingerprint that is not plain is dropped');
  const t = 'a'.repeat(43);
  for (const bad of [
    'https://launch?server=http://h&token=' + t + '&platform=snes',
    'gamesauce://other?server=http://h&token=' + t + '&platform=snes',
    'gamesauce://launch?server=ftp://h&token=' + t + '&platform=snes',
    'gamesauce://launch?server=http://h&token=short&platform=snes',
    'gamesauce://launch?server=http://h&token=' + t + '&platform=sn%20es;rm',
    'not a url'
  ]) assert.throws(() => launcher.parseLaunchUrl(bad), /link|server|token|platform/i, bad);
  // A hostile extension is dropped rather than trusted.
  assert.equal(launcher.parseLaunchUrl('gamesauce://launch?server=http://h&token=' + t + '&platform=snes&ext=.a/../b').ext, '');
});

test('safeFileName keeps the title but never a path', () => {
  assert.equal(launcher.safeFileName('Super Mario World (USA)', '.sfc'), 'Super Mario World (USA).sfc');
  assert.equal(launcher.safeFileName('../../etc/passwd', '.bin'), '_.._etc_passwd.bin');
  assert.ok(!launcher.safeFileName('a/b\\c:d*e', '.nes').match(/[\\/:*]/));
  assert.equal(launcher.safeFileName('', ''), 'game');
});

test('buildCommand fills {rom} and {romdir}, appends the ROM when missing, and never uses a shell string', () => {
  const rom = path.join(TMP, 'x', 'g.sfc');
  assert.deepEqual(launcher.buildCommand({ command: 'emu', args: ['-f', '{rom}'] }, rom), { command: 'emu', args: ['-f', rom] });
  assert.deepEqual(launcher.buildCommand({ command: 'emu', args: ['--dir', '{romdir}'] }, rom), { command: 'emu', args: ['--dir', path.dirname(rom), rom] });
  assert.deepEqual(launcher.buildCommand({ command: 'emu' }, rom), { command: 'emu', args: [rom] });
  assert.throws(() => launcher.buildCommand({}, rom), /command/);
  assert.throws(() => launcher.buildCommand({ command: 'emu', args: 'nope' }, rom), /args/);
});

/* ───────────── launcher: the whole trip ───────────── */

test('a Mac .app as the emulator starts the program inside it', () => {
  const app = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gs-app-')), 'Some Emu.app');
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  const program = path.join(app, 'Contents', 'MacOS', 'emu-bin');
  fs.writeFileSync(program, '');
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), '<plist><dict>\n<key>CFBundleExecutable</key>\n<string>emu-bin</string>\n</dict></plist>');
  assert.equal(launcher.programInApp(app, 'darwin'), program);
  assert.equal(launcher.programInApp(`${app}/`, 'darwin'), program);
  assert.equal(launcher.programInApp(app, 'linux'), app);
  assert.equal(launcher.programInApp('/usr/bin/emu', 'darwin'), '/usr/bin/emu');
  fs.rmSync(path.dirname(app), { recursive: true, force: true });
});

test('download, launch the emulator with the ROM, then delete the temporary copy', async () => {
  fs.rmSync(OUT, { force: true });
  const cfg = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}', '--fullscreen'] } });
  const m = (await mint()).body;
  const r = await launcher.launch(linkFor(m), { configFile: cfg });
  assert.equal(r.ok, true);
  assert.equal(r.code, 0);

  const saw = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  assert.equal(saw.exists, true, 'the ROM was there while the emulator ran');
  assert.equal(saw.content, ROM_BYTES.toString(), 'with the real bytes');
  assert.equal(path.basename(saw.rom), 'Test Game.sfc');
  assert.deepEqual(saw.extra, ['--fullscreen']);
  assert.ok(saw.rom.startsWith(LTMP), 'inside the temporary area');
  assert.equal(fs.existsSync(saw.rom), false, 'the copy is gone afterwards');
  assert.deepEqual(leftovers(), [], 'and so is its folder');
});

// An emulator that, like many, saves next to the ROM it was given (here: the temporary copy).
const SAVER = path.join(TMP, 'saving-emulator.mjs');
fs.writeFileSync(SAVER, `
import fs from 'node:fs';
fs.writeFileSync(process.argv[2] + '.srm', 'my battery save');
fs.mkdirSync(process.argv[2] + '-states', { recursive: true });
fs.writeFileSync(process.argv[2] + '-states/slot1.state', 'my save state');
`);

test('a game with its own emulator starts that one, not the platform\'s', async () => {
  fs.rmSync(OUT, { force: true });
  const cfg = writeConfig({ snes: { command: 'the-platform-emulator-that-is-not-there', args: ['{rom}', '--fullscreen'], games: { 'Test Game': { command: process.execPath, args: [FAKE, '{rom}', '--fullscreen'] } } } });
  assert.equal((await launcher.launch(linkFor((await mint()).body), { configFile: cfg })).code, 0);
  assert.ok(fs.existsSync(OUT), 'the game\'s own emulator ran');
});

test('files an emulator wrote next to the ROM are rescued before the copy is deleted', async () => {
  const cfg = writeConfig({ snes: { command: process.execPath, args: [SAVER, '{rom}'] } });
  await launcher.launch(linkFor((await mint()).body), { configFile: cfg });
  assert.deepEqual(leftovers(), [], 'the temporary folder is gone');
  const rescued = path.join(TMP, 'rescued');
  const dirs = fs.readdirSync(rescued);
  assert.equal(dirs.length, 1);
  assert.match(dirs[0], /^Test Game-/);
  assert.equal(fs.readFileSync(path.join(rescued, dirs[0], 'Test Game.sfc.srm'), 'utf8'), 'my battery save');
  assert.equal(fs.readFileSync(path.join(rescued, dirs[0], 'Test Game.sfc-states', 'slot1.state'), 'utf8'), 'my save state');
  assert.ok(!fs.existsSync(path.join(rescued, dirs[0], 'Test Game.sfc')), 'the ROM itself is not kept');
});

test('a normal run (only the ROM) rescues nothing', async () => {
  const before = fs.readdirSync(path.join(TMP, 'rescued')).length;
  const cfg = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}'] } });
  await launcher.launch(linkFor((await mint()).body), { configFile: cfg });
  assert.equal(fs.readdirSync(path.join(TMP, 'rescued')).length, before);
});

test('"deleteOnExit": false keeps the copy', async () => {
  fs.rmSync(OUT, { force: true });
  const cfg = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}'], deleteOnExit: false } });
  await launcher.launch(linkFor((await mint()).body), { configFile: cfg });
  const kept = leftovers();
  assert.equal(kept.length, 1);
  fs.rmSync(path.join(LTMP, kept[0]), { recursive: true, force: true });
});

test('a server that is not in the config is refused before anything is downloaded', async () => {
  const cfg = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}'] } }, ['http://somewhere-else.example:3000']);
  const m = (await mint()).body;
  await assert.rejects(launcher.launch(linkFor(m), { configFile: cfg }), /not listed under "servers"/);
  assert.deepEqual(leftovers(), []);
  assert.equal((await call(`/api/launch/${m.token}`)).status, 200, 'the token was never spent');
});

test('no emulator set for the platform is explained, and nothing is left behind', async () => {
  const cfg = writeConfig({ gba: { command: process.execPath } });
  const m = (await mint()).body;
  await assert.rejects(launcher.launch(linkFor(m), { configFile: cfg }), /No emulator is set for "snes"/);
  assert.deepEqual(leftovers(), []);
});

test('an emulator that cannot start is reported and the copy is still deleted', async () => {
  const cfg = writeConfig({ snes: { command: path.join(TMP, 'no-such-emulator'), args: ['{rom}'] } });
  await assert.rejects(launcher.launch(linkFor((await mint()).body), { configFile: cfg }), /Could not start .*file not found/);
  assert.deepEqual(leftovers(), []);
});

test('a used-up token is explained and leaves no files', async () => {
  const cfg = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}'] } });
  const m = (await mint()).body;
  await call(`/api/launch/${m.token}`);
  await assert.rejects(launcher.launch(linkFor(m), { configFile: cfg }), /expired or was already used/);
  assert.deepEqual(leftovers(), []);
});

test('a missing config gets a template written and an explanation', async () => {
  const cfg = path.join(TMP, 'fresh', 'launcher.json');
  const m = (await mint()).body;
  await assert.rejects(launcher.launch(linkFor(m), { configFile: cfg }), /No config yet/);
  assert.ok(JSON.parse(fs.readFileSync(cfg, 'utf8')).emulators, 'template written');
  assert.deepEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')).servers, [], 'the server is NOT auto-trusted');
});

test('sweepStale removes only old gamesauce-launch folders', () => {
  const old = path.join(LTMP, 'gamesauce-launch-old'), fresh = path.join(LTMP, 'gamesauce-launch-fresh'), other = path.join(LTMP, 'someone-elses');
  for (const d of [old, fresh, other]) fs.mkdirSync(d);
  const t = new Date(Date.now() - 48 * 3600 * 1000);
  fs.utimesSync(old, t, t); fs.utimesSync(other, t, t);
  assert.equal(launcher.sweepStale(LTMP), 1);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
  assert.equal(fs.existsSync(other), true);
  fs.rmSync(fresh, { recursive: true }); fs.rmSync(other, { recursive: true });
});

/* ───────────── "Check my PC": the launcher reports which platforms it can start ───────────── */

const syncLink = (token, server = base) => 'gamesauce://sync?' + new URLSearchParams({ server, token }).toString();
const prefsOf = async (token) => (await call('/api/prefs', { token })).body;

test('Check my PC: a sync token is for people who may download, works once, and stores platform names only', async () => {
  assert.equal((await call('/api/launcher/sync-token', { token: memberTok, method: 'POST' })).status, 403, 'a member without download permission has no launcher');
  assert.equal((await call('/api/launcher/sync-token', { method: 'POST' })).status, 401);
  const { body: t } = await call('/api/launcher/sync-token', { token: adminTok, method: 'POST' });
  assert.ok(t.token.length >= 40);
  const send = (token, platforms) => call('/api/launcher/sync', { method: 'POST', body: { token, platforms } });
  const ok = await send(t.token, ['snes', 'GBA', 'ps2', '../etc/passwd', 'not a slug', 'snes']);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.platforms, ['gba', 'ps2', 'snes'], 'only valid platform names, lower case, no repeats');
  assert.equal((await send(t.token, ['nes'])).status, 404, 'the token is single use');
  assert.equal((await send('x'.repeat(40), ['nes'])).status, 404);
  const stored = JSON.parse((await prefsOf(adminTok)).launcher_platforms);
  assert.deepEqual(stored.platforms, ['gba', 'ps2', 'snes']); assert.ok(stored.at);
  assert.equal((await prefsOf(memberTok)).launcher_platforms, undefined, 'it is kept for that account only');
});

test('Check my PC: a sync token does not open a game file, and a launch token does not sync', async () => {
  const { body: t } = await call('/api/launcher/sync-token', { token: adminTok, method: 'POST' });
  assert.equal((await call(`/api/launch/${t.token}`)).status, 404, 'a sync token cannot download a ROM');
  const m = (await mint()).body;
  assert.equal((await call('/api/launcher/sync', { method: 'POST', body: { token: m.token, platforms: ['snes'] } })).status, 404, 'a launch token cannot sync');
});

test('launcher: parseSyncUrl and configuredPlatforms (a missing program file is left out, a bare program name is taken as it is)', () => {
  const tok = 'a'.repeat(30);
  assert.deepEqual(launcher.parseSyncUrl(`gamesauce://sync?server=http://h:3000&token=${tok}`), { server: 'http://h:3000', token: tok });
  assert.throws(() => launcher.parseSyncUrl(`gamesauce://launch?server=http://h:3000&token=${tok}`), /not a game-sauce sync link/);
  assert.throws(() => launcher.parseSyncUrl('gamesauce://sync?server=ftp://h&token=' + tok), /server address/);
  assert.throws(() => launcher.parseSyncUrl('gamesauce://sync?server=http://h:3000&token=short'), /token/);
  const cfg = { emulators: { snes: { command: 'C:\\Emu\\snes9x.exe' }, gba: { command: 'C:\\Emu\\gone.exe' }, nes: { command: 'retroarch' }, ps2: { command: '' }, '../x': { command: 'y' }, gb: {} } };
  assert.deepEqual(launcher.configuredPlatforms(cfg, (p) => p.endsWith('snes9x.exe')), ['nes', 'snes']);
});

test('launcher: syncPlatforms reports the platforms to the server, only for a server listed in the config', async () => {
  const cfg = writeConfig({ snes: { command: process.execPath }, gba: { command: process.execPath } });
  const { body: t } = await call('/api/launcher/sync-token', { token: adminTok, method: 'POST' });
  const r = await launcher.syncPlatforms(syncLink(t.token), { configFile: cfg });
  assert.deepEqual(r.platforms, ['gba', 'snes']);
  assert.deepEqual(JSON.parse((await prefsOf(adminTok)).launcher_platforms).platforms, ['gba', 'snes']);
  const other = writeConfig({ snes: { command: process.execPath } }, ['http://somewhere-else.example:3000']);
  const { body: t2 } = await call('/api/launcher/sync-token', { token: adminTok, method: 'POST' });
  await assert.rejects(launcher.syncPlatforms(syncLink(t2.token), { configFile: other }), /not listed under "servers"/);
  await assert.rejects(launcher.syncPlatforms(syncLink(t.token), { configFile: cfg }), /expired or was already used/, 'a spent token is explained');
});

/* ───────────── the setup page for launcher.json ───────────── */

const cfgUrl = async (extra = {}) => {
  const { startConfigServer } = await import('../launcher/configure.mjs');
  const file = path.join(TMP, `setup-${Math.random().toString(36).slice(2)}.json`);
  const s = await startConfigServer({ configFile: file, open: false, pick: async () => process.execPath, ...extra });
  const get = (p, init = {}) => fetch(`http://127.0.0.1:${s.port}${p}`, { ...init, headers: { 'x-key': s.key, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const post = (p, body) => get(p, { method: 'POST', body: JSON.stringify(body || {}) });
  return { s, file, get, post };
};

test('setup page: only reachable with its secret key, only as this machine, and it closes when asked', async () => {
  const { s, get, post } = await cfgUrl();
  try {
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/`)).status, 403, 'the page needs the key in its address');
    assert.equal((await fetch(s.url)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/api/config`)).status, 403, 'the API needs the key');
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/api/config`, { headers: { 'x-key': 'wrong' } })).status, 403);
    const http = await import('node:http');
    const status = await new Promise((resolve) => { const rq = http.request({ host: '127.0.0.1', port: s.port, path: '/api/config', headers: { host: 'evil.example', 'x-key': s.key } }, (r) => resolve(r.statusCode)); rq.end(); });
    assert.equal(status, 403, 'a request for another host name (a DNS trick) is refused');
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/api/save`, { method: 'POST', headers: { 'x-key': s.key, 'Content-Type': 'text/plain' }, body: '{}' })).status, 400, 'JSON only');
    assert.equal((await get('/api/config')).status, 200);
    assert.equal((await post('/api/done')).status, 200);
    await s.closed;
  } finally { s.close(); }
});

test('setup page: it saves launcher.json from the choices (keeping a backup), and reads it back', async () => {
  const { s, file, get, post } = await cfgUrl({ addServer: base });
  try {
    const first = await (await get('/api/config')).json();
    assert.deepEqual(first.servers, []); assert.equal(first.add_server, base); assert.ok(first.platforms.some((p) => p.slug === 'snes'));
    const save = await post('/api/save', { servers: [base + '/', 'http://nas.local:8765'], emulators: [
      { slug: 'snes', command: process.execPath, args: ['--fullscreen', '{rom}'] },
      { slug: 'gba', command: process.execPath, deleteOnExit: false },
      { slug: '', command: '' }] });
    assert.equal(save.status, 200);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(onDisk.servers, [base, 'http://nas.local:8765']);
    assert.deepEqual(onDisk.emulators.snes, { command: process.execPath, args: ['--fullscreen', '{rom}'] });
    assert.deepEqual(onDisk.emulators.gba, { command: process.execPath, deleteOnExit: false });
    assert.deepEqual(Object.keys(onDisk.emulators), ['snes', 'gba'], 'the empty line is dropped');
    const back = await (await get('/api/config')).json();
    assert.equal(back.emulators.find((e) => e.slug === 'snes').found, true, 'it says the program is there');
    await post('/api/save', { servers: [base], emulators: [] });
    assert.ok(fs.existsSync(file + '.bak'), 'the old file is kept as a backup');
    await post('/api/save', { servers: [base], emulators: [{ slug: 'snes', command: process.execPath, args: [FAKE, '{rom}'] }] });
    const m = (await mint()).body;
    assert.equal((await launcher.launch(linkFor(m), { configFile: file })).ok, true, 'the launcher can really use what the page wrote');
  } finally { s.close(); }
});

test('setup page: mistakes are explained, and nothing is written', async () => {
  const { s, file, post } = await cfgUrl();
  try {
    const bad = async (body, re) => { const r = await post('/api/save', body); assert.equal(r.status, 400); assert.match((await r.json()).error, re); };
    await bad({ servers: ['not a server'], emulators: [] }, /not a server address/);
    await bad({ servers: ['ftp://x'], emulators: [] }, /not a server address/);
    await bad({ servers: [], emulators: [{ slug: 'snes', command: '' }] }, /Choose the emulator program for snes/);
    await bad({ servers: [], emulators: [{ slug: '', command: 'x.exe' }] }, /Choose a platform/);
    await bad({ servers: [], emulators: [{ slug: '../x', command: 'x.exe' }] }, /Choose a platform/);
    await bad({ servers: [], emulators: [{ slug: 'snes', command: 'a' }, { slug: 'snes', command: 'b' }] }, /appears twice/);
    assert.equal(fs.existsSync(file), false);
  } finally { s.close(); }
});

test('setup page: Browse gives back the chosen program, a refused window is explained, and Save and tell game-sauce reports the platforms', async () => {
  const a = await cfgUrl();
  try { assert.equal((await (await a.post('/api/pick')).json()).path, process.execPath); } finally { a.s.close(); }
  const b = await cfgUrl({ pick: async () => { throw new Error('No file window is available here: type the path instead.'); } });
  try { const r = await b.post('/api/pick'); assert.equal(r.status, 400); assert.match((await r.json()).error, /type the path/); } finally { b.s.close(); }
  const { body: t } = await call('/api/launcher/sync-token', { token: adminTok, method: 'POST' });
  const c = await cfgUrl({ syncToken: { server: base, token: t.token } });
  try {
    assert.equal((await (await c.get('/api/config')).json()).can_sync, true);
    await c.post('/api/save', { servers: [base], emulators: [{ slug: 'snes', command: process.execPath }, { slug: 'ps2', command: path.join(TMP, 'no-such-emulator.exe') }] });
    const r = await (await c.post('/api/sync')).json();
    assert.deepEqual(r.platforms, ['snes'], 'a program that is not there is left out');
    assert.deepEqual(JSON.parse((await prefsOf(adminTok)).launcher_platforms).platforms, ['snes']);
    assert.equal((await c.post('/api/sync')).status, 400, 'the token was spent');
  } finally { c.s.close(); }
  const d = await cfgUrl();
  try { assert.equal((await d.post('/api/sync')).status, 400, 'not opened from game-sauce: nothing to report to'); } finally { d.s.close(); }
});

test('setup page: parseConfigureUrl, programExists, and the platform list matches the app', async () => {
  const tok = 'b'.repeat(30);
  assert.deepEqual(launcher.parseConfigureUrl('gamesauce://configure'), { server: null, token: null });
  assert.deepEqual(launcher.parseConfigureUrl(`gamesauce://configure?server=http://h:1&token=${tok}`), { server: 'http://h:1', token: tok });
  assert.throws(() => launcher.parseConfigureUrl(`gamesauce://configure?token=${tok}`), /token/);
  assert.throws(() => launcher.parseConfigureUrl('gamesauce://launch?server=http://h:1'), /not a game-sauce setup link/);
  const { programExists, platformList } = await import('../launcher/configure.mjs');
  assert.equal(programExists(process.execPath), true); assert.equal(programExists(path.join(TMP, 'nope.exe')), false); assert.equal(programExists(''), false);
  const { PLATFORMS } = await import('../src/lib/platforms.js');
  assert.deepEqual(platformList().map((p) => p.slug).sort(), PLATFORMS.map((p) => p.slug).sort(), 'launcher/platforms.json is the platform list of the app (regenerate it when platforms change)');
});

/* ───────────── a zipped game is unpacked first (Xbox 360, PS3) ───────────── */

// A zip with the files stored (no compression), made here so no tool is needed to build it.
function makeZip(files) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const parts = [], central = []; let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nm = Buffer.from(name), d = Buffer.from(data), c = crc(d);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(c, 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(nm.length, 26);
    const e = Buffer.alloc(46); e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(20, 4); e.writeUInt16LE(20, 6); e.writeUInt32LE(c, 16); e.writeUInt32LE(d.length, 20); e.writeUInt32LE(d.length, 24); e.writeUInt16LE(nm.length, 28); e.writeUInt32LE(offset, 42);
    parts.push(h, nm, d); central.push(e, nm); offset += 30 + nm.length + d.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

test('a zipped Xbox 360 game is unpacked, the emulator gets default.xex, and everything is deleted afterwards', async (t) => {
  const zip = path.join(TMP, 'Halo Test.zip');
  fs.writeFileSync(zip, makeZip({ 'Halo Test/default.xex': 'xex-bytes', 'Halo Test/Data0000': 'data', 'Halo Test/readme.txt': 'hi' }));
  const plat = db.prepare("SELECT id FROM platforms WHERE slug = 'xbox360'").get().id;
  const id = db.prepare("INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes, sha1) VALUES ('Halo Test','halo test','Halo Test.zip',?,?,?,'zipsha')").run(plat, zip, fs.statSync(zip).size).lastInsertRowid;
  const m = (await call(`/api/roms/${id}/launch`, { token: adminTok, method: 'POST' })).body;
  assert.equal(m.ext, '.zip');
  fs.rmSync(OUT, { force: true });
  const cfg = writeConfig({ xbox360: { command: process.execPath, args: [FAKE, '{rom}'] } });   // no "unpack" setting: Xbox 360 unpacks by default
  try { await launcher.launch(linkFor(m), { configFile: cfg }); } catch (e) {
    if (/nothing on this PC can unpack/.test(e.message)) return t.skip('no program to unpack a zip on this machine');
    throw e;
  }
  const saw = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  assert.equal(saw.exists, true);
  assert.equal(saw.content, 'xex-bytes', 'the emulator was given the unpacked default.xex');
  assert.equal(path.basename(saw.rom), 'default.xex');
  assert.ok(saw.rom.startsWith(LTMP), 'inside the temporary area');
  assert.deepEqual(leftovers(), [], 'the archive, the unpacked game and their folder are gone');
});

test('a zipped game for a platform that does not unpack is handed over as it is, and "unpack": false is respected for Xbox 360', async () => {
  const zip = path.join(TMP, 'Plain Test.zip');
  fs.writeFileSync(zip, makeZip({ 'a.bin': 'x' }));
  const plat = db.prepare("SELECT id FROM platforms WHERE slug = 'xbox360'").get().id;
  const id = db.prepare("INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes, sha1) VALUES ('Plain Test','plain test','Plain Test.zip',?,?,?,'zipsha2')").run(plat, zip, fs.statSync(zip).size).lastInsertRowid;
  const m = (await call(`/api/roms/${id}/launch`, { token: adminTok, method: 'POST' })).body;
  fs.rmSync(OUT, { force: true });
  await launcher.launch(linkFor(m), { configFile: writeConfig({ xbox360: { command: process.execPath, args: [FAKE, '{rom}'], unpack: false } }) });
  const saw = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  assert.equal(path.basename(saw.rom), 'Plain Test.zip', 'the zip itself');
  assert.deepEqual(leftovers(), []);
});

test('unpacking: files the emulator writes beside the game are rescued, but the unpacked game is not copied out as if it were a save', () => {
  const dir = fs.mkdtempSync(path.join(LTMP, 'gamesauce-launch-'));
  const game = path.join(dir, 'game'); fs.mkdirSync(game);
  fs.writeFileSync(path.join(game, 'default.xex'), 'x'); fs.writeFileSync(path.join(game, 'Data0000'), 'big');
  fs.writeFileSync(path.join(dir, 'mine.sav'), 'save');
  const r = launcher.rescueExtras(dir, path.join(dir, 'Halo.zip'), 'Halo', game);
  assert.equal(r.count, 1, 'only the save');
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(r.dest, { recursive: true, force: true });
});

test('a save that came with the game (a Namco 246 sram.bin) is copied out once the emulator has changed it', async () => {
  const cache = await import('../launcher/cache.mjs');
  const dir = fs.mkdtempSync(path.join(LTMP, 'gamesauce-launch-'));
  const game = path.join(dir, 'game'); fs.mkdirSync(path.join(game, 'NM00003'), { recursive: true });
  const then = new Date('2020-01-01T00:00:00Z');
  for (const [name, text] of [['NM00003.chd', 'disc'], ['sram.bin', 'aaaa']]) { const f = path.join(game, 'NM00003', name); fs.writeFileSync(f, text); fs.utimesSync(f, then, then); }
  const inGame = cache.stampsOf(game);
  const meta = { manifest: cache.listTree(dir).map((f) => f.path), stamps: cache.stampsOf(dir) };
  assert.equal(launcher.rescueExtras(dir, path.join(dir, 'NM00003.7z'), 'Vampire Night', game, null, inGame), null, 'nothing changed, nothing copied');
  assert.deepEqual(cache.extrasOf(dir, meta), []);

  fs.writeFileSync(path.join(game, 'NM00003', 'sram.bin'), 'bbbb');   // the same size: the changed time gives it away
  assert.deepEqual(cache.extrasOf(dir, meta).map((f) => f.path), ['game/NM00003/sram.bin'], 'quick launch');
  const r = launcher.rescueExtras(dir, path.join(dir, 'NM00003.7z'), 'Vampire Night', game, null, inGame);
  assert.equal(r.count, 1, 'without quick launch');
  assert.equal(fs.readFileSync(path.join(r.dest, 'game', 'NM00003', 'sram.bin'), 'utf8'), 'bbbb');
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(r.dest, { recursive: true, force: true });
});

test('unpacking: a Namco 246 game starts from its .acgame file, not the disc image beside it', async () => {
  const { pickLaunchFile } = await import('../launcher/unpack.mjs');
  const files = [{ path: 'NM00003.acgame', size: 150 }, { path: 'NM00003/NM00003.chd', size: 700000000 }, { path: 'NM00003/boot.elf', size: 1000000 }, { path: 'NM00003/sram.bin', size: 32768 }];
  assert.equal(pickLaunchFile(files, 'namcosystem246'), 'NM00003.acgame');
  assert.equal(pickLaunchFile(files, 'namcosystem246', { launchFile: '**/*.elf' }), 'NM00003/boot.elf', 'your own launchFile still wins');
});

test('setup page and docs: the zip choice is saved, and a launchFile written by hand is kept', async () => {
  const mod = await import('../launcher/configure.mjs');
  const clean = mod.cleanSettings({ servers: [], emulators: [{ slug: 'xbox360', command: 'x', unpack: false }, { slug: 'ps3', command: 'y', unpack: true }, { slug: 'wiiu', command: 'z' }] });
  assert.equal(clean.emulators.xbox360.unpack, false);
  assert.equal(clean.emulators.ps3.unpack, true);
  assert.ok(!('unpack' in clean.emulators.wiiu), 'auto is not written');
  const ui = fs.readFileSync(new URL('../launcher/configure-ui.html', import.meta.url), 'utf8'), src = fs.readFileSync(new URL('../launcher/configure.mjs', import.meta.url), 'utf8');
  assert.ok(ui.includes('data-f="unpack"') && ui.includes('zip: auto'), 'the page has the choice');
  assert.ok(src.includes('e.launchFile = was'), 'a launchFile from the file survives a save');
});

test('setup page: on Windows the Browse window is brought to the front', async () => {
  const { windowsPicker } = await import('../launcher/configure.mjs');
  for (const kind of ['emulator', 'game', 'folder']) {
    const s = windowsPicker(kind), at = (text) => s.indexOf(text);
    assert.ok(at('Show-InFront $f.Handle') > at('$f.Show()'), `${kind}: the owner is shown, then brought forward`);
    assert.ok(at('$timer.Start()') > at('Show-InFront $f.Handle') && at('ShowDialog($f)') > at('$timer.Start()'), `${kind}: watching before the window opens`);
    assert.ok(s.includes('-eq "#32770"') && s.includes('SetWindowPos($h, [IntPtr](-1)'), `${kind}: the file window itself is put on top`);
    assert.ok(!s.includes('keybd_event(0x12'), `${kind}: no Alt, which left the window invisible until a click`);
    assert.ok(at('if ($w::GetForegroundWindow() -eq $h) { return }') < at('keybd_event(0xE8'), `${kind}: nothing is pressed when it has the keyboard already`);
    assert.ok(!s.includes('undefined'), kind);
  }
  assert.ok(windowsPicker('game').includes('DereferenceLinks = $false') && !windowsPicker('emulator').includes('DereferenceLinks'), 'a game keeps its shortcut');
  assert.ok(windowsPicker('folder').includes('FolderBrowserDialog'));
});

/* ───────────── quick launch: the game is kept on this PC ───────────── */

test('quick launch: the game is kept, the next launch needs no download, a changed file is fetched again (and saves are copied out), and the cache keeps to its limit', async () => {
  const cacheDir = path.join(TMP, 'quick-cache'), rescueDir = path.join(TMP, 'quick-rescued');
  process.env.GAMESAUCE_LAUNCHER_RESCUE = rescueDir;
  const cfg = writeConfig({ snes: { command: process.execPath, args: [SAVER, '{rom}'], quickLaunch: true, cacheDir } });
  const entryDir = path.join(cacheDir, 'gamesauce-cache', `snes-${romId}`);
  try {
    // 1. the first launch downloads and keeps it
    const m1 = (await mint()).body;
    assert.ok(m1.id === romId && /^\d+-\d+-n[0-9a-z]+$/.test(m1.fp), 'the server says which game it is and a fingerprint of the file');
    await launcher.launch(linkFor(m1, { rom: String(m1.id), fp: m1.fp }), { configFile: cfg });
    const meta = JSON.parse(fs.readFileSync(path.join(entryDir, '.gamesauce-cache.json'), 'utf8'));
    assert.equal(meta.title, 'Test Game'); assert.equal(meta.fp, m1.fp); assert.equal(meta.start, 'Test Game.sfc');
    assert.deepEqual(meta.manifest, ['Test Game.sfc'], 'what the launcher brought in; the files the emulator wrote are not part of it');
    assert.ok(fs.existsSync(path.join(entryDir, 'Test Game.sfc')) && fs.existsSync(path.join(entryDir, 'Test Game.sfc.srm')), 'kept, with the save the emulator wrote beside it');
    assert.deepEqual(leftovers(), [], 'nothing in the temporary area');
    assert.equal(fs.existsSync(path.join(entryDir, '.gamesauce-lock')), false, 'not locked once the emulator has closed');

    // 2. the second launch does not use its token: it was not downloaded
    const m2 = (await mint()).body;
    fs.rmSync(OUT, { force: true });
    await launcher.launch(linkFor(m2, { rom: String(m2.id), fp: m2.fp }), { configFile: cfg });
    assert.equal((await call(`/api/launch/${m2.token}`)).status, 200, 'the token is still unused: nothing was downloaded');

    // a renamed file is a different file to the cache, even with the same size and date (an arcade emulator goes by the name)
    db.prepare("UPDATE roms SET filename = 'Renamed.sfc' WHERE id = ?").run(romId);
    assert.notEqual((await mint()).body.fp, m1.fp);
    db.prepare("UPDATE roms SET filename = 'Test Game.sfc' WHERE id = ?").run(romId);
    assert.equal((await mint()).body.fp, m1.fp);

    // 3. the file changed on the server: fetched again, and the save the emulator wrote is copied out before the old copy goes
    db.prepare('UPDATE roms SET size_bytes = size_bytes + 1 WHERE id = ?').run(romId);
    const m3 = (await mint()).body;
    assert.notEqual(m3.fp, m1.fp);
    await launcher.launch(linkFor(m3, { rom: String(m3.id), fp: m3.fp }), { configFile: cfg });
    assert.equal((await call(`/api/launch/${m3.token}`)).status, 404, 'this time the token was used');
    assert.equal(JSON.parse(fs.readFileSync(path.join(entryDir, '.gamesauce-cache.json'), 'utf8')).fp, m3.fp);
    const rescued = fs.readdirSync(rescueDir);
    assert.equal(rescued.length, 1, 'the old save was copied out'); assert.ok(fs.readdirSync(path.join(rescueDir, rescued[0])).includes('Test Game.sfc.srm'));

    // 4. without a link that names the game, nothing is kept (a temporary copy, as before)
    fs.rmSync(entryDir, { recursive: true, force: true });
    await launcher.launch(linkFor((await mint()).body), { configFile: cfg });
    assert.equal(fs.existsSync(entryDir), false); assert.deepEqual(leftovers(), []);

    // 5. a platform without quick launch still uses and deletes a temporary copy
    const plain = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}'] } });
    const m5 = (await mint()).body;
    await launcher.launch(linkFor(m5, { rom: String(m5.id), fp: m5.fp }), { configFile: plain });
    assert.equal(fs.existsSync(entryDir), false); assert.deepEqual(leftovers(), []);
  } finally { delete process.env.GAMESAUCE_LAUNCHER_RESCUE; db.prepare('UPDATE roms SET size_bytes = ? WHERE id = ?').run(ROM_BYTES.length, romId); }
});

test('quick launch: the cache folder keeps to its limit, the game just played and a running one stay, and a folder that is not ours is never touched', async () => {
  const cache = await import('../launcher/cache.mjs');
  const dir = path.join(TMP, 'cache-prune'), resc = path.join(TMP, 'cache-prune-rescued');
  const mk = (name, title, bytes, played, extra) => {
    const d = path.join(dir, 'gamesauce-cache', name); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'game.bin'), Buffer.alloc(bytes));
    cache.writeMeta(d, { title, platform: name.split('-')[0], rom: Number(name.split('-')[1]), fp: '1-1', start: 'game.bin', manifest: ['game.bin'], bytes, lastPlayed: played });
    if (extra) fs.writeFileSync(path.join(d, extra), 'my save');
    return d;
  };
  const a = mk('ps3-1', 'Oldest', 400, '2026-01-01T00:00:00Z', 'a.sav'), b = mk('ps3-2', 'Middle', 400, '2026-02-01T00:00:00Z'), c = mk('ps3-3', 'Newest', 400, '2026-03-01T00:00:00Z');
  const foreign = path.join(dir, 'gamesauce-cache', 'ps3-9'); fs.mkdirSync(foreign, { recursive: true }); fs.writeFileSync(path.join(foreign, 'precious.bin'), 'not ours');   // no tag
  assert.deepEqual(cache.listEntries(dir).map((e) => e.title), ['Newest', 'Middle', 'Oldest']);
  const gone = cache.prune(dir, 900, { keep: c, rescueParent: resc });
  assert.deepEqual(gone, ['Oldest'], 'the oldest goes first, until it fits');
  assert.equal(fs.existsSync(a), false); assert.ok(fs.existsSync(b) && fs.existsSync(c));
  assert.ok(fs.readdirSync(resc).length === 1, 'its save was copied out');
  // a game that is open stays, even over the limit
  fs.writeFileSync(path.join(b, '.gamesauce-lock'), String(process.pid));
  assert.deepEqual(cache.prune(dir, 100, { keep: c, rescueParent: resc }), [], 'the one in use and the one just played both stay');
  const e1 = cache.empty(dir, { rescueParent: resc });
  assert.equal(e1.left, 1, 'Empty cache leaves the one in use'); assert.equal(e1.removed, 1);
  assert.ok(fs.existsSync(path.join(foreign, 'precious.bin')), 'a folder without our tag is never removed');
  fs.rmSync(path.join(b, '.gamesauce-lock'));
  assert.equal(cache.empty(dir, { name: 'ps3-2', rescueParent: resc }).removed, 1, 'one game can be removed on its own');
  assert.ok(!cache.ENTRY_NAME.test('../x') && cache.ENTRY_NAME.test('ps3-2'));
  assert.deepEqual(cache.prune(dir, 0, { rescueParent: resc }), [], 'a limit of 0 means no limit');
});

test('setup page: quick launch choices are saved, the cache is listed and emptied, and only the saved folders can be', async () => {
  const cacheDir = path.join(TMP, 'setup-cache'), other = path.join(TMP, 'setup-elsewhere');
  const { s, file, get, post } = await cfgUrl({ pickDir: async () => cacheDir });
  try {
    const save = await post('/api/save', { servers: [base], emulators: [{ slug: 'ps3', command: process.execPath, quickLaunch: true, cacheDir }], cacheDir: '', cacheLimitGb: '50' });
    assert.equal(save.status, 200);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(onDisk.emulators.ps3, { command: process.execPath, quickLaunch: true, cacheDir });
    assert.equal(onDisk.cacheLimitGb, 50); assert.ok(!('cacheDir' in onDisk), 'an empty shared folder is not written');
    const bad = await post('/api/save', { servers: [base], emulators: [], cacheDir: 'relative/folder' });
    assert.equal(bad.status, 400); assert.match((await bad.json()).error, /full path/);
    assert.equal((await post('/api/save', { servers: [base], emulators: [], cacheLimitGb: 'lots' })).status, 400);

    const cache = await import('../launcher/cache.mjs');
    const d = path.join(cacheDir, 'gamesauce-cache', 'ps3-5'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'x.bin'), Buffer.alloc(10));
    cache.writeMeta(d, { title: 'Kept Game', platform: 'ps3', rom: 5, fp: '1-1', start: 'x.bin', manifest: ['x.bin'], bytes: 10, lastPlayed: '2026-03-01T00:00:00Z' });
    const list = await (await get('/api/cache')).json();
    const f = list.folders.find((x) => x.dir === cacheDir);
    assert.ok(f && f.games.length === 1 && f.games[0].title === 'Kept Game' && f.used_by === 'ps3');
    assert.equal((await post('/api/cache/empty', { dir: other })).status, 400, 'a folder that is not in the saved settings is refused');
    assert.equal((await post('/api/cache/empty', { dir: cacheDir, name: '../../x' })).status, 400, 'and so is a name that is not a kept game');
    const done = await (await post('/api/cache/empty', { dir: cacheDir })).json();
    assert.equal(done.removed, 1); assert.equal(fs.existsSync(d), false);
    assert.equal((await (await post('/api/pickdir', {})).json()).path, cacheDir, 'Browse for a folder gives it back');
    const ui = fs.readFileSync(new URL('../launcher/configure-ui.html', import.meta.url), 'utf8');
    assert.ok(ui.includes('data-f="ql"') && ui.includes('id="cachelist"') && ui.includes('Empty cache'), 'the page has the choices');
  } finally { s.close(); }
});

test('setup page: it lists the RetroArch cores next to a RetroArch program (and nothing for other programs)', async () => {
  const dir = path.join(TMP, 'ra-' + Math.random().toString(36).slice(2));
  fs.mkdirSync(path.join(dir, 'cores'), { recursive: true });
  for (const f of ['mupen64plus_next_libretro.dll', 'snes9x_libretro.dll', 'readme.txt']) fs.writeFileSync(path.join(dir, 'cores', f), 'x');
  const { s, post } = await cfgUrl();
  try {
    const r = await (await post('/api/cores', { command: path.join(dir, 'retroarch.exe') })).json();
    assert.deepEqual(r.cores.map((c) => c.name), ['mupen64plus next', 'snes9x'], 'only the cores, by name');
    assert.ok(r.cores[0].file.endsWith('mupen64plus_next_libretro.dll'));
    assert.deepEqual((await (await post('/api/cores', { command: path.join(dir, 'snes9x.exe') })).json()).cores, [], 'another program: nothing');
    assert.deepEqual((await (await post('/api/cores', { command: 'retroarch' })).json()).cores, [], 'a bare name has no folder to look in');
  } finally { s.close(); }
});

test('buildCommand fills {romname} (the file name without its extension) and does not append the ROM path when it is used', () => {
  const rom = path.join(TMP, 'x', '1941.zip');
  assert.deepEqual(launcher.buildCommand({ command: 'mame', args: ['-rompath', 'C:\MAME\roms;{romdir}', '{romname}'] }, rom), { command: 'mame', args: ['-rompath', `C:\MAME\roms;${path.dirname(rom)}`, '1941'] });
  assert.deepEqual(launcher.buildCommand({ command: 'mame', args: ['{romname}'] }, path.join(TMP, 'x', 'Game (World).7z')), { command: 'mame', args: ['Game (World)'] });
});

/* ───────────── progress: the page shows how far a launch has got ───────────── */

test('a launch gets a launch id and the file size, and only its owner can ask how it is going', async () => {
  const m = (await mint()).body;
  assert.ok(/^[A-Za-z0-9_-]{16,}$/.test(m.lid), 'a launch id');
  assert.equal(m.size, ROM_BYTES.length);
  assert.equal((await call(`/api/launch-status/${m.lid}`)).status, 401, 'signed out is refused');
  const own = await call(`/api/launch-status/${m.lid}`, { token: adminTok });
  assert.equal(own.status, 200);
  assert.equal(own.body.phase, 'waiting', 'nobody has fetched the file yet');
  assert.equal(own.body.title, 'Test Game');
  const id = db.prepare("SELECT id FROM users WHERE username = 'lnmember'").get().id;
  await call(`/api/auth/users/${id}`, { token: adminTok, method: 'PATCH', body: { download: 'allow' } });
  try { assert.equal((await call(`/api/launch-status/${m.lid}`, { token: memberTok })).status, 404, 'someone else cannot see it'); }
  finally { await call(`/api/auth/users/${id}`, { token: adminTok, method: 'PATCH', body: { download: 'default' } }); }
  assert.equal((await call('/api/launch-status/nothing-like-it-0123456789', { token: adminTok })).status, 404);
});

test('the server counts what it sends, so an older launcher still shows a download', async () => {
  const m = (await mint()).body;
  await call(`/api/launch/${m.token}`);   // the "launcher" downloads the whole file
  const v = (await call(`/api/launch-status/${m.lid}`, { token: adminTok })).body;
  assert.equal(v.phase, 'sent');
  assert.equal(v.bytes, ROM_BYTES.length);
  assert.equal(v.total, ROM_BYTES.length);
});

test('the launcher can report its steps; only known steps, plain text, a launch that exists', async () => {
  const m = (await mint()).body;
  const post = (lid, body) => call(`/api/launch/${lid}/progress`, { method: 'POST', body });
  assert.equal((await post(m.lid, { phase: 'downloading', bytes: 300, total: 1000 })).status, 200, 'no session needed: the launch id is the credential');
  let v = (await call(`/api/launch-status/${m.lid}`, { token: adminTok })).body;
  assert.deepEqual([v.phase, v.bytes, v.total], ['downloading', 300, 1000]);
  await post(m.lid, { phase: 'unpacking' });
  v = (await call(`/api/launch-status/${m.lid}`, { token: adminTok })).body;
  assert.equal(v.phase, 'unpacking'); assert.equal(v.bytes, v.total, 'a finished download shows full');
  await post(m.lid, { phase: 'error', message: 'It broke\nbadly ' + 'x'.repeat(500) });
  v = (await call(`/api/launch-status/${m.lid}`, { token: adminTok })).body;
  assert.equal(v.phase, 'error'); assert.ok(!v.message.includes('\n') && v.message.length <= 300);
  assert.equal((await post(m.lid, { phase: 'exploding' })).status, 400, 'an unknown step is refused');
  assert.equal((await post(m.lid, {})).status, 400);
  assert.equal((await post('no-such-launch-id-0123456789', { phase: 'running' })).status, 404);
});

test('a real launch reports downloading, starting, running and closed to the server, in order', async () => {
  const cfgFile = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}'] } });
  const m = (await mint()).body;
  const seen = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/progress')) seen.push(JSON.parse(init.body).phase);
    return fetch(url, init);
  };
  const r = await launcher.launch(linkFor(m, { lid: m.lid, size: m.size }), { configFile: cfgFile, fetchImpl });
  assert.equal(r.ok, true);
  const order = seen.filter((p, i) => seen.indexOf(p) === i);
  assert.deepEqual(order, ['downloading', 'starting', 'running', 'closed']);
  const v = (await call(`/api/launch-status/${m.lid}`, { token: adminTok })).body;
  assert.equal(v.phase, 'closed');
});

test('a failed launch reports the error, and nothing is reported to a server that is not in the config', async () => {
  const m = (await mint()).body;
  const cfgFile = writeConfig({ snes: { command: process.execPath, args: [FAKE, '{rom}'] } }, ['http://127.0.0.1:1']);   // our server is not listed
  const posts = [];
  const fetchImpl = async (url, init) => { if (String(url).includes('/progress')) posts.push(String(url)); return fetch(url, init); };
  await assert.rejects(() => launcher.launch(linkFor(m, { lid: m.lid }), { configFile: cfgFile, fetchImpl }), /not listed/);
  assert.deepEqual(posts, [], 'an unlisted server is never contacted');

  const m2 = (await mint()).body;
  const bad = writeConfig({ snes: { command: path.join(TMP, 'no-such-emulator.exe') } });
  await assert.rejects(() => launcher.launch(linkFor(m2, { lid: m2.lid }), { configFile: bad }), /Could not start/);
  const v = (await call(`/api/launch-status/${m2.lid}`, { token: adminTok })).body;
  assert.equal(v.phase, 'error');
  assert.match(v.message, /Could not start/);
});

test('arcade romsets keep their own file name (MAME finds a game by it); other platforms keep the title', () => {
  const link = (extra) => launcher.parseLaunchUrl('gamesauce://launch?' + new URLSearchParams({ server: 'http://x:1', token: 'a'.repeat(24), platform: 'mame', ext: '.zip', title: 'Street Fighter II: The World Warrior', file: 'sf2', ...extra }));
  assert.equal(link().file, 'sf2');
  assert.equal(launcher.copyName(link(), {}), 'sf2.zip', 'MAME gets sf2.zip, not the title');
  assert.equal(launcher.copyName(link({ platform: 'fba', file: 'sf2ue' }), {}), 'sf2ue.zip');
  for (const p of ['neogeo', 'naomi', 'atomiswave', 'segamodel2', 'segamodel3']) assert.equal(launcher.copyName(link({ platform: p, file: 'mslug' }), {}), 'mslug.zip', p + ' keeps the set name');
  assert.equal(launcher.copyName(link({ platform: 'snes', ext: '.sfc', file: 'Some Game (USA)' }), {}), launcher.safeFileName('Street Fighter II: The World Warrior', '.sfc'), 'a console game keeps the title');
  assert.equal(launcher.copyName(link({ platform: 'snes', ext: '.sfc', file: 'Some Game (USA)' }), { keepFileName: true }), 'Some Game (USA).sfc', 'unless the entry asks for the file name');
  assert.equal(launcher.copyName(link({ file: '' }), {}), launcher.safeFileName('Street Fighter II: The World Warrior', '.zip'), 'an older page sends no file name: the title, as before');
  assert.equal(link({ file: '../../evil' }).file, '', 'a file name with a path in it is dropped');
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), bs = fs.readFileSync(new URL('../public/bigscreen.js', import.meta.url), 'utf8'), cv = fs.readFileSync(new URL('../public/carousel.js', import.meta.url), 'utf8');
  for (const src of [app, bs, cv]) assert.ok(src.includes("file: j.file ?? ''"), 'every page that starts a game sends the file name');
});

test('one game can have its own emulator: matched by title or file name, saved by the setup page, the rest of the platform unchanged', async () => {
  const { entryFor, buildCommand } = launcher;
  const { cleanSettings } = await import('../launcher/configure.mjs');
  const saved = cleanSettings({ emulators: [{ slug: 'wiiu', command: 'new-cemu', args: ['-f', '-g', '{rom}'], quickLaunch: true, games: [{ name: 'Odd  Game', command: 'old-cemu' }, { name: 'other-file', command: 'third', args: ['-g', '{rom}'] }, { name: '', command: '' }] }] }).emulators.wiiu;
  const pick = (title, file = '') => entryFor(saved, { title, file });
  assert.equal(pick('odd game').command, 'old-cemu', 'the title, whatever the capitals and spaces');
  assert.deepEqual(buildCommand(pick('Odd Game'), 'g.wua').args, ['-f', '-g', 'g.wua'], 'no arguments of its own: the platform\'s');
  assert.equal(pick('Odd Game').quickLaunch, true, 'the platform\'s other settings still apply');
  assert.equal(pick('Renamed', 'other-file').command, 'third', 'the file name still finds it after a rename');
  assert.equal(pick('Another Game').command, 'new-cemu');
  assert.equal(pick('Odd Game 2').command, 'new-cemu', 'only the whole name');
  assert.equal(entryFor(undefined, { title: 'x' }), undefined);
  assert.throws(() => cleanSettings({ emulators: [{ slug: 'wiiu', command: 'c', games: [{ name: 'A', command: '' }] }] }), /emulator program for A/);
  assert.throws(() => cleanSettings({ emulators: [{ slug: 'wiiu', command: 'c', games: [{ name: 'A', command: 'x' }, { name: 'a', command: 'y' }] }] }), /twice/);
});

test('setup page: a shortcut\'s Target line pasted whole is split into program and arguments', async () => {
  const { cleanSettings } = await import('../launcher/configure.mjs');
  const one = (command, args) => cleanSettings({ emulators: [], myGames: [{ name: 'G', command, args }] }).myGames[0];
  assert.deepEqual(one('"C:\\My Games\\a.exe" -windowed -dir "D:\\x y"'), { name: 'G', command: 'C:\\My Games\\a.exe', args: ['-windowed', '-dir', 'D:\\x y'] });
  assert.deepEqual(one('"C:\\My Games\\a.exe"'), { name: 'G', command: 'C:\\My Games\\a.exe' });
  assert.deepEqual(one('C:\\My Games\\a.exe -windowed', ['-windowed']), { name: 'G', command: 'C:\\My Games\\a.exe', args: ['-windowed'] });
  assert.deepEqual(one('"C:\\a.exe" -one', ['-two']).args, ['-one', '-two']);
});

test('setup page: your PC games are saved, checked and read back, and an older page leaves them alone', async () => {
  const { s, file, get, post } = await cfgUrl();
  try {
    assert.equal((await post('/api/save', { servers: [base], emulators: [], myGames: [{ name: 'Mine', command: process.execPath }, { name: '', command: '' }] })).status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).myGames, [{ name: 'Mine', command: process.execPath }]);
    assert.equal((await (await get('/api/config')).json()).my_games[0].found, true);
    await post('/api/save', { servers: [base], emulators: [] });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).myGames.length, 1);
    for (const bad of [[{ name: 'X', command: '' }], [{ name: '', command: process.execPath }], [{ name: 'X', command: 'x.exe' }], [{ name: 'X', command: process.execPath }, { name: 'x', command: process.execPath }]]) {
      assert.equal((await post('/api/save', { servers: [], emulators: [], myGames: bad })).status, 400);
    }
  } finally { s.close(); }
});
