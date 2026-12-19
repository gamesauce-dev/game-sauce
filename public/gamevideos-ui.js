// Settings > Game assets > Game Videos: the video folder, and bringing videos into it by Move or Copy (src/routes/videolibrary.js). There is no linking.
// Nothing is moved, copied or replaced until a preview has been shown and the button pressed.
import { wireAddFolder, seenBlock } from './artimport-ui.js';
import { paintVideoFolder, n, size, hint, warn, spin, line, spaceLines } from './videofolder-ui.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PANEL = 'class="panel" style="padding:12px;display:grid;gap:10px"';

/** Draw the screen into `body`. ctx: the page's { api, toast }. onDone runs after videos were added or the folder changed. */
export async function renderGameVideos(ctx, body, { onDone = () => {}, select = '', music = false } = {}) {
  body.innerHTML = `
    <h2 class="detail-title">${music ? 'Game music' : 'Game videos'}</h2>
    ${music
      ? hint('Music for your games, played when you rest on its tile. Volume can be set via the speaker icon. The music files are stored in a music folder alongside your imported videos, so remember to back this up.')
      : hint('Every video game-sauce adds is kept in one video folder: the ones it downloads, and the ones you bring in from your own packs. Nothing in it is removed to make room.')}
    <div id="gv-folder" ${PANEL}></div>
    <div id="gv-old"></div>
    <div id="gv-add" ${PANEL}></div>
    <div id="gv-job" style="margin-top:10px" aria-live="polite"></div>`;
  let info;
  try { info = await ctx.api('/video-library'); } catch (err) { $('#gv-folder', body).innerHTML = hint(esc(err.message)); return; }
  const again = (extra = {}) => renderGameVideos(ctx, body, { onDone, music, ...extra });
  if (music) paintMusicFolder($('#gv-folder', body), info); else paintVideoFolder(ctx, $('#gv-folder', body), info, again, onDone);
  const watch = watcher(ctx, body, music, async () => { onDone(); if (music) return; try { info = await ctx.api('/video-library'); paintVideoFolder(ctx, $('#gv-folder', body), info, again, onDone); paintOld(ctx, $('#gv-old', body), info, watch, () => { onDone(); again(); }); } catch { /* the figures stay */ } });
  if (!music) paintOld(ctx, $('#gv-old', body), info, watch, () => { onDone(); again(); });
  await paintAdd(ctx, $('#gv-add', body), info, watch, again, select, music);
  // Opened while a run is going: follow it.
  try { const j = await ctx.api('/video-library/job'); if (j.running) watch(j); } catch { /* none */ }
}

/** Game Music's first card: where the music is kept (the video folder), what it holds and the room left. Moving the folder is done in Game Videos. */
function paintMusicFolder(host, info) {
  if (!info.can_manage) {
    host.innerHTML = info.available ? hint('The music folder is ready.') : warn('The music folder is not available, so music cannot be added. Tell an admin.');
    return;
  }
  host.innerHTML = `
    <h3 style="margin:0">Where your music is stored</h3>
    <p style="margin:0;font-size:1.05em"><code translate="no">${esc(info.folder)}</code>${info.is_default ? ' <span class="note">(the standard place, inside game-sauce storage)</span>' : ''}</p>
    ${info.available ? '' : warn('game-sauce cannot reach this folder. Nothing has been forgotten. Check that its drive or share is connected.')}
    ${hint(line(`Music stored here: ${n(info.music_count)}.`, `Its size: ${size(info.music_bytes)}.`, info.free_bytes === null ? '' : `Free space: ${size(info.free_bytes)}.`))}
    ${info.music_missing ? warn(`Music that cannot be found: ${n(info.music_missing)}.`) : ''}
    ${info.low_space ? warn('Less than 5 GB is free where the music is kept.') : ''}
    ${hint('Music is kept in the same folder as your videos, in a music folder for each platform. To move that folder, use Settings, Game assets, Game Videos.')}`;
}

/* ───────── videos recorded outside the folder ───────── */

function paintOld(ctx, host, s, watch, changed) {
  if (!s.can_manage || !(s.outside_downloads || s.outside_linked || s.outside_missing)) { host.innerHTML = ''; return; }
  host.innerHTML = `<div ${PANEL}>
    <h3 style="margin:0">Videos from before the video folder</h3>
    ${s.outside_downloads ? `${hint(`Downloaded videos not yet sorted into the video folder: ${n(s.outside_downloads)} (${size(s.outside_bytes.downloads)}).`)}<div><button class="btn" type="button" data-gv-old="downloads" data-mode="move">Move downloads in</button></div>` : ''}
    ${s.outside_linked ? `${hint(line(`Videos that are still linked: ${n(s.outside_linked)} (${size(s.outside_bytes.linked)}).`, 'They play from the folders they were added from. Keep those folders until you have moved or copied them in.'))}
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" type="button" data-gv-old="linked" data-mode="move">Move linked videos in</button><button class="btn" type="button" data-gv-old="linked" data-mode="copy">Copy linked videos in</button></div>` : ''}
    ${s.outside_missing ? hint(line(`Older videos that cannot be found: ${n(s.outside_missing)}.`, 'Their records are kept: adding a replacement fills them, and they play again if the files return to where they were.')) : ''}
    ${s.outside_missing ? '<div><button class="btn" type="button" id="gv-forget">Forget missing videos</button></div><div id="gv-forget-ask" style="display:grid;gap:8px"></div>' : ''}
    <div id="gv-old-ask" style="display:grid;gap:8px"></div>
  </div>`;
  const forget = $('#gv-forget', host);
  if (forget) forget.onclick = () => askForget(ctx, $('#gv-forget-ask', host), changed);
  const ask = $('#gv-old-ask', host);
  for (const b of host.querySelectorAll('[data-gv-old]')) b.onclick = async () => {
    const group = b.dataset.gvOld, mode = b.dataset.mode;
    ask.innerHTML = spin('Checking…');
    try {
      const p = await ctx.api('/video-library/adopt', { method: 'POST', body: JSON.stringify({ group, mode }) });
      ask.innerHTML = `${hint(line(`Videos: ${n(p.count)} (${size(p.total_bytes)}).`, ...spaceLines(p)))}
        ${mode === 'move' ? warn(line(`Originals that will be removed from where they are now: ${n(p.count)}.`, 'Each is removed only after it is saved in the video folder.')) : hint('The originals stay where they are.')}
        ${p.not_removable ? warn(`Originals that game-sauce has no permission to remove, which will be copied and left: ${n(p.not_removable)}.`) : ''}
        ${p.fits ? '' : warn('There is not enough space, so this cannot start.')}
        <div><button class="btn btn-primary" type="button" id="gv-old-go"${p.fits && p.count ? '' : ' disabled'}>${mode === 'move' ? 'Yes, move them' : 'Copy them'}</button></div>`;
      $('#gv-old-go', ask).onclick = async () => {
        try { const j = await ctx.api('/video-library/adopt', { method: 'POST', body: JSON.stringify({ group, mode, confirm_move: mode === 'move', apply: true }) }); ask.innerHTML = ''; watch(j); }
        catch (err) { ctx.toast(err.message, true); }
      };
    } catch (err) { ask.innerHTML = hint(esc(err.message)); }
  };
}

/** Show what would be forgotten, warn, and only then (a ticked box) remove those records. No file is touched. */
async function askForget(ctx, host, changed) {
  host.innerHTML = spin('Checking…');
  try {
    const p = await ctx.api('/video-library/forget-missing', { method: 'POST', body: JSON.stringify({}) });
    if (!(p.video + p.theme)) { host.innerHTML = hint('There is nothing that can safely be forgotten. A file that cannot be checked keeps its record.'); return; }
    host.innerHTML = `${hint(line(`Videos to forget: ${n(p.video)}.`, `Theme videos to forget: ${n(p.theme)}.`))}
      <details><summary>Show the folders they were in</summary><ul class="hint" style="margin:6px 0 0 1.1rem">${p.folders.map((f) => `<li><code translate="no">${esc(f.folder)}</code> (${n(f.count)})</li>`).join('')}</ul>${p.more_folders ? hint(`Other folders not listed: ${n(p.more_folders)}.`) : ''}</details>
      ${warn('Do this only if these files are gone for good. If a drive or share is just disconnected, reconnect it first.')}
      ${hint('This removes only what game-sauce remembers about these missing videos. No video file and no game is deleted. It cannot be undone without restoring a backup of the database.')}
      <label class="policy-row"><input type="checkbox" id="gv-forget-ok" /> <span>These files are gone for good. Forget them.</span></label>
      <div><button class="btn btn-primary" type="button" id="gv-forget-yes" disabled>Yes, forget them</button></div>`;
    const yes = $('#gv-forget-yes', host);
    $('#gv-forget-ok', host).onchange = (e) => { yes.disabled = !e.target.checked; };
    yes.onclick = async () => {
      yes.disabled = true;
      try {
        const done = await ctx.api('/video-library/forget-missing', { method: 'POST', body: JSON.stringify({ apply: true, confirm: true }) });
        ctx.toast(`Missing videos forgotten: ${n(done.video + done.theme)}.`);
        changed();
      } catch (err) { ctx.toast(err.message, true); yes.disabled = false; }
    };
  } catch (err) { host.innerHTML = hint(esc(err.message)); }
}

/* ───────── adding videos from a folder ───────── */

async function paintAdd(ctx, host, info, watch, again, select, music = false) {
  host.innerHTML = `
    <h3 style="margin:0">${music ? 'Add music from a folder' : 'Add videos from a folder'}</h3>
    ${music
      ? hint('Place your music files (mp3, ogg, m4a, wav and flac) in a sub-folder named either music, ost or soundtrack within a platform named folder, or alternatively a music folder with a sub-folder per platform. A music file is then matched based on the game name or ROM name.')
      : hint('Put the videos in a folder named after the platform, with a videos (or snaps) folder inside for gameplay videos and a theme folder for theme videos, or in a videos folder with a folder per platform. They are matched to your games by platform and title; a file named like the ROM matches it too. Only matched videos are taken. Only mp4, m4v and webm files are accepted.')}
    <div id="art-add"></div>
    <label class="field" id="gv-source-row"><span>Folder to add from</span><select id="gv-source" class="select"></select></label>
    <fieldset id="gv-modes" style="display:grid;gap:6px;border:0;padding:0;margin:0"><legend><b>Choose one</b></legend>
      <label class="policy-row"${info.can_manage ? '' : ' hidden'}><input type="radio" name="gv-mode" value="move" /> <span><b>Move.</b> Each matched ${music ? 'tune' : 'video'} goes into the video folder and leaves this one. You keep one copy. What is left here was not moved.</span></label>
      <label class="policy-row"><input type="radio" name="gv-mode" value="copy" /> <span><b>Copy.</b> Each matched ${music ? 'tune' : 'video'} goes into the video folder and the original stays. This uses more space.</span></label>
    </fieldset>
    <details><summary>Options: the folder names do not say what the files are, or the file names are unusual</summary>
      <div style="display:grid;gap:10px;margin-top:8px">
        <label class="field"><span>Everything in the folder is</span><select id="gv-kind" class="select"><option value="">Work it out from the folder names</option>${music ? '<option value="music">Game music</option>' : '<option value="video">Videos</option><option value="theme">Theme videos</option>'}</select></label>
        <label class="field"><span>for the platform (type to search)</span><input id="gv-plat" list="gv-plat-list" placeholder="Work it out from the folder names, or type e.g. PlayStation 3" autocomplete="off" spellcheck="false" /><datalist id="gv-plat-list"></datalist></label>
        <label class="field"><span>Where the game's name ends in the file name (optional; several endings can be separated with <b>|</b>)</span><input id="gv-cut" maxlength="200" autocomplete="off" spellcheck="false" /></label>
      </div></details>
    <label class="policy-row"${info.can_manage ? '' : ' hidden'}><input type="checkbox" id="gv-replace" /> <span>Replace the ${music ? 'music' : 'videos'} games already have</span></label>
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
      platform: (platforms.find((p) => p.name.toLowerCase() === v || p.slug === v) || {}).slug || '', ...(music ? { only: 'music' } : {}), ...extra
    }) });
  };
  for (const el of host.querySelectorAll('input, select')) if (el.closest('#gv-result, #art-add') === null) el.addEventListener('input', () => { res.innerHTML = ''; });

  previewBtn.onclick = async () => {
    if (!mode()) { res.innerHTML = warn('Choose Move or Copy first.'); return; }
    previewBtn.disabled = true; res.innerHTML = spin('Looking through the folder…');
    try {
      const p = await ask({});
      const total = (p.will.video || 0) + (p.will.theme || 0) + (p.will.music || 0), move = p.mode === 'move';
      res.innerHTML = `${p.skipped_video_folders ? warn(`Video folders of game-sauce that were left out of this search: ${n(p.skipped_video_folders)}.`) : ''}${seenBlock(p)}
        <table class="art-table"><thead><tr><th></th><th>Found for your games</th><th>Will be added</th><th>Already there</th></tr></thead><tbody>
          ${(music ? [['music', 'Game music']] : [['video', 'Videos'], ['theme', 'Theme videos']]).filter(([k]) => p.matched[k] !== undefined).map(([k, l]) => `<tr><th>${l}</th><td>${n(p.matched[k])}</td><td><b>${n(p.will[k])}</b></td><td>${n(p.skipped[k])}</td></tr>`).join('')}</tbody></table>
        ${p.unmatched_total ? `<details><summary>${music ? 'Music' : 'Videos'} that match none of your games and stay where they are: ${n(p.unmatched_total)}</summary><ul class="hint" style="margin:6px 0 0 1.1rem">${p.unmatched.map((u) => `<li translate="no">${esc(u.title)} <span class="note">(${esc(u.platform)})</span></li>`).join('')}</ul></details>` : ''}
        ${p.unsupported_videos ? `<details open><summary>${music ? 'Music' : 'Videos'} in a format a browser cannot play, which stay where they are: ${n(p.unsupported_videos)}</summary><ul class="hint" style="margin:6px 0 0 1.1rem">${(p.unsupported_list || []).map((u) => `<li translate="no">${esc(u)}</li>`).join('')}</ul></details>` : ''}
        ${p.unknown_platforms.length ? hint(`Folders not recognised as a platform: ${p.unknown_platforms.map((u) => `${esc(u.name)} (${n(u.files)})`).join(', ')}`) : ''}
        ${total ? hint(line(`${music ? 'Music' : 'Videos'} to add: ${n(total)} (${size(p.total_bytes)}).`, ...spaceLines(p))) : hint('There is nothing to add from this folder.')}
        ${p.fits ? '' : warn('There is not enough space, so this cannot start.')}
        ${p.not_removable ? warn(`Originals that game-sauce has no permission to remove, which will be copied and left: ${n(p.not_removable)}.`) : ''}
        ${total && move ? `<label class="policy-row"><input type="checkbox" id="gv-ok-move" /> <span>Remove the matched ${music ? 'music' : 'videos'} (${n(total)}) from the source folder once each is saved.</span></label>` : ''}
        ${total && p.replacing ? `<label class="policy-row"><input type="checkbox" id="gv-ok-replace" /> <span>Replace the videos these games already have (${n(p.replacing)}). Each old one in the video folder is removed after the new one is saved.</span></label>` : ''}
        ${total ? `<div><button class="btn btn-primary" id="gv-apply" type="button">${move ? (music ? 'Move music' : 'Move videos') : (music ? 'Copy music' : 'Copy videos')}</button></div>` : ''}`;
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

function watcher(ctx, body, music, after) {
  return function watch(first) {
    const host = $('#gv-job', body);
    const show = (j) => {
      if (!host.isConnected) return;
      if (j.running) {
        host.innerHTML = spin(j.busy ? 'Someone else is adding files…' : `Adding ${music ? 'music' : 'videos'}… ${n(j.done)} of ${n(j.total)}`);
        setTimeout(async () => { try { show(await ctx.api('/video-library/job')); } catch (err) { host.innerHTML = hint(esc(err.message)); } }, 1000);
        return;
      }
      host.innerHTML = `<div ${PANEL}>
        <p style="margin:0">${line(`<b>${j.error ? 'Stopped.' : 'Done.'}</b>`, music ? `Added to the video folder. Music: ${n(j.added.music)}.` : `Added to the video folder. Videos: ${n(j.added.video)}. Theme videos: ${n(j.added.theme)}.`, j.mode === 'move' ? `Originals removed: ${n(j.removed)}.` : '')}</p>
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
