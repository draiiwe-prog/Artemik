import { categories, collections, markerColors, normalize, places, placesById, types, updatePaidCatalog } from './places.mjs?v=5';
import { HEIGHT, WIDTH, terrainRenderer } from './map.mjs?v=5';
import { paymentApi } from './payment-api.mjs?v=5';
import { photos } from './photos.mjs?v=5';
import { createProgressSync, isProgressKey } from './progress-sync.mjs?v=5';
import { botUsername } from './config.mjs';

const byId = (id) => document.getElementById(id);
const tg = window.Telegram?.WebApp;
if (tg?.initData) {
  tg.ready();
  tg.expand();
  if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes();
}

const map = byId('map');
const terrain = byId('terrain');
const art = byId('terrain-overview');
const drawTerrain = terrainRenderer(art, byId('terrain-tiles'));
const markerLayer = byId('markers');
const search = byId('search');
const favoritesOnly = byId('favorites-only');
const districtSelect = byId('district-filter');
const detail = byId('detail');
const photoDialog = byId('photo-dialog');
const reportDialog = byId('report-dialog');
const reportForm = byId('report-form');
const noteDialog = byId('note-dialog');
const noteForm = byId('note-form');
const plusDialog = byId('map-plus');
const markerDialog = byId('marker-dialog');
const markerForm = byId('marker-form');
const shareDialog = byId('share-dialog');
const shareUrl = byId('share-url');
const cloud = tg?.initData && tg.isVersionAtLeast('6.9') ? tg.CloudStorage : null;
const storagePrefix = 'leonida-atlas-1';
const storageKey = `${storagePrefix}:${tg?.initDataUnsafe?.user?.id ?? 'browser'}`;
const changed = new Set();
const entries = readLocal();
const categoryTotals = new Map();
const subtypesByCategory = new Map();
refreshCategoryTotals();
const collectionTotal = [...collections.values()].reduce((total, group) => total + group.total, 0);

const overview = { x: 413, y: 500, zoom: 1 };
const view = { width: 1, height: 1, scale: 1, ...overview };
let activeCategories = new Set(Object.keys(categories));
const hiddenSubtypes = new Set();
let typeFilter = '';
let collectionFilter = '';
let drawer = null;
let resultLimit = 60;
let clusterOnly = null;
let selected = null;
let detailPhotoUrl;
let shared = null;
let visible = [];
let placing = false;
let draft = null;
let toastTimer;
let searchTimer;
let mapBounds;
let frameRequest = 0;
let pinIndex;
const drawnPins = new Map();
let progress;
let paidAccess = !paymentApi;
let salesEnabled = false;
let paymentBusy = false;
let checkingAccess;
let incomingPayload;
let paymentStatus = tg?.initData ? 'Проверяем доступ…' : 'Для покупки открой карту внутри Telegram.';
const progressSync = paymentApi && tg?.initData ? createProgressSync({
  request: paymentRequest, entries, storageKey, onUpdated: refreshProgress,
  onError: () => message('Прогресс сохранён на устройстве. Синхронизация продолжится при подключении.'),
}) : null;

function refreshCategoryTotals() {
  categoryTotals.clear();
  subtypesByCategory.clear();
  for (const { category, subtype, subtypeLabel } of places) {
    categoryTotals.set(category, (categoryTotals.get(category) ?? 0) + 1);
    if (!subtypesByCategory.has(category)) subtypesByCategory.set(category, new Map());
    const subtypes = subtypesByCategory.get(category);
    const current = subtypes.get(subtype);
    if (current) current.total++;
    else subtypes.set(subtype, { label: subtypeLabel, total: 1 });
  }
}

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
  progress = undefined;
  pinIndex = undefined;
  saveLocal();
  if (progressSync && isProgressKey(key)) {
    progressSync.record(key, value);
    return;
  }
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
          try {
            const value = JSON.parse(raw);
            if (progressSync && isProgressKey(localKey)) progressSync.importLegacy(localKey, value);
            else entries.set(localKey, value);
          } catch { /* ignore invalid entry */ }
        }
        refreshProgress();
      });
    }
  });
}

function refreshProgress() {
  progress = undefined;
  pinIndex = undefined;
  saveLocal();
  render();
  if (detail.open && selected) renderDetail(selected);
}

function isFound(place) {
  return entries.get('found_' + place.id) === true;
}

function isFavorite(place) {
  return entries.get('favorite_' + place.id) === true;
}

function personalPlaces() {
  return [...entries.values()].filter((value) => value?.category === 'personal');
}

function currentProgress() {
  if (progress) return progress;
  const categories = new Map();
  const groups = new Map();
  const subtypes = new Map();
  let total = 0;
  let collected = 0;
  for (const [key, value] of entries) {
    if (value !== true || !key.startsWith('found_')) continue;
    const place = placesById.get(key.slice(6));
    if (!place) continue;
    total++;
    categories.set(place.category, (categories.get(place.category) ?? 0) + 1);
    subtypes.set(place.subtype, (subtypes.get(place.subtype) ?? 0) + 1);
    if (place.collection) {
      collected++;
      groups.set(place.collection, (groups.get(place.collection) ?? 0) + 1);
    }
  }
  progress = { total, collected, categories, groups, subtypes };
  return progress;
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

function matches(place, words, hideFound) {
  if (!activeCategories.has(place.category)) return false;
  if (hiddenSubtypes.has(place.subtype)) return false;
  if (districtSelect.value && place.region !== districtSelect.value) return false;
  if (typeFilter && place.facet !== typeFilter) return false;
  if (collectionFilter && (!place.collection || (collectionFilter !== 'all' && place.collection !== collectionFilter))) return false;
  if (hideFound && isFound(place)) return false;
  if (favoritesOnly.checked && !isFavorite(place)) return false;
  if (!words.length) return true;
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
  if (next === 'search') render();
  updateBackButton();
}

function setCategories(ids) {
  activeCategories = new Set(ids);
  hiddenSubtypes.clear();
  typeFilter = '';
  collectionFilter = '';
  renderTypes();
  resetResults();
}

function updateBackButton() {
  if (!tg?.initData || !tg.isVersionAtLeast('6.1')) return;
  if (drawer || detail.open || plusDialog.open || placing) tg.BackButton.show(); else tg.BackButton.hide();
}

const categoryButtons = new Map();
for (const [id, info] of Object.entries(categories)) {
  const group = element('section', 'layer-group');
  const header = element('div', 'layer-header');
  const row = element('label', 'layer');
  const toggle = element('input');
  toggle.type = 'checkbox';
  toggle.addEventListener('change', () => {
    if (toggle.checked) activeCategories.add(id); else activeCategories.delete(id);
    for (const subtype of subtypesByCategory.get(id)?.keys() ?? []) hiddenSubtypes.delete(subtype);
    if (typeFilter && !activeCategories.has(types[typeFilter]?.category)) typeFilter = '';
    renderTypes();
    resetResults();
  });
  const icon = element('span', 'layer-dot');
  icon.style.background = info.color;
  const count = element('span', 'layer-count');
  const list = element('div', 'subtype-list');
  list.id = `sublayers-${id}`;
  list.hidden = true;
  const expand = button('layer-expand', '⌄', () => {
    list.hidden = !list.hidden;
    expand.setAttribute('aria-expanded', String(!list.hidden));
  });
  expand.setAttribute('aria-label', `Подкатегории: ${info.label}`);
  expand.setAttribute('aria-controls', list.id);
  expand.setAttribute('aria-expanded', 'false');
  row.append(toggle, icon, element('span', '', info.label), count);
  header.append(row, expand);
  group.append(header, list);
  categoryButtons.set(id, { toggle, count, list, expand, children: new Map() });
  byId('categories').append(group);
  if (['vehicle', 'safe', 'weapon', 'card', 'collectible', 'personal'].includes(id)) {
    byId('suggestions').append(button('chip', info.label, () => {
      search.value = '';
      setCategories([id]);
      search.blur();
      showDrawer('search');
    }));
  }
}

byId('suggestions').append(button('chip', '★ Избранные', () => {
  search.value = '';
  favoritesOnly.checked = true;
  setCategories(Object.keys(categories));
  search.blur();
  showDrawer('search');
}));

function allLayersActive() {
  return !hiddenSubtypes.size && activeCategories.size === categoryButtons.size;
}

function renderSubtypes() {
  for (const [category, layer] of categoryButtons) {
    const subtypes = subtypesByCategory.get(category) ?? new Map();
    layer.expand.hidden = subtypes.size <= 1;
    if (layer.expand.hidden) layer.list.hidden = true;
    layer.children.clear();
    const list = document.createDocumentFragment();
    for (const [id, { label, total }] of [...subtypes].sort((a, b) => a[1].label.localeCompare(b[1].label, 'ru'))) {
      const row = element('label', 'subtype-row');
      const toggle = element('input');
      toggle.type = 'checkbox';
      const count = element('span', 'layer-count');
      toggle.addEventListener('change', () => {
        if (toggle.checked && !activeCategories.has(category)) {
          activeCategories.add(category);
          for (const sibling of subtypes.keys()) hiddenSubtypes.add(sibling);
        }
        if (toggle.checked) hiddenSubtypes.delete(id); else hiddenSubtypes.add(id);
        typeFilter = '';
        renderTypes();
        resetResults();
      });
      row.append(toggle, element('span', '', label), count);
      list.append(row);
      layer.children.set(id, { toggle, count, total });
    }
    layer.list.replaceChildren(list);
  }
  const district = districtSelect.value;
  const placesWithDistrict = [...new Set(places.map((place) => place.region).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
  districtSelect.replaceChildren(new Option('Все районы', ''), ...placesWithDistrict.map((name) => new Option(name, name)));
  if (placesWithDistrict.includes(district)) districtSelect.value = district;
}

byId('select-all').addEventListener('click', () => setCategories(allLayersActive() ? [] : Object.keys(categories)));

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
  clearTimeout(searchTimer);
  searchTimer = undefined;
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
renderSubtypes();

function renderPlus() {
  const stats = currentProgress();
  byId('plus-summary').textContent = paidAccess
    ? `Собрано ${stats.collected.toLocaleString('ru')} из ${collectionTotal.toLocaleString('ru')} находок`
    : `${collectionTotal.toLocaleString('ru')} находок в ${collections.size} коллекциях. Разовый доступ для текущего аккаунта Telegram.`;
  byId('plus-show-all').hidden = !paidAccess;
  byId('plus-payment').hidden = paidAccess;
  byId('plus-payment-state').textContent = paymentStatus;
  byId('plus-buy').disabled = paymentBusy || !salesEnabled || !tg?.initData;
  byId('plus-check').disabled = paymentBusy || !tg?.initData;
  const grid = document.createDocumentFragment();
  for (const [id, group] of collections) {
    const card = paidAccess ? button('plus-card', null, () => showCollection(id)) : element('div', 'plus-card');
    const icon = element('span', '', group.icon);
    icon.setAttribute('aria-hidden', 'true');
    const info = element('span');
    const count = stats.groups.get(id) ?? 0;
    info.append(element('strong', '', paidAccess ? `${count} / ${group.total}` : group.total), element('small', '', group.label));
    card.append(icon, info);
    grid.append(card);
  }
  byId('plus-collections').replaceChildren(grid);
}

function showCollection(id) {
  if (!paidAccess) return;
  plusDialog.close();
  search.value = '';
  favoritesOnly.checked = false;
  activeCategories = new Set(Object.keys(categories));
  hiddenSubtypes.clear();
  districtSelect.value = '';
  collectionFilter = id;
  typeFilter = '';
  renderTypes();
  resetResults();
  showSelection();
}

byId('open-plus').addEventListener('click', () => {
  showDrawer(null);
  search.blur();
  if (detail.open) detail.close();
  setPlacement(false);
  renderPlus();
  plusDialog.showModal();
  checkAccess();
  updateBackButton();
});
byId('plus-show-all').addEventListener('click', () => showCollection('all'));
plusDialog.addEventListener('close', updateBackButton);

async function paymentRequest(path, method = 'GET', data) {
  const headers = { Authorization: 'tma ' + tg.initData };
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, paymentApi), {
    method,
    headers,
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Платёжный сервер недоступен');
  return response.json();
}

function replacePaidCatalog(rows) {
  updatePaidCatalog(rows);
  refreshCategoryTotals();
  renderSubtypes();
  progress = undefined;
  pinIndex = undefined;
  if (selected?.collection && !paidAccess) detail.close();
  if (!paidAccess && collectionFilter) collectionFilter = '';
  render();
}

function checkAccess(afterPayment = false) {
  if (!paymentApi || !tg?.initData) return;
  if (checkingAccess) return checkingAccess;
  checkingAccess = (async () => {
    const attempts = afterPayment ? 6 : 1;
    try {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const status = await paymentRequest('/api/status');
        salesEnabled = status.enabled === true;
        if (status.access && !paidAccess) {
          const data = await paymentRequest('/api/collections');
          paidAccess = true;
          replacePaidCatalog(data.records);
          const place = placeFromPayload(incomingPayload);
          if (place) {
            if (plusDialog.open) plusDialog.close();
            openPlace(place);
          }
          incomingPayload = undefined;
          return;
        }
        if (!status.access && paidAccess) {
          paidAccess = false;
          replacePaidCatalog([]);
        }
        if (status.access || !afterPayment) break;
        if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 900));
      }
      paymentStatus = afterPayment && !paidAccess ? 'Ожидаем подтверждение Telegram. Нажми «Проверить доступ» через минуту.' : salesEnabled ? '249 Telegram Stars списываются один раз.' : 'Покупки временно недоступны.';
    } catch {
      if (!paidAccess) salesEnabled = false;
      paymentStatus = 'Не удалось проверить доступ. Попробуй ещё раз.';
    } finally {
      checkingAccess = undefined;
      if (plusDialog.open) renderPlus();
    }
  })();
  return checkingAccess;
}

byId('plus-check').addEventListener('click', () => checkAccess());
byId('plus-buy').addEventListener('click', async () => {
  if (paymentBusy || !salesEnabled || !tg?.initData || !tg.isVersionAtLeast('6.1')) return;
  paymentBusy = true;
  paymentStatus = 'Создаём счёт…';
  renderPlus();
  try {
    const data = await paymentRequest('/api/invoice', 'POST');
    const outcome = await new Promise((resolve) => tg.openInvoice(data.invoice, resolve));
    if (outcome === 'paid' || outcome === 'pending') paymentStatus = 'Проверяем статус в Telegram…';
    if (plusDialog.open) renderPlus();
    await checkAccess(outcome === 'paid' || outcome === 'pending');
  } catch {
    await checkAccess();
    if (!paidAccess) paymentStatus = 'Не удалось открыть счёт. Попробуй ещё раз или обратись в поддержку.';
  } finally {
    paymentBusy = false;
    if (plusDialog.open) renderPlus();
  }
});
byId('plus-support').addEventListener('click', (event) => {
  if (!tg?.initData) return;
  event.preventDefault();
  tg.openTelegramLink(event.currentTarget.href);
});

function render() {
  const results = byId('results');
  const query = normalize(search.value);
  const words = query ? query.split(/\s+/) : [];
  const personal = personalPlaces();
  if (shared) personal.unshift(shared);
  const all = personal.length ? [...personal, ...places] : places;
  const stats = currentProgress();
  for (const [id, { toggle, count, children }] of categoryButtons) {
    const total = id === 'personal' ? personal.length : categoryTotals.get(id) ?? 0;
    const found = stats.categories.get(id) ?? 0;
    const counter = found ? `${found} / ${total}` : String(total);
    const active = activeCategories.has(id);
    let enabled = 0;
    for (const [key, child] of children) {
      child.toggle.checked = active && !hiddenSubtypes.has(key);
      if (child.toggle.checked) enabled++;
      const progress = stats.subtypes.get(key) ?? 0;
      child.count.textContent = progress ? `${progress} / ${child.total}` : String(child.total);
    }
    toggle.checked = active && (!children.size || enabled > 0);
    toggle.indeterminate = enabled > 0 && enabled < children.size;
    if (count.textContent !== counter) count.textContent = counter;
  }
  byId('select-all').textContent = allLayersActive() ? 'Снять все' : 'Отметить все';
  const hideFound = byId('hide-found').checked;
  const narrowed = Boolean(words.length || typeFilter || collectionFilter || !allLayersActive() || districtSelect.value || hideFound || favoritesOnly.checked || clusterOnly);
  if (!narrowed) {
    visible = all;
  } else {
    const byTitle = [];
    const rest = [];
    const phrase = words.join(' ');
    for (const place of all) {
      if (!matches(place, words, hideFound)) continue;
      const inTitle = phrase && (place.searchTitle ?? normalize(place.title)).includes(phrase);
      (inTitle ? byTitle : rest).push(place);
    }
    visible = byTitle.length ? byTitle.concat(rest) : rest;
  }
  const listed = clusterOnly ? visible.filter((place) => clusterOnly.has(place.id)) : visible;
  byId('summary').textContent = `Найдено ${stats.total}/${places.length}`;
  byId('map-status').textContent = `На карте: ${visible.length}`;
  byId('selection-bar').hidden = !narrowed;
  const singleCategory = activeCategories.size === 1 ? categories[activeCategories.values().next().value].label : 'Подборка';
  const collectionLabel = collectionFilter === 'all' ? 'Карта+' : collections.get(collectionFilter)?.label;
  const listLabel = words.length ? `«${search.value.trim()}»` : typeFilter ? types[typeFilter].label : collectionLabel || districtSelect.value || (favoritesOnly.checked ? 'Избранные' : singleCategory);
  byId('selection-label').textContent = `${listLabel} · ${listed.length}`;
  byId('suggestions').hidden = narrowed;
  byId('show-on-map').disabled = !listed.length;
  if (plusDialog.open) renderPlus();
  draw();
  if (drawer !== 'search') return;
  const scroll = results.scrollTop;
  const items = document.createDocumentFragment();
  if (clusterOnly) items.append(button('secondary clear-cluster', 'Показать все результаты', resetResults));

  if (!visible.length) {
    let text = 'Места не найдены. Попробуйте изменить поиск или фильтры.';
    if (favoritesOnly.checked && !words.length) text = 'Точки из избранного появятся здесь. Добавить точку можно звёздочкой в её карточке.';
    else if (singleCategory === categories.personal.label && !words.length) text = 'Ваши метки появятся здесь. Нажмите «+», чтобы добавить первую.';
    items.append(element('p', 'empty', text));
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
      items.append(group);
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
    const indicator = element('span', found ? 'arrow found-arrow' : 'arrow', found ? '✓' : '›');
    if (isFavorite(place)) indicator.prepend(element('span', 'favorite-indicator', '★ '));
    row.append(icon, lines, indicator);
    items.append(row);
  }
  if (listed.length > resultLimit) {
    items.append(button('secondary more', `Показать ещё · ${listed.length - resultLimit}`, () => {
      resultLimit += 60;
      render();
    }));
  }
  results.replaceChildren(items);
  results.scrollTop = scroll;
}

function resize() {
  mapBounds = map.getBoundingClientRect();
  view.width = Math.max(1, mapBounds.width);
  view.height = Math.max(1, mapBounds.height);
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

function draw() {
  if (frameRequest) return;
  frameRequest = requestAnimationFrame(() => {
    frameRequest = 0;
    if (view.width < 2 || view.height < 2) return;
    const origin = position(0, 0);
    drawTerrain(view, origin);
    drawPins(origin);
  });
}

function indexPins(step) {
  const selectedId = selected?.id;
  if (pinIndex?.places !== visible || pinIndex.selectedId !== selectedId) {
    pinIndex = { places: visible, selectedId, levels: new Map() };
  }
  const ready = pinIndex.levels.get(step);
  if (ready) return ready;
  const cells = new Map();
  const individual = new Map();
  for (const place of visible) {
    if (place.id === selectedId || place.category === 'personal') {
      individual.set(place.id, { members: [place], x: place.x, y: place.y });
      continue;
    }
    const key = Math.floor(place.x / step) + ':' + Math.floor(place.y / step);
    const cell = cells.get(key);
    if (cell) {
      cell.members.push(place);
      cell.x += place.x;
      cell.y += place.y;
    } else {
      cells.set(key, { members: [place], x: place.x, y: place.y });
    }
  }
  for (const cell of cells.values()) {
    cell.x /= cell.members.length;
    cell.y /= cell.members.length;
  }
  if (pinIndex.levels.size >= 7) pinIndex.levels.delete(pinIndex.levels.keys().next().value);
  const result = { cells, individual };
  pinIndex.levels.set(step, result);
  return result;
}

function activatePin(key) {
  const cell = drawnPins.get(key)?.cell;
  if (!cell || placing) return;
  if (cell.members.length === 1) {
    openPlace(cell.members[0]);
  } else if (view.zoom < 10) {
    Object.assign(view, { x: cell.x, y: cell.y, zoom: Math.min(12, view.zoom * 2) });
    updateScale();
    draw();
  } else {
    clusterOnly = new Set(cell.members.map((entry) => entry.id));
    byId('results').scrollTop = 0;
    showDrawer('search');
    byId('results').querySelector('.result')?.focus();
  }
}

function drawPins(origin) {
  const gap = view.width < 650 ? 51 : 62;
  const step = gap / (2 ** (Math.round(Math.log2(view.scale) * 2) / 2));
  const { cells, individual } = indexPins(step);
  const left = (-origin.x - 32) / view.scale;
  const top = (-origin.y - 32) / view.scale;
  const right = left + (view.width + 64) / view.scale;
  const bottom = top + (view.height + 64) / view.scale;
  const seen = new Set();
  markerLayer.style.transform = `translate3d(${origin.x}px,${origin.y}px,0)`;
  for (let y = Math.floor(top / step); y <= Math.floor(bottom / step); y++) {
    for (let x = Math.floor(left / step); x <= Math.floor(right / step); x++) {
      const cell = cells.get(x + ':' + y);
      if (cell) updatePin(x + ':' + y, cell);
    }
  }
  for (const [key, cell] of individual) updatePin(key, cell);
  for (const [key, entry] of drawnPins) {
    if (seen.has(key)) continue;
    entry.pin.remove();
    drawnPins.delete(key);
  }

  function updatePin(key, cell) {
    if (cell.x < left || cell.x > right || cell.y < top || cell.y > bottom) return;
    seen.add(key);
    let entry = drawnPins.get(key);
    if (!entry) {
      const pin = button('pin', null, () => activatePin(key));
      entry = { pin };
      drawnPins.set(key, entry);
      markerLayer.append(pin);
    }
    if (entry.cell !== cell) {
      const { pin } = entry;
      const count = cell.members.length;
      const [place] = cell.members;
      const cluster = count > 1;
      const name = cluster ? `${count} мест рядом` : place.title;
      pin.textContent = cluster ? String(count) : symbolFor(place);
      pin.classList.toggle('cluster', cluster);
      pin.classList.toggle('found', !cluster && isFound(place));
      pin.classList.toggle('selected', !cluster && selected?.id === place.id);
      pin.title = name;
      pin.setAttribute('aria-label', name);
      pin.style.setProperty('--pin-color', cluster ? 'var(--yellow)' : colorFor(place));
    }
    if (entry.cell !== cell || entry.scale !== view.scale) {
      entry.pin.style.translate = `${cell.x * view.scale}px ${cell.y * view.scale}px`;
      entry.scale = view.scale;
    }
    entry.cell = cell;
  }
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
  return { x: event.clientX - mapBounds.left, y: event.clientY - mapBounds.top };
}

function pinch([first, second]) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2, span: Math.hypot(first.x - second.x, first.y - second.y) };
}

map.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || fingers.size >= 2) return;
  if (event.target !== terrain && !event.target.closest('.pin')) return;
  mapBounds = map.getBoundingClientRect();
  if (!fingers.size) dragged = false;
  if (event.target === terrain) map.setPointerCapture(event.pointerId);
  const pos = point(event);
  fingers.set(event.pointerId, { ...pos, startX: pos.x, startY: pos.y });
  if (fingers.size === 2) {
    for (const id of fingers.keys()) map.setPointerCapture(id);
    dragged = true;
  }
});
map.addEventListener('pointermove', (event) => {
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
  if (!map.hasPointerCapture(event.pointerId)) map.setPointerCapture(event.pointerId);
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
for (const name of ['pointerup', 'pointercancel']) map.addEventListener(name, finishPointer);
map.addEventListener('lostpointercapture', (event) => {
  if (event.target === map) finishPointer(event);
});
map.addEventListener('pointerleave', (event) => {
  if (!map.hasPointerCapture(event.pointerId)) finishPointer(event);
});
map.addEventListener('wheel', (event) => {
  if (event.target !== terrain && !event.target.closest('.pin')) return;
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
  if (favoritesOnly.checked && !isFavorite(place)) return [place];
  const narrowed = search.value.trim() || typeFilter || collectionFilter || !allLayersActive() || districtSelect.value || favoritesOnly.checked || clusterOnly;
  const context = clusterOnly ? visible.filter((entry) => clusterOnly.has(entry.id)) : visible;
  if (narrowed && context.some((entry) => entry.id === place.id)) return context;
  return places.filter((entry) => entry.facet === place.facet && (!byId('hide-found').checked || !isFound(entry) || entry.id === place.id));
}

function closestUnfound(place, sequence) {
  let closest;
  let distance = Infinity;
  for (const candidate of sequence) {
    if (candidate.id === place.id || candidate.facet !== place.facet || isFound(candidate)) continue;
    const squared = (candidate.x - place.x) ** 2 + (candidate.y - place.y) ** 2;
    if (squared >= distance) continue;
    closest = candidate;
    distance = squared;
  }
  return closest;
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

function appendPointPhoto(body, place) {
  const media = Object.hasOwn(photos, place.id) ? photos[place.id] : null;
  if (!media && !place.photoCredit) return;
  if (media && !/^photo-[a-z0-9_-]+\.webp$/.test(media.file)) return;
  const image = element('img', 'point-photo');
  if (media) image.src = new URL('./' + media.file, import.meta.url).href;
  image.alt = `Фото места ${place.title}`;
  image.loading = 'lazy';
  image.decoding = 'async';
  const open = button('point-photo-button', null, () => {
    const large = byId('point-photo-large');
    large.src = image.src;
    large.alt = image.alt;
    const credit = byId('point-photo-credit');
    const attribution = media?.credit || place.photoCredit;
    credit.textContent = attribution;
    credit.hidden = !attribution;
    photoDialog.showModal();
  });
  open.setAttribute('aria-label', 'Открыть фото места');
  open.append(image);
  image.addEventListener('error', () => open.remove(), { once: true });
  body.append(open);
  if (!media) {
    open.hidden = true;
    fetch(new URL('/api/collection-photo/' + encodeURIComponent(place.id), paymentApi), {
      headers: { Authorization: 'tma ' + tg.initData }, signal: AbortSignal.timeout(8_000),
    }).then((response) => response.ok ? response.blob() : null).then((blob) => {
      if (!blob || !open.isConnected) return;
      detailPhotoUrl = URL.createObjectURL(blob);
      image.src = detailPhotoUrl;
      open.hidden = false;
    }).catch(() => open.remove());
  }
}

function releaseDetailPhoto() {
  if (detailPhotoUrl) URL.revokeObjectURL(detailPhotoUrl);
  detailPhotoUrl = undefined;
}

function openReport(place) {
  if (reportForm.querySelector('button[type="submit"]').disabled) return;
  reportForm.reset();
  reportForm.dataset.place = place.id;
  byId('report-place').textContent = place.title;
  const status = byId('report-status');
  status.hidden = true;
  reportDialog.showModal();
}

reportForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = reportForm.querySelector('button[type="submit"]');
  const status = byId('report-status');
  const data = new FormData(reportForm);
  const photo = data.get('photo');
  status.hidden = false;
  if (photo.size > 4_000_000) {
    status.textContent = 'Фото должно быть до 4 МБ.';
    return;
  }
  if (!photo.size) data.delete('photo');
  data.set('place', reportForm.dataset.place);
  submit.disabled = true;
  status.textContent = 'Отправляем правку…';
  try {
    const response = await fetch(new URL('/api/report', paymentApi), {
      method: 'POST', headers: { Authorization: 'tma ' + tg.initData }, body: data, signal: AbortSignal.timeout(17_000),
    });
    if (response.status === 429) status.textContent = 'Лимит правок на этот час исчерпан. Попробуй позже.';
    else if (!response.ok) status.textContent = 'Не удалось отправить. Проверь текст и формат файла.';
    else {
      reportDialog.close();
      message('Правка отправлена владельцу');
    }
  } catch {
    status.textContent = 'Не удалось отправить. Попробуй ещё раз.';
  } finally {
    submit.disabled = false;
  }
});

function safeCode(place) {
  if (place.category !== 'safe') return '';
  return `${place.description || ''} ${place.title}`.match(/\b(?:code|combination)\s*:?\s*(\d{4,8}|\d{1,2}[-– ]\d{1,2}[-– ]\d{1,2})(?!\d)/i)?.[1] || '';
}

function appendPointGuide(body, place) {
  const guide = element('section', 'point-guide');
  const safe = place.category === 'safe';
  const code = safeCode(place);
  const noCode = safe && /\bno code (?:is )?(?:needed|required)\b/i.test(place.description || '');
  guide.append(element('h3', '', 'Где искать'));
  if (code) guide.append(element('span', 'detail-fact', 'Код сейфа · ' + code));
  else if (noCode) guide.append(element('span', 'detail-fact', 'Код не нужен'));
  const information = place.hint || place.description;
  const codeOnly = /^\s*(?:(?:safe\s+)?code\s*:\s*[\d –-]+|no code (?:is )?(?:needed|required))\.?\s*$/i.test(information);
  if (information && !codeOnly) guide.append(element('p', 'description', information));
  else guide.append(element('p', 'description', 'Место отмечено на схеме. Дополнительной подсказки для этой точки пока нет.'));
  body.append(guide);
}

function renderDetail(place) {
  releaseDetailPhoto();
  const body = element('div', 'dialog-content');
  const close = button('close', '×', () => detail.close());
  close.setAttribute('aria-label', 'Закрыть');
  const label = element('p', 'eyebrow', (types[place.facet]?.label || categories[place.category].label).toUpperCase());
  const title = element('h2', '', place.title);
  title.id = 'detail-title';
  const preview = element('canvas', 'detail-map');
  preview.setAttribute('role', 'img');
  preview.setAttribute('aria-label', 'Схема местности с отмеченной точкой');
  body.append(close, label, title);
  if (place.region) body.append(element('p', 'detail-region', place.region));
  appendPointPhoto(body, place);
  body.append(preview);
  if (place.category !== 'personal') {
    const favorite = button('secondary point-favorite', null, () => {
      saveEntry('favorite_' + place.id, !isFavorite(place));
      updateFavorite();
      render();
    });
    function updateFavorite() {
      const saved = isFavorite(place);
      favorite.textContent = saved ? '★' : '☆';
      favorite.title = saved ? 'Убрать из избранного' : 'В избранное';
      favorite.setAttribute('aria-label', favorite.title);
      favorite.setAttribute('aria-pressed', saved);
    }
    updateFavorite();
    body.append(favorite);
    appendPointGuide(body, place);
    const note = entries.get('note_' + place.id);
    if (note) body.append(element('p', 'saved-note', note));
    body.append(button('note-button', note ? 'Изменить личную заметку' : '+ Личная заметка', () => openNote(place)));
    if (paymentApi && tg?.initData) body.append(button('note-button', 'Предложить правку', () => openReport(place)));
  } else if (place.description) {
    body.append(element('p', 'description', place.description));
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
  const nearby = closestUnfound(place, sequence);
  if (nearby) body.append(button('secondary nearby-button', 'Ближайшая ненайденная точка', () => openPlace(nearby)));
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
favoritesOnly.addEventListener('change', resetResults);
districtSelect.addEventListener('change', resetResults);
search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(resetResults, 65);
});
search.addEventListener('focus', () => showDrawer('search'));
function showSelection() {
  if (searchTimer !== undefined) resetResults();
  showDrawer(null);
  search.blur();
  fitSelection();
}
search.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (searchTimer !== undefined) resetResults();
    if (visible.length) showSelection();
  }
});
function clearSelection() {
  search.value = '';
  byId('hide-found').checked = false;
  favoritesOnly.checked = false;
  districtSelect.value = '';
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
  const modal = [reportDialog, photoDialog, noteDialog, shareDialog, markerDialog, plusDialog].find((item) => item.open);
  if (modal) modal.close();
  else if (drawer) {
    search.blur();
    showDrawer(null);
  } else if (detail.open) detail.close();
  else if (placing) setPlacement(false);
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  goBack();
});
if (tg?.initData && tg.isVersionAtLeast('6.1')) tg.BackButton.onClick(goBack);
for (const close of document.querySelectorAll('[data-close]')) {
  close.addEventListener('click', () => byId(close.dataset.close).close());
}
for (const dialog of [shareDialog, markerDialog, noteDialog, plusDialog, photoDialog, reportDialog]) {
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}
detail.addEventListener('close', () => {
  if (detail.open) return;
  releaseDetailPhoto();
  selected = null;
  render();
  updateBackButton();
});
new ResizeObserver(resize).observe(map);
resize();
setPlacement(false);
const payloads = [
  location.hash.slice(1),
  new URLSearchParams(location.search).get('tgWebAppStartParam'),
  tg?.initDataUnsafe?.start_param,
];
const incoming = payloads.map(placeFromPayload).find(Boolean);
if (!incoming) incomingPayload = payloads.find((payload) => payload?.startsWith('p_'));
if (incoming?.shared) shared = incoming;
if (incoming) openPlace(incoming); else render();
loadCloud();
progressSync?.refresh();
checkAccess();
window.addEventListener('online', () => progressSync?.refresh());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  progressSync?.refresh();
  if (!paymentBusy) checkAccess();
});
