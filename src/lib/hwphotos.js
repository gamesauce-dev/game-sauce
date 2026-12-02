// Pictures of the things in a person's Hardware list: up to two each, "mine" (their own photo) and "official" (a manufacturer's picture they uploaded). Pictures only
// (PNG, JPEG or WebP, judged by the file itself), private to the person, kept in storage/hardware-photos/<person>/. Like receipts and manuals they are NOT part of the
// built-in backup, so the screens say so. Nothing is fetched from anywhere.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { storageDir } from './storage.js';
import { sniffManual, cleanFileName, manualType } from './manuals.js';

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const SLOTS = ['mine', 'official'];

const root = () => storageDir('hardware-photos');
export const photoDir = (userId) => path.join(root(), String(Number(userId)));
export { manualType as photoType };

/** The kind of picture a file is, or a 400 for one that is empty, too big, or not a PNG, JPEG or WebP picture. Saves nothing. */
export function checkPhoto(buffer) {
  if (!buffer?.length) throw Object.assign(new Error('Choose a picture first.'), { status: 400 });
  if (buffer.length > MAX_PHOTO_BYTES) throw Object.assign(new Error('That picture is over 10 MB.'), { status: 400 });
  const kind = sniffManual(buffer);
  if (!kind || kind.ext === 'pdf') throw Object.assign(new Error('A picture must be a PNG, JPEG or WebP file.'), { status: 400 });
  return kind;
}

/** Keep an uploaded picture. Returns { path, name }. */
export function savePhoto(userId, itemId, slot, buffer, originalName) {
  const kind = checkPhoto(buffer);
  const dir = photoDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Number(itemId)}-${slot}-${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 10)}.${kind.ext}`);
  fs.writeFileSync(file, buffer);
  const base = cleanFileName(originalName || 'picture').replace(/\.(png|jpe?g|webp)$/i, '') || 'picture';
  return { path: file, name: `${base}.${kind.ext}` };
}

export function deletePhotoFile(file) {
  try { if (file && path.resolve(file).startsWith(path.resolve(root()) + path.sep)) fs.rmSync(file, { force: true }); } catch { /* already gone */ }
}
export function photoFileExists(file) {
  try { return Boolean(file) && path.resolve(file).startsWith(path.resolve(root()) + path.sep) && fs.statSync(file).isFile(); } catch { return false; }
}
export function purgePhotoFiles(userId) {
  try { fs.rmSync(photoDir(userId), { recursive: true, force: true }); } catch { /* none */ }
}
