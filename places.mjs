import { records, kinds } from './catalog.mjs';

export const categories = {
  card: { label: 'Карточки', symbol: '✦', color: 'var(--violet)', keywords: 'карточка коллекционные карты' },
  vehicle: { label: 'Машины', symbol: '↗', color: 'var(--yellow)', keywords: 'транспорт авто автомобиль машина машины тачка тачки мотоцикл катер самолёт' },
  weapon: { label: 'Оружие', symbol: '+', color: 'var(--blue)', keywords: 'пушка оружия винтовка пистолет' },
  safe: { label: 'Сейфы', symbol: '▣', color: 'var(--pink)', keywords: 'сейф сейфа сейфы сейфов код коды комбинация' },
  collectible: { label: 'Коллекции', symbol: '◇', color: 'var(--violet)', keywords: 'коллекционное коллекционный тайник предмет' },
  activity: { label: 'Задания', symbol: '▲', color: 'var(--mint)', keywords: 'активность задание миссия' },
  services: { label: 'Заведения', symbol: '●', color: 'var(--blue)', keywords: 'магазины транспорт места' },
  other: { label: 'Прочее', symbol: '∙', color: 'var(--cream)', keywords: '' },
  personal: { label: 'Мои метки', symbol: '●', color: 'var(--mint)', keywords: '' },
};
export const markerColors = { mint: 'var(--mint)', gold: 'var(--yellow)', pink: 'var(--pink)', blue: 'var(--blue)' };

const labels = {
  flamingo: 'Фламинго', card: 'Коллекционные карточки', waink: 'Сканы WAiNK', magazine: 'Журналы, книги и комиксы',
  meditation: 'Медитация', underwater: 'Подводные находки', kenton: 'Наборы Кентона', playlist: 'Плейлисты',
  hoop: 'Баскетбольные кольца', bret: 'Цели Брета', stunt: 'Трюки и прыжки', race: 'Гонки',
  drone: 'Испытания с дроном', range: 'Тиры', arcade: 'Аркады, бильярд и мини-гольф', gang: 'Операции банд',
  bank: 'Банки и хранилища', smash: 'Кражи из витрин', store: 'Ограбления магазинов', fence: 'Скупщики и Pay ’n’ Spray',
  other: 'Другое', package: 'Тайники и скрытые пакеты', meteorite: 'Метеориты', treasure: 'Сокровища',
  bottle: 'Послания в бутылках', bookswap: 'Книгообмен', mural: 'Муралы 1010', streetart: 'Стрит-арт Ahol',
  vehicle: 'Особые машины и транспорт', bridge: 'Полёты под мостами', knife: 'Полёты на ноже', basejump: 'Прыжки с парашютом',
  fishing: 'Рыбалка', hunting: 'Охота', event: 'Случайные события', safe: 'Сейфы',
  towatm: 'Буксируемые банкоматы', payday: 'Кредитные организации', weapon: 'Оружие', safehouse: 'Убежища',
  shop: 'Магазины и услуги', food: 'Кафе, бары и клубы', hotel: 'Отели', transport: 'Транспортные службы',
  civic: 'Полиция, больницы и учреждения', leisure: 'Отдых и спорт', nature: 'Природа', building: 'Здания и достопримечательности',
};
const groups = { Collectibles: 'collectible', Activities: 'activity', Crime: 'activity', Places: 'services', Other: 'other' };
export const types = Object.fromEntries(kinds.map((kind) => [
  kind.key,
  { label: labels[kind.key] || kind.name, english: kind.name, category: ['card', 'vehicle', 'safe', 'weapon'].includes(kind.key) ? kind.key : groups[kind.group] },
]));
const vehicleTypes = {
  'Standout vehicle': 'vehicle-standout',
  'Vehicle spawn': 'vehicle-spawn',
  'Vehicle request': 'vehicle-request',
};
Object.assign(types, {
  'vehicle-standout': { label: 'Особые машины', category: 'vehicle' },
  'vehicle-spawn': { label: 'Точки появления транспорта', category: 'vehicle' },
  'vehicle-request': { label: 'Машины для заданий', category: 'vehicle' },
});

const groupDetails = {
  meteorite: ['Метеориты', '☄'],
  treasure: ['Сокровища', '◆'],
  shipwreck: ['Затонувшие корабли', '⚓'],
  flamingo: ['Фламинго', '🦩'],
  underwater: ['Подводные находки', '◈'],
  streetart: ['Стрит-арт Ahol', '🎨'],
  noflusher: ['Граффити NoFlusher', '✎'],
  mural: ['Муралы 1010', '▧'],
  watch: ['Часы', '◷'],
  package: ['Тайники', '▣'],
  loot: ['Жёлтые ящики', '◩'],
  scoop: ['Контейнеры SCOOP', '▰'],
  easter: ['Пасхалки', '✦'],
  bottle: ['Послания в бутылках', '♧'],
  playlist: ['Плейлисты', '♫'],
};
const groupByFact = {
  'Yellow Loot Box': 'loot', 'Scoop Container': 'scoop', 'Easter Egg': 'easter',
  'Luxury Watch': 'watch', 'Waink Noflusher': 'noflusher',
};

export const places = records.map(([id, kind, x, y, title, region, description, fact, sources]) => {
  const facet = kind === 'vehicle' ? vehicleTypes[fact] || kind : kind;
  const type = types[facet];
  const category = type?.category || 'other';
  const byKind = kind === 'package' && /shipwreck/i.test(title) ? 'shipwreck' : Object.hasOwn(groupDetails, kind) ? kind : '';
  const collection = Object.hasOwn(groupByFact, fact) ? groupByFact[fact] : byKind;
  const searchTitle = title.toLowerCase().replaceAll('ё', 'е');
  const keywords = [searchTitle, region, description, fact, type?.label, type?.english, groupDetails[collection]?.[0], categories[category].keywords]
    .join(' ').toLowerCase().replaceAll('ё', 'е');
  return { id, facet, category, collection, x, y, title, region, description, fact, sources, keywords, searchTitle };
});
export const placesById = new Map(places.map((place) => [place.id, place]));
const counts = new Map();
for (const { collection } of places) {
  if (collection) counts.set(collection, (counts.get(collection) || 0) + 1);
}
export const collections = new Map(Object.entries(groupDetails).filter(([id]) => counts.has(id)).map(([id, [label, icon]]) => [id, { label, icon, total: counts.get(id) }]));
