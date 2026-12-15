/**
 * High-DPI 2D Minimap Canvas Renderer for World of Tanks Battle Analysis.
 *
 * Features:
 * - Auto-loads HD minimap from public community CDN (tomato.gg) with custom PNG
 *   upload support and a sharp tactical topographic A1–K0 fallback grid.
 * - Smooth mouse-wheel zoom (1x–4x) and drag-to-pan camera.
 * - Authentic WoT tank class shapes (HT, MT, LT, TD, SPG), hull heading arrow,
 *   player POV gold ring, selected tank highlight, live mini HP bar, and wrecks.
 * - Live base capture rings.
 * - Hit-testing for hover tooltips and click-to-inspect.
 * - Clean extension hooks for Phase 3 tactical layers (trails, view circles,
 *   heatmaps, shell tracers).
 */

import {
  WOT_GRID_ROWS,
  WOT_GRID_COLS,
  worldToNorm,
  normToWorld,
  worldToGridCell,
} from '../data/maps.js';
import { findLastIndexAtOrBefore } from '../parser/wotreplayParser.js';

const TYPICAL_VIEW_RANGE = {
  lightTank: 465,
  mediumTank: 445,
  heavyTank: 415,
  'AT-SPG': 400,
  SPG: 320,
};

/**
 * Builds a 256-entry RGBA thermal color lookup table
 * (transparent -> deep navy -> cyan -> emerald -> yellow -> orange -> hot crimson).
 */
function buildThermalLut() {
  const stops = [
    [0.0, 0, 0, 0, 0],
    [0.12, 14, 116, 144, 70],
    [0.32, 34, 197, 94, 135],
    [0.58, 250, 204, 21, 185],
    [0.8, 249, 115, 22, 215],
    [1.0, 239, 68, 68, 240],
  ];
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = Math.max(1e-5, s1[0] - s0[0]);
    const a = (t - s0[0]) / span;
    lut[i * 4] = Math.round(s0[1] + (s1[1] - s0[1]) * a);
    lut[i * 4 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * a);
    lut[i * 4 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * a);
    lut[i * 4 + 3] = Math.round(s0[4] + (s1[4] - s0[4]) * a);
  }
  return lut;
}

const THERMAL_LUT = buildThermalLut();

export class MinimapRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ onSelectTank?: (id: number|null)=>void, onHoverTank?: (info: any)=>void, onMapStatus?: (status: string)=>void }} callbacks
   */
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    this.battle = null;
    this.lastState = null;
    this.selectedTankId = null;
    this.hoveredTankId = null;

    // Camera (zoom & pan in normalized [0..1] space)
    this.zoom = 1;
    this.panX = 0; // pixels at current CSS size
    this.panY = 0;
    this._isDragging = false;
    this._dragMoved = false;
    this._dragStartX = 0;
    this._dragStartY = 0;
    this._dragOriginPanX = 0;
    this._dragOriginPanY = 0;

    // Display options
    this.options = {
      showGrid: true,
      showLabels: true,
      showDead: true,
      showGhosts: true,
      colorblind: false,
      // Phase 3 hooks (enabled & controlled in Phase 3)
      trailsMode: 'off', // 'off' | 'recent' | 'full' | 'selected'
      showViewCircles: false,
      showTracers: true,
      heatmapMode: 'off', // 'off' | 'positions' | 'deaths' | 'combat'
      heatmapFilter: 'all', // 'all' | 'allies' | 'enemies' | 'selected'
    };

    // Map image cache
    this.mapImage = null;
    this.mapImageStatus = 'fallback'; // 'loaded' | 'fallback' | 'custom'
    this._mapLoadToken = 0;
    this._screenPositions = []; // [{ id, sx, sy, state }] for hit-testing

    // Offscreen heatmap cache
    this._heatmapCanvas = document.createElement('canvas');
    this._heatmapCanvas.width = 256;
    this._heatmapCanvas.height = 256;
    this._heatmapCacheKey = null;

    this._bindEvents();
    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(this.canvas.parentElement || this.canvas);
    this.resize();
  }

  getPalette() {
    if (this.options.colorblind) {
      return {
        ally: '#38bdf8',
        allyDark: '#0369a1',
        enemy: '#c084fc',
        enemyDark: '#6b21a8',
        player: '#facc15',
        platoon: '#fb923c',
        dead: '#64748b',
        grid: 'rgba(148, 163, 184, 0.24)',
        gridText: 'rgba(203, 213, 225, 0.72)',
      };
    }
    return {
      ally: '#4ade80',
      allyDark: '#15803d',
      enemy: '#f87171',
      enemyDark: '#b91c1c',
      player: '#facc15',
      platoon: '#fb923c',
      dead: '#64748b',
      grid: 'rgba(148, 163, 184, 0.22)',
      gridText: 'rgba(203, 213, 225, 0.72)',
    };
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const size = Math.round(Math.min(rect.width, rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssSize = size;
    this.dpr = dpr;
    this.canvas.width = Math.round(size * dpr);
    this.canvas.height = Math.round(size * dpr);
    this._clampPan();
    if (this.lastState) this.render(this.lastState);
  }

  setBattle(battle) {
    this.battle = battle;
    this.selectedTankId = battle?.meta?.playerEntityId ?? null;
    this._heatmapCacheKey = null;
    this.resetCamera();
    this._loadMapImage(battle?.map?.imageUrls || []);
  }

  setCustomMapImage(img) {
    this._mapLoadToken++;
    this.mapImage = img;
    this.mapImageStatus = 'custom';
    this.callbacks.onMapStatus?.('custom');
    if (this.lastState) this.render(this.lastState);
  }

  setSelectedTank(id) {
    this.selectedTankId = id;
    if (this.options.heatmapFilter === 'selected') {
      this._heatmapCacheKey = null;
    }
    if (this.lastState) this.render(this.lastState);
  }

  setOptions(partial) {
    const prevHm = `${this.options.heatmapMode}:${this.options.heatmapFilter}`;
    Object.assign(this.options, partial);
    const nextHm = `${this.options.heatmapMode}:${this.options.heatmapFilter}`;
    if (prevHm !== nextHm) {
      this._heatmapCacheKey = null;
    }
    if (this.lastState) this.render(this.lastState);
  }

  resetCamera() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    if (this.lastState) this.render(this.lastState);
  }

  zoomBy(factor, anchorX = null, anchorY = null) {
    const size = this.cssSize || 500;
    const ax = anchorX ?? size / 2;
    const ay = anchorY ?? size / 2;
    const prevZoom = this.zoom;
    const nextZoom = Math.max(1, Math.min(4, prevZoom * factor));
    if (Math.abs(nextZoom - prevZoom) < 0.001) return;

    const worldX = (ax - this.panX) / prevZoom;
    const worldY = (ay - this.panY) / prevZoom;
    this.zoom = nextZoom;
    this.panX = ax - worldX * nextZoom;
    this.panY = ay - worldY * nextZoom;
    this._clampPan();
    if (this.lastState) this.render(this.lastState);
  }

  _clampPan() {
    const size = this.cssSize || 500;
    const minPan = size - size * this.zoom;
    this.panX = Math.max(minPan, Math.min(0, this.panX));
    this.panY = Math.max(minPan, Math.min(0, this.panY));
  }

  _loadMapImage(urls) {
    const token = ++this._mapLoadToken;
    this.mapImage = null;
    this.mapImageStatus = 'fallback';
    this.callbacks.onMapStatus?.('fallback');
    if (!urls || urls.length === 0) return;

    const tryNext = (idx) => {
      if (token !== this._mapLoadToken) return;
      if (idx >= urls.length) {
        this.mapImage = null;
        this.mapImageStatus = 'fallback';
        this.callbacks.onMapStatus?.('fallback');
        if (this.lastState) this.render(this.lastState);
        return;
      }
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = () => {
        if (token !== this._mapLoadToken) return;
        this.mapImage = img;
        this.mapImageStatus = 'loaded';
        this.callbacks.onMapStatus?.('loaded');
        if (this.lastState) this.render(this.lastState);
      };
      img.onerror = () => tryNext(idx + 1);
      img.src = urls[idx];
    };

    tryNext(0);
  }

  _worldToCanvas(x, z) {
    const bounds = this.battle.map.bounds;
    const { nx, ny } = worldToNorm(x, z, bounds);
    const size = this.cssSize;
    return {
      sx: nx * size * this.zoom + this.panX,
      sy: ny * size * this.zoom + this.panY,
    };
  }

  _canvasToWorld(sx, sy) {
    const size = this.cssSize || 500;
    const nx = (sx - this.panX) / (size * this.zoom);
    const ny = (sy - this.panY) / (size * this.zoom);
    return normToWorld(nx, ny, this.battle.map.bounds);
  }

  _bindEvents() {
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        this.zoomBy(factor, sx, sy);
      },
      { passive: false }
    );

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this._isDragging = true;
      this._dragMoved = false;
      this._dragStartX = e.clientX;
      this._dragStartY = e.clientY;
      this._dragOriginPanX = this.panX;
      this._dragOriginPanY = this.panY;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this._isDragging && this.zoom > 1) {
        const dx = e.clientX - this._dragStartX;
        const dy = e.clientY - this._dragStartY;
        if (Math.hypot(dx, dy) > 4) this._dragMoved = true;
        this.panX = this._dragOriginPanX + dx;
        this.panY = this._dragOriginPanY + dy;
        this._clampPan();
        if (this.lastState) this.render(this.lastState);
        return;
      }

      if (!this.battle) return;
      const hit = this._hitTestTank(sx, sy);
      const nextHover = hit ? hit.id : null;
      if (nextHover !== this.hoveredTankId) {
        this.hoveredTankId = nextHover;
        this.canvas.style.cursor = hit
          ? 'pointer'
          : this.zoom > 1
            ? 'grab'
            : 'crosshair';
        if (this.lastState) this.render(this.lastState);
      }

      const world = this._canvasToWorld(sx, sy);
      const grid = worldToGridCell(world.x, world.z, this.battle.map.bounds);
      this.callbacks.onHoverTank?.({
        tank: hit ? hit.state : null,
        grid,
        worldX: Math.round(world.x),
        worldZ: Math.round(world.z),
        clientX: e.clientX,
        clientY: e.clientY,
      });
    });

    this.canvas.addEventListener('pointerup', (e) => {
      const wasDrag = this._dragMoved;
      this._isDragging = false;
      this._dragMoved = false;
      if (!wasDrag && this.battle) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const hit = this._hitTestTank(sx, sy);
        if (hit) {
          this.selectedTankId = hit.id;
          this.callbacks.onSelectTank?.(hit.id);
          if (this.lastState) this.render(this.lastState);
        }
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this._isDragging = false;
      this.hoveredTankId = null;
      this.callbacks.onHoverTank?.(null);
      if (this.lastState) this.render(this.lastState);
    });

    this.canvas.addEventListener('dblclick', () => {
      this.resetCamera();
    });
  }

  _hitTestTank(sx, sy) {
    let best = null;
    let bestDist = 18;
    for (const item of this._screenPositions) {
      const d = Math.hypot(item.sx - sx, item.sy - sy);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    return best;
  }

  render(state) {
    this.lastState = state;
    if (!this.battle || !this.cssSize) return;

    const ctx = this.ctx;
    const size = this.cssSize;
    const palette = this.getPalette();

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    // 1. Background / Map image or tactical grid fallback
    this._drawMapBackground(ctx, size);

    // 1b. Thermal Heatmap overlay (cached 256x256 Gaussian offscreen canvas)
    if (this.options.heatmapMode !== 'off') {
      this._drawHeatmap(ctx, size);
    }

    // 2. Grid overlay (A-K / 1-0)
    if (this.options.showGrid) {
      this._drawGridOverlay(ctx, size, palette);
    }

    // 3. Base flags & live capture progress rings
    this._drawBases(ctx, state, palette);

    // 3b. Movement Trails (recent 30s / full match / selected tank)
    if (this.options.trailsMode !== 'off') {
      this._drawTrails(ctx, state, palette);
    }

    // 3c. Tactical View / Spotting / Render Distance Circles (50m, view, 445m, 564m)
    if (this.options.showViewCircles) {
      this._drawViewCircles(ctx, state, palette);
    }

    // 4. Shell tracers & hit markers
    if (this.options.showTracers && state.recentShots?.length) {
      this._drawRecentShots(ctx, state, palette);
    }

    // 5. Tanks (draw icons bottom-to-top, then smart anti-overlap labels top-to-bottom)
    this._screenPositions = [];
    const sortedTanks = [...state.tanks].sort((a, b) => {
      const score = (tk) =>
        (tk.id === this.selectedTankId ? 100 : 0) +
        (tk.vehicle.isPlayer ? 60 : 0) +
        (tk.id === this.hoveredTankId ? 40 : 0) +
        (tk.alive ? (tk.spotted ? 20 : 10) : 0);
      return score(a) - score(b);
    });

    const visibleItems = [];
    for (const tk of sortedTanks) {
      if (!tk.hasPosition || tk.x === null || tk.z === null) continue;
      if (!tk.alive && !this.options.showDead) continue;
      if (tk.alive && !tk.spotted && !this.options.showGhosts) continue;

      const { sx, sy } = this._worldToCanvas(tk.x, tk.z);
      if (sx < -40 || sy < -40 || sx > size + 40 || sy > size + 40) continue;

      const entry = { id: tk.id, sx, sy, state: tk };
      this._screenPositions.push(entry);
      visibleItems.push(entry);
      this._drawTank(ctx, tk, sx, sy, palette);
    }

    // 6. Smart anti-overlap labels (highest priority first so Player/Selected always win)
    if (this.options.showLabels) {
      this._drawSmartLabels(ctx, visibleItems, size);
    }

    ctx.restore();
  }

  _drawHeatmap(ctx, size) {
    const mode = this.options.heatmapMode;
    const filter = this.options.heatmapFilter;
    const key = `${this.battle.fileName}|${mode}|${filter}|${
      filter === 'selected' ? this.selectedTankId : 'any'
    }`;

    if (this._heatmapCacheKey !== key) {
      this._rebuildHeatmapCanvas(mode, filter);
      this._heatmapCacheKey = key;
    }

    const mapW = size * this.zoom;
    ctx.save();
    ctx.globalAlpha = 0.78;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this._heatmapCanvas, this.panX, this.panY, mapW, mapW);
    ctx.restore();
  }

  _rebuildHeatmapCanvas(mode, filter) {
    const hmSize = 256;
    const hctx = this._heatmapCanvas.getContext('2d');
    hctx.clearRect(0, 0, hmSize, hmSize);

    const bounds = this.battle.map.bounds;
    const playerTeam = this.battle.meta.playerTeam || 1;
    const matchesVehicle = (v) => {
      if (!v) return false;
      if (filter === 'allies') return v.team === playerTeam;
      if (filter === 'enemies') return v.team !== playerTeam;
      if (filter === 'selected') return v.id === this.selectedTankId;
      return true;
    };

    const points = [];
    if (mode === 'positions') {
      for (const v of this.battle.vehicles) {
        if (!matchesVehicle(v) || !v.positions.length) continue;
        // Stride sampling so heat reflects time spent evenly regardless of packet rate
        let lastSampleT = -999;
        for (const p of v.positions) {
          if (p.t - lastSampleT < 2.0) continue;
          lastSampleT = p.t;
          const { nx, ny } = worldToNorm(p.x, p.z, bounds);
          points.push({ x: nx * hmSize, y: ny * hmSize, weight: 0.14 });
        }
      }
    } else if (mode === 'deaths') {
      for (const v of this.battle.vehicles) {
        if (!matchesVehicle(v) || v.deathTime === null || !v.positions.length) continue;
        const idx = findLastIndexAtOrBefore(v.positions, v.deathTime);
        const p = v.positions[Math.max(0, idx)];
        const { nx, ny } = worldToNorm(p.x, p.z, bounds);
        points.push({ x: nx * hmSize, y: ny * hmSize, weight: 0.72 });
      }
    } else if (mode === 'combat') {
      for (const s of this.battle.shots) {
        const attacker = this.battle.vehiclesById.get(s.attackerId);
        const target = s.targetId ? this.battle.vehiclesById.get(s.targetId) : null;
        const ok =
          filter === 'all' ||
          matchesVehicle(attacker) ||
          matchesVehicle(target);
        if (!ok) continue;
        const { nx, ny } = worldToNorm(s.x2, s.z2, bounds);
        points.push({
          x: nx * hmSize,
          y: ny * hmSize,
          weight: s.damage > 0 ? Math.min(0.65, 0.22 + s.damage / 1800) : 0.14,
        });
      }
    }

    if (points.length === 0) return;

    // Accumulate soft radial Gaussian splats into alpha channel
    const radius = mode === 'positions' ? 14 : 18;
    const densityBoost =
      mode === 'positions'
        ? Math.min(1, Math.max(0.18, 120 / Math.sqrt(points.length)))
        : 1;

    for (const pt of points) {
      const alpha = Math.min(0.9, pt.weight * densityBoost);
      const grad = hctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, radius);
      grad.addColorStop(0, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(255, 255, 255, ${(alpha * 0.35).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      hctx.fillStyle = grad;
      hctx.fillRect(pt.x - radius, pt.y - radius, radius * 2, radius * 2);
    }

    // Colorize alpha density buffer using thermal LUT
    const imgData = hctx.getImageData(0, 0, hmSize, hmSize);
    const data = imgData.data;
    let maxA = 1;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > maxA) maxA = data[i];
    }

    const scale = 255 / maxA;
    for (let i = 0; i < data.length; i += 4) {
      const rawA = data[i + 3];
      if (rawA < 6) {
        data[i + 3] = 0;
        continue;
      }
      const norm = Math.min(255, Math.round(rawA * scale));
      const lutIdx = norm * 4;
      data[i] = THERMAL_LUT[lutIdx];
      data[i + 1] = THERMAL_LUT[lutIdx + 1];
      data[i + 2] = THERMAL_LUT[lutIdx + 2];
      data[i + 3] = THERMAL_LUT[lutIdx + 3];
    }
    hctx.putImageData(imgData, 0, 0);
  }

  _drawTrails(ctx, state, palette) {
    const mode = this.options.trailsMode;
    const now = state.t;
    const windowSec = mode === 'recent' ? 30 : Infinity;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const tk of state.tanks) {
      const v = tk.vehicle;
      if (mode === 'selected' && tk.id !== this.selectedTankId) continue;
      if (!v.positions || v.positions.length < 2) continue;

      const isSelected = tk.id === this.selectedTankId;
      const endT = v.deathTime !== null ? Math.min(now, v.deathTime) : now;
      const endIdx = findLastIndexAtOrBefore(v.positions, endT);
      if (endIdx < 1) continue;

      const startT = Math.max(0, endT - windowSec);
      let startIdx =
        windowSec === Infinity ? 0 : Math.max(0, findLastIndexAtOrBefore(v.positions, startT));

      const color = v.isPlayer
        ? palette.player
        : v.isPlatoon
          ? palette.platoon
          : tk.isAlly
            ? palette.ally
            : palette.enemy;

      // Downsample very dense paths on the fly for crisp 60 FPS rendering
      const count = endIdx - startIdx + 1;
      const step = count > 220 ? Math.ceil(count / 220) : 1;

      ctx.strokeStyle = color;
      ctx.lineWidth = isSelected ? 2.4 : 1.35;
      ctx.globalAlpha = isSelected ? 0.88 : mode === 'full' ? 0.36 : 0.56;

      ctx.beginPath();
      let started = false;
      let prevX = 0;
      let prevZ = 0;
      for (let i = startIdx; i <= endIdx; i += step) {
        const p = v.positions[i];
        const { sx, sy } = this._worldToCanvas(p.x, p.z);
        if (!started || Math.hypot(p.x - prevX, p.z - prevZ) > 160) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
        prevX = p.x;
        prevZ = p.z;
      }

      // Connect smoothly to current interpolated tank position
      if (tk.hasPosition && tk.x !== null && tk.z !== null && tk.alive) {
        const cur = this._worldToCanvas(tk.x, tk.z);
        if (started && Math.hypot(tk.x - prevX, tk.z - prevZ) < 160) {
          ctx.lineTo(cur.sx, cur.sy);
        }
      }
      ctx.stroke();

      // Highlight spawn point for selected tank in selected/full mode
      if (isSelected && mode !== 'recent') {
        const p0 = v.positions[startIdx];
        const s0 = this._worldToCanvas(p0.x, p0.z);
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(s0.sx, s0.sy, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  _drawViewCircles(ctx, state, palette) {
    const target =
      state.tanks.find((tk) => tk.id === this.selectedTankId) ||
      state.tanks.find((tk) => tk.vehicle.isPlayer);
    if (!target || !target.hasPosition || target.x === null || target.z === null) return;

    const { sx, sy } = this._worldToCanvas(target.x, target.z);
    const mapSizeMeters = this.battle.map.sizeMeters || 1000;
    const pxPerMeter = (this.cssSize * this.zoom) / mapSizeMeters;
    const viewRange = TYPICAL_VIEW_RANGE[target.vehicle.vehicleClass] || 425;

    const circles = [
      { meters: 50, label: '50m', color: 'rgba(56, 189, 248, 0.85)', dash: [3, 3], width: 1.2 },
      {
        meters: viewRange,
        label: `~${viewRange}m`,
        color: 'rgba(74, 222, 128, 0.78)',
        dash: [],
        width: 1.35,
      },
      { meters: 445, label: '445m', color: 'rgba(248, 250, 252, 0.72)', dash: [6, 4], width: 1.3 },
      { meters: 564, label: '564m', color: 'rgba(250, 204, 21, 0.82)', dash: [8, 4], width: 1.5 },
    ];

    ctx.save();
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    const angles = [-Math.PI / 2, -Math.PI / 2 + 0.58, -Math.PI / 2 - 0.58, 0.18];

    circles.forEach((c, idx) => {
      const r = c.meters * pxPerMeter;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.strokeStyle = c.color;
      ctx.lineWidth = c.width;
      ctx.setLineDash(c.dash);
      ctx.stroke();

      // Subtle fill inside 50m proxy circle
      if (c.meters === 50) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
        ctx.fill();
      }

      // Staggered angle pill label (flips to opposite side if outside viewport)
      if (r >= 18) {
        let ang = angles[idx % angles.length];
        let lx = sx + Math.cos(ang) * r;
        let ly = sy + Math.sin(ang) * r;
        if (lx < 28 || lx > this.cssSize - 28 || ly < 16 || ly > this.cssSize - 12) {
          ang += Math.PI;
          lx = sx + Math.cos(ang) * r;
          ly = sy + Math.sin(ang) * r;
        }
        if (lx >= 24 && lx <= this.cssSize - 24 && ly >= 14 && ly <= this.cssSize - 8) {
          ctx.setLineDash([]);
          const tw = ctx.measureText(c.label).width + 8;
          ctx.fillStyle = 'rgba(9, 13, 22, 0.86)';
          ctx.fillRect(lx - tw / 2, ly - 11, tw, 13);
          ctx.fillStyle = c.color;
          ctx.fillText(c.label, lx, ly);
        }
      }
    });

    ctx.restore();
  }

  _drawMapBackground(ctx, size) {
    const mapW = size * this.zoom;
    if (this.mapImage) {
      ctx.save();
      ctx.drawImage(this.mapImage, this.panX, this.panY, mapW, mapW);
      // Slight dark vignette scrim so tactical icons pop sharply like tomato.gg
      ctx.fillStyle = 'rgba(8, 12, 20, 0.22)';
      ctx.fillRect(0, 0, size, size);
      ctx.restore();
      return;
    }

    // Tactical topographic dark radar fallback
    const grad = ctx.createRadialGradient(
      size * 0.5,
      size * 0.5,
      size * 0.08,
      size * 0.5,
      size * 0.5,
      size * 0.72
    );
    grad.addColorStop(0, '#162231');
    grad.addColorStop(1, '#0b1019');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle elevation contour lines
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.07)';
    ctx.lineWidth = 1;
    const cx = this.panX + mapW * 0.5;
    const cy = this.panY + mapW * 0.5;
    for (let r = 0.14; r <= 0.48; r += 0.085) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, mapW * r, mapW * r * 0.82, 0.35, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawGridOverlay(ctx, size, palette) {
    const mapW = size * this.zoom;
    const cell = mapW / 10;

    ctx.save();
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;

    for (let i = 1; i < 10; i++) {
      const gx = this.panX + i * cell;
      const gy = this.panY + i * cell;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, size);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(size, gy);
      ctx.stroke();
    }

    // Grid labels along top and left edges
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = palette.gridText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    for (let i = 0; i < 10; i++) {
      const lx = this.panX + (i + 0.5) * cell;
      if (lx > 14 && lx < size - 6) {
        ctx.fillText(WOT_GRID_COLS[i], lx, 4);
      }
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 10; i++) {
      const ly = this.panY + (i + 0.5) * cell;
      if (ly > 14 && ly < size - 6) {
        ctx.fillText(WOT_GRID_ROWS[i], 4, ly);
      }
    }

    ctx.restore();
  }

  _drawBases(ctx, state, palette) {
    const gameplayId = this.battle.meta.gameplayId || 'ctf';
    const mapSizeMeters = this.battle.map.sizeMeters || 1000;
    const pxPerMeter = (this.cssSize * this.zoom) / mapSizeMeters;
    // Authentic WoT capture circle is ~45m radius in world space
    const radius = Math.max(14, 45 * pxPerMeter);
    const playerTeam = this.battle.meta.playerTeam || 1;

    // Encounter mode (single neutral base) if encounterBase is defined
    if (gameplayId === 'domination' && this.battle.map.encounterBase) {
      const pos = this.battle.map.encounterBase;
      const { sx, sy } = this._worldToCanvas(pos.x, pos.z);
      const capPct = Math.max(state.baseCap?.[1] || 0, state.baseCap?.[2] || 0);
      this._renderSingleBaseCircle(ctx, sx, sy, radius, '#f8fafc', 'rgba(248, 250, 252, 0.16)', capPct);
      return;
    }

    const bases = this.battle.map.bases;
    if (!bases) return;

    for (const [teamStr, pos] of Object.entries(bases)) {
      const team = Number(teamStr);
      const isAllyBase = team === playerTeam;
      const color = isAllyBase ? palette.ally : palette.enemy;
      const fill = isAllyBase
        ? 'rgba(74, 222, 128, 0.16)'
        : 'rgba(248, 113, 113, 0.16)';
      const { sx, sy } = this._worldToCanvas(pos.x, pos.z);
      const capPct = state.baseCap?.[team] || 0;
      this._renderSingleBaseCircle(ctx, sx, sy, radius, color, fill, capPct);
    }
  }

  _renderSingleBaseCircle(ctx, sx, sy, radius, color, fill, capPct) {
    ctx.save();

    // Subtle dark halo for crisp contrast over bright HD map terrain
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = 'rgba(9, 13, 22, 0.65)';
    ctx.stroke();

    // Crisp solid tactical capture ring
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = color;
    ctx.stroke();

    // Live capture progress arc around base circle
    if (capPct > 0) {
      ctx.beginPath();
      ctx.arc(
        sx,
        sy,
        radius + 3.5,
        -Math.PI / 2,
        -Math.PI / 2 + (Math.PI * 2 * Math.min(100, capPct)) / 100
      );
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Authentic Pennant Flag icon in center (with dark outline for visibility)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Pole shadow + pole
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(sx - 3, sy + 6.5);
    ctx.lineTo(sx - 3, sy - 6.5);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(sx - 3, sy + 6.5);
    ctx.lineTo(sx - 3, sy - 6.5);
    ctx.stroke();

    // Pennant flag triangle
    ctx.beginPath();
    ctx.moveTo(sx - 2.5, sy - 6.5);
    ctx.lineTo(sx + 6.5, sy - 3);
    ctx.lineTo(sx - 2.5, sy + 0.5);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.restore();
  }

  _drawRecentShots(ctx, state, palette) {
    const playerTeam = this.battle.meta.playerTeam || 1;
    ctx.save();
    for (const s of state.recentShots) {
      const alpha = Math.max(0, 1 - s.age / 1.5);
      if (alpha <= 0.05) continue;

      const p1 = this._worldToCanvas(s.x1, s.z1);
      const p2 = this._worldToCanvas(s.x2, s.z2);
      const attacker = this.battle.vehiclesById.get(s.attackerId);
      const isAllyShot = attacker ? attacker.team === playerTeam : false;
      const stroke = s.damage > 0
        ? isAllyShot ? palette.ally : palette.enemy
        : 'rgba(250, 204, 21, 0.75)';

      ctx.globalAlpha = alpha * (s.damage > 0 ? 0.9 : 0.45);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = s.damage > 0 ? 1.8 : 1.1;
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.stroke();

      // Impact flash + floating damage number
      if (s.damage > 0) {
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(p2.sx, p2.sy, 3.2, 0, Math.PI * 2);
        ctx.fill();

        if (s.age < 1.15) {
          ctx.globalAlpha = Math.min(1, alpha * 1.4);
          ctx.font = '700 10px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#090d16';
          ctx.fillText(`-${s.damage}`, p2.sx + 1, p2.sy - 8 - s.age * 10 + 1);
          ctx.fillStyle = isAllyShot ? '#fde047' : '#fca5a5';
          ctx.fillText(`-${s.damage}`, p2.sx, p2.sy - 8 - s.age * 10);
        }
      }
    }
    ctx.restore();
  }

  _drawTank(ctx, tk, sx, sy, palette) {
    const v = tk.vehicle;
    const isSelected = tk.id === this.selectedTankId;
    const isHovered = tk.id === this.hoveredTankId;
    const isGhost = tk.alive && !tk.spotted;

    let fill = tk.isAlly ? palette.ally : palette.enemy;
    if (v.isPlayer) fill = palette.player;
    else if (v.isPlatoon) fill = palette.platoon;
    if (!tk.alive) fill = palette.dead;

    ctx.save();
    ctx.translate(sx, sy);

    // Dead wreck marker
    if (!tk.alive) {
      ctx.globalAlpha = isSelected || isHovered ? 0.85 : 0.42;
      ctx.strokeStyle = tk.isAlly ? palette.ally : palette.enemy;
      ctx.lineWidth = 1.6;
      const r = 4.2;
      ctx.beginPath();
      ctx.moveTo(-r, -r);
      ctx.lineTo(r, r);
      ctx.moveTo(r, -r);
      ctx.lineTo(-r, r);
      ctx.stroke();
      if (isSelected) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, 0, 9, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (isGhost) {
      ctx.globalAlpha = 0.45;
    }

    // Selected or Player ring
    if (isSelected || isHovered) {
      ctx.beginPath();
      ctx.arc(0, 0, 12.5, 0, Math.PI * 2);
      ctx.strokeStyle = isSelected ? '#ffffff' : 'rgba(255,255,255,0.55)';
      ctx.lineWidth = isSelected ? 2 : 1.2;
      ctx.stroke();
    }

    if (v.isPlayer) {
      // Subtle POV directional cone
      const heading = tk.turretYaw ?? tk.yaw ?? 0;
      // WoT yaw: 0 = North (+Z = -Y on canvas), +PI/2 = East (+X)
      const canvasAngle = heading - Math.PI / 2;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 32, canvasAngle - 0.34, canvasAngle + 0.34);
      ctx.closePath();
      ctx.fillStyle = 'rgba(250, 204, 21, 0.18)';
      ctx.fill();
      ctx.restore();
    }

    // Hull direction tick arrow
    if (tk.spotted && Number.isFinite(tk.yaw)) {
      const headingRad = tk.yaw - Math.PI / 2;
      ctx.save();
      ctx.rotate(headingRad);
      ctx.beginPath();
      ctx.moveTo(11, 0);
      ctx.lineTo(6.5, -3);
      ctx.lineTo(6.5, 3);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.restore();
    }

    // Authentic WoT Tank Class Marker (3 mathematically equal parallel diagonal bars for HT, 2 for MT)
    const s = v.isPlayer ? 8.0 : 7.0;
    const borderW = 1.45;
    const cutW = 1.3;
    ctx.save();
    this._traceClassShape(ctx, v.vehicleClass, s);
    ctx.fillStyle = fill;
    ctx.fill();

    if (v.vehicleClass === 'heavyTank') {
      // Exact perpendicular third-width offset accounting for outer border encroachment:
      // c = (s + (cutW - borderW) * SQRT1_2) / 3 -> guarantees all 3 bars have identical pixel width!
      const off = (s + (cutW - borderW) * Math.SQRT1_2) / 3;
      ctx.save();
      this._traceClassShape(ctx, 'heavyTank', s);
      ctx.clip();
      ctx.strokeStyle = '#090d16';
      ctx.lineWidth = cutW;
      ctx.beginPath();
      // Cut 1: x + y = -off
      ctx.moveTo(-s, s - off);
      ctx.lineTo(s - off, -s);
      // Cut 2: x + y = +off
      ctx.moveTo(-s + off, s);
      ctx.lineTo(s, -s + off);
      ctx.stroke();
      ctx.restore();
    } else if (v.vehicleClass === 'mediumTank') {
      // Clip inside diamond and carve 1 diagonal '/' dark gap (2 equal diagonal bars)
      ctx.save();
      this._traceClassShape(ctx, 'mediumTank', s);
      ctx.clip();
      ctx.strokeStyle = '#090d16';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-s, s);
      ctx.lineTo(s, -s);
      ctx.stroke();
      ctx.restore();
    }

    this._traceClassShape(ctx, v.vehicleClass, s);
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 1.45;
    ctx.stroke();
    ctx.restore();

    // Mini HP bar beneath tank icon
    const hpRatio = tk.maxHp > 0 ? Math.max(0, Math.min(1, tk.hp / tk.maxHp)) : 1;
    const barW = 16;
    const barH = 2.4;
    ctx.fillStyle = 'rgba(9, 13, 22, 0.85)';
    ctx.fillRect(-barW / 2, s + 2.2, barW, barH);
    ctx.fillStyle = fill;
    ctx.fillRect(-barW / 2, s + 2.2, barW * hpRatio, barH);

    ctx.restore();
  }

  _drawSmartLabels(ctx, visibleItems, size) {
    const occupied = [];
    // Reserve icon boxes first so labels avoid covering high-priority tank icons
    for (const item of visibleItems) {
      if (!item.state.alive) continue;
      occupied.push({
        x1: item.sx - 7,
        y1: item.sy - 7,
        x2: item.sx + 7,
        y2: item.sy + 9,
        owner: item.id,
      });
    }

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    // Iterate highest priority first (reverse of bottom-up draw order)
    for (let i = visibleItems.length - 1; i >= 0; i--) {
      const { id, sx, sy, state: tk } = visibleItems[i];
      if (!tk.alive) continue;
      const v = tk.vehicle;
      const isPriority =
        v.isPlayer || id === this.selectedTankId || id === this.hoveredTankId;

      if (!tk.spotted && !isPriority && this.zoom < 1.8) continue;

      ctx.font = v.isPlayer || isPriority
        ? '700 9.5px system-ui, sans-serif'
        : '600 8.5px system-ui, sans-serif';

      const label = v.tankName.length > 13 ? v.tankName.slice(0, 12) + '…' : v.tankName;
      const textW = ctx.measureText(label).width;
      const halfW = textW / 2 + 3;
      const cx = Math.max(halfW + 2, Math.min(size - halfW - 2, sx));
      const cy = sy + (v.isPlayer ? 13 : 12);

      const box = { x1: cx - halfW, y1: cy - 1, x2: cx + halfW, y2: cy + 11 };

      // Skip non-priority labels if they collide with an already placed label or another tank's icon
      if (!isPriority) {
        let collides = false;
        for (const occ of occupied) {
          if (occ.owner === id) continue;
          if (
            box.x1 < occ.x2 &&
            box.x2 > occ.x1 &&
            box.y1 < occ.y2 &&
            box.y2 > occ.y1
          ) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
      }

      occupied.push({ ...box, owner: id });
      ctx.fillStyle = 'rgba(9, 13, 22, 0.9)';
      ctx.fillText(label, cx + 0.8, cy + 0.8);
      ctx.fillStyle = v.isPlayer
        ? '#fef08a'
        : id === this.selectedTankId
          ? '#7dd3fc'
          : '#e2e8f0';
      ctx.fillText(label, cx, cy);
    }

    ctx.restore();
  }

  _traceClassShape(ctx, cls, s) {
    ctx.beginPath();
    if (cls === 'SPG') {
      // Square (user-approved)
      ctx.rect(-s * 0.76, -s * 0.76, s * 1.52, s * 1.52);
    } else if (cls === 'AT-SPG') {
      // Authentic WoT TD crisp wide-top inverted triangle
      ctx.moveTo(0, s * 0.98);
      ctx.lineTo(-s * 0.96, -s * 0.74);
      ctx.lineTo(s * 0.96, -s * 0.74);
      ctx.closePath();
    } else {
      // Symmetrical rotated square / diamond (gives equal parallel bars on '/' cuts!)
      ctx.moveTo(0, -s);
      ctx.lineTo(s, 0);
      ctx.lineTo(0, s);
      ctx.lineTo(-s, 0);
      ctx.closePath();
    }
  }
}
