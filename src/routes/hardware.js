import express from 'express';
import path from 'node:path';
import multer from 'multer';
import { uploadLimits } from '../lib/uploads.js';
import { listHardware, getHardware, addHardware, updateHardware, duplicateHardware, removeHardware, removeManyHardware, setReceipt, removeReceipt, receiptOf, hardwareSuggestions, TYPES, CONDITIONS, NOT_SPECIFIC } from '../lib/hardware.js';
import { MAX_RECEIPT_BYTES, receiptType } from '../lib/receipts.js';

const router = express.Router();
const receiptUpload = multer({ storage: multer.memoryStorage(), limits: uploadLimits(MAX_RECEIPT_BYTES) });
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

export default router;
