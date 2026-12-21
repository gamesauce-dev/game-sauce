// The guided tours: one real button at a time is left lit while the rest of the page dims, with a short note about what it is for.
// The welcome tour follows the setup cards (public/app.js, startWelcome) and the admin tour follows that for a new admin; both can be run again
// from Settings > Welcome tour. A stop whose button is not on screen (another look, a role that does not have it) is left out.
import { t } from './i18n.js';

const $ = (s, r = document) => r.querySelector(s);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/* ───────── where things are ───────── */

// A page's button in the navigation: Modern's top bar, or Classic's sidebar.
const nav = (view) => [`#modern-bar .mb-navbtn[data-mview="${view}"]`, `.nav-item[data-view="${view}"]`, `#play-topbar .nav-item[data-view="${view}"]`];

const STOPS = {
  home: { find: nav('home'), title: 'Home', text: 'What is new, and what you were playing.' },
  library: { find: nav('library'), title: 'ROM Library', text: 'Your games appear here. Search them, filter by platform, play them, and more.' },
  digital: { find: nav('digital'), title: 'Digital Library', text: 'The games you own in Steam and other stores.' },
  physical: { find: nav('physical'), title: 'Physical Library', text: 'The boxed games on your shelves.' },
  collections: { find: nav('collections'), title: 'Collections', text: 'Group games into your own sets.' },
  sources: { find: nav('sources'), title: 'Sources', text: 'Add game ROMs from folders where you already have them stored. They remain in-situ.' },
  upload: { find: nav('upload'), title: 'Add ROMs', text: 'Or upload games for game-sauce to store itself.' },
  emulators: { find: nav('emulators'), title: 'Emulators', text: 'A central place to store emulators and BIOS files, to download and use for playing your games on your own computer.' },
  messages: { find: nav('messages'), title: 'Messages', text: 'Chat with other members of your game-sauce household.' },
  tools: { find: nav('tools'), title: 'Tools', text: 'Set up playing on your PC and a controller, add games to your digital and physical libraries, and fill in missing covers and artwork.' },
  bigscreen: { find: ['#mb-bigscreen', '#open-bigscreen'], title: 'Big Screen', text: 'The library for a TV, played with a gamepad.' },
  carousel: { find: ['#mb-carousel', '.nav-item[data-open="carousel"]'], title: 'Carousel', text: 'Browse your games as a carousel of covers and play them. Filter by platform.' },
  account: { find: ['#mb-acct-btn', '.user-row'], title: 'Your account', text: 'Your own preferences are here, and you can run this tour again at any time.' }
};

// The last stop: the light/dark and look switches. Classic is dark only, so it has just the look switch and says so.
const views = () => (document.body.classList.contains('ui-modern')
  ? { find: ['#mb-theme'], also: '#mb-gui', title: 'Views', text: 'Change between light and dark modes, and between the Modern and Classic views.' }
  : { find: ['#ui-modern-try'], title: 'Views', text: 'Change between the Modern and Classic views. Light and dark modes are in the Modern view.' });

export function welcomeStops(isAdmin) {
  const ids = isAdmin
    ? ['sources', 'upload', 'library', 'tools', 'emulators', 'collections', 'bigscreen', 'carousel', 'messages', 'account']
    : ['home', 'library', 'collections', 'digital', 'physical', 'bigscreen', 'carousel', 'messages', 'tools', 'emulators', 'account'];
  return [...ids.map((id) => (id === 'emulators' && !isAdmin ? { ...STOPS.emulators, text: 'A central place to pick emulators and BIOS files from, to download and use for playing your games on your own computer.' } : STOPS[id])), views()];
}

/** The admin's stops are inside Settings: `open(module)` shows that setting before the stop is lit. */
export function adminStops(open) {
  const tab = (id, title, text) => ({ before: () => open(id), find: [`#settings-subtiles [data-mod="${id}"]`, `#mod-${id} h3`], title, text });
  const group = (id, module, title, text) => ({ before: () => open(module), find: [`#settings-tiles [data-group="${id}"]`], title, text });
  return [
    { before: () => open('users'), find: ['#modern-bar .mb-navbtn[data-mview="settings"]', '#settings-gear'], title: 'Settings', text: 'Everything on the admin side is here, in Settings.' },
    tab('users', 'User accounts', 'Add people here, and choose who may download games.'),
    tab('groups', 'Groups and age limits', 'Limit what some people can see, by age rating or game by game.'),
    tab('providers', 'Metadata providers', 'Add keys so game-sauce can fetch covers and game details.'),
    tab('platforms', 'Platforms', 'The consoles and computers your games are filed under, and where you add more.'),
    group('assets', 'artfolders', 'Game assets', 'Bring in your own artwork, videos and music.'),
    group('tools', 'dat', 'Library tools', 'DAT files, CSV tools, age ratings and the duplicate finder.'),
    tab('backup', 'Backups', 'Save a copy of your library, now or on a schedule.'),
    group('status', 'health', 'System health', 'Problems that need attention, and reports on your library.'),
    group('security', 'audit', 'Security & activity', 'Who is signed in, and what has been done.')
  ];
}

/* ───────── showing them ───────── */

const shown = (el) => {
  if (!el || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth;
};

/** Classic on a phone keeps its sidebar off the side of the page: open it for a stop that is in it, and shut it for one that is not. */
async function sidebarFor(inSidebar) {
  const menu = $('#mobile-menu');
  if (!menu || !shown(menu)) return;
  if ((menu.getAttribute('aria-expanded') === 'true') !== inSidebar) { menu.click(); await wait(60); }
}

async function findStop(stop) {
  await stop.before?.();
  for (let tries = 0; tries < 8; tries++) {
    for (const sel of stop.find) {
      const el = $(sel);
      if (!el || !el.getClientRects().length) continue;
      await sidebarFor(Boolean(el.closest('.sidebar')));
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (shown(el)) return el;
    }
    await wait(100);
  }
  return null;
}

let running = null;

/** Runs the stops one at a time. `onFinish` runs when the last one is left with Finish (not when the tour is skipped). */
export async function runTour(stops, { onFinish, onClose } = {}) {
  running?.();
  // A stop that needs nothing opened first, and has no button anywhere on this screen, is not counted.
  const list = stops.filter((s) => s.before || s.find.some((sel) => $(sel)?.getClientRects().length));
  if (!list.length) return onFinish?.();

  const layer = document.createElement('div');
  layer.id = 'tour';
  layer.innerHTML = `<div class="tour-hole"></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div class="tour-count"></div>
      <h3 class="modal-title" id="tour-title"></h3>
      <p class="tour-text"></p>
      <div class="tour-nav">
        <button type="button" class="btn btn-ghost btn-sm" data-tour="skip">Skip tour</button>
        <span class="tour-spacer"></span>
        <button type="button" class="btn btn-sm" data-tour="back">← Back</button>
        <button type="button" class="btn btn-primary btn-sm" data-tour="next"></button>
      </div>
    </div>`;
  document.body.append(layer);
  document.body.classList.add('touring');   // the phone's sidebar jumps rather than slides, so a stop in it is lit where it ends up
  const hole = $('.tour-hole', layer), card = $('.tour-card', layer), back = $('[data-tour="back"]', layer), next = $('[data-tour="next"]', layer);
  let at = 0, target = null, busy = false, closed = false;

  const place = () => {
    if (!target?.isConnected) return;
    let r = target.getBoundingClientRect();
    const pad = 6, second = list[at]?.also && $(list[at].also);
    if (second && shown(second)) {
      const o = second.getBoundingClientRect();
      r = new DOMRect(Math.min(r.left, o.left), Math.min(r.top, o.top), Math.max(r.right, o.right) - Math.min(r.left, o.left), Math.max(r.bottom, o.bottom) - Math.min(r.top, o.top));
    }
    Object.assign(hole.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
    const w = card.offsetWidth, h = card.offsetHeight, edge = 12;
    const below = r.bottom + pad + 10, above = r.top - pad - 10 - h;
    const top = below + h <= innerHeight - edge ? below : Math.max(edge, above);
    card.style.left = `${Math.max(edge, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - edge))}px`;
    card.style.top = `${Math.min(top, Math.max(edge, innerHeight - h - edge))}px`;
  };

  const close = () => {
    if (closed) return;
    closed = true; running = null; clearInterval(follow);
    removeEventListener('resize', place); removeEventListener('scroll', place, true); document.removeEventListener('keydown', onKey, true);
    layer.remove();
    document.body.classList.remove('touring');
    sidebarFor(false);
    onClose?.();
  };
  running = close;
  const follow = setInterval(place, 200);   // a panel or the sidebar may still be moving when a stop is lit

  // Show the stop at `index`; one whose button cannot be found is dropped and the next one (in the same direction) is shown.
  const show = async (index, step) => {
    if (busy) return;
    busy = true;
    let i = index;
    while (!closed && i >= 0 && i < list.length) {
      const el = await findStop(list[i]);
      if (closed) break;
      if (el) {
        at = i; target = el;
        $('.tour-count', layer).textContent = t('{n} of {total}', { n: at + 1, total: list.length });
        $('#tour-title', layer).textContent = list[at].title;
        $('.tour-text', layer).textContent = list[at].text;
        back.classList.toggle('hidden', at === 0);
        next.toggleAttribute('data-last', at === list.length - 1);
        next.textContent = at === list.length - 1 ? 'Finish' : 'Next';
        layer.classList.add('on');
        place();
        next.focus({ preventScroll: true });
        break;
      }
      list.splice(i, 1);
      if (step < 0) i--;
    }
    busy = false;
    if (!closed && i >= list.length) { close(); onFinish?.(); }
  };

  const forward = () => { if (at >= list.length - 1) { close(); onFinish?.(); } else show(at + 1, 1); };
  const backward = () => { if (at > 0) show(at - 1, -1); };
  // The page's own keys (search, arrows through the games) are kept out while the tour is up.
  const onKey = (e) => {
    if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ') return;
    e.stopPropagation();
    if (e.key === 'Escape') close(); else if (e.key === 'ArrowRight') forward(); else if (e.key === 'ArrowLeft') backward();
  };

  layer.addEventListener('click', (e) => {
    e.stopPropagation();
    const what = e.target.closest('[data-tour]')?.dataset.tour;
    if (what === 'skip') close(); else if (what === 'next') forward(); else if (what === 'back') backward();
  });
  addEventListener('resize', place); addEventListener('scroll', place, true); document.addEventListener('keydown', onKey, true);
  await show(0, 1);
}
