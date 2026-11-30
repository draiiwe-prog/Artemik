export const WIDTH = 1024;
export const HEIGHT = 1024;
export const MAP_SOURCE = 'https://fbritoferreira.github.io/gta6';

export function terrainRenderer(overview, layer) {
  const cache = new Map();
  let active = 0;
  let wanted = new Map();
  let rangeKey = '';
  let requestTimer;

  function requestTiles() {
    for (const [key, { level, x, y, size }] of wanted) {
      if (active >= 4) break;
      if (cache.has(key)) continue;
      const image = new Image();
      image.alt = '';
      image.decoding = 'async';
      Object.assign(image.style, { left: `${x * size}px`, top: `${y * size}px`, width: `${size}px`, height: `${size}px` });
      const entry = { image, loading: true };
      cache.set(key, entry);
      active++;
      function finish() {
        entry.loading = false;
        active--;
        if (wanted.has(key) && image.naturalWidth) layer.append(image);
        if (!requestTimer) requestTiles();
      }
      image.onload = finish;
      image.onerror = finish;
      image.src = `${MAP_SOURCE}/tiles/day/${level}/${level},${y},${x}.webp`;
    }
    for (const [key, { loading }] of cache) {
      if (cache.size <= 40) break;
      if (!loading && !wanted.has(key)) cache.delete(key);
    }
  }

  return function drawTerrain(view, origin) {
    const transform = `translate3d(${origin.x}px,${origin.y}px,0) scale(${view.scale})`;
    overview.style.transform = transform;
    layer.style.transform = transform;
    const level = Math.min(5, Math.max(0, Math.floor(Math.log2(view.scale))));
    const size = 256 / (2 ** level);
    const pixels = size * view.scale;
    const x0 = Math.max(0, Math.floor(-origin.x / pixels));
    const y0 = Math.max(0, Math.floor(-origin.y / pixels));
    const x1 = Math.min(WIDTH / size, Math.ceil((view.width - origin.x) / pixels));
    const y1 = Math.min(HEIGHT / size, Math.ceil((view.height - origin.y) / pixels));
    const nextRange = level ? [level, x0, y0, x1, y1].join(':') : 'overview';
    if (nextRange === rangeKey) return;
    rangeKey = nextRange;
    const next = new Map();
    if (level) {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) next.set(`${level}-${x}-${y}`, { level, x, y, size });
      }
    }
    for (const key of wanted.keys()) if (!next.has(key)) cache.get(key)?.image.remove();
    for (const key of next.keys()) {
      const image = cache.get(key)?.image;
      if (image?.naturalWidth && !image.isConnected) layer.append(image);
    }
    wanted = next;
    clearTimeout(requestTimer);
    requestTimer = setTimeout(() => {
      requestTimer = undefined;
      requestTiles();
    }, 90);
  };
}
