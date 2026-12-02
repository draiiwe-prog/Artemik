import { highDetail } from './terrain-index.mjs?v=5';

export const WIDTH = 1024;
export const HEIGHT = 1024;
const highDetailCells = new Set(highDetail);

export function terrainRenderer(overview, layer) {
  const cache = new Map();
  let active = 0;
  let wanted = new Map();
  let rangeKey = '';
  let requestTimer;

  function requestTiles() {
    for (const [key, { x, y, size, detail }] of wanted) {
      if (active >= 4) break;
      if (cache.has(key)) continue;
      const image = new Image();
      image.alt = '';
      image.decoding = 'async';
      Object.assign(image.style, { left: `${x * size}px`, top: `${y * size}px`, width: `${size}px`, height: `${size}px`, zIndex: detail ? 1 : 0 });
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
      image.src = new URL(`./terrain-${key}.webp`, import.meta.url).href;
    }
    for (const [key, { loading }] of cache) {
      if (cache.size <= 22) break;
      if (!loading && !wanted.has(key)) cache.delete(key);
    }
  }

  return function drawTerrain(view, origin) {
    const transform = `translate3d(${origin.x}px,${origin.y}px,0) scale(${view.scale})`;
    overview.style.transform = transform;
    layer.style.transform = transform;
    const region = (size, min, maxX, maxY) => {
      const pixels = size * view.scale;
      return [Math.max(min, Math.floor(-origin.x / pixels)), Math.max(min, Math.floor(-origin.y / pixels)),
        Math.min(maxX, Math.ceil((view.width - origin.x) / pixels)), Math.min(maxY, Math.ceil((view.height - origin.y) / pixels))];
    };
    const baseRange = view.scale >= 2.5 ? region(128, 1, 6, 7) : [];
    const highRange = view.scale >= 6 ? region(64, 0, 16, 16) : [];
    const nextRange = `${baseRange}:${highRange}`;
    if (nextRange === rangeKey) return;
    rangeKey = nextRange;
    const next = new Map();
    function addTiles([x0, y0, x1, y1], size, detail) {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const cell = `${y}-${x}`;
          if (!detail || highDetailCells.has(cell)) next.set(detail ? `hi-${cell}` : cell, { x, y, size, detail });
        }
      }
    }
    if (baseRange.length) addTiles(baseRange, 128, false);
    if (highRange.length) addTiles(highRange, 64, true);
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
