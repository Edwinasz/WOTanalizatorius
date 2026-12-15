/**
 * Main Application Controller for WoT Replay 2D Analyzer (Phase 2).
 * Coordinates replay loading, Demo battles, 60 FPS playback loop, team rosters,
 * HP balance bar, minimap canvas, keyboard shortcuts, and i18n/colorblind themes.
 */

import { parseWotReplay, getBattleStateAt } from '../parser/wotreplayParser.js';
import { createDemoBattle } from '../data/demoBattle.js';
import { worldToGridCell } from '../data/maps.js';
import { MinimapRenderer } from '../render/minimapRenderer.js';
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

function classSvgIcon(cls, color) {
  if (cls === 'SPG') {
    return `<svg viewBox="0 0 16 16" width="13" height="13"><rect x="3" y="3" width="10" height="10" fill="${color}" stroke="#090d16" stroke-width="1.2"/></svg>`;
  }
  if (cls === 'AT-SPG') {
    return `<svg viewBox="0 0 16 16" width="13" height="13"><polygon points="8,14 2,3 14,3" fill="${color}" stroke="#090d16" stroke-width="1.2"/></svg>`;
  }
  if (cls === 'heavyTank') {
    return `<svg viewBox="0 0 16 16" width="14" height="14"><polygon points="8,1 15,8 8,15 1,8" fill="${color}" stroke="#090d16" stroke-width="1.2"/><line x1="4" y1="6.3" x2="12" y2="6.3" stroke="#090d16" stroke-width="1.3"/><line x1="4" y1="9.7" x2="12" y2="9.7" stroke="#090d16" stroke-width="1.3"/></svg>`;
  }
  if (cls === 'mediumTank') {
    return `<svg viewBox="0 0 16 16" width="14" height="14"><polygon points="8,1 15,8 8,15 1,8" fill="${color}" stroke="#090d16" stroke-width="1.2"/><line x1="3.5" y1="8" x2="12.5" y2="8" stroke="#090d16" stroke-width="1.4"/></svg>`;
  }
  // Light tank diamond
  return `<svg viewBox="0 0 16 16" width="14" height="14"><polygon points="8,1 15,8 8,15 1,8" fill="${color}" stroke="#090d16" stroke-width="1.2"/></svg>`;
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

    this._cacheDom();
    this._initRenderer();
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
    };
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
      if (this.battle) {
        this._buildRosters();
        this._renderAtCurrentTime();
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
        this._renderAtCurrentTime();
      }
    });

    // Stage toolbar toggles & zoom
    this.dom.toggleGridBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showGrid;
      this.renderer.setOptions({ showGrid: active });
      this.dom.toggleGridBtn.classList.toggle('chip-active', active);
      this.dom.toggleGridBtn.setAttribute('aria-pressed', String(active));
    });

    this.dom.toggleLabelsBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showLabels;
      this.renderer.setOptions({ showLabels: active });
      this.dom.toggleLabelsBtn.classList.toggle('chip-active', active);
      this.dom.toggleLabelsBtn.setAttribute('aria-pressed', String(active));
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
      this.dom.toggleTracersBtn.classList.toggle('chip-active', active);
      this.dom.toggleTracersBtn.setAttribute('aria-pressed', String(active));
    });

    this.dom.toggleGhostsBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showGhosts;
      this.renderer.setOptions({ showGhosts: active });
      this.dom.toggleGhostsBtn.classList.toggle('chip-active', active);
      this.dom.toggleGhostsBtn.setAttribute('aria-pressed', String(active));
    });

    this.dom.toggleDeadBtn.addEventListener('click', () => {
      const active = !this.renderer.options.showDead;
      this.renderer.setOptions({ showDead: active });
      this.dom.toggleDeadBtn.classList.toggle('chip-active', active);
      this.dom.toggleDeadBtn.setAttribute('aria-pressed', String(active));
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
    this._updateZoomLabel();
    this._renderMeta();
    this._buildTimelineMarkers();
    this._buildRosters();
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
          <span class="roster-player">${escapeHtml(v.name)}${v.clan ? ` [${escapeHtml(v.clan)}]` : ''}</span>
        </div>
        <div class="roster-right">
          <span class="roster-hp">${v.maxHp}</span>
          <span class="roster-sub"></span>
        </div>
      `;

      li.addEventListener('click', () => this.selectTank(v.id));

      this._rosterNodes.set(v.id, {
        li,
        hpBg: li.querySelector('.roster-hp-bg'),
        hpText: li.querySelector('.roster-hp'),
        subText: li.querySelector('.roster-sub'),
      });
      return li;
    };

    for (const v of allies) this.dom.allyRosterList.appendChild(createRow(v, true));
    for (const v of enemies) this.dom.enemyRosterList.appendChild(createRow(v, false));
  }

  selectTank(id) {
    this.selectedTankId = id;
    this.renderer.setSelectedTank(id);
    this._renderAtCurrentTime();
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

    // 3. Update rosters
    for (const tk of state.tanks) {
      const node = this._rosterNodes.get(tk.id);
      if (!node) continue;
      const pct = tk.maxHp > 0 ? Math.max(0, Math.min(100, (tk.hp / tk.maxHp) * 100)) : 0;
      node.hpBg.style.width = `${pct}%`;
      node.hpText.textContent = tk.alive ? String(tk.hp) : '0';

      node.li.classList.toggle('is-dead', !tk.alive);
      node.li.classList.toggle('is-selected', tk.id === this.selectedTankId);
      node.li.classList.toggle('is-unspotted', tk.alive && !tk.spotted);

      const parts = [];
      if (tk.kills > 0) parts.push(`<span class="kill-pip">★${tk.kills}</span>`);
      if (!tk.alive) parts.push(escapeHtml(t('destroyed')));
      else if (!tk.spotted && !tk.isAlly) parts.push(escapeHtml(tk.hasPosition ? t('lastKnown') : t('unspotted')));
      else if (tk.vehicle.stats.damageDealt > 0) parts.push(`${tk.vehicle.stats.damageDealt} ${escapeHtml(t('dmgShort'))}`);
      node.subText.innerHTML = parts.join(' · ');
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

    // 5. Render 2D Canvas
    this.renderer.render(state);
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
    this.dom.coordReadout.textContent = `${info.grid} • ${info.worldX}, ${info.worldZ}`;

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
