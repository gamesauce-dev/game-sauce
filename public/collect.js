// The collector fields the Digital and Physical forms and details windows share: the fixed lists, "type your own" choices, the purchase group,
// and how money and dates are written. A list value is stored as its English word and translated on screen, like the rest of the page.
import { t } from './i18n.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const REGIONS = ['PAL', 'NTSC-U', 'NTSC-J', 'Region Free'];
export const MEDIA = ['Disc', 'Cartridge', 'Cassette', 'Disk'];
export const COMPLETENESS = ['Loose', 'Incomplete', 'CIB', 'Sealed', 'Graded'];
export const PARTLY = ['Loose', 'Incomplete'];
export const PARTS = ['Box', 'Manual', 'Inserts'];
export const EDITIONS = ['First Print', 'Platinum', 'Greatest Hits', "Collector's Edition", 'Steelbook', 'Not for Resale'];
export const CONDITIONS = ['New', 'Mint', 'Good', 'Fair', 'Poor', 'Resealed', 'Repro Label/Case', 'Disc Resurfaced', 'Damaged', 'Battery replaced'];
export const OPERATING_SYSTEMS = ['Windows', 'Mac', 'Linux'];
export const CURRENCIES = ['GBP', 'USD', 'EUR', 'JPY', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'CNY', 'KRW', 'INR', 'BRL', 'MXN', 'HKD', 'SGD', 'MYR', 'TWD', 'ZAR', 'AED', 'SAR', 'ARS', 'CLP'];
const OTHER = '__other';

/* ───────── the system's starting points (Settings > Country) ───────── */

let locale = { country: null, currency: null, date_order: null };
export async function loadLocale(ctx) {
  try { locale = await ctx.api('/locale'); } catch { /* keep what we had */ }
  return locale;
}
export const currentLocale = () => locale;
/** The currency a new amount starts in: the system's, else the one this person last used while there was none, else nothing (they choose). */
const startCurrency = (ctx) => locale.currency || ctx.state.prefs?.price_currency || '';
/** While no system currency is set, the one a person used is offered next time. Once it is set, a different one applies to that entry only. */
export function rememberCurrency(ctx, code) {
  if (!code || locale.currency || ctx.state.prefs?.price_currency === code) return;
  (ctx.state.prefs ||= {}).price_currency = code;
  ctx.api('/prefs/price_currency', { method: 'PUT', body: JSON.stringify({ value: code }) }).catch(() => {});
}

/** A saved date (YYYY-MM-DD) as the system writes dates; as saved when no format has been chosen. */
export function showDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return String(iso || '');
  return locale.date_order === 'dmy' ? `${m[3]}-${m[2]}-${m[1]}` : locale.date_order === 'mdy' ? `${m[2]}-${m[3]}-${m[1]}` : m[0];
}
export const money = (v, cur) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(v); } catch { return `${v} ${cur || ''}`.trim(); } };

/** "Sun-faded; Battery replaced" with each listed word in the chosen language. */
export const conditionText = (v) => String(v || '').split(';').map((x) => x.trim()).filter(Boolean).map((x) => t(x)).join(', ');

/* ───────── fields ───────── */

/** A field's label; required ones carry a star. */
export const label = (text, required = false) => `<span><span>${text}</span>${required ? ' <b class="req" title="This must be filled in">*</b>' : ''}</span>`;

/** A fixed list. A saved value that is not on it stays offered, so opening and saving a game never changes it. */
export function listField(name, text, options, value, { required = false, blank = 'Not recorded' } = {}) {
  const extra = value && !options.includes(value) ? [value] : [];
  return `<label class="field">${label(text, required)}<select name="${name}" class="select"${required ? ' required' : ''}><option value="">${required ? 'Choose…' : blank}</option>${[...options, ...extra].map((o) => `<option value="${esc(o)}"${o === value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
}

/** A list with a last choice that opens a text box: for Edition ("type your own") and Purchase Source ("add a new one"). */
export function choiceField(name, text, options, value, { otherLabel = 'Other (type your own)…', placeholder = '', maxlength = 100, translate = true } = {}) {
  const list = value && !options.includes(value) ? [...options, value] : options;
  return `<div class="field gs-choice" data-choice="${name}">${label(text)}
    <select class="select" data-choice-pick aria-label="${esc(text)}"><option value="">Not recorded</option>${list.map((o) => `<option value="${esc(o)}"${o === value ? ' selected' : ''}${translate ? '' : ' translate="no"'}>${esc(o)}</option>`).join('')}<option value="${OTHER}">${otherLabel}</option></select>
    <input class="hidden" data-choice-own maxlength="${maxlength}" placeholder="${esc(placeholder)}" aria-label="${esc(text)}" autocomplete="off" />
    <input type="hidden" name="${name}" value="${esc(value || '')}" /></div>`;
}

const textField = (name, text, value, { maxlength = 200, placeholder = '' } = {}) =>
  `<label class="field">${label(text)}<input name="${name}" maxlength="${maxlength}" placeholder="${esc(placeholder)}" value="${esc(value || '')}" autocomplete="off" /></label>`;

/** The systems a PC game is for: shown only while the form's platform is PC. Several can be ticked. */
export function osField(value) {
  const chosen = String(value || '').split(';').map((x) => x.trim());
  return `<div class="field hidden" data-os>${label('Operating System')}
    <div class="gs-checks">${OPERATING_SYSTEMS.map((o) => `<label class="check"><input type="checkbox" data-os-tick value="${o}"${chosen.includes(o) ? ' checked' : ''} /> <span translate="no">${o}</span></label>`).join('')}</div></div>`;
}

/** An activation code is kept out of sight until the person asks to see it. */
export function activationField(value) {
  return `<div class="field">${label('Activation Code')}<span class="gs-amount"><input name="activation_code" type="password" data-no-reveal maxlength="200" value="${esc(value || '')}" autocomplete="new-password" spellcheck="false" aria-label="Activation Code" />
    <button type="button" class="btn btn-sm" data-reveal aria-pressed="false">Show</button></span></div>`;
}
/** The same in the details table: dots, with a button that shows the code. */
export const activationCell = (value) => `<span class="gs-secret" translate="no">••••••••</span> <button type="button" class="btn btn-sm" data-reveal-text="${esc(value)}" aria-pressed="false">Show</button>`;

/** The Show / Hide buttons of both. */
export function wireReveal(root) {
  for (const b of $$('[data-reveal], [data-reveal-text]', root)) {
    b.addEventListener('click', () => {
      const show = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(show));
      b.textContent = t(show ? 'Hide' : 'Show');
      if (b.hasAttribute('data-reveal')) b.parentElement.querySelector('input').type = show ? 'text' : 'password';
      else b.previousElementSibling.textContent = show ? b.dataset.revealText : '••••••••';
    });
  }
}

/** An amount with its currency beside it. */
export function amountField(ctx, name, currencyName, text, value, currency) {
  const cur = value != null && currency ? currency : startCurrency(ctx);
  return `<label class="field">${label(text)}<span class="gs-amount"><input name="${name}" type="number" min="0" max="1000000" step="0.01" value="${value ?? ''}" />
    <select name="${currencyName}" class="select" aria-label="Currency" title="Currency">${cur ? '' : '<option value="">Currency…</option>'}${CURRENCIES.map((c) => `<option${c === cur ? ' selected' : ''}>${c}</option>`).join('')}</select></span></label>`;
}

/** Price, date and source: what was paid for a copy, a Digital game or a DLC. */
export function purchaseFields(ctx, g = {}, library = 'physical') {
  return `<div class="field-row">
      ${amountField(ctx, 'price_paid', 'price_currency', 'Purchase Price', g.price_paid, g.price_currency)}
      <label class="field">${label('Purchase Date')}<input name="bought_on" type="date" value="${esc(g.bought_on || '')}" /></label>
    </div>
    <div data-library="${library}">${choiceField('bought_from', 'Purchase Source', [], g.bought_from || '', { otherLabel: 'Add a new one…', placeholder: 'Shop, website, seller…', translate: false })}</div>`;
}

const group = (title, inner, attr = '') => `<fieldset class="gs-group"${attr}><legend>${title}</legend>${inner}</fieldset>`;

/** Everything a collector records about a copy on the shelf, in two headed groups. */
export function copyFields(ctx, g = {}, { medium = '' } = {}) {
  const chosen = String(g.condition || '').split(';').map((x) => x.trim()).filter(Boolean);
  const own = chosen.filter((c) => !CONDITIONS.includes(c)).join('; ');
  return group('This copy', `
    ${osField(g.os)}
    <div class="field-row">
      ${listField('medium', 'Medium', MEDIA, g.medium || medium, { required: !g.id })}
      ${listField('region', 'Region', REGIONS, g.region || '')}
    </div>
    <div class="field-row">
      ${choiceField('edition', 'Edition', EDITIONS, g.edition || '', { maxlength: 80 })}
      ${textField('catalog_number', 'Catalog Number', g.catalog_number, { maxlength: 60, placeholder: 'As printed on the box or label' })}
    </div>
    <div class="field-row">
      ${textField('serial_number', 'Serial Number', g.serial_number, { maxlength: 80, placeholder: 'The number of this one copy' })}
      <span></span>
    </div>
    ${activationField(g.activation_code)}
    ${listField('completeness', 'Completeness', COMPLETENESS, g.completeness || '')}
    <div class="field hidden" data-missing>${label("What's missing?")}
      <div class="gs-checks">${PARTS.map((p) => `<label class="check"><input type="checkbox" data-missing-tick value="${p}"${String(g.missing_parts || '').split('; ').includes(p) ? ' checked' : ''} /> <span>${p}</span></label>`).join('')}</div>
    </div>
    <div class="field-row" data-graded>
      ${textField('grading_company', 'Grading Company', g.grading_company, { maxlength: 60 })}
      ${textField('grading_score', 'Score', g.grading_score, { maxlength: 30 })}
    </div>
    <div class="field">${label('Condition')}
      <div class="gs-checks">${CONDITIONS.map((c) => `<label class="check"><input type="checkbox" data-condition value="${esc(c)}"${chosen.includes(c) ? ' checked' : ''} /> <span>${c}</span></label>`).join('')}</div>
      <input data-condition-own maxlength="200" placeholder="Your own words (separate several with ;)" aria-label="Condition in your own words" value="${esc(own)}" autocomplete="off" />
    </div>
    <div class="field-row">
      <label class="field">${label('Required Hardware')}<input name="required_hardware" maxlength="200" list="gs-hardware" value="${esc(g.required_hardware || '')}" placeholder="Type, or pick from your Hardware list" autocomplete="off" /><input type="hidden" name="required_hardware_id" value="${esc(g.required_hardware_id || '')}" /></label>
      <label class="field">${label('Storage Location')}<input name="storage_location" maxlength="120" list="gs-places" placeholder="Bookcase A > Shelf 1" value="${esc(g.storage_location || '')}" autocomplete="off" /></label>
    </div>
    <datalist id="gs-places"></datalist><datalist id="gs-hardware"></datalist>
    <p class="hint" style="margin:-0.3rem 0 0">Use &gt; between levels, such as Bookcase A &gt; Shelf 1, and the storage report adds the shelves up under the bookcase.</p>`)
    + group('Purchase and value', `${purchaseFields(ctx, g)}
    <div class="field-row">${amountField(ctx, 'value_estimate', 'value_currency', 'Estimated Value', g.value_estimate, g.value_currency)}<span></span></div>`);
}

/** Make a form's choices work, and fill the Purchase Source list with the sources used before. */
export function wireCollect(ctx, form) {
  for (const box of $$('[data-choice]', form)) {
    const pick = $('[data-choice-pick]', box), own = $('[data-choice-own]', box), value = form.elements[box.dataset.choice];
    const sync = () => {
      const other = pick.value === OTHER;
      own.classList.toggle('hidden', !other);
      value.value = other ? own.value.trim() : pick.value;
    };
    pick.addEventListener('change', () => { sync(); if (pick.value === OTHER) own.focus(); });
    own.addEventListener('input', sync);
  }
  const graded = $('[data-graded]', form), completeness = form.elements.completeness;
  const missing = $('[data-missing]', form);
  if (missing && completeness) {
    const paint = () => missing.classList.toggle('hidden', !PARTLY.includes(completeness.value));
    completeness.addEventListener('change', paint); paint();
  }
  fillPlaces(ctx, form);
  if (graded && completeness) {
    const paint = () => graded.classList.toggle('hidden', completeness.value !== 'Graded');
    completeness.addEventListener('change', paint); paint();
  }
  // Choosing Sealed ticks New. A tick this made is taken back if the completeness changes again; one the person made is theirs.
  const fresh = $('[data-condition][value="New"]', form);
  if (fresh && completeness) {
    let ticked = false;
    completeness.addEventListener('change', () => {
      if (completeness.value === 'Sealed' && !fresh.checked) { fresh.checked = true; ticked = true; }
      else if (completeness.value !== 'Sealed' && ticked) { fresh.checked = false; ticked = false; }
    });
    fresh.addEventListener('change', () => { ticked = false; });
  }
  // The systems are asked for while the platform is PC. The platform may be a list or a type-to-find box; both change before the form hears of it.
  const os = $('[data-os]', form);
  if (os) {
    const paint = () => os.classList.toggle('hidden', (form.elements.platform?.value || form.dataset.platform || '') !== 'pc');
    form.addEventListener('input', paint); form.addEventListener('change', paint); paint();
  }
  wireReveal(form);
  fillSources(ctx, form);
  fillHardware(ctx, form);
}

/** Required Hardware: the person's own Hardware list is offered while typing. Choosing one of its names also links the game to that item; any other words are kept as typed. */
async function fillHardware(ctx, form) {
  const input = form.elements.required_hardware, hidden = form.elements.required_hardware_id, list = $('#gs-hardware', form);
  if (!input || !hidden || !list) return;
  let items = [];
  try { items = (await ctx.api('/hardware')).items || []; } catch { return; }   // a play-only account has no Hardware list: the words still work
  list.innerHTML = items.map((g) => `<option value="${esc(g.name)}"></option>`).join('');
  const link = () => {
    const word = input.value.trim().toLowerCase();
    const hits = word ? items.filter((g) => g.name.toLowerCase() === word) : [];
    hidden.value = hits.length === 1 ? String(hits[0].id) : '';
  };
  input.addEventListener('input', link);
}

/** Suggest the storage places already used. */
async function fillPlaces(ctx, form) {
  const list = $('#gs-places', form);
  if (!list) return;
  try { list.innerHTML = ((await ctx.api('/physical/locations')).locations || []).map((x) => `<option value="${esc(x)}"></option>`).join(''); } catch { /* typing one still works */ }
}

async function fillSources(ctx, form) {
  const pick = $('[data-choice="bought_from"] [data-choice-pick]', form);
  if (!pick) return;
  const lib = pick.closest('[data-library]')?.dataset.library;   // each list (Digital, Physical, Hardware) suggests its own
  let sources = [];
  try { sources = lib === 'digital' ? (await ctx.api('/digital/sources')).sources || [] : lib === 'hardware' ? (await ctx.api('/hardware/suggestions')).sources || [] : (await ctx.api('/physical/sellers')).sellers || []; } catch { /* the list is a help; typing a new one still works */ }
  const other = $(`option[value="${OTHER}"]`, pick), have = new Set([...pick.options].map((o) => o.value.toLowerCase()));
  for (const s of sources) {
    if (have.has(s.toLowerCase())) continue;
    const o = new Option(s, s); o.setAttribute('translate', 'no'); pick.insertBefore(o, other);
  }
  // With nothing used before there is nothing to pick from: the box to type in is shown straight away.
  if (pick.options.length === 2 && !pick.value) { pick.value = OTHER; pick.dispatchEvent(new Event('change')); pick.classList.add('hidden'); }
}

/** A form's fields as a request body. */
export function formBody(form) {
  const body = Object.fromEntries(new FormData(form).entries());
  const missing = $('[data-missing]', form);
  if (missing && !missing.classList.contains('hidden')) body.missing_parts = $$('[data-missing-tick]', form).filter((x) => x.checked).map((x) => x.value);
  if ($('[data-os]', form)) body.os = $$('[data-os-tick]', form).filter((x) => x.checked && !x.closest('[data-os]').classList.contains('hidden')).map((x) => x.value);
  const own = $('[data-condition-own]', form);
  if (own) body.condition = [...$$('[data-condition]', form).filter((c) => c.checked).map((c) => c.value), ...own.value.split(';').map((x) => x.trim()).filter(Boolean)];
  if (body.completeness !== undefined && body.completeness !== 'Graded') { delete body.grading_company; delete body.grading_score; }
  // A currency means nothing without its amount (and would ask for one).
  for (const [amount, currency] of [['price_paid', 'price_currency'], ['value_estimate', 'value_currency']]) if (body[amount] === '') delete body[currency];
  return body;
}

/** The detail rows for what was paid: only what has been recorded. */
export function purchaseRows(g) {
  const rows = [];
  if (g.price_paid != null) rows.push(['Purchase Price', esc(money(g.price_paid, g.price_currency))]);
  if (g.bought_on) rows.push(['Purchase Date', esc(showDate(g.bought_on))]);
  if (g.bought_from) rows.push(['Purchase Source', `<span translate="no">${esc(g.bought_from)}</span>`]);
  return rows;
}
