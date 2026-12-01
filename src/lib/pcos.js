// A PC game is for one or more of these. Stored as the words, "Windows; Linux", always in this order.
export const OPERATING_SYSTEMS = ['Windows', 'Mac', 'Linux'];

const SPELLINGS = { windows: 'Windows', win: 'Windows', pcwindows: 'Windows', windowspc: 'Windows', mac: 'Mac', macos: 'Mac', macosx: 'Mac', osx: 'Mac', applemac: 'Mac', linux: 'Linux', steamos: 'Linux' };
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/^(microsoft|apple(?=macos))/, '');

/** The operating system a word means, or null. */
export const knownOs = (word) => SPELLINGS[squash(word)] || null;

/** "Windows; Mac" (or with , / or &), or a list, as { systems: [known ones in order], unknown: [anything else] }. */
export function readOs(value) {
  const parts = (Array.isArray(value) ? value : String(value ?? '').split(/[;,/&+]| and /i)).map((x) => String(x).trim()).filter(Boolean);
  const found = new Set(), unknown = [];
  for (const p of parts) { const os = knownOs(p); if (os) found.add(os); else unknown.push(p.slice(0, 40)); }
  return { systems: OPERATING_SYSTEMS.filter((o) => found.has(o)), unknown };
}
export const osText = (value) => readOs(value).systems.join('; ') || null;
