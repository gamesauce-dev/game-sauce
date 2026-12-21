/**
 * Says whether a ROM download is still being sent. The page starts downloads with a plain link (so the browser writes a large file straight to disk),
 * and a plain link reports nothing back, so the server watches the response instead: the page puts its own random id on the link and asks about it.
 * In memory only, and only for the person who started the download.
 */
const WATCHED = new Map();
const KEEP_MS = 10 * 60 * 1000;   // how long a finished download is still answered for
const VALID = /^[A-Za-z0-9-]{8,64}$/;

const keyOf = (user, id) => `${user ? user.id : ''}:${id}`;

/** Follow this response under the id the page chose. A browser that resumes or splits a download sends more requests with the same id. */
export function watchDownload(req, res) {
  const id = String(req.query.track || '');
  if (!VALID.test(id) || req.method !== 'GET') return;
  const key = keyOf(req.user, id);
  const entry = WATCHED.get(key) || { open: 0, state: 'running', timer: null };
  clearTimeout(entry.timer);
  entry.open++;
  entry.state = 'running';
  WATCHED.set(key, entry);
  res.once('close', () => {
    entry.open--;
    if (entry.open > 0) return;
    entry.state = res.writableFinished && res.statusCode < 400 ? 'done' : 'failed';
    entry.timer = setTimeout(() => WATCHED.delete(key), KEEP_MS);
    entry.timer.unref?.();
  });
}

/** 'running', 'done', 'failed', or 'unknown' when no such request has arrived (yet). */
export const downloadState = (user, id) => WATCHED.get(keyOf(user, String(id)))?.state || 'unknown';
