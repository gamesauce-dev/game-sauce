// Settings > Game assets > Game Videos, the first card: where the videos are stored, and moving them somewhere else (src/lib/videomigrate.js).
// Written to be followed without instructions: choose the new location, see the checks, start, watch, check the result, then remove the old copies.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const n = (v) => Number(v || 0).toLocaleString();
export const size = (b) => {
  const v = Number(b || 0);
  return v >= 1024 ** 3 ? `${(v / 1024 ** 3).toFixed(1)} GB` : v >= 1024 ** 2 ? `${(v / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(v / 1024)} KB`;
};
export const hint = (html) => `<p class="hint" style="margin:0">${html}</p>`;
export const warn = (html) => `<p style="margin:0"><b>${html}</b></p>`;
export const spin = (text) => hint(`<span class="spin" aria-hidden="true"></span>${text}`);
export const line = (...sentences) => sentences.filter(Boolean).map((s) => `<span>${s}</span>`).join(' ');   // each sentence is its own piece of text, so each is translated
const path_ = (p) => `<code translate="no">${esc(p)}</code>`;
const row = (html) => `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${html}</div>`;
const tick = (ok, ...text) => `<li style="list-style:none;margin:4px 0"><b aria-hidden="true">${ok ? '✓' : '✕'}</b> ${line(...text)}</li>`;
const fileList = (items) => `<ul class="hint" style="margin:4px 0 0 1.1rem">${items.map((i) => (typeof i === 'string' ? `<li translate="no">${esc(i)}</li>` : `<li><span translate="no">${esc(i.file)}</span>: <span>${esc(i.reason)}</span></li>`)).join('')}</ul>`;

/** The room a job needs, said the same way everywhere. */
export const spaceLines = (s) => (s.need_bytes
  ? [`Space needed: ${size(s.need_bytes)}.`, `Must be free before it can start (the space needed plus 10%): ${size(s.required_bytes)}.`, s.free_bytes === null ? 'The free space could not be read.' : `Free now: ${size(s.free_bytes)}.`]
  : ['No extra disk space is expected to be needed.']);

/** Draw the card into `host`. info: what /video-library says. again() redraws the whole screen. */
export function paintVideoFolder(ctx, host, info, again, onDone) {
  if (!info.can_manage) {
    host.innerHTML = info.available ? hint('The video folder is ready.') : warn('The video folder is not available, so videos cannot be added. Tell an admin.');
    return;
  }
  host.innerHTML = `
    <h3 style="margin:0">Where your videos are stored</h3>
    <p style="margin:0;font-size:1.05em">${path_(info.folder)}${info.is_default ? ' <span class="note">(the standard place, inside game-sauce storage)</span>' : ''}</p>
    ${info.available ? '' : warn('game-sauce cannot reach this folder. Nothing has been forgotten. Check that its drive or share is connected.')}
    ${hint(line(`Videos stored here: ${n(info.in_folder)}.`, `Their size: ${size(info.in_folder_bytes)}.`, info.free_bytes === null ? '' : `Free space: ${size(info.free_bytes)}.`))}
    ${info.in_folder_missing ? warn(`Videos that cannot be found: ${n(info.in_folder_missing)}.`) : ''}
    ${info.low_space ? warn('Less than 5 GB is free where the videos are kept.') : ''}
    ${hint('Backups of game-sauce do not include videos or music. Back up this folder yourself.')}
    <div id="gv-move" style="display:grid;gap:10px"></div>
    <details id="gv-change"><summary>Did you move this folder yourself, or reconnect its drive under another name?</summary>
      <div style="display:grid;gap:10px;margin-top:8px">
        ${hint('Use this only when the videos are already in the other place. It copies nothing: it tells game-sauce where to look.')}
        <label class="field"><span>Full path of the folder the videos are in now (leave empty for the standard place)</span><input id="gv-path" value="${info.is_default ? '' : esc(info.folder)}" autocomplete="off" spellcheck="false" /></label>
        <div><button class="btn" type="button" id="gv-check">Find my videos there</button></div>
        <div id="gv-found" style="display:grid;gap:8px"></div>
      </div></details>`;
  wireReconnect(ctx, host, again, onDone);
  const box = $('#gv-move', host);
  let timer = null, shown = '';
  const refresh = async () => {
    clearTimeout(timer);
    if (!host.isConnected) return;
    let m;
    try { m = await ctx.api('/video-library/migration'); } catch (err) { box.innerHTML = hint(esc(err.message)); return; }
    const running = ['copying', 'checking', 'removing'].includes(m.state);
    if (shown && ['copying', 'checking', 'removing'].includes(shown) && !running) { onDone(); again(); return; }   // it has just finished: the whole screen says where the videos are now
    shown = m.state;
    paintMove(ctx, box, m, info, refresh);
    if (running) timer = setTimeout(refresh, 1000);
  };
  refresh();
}

function paintMove(ctx, box, m, info, refresh) {
  const post = async (url, body) => {
    try { await ctx.api(url, { method: 'POST', body: JSON.stringify(body || {}) }); refresh(); }
    catch (err) { ctx.toast(err.message, true); }
  };
  if (m.state === 'copying' || m.state === 'checking') {
    box.innerHTML = `<h4 style="margin:0">Step 2 of 3: moving your videos</h4>
      <progress max="${m.total || 1}" value="${m.done}" style="width:100%"></progress>
      ${m.state === 'checking' ? spin('Checking that every video arrived…') : hint(line(`Videos done: ${n(m.done)} of ${n(m.total)}.`, `Copied so far: ${size(m.done_bytes)} of ${size(m.total_bytes)}.`, m.failed ? `Failed: ${n(m.failed)}.` : ''))}
      ${hint(line('Your videos keep playing while this runs. You can leave this page and come back.', 'Adding and downloading videos waits until it has finished.'))}
      ${row('<button class="btn" type="button" id="gv-stop">Stop</button>')}`;
    $('#gv-stop', box).onclick = () => post('/video-library/migration/stop');
    return;
  }
  if (m.state === 'removing') {
    box.innerHTML = `<h4 style="margin:0">Removing the old copies</h4>
      <progress max="${m.removal.total || 1}" value="${m.removal.done}" style="width:100%"></progress>
      ${hint(`Checked: ${n(m.removal.done)} of ${n(m.removal.total)}.`)}`;
    return;
  }
  if (m.state === 'switched') {
    box.innerHTML = `<h4 style="margin:0">Step 3 of 3: check, then remove the old copies</h4>
      <ul style="margin:0;padding:0">
        ${tick(true, `Videos copied and checked: ${n(m.checked)} of ${n(m.total)}.`)}
        ${tick(true, 'game-sauce now uses the new location.')}
      </ul>
      ${m.error ? warn(esc(m.error)) : ''}
      ${hint(line('The old copies are still here:', path_(m.from)))}
      ${warn('Play a few of your videos now. When you are happy, remove the old copies.')}
      ${row('<button class="btn btn-primary" type="button" id="gv-remove">Remove the old copies</button><button class="btn" type="button" id="gv-keep">Keep the old copies</button>')}
      <div id="gv-remove-ask" style="display:grid;gap:8px"></div>
      ${report(m)}`;
    $('#gv-keep', box).onclick = () => post('/video-library/migration/keep-old');
    $('#gv-remove', box).onclick = () => {
      const ask = $('#gv-remove-ask', box);
      ask.innerHTML = `<label class="policy-row"><input type="checkbox" id="gv-remove-ok" /> <span>I have played some videos from the new location. Remove the old copies.</span></label>
        ${hint('Each old video is removed only if its copy in the new location is there and the same. This cannot be undone.')}
        ${row('<button class="btn btn-primary" type="button" id="gv-remove-yes" disabled>Yes, remove them</button>')}`;
      $('#gv-remove-ok', ask).onchange = (e) => { $('#gv-remove-yes', ask).disabled = !e.target.checked; };
      $('#gv-remove-yes', ask).onclick = () => post('/video-library/migration/remove-old', { confirm: true });
    };
    return;
  }
  const unfinished = m.state === 'stopped' || m.state === 'failed';
  box.innerHTML = `
    ${unfinished ? `<div style="display:grid;gap:8px">
      ${warn(m.state === 'failed' ? 'The move did not finish. Your videos are still used from where they were.' : m.interrupted ? 'The move was interrupted by a restart. Your videos are still used from where they were.' : 'You stopped the move. Your videos are still used from where they were.')}
      ${m.error ? hint(esc(m.error)) : ''}
      ${hint(line(`Videos done: ${n(m.done)} of ${n(m.total)}.`, 'To carry on, press the button below. Videos already copied are not copied again.'))}
      ${row('<button class="btn btn-primary" type="button" id="gv-resume">Carry on with this move</button>')}
      ${report(m)}</div>` : ''}
    ${row(`<button class="btn${unfinished ? '' : ' btn-primary'}" type="button" id="gv-open"${info.available ? '' : ' disabled'}>${unfinished ? 'Move to a different location' : 'Move videos to another location'}</button>`)}
    <div id="gv-steps" style="display:grid;gap:10px"></div>
    ${m.state === 'removed' || m.state === 'kept' ? report(m) : ''}`;
  const steps = $('#gv-steps', box);
  $('#gv-open', box).onclick = () => stepChoose(ctx, steps, '', refresh);
  const resume = $('#gv-resume', box);
  if (resume) resume.onclick = () => stepChoose(ctx, steps, m.to, refresh, true);
}

/** Step 1: choose the new location and see every check before anything moves. */
function stepChoose(ctx, host, to, refresh, checkNow = false) {
  host.innerHTML = `<h4 style="margin:0">Step 1 of 3: choose the new location</h4>
    ${hint('Choose an empty folder. Its drive must already be connected to the server, and game-sauce must be allowed to add and remove files there.')}
    <label class="field"><span>New location (full path on the server)</span><div class="wz-path"><input id="gv-to" value="${esc(to)}" placeholder="/mnt/videos   or   D:\\Videos" autocomplete="off" spellcheck="false" /><button class="btn" type="button" id="gv-browse">Browse…</button></div></label>
    <div class="wz-browser hidden" id="gv-browser"><div class="wz-bpath" id="gv-bpath"></div><div class="wz-bdirs" id="gv-bdirs"></div>
      <div class="wz-row"><button class="btn btn-sm" type="button" id="gv-bup">↑ Up</button><button class="btn btn-sm btn-primary" type="button" id="gv-buse">Use this folder</button><button class="btn btn-sm btn-ghost" type="button" id="gv-bcancel">Cancel</button></div></div>
    ${row('<button class="btn btn-primary" type="button" id="gv-move-check">Check this location</button>')}
    <div id="gv-checks" style="display:grid;gap:8px"></div>`;
  const input = $('#gv-to', host), out = $('#gv-checks', host), browser = $('#gv-browser', host);
  input.oninput = () => { out.innerHTML = ''; };
  let here = null, parent = null;
  const browse = async (p) => {
    try {
      const d = await ctx.api(`/sources/browse${p ? `?path=${encodeURIComponent(p)}` : ''}`);
      here = d.path; parent = d.parent;
      $('#gv-bpath', host).textContent = d.path;
      $('#gv-bdirs', host).innerHTML = d.dirs.length ? d.dirs.map((x) => `<button type="button" class="browser-dir" data-dir="${esc(x.path)}"><span aria-hidden="true">🗀</span><span class="browser-dir-name" translate="no">${esc(x.name)}</span><span class="browser-dir-go">›</span></button>`).join('') : '<div class="side-empty">No subfolders here: use this folder as it is.</div>';
      host.querySelectorAll('#gv-bdirs .browser-dir').forEach((b) => { b.onclick = () => browse(b.dataset.dir); });
      $('#gv-bup', host).disabled = !parent;
      browser.classList.remove('hidden');
    } catch (err) { ctx.toast(err.message, true); }
  };
  $('#gv-browse', host).onclick = () => browse(input.value.trim() || null);
  $('#gv-bup', host).onclick = () => { if (parent) browse(parent); };
  $('#gv-bcancel', host).onclick = () => browser.classList.add('hidden');
  $('#gv-buse', host).onclick = () => { if (here) { input.value = here; out.innerHTML = ''; } browser.classList.add('hidden'); };

  const check = async () => {
    out.innerHTML = spin('Checking…');
    try {
      const c = await ctx.api('/video-library/migration/check', { method: 'POST', body: JSON.stringify({ to: input.value.trim() }) });
      if (!c.available) { out.innerHTML = warn('The folder your videos are in now cannot be reached, so they cannot be moved.'); return; }
      out.innerHTML = `<ul style="margin:0;padding:0">
          ${c.location.ok ? tick(true, 'The folder is empty, and game-sauce can add and remove files in it.') : tick(false, esc(c.location.message))}
          ${c.space ? tick(c.space.fits, c.space.fits ? 'There is enough space.' : 'There is not enough space.', ...spaceLines(c.space)) : ''}
          ${c.outside ? tick(false, `Older videos not in the video folder yet: ${n(c.outside)}.`, 'Bring them in first, using the buttons further down this page, so none are left behind.') : tick(true, 'No older videos would be left behind.')}
          ${c.missing ? tick(false, `Videos that cannot be found: ${n(c.missing)}.`, 'They cannot be moved.') : tick(true, `All videos were found: ${n(c.count)} (${size(c.bytes)}).`)}
        </ul>
        ${c.missing ? `<details><summary>Show the videos that cannot be found</summary>${fileList(c.missing_list)}</details><label class="policy-row"><input type="checkbox" id="gv-accept" /> <span>Move without the videos that cannot be found. Their records are kept.</span></label>` : ''}
        ${c.ready ? hint(line('Your videos will be copied and checked. They stay where they are now until you choose to remove them.', `Videos to move: ${n(c.count)} (${size(c.bytes)}).`)) : warn('Put right what is marked ✕, then check again.')}
        ${row(`<button class="btn btn-primary" type="button" id="gv-start"${c.ready && !c.missing ? '' : ' disabled'}>Start moving</button>`)}`;
      const accept = $('#gv-accept', out), start = $('#gv-start', out);
      if (accept) accept.onchange = () => { start.disabled = !(c.ready && accept.checked); };
      start.onclick = async () => {
        start.disabled = true;
        try { await ctx.api('/video-library/migration/start', { method: 'POST', body: JSON.stringify({ to: input.value.trim(), accept_missing: Boolean(accept?.checked) }) }); refresh(); }
        catch (err) { ctx.toast(err.message, true); check(); }
      };
    } catch (err) { out.innerHTML = hint(esc(err.message)); }
  };
  $('#gv-move-check', host).onclick = check;
  if (checkNow) check();
}

function report(m) {
  const when = (t) => (t ? new Date(t).toLocaleString() : '');
  const r = m.removal;
  return `<details${m.state === 'failed' ? ' open' : ''}><summary>Report of the last move</summary><div style="display:grid;gap:4px;margin-top:6px">
    ${hint(line('From:', path_(m.from)))}${hint(line('To:', path_(m.to)))}
    ${hint(line(`Started: ${esc(when(m.started_at))}.`, m.finished_at ? `Ended: ${esc(when(m.finished_at))}.` : ''))}
    ${hint(line(`Videos to move: ${n(m.total)} (${size(m.total_bytes)}).`, `Copied: ${n(m.copied)}.`, `Already there: ${n(m.already_there)}.`, `Checked in the new location: ${n(m.checked)}.`, `Failed: ${n(m.failed)}.`))}
    ${m.failures?.length ? fileList(m.failures) : ''}
    ${m.missing ? `${hint(`Not moved because they could not be found: ${n(m.missing)}.`)}${fileList(m.missing_list)}` : ''}
    ${m.state === 'kept' ? hint('You chose to keep the old copies.') : ''}
    ${r?.finished_at ? `${hint(line(`Old copies removed: ${n(r.removed)}.`, `Old copies left in place: ${n(r.kept)}.`, r.other_files ? `Other files in the old location, not touched: ${n(r.other_files)}.` : ''))}${r.kept_list?.length ? fileList(r.kept_list) : ''}` : ''}
  </div></details>`;
}

/** For a folder already moved by hand: say what is found there, then use it. Nothing is copied. */
function wireReconnect(ctx, host, again, onDone) {
  const input = $('#gv-path', host), found = $('#gv-found', host);
  input.oninput = () => { found.innerHTML = ''; };
  $('#gv-check', host).onclick = async () => {
    found.innerHTML = spin('Checking…');
    try {
      const p = await ctx.api('/video-library/folder', { method: 'POST', body: JSON.stringify({ folder: input.value.trim() }) });
      found.innerHTML = `${hint(path_(p.folder))}
        ${hint(line(`Videos found: ${n(p.found)}. Missing: ${n(p.missing)}.`))}
        ${p.missing ? warn('Some videos are not in this folder, so they would not play. If you want to copy your videos to a new place, use Move videos to another location instead.') : ''}
        ${row('<button class="btn" type="button" id="gv-use">Use this folder</button>')}`;
      $('#gv-use', found).onclick = async () => {
        try { await ctx.api('/video-library/folder', { method: 'POST', body: JSON.stringify({ folder: input.value.trim(), apply: true }) }); ctx.toast('Video folder chosen'); onDone(); again(); }
        catch (err) { ctx.toast(err.message, true); }
      };
    } catch (err) { found.innerHTML = hint(esc(err.message)); }
  };
}
