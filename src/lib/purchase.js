// What a person paid for something they own: price (with its currency), when and where. Shared by the Physical shelf, Digital games and DLC.
import db from '../db.js';
import { decodeEntities } from './metadata.js';
import { CURRENCIES, systemCurrency } from './country.js';

export { CURRENCIES };

export const isBlank = (v) => v === null || v === undefined || v === '' || (typeof v === 'string' && !v.trim());
export const cleanText = (v, n = 200) => decodeEntities(String(v ?? '').trim()).slice(0, n);
export const refuse = (m) => Object.assign(new Error(m), { status: 400 });

/** The currency a new price starts in: the system's (Country setting), else the one this person saved before, else none (the form asks; nothing is guessed). */
export function defaultCurrency(userId) {
  const sys = systemCurrency();
  if (sys) return sys;
  const v = db.prepare("SELECT value FROM user_prefs WHERE user_id = ? AND key = 'price_currency'").get(userId)?.value;
  return CURRENCIES.includes(v) ? v : null;
}

const MESSAGES = {
  price: 'The price must be a number from 0 to 1,000,000.',
  value: 'The estimated value must be a number from 0 to 1,000,000.'
};

/**
 * One amount and its currency (price_paid + price_currency, or value_estimate + value_currency). Only what was given comes back. An amount always ends up
 * with a currency: the one given, else the one already there, else the default; with none of them it is refused.
 */
export function parseAmount(body, userId, current, amountKey, currencyKey, what = 'price') {
  const out = {};
  if (body[amountKey] !== undefined) {
    if (isBlank(body[amountKey])) out[amountKey] = null;
    else {
      const n = typeof body[amountKey] === 'number' ? body[amountKey] : Number(String(body[amountKey]).trim().replace(',', '.'));
      if (!Number.isFinite(n) || n < 0 || n > 1000000) throw refuse(MESSAGES[what]);
      out[amountKey] = Math.round(n * 100) / 100;
    }
  }
  if (body[currencyKey] !== undefined) {
    if (isBlank(body[currencyKey])) out[currencyKey] = null;
    else { const c = String(body[currencyKey]).trim().toUpperCase(); if (!CURRENCIES.includes(c)) throw refuse('Choose a currency from the list.'); out[currencyKey] = c; }
  }
  const amount = out[amountKey] !== undefined ? out[amountKey] : current[amountKey] ?? null;
  if (amount === null) { if (out[amountKey] === null || out[currencyKey] !== undefined) out[currencyKey] = null; }   // no amount: no currency either
  else {
    const cur = out[currencyKey] !== undefined ? out[currencyKey] : current[currencyKey] ?? null;
    if (!cur) { const d = userId != null ? defaultCurrency(userId) : null; if (!d) throw refuse('Choose a currency for the price.'); out[currencyKey] = d; }
  }
  return out;
}

/** A real calendar date as YYYY-MM-DD, from 1970 and not in the future (null = cleared). */
export function parseDate(value) {
  if (isBlank(value)) return null;
  const d = String(value).trim();
  const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T00:00:00Z') : null;
  if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d || t.getUTCFullYear() < 1970 || t.getTime() > Date.now() + 2 * 86400000) throw refuse('The date bought must be a real date (YYYY-MM-DD), not in the future.');
  return d;
}

/** Price, currency, date and source, as column → value (blank = null = cleared). Only the fields that were given. */
export function parsePurchase(body = {}, userId = null, current = {}) {
  const out = parseAmount(body, userId, current, 'price_paid', 'price_currency');
  if (body.bought_from !== undefined) out.bought_from = cleanText(body.bought_from, 100) || null;
  if (body.bought_on !== undefined) out.bought_on = parseDate(body.bought_on);
  return out;
}

export const PURCHASE_COLUMNS = ['price_paid', 'price_currency', 'bought_on', 'bought_from'];
export const hasPurchase = (r) => Boolean(r) && PURCHASE_COLUMNS.some((k) => r[k] !== null && r[k] !== undefined && r[k] !== '');

/** Where this person has bought before, in one list ("digital": games and DLC; "physical": the shelf; "hardware": their equipment), most used first, to suggest when typing. */
export function purchaseSources(userId, library) {
  const from = library === 'digital'
    ? 'SELECT bought_from FROM digital_purchases WHERE user_id = @u UNION ALL SELECT bought_from FROM digital_dlc WHERE user_id = @u'
    : library === 'hardware' ? 'SELECT bought_from FROM hardware WHERE user_id = @u'
    : 'SELECT bought_from FROM physical_games WHERE user_id = @u';
  return db.prepare(`SELECT MIN(bought_from) AS name, COUNT(*) AS n FROM (
      ${from}
    ) WHERE bought_from IS NOT NULL AND bought_from <> '' GROUP BY lower(bought_from) ORDER BY n DESC, name COLLATE NOCASE LIMIT 200`).all({ u: userId }).map((r) => r.name);
}
