// Saves a file the server sends, staying on the page. Going there with location.href is not enough: the desktop app on a Mac can show a CSV
// itself, so it put the text in place of game-sauce and saved nothing. A link marked download is saved everywhere, under the server's name.
export function saveFile(url) {
  const a = document.createElement('a');
  a.href = url; a.download = '';
  document.body.append(a); a.click(); a.remove();
}
