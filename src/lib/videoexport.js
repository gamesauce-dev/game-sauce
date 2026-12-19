// Settings > Backups > Videos and music: the video folder's files as one zip, for a copy kept somewhere else. Read only: nothing in the folder changes.
// The zip mirrors the folder's own layout (<platform>/videos, <platform>/theme, <platform>/music), so unzipping it into a folder and adding that
// folder in Game Videos or Game Music brings the files back.
import path from 'node:path';
import fs from 'node:fs';
import db from '../db.js';
import { videoRows, resolveVideoPath } from './videostore.js';

const DIR = { video: 'videos', theme: 'theme', music: 'music' };
export const EXPORT_KINDS = Object.keys(DIR);
const slug = (s) => String(s).replace(/[^a-z0-9_-]/gi, '_');
const clean = (s) => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');

/** The files an export would hold: [{ kind, platform, name, file, bytes }]. `platforms` and `kinds` are lists; empty means all. */
export function exportFiles({ platforms = [], kinds = [] } = {}) {
  const wantKind = new Set(kinds.filter((k) => EXPORT_KINDS.includes(k)));
  const wantPlat = new Set(platforms.map(String));
  const used = new Set(), out = [];
  for (const r of videoRows()) {
    if (wantKind.size && !wantKind.has(r.kind)) continue;
    if (wantPlat.size && !wantPlat.has(r.platform)) continue;
    const file = resolveVideoPath(r.path);
    let st; try { st = fs.statSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    const base = clean(path.basename(file));
    let name = `${slug(r.platform)}/${DIR[r.kind]}/${base}`, n = 2;
    while (used.has(name.toLowerCase())) name = `${slug(r.platform)}/${DIR[r.kind]}/${base.replace(/(\.[^.]*)?$/, ` (${n++})$1`)}`;
    used.add(name.toLowerCase());
    out.push({ kind: r.kind, platform: r.platform, name, file, bytes: st.size });
  }
  return out;
}

/** What the screen shows before downloading: the totals for the choice, and every platform that has files (so the picker lists only those). */
export function exportSummary(opts) {
  const all = exportFiles({ kinds: opts.kinds });
  const names = new Map(db.prepare('SELECT slug, name FROM platforms').all().map((p) => [p.slug, p.name]));
  const per = new Map();
  for (const f of all) { const p = per.get(f.platform) || { slug: f.platform, name: names.get(f.platform) || f.platform, files: 0, bytes: 0 }; p.files++; p.bytes += f.bytes; per.set(f.platform, p); }
  const chosen = opts.platforms?.length ? all.filter((f) => opts.platforms.includes(f.platform)) : all;
  const by = (k) => chosen.filter((f) => f.kind === k).length;
  return {
    files: chosen.length, bytes: chosen.reduce((s, f) => s + f.bytes, 0),
    videos: by('video'), theme: by('theme'), music: by('music'),
    platforms: [...per.values()].sort((a, b) => a.name.localeCompare(b.name))
  };
}
