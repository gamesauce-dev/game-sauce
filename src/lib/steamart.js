// Where Steam keeps each game's artwork. The old fixed addresses (steam/apps/<id>/library_600x900.jpg) do not exist for newer
// games, whose pictures sit under a code that only Steam knows, so it is asked (no key needed) and the answer kept. Public
// information, shared by everyone.
import db from '../db.js';

const STEAM = (process.env.GAMESAUCE_STEAM_API_BASE || 'https://api.steampowered.com').replace(/\/+$/, '');
const ASSETS = 'https://shared.cloudflare.steamstatic.com/store_item_assets/';
const BATCH = 50;          // games asked about in one request
const FRESH_DAYS = 30;     // artwork changes now and then, so it is asked again

/** One game of Steam's answer as full picture addresses: { cover, header }, each null when Steam has none. */
export function artOf(item) {
  const a = item?.assets || {}, format = String(a.asset_url_format || '');
  const url = (file) => {
    if (!file || !format.startsWith(`steam/apps/${item.appid}/`) || !/^[\w./-]+$/.test(file) || file.includes('..')) return null;
    return ASSETS + format.replace('${FILENAME}', file);
  };
  return { cover: url(a.library_capsule), header: url(a.header) };
}

/**
 * Look up the artwork of this person's Steam games that have none saved, or an old answer. Returns how many were saved.
 * A request that fails stops the run without saving, so those games are asked about again next time.
 */
export async function refreshSteamArt(userId, fetchImpl = fetch) {
  const ids = db.prepare(`SELECT g.app_id FROM digital_games g LEFT JOIN steam_art a ON a.app_id = g.app_id
    WHERE g.user_id = ? AND g.store = 'steam' AND (a.app_id IS NULL OR julianday('now') - julianday(a.fetched_at) >= ?)`).all(userId, FRESH_DAYS).map((r) => r.app_id);
  const put = db.prepare(`INSERT INTO steam_art (app_id, cover, header, fetched_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(app_id) DO UPDATE SET cover = excluded.cover, header = excluded.header, fetched_at = excluded.fetched_at`);
  let saved = 0;
  for (let i = 0; i < ids.length; i += BATCH) {
    const part = ids.slice(i, i + BATCH);
    const ask = { ids: part.map((id) => ({ appid: Number(id) })), context: { language: 'english', country_code: 'US' }, data_request: { include_assets: true } };
    let items;
    try {
      const res = await fetchImpl(`${STEAM}/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(ask))}`, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'game-sauce/0.2' } });
      items = res.ok ? (await res.json())?.response?.store_items : null;
    } catch { items = null; }
    if (!Array.isArray(items)) break;
    const found = new Map(items.map((item) => [String(item?.appid), artOf(item)]));
    // A game Steam says nothing about is noted too, so it is not asked about at every sync.
    db.transaction(() => { for (const id of part) { const art = found.get(id); put.run(id, art?.cover || null, art?.header || null); saved++; } })();
  }
  return saved;
}
