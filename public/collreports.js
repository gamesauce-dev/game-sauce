// Tools > Collection Reports: five views of the signed-in person's own Physical shelf and Hardware list (src/lib/collectionreports.js), on screen, as a CSV, or printed.
import { t } from './i18n.js';
import { saveFile } from './savefile.js';
import { loadLocale, showDate, money, conditionText } from './collect.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (v) => Number(v || 0).toLocaleString();
const own = (v) => `<span translate="no">${esc(v)}</span>`;   // the person's own words: never translated

const LIST = [
  ['insurance', 'Insurance and high-value items', 'Copies valued at or above an amount you choose, with the totals.'],
  ['completeness', 'Completeness and upgrades', 'Loose and incomplete copies, and what each is missing.'],
  ['storage', 'Storage and platforms', 'How many games are in each place, on which platforms.'],
  ['duplicates', 'Duplicates', 'Games you own more than once on a platform, side by side.'],
  ['hardware', 'Hardware', 'What your consoles, controllers and other equipment cost and are worth.']
];
const state = { report: 'insurance', threshold: '100', currency: '', platform: '', token: 0 };
let ctx = null;

const query = () => {
  const p = new URLSearchParams();
  if (state.report === 'insurance') { p.set('threshold', state.threshold); if (state.currency) p.set('currency', state.currency); }
  if (state.report === 'completeness' && state.platform) p.set('platform', state.platform);
  const q = p.toString();
  return q ? `?${q}` : '';
};

export async function renderCollectionReports(context, host) {
  if (!host) return;
  ctx = context;
  if (!host.dataset.ready) {
    host.dataset.ready = '1';
    host.innerHTML = `<div class="cr-tabs" role="tablist">${LIST.map(([id, name, what]) => `<button type="button" class="cr-tab" role="tab" data-cr="${id}"><b>${name}</b><small>${what}</small></button>`).join('')}</div>
      <div id="cr-controls" class="cr-controls"></div>
      <div id="cr-out" aria-live="polite"></div>`;
    host.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-cr]');
      if (tab) { state.report = tab.dataset.cr; draw(); return; }
      if (e.target.closest('[data-cr-csv]')) { saveFile(`/api/physical/reports/${state.report}/csv${query()}`); return; }
      if (e.target.closest('[data-cr-print]')) printReport();
    });
  }
  await draw();
}

async function draw() {
  const out = $('#cr-out'), controls = $('#cr-controls');
  if (!out) return;
  $$('.cr-tab').forEach((b) => { const on = b.dataset.cr === state.report; b.classList.toggle('is-on', on); b.setAttribute('aria-selected', String(on)); });
  const token = ++state.token;
  let r;
  await loadLocale(ctx);
  try { r = await ctx.api(`/physical/reports/${state.report}${query()}`); }
  catch (err) { if (token === state.token) { controls.innerHTML = ''; out.textContent = err.message; } return; }
  if (token !== state.token) return;
  const buttons = '<span class="cr-buttons"><button type="button" class="btn btn-sm" data-cr-csv title="Download this report as a spreadsheet">Download CSV</button><button type="button" class="btn btn-sm" data-cr-print title="Print this report, or save it as a PDF from the print window">Print or save as PDF</button></span>';
  if (r.report === 'insurance') {
    state.currency = r.currency || '';
    const choices = [...new Set([r.currency, ...r.currencies].filter(Boolean))].sort();
    controls.innerHTML = `<form id="cr-form" class="cr-form">
      <label class="field"><span>Show copies valued at or above</span><input name="threshold" type="number" min="0" step="1" value="${esc(r.threshold)}" /></label>
      ${choices.length ? `<label class="field"><span>Currency</span><select name="currency" class="select">${choices.map((c) => `<option${c === r.currency ? ' selected' : ''}>${c}</option>`).join('')}</select></label>` : ''}
      <button class="btn btn-sm btn-primary" type="submit">Show</button></form>${buttons}`;
    $('#cr-form').addEventListener('submit', (e) => { e.preventDefault(); state.threshold = e.target.threshold.value || '0'; state.currency = e.target.currency?.value || ''; draw(); });
    $('#cr-form select')?.addEventListener('change', (e) => { state.currency = e.target.value; draw(); });
  } else if (r.report === 'completeness') {
    controls.innerHTML = `<div class="cr-form"><label class="field"><span>Platform</span><select id="cr-platform" class="select"><option value="">All platforms</option>${r.platforms.map((p) => `<option value="${esc(p.slug)}"${p.slug === state.platform ? ' selected' : ''} translate="no">${esc(p.name)}</option>`).join('')}</select></label></div>${buttons}`;
    $('#cr-platform').addEventListener('change', (e) => { state.platform = e.target.value; draw(); });
  } else controls.innerHTML = buttons;
  out.innerHTML = { insurance, completeness, storage, duplicates, hardware }[r.report](r);
}

/* ───────── pieces ───────── */

/** A game's name with what tells this copy apart. */
function gameCell(g) {
  const bits = [g.platform_name, g.region, g.edition ? t(g.edition) : '', g.os].filter(Boolean).map(own);
  const ids = [g.catalog_number ? `<span>Catalog Number</span>: ${own(g.catalog_number)}` : '', g.serial_number ? `<span>Serial Number</span>: ${own(g.serial_number)}` : ''].filter(Boolean);
  return `<b translate="no">${esc(g.title)}</b>${g.hidden ? ' <span class="pill">Hidden</span>' : ''}<small>${bits.join(' · ')}</small>${ids.length ? `<small>${ids.join(' · ')}</small>` : ''}`;
}
const stateCell = (g) => {
  const grade = [g.grading_company, g.grading_score].filter(Boolean).join(' ');
  const missing = (g.completeness === 'Loose' || g.completeness === 'Incomplete') ? `<small><span>Missing</span>: ${g.missing_parts ? g.missing_parts.split('; ').map((x) => esc(t(x))).join(', ') : '<span>Not recorded</span>'}</small>` : '';
  return `${g.completeness ? `<span>${esc(g.completeness)}</span>` : '<span>Not recorded</span>'}${grade ? ` ${own(grade)}` : ''}${missing}`;
};
const conditionCell = (g) => `${g.condition ? own(conditionText(g.condition)) : '—'}${g.notes ? `<small>${own(g.notes)}</small>` : ''}`;
const paidCell = (g) => (g.price_paid != null ? `${esc(money(g.price_paid, g.price_currency))}${g.bought_on ? `<small>${esc(showDate(g.bought_on))}</small>` : ''}` : '<span class="note">Not recorded</span>');
const valueCell = (g) => (g.value_estimate != null ? `${esc(money(g.value_estimate, g.value_currency))}<small>${g.value_dated ? `<span>Recorded</span> ${esc(showDate(g.value_dated))}` : '<span>Date unknown</span>'}</small>` : '<span class="note">Not recorded</span>');
const gainCell = (g) => (g.difference != null ? `<span class="${g.difference < 0 ? 'cr-down' : 'cr-up'}">${g.difference > 0 ? '+' : ''}${esc(money(g.difference, g.value_currency))}</span>` : '—');
const placeCell = (g) => (g.storage_location ? own(g.storage_location) : '—');

const table = (heads, rows) => `<div class="cr-wrap"><table class="cr-table"><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const empty = (text) => `<p class="hint">${esc(text)}</p>`;
const plats = (list) => list.map((p) => `${esc(p.name)} ${n(p.count)}`).join(', ');

/** Totals of a set of copies: one line per currency, then what could not be counted. */
function totalsBlock(title, x, { unit = 'Copies: {count}', compared = 'Copies compared: {count}' } = {}) {
  // a currency nothing was valued (or paid) in shows a dash: nothing recorded is not the same as nothing
  const sum = (amount, count, currency) => (count ? `${esc(money(amount, currency))}<small>${esc(t(unit, { count: n(count) }))}</small>` : '—');
  const rows = x.currencies.map((c) => [esc(c.currency || ''), sum(c.value, c.valued, c.currency), sum(c.cost, c.priced, c.currency),
    c.difference == null ? '—' : `<span class="${c.difference < 0 ? 'cr-down' : 'cr-up'}">${c.difference > 0 ? '+' : ''}${esc(money(c.difference, c.currency))}</span><small>${esc(t(compared, { count: n(c.compared) }))}</small>`]);
  const left = [
    x.no_value ? t('No estimated value: {count}.', { count: n(x.no_value) }) : '',
    x.no_price ? t('No purchase price: {count}.', { count: n(x.no_price) }) : '',
    x.mixed_currency ? t('Value and price in different currencies, so not compared: {count}.', { count: n(x.mixed_currency) }) : ''
  ].filter(Boolean);
  return `<div class="cr-totals"><h4>${esc(title)} <small>${esc(t(unit, { count: n(x.copies) }))}</small></h4>
    ${rows.length ? table(['Currency', 'Estimated value', 'Purchase cost', 'Value less cost'], rows) : empty(t('No values or prices recorded.'))}
    ${left.length ? `<p class="hint">${left.map(esc).join(' ')}</p>` : ''}</div>`;
}

/* ───────── the four reports ───────── */

function insurance(r) {
  const heading = r.currency ? t('Listed: valued at {amount} or more', { amount: money(r.threshold, r.currency) }) : t('Listed');
  return `<p class="hint">Estimated values are the ones you entered. "Value less cost" compares only copies whose value and price are in the same currency. No currency is converted.</p>
    <div class="cr-sums">${totalsBlock(heading, r.listed)}${totalsBlock(t('Your whole shelf'), r.shelf)}</div>
    ${r.other_currency ? `<p class="hint">${esc(t('Valued in another currency, so not compared with this amount: {count}.', { count: n(r.other_currency) }))}</p>` : ''}
    ${r.items.length ? table(['Game', 'Completeness', 'Condition', 'Estimated value', 'Paid', 'Value less cost', 'Storage Location'], r.items.map((g) => [gameCell(g), stateCell(g), conditionCell(g), valueCell(g), paidCell(g), gainCell(g), placeCell(g)]))
      : empty(t('No copy is valued at or above this amount. Add an Estimated Value in a game\'s details, or choose a lower amount.'))}`;
}

function completeness(r) {
  const rows = (list) => table(['Game', 'Completeness', 'Condition', 'Complete copy', 'Paid', 'Storage Location'], list.map((g) => [gameCell(g), stateCell(g), conditionCell(g), g.have_complete ? '<span class="pill ok">You own a complete copy</span>' : '—', paidCell(g), placeCell(g)]));
  return `<h4>${esc(t('Loose and incomplete: {count}', { count: n(r.items.length) }))}</h4>
    ${r.items.length ? rows(r.items) : empty(t('No copy is recorded as Loose or Incomplete.'))}
    ${r.not_recorded.length ? `<details class="cr-more"><summary>${esc(t('Completeness not recorded: {count}', { count: n(r.not_recorded.length) }))}</summary>${rows(r.not_recorded)}</details>` : ''}`;
}

function storage(r) {
  if (!r.copies) return empty(t('Your Physical shelf is empty.'));
  const games = (list) => table(['Game', 'Completeness', 'Condition'], list.map((g) => [gameCell(g), stateCell(g), conditionCell(g)]));
  const place = (p) => `<div class="cr-place" style="--depth:${p.depth}">
    <div class="cr-place-head"><b translate="no">${esc(p.name)}</b> <span>${esc(t('Games: {count}', { count: n(p.count) }))}</span> <small translate="no">${plats(p.platforms)}</small></div>
    ${p.items.length ? `<details class="cr-more"><summary>${esc(t('Show the games here: {count}', { count: n(p.items.length) }))}</summary>${games(p.items)}</details>` : ''}</div>`;
  return `<p class="hint">${esc(t('Games: {count}', { count: n(r.copies) }))}. <span translate="no">${plats(r.platforms)}</span></p>
    <p class="hint">Places are shown as you typed them. Use &gt; between levels (Bookcase A &gt; Shelf 1) to add shelves up under their bookcase.</p>
    ${r.places.map(place).join('')}
    ${r.not_recorded.count ? `<div class="cr-place" style="--depth:0"><div class="cr-place-head"><b>No storage place recorded</b> <span>${esc(t('Games: {count}', { count: n(r.not_recorded.count) }))}</span> <small translate="no">${plats(r.not_recorded.platforms)}</small></div>
      <details class="cr-more"><summary>${esc(t('Show the games here: {count}', { count: n(r.not_recorded.count) }))}</summary>${games(r.not_recorded.items)}</details></div>` : ''}`;
}

function hardware(r) {
  if (!r.items.length) return empty(t('Your Hardware list is empty.'));
  const cell = (g) => `<b translate="no">${esc(g.name)}</b><small>${own(g.type)}${g.model_number ? ` · ${own(g.model_number)}` : ''}</small>${g.works_with ? `<small>${own(g.works_with)}</small>` : ''}`;
  return `<p class="hint">Estimated values and prices are the ones you entered. "Value less cost" compares only items whose value and price are in the same currency. No currency is converted.</p>
    <div class="cr-sums">${totalsBlock(t('Your Hardware list'), r.listed, { unit: 'Items: {count}', compared: 'Items compared: {count}' })}</div>
    ${table(['Item', 'Condition', 'Estimated value', 'Paid', 'Value less cost'], r.items.map((g) => [cell(g), g.condition ? esc(t(g.condition)) : '—', valueCell(g), paidCell(g), gainCell(g)]))}`;
}

function duplicates(r) {
  if (!r.groups.length) return empty(t('You do not own any game more than once on the same platform.'));
  return `<p class="hint">Break-even is what you paid for that copy, before any selling fees or postage. "Most complete" is about completeness only: it does not say which copy to sell.</p>
    <p class="hint">${esc(t('Games owned more than once: {games}. Extra copies: {copies}.', { games: n(r.groups.length), copies: n(r.extra_copies) }))}</p>
    ${r.groups.map((g) => `<div class="cr-group"><h4><span translate="no">${esc(g.title)}</span> <small translate="no">${esc(g.platform_name)}</small> <small>${esc(t('Copies: {count}', { count: n(g.count) }))}</small></h4>
      ${g.differs.length ? `<p class="cr-warn">${esc(t('These copies differ in {what}, so they may not be true duplicates.', { what: g.differs.map((x) => t(x)).join(', ') }))}</p>` : ''}
      ${table(['Copy', 'Completeness', 'Condition', 'Break-even', 'Estimated value', 'Value less cost', 'Storage Location'], g.copies.map((c) => [gameCell(c), stateCell(c) + (c.most_complete ? ' <span class="pill ok">Most complete</span>' : ''), conditionCell(c), c.break_even != null ? esc(money(c.break_even, c.price_currency)) : '<span class="note">Not recorded</span>', valueCell(c), gainCell(c), placeCell(c)]))}</div>`).join('')}`;
}

/* ───────── printing ───────── */

/** Only the report is printed (or saved as a PDF from the print window), with its folded lists opened. */
function printReport() {
  $('#cr-print')?.remove();
  const page = document.createElement('div');
  page.id = 'cr-print';
  const name = LIST.find(([id]) => id === state.report)[1];
  page.innerHTML = `<h1>${esc(t(name))}</h1><p>game-sauce · ${esc(showDate(new Date().toLocaleDateString('en-CA')))}</p>${$('#cr-out').innerHTML}`;
  $$('details', page).forEach((d) => { d.open = true; });
  document.body.append(page);
  document.body.classList.add('cr-printing');
  const done = () => { document.body.classList.remove('cr-printing'); page.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);   // after the page's language has been put on the copy
}
