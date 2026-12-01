// Select mode in Digital and Physical (public/bulk.js), run for real against a stand-in page: picking games and pressing Delete selected must ask,
// then delete exactly what was picked. (Reading the file's text could not show that the button had stopped working.)
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.MutationObserver = class { observe() {} };
globalThis.requestAnimationFrame = (f) => setImmediate(f);
const stub = () => {
  const parts = new Map();
  return { dataset: {}, innerHTML: '', textContent: '', title: '', disabled: false, className: '', classList: { add() {}, remove() {}, toggle() {} },
    querySelector(s) { if (!parts.has(s)) parts.set(s, stub()); return parts.get(s); }, querySelectorAll: () => [], insertAdjacentElement() {}, contains: () => true, closest: () => null };
};
globalThis.document = { createElement: stub, querySelector: () => null, querySelectorAll: () => [], documentElement: {} };
const { attachBulk } = await import('../public/bulk.js');

function page(options = {}) {
  let click;
  const view = { ...stub(), addEventListener: (name, f) => { click = f; } };
  const grid = stub();
  const done = { asked: [], removed: [], toasts: [], reloads: 0 };
  attachBulk({
    view, grid, tile: '.card', barAfter: stub(), toggleSel: '[data-bulk-toggle]', where: 'your Digital library',
    keyOf: (el) => el.key, allKeys: () => ['pc:~1a2b-pc', 'playstation:ico-ps2', 'steam:620'],
    ctx: { confirmDialog: async (q) => { done.asked.push(q); return true; }, toast: (text, bad) => done.toasts.push([text, Boolean(bad)]) },
    remove: async (keys) => { done.removed.push(keys); return keys.length; }, reload: async () => { done.reloads++; },
    ...options
  });
  const press = (matches) => click({ target: { closest: (s) => matches[s] || null }, stopPropagation() {}, preventDefault() {} });
  return {
    done,
    start: () => press({ '[data-bulk-toggle]': stub() }),
    pick: (key) => press({ '.card': { key } }),
    button: (act) => press({ '[data-bulk]': { dataset: { bulk: act }, disabled: false } })
  };
}

test('Delete selected asks first, then deletes exactly the games picked, whatever their titles are', async () => {
  const p = page({ alsoGoes: 'The DLC and purchase details you recorded for them are deleted too.' });
  await p.start(); await p.pick('pc:~1a2b-pc'); await p.pick('playstation:ico-ps2');
  await p.button('delete');
  assert.equal(p.done.asked.length, 1);
  assert.match(p.done.asked[0].body, /taken out of your Digital library\. This cannot be undone\. The DLC and purchase details/);
  assert.deepEqual(p.done.removed, [['pc:~1a2b-pc', 'playstation:ico-ps2']]);
  assert.equal(p.done.reloads, 1);
});

test('Delete selected works with Select all, and says no when only Steam games are picked', async () => {
  const all = page({ deletable: (keys) => keys.filter((k) => !k.startsWith('steam:')) });
  await all.start(); await all.button('all'); await all.button('delete');
  assert.deepEqual(all.done.removed, [['pc:~1a2b-pc', 'playstation:ico-ps2']]);
  const steam = page({ deletable: (keys) => keys.filter((k) => !k.startsWith('steam:')) });
  await steam.start(); await steam.pick('steam:620'); await steam.button('delete');
  assert.equal(steam.done.removed.length, 0); assert.equal(steam.done.toasts[0][1], true);
});
