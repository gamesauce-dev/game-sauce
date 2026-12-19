// Game music: one tune per platform and title (mp3, ogg, m4a, wav or flac), kept in the video folder under <platform>/music/ (src/lib/videostore.js) and brought in
// by Settings, Game assets, Game Music (src/lib/videoimport.js). A tile plays it after a short rest (public/music.js); nothing here plays or downloads anything.
import db from '../db.js';
import { titleKey } from './emumovies.js';
import { resolveVideoPath, fileThere } from './videostore.js';

export const MUSIC_TYPES = { mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac' };

export function setGameMusic(platform, key, file, bytes) {
  db.prepare('INSERT INTO game_music (platform, title_key, path, bytes) VALUES (?, ?, ?, ?) ON CONFLICT(platform, title_key) DO UPDATE SET path = excluded.path, bytes = excluded.bytes')
    .run(platform, key, file, bytes || null);
}

/** { path (where it is on disk), bytes } of a game's music, or null. A record whose file cannot be found is kept. */
export function musicFile({ title, platform }) {
  const slug = String(platform?.slug || platform || ''), key = titleKey(title);
  if (!slug || !key) return null;
  const row = db.prepare('SELECT path, bytes FROM game_music WHERE platform = ? AND title_key = ?').get(slug, key);
  if (!row) return null;
  const file = resolveVideoPath(row.path);
  return fileThere(file) ? { ...row, path: file } : null;
}

/** Marks list items that have music (item.has_music = true), so a tile can play it. One query for the lot. */
export function flagMusic(items, titleOf, platformOf) {
  const keys = new Set(db.prepare('SELECT platform || char(10) || title_key AS k FROM game_music').all().map((r) => r.k));
  if (!keys.size) return items;
  for (const it of items) { const p = platformOf(it); if (p && keys.has(p + '\n' + titleKey(titleOf(it)))) it.has_music = true; }
  return items;
}
