// Full screen for the screens made for a TV or a sofa (Big Screen and the Carousel).
/** Ask for full screen while the click or key press that opened the screen still counts (call it before anything is awaited). Returns the way
 *  back out, which leaves a window that was already full screen as it was. Refusal is fine: the screen fills the window anyway, as when it opens
 *  by itself at start-up. Not on Linux, where the web view can stop the whole app when a page goes full screen. */
export function takeFullScreen() {
  let ours = false;
  const linuxView = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
  if (!linuxView && document.fullscreenEnabled && !document.fullscreenElement) {
    ours = true;
    try { document.documentElement.requestFullscreen().catch(() => { ours = false; }); } catch { ours = false; }
  }
  return () => { if (ours && document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); ours = false; };
}
