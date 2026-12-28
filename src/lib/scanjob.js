// Scanning every source, by hand (Sources > Scan all) or on a schedule (Settings > Schedules). Both go through rescanAll, so a scheduled scan
// does exactly what the button does.
import db from '../db.js';
import { scanAll, getAllScanProgress } from './scanner.js';
import { getHashSettings, startHashJob } from './hashjob.js';

const getMeta = (k) => db.prepare('SELECT value FROM meta WHERE key = ?').get(k)?.value ?? null;
const setMeta = (k, v) => {
  if (v === null || v === undefined) db.prepare('DELETE FROM meta WHERE key = ?').run(k);
  else db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
};

/** Scan every enabled source. Unless the admin chose to fingerprint during the scan, the fingerprint job reads the files afterwards. */
export async function rescanAll({ hash = true, enrich = false } = {}) {
  const inline = getHashSettings().mode === 'inline';
  const results = await scanAll({ hash: hash && inline, deferHash: hash && !inline, enrich });
  startHashJob();
  return results;
}

export const SCAN_EVERY = [0, 1, 6, 12, 24, 168];   // hours; 0 = off. From a day up, the scan starts at the chosen time of day.
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOUR = 3600 * 1000;

export function getScanSchedule() {
  const every = Number(getMeta('scan_every_hours') || 0), at = getMeta('scan_at');
  return {
    every_hours: SCAN_EVERY.includes(every) ? every : 0,
    at: HHMM.test(at || '') ? at : '03:00',
    since: getMeta('scan_schedule_since'),   // when the schedule was last changed: nothing earlier counts as a missed run
    last_at: getMeta('scan_last_at'),
    last_added: Number(getMeta('scan_last_added') || 0),
    last_error: getMeta('scan_last_error')
  };
}

export function saveScanSchedule({ every_hours, at } = {}, now = new Date()) {
  const before = getScanSchedule();
  const every = every_hours === undefined ? before.every_hours : Number(every_hours);
  if (!SCAN_EVERY.includes(every)) throw Object.assign(new Error('Choose how often from the list.'), { status: 400 });
  const time = at === undefined ? before.at : String(at);
  if (!HHMM.test(time)) throw Object.assign(new Error('Times are written as HH:MM, for example 01:30.'), { status: 400 });
  setMeta('scan_every_hours', every);
  setMeta('scan_at', time);
  if (every !== before.every_hours || time !== before.at || !before.since) setMeta('scan_schedule_since', now.toISOString());
  return getScanSchedule();
}

/** Is a scheduled scan due? Times of day are this server's clock. A time missed while the server was off is caught up once. */
export function scanDue(s, now = new Date()) {
  if (!s.every_hours) return false;
  const last = s.last_at ? Date.parse(s.last_at) : 0, since = s.since ? Date.parse(s.since) : 0;
  if (s.every_hours < 24) return now.getTime() - Math.max(last, since) >= s.every_hours * HOUR;
  const slot = new Date(now);
  slot.setHours(Number(s.at.slice(0, 2)), Number(s.at.slice(3)), 0, 0);
  if (slot > now) slot.setDate(slot.getDate() - 1);
  if (last < since || !last) return slot.getTime() > since;
  if (last >= slot.getTime()) return false;
  return s.every_hours === 24 || slot.getTime() - last >= 6.5 * 24 * HOUR;   // weekly (the half day allows for a late run and clock changes)
}

let running = false;
const scanning = () => getAllScanProgress().some((p) => p.phase !== 'done');

export function scanScheduleStatus() {
  const s = getScanSchedule(), now = new Date();
  return {
    ...s, running, scanning: scanning(),
    server_time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, server_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  };
}

/** Start the scheduled scan if it is due. While another scan is going, it waits for the next tick. Resolves when the scan has finished. */
export async function runDueScan(now = new Date()) {
  if (running || scanning() || !scanDue(getScanSchedule(), now)) return false;
  running = true;
  const before = getMeta('scan_last_at');
  setMeta('scan_last_at', now.toISOString());
  try {
    const results = await rescanAll({ enrich: true });   // as the Scan all button does
    setMeta('scan_last_added', results.reduce((n, r) => n + (r.added || 0), 0));
    const down = results.filter((r) => r.error).map((r) => `${r.source}: ${r.error}`);
    setMeta('scan_last_error', down.length ? down.join('; ') : null);
    console.log('game-sauce: scheduled scan finished');
  } catch (err) {
    // A scan of one source was started by hand just then: try the whole run again at the next tick.
    if (err.status === 409) setMeta('scan_last_at', before);
    else { setMeta('scan_last_error', err.message); console.error('game-sauce: scheduled scan failed:', err.message); }
  } finally {
    running = false;
  }
  return true;
}

export function startScanScheduler(everyMs = 60_000) {
  const tick = () => { runDueScan().catch(() => {}); };
  setTimeout(tick, 45_000).unref();
  setInterval(tick, everyMs).unref();
}
