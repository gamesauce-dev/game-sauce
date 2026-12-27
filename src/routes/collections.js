import express from 'express';
import path from 'node:path';
import db from '../db.js';
import { playableCore } from './roms.js';
import { listedSql, visibleSql } from '../lib/visibility.js';

// ?v= changes with the picture file, so a browser never shows its day-old copy under a game number that has a new cover.
const coverUrl = (id, file) => `/api/roms/${id}/cover?v=${encodeURIComponent(path.basename(file))}`;

const router = express.Router();

// A collection belongs to whoever made it, and only they see or change it (admins included).
const mine = (req) => Number(req.user?.id ?? -1);
const own = (req, id) => db.prepare('SELECT * FROM collections WHERE id = ? AND user_id = ?').get(id, mine(req));

router.get('/', (req, res) => {
  // The count is of the games the person can see in that collection: the same rule as opening it (games hidden from everyone, or
  // belonging to a source whose games are hidden, are not counted), so the tile's number matches the list.
  const rows = db.prepare(`
    SELECT c.id, c.name, c.description, c.created_at, COUNT(r.id) AS count
    FROM collections c
    LEFT JOIN collection_roms cr ON cr.collection_id = c.id
    LEFT JOIN roms r ON r.id = cr.rom_id AND ${listedSql(req.user)}
    WHERE c.user_id = ?
    GROUP BY c.id ORDER BY c.name
  `).all(mine(req));
  // Up to five covers per collection, fanned out on its card.
  const pick = db.prepare(`SELECT r.id, r.cover_path FROM collection_roms cr JOIN roms r ON r.id = cr.rom_id
    WHERE cr.collection_id = ? AND r.cover_path IS NOT NULL AND ${listedSql(req.user)} ORDER BY cr.rowid DESC LIMIT 5`);
  for (const c of rows) c.covers = pick.all(c.id).map((x) => coverUrl(x.id, x.cover_path));
  res.json({ items: rows });
});

router.post('/', (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'name is required' });
  try {
    const info = db.prepare('INSERT INTO collections (user_id, name, description) VALUES (?, ?, ?)')
      .run(mine(req), name, req.body?.description || null);
    res.status(201).json(db.prepare('SELECT * FROM collections WHERE id = ?').get(info.lastInsertRowid));
  } catch {
    res.status(409).json({ error: 'A collection with that name already exists' });
  }
});

router.get('/:id', (req, res) => {
  const collection = own(req, req.params.id);
  if (!collection) return res.status(404).json({ error: 'Collection not found' });

  const items = db.prepare(`
    SELECT r.id, r.title, r.sort_title, r.release_year, r.region, r.cover_path, r.play_override, r.missing,
           p.slug AS platform, p.short_name AS platform_short, p.badge AS platform_badge, p.accent AS platform_accent
    FROM collection_roms cr
    JOIN roms r ON r.id = cr.rom_id
    JOIN platforms p ON p.id = r.platform_id
    WHERE cr.collection_id = ? AND ${listedSql(req.user)}
    ORDER BY r.sort_title
  `).all(collection.id).map(({ cover_path, ...r }) => ({
    ...r,
    cover_url: cover_path ? coverUrl(r.id, cover_path) : r.cover_url
  })).map(({ play_override, missing, ...r }) => ({ ...r, playable: !missing && playableCore(r.platform, r.release_year, play_override) ? true : false }));

  res.json({ ...collection, items });
});

router.patch('/:id', (req, res) => {
  const existing = own(req, req.params.id);
  if (!existing) return res.status(404).json({ error: 'Collection not found' });
  db.prepare('UPDATE collections SET name = ?, description = ? WHERE id = ?')
    .run(req.body?.name ?? existing.name, req.body?.description ?? existing.description, existing.id);
  res.json(db.prepare('SELECT * FROM collections WHERE id = ?').get(existing.id));
});

router.delete('/:id', (req, res) => {
  const info = db.prepare('DELETE FROM collections WHERE id = ? AND user_id = ?').run(req.params.id, mine(req));
  if (!info.changes) return res.status(404).json({ error: 'Collection not found' });
  res.json({ deleted: Number(req.params.id) });
});

router.post('/:id/roms', (req, res) => {
  const collection = own(req, req.params.id);
  if (!collection) return res.status(404).json({ error: 'Collection not found' });

  const ids = Array.isArray(req.body?.rom_ids) ? req.body.rom_ids.map(Number).filter(Boolean) : [];
  const link = db.prepare('INSERT OR IGNORE INTO collection_roms (collection_id, rom_id) VALUES (?, ?)');
  // Only a game this person may see goes in; any other number is passed over, the same as one that names no game.
  const there = db.prepare(`SELECT 1 FROM roms r WHERE r.id = ? AND ${visibleSql(req.user)}`);
  let added = 0;
  db.transaction(() => {
    for (const id of ids) {
      if (there.get(id)) added += link.run(collection.id, id).changes;
    }
  })();
  res.json({ added });
});

router.delete('/:id/roms/:romId', (req, res) => {
  if (!own(req, req.params.id)) return res.status(404).json({ error: 'Collection not found' });
  const info = db.prepare('DELETE FROM collection_roms WHERE collection_id = ? AND rom_id = ?')
    .run(req.params.id, req.params.romId);
  res.json({ removed: info.changes });
});

export default router;
