// Settings > Country and formats, and the question a brand new install asks its admin once. Choosing a country only suggests; what is saved is
// what the three boxes show when Save is pressed.
import { t } from './i18n.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DATE_NAMES = { dmy: 'Day-Month-Year (31-12-2026)', mdy: 'Month-Day-Year (12-31-2026)', ymd: 'Year-Month-Day (2026-12-31)' };

/** The form, in host. fresh: a new install, where choosing a country fills in everything it can. Returns { body() } for saving. */
function paint(host, s, { fresh = false } = {}) {
  const countries = s.countries.map((c) => ({ ...c, shown: t(c.name) })).sort((a, b) => a.shown.localeCompare(b.shown));   // in the order of the page's language
  const rows = [
    ['currency', 'Currency for new prices', s.currency || '', [['', t('Not set: each person chooses')], ...s.currencies.map((c) => [c, c])]],
    ['date_order', 'How dates are shown', s.date_order || '', [['', t('Not set: 2026-12-31')], ...Object.entries(DATE_NAMES).map(([k, v]) => [k, t(v)])]],
    ['system', 'Age ratings (classification)', s.system, s.systems.map((x) => [x.id, t(x.name)])]
  ];
  host.innerHTML = `<div class="cty-rows">
    <label class="field"><span>Country</span><select class="select" data-cty="country"><option value="">${esc(t('Not set'))}</option>${countries.map((c) => `<option value="${c.code}"${c.code === s.country ? ' selected' : ''}>${esc(c.shown)}</option>`).join('')}</select></label>
    ${rows.map(([key, text, value, options]) => `<div><label class="field"><span>${text}</span><select class="select" data-cty="${key}">${options.map(([v, name]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select></label>
      <label class="cty-suggest hidden" data-suggest="${key}"><input type="checkbox" /> <span></span></label></div>`).join('')}
    <p class="hint" style="margin:0">Changing the age ratings shows ratings with the other board's labels and chooses fetched ratings again. Ratings an admin set stay at the same level, and age limits go by the new ratings.</p>
  </div>`;
  const saved = { currency: s.currency || '', date_order: s.date_order || '', system: s.system };
  const nameOf = (key, v) => [...$(`[data-cty="${key}"]`, host).options].find((o) => o.value === v)?.textContent || v;

  const suggest = (choosing) => {
    const c = s.countries.find((x) => x.code === $('[data-cty="country"]', host).value);
    for (const key of Object.keys(saved)) {
      const row = $(`[data-suggest="${key}"]`, host), box = $('input', row), select = $(`[data-cty="${key}"]`, host);
      const want = c?.[key] || '';
      // A country chosen just now fills what has never been set (on a new install, everything); what was set before is only changed when ticked.
      if (choosing) select.value = want && (fresh || !saved[key]) ? want : saved[key];
      const offer = Boolean(want) && want !== saved[key];
      row.classList.toggle('hidden', !offer);
      if (c && !c.system && key === 'system') {
        row.classList.remove('hidden'); box.classList.add('hidden');
        $('span', row).textContent = t('game-sauce has no rating board of {country}\'s own: choose the one you want.', { country: t(c.name) });
        continue;
      }
      box.classList.remove('hidden');
      if (offer) { $('span', row).textContent = t('Use the suggestion for {country}: {value}', { country: t(c.name), value: nameOf(key, want) }); box.checked = select.value === want; box.onchange = () => { select.value = box.checked ? want : saved[key]; }; }
    }
  };
  $('[data-cty="country"]', host).addEventListener('change', () => suggest(true));
  for (const key of Object.keys(saved)) {
    $(`[data-cty="${key}"]`, host).addEventListener('change', () => suggest(false));
  }
  suggest(false);
  return { body: () => Object.fromEntries($$('[data-cty]', host).map((el) => [el.dataset.cty, el.value])) };
}

const save = async (ctx, form) => {
  await ctx.api('/locale', { method: 'PUT', body: JSON.stringify(form.body()) });
  ctx.toast(t('Saved'));
  await ctx.onChanged?.();
};

export async function initCountryPanel(ctx) {
  const host = $('#country-body');
  if (!host) return;
  let s;
  try { s = await ctx.api('/locale'); } catch (err) { host.textContent = err.message; return; }
  const form = paint(host, s);
  host.insertAdjacentHTML('beforeend', '<div class="cty-actions"><button type="button" class="btn btn-primary" id="cty-save">Save</button></div>');
  $('#cty-save', host).onclick = async () => {
    try { await save(ctx, form); await initCountryPanel(ctx); } catch (err) { ctx.toast(err.message, true); }
  };
}

/** A brand new install: ask the admin for the country once. "Not now" also stops it asking; Settings > Country and formats is always there. */
export async function askForCountry(ctx) {
  let s;
  try { s = await ctx.api('/locale'); } catch { return; }
  if (!s.ask || $('#cty-ask')) return;
  const box = document.createElement('div');
  box.id = 'cty-ask'; box.className = 'cty-ask';
  box.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="cty-ask-title">
    <h3 id="cty-ask-title">Where are you?</h3>
    <p class="hint">This sets the currency, how dates are shown and which age ratings are used. You can change it at any time under Settings > Country and formats.</p>
    <div data-cty-form></div>
    <div class="cty-actions"><button type="button" class="btn btn-primary" data-cty-save>Save</button><button type="button" class="btn" data-cty-later>Not now</button></div></div>`;
  document.body.append(box);
  const form = paint($('[data-cty-form]', box), s, { fresh: true });
  $('[data-cty="country"]', box).focus();
  $('[data-cty-save]', box).onclick = async () => { try { await save(ctx, form); box.remove(); } catch (err) { ctx.toast(err.message, true); } };
  $('[data-cty-later]', box).onclick = async () => { box.remove(); try { await ctx.api('/locale/question', { method: 'DELETE' }); } catch { /* asked again next time */ } };
}
