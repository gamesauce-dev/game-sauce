import express from 'express';
import path from 'node:path';
import multer from 'multer';
import { uploadLimits } from '../lib/uploads.js';
import { listHardware, getHardware, addHardware, updateHardware, duplicateHardware, removeHardware, removeManyHardware, setReceipt, removeReceipt, receiptOf, setPhoto, removePhoto, photoOf, hardwareSuggestions, TYPES, CONDITIONS, NOT_SPECIFIC } from '../lib/hardware.js';
import { MAX_RECEIPT_BYTES, receiptType } from '../lib/receipts.js';
import { MAX_PHOTO_BYTES, photoType } from '../lib/hwphotos.js';
import { hardwareCsv, hardwareTemplate, importHardwareCsv } from '../lib/hardwareimport.js';

const router = express.Router();
const receiptUpload = multer({ storage: multer.memoryStorage(), limits: uploadLimits(MAX_RECEIPT_BYTES) });
const photoUpload = multer({ storage: multer.memoryStorage(), limits: uploadLimits(MAX_PHOTO_BYTES) });
const me = (req) => Number(req.user?.id ?? -1);
const fail = (res, err) => { if (err.status) return res.status(err.status).json({ error: err.message, ...(typeof err.code === 'string' ? { code: err.code } : {}) }); throw err; };

// Everything here is the signed-in person's own Hardware list: nobody (admins included) sees another member's. Play-only accounts have no list (the allow-list in lib/playonly.js).
router.get('/', (req, res) => {
  const q = req.query;
  res.json({
    ...listHardware(me(req), { type: TYPES.includes(String(q.type)) ? String(q.type) : '', platform: String(q.platform || '').slice(0, 60), q: String(q.q || '').trim().slice(0, 100), sort: String(q.sort || 'name') }),
    lists: { types: TYPES, conditions: CONDITIONS, not_specific: NOT_SPECIFIC }
  });
});

// What the person typed before (model names, their own platform words, the kinds they gave for Other, where they bought), to offer again.
router.get('/suggestions', (req, res) => res.json(hardwareSuggestions(me(req))));

// The whole list as a spreadsheet, and the column names alone (src/lib/hardwareimport.js). Only the signed-in person's own list.
router.get('/export.csv', (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="game-sauce-hardware.csv"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(hardwareCsv(me(req)));
});
router.get('/template.csv', (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="game-sauce-hardware-blank.csv"');
  res.send(hardwareTemplate());
});
// A CSV onto the person's own list. It only adds; without apply nothing is saved and the answer is the preview.
router.post('/import', (req, res) => {
  try {
    const b = req.body || {};
    const r = importHardwareCsv(me(req), b.csv, { apply: b.apply === true, update: b.update === true, date_order: b.date_order });
    if (r.applied) req.auditDetail = { added: r.added, updated: r.updated };
    res.json(r);
  } catch (err) { fail(res, err); }
});

router.post('/', (req, res) => {
  try { res.status(201).json(addHardware(me(req), req.body || {})); } catch (err) { fail(res, err); }
});

router.post('/bulk-delete', (req, res) => {
  try { res.json(removeManyHardware(me(req), req.body?.ids)); } catch (err) { fail(res, err); }
});

router.get('/:id', (req, res) => {
  const g = getHardware(me(req), req.params.id);
  if (!g) return res.status(404).json({ error: 'That hardware is not on your list.' });
  res.json(g);
});
router.patch('/:id', (req, res) => {
  try { res.json(updateHardware(me(req), req.params.id, req.body || {})); } catch (err) { fail(res, err); }
});
router.delete('/:id', (req, res) => {
  try { res.json(removeHardware(me(req), req.params.id)); } catch (err) { fail(res, err); }
});
router.post('/:id/duplicate', (req, res) => {
  try { res.status(201).json(duplicateHardware(me(req), req.params.id)); } catch (err) { fail(res, err); }
});

// A receipt: a PDF or picture (POST; the "replace" field must say 1 to replace one that is there), or none (DELETE). Private to the person; nobody else can read the file.
router.post('/:id/receipt', (req, res) => {
  receiptUpload.single('receipt')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is over 20 MB.' : err.message });
    try { res.json(setReceipt(me(req), req.params.id, req.file?.buffer, req.file?.originalname, { replace: String(req.body?.replace) === '1' })); } catch (e) { fail(res, e); }
  });
});
router.delete('/:id/receipt', (req, res) => {
  try { res.json(removeReceipt(me(req), req.params.id)); } catch (err) { fail(res, err); }
});
router.get('/:id/receipt', (req, res) => {
  const r = receiptOf(me(req), req.params.id);
  if (!r) return res.status(404).json({ error: 'No receipt' });
  res.setHeader('Content-Type', receiptType(r.file));
  res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(r.name)}`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");   // a file is shown, never run
  res.sendFile(path.resolve(r.file));
});

// A picture of the thing: "mine" (their own photo) or "official". POST keeps one (the "replace" field must say 1 to replace one that is there), DELETE removes it.
router.post('/:id/photo/:slot', (req, res) => {
  photoUpload.single('photo')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That picture is over 10 MB.' : err.message });
    try { res.json(setPhoto(me(req), req.params.id, req.params.slot, req.file?.buffer, req.file?.originalname, { replace: String(req.body?.replace) === '1' })); } catch (e) { fail(res, e); }
  });
});
router.delete('/:id/photo/:slot', (req, res) => {
  try { res.json(removePhoto(me(req), req.params.id, req.params.slot)); } catch (err) { fail(res, err); }
});
router.get('/:id/photo/:slot', (req, res) => {
  const r = photoOf(me(req), req.params.id, req.params.slot);
  if (!r) return res.status(404).json({ error: 'No picture' });
  res.setHeader('Content-Type', photoType(r.file));
  res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(r.name)}`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  res.sendFile(path.resolve(r.file));
});

export default router;
