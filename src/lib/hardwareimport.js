// Hardware as a CSV: a list of the person's own equipment out, or in. Importing only ever ADDS: a row that is already on the list (the same type, model name, model number
// and serial number) is left exactly as it is and reported as "already there", so importing a file twice, or one you exported, adds nothing. Nothing is deleted. Only when the
// person ticks "update" are the details of such a row filled in from the file (an empty cell never clears anything). Receipts and pictures are files and can't be in a CSV.
import db from '../db.js';
import { parseCsv } from './namecsv.js';
import { csvCell } from './export.js';
import { cleanText, parseAmount, parseDate, defaultCurrency } from './purchase.js';
import { squash, readHeader, analyseDates, readDate, readMoney, capped } from './csvimport.js';
import { parseHardware, listHardware, addHardware, updateHardware, TYPES, NOT_SPECIFIC } from './hardware.js';

const MAX_ROWS = 5000;

const HEADER = {
  type: ['type', 'hardwaretype', 'kind', 'category'],
  type_other: ['whatisit', 'othertype', 'typeother', 'kindofitem'],
  name: ['modelname', 'name', 'model', 'itemname', 'hardwarename'],
  model_number: ['modelnumber', 'modelno', 'modelnr', 'partnumber'],
  serial_number: ['serialnumber', 'serialno', 'serial'],
  works_with: ['workswith', 'platform', 'platforms', 'console', 'system', 'compatiblewith'],
  price: ['purchaseprice', 'price', 'pricepaid', 'paid', 'cost', 'amountpaid'],
  currency: ['currency', 'purchasecurrency', 'pricecurrency', 'currencycode'],
  on: ['purchasedate', 'boughton', 'datebought', 'purchased', 'dateacquired', 'dateofpurchase'],
  from: ['purchasesource', 'boughtfrom', 'purchasedfrom', 'seller', 'shop', 'store', 'source', 'wherebought', 'acquiredfrom'],
  value: ['estimatedvalue', 'estvalue', 'value', 'currentvalue'],
  value_currency: ['valuecurrency', 'estimatedvaluecurrency'],
  condition: ['condition', 'state'],
  notes: ['notes', 'note', 'comment', 'comments']
};

const FIELD_LABELS = { works_with: 'Works With', price_paid: 'Purchase Price', bought_on: 'Purchase Date', bought_from: 'Purchase Source', value_estimate: 'Estimated Value', condition: 'Condition', notes: 'Notes' };

/** The columns of the spreadsheet, in this order: [heading, how to read it from an item]. */
const COLUMNS = [
  ['Type', (g) => g.type], ['What Is It', (g) => g.type_other], ['Model Name', (g) => g.name], ['Model Number', (g) => g.model_number], ['Serial Number', (g) => g.serial_number],
  ['Works With', (g) => (g.any_platform ? 'Not platform specific' : g.platforms.map((p) => p.label).join('; '))],
  ['Purchase Price', (g) => g.price_paid], ['Currency', (g) => g.price_currency], ['Purchase Date', (g) => g.bought_on], ['Purchase Source', (g) => g.bought_from],
  ['Estimated Value', (g) => g.value_estimate], ['Value Currency', (g) => g.value_currency], ['Value Recorded', (g) => g.value_dated],
  ['Condition', (g) => g.condition], ['Notes', (g) => g.notes],
  ['Has Receipt', (g) => (g.receipt ? 'yes' : 'no')], ['Has My Photo', (g) => (g.photos.mine ? 'yes' : 'no')], ['Has Official Picture', (g) => (g.photos.official ? 'yes' : 'no')]
];

/** A person's whole list as a spreadsheet (the mark at the start tells Excel it is UTF-8). The last three columns say whether a file is kept; they are ignored on import. */
export function hardwareCsv(userId) {
  const lines = [COLUMNS.map(([h]) => csvCell(h)).join(',')];
  for (const g of listHardware(userId, { sort: 'name' }).items) lines.push(COLUMNS.map(([, f]) => csvCell(f(g))).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** The column names alone, ready to fill in. */
export const hardwareTemplate = () => '﻿' + COLUMNS.slice(0, 15).map(([h]) => csvCell(h)).join(',') + '\r\n';

const sameWords = (v) => squash(v);
const keyOf = (type, other, name, model, serial) => [type, type === 'Other' ? sameWords(other) : '', sameWords(name), sameWords(model), sameWords(serial)].join('\n');
const canonType = (text) => TYPES.find((t) => squash(t) === squash(text)) || null;

/**
 * Read a Hardware CSV (Type and Model Name are required; the header row is required, the order is not). With apply: false nothing is saved and the answer says what would happen.
 * update: a row already on the list fills in its details from the file (otherwise it is left alone). date_order: how the person says the dates are written ('dmy' or 'mdy').
 */
export function importHardwareCsv(userId, csvText, { apply = false, update = false, date_order: dateOrder = null } = {}) {
  const table = parseCsv(String(csvText || ''));
  if (!table.length) throw Object.assign(new Error('The file is empty.'), { status: 400 });
  const { col, read, ignored } = readHeader(table[0], HEADER);
  if (col.type < 0 || col.name < 0) throw Object.assign(new Error('The first row must name the columns: at least Type and Model Name.'), { status: 400 });
  const body = table.slice(1);
  if (body.length > MAX_ROWS) throw Object.assign(new Error(`A file can hold at most ${MAX_ROWS} rows.`), { status: 400 });
  const dates = analyseDates(col.on >= 0 ? body.map((r, i) => ({ line: i + 2, text: r[col.on] })) : [], dateOrder);

  const problems = capped(), rows = [];
  let skipped = 0, bad = 0;
  body.forEach((r, i) => {
    const line = i + 2;
    const cell = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
    const skip = (reason) => { skipped++; problems.push({ line, reason, skipped: true }); };
    if (!r.some((c) => String(c || '').trim())) return;   // an empty line
    const name = cleanText(cell('name'), 10000);
    if (!name) return skip('No Model Name');
    const type = canonType(cell('type'));
    if (!type) return skip(cell('type') ? `Unknown type "${cell('type').slice(0, 40)}" (use Console, Handheld, PC, Controller, Racing Wheel, Camera, Dock, Keyboard, Mouse, Light Gun, Storage or Other)` : 'No type');
    const f = { type, name };
    const leftOut = (label, value, err) => { bad++; problems.push({ line, reason: `${label} "${String(value).slice(0, 40)}" was left out.`, why: err.message }); };
    const attempt = (label, value, part) => { try { const ok = parseHardware({ type, ...part }, userId, {}); delete ok.hw_type; delete ok.platforms; delete ok.any_platform; Object.assign(f, ok); } catch (err) { leftOut(label, value, err); } };
    if (type === 'Other' && cell('type_other')) attempt('What Is It', cell('type_other'), { type_other: cell('type_other') });
    for (const k of ['model_number', 'serial_number', 'notes']) if (cell(k)) attempt(FIELD_LABELS[k] || (k === 'model_number' ? 'Model Number' : 'Serial Number'), cell(k), { [k]: cell(k) });
    if (cell('condition')) attempt('Condition', cell('condition'), { condition: cell('condition') });
    if (cell('from')) attempt('Purchase Source', cell('from'), { bought_from: cell('from') });
    const works = cell('works_with');
    if (works) {
      if (squash(works) === squash('Not platform specific') || squash(works) === 'any' || squash(works) === 'all') f.any_platform = true;
      else {
        try { const list = JSON.parse(parseHardware({ platforms: works.replace(/[|,\n]/g, ';') }, userId, {}).platforms || '[]'); f.platforms = list.map((p) => p.slug || p.text); } catch (err) { leftOut('Works With', works, err); }
      }
    }
    for (const [k, currencyCell, amountKey, currencyKey, label, what] of [['price', 'currency', 'price_paid', 'price_currency', 'Purchase Price', 'price'], ['value', 'value_currency', 'value_estimate', 'value_currency', 'Estimated Value', 'value']]) {
      if (!cell(k)) continue;
      const money = readMoney(cell(k), cell(currencyCell), defaultCurrency(userId));
      if (k === 'value' && !money.currency && f.price_currency) money.currency = f.price_currency;   // a value with no currency of its own is in the one the price was paid in
      try { Object.assign(f, parseAmount({ [amountKey]: money.amount, ...(money.currency ? { [currencyKey]: money.currency } : {}) }, userId, {}, amountKey, currencyKey, what)); }
      catch (err) { leftOut(label, cell(k), err); }
    }
    if (cell('on') && !(dates.must_choose && !readDate(cell('on'), dates.order))) {   // not chosen yet: the preview asks, and nothing is wrong with the row
      const iso = readDate(cell('on'), dates.order);
      try { if (!iso) throw new Error('It is not a date that can be read.'); f.bought_on = parseDate(iso); } catch (err) { leftOut('Purchase Date', cell('on'), err); }
    }
    rows.push({ line, f });
  });
  // The body that parseHardware accepted has database column names; the items the person already has are compared in their own shape.
  const have = listHardware(userId).items;
  const pool = new Map();
  for (const g of have) { const k = keyOf(g.type, g.type_other, g.name, g.model_number, g.serial_number); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(g); }

  let added = 0, already = 0, updated = 0;
  const changes = capped();
  const plan = [];
  for (const row of rows) {
    const f = row.f;
    const k = keyOf(f.type, f.type_other, f.name, f.model_number, f.serial_number);
    const hit = pool.get(k)?.shift();
    if (!hit) { added++; plan.push({ add: f }); continue; }
    already++;
    if (!update) continue;
    const set = {};
    const note = (field, from, to) => changes.push({ line: row.line, name: hit.name, field: FIELD_LABELS[field] || field, from: from ?? '', to: to ?? '' });
    if (f.any_platform && !hit.any_platform) { set.any_platform = true; note('works_with', hit.platforms.map((p) => p.label).join('; '), 'Not platform specific'); }
    else if (f.platforms?.length && f.platforms.join('|') !== hit.platforms.map((p) => p.slug || p.text).join('|') && !hit.any_platform) { set.platforms = f.platforms; note('works_with', hit.platforms.map((p) => p.label).join('; '), f.platforms.join('; ')); }
    for (const [field, now] of [['price_paid', hit.price_paid], ['bought_on', hit.bought_on], ['bought_from', hit.bought_from], ['value_estimate', hit.value_estimate], ['condition', hit.condition], ['notes', hit.notes]]) {
      if (f[field] !== undefined && f[field] !== null && f[field] !== now) {
        set[field] = f[field]; note(field, now, f[field]);
        if (field === 'price_paid' && f.price_currency) set.price_currency = f.price_currency;
        if (field === 'value_estimate' && f.value_currency) set.value_currency = f.value_currency;
      }
    }
    if (Object.keys(set).length) { updated++; plan.push({ update: hit.id, set }); }
  }

  if (apply) {
    if (dates.must_choose) throw Object.assign(new Error('Choose how the dates in this file are written, then import.'), { status: 409 });
    db.transaction(() => {
      for (const p of plan) {
        if (p.add) addHardware(userId, toBody(p.add));
        else updateHardware(userId, p.update, toBody(p.set));
      }
    })();
  }
  const byType = {}; for (const r of rows) byType[r.f.type] = (byType[r.f.type] || 0) + 1;
  return {
    applied: Boolean(apply), csv_rows: body.length, items: rows.length, by_type: byType, added, already_there: already, updated: update ? updated : 0, skipped, bad_details: bad,
    problems: problems.items, problems_total: problems.total, columns: read, ignored, dates, update: Boolean(update), changes: changes.items, changes_total: changes.total,
    sample: rows.slice(0, 5).map((r) => ({ type: r.f.type, name: r.f.name }))
  };
}

/** The row as the plain request body addHardware and updateHardware read. */
const toBody = (f) => ({ ...f });
