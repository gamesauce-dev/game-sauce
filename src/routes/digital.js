import { uploadLimits } from '../lib/uploads.js';
import express from 'express';
import path from 'node:path';
import multer from 'multer';
import db from '../db.js';
import { flagVideos } from '../lib/emumovies.js';
import { flagThemeVideos } from '../lib/themevideos.js';
import { flagMusic } from '../lib/gamemusic.js';
import { titleWithinLimits } from '../lib/visibility.js';
import { fillAfterLookup } from '../lib/assets.js';
import { CONSOLE_STORES, CONSOLE_PLATFORMS, isConsoleStore, importConsoleCsv, removeConsoleGame, renameConsoleGame, libSlug, getConsoleDetails, consoleCoverPath, hasOwnConsoleCover, setConsoleCover, removeConsoleCover, storeUrl, countryFor, platformLabel, startDetailsJob, detailsJobStatus, addConsoleGame, consoleDetailsFor, editConsoleGame, applyConsoleMatch, clearConsoleMatch, lookupConsoleAgain } from '../lib/consoles.js';
import { purchaseSources } from '../lib/purchase.js';
import { setPurchase, purchaseOf, dlcOf, addDlc, editDlc, removeDlc } from '../lib/digitalcollect.js';
import { bucketOf, getDetails, describeAccount, saveAccount, removeAccount, syncSteam, listGames, countGames, forgetMissingConsoleCovers, countStores, setMark, parseSteamId, looksLikeKey } from '../lib/steam.js';
import { sendImage } from '../lib/webp.js';
import { pickedCandidate } from '../lib/safefetch.js';
import { mintLibraryToken, preview as pcPreview, apply as pcApply, discardHeld } from '../lib/pcgames.js';

const router = express.Router();
const me = (req) => Number(req.user?.id ?? -1);
const pcOf = (req) => String(req.query.pc || '').slice(0, 32);   // which of this person's PCs the browser is on, for what is installed there
const knownStore = (s) => s === 'steam' || isConsoleStore(s);
const STORE_LABELS = { steam: 'Steam', ...Object.fromEntries(Object.entries(CONSOLE_STORES).map(([k, v]) => [k, v.label])) };

// Everything here is the signed-in person's own: nobody (admins included) sees another member's key or list.
router.get('/', (req, res) => {
  const stores = db.prepare("SELECT store, COUNT(*) AS count FROM digital_games WHERE user_id = ? GROUP BY store ORDER BY store").all(me(req));
  // visible = not hidden, which is what the chips show (count keeps the total, hidden games included); platforms = each console's own count.
  const seen = countStores(me(req));
  const sl = db.prepare("SELECT updated, plate FROM family_logos WHERE family = 'Steam'").get();   // the Steam logo an admin set (Settings > Platforms), for the Steam button when logos are chosen
  res.json({ store_logos: { steam: sl ? { v: sl.updated, plate: sl.plate || 0 } : null }, steam: describeAccount(me(req)), stores: stores.map((s) => ({ ...s, visible: seen.stores[s.store] || 0, label: STORE_LABELS[s.store] || s.store })), platforms: seen.platforms.map((p) => ({ ...p, label: platformLabel(p.store, p.platform) })), systems: seen.systems, counts: countGames(me(req), pcOf(req)), details_job: detailsJobStatus() });
});

// Delete several of this person's own console games at once: { items: [{ store, app_id }] }. Steam games come from Steam and are not removed here.
router.post('/games/bulk-delete', (req, res) => {
  const items = (Array.isArray(req.body?.items) ? req.body.items : []).filter((g) => g && isConsoleStore(String(g.store)) && g.app_id != null).slice(0, 20000);
  let removed = 0;
  db.transaction(() => { for (const g of items) { try { removeConsoleGame(me(req), String(g.store), String(g.app_id)); removed++; } catch (err) { if (err.status !== 404) throw err; } } })();
  res.json({ removed });
});

router.get('/games', (req, res) => {
  const store = knownStore(String(req.query.store || '')) ? String(req.query.store) : '';
  const sort = ['name', '-name', 'platform', 'added', 'year', 'hours', 'recent'].includes(String(req.query.sort || '')) ? String(req.query.sort) : 'name';
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 40);
  const hidden = ['show', 'only'].includes(String(req.query.hidden || '')) ? String(req.query.hidden) : '';
  const stores = list(req.query.stores).filter(knownStore), platforms = list(req.query.platforms).filter((p) => /^([a-z0-9]{2,12}|os-(windows|mac|linux))$/.test(p));
  const base = { store, stores, platforms, q: String(req.query.q || '').trim().slice(0, 100), sort, favourites: req.query.favourites === '1', nocover: req.query.nocover === '1', installed: req.query.installed === '1', hidden, pc: pcOf(req) };
  const all = listGames(me(req), base);
  // How many games sit under each letter (# for names that start with a digit or symbol), of the list as filtered so far.
  const bucket = bucketOf;   // "The Darkness II" files under D
  const letters = {}; for (const g of all) letters[bucket(g.name)] = (letters[bucket(g.name)] || 0) + 1;
  const letter = String(req.query.letter || '').toUpperCase();
  const items = /^[A-Z#]$/.test(letter) ? all.filter((g) => bucket(g.name) === letter) : all;
  const mayPlay = items.filter((g) => g.store !== 'steam' && titleWithinLimits(req.user, { title: g.name, platform: libSlug(g.platform) }));
  flagVideos(mayPlay, (g) => g.name, (g) => libSlug(g.platform), (title, platform) => titleWithinLimits(req.user, { title, platform }));   // tiles of games with a kept video offer a preview
  flagThemeVideos(mayPlay, (g) => g.name, (g) => libSlug(g.platform));
  flagMusic(mayPlay, (g) => g.name, (g) => libSlug(g.platform));
  res.json({ items, total: items.length, total_hours: Math.round(items.reduce((s, g) => s + g.minutes, 0) / 6) / 10, letters });
});

// One console game added by hand (Steam games come from Steam and cannot be added): { platform, title, country?, dlc_title?, price_paid?, price_currency?, bought_on?, bought_from? }.
router.post('/games', (req, res) => {
  try { res.status(201).json(addConsoleGame(me(req), req.body || {})); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});

// Favourite or hide several of this person's own games at once: { items: [{ store, app_id }], field: 'favourite' | 'hidden', value: true | false }. Steam games too: the marks are only theirs.
router.post('/games/bulk-mark', (req, res) => {
  const field = String(req.body?.field || '');
  if (!['favourite', 'hidden'].includes(field)) return res.status(400).json({ error: 'Unknown mark' });
  const items = (Array.isArray(req.body?.items) ? req.body.items : []).filter((g) => g && knownStore(String(g.store)) && g.app_id != null).slice(0, 20000);
  let changed = 0;
  db.transaction(() => { for (const g of items) { try { setMark(me(req), String(g.store), String(g.app_id), field, req.body?.value === true); changed++; } catch (err) { if (err.status !== 404) throw err; } } })();
  res.json({ changed });
});

// One mark on one game: { field: 'favourite' | 'hidden' | 'play' | 'physical', value: true | false }. Private to the person; a refresh keeps them.
router.put('/games/:store/:appId/mark', (req, res) => {
  const store = String(req.params.store);
  if (!knownStore(store)) return res.status(400).json({ error: 'Unknown store' });
  if (store !== 'steam' && req.body?.field === 'play') return res.status(400).json({ error: 'Console games have no play button' });
  if (store === 'steam' && req.body?.field === 'physical') return res.status(400).json({ error: 'Only console games have a disc or cartridge switch' });
  try { res.json(setMark(me(req), store, req.params.appId, String(req.body?.field || ''), req.body?.value === true)); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});

// Where this person has bought Digital games and DLC before (for suggestions when typing one).
router.get('/sources', (req, res) => { res.json({ sources: purchaseSources(me(req), 'digital') }); });

// What the person recorded about a game: what they paid, and its DLC.
const collected = (req, store, appId) => ({ purchase: purchaseOf(me(req), store, appId), dlc: dlcOf(me(req), store, appId) });

// One game's own entry (hours, marks) plus Steam's public store details (cached; may be null when Steam has no page for it).
router.get('/games/:store/:appId', async (req, res, next) => {
  const store = String(req.params.store);
  if (isConsoleStore(store)) {
    // A console game: its own entry plus the details and cover found for it (looked up now if the background run has not got to it yet).
    const game = listGames(me(req), { store, hidden: 'show', pc: pcOf(req) }).find((g) => g.app_id === String(req.params.appId));
    if (!game) return res.status(404).json({ error: 'That game is not in your list' });
    const c = countryFor(game.country);
    const extra = { store_label: platformLabel(store, game.platform), country_name: c?.name || null, store_url: storeUrl(store, game.name, game.country), own_cover: hasOwnConsoleCover(me(req), store, game.app_id) };
    try {
      const shared = await getConsoleDetails(store, game.app_id, game.name, { platform: game.platform });
      // The person's own corrections (a hand match, edits) are laid over the shared details.
      const { details, custom } = consoleDetailsFor(me(req), store, game.app_id, shared);
      // The cover may have arrived just now: list it again so the window gets its address.
      const fresh = details ? listGames(me(req), { store, hidden: 'show', pc: pcOf(req) }).find((g) => g.app_id === game.app_id) || game : game;
      return res.json({ game: { ...fresh, ...extra }, details, custom, ...collected(req, store, game.app_id) });
    } catch (err) { return next(err); }
  }
  if (store !== 'steam') return res.status(400).json({ error: 'Unknown store' });
  const game = listGames(me(req), { store: 'steam', hidden: 'show', pc: pcOf(req) }).find((g) => g.app_id === String(req.params.appId));
  if (!game) return res.status(404).json({ error: 'That game is not in your list' });
  try { res.json({ game, details: await getDetails(game.app_id), ...collected(req, 'steam', game.app_id) }); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message, game, ...collected(req, 'steam', game.app_id) }); next(err); }
});

// What was paid for a game, and its DLC. Every Digital game has these, Steam's too: they are the person's own record and are kept apart from the list.
const record = (work) => (req, res) => {
  const { store, appId } = req.params;
  if (!knownStore(store)) return res.status(400).json({ error: 'Unknown store' });
  try { res.json(work(req, store, appId)); } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
};
router.put('/games/:store/:appId/purchase', record((req, store, appId) => ({ purchase: setPurchase(me(req), store, appId, req.body || {}) })));
router.post('/games/:store/:appId/dlc', record((req, store, appId) => ({ dlc: addDlc(me(req), store, appId, req.body || {}) })));
router.patch('/games/:store/:appId/dlc/:dlcId', record((req, store, appId) => ({ dlc: editDlc(me(req), store, appId, req.params.dlcId, req.body || {}) })));
router.delete('/games/:store/:appId/dlc/:dlcId', record((req, store, appId) => ({ dlc: removeDlc(me(req), store, appId, req.params.dlcId) })));

// Edit a console game's details by hand, take a match picked in the identify search, clear it again, or ask the providers about it once more.
// All of it is this person's own; a Steam game's details come from Steam's store page and are not edited here.
const consoleOnly = (req, res) => { if (!isConsoleStore(req.params.store)) { res.status(400).json({ error: 'Only console games can be edited here. A Steam game\'s details come from Steam.' }); return false; } return true; };
const fail = (res, err) => { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; };
// Move the picked console games to one platform. A Steam game, and one already listed on that platform, stay where they are.
router.post('/games/bulk-platform', (req, res) => {
  const platform = String(req.body?.platform || '');
  if (!CONSOLE_PLATFORMS[platform]) return res.status(400).json({ error: 'Choose a platform from the list.' });
  const items = (Array.isArray(req.body?.items) ? req.body.items : []).slice(0, 20000);
  let changed = 0, skipped = 0;
  for (const i of items) {
    const store = String(i?.store || ''), appId = String(i?.app_id || '');
    if (!isConsoleStore(store)) { skipped++; continue; }
    try {
      const before = db.prepare('SELECT platform FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(me(req), store, appId);
      if (!before || before.platform === platform) { skipped++; continue; }
      renameConsoleGame(me(req), store, appId, { platform, keepCover: true });
      changed++;
    } catch (err) { if (!err.status) throw err; skipped++; }
  }
  req.auditDetail = `${changed} game(s) to ${CONSOLE_PLATFORMS[platform].label}`;
  res.json({ changed, skipped });
});

router.patch('/games/:store/:appId', (req, res) => {
  if (!consoleOnly(req, res)) return;
  try {
    let { store, appId } = req.params; const body = req.body || {}; let moved = null;
    // A new title or console gives the game a new id: do that first, then the other edits go to the game under its new id.
    if (body.name !== undefined || body.platform) { moved = renameConsoleGame(me(req), store, appId, { name: body.name, platform: body.platform }); store = moved.store; appId = moved.app_id; }
    res.json({ ...editConsoleGame(me(req), store, appId, body), store, app_id: appId, ...(moved ? { name: moved.name, platform: moved.platform } : {}) });
  } catch (err) { fail(res, err); }
});
router.post('/games/:store/:appId/match', async (req, res, next) => {
  if (!consoleOnly(req, res)) return;
  const cand = req.body?.candidate;
  if (!cand || typeof cand !== 'object') return res.status(400).json({ error: 'candidate object is required' });
  try { res.json(await applyConsoleMatch(me(req), req.params.store, req.params.appId, pickedCandidate(cand))); } catch (err) { if (err.status) return fail(res, err); next(err); }
});
// A cover of the person's own for a console game (JPEG, PNG or WebP up to 8 MB), or back to the shared one. Steam's covers come from Steam.
const coverUpload = multer({ storage: multer.memoryStorage(), limits: uploadLimits(8 * 1024 * 1024) });
router.post('/games/:store/:appId/cover', (req, res) => {
  if (!consoleOnly(req, res)) return;
  coverUpload.single('cover')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That image is over 8 MB.' : err.message });
    try { res.json(setConsoleCover(me(req), req.params.store, req.params.appId, req.file?.buffer)); } catch (e) { fail(res, e); }
  });
});
router.delete('/games/:store/:appId/cover', (req, res) => { if (!consoleOnly(req, res)) return; try { res.json(removeConsoleCover(me(req), req.params.store, req.params.appId)); } catch (err) { fail(res, err); } });
router.delete('/games/:store/:appId/match', (req, res) => { if (!consoleOnly(req, res)) return; try { res.json(clearConsoleMatch(me(req), req.params.store, req.params.appId)); } catch (err) { fail(res, err); } });
router.post('/games/:store/:appId/lookup', async (req, res, next) => {
  if (!consoleOnly(req, res)) return;
  try {
    const d = await lookupConsoleAgain(me(req), req.params.store, req.params.appId);
    const assets = await fillAfterLookup({ kind: 'digital', id: req.params.appId, store: req.params.store, userId: me(req) });   // and whatever the game is missing (gaps only)
    res.json({ found: Boolean(d), assets });
  } catch (err) { if (err.status) return fail(res, err); next(err); }
});

// The picture found for a console game (Steam's covers come straight from Steam's own address).
router.get('/cover/:store/:appId', (req, res) => {
  if (!isConsoleStore(req.params.store)) return res.status(404).json({ error: 'No cover' });
  const own = db.prepare('SELECT 1 FROM digital_games WHERE user_id = ? AND store = ? AND app_id = ?').get(me(req), req.params.store, String(req.params.appId));
  const file = own ? consoleCoverPath(req.params.store, req.params.appId, me(req)) : null;
  if (!file) return res.status(404).json({ error: 'No cover' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  sendImage(req, res, file);
});

// Games and DLC from a CSV (src/lib/digitalimport.js) into the signed-in person's own list.
// { csv: text, apply?, replace?, overwrite?, date_order?, confirm_removals? }. Without apply nothing is saved: the answer is the preview.
router.post('/consoles/import', (req, res) => {
  try {
    const b = req.body || {};
    const r = importConsoleCsv(me(req), b.csv, { apply: b.apply === true, replace: b.replace === true, overwrite: b.overwrite === true, date_order: b.date_order, confirm_removals: b.confirm_removals === true });
    if (r.applied) req.auditDetail = { added: r.added, updated: r.updated, removed: r.removed };
    res.json({ ...r, details_job: detailsJobStatus() });
  } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});

// Look up details and covers again for console games that have none (retry: also the ones nothing was found for last time).
router.post('/consoles/details', (req, res) => {
  if (req.body?.retry === true) forgetMissingConsoleCovers(true);   // a cover whose file is gone counts as missing, so it is fetched again
  res.json(startDetailsJob({ retry: req.body?.retry === true }));
});

router.delete('/games/:store/:appId', (req, res) => {
  try { res.json(removeConsoleGame(me(req), String(req.params.store), req.params.appId)); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});

// "Get my PC games" (src/lib/pcgames.js): a link for the launcher, the list it sent as a preview, and saving what was ticked.
router.post('/pc/link', (req, res) => { res.json(mintLibraryToken(me(req), req.body?.pc)); });
router.get('/pc', (req, res) => { res.json(pcPreview(me(req))); });
router.post('/pc/apply', (req, res) => {
  try { const r = pcApply(me(req), req.body || {}); req.auditDetail = r; res.json(r); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});
router.delete('/pc', (req, res) => { discardHeld(me(req)); res.json({ waiting: false }); });

router.put('/steam', (req, res) => {
  const steamId = parseSteamId(req.body?.steam_id);
  const key = String(req.body?.key || '').trim();
  if (!steamId) return res.status(400).json({ error: 'The Steam ID should be the 17-digit number (starting 7656119…) or your steamcommunity.com/profiles/… link.' });
  const existing = describeAccount(me(req)).connected;
  if (!key && !existing) return res.status(400).json({ error: 'Paste your Steam Web API key (32 letters and numbers).' });
  if (key && !looksLikeKey(key)) return res.status(400).json({ error: 'That does not look like a Steam Web API key: it is 32 letters and numbers.' });
  if (key) saveAccount(me(req), steamId, key);
  else db.prepare("UPDATE digital_accounts SET steam_id = ?, last_error = NULL WHERE user_id = ? AND store = 'steam'").run(steamId, me(req)); // new ID, same key
  req.auditDetail = { store: 'steam' };   // never the key
  res.json(describeAccount(me(req)));
});

router.post('/steam/sync', async (req, res, next) => {
  try { const r = await syncSteam(me(req)); req.auditDetail = { store: 'steam', games: r.count }; res.json({ ...r, ...describeAccount(me(req)) }); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); next(err); }
});

router.delete('/steam', (req, res) => {
  removeAccount(me(req));
  req.auditDetail = { store: 'steam' };
  res.json(describeAccount(me(req)));
});

export default router;
