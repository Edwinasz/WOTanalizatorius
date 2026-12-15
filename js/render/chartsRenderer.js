/**
 * Interactive High-DPI Canvas Charts for WoT Replay 2D Analyzer (Phase 4):
 *  1. TeamChartRenderer — Allied vs Enemy HP or Alive Tank curves over time,
 *     advantage shading, synced playhead, hover tooltip, and click/drag seek.
 *  2. TankSparklineRenderer — Individual selected tank HP-over-time sparkline
 *     with hit markers and click-to-seek.
 */

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export class TeamChartRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ onSeek?: (t: number)=>void, onHover?: (info: any)=>void }} callbacks
   */
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    this.battle = null;
    this.currentTime = 0;
    this.mode = 'hp'; // 'hp' | 'alive'
    this.colorblind = false;
    this.hoverTime = null;
    this._isScrubbing = false;

    this.pad = { top: 18, right: 18, bottom: 26, left: 54 };
    this._bindEvents();
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(this.canvas.parentElement || this.canvas);
    this.resize();
  }

  getPalette() {
    if (this.colorblind) {
      return {
        ally: '#38bdf8',
        allyFill: 'rgba(56, 189, 248, 0.16)',
        enemy: '#c084fc',
        enemyFill: 'rgba(192, 132, 252, 0.16)',
        grid: 'rgba(148, 163, 184, 0.12)',
        axis: '#64748b',
        playhead: '#facc15',
      };
    }
    return {
      ally: '#4ade80',
      allyFill: 'rgba(74, 222, 128, 0.15)',
      enemy: '#f87171',
      enemyFill: 'rgba(248, 113, 113, 0.15)',
      grid: 'rgba(148, 163, 184, 0.12)',
      axis: '#64748b',
      playhead: '#facc15',
    };
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssW = Math.round(rect.width);
    this.cssH = Math.round(rect.height);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.cssW * dpr);
    this.canvas.height = Math.round(this.cssH * dpr);
    this.render();
  }

  setBattle(battle) {
    this.battle = battle;
    this.render();
  }

  setMode(mode) {
    this.mode = mode === 'alive' ? 'alive' : 'hp';
    this.render();
  }

  setColorblind(cb) {
    this.colorblind = Boolean(cb);
    this.render();
  }

  setCurrentTime(t) {
    this.currentTime = t;
    this.render();
  }

  _xToTime(clientX) {
    if (!this.battle || !this.cssW) return 0;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const plotW = Math.max(1, this.cssW - this.pad.left - this.pad.right);
    const ratio = Math.max(0, Math.min(1, (x - this.pad.left) / plotW));
    return ratio * this.battle.meta.duration;
  }

  _sampleAt(t) {
    const pts = this.battle?.teamHpTimeline;
    if (!pts || pts.length === 0) return null;
    let best = pts[0];
    let bestDiff = Math.abs(pts[0].t - t);
    for (let i = 1; i < pts.length; i++) {
      const d = Math.abs(pts[i].t - t);
      if (d < bestDiff) {
        bestDiff = d;
        best = pts[i];
      }
    }
    return best;
  }

  _bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.battle) return;
      this._isScrubbing = true;
      this.canvas.setPointerCapture(e.pointerId);
      const t = this._xToTime(e.clientX);
      this.callbacks.onSeek?.(t);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.battle) return;
      const t = this._xToTime(e.clientX);
      this.hoverTime = t;
      if (this._isScrubbing) {
        this.callbacks.onSeek?.(t);
      }
      const sample = this._sampleAt(t);
      this.callbacks.onHover?.(
        sample
          ? { sample, clientX: e.clientX, clientY: e.clientY }
          : null
      );
      this.render();
    });

    this.canvas.addEventListener('pointerup', () => {
      this._isScrubbing = false;
    });

    this.canvas.addEventListener('pointerleave', () => {
      this._isScrubbing = false;
      this.hoverTime = null;
      this.callbacks.onHover?.(null);
      this.render();
    });
  }

  render() {
    if (!this.battle || !this.cssW || !this.cssH) return;
    const pts = this.battle.teamHpTimeline;
    if (!pts || pts.length < 2) return;

    const ctx = this.ctx;
    const W = this.cssW;
    const H = this.cssH;
    const pad = this.pad;
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;
    if (plotW <= 10 || plotH <= 10) return;

    const pal = this.getPalette();
    const duration = Math.max(1, this.battle.meta.duration);

    let maxVal = 15;
    if (this.mode === 'hp') {
      maxVal = Math.max(
        1000,
        pts[0].allyMaxHp || 0,
        pts[0].enemyMaxHp || 0,
        ...pts.map((p) => Math.max(p.allyHp, p.enemyHp))
      );
      // Round up nicely to nearest 5000
      maxVal = Math.ceil(maxVal / 5000) * 5000;
    } else {
      maxVal = Math.max(15, ...pts.map((p) => Math.max(p.allyAlive, p.enemyAlive)));
    }

    const toX = (t) => pad.left + (t / duration) * plotW;
    const toY = (val) => pad.top + plotH - (val / maxVal) * plotH;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // 1. Horizontal grid & Y axis labels
    const yTicks = this.mode === 'hp' ? 4 : 3;
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= yTicks; i++) {
      const val = (maxVal / yTicks) * i;
      const y = toY(val);
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(W - pad.right, y);
      ctx.stroke();

      ctx.fillStyle = pal.axis;
      const lbl =
        this.mode === 'hp'
          ? val >= 1000
            ? `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`
            : String(Math.round(val))
          : String(Math.round(val));
      ctx.fillText(lbl, pad.left - 8, y);
    }

    // 2. Vertical time grid & X axis labels
    const xSteps = Math.min(8, Math.max(4, Math.floor(plotW / 110)));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= xSteps; i++) {
      const t = (duration / xSteps) * i;
      const x = toX(t);
      ctx.strokeStyle = pal.grid;
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, H - pad.bottom);
      ctx.stroke();

      ctx.fillStyle = pal.axis;
      ctx.fillText(formatTime(t), x, H - pad.bottom + 7);
    }

    const getAlly = (p) => (this.mode === 'hp' ? p.allyHp : p.allyAlive);
    const getEnemy = (p) => (this.mode === 'hp' ? p.enemyHp : p.enemyAlive);

    // 3. Soft area fill under curves
    const drawArea = (getter, fillStyle) => {
      ctx.beginPath();
      ctx.moveTo(toX(pts[0].t), H - pad.bottom);
      for (const p of pts) ctx.lineTo(toX(p.t), toY(getter(p)));
      ctx.lineTo(toX(pts[pts.length - 1].t), H - pad.bottom);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
    };
    drawArea(getEnemy, pal.enemyFill);
    drawArea(getAlly, pal.allyFill);

    // 4. Lines (Enemy then Ally on top)
    const drawLine = (getter, strokeStyle) => {
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const x = toX(p.t);
        const y = toY(getter(p));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    };
    drawLine(getEnemy, pal.enemy);
    drawLine(getAlly, pal.ally);

    // 5. Hover vertical guide
    if (this.hoverTime !== null) {
      const hx = toX(this.hoverTime);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, H - pad.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 6. Active synced playhead
    const px = toX(this.currentTime);
    ctx.strokeStyle = pal.playhead;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(px, pad.top - 4);
    ctx.lineTo(px, H - pad.bottom);
    ctx.stroke();

    // Playhead dots on curves
    const curSample = this._sampleAt(this.currentTime);
    if (curSample) {
      const drawDot = (val, color) => {
        ctx.fillStyle = color;
        ctx.strokeStyle = '#0b0f17';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, toY(val), 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      };
      drawDot(getEnemy(curSample), pal.enemy);
      drawDot(getAlly(curSample), pal.ally);
    }

    ctx.restore();
  }
}

export class TankSparklineRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ onSeek?: (t: number)=>void }} callbacks
   */
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;
    this.battle = null;
    this.vehicle = null;
    this.currentTime = 0;
    this.colorblind = false;

    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.battle) return;
      const rect = this.canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      this.callbacks.onSeek?.(ratio * this.battle.meta.duration);
    });
  }

  render(battle, vehicle, currentTime, colorblind = false) {
    this.battle = battle;
    this.vehicle = vehicle;
    this.currentTime = currentTime;
    this.colorblind = colorblind;

    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || !battle || !vehicle) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(rect.width);
    const H = Math.round(rect.height);
    if (this.canvas.width !== Math.round(W * dpr) || this.canvas.height !== Math.round(H * dpr)) {
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const padX = 8;
    const padY = 8;
    const plotW = W - padX * 2;
    const plotH = H - padY * 2;
    const duration = Math.max(1, battle.meta.duration);
    const maxHp = Math.max(1, vehicle.maxHp);

    const isAlly = vehicle.team === (battle.meta.playerTeam || 1);
    const stroke = vehicle.isPlayer
      ? '#facc15'
      : colorblind
        ? isAlly ? '#38bdf8' : '#c084fc'
        : isAlly ? '#4ade80' : '#f87171';

    const toX = (t) => padX + (t / duration) * plotW;
    const toY = (hp) => padY + plotH - (hp / maxHp) * plotH;

    // Step series from hpEvents
    const evs = vehicle.hpEvents?.length
      ? vehicle.hpEvents
      : [{ t: 0, hp: maxHp }];

    ctx.beginPath();
    ctx.moveTo(toX(0), H - padY);
    let lastHp = maxHp;
    for (const ev of evs) {
      const x = toX(ev.t);
      ctx.lineTo(x, toY(lastHp));
      ctx.lineTo(x, toY(ev.hp));
      lastHp = ev.hp;
    }
    ctx.lineTo(toX(duration), toY(lastHp));
    ctx.lineTo(toX(duration), H - padY);
    ctx.closePath();
    ctx.fillStyle = `${stroke}22`;
    ctx.fill();

    ctx.beginPath();
    lastHp = maxHp;
    ctx.moveTo(toX(0), toY(maxHp));
    for (const ev of evs) {
      const x = toX(ev.t);
      ctx.lineTo(x, toY(lastHp));
      ctx.lineTo(x, toY(ev.hp));
      lastHp = ev.hp;
    }
    ctx.lineTo(toX(duration), toY(lastHp));
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Hit markers
    for (let i = 1; i < evs.length; i++) {
      const ev = evs[i];
      ctx.fillStyle = ev.hp === 0 ? '#ef4444' : '#fde047';
      ctx.beginPath();
      ctx.arc(toX(ev.t), toY(ev.hp), 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Playhead
    const px = toX(currentTime);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px, 2);
    ctx.lineTo(px, H - 2);
    ctx.stroke();

    ctx.restore();
  }
}
