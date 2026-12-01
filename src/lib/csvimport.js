// What both collection imports (Digital and Physical) share: reading the header row, working out which way round a file's dates are written,
// and reading money cells. Nothing here saves anything.
import { DATE_ORDERS, systemDateOrder } from './country.js';

export const squash = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

/** Which column holds what, from { field: [accepted header names] }. Also says which headers were read and which were ignored, for the preview. */
export function readHeader(headerRow, spec) {
  const head = headerRow.map(squash);
  const col = Object.fromEntries(Object.entries(spec).map(([k, names]) => [k, names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1]));
  const used = new Map(Object.entries(col).filter(([, i]) => i >= 0).map(([k, i]) => [i, k]));
  const read = [], ignored = [];
  headerRow.forEach((h, i) => { const name = String(h).trim(); if (!name) return; if (used.has(i)) read.push({ column: name, field: used.get(i) }); else ignored.push(name); });
  return { col, read, ignored };
}

const ISO = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
const PARTS = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/;
const pad = (n) => String(n).padStart(2, '0');
const realDate = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null; };

/** One cell as YYYY-MM-DD, read in the given order ('dmy' or 'mdy'; year-first dates need none). null when it cannot be read that way. */
export function readDate(text, order) {
  const s = String(text || '').trim();
  let m = ISO.exec(s);
  if (m) return realDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = PARTS.exec(s);
  if (!m || (order !== 'dmy' && order !== 'mdy')) return null;
  const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return order === 'dmy' ? realDate(y, b, a) : realDate(y, a, b);
}

/**
 * Look at every date in a file ([{ line, text }]) before reading any of them. A first number over 12 can only be a day (day first); a second number over 12
 * means month first. With neither anywhere, the file cannot be told apart and the person must say (it is never assumed to be month first).
 * chosen: what the person picked in the preview; it always wins. Returns what to read them with, and everything the preview needs to explain itself.
 */
export function analyseDates(cells, chosen = null) {
  const dmyLines = [], mdyLines = [], open = [];
  for (const c of cells) {
    const m = PARTS.exec(String(c.text || '').trim());
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2]);
    if (a > 12 && b <= 12) dmyLines.push(c);
    else if (b > 12 && a <= 12) mdyLines.push(c);
    else if (a <= 12 && b <= 12 && a !== b) open.push(c);   // 03/04: either way round (05/05 reads the same both ways)
    else if (a === b && a <= 12) open.push({ ...c, same: true });
  }
  const any = dmyLines.length + mdyLines.length + open.length > 0;
  const mixed = dmyLines.length > 0 && mdyLines.length > 0;
  const detected = mixed ? null : dmyLines.length ? 'dmy' : mdyLines.length ? 'mdy' : null;
  const unsure = any && !detected && (mixed || open.some((c) => !c.same));
  const pick = DATE_ORDERS.includes(chosen) && chosen !== 'ymd' ? chosen : null;
  const preset = ['dmy', 'mdy'].includes(systemDateOrder()) ? systemDateOrder() : null;
  const order = !any ? null : pick || detected || (unsure ? preset : 'dmy');   // only same-both-ways dates left: either order gives the same day
  const sample = (dmyLines[0] || mdyLines[0] || open.find((c) => !c.same) || open[0]) || null;
  const lines = (list) => list.slice(0, 5).map((c) => c.line);
  return {
    present: any, detected, mixed, unsure, order,
    must_choose: unsure && !pick && !preset,   // nothing to preselect: nothing is saved until the person says
    dmy_lines: mixed ? lines(dmyLines) : [], mdy_lines: mixed ? lines(mdyLines) : [],
    examples: sample ? [{ text: sample.text, dmy: readDate(sample.text, 'dmy'), mdy: readDate(sample.text, 'mdy') }] : []
  };
}

const SYMBOLS = { '£': 'GBP', '$': 'USD', '€': 'EUR', '¥': 'JPY', '₩': 'KRW', '₹': 'INR' };

/**
 * A money cell such as "£4.50", "3,00" or "1,200". Returns { amount, currency } as text for parseAmount to check; currency is only set when the cell's
 * symbol says which one and there is no currency cell. A "$" is used by many countries: it takes the system's currency when that is a dollar.
 */
export function readMoney(cell, currencyCell, fallbackCurrency = null) {
  const text = String(cell || '').trim();
  const sym = text.replace(/[0-9.,\s-]/g, '').charAt(0);
  let amount = text.replace(/[^0-9.,-]/g, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(amount)) amount = amount.replace(/,/g, '');   // 1,200 and 1,200.50 are thousands
  let currency = String(currencyCell || '').trim() || null;
  if (!currency && sym && SYMBOLS[sym]) currency = sym === '$' && ['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'TWD', 'MXN', 'ARS', 'CLP'].includes(fallbackCurrency) ? fallbackCurrency : SYMBOLS[sym];
  return { amount: amount || text, currency };
}

/** A list the preview can carry however long the file is: the first `max` items and how many there were in all. */
export function capped(max = 500) {
  const items = []; let total = 0;
  return { items, push(x) { total++; if (items.length < max) items.push(x); }, get total() { return total; } };
}
