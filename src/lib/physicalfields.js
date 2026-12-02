// What a collector records about one copy on the Physical shelf: the fixed lists, the spellings a CSV may use for them, and the checks.
import db from '../db.js';
import { titleIdentity } from './titleid.js';
import { isBlank, cleanText, refuse, parsePurchase, parseAmount } from './purchase.js';
import { squash } from './csvimport.js';
import { osText } from './pcos.js';

export const REGIONS = ['PAL', 'NTSC-U', 'NTSC-J', 'Region Free'];
export const MEDIA = ['Disc', 'Cartridge', 'Cassette', 'Disk'];
export const COMPLETENESS = ['Loose', 'Incomplete', 'CIB', 'Sealed', 'Graded'];
/** The completeness a copy can have parts missing under, and the parts that can be ticked as missing. */
export const PARTLY = ['Loose', 'Incomplete'];
export const PARTS = ['Box', 'Manual', 'Inserts'];
/** Offered in the forms; a person may type their own. */
export const EDITIONS = ['First Print', 'Platinum', 'Greatest Hits', "Collector's Edition", 'Steelbook', 'Not for Resale'];
/** Offered as tick boxes; a copy can have several, and a person may add their own. */
export const CONDITIONS = ['New', 'Mint', 'Good', 'Fair', 'Poor', 'Resealed', 'Repro Label/Case', 'Disc Resurfaced', 'Damaged', 'Battery replaced'];
/** Words offered before: still spelled properly, and kept as a person's own condition. */
const OLD_CONDITIONS = ['Sealed', 'Sun-faded'];

const lookup = (list, aliases = {}) => {
  const m = new Map(list.map((v) => [squash(v), v]));
  for (const [k, v] of Object.entries(aliases)) m.set(k, v);
  return (input) => m.get(squash(input)) || null;
};
export const knownRegion = lookup(REGIONS, { europe: 'PAL', eu: 'PAL', pala: 'PAL', palb: 'PAL', australia: 'PAL', aus: 'PAL', uk: 'PAL', ntscus: 'NTSC-U', ntscuc: 'NTSC-U', us: 'NTSC-U', usa: 'NTSC-U', ntscjp: 'NTSC-J', ntscjapan: 'NTSC-J', jp: 'NTSC-J', jpn: 'NTSC-J', japan: 'NTSC-J', free: 'Region Free', multiregion: 'Region Free', allregions: 'Region Free' });
export const knownMedium = lookup(MEDIA, { cd: 'Disc', dvd: 'Disc', bluray: 'Disc', cart: 'Cartridge', tape: 'Cassette', floppy: 'Disk', floppydisk: 'Disk', diskette: 'Disk' });
export const knownCompleteness = lookup(COMPLETENESS, { boxedincomplete: 'Incomplete', partial: 'Incomplete', completeinbox: 'CIB', complete: 'CIB', cartonly: 'Loose', disconly: 'Loose', factorysealed: 'Sealed' });
export const knownEdition = lookup(EDITIONS, { '1stprint': 'First Print', firstprinting: 'First Print', collectors: "Collector's Edition", collector: "Collector's Edition", nfr: 'Not for Resale' });
const knownCondition = lookup([...CONDITIONS, ...OLD_CONDITIONS], { reprolabel: 'Repro Label/Case', reprocase: 'Repro Label/Case', repro: 'Repro Label/Case', sunfaded: 'Sun-faded', resurfaced: 'Disc Resurfaced', newbattery: 'Battery replaced' });

/** "Sun-faded; Battery replaced" (or a list) as the conditions it names: listed ones in their proper spelling, anything else as typed. */
export function conditionList(value) {
  const parts = (Array.isArray(value) ? value : String(value ?? '').split(';')).map((x) => cleanText(x, 60).replace(/;/g, ',')).filter(Boolean);
  const out = [], seen = new Set();
  for (const p of parts) { const v = knownCondition(p) || p; const k = v.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(v); } }
  return out.slice(0, 12);
}

const knownPart = lookup(PARTS, { case: 'Box', boxcase: 'Box', booklet: 'Manual', instructions: 'Manual', insert: 'Inserts' });
/** "Box; Manual" (or with ,) or a list, as { parts: [known ones in order], unknown }. */
export function readParts(value) {
  const typed = (Array.isArray(value) ? value : String(value ?? '').split(/[;,]/)).map((x) => String(x).trim()).filter(Boolean);
  const found = new Set(), unknown = [];
  for (const p of typed) { const k = knownPart(p); if (k) found.add(k); else unknown.push(p.slice(0, 40)); }
  return { parts: PARTS.filter((p) => found.has(p)), unknown };
}

/**
 * What a copy is missing, "Box; Manual", or null when that is not recorded. Only a loose or incomplete copy has missing parts. Until the person has
 * said, the older "comes with" ticks answer where they marked a part as not there; '' means they cleared that.
 */
export function missingParts(r) {
  if (!PARTLY.includes(r.completeness)) return null;
  if (r.missing_parts !== null && r.missing_parts !== undefined) return r.missing_parts || null;
  return [r.inc_box === 0 && 'Box', r.inc_manual === 0 && 'Manual', r.inc_inserts === 0 && 'Inserts'].filter(Boolean).join('; ') || null;
}

/** Free text columns and how long each may be. */
export const TEXT_FIELDS = { serial_number: 80, activation_code: 200, catalog_number: 60, required_hardware: 200, storage_location: 120, grading_company: 60, grading_score: 30 };
const INCLUDES = ['inc_box', 'inc_manual', 'inc_media', 'inc_inserts'];

const triState = (v, f) => {
  if (isBlank(v)) return null;
  const t = String(v).trim().toLowerCase();
  if (v === true || v === 1 || ['1', 'true', 'yes', 'y', 'x'].includes(t)) return 1;
  if (v === false || v === 0 || ['0', 'false', 'no', 'n'].includes(t)) return 0;
  throw refuse(`${f.replace('inc_', '')} must be yes or no`);
};

const fromList = (value, known, message) => {
  if (isBlank(value)) return null;
  const v = known(value);
  if (!v) throw refuse(message);
  return v;
};

/**
 * Check the collector fields of a request body. Returns only the fields that were given, as column → value (blank = null = cleared).
 * current is the copy's present row (so a price can be given without repeating its currency). Region is handled by the caller: an old value that is
 * not in the list is kept.
 */
export function parseDetails(body = {}, userId = null, current = {}) {
  const out = { ...parsePurchase(body, userId, current), ...parseAmount(body, userId, current, 'value_estimate', 'value_currency', 'value') };
  if (body.edition !== undefined) { const v = cleanText(body.edition, 80); out.edition = v ? knownEdition(v) || v : null; }
  if (body.medium !== undefined) out.medium = fromList(body.medium, knownMedium, 'Choose a medium from the list.');
  if (body.completeness !== undefined) out.completeness = fromList(body.completeness, knownCompleteness, 'Choose a completeness from the list.');
  if (body.condition !== undefined) out.condition = conditionList(body.condition).join('; ') || null;
  for (const [f, max] of Object.entries(TEXT_FIELDS)) if (body[f] !== undefined) out[f] = cleanText(body[f], max) || null;
  // Required Hardware may point at an item on the person's own Hardware list. Typing different words, or none, lets the link go.
  if (body.required_hardware_id !== undefined) {
    if (isBlank(body.required_hardware_id)) out.required_hardware_id = null;
    else {
      const id = Number(body.required_hardware_id);
      if (!Number.isInteger(id) || userId == null || !db.prepare('SELECT 1 FROM hardware WHERE id = ? AND user_id = ?').get(id, userId)) throw refuse('That hardware is not on your Hardware list.');
      out.required_hardware_id = id;
    }
  } else if (current.required_hardware_id && body.required_hardware !== undefined && (out.required_hardware === null || out.required_hardware !== (current.required_hardware ?? null))) out.required_hardware_id = null;
  if (out.required_hardware === null) out.required_hardware_id = null;
  if (body.missing_parts !== undefined) out.missing_parts = readParts(body.missing_parts).parts.join('; ');
  // A grade belongs to a graded copy: choosing another completeness clears it.
  const completeness = out.completeness !== undefined ? out.completeness : current.completeness ?? null;
  // Missing parts belong to a loose or incomplete copy.
  if (!PARTLY.includes(completeness) && (out.completeness !== undefined || out.missing_parts !== undefined)) out.missing_parts = null;
  if (completeness !== 'Graded') for (const f of ['grading_company', 'grading_score']) { if (out.completeness !== undefined) out[f] = null; else if (out[f]) out[f] = null; }
  if (body.os !== undefined) out.os = osText(body.os);
  for (const f of INCLUDES) if (body[f] !== undefined) out[f] = triState(body[f], f);
  return out;
}

/** Complete in box, from the older "comes with" ticks: the box, the manual and the disc or cartridge are all there. null when none of it is recorded. */
export const isComplete = (r) => (INCLUDES.every((f) => r[f] == null) ? null : r.inc_box === 1 && r.inc_manual === 1 && r.inc_media === 1 && r.inc_inserts !== 0);

/** What the older ticks say a copy's completeness is, when they say it clearly (else null). */
export const completenessFromTicks = (r) => (isComplete(r) ? 'CIB' : r.inc_media === 1 && r.inc_box === 0 && r.inc_manual === 0 ? 'Loose' : r.inc_media === 1 && r.inc_box === 1 && (r.inc_manual === 0 || r.inc_inserts === 0) ? 'Incomplete' : null);

/* ───────── telling copies apart ───────── */

/** What tells two copies of a game apart, beside platform and title. */
export const IDENTITY = ['region', 'edition', 'medium', 'catalog_number', 'os', 'serial_number'];
const idText = (v) => String(v || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export const identityOf = (r) => IDENTITY.map((f) => idText(f === 'region' ? knownRegion(r.region) || r.region : r[f]));

/** The copy's database key before any "#2": title and region as always, followed by the other three when any of them is filled. */
export function baseKey(r) {
  const [, edition, medium, catalog, os, serial] = identityOf(r);
  const base = `${titleIdentity(r.title)}|${squash(r.region)}`;
  const more = edition || medium || catalog ? `${base}|${edition}|${medium}|${catalog}` : base;
  const pc = os ? `${more}|os:${os}` : more;
  return serial ? `${pc}|sn:${serial}` : pc;
}

/* ───────── the day a value was recorded ───────── */

/** Today on the server's clock, as YYYY-MM-DD. */
export const today = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** What to store in value_dated when `next` columns are written over the saved row: a date when the value or its currency changes, nothing otherwise. */
export function valueDate(next, saved = {}) {
  if (next.value_estimate === undefined && next.value_currency === undefined) return {};
  const amount = next.value_estimate !== undefined ? next.value_estimate : saved.value_estimate ?? null;
  const currency = next.value_currency !== undefined ? next.value_currency : saved.value_currency ?? null;
  if (amount === null) return { value_dated: null };
  return amount === (saved.value_estimate ?? null) && currency === (saved.value_currency ?? null) ? {} : { value_dated: today() };
}
