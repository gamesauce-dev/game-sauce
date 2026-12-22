// Digital from a CSV. A row is a game, or (with a DLC Title) one DLC of a game. Importing reads rows into the person's own list. It never copies,
// moves or links a game file. The rules a person is told: no DLC row is dropped; an empty cell clears nothing; a saved value that differs is only
// replaced when they tick "replace"; nothing is removed unless they tick "remove", and then they see what would go first.
import db from '../db.js';
import { parseCsv } from './namecsv.js';
import { decodeEntities } from './metadata.js';
import { cleanText, parseAmount, parseDate, defaultCurrency } from './purchase.js';
import { squash, readHeader, analyseDates, readDate, readMoney, capped } from './csvimport.js';
import { CONSOLE_STORES, platformFor, countryFor, platformLabel, startDetailsJob, removeConsoleRows, PLATFORM_NAMES_HELP } from './consoles.js';
import { knownOs, readOs, osText } from './pcos.js';
import { titleIdentity, appIdFor, anotherGameAt, savedByName, freeAppId } from './titleid.js';
import { dlcKey, dlcOf, purchaseOf, writePurchase, insertDlc, updateDlcRow, digitalHolds, forgetCollected } from './digitalcollect.js';

const HEADER = {
  platform: ['platform', 'platformname', 'console', 'system'],
  title: ['gametitle', 'game', 'title', 'gamename', 'name'],
  dlc: ['dlctitle', 'dlc', 'dlcname', 'addon', 'addontitle'],
  price: ['purchaseprice', 'price', 'pricepaid', 'paid', 'cost', 'amountpaid'],
  currency: ['currency', 'purchasecurrency', 'pricecurrency', 'currencycode'],
  on: ['purchasedate', 'boughton', 'datebought', 'purchased', 'dateacquired', 'dateofpurchase'],
  from: ['purchasesource', 'boughtfrom', 'purchasedfrom', 'seller', 'shop', 'source', 'wherebought', 'acquiredfrom'],
  country: ['country', 'countryofsourcestore', 'countryofstore', 'storecountry', 'sourcestorecountry', 'region', 'store'],
  media: ['media', 'physical', 'physicalcopy', 'format', 'copy'],
  os: ['operatingsystem', 'operatingsystems', 'os']
};
const LABELS = { os: 'Operating System', name: 'Game Title', country: 'Country', physical: 'Media', price_paid: 'Purchase Price', bought_on: 'Purchase Date', bought_from: 'Purchase Source', title: 'DLC Title' };
const BOUGHT = ['price_paid', 'bought_on', 'bought_from'];

/** The Media column: DISC or CART (also "cartridge", "physical", "yes") switches the tile's disc / cartridge icon on; "digital", "no" or "-" switches it off; empty leaves it as it is. */
function mediaFor(v) {
  const s = squash(v);
  if (!s) return null;
  if (['disc', 'disk', 'cart', 'cartridge', 'physical', 'yes', 'y', 'true', '1'].includes(s)) return true;
  if (['digital', 'none', 'no', 'n', 'false', '0'].includes(s)) return false;
  return undefined;
}

const blank = (v) => v === null || v === undefined || v === '';

/** The filled purchase cells of a row, as { values, soft }. soft: a currency we filled in ourselves, which never replaces a saved one. */
function readBought(userId, cell, dates, leftOut) {
  const values = {}, soft = new Set();
  if (cell('price')) {
    const money = readMoney(cell('price'), cell('currency'), defaultCurrency(userId));
    try {
      Object.assign(values, parseAmount({ price_paid: money.amount, ...(money.currency ? { price_currency: money.currency } : {}) }, userId, {}, 'price_paid', 'price_currency'));
      if (!money.currency) soft.add('price_currency');
    } catch (err) { leftOut('Purchase Price', cell('price'), err.message); }
  }
  if (cell('from')) values.bought_from = cleanText(cell('from'), 100);
  if (cell('on') && !(dates.must_choose && !readDate(cell('on'), dates.order))) {   // not chosen yet: the preview asks, and nothing is wrong with the row
    const iso = readDate(cell('on'), dates.order);
    if (!iso) leftOut('Purchase Date', cell('on'), 'It is not a date that can be read.');
    else { try { values.bought_on = parseDate(iso); } catch (err) { leftOut('Purchase Date', cell('on'), err.message); } }
  }
  return { values, soft };
}

/** Join a second row about the same thing: new cells are added, and a cell that disagrees is reported (the first row's stands). Returns true when it added or disagreed. */
function join(into, from, line, warn) {
  let said = false;
  for (const [k, v] of Object.entries(from.values)) {
    if (k === 'price_currency') continue;
    if (into.values[k] === undefined) { into.values[k] = v; if (k === 'price_paid') { into.values.price_currency = from.values.price_currency; if (from.soft.has('price_currency')) into.soft.add('price_currency'); } said = true; }
    else if (into.values[k] !== v || (k === 'price_paid' && into.values.price_currency !== from.values.price_currency)) {
      said = true;
      warn(`${LABELS[k]} differs from line ${into.line}, which is about the same thing: line ${into.line} was used.`);
    }
  }
  return said;
}

/** What the file's purchase cells would change against what is saved. */
function compareBought(saved, entry) {
  const fills = {}, diffs = [];
  for (const k of BOUGHT) {
    const v = entry.values[k];
    if (blank(v)) continue;
    if (blank(saved[k])) { fills[k] = v; if (k === 'price_paid') fills.price_currency = entry.values.price_currency; continue; }
    if (k === 'price_paid') {
      const currency = entry.soft.has('price_currency') ? saved.price_currency : entry.values.price_currency;
      if (Number(saved[k]) !== v || currency !== saved.price_currency) diffs.push({ field: k, from: `${saved.price_currency || ''} ${saved[k]}`.trim(), to: `${currency || ''} ${v}`.trim(), set: { price_paid: v, price_currency: currency } });
    } else if (k === 'bought_from' ? String(saved[k]).toLowerCase() !== v.toLowerCase() : saved[k] !== v) diffs.push({ field: k, from: String(saved[k]), to: v, set: { [k]: v } });
  }
  return { fills, diffs };
}

/** A saved game whose console nobody has said: from before consoles were told apart, or from GOG Galaxy's Xbox list. */
const noConsoleYet = (r) => !r.platform || r.platform === 'xboxany';

/**
 * Which saved game each game of the file is, if any: sets its app_id. Returns the "store\napp_id" of every one. A saved game goes to one game of the
 * file at most. Names are matched first, for every game, so that no game is given by its id a saved game that another one names.
 * Games imported before the consoles were told apart (Xbox ones) have no console and a plain id: the first game of that title in the file takes
 * such a row over (keeping its id, so its marks and cover stay), instead of adding a second copy.
 */
function placeGames(games, saved) {
  const keyOf = (store, id) => store + '\n' + id;
  const kept = new Set();
  const open = new Map(saved.map((r) => [keyOf(r.store, r.app_id), r]));   // not yet taken by a game of the file
  const take = (g, id) => { g.app_id = id; kept.add(keyOf(g.store, id)); open.delete(keyOf(g.store, id)); };
  const openIn = (store) => [...open.values()].filter((r) => r.store === store);
  const byName = (g) => savedByName(openIn(g.store), g.name, g.platform);
  const oldByName = (g) => savedByName(openIn(g.store).filter(noConsoleYet).map((r) => ({ ...r, platform: '' })), g.name, '');
  const at = (g, id, noConsole) => { const r = open.get(keyOf(g.store, id)); return r && (!noConsole || noConsoleYet(r)) && !anotherGameAt(r, id, g.name) ? r : null; };
  const byId = (g) => at(g, `${appIdFor(g.name)}-${g.platform}`, false);
  const oldById = (g) => at(g, appIdFor(g.name), true);
  for (const find of [byName, oldByName, byId, oldById]) {
    for (const g of games) { if (g.app_id) continue; const r = find(g); if (r) take(g, r.app_id); }
  }
  const used = new Set(saved.map((r) => keyOf(r.store, r.app_id)));
  for (const g of games) {
    if (g.app_id) continue;
    g.app_id = freeAppId(g.name, g.platform, (id) => used.has(keyOf(g.store, id)) || kept.has(keyOf(g.store, id)));
    kept.add(keyOf(g.store, g.app_id));
  }
  return kept;
}

/**
 * Read a Digital CSV (Platform and Game Title are required; the header row is required, the order is not).
 * With apply: false nothing is saved and the answer says what would happen. overwrite: a saved value that differs is replaced (otherwise only blanks are
 * filled). replace: games on a platform (console) the file lists that the file no longer lists are removed; other platforms, and the DLC of a game that
 * stays, are never removed; confirm_removals must be true when any of them holds DLC, purchase details or edits, or when rows were skipped.
 * date_order: how the person says the dates are written ('dmy' or 'mdy').
 */
export function importConsoleCsv(userId, csvText, { apply = false, replace = false, overwrite = false, date_order: dateOrder = null, confirm_removals: confirmRemovals = false } = {}) {
  const table = parseCsv(String(csvText || ''));
  if (!table.length) throw Object.assign(new Error('The file is empty.'), { status: 400 });
  const { col, read, ignored } = readHeader(table[0], HEADER);
  if (col.platform < 0 || col.title < 0) throw Object.assign(new Error('The first row must name the columns: at least Platform and Game Title.'), { status: 400 });
  const body = table.slice(1);
  const dates = analyseDates(col.on >= 0 ? body.map((r, i) => ({ line: i + 2, text: r[col.on] })) : [], dateOrder);
  const problems = capped();
  const seen = new Map();   // "store\nconsole\ntitle" → the game, with its own purchase and its DLC
  let skipped = 0, duplicates = 0;

  body.forEach((r, i) => {
    const line = i + 2;
    const cell = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
    const warn = (reason, why) => problems.push(why ? { line, reason, why } : { line, reason });
    const skip = (reason) => { skipped++; problems.push({ line, reason, skipped: true }); };
    const title = decodeEntities(cell('title')).slice(0, 200);
    const platform = cell('platform');
    const pf = platformFor(platform), store = pf?.store || null;
    if (!title) return skip('No game title');
    if (!store) return skip(platform ? `Unknown platform "${platform.slice(0, 40)}" (use ${PLATFORM_NAMES_HELP})` : 'No platform');
    const identity = titleIdentity(title);
    if (!identity) return skip(`The title "${title.slice(0, 40)}" has no letters or digits`);
    const dlcName = cleanText(cell('dlc'), 200);
    if (cell('dlc') && !dlcKey(dlcName)) return skip('The DLC Title has no letters or digits');
    // A game is filed per console, so the same title on the PS4 and the PS5 (or the 360 and the One) is two games.
    const key = store + '\n' + pf.platform + '\n' + identity;
    let g = seen.get(key);
    if (!g) { g = { line, store, app_id: null, name: title, platform: pf.platform, country: null, physical: null, os: null, own: null, dlc: new Map() }; seen.set(key, g); }
    // A PC game's systems: the Operating System column, and a platform written as "Mac" or "Linux". Rows about one game add theirs together.
    let osAdded = false;
    if (pf.platform === 'pc') {
      const named = readOs(cell('os'));
      if (named.unknown.length) warn(`Operating System "${named.unknown.join(', ').slice(0, 40)}" is not Windows, Mac or Linux: it was left out.`);
      const both = osText([...(g.os ? g.os.split('; ') : []), ...named.systems, ...(knownOs(platform) ? [platform] : [])]);
      osAdded = both !== g.os; g.os = both;
    } else if (cell('os')) warn('An Operating System is only recorded for PC games: it was left out.');
    const entry = { line, ...readBought(userId, cell, dates, (column, value, why) => warn(`${column} "${value.slice(0, 40)}" was left out.`, why)) };
    let added = osAdded;
    const c = cell('country') ? countryFor(cell('country')) : null;
    const country = c ? (c.code || c.name) : null;
    if (country) { if (!g.country) { g.country = country; added = true; } else if (g.country !== country) { added = true; warn('Country differs from an earlier line about this game: the first was used.'); } }
    if (cell('media')) {
      const media = mediaFor(cell('media'));
      if (media === undefined) warn(`Media "${cell('media').slice(0, 20)}" not understood (use DISC or CART); left as it is`);
      else if (g.physical === null) { g.physical = media; added = true; }
    }
    if (dlcName) {
      const k = dlcKey(dlcName), had = g.dlc.get(k);
      if (!had) g.dlc.set(k, { ...entry, title: dlcName });
      else if (!join(had, entry, line, warn) && !added) duplicates++;
    } else if (!g.own) g.own = entry;
    else if (!join(g.own, entry, line, warn) && !added) duplicates++;
  });

  const games = [...seen.values()];
  const stores = Object.keys(CONSOLE_STORES);
  const existing = new Map(db.prepare(`SELECT g.store, g.app_id, g.name, g.country, g.platform, g.os, COALESCE(m.physical, 0) AS physical FROM digital_games g
      LEFT JOIN digital_marks m ON m.user_id = g.user_id AND m.store = g.store AND m.app_id = g.app_id
    WHERE g.user_id = ? AND g.store IN (${stores.map(() => '?').join(',')})`).all(userId, ...stores).map((g) => [g.store + '\n' + g.app_id, g]));
  const kept = placeGames(games, [...existing.values()]);

  const changes = capped(), removals = capped();
  let added = 0, updated = 0, unchanged = 0, differing = 0, filled = 0, dlcAdded = 0, physicalOn = 0, physicalOff = 0;
  for (const g of games) {
    if (g.physical === true) physicalOn++; else if (g.physical === false) physicalOff++;
    const had = existing.get(g.store + '\n' + g.app_id);
    if (!had) { added++; dlcAdded += g.dlc.size; continue; }
    const fills = { game: {}, own: {}, dlc: [] }, diffs = [];
    const diff = (line, field, from, to, apply2, dlc) => diffs.push({ line, title: had.name, dlc, field, from, to, apply: apply2 });
    if (had.name !== g.name) diff(g.line, 'name', had.name, g.name, () => { fills.game.name = g.name; });
    if (g.country) { if (!had.country) fills.game.country = g.country; else if (had.country !== g.country) diff(g.line, 'country', had.country, g.country, () => { fills.game.country = g.country; }); }
    if (noConsoleYet(had)) fills.game.platform = g.platform;
    if (g.os) { if (!had.os) fills.game.os = g.os; else if (had.os !== g.os) diff(g.line, 'os', had.os, g.os, () => { fills.game.os = g.os; }); }
    if (g.physical === true && !had.physical) fills.physical = true;
    if (g.physical === false && had.physical) diff(g.line, 'physical', 'DISC / CART', 'DIGITAL', () => { fills.physical = false; });
    if (g.own) {
      const c = compareBought(purchaseOf(userId, g.store, g.app_id), g.own);
      Object.assign(fills.own, c.fills);
      for (const d of c.diffs) diff(g.own.line, d.field, d.from, d.to, () => Object.assign(fills.own, d.set));
    }
    const saved = new Map(dlcOf(userId, g.store, g.app_id).map((d) => [dlcKey(d.title), d]));
    let newDlc = 0, filledDlc = 0;
    for (const [k, entry] of g.dlc) {
      const s = saved.get(k);
      if (!s) { newDlc++; fills.dlc.push({ entry, add: true }); continue; }
      const c = compareBought(s, entry);
      const write = { entry, id: s.id, values: { ...c.fills } };
      fills.dlc.push(write);
      if (Object.keys(c.fills).length) filledDlc++;
      if (s.title !== entry.title) diff(entry.line, 'title', s.title, entry.title, () => { write.values.title = entry.title; }, s.title);
      for (const d of c.diffs) diff(entry.line, d.field, d.from, d.to, () => Object.assign(write.values, d.set), s.title);
    }
    dlcAdded += newDlc;
    const fillsSomething = Object.keys(fills.game).length || Object.keys(fills.own).length || fills.physical !== undefined || filledDlc > 0;
    for (const d of diffs) changes.push({ line: d.line, title: d.title, ...(d.dlc ? { dlc: d.dlc } : {}), platform: platformLabel(g.store, g.platform), field: LABELS[d.field] || d.field, from: d.from, to: d.to });
    if (diffs.length) differing++;
    if (fillsSomething) filled++;
    if (overwrite) for (const d of diffs) d.apply();
    g.write = fills;
    if (fillsSomething || newDlc || (overwrite && diffs.length)) updated++; else unchanged++;
  }

  // Removal goes by platform (console), never by store: a file that lists only PS5 games leaves the PS4 games alone.
  const consoleOf = (g) => g.platform || (g.store === 'xbox' ? 'xbox' : '');
  const platforms = new Set(games.map((g) => g.store + '\n' + g.platform));
  const removing = replace ? [...existing.values()].filter((g) => platforms.has(g.store + '\n' + consoleOf(g)) && !kept.has(g.store + '\n' + g.app_id)) : [];
  let holding = 0;
  for (const g of removing) {
    const h = digitalHolds(userId, g.store, g.app_id);
    const holds = [...(h.purchase ? ['purchase details'] : []), ...(h.dlc ? ['DLC'] : []),
      ...(db.prepare('SELECT 1 FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, g.store, g.app_id) ? ['your own edits or cover'] : [])];
    if (holds.length) holding++;
    removals.push({ title: g.name, platform: platformLabel(g.store, g.platform), holds });
  }
  const needsConfirm = removing.length > 0 && (holding > 0 || skipped > 0);

  if (apply) {
    if (dates.must_choose) throw Object.assign(new Error('Choose how the dates in this file are written, then import.'), { status: 409 });
    if (needsConfirm && !confirmRemovals) throw Object.assign(new Error('Some of the games to be removed have details of their own, or some rows of the file were skipped. Confirm the removal, or import without removing.'), { status: 409 });
    const ins = db.prepare('INSERT INTO digital_games (user_id, store, app_id, name, country, platform, os) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const setPhysical = db.prepare('INSERT INTO digital_marks (user_id, store, app_id, physical) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, store, app_id) DO UPDATE SET physical = excluded.physical');
    db.transaction(() => {
      for (const g of games) {
        if (!g.write) {
          ins.run(userId, g.store, g.app_id, g.name, g.country, g.platform, g.os);
          forgetCollected(userId, g.store, g.app_id);   // nothing can be left over under a game that was not there
          if (g.physical !== null) setPhysical.run(userId, g.store, g.app_id, g.physical ? 1 : 0);
          if (g.own) writePurchase(userId, g.store, g.app_id, g.own.values);
          for (const d of g.dlc.values()) insertDlc(userId, g.store, g.app_id, d.title, d.values);
          continue;
        }
        const w = g.write;
        const ks = Object.keys(w.game);
        if (ks.length) db.prepare(`UPDATE digital_games SET ${ks.map((k) => `${k} = ?`).join(', ')} WHERE user_id = ? AND store = ? AND app_id = ?`).run(...ks.map((k) => w.game[k]), userId, g.store, g.app_id);
        if (w.physical !== undefined) setPhysical.run(userId, g.store, g.app_id, w.physical ? 1 : 0);
        if (Object.keys(w.own).length) writePurchase(userId, g.store, g.app_id, w.own);
        for (const d of w.dlc) {
          if (d.add) insertDlc(userId, g.store, g.app_id, d.entry.title, d.entry.values);
          else {
            const values = { ...d.values };
            if (values.title) values.title_key = dlcKey(values.title);
            updateDlcRow(d.id, values);
          }
        }
      }
      for (const g of removing) removeConsoleRows(userId, g.store, g.app_id);
    })();
    startDetailsJob();
  }
  const byStore = Object.fromEntries(stores.map((s) => [s, games.filter((g) => g.store === s).length]).filter(([, n]) => n));
  return {
    applied: Boolean(apply), csv_rows: body.length, games: games.length, by_store: byStore,
    added, updated, unchanged, differing, filled, removed: removing.length, duplicates, skipped, problems: problems.items, problems_total: problems.total,
    dlc: games.reduce((n, g) => n + g.dlc.size, 0), dlc_added: dlcAdded, physical_on: physicalOn, physical_off: physicalOff,
    columns: read, ignored, dates, overwrite: Boolean(overwrite),
    changes: changes.items, changes_total: changes.total, removals: removals.items, removals_total: removals.total, removals_with_details: holding, needs_confirm: needsConfirm,
    sample: games.slice(0, 5).map((g) => ({ store: g.store, platform: g.platform, name: g.name, country: g.country }))
  };
}
