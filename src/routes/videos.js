import express from 'express';
import { canSeeRom, titleWithinLimits } from '../lib/visibility.js';
import path from 'node:path';
import db from '../db.js';
import { videoSourcesEnabled, videoSourceLabel, ensureVideo, videoFile, recentlyMissed } from '../lib/emumovies.js';
import { isConsoleStore, libSlug } from '../lib/consoles.js';
import { listGames } from '../lib/steam.js';
import { fetchAssets } from '../lib/assets.js';
import { themeVideoFile } from '../lib/themevideos.js';

// Game videos for the details window. One address shape for the three places a game can live:
//   ?kind=rom&id=12   ?kind=physical&id=7   ?kind=digital&store=xbox&id=<app id>
// Physical and Digital games are the signed-in person's own: a game that is not theirs is "not found", admins included.
const router = express.Router();
const me = (req) => Number(req.user?.id ?? -1);

/** { title, platform } for the game the request names, or null when the person has no such game. */
export function resolveGame(req) {
  const game = namedGame(req);
  // Videos are kept by platform and title, so a person's own copy would otherwise play the video of a Library game they are limited from.
  return game && titleWithinLimits(req.user, game) ? game : null;
}

/** A video may be borrowed from a console of the same generation: never from one where this title is ruled out for the person. */
const mayBorrow = (req, game) => (platform) => titleWithinLimits(req.user, { title: game.title, platform });

function namedGame(req) {
  const q = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) };
  const kind = String(q.kind || ''), id = String(q.id || '');
  if (kind === 'rom') {
    if (!canSeeRom(req.user, id)) return null;
    const r = db.prepare('SELECT r.title, p.slug AS platform FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.id = ?').get(id);
    return r || null;
  }
  if (kind === 'physical') {
    return db.prepare('SELECT title, platform FROM physical_games WHERE id = ? AND user_id = ?').get(id, me(req)) || null;
  }
  if (kind === 'digital') {
    const store = String(q.store || '');
    if (!isConsoleStore(store)) return null;   // Steam games have no video snaps on EmuMovies
    const g = listGames(me(req), { store, hidden: 'show' }).find((x) => x.app_id === id);
    return g?.platform ? { title: g.name, platform: libSlug(g.platform) } : null;   // kept under the Library platform, so a game shares one video wherever it is listed
  }
  return null;
}

const notFound = (res) => res.status(404).json({ error: 'That game is not in your list' });

router.get('/status', (req, res) => {
  const game = resolveGame(req);
  if (!game) return notFound(res);
  const have = videoFile(game, mayBorrow(req, game));
  const theme = themeVideoFile(game);   // the window plays it after the gameplay video, or by itself when there is no other
  res.json({ available: Boolean(have || theme), gameplay: Boolean(have), theme: Boolean(theme), bytes: (have || theme)?.bytes || null, source: have ? videoSourceLabel(have.source) : null, can_fetch: videoSourcesEnabled().length > 0 && (String(req.query.kind) !== 'rom' || req.user?.role === 'admin'), missed: !have && recentlyMissed(game) });
});

// Ask EmuMovies for this game's video now (the person pressed the button). { force: true } asks again after a "none found".
router.post('/fetch', async (req, res, next) => {
  try {
    const game = resolveGame(req);
    if (!game) return notFound(res);
    // The same rule as /status's can_fetch: asking the video services about a Library game spends the owner's accounts, so only an admin does it.
    if (String({ ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) }.kind || '') === 'rom' && req.user?.role !== 'admin') return res.status(403).json({ error: 'Only an admin can fetch videos for Library games.' });
    const r = await ensureVideo({ ...game, force: req.body?.force === true });
    if (r.status === 'disabled') return res.status(400).json({ error: 'No video source is set up (an admin adds ScreenScraper or EmuMovies under Settings, Metadata providers)' });
    if (r.status === 'error') return res.status(502).json({ error: r.error });
    res.json({ available: r.status === 'ready', bytes: r.bytes || null, source: r.source ? videoSourceLabel(r.source) : null, missed: r.status === 'none', why: r.why || null });
  } catch (err) { next(err); }
});

// "Find assets": look up this game's video, covers, spine, disc, back and manual and keep whatever is missing ({ force: true } asks the sources afresh). Gaps only; never in bulk.
router.post('/assets', async (req, res, next) => {
  try {
    // For a ROM Library game this adds covers, art and a manual to what everyone sees: that is editing the game, so only an admin does it. A person's own Physical and Digital games are theirs.
    if (String(req.body?.kind || req.query.kind || '') === 'rom' && req.user?.role !== 'admin') return res.status(403).json({ error: 'Only an admin can add pictures and manuals to a Library game.' });
    const game = resolveGame(req);
    if (!game) return notFound(res);
    if (!videoSourcesEnabled().length) return res.status(400).json({ error: 'No source is set up (an admin adds ScreenScraper or EmuMovies under Settings, Metadata providers)' });
    const q = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) };
    res.json(await fetchAssets({ kind: String(q.kind || ''), id: String(q.id || ''), store: String(q.store || ''), userId: me(req), force: req.body?.force === true }));
  } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); next(err); }
});

router.get('/file', (req, res) => {
  const game = resolveGame(req);
  if (!game) return notFound(res);
  // ?variant=theme is the game's theme video (what a tile plays on hover, and the details window after the gameplay video); without it, always the gameplay video.
  const have = (req.query.variant === 'theme' ? themeVideoFile(game) : null) || videoFile(game, mayBorrow(req, game));   // no theme video to be had: the gameplay one plays
  if (!have) return res.status(404).json({ error: 'No video for this game' });
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.type(path.extname(have.path) === '.webm' ? 'video/webm' : 'video/mp4');
  res.sendFile(path.resolve(have.path), { dotfiles: 'allow' });   // the admin may keep the video folder under a hidden one   // Range requests are answered, so the player can seek
});

export default router;
