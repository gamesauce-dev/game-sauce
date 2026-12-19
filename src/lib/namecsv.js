// Name list import (CSV): maps a ROM file name to a proper game name, so title-based
// metadata providers can find the game. Works for any platform (arcade romsets first).
import db from '../db.js';
import { sortTitle, decodeEntities } from './metadata.js';
import { ratingSystem, setAdminRating, flushRatings } from './ratings.js';
import { parseTyped } from './ratingscale.js';

/**
 * The columns importNames reads, in the order of a blank CSV (Settings > Library tools > CSV tools). Only the first two are needed: a filled cell in any other
 * column is used, an empty one changes nothing. Keep this in step with the col(...) lookups below (tests/export.test.js checks it).
 */
export const TEMPLATE_COLUMNS = [
  'rom_name', 'short_game_name', 'full_game_name', 'platform', 'year', 'manufacturer', 'developer', 'publisher', 'genre', 'region', 'revision', 'players', 'rating', 'age_rating',
  'description', 'tags', 'cover_file', 'is_bios', 'is_device', 'is_arcade', 'clone_of', 'rom_of', 'devices'
];

/** Minimal RFC-4180 CSV parser (quotes, doubled quotes, CRLF, BOM). */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const keyOf = (name) => String(name || '').trim().replace(/\.(zip|7z|rar)$/i, '').toLowerCase();

/**
 * @param {{csvText:string, platform:string, romCol?:string, nameCol?:string, yearCol?:string, makerCol?:string, apply?:boolean}} o
 */
export function importNames({ csvText, platform, romCol = 'rom_name', nameCol = 'short_game_name', longCol = 'full_game_name', yearCol = 'year', makerCol = 'manufacturer', hideSystem = false, flagSystem = false, apply = false }) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw Object.assign(new Error('The CSV has no data rows'), { status: 400 });
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n) => head.indexOf(String(n || '').trim().toLowerCase());
  const iRom = col(romCol), iName = col(nameCol), iLong = col(longCol), iYear = col(yearCol), iMaker = col(makerCol);
  const iBios = col('is_bios'), iDev = col('is_device'), iArc = col('is_arcade'), iClone = col('clone_of'), iRomOf = col('rom_of'), iDevices = col('devices');
  // The columns Settings > Game names > Export writes, so an exported file can be edited and imported again. Any of them may be missing.
  const FIELD_COLS = { developer: col('developer'), publisher: col('publisher'), genre: col('genre'), region: col('region'), revision: col('revision'), players: col('players'), rating: col('rating'), description: col('description') };
  const iTags = col('tags'), iSysItem = col('system_item'), iPlat = col('platform'), iCover = col('cover_file');
  const iAge = col('age_rating');
  const hasDetails = Object.values(FIELD_COLS).some((i) => i >= 0) || iTags >= 0;
  const yes = (v) => /^(yes|y|true|1)$/i.test(String(v || '').trim());
  if (iRom < 0) throw Object.assign(new Error(`No "${romCol}" column. Columns found: ${rows[0].join(', ')}`), { status: 400 });
  if (iName < 0) throw Object.assign(new Error(`No "${nameCol}" column. Columns found: ${rows[0].join(', ')}`), { status: 400 });

  // What one row says about the game's details. An EMPTY cell never wipes a value the game already has: only filled cells count.
  const text = (r, i) => (i >= 0 ? decodeEntities(String(r[i] ?? '')).trim() : '');
  const detailsOf = (r) => {
    const d = {};
    for (const [f, i] of Object.entries(FIELD_COLS)) { const v = text(r, i); if (v !== '') d[f] = v; }
    if (d.players !== undefined) { const p = Math.round(Number(d.players)); if (Number.isFinite(p) && p >= 1 && p <= 16) d.players = p; else delete d.players; }
    if (d.rating !== undefined) { const x = Number(d.rating); if (Number.isFinite(x) && x >= 0 && x <= 5) d.rating = x; else delete d.rating; }
    const tags = text(r, iTags); if (tags) d.tags = [...new Set(tags.split(/[;|]/).map((t) => t.trim()).filter(Boolean))].slice(0, 40);
    return d;
  };

  // A row's platform is its own "platform" column when that names a platform that exists (the export writes it); otherwise the platform
  // picked on the page. So an export of several platforms imports in one go, and an old name-only CSV still needs the picker.
  const known = new Set(db.prepare('SELECT slug FROM platforms').all().map((p) => p.slug));
  const slugOf = (r) => { const s = iPlat >= 0 ? String(r[iPlat] ?? '').trim().toLowerCase() : ''; return known.has(s) ? s : (platform || ''); };
  if (!platform && iPlat < 0) throw Object.assign(new Error('Pick a platform (this CSV has no "platform" column to say which games each row is for)'), { status: 400 });
  const map = new Map();
  for (const r of rows.slice(1)) {
    const rowPlat = slugOf(r); if (!rowPlat) continue;
    const k = rowPlat + '|' + keyOf(r[iRom]); const title = decodeEntities(String(r[iName] || '')).trim();
    if (keyOf(r[iRom]) && title && !map.has(k)) map.set(k, { platform: rowPlat, coverFile: text(r, iCover), details: detailsOf(r), title, ageText: text(r, iAge), longTitle: iLong >= 0 ? decodeEntities(String(r[iLong] || '')).trim() : '', year: iYear >= 0 && /^\d{4}/.test(r[iYear] || '') ? Number(r[iYear].slice(0, 4)) : null, maker: iMaker >= 0 ? String(r[iMaker] || '').trim() || null : null, cloneof: iClone >= 0 ? keyOf(r[iClone]) || null : null, romof: iRomOf >= 0 ? keyOf(r[iRomOf]) || null : null, devices: iDevices >= 0 ? [...new Set(String(r[iDevices] || '').split(/[;|,]/).map(keyOf).filter(Boolean))].join(',') || null : null, // A machine marked is_arcade = yes is a real game: it is never System, even if it is also flagged BIOS or device
    // (e.g. the CPS3 sets share a BIOS but are playable). Otherwise BIOS/device, or is_arcade filled in as not-yes, means System.
    system: !(iArc >= 0 && yes(r[iArc])) && ((iBios >= 0 && yes(r[iBios])) || (iDev >= 0 && yes(r[iDev])) || (iArc >= 0 && String(r[iArc] || '').trim() !== '')) });
  }

  const wantSlugs = [...new Set([...map.values()].map((m) => m.platform))];
  const roms = wantSlugs.length ? db.prepare(`SELECT r.id, r.filename, r.title, p.slug AS slug FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE p.slug IN (${wantSlugs.map(() => '?').join(',')})`).all(...wantSlugs) : [];
  const hits = []; let unmatched = 0;
  for (const r of roms) { const m = map.get(r.slug + '|' + keyOf(r.filename)); if (m) hits.push({ id: r.id, filename: r.filename, from: r.title, ...m }); else unmatched++; }

  // Age ratings: a filled cell that differs from what the game shows now becomes the admin's rating. The same value (an export brought back
  // unchanged) is left alone, so fetched and inherited ratings stay what they were. A value that cannot be read changes nothing and is reported.
  const ageChanges = [], badAges = [];
  if (iAge >= 0) {
    flushRatings();
    const system = ratingSystem();
    const now = db.prepare('SELECT age_level, age_board FROM roms WHERE id = ?');
    for (const h of hits) {
      if (!h.ageText) continue;
      const typed = parseTyped(h.ageText, system);
      if (!typed) { badAges.push(h.ageText); continue; }
      const has = now.get(h.id);
      if (has.age_level === typed.level && (!typed.named || typed.board === system || typed.board === has.age_board)) continue;
      ageChanges.push({ id: h.id, level: typed.level, board: typed.board });
    }
  }

  const systemHits = hits.filter((h) => h.system);
  if (apply) {
    if (flagSystem && systemHits.length) {
      const flag = db.prepare("UPDATE roms SET is_system = 1, updated_at = datetime('now') WHERE id = ? AND is_system = 0");
      db.transaction(() => { for (const h of systemHits) flag.run(h.id); })();
    }
    // (Hiding is personal now; System entries are hidden for everyone by the System flag above.)
    // MAME: titles from your CSV count as trusted names, so title-based providers are allowed to search them.
    const ARCADE = ['mame', 'neogeo', 'cps1', 'cps2', 'cps3', 'naomi', 'atomiswave', 'fba', 'arcade', 'coinop'];
    // Every row of the CSV is kept for the arcade platforms, not only the ones that match a game today: a game a later scan adds is named from it at once.
    const rows = [...map].map(([k, m]) => ({ ...m, key: k.slice(k.indexOf('|') + 1) })).filter((m) => ARCADE.includes(m.platform));
    {
      const ins = db.prepare('INSERT INTO mame_names (name, title, year, manufacturer) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING');
      db.transaction(() => { for (const m of rows) ins.run(m.key, m.title, m.year, m.maker); })();
    }
    // Clone information from the CSV (clone_of): lets the duplicate finder group clones under their parent on EVERY arcade platform.
    {
      const up = db.prepare('INSERT INTO mame_names (name, title, year, manufacturer, cloneof) VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET cloneof = excluded.cloneof WHERE mame_names.cloneof IS NULL AND excluded.cloneof IS NOT NULL');
      db.transaction(() => { for (const m of rows) if (m.cloneof) up.run(m.key, m.title, m.year, m.maker, m.cloneof); })();
    }
    // The BIOS a set borrows from (rom_of) and the devices with ROMs of their own (devices): "Play locally" sends those sets with the game.
    {
      const up = db.prepare('INSERT INTO mame_names (name, title, year, manufacturer, romof, devices) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET romof = COALESCE(excluded.romof, mame_names.romof), devices = COALESCE(excluded.devices, mame_names.devices)');
      db.transaction(() => { for (const m of rows) if (m.romof || m.devices) up.run(m.key, m.title, m.year, m.maker, m.romof, m.devices); })();
    }
    // The full name, when the CSV has one that differs from the short one: kept as the game's long name.
    {
      const setLong = db.prepare("UPDATE roms SET long_title = ?, updated_at = datetime('now') WHERE id = ?");
      db.transaction(() => { for (const h of hits) if (h.longTitle && h.longTitle !== h.title) setLong.run(h.longTitle, h.id); })();
    }
    const upd = db.prepare(`UPDATE roms SET title = ?, sort_title = ?, release_year = COALESCE(?, release_year),
      developer = COALESCE(developer, ?), title_locked = 1, updated_at = datetime('now') WHERE id = ?`);
    db.transaction(() => { for (const h of hits) upd.run(h.title, sortTitle(h.title), h.year, h.maker, h.id); })();
    // The details window's fields, from the same rows. The CSV is the edited truth, so a filled cell replaces what the game has;
    // an empty cell leaves it alone. Tags are replaced as a set only when the row has any.
    if (hasDetails) {
      const setF = (f) => db.prepare(`UPDATE roms SET ${f} = ?, updated_at = datetime('now') WHERE id = ?`);
      const stmts = Object.fromEntries(Object.keys(FIELD_COLS).map((f) => [f, setF(f)]));
      const delTags = db.prepare('DELETE FROM rom_tags WHERE rom_id = ?'), addTag = db.prepare('INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING');
      const findTag = db.prepare('SELECT id FROM tags WHERE name = ?'), link = db.prepare('INSERT OR IGNORE INTO rom_tags (rom_id, tag_id) VALUES (?, ?)');
      db.transaction(() => {
        for (const h of hits) {
          for (const [f, v] of Object.entries(h.details || {})) { if (f === 'tags') continue; stmts[f].run(v, h.id); }
          if (h.details?.tags?.length) { delTags.run(h.id); for (const t of h.details.tags) { addTag.run(t); link.run(h.id, findTag.get(t).id); } }
        }
      })();
    }
    // Last, so the ratings are filed under the names the games have now.
    flushRatings();
    const byRating = new Map();
    for (const c of ageChanges) {
      const k = `${c.level}|${c.board}`;
      if (!byRating.has(k)) byRating.set(k, { level: c.level, board: c.board, ids: [] });
      byRating.get(k).ids.push(c.id);
    }
    for (const g of byRating.values()) setAdminRating(g.ids, g.level, g.board);
  }
  return { age_ratings: ageChanges.length, bad_age_ratings: badAges.length, bad_age_examples: [...new Set(badAges)].slice(0, 3), applied: apply, system_files: systemHits.length, hid: apply && hideSystem ? systemHits.length : 0, flagged: apply && flagSystem ? systemHits.length : 0, has_system_columns: iBios >= 0 || iDev >= 0 || iArc >= 0, has_cover_column: iCover >= 0, hits, csv_rows: rows.length - 1, roms_on_platform: roms.length, platforms: wantSlugs.length, platform_column: iPlat >= 0, matched: hits.length, unmatched, detail_columns: Object.entries(FIELD_COLS).filter(([, i]) => i >= 0).map(([f]) => f).concat(iTags >= 0 ? ['tags'] : [], iAge >= 0 ? ['age_rating'] : []), details_rows: hits.filter((h) => Object.keys(h.details || {}).length).length, sample: hits.slice(0, 8).map(({ filename, from, title }) => ({ filename, from, title })) };
}
