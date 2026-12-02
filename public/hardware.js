// Hardware: the consoles, controllers and other equipment a person owns. Their own list (nobody else sees it): a tile for each thing, the details and the form in
// a window of their own, and an optional receipt kept as a file on the server. The server side is src/lib/hardware.js.
import { t } from './i18n.js';
import { loadLocale, label, listField, purchaseFields, wireCollect, formBody, purchaseRows, rememberCurrency } from './collect.js';
import { platformOptions } from './identify.js';
import { attachBulk } from './bulk.js';
import { openManual } from './physical.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (v) => Number(v || 0).toLocaleString();

export const TYPES = ['Console', 'PC', 'Controller', 'Racing Wheel', 'Camera', 'Dock', 'Keyboard', 'Mouse', 'Light Gun', 'Storage', 'Other'];
export const CONDITIONS = ['Mint', 'Good', 'Fair', 'Damaged', 'Needs Repair'];
const MAX_RECEIPT = 20 * 1024 * 1024;
const NOT_SPECIFIC = '__any';

// A small line drawing for each type (24 × 24, drawn in the text colour).
const DRAW = {
  Console: '<rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 13h6"/>',
  PC: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  Controller: '<path d="M7 7h10a4.5 4.5 0 0 1 4.4 5.4l-.8 4a2.6 2.6 0 0 1-4.4 1.2L14 15.5h-4l-2.2 2.1a2.6 2.6 0 0 1-4.4-1.2l-.8-4A4.5 4.5 0 0 1 7 7z"/><path d="M8 10v3M6.5 11.5h3"/><circle cx="15.5" cy="10.5" r=".7" fill="currentColor"/><circle cx="17.5" cy="12.5" r=".7" fill="currentColor"/>',
  'Racing Wheel': '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M4.5 12h5.5M14 12h5.5M12 14v6"/>',
  Camera: '<rect x="3" y="7" width="18" height="12" rx="2"/><circle cx="12" cy="13" r="3.2"/><path d="M8.5 7l1.2-2h4.6l1.2 2"/>',
  Dock: '<path d="M4 15h16v4H4z"/><path d="M8 15V8a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v7"/>',
  Keyboard: '<rect x="2.5" y="7" width="19" height="10" rx="2"/><path d="M6 10.5h.01M9 10.5h.01M12 10.5h.01M15 10.5h.01M18 10.5h.01M7 14h10"/>',
  Mouse: '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 3v6"/>',
  'Light Gun': '<path d="M3 8h14l3 2v3h-6l-1.2 5H8.8L10 13H3z"/>',
  Storage: '<rect x="4" y="6" width="16" height="12" rx="2"/><path d="M8 14h.01M11 14h4"/>',
  Other: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'
};
const icon = (type, size = 26) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DRAW[type] || DRAW.Other}</svg>`;

let ctx = null;
const S = { items: [], total: 0, types: [], platforms: [], notSpecific: 0, q: '', type: '', platform: '', sort: 'name', token: 0, openId: null };
let lastAdd = {};

/** The kind of a thing as the person would say it: what an Other is, in their words. */
const kindOf = (g) => (g.type === 'Other' && g.type_other ? g.type_other : t(g.type));
const sizeText = (b) => (b == null ? '' : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const worksText = (g) => (g.any_platform ? t('Not platform specific') : g.platforms.map((p) => p.label).join(', '));

export function initHardware(c) {
  ctx = c;
  const view = $('#view-hardware'); if (!view || view.dataset.ready) return;
  view.dataset.ready = '1';
  view.addEventListener('click', onClick);
  let timer; $('#hw-q')?.addEventListener('input', (e) => { clearTimeout(timer); timer = setTimeout(() => { S.q = e.target.value.trim(); load(true); }, 200); });
  $('#hw-sort')?.addEventListener('change', (e) => { S.sort = e.target.value; load(true); });
  // Select mode: pick tiles, or Select all under the filters, and delete them together (their receipt files go with them).
  attachBulk({
    view, grid: $('#hw-grid'), tile: '.hw-card', barAfter: $('#hw-bar'), toggleSel: '[data-bulk-toggle]', ctx, noun: 'item', where: 'your Hardware list',
    alsoGoes: 'Their receipt files are deleted too.',
    keyOf: (el) => Number(el.dataset.hwId) || null,
    allKeys: () => S.items.map((g) => g.id),
    remove: async (ids) => (await ctx.api('/hardware/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) })).removed,
    reload: () => load(true)
  });
}

export function reset() { Object.assign(S, { q: '', type: '', platform: '', sort: 'name' }); const q = $('#hw-q'); if (q) q.value = ''; const s = $('#hw-sort'); if (s) s.value = 'name'; }

/* ───────────── the list ───────────── */

export async function load(keep = false) {
  const token = ++S.token;
  const params = new URLSearchParams({ sort: S.sort });
  if (S.type) params.set('type', S.type); if (S.platform) params.set('platform', S.platform); if (S.q) params.set('q', S.q);
  let r;
  try { r = await ctx.api('/hardware?' + params); } catch (err) { $('#hw-msg').textContent = err.message; return; }
  if (token !== S.token) return;
  $('#hw-msg').textContent = '';
  Object.assign(S, { items: r.items, total: r.total, types: r.types, platforms: r.platforms, notSpecific: r.not_specific });
  // A filter for something that is no longer on the list (the last one was deleted) is dropped.
  if (S.type && !S.types.some((x) => x.type === S.type)) { S.type = ''; return load(keep); }
  if (S.platform && S.platform !== NOT_SPECIFIC && !S.platforms.some((p) => p.key === S.platform)) { S.platform = ''; return load(keep); }
  if (S.platform === NOT_SPECIFIC && !S.notSpecific) { S.platform = ''; return load(keep); }
  paint();
}

function paint() {
  const none = !S.total;
  $('#hw-bar').classList.toggle('hidden', none);
  const empty = $('#hw-empty'), grid = $('#hw-grid');
  $('#hw-reset').classList.toggle('hidden', !(S.q || S.type || S.platform));
  if (none) {
    $('#hw-chips').innerHTML = ''; $('#hw-heading').classList.add('hidden'); grid.innerHTML = '';
    empty.classList.remove('hidden');
    empty.innerHTML = `<div class="empty"><h2>Your Hardware list is empty</h2><p>Keep track of the consoles, controllers and other equipment you own: what it is, what it works with, what you paid and where, and a copy of the receipt. Only you can see this list.</p>
      <div class="dg-actions"><button class="btn btn-primary" data-hw-act="add">Add hardware</button></div></div>`;
    return;
  }
  chips();
  const head = $('#hw-heading');
  head.classList.remove('hidden');
  head.innerHTML = `<h2>Hardware</h2><span class="lib-sub">${esc(S.items.length === S.total ? t('Items: {count}', { count: n(S.total) }) : t('Items: {shown} of {count}', { shown: n(S.items.length), count: n(S.total) }))}</span>`;
  if (!S.items.length) { empty.classList.remove('hidden'); empty.innerHTML = '<div class="empty"><h2>Nothing matches</h2><p>Try clearing the search or a filter.</p></div>'; grid.innerHTML = ''; return; }
  empty.classList.add('hidden');
  grid.innerHTML = S.items.map(tile).join('');
}

function chips() {
  const row = (title, list) => `<div class="hw-chiprow"><span class="hw-chiplabel">${title}</span>${list}</div>`;
  const chip = (attr, text, count, on) => `<button type="button" class="ph-chip${on ? ' on' : ''}" ${attr}>${esc(text)} <small>${n(count)}</small></button>`;
  const types = chip('data-hw-type=""', t('All'), S.total, !S.type) + S.types.map((x) => chip(`data-hw-type="${esc(x.type)}"`, t(x.type), x.n, S.type === x.type)).join('');
  const plats = S.platforms.length || S.notSpecific
    ? chip('data-hw-plat=""', t('Any'), S.total, !S.platform)
      + (S.notSpecific ? chip(`data-hw-plat="${NOT_SPECIFIC}"`, t('Not platform specific'), S.notSpecific, S.platform === NOT_SPECIFIC) : '')
      + S.platforms.map((p) => chip(`data-hw-plat="${esc(p.key)}"`, p.label, p.n, S.platform === p.key)).join('') : '';
  $('#hw-chips').innerHTML = row(t('Type'), types) + (plats ? row(t('Works with'), plats) : '');
}

function tile(g) {
  const works = worksText(g), price = g.price_paid != null ? new Intl.NumberFormat(undefined, { style: 'currency', currency: g.price_currency || 'USD' }).format(g.price_paid) : '';
  return `<button type="button" class="hw-card" data-hw-id="${g.id}" title="${esc(g.name)}">
    <span class="hw-ico">${icon(g.type)}</span>
    <span class="hw-body">
      <b class="hw-name" translate="no">${esc(g.name)}</b>
      <span class="hw-meta">${esc(kindOf(g))}${g.model_number ? ` · <span translate="no">${esc(g.model_number)}</span>` : ''}</span>
      ${works ? `<span class="hw-works-line">${esc(works)}</span>` : ''}
      <span class="hw-tags">${g.condition ? `<span class="hw-tag">${esc(t(g.condition))}</span>` : ''}${price ? `<span class="hw-tag" translate="no">${esc(price)}</span>` : ''}${g.receipt ? `<span class="hw-tag hw-tag-receipt">${esc(t('Receipt'))}</span>` : ''}</span>
    </span></button>`;
}

function onClick(e) {
  const act = e.target.closest('[data-hw-act]');
  if (act?.dataset.hwAct === 'add') return openForm(null);
  const ty = e.target.closest('[data-hw-type]');
  if (ty) { S.type = ty.dataset.hwType; return load(true); }
  const pl = e.target.closest('[data-hw-plat]');
  if (pl) { S.platform = pl.dataset.hwPlat; return load(true); }
  if (e.target.closest('#hw-reset')) { reset(); return load(true); }
  const card = e.target.closest('.hw-card');
  if (card) openDetail(Number(card.dataset.hwId));
}

/* ───────────── a window of our own ───────────── */

function closeModal() {
  const el = $('#hw-modal'); if (!el) return;
  document.removeEventListener('keydown', el._onKey, true);
  el.remove(); S.openId = null;
}
/** A window over the page. A form is not closed by a click outside it: what was typed would be lost. */
function openModal(html, aria, { backdrop = true } = {}) {
  closeModal();
  const el = document.createElement('div');
  el.id = 'hw-modal'; el.className = 'hw-modal'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', aria);
  el.innerHTML = `<div class="hw-box">${html}</div>`;
  document.body.append(el);
  el._onKey = (e) => { if (e.key === 'Escape' && !$('#modal-scrim:not(.hidden)') && !$('#ph-manview')) { e.stopPropagation(); closeModal(); } };
  document.addEventListener('keydown', el._onKey, true);
  el.addEventListener('click', (e) => { if ((backdrop && e.target === el) || e.target.closest('[data-hw-close]')) closeModal(); });
  return el;
}

/* ───────────── what is recorded about one thing ───────────── */

const row = (name, html) => `<div class="hw-row"><dt>${name}</dt><dd>${html}</dd></div>`;

function receiptHtml(g) {
  const r = g.receipt;
  const note = '<p class="hint">A receipt is a PDF or a picture, up to 20 MB. It stays on this server and only you can open it. Backups do not include receipts, so keep your own copy of the receipts folder (storage/receipts).</p>';
  const pick = '<input type="file" class="hidden" data-hw-file accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp" />';
  if (!r) return `<p class="hint">No receipt kept.</p><div class="hw-actions"><button type="button" class="btn btn-sm" data-hw-rc="add">Add a receipt…</button></div>${pick}${note}`;
  if (r.missing) return `<p class="hint">${esc(t('The receipt “{name}” is recorded, but its file is not on the server (a restored backup does not hold receipts). Add it again, or remove the record.', { name: r.name }))}</p>
    <div class="hw-actions"><button type="button" class="btn btn-sm" data-hw-rc="replace">Add the file again…</button><button type="button" class="btn btn-sm" data-hw-rc="remove">Remove the record</button></div>${pick}${note}`;
  return `<p class="hw-receipt"><span translate="no">${esc(r.name)}</span> <small class="hint">${esc(sizeText(r.bytes))}</small></p>
    <div class="hw-actions"><button type="button" class="btn btn-sm" data-hw-rc="view">View</button><a class="btn btn-sm" href="${esc(r.url)}?download=1" download="${esc(r.name)}">Download</a>
      <button type="button" class="btn btn-sm" data-hw-rc="replace">Replace…</button><button type="button" class="btn btn-sm" data-hw-rc="remove">Remove</button></div>${pick}${note}`;
}

function detailHtml(g) {
  const rows = [
    row('Type', esc(kindOf(g))),
    g.model_number ? row('Model Number', `<span translate="no">${esc(g.model_number)}</span>`) : '',
    g.serial_number ? row('Serial Number', `<span translate="no">${esc(g.serial_number)}</span>`) : '',
    row('Works With', esc(worksText(g)) || `<span class="hint">${t('Not recorded')}</span>`),
    row('Condition', g.condition ? esc(t(g.condition)) : `<span class="hint">${t('Not recorded')}</span>`),
    ...purchaseRows(g).map(([k, v]) => row(k, v)),
    g.notes ? row('Notes', esc(g.notes)) : ''
  ].join('');
  return `<div class="hw-head"><span class="hw-ico hw-ico-big">${icon(g.type, 34)}</span>
      <div class="hw-title"><h2 class="detail-title" translate="no">${esc(g.name)}</h2><div class="hw-sub">${esc(kindOf(g))}${g.model_number ? ` · <span translate="no">${esc(g.model_number)}</span>` : ''}</div></div>
      <button type="button" class="btn btn-sm" data-hw-close title="Close this window">Close</button></div>
    <div class="hw-actions">
      <button type="button" class="btn btn-sm btn-primary" data-hw-edit>Edit</button>
      <button type="button" class="btn btn-sm" data-hw-dup title="Add another one like this: the same details, without the serial number or the receipt">Add another like this</button>
      <button type="button" class="btn btn-sm btn-danger" data-hw-del title="Take this off your Hardware list">Delete</button>
    </div>
    <dl class="hw-rows">${rows}</dl>
    <div class="section-label">Receipt</div>
    ${receiptHtml(g)}`;
}

export async function openDetail(id) {
  let g;
  try { g = await ctx.api(`/hardware/${id}`); } catch (err) { ctx.toast(err.message, true); return; }
  await loadLocale(ctx);
  S.openId = id;
  const el = openModal(detailHtml(g), g.name);
  $('[data-hw-edit]', el).onclick = () => openForm(g);
  $('[data-hw-dup]', el).onclick = async () => {
    try { const copy = await ctx.api(`/hardware/${g.id}/duplicate`, { method: 'POST' }); ctx.toast(t('Added another one like “{name}”', { name: g.name })); await load(true); openForm(copy); }
    catch (err) { ctx.toast(err.message, true); }
  };
  $('[data-hw-del]', el).onclick = async () => {
    const ok = await ctx.confirmDialog({ title: t('Delete “{name}”?', { name: g.name }), body: g.receipt ? t('It is taken off your Hardware list, and its receipt file is deleted too. This cannot be undone.') : t('It is taken off your Hardware list. This cannot be undone.'), okLabel: 'Delete', danger: true });
    if (!ok) return;
    try { await ctx.api(`/hardware/${g.id}`, { method: 'DELETE' }); closeModal(); ctx.toast(t('Deleted “{name}”', { name: g.name })); await load(true); }
    catch (err) { ctx.toast(err.message, true); }
  };
  wireReceipt(el, g);
}

/** Add, replace, view or remove the receipt from the details window. */
function wireReceipt(el, g) {
  const file = $('[data-hw-file]', el);
  const again = async () => { await load(true); openDetail(g.id); };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-hw-rc]'); if (!b) return;
    const what = b.dataset.hwRc;
    if (what === 'add' || what === 'replace') file.click();
    else if (what === 'view') openManual({ title: g.name, what: 'receipt', manual: { kind: 'file', url: g.receipt.url, name: g.receipt.name, type: g.receipt.type } });
    else if (what === 'remove') {
      const ok = await ctx.confirmDialog({ title: t('Remove the receipt?'), body: g.receipt.missing ? t('The record of the receipt is removed.') : t('The receipt file is deleted. This cannot be undone.'), okLabel: 'Remove', danger: true });
      if (!ok) return;
      try { await ctx.api(`/hardware/${g.id}/receipt`, { method: 'DELETE' }); ctx.toast(t('Receipt removed')); await again(); } catch (err) { ctx.toast(err.message, true); }
    }
  });
  file?.addEventListener('change', async () => {
    const f = file.files[0]; file.value = ''; if (!f) return;
    if (f.size > MAX_RECEIPT) { ctx.toast(t('That file is over 20 MB.'), true); return; }
    const replacing = Boolean(g.receipt && !g.receipt.missing);
    if (replacing && !(await ctx.confirmDialog({ title: t('Replace the receipt?'), body: t('Replacing it deletes the old file. This cannot be undone.'), okLabel: 'Replace', danger: true }))) return;
    try { await uploadReceipt(g.id, f, Boolean(g.receipt)); ctx.toast(t('Receipt kept')); await again(); } catch (err) { ctx.toast(err.message, true); }
  });
}

function uploadReceipt(id, file, replace) {
  const fd = new FormData();
  if (replace) fd.append('replace', '1');
  fd.append('receipt', file, file.name);
  return ctx.api(`/hardware/${id}/receipt`, { method: 'POST', body: fd });
}

/* ───────────── the form (adding, and editing) ───────────── */

const group = (title, inner) => `<fieldset class="gs-group"><legend>${title}</legend>${inner}</fieldset>`;
const textInput = (name, text, value, { maxlength = 80, placeholder = '', list = '' } = {}) =>
  `<label class="field">${label(text)}<input name="${name}" maxlength="${maxlength}" value="${esc(value || '')}" placeholder="${esc(placeholder)}" autocomplete="off"${list ? ` list="${list}"` : ''} /></label>`;

function formHtml(g) {
  const adding = !g?.id;
  const v = g || {};
  return `<div class="hw-head"><div class="hw-title"><h2 class="detail-title">${adding ? 'Add hardware' : t('Edit {name}', { name: v.name })}</h2></div></div>
    <p class="hint"><b class="req">*</b> <span>must be filled in. Everything else is optional and can be added later.</span></p>
    <form class="edit-form" id="hw-form">
      <div class="field-row">
        <label class="field">${label('Type', true)}<select name="type" class="select" required><option value="">Choose…</option>${TYPES.map((x) => `<option value="${esc(x)}"${x === v.type ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
        <label class="field hidden" data-hw-other>${label('What is it?')}<input name="type_other" maxlength="60" list="hw-kinds" placeholder="Capture card, arcade stick…" value="${esc(v.type_other || '')}" autocomplete="off" /></label>
      </div>
      <label class="field">${label('Model Name', true)}<input name="name" required maxlength="120" list="hw-models" placeholder="DualSense, Switch OLED, G29…" value="${esc(v.name || '')}" autocomplete="off" /></label>
      <div class="field-row">
        ${textInput('model_number', 'Model Number', v.model_number, { maxlength: 60, placeholder: 'As printed on the item or its box' })}
        ${textInput('serial_number', 'Serial Number', v.serial_number, { maxlength: 80, placeholder: 'The number of this one item' })}
      </div>
      <div class="field" data-hw-works>${label('Works With')}
        <div class="gs-checks"><label class="check"><input type="checkbox" name="any_platform" data-hw-any${v.any_platform ? ' checked' : ''} /> <span>Not platform specific</span></label></div>
        <div data-hw-works-box${v.any_platform ? ' class="hidden"' : ''}>
          <div class="hw-chips" data-hw-chips></div>
          <input type="text" data-hw-works-input list="hw-plats" autocomplete="off" placeholder="Type to find a platform, then press Enter" aria-label="Works With" />
          <p class="hint">Platforms from your Library list are filled in for you. Anything else you type is kept as your own words (a dashed edge). Add as many as you need.</p>
        </div>
      </div>
      ${group('Purchase', purchaseFields(ctx, v, 'hardware'))}
      ${listField('condition', 'Condition', CONDITIONS, v.condition || '')}
      <label class="field"><span>Notes</span><textarea name="notes" maxlength="1000" rows="3">${esc(v.notes || '')}</textarea></label>
      <div class="field">${label('Receipt')}
        <input type="file" name="receipt_file" accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp" />
        <p class="hint">${v.receipt ? (v.receipt.missing ? 'Its file is missing from the server: choose it again to keep it.' : 'This already has a receipt. Choosing a file here replaces it, and the old file is deleted.') : 'A PDF or a picture, up to 20 MB.'} It stays on this server and only you can open it. Backups do not include receipts, so keep your own copy of the receipts folder (storage/receipts).</p>
      </div>
      <datalist id="hw-models"></datalist><datalist id="hw-kinds"></datalist><datalist id="hw-plats"></datalist>
      <div class="hw-actions"><button class="btn btn-primary" type="submit">${adding ? 'Add to my list' : 'Save'}</button>${adding ? '<button class="btn" type="button" id="hw-add-more" title="Add this and keep the form open for the next one">Add another</button>' : ''}<button class="btn" type="button" data-hw-close>Cancel</button></div>
    </form>`;
}

/** The platforms a thing works with: chips from the Library's list, or the person's own words. Typing a name and pressing Enter (or leaving the box) adds it. */
function wireWorks(form, g, own) {
  const box = $('[data-hw-works-box]', form), any = $('[data-hw-any]', form), input = $('[data-hw-works-input]', form), host = $('[data-hw-chips]', form), list = $('#hw-plats', form);
  const known = window.__platformsCache || [];
  const squash = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  let chosen = (g?.platforms || []).map((p) => ({ ...p }));
  const key = (p) => (p.slug ? `s:${p.slug}` : `t:${p.text.toLowerCase()}`);
  const draw = () => {
    host.innerHTML = chosen.map((p, i) => `<span class="hw-chip${p.slug ? '' : ' own'}" title="${esc(p.slug ? t('A platform from your Library list') : t('Your own words'))}"><span translate="no">${esc(p.label)}</span><button type="button" data-hw-x="${i}" aria-label="${esc(t('Remove {name}', { name: p.label }))}">×</button></span>`).join('');
    const have = new Set(chosen.map(key));
    list.innerHTML = [...platformOptions().filter((o) => !have.has(`s:${o.value}`)).map((o) => o.label), ...own.filter((w) => !have.has(`t:${w.toLowerCase()}`))].map((l) => `<option value="${esc(l)}"></option>`).join('');
  };
  const resolve = (text) => {
    const k = squash(text);
    const hit = known.find((p) => squash(p.name) === k || squash(p.short_name) === k || p.slug === text.trim().toLowerCase());
    return hit ? { slug: hit.slug, label: hit.name } : { text: text.trim().slice(0, 40), label: text.trim().slice(0, 40) };
  };
  const add = () => {
    const text = input.value.trim().replace(/;/g, ','); input.value = '';
    if (!text) return;
    const p = resolve(text);
    if (!chosen.some((c) => key(c) === key(p))) { chosen.push(p); draw(); }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
    else if (e.key === 'Backspace' && !input.value && chosen.length) { chosen.pop(); draw(); }
  });
  input.addEventListener('change', add);
  host.addEventListener('click', (e) => { const x = e.target.closest('[data-hw-x]'); if (x) { chosen.splice(Number(x.dataset.hwX), 1); draw(); } });
  any.addEventListener('change', () => { box.classList.toggle('hidden', any.checked); });
  draw();
  return { read: () => { add(); return any.checked ? [] : chosen.map((p) => p.slug || p.text); }, anyPlatform: () => any.checked, set: (list2) => { chosen = list2.map((p) => ({ ...p })); draw(); } };
}

async function openForm(g) {
  await loadLocale(ctx);
  const adding = !g?.id;
  const start = adding ? { ...lastAdd, ...(g || {}) } : g;
  const el = openModal(formHtml(start), adding ? 'Add hardware' : `Edit ${g.name}`, { backdrop: false });
  const form = $('#hw-form', el);
  let sug = { models: [], kinds: [], platforms: [], sources: [] };
  try { sug = await ctx.api('/hardware/suggestions'); } catch { /* typing works without the suggestions */ }
  $('#hw-models', el).innerHTML = sug.models.map((m) => `<option value="${esc(m)}"></option>`).join('');
  $('#hw-kinds', el).innerHTML = sug.kinds.map((m) => `<option value="${esc(m)}"></option>`).join('');
  wireCollect(ctx, form);   // the Purchase Source list, filled with the places this person has bought hardware before
  const works = wireWorks(form, start, sug.platforms);
  const other = $('[data-hw-other]', form), type = form.elements.type;
  const paintType = () => other.classList.toggle('hidden', type.value !== 'Other');
  type.addEventListener('change', paintType); paintType();

  const submit = async (again) => {
    const body = formBody(form), file = form.elements.receipt_file.files[0];
    delete body.receipt_file;
    body.platforms = works.read(); body.any_platform = works.anyPlatform();
    if (body.type !== 'Other') delete body.type_other;
    if (file && file.size > MAX_RECEIPT) { ctx.toast(t('That file is over 20 MB.'), true); return; }
    const hadReceipt = Boolean(g?.receipt && !g.receipt.missing);
    if (file && hadReceipt && !(await ctx.confirmDialog({ title: t('Replace the receipt?'), body: t('Replacing it deletes the old file. This cannot be undone.'), okLabel: 'Replace', danger: true }))) return;
    if (body.price_paid) rememberCurrency(ctx, body.price_currency);
    let saved;
    try { saved = adding ? await ctx.api('/hardware', { method: 'POST', body: JSON.stringify(body) }) : await ctx.api(`/hardware/${g.id}`, { method: 'PATCH', body: JSON.stringify(body) }); }
    catch (err) { ctx.toast(err.message, true); return; }
    let receiptFailed = '';
    if (file) { try { await uploadReceipt(saved.id, file, Boolean(g?.receipt)); } catch (err) { receiptFailed = err.message; } }
    ctx.toast(receiptFailed ? t('Saved, but the receipt was not kept: {why}', { why: receiptFailed }) : adding ? t('Added “{name}”', { name: saved.name }) : t('Saved “{name}”', { name: saved.name }), Boolean(receiptFailed));
    await load(true);
    if (adding) {
      // The next one usually shares these.
      lastAdd = { type: saved.type, bought_from: saved.bought_from || '', bought_on: saved.bought_on || '', platforms: saved.platforms, any_platform: saved.any_platform };
      if (again) return openForm(null);
      lastAdd = {}; closeModal();
    } else openDetail(saved.id);
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(false); });
  $('#hw-add-more', el)?.addEventListener('click', () => { if (form.reportValidity()) submit(true); });
  (adding && start.type ? form.elements.name : type).focus();
}
