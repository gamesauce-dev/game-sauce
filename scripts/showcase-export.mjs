// Read-only: copies what the website's films need from a real library into one folder: a spread of games from every platform (cover, logo, background,
// marquee, screenshot, videos), shelf games with their cases, some Digital games and the platform and family logos. branding/film-demo-builder.mjs
// builds a demo library from that folder.
// Nothing about people is copied: no accounts, passwords, keys, server paths or ROM files. The database is opened read-only. Hidden, System and
// missing games are left out.
//   node scripts/showcase-export.mjs [out-folder] [games-per-platform] [platforms-to-leave-out]
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { titleKey } from '../src/lib/titlekey.js';

const OUT = path.resolve(process.argv[2] || 'showcase');
const PER = Math.max(1, Number(process.argv[3]) || 14);
const SKIP = new Set(String(process.argv[4] ?? 'switch,switch2').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
const DATA_DIR = process.env.GAMESAUCE_DATA_DIR || path.resolve('data');
const FILE = process.env.GAMESAUCE_DB_FILE || path.join(DATA_DIR, 'gamesauce.db');
if (!fs.existsSync(FILE)) { console.log('No database at', FILE, '(set GAMESAUCE_DATA_DIR to the data folder)'); process.exit(1); }
const db = new Database(FILE, { readonly: true, fileMustExist: true });
const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const videoRoot = db.prepare("SELECT value FROM meta WHERE key = 'video_folder'").get()?.value || path.join(path.resolve(process.env.GAMESAUCE_STORAGE_DIR || 'storage'), 'videos');
const onDisk = (stored) => (path.isAbsolute(stored) ? stored : path.join(videoRoot, ...stored.split('/')));

const MB = 1048576, VIDEO_MAX = 16 * MB, VIDEO_TOTAL = 1500 * MB;
fs.mkdirSync(path.join(OUT, 'media'), { recursive: true });
let bytes = 0, videoBytes = 0;
const taken = new Map();
const sizeOf = (f) => { try { const s = fs.statSync(f); return s.isFile() ? s.size : 0; } catch { return 0; } };
/** Copy a file into media/ (once) and return its name there, or null when it is not there or is over `max`. */
function take(file, max = 4 * MB) {
  if (!file || typeof file !== 'string') return null;
  if (taken.has(file)) return taken.get(file);
  const size = sizeOf(file);
  if (!size || size > max) return null;
  const name = 'media/' + String(taken.size + 1).padStart(5, '0') + path.extname(file).toLowerCase();
  try { fs.copyFileSync(file, path.join(OUT, name)); } catch { return null; }
  bytes += size; taken.set(file, name);
  return name;
}

const videos = (table) => new Map(has(table) ? db.prepare(`SELECT platform, title_key, path FROM ${table} WHERE path IS NOT NULL`).all().map((v) => [v.platform + '|' + v.title_key, onDisk(v.path)]) : []);
const gameplay = videos('game_videos'), theme = videos('theme_videos');
const videoFor = (map, slug, title) => { const f = map.get(slug + '|' + titleKey(title)); const size = f ? sizeOf(f) : 0; return size && size <= VIDEO_MAX ? f : null; };
function takeVideo(f) {
  if (!f || (!taken.has(f) && videoBytes + sizeOf(f) > VIDEO_TOTAL)) return null;
  const fresh = !taken.has(f), name = take(f, VIDEO_MAX);
  if (name && fresh) videoBytes += sizeOf(f);
  return name;
}

const out = { made: new Date().toISOString().slice(0, 10), cases: true, roms: [], physical: [], digital: [], platform_logos: [], family_logos: [], family_colours: [] };
const filesOf = db.prepare("SELECT kind, path FROM rom_files WHERE rom_id = ? AND kind IN ('logo', 'fanart', 'marquee', 'screenshot', 'spine', 'disc', 'back', 'manual')");
const providerOf = (json) => { try { return JSON.parse(json || '{}'); } catch { return {}; } };

// Big Screen's three looks rest on videos, so their consoles get more games; attract mode needs a video, a background, a logo and a cover.
const MORE = new Set(['xbox360', 'ps3', 'wii']);
let complete = 0;
for (const p of db.prepare('SELECT id, slug, name, family FROM platforms').all()) {
  if (SKIP.has(p.slug)) continue;
  const rows = db.prepare(`SELECT id, title, region, release_year, developer, publisher, genre, players, rating, description, cover_path, favorite, provider_media
    FROM roms WHERE platform_id = ? AND cover_path IS NOT NULL AND cover_path <> '' AND hidden = 0 AND hidden_all = 0 AND source_hidden = 0 AND missing = 0 AND is_system = 0`).all(p.id);
  // Games with all four come first, then the best described.
  for (const r of rows) {
    const media = providerOf(r.provider_media), own = new Map(filesOf.all(r.id).map((f) => [f.kind, f.path]));
    r.files = own;
    r.logo = own.get('logo') || media.wheel?.path; r.fanart = own.get('fanart') || media.fanart?.path;
    r.marquee = own.get('marquee') || media.marquee?.path; r.screenshot = own.get('screenshot') || media.screenshot?.path;
    r.video = videoFor(gameplay, p.slug, r.title); r.theme = videoFor(theme, p.slug, r.title);
    r.score = (r.video || r.theme ? 8 : 0) + (sizeOf(r.logo) ? 4 : 0) + (sizeOf(r.fanart) ? 4 : 0) + (r.description ? 1 : 0) + (r.release_year ? 1 : 0);
  }
  rows.sort((a, b) => b.score - a.score || (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title));
  let n = 0;
  for (const r of rows) {
    if (n >= (MORE.has(p.slug) ? Math.max(PER, 20) : PER)) break;
    const cover = take(r.cover_path, 8 * MB); if (!cover) continue;
    const extra = {};
    for (const kind of ['logo', 'fanart', 'marquee', 'screenshot']) { const got = take(r[kind]); if (got) extra[kind] = got; }
    for (const kind of ['spine', 'disc', 'back', 'manual']) { const got = take(r.files.get(kind), kind === 'manual' ? 8 * MB : 4 * MB); if (got) extra[kind] = got; }
    if (n < (MORE.has(p.slug) ? 20 : 8)) {
      const v = takeVideo(r.video); if (v) extra.video = v;
      const t = takeVideo(r.theme); if (t) extra.theme = t;
    }
    if ((extra.video || extra.theme) && extra.logo && extra.fanart) complete++;
    out.roms.push({ extra, platform: p.slug, platform_name: p.name, family: p.family, title: r.title, region: r.region, year: r.release_year, developer: r.developer, publisher: r.publisher, genre: r.genre, players: r.players, rating: r.rating, description: r.description, favorite: r.favorite ? 1 : 0, cover });
    n++;
  }
}

// The shelf: the games with the most of a case (cover, spine, back, disc art, manual), from every person's shelf, without saying whose.
if (has('physical_games')) {
  const pieces = (r) => ['cover_path', 'spine_path', 'disc_path', 'back_path', 'manual_path'].filter((k) => sizeOf(r[k])).length;
  const shelf = db.prepare("SELECT * FROM physical_games WHERE cover_path IS NOT NULL AND cover_path <> ''").all().filter((r) => !SKIP.has(r.platform)).map((r) => ({ r, n: pieces(r) }));
  for (const { r } of shelf.sort((a, b) => b.n - a.n || a.r.title.localeCompare(b.r.title)).slice(0, PER * 5)) {
    const cover = take(r.cover_path, 8 * MB); if (!cover) continue;
    const manual = take(r.manual_path, 8 * MB);
    out.physical.push({ platform: r.platform, title: r.title, region: r.region, year: r.release_year, developer: r.developer, publisher: r.publisher, genre: r.genre, description: r.description,
      cover, spine: take(r.spine_path), disc: take(r.disc_path), back: take(r.back_path), manual, manual_name: manual ? r.manual_name : null });
  }
}

if (has('digital_games') && has('digital_details')) {
  for (const r of db.prepare(`SELECT g.store, g.platform, g.name, g.minutes, d.cover_path FROM digital_games g JOIN digital_details d ON d.store = g.store AND d.app_id = g.app_id
    WHERE d.cover_path IS NOT NULL AND d.cover_path <> '' ORDER BY g.minutes DESC LIMIT ?`).all(PER * 3)) {
    const cover = take(r.cover_path, 8 * MB); if (!cover) continue;
    out.digital.push({ store: r.store, platform: r.platform, name: r.name, minutes: r.minutes, cover });
  }
}

const ext = (t) => ({ 'image/svg+xml': '.svg', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' }[t] || '.img');
const write = (buf, name) => { fs.writeFileSync(path.join(OUT, 'media', name), buf); return 'media/' + name; };
if (has('platform_logos')) for (const r of db.prepare('SELECT * FROM platform_logos').all()) { const { data, ...rest } = r; out.platform_logos.push({ ...rest, file: write(data, 'plat-' + r.slug + ext(r.type)) }); }
if (has('family_logos')) for (const r of db.prepare('SELECT * FROM family_logos').all()) { const { data, ...rest } = r; out.family_logos.push({ ...rest, file: write(data, 'fam-' + String(r.family).replace(/[^a-z0-9]+/gi, '_') + ext(r.type)) }); }
if (has('family_colours')) out.family_colours = db.prepare('SELECT * FROM family_colours').all();

fs.writeFileSync(path.join(OUT, 'showcase.json'), JSON.stringify(out, null, 1));
console.log(`wrote ${OUT}: ${out.roms.length} games, ${out.physical.length} on the shelf, ${out.digital.length} digital, ${(bytes / MB).toFixed(0)} MB (videos ${(videoBytes / MB).toFixed(0)} MB)`);
console.log(`games with a video, background, logo and cover (attract mode needs 10): ${complete}`);
