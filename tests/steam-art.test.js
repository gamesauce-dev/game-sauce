import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-art-'));
process.env.GAMESAUCE_DATA_DIR = path.join(TMP, 'data');
process.env.GAMESAUCE_STORAGE_DIR = path.join(TMP, 'storage');

const answer = (body) => ({ ok: true, status: 200, json: async () => body });
const item = (appid, assets) => ({ appid, assets: { asset_url_format: `steam/apps/${appid}/\${FILENAME}?t=1`, ...assets } });

test('Steam games use the artwork address Steam gives, and keep the old one when it gives none', async () => {
  const db = (await import('../src/db.js')).default;
  await import('../src/migrations.js');
  const steam = await import('../src/lib/steam.js');
  db.pragma('foreign_keys = OFF');
  steam.saveAccount(1, '76561198000000000', 'a'.repeat(32));
  let asked = 0, down = true;
  const fake = async (url) => {
    if (url.includes('GetOwnedGames')) return answer({ response: { games: [{ appid: 100, name: 'New Art' }, { appid: 200, name: 'No Answer' }] } });
    asked++;
    if (down) throw new Error('offline');
    return answer({ response: { store_items: [item(100, { library_capsule: 'abc123/library_capsule.jpg', header: 'def456/header.jpg' })] } });
  };
  const games = () => Object.fromEntries(steam.listGames(1).map((g) => [g.app_id, g]));

  await steam.syncSteam(1, fake);   // the artwork lookup failing does not fail the sync
  assert.match(games()['100'].cover_url, /cdn\.cloudflare\.steamstatic\.com\/steam\/apps\/100\/library_600x900\.jpg$/);

  down = false;
  await steam.syncSteam(1, fake);
  assert.equal(games()['100'].cover_url, 'https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/100/abc123/library_capsule.jpg?t=1');
  assert.equal(games()['100'].cover_fallback_url, 'https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/100/def456/header.jpg?t=1');
  assert.match(games()['200'].cover_url, /steam\/apps\/200\/library_600x900\.jpg$/);

  const before = asked;
  await steam.syncSteam(1, fake);
  assert.equal(asked, before, 'a fresh answer is not asked for again');
});

test('an address that does not belong to the game is left out', async () => {
  const { artOf } = await import('../src/lib/steamart.js');
  assert.deepEqual(artOf({ appid: 1, assets: { asset_url_format: 'https://elsewhere.example/${FILENAME}', library_capsule: 'a.jpg' } }), { cover: null, header: null });
  assert.equal(artOf(item(1, { library_capsule: '../../x.jpg' })).cover, null);
});
