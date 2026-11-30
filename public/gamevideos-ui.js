// Tools > Game Videos: the video folder, and bringing videos into it by Move or Copy (src/routes/videolibrary.js). There is no linking.
// Nothing is moved, copied or replaced until a preview has been shown and the button pressed.
import { wireAddFolder, seenBlock } from './artimport-ui.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (v) => Number(v || 0).toLocaleString();
const size = (b) => {
  const v = Number(b || 0);
  return v >= 1024 ** 3 ? `${(v / 1024 ** 3).toFixed(1)} GB` : v >= 1024 ** 2 ? `${(v / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(v / 1024)} KB`;
};
const hint = (html) => `<p class="hint" style="margin:0">${html}</p>`;
const warn = (html) => `<p style="margin:0"><b>${html}</b></p>`;
const line = (...sentences) => sentences.filter(Boolean).map((s) => `<span>${s}</span>`).join(' ');   // each sentence is its own piece of text, so each is translated
const spin = (text) => hint(`<span class="spin" aria-hidden="true"></span>${text}`);
const PANEL = 'class="panel" style="padding:12px;display:grid;gap:10px"';

/** Draw the screen into `body`. ctx: the page's { api, toast }. onDone runs after videos were added or the folder changed. */
export async function renderGameVideos(ctx, body, { onDone = () => {}, select = '' } = {}) {
  body.innerHTML = `
    <h2 class="detail-title">Game videos</h2>
    ${hint('Every video game-sauce adds is kept in one video folder: the ones it downloads, and the ones you bring in from your own packs. Nothing in it is removed to make room.')}
    <div id="gv-folder" ${PANEL}></div>
    <div id="gv-old"></div>
    <div id="gv-add" ${PANEL}></div>
    <div id="gv-job" style="margin-top:10px" aria-live="polite"></div>`;
  let info;
  try { info = await ctx.api('/video-library'); } catch (err) { $('#gv-folder', body).innerHTML = hint(esc(err.message)); return; }
  const again = (extra = {}) => renderGameVideos(ctx, body, { onDone, ...extra });
  paintFolder(ctx, $('#gv-folder', body), info, again, onDone);
  const watch = watcher(ctx, body, async () => { onDone(); try { info = await ctx.api('/video-library'); paintFolder(ctx, $('#gv-folder', body), info, again, onDone); paintOld(ctx, $('#gv-old', body), info, watch); } catch { /* the figures stay */ } });
  paintOld(ctx, $('#gv-old', body), info, watch);
  await paintAdd(ctx, $('#gv-add', body), info, watch, again, select);
  // Opened while a run is going: follow it.
  try { const j = await ctx.api('/video-library/job'); if (j.running) watch(j); } catch { /* none */ }
}

/* ───────── the folder ───────── */

function paintFolder(ctx, host, s, again, onDone) {
  if (!s.can_manage) {
    host.innerHTML = s.available ? hint('The video folder is ready.') : warn('The video folder is not available, so videos cannot be added. Tell an admin.');
    return;
  }
  host.innerHTML = `
    <h3 style="margin:0">Video folder</h3>
    <p style="margin:0"><code translate="no">${esc(s.folder)}</code>${s.is_default ? ' <span class="note">(the default, inside game-sauce storage)</span>' : ''}</p>
    ${s.available ? '' : warn('This folder is not available, so nothing is added to it or downloaded. Every record is kept. Check its drive or share, or choose its new place below.')}
    ${hint(line(`Videos in the folder: ${n(s.in_folder)}.`, s.in_folder_missing ? `Not found there: ${n(s.in_folder_missing)}. Their records are kept.` : '', s.free_bytes === null ? '' : `Free space: ${size(s.free_bytes)}.`))}
    ${s.low_space ? warn('Less than 5 GB is free where the videos are kept.') : ''}
    ${warn('Backups do not include videos. Back up the video folder yourself.')}
    <details id="gv-change"><summary>Choose another folder, or the new place of a folder you moved</summary>
      <div style="display:grid;gap:10px;margin-top:8px">
        ${hint('To move the videos: move the whole folder yourself, keeping everything inside it as it is, then choose its new place here. Choosing a folder does not move any files. In Docker, Unraid or a Proxmox container, the folder must be visible inside it, with permission to add files.')}
        <label class="field"><span>Full path of the folder on the server (leave empty for the default)</span><input id="gv-path" value="${s.is_default ? '' : esc(s.folder)}" placeholder="/mnt/videos" autocomplete="off" spellcheck="false" /></label>
        <div><button class="btn" type="button" id="gv-check">Check folder</button></div>
        <div id="gv-found" style="display:grid;gap:8px"></div>
      </div></details>`;
  const input = $('#gv-path', host), found = $('#gv-found', host);
  input.oninput = () => { found.innerHTML = ''; };
  $('#gv-check', host).onclick = async () => {
    found.innerHTML = spin('Checking…');
    try {
      const p = await ctx.api('/video-library/folder', { method: 'POST', body: JSON.stringify({ folder: input.value.trim() }) });
      found.innerHTML = `${hint(`<code translate="no">${esc(p.folder)}</code>`)}
        ${hint(line(`Videos found: ${n(p.found)}. Missing: ${n(p.missing)}.`, p.free_bytes === null ? '' : `Free space: ${size(p.free_bytes)}.`))}
        ${p.missing ? warn('Some videos are not in this folder. Their records are kept, but they will not play from here. If you moved the folder, check that all of it arrived.') : ''}
        <div><button class="btn btn-primary" type="button" id="gv-use">Use this folder</button></div>`;
      $('#gv-use', found).onclick = async () => {
        try { await ctx.api('/video-library/folder', { method: 'POST', body: JSON.stringify({ folder: input.value.trim(), apply: true }) }); ctx.toast('Video folder chosen'); onDone(); again(); }
        catch (err) { ctx.toast(err.message, true); }
      };
    } catch (err) { found.innerHTML = hint(esc(err.message)); }
  };
}

/* ───────── videos recorded outside the folder ───────── */

function paintOld(ctx, host, s, watch) {
  if (!s.can_manage || !(s.outside_downloads || s.outside_linked || s.outside_missing)) { host.innerHTML = ''; return; }
  host.innerHTML = `<div ${PANEL}>
    <h3 style="margin:0">Videos from before the video folder</h3>
    ${s.outside_downloads ? `${hint(`Downloaded videos not yet sorted into the video folder: ${n(s.outside_downloads)} (${size(s.outside_bytes.downloads)}).`)}<div><button class="btn" type="button" data-gv-old="downloads" data-mode="move">Move downloads in</button></div>` : ''}
    ${s.outside_linked ? `${hint(line(`Videos that are still linked: ${n(s.outside_linked)} (${size(s.outside_bytes.linked)}).`, 'They play from the folders they were added from. Keep those folders until you have moved or copied them in.'))}
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" type="button" data-gv-old="linked" data-mode="move">Move linked videos in</button><button class="btn" type="button" data-gv-old="linked" data-mode="copy">Copy linked videos in</button></div>` : ''}
    ${s.outside_missing ? hint(line(`Older videos that cannot be found: ${n(s.outside_missing)}.`, 'Their records are kept: adding a replacement fills them, and they play again if the files return to where they were.')) : ''}
    <div id="gv-old-ask" style="display:grid;gap:8px"></div>
  </div>`;
  const ask = $('#gv-old-ask', host);
  for (const b of host.querySelectorAll('[data-gv-old]')) b.onclick = async () => {
    const group = b.dataset.gvOld, mode = b.dataset.mode;
    ask.innerHTML = spin('Checking…');
    try {
      const p = await ctx.api('/video-library/adopt', { method: 'POST', body: JSON.stringify({ group, mode }) });
      ask.innerHTML = `${hint(line(`Videos: ${n(p.count)} (${size(p.total_bytes)}).`, ...spaceLines(p)))}
        ${mode === 'move' ? warn(line(`Originals that will be removed from where they are now: ${n(p.count)}.`, 'Each is removed only after it is saved in the video folder.')) : hint('The originals stay where they are.')}
        ${p.not_removable ? warn(`Originals that game-sauce has no permission to remove, which will be copied and left: ${n(p.not_removable)}.`) : ''}
        ${p.fits ? '' : warn('There is not enough room in the video folder.')}
        <div><button class="btn btn-primary" type="button" id="gv-old-go"${p.fits && p.count ? '' : ' disabled'}>${mode === 'move' ? 'Yes, move them' : 'Copy them'}</button></div>`;
      $('#gv-old-go', ask).onclick = async () => {
        try { const j = await ctx.api('/video-library/adopt', { method: 'POST', body: JSON.stringify({ group, mode, confirm_move: mode === 'move', apply: true }) }); ask.innerHTML = ''; watch(j); }
        catch (err) { ctx.toast(err.message, true); }
      };
    } catch (err) { ask.innerHTML = hint(esc(err.message)); }
  };
}

const spaceLines = (p) => [p.need_bytes ? `Room needed: ${size(p.need_bytes)}.` : 'On the same drive as the video folder, so little or no extra room should be needed.', p.free_bytes === null ? '' : `Free space: ${size(p.free_bytes)}.`];

/* ───────── adding videos from a folder ───────── */

async function paintAdd(ctx, host, info, watch, again, select) {
  host.innerHTML = `
    <h3 style="margin:0">Add videos from a folder</h3>
    ${hint('Put the videos in a folder named after the platform, with a videos (or snaps) folder inside for gameplay videos and a theme folder for theme videos, or in a videos folder with a folder per platform. They are matched to your games by platform and title; a file named like the ROM matches it too. Only matched videos are taken. Only mp4, m4v and webm files are accepted.')}
    <div id="art-add"></div>
    <label class="field" id="gv-source-row"><span>Folder to add from</span><select id="gv-source" class="select"></select></label>
    <fieldset id="gv-modes" style="display:grid;gap:6px;border:0;padding:0;margin:0"><legend><b>Choose one</b></legend>
      <label class="policy-row"${info.can_manage ? '' : ' hidden'}><input type="radio" name="gv-mode" value="move" /> <span><b>Move.</b> Each matched video goes into the video folder and leaves this one. You keep one copy. What is left here was not moved.</span></label>
      <label class="policy-row"><input type="radio" name="gv-mode" value="copy" /> <span><b>Copy.</b> Each matched video goes into the video folder and the original stays. This uses more space.</span></label>
    </fieldset>
    <details><summary>Options: the folder names do not say what the files are, or the file names are unusual</summary>
      <div style="display:grid;gap:10px;margin-top:8px">
        <label class="field"><span>Everything in the folder is</span><select id="gv-kind" class="select"><option value="">Work it out from the folder names</option><option value="video">Videos</option><option value="theme">Theme videos</option></select></label>
        <label class="field"><span>for the platform (type to search)</span><input id="gv-plat" list="gv-plat-list" placeholder="Work it out from the folder names, or type e.g. PlayStation 3" autocomplete="off" spellcheck="false" /><datalist id="gv-plat-list"></datalist></label>
        <label class="field"><span>Where the game's name ends in the file name (optional; several endings can be separated with <b>|</b>)</span><input id="gv-cut" maxlength="200" autocomplete="off" spellcheck="false" /></label>
      </div></details>
    <label class="policy-row"${info.can_manage ? '' : ' hidden'}><input type="checkbox" id="gv-replace" /> <span>Replace the videos games already have</span></label>
    <div><button class="btn" id="gv-preview" type="button">Preview</button></div>
    <div id="gv-result" style="display:grid;gap:8px"></div>`;
  const res = $('#gv-result', host), sel = $('#gv-source', host), previewBtn = $('#gv-preview', host);
  let folders = [], can_edit = false, platforms = [];
  try { ({ folders, can_edit } = await ctx.api('/art/folders')); } catch (err) { res.innerHTML = hint(esc(err.message)); previewBtn.disabled = true; return; }
  if (can_edit) wireAddFolder(ctx, host, folders, (path) => again({ select: path }));
  const usable = folders.filter((f) => f.exists);
  if (!usable.length) {
    $('#gv-source-row', host).classList.add('hidden');
    res.innerHTML = hint(`${folders.length ? 'None of the listed folders can be reached right now.' : 'No folder has been added yet.'} ${can_edit ? 'Add one above: type or paste its full path on the server, or press <b>Browse…</b>.' : 'An admin adds them (Settings → Game assets).'}`);
    previewBtn.disabled = true; return;
  }
  sel.innerHTML = usable.map((f) => `<option value="${esc(f.path)}"${f.path === select ? ' selected' : ''}>${esc(f.path)}</option>`).join('');
  ctx.api('/art/platforms').then((d) => { platforms = d.items || []; $('#gv-plat-list', host).innerHTML = platforms.map((p) => `<option value="${esc(p.name)}"></option>`).join(''); }).catch(() => { /* the folder names are enough */ });

  const mode = () => host.querySelector('input[name="gv-mode"]:checked')?.value || '';
  const ask = (extra) => {
    const v = $('#gv-plat', host).value.trim().toLowerCase();
    return ctx.api('/video-library/import', { method: 'POST', body: JSON.stringify({
      folder: sel.value, mode: mode(), replace: $('#gv-replace', host).checked, cut: $('#gv-cut', host).value, kind: $('#gv-kind', host).value,
      platform: (platforms.find((p) => p.name.toLowerCase() === v || p.slug === v) || {}).slug || '', ...extra
    }) });
  };
  for (const el of host.querySelectorAll('input, select')) if (el.closest('#gv-result, #art-add') === null) el.addEventListener('input', () => { res.innerHTML = ''; });

  previewBtn.onclick = async () => {
    if (!mode()) { res.innerHTML = warn('Choose Move or Copy first.'); return; }
    previewBtn.disabled = true; res.innerHTML = spin('Looking through the folder…');
    try {
      const p = await ask({});
      const total = (p.will.video || 0) + (p.will.theme || 0), move = p.mode === 'move';
      res.innerHTML = `${p.skipped_video_folders ? warn(`Video folders of game-sauce that were left out of this search: ${n(p.skipped_video_folders)}.`) : ''}${seenBlock(p)}
        <table class="art-table"><thead><tr><th></th><th>Found for your games</th><th>Will be added</th><th>Already there</th></tr></thead><tbody>
          ${[['video', 'Videos'], ['theme', 'Theme videos']].filter(([k]) => p.matched[k] !== undefined).map(([k, l]) => `<tr><th>${l}</th><td>${n(p.matched[k])}</td><td><b>${n(p.will[k])}</b></td><td>${n(p.skipped[k])}</td></tr>`).join('')}</tbody></table>
        ${p.unmatched_total ? `<details><summary>Videos that match none of your games and stay where they are: ${n(p.unmatched_total)}</summary><ul class="hint" style="margin:6px 0 0 1.1rem">${p.unmatched.map((u) => `<li translate="no">${esc(u.title)} <span class="note">(${esc(u.platform)})</span></li>`).join('')}</ul></details>` : ''}
        ${p.unsupported_videos ? `<details open><summary>Videos in a format a browser cannot play, which stay where they are: ${n(p.unsupported_videos)}</summary><ul class="hint" style="margin:6px 0 0 1.1rem">${(p.unsupported_list || []).map((u) => `<li translate="no">${esc(u)}</li>`).join('')}</ul></details>` : ''}
        ${p.unknown_platforms.length ? hint(`Folders not recognised as a platform: ${p.unknown_platforms.map((u) => `${esc(u.name)} (${n(u.files)})`).join(', ')}`) : ''}
        ${total ? hint(line(`Videos to add: ${n(total)} (${size(p.total_bytes)}).`, ...spaceLines(p))) : hint('There is nothing to add from this folder.')}
        ${p.fits ? '' : warn('There is not enough room in the video folder for these videos.')}
        ${p.not_removable ? warn(`Originals that game-sauce has no permission to remove, which will be copied and left: ${n(p.not_removable)}.`) : ''}
        ${total && move ? `<label class="policy-row"><input type="checkbox" id="gv-ok-move" /> <span>Remove the matched videos (${n(total)}) from the source folder once each is saved.</span></label>` : ''}
        ${total && p.replacing ? `<label class="policy-row"><input type="checkbox" id="gv-ok-replace" /> <span>Replace the videos these games already have (${n(p.replacing)}). Each old one in the video folder is removed after the new one is saved.</span></label>` : ''}
        ${total ? `<div><button class="btn btn-primary" id="gv-apply" type="button">${move ? 'Move videos' : 'Copy videos'}</button></div>` : ''}`;
      const apply = $('#gv-apply', res);
      if (!apply) return;
      const boxes = [...res.querySelectorAll('#gv-ok-move, #gv-ok-replace')];
      const ready = () => { apply.disabled = !p.fits || boxes.some((b) => !b.checked); };
      boxes.forEach((b) => { b.onchange = ready; }); ready();
      apply.onclick = async () => {
        apply.disabled = true;
        try { const j = await ask({ apply: true, confirm_move: Boolean($('#gv-ok-move', res)?.checked), confirm_replace: Boolean($('#gv-ok-replace', res)?.checked) }); res.innerHTML = ''; watch(j); }
        catch (err) { ctx.toast(err.message, true); ready(); }
      };
    } catch (err) { res.innerHTML = hint(esc(err.message)); }
    finally { previewBtn.disabled = false; }
  };
}

/* ───────── following a run ───────── */

function watcher(ctx, body, after) {
  return function watch(first) {
    const host = $('#gv-job', body);
    const show = (j) => {
      if (!host.isConnected) return;
      if (j.running) {
        host.innerHTML = spin(j.busy ? 'Someone else is adding videos…' : `Adding videos… ${n(j.done)} of ${n(j.total)}`);
        setTimeout(async () => { try { show(await ctx.api('/video-library/job')); } catch (err) { host.innerHTML = hint(esc(err.message)); } }, 1000);
        return;
      }
      host.innerHTML = `<div ${PANEL}>
        <p style="margin:0">${line(`<b>${j.error ? 'Stopped.' : 'Done.'}</b>`, `Added to the video folder. Videos: ${n(j.added.video)}. Theme videos: ${n(j.added.theme)}.`, j.mode === 'move' ? `Originals removed: ${n(j.removed)}.` : '')}</p>
        ${j.error ? warn(esc(j.error)) : ''}
        ${j.left ? `${hint(`Saved to the video folder, but the original was left where it is: ${n(j.left)}.`)}<ul class="hint" style="margin:0 0 0 1.1rem">${j.left_list.map((f) => `<li><span translate="no">${esc(f.title)}</span>: <span>${esc(f.reason)}</span></li>`).join('')}</ul>` : ''}
        ${j.failed ? `${warn(`Could not be added, and their originals are where they were: ${n(j.failed)}.`)}<ul class="hint" style="margin:0 0 0 1.1rem">${j.failures.map((f) => `<li><span translate="no">${esc(f.title)}</span>: <span>${esc(f.reason)}</span></li>`).join('')}</ul>` : ''}
        ${j.what === 'import' ? warn(line('Only matched videos that were needed are taken: this is not a copy of the whole folder.', `Matched no game: ${n(j.unmatched)}. Format not accepted: ${n(j.unsupported)}. Game already had a video: ${n(j.skipped)}.`)) : ''}
        ${j.what === 'import' && j.mode === 'move' ? hint('A video left in the source folder is not necessarily safe to delete: it may match after you add its game or correct its name.') : ''}
      </div>`;
      after();
    };
    show(first);
  };
}
