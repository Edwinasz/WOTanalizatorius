/**
 * Bilingual LT / EN UI translations for WoT 2D Replay Analyzer.
 */

export const TRANSLATIONS = {
  lt: {
    appTitle: 'WoT Replay 2D',
    appSubtitle: 'Mūšio analizatorius',
    uploadReplay: 'Įkelti .wotreplay',
    customMap: 'Žemėlapio PNG',
    battleSource: 'Mūšis',
    sourceRealMaus: 'Tikras mūšis: Maus (Safe Haven)',
    sourceDemoProkh: 'Demo: Prokhorovka (15v15)',
    sourceDemoHimm: 'Demo: Himmelsdorf (15v15)',
    colorblind: 'Daltonikų rež.',
    diagnostics: 'Diagnostika',
    allies: 'Sąjungininkai',
    enemies: 'Priešai',
    alive: 'Gyvi',
    hpBalance: 'HP balansas',
    victory: 'Pergalė',
    defeat: 'Pralaimėjimas',
    draw: 'Lygiosios',
    unknownResult: 'Mūšis',
    mode_ctf: 'Standartinis',
    mode_domination: 'Susitikimo mūšis',
    mode_assault: 'Šturmas',
    play: 'Groti (Space)',
    pause: 'Pauzė (Space)',
    stepBack: '-5 sek. (←)',
    stepForward: '+5 sek. (→)',
    resetZoom: 'Atstatyti mastelį (R)',
    zoomIn: 'Priartinti',
    zoomOut: 'Atitolinti',
    gridLabel: 'Tinklelis',
    mapLoaded: 'Tikras žemėlapis',
    mapFallback: 'Taktinis tinklelis',
    mapCustom: 'Nuosavas žemėlapis',
    dropTitle: 'Paleiskite .wotreplay failą čia',
    dropSubtitle: 'Viskas apdorojama 100 % lokaliai jūsų naršyklėje — failas niekur nesiunčiamas.',
    loadingReplay: 'Iššifruojamas .wotreplay failas...',
    errorReplay: 'Nepavyko nuskaityti failo',
    unspotted: 'Nepastebėtas',
    lastKnown: 'Paskutinė žinoma',
    destroyed: 'Sunaikintas',
    you: 'JŪS',
    platoon: 'Būrys',
    baseCapAlly: 'Mūsų bazės užėmimas',
    baseCapEnemy: 'Priešų bazės užėmimas',
    selectedTank: 'Pasirinktas tankas',
    noTankSelected: 'Pasirinkite tanką žemėlapyje arba sąraše',
    coordLabel: 'Kvadratas',
    speedUnit: 'km/h',
    killsShort: 'frag.',
    dmgShort: 'žala',
    class_heavyTank: 'Sunkusis',
    class_mediumTank: 'Vidutinis',
    class_lightTank: 'Lengvasis',
    class_AT_SPG: 'PT-SAU',
    class_SPG: 'Artilerija',
    shortcutsHint: 'Space: Groti/Pauzė • ←/→: ±5s • Ratukas: Priartinti • R: 100%',
    phaseNote: '2 dalis: 2D atkūrimas • 3 ir 4 dalyse bus pridėti pėdsakai, šilumos žemėlapiai, HP grafikai ir lentelė',
  },
  en: {
    appTitle: 'WoT Replay 2D',
    appSubtitle: 'Battle Analyzer',
    uploadReplay: 'Upload .wotreplay',
    customMap: 'Map PNG',
    battleSource: 'Battle',
    sourceRealMaus: 'Real Replay: Maus (Safe Haven)',
    sourceDemoProkh: 'Demo: Prokhorovka (15v15)',
    sourceDemoHimm: 'Demo: Himmelsdorf (15v15)',
    colorblind: 'Colorblind',
    diagnostics: 'Diagnostics',
    allies: 'Allies',
    enemies: 'Enemies',
    alive: 'Alive',
    hpBalance: 'HP Balance',
    victory: 'Victory',
    defeat: 'Defeat',
    draw: 'Draw',
    unknownResult: 'Battle',
    mode_ctf: 'Standard',
    mode_domination: 'Encounter',
    mode_assault: 'Assault',
    play: 'Play (Space)',
    pause: 'Pause (Space)',
    stepBack: '-5 sec (←)',
    stepForward: '+5 sec (→)',
    resetZoom: 'Reset zoom (R)',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    gridLabel: 'Grid',
    mapLoaded: 'HD Minimap',
    mapFallback: 'Tactical Grid',
    mapCustom: 'Custom Map',
    dropTitle: 'Drop your .wotreplay file here',
    dropSubtitle: '100% local in-browser decryption — your file never leaves your computer.',
    loadingReplay: 'Decrypting .wotreplay file...',
    errorReplay: 'Failed to parse replay',
    unspotted: 'Unspotted',
    lastKnown: 'Last known',
    destroyed: 'Destroyed',
    you: 'YOU',
    platoon: 'Platoon',
    baseCapAlly: 'Allied base capture',
    baseCapEnemy: 'Enemy base capture',
    selectedTank: 'Selected Tank',
    noTankSelected: 'Click any tank on the minimap or team list',
    coordLabel: 'Grid',
    speedUnit: 'km/h',
    killsShort: 'kills',
    dmgShort: 'dmg',
    class_heavyTank: 'Heavy',
    class_mediumTank: 'Medium',
    class_lightTank: 'Light',
    class_AT_SPG: 'Tank Destroyer',
    class_SPG: 'SPG',
    shortcutsHint: 'Space: Play/Pause • ←/→: ±5s • Scroll: Zoom • R: Reset',
    phaseNote: 'Phase 2: 2D Playback • Trails, Heatmaps, HP Charts & Scoreboard coming in Phases 3–4',
  },
};

let currentLang = (() => {
  try {
    const saved = localStorage.getItem('wot_analyzer_lang');
    if (saved === 'lt' || saved === 'en') return saved;
  } catch {
    // Ignore storage restriction
  }
  return 'lt';
})();

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (lang !== 'lt' && lang !== 'en') return;
  currentLang = lang;
  try {
    localStorage.setItem('wot_analyzer_lang', lang);
  } catch {
    // Ignore
  }
}

export function t(key) {
  const dict = TRANSLATIONS[currentLang] || TRANSLATIONS.lt;
  return dict[key] ?? TRANSLATIONS.en[key] ?? key;
}

export function translateClass(vehicleClass) {
  const key = `class_${String(vehicleClass || 'mediumTank').replace('-', '_')}`;
  return t(key);
}
