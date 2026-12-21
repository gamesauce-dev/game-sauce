// Theme videos: a short looping video that shows a game off (arcade theme videos), kept apart from the gameplay video (game_videos, src/lib/emumovies.js) so neither replaces the other.
// They are brought into the video folder by Game Videos (src/lib/videoimport.js) from a "theme" folder per platform.
// A tile's hover preview plays the theme video when the game has one and the gameplay video otherwise; the details window plays the gameplay video and then the theme video (or whichever one there is).
import db from '../db.js';
import { titleKey } from './emumovies.js';
import { resolveVideoPath, fileThere } from './videostore.js';

export function setThemeVideo(platform, key, file, bytes) {
  db.prepare("INSERT INTO theme_videos (platform, title_key, path, bytes) VALUES (?, ?, ?, ?) ON CONFLICT(platform, title_key) DO UPDATE SET path = excluded.path, bytes = excluded.bytes")
    .run(platform, key, file, bytes || null);
}

/** { path (where it is on disk), bytes } of a game's theme video, or null. A record whose file cannot be found is kept. */
export function themeVideoFile({ title, platform }) {
  const slug = String(platform?.slug || platform || ''), key = titleKey(title);
  if (!slug || !key) return null;
  const row = db.prepare('SELECT path, bytes FROM theme_videos WHERE platform = ? AND title_key = ?').get(slug, key);
  if (!row) return null;
  const file = resolveVideoPath(row.path);
  return fileThere(file) ? { ...row, path: file } : null;
}

/** Marks list items that have a theme video (item.has_theme = true). One query for the lot. */
export function flagThemeVideos(items, titleOf, platformOf) {
  const keys = new Set(db.prepare('SELECT platform || char(10) || title_key AS k FROM theme_videos').all().map((r) => r.k));
  if (!keys.size) return items;
  for (const it of items) { const p = platformOf(it); if (p && keys.has(p + '\n' + titleKey(titleOf(it)))) it.has_theme = true; }
  return items;
}
