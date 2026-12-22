// The floating progress pill for Digital and Physical lookups: the same one the ROM Library shows, so it stays in view on every page.
import { t } from './i18n.js';
const watching = new Map();

/** Show the pill while job is running. name: 'Digital' | 'Physical'; read() -> the job again; done(job) once it has finished. */
export function watchLookup(name, job, read, done) {
  if (!job?.running || watching.has(name)) return;
  watching.set(name, true);
  const pill = document.createElement('div');
  pill.className = 'enrich-pill lookup-pill';
  pill.innerHTML = '<div class="ep-text"></div><div class="ep-bar"><i></i></div>';
  // above any pill already there
  const below = document.querySelectorAll('.enrich-pill').length;
  if (below) pill.style.marginBottom = `${below * 4.5}rem`;
  document.body.appendChild(pill);
  const paint = (j) => {
    pill.querySelector('.ep-text').textContent = [`${t('Fetching metadata')} (${t(name).toUpperCase()}) ${j.done} / ${j.total}`, t('Updated: {count}', { count: j.found })].join(' · ');
    pill.querySelector('.ep-bar i').style.width = `${j.total ? Math.min(100, Math.round((100 * j.done) / j.total)) : 0}%`;
  };
  paint(job);
  const next = () => setTimeout(async () => {
    let j;
    try { j = await read(); } catch { return next(); }
    if (j?.running) { paint(j); return next(); }
    pill.remove(); watching.delete(name);
    if (j) done(j);
  }, 2000);
  next();
}
