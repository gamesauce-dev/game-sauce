// What a collector records about a Digital game: what was paid for it, and its DLC. Kept apart from digital_games, because a Steam refresh replaces
// those rows. DLC belongs to a game: it shows in that game's details only and is never a game of its own.
import db from '../db.js';
import { cleanText, refuse, parsePurchase, hasPurchase, PURCHASE_COLUMNS } from './purchase.js';

const notFound = (m) => Object.assign(new Error(m), { status: 404 });
const mustOwn = (userId, store, appId) => {
  if (!db.prepare('SELECT 1 FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId))) throw notFound('That game is not in your list');
};

/** What tells one DLC of a game from another: its title without capitals, spaces or punctuation. */
export const dlcKey = (title) => String(title || '').normalize('NFKC').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');

const EMPTY = () => Object.fromEntries(PURCHASE_COLUMNS.map((k) => [k, null]));
export function purchaseOf(userId, store, appId) {
  return db.prepare(`SELECT ${PURCHASE_COLUMNS.join(', ')} FROM digital_purchases WHERE user_id = ? AND store = ? AND app_id = ?`).get(userId, store, String(appId)) || EMPTY();
}
export function dlcOf(userId, store, appId) {
  return db.prepare(`SELECT id, title, ${PURCHASE_COLUMNS.join(', ')} FROM digital_dlc WHERE user_id = ? AND store = ? AND app_id = ? ORDER BY title COLLATE NOCASE, id`).all(userId, store, String(appId));
}

/** What removing a game would also lose. */
export function digitalHolds(userId, store, appId) {
  const purchase = hasPurchase(db.prepare('SELECT * FROM digital_purchases WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId)));
  const dlc = db.prepare('SELECT COUNT(*) AS n FROM digital_dlc WHERE user_id = ? AND store = ? AND app_id = ?').get(userId, store, String(appId)).n;
  return { purchase, dlc, any: purchase || dlc > 0 };
}

/** Write a game's purchase row from column values (all blank = no row). */
export function writePurchase(userId, store, appId, values) {
  const next = { ...purchaseOf(userId, store, appId), ...values };
  if (!hasPurchase(next)) db.prepare('DELETE FROM digital_purchases WHERE user_id = ? AND store = ? AND app_id = ?').run(userId, store, String(appId));
  else db.prepare(`INSERT INTO digital_purchases (user_id, store, app_id, ${PURCHASE_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, store, app_id) DO UPDATE SET ${PURCHASE_COLUMNS.map((k) => `${k} = excluded.${k}`).join(', ')}`)
    .run(userId, store, String(appId), ...PURCHASE_COLUMNS.map((k) => next[k]));
}

/** Edit what was paid for a game: only the fields given change. */
export function setPurchase(userId, store, appId, body = {}) {
  mustOwn(userId, store, appId);
  writePurchase(userId, store, appId, parsePurchase(body, userId, purchaseOf(userId, store, appId)));
  return purchaseOf(userId, store, appId);
}

const dlcTitle = (v) => {
  const t = cleanText(v, 200);
  if (!dlcKey(t)) throw refuse('Type the DLC\'s title.');
  return t;
};
const clash = () => Object.assign(new Error('That DLC is already listed for this game.'), { status: 409 });

export function insertDlc(userId, store, appId, title, values) {
  const key = dlcKey(title);
  if (db.prepare('SELECT 1 FROM digital_dlc WHERE user_id = ? AND store = ? AND app_id = ? AND title_key = ?').get(userId, store, String(appId), key)) throw clash();
  const v = { ...EMPTY(), ...values };
  return Number(db.prepare(`INSERT INTO digital_dlc (user_id, store, app_id, title, title_key, ${PURCHASE_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, store, String(appId), title, key, ...PURCHASE_COLUMNS.map((k) => v[k])).lastInsertRowid);
}

export function updateDlcRow(id, values) {
  const ks = Object.keys(values);
  if (ks.length) db.prepare(`UPDATE digital_dlc SET ${ks.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...ks.map((k) => values[k]), id);
}

export function addDlc(userId, store, appId, body = {}) {
  mustOwn(userId, store, appId);
  insertDlc(userId, store, appId, dlcTitle(body.title), parsePurchase(body, userId, {}));
  return dlcOf(userId, store, appId);
}

const dlcRow = (userId, store, appId, id) => {
  const r = db.prepare('SELECT * FROM digital_dlc WHERE id = ? AND user_id = ? AND store = ? AND app_id = ?').get(Number(id), userId, store, String(appId));
  if (!r) throw notFound('That DLC is not listed for this game.');
  return r;
};

export function editDlc(userId, store, appId, id, body = {}) {
  const r = dlcRow(userId, store, appId, id);
  const values = parsePurchase(body, userId, r);
  if (body.title !== undefined) {
    values.title = dlcTitle(body.title); values.title_key = dlcKey(values.title);
    if (db.prepare('SELECT 1 FROM digital_dlc WHERE user_id = ? AND store = ? AND app_id = ? AND title_key = ? AND id <> ?').get(userId, store, String(appId), values.title_key, r.id)) throw clash();
  }
  updateDlcRow(r.id, values);
  return dlcOf(userId, store, appId);
}

export function removeDlc(userId, store, appId, id) {
  db.prepare('DELETE FROM digital_dlc WHERE id = ?').run(dlcRow(userId, store, appId, id).id);
  return dlcOf(userId, store, appId);
}

/** A game that moved to a new id (new title or console) takes its purchase details and DLC with it. */
export function moveCollected(userId, store, appId, toStore, toId) {
  for (const t of ['digital_purchases', 'digital_dlc']) db.prepare(`UPDATE OR IGNORE ${t} SET store = ?, app_id = ? WHERE user_id = ? AND store = ? AND app_id = ?`).run(toStore, toId, userId, store, String(appId));
}

export function forgetCollected(userId, store, appId) {
  for (const t of ['digital_purchases', 'digital_dlc']) db.prepare(`DELETE FROM ${t} WHERE user_id = ? AND store = ? AND app_id = ?`).run(userId, store, String(appId));
}
