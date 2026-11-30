import { categories, markerColors, places, placesById, types } from './places.mjs';
import { HEIGHT, WIDTH, MAP_SOURCE, paintAtlas, drawTiles } from './map.mjs';
import { botUsername } from './config.mjs';

const byId = (id) => document.getElementById(id);
const tg = window.Telegram?.WebApp;
if (tg?.initData) {
  tg.ready();
  tg.expand();
  if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes();
}

const map = byId('map');
const canvas = byId('terrain');
const ctx = canvas.getContext('2d');
const art = paintAtlas(() => draw(false));
const markerLayer = byId('markers');
const search = byId('search');
const detail = byId('detail');
const noteDialog = byId('note-dialog');
const noteForm = byId('note-form');
const markerDialog = byId('marker-dialog');
const markerForm = byId('marker-form');
const shareDialog = byId('share-dialog');
const shareUrl = byId('share-url');
const cloud = tg?.initData && tg.isVersionAtLeast('6.9') ? tg.CloudStorage : null;
const storagePrefix = 'leonida-atlas-1';
const storageKey = `${storagePrefix}:${tg?.initDataUnsafe?.user?.id ?? 'browser'}`;
const changed = new Set();
const entries = readLocal();

const overview = { x: 413, y: 500, zoom: 1 };
const view = { width: 1, height: 1, ratio: 1, scale: 1, ...overview };
let activeCategories = new Set(Object.keys(categories));
let typeFilter = '';
let drawer = null;
let resultLimit = 60;
let clusterOnly = null;
let selected = null;
let shared = null;
let visible = [];
let placing = false;
let draft = null;
let toastTimer;

function readLocal() {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(storageKey) || '{}')));
  } catch {
    return new Map();
  }
}

function saveLocal() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    if (!cloud) message('В этом браузере хранилище недоступно');
  }
}

function saveEntry(key, value) {
  changed.add(key);
  entries.set(key, value);
  saveLocal();
  if (!cloud) return;
  const done = (err) => {
    if (err) message('Сохранено на устройстве. Telegram не синхронизировал изменение');
  };
  cloud.setItem(`${storagePrefix}_${key}`, JSON.stringify(value), done);
}

function loadCloud() {
  if (!cloud) return;
  const prefix = storagePrefix + '_';
  cloud.getKeys((err, keys) => {
    if (err || !keys) return;
    const owned = keys.filter((key) => key.startsWith(prefix));
    for (let start = 0; start < owned.length; start += 32) {
      cloud.getItems(owned.slice(start, start + 32), (getError, values) => {
        if (getError || !values) return;
        for (const [key, raw] of Object.entries(values)) {
          const localKey = key.slice(prefix.length);
          if (changed.has(localKey)) continue;
          try { entries.set(localKey, JSON.parse(raw)); } catch { /* ignore invalid entry */ }
        }
        saveLocal();
        render();
        if (detail.open && selected) renderDetail(selected);
      });
    }
  });
}

function isFound(place) {
  return entries.get('found_' + place.id) === true;
}

function personalPlaces() {
  return [...entries.values()].filter((value) => value?.category === 'personal');
}

function message(text) {
  const toast = byId('toast');
  clearTimeout(toastTimer);
  toast.textContent = text;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2300);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(className, text, handler) {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function symbolFor(place) {
  return isFound(place) ? '✓' : categories[place.category].symbol;
}

function colorFor(place) {
  return markerColors[place.color] || categories[place.category].color;
}

function normalize(value = '') {
  return value.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
}

function matches(place, words) {
  if (!activeCategories.has(place.category)) return false;
  if (typeFilter && place.facet !== typeFilter) return false;
  if (byId('hide-found').checked && isFound(place)) return false;
  const text = place.keywords ?? normalize([place.title, place.region, place.description].join(' '));
  return words.every((word) => text.includes(word));
}

const panel = byId('panel');
function showDrawer(next) {
  drawer = next;
  panel.hidden = !next;
  byId('drawer-title').textContent = next === 'filters' ? 'Слои карты' : 'Поиск по карте';
  byId('filter-content').hidden = next !== 'filters';
  byId('search-content').hidden = next !== 'search';
  byId('toggle-filters').setAttribute('aria-expanded', next === 'filters');
  if (next) {
    setPlacement(false);
    if (detail.open) detail.close();
  }
  updateBackButton();
}

function setCategories(ids) {
  activeCategories = new Set(ids);
  typeFilter = '';
  renderTypes();
  resetResults();
}

function updateBackButton() {
  if (!tg?.initData || !tg.isVersionAtLeast('6.1')) return;
  if (drawer || detail.open || placing) tg.BackButton.show(); else tg.BackButton.hide();
}

const categoryButtons = new Map();
for (const [id, info] of Object.entries(categories)) {
  const row = element('label', 'layer');
  const toggle = element('input');
  toggle.type = 'checkbox';
  toggle.addEventListener('change', () => {
    const next = new Set(activeCategories);
    if (toggle.checked) next.add(id); else next.delete(id);
    setCategories(next);
  });
  const icon = element('span', 'layer-dot');
  icon.style.background = info.color;
  const count = element('span', 'layer-count');
  row.append(toggle, icon, element('span', '', info.label), count);
  categoryButtons.set(id, { toggle, count });
  byId('categories').append(row);
  if (['vehicle', 'safe', 'weapon', 'card', 'collectible', 'personal'].includes(id)) {
    byId('suggestions').append(button('chip', info.label, () => {
      search.value = '';
      setCategories([id]);
      search.blur();
      showDrawer('search');
    }));
  }
}

byId('select-all').addEventListener('click', () => setCategories(activeCategories.size === categoryButtons.size ? [] : Object.keys(categories)));

const typeSelect = byId('type-filter');
function renderTypes() {
  typeSelect.replaceChildren(new Option('Все типы', ''));
  const options = Object.entries(types).filter(([, type]) => activeCategories.has(type.category));
  options.sort(([, a], [, b]) => a.label.localeCompare(b.label, 'ru'));
  for (const [id, type] of options) typeSelect.add(new Option(type.label, id));
  typeSelect.hidden = options.length <= 1;
  typeSelect.value = typeFilter;
}
function resetResults() {
  resultLimit = 60;
  clusterOnly = null;
  byId('results').scrollTop = 0;
  render();
}
typeSelect.addEventListener('change', () => {
  typeFilter = typeSelect.value;
  resetResults();
});
renderTypes();

function render() {
  const results = byId('results');
  const words = normalize(search.value).split(/\s+/).filter(Boolean);
  const all = [...(shared ? [shared] : []), ...personalPlaces(), ...places];
  const totals = new Map();
  const foundTotals = new Map();
  let foundCount = 0;
  for (const place of all) {
    totals.set(place.category, (totals.get(place.category) ?? 0) + 1);
    if (isFound(place)) {
      foundTotals.set(place.category, (foundTotals.get(place.category) ?? 0) + 1);
      foundCount++;
    }
  }
  for (const [id, { toggle, count }] of categoryButtons) {
    const total = totals.get(id) ?? 0;
    const found = foundTotals.get(id) ?? 0;
    toggle.checked = activeCategories.has(id);
    count.textContent = found ? `${found} / ${total}` : total;
  }
  byId('select-all').textContent = activeCategories.size === categoryButtons.size ? 'Снять все' : 'Отметить все';
  visible = all.filter((place) => matches(place, words));
  if (words.length) {
    const query = words.join(' ');
    const rank = (place) => normalize(place.title).includes(query);
    visible.sort((a, b) => Number(rank(b)) - Number(rank(a)));
  }
  const listed = clusterOnly ? visible.filter((place) => clusterOnly.has(place.id)) : visible;
  byId('summary').textContent = `Найдено ${foundCount}/${places.length}`;
  byId('map-status').textContent = `На карте: ${visible.length}`;
  const narrowed = Boolean(words.length || typeFilter || activeCategories.size !== categoryButtons.size || byId('hide-found').checked || clusterOnly);
  byId('selection-bar').hidden = !narrowed;
  const singleCategory = activeCategories.size === 1 ? categories[activeCategories.values().next().value].label : 'Подборка';
  const listLabel = words.length ? `«${search.value.trim()}»` : typeFilter ? types[typeFilter].label : singleCategory;
  byId('selection-label').textContent = `${listLabel} · ${listed.length}`;
  byId('suggestions').hidden = narrowed;
  byId('show-on-map').disabled = !listed.length;
  const scroll = results.scrollTop;
  results.replaceChildren();
  if (clusterOnly) results.append(button('secondary clear-cluster', 'Показать все результаты', resetResults));

  if (!visible.length) {
    const text = singleCategory === categories.personal.label && !search.value ? 'Ваши метки появятся здесь. Нажмите «+», чтобы добавить первую.' : 'Места не найдены. Попробуйте изменить поиск или фильтры.';
    results.append(element('p', 'empty', text));
  }

  if (words.length && !typeFilter && !clusterOnly) {
    const groups = new Map();
    for (const place of listed) {
      if (types[place.facet]) groups.set(place.facet, (groups.get(place.facet) ?? 0) + 1);
    }
    const leading = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 5);
    for (const [id, count] of leading) {
      const group = button('search-group', null, () => {
        typeFilter = id;
        renderTypes();
        resetResults();
      });
      group.append(element('strong', '', types[id].label), element('span', '', count));
      results.append(group);
    }
  }

  for (const place of listed.slice(0, resultLimit)) {
    const active = selected?.id === place.id;
    const found = isFound(place);
    const row = button('result' + (active ? ' selected' : ''), null, () => openPlace(place));
    const icon = element('span', 'result-icon', symbolFor(place));
    icon.style.background = colorFor(place);
    const lines = element('span', 'result-text');
    const subtitle = [types[place.facet]?.label, place.region].filter(Boolean).join(' · ');
    lines.append(element('strong', '', place.title), element('small', '', subtitle || categories[place.category].label));
    row.append(icon, lines, element('span', found ? 'arrow found-arrow' : 'arrow', found ? '✓' : '›'));
    results.append(row);
  }
  if (listed.length > resultLimit) {
    results.append(button('secondary more', `Показать ещё · ${listed.length - resultLimit}`, () => {
      resultLimit += 60;
      render();
    }));
  }
  results.scrollTop = scroll;
  draw();
}

function resize() {
  const bounds = map.getBoundingClientRect();
  view.width = Math.max(1, bounds.width);
  view.height = Math.max(1, bounds.height);
  view.ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(view.width * view.ratio);
  canvas.height = Math.round(view.height * view.ratio);
  updateScale();
  draw();
}

function updateScale() {
  view.scale = Math.min(view.width / 505, view.height / 642) * view.zoom;
}

function position(x, y) {
  return {
    x: view.width / 2 + (x - view.x) * view.scale,
    y: view.height / 2 + (y - view.y) * view.scale,
  };
}

function world(x, y) {
  return {
    x: view.x + (x - view.width / 2) / view.scale,
    y: view.y + (y - view.height / 2) / view.scale,
  };
}

function draw(redrawPins = true) {
  const origin = position(0, 0);
  ctx.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
  ctx.fillStyle = '#2d6975';
  ctx.fillRect(0, 0, view.width, view.height);
  if (art.naturalWidth) ctx.drawImage(art, origin.x, origin.y, WIDTH * view.scale, HEIGHT * view.scale);
  drawTiles(ctx, view, origin);
  if (redrawPins) drawPins();
}

function drawPins() {
  if (view.width < 2) return;
  const cells = new Map();
  const gap = view.width < 650 ? (view.zoom < 1.6 ? 56 : 43) : (view.zoom < 1.6 ? 66 : 52);
  for (const place of visible) {
    const point = position(place.x, place.y);
    if (point.x < -16 || point.x > view.width + 16 || point.y < -16 || point.y > view.height + 16) continue;
    const key = selected?.id === place.id || place.category === 'personal'
      ? place.id : Math.floor(point.x / gap) + ':' + Math.floor(point.y / gap);
    const cell = cells.get(key);
    if (cell) {
      cell.members.push(place);
      cell.x += point.x;
      cell.y += point.y;
    } else {
      cells.set(key, { members: [place], ...point });
    }
  }
  const fragment = document.createDocumentFragment();
  for (const { members, x, y } of cells.values()) {
    const count = members.length;
    const [place] = members;
    const isCluster = count > 1;
    const title = isCluster ? `${count} мест рядом` : place.title;
    const pin = button(isCluster ? 'pin cluster' : 'pin', isCluster ? String(count) : symbolFor(place), () => {
      if (placing) return;
      if (!isCluster) {
        openPlace(place);
      } else if (view.zoom < 10) {
        const point = world(x / count, y / count);
        Object.assign(view, point, { zoom: Math.min(12, view.zoom * 2) });
        updateScale();
        draw();
      } else {
        clusterOnly = new Set(members.map((entry) => entry.id));
        byId('results').scrollTop = 0;
        showDrawer('search');
        render();
        byId('results').querySelector('.result')?.focus();
      }
    });
    pin.classList.toggle('found', !isCluster && isFound(place));
    pin.classList.toggle('selected', !isCluster && selected?.id === place.id);
    pin.title = title;
    pin.setAttribute('aria-label', title);
    pin.style.setProperty('--pin-color', isCluster ? 'var(--yellow)' : colorFor(place));
    pin.style.left = x / count + 'px';
    pin.style.top = y / count + 'px';
    fragment.append(pin);
  }
  markerLayer.replaceChildren(fragment);
}

function boundView() {
  view.x = Math.max(0, Math.min(WIDTH, view.x));
  view.y = Math.max(0, Math.min(HEIGHT, view.y));
}

function zoom(factor, x = view.width / 2, y = view.height / 2, anchor = world(x, y)) {
  view.zoom = Math.max(0.85, Math.min(12, view.zoom * factor));
  updateScale();
  view.x = anchor.x - (x - view.width / 2) / view.scale;
  view.y = anchor.y - (y - view.height / 2) / view.scale;
  boundView();
  draw();
}

function center(place) {
  Object.assign(view, place ? { x: place.x, y: place.y, zoom: Math.max(view.zoom, 4) } : overview);
  if (place && window.innerWidth <= 650) {
    updateScale();
    view.y = Math.min(HEIGHT, place.y + Math.min(104, view.height * .15) / view.scale);
  }
  updateScale();
  draw();
}

function fitSelection() {
  const matches = clusterOnly ? visible.filter((place) => clusterOnly.has(place.id)) : visible;
  if (matches.length === 1) {
    center(matches[0]);
    return;
  }
  if (!matches.length) return;
  let left = WIDTH, top = HEIGHT, right = 0, bottom = 0;
  for (const { x, y } of matches) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const fit = Math.min(view.width / (right - left + 88), view.height / (bottom - top + 156));
  const base = Math.min(view.width / 505, view.height / 642);
  Object.assign(view, { x: (left + right) / 2, y: (top + bottom) / 2, zoom: Math.min(8, Math.max(.85, fit / base)) });
  updateScale();
  draw();
}

const fingers = new Map();
let dragged = false;
function point(event) {
  const rect = map.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function pinch([first, second]) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2, span: Math.hypot(first.x - second.x, first.y - second.y) };
}

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || fingers.size >= 2) return;
  if (!fingers.size) dragged = false;
  canvas.setPointerCapture(event.pointerId);
  const pos = point(event);
  fingers.set(event.pointerId, { ...pos, startX: pos.x, startY: pos.y });
  if (fingers.size === 2) dragged = true;
});
canvas.addEventListener('pointermove', (event) => {
  const last = fingers.get(event.pointerId);
  if (!last) return;
  const pos = point(event);
  if (fingers.size === 2) {
    const before = pinch([...fingers.values()]);
    fingers.set(event.pointerId, { ...last, ...pos });
    const after = pinch([...fingers.values()]);
    zoom(after.span / Math.max(before.span, 1), after.x, after.y, world(before.x, before.y));
    return;
  }
  if (!dragged && Math.hypot(pos.x - last.startX, pos.y - last.startY) < 5) return;
  dragged = true;
  map.classList.add('dragging');
  view.x -= (pos.x - last.x) / view.scale;
  view.y -= (pos.y - last.y) / view.scale;
  fingers.set(event.pointerId, { ...last, ...pos });
  boundView();
  draw();
});
function finishPointer(event) {
  if (!fingers.delete(event.pointerId)) return;
  if (fingers.size) return;
  map.classList.remove('dragging');
  if (!placing || dragged || event.type !== 'pointerup') return;
  const pos = point(event);
  const coordinate = world(pos.x, pos.y);
  if (coordinate.x < 0 || coordinate.x > WIDTH || coordinate.y < 0 || coordinate.y > HEIGHT) {
    message('Выберите точку внутри карты');
    return;
  }
  draft = { x: Math.round(coordinate.x), y: Math.round(coordinate.y) };
  setPlacement(false);
  markerForm.reset();
  markerDialog.showModal();
}
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, finishPointer);
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  const pos = point(event);
  zoom(Math.exp(-Math.sign(event.deltaY) * .15), pos.x, pos.y);
}, { passive: false });

const addMarker = byId('add-marker');
function setPlacement(value) {
  placing = value;
  byId('placement').hidden = !value;
  addMarker.setAttribute('aria-pressed', value);
  map.classList.toggle('placing', value);
  updateBackButton();
}
addMarker.addEventListener('click', () => {
  if (placing) return setPlacement(false);
  showDrawer(null);
  if (detail.open) detail.close();
  setPlacement(true);
});
byId('cancel-placement').addEventListener('click', () => setPlacement(false));
markerForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!draft) return;
  const values = new FormData(markerForm);
  const title = values.get('title').trim();
  if (!title) {
    const input = markerForm.elements.title;
    input.value = '';
    input.reportValidity();
    return;
  }
  const mark = {
    ...draft, id: 'mark-' + crypto.randomUUID(), title, category: 'personal',
    description: values.get('note').trim(), color: values.get('color'), region: 'Моя метка',
  };
  saveEntry(mark.id, mark);
  markerDialog.close();
  draft = null;
  clearSelection();
  openPlace(mark);
});

function openPlace(place) {
  showDrawer(null);
  search.blur();
  selected = place;
  center(place);
  render();
  renderDetail(place);
  if (!detail.open) detail.show();
  updateBackButton();
}

function placeSequence(place) {
  if (place.category === 'personal') return [place];
  const narrowed = search.value.trim() || typeFilter || activeCategories.size !== categoryButtons.size || clusterOnly;
  const context = clusterOnly ? visible.filter((entry) => clusterOnly.has(entry.id)) : visible;
  if (narrowed && context.some((entry) => entry.id === place.id)) return context;
  return places.filter((entry) => entry.facet === place.facet && (!byId('hide-found').checked || !isFound(entry) || entry.id === place.id));
}

function openNote(place) {
  noteForm.dataset.place = place.id;
  noteForm.elements.note.value = entries.get('note_' + place.id) || '';
  noteDialog.showModal();
}

noteForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const id = noteForm.dataset.place;
  if (!placesById.has(id)) return;
  saveEntry('note_' + id, noteForm.elements.note.value.trim());
  noteDialog.close();
  if (selected?.id === id) renderDetail(selected);
  message('Заметка сохранена');
});

function safeCode(place) {
  if (place.category !== 'safe') return '';
  return `${place.description || ''} ${place.title}`.match(/\b(?:code|combination)\s*:?\s*(\d{4,8}|\d{1,2}[-– ]\d{1,2}[-– ]\d{1,2})(?!\d)/i)?.[1] || '';
}

function renderDetail(place) {
  const body = element('div', 'dialog-content');
  const close = button('close', '×', () => detail.close());
  close.setAttribute('aria-label', 'Закрыть');
  const label = element('p', 'eyebrow', (types[place.facet]?.label || categories[place.category].label).toUpperCase());
  const title = element('h2', '', place.title);
  title.id = 'detail-title';
  const preview = element('canvas', 'detail-map');
  preview.setAttribute('aria-hidden', 'true');
  body.append(close, label, title, element('p', 'detail-region', place.region), preview);
  const code = safeCode(place);
  if (code) body.append(element('span', 'detail-fact', 'Код сейфа · ' + code));
  else if (place.fact && !types[place.facet]) body.append(element('span', 'detail-fact', place.fact));
  if (place.description) body.append(element('p', 'description', place.description));
  if (place.category !== 'personal') {
    const link = element('a', 'source-link', 'Открыть точку в источнике ↗');
    const source = new URL(MAP_SOURCE);
    source.searchParams.set('id', place.id);
    link.href = source.href;
    link.target = '_blank';
    link.rel = 'noopener';
    body.append(link);
    const note = entries.get('note_' + place.id);
    if (note) body.append(element('p', 'saved-note', note));
    body.append(button('note-button', note ? 'Изменить личную заметку' : '+ Личная заметка', () => openNote(place)));
  }
  const actions = element('div', 'actions');
  if (place.category !== 'personal') {
    const checked = isFound(place);
    const found = button('primary' + (checked ? ' checked' : ''), checked ? '✓ Найдено' : 'Нашёл', () => {
      saveEntry('found_' + place.id, !checked);
      render();
      renderDetail(place);
      byId('mark-found').focus();
    });
    found.id = 'mark-found';
    found.setAttribute('aria-pressed', checked);
    actions.append(found);
  }
  if (place.shared) {
    actions.append(button('primary', 'Сохранить у себя', () => {
      const mine = { ...place, id: 'mark-' + crypto.randomUUID(), shared: false, region: 'Моя метка' };
      saveEntry(mine.id, mine);
      shared = null;
      openPlace(mine);
    }));
  }
  actions.append(button('secondary', 'Поделиться', () => openShare(place)));
  if (place.category === 'personal' && !place.shared) {
    actions.append(button('danger', 'Удалить', () => {
      saveEntry(place.id, null);
      detail.close();
      message('Метка удалена');
    }));
  }
  body.append(actions);
  const sequence = placeSequence(place);
  const index = sequence.findIndex((entry) => entry.id === place.id);
  if (index >= 0 && sequence.length > 1) {
    const nav = element('div', 'place-navigation');
    const prev = button('dock-button', '‹', () => openPlace(sequence[index - 1]));
    const next = button('dock-button', '›', () => openPlace(sequence[index + 1]));
    prev.setAttribute('aria-label', 'Предыдущее место');
    next.setAttribute('aria-label', 'Следующее место');
    prev.disabled = index === 0;
    next.disabled = index === sequence.length - 1;
    nav.append(prev, element('span', '', `${index + 1} из ${sequence.length}`), next);
    body.append(nav);
  }
  byId('detail-body').replaceChildren(body);
  paintDetail(preview, place);
}

function paintDetail(preview, place) {
  preview.width = 770;
  preview.height = 260;
  const detailCtx = preview.getContext('2d');
  const scale = 3.65;
  const middleX = preview.width / 2;
  const middleY = preview.height / 2;
  detailCtx.fillStyle = '#2d6975';
  detailCtx.fillRect(0, 0, preview.width, preview.height);
  if (art.naturalWidth) detailCtx.drawImage(art, middleX - place.x * scale, middleY - place.y * scale, WIDTH * scale, HEIGHT * scale);
  else art.addEventListener('load', () => paintDetail(preview, place), { once: true });
  detailCtx.beginPath();
  detailCtx.arc(middleX, middleY, 13, 0, 2 * Math.PI);
  detailCtx.fillStyle = '#f2cf77';
  detailCtx.fill();
  detailCtx.lineWidth = 4;
  detailCtx.strokeStyle = '#18252c';
  detailCtx.stroke();
}

function linkPayload(place) {
  if (place.category !== 'personal') return 'p_' + place.id;
  const data = new TextEncoder().encode(JSON.stringify([place.x, place.y, place.title, place.description, place.color]));
  return 'm_' + btoa(String.fromCharCode(...data)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function placeFromPayload(payload) {
  if (!payload || payload.length > 900) return null;
  if (payload.startsWith('p_')) return placesById.get(payload.slice(2)) ?? null;
  if (!/^m_[a-z0-9_-]+$/i.test(payload)) return null;
  try {
    const bytes = Uint8Array.from(atob(payload.slice(2).replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
    const [x, y, title, description, color] = JSON.parse(new TextDecoder().decode(bytes));
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > WIDTH || y < 0 || y > HEIGHT) return null;
    if (typeof title !== 'string' || !title.trim() || title.length > 48 || typeof description !== 'string' || description.length > 96) return null;
    if (!Object.hasOwn(markerColors, color)) return null;
    return { x, y, title, description, color, id: 'shared', category: 'personal', region: 'Метка по ссылке', shared: true };
  } catch {
    return null;
  }
}

function openShare(place) {
  const payload = linkPayload(place);
  const web = new URL(location.href);
  web.search = '';
  web.hash = payload;
  const direct = /^[a-z][a-z0-9_]{4,31}$/i.test(botUsername) && payload.length <= 480;
  shareUrl.value = direct ? `https://t.me/${botUsername}?startapp=${payload}` : web.href;
  const telegram = new URL('https://t.me/share/url');
  telegram.search = new URLSearchParams({ url: shareUrl.value, text: place.title });
  byId('send-link').href = telegram.href;
  shareDialog.showModal();
}

byId('send-link').addEventListener('click', (event) => {
  if (!tg?.initData) return;
  event.preventDefault();
  tg.openTelegramLink(event.currentTarget.href);
});
byId('copy-link').addEventListener('click', async (event) => {
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    const copy = event.currentTarget ?? byId('copy-link');
    copy.textContent = 'Скопировано';
    setTimeout(() => { copy.textContent = 'Копировать'; }, 1600);
  } catch {
    shareUrl.focus();
    shareUrl.select();
  }
});

byId('zoom-in').addEventListener('click', () => zoom(1.3));
byId('zoom-out').addEventListener('click', () => zoom(1 / 1.3));
byId('map-home').addEventListener('click', () => center(null));
byId('hide-found').addEventListener('change', resetResults);
search.addEventListener('input', resetResults);
search.addEventListener('focus', () => showDrawer('search'));
function showSelection() {
  showDrawer(null);
  search.blur();
  fitSelection();
}
search.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (visible.length) showSelection();
  }
});
function clearSelection() {
  search.value = '';
  byId('hide-found').checked = false;
  setCategories(Object.keys(categories));
}
byId('show-on-map').addEventListener('click', showSelection);
byId('show-list').addEventListener('click', () => showDrawer('search'));
byId('clear-selection').addEventListener('click', clearSelection);
byId('toggle-filters').addEventListener('click', () => {
  search.blur();
  showDrawer(drawer === 'filters' ? null : 'filters');
});
byId('close-drawer').addEventListener('click', () => {
  search.blur();
  showDrawer(null);
});
function goBack() {
  if (noteDialog.open || shareDialog.open || markerDialog.open) return;
  if (drawer) {
    search.blur();
    showDrawer(null);
  } else if (detail.open) detail.close();
  else if (placing) setPlacement(false);
}
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') goBack(); });
if (tg?.initData && tg.isVersionAtLeast('6.1')) tg.BackButton.onClick(goBack);
for (const close of document.querySelectorAll('[data-close]')) {
  close.addEventListener('click', () => byId(close.dataset.close).close());
}
for (const dialog of [shareDialog, markerDialog, noteDialog]) {
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}
detail.addEventListener('close', () => {
  if (detail.open) return;
  selected = null;
  render();
  updateBackButton();
});
new ResizeObserver(resize).observe(map);
resize();
setPlacement(false);
const incoming = [
  location.hash.slice(1),
  new URLSearchParams(location.search).get('tgWebAppStartParam'),
  tg?.initDataUnsafe?.start_param,
].map(placeFromPayload).find(Boolean);
if (incoming?.shared) shared = incoming;
if (incoming) openPlace(incoming); else render();
loadCloud();
