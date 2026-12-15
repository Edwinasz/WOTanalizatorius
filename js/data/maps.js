/**
 * World of Tanks map database: bounding boxes, display names (EN/LT),
 * base positions, minimap image CDN URLs, and coordinate transforms.
 */

const WOT_GRID_ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K'];
const WOT_GRID_COLS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

function box(half) {
  return { minX: -half, minZ: -half, maxX: half, maxZ: half };
}

/**
 * Standard WoT map metadata keyed by internal `mapName` (geometryName).
 * Bounds are in meters: [minX, maxX] (West->East), [minZ, maxZ] (South->North).
 */
export const WOT_MAPS = {
  '01_karelia': {
    nameEn: 'Karelia',
    nameLt: 'Karelija',
    bounds: box(500),
    bases: { 1: { x: 255, z: 255 }, 2: { x: -255, z: -255 } },
  },
  '02_malinovka': {
    nameEn: 'Malinovka',
    nameLt: 'Malinovka',
    bounds: box(500),
    bases: { 1: { x: -255, z: -135 }, 2: { x: 165, z: 160 } },
  },
  '04_himmelsdorf': {
    nameEn: 'Himmelsdorf',
    nameLt: 'Himelsdorfas',
    bounds: box(350),
    bases: { 1: { x: -45, z: -265 }, 2: { x: 45, z: 265 } },
    encounterBase: { x: -165, z: 5 },
  },
  '05_prohorovka': {
    nameEn: 'Prokhorovka',
    nameLt: 'Prochorovka',
    bounds: box(500),
    bases: { 1: { x: -65, z: 425 }, 2: { x: -45, z: -425 } },
  },
  '06_ensk': {
    nameEn: 'Ensk',
    nameLt: 'Enskas',
    bounds: box(300),
    bases: { 1: { x: 20, z: 215 }, 2: { x: 20, z: -215 } },
  },
  '07_lakeville': {
    nameEn: 'Lakeville',
    nameLt: 'Leikvilis',
    bounds: box(400),
    bases: { 1: { x: 15, z: 295 }, 2: { x: 15, z: -295 } },
  },
  '08_ruinberg': {
    nameEn: 'Ruinberg',
    nameLt: 'Ruinbergas',
    bounds: box(400),
    bases: { 1: { x: -10, z: -290 }, 2: { x: -10, z: 290 } },
  },
  '10_hills': {
    nameEn: 'Mines',
    nameLt: 'Kasyklos',
    bounds: box(400),
    bases: { 1: { x: -115, z: 295 }, 2: { x: 105, z: -310 } },
  },
  '11_murovanka': {
    nameEn: 'Murovanka',
    nameLt: 'Murovanka',
    bounds: box(500),
    bases: { 1: { x: -60, z: 380 }, 2: { x: -60, z: -380 } },
  },
  '13_erlenberg': {
    nameEn: 'Erlenberg',
    nameLt: 'Erlenbergas',
    bounds: box(500),
    bases: { 1: { x: 245, z: 375 }, 2: { x: -245, z: -375 } },
  },
  '14_siegfried_line': {
    nameEn: 'Siegfried Line',
    nameLt: 'Zygfrido linija',
    bounds: box(500),
    bases: { 1: { x: -195, z: 375 }, 2: { x: -195, z: -375 } },
  },
  '17_munchen': {
    nameEn: 'Widepark',
    nameLt: 'Platusis parkas',
    bounds: box(300),
    bases: { 1: { x: 0, z: 220 }, 2: { x: 0, z: -220 } },
  },
  '18_cliff': {
    nameEn: 'Cliff',
    nameLt: 'Skardis',
    bounds: box(500),
    bases: { 1: { x: -65, z: 385 }, 2: { x: -65, z: -385 } },
  },
  '19_monastery': {
    nameEn: 'Abbey',
    nameLt: 'Abatija',
    bounds: box(500),
    bases: { 1: { x: 0, z: 380 }, 2: { x: 0, z: -380 } },
  },
  '23_westfeld': {
    nameEn: 'Westfield',
    nameLt: 'Vestfildas',
    bounds: box(500),
    bases: { 1: { x: -255, z: 310 }, 2: { x: 300, z: -250 } },
  },
  '28_desert': {
    nameEn: 'Sand River',
    nameLt: 'Smėlio upė',
    bounds: box(500),
    bases: { 1: { x: 350, z: 80 }, 2: { x: -350, z: -60 } },
  },
  '29_el_hallouf': {
    nameEn: 'El Halluf',
    nameLt: 'El Halufas',
    bounds: box(500),
    bases: { 1: { x: -330, z: 310 }, 2: { x: 320, z: -310 } },
  },
  '31_airfield': {
    nameEn: 'Airfield',
    nameLt: 'Aerodromas',
    bounds: box(500),
    bases: { 1: { x: 365, z: 0 }, 2: { x: -365, z: 0 } },
  },
  '33_fjord': {
    nameEn: 'Fjords',
    nameLt: 'Fiordai',
    bounds: box(500),
    bases: { 1: { x: -375, z: 45 }, 2: { x: 375, z: -45 } },
  },
  '34_redshift': {
    nameEn: 'Redshire',
    nameLt: 'Redšyras',
    bounds: box(500),
    bases: { 1: { x: -45, z: 390 }, 2: { x: -45, z: -390 } },
  },
  '35_steppes': {
    nameEn: 'Steppes',
    nameLt: 'Stepės',
    bounds: box(500),
    bases: { 1: { x: 25, z: 385 }, 2: { x: 25, z: -385 } },
  },
  '36_fishing_bay': {
    nameEn: 'Fisherman\'s Bay',
    nameLt: 'Žvejų įlanka',
    bounds: box(500),
    bases: { 1: { x: 20, z: 370 }, 2: { x: 20, z: -370 } },
  },
  '37_caucasus': {
    nameEn: 'Mountain Pass',
    nameLt: 'Kalnų perėja',
    bounds: box(500),
    bases: { 1: { x: -340, z: 335 }, 2: { x: 340, z: -335 } },
  },
  '38_mannerheim_line': {
    nameEn: 'Mannerheim Line',
    nameLt: 'Manerheimo linija',
    bounds: box(500),
    bases: { 1: { x: 340, z: 315 }, 2: { x: -340, z: -315 } },
  },
  '44_north_america': {
    nameEn: 'Live Oaks',
    nameLt: 'Gyvieji ąžuolai',
    bounds: box(500),
    bases: { 1: { x: 330, z: 315 }, 2: { x: -330, z: -315 } },
  },
  '45_north_america': {
    nameEn: 'Highway',
    nameLt: 'Greitkelis',
    bounds: box(500),
    bases: { 1: { x: 335, z: 330 }, 2: { x: -335, z: -330 } },
  },
  '47_canada_a': {
    nameEn: 'Serene Coast',
    nameLt: 'Ramus krantas',
    bounds: box(500),
    bases: { 1: { x: -65, z: 385 }, 2: { x: -65, z: -385 } },
  },
  '59_asia_great_wall': {
    nameEn: 'Empire\'s Border',
    nameLt: 'Imperijos siena',
    bounds: box(500),
    bases: { 1: { x: -340, z: 325 }, 2: { x: 340, z: -325 } },
  },
  '60_asia_miao': {
    nameEn: 'Pearl River',
    nameLt: 'Perlų upė',
    bounds: box(500),
    bases: { 1: { x: -320, z: 320 }, 2: { x: 320, z: -320 } },
  },
  '63_tundra': {
    nameEn: 'Tundra',
    nameLt: 'Tundra',
    bounds: box(400),
    bases: { 1: { x: -15, z: 295 }, 2: { x: -15, z: -295 } },
  },
  '83_kharkiv': {
    nameEn: 'Kharkiv',
    nameLt: 'Charkovas',
    bounds: box(500),
    bases: { 1: { x: 0, z: 360 }, 2: { x: 0, z: -360 } },
  },
  '90_minsk': {
    nameEn: 'Minsk',
    nameLt: 'Minskas',
    bounds: box(500),
    bases: { 1: { x: 0, z: 360 }, 2: { x: 0, z: -360 } },
  },
  '95_lost_city_ctf': {
    nameEn: 'Ghost Town',
    nameLt: 'Miestas vaiduoklis',
    bounds: box(400),
    bases: { 1: { x: 0, z: 280 }, 2: { x: 0, z: -280 } },
  },
  '99_poland': {
    nameEn: 'Studzianki',
    nameLt: 'Studziankos',
    bounds: box(500),
    bases: { 1: { x: -375, z: 0 }, 2: { x: 375, z: 0 } },
  },
  '101_dday': {
    nameEn: 'Overlord',
    nameLt: 'Overlordas',
    bounds: box(500),
    bases: { 1: { x: 50, z: 380 }, 2: { x: 50, z: -380 } },
  },
  '105_germany': {
    nameEn: 'Berlin',
    nameLt: 'Berlynas',
    bounds: box(525),
    bases: { 1: { x: -385, z: 20 }, 2: { x: 385, z: 20 } },
  },
  '112_eiffel_tower_ctf': {
    nameEn: 'Paris',
    nameLt: 'Paryžius',
    bounds: box(400),
    bases: { 1: { x: -290, z: 0 }, 2: { x: 290, z: 0 } },
  },
  '114_czech': {
    nameEn: 'Pilsen',
    nameLt: 'Pilzenas',
    bounds: box(400),
    bases: { 1: { x: 0, z: 300 }, 2: { x: 0, z: -300 } },
  },
  '115_sweden': {
    nameEn: 'Glacier',
    nameLt: 'Ledynas',
    bounds: box(500),
    bases: { 1: { x: -315, z: 315 }, 2: { x: 315, z: -315 } },
  },
  '127_japort': {
    nameEn: 'Safe Haven',
    nameLt: 'Saugus uostas',
    bounds: box(500),
    bases: { 1: { x: -368, z: 168 }, 2: { x: 368, z: 168 } },
  },
  '128_last_frontier_v': {
    nameEn: 'Outpost',
    nameLt: 'Forpostas',
    bounds: box(500),
    bases: { 1: { x: -340, z: 310 }, 2: { x: 340, z: -310 } },
  },
  '129_oyster_bay': {
    nameEn: 'Oyster Bay',
    nameLt: 'Austrių įlanka',
    bounds: box(500),
    bases: { 1: { x: -340, z: 310 }, 2: { x: 340, z: -310 } },
  },
  '212_epic_random_valley': {
    nameEn: 'Nebelburg',
    nameLt: 'Nebelburgas',
    bounds: box(700),
    bases: { 1: { x: 0, z: 540 }, 2: { x: 0, z: -540 } },
  },
  '217_er_alaska': {
    nameEn: 'Klondike',
    nameLt: 'Klondaikas',
    bounds: box(700),
    bases: { 1: { x: 0, z: 540 }, 2: { x: 0, z: -540 } },
  },
  '222_er_clime': {
    nameEn: 'Hinterland',
    nameLt: 'Užnugaris',
    bounds: box(700),
    bases: { 1: { x: 0, z: 540 }, 2: { x: 0, z: -540 } },
  },
};

/**
 * Returns public community CDN URLs to attempt for a given WoT map ID.
 */
export function getMapImageUrls(mapId) {
  if (!mapId) return [];
  const cleanId = String(mapId).trim().toLowerCase();
  const baseId = cleanId.replace(/_(ctf|domination|assault|defense|fallout|comp7)$/, '');
  const urls = [`https://tomato.gg/wot/images/maps/maximap/${cleanId}.webp`];
  if (baseId !== cleanId) {
    urls.push(`https://tomato.gg/wot/images/maps/maximap/${baseId}.webp`);
  }
  return urls;
}

/**
 * Resolves map metadata, bounds, and image URLs.
 * Dynamically expands bounds if observed coordinates exceed the default map box.
 *
 * @param {string} mapName
 * @param {string} [displayName]
 * @param {Array<{x: number, z: number}>} [observedCoords]
 */
export function resolveMapInfo(mapName, displayName = '', observedCoords = []) {
  const key = String(mapName || 'unknown').toLowerCase();
  const entry =
    WOT_MAPS[key] ||
    WOT_MAPS[key.replace(/_(ctf|domination|assault|defense)$/, '')] ||
    null;

  const bounds = entry
    ? { ...entry.bounds }
    : { minX: -500, minZ: -500, maxX: 500, maxZ: 500 };

  if (observedCoords && observedCoords.length > 0) {
    let maxAbs = Math.max(
      Math.abs(bounds.minX),
      Math.abs(bounds.maxX),
      Math.abs(bounds.minZ),
      Math.abs(bounds.maxZ)
    );
    for (const pt of observedCoords) {
      if (Number.isFinite(pt.x) && Number.isFinite(pt.z)) {
        const a = Math.max(Math.abs(pt.x), Math.abs(pt.z));
        if (a > maxAbs && a <= 1500) {
          maxAbs = Math.ceil(a / 50) * 50;
        }
      }
    }
    if (maxAbs > Math.abs(bounds.maxX)) {
      bounds.minX = -maxAbs;
      bounds.maxX = maxAbs;
      bounds.minZ = -maxAbs;
      bounds.maxZ = maxAbs;
    }
  }

  const sizeMeters = Math.round(bounds.maxX - bounds.minX);
  return {
    id: key,
    nameEn: entry?.nameEn || displayName || key,
    nameLt: entry?.nameLt || displayName || entry?.nameEn || key,
    bounds,
    sizeMeters,
    bases: entry?.bases
      ? { 1: { ...entry.bases[1] }, 2: { ...entry.bases[2] } }
      : {
          1: { x: 0, z: bounds.maxZ * 0.78 },
          2: { x: 0, z: bounds.minZ * 0.78 },
        },
    encounterBase: entry?.encounterBase ? { ...entry.encounterBase } : null,
    imageUrls: getMapImageUrls(key),
  };
}

/**
 * Projects World of Tanks 3D coordinates (X=East, Z=North) to normalized 2D minimap
 * coordinates nx, ny in [0, 1] where (0, 0) is top-left (North-West).
 */
export function worldToNorm(x, z, bounds) {
  const width = bounds.maxX - bounds.minX || 1000;
  const height = bounds.maxZ - bounds.minZ || 1000;
  const nx = (x - bounds.minX) / width;
  const ny = 1 - (z - bounds.minZ) / height;
  return { nx, ny };
}

/**
 * Inverse projection from normalized minimap coordinates [0, 1] back to world meters (x, z).
 */
export function normToWorld(nx, ny, bounds) {
  const width = bounds.maxX - bounds.minX || 1000;
  const height = bounds.maxZ - bounds.minZ || 1000;
  const x = bounds.minX + nx * width;
  const z = bounds.minZ + (1 - ny) * height;
  return { x, z };
}

/**
 * Converts world coordinates (x, z) into an authentic World of Tanks minimap grid
 * square label ("A1" through "K0", skipping "I" per WoT convention).
 */
export function worldToGridCell(x, z, bounds) {
  const { nx, ny } = worldToNorm(x, z, bounds);
  const colIdx = Math.max(0, Math.min(9, Math.floor(nx * 10)));
  const rowIdx = Math.max(0, Math.min(9, Math.floor(ny * 10)));
  return `${WOT_GRID_ROWS[rowIdx]}${WOT_GRID_COLS[colIdx]}`;
}

export { WOT_GRID_ROWS, WOT_GRID_COLS };
