// Tools > Add My Games: one CSV can carry a "Library" column (Digital or Physical) that says which list each game goes in.
// splitByLibrary() reads the file, and gives back one CSV for each list (the Library column is taken out; every other column is kept as it is), ready to send to the two importers.

import { t } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/** One "Line 4: why" of an import's problems, in the chosen language. A problem may carry a second sentence (why), translated on its own. */
export function importLine({ line, reason, why }) {
  return t('Line {line}: {reason}', { line, reason: why ? `${t(reason)} ${t(why)}` : t(reason) });
}

/** A foldable list for the preview; open when it is something to check before importing. */
function section(title, rows, total, open) {
  if (!total) return '';
  const more = total > rows.length ? `<li>${esc(t('…and {count} more.', { count: (total - rows.length).toLocaleString() }))}</li>` : '';
  return `<details class="imp-sec"${open ? ' open' : ''}><summary>${esc(title)}</summary><ul>${rows.map((r) => `<li>${r}</li>`).join('')}${more}</ul></details>`;
}

/**
 * The checks under an import's summary line: which columns were read, every row with a problem, every saved value the file disagrees with, and
 * everything that would be removed. r: what the import route answered. platformName: how to write a platform.
 */
export function importReport(r, platformName = (s) => s) {
  const num = (v) => Number(v || 0).toLocaleString();
  const parts = [];
  if (r.columns) parts.push(`<div class="imp-cols">${esc(t('Columns read: {list}.', { list: r.columns.map((x) => x.column).join(', ') }))}${r.ignored?.length ? ` <b>${esc(t('Columns ignored (nothing is taken from them): {list}.', { list: r.ignored.join(', ') }))}</b>` : ''}</div>`);
  parts.push(section(t('Rows with something to check: {count}', { count: num(r.problems_total) }), (r.problems || []).map((p) => esc(importLine(p))), r.problems_total, !r.applied));
  const diffTitle = r.overwrite
    ? t(r.applied ? 'Saved values replaced by the file: {count}' : 'Saved values that will be replaced by the file: {count}', { count: num(r.changes_total) })
    : t('Saved values that differ from the file (yours are kept): {count}', { count: num(r.changes_total) });
  parts.push(section(diffTitle, (r.changes || []).map((x) => esc(t('Line {line}, {game}, {field}: saved “{from}”, file “{to}”.', { line: x.line, game: x.dlc ? `${x.title} (${x.dlc})` : x.title, field: t(x.field), from: x.from, to: x.to }))), r.changes_total, !r.applied));
  parts.push(section(t('Added as new copies because more than one of your copies could match: {count}', { count: num(r.ambiguous_total) }), (r.ambiguous || []).map((x) => esc(t('Line {line}: {reason}', { line: x.line, reason: x.title }))), r.ambiguous_total, !r.applied));
  parts.push(section(t(r.applied ? 'Removed: {count}.' : 'Would be removed: {count}.', { count: num(r.removals_total) }), (r.removals || []).map((x) => {
    const holds = x.holds?.length ? ` <b>${esc(t('Also deletes: {list}.', { list: x.holds.map((h) => t(h)).join(', ') }))}</b>` : '';
    return `<span translate="no">${esc(x.title)}</span> (${esc(platformName(x.platform))}${x.detail ? `, ${esc(x.detail)}` : ''})${holds}`;
  }), r.removals_total, !r.applied));
  return parts.join('');
}

/** Minimal RFC-4180 CSV reader (quotes, doubled quotes, CRLF, BOM): the same reading the server does. */
export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const cell = (v) => (/[",\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

/** An importer numbers the rows of the part it was sent: put the line numbers of the person's own file back into its answer. */
export function ownLines(r, lines) {
  const own = (n) => lines[n - 2] ?? n;
  for (const list of [r.problems, r.changes, r.ambiguous]) for (const x of list || []) {
    x.line = own(x.line);
    if (x.reason) x.reason = x.reason.replace(/from line (\d+), which is about the same thing: line (\d+) was used\./, (all, a, b) => `from line ${own(Number(a))}, which is about the same thing: line ${own(Number(b))} was used.`);
  }
  if (r.dates) for (const k of ['dmy_lines', 'mdy_lines']) r.dates[k] = (r.dates[k] || []).map(own);
  return r;
}

/**
 * @param {string} text the CSV
 * @param {'digital'|'physical'} fallback where a game with no Library value goes (and where all of them go when there is no Library column)
 * lines: for each list, the line of the person's own file that each of its rows came from (see ownLines).
 * @returns {{ hasColumn: boolean, digital: string|null, physical: string|null, counts: {digital:number, physical:number}, problems: {line:number, reason:string}[], lines: {digital:number[], physical:number[]} }}
 */
export function splitByLibrary(text, fallback = 'digital') {
  const rows = parseCsv(text);
  const out = { hasColumn: false, digital: null, physical: null, counts: { digital: 0, physical: 0 }, problems: [], lines: { digital: [], physical: [] } };
  if (!rows.length) return out;
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const li = head.indexOf('library');
  if (li < 0) return out;
  out.hasColumn = true;
  const keep = head.map((_, i) => i).filter((i) => i !== li);
  const parts = { digital: [keep.map((i) => rows[0][i])], physical: [keep.map((i) => rows[0][i])] };
  rows.slice(1).forEach((r, k) => {
    const v = String(r[li] ?? '').trim().toLowerCase();
    const to = v === '' ? fallback : /^(d|dig|digital)$/.test(v) ? 'digital' : /^(p|phys|physical)$/.test(v) ? 'physical' : null;
    if (!to) { out.problems.push({ line: k + 2, reason: `Library must be Digital or Physical (this says "${String(r[li]).trim().slice(0, 30)}")` }); return; }
    parts[to].push(keep.map((i) => r[i] ?? ''));
    out.counts[to]++;
    out.lines[to].push(k + 2);
  });
  for (const lib of ['digital', 'physical']) if (parts[lib].length > 1) out[lib] = toCsv(parts[lib]);
  return out;
}
