// Which PC this browser is on, for the games installed there (Tools > Game Configurator). A random id kept in this browser: it says nothing about the machine.
let id = '';
export function pcId() {
  if (id) return id;
  try { id = localStorage.getItem('gamesauce_pc_id') || ''; } catch { /* storage unavailable */ }
  if (!/^[a-f0-9]{32}$/.test(id)) {
    id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');   // randomUUID needs https; this does not
    try { localStorage.setItem('gamesauce_pc_id', id); } catch { /* this visit only */ }
  }
  return id;
}
/** The link the launcher on this PC takes to start an installed GOG or Epic game. */
export const pcPlayUrl = (play) => 'gamesauce://pcplay?' + new URLSearchParams({ server: location.origin, store: play.store, id: play.id });
/** The Digital games that can be started on this PC: Steam games with their Play button on, and the PC games the launcher found here. */
export const pcGamesPath = () => '/digital/games?installed=1&sort=name&pc=' + pcId();
export const pcLaunchUrl = (d) => d.launch_url || (d.pc_play ? pcPlayUrl(d.pc_play) : '');
export const pcGamesOf = (answer) => (answer?.items || []).filter((d) => d.launch_url || d.pc_play);
