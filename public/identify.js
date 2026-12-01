// "Identify this game": the Library's manual match, shared by the pages that keep games with no ROM behind them (Physical and Digital).
// Search TheGamesDB, IGDB or LaunchBox by title (and platform), pick the right entry, and the page puts its details and cover on the game.
// The search itself is the Library's own (POST /metadata/search); what picking an entry does is up to the page (onPick).
import { groupedOptions, orderPlatforms, familyOf } from './platform-order.js';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sorter = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;

/** <option>s for every Library platform, grouped by family. any: adds "Any platform" first. */
export function platformSelect(selected, { any = false } = {}) {
  return (any ? '<option value="all">Any platform</option>' : '') + groupedOptions((window.__platformsCache || []).filter((x) => x.slug !== 'other'), { selected });
}

/* A type-to-find box in place of a long <select> (which can only jump by first letter): type any part of a name and the list narrows, pick one, or type it in full.
   The visible box has no name; the hidden one carries the value (the slug / id) that the form sends, and is empty until what was typed is one of the options. */
let comboN = 0;
export function platformOptions() {
  return orderPlatforms((window.__platformsCache || []).filter((x) => x.slug !== 'other')).map((p) => ({ value: p.slug, label: p.name, hint: familyOf(p) }));
}
export function comboHtml({ name = 'platform', options, selected = '', placeholder = 'Type to find…', required = true }) {
  const id = `combo-${name}-${++comboN}`, cur = options.find((o) => o.value === selected);
  return `<input type="text" class="combo-text" data-combo="${name}" list="${id}" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" value="${esc(cur?.label || '')}"${required ? ' required' : ''} />`
    + `<input type="hidden" name="${name}" value="${esc(cur?.value || '')}" />`
    + `<datalist id="${id}">${options.map((o) => `<option value="${esc(o.label)}"${o.hint ? ` label="${esc(o.hint)}"` : ''}></option>`).join('')}</datalist>`;
}
export function wireCombo(form, name, options, what = 'platform') {
  const text = form.querySelector(`[data-combo="${name}"]`), hid = form.elements[name]; if (!text || !hid) return;
  const find = () => {
    const t = text.value.trim().toLowerCase(); if (!t) return null;
    const exact = options.find((o) => o.label.toLowerCase() === t); if (exact) return exact;
    const part = options.filter((o) => o.label.toLowerCase().includes(t)); return part.length === 1 ? part[0] : null;   // one clear match is taken
  };
  const sync = (commit) => { const o = find(); hid.value = o?.value || ''; if (commit && o) text.value = o.label; text.setCustomValidity(o || !text.value.trim() ? '' : `Choose a ${what} from the list`); };
  text.addEventListener('input', () => sync(false)); text.addEventListener('change', () => sync(true)); sync(false);
  // A filled box would offer only what it already says. Going into it empties it, so every platform is offered again;
  // leaving without choosing one puts back what was there.
  let was = '';
  const placeholder = text.placeholder;
  const restore = () => { if (was && !find()) { text.value = was; sync(true); } was = ''; text.placeholder = placeholder; };
  const open = () => { if (!text.value || !find()) return; was = text.value; text.placeholder = was; text.value = ''; };
  text.addEventListener('focus', open);
  text.addEventListener('click', open);   // it may still have the focus from the last choice
  text.addEventListener('blur', restore);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') restore(); });
}

const PROVIDERS = [['thegamesdb', 'TheGamesDB'], ['igdb', 'IGDB'], ['launchbox', 'LaunchBox']];

/** The section's markup. idp is a prefix for the element ids (so two pages never clash), platform a Library platform slug for the platform box. */
export function identifyBlock({ idp, title, platform, prefs }) {
  const prov = prefs?.identify_provider || 'thegamesdb';
  return `
    <div class="section-label">Identify this game</div>
    <div class="panel" style="padding:12px">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="${idp}-id-q" class="search" style="flex:1;min-width:180px" type="search" placeholder="Title to search…" value="${esc(title)}" autocomplete="off" />
        <div class="provpick" id="${idp}-id-prov" data-value="${esc(prov)}" title="Which catalogue to search — click ☆ to make one your default"></div>
        <select id="${idp}-id-plat" class="select" style="max-width:190px">${platformSelect(platform, { any: true })}</select>
        <button class="btn" id="${idp}-id-go">Search</button>
      </div>
      <div id="${idp}-id-list" class="results" style="margin-top:10px"></div>
    </div>`;
}

/** The provider drop-down with a star on each entry, as in the Library: the starred one is your default (saved for you, chosen on every game). Reads like a field: el.value. */
export function wireProviderPicker(el, ctx) {
  if (!el) return;
  const fav = () => ctx.state?.prefs?.identify_provider || null;
  el.value = el.dataset.value || fav() || PROVIDERS[0][0];
  const draw = (open) => {
    const cur = PROVIDERS.find(([id]) => id === el.value) || PROVIDERS[0];
    el.innerHTML = `
      <button type="button" class="select provpick-btn" aria-haspopup="listbox" aria-expanded="${open}">${esc(cur[1])}${fav() === cur[0] ? ' ★' : ''} ▾</button>
      ${open ? `<div class="provpick-menu" role="listbox">${PROVIDERS.map(([id, label]) => `
        <div class="provpick-opt ${id === el.value ? 'is-cur' : ''}" role="option" data-pick="${id}">
          <span class="provpick-name">${esc(label)}</span>
          <button type="button" class="provpick-star ${fav() === id ? 'on' : ''}" data-star="${id}" title="${fav() === id ? 'Default provider — click to clear' : 'Make this my default provider'}" aria-label="Toggle default">${fav() === id ? '★' : '☆'}</button>
        </div>`).join('')}</div>` : ''}`;
    $('.provpick-btn', el).onclick = (e) => { e.stopPropagation(); draw(!open); };
    $$('[data-pick]', el).forEach((row) => row.addEventListener('click', (e) => { if (e.target.closest('[data-star]')) return; el.value = row.dataset.pick; draw(false); }));
    $$('[data-star]', el).forEach((b) => b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = b.dataset.star, next = fav() === id ? null : id;
      try {
        await ctx.api('/prefs/identify_provider', { method: 'PUT', body: JSON.stringify({ value: next }) });
        ctx.state.prefs = { ...(ctx.state.prefs || {}), identify_provider: next };
        if (!next) delete ctx.state.prefs.identify_provider;
        if (next) el.value = next;
        ctx.toast(next ? `${PROVIDERS.find(([x]) => x === next)[1]} is now your default provider` : 'Default provider cleared');
        draw(true);
      } catch (err) { ctx.toast(err.message, true); }
    }));
  };
  draw(false);
  const closeMenu = (e) => { if (!el.contains(e.target) && $('.provpick-menu', el)) draw(false); };
  document.addEventListener('click', closeMenu);
  new MutationObserver(() => { if (!document.body.contains(el)) document.removeEventListener('click', closeMenu); }).observe(document.body, { childList: true, subtree: true });
}

/** Make the section work. onPick(candidate) puts the entry on the game (and redraws); a failure is shown and the search runs again. */
export function wireIdentify(root, { idp, ctx, onPick }) {
  const q = $(`#${idp}-id-q`, root), list = $(`#${idp}-id-list`, root);
  wireProviderPicker($(`#${idp}-id-prov`, root), ctx);
  const run = async () => {
    const text = q.value.trim(); if (!text) return ctx.toast('Type a title to search for', true);
    const provider = $(`#${idp}-id-prov`, root).value, label = { igdb: 'IGDB', launchbox: 'LaunchBox' }[provider] || 'TheGamesDB';
    list.innerHTML = `<div class="side-empty">Searching ${label}…</div>`;
    try {
      const data = await ctx.api('/metadata/search', { method: 'POST', body: JSON.stringify({ q: text, platform: $(`#${idp}-id-plat`, root).value || 'all', provider }) });
      if (!data.items?.length) { list.innerHTML = `<div class="side-empty">${esc(data.error || 'No matches — try fewer words, another platform, or the other provider.')}</div>`; return; }
      list.innerHTML = data.items.map((c, i) => `
        <button class="result-row ${c.has_cover ? 'ok' : 'skip'}" data-cand="${i}">
          <span class="status"></span>
          ${c.cover_url ? `<img class="candidate-cover" loading="lazy" src="${esc(c.cover_url)}" alt="" onerror="this.remove()" />` : ''}
          <span class="name">${esc(c.title)}${c.release_year ? ` <span class="note">(${esc(c.release_year)})</span>` : ''}<span class="note"> · ${esc(c.source === 'igdb' ? 'IGDB' : c.source === 'launchbox' ? 'LaunchBox' : 'TGDB')}</span></span>
          <span class="note">${c.has_cover ? 'art ✓' : 'no art'}</span>
        </button>`).join('');
      $$('[data-cand]', list).forEach((btn) => btn.addEventListener('click', async () => {
        const cand = data.items[Number(btn.dataset.cand)];
        btn.disabled = true; btn.innerHTML = '<span class="status"></span><span class="name">Applying… downloading cover…</span>';
        try { await onPick(cand); ctx.toast(`Matched as “${cand.title}”`); }
        catch (err) { ctx.toast(err.message, true); btn.disabled = false; run(); }
      }));
    } catch (err) { list.innerHTML = `<div class="side-empty">${esc(err.message)}</div>`; }
  };
  $(`#${idp}-id-go`, root).onclick = run;
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
}
