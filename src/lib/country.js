// The Country setting (one for the whole system, set by an admin). It only supplies three starting points, each kept as a setting of its own so an admin
// can take one and not another: the currency a new price starts in, the order dates are written in, and the age rating classification.
// Choosing a country never converts a saved price, and never changes a classification unless the admin ticks it.
import db from '../db.js';
import { SYSTEMS } from './ratingscale.js';
import { ratingSystem, setRatingSystem } from './ratings.js';

/** Currency codes a price can be in (stored as the code, so a report can total each one separately). */
export const CURRENCIES = ['GBP', 'USD', 'EUR', 'JPY', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'CNY', 'KRW', 'INR', 'BRL', 'MXN',
  'HKD', 'SGD', 'MYR', 'TWD', 'ZAR', 'AED', 'SAR', 'ARS', 'CLP'];

/** dmy = 31-12-2026, mdy = 12-31-2026, ymd = 2026-12-31. */
export const DATE_ORDERS = ['dmy', 'mdy', 'ymd'];

// code → [name, currency, date order, classification to suggest (null: the country's own board is not one the app has, so the admin chooses)]
const TABLE = {
  AE: ['United Arab Emirates', 'AED', 'dmy', null], AR: ['Argentina', 'ARS', 'dmy', null], AT: ['Austria', 'EUR', 'dmy', 'pegi'], AU: ['Australia', 'AUD', 'dmy', 'acb'],
  BE: ['Belgium', 'EUR', 'dmy', 'pegi'], BR: ['Brazil', 'BRL', 'dmy', null], CA: ['Canada', 'CAD', 'ymd', 'esrb'], CH: ['Switzerland', 'CHF', 'dmy', 'pegi'],
  CL: ['Chile', 'CLP', 'dmy', null], CN: ['China', 'CNY', 'ymd', null], CZ: ['Czechia', 'CZK', 'dmy', 'pegi'], DE: ['Germany', 'EUR', 'dmy', null],
  DK: ['Denmark', 'DKK', 'dmy', 'pegi'], ES: ['Spain', 'EUR', 'dmy', 'pegi'], FI: ['Finland', 'EUR', 'dmy', 'pegi'], FR: ['France', 'EUR', 'dmy', 'pegi'],
  GB: ['United Kingdom', 'GBP', 'dmy', 'pegi'], HK: ['Hong Kong', 'HKD', 'dmy', null], IE: ['Ireland', 'EUR', 'dmy', 'pegi'], IN: ['India', 'INR', 'dmy', null],
  IT: ['Italy', 'EUR', 'dmy', 'pegi'], JP: ['Japan', 'JPY', 'ymd', null], KR: ['South Korea', 'KRW', 'ymd', null], MX: ['Mexico', 'MXN', 'dmy', null],
  MY: ['Malaysia', 'MYR', 'dmy', null], NL: ['Netherlands', 'EUR', 'dmy', 'pegi'], NO: ['Norway', 'NOK', 'dmy', 'pegi'], NZ: ['New Zealand', 'NZD', 'dmy', null],
  PL: ['Poland', 'PLN', 'dmy', 'pegi'], PT: ['Portugal', 'EUR', 'dmy', 'pegi'], SA: ['Saudi Arabia', 'SAR', 'dmy', null], SE: ['Sweden', 'SEK', 'ymd', 'pegi'],
  SG: ['Singapore', 'SGD', 'dmy', null], TW: ['Taiwan', 'TWD', 'ymd', null], US: ['United States', 'USD', 'mdy', 'esrb'], ZA: ['South Africa', 'ZAR', 'ymd', null]
};

export const countryList = () => Object.entries(TABLE).map(([code, [name, currency, date_order, system]]) => ({ code, name, currency, date_order, system })).sort((a, b) => a.name.localeCompare(b.name));

const get = (key) => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
const set = (key, value) => {
  if (value === null) db.prepare('DELETE FROM meta WHERE key = ?').run(key);
  else db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
};

export const systemCountry = () => (TABLE[get('country')] ? get('country') : null);
export const systemCurrency = () => (CURRENCIES.includes(get('default_currency')) ? get('default_currency') : null);
export const systemDateOrder = () => (DATE_ORDERS.includes(get('date_order')) ? get('date_order') : null);

/** What every signed-in person's screens need. */
export const localeSettings = () => ({ country: systemCountry(), currency: systemCurrency(), date_order: systemDateOrder(), currencies: CURRENCIES });

/** Ask the admin of a brand new install for the country, once (set when the first account is created; cleared by saving or by "Not now"). */
export const askCountry = () => get('country_ask') === '1';
export const markNewInstall = () => set('country_ask', '1');
export const dismissCountryQuestion = () => set('country_ask', null);

/**
 * Save what the admin ticked: any of country, currency, date_order and system (classification). A field left out is left as it is; null clears
 * the first three. Everything is checked before anything is saved.
 */
export function saveLocale(body = {}) {
  const refuse = (m) => Object.assign(new Error(m), { status: 400 });
  const next = {};
  if (body.country !== undefined) {
    const c = body.country === null || body.country === '' ? null : String(body.country).toUpperCase();
    if (c !== null && !TABLE[c]) throw refuse('Choose a country from the list.');
    next.country = c;
  }
  if (body.currency !== undefined) {
    const c = body.currency === null || body.currency === '' ? null : String(body.currency).toUpperCase();
    if (c !== null && !CURRENCIES.includes(c)) throw refuse('Choose a currency from the list.');
    next.default_currency = c;
  }
  if (body.date_order !== undefined) {
    const d = body.date_order === null || body.date_order === '' ? null : String(body.date_order);
    if (d !== null && !DATE_ORDERS.includes(d)) throw refuse('Choose a date format from the list.');
    next.date_order = d;
  }
  let system = null;
  if (body.system !== undefined && body.system !== null && body.system !== '') {
    if (!SYSTEMS[body.system]) throw refuse('Choose a classification from the list.');
    system = String(body.system);
  }
  for (const [k, v] of Object.entries(next)) set(k, v);
  if (system && system !== ratingSystem()) setRatingSystem(system);
  dismissCountryQuestion();
  return localeSettings();
}
