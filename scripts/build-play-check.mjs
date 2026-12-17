#!/usr/bin/env node
// Builds the "play check" download for Windows: the play check window with its own Node.js, in one zip. The person who downloads it
// installs nothing: unzip, double-click "Start play check.bat". The first start downloads the test browser (it is too big to include).
//
//   node scripts/build-play-check.mjs             (after npm ci: the test tools are copied from node_modules)
//   --out <folder>      where to put the result (default ./dist)
//   --version <x.y.z>   the version in the file name (default: package.json)
//   --node <node.exe>   use this Node.js instead of downloading the official one;  --stage-only  stop after the folder is built (no zip)
//   --smoke             start the finished folder once to prove the window answers and the test tools load
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const die = (m) => { console.error('\nbuild-play-check: ' + m + '\n'); process.exit(1); };
const log = (m) => console.log('• ' + m);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const version = (opt('--version') || JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version).replace(/^v/, '');
// Not "...-windows-x64.zip": that name is the app's own download, which the package manifests and people look for.
const name = `game-sauce-play-check-v${version}-windows`;
const out = path.resolve(opt('--out') || path.join(root, 'dist'));
const stage = path.join(out, name);
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'runtime'), { recursive: true });

// 1. Node.js: the one given, or the official Windows build, checked against the checksums nodejs.org publishes.
const nodeExe = path.join(stage, 'runtime', 'node.exe');
if (opt('--node')) fs.copyFileSync(opt('--node'), nodeExe);
else {
  const major = process.versions.node.split('.')[0];
  const index = await (await fetch('https://nodejs.org/dist/index.json')).json();
  const nodeVersion = index.find((r) => r.version.startsWith(`v${major}.`))?.version;
  if (!nodeVersion) die(`no Node.js ${major} release found`);
  const base = `https://nodejs.org/dist/${nodeVersion}`;
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const want = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] === 'win-x64/node.exe')?.[0];
  const res = await fetch(`${base}/win-x64/node.exe`);
  if (!want || !res.ok) die(`could not download Node.js ${nodeVersion} for Windows`);
  const exe = Buffer.from(await res.arrayBuffer());
  if (sha256(exe) !== want) die('Node.js does not match its published checksum');
  fs.writeFileSync(nodeExe, exe);
  const licence = await fetch(`https://raw.githubusercontent.com/nodejs/node/${nodeVersion}/LICENSE`);
  if (!licence.ok) die('could not download the Node.js licence');
  fs.writeFileSync(path.join(stage, 'runtime', 'NODE-LICENSE.txt'), await licence.text());
  log(`Node.js ${nodeVersion}, checksum matches nodejs.org`);
}

// 2. The play check itself, in the same layout as the repository (its files find each other by relative path), and the test tools.
const app = path.join(stage, 'app');
for (const f of ['scripts/check-play-gui.mjs', 'scripts/check-play-gui/index.html', 'scripts/lib/check-play-core.mjs', 'src/lib/playcheck.js', 'LICENSE']) {
  fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true });
  fs.copyFileSync(path.join(root, f), path.join(app, f));
}
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'game-sauce-play-check', version, private: true, type: 'module' }, null, 2) + '\n');
for (const m of ['playwright', 'playwright-core']) {
  const from = path.join(root, 'node_modules', m);
  if (!fs.existsSync(from)) die(`${m} is not installed: run npm ci first`);
  fs.cpSync(from, path.join(app, 'node_modules', m), { recursive: true });
}

// 3. The start file and a short read-me.
const put = (file, lines) => fs.writeFileSync(path.join(stage, file), lines.join('\r\n') + '\r\n');
put('Start play check.bat', [
  '@echo off',
  'rem The folder is the working folder, so results are kept here in "play-check".',
  'cd /d "%~dp0"',
  'echo Checking the test browser. The first time it is downloaded (a few hundred MB), which can take a few minutes.',
  'runtime\\node.exe app\\node_modules\\playwright\\cli.js install chromium',
  'if errorlevel 1 (',
  '  echo.',
  '  echo Could not download the test browser. Check your internet connection and read the message above.',
  '  pause',
  '  exit /b 1',
  ')',
  'runtime\\node.exe app\\scripts\\check-play-gui.mjs %*',
  'if errorlevel 1 pause',
]);
put('READ ME FIRST.txt', [
  `game-sauce play check ${version}`,
  '',
  'It finds which of the games on your game-sauce server really start in the browser.',
  '',
  'TO START:  unzip the whole folder, then double-click "Start play check.bat".',
  'A page opens in your browser. Sign in with your server address and an admin account.',
  '',
  'Nothing needs installing: Node.js is included (runtime folder). The first start downloads a test browser.',
  'Windows may say "Windows protected your PC" (the file is new to it): choose "More info", then "Run anyway".',
  'Keep the black window open while you use the page; closing it stops the check.',
  '',
  'Your results are kept in the "play-check" folder here. To move to a newer version, copy that folder across.',
  '',
  'Guide: https://github.com/gamesauce-dev/game-sauce/blob/main/docs/PLAY-CHECK.md',
]);

if (args.includes('--smoke')) {
  const probe = spawnSync(nodeExe, ['-e', "import('playwright').then((m) => { if (!m.chromium) process.exit(2); })"], { cwd: app, encoding: 'utf8' });
  if (probe.status !== 0) die('the test tools do not load from the finished folder:\n' + (probe.stderr || probe.stdout));
  const port = 18000 + Math.floor(Math.random() * 1000);
  const child = spawn(nodeExe, ['app/scripts/check-play-gui.mjs', '--port', String(port), '--out', path.join(out, '.smoke'), '--no-open'], { cwd: stage, stdio: 'ignore' });
  let ok = false;
  for (let i = 0; i < 60 && !ok; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { ok = (await (await fetch(`http://127.0.0.1:${port}/`)).text()).includes('Play check'); } catch { /* not up yet */ }
  }
  child.kill();
  fs.rmSync(path.join(out, '.smoke'), { recursive: true, force: true });
  if (!ok) die('the finished folder did not serve the window');
  log('smoke test passed: the window starts');
}
if (args.includes('--stage-only')) { log(`staged in ${stage}`); process.exit(0); }

// 4. Pack it. Windows' own tar writes .zip; a Git-for-Windows tar earlier on the PATH cannot.
if (process.platform !== 'win32') die('the zip is made on Windows (use --stage-only elsewhere)');
const file = path.join(out, `${name}.zip`);
fs.rmSync(file, { force: true });
const r = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', file, '-C', out, name], { stdio: 'inherit' });
if (r.status !== 0) die('could not make the zip');
log(`${path.basename(file)}  (${(fs.statSync(file).size / 1048576).toFixed(1)} MB)`);
