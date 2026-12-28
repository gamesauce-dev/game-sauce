import { orphanSql } from './lib/orphans.js';
import path from 'node:path';
import { uploadLimits } from './lib/uploads.js';
import { LANGS } from '../public/i18n.js';   // the one list of languages (the Settings picker reads it too)
import { slowLogMiddleware, slowLog } from './lib/slowlog.js';
import { playOnlyGuard } from './lib/playonly.js';
import { visibleSql, listedSql, unhiddenSql, refWithinLimitsSql } from './lib/visibility.js';
import { clearDuplicateCache } from './lib/duplicates.js';
import { usable, FAMILY_DEFAULTS } from './lib/colours.js';
import multer from 'multer';
import { sniffLogo, MAX_LOGO_BYTES, LOGO_HEADERS } from './lib/logos.js';
import express from 'express';
import db from './db.js';
// Side-effect import: forward-compatible schema migrations (sources, source paths,
// provider ids). Must run before anything queries the new columns.
import './migrations.js';
import { seedPlatforms, addScanTypes, ICON_TYPES, PLATFORM_BY_SLUG } from './lib/platforms.js';
import romsRouter, { playableSql } from './routes/roms.js';
import savesRouter from './routes/saves.js';
import collectionsRouter from './routes/collections.js';
import digitalRouter from './routes/digital.js';
import physicalRouter from './routes/physical.js';
import hardwareRouter from './routes/hardware.js';
import { CURRENCIES, countryList, localeSettings, saveLocale, askCountry, markNewInstall, dismissCountryQuestion } from './lib/country.js';
import { SYSTEMS, BOARDS } from './lib/ratingscale.js';
import { ratingSystem } from './lib/ratings.js';
import { upgradeTitleKeys } from './lib/titleupgrade.js';
import artRouter from './routes/art.js';
import messagesRouter from './routes/messages.js';
import videosRouter from './routes/videos.js';
import musicRouter from './routes/music.js';
import videoLibraryRouter from './routes/videolibrary.js';
import { folderAvailable as prepareVideoFolder } from './lib/videostore.js';
import ratingsRouter from './routes/ratings.js';
import groupsRouter from './routes/groups.js';
import metadataRouter from './routes/metadata.js';
import sourcesRouter from './routes/sources.js';
import datsRouter from './routes/dats.js';
import backupRouter from './routes/backup.js';
import emulatorsRouter from './routes/emulators.js';
import authRouter, {
  attachUser, requireAdmin, requireAuth, sessionCookie
} from './routes/auth.js';
import { audit, bootstrapAdmin, initAuthTables, purgeExpiredSessions } from './auth.js';
import { originGuard, rateLimit } from './lib/guard.js';
import { canDownload } from './lib/policy.js';
import { launcherEntries } from './lib/launcherpack.js';
import { libraryUploadHandler } from './lib/pcgames.js';
import { zipChunks } from './lib/export.js';
import { detectMultiDisc } from './lib/multidisc.js';
import { scanStorage, publicScan, clearOut, reattach } from './lib/storageclean.js';
import { launchFileHandler, launchExtraHandler, launchProgressHandler, launchStatusHandler, launcherSyncHandler, launcherPlatformsHandler, mintSyncToken } from './lib/launch.js';

// The public library list (`GET /api/platforms`) reports ROM counts; the
// admin catalogue below needs extensions as an array and must be auditable,
// so both shapes live here next to those routes.
function shapePlatform(row) {
  if (!row) return row;
  return {
    ...row,
    extensions: row.extensions ? String(row.extensions).split(',').map((s) => s.trim()).filter(Boolean) : []
  };
}

export function createApp() {
  // Users and sessions must exist before dats.js runs: its tables reference
  // users(id), and SQLite resolves foreign keys when the CREATE TABLE runs.
  initAuthTables();

  seedPlatforms(db);
  addScanTypes(db);
  purgeExpiredSessions();

  const app = express();
  app.disable('x-powered-by');
  // Behind a reverse proxy, believe only what our own proxy added: each proxy appends the address it saw to X-Forwarded-For, and anything
  // further left was written by the caller. One proxy unless GAMESAUCE_PROXY_HOPS says there are more in a row.
  const hops = Number(process.env.GAMESAUCE_PROXY_HOPS);
  app.set('trust proxy', process.env.GAMESAUCE_TRUST_PROXY === '1' ? (Number.isInteger(hops) && hops >= 1 && hops <= 10 ? hops : 1) : false);
  app.use('/api/auth/login', express.json({ limit: '16kb' }));   // open to anyone, and needs very little (this must come before the general reader)
  app.use(express.json({ limit: '2mb' }));

  // Basic hardening. No CSP nonce machinery — this is a local single-page app
  // that loads only its own assets.
  // Framing: SAMEORIGIN everywhere (not DENY). DENY also blocks our own
  // in-browser player iframe (/ejs-player.html), which is same-origin by
  // design — the emulator, its audio and its WASM die with the frame on
  // close. SAMEORIGIN still blocks external clickjacking.
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.use(attachUser);

  /* ─────────────────────────────── API ─────────────────────────────── */

  const api = express.Router();

  // Cross-site request check, then per-user rate limits (see src/lib/guard.js).
  api.use(slowLogMiddleware);
  // The duplicate finder reuses its answer for 30 s. Any request that changes data (lock, hide, system, rename, delete,
  // scan, upload, metadata...) throws that answer away when it finishes, so the finder never shows stale groups after a change.
  api.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') res.once('finish', clearDuplicateCache);
    next();
  });
  api.use(originGuard({ trustProxy: process.env.GAMESAUCE_TRUST_PROXY === '1' }));
  api.use(rateLimit());

  // Public: health and the auth surface. Everything else needs a session.
  api.get('/health', (req, res) => {
    if (req.user?.role !== 'admin') return res.json({ ok: true });   // anyone may ask whether it is up; the figures are the admin's
    const { roms } = db.prepare('SELECT COUNT(*) AS roms FROM roms').get();
    const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    res.json({ ok: true, roms, users, uptime: Math.round(process.uptime()) });
  });

  api.use('/auth', authRouter);

  // Play locally: the launcher on the user's PC has no session, so the one-time token in the address is its credential
  // (see src/lib/launch.js). Must stay above requireAuth.
  api.get('/launch/:token', launchFileHandler);
  api.get('/launch-extra/:token', launchExtraHandler);
  // The launcher tells the server how far it has got (downloading, unpacking, starting, running); the launch id is its credential.
  api.post('/launch/:lid/progress', launchProgressHandler);
  // The launcher reports which platforms it has an emulator for (the one-time sync token is its credential; see mintSyncToken below).
  api.post('/launcher/sync', launcherSyncHandler);
  api.get('/launcher/platforms', launcherPlatformsHandler);
  // "Get my PC games": the launcher sends the store games it found on that PC (the one-time token is its credential; see src/lib/pcgames.js).
  api.post('/launcher/library', libraryUploadHandler);

  // Is a newer game-sauce published? Admin only (it is the admin who updates the server). See src/lib/updatecheck.js.
  api.get('/admin/update-check', requireAuth, requireAdmin, async (req, res) => {
    const { checkForUpdate } = await import('./lib/updatecheck.js');
    const { fetchLatestRelease } = await import('./routes/emulators.js');
    const result = await checkForUpdate(fetchLatestRelease);
    (await import('./lib/updatenotify.js')).noticeFromCheck(result);   // the first admin to look also gets it in Messages, if the timer has not already
    res.json(result);
  });

  // Duplicate finder (read-only, admin): see src/lib/duplicates.js. Hiding the extras uses /roms/bulk/hide.
  api.get('/admin/duplicates', requireAuth, requireAdmin, async (req, res) => {
    const { findDuplicates } = await import('./lib/duplicates.js');
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    res.json(findDuplicates({ platform: req.query.platform ? String(req.query.platform) : null, limit, offset, uid: req.user.id }));
  });

  // Your say in the duplicate finder: 1 = keep this copy, 0 = do not keep it, null = automatic. Survives re-runs.
  api.post('/admin/duplicates/keep', requireAuth, requireAdmin, (req, res) => {
    const id = Number(req.body?.id);
    const v = req.body?.value === 1 || req.body?.value === 0 ? req.body.value : null;
    if (!Number.isInteger(id) || !db.prepare('SELECT 1 FROM roms WHERE id = ?').get(id)) return res.status(404).json({ error: 'Game not found' });
    db.prepare('UPDATE roms SET keep_override = ? WHERE id = ?').run(v, id);
    res.json({ id, value: v });
  });

  // Requests that took over a second (what, how long, how many others were running): finds out WHY it felt slow.
  api.get('/admin/slow-requests', requireAuth, requireAdmin, (req, res) => res.json(slowLog()));

  // Unused asset files in storage (src/lib/storageclean.js): the scan changes nothing; the clear-out deletes what a fresh scan finds unused.
  api.get('/admin/storage/unused', requireAuth, requireAdmin, (req, res) => res.json(publicScan(scanStorage())));
  api.post('/admin/storage/reattach', requireAuth, requireAdmin, (req, res) => { const done = reattach(); req.auditDetail = done; res.json(done); });
  api.post('/admin/storage/clear', requireAuth, requireAdmin, (req, res) => {
    const keys = Array.isArray(req.body?.groups) ? req.body.groups.map(String).slice(0, 10) : null;
    const done = clearOut(keys);
    req.auditDetail = done;
    res.json(done);
  });

  // Admin health report (read-only): see src/lib/health.js.
  // Library figures for Settings > Stats (admin, read-only).
  api.get('/admin/stats', requireAuth, requireAdmin, async (req, res) => {
    const { collectStats } = await import('./lib/stats.js');
    res.json(collectStats());
  });

  // Scheduled source scanning (Settings > Schedules). The scan itself is the same one as Sources > Scan all (src/lib/scanjob.js).
  api.get('/admin/scan-schedule', requireAuth, requireAdmin, async (req, res) => {
    const { scanScheduleStatus } = await import('./lib/scanjob.js');
    res.json(scanScheduleStatus());
  });
  api.put('/admin/scan-schedule', requireAuth, requireAdmin, async (req, res) => {
    const { saveScanSchedule, scanScheduleStatus } = await import('./lib/scanjob.js');
    try { saveScanSchedule(req.body || {}); } catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    req.auditDetail = { every_hours: req.body?.every_hours, at: req.body?.at };
    res.json(scanScheduleStatus());
  });

  // Background fingerprints (Settings > Schedules): status, the mode and overnight window, run now, stop.
  api.get('/admin/hashing', requireAuth, requireAdmin, async (req, res) => {
    const { hashStatus } = await import('./lib/hashjob.js');
    res.json(hashStatus());
  });
  api.put('/admin/hashing', requireAuth, requireAdmin, async (req, res) => {
    const { saveHashSettings, hashStatus, startHashJob } = await import('./lib/hashjob.js');
    try { saveHashSettings(req.body || {}); } catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    req.auditDetail = { mode: req.body?.mode };
    startHashJob({ resume: true });
    res.json(hashStatus());
  });
  api.post('/admin/hashing/run', requireAuth, requireAdmin, async (req, res) => {
    const { startHashJob } = await import('./lib/hashjob.js');
    res.json(startHashJob({ forced: true }));
  });
  api.post('/admin/hashing/stop', requireAuth, requireAdmin, async (req, res) => {
    const { stopHashJob } = await import('./lib/hashjob.js');
    res.json(stopHashJob());
  });

  // WebP copies of pictures (Settings > Maintenance > Images): on/off and the quality (never below the floor), what it has saved so far, clear the copies.
  const imagesStatus = async () => {
    const w = await import('./lib/webp.js');
    return { available: await w.webpAvailable(), ...w.imageSettings(), min: w.MIN_QUALITY, max: w.MAX_QUALITY, default: w.DEFAULT_QUALITY, stats: { ...w.stats, queued: w.queueLength() }, cache: w.imageCacheInfo() };
  };
  api.get('/admin/images', requireAuth, requireAdmin, async (req, res) => res.json(await imagesStatus()));
  api.put('/admin/images', requireAuth, requireAdmin, async (req, res) => {
    const { saveImageSettings } = await import('./lib/webp.js');
    try { saveImageSettings(req.body || {}, req.user.id); } catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    req.auditDetail = { enabled: req.body?.enabled, quality: req.body?.quality };
    res.json(await imagesStatus());
  });
  // Convert the stored pictures themselves (Settings > Library tools > WebP tool): the schedule, an estimate, run now, stop, put the originals back.
  api.get('/admin/images/convert', requireAuth, requireAdmin, async (req, res) => { const j = await import('./lib/webpjob.js'); res.json(j.jobStatus()); });
  api.put('/admin/images/convert', requireAuth, requireAdmin, async (req, res) => {
    const j = await import('./lib/webpjob.js');
    try { j.saveConvertSettings(req.body || {}, req.user.id); } catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    req.auditDetail = { mode: req.body?.mode, keep_days: req.body?.keep_days };
    res.json(j.jobStatus());
  });
  api.get('/admin/images/convert/estimate', requireAuth, requireAdmin, async (req, res) => {
    const j = await import('./lib/webpjob.js');
    try { res.json(await j.estimate()); } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
  });
  api.get('/admin/images/convert/log', requireAuth, requireAdmin, async (req, res) => {
    const j = await import('./lib/webpjob.js');
    res.json(j.conversionLog({ offset: req.query.offset, limit: req.query.limit, q: String(req.query.q || '').slice(0, 100), state: String(req.query.state || 'all') }));
  });
  api.get('/admin/images/convert/log/:id/:kind', requireAuth, requireAdmin, async (req, res) => {
    const j = await import('./lib/webpjob.js');
    if (!['original', 'webp'].includes(req.params.kind)) return res.status(404).json({ error: 'No such picture' });
    const file = j.conversionFile(req.params.id, req.params.kind);
    if (!file) return res.status(404).json({ error: req.params.kind === 'original' ? 'The original is no longer kept' : 'No such picture' });
    res.set('Cache-Control', 'private, no-store');
    // ?w=448 (or 1200 when the compare window is made big): a smaller copy for the compare window (a lossless PNG, so both sides are scaled the same way and the only difference is the conversion); without it, the file itself
    if ([448, 1200].includes(Number(req.query.w))) {
      try { const { getSharp } = await import('./lib/webp.js'); const sharp = await getSharp(); if (sharp) return res.type('image/png').send(await sharp(file, { failOn: 'none' }).resize({ width: Number(req.query.w), withoutEnlargement: true }).png().toBuffer()); } catch { /* the file itself below */ }
    }
    res.sendFile(file);
  });
  api.post('/admin/images/convert/run', requireAuth, requireAdmin, async (req, res) => { const j = await import('./lib/webpjob.js'); req.auditDetail = { forced: true }; res.json(j.startJob({ forced: true, limit: Number(req.body?.limit) || 0 })); });
  api.post('/admin/images/convert/remove-originals', requireAuth, requireAdmin, async (req, res) => {
    const j = await import('./lib/webpjob.js');
    if (j.jobStatus().running) return res.status(409).json({ error: 'A conversion is running: stop it first' });
    const out = j.removeKeptOriginals(); req.auditDetail = out; res.json({ ...out, ...j.jobStatus() });
  });
  api.post('/admin/images/convert/stop', requireAuth, requireAdmin, async (req, res) => { const j = await import('./lib/webpjob.js'); res.json(j.stopJob()); });
  api.post('/admin/images/convert/restore', requireAuth, requireAdmin, async (req, res) => {
    const j = await import('./lib/webpjob.js');
    if (j.jobStatus().running) return res.status(409).json({ error: 'A conversion is running: stop it first' });
    const out = j.restoreAll(); req.auditDetail = out; res.json({ ...out, ...j.jobStatus() });
  });

  // The preview: the middle of one real cover at 100%, the original beside the WebP at the quality being tried (?quality=, ?rom= to keep the same cover).
  api.get('/admin/images/preview', requireAuth, requireAdmin, async (req, res) => {
    const { previewInfo } = await import('./lib/webp.js');
    try { res.json(await previewInfo({ rom: req.query.rom, quality: req.query.quality })); } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
  });
  api.get('/admin/images/preview/:kind.png', requireAuth, requireAdmin, async (req, res) => {
    const { previewCrop } = await import('./lib/webp.js');
    if (!['original', 'webp'].includes(req.params.kind)) return res.status(404).json({ error: 'No such preview' });
    try { const png = await previewCrop({ rom: req.query.rom, quality: req.query.quality, kind: req.params.kind }); res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' }); res.send(png); } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
  });
  api.post('/admin/images/clear', requireAuth, requireAdmin, async (req, res) => {
    const { clearImageCache } = await import('./lib/webp.js');
    req.auditDetail = clearImageCache();
    res.json(await imagesStatus());
  });

  // Reports across the whole collection (Settings > Reports, admin, read-only). Asking also records today's snapshot, once a day.
  api.get('/admin/reports', requireAuth, requireAdmin, async (req, res) => {
    const { collectReports, recordSnapshot, listSnapshots } = await import('./lib/reports.js');
    const rep = collectReports();
    try { recordSnapshot(rep); } catch { /* a snapshot problem must not hide the report */ }
    res.json({ ...rep, history: listSnapshots() });
  });

  // "Why is this game not listed as being on several platforms?": the games matching some words, with what the report knows about each.
  api.get('/admin/reports/find', requireAuth, requireAdmin, async (req, res) => {
    const { findTitle } = await import('./lib/reports.js');
    res.json({ items: findTitle(String(req.query.q || '').slice(0, 80)) });
  });

  api.get('/admin/health', requireAuth, requireAdmin, async (req, res) => {
    const { collectHealth, collectSummary, diagnosticsText } = await import('./lib/health.js');
    const report = collectHealth();
    const summary = collectSummary();
    res.json({ ...report, summary, diagnostics: diagnosticsText(report, summary), checked_at: new Date().toISOString() });
  });

  api.use(requireAuth);
  api.use(playOnlyGuard); // play-only accounts: an allow-list, see lib/playonly.js

  // Audited mutations: log every non-GET request with who did it.
  // For ROM-scoped routes, resolve the ROM's title + platform FIRST so the
  // summary can name the game ("deleted ROM 42 (Sonic 2 · Genesis)") instead
  // of a bare id. Mounted on `api` (BEFORE /roms), so req.baseUrl here is
  // "/api" and req.path is the remainder; req.params is still empty at this
  // point, hence the manual match. Single-row SELECT; display-only.
  api.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (/^\/api\/messages(?!\/notices)(?:[/?#]|$)/.test(req.originalUrl || '')) return next();   // private: not in the audit log, which an admin reads
    const m = `${req.originalUrl || ''}`.match(/\/api\/roms\/(\d+)(?:\/|[?#]|$)/);
    if (m) {
      try {
        req.romSnapshot = db.prepare(`
          SELECT r.id, r.title, p.name AS platform_name
          FROM roms r JOIN platforms p ON p.id = r.platform_id
          WHERE r.id = ?
        `).get(Number(m[1])) || null;
      } catch { req.romSnapshot = null; }
    }
    res.on('finish', () => {
      if (res.statusCode < 400) {
        const snap = req.romSnapshot
          ? { rom_id: req.romSnapshot.id, title: req.romSnapshot.title, platform: req.romSnapshot.platform_name, ...(req.romSnapshot.hidden !== undefined ? { hidden: req.romSnapshot.hidden } : {}) }
          : (req.auditDetail || null);
        audit(req.user, `${req.method} ${req.baseUrl}${req.path}`, {
          target: req.params?.id || null,
          detail: snap,
          ip: (req.ip || '').replace(/^::ffff:/, '')
        });
      }
    });
    next();
  });

  // The colour of a family: the one chosen in Settings, else the built-in default for that family, else grey.
  const familyLogoMap = () => Object.fromEntries(db.prepare('SELECT family, updated FROM family_logos').all().map((r) => [r.family, r.updated]));
  const familyPlateMap = () => Object.fromEntries(db.prepare('SELECT family, plate FROM family_logos').all().map((r) => [r.family, r.plate]));
  const familyColourMap = () => {
    const m = { ...FAMILY_DEFAULTS };
    for (const r of db.prepare('SELECT family, colour FROM family_colours').all()) m[r.family] = r.colour;
    return m;
  };
  // How many of each platform's games are part of a multi-disc set (by their names, or as an admin set them): only the rows whose names could say so are looked at.
  const multiDiscCounts = (user) => {
    const n = {};
    for (const r of db.prepare(`SELECT p.slug, r.filename, r.multidisc_override FROM roms r JOIN platforms p ON p.id = r.platform_id WHERE r.is_system = 0 AND ${unhiddenSql(user)} AND (r.multidisc_override IS NOT NULL OR lower(r.filename) LIKE '%dis%' OR lower(r.filename) LIKE '%cd%' OR lower(r.filename) LIKE '%.m3u%')`).all()) {
      const yes = r.multidisc_override === 1 || (r.multidisc_override == null && detectMultiDisc(r.filename));
      if (yes) n[r.slug] = (n[r.slug] || 0) + 1;
    }
    return n;
  };
  api.get('/platforms', (req, res) => {
    const fc = familyColourMap(), fl = familyLogoMap(), fp = familyPlateMap(), md = multiDiscCounts(req.user);
    res.json({
      items: db.prepare(`
        SELECT p.*, COUNT(r.id) AS count,
               COUNT(CASE WHEN ${playableSql()} AND ${unhiddenSql(req.user)} AND NOT EXISTS (SELECT 1 FROM hidden_roms hp WHERE hp.rom_id = r.id AND hp.user_id = ${req.user ? Number(req.user.id) : -1}) THEN r.id END) AS playable_count,
               COUNT(CASE WHEN r.is_system = 0 AND ${unhiddenSql(req.user)} AND NOT EXISTS (SELECT 1 FROM hidden_roms hr WHERE hr.rom_id = r.id AND hr.user_id = ${req.user ? Number(req.user.id) : -1}) THEN r.id END) AS visible_count
        , (SELECT updated FROM platform_logos pl WHERE pl.slug = p.slug) AS logo_v
        , COALESCE((SELECT plate FROM platform_logos pl WHERE pl.slug = p.slug), 0) AS logo_plate, COALESCE((SELECT blade_text FROM platform_logos pl WHERE pl.slug = p.slug), 0) AS logo_text
        FROM platforms p LEFT JOIN roms r ON r.platform_id = p.id AND ${listedSql(req.user)}
        GROUP BY p.id ORDER BY p.family COLLATE NOCASE, p.name COLLATE NOCASE
      `).all().map((p) => ({ ...p, short_default: PLATFORM_BY_SLUG.get(p.slug)?.short_name ?? null, multidisc_count: md[p.slug] || 0, family_colour: fc[p.family] || '#6b7280', family_logo_v: fl[p.family] || null, family_logo_plate: fp[p.family] || 0 }))
    });
  });

  // NOTE: keep ALL literal /platforms/* routes (all, new, :slug meta, …)
  // registered BEFORE the generic sub-router below. Express matches in
  // registration order, and /roms/bulk/* taught us that a "/:id" route
  // swallows literal segments like "all" if it gets there first.
  const shapePlatform = (row) => row ? ({
    ...row,
    extensions: row.extensions ? String(row.extensions).split(',').map((s) => s.trim()).filter(Boolean) : []
  }) : row;

  // ── Admin platform catalogue ──────────────────────────────────────────
  // Platforms are seed data, but arcade/odd systems (Model 2/3, NAOMI, …)
  // evolve: new rows, corrected provider ids, extra extensions. Admins can
  // manage them here without editing source; every change takes effect
  // immediately because lookups read the DB each time.
  // A platform's colour is put straight into the pages' styles, so it must be a colour and nothing else. Empty means the plain grey.
  const NOT_A_COLOUR = 'The colour must look like #5e35b1';
  const cleanAccent = (v) => { const t = String(v ?? '').trim(); return !t ? '#6b7280' : /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(t) ? t : null; };
  const PLATFORM_FIELDS = ['name', 'short_name', 'family', 'manufacturer', 'generation', 'accent', 'screenscraper_id', 'tgdb_id', 'extensions', 'icon', 'badge'];

  // A family is only a label that groups platforms (nothing in metadata lookups reads it). A name typed in a different case
  // ("sega") joins the existing group ("Sega") instead of making a second one.
  const canonFamily = (name) => {
    const t = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!t) return '';
    const hit = db.prepare('SELECT DISTINCT family FROM platforms WHERE family IS NOT NULL').all().map((r) => r.family).find((f) => f.toLowerCase() === t.toLowerCase());
    return hit || t;
  };

  // Rename a family for every platform in it at once. If the new name is another existing family the two are merged.
  api.post('/platforms/families/rename', requireAdmin, (req, res) => {
    const from = String(req.body?.from || '').trim();
    const to = canonFamily(req.body?.to);
    if (!from) return res.status(400).json({ error: 'Which family?' });
    if (!to) return res.status(400).json({ error: 'The new name cannot be empty' });
    const exists = db.prepare('SELECT COUNT(*) AS n FROM platforms WHERE family = ?').get(from).n;
    if (!exists) return res.status(404).json({ error: 'No such family' });
    const merged = to !== from && db.prepare('SELECT 1 FROM platforms WHERE family = ?').get(to) ? true : false;
    const changed = to === from ? 0 : db.prepare('UPDATE platforms SET family = ? WHERE family = ?').run(to, from).changes;
    if (to !== from) {
      if (merged) db.prepare('DELETE FROM family_logos WHERE family = ?').run(from);
      else db.prepare('UPDATE family_logos SET family = ? WHERE family = ?').run(to, from);
      const mine = db.prepare('SELECT colour FROM family_colours WHERE family = ?').get(from);
      db.prepare('DELETE FROM family_colours WHERE family = ?').run(from);
      if (mine && !merged) db.prepare('INSERT OR REPLACE INTO family_colours (family, colour) VALUES (?, ?)').run(to, mine.colour);
      else if (!mine && !merged && FAMILY_DEFAULTS[from]) db.prepare('INSERT OR IGNORE INTO family_colours (family, colour) VALUES (?, ?)').run(to, FAMILY_DEFAULTS[from]);
    }
    req.auditDetail = { from, to, platforms: changed, merged };
    res.json({ from, to, changed, merged });
  });

  // Digital's stores that are not a Library family have a logo too (Steam: it has no platforms, so no family of its own). Kept with the family logos, under the store's name.
  const EXTRA_LOGO_FAMILIES = ['Steam'];
  const extraLogos = () => Object.fromEntries(EXTRA_LOGO_FAMILIES.map((f) => { const r = db.prepare('SELECT updated, plate FROM family_logos WHERE family = ?').get(f); return [f, r ? { v: r.updated, plate: r.plate || 0 } : null]; }));
  api.get('/platforms/all', requireAdmin, (req, res) => {
    const fc = familyColourMap(), fl = familyLogoMap(), fp = familyPlateMap();
    res.json({
      store_logos: extraLogos(),
      items: db.prepare('SELECT p.*, (SELECT updated FROM platform_logos pl WHERE pl.slug = p.slug) AS logo_v, COALESCE((SELECT plate FROM platform_logos pl WHERE pl.slug = p.slug), 0) AS logo_plate, COALESCE((SELECT blade_text FROM platform_logos pl WHERE pl.slug = p.slug), 0) AS logo_text FROM platforms p ORDER BY p.family COLLATE NOCASE, p.name COLLATE NOCASE').all().map(shapePlatform).map((p) => ({ ...p, family_colour: fc[p.family] || '#6b7280', family_logo_v: fl[p.family] || null, family_logo_plate: fp[p.family] || 0 })),
      defaults: FAMILY_DEFAULTS
    });
  });

  // ── Platform logos (admin uploads; anyone signed in can see them) ──
  const logoUpload = multer({ limits: uploadLimits(MAX_LOGO_BYTES) });
  // Family logos. The family name goes in the query (names such as "NEC / SNK" contain a slash). Registered first so "families" is never read as a slug.
  api.get('/platforms/families/logo', requireAuth, (req, res) => {
    const row = db.prepare('SELECT data, type FROM family_logos WHERE family = ?').get(String(req.query.family || ''));
    if (!row) return res.status(404).end();
    res.set(LOGO_HEADERS(row.type)).send(row.data);
  });
  api.post('/platforms/families/logo', requireAdmin, (req, res) => {
    logoUpload.single('logo')(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That logo is over 512 KB' : err.message });
      const family = String(req.body?.family || '').trim();
      if (!family || !(EXTRA_LOGO_FAMILIES.includes(family) || db.prepare('SELECT 1 FROM platforms WHERE family = ?').get(family))) return res.status(404).json({ error: 'No such family' });
      if (!req.file) return res.status(400).json({ error: 'Choose a picture first' });
      const kind = sniffLogo(req.file.buffer);
      if (!kind) return res.status(400).json({ error: 'That file is not a JPEG, PNG, WebP or SVG picture' });
      if (kind.error) return res.status(400).json({ error: kind.error });
      const v = Date.now();
      db.prepare('INSERT INTO family_logos (family, data, type, updated) VALUES (?, ?, ?, ?) ON CONFLICT(family) DO UPDATE SET data = excluded.data, type = excluded.type, updated = excluded.updated').run(family, req.file.buffer, kind.type, v);
      req.auditDetail = { family, type: kind.type, bytes: req.file.buffer.length };
      res.json({ family, logo_v: v, type: kind.type });
    });
  });
  api.put('/platforms/families/logo/plate', requireAdmin, (req, res) => {
    const family = String(req.body?.family || '');
    const row = db.prepare('SELECT 1 FROM family_logos WHERE family = ?').get(family);
    if (!row) return res.status(404).json({ error: 'That family has no logo yet' });
    const plate = req.body?.plate ? 1 : 0;
    db.prepare('UPDATE family_logos SET plate = ? WHERE family = ?').run(plate, family);
    req.auditDetail = { family, plate: Boolean(plate) };
    res.json({ family, plate });
  });
  api.delete('/platforms/families/logo', requireAdmin, (req, res) => {
    const family = String(req.query.family || '');
    db.prepare('DELETE FROM family_logos WHERE family = ?').run(family);
    req.auditDetail = { family, removed: true };
    res.json({ family, logo_v: null });
  });
  // ?trim=1 (the Xbox blades): the same picture with its empty margins cut off, so a logo that came with a wide border sits centred and as big as it can
  const trimmedLogos = new Map();
  api.get('/platforms/:slug/logo', requireAuth, async (req, res, next) => {
    try {
      const slug = String(req.params.slug || '').toLowerCase();
      const row = db.prepare('SELECT data, type, updated FROM platform_logos WHERE slug = ?').get(slug);
      if (!row) return res.status(404).end();
      if (req.query.trim && row.type !== 'image/svg+xml') {
        const key = `${slug}:${row.updated}`;
        if (!trimmedLogos.has(key)) {
          let out = row.data;
          try { const { getSharp } = await import('./lib/webp.js'); const sharp = await getSharp(); if (sharp) out = await sharp(row.data).trim({ threshold: 8 }).png().toBuffer(); } catch { /* not trimmable: shown as it is */ }
          if (trimmedLogos.size > 80) trimmedLogos.clear();
          trimmedLogos.set(key, out === row.data ? { data: row.data, type: row.type } : { data: out, type: 'image/png' });
        }
        const t = trimmedLogos.get(key);
        return res.set(LOGO_HEADERS(t.type)).send(t.data);
      }
      res.set(LOGO_HEADERS(row.type)).send(row.data);
    } catch (err) { next(err); }
  });
  api.post('/platforms/:slug/logo', requireAdmin, (req, res) => {
    logoUpload.single('logo')(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That logo is over 512 KB' : err.message });
      const slug = String(req.params.slug || '').toLowerCase();
      if (!db.prepare('SELECT 1 FROM platforms WHERE slug = ?').get(slug)) return res.status(404).json({ error: 'Unknown platform' });
      if (!req.file) return res.status(400).json({ error: 'Choose a picture first' });
      const kind = sniffLogo(req.file.buffer);
      if (!kind) return res.status(400).json({ error: 'That file is not a JPEG, PNG, WebP or SVG picture' });
      if (kind.error) return res.status(400).json({ error: kind.error });
      const v = Date.now();
      db.prepare('INSERT INTO platform_logos (slug, data, type, updated) VALUES (?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET data = excluded.data, type = excluded.type, updated = excluded.updated').run(slug, req.file.buffer, kind.type, v);
      req.auditDetail = { platform: slug, type: kind.type, bytes: req.file.buffer.length };
      res.json({ slug, logo_v: v, type: kind.type });
    });
  });
  api.put('/platforms/:slug/logo/bladetext', requireAdmin, (req, res) => {   // Big Screen's blades show the platform's name instead of its logo
    const slug = String(req.params.slug || '').toLowerCase();
    if (!db.prepare('SELECT 1 FROM platform_logos WHERE slug = ?').get(slug)) return res.status(404).json({ error: 'That platform has no logo yet' });
    const text = req.body?.text ? 1 : 0;
    db.prepare('UPDATE platform_logos SET blade_text = ? WHERE slug = ?').run(text, slug);
    req.auditDetail = { platform: slug, blade_text: Boolean(text) };
    res.json({ slug, text });
  });
  api.put('/platforms/:slug/logo/plate', requireAdmin, (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!db.prepare('SELECT 1 FROM platform_logos WHERE slug = ?').get(slug)) return res.status(404).json({ error: 'That platform has no logo yet' });
    const plate = req.body?.plate ? 1 : 0;
    db.prepare('UPDATE platform_logos SET plate = ? WHERE slug = ?').run(plate, slug);
    req.auditDetail = { platform: slug, plate: Boolean(plate) };
    res.json({ slug, plate });
  });
  api.delete('/platforms/:slug/logo', requireAdmin, (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    db.prepare('DELETE FROM platform_logos WHERE slug = ?').run(slug);
    req.auditDetail = { platform: slug, removed: true };
    res.json({ slug, logo_v: null });
  });

  // Set (or, with an empty colour, reset) a family's colour. Refused when it could not be seen on both themes.
  api.put('/platforms/families/colour', requireAdmin, (req, res) => {
    const family = String(req.body?.family || '').trim();
    if (!family || !db.prepare('SELECT 1 FROM platforms WHERE family = ?').get(family)) return res.status(404).json({ error: 'No such family' });
    const raw = String(req.body?.colour || '').trim();
    if (!raw) {
      db.prepare('DELETE FROM family_colours WHERE family = ?').run(family);
      req.auditDetail = { family, reset: true };
      return res.json({ family, colour: FAMILY_DEFAULTS[family] || '#6b7280', reset: true });
    }
    const u = usable(raw);
    if (!u.ok) return res.status(400).json({ error: u.reason });
    db.prepare('INSERT INTO family_colours (family, colour) VALUES (?, ?) ON CONFLICT(family) DO UPDATE SET colour = excluded.colour').run(family, u.colour);
    req.auditDetail = { family, colour: u.colour };
    res.json({ family, colour: u.colour });
  });

  api.post('/platforms', requireAdmin, (req, res) => {
    const slug = String(req.body?.slug || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!slug) return res.status(400).json({ error: 'slug is required (lowercase letters/digits)' });
    if (db.prepare('SELECT 1 FROM platforms WHERE slug = ?').get(slug)) {
      return res.status(409).json({ error: 'That slug already exists' });
    }
    const name = String(req.body?.name || slug).trim();
    const exts = [...new Set(Array.isArray(req.body?.extensions)
      ? req.body.extensions.map((s) => String(s).toLowerCase().replace(/^\./, '').trim()).filter(Boolean)
      : String(req.body?.extensions || '').split(',').map((s) => s.toLowerCase().replace(/^\./, '').trim()).filter(Boolean))];
    const row = {
      slug,
      name,
      short_name: String(req.body?.short_name || slug.toUpperCase().slice(0, 6)).trim(),
      family: canonFamily(req.body?.family) || 'Others',
      manufacturer: String(req.body?.manufacturer || '').trim() || null,
      generation: req.body?.generation === '' || req.body?.generation == null ? null : Number(req.body.generation),
      accent: cleanAccent(req.body?.accent),
      screenscraper_id: req.body?.screenscraper_id === '' || req.body?.screenscraper_id == null ? null : Number(req.body.screenscraper_id),
      tgdb_id: req.body?.tgdb_id === '' || req.body?.tgdb_id == null ? null : Number(req.body.tgdb_id),
      extensions: exts.join(','),
      icon: ICON_TYPES.includes(String(req.body?.icon || '')) ? String(req.body.icon) : null
    };
    if (row.accent === null) return res.status(400).json({ error: NOT_A_COLOUR });
    if (row.generation !== null && !Number.isFinite(row.generation)) return res.status(400).json({ error: 'generation must be a number' });
    if (row.screenscraper_id !== null && !Number.isFinite(row.screenscraper_id)) return res.status(400).json({ error: 'screenscraper_id must be a number' });
    if (row.tgdb_id !== null && !Number.isFinite(row.tgdb_id)) return res.status(400).json({ error: 'tgdb_id must be a number' });
    try {
      db.prepare(`
        INSERT INTO platforms (slug, name, short_name, family, manufacturer, generation, accent, screenscraper_id, tgdb_id, extensions, icon)
        VALUES (@slug, @name, @short_name, @family, @manufacturer, @generation, @accent, @screenscraper_id, @tgdb_id, @extensions, @icon)
      `).run(row);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.status(201).json(shapePlatform(db.prepare('SELECT * FROM platforms WHERE slug = ?').get(slug)));
  });

  api.patch('/platforms/:slug', requireAdmin, (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    const existing = db.prepare('SELECT * FROM platforms WHERE slug = ?').get(slug);
    if (!existing) return res.status(404).json({ error: 'Unknown platform' });
    const sets = [];
    const params = { slug };
    for (const f of PLATFORM_FIELDS) {
      if (req.body[f] === undefined) continue;
      let v = req.body[f];
      const normExts = (x) => [...new Set((Array.isArray(x) ? x : String(x).split(',')).map((s) => String(s).toLowerCase().replace(/^\./, '').trim()).filter(Boolean))].join(',');
      if (f === 'extensions') v = normExts(v);
      if ((f === 'generation' || f === 'screenscraper_id' || f === 'tgdb_id') && (v === '' || v == null)) v = null;
      if ((f === 'generation' || f === 'screenscraper_id' || f === 'tgdb_id') && v !== null) {
        v = Number(v);
        if (!Number.isFinite(v)) return res.status(400).json({ error: `${f} must be a number or empty` });
      }
      if ((f === 'manufacturer') && v === '') v = null;
      if (f === 'accent') { v = cleanAccent(v); if (v === null) return res.status(400).json({ error: NOT_A_COLOUR }); }
      if (f === 'badge') { v = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 12); if (v === '') v = null; }   // the text on its badges; empty = the default
      if (f === 'family') v = canonFamily(v) || 'Others';
      if (f === 'icon') { v = v === '' || v == null ? null : String(v); if (v !== null && !ICON_TYPES.includes(v)) return res.status(400).json({ error: `icon must be one of: ${ICON_TYPES.join(', ')}` }); }
      sets.push(`${f} = @${f}`);
      params[f] = v;
    }
    if (!sets.length) return res.json(shapePlatform(existing));
    try {
      db.prepare(`UPDATE platforms SET ${sets.join(', ')} WHERE slug = @slug`).run(params);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(shapePlatform(db.prepare('SELECT * FROM platforms WHERE slug = ?').get(slug)));
  });

  api.delete('/platforms/:slug', requireAdmin, (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    if (slug === 'other') return res.status(400).json({ error: 'The fallback platform cannot be deleted' });
    const existing = db.prepare('SELECT * FROM platforms WHERE slug = ?').get(slug);
    if (!existing) return res.status(404).json({ error: 'Unknown platform' });
    const inUse = db.prepare('SELECT COUNT(*) AS n FROM roms WHERE platform_id = (SELECT id FROM platforms WHERE slug = ?)').get(slug).n;
    if (inUse > 0 && req.query.reassign !== 'other') {
      return res.status(409).json({ error: `Platform still has ${inUse} ROM(s); pass ?reassign=other to move them to Other first`, roms: inUse });
    }
    const txn = db.transaction(() => {
      db.prepare('DELETE FROM platform_logos WHERE slug = ?').run(slug);
      if (inUse > 0) {
        db.prepare(`UPDATE roms SET platform_id = (SELECT id FROM platforms WHERE slug = 'other') WHERE platform_id = (SELECT id FROM platforms WHERE slug = ?)`).run(slug);
      }
      db.prepare('DELETE FROM dat_entries WHERE platform_slug = ?').run(slug);
      db.prepare('DELETE FROM platforms WHERE slug = ?').run(slug);
    });
    txn();
    res.json({ deleted: slug, reassigned: inUse > 0 ? inUse : 0 });
  });

  // The app version and the database (schema) version, for My account: any signed-in person, nothing secret.
  api.get('/version', async (req, res) => {
    const { currentVersion } = await import('./lib/updatecheck.js');
    res.json({ version: currentVersion(), schema: Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0) });
  });

  api.get('/stats', (req, res) => {
    const mine = req.user ? Number(req.user.id) : null;
    // How many games the Library's "No source" and "Needs match" filters hold, so it knows whether to offer them (an admin's troubleshooting
    // lists). Counted as those lists are made: without System items, with hidden games.
    const listSize = (where) => (req.user?.role === 'admin' ? db.prepare(`SELECT COUNT(*) AS n FROM roms r WHERE r.is_system = 0 AND ${where}`).get().n : 0);
    const orphaned = listSize(orphanSql('r'));
    const neverEnriched = listSize("(r.meta_source IS NULL OR r.meta_source IN ('filename','seed',''))");
    res.json({
      library: Object.assign(db.prepare(`
        SELECT COUNT(*) AS roms, COALESCE(SUM(size_bytes),0) AS bytes,
               COUNT(DISTINCT platform_id) AS platforms,
               ${req.user?.role === 'admin' ? 'SUM(CASE WHEN missing = 1 THEN 1 ELSE 0 END)' : '0'} AS missing,   -- the games whose file is gone from its folder (an admin's own list to clean up)
               (SELECT COUNT(*) FROM favorites fc JOIN roms fr ON fr.id = fc.rom_id WHERE fc.user_id = ${mine == null ? -1 : mine} AND ${visibleSql(req.user, 'fr')}) AS favorites
        FROM roms r WHERE ${listedSql(req.user)}
      `).get(), { orphaned, never_enriched: neverEnriched }),
      mine: mine == null ? { favorites: 0, downloads: 0 } : {
        favorites: db.prepare(`SELECT COUNT(*) AS n FROM favorites f JOIN roms r ON r.id = f.rom_id WHERE f.user_id = ? AND ${visibleSql(req.user)}`).get(mine).n,
        downloads: db.prepare(`SELECT COUNT(*) AS n FROM downloads WHERE user_id = ? AND kind = 'download' AND ${refWithinLimitsSql(req.user, 'downloads.rom_id')}`).get(mine).n
      },
      recent: db.prepare(`
        SELECT r.id, r.title, EXISTS (SELECT 1 FROM favorites fv WHERE fv.rom_id = r.id AND fv.user_id = ${mine == null ? -1 : mine}) AS favorite, r.cover_path, r.created_at,
               p.short_name AS platform_short, p.badge AS platform_badge, p.accent AS platform_accent,
               p.slug AS platform
        FROM roms r JOIN platforms p ON p.id = r.platform_id
        WHERE ${unhiddenSql(req.user)} AND NOT EXISTS (SELECT 1 FROM hidden_roms hr WHERE hr.rom_id = r.id AND hr.user_id = ${mine == null ? -1 : mine})
        ORDER BY r.created_at DESC LIMIT 24
      `).all().map(({ cover_path, ...r }) => ({ ...r, cover_url: cover_path ? `/api/roms/${r.id}/cover?v=${encodeURIComponent(path.basename(cover_path))}` : null })),
      downloads: db.prepare(`SELECT COUNT(*) AS n FROM downloads WHERE kind = 'download' AND ${refWithinLimitsSql(req.user, 'downloads.rom_id')}`).get().n,
      // Most-downloaded counts ACTUAL manual downloads only (kind='download').
      // Browser-play streams are kind='play' and excluded, so this number is
      // real downloads, not fetch events.
      topDownloaded: db.prepare(`
        SELECT r.id, r.title,
               p.short_name AS platform_short, p.badge AS platform_badge, p.accent AS platform_accent,
               p.slug AS platform, COUNT(*) AS dl_count
        FROM downloads d JOIN roms r ON r.id = d.rom_id
        JOIN platforms p ON p.id = r.platform_id
        WHERE d.kind = 'download' AND ${visibleSql(req.user)}
        GROUP BY d.rom_id ORDER BY dl_count DESC LIMIT 1
      `).get() || null,
      sources: db.prepare('SELECT COUNT(*) AS n FROM sources').get().n,
      byPlatform: db.prepare(`
        SELECT p.short_name AS label, p.accent AS color, COUNT(r.id) AS count
        FROM platforms p JOIN roms r ON r.platform_id = p.id
        WHERE ${visibleSql(req.user)}
        GROUP BY p.id ORDER BY count DESC LIMIT 10
      `).all()
    });
  });

  // "Check my PC": a one-time token the page hands to the launcher (gamesauce://sync?...), which answers with the platforms it has an emulator for.
  // Same rule as playing locally: only people allowed to download use the launcher.
  // How far this person's own launch has got, for the progress card on the page (signed in; only the person who started it).
  api.get('/launch-status/:lid', launchStatusHandler);
  api.post('/launcher/sync-token', (req, res) => {
    if (!canDownload(req.user)) return res.status(403).json({ error: 'Playing locally needs the ROM file, and downloads are turned off for this account.' });
    res.json(mintSyncToken(req.user.id));
  });

  // The launcher as a zip, for a PC that has only a browser (the desktop app already carries it). Same rule as playing locally: only people allowed to download.
  api.get('/launcher/download', (req, res) => {
    if (!canDownload(req.user)) return res.status(403).json({ error: 'Playing locally needs the ROM file, and downloads are turned off for this account.' });
    const entries = launcherEntries(`${req.protocol}://${req.get('host')}`);
    if (!entries.length) return res.status(404).json({ error: 'The launcher is not part of this installation.' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="game-sauce-launcher.zip"');
    try { for (const chunk of zipChunks(entries)) res.write(chunk); } catch (err) { return res.destroy(err); }
    res.end();
  });

  // The Country setting and the starting points it supplies (src/lib/country.js). Everyone's screens read it; only the admin changes it.
  api.get('/locale', (req, res) => {
    const out = localeSettings();
    if (req.user.role === 'admin') Object.assign(out, { countries: countryList(), system: ratingSystem(), systems: BOARDS.map((id) => ({ id, name: SYSTEMS[id].name })), ask: askCountry() });
    res.json(out);
  });
  api.put('/locale', requireAdmin, (req, res) => {
    try { saveLocale(req.body || {}); } catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
    req.auditDetail = { country: localeSettings().country, currency: localeSettings().currency, date_order: localeSettings().date_order, classification: ratingSystem() };
    res.json({ ...localeSettings(), system: ratingSystem() });
  });
  api.delete('/locale/question', requireAdmin, (req, res) => { dismissCountryQuestion(); res.json({ ask: false }); });

  // Per-user preferences (whitelisted keys only). Scoped to the signed-in user.
  const PREF_KEYS = { identify_provider: ['thegamesdb', 'igdb', 'launchbox'], ui_mode: ['classic', 'modern'], name_style: ['short', 'long'], chip_style: ['chips', 'logos'], bs_theme: ['xbox360', 'ps3', 'wii'], bs_xmb_art: ['logo', 'screenshot', 'box'], bs_xmb_colour: ['blue', 'brown', 'green', 'violet', 'red', 'teal', 'gold'], bs_start: ['on', 'off'], chip_plate: ['on'], lang: ['auto', ...LANGS.map((l) => l.code)], price_currency: CURRENCIES };
  api.get('/prefs', (req, res) => {
    const out = {};
    for (const r of db.prepare('SELECT key, value FROM user_prefs WHERE user_id = ?').all(req.user.id)) out[r.key] = r.value;
    res.json(out);
  });
  api.put('/prefs/:key', (req, res) => {
    const allowed = PREF_KEYS[req.params.key];
    if (!allowed) return res.status(400).json({ error: 'Unknown preference' });
    const value = req.body?.value;
    if (value === null || value === '') {
      db.prepare('DELETE FROM user_prefs WHERE user_id = ? AND key = ?').run(req.user.id, req.params.key);
      return res.json({ key: req.params.key, value: null });
    }
    const okLooks = (v) => typeof v === 'string' && v.split(',').every((t, i, a) => allowed.includes(t) && a.indexOf(t) === i);   // Big Screen looks: any of them together, e.g. xbox360,ps3
    if (req.params.key === 'bs_theme' ? !okLooks(value) : !allowed.includes(value)) return res.status(400).json({ error: 'Invalid value' });
    db.prepare('INSERT INTO user_prefs (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value')
      .run(req.user.id, req.params.key, value);
    res.json({ key: req.params.key, value });
  });

  api.use('/roms', romsRouter);
  api.use('/ratings', ratingsRouter);   // admin only (the router checks)
  api.use('/groups', groupsRouter);
  api.use('/saves', savesRouter);
  api.use('/collections', collectionsRouter);
  api.use('/digital', digitalRouter);
  api.use('/physical', physicalRouter);
  api.use('/hardware', hardwareRouter);
  api.use('/art', artRouter);   // import pictures and manuals from folders on the server
  api.use('/messages', messagesRouter);
  api.use('/videos', videosRouter);
  api.use('/music', musicRouter);
  api.use('/video-library', videoLibraryRouter);
  api.use('/metadata', metadataRouter);
  api.use('/emulators', emulatorsRouter);

  // Source paths, the filesystem browser and DAT tooling are an admin capability:
  // the former reveals and scans arbitrary folders on the host, the latter imports
  // and deletes verification catalogues. Emulator writes (vault upload / fetch)
  // are admin-only inside their router; the guide + latest-release check are
  // safe for any signed-in user.
  api.use('/sources', requireAdmin, sourcesRouter);
  api.use('/dats', requireAdmin, datsRouter);
  // Backups hold the encryption key and password hashes: admin only.
  api.use('/backup', requireAdmin, backupRouter);

  // Back-compat: earlier builds mounted the DAT router at /api/datfiles.
  api.use('/datfiles', requireAdmin, datsRouter);

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown API route' }));

  /* ───────────────────────────── frontend ───────────────────────────── */

  // The emulator's page runs code from another website, so the server itself cuts it off (see public/ejs-frame.html): this holds even when the page
  // is opened on its own. Chosen by the file that is sent, so no other spelling of its address gets it without this.
  const isolate = (res, file) => { if (path.basename(file).toLowerCase() === 'ejs-frame.html') res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-pointer-lock'); };
  app.use(express.static('public', { extensions: ['html'], setHeaders: isolate }));
  app.get('*', (req, res) => res.sendFile('index.html', { root: 'public' }));

  /* ─────────────────────────────── errors ─────────────────────────────── */

  app.use((err, req, res, next) => {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : err.name === 'MulterError' ? 400 : err.status || 500;   // MulterError: an upload over a limit, the sender's doing
    if (status >= 500) console.error('[error]', err.message);
    // A fault nobody planned for can name files or the database: the admin is told (it is in the server's log too), others only that something went wrong.
    const unplanned = status >= 500 && !err.status && req.user?.role !== 'admin';
    res.status(status).json({ error: unplanned ? 'Internal error' : err.message || 'Internal error' });
  });

  return app;
}

/** Async setup that must finish before the server listens. */
export async function prepareApp() {
  const admin = await bootstrapAdmin();
  if (admin) markNewInstall();   // a brand new install: the admin is asked for the Country once
  // A new install has its video folder from the start (storage/videos, apart from the pictures and manuals), with the note in it.
  // It creates nothing when an admin has chosen another folder, or when videos are on record there: a drive that is away is never stood in for.
  prepareVideoFolder();
  // Once: what was filed before titles in any script were told apart. Done before anything is served, so nobody sees it half done.
  const refiled = upgradeTitleKeys();
  if (refiled && (refiled.roms || refiled.physical || refiled.videos)) console.log(`Titles in any script: re-sorted ${refiled.roms} ROM Library and ${refiled.physical} shelf games, carried over ${refiled.videos} videos.`);
  const app = createApp();
  return { app, admin };
}

export { sessionCookie };
