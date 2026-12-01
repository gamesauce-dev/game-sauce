// ROM Library, videos and art import: titles in any script, and bringing up to date what was filed before they were told apart.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-titlelib-test-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');
process.env.GAMESAUCE_ADMIN_USER = 'tladmin';
process.env.GAMESAUCE_ADMIN_PASSWORD = 'tl-admin-password-1';
process.env.GAMESAUCE_RATE_LIMIT = '0';
process.env.GAMESAUCE_UPDATE_CHECK = '0';

let server, base, db, meta, keys, upgrade, restrictions, ratings, vis, dupes, art, reports, store, adminId, kidId;
const token = {};

async function call(who, method, url, body) {
  const res = await fetch(base + '/api' + url, {
    method, headers: { ...(token[who] ? { Authorization: `Bearer ${token[who]}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json };
}
const ok = async (who, method, url, body) => { const r = await call(who, method, url, body); assert.ok(r.status < 300, `${method} ${url}: ${r.status}`); return r.json; };

before(async () => {
  const { prepareApp } = await import('../src/app.js');
  const { app } = await prepareApp();
  db = (await import('../src/db.js')).default;
  meta = await import('../src/lib/metadata.js');
  keys = await import('../src/lib/titlekey.js');
  upgrade = await import('../src/lib/titleupgrade.js');
  restrictions = await import('../src/lib/restrictions.js');
  ratings = await import('../src/lib/ratings.js');
  vis = await import('../src/lib/visibility.js');
  dupes = await import('../src/lib/duplicates.js');
  art = await import('../src/lib/artimport.js');
  reports = await import('../src/lib/reports.js');
  store = await import('../src/lib/videostore.js');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  token.admin = (await ok('nobody', 'POST', '/auth/login', { username: 'tladmin', password: 'tl-admin-password-1' })).token;
  adminId = db.prepare("SELECT id FROM users WHERE username = 'tladmin'").get().id;
  kidId = (await ok('admin', 'POST', '/auth/users', { username: 'tlkid', password: 'tl-kid-password-12', role: 'user' })).id;
  token.kid = (await ok('nobody', 'POST', '/auth/login', { username: 'tlkid', password: 'tl-kid-password-12' })).token;
});
after(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server?.close(r));
  db?.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* temp */ }
});

let made = 0;
/** A game as a scan would add it; `sort` is what to file it under (an earlier version's rule, for the upgrade tests). */
function addRom(title, { slug = 'snes', filename, sort = meta.sortTitle(title) } = {}) {
  const name = filename || `game-${++made}.sfc`;
  return Number(db.prepare(`INSERT INTO roms (title, sort_title, filename, platform_id, storage_path, size_bytes, meta_source)
    VALUES (?, ?, ?, (SELECT id FROM platforms WHERE slug = ?), ?, 1, 'filename')`).run(title, sort, name, slug, path.join(TMP, 'nowhere', name)).lastInsertRowid);
}
const row = (id) => db.prepare('SELECT title, sort_title, age_level, age_source, age_inherited FROM roms WHERE id = ?').get(id);
const sees = async (who, id) => (await call(who, 'GET', `/roms/${id}`)).status === 200;
const variants = async (id) => (await ok('admin', 'GET', `/roms/${id}`)).variants.map((v) => v.id);
const clear = () => {
  restrictions.flushRecords();
  for (const t of ['roms', 'game_ratings', 'game_blocks', 'game_hides', 'game_videos', 'theme_videos', 'physical_games', 'digital_games']) db.prepare(`DELETE FROM ${t}`).run();
  restrictions.flushRecords();
  dupes.clearDuplicateCache();
};

test('plain Latin titles keep the sort and video keys they had', () => {
  for (const t of ['The Legend of Zelda', 'Spider-Man 2', 'Pokémon Red', 'Ratchet & Clank', "Baldur's Gate", 'Tony Hawkʼs Pro Skater', 'NieR:Automata™', 'A Boy and His Blob (USA)', 'Ōkami', '1942', 'Heart ❤️', '!!!', '']) {
    assert.equal(meta.sortTitle(t), meta.oldSortTitle(t), t);
    assert.equal(keys.titleKey(t), keys.oldTitleKey(t), t);
  }
  assert.equal(keys.titleKey('Pokémon'), 'pok mon', 'a stored video is still found');
});

test('sort and video keys keep every script apart', () => {
  const titles = ['ゼルダの伝説', 'メトロイド', '塞尔达传说', 'Тетрис', '젤다의 전설', 'ポケモン Red', 'デジモン Red', 'Red', 'ドラゴンクエスト 2', 'ファイナルファンタジー 2', '2', 'カメ', 'ガメ', 'Мои', 'Мой'];
  for (const make of [meta.sortTitle, keys.titleKey, art.titleKey, reports.titleKey]) {
    const out = titles.map(make);
    assert.equal(new Set(out).size, titles.length, `${make.name}: ${out.join(' | ')}`);
    assert.ok(out.every(Boolean));
  }
  assert.equal(meta.sortTitle('ﾎﾟｹﾓﾝ'), meta.sortTitle('ポケモン'), 'half-width and full-width kana are one title');
  assert.equal(meta.sortTitle('ＦＩＮＡＬ　ＦＡＮＴＡＳＹ'), 'final fantasy');
  assert.equal(meta.sortTitle('Ægis'), 'aegis', 'filed under A');
  assert.equal(meta.sortTitle('Straße'), 'strasse');
  assert.equal(meta.sortTitle('ポケモン Red'), '#ポケモン red', 'ahead of the digits, under #');
});

test('art import compares Latin titles as before, and nothing matches on an empty key', () => {
  assert.equal(art.titleKey('Ratchet & Clank (USA)'), 'ratchetclank');
  assert.equal(art.titleKey('Pokémon: Red [!]'), 'pokemonred');
  assert.equal(art.titleKey('★'), '');
  clear();
  addRom('★', { filename: '☆.sfc' });
  const zelda = addRom('ゼルダの伝説', { filename: 'ゼルダ.sfc' });
  addRom('メトロイド', { filename: 'metroid.sfc' });
  const file = (title) => ({ kind: 'video', platform: 'snes', title, file: path.join(TMP, `${title}.mp4`) });
  const plan = art.planVideos(adminId, { files: [file('ゼルダの伝説'), file('マリオ'), file('♪'), file('ゼルダ')] }, { admin: true });
  assert.deepEqual(plan.items.map((i) => [i.key, i.game.title]), [['ゼルダの伝説', row(zelda).title]]);
  assert.equal(plan.unmatched_total, 2);
});

test('video file names stay short enough for any disk', () => {
  assert.equal(store.fileStem('a'.repeat(200)), 'a'.repeat(120), 'Latin names are as they were');
  const long = store.fileStem('伝'.repeat(200));
  assert.ok(Buffer.byteLength(long) <= 180 && long.length === 60);
});

test('different titles in any script are not versions, duplicates, or blocked and rated together', async () => {
  clear();
  const dq = addRom('ドラゴンクエスト 2', { filename: 'quest-one.sfc' }), ff = addRom('ファイナルファンタジー 2'), z = addRom('ゼルダの伝説', { filename: 'zelda.sfc' }), m = addRom('メトロイド', { filename: 'metroid.sfc' }), pk = addRom('ポケモン Red'), red = addRom('Red');
  const dq2 = addRom('ドラゴンクエスト 2', { filename: 'quest-two.sfc' });
  restrictions.flushRecords();
  assert.deepEqual(await variants(dq), [dq2]);
  for (const id of [ff, z, m, pk, red]) assert.deepEqual(await variants(id), []);
  assert.deepEqual(dupes.findDuplicates().groups.map((g) => g.items.map((i) => i.id).sort()), [[dq, dq2].sort()]);
  restrictions.setBlocks(dq, { users: [kidId] });
  ratings.setAdminRating([z], 5);
  for (const [id, may] of [[dq, false], [dq2, false], [ff, true]]) assert.equal(await sees('kid', id), may, row(id).title);
  assert.equal(row(z).age_level, 5);
  for (const id of [m, dq, pk, red]) assert.equal(row(id).age_level, null);
});

test('the A to Z jump counts titles in other scripts under #, at the top where the list has them', async () => {
  clear();
  for (const t of ['Zelda', 'ポケモン Red', '1942', 'ゼルダの伝説', 'Ægis', 'Metroid', 'Тетрис']) addRom(t);
  const letters = Object.fromEntries((await ok('admin', 'GET', '/roms?letters=1')).letters.map((x) => [x.letter, x.n]));
  assert.deepEqual(letters, { '#': 4, A: 1, M: 1, Z: 1 });
  const listed = (await ok('admin', 'GET', '/roms?sort=title')).items.map((g) => g.title);
  assert.deepEqual(listed.slice(4), ['Ægis', 'Metroid', 'Zelda']);
  assert.equal(listed.indexOf('1942'), 3);
});

test('the letter shown in Big Screen and the carousel follows the same filing', () => {
  for (const [file, name] of [['public/bigscreen.js', 'letter'], ['public/carousel.js', 'letterOf']]) {
    const line = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split('\n').find((l) => l.includes(`const ${name} = (g) =>`));
    const letter = new Function(`${line.trim()}\nreturn ${name};`)();
    for (const [game, want] of [[{ sort_title: '#ポケモン red' }, '#'], [{ sort_title: 'aegis' }, 'A'], [{ sort_title: '1942' }, '#'], [{ title: 'Éclair' }, 'E'],
      [{ title: '[PROTOTYPE]' }, 'P'], [{ title: 'ポケモン Red' }, '#']]) assert.equal(letter(game), want, `${file} ${JSON.stringify(game)}`);
  }
});

/* ───────── bringing an earlier version's records up to date ───────── */

const earlier = (title, extra = {}) => addRom(title, { sort: meta.oldSortTitle(title), ...extra });
const runUpgrade = () => { restrictions.flushRecords(); db.prepare("DELETE FROM meta WHERE key = 'titles_any_script'").run(); return upgrade.upgradeTitleKeys(); };

test('the update splits wrong groups and every game keeps its blocks and the rating it showed', async () => {
  clear();
  const dq = earlier('ドラゴンクエスト 2'), ff = earlier('ファイナルファンタジー 2'), pk = earlier('ポケモン Red'), red = earlier('Red'), z = earlier('ゼルダの伝説'), plain = earlier('Metroid');
  const gone = earlier('デジモン Red', { filename: 'digimon.sfc' });
  ratings.setAdminRating([dq], 5);
  ratings.setAdminRating([pk], 4);
  ratings.addFetched(z, [{ board: 'ACB', level: 3, source: 'igdb' }]);
  restrictions.setBlocks(red, { users: [kidId] });
  restrictions.flushRecords();
  db.prepare('DELETE FROM roms WHERE id = ?').run(gone);
  const shown = () => Object.fromEntries([dq, ff, pk, red, z, plain].map((id) => [id, [row(id).age_level, row(id).age_source]]));
  const before = shown();
  assert.equal(row(ff).age_inherited, 1);
  assert.equal(row(red).age_inherited, 1);
  for (const id of [pk, red]) assert.equal(await sees('kid', id), false);

  const done = runUpgrade();
  assert.equal(done.roms, 4);
  assert.equal(row(dq).sort_title, '#ドラゴンクエスト 2');
  assert.equal(row(red).sort_title, 'red');
  assert.equal(row(plain).sort_title, 'metroid');
  assert.deepEqual(shown(), before, 'no rating is lost or made looser');
  assert.equal(row(ff).age_inherited, 0, 'what it inherited is its own now');
  assert.equal(row(red).age_inherited, 0);
  assert.deepEqual(await variants(red), []);
  for (const id of [pk, red]) assert.equal(await sees('kid', id), false, `${row(id).title} stays blocked`);

  // an admin unblocks the one: the other, and a removed version of unknown title, keep their blocks
  restrictions.setBlocks(red, {});
  assert.equal(await sees('kid', red), true);
  assert.equal(await sees('kid', pk), false);
  const back = addRom('デジモン Red', { filename: 'digimon.sfc' });
  assert.equal(await sees('kid', back), false);

  // and an admin can change a rating that became a game's own
  ratings.setAdminRating([ff], 1);
  assert.equal(row(ff).age_level, 1);
  assert.equal(row(dq).age_level, 5);
  assert.equal(upgrade.upgradeTitleKeys(), null, 'once only');
});

test('the update re-sorts shelf games, so reports count different games apart', () => {
  clear();
  const add = db.prepare('INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key) VALUES (?, ?, ?, ?, ?)');
  ['ゼルダの伝説', 'メトロイド', 'Red'].forEach((t, i) => add.run(adminId, 'snes', t, meta.oldSortTitle(t), `k${i}`));
  assert.equal(runUpgrade().physical, 2);
  assert.deepEqual(db.prepare('SELECT sort_title FROM physical_games ORDER BY id').all().map((r) => r.sort_title), ['#ゼルダの伝説', '#メトロイド', 'red']);
});

const video = (platform, key, file, table = 'game_videos') => db.prepare(`INSERT INTO ${table} (platform, title_key, path, bytes) VALUES (?, ?, ?, 1)`).run(platform, key, file);
const videosIn = (table = 'game_videos') => db.prepare(`SELECT platform, title_key, path FROM ${table} ORDER BY platform, title_key`).all().map((r) => `${r.platform}/${r.title_key}=${r.path}`);

test('a video moves with the one title that used it, and stays where it is when several did', () => {
  clear();
  addRom('ポケモン Red');                                         // alone on key "red"
  addRom('ドラゴンクエスト 2'); addRom('ファイナルファンタジー 2');   // both on "2"
  addRom('モンスター Blue'); addRom('Blue');                       // a plain title uses "blue" too
  addRom('ゼルダの伝説 3', { slug: 'ps2' });
  db.prepare("INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key) VALUES (?, 'snes', 'ポケモン Red', 'x', 'a')").run(adminId);   // the same title again, on a shelf
  video('snes', 'red', 'a.mp4'); video('snes', '2', 'b.mp4'); video('snes', 'blue', 'c.mp4'); video('snes', 'nobody', 'd.mp4');
  video('xbox', '3', 'e.mp4');   // a console of the same generation plays it
  video('snes', 'red', 't.mp4', 'theme_videos');

  assert.equal(runUpgrade().videos, 3);
  assert.deepEqual(videosIn(), ['snes/2=b.mp4', 'snes/blue=c.mp4', 'snes/nobody=d.mp4', 'snes/red=a.mp4', 'snes/ポケモン red=a.mp4', 'xbox/3=e.mp4', 'xbox/ゼルダの伝説 3=e.mp4']);
  assert.deepEqual(videosIn('theme_videos'), ['snes/red=t.mp4', 'snes/ポケモン red=t.mp4']);
});

test('a video still kept under an old key stays withheld from someone limited from a game that used it', () => {
  clear();
  const pk = addRom('ポケモン Red');
  restrictions.setBlocks(pk, { users: [kidId] });
  const kid = { id: kidId, role: 'user' };
  for (const [title, may] of [['Red', false], ['ポケモン Red', false], ['デジモン Red', true], ['Blue', true]]) {
    assert.equal(vis.titleWithinLimits(kid, { title, platform: 'snes' }), may, title);
  }
});
