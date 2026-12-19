// A game's music for the tiles of the Library, Physical and Digital lists. The game is named the way videos name it (src/routes/videos.js): the same rules decide who may play it.
import express from 'express';
import path from 'node:path';
import { resolveGame } from './videos.js';
import { musicFile, MUSIC_TYPES } from '../lib/gamemusic.js';

const router = express.Router();

router.get('/file', (req, res) => {
  const game = resolveGame(req);
  const have = game && musicFile(game);
  if (!have) return res.status(404).json({ error: 'No music for this game' });
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.type(MUSIC_TYPES[path.extname(have.path).slice(1).toLowerCase()] || 'audio/mpeg');
  res.sendFile(path.resolve(have.path), { dotfiles: 'allow' });   // Range requests are answered, so the player can seek and loop
});

export default router;
