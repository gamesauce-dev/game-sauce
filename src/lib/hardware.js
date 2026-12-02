// Hardware: the consoles, controllers and other equipment a person owns. Each person's own list: nobody else sees it, an admin included.
// A model name and a type are all that must be given. What a thing works with is any mix of platforms from the Library's list and the person's own words, or
// "not platform specific". A receipt is one file kept apart from the database (src/lib/receipts.js).
import db from '../db.js';
import { isBlank, cleanText, refuse, parsePurchase, purchaseSources } from './purchase.js';
import { squash } from './csvimport.js';
import { saveReceipt, checkReceipt, deleteReceiptFile, receiptFileExists } from './receipts.js';

export const TYPES = ['Console', 'PC', 'Controller', 'Racing Wheel', 'Camera', 'Dock', 'Keyboard', 'Mouse', 'Light Gun', 'Storage', 'Other'];
export const CONDITIONS = ['Mint', 'Good', 'Fair', 'Damaged', 'Needs Repair'];
export const SORTS = ['name', 'type', 'added', 'bought', 'price'];
export const NOT_SPECIFIC = '__any';
const MAX_PLATFORMS = 12;

const lookup = (list) => { const m = new Map(list.map((v) => [squash(v), v])); return (input) => m.get(squash(input)) || null; };
const knownType = lookup(TYPES);
const knownCondition = lookup(CONDITIONS);

const own = (userId, id) => db.prepare('SELECT * FROM hardware WHERE id = ? AND user_id = ?').get(Number(id), Number(userId));
const gone = () => Object.assign(new Error('That hardware is not on your list.'), { status: 404 });
const platformRows = () => db.prepare('SELECT slug, name, short_name FROM platforms').all();

/** What the person gave for "works with": a list (or "A; B") of platform names or slugs from the Library, or their own words. Anything that is a Library platform is kept as it (by slug). */
function readPlatforms(value) {
  const typed = (Array.isArray(value) ? value : String(value ?? '').split(';')).map((x) => cleanText(x, 40).replace(/;/g, ',')).filter(Boolean);
  const rows = platformRows(), bySlug = new Map(rows.map((p) => [p.slug, p.slug])), byName = new Map();
  for (const p of rows) for (const k of [p.name, p.short_name]) if (k && !byName.has(squash(k))) byName.set(squash(k), p.slug);
  const out = [], seen = new Set();
  for (const raw of typed) {
    const slug = bySlug.get(raw) || bySlug.get(raw.toLowerCase()) || byName.get(squash(raw)) || null;
    const item = slug ? { slug } : { text: raw };
    const key = slug ? `s:${slug}` : `t:${raw.toLowerCase()}`;
    if (!seen.has(key)) { seen.add(key); out.push(item); }
  }
  if (out.length > MAX_PLATFORMS) throw refuse(`A thing can work with at most ${MAX_PLATFORMS} platforms. Tick "Not platform specific" if it works with everything.`);
  return out;
}
const truthy = (v) => v === true || v === 1 || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());

/** Check the fields of a request body. Returns only what was given, as column → value (blank = null = cleared). current is the present row (for an update). */
export function parseHardware(body = {}, userId = null, current = {}) {
  const out = { ...parsePurchase(body, userId, current) };
  if (body.type !== undefined) {
    const v = knownType(body.type);
    if (!v) throw refuse('Choose a type from the list.');
    out.hw_type = v;
  }
  if (body.type_other !== undefined) out.type_other = cleanText(body.type_other, 60) || null;
  if (body.name !== undefined) {
    const v = cleanText(body.name, 120);
    if (!v) throw refuse('Model Name must be filled in.');
    out.name = v;
  }
  for (const [f, max] of [['model_number', 60], ['serial_number', 80], ['notes', 1000]]) if (body[f] !== undefined) out[f] = cleanText(body[f], max) || null;
  if (body.condition !== undefined) {
    if (isBlank(body.condition)) out.condition = null;
    else { const v = knownCondition(body.condition); if (!v) throw refuse('Choose a condition from the list.'); out.condition = v; }
  }
  // "Other" is the only type that says what it is; any other type forgets those words.
  if ((out.hw_type ?? current.hw_type) !== 'Other') out.type_other = null;
  // Not platform specific and a list of platforms exclude each other: the first wins whatever order they arrive in.
  const any = body.any_platform !== undefined ? truthy(body.any_platform) : Boolean(current.any_platform);
  if (body.any_platform !== undefined) out.any_platform = any ? 1 : 0;
  if (any) out.platforms = null;
  else if (body.platforms !== undefined) { const list = readPlatforms(body.platforms); out.platforms = list.length ? JSON.stringify(list) : null; }
  return out;
}

/** The platforms of one row, as { slug?, text?, label }: the Library's own name for a platform, the person's words for the rest. */
const platformsOf = (r, names) => {
  let list = [];
  try { list = JSON.parse(r.platforms || '[]'); } catch { /* damaged: shown as none */ }
  return list.filter((p) => p && (p.slug || p.text)).map((p) => (p.slug ? { slug: p.slug, label: names.get(p.slug) || p.slug } : { text: p.text, label: p.text }));
};
const platformKey = (p) => (p.slug ? p.slug : `~${p.text.toLowerCase()}`);

function shape(r, names = new Map(db.prepare('SELECT slug, name FROM platforms').all().map((p) => [p.slug, p.name]))) {
  const receipt = r.receipt_path ? { name: r.receipt_name || 'receipt', type: r.receipt_type || null, bytes: r.receipt_bytes ?? null, missing: !receiptFileExists(r.receipt_path), url: `/api/hardware/${r.id}/receipt` } : null;
  return {
    id: r.id, type: r.hw_type, type_other: r.type_other || null, name: r.name, model_number: r.model_number || null, serial_number: r.serial_number || null,
    any_platform: Boolean(r.any_platform), platforms: r.any_platform ? [] : platformsOf(r, names),
    price_paid: r.price_paid ?? null, price_currency: r.price_currency || null, bought_on: r.bought_on || null, bought_from: r.bought_from || null,
    condition: r.condition || null, notes: r.notes || null, receipt, created_at: r.created_at, updated_at: r.updated_at
  };
}

export function getHardware(userId, id) {
  const r = own(userId, id);
  return r ? shape(r) : null;
}

const collate = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;
const haystack = (g) => [g.name, g.model_number, g.serial_number, g.bought_from, g.notes, g.type, g.type_other, ...g.platforms.map((p) => p.label)].filter(Boolean).join('\n').toLocaleLowerCase();

/**
 * The person's list. The counts (types and platforms) are of everything they own, so the filters always show what is there; the items are what the filters leave.
 * options: type (one of TYPES), platform (a platform's slug, "~their words", or NOT_SPECIFIC), q (searched in every text field), sort (SORTS).
 */
export function listHardware(userId, { type = '', platform = '', q = '', sort = 'name' } = {}) {
  const names = new Map(db.prepare('SELECT slug, name FROM platforms').all().map((p) => [p.slug, p.name]));
  const all = db.prepare('SELECT * FROM hardware WHERE user_id = ?').all(Number(userId)).map((r) => shape(r, names));
  const types = {}, plats = new Map();
  let notSpecific = 0;
  for (const g of all) {
    types[g.type] = (types[g.type] || 0) + 1;
    if (g.any_platform) notSpecific++;
    for (const p of g.platforms) { const k = platformKey(p), e = plats.get(k) || { key: k, label: p.label, n: 0 }; e.n++; plats.set(k, e); }
  }
  const needle = String(q || '').trim().toLocaleLowerCase();
  let items = all.filter((g) => (!type || g.type === type)
    && (!platform || (platform === NOT_SPECIFIC ? g.any_platform : g.platforms.some((p) => platformKey(p) === platform)))
    && (!needle || haystack(g).includes(needle)));
  const by = SORTS.includes(sort) ? sort : 'name';
  const byName = (a, b) => collate(a.name, b.name) || collate(a.model_number || '', b.model_number || '') || a.id - b.id;
  const newest = (key) => (a, b) => (a[key] === b[key] ? byName(a, b) : !a[key] ? 1 : !b[key] ? -1 : a[key] < b[key] ? 1 : -1);   // newest first; the ones with none last
  const cost = (g) => (g.price_paid == null ? -1 : g.price_paid);
  items = items.sort(by === 'type' ? (a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || byName(a, b)
    : by === 'added' ? (a, b) => b.id - a.id
    : by === 'bought' ? newest('bought_on')
    : by === 'price' ? (a, b) => cost(b) - cost(a) || byName(a, b)
    : byName);
  return {
    items, total: all.length, shown: items.length, not_specific: notSpecific,
    types: TYPES.filter((t) => types[t]).map((t) => ({ type: t, n: types[t] })),
    platforms: [...plats.values()].sort((a, b) => collate(a.label, b.label))
  };
}

/** What the person typed before, to offer again: model names (most used first), their own platform words, the kinds they gave for "Other", and where they bought. */
export function hardwareSuggestions(userId) {
  const rows = db.prepare('SELECT name, type_other, platforms FROM hardware WHERE user_id = ?').all(Number(userId));
  const count = (list) => { const m = new Map(); for (const v of list) { const k = v.toLowerCase(), e = m.get(k) || { v, n: 0 }; e.n++; m.set(k, e); } return [...m.values()].sort((a, b) => b.n - a.n || collate(a.v, b.v)).map((e) => e.v).slice(0, 200); };
  return {
    models: count(rows.map((r) => r.name)),
    kinds: count(rows.map((r) => r.type_other).filter(Boolean)),
    platforms: count(rows.flatMap((r) => { try { return JSON.parse(r.platforms || '[]').filter((p) => p.text).map((p) => p.text); } catch { return []; } })),
    sources: purchaseSources(userId, 'hardware')
  };
}

const COLUMNS = ['hw_type', 'type_other', 'name', 'model_number', 'serial_number', 'any_platform', 'platforms', 'price_paid', 'price_currency', 'bought_on', 'bought_from', 'condition', 'notes'];

export function addHardware(userId, body = {}) {
  const f = parseHardware(body, userId, {});
  if (!f.hw_type) throw refuse('Choose a type.');
  if (!f.name) throw refuse('Model Name must be filled in.');
  const cols = COLUMNS.filter((c) => f[c] !== undefined);
  const id = db.prepare(`INSERT INTO hardware (user_id, ${cols.join(', ')}) VALUES (@user_id, ${cols.map((c) => '@' + c).join(', ')})`).run({ user_id: Number(userId), ...Object.fromEntries(cols.map((c) => [c, f[c]])) }).lastInsertRowid;
  return getHardware(userId, id);
}

/** Only the fields given are changed; everything else, the receipt included, stays as it is. */
export function updateHardware(userId, id, body = {}) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  const f = parseHardware(body, userId, cur);
  const cols = COLUMNS.filter((c) => f[c] !== undefined);
  if (cols.length) db.prepare(`UPDATE hardware SET ${cols.map((c) => `${c} = @${c}`).join(', ')}, updated_at = datetime('now') WHERE id = @id AND user_id = @user_id`).run({ id: cur.id, user_id: cur.user_id, ...Object.fromEntries(cols.map((c) => [c, f[c]])) });
  return getHardware(userId, id);
}

/** Another one like this (a second identical controller): everything but its serial number and its receipt, which belong to the one thing. */
export function duplicateHardware(userId, id) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  const f = Object.fromEntries(COLUMNS.filter((c) => c !== 'serial_number').map((c) => [c, cur[c] ?? null]));
  const cols = Object.keys(f);
  const nid = db.prepare(`INSERT INTO hardware (user_id, ${cols.join(', ')}) VALUES (@user_id, ${cols.map((c) => '@' + c).join(', ')})`).run({ user_id: cur.user_id, ...f }).lastInsertRowid;
  return getHardware(userId, nid);
}

/** Take one thing off the list, and its receipt file with it. */
export function removeHardware(userId, id) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  db.prepare('DELETE FROM hardware WHERE id = ? AND user_id = ?').run(cur.id, cur.user_id);
  deleteReceiptFile(cur.receipt_path);
  return { removed: 1 };
}

/** Take several off the list (only ever the person's own), and their receipt files. */
export function removeManyHardware(userId, ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 2000);
  let removed = 0;
  for (const id of list) { const cur = own(userId, id); if (cur) { db.prepare('DELETE FROM hardware WHERE id = ? AND user_id = ?').run(cur.id, cur.user_id); deleteReceiptFile(cur.receipt_path); removed++; } }
  return { removed };
}

/**
 * Keep a receipt for a thing. One receipt each: when there already is one, nothing is replaced unless replace is true (the old file is deleted), so a second upload
 * never silently throws the first away. The new file is saved before the old one goes.
 */
export function setReceipt(userId, id, buffer, originalName, { replace = false } = {}) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  checkReceipt(buffer);   // a file that is not a receipt is refused first, so nobody is asked whether to replace one with it
  if (cur.receipt_path && !replace) throw Object.assign(new Error('This already has a receipt. Replacing it deletes the old file.'), { status: 409, code: 'receipt_exists' });
  const saved = saveReceipt(userId, cur.id, buffer, originalName);
  db.prepare("UPDATE hardware SET receipt_path = ?, receipt_name = ?, receipt_type = ?, receipt_bytes = ?, updated_at = datetime('now') WHERE id = ?").run(saved.path, saved.name, saved.type, saved.bytes, cur.id);
  if (cur.receipt_path && cur.receipt_path !== saved.path) deleteReceiptFile(cur.receipt_path);
  return getHardware(userId, id);
}

export function removeReceipt(userId, id) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  if (cur.receipt_path) {
    db.prepare("UPDATE hardware SET receipt_path = NULL, receipt_name = NULL, receipt_type = NULL, receipt_bytes = NULL, updated_at = datetime('now') WHERE id = ?").run(cur.id);
    deleteReceiptFile(cur.receipt_path);
  }
  return getHardware(userId, id);
}

/** The receipt to send back: { file, name, type } for the owner's own thing, or null (nobody else's, none kept, or the file is gone). */
export function receiptOf(userId, id) {
  const r = own(userId, id);
  if (!r?.receipt_path || !receiptFileExists(r.receipt_path)) return null;
  return { file: r.receipt_path, name: r.receipt_name || 'receipt', type: r.receipt_type };
}

/** When a person's account is deleted, their list goes (their receipt files are removed by the caller, in one sweep). */
export function purgeHardware(userId) {
  db.prepare('DELETE FROM hardware WHERE user_id = ?').run(Number(userId));
}
