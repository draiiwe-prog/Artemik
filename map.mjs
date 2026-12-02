export const WIDTH = 1024;
export const HEIGHT = 1024;
const tileSize = 128;

export function terrainRenderer(overview, layer) {
  const cache = new Map();
  let active = 0;
  let wanted = new Map();
  let rangeKey = '';
  let requestTimer;

  function requestTiles() {
    for (const [key, { x, y }] of wanted) {
      if (active >= 4) break;
      if (cache.has(key)) continue;
      const image = new Image();
      image.alt = '';
      image.decoding = 'async';
      Object.assign(image.style, { left: `${x * tileSize}px`, top: `${y * tileSize}px`, width: `${tileSize}px`, height: `${tileSize}px` });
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
      image.src = new URL(`./terrain-${y}-${x}.webp`, import.meta.url).href;
    }
    for (const [key, { loading }] of cache) {
      if (cache.size <= 16) break;
      if (!loading && !wanted.has(key)) cache.delete(key);
    }
  }

  return function drawTerrain(view, origin) {
    const transform = `translate3d(${origin.x}px,${origin.y}px,0) scale(${view.scale})`;
    overview.style.transform = transform;
    layer.style.transform = transform;
    const detail = view.scale >= 2.5;
    const pixels = tileSize * view.scale;
    const x0 = Math.max(1, Math.floor(-origin.x / pixels));
    const y0 = Math.max(1, Math.floor(-origin.y / pixels));
    const x1 = Math.min(6, Math.ceil((view.width - origin.x) / pixels));
    const y1 = Math.min(7, Math.ceil((view.height - origin.y) / pixels));
    const nextRange = detail ? [x0, y0, x1, y1].join(':') : 'overview';
    if (nextRange === rangeKey) return;
    rangeKey = nextRange;
    const next = new Map();
    if (detail) {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) next.set(`${x}-${y}`, { x, y });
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
