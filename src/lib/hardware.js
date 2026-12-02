// Hardware: the consoles, controllers and other equipment a person owns. Each person's own list: nobody else sees it, an admin included.
// A model name and a type are all that must be given. What a thing works with is any mix of platforms from the Library's list and the person's own words, or
// "not platform specific". A receipt is one file kept apart from the database (src/lib/receipts.js).
import db from '../db.js';
import { isBlank, cleanText, refuse, parsePurchase, parseAmount, purchaseSources } from './purchase.js';
import { valueDate } from './physicalfields.js';
import { squash } from './csvimport.js';
import { saveReceipt, checkReceipt, deleteReceiptFile, receiptFileExists } from './receipts.js';
import { savePhoto, checkPhoto, deletePhotoFile, photoFileExists, SLOTS } from './hwphotos.js';

export const TYPES = ['Console', 'Handheld', 'PC', 'Controller', 'Racing Wheel', 'Camera', 'Dock', 'Keyboard', 'Mouse', 'Light Gun', 'Storage', 'Other'];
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
  Object.assign(out, parseAmount(body, userId, current, 'value_estimate', 'value_currency', 'value'));
  if (body.photo_show !== undefined) {
    const v = String(body.photo_show ?? '').trim().toLowerCase();
    if (v && !SLOTS.includes(v)) throw refuse('Choose which picture to show: your own photo or the official one.');
    out.photo_show = v || null;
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

/** The pictures of a row: each slot as { name, missing, url } or null, which one is chosen, and the url of the one to show (the chosen one, else the other). */
function pictures(r) {
  const slot = (s) => (r[`photo_${s}_path`] ? { name: r[`photo_${s}_name`] || 'picture', missing: !photoFileExists(r[`photo_${s}_path`]), url: `/api/hardware/${r.id}/photo/${s}?v=${encodeURIComponent((r[`photo_${s}_path`].split(/[\/]/).pop() || '').slice(0, 40))}` } : null);
  const photos = { mine: slot('mine'), official: slot('official') };
  const usable = (s) => photos[s] && !photos[s].missing;
  const show = r.photo_show && photos[r.photo_show] ? r.photo_show : null;
  const pick = show && usable(show) ? show : usable('mine') ? 'mine' : usable('official') ? 'official' : null;
  return { photos, photo_show: show, photo: pick ? photos[pick].url : null };
}

function shape(r, names = new Map(db.prepare('SELECT slug, name FROM platforms').all().map((p) => [p.slug, p.name]))) {
  const receipt = r.receipt_path ? { name: r.receipt_name || 'receipt', type: r.receipt_type || null, bytes: r.receipt_bytes ?? null, missing: !receiptFileExists(r.receipt_path), url: `/api/hardware/${r.id}/receipt` } : null;
  return {
    id: r.id, type: r.hw_type, type_other: r.type_other || null, name: r.name, model_number: r.model_number || null, serial_number: r.serial_number || null,
    any_platform: Boolean(r.any_platform), platforms: r.any_platform ? [] : platformsOf(r, names),
    price_paid: r.price_paid ?? null, price_currency: r.price_currency || null, bought_on: r.bought_on || null, bought_from: r.bought_from || null,
    value_estimate: r.value_estimate ?? null, value_currency: r.value_currency || null, value_dated: r.value_dated || null,
    condition: r.condition || null, notes: r.notes || null, receipt, ...pictures(r), created_at: r.created_at, updated_at: r.updated_at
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
    if (g.any_platform) notSpecific++;
    for (const p of g.platforms) { const k = platformKey(p), e = plats.get(k) || { key: k, label: p.label, n: 0 }; e.n++; plats.set(k, e); }
  }
  const needle = String(q || '').trim().toLocaleLowerCase();
  // The type counts are of what the platform and the search leave, so inside a platform they say what is in it.
  const scope = all.filter((g) => (!platform || (platform === NOT_SPECIFIC ? g.any_platform : g.platforms.some((p) => platformKey(p) === platform)))
    && (!needle || haystack(g).includes(needle)));
  for (const g of scope) types[g.type] = (types[g.type] || 0) + 1;
  let items = scope.filter((g) => !type || g.type === type);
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

const COLUMNS = ['hw_type', 'type_other', 'name', 'model_number', 'serial_number', 'any_platform', 'platforms', 'price_paid', 'price_currency', 'bought_on', 'bought_from', 'value_estimate', 'value_currency', 'value_dated', 'condition', 'notes', 'photo_show'];

export function addHardware(userId, body = {}) {
  const f = parseHardware(body, userId, {});
  Object.assign(f, valueDate(f, {}));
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
  Object.assign(f, valueDate(f, cur));
  const cols = COLUMNS.filter((c) => f[c] !== undefined);
  if (cols.length) db.prepare(`UPDATE hardware SET ${cols.map((c) => `${c} = @${c}`).join(', ')}, updated_at = datetime('now') WHERE id = @id AND user_id = @user_id`).run({ id: cur.id, user_id: cur.user_id, ...Object.fromEntries(cols.map((c) => [c, f[c]])) });
  return getHardware(userId, id);
}

/** Another one like this (a second identical controller): everything but its serial number, its receipt and its pictures, which belong to the one thing. */
export function duplicateHardware(userId, id) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  const f = Object.fromEntries(COLUMNS.filter((c) => c !== 'serial_number' && c !== 'photo_show').map((c) => [c, cur[c] ?? null]));
  const cols = Object.keys(f);
  const nid = db.prepare(`INSERT INTO hardware (user_id, ${cols.join(', ')}) VALUES (@user_id, ${cols.map((c) => '@' + c).join(', ')})`).run({ user_id: cur.user_id, ...f }).lastInsertRowid;
  return getHardware(userId, nid);
}

/** Every file that belongs to one row: its receipt and its pictures. */
const deleteFiles = (r) => {
  deleteReceiptFile(r.receipt_path); deletePhotoFile(r.photo_mine_path); deletePhotoFile(r.photo_official_path);
  db.prepare('UPDATE physical_games SET required_hardware_id = NULL WHERE required_hardware_id = ? AND user_id = ?').run(r.id, r.user_id);   // a game that named it as Required Hardware keeps the words
};

/** Take one thing off the list, and its receipt and pictures with it. */
export function removeHardware(userId, id) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  db.prepare('DELETE FROM hardware WHERE id = ? AND user_id = ?').run(cur.id, cur.user_id);
  deleteFiles(cur);
  return { removed: 1 };
}

/** Take several off the list (only ever the person's own), and their receipt and picture files. */
export function removeManyHardware(userId, ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 2000);
  let removed = 0;
  for (const id of list) { const cur = own(userId, id); if (cur) { db.prepare('DELETE FROM hardware WHERE id = ? AND user_id = ?').run(cur.id, cur.user_id); deleteFiles(cur); removed++; } }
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

/**
 * Keep a picture for a thing, in one of two places: "mine" (their own photo) or "official". As with receipts, one each: nothing is replaced unless replace is true
 * (the old file is deleted), and the new file is saved before the old one goes. The first picture added is the one shown until a choice is made.
 */
export function setPhoto(userId, id, slot, buffer, originalName, { replace = false } = {}) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  if (!SLOTS.includes(slot)) throw refuse('Choose which picture this is: your own photo or the official one.');
  checkPhoto(buffer);
  const old = cur[`photo_${slot}_path`];
  if (old && !replace) throw Object.assign(new Error('This already has that picture. Replacing it deletes the old file.'), { status: 409, code: 'photo_exists' });
  const saved = savePhoto(userId, cur.id, slot, buffer, originalName);
  db.prepare(`UPDATE hardware SET photo_${slot}_path = ?, photo_${slot}_name = ?, updated_at = datetime('now') WHERE id = ?`).run(saved.path, saved.name, cur.id);
  if (old && old !== saved.path) deletePhotoFile(old);
  return getHardware(userId, id);
}

export function removePhoto(userId, id, slot) {
  const cur = own(userId, id);
  if (!cur) throw gone();
  if (!SLOTS.includes(slot)) throw refuse('Choose which picture to remove: your own photo or the official one.');
  const old = cur[`photo_${slot}_path`];
  if (old) {
    db.prepare(`UPDATE hardware SET photo_${slot}_path = NULL, photo_${slot}_name = NULL, ${cur.photo_show === slot ? 'photo_show = NULL, ' : ''}updated_at = datetime('now') WHERE id = ?`).run(cur.id);
    deletePhotoFile(old);
  }
  return getHardware(userId, id);
}

/** A picture to send back: { file, name } for the owner's own thing, or null. */
export function photoOf(userId, id, slot) {
  const r = SLOTS.includes(slot) ? own(userId, id) : null;
  const file = r?.[`photo_${slot}_path`];
  if (!file || !photoFileExists(file)) return null;
  return { file, name: r[`photo_${slot}_name`] || 'picture' };
}

/** When a person's account is deleted, their list goes (their receipt files are removed by the caller, in one sweep). */
export function purgeHardware(userId) {
  db.prepare('DELETE FROM hardware WHERE user_id = ?').run(Number(userId));
}
