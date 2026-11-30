// One rule for disk space, for every import and for moving the video folder: what is going to be added, plus 10% of it, must be free before it starts,
// and nothing is added that would eat into that 10% while it runs (something else may be filling the drive too).
// When the free space cannot be read, nothing is started: a drive is never filled on a guess.
import fs from 'node:fs';

const MARGIN = 0.1;
export const withMargin = (bytes) => (bytes > 0 ? bytes + Math.ceil(bytes * MARGIN) : 0);

const readFree = (dir) => { try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; } };
let probe = readFree;
/** Tests stand in for the drive. Called with nothing, the real one is back. */
export const setFreeSpaceProbe = (fn = readFree) => { probe = fn; };
export const freeOn = (dir) => probe(dir);

const driveOf = (dir) => { try { return String(fs.statSync(dir).dev); } catch { return dir; } };

/**
 * `wanted`: [{ dir, bytes }], what will be added and where. Each drive is judged on its own.
 * Returns { need_bytes, required_bytes, free_bytes, fits }: for several drives the figures are those of the one that is short, or else the totals with the least free.
 */
export function measureSpace(wanted) {
  const drives = new Map();
  for (const w of wanted) {
    if (!(w.bytes > 0)) continue;
    const id = driveOf(w.dir);
    const d = drives.get(id) || { dir: w.dir, bytes: 0 };
    d.bytes += w.bytes;
    drives.set(id, d);
  }
  const list = [...drives.values()].map((d) => { const free = freeOn(d.dir); const required = withMargin(d.bytes); return { need_bytes: d.bytes, required_bytes: required, free_bytes: free, fits: free !== null && free >= required }; });
  if (!list.length) return { need_bytes: 0, required_bytes: 0, free_bytes: wanted.length ? freeOn(wanted[0].dir) : null, fits: true };
  const short = list.find((d) => !d.fits);
  if (short) return short;
  const sum = (k) => list.reduce((t, d) => t + d[k], 0);
  return { need_bytes: sum('need_bytes'), required_bytes: sum('required_bytes'), free_bytes: Math.min(...list.map((d) => d.free_bytes)), fits: true };
}

/** May `bytes` more be written to `dir`, in a run that planned to add `planned` bytes? What stays free afterwards must be at least 10% of the plan (and of this file). */
export function roomFor(dir, bytes, planned = bytes) {
  if (!(bytes > 0)) return true;
  const free = freeOn(dir);
  return free !== null && free - bytes >= Math.ceil(Math.max(planned, bytes) * MARGIN);
}

export const OUT_OF_ROOM = 'Stopped: adding more would not leave enough free disk space (what is needed, plus 10%). What was already added stays.';
export const NOT_ENOUGH = 'Not enough free disk space. The space needed, plus 10%, must be free before this can start.';
export const outOfRoom = () => Object.assign(new Error(OUT_OF_ROOM), { status: 409, stop: true });
