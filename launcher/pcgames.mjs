// "Get my PC games": read what the store launchers on this Windows PC already know about your games, for game-sauce's Digital page.
// Read only. Nothing signs in anywhere. Only titles, the store's product ids, play time, last played and which games are installed are passed
// on: never account names, folder paths or files. Each store is read on its own, and one that cannot be read says so rather than looking empty.
//   GOG   : GOG Galaxy's database (also the Xbox list Galaxy holds), copied to a temporary folder and read there.
//   Epic  : the Epic launcher's catalogue cache (newer launcher), or its older catcache.bin.
//   Own   : games from no store, added by name in the launcher's setup window ("myGames" in launcher.json). The program's path stays here.

import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';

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

/* ───────────── what is installed, and starting it ───────────── */

/** `reg query`'s text, or null when the key is not there. */
const regQuery = (args) => { try { return execFileSync('reg', ['query', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
const regValue = (block, name) => new RegExp(`^\\s+${name}\\s+REG_\\w+\\s+(.+?)\\s*$`, 'mi').exec(block)?.[1] || null;

/** GOG games on this PC, from the list GOG's installers keep in the registry. Null when GOG is not here at all. */
export function installedGog({ query = regQuery, root = programData() } = {}) {
  const all = query(['HKLM\\SOFTWARE\\GOG.com\\Games', '/s', '/reg:32']);
  if (all === null) return fs.existsSync(path.join(root, 'GOG.com', 'Galaxy', 'storage')) ? [] : null;
  const games = [];
  for (const block of all.split(/\r?\n(?=HKEY_)/)) {
    const id = regValue(block, 'gameID'), dir = regValue(block, 'path');
    if (id && /^\d{1,20}$/.test(id) && dir && fs.existsSync(dir)) games.push({ source: 'gog', id: `gog_${id}`, productId: id, dir });
  }
  return games;
}

const EPIC_PART = /^[\w.-]{1,120}$/;
const epicEntry = (e, dir, complete) => e && [e.ns, e.item, e.app].every((v) => typeof v === 'string' && EPIC_PART.test(v)) && dir && fs.existsSync(dir) && complete !== false
  ? { source: 'epic', id: e.item, namespace: e.ns, app: e.app, dir } : null;

/** Epic games on this PC: installations.jsonl (newer launcher), or the Manifests folder (older one). Null when neither can be read. */
export function installedEpic({ root = programData(), said = epicFromRegistry() } = {}) {
  const data = [said, path.join(root, 'Epic', 'EpicGamesLauncher', 'Data')].find((p) => p && fs.existsSync(p));
  if (!data) return null;
  const found = new Map(), add = (g) => { if (g) found.set(g.id, g); };
  const newer = path.join(data, 'installations.jsonl'), older = path.join(data, 'Manifests');
  try {
    if (fs.existsSync(newer)) {
      const walk = (v) => {
        if (!v || typeof v !== 'object') return;
        if (typeof v.itemId === 'string') add(epicEntry({ ns: v.namespace, item: v.itemId, app: v.artifactId }, v.dir, v.complete));
        else Object.values(v).forEach(walk);
      };
      for (const line of fs.readFileSync(newer, 'utf8').split(/\r?\n/).filter(Boolean)) walk(JSON.parse(line));
    } else if (fs.existsSync(older)) {
      for (const f of fs.readdirSync(older).filter((n) => n.endsWith('.item'))) {
        try {
          const m = JSON.parse(fs.readFileSync(path.join(older, f), 'utf8'));
          add(epicEntry({ ns: m.CatalogNamespace, item: m.CatalogItemId, app: m.AppName }, m.InstallLocation, !m.bIsIncompleteInstall));
        } catch { /* one unreadable file does not hide the others */ }
      }
    } else return null;
  } catch { return null; }
  return [...found.values()];
}

/** Where Steam is installed on this computer. Null where it is not looked for (only Windows and Mac are). */
function steamFolder({ platform = process.platform, query = regQuery } = {}) {
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Steam');
  if (platform !== 'win32') return null;
  for (const [key, name] of [['HKCU\\Software\\Valve\\Steam', 'SteamPath'], ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath']]) {
    const found = regValue(query([key, '/v', name]) || '', name);
    if (found) return found;
  }
  return path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam');
}

/**
 * Steam games on this computer: one appmanifest_<id>.acf per game, in Steam's own folder and each extra library folder.
 * Empty when Steam is not here; null when it cannot be read, so the server keeps what it had.
 */
export function installedSteam({ steamRoot, ...options } = {}) {
  const root = steamRoot === undefined ? steamFolder(options) : steamRoot;
  if (!root) return null;
  try {
    if (!fs.existsSync(path.join(root, 'steamapps'))) return [];
    const libraries = new Set([path.resolve(root)]);
    const list = path.join(root, 'steamapps', 'libraryfolders.vdf');
    if (fs.existsSync(list)) for (const m of fs.readFileSync(list, 'utf8').matchAll(/"path"\s+"((?:\\.|[^"\\])*)"/g)) libraries.add(path.resolve(m[1].replace(/\\(.)/g, '$1')));
    const found = new Set();
    for (const library of libraries) {
      const apps = path.join(library, 'steamapps');
      if (!fs.existsSync(apps)) continue;   // a library on a drive that is not plugged in
      for (const name of fs.readdirSync(apps).filter((n) => /^appmanifest_\d+\.acf$/.test(n))) {
        try {
          const text = fs.readFileSync(path.join(apps, name), 'utf8');
          const id = /"appid"\s+"(\d{1,10})"/.exec(text)?.[1], state = Number(/"StateFlags"\s+"(\d+)"/.exec(text)?.[1]);
          if (id && (state & 4)) found.add(id);   // 4 = fully installed
        } catch { /* one unreadable file does not hide the others */ }
      }
    }
    return [...found].map((id) => ({ source: 'steam', id }));
  } catch { return null; }
}

/** { installed, read }: what is on this PC, and which stores could be read (the server forgets old entries only for those). */
export function readInstalled(options = {}) {
  const parts = { gog: installedGog(options), epic: installedEpic(options), steam: installedSteam(options) };
  return { installed: Object.values(parts).flatMap((p) => p || []).map(({ source, id }) => ({ source, id })), read: Object.keys(parts).filter((k) => parts[k]) };
}

/** The program and arguments that start one installed game. Null when it is not installed here; throws when the store's program is missing. */
export function startCommand(source, id, { query = regQuery, ...options } = {}) {
  const game = (source === 'gog' ? installedGog({ query, ...options }) : installedEpic(options))?.find((g) => g.id === id);
  if (!game) return null;
  if (source === 'epic') {
    const url = `com.epicgames.launcher://apps/${game.namespace}%3A${game.id}%3A${game.app}?action=launch&silent=true`;
    return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], watch: { folder: game.dir } };
  }
  const paths = query(['HKLM\\SOFTWARE\\GOG.com\\GalaxyClient\\paths', '/reg:32']);
  const client = paths && regValue(paths, 'client');
  const exe = client && path.join(client, 'GalaxyClient.exe');
  if (!exe || !fs.existsSync(exe)) throw new Error('GOG Galaxy was not found on this PC.');
  // Galaxy reads its command line as GOG writes it, with the quotes inside /path=, so it is passed exactly so.
  return { command: exe, args: ['/command=runGame', `/gameId=${game.productId}`, `/path="${game.dir.replace(/"/g, '')}"`], options: { argv0: `"${exe}"`, windowsVerbatimArguments: true }, watch: { folder: game.dir } };
}

/* ───────────── your own games (from no store) ───────────── */

/** The same name gives the same id, so a game added on two PCs is one game in game-sauce, and each PC can start its own copy. */
export const ownId = (name) => 'own_' + crypto.createHash('sha1').update(String(name).normalize('NFC').trim().toLowerCase()).digest('hex').slice(0, 16);

const ownList = (cfg) => (Array.isArray(cfg?.myGames) ? cfg.myGames : [])
  .map((g, i) => ({ g, position: i + 1 }))   // its place in the setup window's list, counted before anything is left out
  .filter(({ g }) => g && typeof g.name === 'string' && g.name.trim() && typeof g.command === 'string' && g.command.trim())
  .map(({ g, position }) => ({ id: ownId(g.name), name: g.name.trim(), command: g.command.trim(), args: Array.isArray(g.args) ? g.args.filter((a) => typeof a === 'string') : [], position }));

/** { games, installed } for the games added by hand: all are listed, and those whose program is still there count as installed. */
export function readOwn(cfg, { exists = (p) => fs.existsSync(p) } = {}) {
  const list = ownList(cfg);
  return { games: list.map((g) => ({ source: 'own', id: g.id, name: g.name, position: g.position })), installed: list.filter((g) => exists(g.command)).map((g) => ({ source: 'own', id: g.id })) };
}

/** How to start one of your own games: only ever what this PC's own settings say. Null when it is not listed; throws when its program is gone. */
export function ownStartCommand(cfg, id, { platform = process.platform, exists = (p) => fs.existsSync(p) } = {}) {
  const game = ownList(cfg).find((g) => g.id === id);
  if (!game) return null;
  if (!exists(game.command)) throw new Error(`The program for ${game.name} was not found. Choose it again in the launcher's setup window.`);
  const cwd = path.dirname(game.command);
  // What to bring to the front once it starts: a program's own folder, or the folder of the program a shortcut points at.
  const watch = /\.exe$/i.test(game.command) ? { folder: path.win32.dirname(game.command) } : /\.lnk$/i.test(game.command) ? { shortcut: game.command } : undefined;
  if (platform === 'darwin' && /\.app\/?$/i.test(game.command)) return { command: 'open', args: [game.command, ...(game.args.length ? ['--args', ...game.args] : [])] };
  // Windows: Explorer opens it as a double-click would, so shortcuts work and a game that needs administrator rights can ask for them.
  // It cannot pass arguments on, so a program with arguments is started directly. The quotes keep a comma in the path from splitting it.
  if (platform === 'win32' && !(game.args.length && /\.exe$/i.test(game.command))) return { command: 'explorer.exe', args: [`"${game.command}"`], options: { windowsVerbatimArguments: true }, watch };
  return { command: game.command, args: game.args, options: { cwd }, watch: platform === 'win32' ? watch : undefined };
}

/** Watch for the started game's window and bring it forward (focus.ps1, which says what it did). Windows only; never fails a launch. */
export function bringForward({ folder, shortcut }, log = () => {}) {
  const script = fileURLToPath(new URL('./focus.ps1', import.meta.url));
  return new Promise((done) => {
    let child, text = '';
    try {
      // Not detached: the launcher stays (hidden) until the watch ends, so no console window is ever shown.
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...(shortcut ? ['-Shortcut', shortcut] : ['-Folder', folder])], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) { log(`Could not watch for the game's window: ${e.message}`); return done(); }
    child.stdout.on('data', (d) => { text += d; const lines = text.split(/\r?\n/); text = lines.pop(); for (const l of lines) if (l.trim()) log(l.trim()); });
    child.once('error', (e) => { log(`Could not watch for the game's window: ${e.message}`); done(); });
    child.once('close', done);
  });
}

/** Run a start command and leave it running. */
export function startGame(cmd, { platform = process.platform, spawner = spawn } = {}) {
  const { command, args, options } = cmd;
  return new Promise((ok, no) => {
    const child = spawner(command, args, { detached: true, stdio: 'ignore', ...options });
    child.once('error', no);
    child.once('spawn', () => { child.unref(); ok(); });
    // Windows refuses to start a program that needs administrator rights this way, and reports it as EACCES.
  }).catch((e) => { if (platform !== 'win32' || e.code !== 'EACCES') throw e; return startAsking(cmd, spawner); });
}

/** One argument as a Windows program reads it back from its command line. */
const winArg = (a) => (a && !/[\s"]/.test(a) ? a : `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`);

/** Start it as a double-click would, so Windows can ask for permission. The path and arguments travel as environment variables, never as script. */
function startAsking({ command, args, options }, spawner) {
  const script = "$p = @{ FilePath = $env:GS_PROGRAM; WorkingDirectory = $env:GS_FOLDER }; if ($env:GS_ARGS) { $p.ArgumentList = $env:GS_ARGS }; try { Start-Process @p -ErrorAction Stop } catch { exit 1 }";
  const env = { ...process.env, GS_PROGRAM: command, GS_FOLDER: options?.cwd || path.win32.dirname(command), GS_ARGS: args.map(winArg).join(' ') };
  return new Promise((ok, no) => {
    const child = spawner('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore', env });
    child.once('error', no);
    child.once('close', (code) => (code === 0 ? ok() : no(new Error('Windows did not allow it to start. It may need administrator rights: answer Yes when Windows asks.'))));
  });
}

/** Every store this launcher can read. */
export async function readPcGames(options = {}) {
  const parts = [await readGog(options), readEpic(options)];
  return { games: parts.flatMap((p) => p.games), problems: parts.flatMap((p) => p.problems) };
}
