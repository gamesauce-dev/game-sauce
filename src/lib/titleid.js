// When two titles name the same game in Digital and Physical, and the id a Digital game is filed under. Titles in any script count.
//
// Ids are stored (digital_games.app_id, and everything filed beside it), and the rule that made the older ones kept only a to z and 0 to 9. So a
// saved game is always found by its saved name first, never by working its id out again, and no stored id is ever changed.
import crypto from 'node:crypto';

const MAX_SLUG = 120;
const clean = (title) => String(title || '').toLowerCase().normalize('NFKD');

/** The rule ids were first made with. Anything but a to z and 0 to 9 is lost, so it must not be used to compare titles. */
const oldSlug = (title) => clean(title).replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * A title reduced to what tells games apart: no capitals or punctuation, "&" read as "and", and the letters and numbers of every script kept.
 * Accents come off Latin letters only: in other scripts such a mark can make another letter (Cyrillic "й" is not "и"). Empty when the title has
 * no letter or number at all. For a title in plain Latin letters this says exactly what the older ids said.
 */
export function titleIdentity(title) {
  return clean(title)
    .replace(/[A-Z]+/g, ' ')   // only taking signs apart leaves capitals (the trade mark sign turns into "TM"): not part of the name, as before
    .replace(/(?<!(?!\p{Script=Latin})\p{L}[\u0300-\u036f]*)[\u0300-\u036f]+/gu, '')
    .replace(/[\ufe00-\ufe0f]|\udb40[\udd00-\uddef]/g, '')   // marks that only say how a symbol is drawn
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/(^|-)\p{M}+/gu, '$1')   // a mark with no letter to sit on says nothing
    .replace(/-+/g, '-').replace(/^-|-$/g, '')
    .normalize('NFC');
}

/**
 * What a file name or a title is matched on: its letters and numbers run together, in any script. "&" is left out, so for plain Latin letters this is
 * what art import always compared. Empty when there is no letter or number, and an empty key must never match anything.
 */
export const matchKey = (text) => titleIdentity(String(text || '').replace(/&/g, ' ')).replace(/-/g, '');

/** An id no title shares: what the old rule can still read, "~" (which it never wrote), and a fingerprint of the whole title. */
function fingerprinted(title) {
  const print = crypto.createHash('sha256').update(titleIdentity(title)).digest('hex').slice(0, 12);
  return `${oldSlug(title).slice(0, 100)}~${print}`;
}

/**
 * A new game's id inside its store, before the console is added. The same title always gives the same id, whoever adds it (looked-up details and
 * covers are shared by it). Where the old rule loses nothing it is the id that rule gave. Empty when there is nothing to name a game by.
 */
export function appIdFor(title) {
  const full = titleIdentity(title);
  if (!full) return '';
  return full === oldSlug(title) && full.length <= MAX_SLUG ? full : fingerprinted(title);
}

/**
 * Was this saved game filed under this id only because the old rule could not read what sets its name apart from the title? Then it is another
 * game. When it is not, the saved game's name has changed since its id was made (a renamed disc's counterpart), and the id still speaks for it.
 */
export function anotherGameAt(row, id, title) {
  return !id.includes('~') && titleIdentity(row.name) !== titleIdentity(title) && oldSlug(row.name).slice(0, MAX_SLUG) === oldSlug(title).slice(0, MAX_SLUG);
}

/** The saved game of this console whose name is the title (rows: { app_id, name, platform }). With several, the one at the title's own id. */
export function savedByName(rows, title, platform) {
  const want = titleIdentity(title), usual = `${appIdFor(title)}-${platform}`;
  const same = rows.filter((r) => r.platform === platform && titleIdentity(r.name) === want);
  return same.find((r) => r.app_id === usual) || same[0] || null;
}

/** An id for a game that is not saved yet, past any that is taken. */
export function freeAppId(title, platform, taken) {
  const usual = `${appIdFor(title)}-${platform}`;
  if (!taken(usual)) return usual;
  const long = fingerprinted(title);
  let id = `${long}-${platform}`;
  for (let n = 2; taken(id); n++) id = `${long}.${n}-${platform}`;
  return id;
}

/**
 * Which saved game of a store a title on a console means: { row } when it is saved already, else { row: null, appId } to file it under.
 * rows: every saved game of that store for this person.
 */
export function placeTitle(rows, title, platform) {
  const named = savedByName(rows, title, platform);
  if (named) return { row: named, appId: named.app_id };
  const at = new Map(rows.map((r) => [r.app_id, r]));
  const usual = `${appIdFor(title)}-${platform}`, there = at.get(usual);
  if (there && !anotherGameAt(there, usual, title)) return { row: there, appId: usual };
  const appId = freeAppId(title, platform, (id) => at.has(id) && anotherGameAt(at.get(id), id, title));
  return { row: at.get(appId) || null, appId };
}

/** A title without its ™, ® and © signs, which stores put in names and the cover providers do not have. "FIFA™23" keeps its two words apart. */
export const withoutMarks = (title) => String(title ?? '')
  .replace(/(?<=[\p{L}\p{N}])(?:[\u2122\u00ae\u00a9\u2120]|\((?:TM|tm|R)\))(?=[\p{L}\p{N}])/gu, ' ')
  .replace(/[\u2122\u00ae\u00a9\u2120]|\((?:TM|tm|R)\)/g, '')
  .replace(/\s+/g, ' ').trim();

/* What a store adds to the end of a title to say which machine it is for: "FIFA 22 Xbox Series X|S", "Forza for Windows 10", "Ori (Win)".
   "Xbox 360 Edition" is not here: that is part of those games' names. */
const MACHINE = String.raw`(?:an\s+xbox\s+one\s+x\s+enhanced(?:\s+experience)?|xbox\s+series\s*x(?:\s*[|/&]\s*s)?|xbox\s+one(?:\s+edition)?|windows(?:\s*10)?(?:\s+edition)?|win\s*10|pc(?:\s+edition)?)`;
const MACHINE_END = new RegExp(String.raw`(?:\s*[([](?:for\s+)?(?:${MACHINE}|win)[)\]]|(?:\s*[-\u2013\u2014:|,]\s*|\s+)(?:for\s+)?${MACHINE})\s*$`, 'i');

/** The title without those endings (or the title itself when nothing else would be left). */
export function withoutMachine(title) {
  let t = String(title ?? '');
  for (let cut = t.replace(MACHINE_END, ''); cut !== t && cut.trim(); cut = t.replace(MACHINE_END, '')) t = cut.trim();
  return t;
}

/** The console a title's ending names: 'xsx', 'xone', 'pc', or null when it names none. */
export function machineNamed(title) {
  const t = String(title ?? ''), said = t.slice(withoutMachine(t).length).toLowerCase();
  return /series/.test(said) ? 'xsx' : /xbox\s+one/.test(said) ? 'xone' : /win|pc/.test(said) ? 'pc' : null;
}
