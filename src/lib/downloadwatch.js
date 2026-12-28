/**
 * Says whether a ROM download is still being sent. The page starts downloads with a plain link (so the browser writes a large file straight to disk),
 * and a plain link reports nothing back, so the server watches the response instead: the page puts its own random id on the link and asks about it.
 * In memory only, and only for the person who started the download.
 *
 * One download can be several requests. Chrome and Edge fetch a large file over more than one connection, and cancel the first once it
 * reaches the part another is fetching, so how the last request ended says nothing: what counts is which parts of the file have been sent.
 */
const WATCHED = new Map();
const KEEP_MS = 10 * 60 * 1000;   // how long a finished download is still answered for
const VALID = /^[A-Za-z0-9-]{8,64}$/;

const keyOf = (user, id) => `${user ? user.id : ''}:${id}`;

const HEADER_ROOM = 1024;   // more than the response headers take, which the socket counts along with the file

/** The part of the file this response has sent, as { from, to, size } (`to` not included), or null if it sent none of it. */
function sentPart(res, socket, before) {
  if (res.statusCode !== 200 && res.statusCode !== 206) return null;
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(res.getHeader('content-range') || ''));
  const from = range ? Number(range[1]) : 0;
  const length = range ? Number(range[2]) - from + 1 : Number(res.getHeader('content-length'));
  const size = range ? Number(range[3]) : length;
  if (!(size >= 0) || (res.statusCode === 206 && !range)) return null;
  // A cancelled request: go by what the connection carried, leaving room for the headers.
  const sent = res.writableFinished ? length : Math.min(length, Math.max(0, (socket?.bytesWritten || 0) - before - HEADER_ROOM));
  return { from, to: from + sent, size };
}

/** Do these parts, taken together, make up the whole file? */
function whole(parts) {
  let reached = 0;
  for (const p of [...parts].sort((a, b) => a.from - b.from)) {
    if (p.from > reached + HEADER_ROOM) return false;   // the headers allowance can leave a sliver between two parts
    reached = Math.max(reached, p.to);
  }
  return parts.length > 0 && reached >= parts[0].size;
}

/** Follow this response under the id the page chose. A browser that resumes or splits a download sends more requests with the same id. */
export function watchDownload(req, res) {
  const id = String(req.query.track || '');
  if (!VALID.test(id) || req.method !== 'GET') return;
  const key = keyOf(req.user, id);
  const entry = WATCHED.get(key) || { open: 0, parts: [], state: 'running', timer: null };
  clearTimeout(entry.timer);
  entry.open++;
  entry.state = 'running';
  WATCHED.set(key, entry);
  const socket = res.socket, before = socket?.bytesWritten || 0;   // taken now: the response lets go of its socket when it ends
  res.once('close', () => {
    const part = sentPart(res, socket, before);
    if (part) entry.parts.push(part);
    entry.open--;
    if (entry.open > 0) return;
    entry.state = whole(entry.parts) ? 'done' : 'failed';
    entry.timer = setTimeout(() => WATCHED.delete(key), KEEP_MS);
    entry.timer.unref?.();
  });
}

/** 'running', 'done', 'failed', or 'unknown' when no such request has arrived (yet). */
export const downloadState = (user, id) => WATCHED.get(keyOf(user, String(id)))?.state || 'unknown';
