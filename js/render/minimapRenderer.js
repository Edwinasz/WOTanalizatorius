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
    if (this.lastState) this.render(this.lastState);
  }

  setOptions(partial) {
    Object.assign(this.options, partial);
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

    // 2. Grid overlay (A-K / 1-0)
    if (this.options.showGrid) {
      this._drawGridOverlay(ctx, size, palette);
    }

    // 3. Base flags & live capture progress rings
    this._drawBases(ctx, state, palette);

    // 4. Shell tracers & hit markers
    if (this.options.showTracers && state.recentShots?.length) {
      this._drawRecentShots(ctx, state, palette);
    }

    // 5. Tanks (dead first, then ghosts, then alive, then selected/player on top)
    this._screenPositions = [];
    const sortedTanks = [...state.tanks].sort((a, b) => {
      const score = (tk) =>
        (tk.id === this.selectedTankId ? 100 : 0) +
        (tk.vehicle.isPlayer ? 50 : 0) +
        (tk.alive ? (tk.spotted ? 20 : 10) : 0);
      return score(a) - score(b);
    });

    for (const tk of sortedTanks) {
      if (!tk.hasPosition || tk.x === null || tk.z === null) continue;
      if (!tk.alive && !this.options.showDead) continue;
      if (tk.alive && !tk.spotted && !this.options.showGhosts) continue;

      const { sx, sy } = this._worldToCanvas(tk.x, tk.z);
      if (sx < -40 || sy < -40 || sx > size + 40 || sy > size + 40) continue;

      this._screenPositions.push({ id: tk.id, sx, sy, state: tk });
      this._drawTank(ctx, tk, sx, sy, palette);
    }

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
    const bases = this.battle.map.bases;
    if (!bases) return;
    const playerTeam = this.battle.meta.playerTeam || 1;

    for (const [teamStr, pos] of Object.entries(bases)) {
      const team = Number(teamStr);
      const isAllyBase = team === playerTeam;
      const color = isAllyBase ? palette.ally : palette.enemy;
      const { sx, sy } = this._worldToCanvas(pos.x, pos.z);
      const capPct = state.baseCap?.[team] || 0;

      ctx.save();
      const radius = 14 * Math.sqrt(this.zoom);

      // Base circle
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.fillStyle = isAllyBase
        ? 'rgba(74, 222, 128, 0.14)'
        : 'rgba(248, 113, 113, 0.14)';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Live capture progress arc
      if (capPct > 0) {
        ctx.beginPath();
        ctx.arc(
          sx,
          sy,
          radius + 4,
          -Math.PI / 2,
          -Math.PI / 2 + (Math.PI * 2 * Math.min(100, capPct)) / 100
        );
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.font = '700 10px ui-monospace, monospace';
        ctx.fillStyle = '#facc15';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`${Math.round(capPct)}%`, sx, sy - radius - 5);
      }

      // Base flag marker
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(team === 1 ? 'I' : 'II', sx, sy);
      ctx.restore();
    }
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

    // Authentic WoT Tank Class Marker
    const s = v.isPlayer ? 7.2 : 6.2;
    ctx.fillStyle = fill;
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 1.6;
    this._traceClassShape(ctx, v.vehicleClass, s);
    ctx.fill();
    ctx.stroke();

    // Inner stripes for Heavy (2 cuts) & Medium (1 cut)
    if (v.vehicleClass === 'heavyTank') {
      ctx.strokeStyle = '#090d16';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-s * 0.55, -s * 0.25);
      ctx.lineTo(s * 0.55, -s * 0.25);
      ctx.moveTo(-s * 0.55, s * 0.25);
      ctx.lineTo(s * 0.55, s * 0.25);
      ctx.stroke();
    } else if (v.vehicleClass === 'mediumTank') {
      ctx.strokeStyle = '#090d16';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-s * 0.65, 0);
      ctx.lineTo(s * 0.65, 0);
      ctx.stroke();
    }

    // Mini HP bar beneath tank icon
    const hpRatio = tk.maxHp > 0 ? Math.max(0, Math.min(1, tk.hp / tk.maxHp)) : 1;
    const barW = 18;
    const barH = 2.6;
    ctx.fillStyle = 'rgba(9, 13, 22, 0.85)';
    ctx.fillRect(-barW / 2, s + 2.5, barW, barH);
    ctx.fillStyle = fill;
    ctx.fillRect(-barW / 2, s + 2.5, barW * hpRatio, barH);

    // Tank short label (clamped inside canvas horizontal edges)
    if (this.options.showLabels && (tk.spotted || isSelected || isHovered || this.zoom >= 1.5)) {
      ctx.font = v.isPlayer
        ? '700 9.5px system-ui, sans-serif'
        : '600 8.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const label = v.tankName.length > 13 ? v.tankName.slice(0, 12) + '…' : v.tankName;
      const halfW = ctx.measureText(label).width / 2 + 4;
      const minDx = halfW - sx;
      const maxDx = this.cssSize - halfW - sx;
      const dx = Math.max(minDx, Math.min(maxDx, 0));
      ctx.fillStyle = 'rgba(9, 13, 22, 0.88)';
      ctx.fillText(label, dx + 0.8, s + 6.8);
      ctx.fillStyle = v.isPlayer ? '#fef08a' : '#e2e8f0';
      ctx.fillText(label, dx, s + 6);
    }

    ctx.restore();
  }

  _traceClassShape(ctx, cls, s) {
    ctx.beginPath();
    if (cls === 'SPG') {
      // Square
      ctx.rect(-s * 0.78, -s * 0.78, s * 1.56, s * 1.56);
    } else if (cls === 'AT-SPG') {
      // Inverted triangle (TD)
      ctx.moveTo(0, s);
      ctx.lineTo(-s * 0.95, -s * 0.82);
      ctx.lineTo(s * 0.95, -s * 0.82);
      ctx.closePath();
    } else {
      // Diamond (LT / MT / HT)
      ctx.moveTo(0, -s);
      ctx.lineTo(s * 0.95, 0);
      ctx.lineTo(0, s);
      ctx.lineTo(-s * 0.95, 0);
      ctx.closePath();
    }
  }
}
