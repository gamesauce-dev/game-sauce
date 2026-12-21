// The Download button in a game's details is a plain link, so the browser streams a big ROM straight to disk and tells the page nothing.
// The page puts its own id on the link and asks the server whether that response is still going (src/lib/downloadwatch.js): while it is,
// the button's icon turns.

const EVERY_MS = 1000;
const SHORTEST_MS = 1000;       // a tiny file still shows that something happened
const NEVER_STARTED_MS = 30000;
const RESUME_MS = 4000;         // a browser may drop a request and ask again for the rest: wait before calling it failed

export function initDownloadWatch({ api, toast, t }) {
  const running = new Map();   // download id → rom id

  const mark = () => {
    for (const a of document.querySelectorAll('.detail-actions a[download][data-rom]')) {
      const busy = [...running.values()].includes(Number(a.dataset.rom));
      if (busy === a.classList.contains('is-downloading')) continue;
      a.classList.toggle('is-downloading', busy);
      a.setAttribute('aria-busy', String(busy));
      const label = t(busy ? 'Downloading…' : 'Download ROM');
      a.setAttribute('aria-label', label);
      a.setAttribute('data-tip', label);
      if (a.hasAttribute('data-mtip')) a.setAttribute('data-mtip', label);   // Modern draws its own hover box from this
    }
  };

  const watch = (id) => {
    const started = Date.now();
    let failedSince = 0, errors = 0;
    const end = (message) => {
      setTimeout(() => {
        running.delete(id); mark();
        if (message) toast(t(message), true);
      }, Math.max(0, SHORTEST_MS - (Date.now() - started)));
    };
    const tick = async () => {
      let state = null;
      try { ({ state } = await api(`/roms/download-status/${id}`)); errors = 0; } catch { if (++errors >= 15) return end(); }
      if (state === 'done') return end();
      if (state === 'unknown' && Date.now() - started >= NEVER_STARTED_MS) return end('The download did not start.');
      if (state === 'failed') {
        failedSince ||= Date.now();
        if (Date.now() - failedSince >= RESUME_MS) return end('The download stopped before it finished.');
      } else if (state) failedSince = 0;
      setTimeout(tick, EVERY_MS);
    };
    setTimeout(tick, 300);
  };

  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('.detail-actions a[download][data-rom]');
    if (!a) return;
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    a.href = `/api/roms/${a.dataset.rom}/download?track=${id}`;   // read by the browser after this handler, when it follows the link
    running.set(id, Number(a.dataset.rom));
    mark();
    watch(id);
  });

  return { mark };   // call after the details are drawn again, so a running download still shows
}
