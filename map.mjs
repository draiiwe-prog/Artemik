export const WIDTH = 1024;
export const HEIGHT = 1024;
export const MAP_SOURCE = 'https://fbritoferreira.github.io/gta6';

const cache = new Map();
let active = 0;
let wanted = new Map();
let repaint = () => {};

export function paintAtlas(redraw) {
  repaint = redraw;
  const art = new Image();
  art.onload = redraw;
  art.src = new URL('./leonida.webp', import.meta.url).href;
  return art;
}

function requestTiles() {
  for (const [key, { level, x, y }] of wanted) {
    if (active >= 6) break;
    if (cache.has(key)) continue;
    const image = new Image();
    const entry = { image, loading: true };
    cache.set(key, entry);
    active++;
    function finish() {
      entry.loading = false;
      active--;
      if (wanted.has(key)) repaint();
      requestTiles();
    }
    image.onload = finish;
    image.onerror = finish;
    image.src = `${MAP_SOURCE}/tiles/day/${level}/${level},${y},${x}.webp`;
  }
  for (const [key, { loading }] of cache) {
    if (cache.size <= 120) break;
    if (!loading && !wanted.has(key)) cache.delete(key);
  }
}

export function drawTiles(ctx, view, origin) {
  const level = Math.min(5, Math.max(0, Math.ceil(Math.log2(view.scale))));
  wanted = new Map();
  if (!level) return;
  const size = 256 / (2 ** level);
  const pixelSize = size * view.scale;
  const x0 = Math.max(0, Math.floor(-origin.x / pixelSize));
  const y0 = Math.max(0, Math.floor(-origin.y / pixelSize));
  const x1 = Math.min(WIDTH / size, Math.ceil((view.width - origin.x) / pixelSize));
  const y1 = Math.min(HEIGHT / size, Math.ceil((view.height - origin.y) / pixelSize));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const key = `${level}-${x}-${y}`;
      wanted.set(key, { level, x, y });
      const image = cache.get(key)?.image;
      if (image?.naturalWidth) ctx.drawImage(image, origin.x + x * pixelSize, origin.y + y * pixelSize, pixelSize + .35, pixelSize + .35);
    }
  }
  requestTiles();
}
