// "Get my PC games": read what the store launchers on this Windows PC already know about your games, for game-sauce's Digital page.
// Read only. Nothing signs in anywhere. Only titles, the store's product ids, play time and last played are passed on: never account
// names, folder paths or files. Each store is read on its own, and one that cannot be read says so rather than looking empty.
//   GOG   : GOG Galaxy's database (also the Xbox list Galaxy holds), copied to a temporary folder and read there.
//   Epic  : the Epic launcher's catalogue cache (newer launcher), or its older catcache.bin.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const programData = () => process.env.PROGRAMDATA || 'C:\\ProgramData';

/** GOG Galaxy. Resolves to { games, problems }. */
export async function readGog({ root = programData() } = {}) {
  const dir = path.join(root, 'GOG.com', 'Galaxy', 'storage');
  if (!fs.existsSync(path.join(dir, 'galaxy-2.0.db'))) return { games: [], problems: ['GOG Galaxy was not found on this PC.'] };
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); }
  catch { return { games: [], problems: [`GOG Galaxy could not be read: it needs Node.js 22.13 or newer, and this PC has ${process.version}.`] }; }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gamesauce-galaxy-'));
  let db;
  try {
    for (const f of ['galaxy-2.0.db', 'galaxy-2.0.db-wal', 'galaxy-2.0.db-shm']) if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(temp, f));
    db = new DatabaseSync(path.join(temp, 'galaxy-2.0.db'));
    const owned = db.prepare('SELECT DISTINCT gameReleaseKey AS k FROM ProductPurchaseDates').all().map((r) => String(r.k));
    const titles = new Map(), dlc = new Set();
    // 'title' is read after 'originalTitle' and so wins: it is the name Galaxy shows
    for (const r of db.prepare("SELECT p.releaseKey AS k, t.type AS t, p.value AS v FROM GamePieces p JOIN GamePieceTypes t ON t.id = p.gamePieceTypeId WHERE t.type IN ('originalTitle', 'title', 'dlcs') ORDER BY t.type").all()) {
      try {
        const v = JSON.parse(r.v);
        if (r.t === 'dlcs') for (const k of v.dlcs || []) dlc.add(String(k));
        else if (v.title) titles.set(String(r.k), String(v.title));
      } catch { /* not the shape expected */ }
    }
    const times = new Map(), last = new Map();
    try { for (const r of db.prepare('SELECT releaseKey AS k, minutesInGame AS m FROM GameTimes').all()) times.set(String(r.k), Number(r.m) || 0); } catch { /* no play times */ }
    try {
      for (const r of db.prepare('SELECT gameReleaseKey AS k, lastPlayedDate AS d FROM LastPlayedDates').all()) {
        const at = Date.parse(String(r.d || '').replace(' ', 'T') + 'Z'); if (at > 0) last.set(String(r.k), Math.floor(at / 1000));
      }
    } catch { /* no dates */ }
    const games = [];
    for (const k of owned) {
      const source = k.startsWith('gog_') ? 'gog' : k.startsWith('xboxone_') ? 'xbox' : null;
      if (source && titles.has(k) && !dlc.has(k)) games.push({ source, id: k, name: titles.get(k), minutes: times.get(k) || 0, last_played: last.get(k) || 0 });
    }
    return { games, problems: [] };
  } catch {
    return { games: [], problems: ['GOG Galaxy could not be read. A newer version of Galaxy may store things differently.'] };
  } finally {
    try { db?.close(); } catch { /* not open */ }
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* left in the temporary folder */ }
  }
}

/** Where the Epic launcher says it keeps its data (Windows registry), if it says. */
function epicFromRegistry() {
  for (const key of ['HKLM\\SOFTWARE\\WOW6432Node\\Epic Games\\EpicGamesLauncher', 'HKLM\\SOFTWARE\\Epic Games\\EpicGamesLauncher', 'HKCU\\SOFTWARE\\Epic Games\\EpicGamesLauncher']) {
    try {
      const m = /^\s+AppDataPath\s+REG_\w+\s+(.+?)\s*$/m.exec(execFileSync('reg', ['query', key, '/v', 'AppDataPath'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
      if (m) return m[1];
    } catch { /* not there */ }
  }
  return null;
}

/** A game of its own, by Epic's categories: not an add-on, an engine or part of another game. */
const epicGame = (i) => i && i.title && !i.mainGameItem && (i.categories || []).some((c) => c.path === 'games');

/** The Epic Games launcher. Returns { games, problems }. */
export function readEpic({ root = programData(), said = epicFromRegistry() } = {}) {
  const data = [said, path.join(root, 'Epic', 'EpicGamesLauncher', 'Data')].find((p) => p && fs.existsSync(p));
  if (!data) return { games: [], problems: ['The Epic Games launcher was not found on this PC.'] };
  const newer = path.join(data, 'cache', 'prod', 'catalog-cache.json'), older = path.join(data, 'Catalog', 'catcache.bin');
  try {
    let items;
    if (fs.existsSync(newer)) items = Object.values(JSON.parse(fs.readFileSync(newer, 'utf8')).items).map((x) => x?.item);
    else if (fs.existsSync(older)) items = JSON.parse(Buffer.from(fs.readFileSync(older, 'utf8'), 'base64').toString('utf8'));
    else return { games: [], problems: ['Epic\'s list of games was not found. Open the Epic Games launcher, sign in, and try again.'] };
    return { games: items.filter(epicGame).map((i) => ({ source: 'epic', id: String(i.id), name: String(i.title) })), problems: [] };
  } catch {
    return { games: [], problems: ['Epic\'s files could not be read. A newer version of the launcher may store things differently.'] };
  }
}

/** Every store this launcher can read. */
export async function readPcGames(options = {}) {
  const parts = [await readGog(options), readEpic(options)];
  return { games: parts.flatMap((p) => p.games), problems: parts.flatMap((p) => p.problems) };
}
