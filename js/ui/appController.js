/**
 * Main Application Controller for WoT Replay 2D Analyzer (Phase 2).
 * Coordinates replay loading, Demo battles, 60 FPS playback loop, team rosters,
 * HP balance bar, minimap canvas, keyboard shortcuts, and i18n/colorblind themes.
 */

import { parseWotReplay, getBattleStateAt } from '../parser/wotreplayParser.js';
import { createDemoBattle } from '../data/demoBattle.js';
import { worldToGridCell } from '../data/maps.js';
import { MinimapRenderer } from '../render/minimapRenderer.js';
import { TeamChartRenderer, TankSparklineRenderer } from '../render/chartsRenderer.js';
import { evaluateBattleCoach, requestGeminiDeepCoach } from '../analytics/aiCoach.js';
import { t, getLang, setLang, translateClass } from '../i18n/translations.js';

const REAL_MAUS_SAMPLE_URL =
  './samples/20261215_0657_germany-G42_Maus_127_japort.wotreplay';

const CLASS_ORDER = {
  heavyTank: 0,
  mediumTank: 1,
  'AT-SPG': 2,
  lightTank: 3,
  SPG: 4,
};

let svgClipCounter = 0;

function classSvgIcon(cls, color) {
  if (cls === 'SPG') {
    return `<svg viewBox="0 0 16 16" width="13" height="13"><rect x="3" y="3" width="10" height="10" fill="${color}" stroke="#090d16" stroke-width="1.2"/></svg>`;
  }
  if (cls === 'AT-SPG') {
    return `<svg viewBox="0 0 16 16" width="14" height="14"><polygon points="8,14.5 1.5,2.8 14.5,2.8" fill="${color}" stroke="#090d16" stroke-width="1.2"/></svg>`;
  }
  if (cls === 'heavyTank') {
    const cid = `htc_${++svgClipCounter}`;
    // Symmetrical diamond (8,0.8)-(15.2,8)-(8,15.2)-(0.8,8), s=7.2, border=1.15, cut=1.35:
    // Exact equal-bar offset c = (7.2 + (1.35 - 1.15)/sqrt(2)) / 3 = 2.45 -> x+y = 13.55 and 18.45
    // All 3 parallel diagonal bars measure 2.11px wide!
    return `<svg viewBox="0 0 16 16" width="14" height="14">
      <defs><clipPath id="${cid}"><polygon points="8,0.8 15.2,8 8,15.2 0.8,8"/></clipPath></defs>
      <polygon points="8,0.8 15.2,8 8,15.2 0.8,8" fill="${color}"/>
      <g clip-path="url(#${cid})" stroke="#090d16" stroke-width="1.35">
        <line x1="0.55" y1="13" x2="13" y2="0.55"/>
        <line x1="3" y1="15.45" x2="15.45" y2="3"/>
      </g>
      <polygon points="8,0.8 15.2,8 8,15.2 0.8,8" fill="none" stroke="#090d16" stroke-width="1.15"/>
    </svg>`;
  }
  if (cls === 'mediumTank') {
    const cid = `mtc_${++svgClipCounter}`;
    return `<svg viewBox="0 0 16 16" width="14" height="14">
      <defs><clipPath id="${cid}"><polygon points="8,0.8 15.2,8 8,15.2 0.8,8"/></clipPath></defs>
      <polygon points="8,0.8 15.2,8 8,15.2 0.8,8" fill="${color}"/>
      <line x1="1.5" y1="14.5" x2="14.5" y2="1.5" clip-path="url(#${cid})" stroke="#090d16" stroke-width="1.5"/>
      <polygon points="8,0.8 15.2,8 8,15.2 0.8,8" fill="none" stroke="#090d16" stroke-width="1.15"/>
    </svg>`;
  }
  // Light tank solid diamond
  return `<svg viewBox="0 0 16 16" width="14" height="14"><polygon points="8,0.8 15.2,8 8,15.2 0.8,8" fill="${color}" stroke="#090d16" stroke-width="1.2"/></svg>`;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

class AppController {
  constructor() {
    this.battle = null;
    this.currentTime = 0;
    this.isPlaying = false;
    this.playbackSpeed = 4;
    this.selectedTankId = null;
    this.colorblind = false;
    this._lastFrameTs = null;
    this._rafId = null;
    this._rosterNodes = new Map();
    this._toastTimer = null;

    // Phase 4 & 6 analytics state
    this.activeTab = 'coach';
    this.eventFilter = 'all';
    this.scoreboardTeam = 'all';
    this.scoreboardSort = { key: 'damageDealt', dir: 'desc' };
    this._sparklineRenderer = null;
    this._lastInspectorKey = null;
    this._coachReport = null;
    this._geminiText = '';

    this._cacheDom();
    this._initRenderer();
    this._initCharts();
    this._bindUiEvents();
    this._applyLanguage();
    this._loadInitialBattle();
  }

  _cacheDom() {
    this.dom = {
      app: document.getElementById('app'),
      metaResult: document.getElementById('metaResult'),
      metaMap: document.getElementById('metaMap'),
      metaScore: document.getElementById('metaScore'),
      metaMode: document.getElementById('metaMode'),
      metaVersion: document.getElementById('metaVersion'),
      battleSourceSelect: document.getElementById('battleSourceSelect'),
      uploadReplayBtn: document.getElementById('uploadReplayBtn'),
      replayFileInput: document.getElementById('replayFileInput'),
      customMapBtn: document.getElementById('customMapBtn'),
      customMapInput: document.getElementById('customMapInput'),
      colorblindBtn: document.getElementById('colorblindBtn'),
      diagnosticsBtn: document.getElementById('diagnosticsBtn'),
      langToggleBtn: document.getElementById('langToggleBtn'),

      allyAliveCount: document.getElementById('allyAliveCount'),
      enemyAliveCount: document.getElementById('enemyAliveCount'),
      allyHpValue: document.getElementById('allyHpValue'),
      allyMaxHpValue: document.getElementById('allyMaxHpValue'),
      enemyHpValue: document.getElementById('enemyHpValue'),
      enemyMaxHpValue: document.getElementById('enemyMaxHpValue'),
      allyHpMeter: document.getElementById('allyHpMeter'),
      enemyHpMeter: document.getElementById('enemyHpMeter'),
      hpDeltaPill: document.getElementById('hpDeltaPill'),

      allyRosterCount: document.getElementById('allyRosterCount'),
      enemyRosterCount: document.getElementById('enemyRosterCount'),
      allyRosterList: document.getElementById('allyRosterList'),
      enemyRosterList: document.getElementById('enemyRosterList'),

      mapStatusBadge: document.getElementById('mapStatusBadge'),
      coordReadout: document.getElementById('coordReadout'),
      baseCaptureHud: document.getElementById('baseCaptureHud'),
      settingsDropdown: document.getElementById('settingsDropdown'),
      layersDropdown: document.getElementById('layersDropdown'),
      toggleGridBtn: document.getElementById('toggleGridBtn'),
      toggleLabelsBtn: document.getElementById('toggleLabelsBtn'),
      zoomOutBtn: document.getElementById('zoomOutBtn'),
      zoomResetBtn: document.getElementById('zoomResetBtn'),
      zoomInBtn: document.getElementById('zoomInBtn'),

      trailsSelect: document.getElementById('trailsSelect'),
      heatmapSelect: document.getElementById('heatmapSelect'),
      heatmapFilterSelect: document.getElementById('heatmapFilterSelect'),
      toggleViewCirclesBtn: document.getElementById('toggleViewCirclesBtn'),
      toggleTracersBtn: document.getElementById('toggleTracersBtn'),
      toggleGhostsBtn: document.getElementById('toggleGhostsBtn'),
      toggleDeadBtn: document.getElementById('toggleDeadBtn'),

      minimapCanvas: document.getElementById('minimapCanvas'),
      mapTooltip: document.getElementById('mapTooltip'),
      loadingBanner: document.getElementById('loadingBanner'),
      loadingText: document.getElementById('loadingText'),

      stepBackBtn: document.getElementById('stepBackBtn'),
      playPauseBtn: document.getElementById('playPauseBtn'),
      playIcon: document.getElementById('playIcon'),
      pauseIcon: document.getElementById('pauseIcon'),
      stepForwardBtn: document.getElementById('stepForwardBtn'),
      currentTimeText: document.getElementById('currentTimeText'),
      durationText: document.getElementById('durationText'),
      speedGroup: document.getElementById('speedGroup'),
      timelineMarkers: document.getElementById('timelineMarkers'),
      timelineSlider: document.getElementById('timelineSlider'),
      selectedTankStrip: document.getElementById('selectedTankStrip'),

      dropOverlay: document.getElementById('dropOverlay'),
      toast: document.getElementById('toast'),

      // Phase 4 & 6 Analytics & Diagnostics DOM
      analyticsDeck: document.getElementById('analyticsDeck'),
      coachHeaderPill: document.getElementById('coachHeaderPill'),
      coachHeaderScore: document.getElementById('coachHeaderScore'),
      tabCoachScore: document.getElementById('tabCoachScore'),
      coachContent: document.getElementById('coachContent'),
      chartModeGroup: document.getElementById('chartModeGroup'),
      chartKpis: document.getElementById('chartKpis'),
      teamChartCanvas: document.getElementById('teamChartCanvas'),
      chartTooltip: document.getElementById('chartTooltip'),
      inspectorContent: document.getElementById('inspectorContent'),
      eventFilterGroup: document.getElementById('eventFilterGroup'),
      eventsFeedList: document.getElementById('eventsFeedList'),
      personalSummary: document.getElementById('personalSummary'),
      scoreboardTeamGroup: document.getElementById('scoreboardTeamGroup'),
      scoreboardTable: document.getElementById('scoreboardTable'),
      scoreboardBody: document.getElementById('scoreboardBody'),
      diagnosticsDialog: document.getElementById('diagnosticsDialog'),
      closeDiagBtn: document.getElementById('closeDiagBtn'),
      diagnosticsBody: document.getElementById('diagnosticsBody'),
    };
  }

  _initCharts() {
    this.teamChart = new TeamChartRenderer(this.dom.teamChartCanvas, {
      onSeek: (timeSec) => {
        this.seek(timeSec);
      },
      onHover: (info) => {
        this._handleChartHover(info);
      },
    });
  }

  _initRenderer() {
    this.renderer = new MinimapRenderer(this.dom.minimapCanvas, {
      onSelectTank: (id) => {
        this.selectTank(id);
      },
      onHoverTank: (info) => {
        this._handleMapHover(info);
      },
      onMapStatus: (status) => {
        this._updateMapStatusBadge(status);
      },
    });
  }

  _bindUiEvents() {
    // Source selector (Real Maus / Demo Prokhorovka / Demo Himmelsdorf)
    this.dom.battleSourceSelect.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === 'real-maus') {
        this._loadRealMausSample();
      } else if (val === 'demo-prokhorovka') {
        this.loadBattle(createDemoBattle('prokhorovka'));
      } else if (val === 'demo-himmelsdorf') {
        this.loadBattle(createDemoBattle('himmelsdorf'));
      }
    });

    // Replay file upload button & input
    this.dom.uploadReplayBtn.addEventListener('click', () => {
      this.dom.replayFileInput.click();
    });
    this.dom.replayFileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this._handleReplayFile(file);
      e.target.value = '';
    });

    // Custom map PNG upload
    this.dom.customMapBtn.addEventListener('click', () => {
      this.dom.customMapInput.click();
    });
    this.dom.customMapInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        this.renderer.setCustomMapImage(img);
        URL.revokeObjectURL(url);
      };
      img.src = url;
      e.target.value = '';
    });

    // Colorblind toggle
    this.dom.colorblindBtn.addEventListener('click', () => {
      this.colorblind = !this.colorblind;
      this.dom.app.dataset.colorblind = this.colorblind ? 'true' : 'false';
      this.dom.colorblindBtn.setAttribute('aria-pressed', String(this.colorblind));
      this.renderer.setOptions({ colorblind: this.colorblind });
      this.teamChart.setColorblind(this.colorblind);
      if (this.battle) {
        this._buildRosters();
        this._renderScoreboard();
        this._renderEventsFeed();
        this._renderAtCurrentTime();
      }
    });

    // Diagnostics modal dialog
    this.dom.diagnosticsBtn.addEventListener('click', () => {
      this._renderDiagnostics();
      this.dom.diagnosticsDialog.showModal();
    });
    this.dom.closeDiagBtn.addEventListener('click', () => {
      this.dom.diagnosticsDialog.close();
    });
    this.dom.diagnosticsDialog.addEventListener('click', (e) => {
      if (e.target === this.dom.diagnosticsDialog) {
        this.dom.diagnosticsDialog.close();
      }
    });

    // Language toggle LT / EN
    this.dom.langToggleBtn.addEventListener('click', () => {
      const next = getLang() === 'lt' ? 'en' : 'lt';
      setLang(next);
      this._applyLanguage();
      if (this.battle) {
        this._renderMeta();
        this._buildRosters();
        this._renderCoach();
        this._renderChartKpis();
        this._renderEventsFeed();
        this._renderScoreboard();
        this._lastInspectorKey = null;
        this._renderAtCurrentTime();
      }
    });

    // Header AI Coach pill jumps straight to AI Coach section
    this.dom.coachHeaderPill?.addEventListener('click', () => {
      this._switchTab('coach');
      this.dom.analyticsDeck.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    // Phase 4 Analytics Tabs
    for (const btn of this.dom.analyticsDeck.querySelectorAll('.tab-btn')) {
      btn.addEventListener('click', () => {
        this._switchTab(btn.dataset.tab);
      });
    }

    // Chart mode toggle (Team HP / Alive Tanks)
    this.dom.chartModeGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      for (const b of this.dom.chartModeGroup.querySelectorAll('.seg-btn')) {
        b.classList.toggle('is-active', b === btn);
      }
      this.teamChart.setMode(btn.dataset.chartMode);
    });

    // Event feed filters
    this.dom.eventFilterGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      this.eventFilter = btn.dataset.evFilter;
      for (const b of this.dom.eventFilterGroup.querySelectorAll('.seg-btn')) {
        b.classList.toggle('is-active', b === btn);
      }
      this._renderEventsFeed();
    });

    // Scoreboard team filters
    this.dom.scoreboardTeamGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      this.scoreboardTeam = btn.dataset.sbTeam;
      for (const b of this.dom.scoreboardTeamGroup.querySelectorAll('.seg-btn')) {
        b.classList.toggle('is-active', b === btn);
      }
      this._renderScoreboard();
    });

    // Scoreboard column sorting
    this.dom.scoreboardTable.querySelector('thead').addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (!th) return;
      const key = th.dataset.sort;
      if (this.scoreboardSort.key === key) {
        this.scoreboardSort.dir = this.scoreboardSort.dir === 'desc' ? 'asc' : 'desc';
      } else {
        this.scoreboardSort.key = key;
        this.scoreboardSort.dir = key === 'tankName' || key === 'name' ? 'asc' : 'desc';
      }
      for (const h of this.dom.scoreboardTable.querySelectorAll('th[data-sort]')) {
        h.classList.remove('is-sorted-asc', 'is-sorted-desc');
      }
      th.classList.add(
        this.scoreboardSort.dir === 'desc' ? 'is-sorted-desc' : 'is-sorted-asc'
      );
      this._renderScoreboard();
    });

    // Close dropdown popovers on outside click
    document.addEventListener('click', (e) => {
      for (const dd of [this.dom.settingsDropdown, this.dom.layersDropdown]) {
        if (dd?.open && !dd.contains(e.target)) {
          dd.open = false;
        }
      }
    });

    // Stage toolbar toggles & zoom
    const syncMenuToggle = (btn, active) => {
      btn.classList.toggle('chip-active', active);
      btn.classList.toggle('is-checked', active);
      btn.setAttribute('aria-pressed', String(active));
    };

    this.dom.toggleGridBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showGrid;
      this.renderer.setOptions({ showGrid: active });
      syncMenuToggle(this.dom.toggleGridBtn, active);
    });

    this.dom.toggleLabelsBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showLabels;
      this.renderer.setOptions({ showLabels: active });
      syncMenuToggle(this.dom.toggleLabelsBtn, active);
    });

    // Phase 3 Tactical Layer Controls
    this.dom.trailsSelect.addEventListener('change', (e) => {
      this._setTrailsMode(e.target.value);
    });

    this.dom.heatmapSelect.addEventListener('change', (e) => {
      this._setHeatmapMode(e.target.value);
    });

    this.dom.heatmapFilterSelect.addEventListener('change', (e) => {
      this.renderer.setOptions({ heatmapFilter: e.target.value });
    });

    this.dom.toggleViewCirclesBtn.addEventListener('click', () => {
      this._toggleViewCircles();
    });

    this.dom.toggleTracersBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showTracers;
      this.renderer.setOptions({ showTracers: active });
      syncMenuToggle(this.dom.toggleTracersBtn, active);
    });

    this.dom.toggleGhostsBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showGhosts;
      this.renderer.setOptions({ showGhosts: active });
      syncMenuToggle(this.dom.toggleGhostsBtn, active);
    });

    this.dom.toggleDeadBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showDead;
      this.renderer.setOptions({ showDead: active });
      syncMenuToggle(this.dom.toggleDeadBtn, active);
    });

    this.dom.zoomInBtn.addEventListener('click', () => {
      this.renderer.zoomBy(1.3);
      this._updateZoomLabel();
    });
    this.dom.zoomOutBtn.addEventListener('click', () => {
      this.renderer.zoomBy(1 / 1.3);
      this._updateZoomLabel();
    });
    this.dom.zoomResetBtn.addEventListener('click', () => {
      this.renderer.resetCamera();
      this._updateZoomLabel();
    });
    this.dom.minimapCanvas.addEventListener('wheel', () => {
      requestAnimationFrame(() => this._updateZoomLabel());
    });

    // Playback controls
    this.dom.playPauseBtn.addEventListener('click', () => this.togglePlay());
    this.dom.stepBackBtn.addEventListener('click', () => this.seek(this.currentTime - 5));
    this.dom.stepForwardBtn.addEventListener('click', () => this.seek(this.currentTime + 5));

    this.dom.speedGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.speed-btn');
      if (!btn) return;
      this.playbackSpeed = Number(btn.dataset.speed) || 1;
      for (const b of this.dom.speedGroup.querySelectorAll('.speed-btn')) {
        b.classList.toggle('speed-active', b === btn);
      }
    });

    this.dom.timelineSlider.addEventListener('input', (e) => {
      this.seek(Number(e.target.value));
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
      if (e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;

      if (e.code === 'Space') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        this.seek(this.currentTime - 5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        this.seek(this.currentTime + 5);
      } else if (e.key === ',') {
        this.seek(this.currentTime - 1);
      } else if (e.key === '.') {
        this.seek(this.currentTime + 1);
      } else if (e.key === 'r' || e.key === 'R') {
        this.renderer.resetCamera();
        this._updateZoomLabel();
      } else if (e.key === 't' || e.key === 'T') {
        const order = ['off', 'recent', 'selected', 'full'];
        const next = order[(order.indexOf(this.renderer.options.trailsMode) + 1) % order.length];
        this._setTrailsMode(next);
      } else if (e.key === 'v' || e.key === 'V') {
        this._toggleViewCircles();
      } else if (e.key === 'h' || e.key === 'H') {
        const order = ['off', 'positions', 'deaths', 'combat'];
        const next = order[(order.indexOf(this.renderer.options.heatmapMode) + 1) % order.length];
        this._setHeatmapMode(next);
      }
    });

    // Full-window Drag & Drop for .wotreplay files
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      this.dom.dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) this.dom.dropOverlay.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.dom.dropOverlay.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (file) this._handleReplayFile(file);
    });
  }

  async _loadInitialBattle() {
    // Load the user's real Maus replay by default; fall back cleanly to Demo Prokhorovka
    const loaded = await this._loadRealMausSample(true);
    if (!loaded) {
      this.dom.battleSourceSelect.value = 'demo-prokhorovka';
      this.loadBattle(createDemoBattle('prokhorovka'));
    }
  }

  async _loadRealMausSample(silentFallback = false) {
    this._setLoading(true);
    try {
      const resp = await fetch(REAL_MAUS_SAMPLE_URL);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const battle = await parseWotReplay(buf, '20261215_0657_germany-G42_Maus_127_japort.wotreplay');
      this.loadBattle(battle);
      return true;
    } catch (err) {
      if (!silentFallback) {
        this._showToast(`${t('errorReplay')}: ${err.message}`, 'error');
      }
      return false;
    } finally {
      this._setLoading(false);
    }
  }

  async _handleReplayFile(file) {
    this._setLoading(true);
    try {
      const buf = await file.arrayBuffer();
      const battle = await parseWotReplay(buf, file.name);
      this.loadBattle(battle);
      this._showToast(
        `${battle.meta.mapDisplayName} (${battle.diagnostics.positionSamples.toLocaleString()} pos)`
      );
    } catch (err) {
      this._showToast(`${t('errorReplay')}: ${err.message}`, 'error');
    } finally {
      this._setLoading(false);
    }
  }

  loadBattle(battle) {
    this.pause();
    this.battle = battle;
    this.currentTime = Math.min(35, battle.meta.duration * 0.05);
    this.selectedTankId = battle.meta.playerEntityId ?? battle.vehicles[0]?.id ?? null;

    this.dom.timelineSlider.max = String(battle.meta.duration);
    this.dom.timelineSlider.value = String(this.currentTime);
    this.dom.durationText.textContent = formatTime(battle.meta.duration);

    this.renderer.setBattle(battle);
    this.renderer.setSelectedTank(this.selectedTankId);
    this.teamChart.setBattle(battle);
    this._lastInspectorKey = null;
    this._geminiText = '';
    this._updateZoomLabel();
    this._renderMeta();
    this._buildTimelineMarkers();
    this._buildRosters();
    this._renderCoach();
    this._renderChartKpis();
    this._renderEventsFeed();
    this._renderScoreboard();
    this._renderAtCurrentTime();
  }

  _renderMeta() {
    if (!this.battle) return;
    const { meta, map } = this.battle;
    const lang = getLang();

    this.dom.metaResult.dataset.result = meta.result;
    this.dom.metaResult.textContent =
      meta.result === 'victory'
        ? t('victory')
        : meta.result === 'defeat'
          ? t('defeat')
          : meta.result === 'draw'
            ? t('draw')
            : t('unknownResult');

    this.dom.metaMap.textContent =
      lang === 'lt' ? map.nameLt : map.nameEn;

    const modeKey = `mode_${meta.gameplayId}`;
    this.dom.metaMode.textContent = t(modeKey) === modeKey ? meta.gameplayId : t(modeKey);
    this.dom.metaVersion.textContent = `WoT ${meta.clientVersion}`;
  }

  _buildTimelineMarkers() {
    const container = this.dom.timelineMarkers;
    container.innerHTML = '';
    if (!this.battle) return;
    const dur = Math.max(1, this.battle.meta.duration);
    const playerTeam = this.battle.meta.playerTeam || 1;

    for (const ev of this.battle.events) {
      if (ev.type !== 'kill') continue;
      const victim = this.battle.vehiclesById.get(ev.victimId);
      const isAllyVictim = victim ? victim.team === playerTeam : false;
      const dot = document.createElement('span');
      dot.className = `timeline-dot ${isAllyVictim ? 'kill-ally' : 'kill-enemy'}`;
      dot.style.left = `${(ev.t / dur) * 100}%`;
      container.appendChild(dot);
    }
  }

  _buildRosters() {
    this._rosterNodes.clear();
    this.dom.allyRosterList.innerHTML = '';
    this.dom.enemyRosterList.innerHTML = '';
    if (!this.battle) return;

    const playerTeam = this.battle.meta.playerTeam || 1;
    const palette = this.renderer.getPalette();

    const sortVehicles = (list) =>
      [...list].sort((a, b) => {
        if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
        const ca = CLASS_ORDER[a.vehicleClass] ?? 9;
        const cb = CLASS_ORDER[b.vehicleClass] ?? 9;
        if (ca !== cb) return ca - cb;
        return b.maxHp - a.maxHp;
      });

    const allies = sortVehicles(this.battle.vehicles.filter((v) => v.team === playerTeam));
    const enemies = sortVehicles(this.battle.vehicles.filter((v) => v.team !== playerTeam));

    const createRow = (v, isAlly) => {
      const li = document.createElement('li');
      li.className = `roster-item${v.isPlayer ? ' is-player' : ''}`;
      li.dataset.id = String(v.id);
      const iconColor = v.isPlayer
        ? palette.player
        : v.isPlatoon
          ? palette.platoon
          : isAlly
            ? palette.ally
            : palette.enemy;

      li.innerHTML = `
        <div class="roster-hp-bg" style="width: 100%"></div>
        <span class="roster-class-icon" title="${escapeHtml(translateClass(v.vehicleClass))}">
          ${classSvgIcon(v.vehicleClass, iconColor)}
        </span>
        <div class="roster-info">
          <div class="roster-tank-row">
            <span class="roster-tank">${escapeHtml(v.tankName)}</span>
            ${v.isPlayer ? `<span class="tag-you">${escapeHtml(t('you'))}</span>` : ''}
          </div>
          <span class="roster-player">${escapeHtml(v.name)}</span>
        </div>
        <div class="roster-right">
          <span class="roster-kills"></span>
          <span class="roster-hp">${v.maxHp}</span>
          ${!isAlly ? '<span class="spot-dot is-hidden"></span>' : ''}
        </div>
      `;

      li.addEventListener('click', () => this.selectTank(v.id));

      this._rosterNodes.set(v.id, {
        li,
        hpBg: li.querySelector('.roster-hp-bg'),
        hpText: li.querySelector('.roster-hp'),
        killsEl: li.querySelector('.roster-kills'),
        spotDot: li.querySelector('.spot-dot'),
      });
      return li;
    };

    for (const v of allies) this.dom.allyRosterList.appendChild(createRow(v, true));
    for (const v of enemies) this.dom.enemyRosterList.appendChild(createRow(v, false));
  }

  selectTank(id) {
    this.selectedTankId = id;
    this.renderer.setSelectedTank(id);
    this._lastInspectorKey = null;
    this._renderAtCurrentTime();
    this._highlightScoreboardSelection();
  }

  togglePlay() {
    if (this.isPlaying) this.pause();
    else this.play();
  }

  play() {
    if (!this.battle) return;
    if (this.currentTime >= this.battle.meta.duration - 0.1) {
      this.currentTime = 0;
    }
    this.isPlaying = true;
    this._lastFrameTs = null;
    this._updatePlayIcon();
    const tick = (ts) => {
      if (!this.isPlaying) return;
      if (this._lastFrameTs !== null) {
        const dt = Math.min(0.1, (ts - this._lastFrameTs) / 1000);
        this.currentTime += dt * this.playbackSpeed;
        if (this.currentTime >= this.battle.meta.duration) {
          this.currentTime = this.battle.meta.duration;
          this._renderAtCurrentTime();
          this.pause();
          return;
        }
        this._renderAtCurrentTime();
      }
      this._lastFrameTs = ts;
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  pause() {
    this.isPlaying = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._updatePlayIcon();
  }

  seek(timeSec) {
    if (!this.battle) return;
    this.currentTime = Math.max(0, Math.min(this.battle.meta.duration, timeSec));
    this._renderAtCurrentTime();
  }

  _updatePlayIcon() {
    this.dom.playIcon.hidden = this.isPlaying;
    this.dom.pauseIcon.hidden = !this.isPlaying;
  }

  _updateZoomLabel() {
    this.dom.zoomResetBtn.textContent = `${this.renderer.zoom.toFixed(1)}×`;
  }

  _updateMapStatusBadge(status) {
    const key =
      status === 'loaded'
        ? 'mapLoaded'
        : status === 'custom'
          ? 'mapCustom'
          : 'mapFallback';
    this.dom.mapStatusBadge.dataset.status = status;
    this.dom.mapStatusBadge.dataset.i18n = key;
    this.dom.mapStatusBadge.textContent = t(key);
  }

  _renderAtCurrentTime() {
    if (!this.battle) return;
    const state = getBattleStateAt(this.battle, this.currentTime);

    // 1. Update timeline slider & time display
    this.dom.timelineSlider.value = String(this.currentTime);
    this.dom.currentTimeText.textContent = formatTime(this.currentTime);

    // 2. Update HP balance bar & score pill
    const totalAllies = this.battle.vehicles.filter((v) => v.team === this.battle.meta.playerTeam).length;
    const totalEnemies = this.battle.vehicles.length - totalAllies;
    const enemyKillsByUs = totalEnemies - state.enemyAlive;
    const allyKillsByEnemy = totalAllies - state.allyAlive;

    this.dom.metaScore.textContent = `${enemyKillsByUs} : ${allyKillsByEnemy}`;
    this.dom.allyAliveCount.textContent = String(state.allyAlive);
    this.dom.enemyAliveCount.textContent = String(state.enemyAlive);
    this.dom.allyRosterCount.textContent = `${state.allyAlive} / ${totalAllies}`;
    this.dom.enemyRosterCount.textContent = `${state.enemyAlive} / ${totalEnemies}`;

    this.dom.allyHpValue.textContent = state.allyHp.toLocaleString();
    this.dom.allyMaxHpValue.textContent = `/ ${state.allyMaxHp.toLocaleString()}`;
    this.dom.enemyHpValue.textContent = state.enemyHp.toLocaleString();
    this.dom.enemyMaxHpValue.textContent = `/ ${state.enemyMaxHp.toLocaleString()}`;

    const combinedHp = state.allyHp + state.enemyHp;
    const allyPct = combinedHp > 0 ? (state.allyHp / combinedHp) * 100 : 50;
    this.dom.allyHpMeter.style.width = `${allyPct.toFixed(1)}%`;
    this.dom.enemyHpMeter.style.width = `${(100 - allyPct).toFixed(1)}%`;

    const diff = state.hpDiff;
    this.dom.hpDeltaPill.textContent = `${diff > 0 ? '+' : ''}${diff.toLocaleString()} HP`;
    this.dom.hpDeltaPill.style.color =
      diff > 0 ? 'var(--ally)' : diff < 0 ? 'var(--enemy)' : 'var(--text-primary)';

    // 3. Update rosters (clean minimal telemetry)
    for (const tk of state.tanks) {
      const node = this._rosterNodes.get(tk.id);
      if (!node) continue;
      const pct = tk.maxHp > 0 ? Math.max(0, Math.min(100, (tk.hp / tk.maxHp) * 100)) : 0;
      node.hpBg.style.width = `${pct}%`;
      node.hpText.innerHTML = tk.alive
        ? String(tk.hp)
        : '<span class="roster-dead-mark">✕</span>';

      node.li.classList.toggle('is-dead', !tk.alive);
      node.li.classList.toggle('is-selected', tk.id === this.selectedTankId);
      node.li.classList.toggle('is-unspotted', tk.alive && !tk.spotted);

      node.killsEl.innerHTML =
        tk.kills > 0 ? `<span class="kill-pip">★${tk.kills}</span>` : '';

      if (node.spotDot) {
        if (!tk.alive) {
          node.spotDot.style.visibility = 'hidden';
        } else {
          node.spotDot.style.visibility = 'visible';
          node.spotDot.className = `spot-dot ${
            tk.spotted ? 'is-live' : tk.hasPosition ? 'is-ghost' : 'is-hidden'
          }`;
          node.spotDot.title = tk.spotted
            ? ''
            : tk.hasPosition
              ? t('lastKnown')
              : t('unspotted');
        }
      }
    }

    // 3b. Authentic WoT Live Base Capture HUD (visible only when a base is actively being captured)
    const playerTeam = this.battle.meta.playerTeam || 1;
    const enemyTeam = playerTeam === 1 ? 2 : 1;
    const allyBaseCap = state.baseCap?.[playerTeam] || 0;
    const enemyBaseCap = state.baseCap?.[enemyTeam] || 0;
    if (allyBaseCap > 0 || enemyBaseCap > 0) {
      const rows = [];
      const flagSvg = `<svg viewBox="0 0 14 14" width="12" height="12" fill="currentColor" style="vertical-align:-1px;margin-right:4px"><path d="M3 2v10M3 2.5l8 2.2-8 2.3V2.5z" stroke="currentColor" stroke-width="1.3"/></svg>`;
      if (enemyBaseCap > 0) {
        rows.push(`
          <div class="hud-cap-row" style="color:var(--ally)">
            <span>${flagSvg}${escapeHtml(t('baseCapEnemy'))}</span>
            <span>${Math.round(enemyBaseCap)}%</span>
          </div>
          <div class="hud-cap-track"><div class="hud-cap-fill" style="width:${Math.min(100, enemyBaseCap)}%;background:var(--ally)"></div></div>
        `);
      }
      if (allyBaseCap > 0) {
        rows.push(`
          <div class="hud-cap-row" style="color:var(--enemy)">
            <span>${flagSvg}${escapeHtml(t('baseCapAlly'))}</span>
            <span>${Math.round(allyBaseCap)}%</span>
          </div>
          <div class="hud-cap-track"><div class="hud-cap-fill" style="width:${Math.min(100, allyBaseCap)}%;background:var(--enemy)"></div></div>
        `);
      }
      this.dom.baseCaptureHud.innerHTML = rows.join('');
      this.dom.baseCaptureHud.hidden = false;
    } else {
      this.dom.baseCaptureHud.hidden = true;
    }

    // 4. Update selected tank quick strip
    const sel = state.tanks.find((tk) => tk.id === this.selectedTankId);
    if (sel) {
      const grid = sel.hasPosition
        ? worldToGridCell(sel.x, sel.z, this.battle.map.bounds)
        : '—';
      this.dom.selectedTankStrip.innerHTML = `
        <strong>${escapeHtml(sel.vehicle.tankName)}</strong>
        <span style="color:var(--text-secondary)">${escapeHtml(sel.vehicle.name)}</span>
        <span class="selected-pill">${sel.hp} / ${sel.maxHp} HP</span>
        <span class="selected-pill">${grid}</span>
        <span class="selected-pill">${sel.speedKmh} ${escapeHtml(t('speedUnit'))}</span>
        <span class="selected-pill">${sel.distanceMeters} m</span>
      `;
    } else {
      this.dom.selectedTankStrip.innerHTML = `<span>${escapeHtml(t('noTankSelected'))}</span>`;
    }

    // 5. Render 2D Canvas & Synced Phase 4 Analytics
    this.renderer.render(state);
    this.teamChart.setCurrentTime(this.currentTime);
    if (this.activeTab === 'inspector') {
      this._renderInspector(state);
    } else if (this.activeTab === 'events') {
      this._syncEventsFeedTime();
    }
  }

  _switchTab(tabName) {
    this.activeTab = tabName;
    for (const btn of this.dom.analyticsDeck.querySelectorAll('.tab-btn')) {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const panel of this.dom.analyticsDeck.querySelectorAll('.tab-panel')) {
      panel.hidden = panel.id !== `tabPanel-${tabName}`;
    }
    if (tabName === 'charts') {
      requestAnimationFrame(() => this.teamChart.resize());
    } else if (tabName === 'inspector' && this.battle) {
      this._lastInspectorKey = null;
      this._renderInspector(getBattleStateAt(this.battle, this.currentTime));
    } else if (tabName === 'events') {
      this._syncEventsFeedTime();
    }
  }

  _renderCoach() {
    if (!this.battle) return;
    const report = evaluateBattleCoach(this.battle, getLang());
    this._coachReport = report;
    if (!report) return;

    const scoreText = report.overallScore.toFixed(1);
    if (this.dom.coachHeaderScore) {
      this.dom.coachHeaderScore.textContent = `${scoreText}/10`;
      this.dom.coachHeaderPill.style.borderColor = `${report.gradeColor}66`;
      this.dom.coachHeaderPill.style.color = report.gradeColor;
    }
    if (this.dom.tabCoachScore) {
      this.dom.tabCoachScore.textContent = scoreText;
      this.dom.tabCoachScore.style.color = report.gradeColor;
    }

    const r = 32;
    const circ = 2 * Math.PI * r;
    const dashOffset = circ * (1 - report.overallScore / 10);

    let savedKey = '';
    try {
      savedKey = localStorage.getItem('wot_gemini_api_key') || '';
    } catch {
      // Ignore
    }

    const renderJumpBtn = (item) =>
      item.timestamp !== null && item.timestamp !== undefined
        ? `<button type="button" class="coach-jump-btn" data-coach-seek="${item.timestamp}" title="${escapeHtml(t('coachJumpMap'))}">⏱ ${escapeHtml(item.timeLabel || formatTime(item.timestamp))}</button>`
        : '';

    const minusesHtml = report.minuses.length
      ? report.minuses
          .map(
            (m) => `
          <div class="coach-card coach-card-minus">
            <div class="coach-card-head">
              <span class="coach-card-title">${escapeHtml(m.title)}</span>
              ${renderJumpBtn(m)}
            </div>
            <div class="coach-card-detail">${escapeHtml(m.detail)}</div>
          </div>`
          )
          .join('')
      : `<div class="coach-card coach-card-strength"><div class="coach-card-detail">${escapeHtml(t('coachNoMinuses'))}</div></div>`;

    const externalHtml = report.externalFactors.length
      ? report.externalFactors
          .map(
            (e) => `
          <div class="coach-card coach-card-external">
            <div class="coach-card-head">
              <span class="coach-card-title">${escapeHtml(e.title)}</span>
              ${renderJumpBtn(e)}
            </div>
            <div class="coach-card-detail">${escapeHtml(e.detail)}</div>
          </div>`
          )
          .join('')
      : `<div class="coach-card"><div class="coach-card-detail">${escapeHtml(t('coachNoExternal'))}</div></div>`;

    const strengthsHtml = report.strengths
      .map(
        (s) => `
        <div class="coach-card coach-card-strength">
          <div class="coach-card-title">${escapeHtml(s.title)}</div>
          <div class="coach-card-detail">${escapeHtml(s.detail)}</div>
        </div>`
      )
      .join('');

    this.dom.coachContent.innerHTML = `
      <div class="coach-scorecard">
        <div class="coach-ring-row">
          <div class="coach-ring-wrap">
            <svg viewBox="0 0 76 76" width="76" height="76">
              <circle cx="38" cy="38" r="${r}" fill="none" stroke="var(--bg-elevated)" stroke-width="6"/>
              <circle cx="38" cy="38" r="${r}" fill="none" stroke="${report.gradeColor}" stroke-width="6"
                stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"
                transform="rotate(-90 38 38)"/>
            </svg>
            <span class="coach-ring-num" style="color:${report.gradeColor}">${scoreText}</span>
          </div>
          <div>
            <div class="coach-verdict-grade" style="color:${report.gradeColor}">Grade ${escapeHtml(report.grade)} • 1–10 Rating</div>
            <h3 class="coach-verdict-title">${escapeHtml(report.verdict)}</h3>
            <div class="coach-verdict-sub">${escapeHtml(report.player.tankName)} • ${escapeHtml(report.player.name)}</div>
          </div>
        </div>

        <div class="coach-subscores">
          ${report.subScores
            .map((sub) => {
              const barColor =
                sub.score >= 8 ? 'var(--ally)' : sub.score >= 5.5 ? 'var(--accent)' : '#fb923c';
              return `
                <div class="subscore-row">
                  <div class="subscore-head"><span>${escapeHtml(sub.label)}</span><strong>${sub.score.toFixed(1)} / 10</strong></div>
                  <div class="subscore-track"><div class="subscore-fill" style="width:${sub.score * 10}%;background:${barColor}"></div></div>
                </div>`;
            })
            .join('')}
        </div>

        <div class="coach-gemini-box">
          <span class="coach-gemini-label">✨ ${escapeHtml(t('coachGeminiTitle'))}</span>
          <div class="coach-key-row">
            <input type="password" id="geminiKeyInput" class="coach-key-input" value="${escapeHtml(savedKey)}" placeholder="${escapeHtml(t('coachGeminiKeyPlaceholder'))}" />
            ${
              savedKey
                ? `<button type="button" id="clearGeminiKeyBtn" class="chip">${escapeHtml(t('coachGeminiClear'))}</button>`
                : ''
            }
          </div>
          <button type="button" id="askGeminiBtn" class="btn btn-primary" style="justify-content:center">
            ✨ ${escapeHtml(t('coachGeminiBtn'))}
          </button>
          <div id="geminiCoachOutput" class="coach-gemini-output" ${this._geminiText ? '' : 'hidden'}>${escapeHtml(this._geminiText)}</div>
        </div>
      </div>

      <div class="coach-columns">
        <div class="coach-section">
          <h3 class="coach-section-title" style="color:#fb923c">⚠ ${escapeHtml(t('coachMinusesTitle'))}</h3>
          ${minusesHtml}
        </div>

        <div class="coach-section">
          <h3 class="coach-section-title" style="color:var(--accent)">🛡 ${escapeHtml(t('coachExternalTitle'))}</h3>
          ${externalHtml}
        </div>

        <div class="coach-section coach-section-full">
          <h3 class="coach-section-title" style="color:var(--ally)">★ ${escapeHtml(t('coachStrengthsTitle'))}</h3>
          <div class="coach-columns">${strengthsHtml}</div>
        </div>
      </div>
    `;

    // Bind timestamp jump buttons inside Coach cards
    for (const btn of this.dom.coachContent.querySelectorAll('[data-coach-seek]')) {
      btn.addEventListener('click', () => {
        const targetT = Math.max(0, Number(btn.dataset.coachSeek) - 2);
        this.selectTank(report.player.id);
        this.seek(targetT);
        this.dom.minimapCanvas.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }

    // Bind optional Gemini Deep Coach button & key management
    const keyInput = document.getElementById('geminiKeyInput');
    const clearBtn = document.getElementById('clearGeminiKeyBtn');
    const askBtn = document.getElementById('askGeminiBtn');
    const outBox = document.getElementById('geminiCoachOutput');

    clearBtn?.addEventListener('click', () => {
      try {
        localStorage.removeItem('wot_gemini_api_key');
      } catch {
        // Ignore
      }
      this._geminiText = '';
      this._renderCoach();
    });

    askBtn?.addEventListener('click', async () => {
      const apiKey = keyInput?.value?.trim() || '';
      if (apiKey) {
        try {
          localStorage.setItem('wot_gemini_api_key', apiKey);
        } catch {
          // Ignore
        }
      }
      outBox.hidden = false;
      outBox.textContent = t('coachGeminiLoading');
      askBtn.disabled = true;
      try {
        const text = await requestGeminiDeepCoach(this.battle, report, apiKey, getLang());
        this._geminiText = text;
        outBox.textContent = text;
      } catch (err) {
        outBox.textContent = err.message;
      } finally {
        askBtn.disabled = false;
      }
    });
  }

  _renderChartKpis() {
    if (!this.battle) return;
    const pts = this.battle.teamHpTimeline || [];
    let maxAllyLead = 0;
    let maxEnemyLead = 0;
    for (const p of pts) {
      if (p.hpDiff > maxAllyLead) maxAllyLead = p.hpDiff;
      if (p.hpDiff < maxEnemyLead) maxEnemyLead = p.hpDiff;
    }
    const kills = this.battle.events.filter((e) => e.type === 'kill').length;
    const shots = this.battle.shots.length;

    this.dom.chartKpis.innerHTML = `
      <span class="kpi-chip">${escapeHtml(t('maxAllyLead'))}: <strong style="color:var(--ally)">+${maxAllyLead.toLocaleString()}</strong></span>
      <span class="kpi-chip">${escapeHtml(t('maxEnemyLead'))}: <strong style="color:var(--enemy)">${maxEnemyLead.toLocaleString()}</strong></span>
      <span class="kpi-chip">${escapeHtml(t('totalKills'))}: <strong>${kills}</strong></span>
      <span class="kpi-chip">${escapeHtml(t('totalShots'))}: <strong>${shots}</strong></span>
    `;
  }

  _handleChartHover(info) {
    const tip = this.dom.chartTooltip;
    if (!info) {
      tip.hidden = true;
      return;
    }
    const s = info.sample;
    tip.innerHTML = `
      <div style="font-weight:700;color:var(--accent);margin-bottom:3px">${formatTime(s.t)}</div>
      <div class="chart-tooltip-row"><span style="color:var(--ally)">${escapeHtml(t('allies'))}</span><span>${s.allyHp.toLocaleString()} HP (${s.allyAlive})</span></div>
      <div class="chart-tooltip-row"><span style="color:var(--enemy)">${escapeHtml(t('enemies'))}</span><span>${s.enemyHp.toLocaleString()} HP (${s.enemyAlive})</span></div>
      <div class="chart-tooltip-row" style="border-top:1px solid var(--border);padding-top:3px;margin-top:4px">
        <span>Δ HP</span>
        <span style="color:${s.hpDiff >= 0 ? 'var(--ally)' : 'var(--enemy)'}">${s.hpDiff > 0 ? '+' : ''}${s.hpDiff.toLocaleString()}</span>
      </div>
    `;
    tip.hidden = false;
    tip.style.left = `${Math.min(window.innerWidth - 190, info.clientX + 14)}px`;
    tip.style.top = `${Math.max(12, info.clientY - 78)}px`;
  }

  _renderInspector(state) {
    const tk = state.tanks.find((x) => x.id === this.selectedTankId);
    if (!tk) {
      this.dom.inspectorContent.innerHTML = `<p class="muted-hint">${escapeHtml(t('noTankSelected'))}</p>`;
      return;
    }

    const v = tk.vehicle;
    const st = v.stats;
    const combined = st.damageDealt + st.damageAssistedRadio + st.damageAssistedTrack;
    const grid = tk.hasPosition ? worldToGridCell(tk.x, tk.z, this.battle.map.bounds) : '—';
    const coords = tk.hasPosition ? `${Math.round(tk.x)}, ${Math.round(tk.z)}` : '—';
    const killer = v.killerId ? this.battle.vehiclesById.get(v.killerId) : null;

    const structuralKey = `${v.id}|${getLang()}`;
    if (this._lastInspectorKey !== structuralKey) {
      this._lastInspectorKey = structuralKey;
      const teamLabel = tk.isAlly ? t('allies') : t('enemies');
      const teamColor = v.isPlayer ? 'var(--player)' : tk.isAlly ? 'var(--ally)' : 'var(--enemy)';

      this.dom.inspectorContent.innerHTML = `
        <div class="inspector-header-card">
          <div class="inspector-title-row">
            <div>
              <h3 class="inspector-tank-name" style="color:${teamColor}">${escapeHtml(v.tankName)}</h3>
              <div class="inspector-sub">${escapeHtml(v.name)}${v.clan ? ` [${escapeHtml(v.clan)}]` : ''} • ${escapeHtml(translateClass(v.vehicleClass))} • ${escapeHtml(teamLabel)}</div>
            </div>
          </div>
          <div class="inspector-spark-wrap">
            <span class="inspector-spark-label">${escapeHtml(t('inspHpTimeline'))}</span>
            <canvas id="tankSparklineCanvas"></canvas>
          </div>
          <div class="inspector-sub">
            ${
              killer
                ? `${escapeHtml(t('inspKilledBy'))}: <button type="button" class="link-btn" data-jump-tank="${killer.id}">${escapeHtml(killer.tankName)} (${escapeHtml(killer.name)})</button> • ${formatTime(v.deathTime ?? st.lifeTime)}`
                : v.deathTime !== null
                  ? `${escapeHtml(t('destroyed'))}: ${formatTime(v.deathTime)}`
                  : `<span style="color:var(--ally)">${escapeHtml(t('inspSurvived'))}</span>`
            }
          </div>
        </div>
        <div class="inspector-grid">
          <div class="stat-card">
            <span class="stat-card-label">HP (${escapeHtml(formatTime(state.t))})</span>
            <span class="stat-card-value" id="inspLiveHp">${tk.hp} / ${tk.maxHp}</span>
            <span class="stat-card-sub" id="inspLivePos">${grid} (${coords}) • ${tk.speedKmh} ${escapeHtml(t('speedUnit'))} • ${tk.distanceMeters} m</span>
          </div>
          <div class="stat-card">
            <span class="stat-card-label">${escapeHtml(t('inspDamage'))}</span>
            <span class="stat-card-value" style="color:var(--player)">${st.damageDealt.toLocaleString()}</span>
            <span class="stat-card-sub">${escapeHtml(t('inspCombined'))}: ${combined.toLocaleString()}</span>
          </div>
          <div class="stat-card">
            <span class="stat-card-label">${escapeHtml(t('inspAssist'))}</span>
            <span class="stat-card-value">${(st.damageAssistedRadio + st.damageAssistedTrack).toLocaleString()}</span>
            <span class="stat-card-sub">${st.damageAssistedRadio.toLocaleString()} / ${st.damageAssistedTrack.toLocaleString()}</span>
          </div>
          <div class="stat-card">
            <span class="stat-card-label">${escapeHtml(t('inspBlocked'))}</span>
            <span class="stat-card-value">${st.damageBlockedByArmor.toLocaleString()}</span>
            <span class="stat-card-sub">${escapeHtml(t('inspSurvival'))}: ${formatTime(v.deathTime ?? st.lifeTime ?? this.battle.meta.duration)}</span>
          </div>
          <div class="stat-card">
            <span class="stat-card-label">${escapeHtml(t('inspShots'))}</span>
            <span class="stat-card-value">${st.shots} / ${st.directHits} / ${st.piercings}</span>
            <span class="stat-card-sub">${st.shots > 0 ? `${Math.round((st.directHits / st.shots) * 100)}% ${escapeHtml(t('sbAccuracy'))} • ${Math.round((st.piercings / Math.max(1, st.directHits)) * 100)}% ${escapeHtml(t('sbPenRate'))}` : '—'}</span>
          </div>
          <div class="stat-card">
            <span class="stat-card-label">${escapeHtml(t('inspXp'))}</span>
            <span class="stat-card-value">${st.xp.toLocaleString()}</span>
            <span class="stat-card-sub">★ ${st.kills} ${escapeHtml(t('killsShort'))} • ${Math.round(st.mileage || tk.distanceMeters)} m</span>
          </div>
        </div>
      `;

      const killerBtn = this.dom.inspectorContent.querySelector('[data-jump-tank]');
      if (killerBtn) {
        killerBtn.addEventListener('click', () => {
          this.selectTank(Number(killerBtn.dataset.jumpTank));
        });
      }

      const sparkCanvas = document.getElementById('tankSparklineCanvas');
      this._sparklineRenderer = new TankSparklineRenderer(sparkCanvas, {
        onSeek: (timeSec) => this.seek(timeSec),
      });
    } else {
      const liveHpEl = document.getElementById('inspLiveHp');
      const livePosEl = document.getElementById('inspLivePos');
      if (liveHpEl) liveHpEl.textContent = `${tk.hp} / ${tk.maxHp}`;
      if (livePosEl) livePosEl.textContent = `${grid} (${coords}) • ${tk.speedKmh} ${t('speedUnit')} • ${tk.distanceMeters} m`;
    }

    this._sparklineRenderer?.render(this.battle, v, this.currentTime, this.colorblind);
  }

  _renderEventsFeed() {
    const list = this.dom.eventsFeedList;
    list.innerHTML = '';
    if (!this.battle) return;

    const playerTeam = this.battle.meta.playerTeam || 1;
    const items = [];

    for (const ev of this.battle.events) {
      if (ev.type === 'period') continue;
      if (this.eventFilter !== 'all' && ev.type !== this.eventFilter) continue;
      items.push(ev);
    }

    // Add major base capture milestones (>=25%, >=50%, >=75%) if cap filter active
    if (this.eventFilter === 'all' || this.eventFilter === 'cap') {
      const seenCapMilestones = new Set();
      for (const bc of this.battle.baseCaptures || []) {
        const milestone = Math.floor(bc.points / 25) * 25;
        const key = `${bc.team}:${milestone}`;
        if (milestone >= 25 && !seenCapMilestones.has(key)) {
          seenCapMilestones.add(key);
          items.push({ t: bc.t, type: 'cap', team: bc.team, points: bc.points });
        }
      }
    }

    items.sort((a, b) => a.t - b.t);

    if (items.length === 0) {
      list.innerHTML = `<li class="muted-hint" style="padding:10px">${escapeHtml(t('evEmpty'))}</li>`;
      return;
    }

    for (const ev of items) {
      const li = document.createElement('li');
      li.className = 'event-row';
      li.dataset.t = String(ev.t);

      let badgeCls = 'event-badge-kill';
      let badgeTxt = t('evFilterKills');
      let bodyHtml = '';

      if (ev.type === 'kill') {
        const victim = this.battle.vehiclesById.get(ev.victimId);
        const killer = this.battle.vehiclesById.get(ev.killerId);
        const vColor = victim?.team === playerTeam ? 'var(--ally)' : 'var(--enemy)';
        const kColor = killer?.team === playerTeam ? 'var(--ally)' : 'var(--enemy)';
        const kStr = killer
          ? `<strong style="color:${kColor}">${escapeHtml(killer.tankName)}</strong> <span style="color:var(--text-secondary)">(${escapeHtml(killer.name)})</span>`
          : `<span style="color:var(--text-secondary)">—</span>`;
        const vStr = victim
          ? `<strong style="color:${vColor}">${escapeHtml(victim.tankName)}</strong> <span style="color:var(--text-secondary)">(${escapeHtml(victim.name)})</span>`
          : `#${ev.victimId}`;
        bodyHtml = `${kStr} <span style="color:var(--text-muted)">${escapeHtml(t('evKilled'))}</span> ${vStr}`;
      } else if (ev.type === 'chat') {
        badgeCls = 'event-badge-chat';
        badgeTxt = t('evFilterChat');
        bodyHtml = escapeHtml(ev.text);
      } else if (ev.type === 'cap') {
        badgeCls = 'event-badge-cap';
        badgeTxt = t('evFilterCaps');
        const label = ev.team === playerTeam ? t('baseCapAlly') : t('baseCapEnemy');
        bodyHtml = `${escapeHtml(label)} — <strong>${Math.round(ev.points || 100)}%</strong>`;
      }

      li.innerHTML = `
        <span class="event-time">${formatTime(ev.t)}</span>
        <span class="event-badge ${badgeCls}">${escapeHtml(badgeTxt)}</span>
        <span class="event-text">${bodyHtml}</span>
      `;
      li.addEventListener('click', () => {
        this.seek(Math.max(0, ev.t - 3));
      });
      list.appendChild(li);
    }

    this._syncEventsFeedTime();
  }

  _syncEventsFeedTime() {
    for (const row of this.dom.eventsFeedList.querySelectorAll('.event-row[data-t]')) {
      const evT = Number(row.dataset.t);
      row.classList.toggle('is-future', evT > this.currentTime);
    }
  }

  _renderScoreboard() {
    if (!this.battle) return;
    const playerTeam = this.battle.meta.playerTeam || 1;

    // Personal highlight summary cards
    const pov = this.battle.vehicles.find((v) => v.isPlayer);
    if (pov) {
      const st = pov.stats;
      const assist = st.damageAssistedRadio + st.damageAssistedTrack;
      const combined = st.damageDealt + assist;
      const hitPct = st.shots > 0 ? Math.round((st.directHits / st.shots) * 100) : 0;
      const penPct = st.directHits > 0 ? Math.round((st.piercings / st.directHits) * 100) : 0;
      this.dom.personalSummary.innerHTML = `
        <div class="stat-card">
          <span class="stat-card-label">${escapeHtml(t('sbPersonalTitle'))}</span>
          <span class="stat-card-value" style="color:var(--player)">${escapeHtml(pov.tankName)}</span>
          <span class="stat-card-sub">${escapeHtml(pov.name)}</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-label">${escapeHtml(t('inspDamage'))}</span>
          <span class="stat-card-value" style="color:var(--ally)">${st.damageDealt.toLocaleString()}</span>
          <span class="stat-card-sub">${escapeHtml(t('inspCombined'))}: ${combined.toLocaleString()}</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-label">${escapeHtml(t('inspBlocked'))}</span>
          <span class="stat-card-value">${st.damageBlockedByArmor.toLocaleString()}</span>
          <span class="stat-card-sub">${escapeHtml(t('sbColAssist'))}: ${assist.toLocaleString()}</span>
        </div>
        <div class="stat-card">
          <span class="stat-card-label">${escapeHtml(t('sbColKills'))} / ${escapeHtml(t('sbColXp'))}</span>
          <span class="stat-card-value">★ ${st.kills} / ${st.xp.toLocaleString()}</span>
          <span class="stat-card-sub">${st.shots}/${st.directHits}/${st.piercings} (${hitPct}% / ${penPct}%)</span>
        </div>
      `;
    } else {
      this.dom.personalSummary.innerHTML = '';
    }

    // Filter & sort rows
    let rows = this.battle.vehicles.filter((v) => {
      if (this.scoreboardTeam === 'allies') return v.team === playerTeam;
      if (this.scoreboardTeam === 'enemies') return v.team !== playerTeam;
      return true;
    });

    const getVal = (v, key) => {
      switch (key) {
        case 'tankName':
          return v.tankName.toLowerCase();
        case 'name':
          return v.name.toLowerCase();
        case 'assist':
          return v.stats.damageAssistedRadio + v.stats.damageAssistedTrack;
        case 'hp':
          return v.stats.finalHp ?? (v.stats.survived ? v.maxHp : 0);
        default:
          return v.stats[key] ?? 0;
      }
    };

    const { key, dir } = this.scoreboardSort;
    rows.sort((a, b) => {
      const va = getVal(a, key);
      const vb = getVal(b, key);
      if (va < vb) return dir === 'asc' ? -1 : 1;
      if (va > vb) return dir === 'asc' ? 1 : -1;
      return b.stats.damageDealt - a.stats.damageDealt;
    });

    const tbody = this.dom.scoreboardBody;
    tbody.innerHTML = '';

    for (const v of rows) {
      const isAlly = v.team === playerTeam;
      const st = v.stats;
      const assist = st.damageAssistedRadio + st.damageAssistedTrack;
      const finalHp = st.finalHp ?? (st.survived ? v.maxHp : 0);

      const tr = document.createElement('tr');
      tr.dataset.id = String(v.id);
      if (v.isPlayer) tr.classList.add('is-player-row');
      if (v.id === this.selectedTankId) tr.classList.add('is-selected-row');

      tr.innerHTML = `
        <td><span class="sb-team-bar ${isAlly ? 'ally' : 'enemy'}"></span><strong>${escapeHtml(v.tankName)}</strong></td>
        <td>${escapeHtml(v.name)}${v.clan ? ` <span style="color:var(--text-muted)">[${escapeHtml(v.clan)}]</span>` : ''}</td>
        <td class="num" style="font-weight:700;color:${st.damageDealt > 0 ? 'var(--text-primary)' : 'var(--text-muted)'}">${st.damageDealt.toLocaleString()}</td>
        <td class="num">${assist.toLocaleString()}</td>
        <td class="num">${st.damageBlockedByArmor.toLocaleString()}</td>
        <td class="num" style="color:${st.kills > 0 ? 'var(--player)' : 'var(--text-muted)'}">${st.kills}</td>
        <td class="num">${st.shots}/${st.directHits}/${st.piercings}</td>
        <td class="num">${st.xp.toLocaleString()}</td>
        <td class="num" style="color:${finalHp > 0 ? 'var(--ally)' : 'var(--text-muted)'}">${finalHp} / ${v.maxHp}</td>
      `;

      tr.addEventListener('click', () => {
        this.selectTank(v.id);
      });
      tbody.appendChild(tr);
    }
  }

  _highlightScoreboardSelection() {
    for (const tr of this.dom.scoreboardBody.querySelectorAll('tr[data-id]')) {
      tr.classList.toggle('is-selected-row', Number(tr.dataset.id) === this.selectedTankId);
    }
  }

  _renderDiagnostics() {
    if (!this.battle) return;
    const d = this.battle.diagnostics;
    const histEntries = Object.entries(d.packetCounts || {}).sort((a, b) => b[1] - a[1]);

    this.dom.diagnosticsBody.innerHTML = `
      <div class="diag-grid">
        <div class="diag-item"><div class="diag-item-label">${escapeHtml(t('diagFile'))}</div><div class="diag-item-val">${escapeHtml(d.fileName)} (${(d.fileSizeBytes / 1024).toFixed(1)} KB)</div></div>
        <div class="diag-item"><div class="diag-item-label">${escapeHtml(t('diagVersion'))}</div><div class="diag-item-val">${escapeHtml(d.clientVersion)}</div></div>
        <div class="diag-item"><div class="diag-item-label">${escapeHtml(t('diagBlocks'))}</div><div class="diag-item-val">${d.jsonBlockCount} / ${d.hasBattleResults ? 'OK' : '—'}</div></div>
        <div class="diag-item"><div class="diag-item-label">${escapeHtml(t('diagStream'))}</div><div class="diag-item-val">${(d.decryptedBytes / 1024).toFixed(0)} KB → ${(d.inflatedBytes / 1024).toFixed(0)} KB</div></div>
        <div class="diag-item"><div class="diag-item-label">${escapeHtml(t('diagPackets'))}</div><div class="diag-item-val">${d.totalPackets.toLocaleString()}</div></div>
        <div class="diag-item"><div class="diag-item-label">${escapeHtml(t('diagPositions'))}</div><div class="diag-item-val">${d.positionSamples.toLocaleString()} / ${d.minimapPositionSamples.toLocaleString()}</div></div>
        <div class="diag-item"><div class="diag-item-label">${escapeHtml(t('diagCombat'))}</div><div class="diag-item-val">${d.healthEvents} HP • ${this.battle.shots.length} shots • ${d.chatMessages} chat</div></div>
        <div class="diag-item"><div class="diag-item-label">Map Bounds</div><div class="diag-item-val">${this.battle.map.id} (${this.battle.map.sizeMeters}m × ${this.battle.map.sizeMeters}m)</div></div>
      </div>
      <div>
        <div class="diag-item-label" style="margin-bottom:6px">${escapeHtml(t('diagHistogram'))}</div>
        <div class="diag-hist">
          ${histEntries.map(([k, v]) => `<span class="diag-pill">${escapeHtml(k)}: <strong>${v.toLocaleString()}</strong></span>`).join('')}
        </div>
      </div>
      ${
        d.warnings?.length
          ? `<div class="diag-warn">${d.warnings.map((w) => `<div>• ${escapeHtml(w)}</div>`).join('')}</div>`
          : `<div class="diag-ok">${escapeHtml(t('diagNoWarnings'))}</div>`
      }
    `;
  }

  _setTrailsMode(mode) {
    this.renderer.setOptions({ trailsMode: mode });
    this.dom.trailsSelect.value = mode;
    this.dom.trailsSelect.classList.toggle('is-active', mode !== 'off');
  }

  _setHeatmapMode(mode) {
    this.renderer.setOptions({ heatmapMode: mode });
    this.dom.heatmapSelect.value = mode;
    this.dom.heatmapSelect.classList.toggle('is-active', mode !== 'off');
    this.dom.heatmapFilterSelect.hidden = mode === 'off';
  }

  _toggleViewCircles() {
    const active = !this.renderer.options.showViewCircles;
    this.renderer.setOptions({ showViewCircles: active });
    this.dom.toggleViewCirclesBtn.classList.toggle('chip-active', active);
    this.dom.toggleViewCirclesBtn.setAttribute('aria-pressed', String(active));
  }

  _handleMapHover(info) {
    if (!info) {
      this.dom.mapTooltip.hidden = true;
      return;
    }
    this.dom.coordReadout.textContent = info.grid;

    if (!info.tank) {
      this.dom.mapTooltip.hidden = true;
      return;
    }

    const tk = info.tank;
    const v = tk.vehicle;

    // Compute exact distance in meters to currently selected tank (if different)
    let distHtml = '';
    const refTank = this.renderer.lastState?.tanks?.find(
      (x) => x.id === this.selectedTankId
    );
    if (refTank && refTank.id !== tk.id && refTank.hasPosition && tk.hasPosition) {
      const distM = Math.round(Math.hypot(tk.x - refTank.x, tk.z - refTank.z));
      distHtml = `<div class="tooltip-sub">${escapeHtml(t('distToSelected'))}: <strong>${distM} m</strong>${
        distM <= 50 ? ' (Proxy)' : distM <= 445 ? ' (≤445m)' : distM <= 564 ? ' (≤564m)' : ' (>564m)'
      }</div>`;
    }

    const tip = this.dom.mapTooltip;
    tip.innerHTML = `
      <div class="tooltip-title">
        <span>${escapeHtml(v.tankName)}</span>
        <span style="color:${tk.isAlly ? 'var(--ally)' : 'var(--enemy)'}">${tk.hp}/${tk.maxHp}</span>
      </div>
      <div class="tooltip-sub">${escapeHtml(v.name)}${v.clan ? ` [${escapeHtml(v.clan)}]` : ''} • ${escapeHtml(translateClass(v.vehicleClass))}</div>
      ${distHtml}
      <div class="tooltip-stats">
        <span>${info.grid} • ${tk.speedKmh} ${escapeHtml(t('speedUnit'))}</span>
        <span>★ ${tk.kills} • ${v.stats.damageDealt} ${escapeHtml(t('dmgShort'))}</span>
      </div>
    `;
    tip.hidden = false;
    tip.style.left = `${Math.min(window.innerWidth - 200, info.clientX + 14)}px`;
    tip.style.top = `${Math.max(12, info.clientY - 12)}px`;
  }

  _applyLanguage() {
    document.documentElement.lang = getLang();
    document.title = `${t('appTitle')} — ${t('appSubtitle')}`;
    for (const el of document.querySelectorAll('[data-i18n]')) {
      const key = el.dataset.i18n;
      el.textContent = t(key);
    }
    this.dom.langToggleBtn.textContent = getLang() === 'lt' ? 'LT ⇄ EN' : 'EN ⇄ LT';
  }

  _setLoading(show) {
    this.dom.loadingBanner.hidden = !show;
  }

  _showToast(message, kind = 'info') {
    const el = this.dom.toast;
    el.textContent = message;
    el.dataset.kind = kind;
    el.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 4000);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__wotApp = new AppController();
});
