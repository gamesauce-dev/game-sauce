// Physical from a CSV: one row is one copy. Importing reads rows into the person's own shelf. It never copies, moves or links a game file.
// The rules a person is told (docs/USER-GUIDE.md): no row is merged away; an empty cell clears nothing; a saved value that differs is only
// replaced when they tick "replace"; nothing is removed unless they tick "remove", and then they see what would go first.
import db from '../db.js';
import { parseCsv } from './namecsv.js';
import { sortTitle } from './metadata.js';
import { startDetailsJob } from './consoles.js';
import { titleIdentity } from './titleid.js';
import { cleanManualLink } from './manuals.js';
import { cleanText, parseAmount, parseDate, defaultCurrency } from './purchase.js';
import { knownOs, readOs, osText } from './pcos.js';
import { squash, readHeader, analyseDates, readDate, readMoney, capped } from './csvimport.js';
import { knownRegion, knownMedium, knownCompleteness, knownEdition, conditionList, completenessFromTicks, identityOf, parseDetails, TEXT_FIELDS, PARTLY, readParts, valueDate } from './physicalfields.js';
import { resolvePlatform, freeKey, DIGITAL_TWIN, linkDigital, dropDigital, shareSoon, startMatchJob } from './physical.js';

const HEADER = {
  platform: ['platform', 'platformname', 'console', 'system'],
  title: ['gametitle', 'game', 'title', 'gamename', 'name'],
  region: ['region', 'territory', 'country', 'countryofsourcestore'],
  edition: ['edition'],
  os: ['operatingsystem', 'operatingsystems', 'os'],
  serial_number: ['serialnumber', 'serialno', 'serial'],
  missing_parts: ['missingparts', 'missingitems', 'missing'],
  activation_code: ['activationcode', 'activationkey', 'productkey', 'cdkey', 'serialkey'],
  catalog_number: ['catalognumber', 'cataloguenumber', 'catalogno', 'catalogueno', 'catno', 'catalog', 'catalogue', 'productcode'],
  medium: ['medium'],
  completeness: ['completeness'],
  grading_company: ['gradingcompany', 'grader', 'gradedby'],
  grading_score: ['gradingscore', 'gradescore', 'grade', 'score'],
  condition: ['condition', 'state'],
  required_hardware: ['requiredhardware', 'hardwarerequired', 'hardware'],
  storage_location: ['storagelocation', 'storage', 'location'],
  price: ['purchaseprice', 'price', 'pricepaid', 'paid', 'cost', 'amountpaid'],
  currency: ['currency', 'purchasecurrency', 'pricecurrency', 'currencycode'],
  on: ['purchasedate', 'boughton', 'datebought', 'purchased', 'dateacquired', 'dateofpurchase'],
  from: ['purchasesource', 'boughtfrom', 'purchasedfrom', 'seller', 'shop', 'store', 'source', 'wherebought', 'acquiredfrom'],
  value: ['estimatedvalue', 'estvalue', 'value', 'currentvalue'],
  value_currency: ['valuecurrency', 'estimatedvaluecurrency'],
  notes: ['notes', 'note', 'comment', 'comments'],
  box: ['box', 'hasbox', 'boxed', 'boxincluded', 'withbox'],
  manualin: ['hasmanual', 'manualincluded', 'withmanual', 'instructions'],
  media: ['disc', 'hasdisc', 'cartridge', 'hascartridge', 'cart', 'media', 'hasmedia', 'withdisc'],
  inserts: ['inserts', 'hasinserts', 'withinserts'],
  year: ['year', 'releaseyear', 'released'],
  manual: ['manual', 'manuallink', 'manualurl', 'manuals', 'manualaddress'],
  digital: ['digital', 'alsodigital', 'digitalcopy', 'todigital', 'digitalcounterpart']
};

/** The name each saved field goes by in the preview (the CSV's own column names). */
export const FIELD_LABELS = {
  serial_number: 'Serial Number', missing_parts: 'Missing Parts', os: 'Operating System', activation_code: 'Activation Code', title: 'Game Title', region: 'Region', edition: 'Edition', catalog_number: 'Catalog Number', medium: 'Medium', completeness: 'Completeness', grading_company: 'Grading Company', grading_score: 'Grading Score',
  condition: 'Condition', required_hardware: 'Required Hardware', storage_location: 'Storage Location', price_paid: 'Purchase Price', bought_on: 'Purchase Date', bought_from: 'Purchase Source', value_estimate: 'Estimated Value',
  notes: 'Notes', manual_link: 'Manual', inc_box: 'Box', inc_manual: 'Has manual', inc_media: 'Disc', inc_inserts: 'Inserts'
};
const AMOUNTS = { price_paid: 'price_currency', value_estimate: 'value_currency' };
const yesNo = (v) => { const t = squash(v); if (!t) return null; if (['yes', 'y', 'true', '1', 'on', 'x'].includes(t)) return true; if (['no', 'n', 'false', '0', 'off'].includes(t)) return false; return null; };
const blank = (v) => v === null || v === undefined || v === '';
const NOTES_MAX = 1000;

/** One row as a copy: only the cells that were filled. warn(reason, why) records anything that was left out or kept some other way. */
function readRow(userId, r, col, dates, warn, counts, { platform, platformText }) {
  const cell = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
  const short = (label, text, max) => { const v = cleanText(text, 10000); if (v.length > max) warn(`${label} is longer than ${max} characters: the end was left out.`); return v.slice(0, max); };
  const f = {}, extraNotes = [], soft = new Set();   // soft: filled in by us (a default currency, a completeness worked out), so it never replaces what is saved
  const leftOut = (label, value, err) => { counts.bad_details++; warn(`${label} "${value.slice(0, 40)}" was left out.`, err.message); };

  const region = cell('region');
  if (region) { const v = knownRegion(region); f.region = v || short('Region', region, 40); if (!v) warn(`Region "${region.slice(0, 40)}" is not in the list: it was kept as written.`); }
  // A PC copy's systems: the Operating System column, and a platform written as "Mac" or "Linux".
  if (platform === 'pc') {
    const named = readOs(cell('os'));
    if (named.unknown.length) warn(`Operating System "${named.unknown.join(', ').slice(0, 40)}" is not Windows, Mac or Linux: it was left out.`);
    const systems = osText([...named.systems, ...(knownOs(platformText) ? [platformText] : [])]);
    if (systems) f.os = systems;
  } else if (cell('os')) warn('An Operating System is only recorded for PC games: it was left out.');
  const edition = cell('edition');
  if (edition) f.edition = knownEdition(edition) || short('Edition', edition, 80);
  let medium = cell('medium');
  let mediaTick = cell('media');
  if (!medium && mediaTick && yesNo(mediaTick) === null && knownMedium(mediaTick)) { medium = mediaTick; mediaTick = ''; }   // a "Media" column saying Cartridge means the medium
  if (medium) { const v = knownMedium(medium); if (v) f.medium = v; else { extraNotes.push(`Medium: ${medium}`); warn(`Medium "${medium.slice(0, 40)}" is not in the list: it was kept in Notes.`); } }
  const completeness = cell('completeness');
  if (completeness) { const v = knownCompleteness(completeness); if (v) f.completeness = v; else { extraNotes.push(`Completeness: ${completeness}`); warn(`Completeness "${completeness.slice(0, 40)}" is not in the list: it was kept in Notes.`); } }
  for (const k of Object.keys(TEXT_FIELDS)) if (cell(k)) f[k] = short(FIELD_LABELS[k], cell(k), TEXT_FIELDS[k]);
  if (f.grading_company || f.grading_score) {
    if (!completeness) f.completeness = 'Graded';
    else if (f.completeness !== 'Graded') {
      extraNotes.push(`Grading: ${[f.grading_company, f.grading_score].filter(Boolean).join(' ')}`); delete f.grading_company; delete f.grading_score;
      warn('The grading was kept in Notes: Completeness is not Graded.');
    }
  }
  if (cell('condition')) f.condition = conditionList(cell('condition')).join('; ');
  if (cell('missing_parts')) {
    const { parts, unknown } = readParts(cell('missing_parts'));
    if (unknown.length) { extraNotes.push(`Missing: ${unknown.join(', ')}`); warn(`Missing Parts "${unknown.join(', ').slice(0, 40)}" is not Box, Manual or Inserts: it was kept in Notes.`); }
    if (parts.length) {
      if (f.completeness && !PARTLY.includes(f.completeness)) { extraNotes.push(`Missing: ${parts.join(', ')}`); warn('The missing parts were kept in Notes: Completeness is not Loose or Incomplete.'); }
      else {
        f.missing_parts = parts.join('; ');
        if (!completeness) { f.completeness = 'Incomplete'; soft.add('completeness'); }
      }
    }
  }

  for (const [k, currencyCell, valueColumn, currencyColumn, label, what] of [['price', 'currency', 'price_paid', 'price_currency', 'Purchase Price', 'price'], ['value', 'value_currency', 'value_estimate', 'value_currency', 'Estimated Value', 'value']]) {
    if (!cell(k)) continue;
    const money = readMoney(cell(k), cell(currencyCell), defaultCurrency(userId));
    try {
      Object.assign(f, parseAmount({ [valueColumn]: money.amount, ...(money.currency ? { [currencyColumn]: money.currency } : {}) }, userId, {}, valueColumn, currencyColumn, what));
      if (!money.currency) soft.add(currencyColumn);
    } catch (err) { leftOut(label, cell(k), err); }
  }
  if (cell('from')) f.bought_from = short('Purchase Source', cell('from'), 100);
  if (cell('on') && !(dates.must_choose && !readDate(cell('on'), dates.order))) {   // not chosen yet: the preview asks, and nothing is wrong with the row
    const iso = readDate(cell('on'), dates.order);
    try {
      if (!iso) throw new Error('It is not a date that can be read.');
      f.bought_on = parseDate(iso);
    } catch (err) { leftOut('Purchase Date', cell('on'), err); }
  }
  for (const [k, field] of [['box', 'inc_box'], ['manualin', 'inc_manual'], ['media', 'inc_media'], ['inserts', 'inc_inserts']]) {
    const text = k === 'media' ? mediaTick : cell(k);
    if (!text) continue;
    try { Object.assign(f, parseDetails({ [field]: text }, userId)); } catch (err) { leftOut(FIELD_LABELS[field], text, err); }
  }
  // Older files say it another way: a "Sealed" condition, or the comes-with ticks, give a Completeness to a copy that has none.
  if (!completeness && !f.completeness) {
    const worked = conditionList(cell('condition')).includes('Sealed') ? 'Sealed' : completenessFromTicks(f);
    if (worked) { f.completeness = worked; soft.add('completeness'); }
  }
  const notes = [col.notes >= 0 ? cell('notes') : '', ...extraNotes].filter(Boolean).join('; ');
  if (notes) f.notes = short('Notes', notes, NOTES_MAX);
  return { f, soft };
}

/** Pair the file's copies with the saved copies of the same game. Sets row.saved (or null) and row.ambiguous. */
function pairCopies(rows, saved) {
  const groupOf = (platform, title) => platform + '\n' + titleIdentity(title);
  const bySaved = new Map();
  for (const s of saved) { const k = groupOf(s.platform, s.title); if (!bySaved.has(k)) bySaved.set(k, []); bySaved.get(k).push({ s, ids: identityOf(s) }); }
  const used = new Set();
  // 1. The same on all four; among identical copies, the one that agrees on the most else goes first.
  const exact = [];
  rows.forEach((row, i) => {
    row.ids = identityOf({ ...row.f });
    for (const c of bySaved.get(groupOf(row.platform, row.title)) || []) {
      if (c.ids.every((v, n) => v === row.ids[n])) exact.push({ i, c, score: Object.entries(row.f).filter(([k, v]) => !blank(c.s[k]) && String(c.s[k]).toLowerCase() === String(v).toLowerCase()).length });
    }
  });
  exact.sort((a, b) => b.score - a.score || a.i - b.i || a.c.s.id - b.c.s.id);
  for (const p of exact) if (!rows[p.i].saved && !used.has(p.c.s.id)) { rows[p.i].saved = p.c.s; used.add(p.c.s.id); }
  // 2. One side is blank where they differ, and there is only one copy it can be.
  for (const row of rows) {
    if (row.saved) continue;
    const can = (bySaved.get(groupOf(row.platform, row.title)) || []).filter((c) => !used.has(c.s.id) && c.ids.every((v, n) => !v || !row.ids[n] || v === row.ids[n]));
    if (can.length === 1) { row.saved = can[0].s; used.add(can[0].s.id); }
    else if (can.length > 1) row.ambiguous = true;
  }
}

/** What a paired row would change: fills (the saved field is empty) and differences (it holds something else). */
function compare(row) {
  const s = row.saved, fills = {}, diffs = [];
  const same = (k, a, b) => (k === 'region' ? identityOf({ region: a })[0] === identityOf({ region: b })[0]
    : k === 'condition' ? conditionList(a).map((x) => x.toLowerCase()).sort().join() === conditionList(b).map((x) => x.toLowerCase()).sort().join()
      : k === 'bought_from' ? String(a).toLowerCase() === String(b).toLowerCase() : String(a) === String(b));
  const all = { title: row.title, ...row.f };
  for (const [k, v] of Object.entries(all)) {
    if (k === 'price_currency' || k === 'value_currency' || blank(v)) continue;
    const cur = AMOUNTS[k];
    if (blank(s[k])) {
      if (row.soft.has(k) && k === 'completeness') fills[k] = v;
      else fills[k] = v;
      if (cur) fills[cur] = row.f[cur];
      continue;
    }
    if (row.soft.has(k)) continue;   // worked out by us: what is saved stands
    if (cur) {
      const currency = row.soft.has(cur) ? s[cur] : row.f[cur];
      if (Number(s[k]) !== Number(v) || currency !== s[cur]) diffs.push({ field: k, from: `${s[cur] || ''} ${s[k]}`.trim(), to: `${currency || ''} ${v}`.trim(), set: { [k]: v, [cur]: currency } });
    } else if (!same(k, s[k], v)) diffs.push({ field: k, from: String(s[k]), to: String(v), set: { [k]: v } });
  }
  return { fills, diffs };
}

/** What a saved copy holds that removing it would lose. */
function holdsOf(s) {
  const what = [];
  if (['price_paid', 'bought_on', 'bought_from', 'value_estimate'].some((k) => !blank(s[k]))) what.push('purchase details');
  if (['serial_number', 'missing_parts', 'os', 'activation_code', 'edition', 'catalog_number', 'medium', 'completeness', 'condition', 'required_hardware', 'storage_location', 'notes', 'inc_box'].some((k) => !blank(s[k]))) what.push('collector details');
  if (s.manual_path || s.manual_link || s.cover_locked || s.spine_locked || s.disc_locked || s.back_locked) what.push('your own pictures or manual');
  return what;
}

/**
 * Read a Physical CSV (Platform and Game Title are required; the header row is required, the order is not).
 * With apply: false nothing is saved and the answer says what would happen. overwrite: a saved value that differs is replaced (otherwise only blanks are
 * filled). replace: copies on a platform the file lists that the file does not account for are removed; confirm_removals must be true when any of them
 * holds details of its own, or when rows of the file were skipped. date_order: how the person says the dates are written ('dmy' or 'mdy').
 */
export function importPhysicalCsv(userId, csvText, { apply = false, replace = false, overwrite = false, digital = true, date_order: dateOrder = null, confirm_removals: confirmRemovals = false } = {}) {
  const table = parseCsv(String(csvText || ''));
  if (!table.length) throw Object.assign(new Error('The file is empty.'), { status: 400 });
  const { col, read, ignored } = readHeader(table[0], HEADER);
  if (col.platform < 0 || col.title < 0) throw Object.assign(new Error('The first row must name the columns: at least Platform and Game Title.'), { status: 400 });
  const body = table.slice(1);
  const dates = analyseDates(col.on >= 0 ? body.map((r, i) => ({ line: i + 2, text: r[col.on] })) : [], dateOrder);

  const rows = [], problems = capped(), counts = { bad_details: 0, bad_links: 0 };
  let skipped = 0;
  body.forEach((r, i) => {
    const line = i + 2;
    const warn = (reason, why) => problems.push(why ? { line, reason, why } : { line, reason });
    const skip = (reason) => { skipped++; problems.push({ line, reason, skipped: true }); };
    const title = cleanText(r[col.title]);
    const pname = String(r[col.platform] || '').trim();
    if (!title) return skip('No game title');
    const platform = resolvePlatform(pname);
    if (!platform) return skip(pname ? `Unknown platform "${pname.slice(0, 40)}" (use a name from the Library's platform list, such as SNES, Mega Drive, PS2 or Game Boy)` : 'No platform');
    if (!titleIdentity(title)) return skip(`The title "${title.slice(0, 40)}" has no letters or digits`);
    const { f, soft } = readRow(userId, r, col, dates, warn, counts, { platform, platformText: pname });
    const cell = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
    // A manual link must be a web address; one that is not is left out (the game itself is still imported) and mentioned.
    if (cell('manual')) {
      try { f.manual_link = cleanManualLink(cell('manual')); } catch { counts.bad_links++; warn(`The manual link for "${title.slice(0, 40)}" is not a web address (it must start with http:// or https://), so it was left out`); }
    }
    const y = cell('year') ? Math.round(Number(cell('year'))) : NaN;
    rows.push({ line, platform, title, f, soft, year: y >= 1950 && y <= 2100 ? y : null, digital: col.digital >= 0 ? yesNo(cell('digital')) : null, saved: null, ambiguous: false });
  });

  const saved = db.prepare('SELECT * FROM physical_games WHERE user_id = ? ORDER BY id').all(userId);
  pairCopies(rows, saved);

  const changes = capped(), ambiguous = capped(), removals = capped();
  let added = 0, updated = 0, unchanged = 0, differing = 0, filled = 0, identical = 0;
  const seenRows = new Set();
  for (const row of rows) {
    const same = JSON.stringify([row.platform, titleIdentity(row.title), row.f]);
    if (seenRows.has(same)) identical++;
    seenRows.add(same);
    if (!row.saved) { added++; if (row.ambiguous) ambiguous.push({ line: row.line, title: row.title }); continue; }
    const { fills, diffs } = compare(row);
    row.write = { ...fills, ...(overwrite ? Object.assign({}, ...diffs.map((d) => d.set)) : {}) };
    if (diffs.length) differing++;
    if (Object.keys(fills).length) filled++;
    for (const d of diffs) {
      const secret = d.field === 'activation_code';   // a code is never written into the preview
      changes.push({ line: row.line, title: row.saved.title, platform: row.platform, field: FIELD_LABELS[d.field] || d.field, from: secret ? '••••' : d.from, to: secret ? '••••' : d.to });
    }
    if (Object.keys(row.write).length || (row.year && !row.saved.release_year)) updated++; else unchanged++;
  }

  const platforms = new Set(rows.map((r) => r.platform));
  const accounted = new Set(rows.filter((r) => r.saved).map((r) => r.saved.id));
  const removing = replace ? saved.filter((s) => platforms.has(s.platform) && !accounted.has(s.id)) : [];
  let holding = 0;
  for (const s of removing) {
    const holds = holdsOf(s);
    if (holds.length) holding++;
    removals.push({ title: s.title, platform: s.platform, detail: [s.region, s.edition, s.catalog_number].filter(Boolean).join(', '), holds });
  }
  const needsConfirm = removing.length > 0 && (holding > 0 || skipped > 0);

  const byPlatform = {}; for (const g of rows) byPlatform[g.platform] = (byPlatform[g.platform] || 0) + 1;
  // Xbox One / Series discs: a row's Digital column (yes / no) decides; with none, the option does, and a disc the person switched off stays off.
  const wantDigital = (g) => DIGITAL_TWIN[g.platform] && (g.digital === true || (g.digital === null && digital && !g.saved?.digital_off));
  const digitalOn = rows.filter(wantDigital).length, digitalOff = rows.filter((g) => DIGITAL_TWIN[g.platform] && g.digital === false).length;

  if (apply) {
    if (dates.must_choose) throw Object.assign(new Error('Choose how the dates in this file are written, then import.'), { status: 409 });
    if (needsConfirm && !confirmRemovals) throw Object.assign(new Error('Some of the games to be removed have details of their own, or some rows of the file were skipped. Confirm the removal, or import without removing.'), { status: 409 });
    const ins = db.prepare('INSERT INTO physical_games (user_id, platform, title, sort_title, dedupe_key, release_year) VALUES (?, ?, ?, ?, ?, ?)');
    const del = db.prepare('DELETE FROM physical_games WHERE id = ? AND user_id = ?');
    const write = (id, values) => {
      const ks = Object.keys(values);
      if (ks.length) db.prepare(`UPDATE physical_games SET ${ks.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ? AND user_id = ?`).run(...ks.map((k) => values[k]), id, userId);
    };
    const fresh = [];
    db.transaction(() => {
      for (const s of removing) { dropDigital(userId, s); del.run(s.id, userId); }
      for (const row of rows) {
        if (row.saved) {
          row.id = row.saved.id;
          const values = { ...row.write };
          Object.assign(values, valueDate(values, row.saved));
          if (values.title) values.sort_title = sortTitle(values.title);
          const next = { ...row.saved, ...values };
          if (identityOf(next).join('|') !== identityOf(row.saved).join('|')) values.dedupe_key = freeKey(userId, row.platform, next, row.id);
          write(row.id, values);
          if (row.year && !row.saved.release_year) db.prepare('UPDATE physical_games SET release_year = ? WHERE id = ?').run(row.year, row.id);
        } else {
          row.id = Number(ins.run(userId, row.platform, row.title, sortTitle(row.title), freeKey(userId, row.platform, { title: row.title, ...row.f }), row.year).lastInsertRowid);
          write(row.id, { ...row.f, ...valueDate(row.f) });
          fresh.push(row.id);
        }
      }
    })();
    let linked = 0;
    for (const g of rows) {
      if (!DIGITAL_TWIN[g.platform]) continue;
      const now = db.prepare('SELECT * FROM physical_games WHERE id = ? AND user_id = ?').get(g.id, userId);
      if (!now) continue;
      if (g.digital === false) { dropDigital(userId, now); db.prepare('UPDATE physical_games SET digital_off = 1 WHERE id = ?').run(now.id); }
      else if (wantDigital(g)) { if (linkDigital(userId, now)) linked++; }
    }
    if (linked) startDetailsJob();
    shareSoon(userId, fresh);
    startMatchJob();
  }
  return {
    applied: Boolean(apply), csv_rows: body.length, games: rows.length, by_platform: byPlatform,
    added, updated, unchanged, differing, filled, removed: removing.length, digital_on: digitalOn, digital_off: digitalOff, duplicates: 0, identical, skipped,
    problems: problems.items, problems_total: problems.total, manuals: rows.filter((g) => g.f.manual_link).length, bad_links: counts.bad_links, bad_details: counts.bad_details,
    details: rows.filter((g) => Object.keys(g.f).some((k) => ['price_paid', 'bought_on', 'bought_from', 'value_estimate'].includes(k))).length,
    columns: read, ignored, dates, overwrite: Boolean(overwrite),
    changes: changes.items, changes_total: changes.total, ambiguous: ambiguous.items, ambiguous_total: ambiguous.total,
    removals: removals.items, removals_total: removals.total, removals_with_details: holding, needs_confirm: needsConfirm,
    sample: rows.slice(0, 5).map((g) => ({ platform: g.platform, title: g.title, region: g.f.region || null }))
  };
}
