// A game's title boiled down to what its video is kept under: lower case, no (region) or [tag] text, only letters and digits. On its own so that
// anything can use it, the visibility rule included, without loading the video services.
import { titleIdentity } from './titleid.js';

const BRACKETS = /\([^)]*\)|\[[^\]]*\]/g;
const OTHER_SCRIPT = /(?!\p{Script=Latin}|\p{Script=Common})[\p{L}\p{N}]/u;

/** The rule videos were first kept under: anything but a to z and 0 to 9 separates words. Keys already stored were made with it. */
export const oldTitleKey = (title) => String(title || '').toLowerCase().replace(BRACKETS, ' ').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The key for a title. A title in Latin letters keeps the key it always had. One with letters or numbers of another script, or that the old rule
 * reads nothing of, keeps them all, so different titles never share a video.
 */
export function titleKey(title) {
  const old = oldTitleKey(title);
  const text = String(title || '').normalize('NFKC').replace(BRACKETS, ' ');
  if (old && !OTHER_SCRIPT.test(text)) return old;
  return titleIdentity(text).replace(/-/g, ' ');
}
