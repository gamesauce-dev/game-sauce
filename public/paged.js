// Reading a long game list page by page, for Big Screen (public/bigscreen.js) and the Carousel (public/carousel.js).

/** Every page of a game list (`page(offset)` asks for one), keeping the games `keep` accepts. The offset counts what the server sent, not what
 * was kept, so a game left out is not asked for again. At most `max` games are read. `onPage(kept so far)` is told after each page, and
 * returning false from it stops the reading (the person has moved on). */
export async function pagedGames(page, keep, max, onPage) {
  let all = [], offset = 0, total = Infinity;
  while (offset < Math.min(total, max)) {
    const data = await page(offset);
    if (!data.items.length) break;
    total = data.total; offset += data.items.length; all = all.concat(data.items.filter(keep));
    if (onPage?.(all) === false) break;
  }
  return all;
}
