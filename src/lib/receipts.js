// Receipts for the things in a person's Hardware list: one file each, a PDF or a picture of the receipt. Files are private to the person who added them and live
// in storage/receipts/<person>/. Nothing is looked up or sent anywhere. Like manuals, receipts are NOT part of the built-in backup (it holds the database, the key
// and saves only), so the screens say so.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { storageDir } from './storage.js';
import { sniffManual, cleanFileName, manualType } from './manuals.js';

export const MAX_RECEIPT_BYTES = 20 * 1024 * 1024;

const root = () => storageDir('receipts');
export const receiptDir = (userId) => path.join(root(), String(Number(userId)));
export { manualType as receiptType };

/** What a file is, or a 400 for one that is empty, too big, or not a PDF or picture (the file itself decides, not its name). Saves nothing. */
export function checkReceipt(buffer) {
  if (!buffer?.length) throw Object.assign(new Error('Choose a file first.'), { status: 400 });
  if (buffer.length > MAX_RECEIPT_BYTES) throw Object.assign(new Error('That file is over 20 MB.'), { status: 400 });
  const kind = sniffManual(buffer);
  if (!kind) throw Object.assign(new Error('A receipt must be a PDF or a picture (PNG, JPEG or WebP).'), { status: 400 });
  return kind;
}

/** Keep an uploaded receipt. Returns { path, name, type, bytes }. Throws a 400 for a file checkReceipt refuses. */
export function saveReceipt(userId, itemId, buffer, originalName) {
  const kind = checkReceipt(buffer);
  const dir = receiptDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Number(itemId)}-${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 10)}.${kind.ext}`);
  fs.writeFileSync(file, buffer);
  const base = cleanFileName(originalName || 'receipt').replace(/\.(pdf|png|jpe?g|webp)$/i, '') || 'receipt';
  return { path: file, name: `${base}.${kind.ext}`, type: kind.type, bytes: buffer.length };
}

/** Remove one stored receipt file (only ever inside storage/receipts). */
export function deleteReceiptFile(file) {
  try { if (file && path.resolve(file).startsWith(path.resolve(root()) + path.sep)) fs.rmSync(file, { force: true }); } catch { /* already gone */ }
}

/** Is this file inside the receipts folder, and still there? (A restored database can point at a file a backup never held.) */
export function receiptFileExists(file) {
  try { return Boolean(file) && path.resolve(file).startsWith(path.resolve(root()) + path.sep) && fs.statSync(file).isFile(); } catch { return false; }
}

/** When a person's account is deleted, every receipt they uploaded goes with it. */
export function purgeReceiptFiles(userId) {
  try { fs.rmSync(receiptDir(userId), { recursive: true, force: true }); } catch { /* none */ }
}
