// Tools > PC Games: "Get my PC games". The button opens a gamesauce://library link; the launcher on that PC reads the store launchers and sends
// the list (src/lib/pcgames.js), which is shown here to choose from. Nothing is saved until Add is pressed.
import { pcId } from './pc-id.js';
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (x) => Number(x || 0).toLocaleString();
let asking = 0;   // only the newest press keeps waiting

export function initPcGames({ api, toast, onSaved }) {
  const state = $('#pc-state'), box = $('#pc-preview');

  const paint = (p) => {
    if (!p.waiting) { box.innerHTML = ''; return; }
    const problems = p.problems.map((x) => `<p class="note pc-problem">${esc(x)}</p>`).join('');
    if (!p.stores.length) { box.innerHTML = `${problems}<p class="note">No store games were found on that PC.</p>`; return; }
    const installed = p.installed ? `<p class="note">Installed on this PC: ${n(p.installed)}. Their Play buttons are on already.</p>` : '';
    box.innerHTML = `${problems}${installed}${p.stores.map((s) => `
      <div class="pc-store" data-source="${esc(s.source)}">
        <label class="policy-row"><input type="checkbox" class="pc-take"${s.source === 'xbox' ? '' : ' checked'} />
          <span><b>${esc(s.label)}</b>: ${n(s.new.length)} new, ${n(s.updated)} with more play time, ${n(s.unchanged)} unchanged</span></label>
        ${s.source === 'xbox' ? '<p class="hint">This is the Xbox list GOG Galaxy holds. It may include games you do not own, or miss some, so it is off unless you tick it.</p>' : ''}
        ${s.new.length ? `<details><summary>Choose which new games</summary><div class="pc-games">${s.new.map((g) => `
          <label><input type="checkbox" class="pc-game" value="${esc(g.key)}" checked /> <span translate="no">${esc(g.name)}</span></label>`).join('')}</div></details>` : ''}
      </div>`).join('')}
      <div class="dg-actions">
        <button class="btn btn-primary" type="button" id="pc-add">Add to my Digital library</button>
        <button class="btn" type="button" id="pc-discard">Discard</button>
      </div>`;
    $('#pc-discard', box).onclick = async () => { try { paint(await api('/digital/pc', { method: 'DELETE' })); state.textContent = ''; } catch (err) { toast(err.message, true); } };
    $('#pc-add', box).onclick = async (e) => {
      const taken = [...box.querySelectorAll('.pc-store')].filter((el) => $('.pc-take', el).checked);
      const sources = taken.map((el) => el.dataset.source);
      const skip = taken.flatMap((el) => [...el.querySelectorAll('.pc-game:not(:checked)')].map((i) => i.value));
      e.target.disabled = true;
      try {
        const r = await api('/digital/pc/apply', { method: 'POST', body: JSON.stringify({ sources, skip }) });
        box.innerHTML = '';
        state.textContent = `Done: ${n(r.added)} games added, ${n(r.updated)} updated.`;
        onSaved?.();
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    };
  };

  $('#pc-setup').onclick = () => { location.href = 'gamesauce://configure?' + new URLSearchParams({ server: location.origin }); };
  $('#pc-get').onclick = async () => {
    const mine = ++asking;
    try {
      const before = (await api('/digital/pc')).at || null;
      const { token } = await api('/digital/pc/link', { method: 'POST', body: JSON.stringify({ pc: pcId() }) });
      state.textContent = 'Asking the launcher on this PC…';
      box.innerHTML = '';
      location.href = 'gamesauce://library?' + new URLSearchParams({ server: location.origin, token });
      for (let i = 0; i < 150; i++) {
        await new Promise((ok) => setTimeout(ok, 2000));
        if (mine !== asking || !state.isConnected) return;
        const p = await api('/digital/pc');
        if (p.waiting && p.at !== before) { state.textContent = 'Choose what to add.'; onSaved?.(); return paint(p); }
      }
      state.textContent = 'Nothing came back. Check that the launcher is installed and set up on this PC (press Set up this PC).';
    } catch (err) { state.textContent = err.message; }
  };

  api('/digital/pc').then(paint).catch(() => {});   // a list that is still waiting is shown again
}
