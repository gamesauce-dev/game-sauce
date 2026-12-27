// The Digital games the Home page's random pick may choose: those with a ▶ in the browser asking (installed on that PC, or a Steam
// game switched on where no list has been sent) and a cover.
import db from '../db.js';
import { listGames } from './steam.js';
import { libSlug } from './consoles.js';
import { flagVideos } from './emumovies.js';
import { flagThemeVideos } from './themevideos.js';
import { titleWithinLimits } from './visibility.js';

const STORE_NAMES = { steam: 'Steam', gog: 'GOG', epic: 'Epic Games', pc: 'PC', xbox: 'Xbox' };
const parsed = (json) => { try { return JSON.parse(json || 'null') || {}; } catch { return {}; } };

export function digitalPicks(user, pc) {
  const userId = Number(user?.id ?? -1);
  const games = listGames(userId, { installed: true, pc }).filter((g) => (g.launch_url || g.pc_play) && g.cover_url);
  const videos = games.filter((g) => g.store !== 'steam' && titleWithinLimits(user, { title: g.name, platform: libSlug(g.platform) }));
  flagVideos(videos, (g) => g.name, (g) => libSlug(g.platform), (title, platform) => titleWithinLimits(user, { title, platform }));
  flagThemeVideos(videos, (g) => g.name, (g) => libSlug(g.platform));
  const shared = db.prepare('SELECT json FROM digital_details WHERE store = ? AND app_id = ?');
  const own = db.prepare('SELECT json FROM digital_user_meta WHERE user_id = ? AND store = ? AND app_id = ?');
  return games.map((g) => {
    const d = parsed(shared.get(g.store, g.app_id)?.json), mine = parsed(own.get(userId, g.store, g.app_id)?.json);   // the person's own edits win
    const year = /(\d{4})/.exec(String(mine.release || d.release || ''))?.[1];
    return {
      digital: { store: g.store, app_id: g.app_id }, title: g.name,
      platform: `digital:${g.store}`, platform_name: STORE_NAMES[g.store] || g.store,
      release_year: year ? Number(year) : null, genres: [].concat(mine.genres || d.genres || []).map(String),
      cover_url: g.cover_url, cover_fallback_url: g.cover_fallback_url,
      video: Boolean(g.has_video), theme: Boolean(g.has_theme)
    };
  });
}
