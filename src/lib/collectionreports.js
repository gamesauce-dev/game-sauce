// Collection reports: four views of one person's own Physical shelf. Nobody, an admin included, can ask for another person's.
// Money is never converted: totals are kept per currency, value and cost are only compared where a copy has both in the same currency, and what
// could not be counted is said. Hidden games are included (they are still owned) and marked. An activation code is never part of a report.
import db from '../db.js';
import { csvCell } from './export.js';
import { defaultCurrency, CURRENCIES } from './purchase.js';
import { missingParts, PARTLY, today } from './physicalfields.js';
import { sortTitle } from './metadata.js';
import { titleIdentity } from './titleid.js';
import { listHardware } from './hardware.js';

const round = (n) => Math.round(n * 100) / 100;
const has = (v) => v !== null && v !== undefined && v !== '';
const FULL = ['CIB', 'Sealed', 'Graded'];
const sameWords = (v) => String(v || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/** Every copy this person owns, in the shape the reports use, ordered by platform and title. */
function copies(userId) {
  const names = new Map(db.prepare('SELECT slug, name FROM platforms').all().map((p) => [p.slug, p.name]));
  return db.prepare('SELECT * FROM physical_games WHERE user_id = ?').all(userId).map((r) => ({
    id: r.id, title: r.title, platform: r.platform, platform_name: names.get(r.platform) || r.platform, hidden: Boolean(r.hidden),
    region: r.region || null, edition: r.edition || null, os: r.os || null, medium: r.medium || null,
    catalog_number: r.catalog_number || null, serial_number: r.serial_number || null,
    completeness: r.completeness || null, missing_parts: missingParts(r), grading_company: r.grading_company || null, grading_score: r.grading_score || null,
    condition: r.condition || null, notes: r.notes || null, storage_location: r.storage_location || null,
    price_paid: r.price_paid ?? null, price_currency: r.price_currency || null, bought_on: r.bought_on || null, bought_from: r.bought_from || null,
    value_estimate: r.value_estimate ?? null, value_currency: r.value_currency || null, value_dated: r.value_dated || null
  })).sort((a, b) => a.platform_name.localeCompare(b.platform_name) || sortTitle(a.title).localeCompare(sortTitle(b.title), undefined, { numeric: true }) || a.id - b.id);
}

/** Totals of a set of copies, per currency. compared: only the copies whose value and price are in the same currency. */
export function totals(list) {
  const by = new Map();
  const of = (c) => { if (!by.has(c)) by.set(c, { currency: c, value: 0, valued: 0, cost: 0, priced: 0, compared: 0, compared_value: 0, compared_cost: 0 }); return by.get(c); };
  const counts = { copies: list.length, no_value: 0, no_price: 0, mixed_currency: 0 };
  for (const g of list) {
    const valued = has(g.value_estimate), priced = has(g.price_paid);
    if (valued) { const t = of(g.value_currency); t.value += g.value_estimate; t.valued++; } else counts.no_value++;
    if (priced) { const t = of(g.price_currency); t.cost += g.price_paid; t.priced++; } else counts.no_price++;
    if (valued && priced) {
      if (g.value_currency !== g.price_currency) counts.mixed_currency++;
      else { const t = of(g.value_currency); t.compared++; t.compared_value += g.value_estimate; t.compared_cost += g.price_paid; }
    }
  }
  const currencies = [...by.values()].sort((a, b) => String(a.currency).localeCompare(String(b.currency)))
    .map((t) => ({ ...t, value: round(t.value), cost: round(t.cost), compared_value: round(t.compared_value), compared_cost: round(t.compared_cost), difference: t.compared ? round(t.compared_value - t.compared_cost) : null }));
  return { ...counts, currencies };
}

/** Value less cost for one copy, only when both are in one currency (null otherwise). */
const gain = (g) => (has(g.value_estimate) && has(g.price_paid) && g.value_currency === g.price_currency ? round(g.value_estimate - g.price_paid) : null);

/* ───────── 1. insurance and high-value items ───────── */

export function insuranceReport(userId, { threshold, currency } = {}) {
  const all = copies(userId);
  const used = [...new Set(all.filter((g) => has(g.value_estimate)).map((g) => g.value_currency))];
  const mine = defaultCurrency(userId);
  const chosen = CURRENCIES.includes(String(currency || '').toUpperCase()) ? String(currency).toUpperCase()
    : (mine && (!used.length || used.includes(mine)) ? mine : used.map((c) => [c, all.filter((g) => g.value_currency === c).length]).sort((a, b) => b[1] - a[1])[0]?.[0] || mine);
  const asked = Number(threshold);
  const limit = threshold === undefined || threshold === '' || !Number.isFinite(asked) || asked < 0 ? 100 : round(asked);
  const items = all.filter((g) => has(g.value_estimate) && g.value_currency === chosen && g.value_estimate >= limit)
    .sort((a, b) => b.value_estimate - a.value_estimate || a.title.localeCompare(b.title))
    .map((g) => ({ ...g, difference: gain(g) }));
  return {
    report: 'insurance', generated: today(), threshold: limit, currency: chosen || null, currencies: used.sort(),
    items, listed: totals(items), shelf: totals(all),
    other_currency: all.filter((g) => has(g.value_estimate) && g.value_currency !== chosen).length   // valued, but not comparable with this threshold
  };
}

/* ───────── 2. completeness and upgrades ───────── */

const gameKey = (g) => `${g.platform}\n${titleIdentity(g.title)}`;   // the app's one rule for "the same title", in any script

export function completenessReport(userId, { platform = '' } = {}) {
  const all = copies(userId);
  const complete = new Set(all.filter((g) => FULL.includes(g.completeness)).map(gameKey));
  const platforms = [...new Map(all.filter((g) => PARTLY.includes(g.completeness) || !g.completeness).map((g) => [g.platform, g.platform_name]))].map(([slug, name]) => ({ slug, name }));
  const wanted = (g) => !platform || g.platform === platform;
  const mark = (g) => ({ ...g, have_complete: complete.has(gameKey(g)) });
  return {
    report: 'completeness', generated: today(), platform: platform || '', platforms,
    items: all.filter((g) => PARTLY.includes(g.completeness) && wanted(g)).map(mark),
    not_recorded: all.filter((g) => !g.completeness && wanted(g)).map(mark)
  };
}

/* ───────── 3. storage and platforms ───────── */

/** "Bookcase A > Shelf 1" is two levels; text with no ">" is one place, as written. */
export const placeLevels = (text) => String(text || '').split('>').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);

const platformCounts = (list) => {
  const m = new Map();
  for (const g of list) m.set(g.platform_name, (m.get(g.platform_name) || 0) + 1);
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
};

export function storageReport(userId) {
  const all = copies(userId);
  const nodes = new Map();   // path (lower case) → place
  const unplaced = [];
  for (const g of all) {
    const levels = placeLevels(g.storage_location);
    if (!levels.length) { unplaced.push(g); continue; }
    let parent = null;
    for (let i = 0; i < levels.length; i++) {
      const key = levels.slice(0, i + 1).map((x) => x.toLowerCase()).join('\n');
      let node = nodes.get(key);
      // a place keeps the capitals it was first written with, and so do the places inside it
      if (!node) { node = { key, name: levels[i], path: parent ? `${parent.path} > ${levels[i]}` : levels[i], depth: i, all: [], here: [] }; nodes.set(key, node); }
      parent = node;
      node.all.push(g);
      if (i === levels.length - 1) node.here.push(g);
    }
  }
  // each place is followed by the places inside it
  const order = [...nodes.values()].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  return {
    report: 'storage', generated: today(), copies: all.length, platforms: platformCounts(all),
    places: order.map((n) => ({ name: n.name, path: n.path, depth: n.depth, count: n.all.length, platforms: platformCounts(n.all), items: n.here })),
    not_recorded: { count: unplaced.length, platforms: platformCounts(unplaced), items: unplaced }
  };
}

/* ───────── 4. duplicates ───────── */

const RANK = { Loose: 1, Incomplete: 2, CIB: 3, Sealed: 3, Graded: 3 };
/** Details that, when they differ, mean two copies may not really be the same thing. */
const MAY_DIFFER = [['region', 'Region'], ['edition', 'Edition'], ['os', 'Operating System']];

export function duplicatesReport(userId) {
  const groups = new Map();
  for (const g of copies(userId)) { const k = gameKey(g); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(g); }
  const out = [...groups.values()].filter((list) => list.length > 1).map((list) => {
    const ranks = list.map((g) => RANK[g.completeness] || 0), top = Math.max(...ranks);
    const uneven = ranks.some((r) => r !== top);
    return {
      title: list[0].title, platform: list[0].platform, platform_name: list[0].platform_name, count: list.length,
      differs: MAY_DIFFER.filter(([f]) => new Set(list.map((g) => sameWords(g[f]))).size > 1).map(([, name]) => name),
      // break_even: what was paid for that copy, before any selling fees or postage
      copies: list.map((g, i) => ({ ...g, most_complete: uneven && top > 0 && ranks[i] === top, break_even: g.price_paid, difference: gain(g) }))
    };
  });
  return { report: 'duplicates', generated: today(), groups: out, extra_copies: out.reduce((n, g) => n + g.count - 1, 0) };
}

/* ───────── 5. hardware: what the equipment cost and what it is worth ───────── */

/** The person's own Hardware list with its totals. Nothing is converted between currencies; what has no value or price is counted, not treated as nothing. */
export function hardwareReport(userId) {
  const items = listHardware(userId, { sort: 'name' }).items.map((g) => ({
    id: g.id, name: g.name, type: g.type_other && g.type === 'Other' ? g.type_other : g.type, model_number: g.model_number, serial_number: g.serial_number,
    works_with: g.any_platform ? 'Not platform specific' : g.platforms.map((p) => p.label).join('; '),
    condition: g.condition, price_paid: g.price_paid, price_currency: g.price_currency, bought_on: g.bought_on, bought_from: g.bought_from,
    value_estimate: g.value_estimate, value_currency: g.value_currency, value_dated: g.value_dated, notes: g.notes
  })).map((g) => ({ ...g, difference: gain(g) }));
  const byValue = [...items].sort((a, b) => (has(b.value_estimate) ? b.value_estimate : -1) - (has(a.value_estimate) ? a.value_estimate : -1) || a.name.localeCompare(b.name));
  return { report: 'hardware', generated: today(), items: byValue, listed: totals(items) };
}

export const REPORTS = { insurance: insuranceReport, completeness: completenessReport, storage: storageReport, duplicates: duplicatesReport, hardware: hardwareReport };

/* ───────── as a spreadsheet ───────── */

const BASE = [['Platform', 'platform_name'], ['Game Title', 'title'], ['Region', 'region'], ['Edition', 'edition'], ['Operating System', 'os'], ['Catalog Number', 'catalog_number'], ['Serial Number', 'serial_number'],
  ['Completeness', 'completeness'], ['Missing Parts', 'missing_parts'], ['Grading Company', 'grading_company'], ['Grading Score', 'grading_score'], ['Condition', 'condition']];
const PAID = [['Purchase Price', 'price_paid'], ['Currency', 'price_currency'], ['Purchase Date', 'bought_on'], ['Purchase Source', 'bought_from']];
const WORTH = [['Estimated Value', 'value_estimate'], ['Value Currency', 'value_currency'], ['Value Recorded', 'value_dated']];
const END = [['Notes', 'notes'], ['Storage Location', 'storage_location'], ['Hidden', 'hidden']];
const COLUMNS = {
  insurance: [...BASE, ...WORTH, ...PAID, ['Value less cost (same currency)', 'difference'], ...END],
  completeness: [...BASE, ['You own a complete copy', 'have_complete'], ['Listed as', 'listed'], ...PAID, ...WORTH, ...END],
  storage: [['Place', 'place'], ...BASE, ...END],
  hardware: [['Model Name', 'name'], ['Type', 'type'], ['Model Number', 'model_number'], ['Serial Number', 'serial_number'], ['Works With', 'works_with'], ['Condition', 'condition'], ...PAID, ...WORTH,
    ['Value less cost (same currency)', 'difference'], ['Notes', 'notes']],
  duplicates: [['Copies of this game', 'count'], ['Differ in', 'differs'], ...BASE, ['Most complete', 'most_complete'], ...PAID, ['Break-even (what you paid)', 'break_even'], ...WORTH, ['Value less cost (same currency)', 'difference'], ...END]
};

/** The rows of a report as a flat list, one per copy. */
function rowsOf(r) {
  if (r.report === 'insurance' || r.report === 'hardware') return r.items;
  if (r.report === 'completeness') return [...r.items.map((g) => ({ ...g, listed: 'Loose or incomplete' })), ...r.not_recorded.map((g) => ({ ...g, listed: 'Completeness not recorded' }))];
  if (r.report === 'storage') return [...r.places.flatMap((p) => p.items.map((g) => ({ ...g, place: p.path }))), ...r.not_recorded.items.map((g) => ({ ...g, place: 'Not recorded' }))];
  return r.groups.flatMap((g) => g.copies.map((c) => ({ ...c, count: g.count, differs: g.differs.join('; ') })));
}

export function reportCsv(report) {
  const columns = COLUMNS[report.report];
  const cell = (v) => csvCell(v === true ? 'yes' : v === false ? 'no' : v);
  const lines = [columns.map(([name]) => csvCell(name)).join(',')];
  for (const row of rowsOf(report)) lines.push(columns.map(([, key]) => cell(row[key])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';   // the mark tells Excel the file is UTF-8
}
