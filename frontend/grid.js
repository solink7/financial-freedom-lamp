/* ============================================
   人生方格 Canvas 引擎 + 仪式音
   [POS] frontend/grid.js — 渲染 / 持续追焦 / 钟磬·冥音合成
   [INPUT] DOM canvas#grid · state { total_cells, lit_count, overflow } · audio (optional)
   [OUTPUT] window.LifeGrid · window.Starfield · window.RitualAudio
   [PROTOCOL] 修改动画规格先改 设计方案.md §5.4
   ============================================ */

(() => {
  'use strict';

  // ---------- 色板（与 CSS tokens 对齐） ----------
  const C = {
    bg:        '#0a0a12',
    past:      '#16161e',  // 已度过 · 纯过去（无记账覆盖）
    tracked:   '#2c2418',  // 已度过且已纳入记账 · 暖灰金
    unlit:     '#2a2a3a',
    unlitDim:  '#1f1f2c',
    asset:     '#9cc3ff',  // 起始资产带来的自由 · 月光银蓝
    assetSoft: '#c0d8ff',  // 资产 highlight
    gold:      '#ffd166',  // 净储蓄带来的自由 · 金色
    goldWarm:  '#ff8b3d',
    goldBloom: '#fff4d6',
    ember:     '#ff5e3a',
    ash:       '#5a4030',
  };

  // ---------- 工具 ----------
  const easeOutQuart = t => 1 - Math.pow(1 - t, 4);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hexToRgb = h => { const n = parseInt(h.slice(1), 16); return [(n>>16)&255,(n>>8)&255,n&255]; };
  const RGB = {
    unlit: hexToRgb(C.unlit), gold: hexToRgb(C.gold),
    goldBloom: hexToRgb(C.goldBloom), ember: hexToRgb(C.ember), ash: hexToRgb(C.ash),
  };
  // 颜色按数组返回 · 便于多次混合
  const mixArr = (a, b, t) => [
    Math.round(lerp(a[0], b[0], t)),
    Math.round(lerp(a[1], b[1], t)),
    Math.round(lerp(a[2], b[2], t)),
  ];
  const toRgb = a => `rgb(${a[0]},${a[1]},${a[2]})`;

  // ---------- 仪式节奏（再次放慢 · 克制 · 同步）----------
  const IGNITE_MS = 2000;        // 单格点亮完整时长
  const EXTINGUISH_MS = 2600;    // 单格熄灭完整时长
  const FOLLOW_RATE = 8.0;       // camera 追焦阻尼速率（1/秒）· 越大越紧 · 高速避免格子超过 camera
  const CAMERA_SETTLE_MS = 1100; // 收尾归位等待时长

  // 星辰化过渡时序
  const STAR_BLOOM_MS = 1800;
  const STAR_DISSOLVE_MS = 4000;
  const STAR_SETTLE_MS = 1000;
  const STAR_TRANSITION_MS = STAR_BLOOM_MS + STAR_DISSOLVE_MS + STAR_SETTLE_MS;
  const STAR_EXIT_MS = 3000;

  // 每格之间的触发间隔（鼓点感）
  const intervalFor = (delta) => {
    if (delta <= 3)   return 780;
    if (delta <= 8)   return 540;
    if (delta <= 20)  return 340;
    if (delta <= 60)  return 180;
    if (delta <= 200) return 78;
    if (delta <= 800) return 26;
    return 10;
  };

  // 单格音量（自适应 · 大 delta 时降低避免叠加爆音）
  const audioVolumePer = (delta) => {
    if (delta <= 3)   return 0.34;
    if (delta <= 10)  return 0.24;
    if (delta <= 30)  return 0.15;
    if (delta <= 100) return 0.085;
    if (delta <= 400) return 0.045;
    return 0.025;
  };

  // 缩放档位 · delta 越大用稍低 scale 留出周边视野
  const pickScale = (delta) => {
    if (delta >= 500) return 3.6;
    if (delta >= 100) return 5;
    if (delta >= 30)  return 7;
    if (delta >= 10)  return 8.5;
    return 10;
  };

  // ---------- 单格微动画 · 三轴共用同一 envelope · 同步绽放与收敛 ----------
  // envelope: attack 0.10 短脉冲 → release 0.90 慢回落 · color / halo / scale 同步
  const envelope = (t, attack, releaseExp) => {
    if (t >= 1) return 0;
    if (t < attack) return easeOutQuart(t / attack);
    return Math.pow(1 - (t - attack) / (1 - attack), releaseExp);
  };

  // ignite: 颜色单调 unlit→gold（不回退）· halo / scale 走 envelope 脉冲
  // 关键修复：颜色路径不再绑定 envelope，避免 release 期格子退回暗色造成"重复点亮"错觉
  const igniteFrame = (t) => {
    if (t >= 1) return { color: C.gold, halo: 0.08, scale: 1.0 };
    const env = envelope(t, 0.10, 1.4);
    // 颜色：22% 时间内单调 ramp 到 gold，之后稳态保持
    // ⚠ clamp 必须在 easing 输入端 · easeOutQuart 对 x>1 返回负值，会导致 RGB 跑黑
    const colorT = easeOutQuart(Math.min(1, t / 0.22));
    let c = mixArr(RGB.unlit, RGB.gold, colorT);
    // peak 时叠少量 bloom highlight（脉冲 · 不影响基色）
    c = mixArr(c, RGB.goldBloom, env * env * 0.45);
    return { color: toRgb(c), halo: env * 0.48, scale: 1 + env * 0.16 };
  };

  // extinguish: 金→暗金褐→灰烬→暗 · 全程暖色暗化 · 不引入红色警示
  // 调性：失去 = 平静的黯淡，不是报警
  const extinguishFrame = (t) => {
    if (t >= 1) return { color: C.unlit, halo: 0, scale: 1 };
    const env = envelope(t, 0.18, 1.4);
    // 颜色单调下降：65% 时间内从 gold linear 过渡到 ash，末段 ash→unlit
    let c;
    if (t < 0.65) {
      c = mixArr(RGB.gold, RGB.ash, t / 0.65); // linear · 避免快速跳变
    } else {
      c = mixArr(RGB.ash, RGB.unlit, easeOutQuart((t - 0.65) / 0.35));
    }
    return { color: toRgb(c), halo: env * 0.30, scale: 1 + env * 0.10 };
  };

  // ============================================
  // RitualAudio · Web Audio 合成
  //   ignite: inharmonic 钟磬般高频和谐衰减
  //   extinguish: 低频冥音 · 长 decay
  // ============================================
  class RitualAudio {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.muted = false;
    }
    ensure() {
      if (!this.ctx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        this.ctx = new Ctx();
        this.master = this.ctx.createGain();
        this.master.gain.value = 1.0;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    }
    setMuted(m) { this.muted = !!m; }

    /** 钟磬：基频 + 非整数比 partials · exponential decay */
    ignite(volume = 0.18) {
      if (this.muted) return;
      const ctx = this.ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      const base = 880 * (1 + (Math.random() - 0.5) * 0.04);
      const partials = [
        { r: 1.00, g: 1.00, d: 1.6 },
        { r: 2.76, g: 0.50, d: 1.0 },
        { r: 5.40, g: 0.22, d: 0.6 },
        { r: 8.93, g: 0.10, d: 0.32 },
      ];
      for (const p of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = base * p.r;
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(volume * p.g, now + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.00012, now + p.d);
        osc.connect(gain).connect(this.master);
        osc.start(now);
        osc.stop(now + p.d + 0.05);
      }
    }

    /** 彩蛋大和弦：C5 E5 G5 C6 同步起，每音叠加 inharmonic partials，4.5 秒长 sustain */
    celebrateChord(volume = 0.32) {
      if (this.muted) return;
      const ctx = this.ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      // 大三和弦：C5 + E5 + G5 + C6（C major）
      const notes = [523.25, 659.25, 783.99, 1046.5];
      const partials = [
        { r: 1.00, g: 0.40, d: 4.8 },
        { r: 2.00, g: 0.22, d: 3.2 },
        { r: 3.01, g: 0.12, d: 2.0 },
        { r: 5.40, g: 0.06, d: 1.2 },
      ];
      for (const base of notes) {
        for (const p of partials) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = base * p.r;
          gain.gain.setValueAtTime(0, now);
          gain.gain.linearRampToValueAtTime(volume * p.g, now + 0.10);
          gain.gain.exponentialRampToValueAtTime(0.00012, now + p.d);
          osc.connect(gain).connect(this.master);
          osc.start(now);
          osc.stop(now + p.d + 0.05);
        }
      }
      // 紧随而至的低频锚铃 · C3 给整体提供厚重的"地基"
      const bell = ctx.createOscillator();
      const bellGain = ctx.createGain();
      bell.type = 'triangle';
      bell.frequency.value = 130.81;
      bellGain.gain.setValueAtTime(0, now);
      bellGain.gain.linearRampToValueAtTime(volume * 0.55, now + 0.12);
      bellGain.gain.exponentialRampToValueAtTime(0.0001, now + 5.0);
      bell.connect(bellGain).connect(this.master);
      bell.start(now);
      bell.stop(now + 5.1);
    }

    /** 里程碑钟：C5→G5 两音上行 · 比 celebrateChord 轻 · 比单格 ignite 重 */
    milestoneChime(volume = 0.20) {
      if (this.muted) return;
      const ctx = this.ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      const notes = [
        { freq: 523.25, start: 0 },
        { freq: 783.99, start: 0.15 },
      ];
      const partials = [
        { r: 1.00, g: 1.00, d: 1.6 },
        { r: 2.76, g: 0.40, d: 1.0 },
        { r: 5.40, g: 0.15, d: 0.6 },
      ];
      for (const note of notes) {
        for (const p of partials) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = note.freq * p.r;
          const t = now + note.start;
          gain.gain.setValueAtTime(0, t);
          gain.gain.linearRampToValueAtTime(volume * p.g, t + 0.008);
          gain.gain.exponentialRampToValueAtTime(0.00012, t + p.d);
          osc.connect(gain).connect(this.master);
          osc.start(t);
          osc.stop(t + p.d + 0.05);
        }
      }
    }

    /** 阶段目标庆祝琶音：C5→E5→G5→C6 上行竖琴式 + shimmer */
    waypointCelebration(volume = 0.22) {
      if (this.muted) return;
      const ctx = this.ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      const notes = [
        { freq: 523.25, start: 0 },
        { freq: 659.25, start: 0.12 },
        { freq: 783.99, start: 0.24 },
        { freq: 1046.5, start: 0.38 },
      ];
      const partials = [
        { r: 1.00, g: 1.00, d: 1.4 },
        { r: 2.00, g: 0.30, d: 0.9 },
        { r: 3.01, g: 0.12, d: 0.5 },
      ];
      for (const note of notes) {
        for (const p of partials) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = note.freq * p.r;
          const t = now + note.start;
          gain.gain.setValueAtTime(0, t);
          gain.gain.linearRampToValueAtTime(volume * p.g, t + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.00012, t + p.d);
          osc.connect(gain).connect(this.master);
          osc.start(t);
          osc.stop(t + p.d + 0.05);
        }
      }
      const shim = ctx.createOscillator();
      const shimG = ctx.createGain();
      shim.type = 'sine';
      shim.frequency.value = 4186;
      const st = now + 0.5;
      shimG.gain.setValueAtTime(0, st);
      shimG.gain.linearRampToValueAtTime(volume * 0.05, st + 0.01);
      shimG.gain.exponentialRampToValueAtTime(0.0001, st + 0.35);
      shim.connect(shimG).connect(this.master);
      shim.start(st);
      shim.stop(st + 0.4);
    }

    /** 冥音：低频 + 八度低 + 不和谐 1.59 倍 · 厚重温和 */
    extinguish(volume = 0.20) {
      if (this.muted) return;
      const ctx = this.ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      const base = 220 * (1 + (Math.random() - 0.5) * 0.05);
      // 主基音用 triangle 增加质感，余 sine
      const partials = [
        { r: 1.00,  g: 1.00, d: 1.4, t: 'triangle' },
        { r: 0.50,  g: 0.55, d: 1.8, t: 'sine' },
        { r: 1.59,  g: 0.35, d: 0.9, t: 'sine' },
      ];
      for (const p of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = p.t;
        osc.frequency.value = base * p.r;
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(volume * p.g, now + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.00012, now + p.d);
        osc.connect(gain).connect(this.master);
        osc.start(now);
        osc.stop(now + p.d + 0.05);
      }
    }
  }
  window.RitualAudio = RitualAudio;

  // ============================================
  // LifeGrid 主类
  // ============================================
  class LifeGrid {
    constructor(canvas, audio = null) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.audio = audio;
      this.totalCells = 0;
      this.futureCells = 0;
      this.pastCells = 0;       // 已度过天数（show_past 关闭时为 0）
      this.trackedPastCells = 0;// past 段中"已纳入记账"的尾部
      this.litCount = 0;        // 未来格中已点亮总数 = assetLit + incomeLit
      this.assetLit = 0;        // 起始资产带来的自由格数（在 income 之前）
      this.incomeLit = 0;       // 净储蓄带来的自由格数
      this.overflow = 0;
      this.cols = 1;
      this.rows = 0;
      this.cellSize = 4;
      this.gap = 0;
      this.padding = 18;
      this.grid = { w: 0, h: 0, x: 0, y: 0 };
      this.camera       = { scale: 1, tx: 0, ty: 0 };
      this.cameraTarget = { scale: 1, tx: 0, ty: 0 };
      this.lastTick = performance.now();
      this.animations = new Map();
      this.rafId = null;
      this.needsRedraw = true;
      this.bound = false;
      this.paused = false;       // 彩蛋期间暂停渲染 · 释放主线程
      // skip 动画
      this._skipGen = 0;
      this._targetLitCount = 0;
      this._skipAnim = null;     // { t0, dur } 正在播放的收束动画
      this._skipResolve = null;
      // 星辰模式
      this.starMode = false;
      this.starTransition = null;
      this.stars = [];
      this.onStarSettled = null;
      // 星辰旋转 + 拖拽
      this.starRotation = 0;
      this.starRotX = 0;
      this.starRotY = 0;
      this.starRotationSpeed = 0.00018;
      this.isDragging = false;
      this.dragStartX = 0;
      this.dragStartY = 0;
      this.dragStartRotX = 0;
      this.dragStartRotY = 0;
      // 里程碑
      this.milestones = [];
      this._milestonePulse = null; // { t0, dur, cx, cy } 跨越脉冲动画
      this.customWaypoints = [];
      this._waypointShockwave = null;  // { t0, dur, cx, cy }
      this._waypointParticles = [];    // [{ x, y, vx, vy, size, color, life, maxLife }]
      this._litFlash = null;           // { t0, dur }
      this._lightSweep = null;         // { t0, dur }
    }

    pause()  { this.paused = true; }
    resume() { this.paused = false; this.needsRedraw = true; this.lastTick = performance.now(); }

    mount() {
      if (this.bound) return;
      this.bound = true;
      window.addEventListener('resize', () => this.resize());
      // 星辰模式拖拽
      this.canvas.addEventListener('mousedown', e => this._onStarMouseDown(e));
      this.canvas.addEventListener('mousemove', e => this._onStarMouseMove(e));
      this.canvas.addEventListener('mouseup', () => this._onStarMouseUp());
      this.canvas.addEventListener('mouseleave', () => this._onStarMouseUp());
      this.resize();
      this.loop();
    }

    setData({ total_cells, lit_count, overflow, past_cells, future_cells, asset_lit, income_lit, tracked_past_cells }) {
      this.totalCells = total_cells || 0;
      this.pastCells = past_cells || 0;
      this.trackedPastCells = Math.min(tracked_past_cells || 0, this.pastCells);
      this.futureCells = future_cells || this.totalCells;
      this.assetLit = Math.min(asset_lit || 0, this.futureCells);
      this.incomeLit = Math.min(income_lit || 0, Math.max(0, this.futureCells - this.assetLit));
      this.litCount = Math.min(lit_count || 0, this.futureCells);
      this.overflow = overflow || 0;
      this.relayout();
      this._computeMilestones();
      this.needsRedraw = true;
      if (this.starMode && this.litCount < this.futureCells) {
        this.exitStarMode();
      }
    }

    setWaypoints(wps) {
      this.customWaypoints = wps || [];
      this._computeMilestones();
      this.needsRedraw = true;
    }

    _computeMilestones() {
      const future = this.futureCells;
      const past = this.pastCells;
      const lit = this.litCount;
      if (future < 20) { this.milestones = []; return; }
      const pcts = [0.10, 0.25, 0.50, 0.75, 1.00];
      const fixed = pcts.map(p => {
        const fi = Math.floor(future * p);
        return { pct: p, label: Math.round(p * 100) + '%', realIdx: past + fi, futureIdx: fi, reached: lit >= fi, custom: false };
      });
      const custom = (this.customWaypoints || []).map(wp => {
        let fi;
        if (wp.target_type === 'percent') {
          fi = Math.floor(future * wp.target_value / 100);
        } else if (wp.target_type === 'days') {
          fi = Math.min(Math.floor(wp.target_value), future);
        } else {
          return null;
        }
        if (fi < 0 || fi >= future) return null;
        return {
          pct: fi / future,
          label: wp.title,
          realIdx: past + fi,
          futureIdx: fi,
          reached: !!wp.achieved,
          custom: true,
        };
      }).filter(Boolean);
      this.milestones = [...fixed, ...custom].sort((a, b) => a.futureIdx - b.futureIdx);
    }

    resize() {
      const rect = this.canvas.parentElement.getBoundingClientRect();
      this.canvas.width  = Math.floor(rect.width  * this.dpr);
      this.canvas.height = Math.floor(rect.height * this.dpr);
      this.canvas.style.width  = rect.width  + 'px';
      this.canvas.style.height = rect.height + 'px';
      this.cssW = rect.width;
      this.cssH = rect.height;
      this.relayout();
      this.needsRedraw = true;
    }

    /** 填满式自适应：搜索能容纳全部格子的最大单格尺寸（0.5px 精度，最低 2.5px） */
    relayout() {
      if (!this.totalCells || !this.cssW) return;
      const padding = this.padding;
      const W = Math.max(40, this.cssW - padding * 2);
      const H = Math.max(40, this.cssH - padding * 2);
      const N = this.totalCells;
      let best = { cell: 2.5, cols: 1, rows: N, gap: 0 };
      for (let si = 80; si >= 5; si--) {
        const s = si / 2;
        const gap = s >= 3 ? 1 : 0;
        const cols = Math.floor((W + gap) / (s + gap));
        if (cols < 1) continue;
        const rows = Math.ceil(N / cols);
        const totalH = rows * s + Math.max(0, rows - 1) * gap;
        if (totalH <= H) { best = { cell: s, cols, rows, gap }; break; }
      }
      this.cellSize = best.cell;
      this.cols = best.cols;
      this.rows = best.rows;
      this.gap  = best.gap;
      const gridW = best.cols * best.cell + (best.cols - 1) * best.gap;
      const gridH = best.rows * best.cell + (best.rows - 1) * best.gap;
      this.grid = { w: gridW, h: gridH, x: (this.cssW - gridW) / 2, y: (this.cssH - gridH) / 2 };
    }

    cellRect(idx) {
      const col = idx % this.cols;
      const row = (idx / this.cols) | 0;
      const x = this.grid.x + col * (this.cellSize + this.gap);
      const y = this.grid.y + row * (this.cellSize + this.gap);
      return { x, y, w: this.cellSize, h: this.cellSize };
    }

    /** 根据 litCount 和 assetLit 上限，自洽 incomeLit · 用于动画推进时保持 drawGrid 分段正确 */
    _syncLitSegments() {
      if (this.litCount <= this.assetLit) {
        // litCount 已收缩到 asset 段内 · asset 缩短
        this.assetLit = this.litCount;
        this.incomeLit = 0;
      } else {
        this.incomeLit = this.litCount - this.assetLit;
      }
    }
    cellCenter(idx) {
      const r = this.cellRect(idx);
      return { cx: r.x + r.w / 2, cy: r.y + r.h / 2 };
    }

    // ---------- camera 追焦 ----------
    setCameraToCell(idx, scale) {
      const { cx, cy } = this.cellCenter(idx);
      const centerX = this.cssW / 2;
      const centerY = this.cssH / 2;
      this.cameraTarget = { scale, tx: scale * (centerX - cx), ty: scale * (centerY - cy) };
    }
    resetCamera() { this.cameraTarget = { scale: 1, tx: 0, ty: 0 }; }
    cameraConverged() {
      return Math.abs(this.camera.scale - this.cameraTarget.scale) < 0.003
          && Math.abs(this.camera.tx    - this.cameraTarget.tx)    < 0.4
          && Math.abs(this.camera.ty    - this.cameraTarget.ty)    < 0.4;
    }

    // ---------- skip: 可中断等待 + 收束动画 ----------
    /** 可中断的 sleep · gen 变化时立即 resolve */
    _sleep(ms, gen) {
      return new Promise(resolve => {
        const start = performance.now();
        const check = () => {
          if (this._skipGen !== gen || performance.now() - start >= ms) { resolve(); return; }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
    }

    /** 跳过当前动画 · 启动收束特效 · 返回 promise（收束完成后 resolve） */
    skip() {
      if (this._skipAnim) return Promise.resolve(); // 已在跳过中，幂等
      this._skipGen++;
      this.animations.clear();
      this.litCount = this._targetLitCount;
      this._syncLitSegments();
      this.resetCamera();
      this._skipAnim = { t0: performance.now(), dur: 1500 };
      this.needsRedraw = true;
      return new Promise(resolve => { this._skipResolve = resolve; });
    }

    /** 收束动画渲染 · 在方格之上叠加 canvas 特效 */
    drawSkipEffect(ctx) {
      const a = this._skipAnim;
      if (!a) return;
      const t = Math.min(1, (performance.now() - a.t0) / a.dur);

      // — 波纹环：从中心向外扩散 —
      const cx = this.cssW / 2, cy = this.cssH / 2;
      const maxR = Math.hypot(cx, cy);
      const ringR = maxR * easeOutQuart(t);
      const ringWidth = 40 + 60 * (1 - t);
      const ringAlpha = 0.45 * (1 - t * t);
      if (ringAlpha > 0.01) {
        const g = ctx.createRadialGradient(cx, cy, Math.max(0, ringR - ringWidth), cx, cy, ringR);
        g.addColorStop(0, `rgba(255, 209, 102, 0)`);
        g.addColorStop(0.5, `rgba(255, 244, 214, ${ringAlpha})`);
        g.addColorStop(1, `rgba(255, 209, 102, 0)`);
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, this.cssW, this.cssH);
        ctx.globalCompositeOperation = 'source-over';
      }

      // — 全局金光脉冲：先亮后暗 —
      const pulseT = t < 0.35 ? easeOutQuart(t / 0.35) : 1 - easeOutQuart((t - 0.35) / 0.65);
      const pulseAlpha = 0.18 * pulseT;
      if (pulseAlpha > 0.005) {
        const pg = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxR * 0.7);
        pg.addColorStop(0, `rgba(255, 244, 214, ${pulseAlpha})`);
        pg.addColorStop(0.6, `rgba(255, 209, 102, ${pulseAlpha * 0.4})`);
        pg.addColorStop(1, `rgba(255, 139, 61, 0)`);
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = pg;
        ctx.fillRect(0, 0, this.cssW, this.cssH);
        ctx.globalCompositeOperation = 'source-over';
      }

      // — 收束完成 —
      if (t >= 1) {
        this._skipAnim = null;
        if (this._skipResolve) { this._skipResolve(); this._skipResolve = null; }
      } else {
        this.needsRedraw = true;
      }
    }

    /** 里程碑跨越脉冲 · 从格子中心扩散的金环 */
    drawMilestonePulse(ctx) {
      const p = this._milestonePulse;
      if (!p) return;
      const t = Math.min(1, (performance.now() - p.t0) / p.dur);

      // 格子中心经 camera 变换后的屏幕坐标
      const { scale, tx, ty } = this.camera;
      const screenCX = this.cssW / 2;
      const screenCY = this.cssH / 2;
      const cx = screenCX + (p.cx - screenCX) * scale + tx;
      const cy = screenCY + (p.cy - screenCY) * scale + ty;

      const maxR = 180;
      const ringR = maxR * easeOutQuart(t);
      const ringWidth = 20 + 30 * (1 - t);
      const alpha = 0.35 * (1 - t * t);

      if (alpha > 0.01) {
        const g = ctx.createRadialGradient(cx, cy, Math.max(0, ringR - ringWidth), cx, cy, ringR);
        g.addColorStop(0, 'rgba(255, 209, 102, 0)');
        g.addColorStop(0.5, `rgba(255, 244, 214, ${alpha})`);
        g.addColorStop(1, 'rgba(255, 209, 102, 0)');
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = g;
        ctx.fillRect(cx - ringR, cy - ringR, ringR * 2, ringR * 2);
        ctx.globalCompositeOperation = 'source-over';
      }

      if (t >= 1) {
        this._milestonePulse = null;
      } else {
        this.needsRedraw = true;
      }
    }

    // ---------- 阶段目标庆祝特效 ----------

    triggerWaypointCelebration(cx, cy) {
      this._waypointShockwave = { t0: performance.now(), dur: 2200, cx, cy };
      this._litFlash = { t0: performance.now(), dur: 800 };
      this._lightSweep = { t0: performance.now(), dur: 1200 };
      this.burstParticles(cx, cy, 40);
      this.needsRedraw = true;
    }

    burstParticles(cx, cy, count) {
      const colors = ['#ffd166', '#ff8b3d', '#fff4d6', '#ffb347'];
      const { scale, tx, ty } = this.camera;
      const screenCX = this.cssW / 2;
      const screenCY = this.cssH / 2;
      const sx = screenCX + (cx - screenCX) * scale + tx;
      const sy = screenCY + (cy - screenCY) * scale + ty;
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 80 + Math.random() * 220;
        this._waypointParticles.push({
          x: sx, y: sy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 60,
          size: 2 + Math.random() * 3,
          color: colors[i % colors.length],
          life: 1.2 + Math.random() * 0.8,
          maxLife: 1.2 + Math.random() * 0.8,
        });
      }
    }

    drawWaypointShockwave(ctx) {
      const sw = this._waypointShockwave;
      if (!sw) return;
      const elapsed = performance.now() - sw.t0;
      const { scale, tx, ty } = this.camera;
      const screenCX = this.cssW / 2;
      const screenCY = this.cssH / 2;
      const cx = screenCX + (sw.cx - screenCX) * scale + tx;
      const cy = screenCY + (sw.cy - screenCY) * scale + ty;
      const maxR = 280;
      const ringColors = ['#ffd166', '#fff4d6', '#ffd166'];
      const delays = [0, 200, 400];

      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i++) {
        const ringT = Math.min(1, Math.max(0, (elapsed - delays[i]) / (sw.dur - delays[i])));
        if (ringT <= 0) continue;
        const ringR = maxR * easeOutQuart(ringT);
        const ringWidth = 25 - 17 * ringT;
        const alpha = 0.45 * (1 - ringT * ringT);
        if (alpha < 0.01) continue;
        const c = ringColors[i];
        const rgb = hexToRgb(c);
        const g = ctx.createRadialGradient(cx, cy, Math.max(0, ringR - ringWidth), cx, cy, ringR);
        g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]}, 0)`);
        g.addColorStop(0.5, `rgba(${rgb[0]},${rgb[1]},${rgb[2]}, ${alpha})`);
        g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]}, 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(cx - ringR, cy - ringR, ringR * 2, ringR * 2);
      }
      ctx.globalCompositeOperation = 'source-over';

      if (elapsed >= sw.dur) {
        this._waypointShockwave = null;
      } else {
        this.needsRedraw = true;
      }
    }

    drawWaypointParticles(ctx) {
      const ps = this._waypointParticles;
      if (!ps || !ps.length) return;
      const dt = this._dt || 0.016;
      ctx.globalCompositeOperation = 'lighter';
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i];
        p.life -= dt;
        if (p.life <= 0) { ps.splice(i, 1); continue; }
        p.vy += 120 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const lifeRatio = p.life / p.maxLife;
        const alpha = lifeRatio * 0.85;
        const size = p.size * (0.3 + 0.7 * lifeRatio);
        const rgb = hexToRgb(p.color);
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
        ctx.fill();
        if (lifeRatio > 0.3) {
          const trailAlpha = alpha * 0.3;
          ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${trailAlpha})`;
          ctx.beginPath();
          ctx.arc(p.x - p.vx * dt * 0.5, p.y - p.vy * dt * 0.5, size * 0.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      if (ps.length > 0) this.needsRedraw = true;
    }

    drawLightSweep(ctx) {
      const ls = this._lightSweep;
      if (!ls) return;
      const t = Math.min(1, (performance.now() - ls.t0) / ls.dur);
      if (t >= 1) { this._lightSweep = null; return; }
      const gx = this.grid.x;
      const gw = this.grid.w;
      const gy = this.grid.y;
      const gh = this.grid.h;
      if (!gw || !gh) return;
      const bandW = gw * 0.08;
      const sweepX = gx + (gw + bandW * 2) * easeOutQuart(t) - bandW;
      const alpha = 0.25 * (t < 0.5 ? t * 2 : 2 - t * 2);
      if (alpha < 0.005) return;
      const g = ctx.createLinearGradient(sweepX - bandW, 0, sweepX + bandW, 0);
      g.addColorStop(0, 'rgba(255, 209, 102, 0)');
      g.addColorStop(0.5, `rgba(255, 244, 214, ${alpha})`);
      g.addColorStop(1, 'rgba(255, 209, 102, 0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.fillRect(sweepX - bandW, gy - 8, bandW * 2, gh + 16);
      ctx.globalCompositeOperation = 'source-over';
      this.needsRedraw = true;
    }

    // ---------- 主循环 ----------
    loop() {
      const tick = (now) => {
        if (this.paused) { this.rafId = requestAnimationFrame(tick); return; }
        const dt = Math.min(0.05, (now - this.lastTick) / 1000);
        this.lastTick = now;
        const k = 1 - Math.exp(-FOLLOW_RATE * dt);
        this.camera.scale = lerp(this.camera.scale, this.cameraTarget.scale, k);
        this.camera.tx    = lerp(this.camera.tx,    this.cameraTarget.tx,    k);
        this.camera.ty    = lerp(this.camera.ty,    this.cameraTarget.ty,    k);

        const moving = !this.cameraConverged();
        // today 呼吸需要持续重绘
        const breathing = this.totalCells > 0 && this.pastCells < this.totalCells;
        const skipping = !!this._skipAnim;
        const pulsing = !!this._milestonePulse;
        const wpCeleb = !!this._waypointShockwave || !!this._waypointParticles?.length || !!this._litFlash || !!this._lightSweep;
        if (this.animations.size > 0 || this.needsRedraw || moving || breathing || skipping || pulsing || wpCeleb || this.starMode) {
          this._dt = dt;
          this.draw();
          this.needsRedraw = false;
        }

        // 在动画 dur 完成的瞬间把状态注入 litCount + 同步两段（asset / income）
        const past = this.pastCells;
        for (const [idx, a] of this.animations) {
          if (now - a.t0 >= a.dur) {
            const rel = idx - past;
            if (a.type === 'ignite')          this.litCount = Math.max(this.litCount, rel + 1);
            else if (a.type === 'extinguish') this.litCount = Math.min(this.litCount, rel);
            this._syncLitSegments();
            this.animations.delete(idx);
          }
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    // ---------- 绘制 ----------
    draw() {
      const { ctx, dpr } = this;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#06060c';
      ctx.fillRect(0, 0, this.cssW, this.cssH);

      const { scale, tx, ty } = this.camera;
      const cx = this.cssW / 2;
      const cy = this.cssH / 2;
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (cx - cx * scale + tx), dpr * (cy - cy * scale + ty));

      if (this.starMode) {
        const trans = this.starTransition;
        const now = performance.now();
        const isEntering = trans && trans.phase !== 'exit';

        let phase = 'normal';
        let phaseT = 0;
        if (isEntering) {
          const elapsed = now - trans.t0;
          if (elapsed < STAR_BLOOM_MS) {
            phase = 'bloom';
            phaseT = elapsed / STAR_BLOOM_MS;
          } else if (elapsed < STAR_BLOOM_MS + STAR_DISSOLVE_MS) {
            phase = 'dissolve';
            phaseT = easeOutQuart((elapsed - STAR_BLOOM_MS) / STAR_DISSOLVE_MS);
          } else if (elapsed < trans.dur) {
            phase = 'settle';
            phaseT = (elapsed - STAR_BLOOM_MS - STAR_DISSOLVE_MS) / STAR_SETTLE_MS;
          } else {
            this.starTransition = null;
          }
        }

        if (phase === 'bloom') {
          this.drawGrid(ctx);
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = phaseT * 0.5;
          this.drawGrid(ctx);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'source-over';
        } else if (phase === 'dissolve') {
          this._drawMorphDissolve(ctx, phaseT);
          this._drawStars(ctx, this._dt || 0.016, phase, phaseT);
        } else {
          this._drawStars(ctx, this._dt || 0.016, phase, phaseT);
        }
      } else {
        this.drawGrid(ctx);
        this.drawMilestones(ctx);
        this.drawAnimating(ctx);
        this.drawToday(ctx); // today 高亮恒在最上层
      }

      // 收束特效 · 屏幕空间叠加
      if (this._skipAnim) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.drawSkipEffect(ctx);
      }

      // 里程碑跨越脉冲 · 屏幕空间叠加
      if (this._milestonePulse) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.drawMilestonePulse(ctx);
      }

      // 阶段目标庆祝 · 世界空间（光束扫描）
      if (this._lightSweep) {
        this.drawLightSweep(ctx);
      }

      // 阶段目标庆祝 · 屏幕空间叠加
      if (this._waypointShockwave) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.drawWaypointShockwave(ctx);
      }
      if (this._waypointParticles?.length) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.drawWaypointParticles(ctx);
      }
    }

    drawGrid(ctx) {
      const total = this.totalCells;
      if (!total) return;
      const cell = this.cellSize;
      const step = cell + this.gap;
      const past = this.pastCells;
      const tracked = this.trackedPastCells;
      const trackedStart = Math.max(0, past - tracked);
      const assetEnd = past + this.assetLit;
      const incomeEnd = assetEnd + this.incomeLit;
      const animating = this.animations;

      // ① 纯过去（无记账） · idx [0, trackedStart)
      if (trackedStart > 0) {
        this._fillRange(ctx, C.past, 0, trackedStart, step, cell, animating);
      }
      // ② 已记账的过去 · idx [trackedStart, past)
      if (tracked > 0) {
        this._fillRange(ctx, C.tracked, trackedStart, past, step, cell, animating);
      }
      // ③ 起始资产自由（月光银蓝） · idx [past, assetEnd)
      if (this.assetLit > 0) {
        this._fillRange(ctx, C.asset, past, assetEnd, step, cell, animating);
      }
      // ④ 净储蓄自由（金色） · idx [assetEnd, incomeEnd)
      if (this.incomeLit > 0) {
        this._fillRange(ctx, C.gold, assetEnd, incomeEnd, step, cell, animating);
      }
      // ⑤ 未点亮未来 · idx [incomeEnd, total)
      this._fillRange(ctx, C.unlit, incomeEnd, total, step, cell, animating);

      // 已点亮区域全局柔光（远景）
      const lit = this.litCount;
      if (lit > 0 && this.camera.scale < 2.0 && incomeEnd > past) {
        const last = this.cellRect(Math.min(incomeEnd - 1, total - 1));
        const first = this.cellRect(past);
        const g = ctx.createLinearGradient(0, first.y, 0, last.y + last.h);
        g.addColorStop(0, 'rgba(255, 209, 102, 0.04)');
        g.addColorStop(1, 'rgba(255, 209, 102, 0.0)');
        ctx.fillStyle = g;
        ctx.fillRect(first.x - 8, first.y - 8, this.grid.w + 16, (last.y + last.h) - first.y + 16);
      }

      // 阶段目标庆祝 · 已点亮区域闪烁
      if (this._litFlash && lit > 0 && incomeEnd > past) {
        const elapsed = performance.now() - this._litFlash.t0;
        const t = Math.min(1, elapsed / this._litFlash.dur);
        const intensity = t < 0.3 ? t / 0.3 : 1 - (t - 0.3) / 0.7;
        const flashAlpha = 0.04 + 0.12 * intensity;
        if (flashAlpha > 0.01) {
          const last = this.cellRect(Math.min(incomeEnd - 1, total - 1));
          const first = this.cellRect(past);
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = `rgba(255, 244, 214, ${flashAlpha})`;
          ctx.fillRect(first.x - 4, first.y - 4, this.grid.w + 8, (last.y + last.h) - first.y + 8);
          ctx.globalCompositeOperation = 'source-over';
        }
        if (t >= 1) this._litFlash = null;
        else this.needsRedraw = true;
      }
    }

    _fillRange(ctx, color, from, to, step, cell, animating) {
      if (to <= from) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = from; i < to; i++) {
        if (animating.has(i)) continue;
        const col = i % this.cols;
        const row = (i / this.cols) | 0;
        ctx.rect(this.grid.x + col * step, this.grid.y + row * step, cell, cell);
      }
      ctx.fill();
    }

    /** Dissolve 阶段 · lit 格子收缩漂移形成球体 · unlit 原地淡出 */
    _drawMorphDissolve(ctx, phaseT) {
      const morphCells = this.morphCells;
      if (!morphCells || !morphCells.size) return;

      const cx = this.cssW / 2, cy = this.cssH / 2;
      const cell = this.cellSize;
      const step = cell + this.gap;

      // ① Unlit 格子原地淡出
      const unlitAlpha = 1 - phaseT;
      if (unlitAlpha > 0.01) {
        const incomeEnd = this.pastCells + this.litCount;
        if (incomeEnd < this.totalCells) {
          ctx.globalAlpha = unlitAlpha;
          ctx.fillStyle = C.unlit;
          ctx.beginPath();
          for (let i = incomeEnd; i < this.totalCells; i++) {
            const col = i % this.cols;
            const row = (i / this.cols) | 0;
            ctx.rect(this.grid.x + col * step, this.grid.y + row * step, cell, cell);
          }
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // ② Lit 格子收缩漂移 · 沿球面投影路径 · 按颜色分组
      const colorMap = { past: C.past, asset: C.asset, gold: C.gold };
      const batches = { past: [], asset: [], gold: [] };
      const maxDist = Math.hypot(this.grid.w / 2, this.grid.h / 2) || 1;
      const stagger = 0.45;
      const fov = 600;
      const cosX = Math.cos(this.starRotX), sinX = Math.sin(this.starRotX);
      const cosY = Math.cos(this.starRotY), sinY = Math.sin(this.starRotY);
      const stars = this.stars;

      for (let si = 0; si < stars.length; si++) {
        const s = stars[si];
        const y1 = s.y3d * cosX - s.z3d * sinX;
        const z1 = s.y3d * sinX + s.z3d * cosX;
        const x2 = s.x3d * cosY + z1 * sinY;
        const z2 = -s.x3d * sinY + z1 * cosY;
        const scale = fov / (fov + z2);
        const starPX = cx + x2 * scale;
        const starPY = cy + y1 * scale;

        const dist = Math.hypot(s.gx - cx, s.gy - cy) / maxDist;
        const localT = Math.max(0, Math.min(1, (phaseT - dist * stagger) / (1 - stagger)));
        const eased = easeOutQuart(localT);

        const px = lerp(s.gx, starPX, eased);
        const py = lerp(s.gy, starPY, eased);
        const size = cell * (1 - eased);
        if (size < 0.3) continue;

        const alpha = 1 - eased * 0.6;
        const batch = batches[s.color] || batches.gold;
        batch.push({ px, py, size, alpha });
      }

      // ③ 批量渲染每个颜色组
      for (const [colorKey, items] of Object.entries(batches)) {
        if (!items.length) continue;
        const color = colorMap[colorKey] || C.gold;

        if (items.length > 500) {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.7;
          ctx.beginPath();
          for (const item of items) {
            if (item.size < 0.5) continue;
            const hs = item.size / 2;
            ctx.rect(item.px - hs, item.py - hs, item.size, item.size);
          }
          ctx.fill();
        } else {
          ctx.fillStyle = color;
          for (const item of items) {
            ctx.globalAlpha = item.alpha;
            const hs = item.size / 2;
            ctx.fillRect(item.px - hs, item.py - hs, item.size, item.size);
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    /** 今天的格子永久呼吸高亮 · 独立 overlay 层 · 始终在最上 */
    drawToday(ctx) {
      const idx = this.pastCells; // 第一个非过去格 = 今天
      if (!this.totalCells || idx >= this.totalCells) return;
      const r = this.cellRect(idx);
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      // 1.6s 呼吸周期
      const breath = 0.5 + 0.5 * Math.sin(performance.now() * 0.0040);
      const intensity = 0.55 + 0.45 * breath;

      // 外圈光晕（additive）
      const haloR = r.w * (3.0 + breath * 2.0);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, haloR);
      g.addColorStop(0,    `rgba(255, 244, 214, ${0.55 * intensity})`);
      g.addColorStop(0.35, `rgba(255, 209, 102, ${0.28 * intensity})`);
      g.addColorStop(1,    'rgba(255, 139, 61, 0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = g;
      ctx.fillRect(cx - haloR, cy - haloR, haloR * 2, haloR * 2);
      ctx.globalCompositeOperation = 'source-over';

      // 中心格本体 · 用 goldBloom 强标识（无论 today 是 lit 还是 unlit 都覆盖为发光）
      const s = 1 + breath * 0.10;
      const w = r.w * s, h = r.h * s;
      ctx.fillStyle = C.goldBloom;
      ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
    }

    // ---------- 里程碑标记 · 仅已达成 · 微光呼吸 ----------
    drawMilestones(ctx) {
      if (!this.milestones || !this.milestones.length || !this.totalCells) return;
      const reached = this.milestones.filter(m => m.reached && m.realIdx < this.totalCells);
      if (!reached.length) return;

      const cell = this.cellSize;
      const now = performance.now();
      const breath = 0.6 + 0.4 * Math.sin(now * 0.003); // 柔和呼吸

      for (const m of reached) {
        const r = this.cellRect(m.realIdx);
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;

        if (cell >= 6) {
          // 大格子：微光晕
          const haloR = cell * 2.5;
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, haloR);
          const alpha = 0.12 * breath;
          g.addColorStop(0, `rgba(255, 209, 102, ${alpha})`);
          g.addColorStop(0.6, `rgba(255, 209, 102, ${alpha * 0.4})`);
          g.addColorStop(1, 'rgba(255, 209, 102, 0)');
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = g;
          ctx.fillRect(cx - haloR, cy - haloR, haloR * 2, haloR * 2);
          ctx.globalCompositeOperation = 'source-over';
        } else {
          // 小格子：中心微光斑
          const haloR = cell * 2;
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, haloR);
          const alpha = 0.10 * breath;
          g.addColorStop(0, `rgba(255, 209, 102, ${alpha})`);
          g.addColorStop(1, 'rgba(255, 209, 102, 0)');
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = g;
          ctx.fillRect(cx - haloR, cy - haloR, haloR * 2, haloR * 2);
          ctx.globalCompositeOperation = 'source-over';
        }
      }
    }

    drawAnimating(ctx) {
      const now = performance.now();
      const size = this.animations.size;
      // 大批量动画时降级 halo 渲染 · 避免 createRadialGradient 数百次/帧
      const haloStep = size > 100 ? Math.ceil(size / 40) : 1;
      let counter = 0;
      for (const [idx, a] of this.animations) {
        const t = Math.min(1, (now - a.t0) / a.dur);
        const frame = a.anim(t);
        const r = this.cellRect(idx);
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        const s = frame.scale;

        const drawHalo = frame.halo > 0.02 && (counter % haloStep === 0);
        if (drawHalo) {
          const haloR = r.w * (2.0 + frame.halo * 3.2);
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, haloR);
          g.addColorStop(0,    `rgba(255, 244, 214, ${0.42 * frame.halo})`);
          g.addColorStop(0.40, `rgba(255, 209, 102, ${0.20 * frame.halo})`);
          g.addColorStop(1,    'rgba(255, 139, 61, 0)');
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = g;
          ctx.fillRect(cx - haloR, cy - haloR, haloR * 2, haloR * 2);
          ctx.globalCompositeOperation = 'source-over';
        }

        ctx.fillStyle = frame.color;
        const w = r.w * s, h = r.h * s;
        ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
        counter++;
      }
    }

    pickScale(delta) { return pickScale(delta); }

    // ============================================
    // 仪式动画 · 持续追焦
    // ============================================
    /** from / to 是 future-relative 索引（freedom_days_bought 区间）· 内部偏移 pastCells 转真实 idx */
    async lightUp(from, to) {
      const delta = to - from;
      if (delta <= 0) return;
      if (prefersReducedMotion()) { this.litCount = to; this.needsRedraw = true; return; }

      const gen = this._skipGen;
      this._targetLitCount = to;
      const past = this.pastCells;
      const realFrom = from + past;
      const realTo = to + past;
      const scale = pickScale(delta);
      const vol = audioVolumePer(delta);
      this.setCameraToCell(realFrom, scale);
      await this._sleep(600, gen);
      if (this._skipGen !== gen) return;

      const interval = intervalFor(delta);
      const milestoneSet = new Set(
        this.milestones.filter(m => !m.reached && m.realIdx >= realFrom && m.realIdx < realTo)
                       .map(m => m.realIdx)
      );
      for (let i = realFrom; i < realTo; i++) {
        this.animations.set(i, { type: 'ignite', t0: performance.now(), dur: IGNITE_MS, anim: igniteFrame });
        this.setCameraToCell(i, scale);
        if (this.audio) this.audio.ignite(vol);
        this.needsRedraw = true;

        if (milestoneSet.has(i)) {
          await this._sleep(interval, gen);
          if (this._skipGen !== gen) return;
          const { cx: mcx, cy: mcy } = this.cellCenter(i);
          this.setCameraToCell(i, scale * 1.4);
          this._milestonePulse = { t0: performance.now(), dur: 1200, cx: mcx, cy: mcy };
          if (this.audio) this.audio.milestoneChime();
          this.needsRedraw = true;
          await this._sleep(800, gen);
          if (this._skipGen !== gen) return;
          this.setCameraToCell(i, scale);
          await this._sleep(400, gen);
          if (this._skipGen !== gen) return;
        }

        if (i < realTo - 1) await this._sleep(interval, gen);
        if (this._skipGen !== gen) return;
      }
      await this._sleep(IGNITE_MS, gen);
      if (this._skipGen !== gen) return;
      this.litCount = Math.max(this.litCount, to);
      this._syncLitSegments();
      this.resetCamera();
      await this._sleep(CAMERA_SETTLE_MS, gen);
    }

    async extinguish(from, to) {
      const delta = to - from;
      if (delta <= 0) return;
      if (prefersReducedMotion()) { this.litCount = from; this.needsRedraw = true; return; }

      const gen = this._skipGen;
      this._targetLitCount = from;
      const past = this.pastCells;
      const realFrom = from + past;
      const realTo = to + past;
      const scale = pickScale(delta);
      const vol = audioVolumePer(delta);
      this.setCameraToCell(realTo - 1, scale);
      await this._sleep(600, gen);
      if (this._skipGen !== gen) return;

      const interval = Math.round(intervalFor(delta) * 1.4);
      for (let i = realTo - 1; i >= realFrom; i--) {
        this.animations.set(i, { type: 'extinguish', t0: performance.now(), dur: EXTINGUISH_MS, anim: extinguishFrame });
        this.setCameraToCell(i, scale);
        if (this.audio) this.audio.extinguish(vol);
        this.needsRedraw = true;
        if (i > realFrom) await this._sleep(interval, gen);
        if (this._skipGen !== gen) return;
      }
      await this._sleep(EXTINGUISH_MS, gen);
      if (this._skipGen !== gen) return;
      this.litCount = from;
      this._syncLitSegments();
      this.resetCamera();
      await this._sleep(CAMERA_SETTLE_MS, gen);
    }

    // ============================================
    // 星辰模式 · 财富自由达成后的持久态
    // ============================================

    /** 初始化星星粒子 · 每颗对应一个 grid cell · 3D球面分布 */
    _initStars() {
      const { totalCells, pastCells, assetLit, litCount, cssW, cssH } = this;
      const cx = cssW / 2, cy = cssH / 2;
      const rx = cssW * 0.42, ry = cssH * 0.40;
      this.stars = [];
      this.morphCells = new Map();
      for (let i = 0; i < totalCells; i++) {
        const isPast = i < pastCells;
        const isAsset = !isPast && i < pastCells + assetLit;
        const isIncome = !isPast && !isAsset && i < pastCells + litCount;
        let color, rgb;
        if (isPast)   { color = 'past';  rgb = [30, 30, 42]; }
        else if (isAsset)  { color = 'asset'; rgb = [156, 195, 255]; }
        else if (isIncome) { color = 'gold';  rgb = [255, 209, 102]; }
        else continue;

        const gr = this.cellRect(i);
        const gx = gr.x + gr.w / 2, gy = gr.y + gr.h / 2;

        // 3D球面分布
        const theta = Math.random() * 6.2832;
        const phi = Math.acos(2 * Math.random() - 1);
        const r3d = 180 + Math.random() * 100;
        const x3d = r3d * Math.sin(phi) * Math.cos(theta);
        const y3d = r3d * Math.sin(phi) * Math.sin(theta);
        const z3d = r3d * Math.cos(phi);

        const roll = Math.random();
        const layer = roll < 0.50 ? 0 : roll < 0.85 ? 1 : 2;
        const lScale  = [0.4, 0.7, 1.0][layer];
        const lBright = [0.3, 0.55, 0.85][layer];
        const lSpeed  = [0.0002, 0.0005, 0.0009][layer];

        const baseSize = isPast ? 1.2 : (1.8 + Math.random() * 2.8);
        this.stars.push({
          i, gx, gy, x: gx, y: gy, tx: gx, ty: gy,
          x3d, y3d, z3d,
          size: baseSize * lScale,
          color, rgb, layer,
          baseBright: lBright * (isPast ? 0.3 : (0.7 + Math.random() * 0.3)),
          dPhase: Math.random() * 6.2832,
          dAmpX: 2 + Math.random() * 6,
          dAmpY: 2 + Math.random() * 6,
          dSpeed: lSpeed * (0.6 + Math.random() * 0.8),
          twPhase: Math.random() * 6.2832,
          twSpeed: 0.0015 + Math.random() * 0.003,
          bright: Math.random() < 0.05,
          spike: layer === 2 && !isPast && Math.random() < 0.12,
        });
        this.morphCells.set(i, { gx, gy, color });
      }
    }

    enterStarMode(immediate = false) {
      this.starMode = true;
      this._initStars();
      this.paused = false;
      if (immediate) {
        this.starTransition = null;
        this.camera = { scale: 1, tx: 0, ty: 0 };
        this.cameraTarget = { scale: 1, tx: 0, ty: 0 };
      } else {
        this.starTransition = { t0: performance.now(), dur: STAR_TRANSITION_MS, phase: 'enter' };
        this.resetCamera();
      }
      this.animations.clear();
      this.needsRedraw = true;
    }

    // ---------- 星辰模式拖拽 · 3D旋转 ----------
    _onStarMouseDown(e) {
      if (!this.starMode) return;
      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragStartRotY = this.starRotY;
      this.dragStartRotX = this.starRotX;
    }
    _onStarMouseMove(e) {
      if (!this.isDragging || !this.starMode) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      this.starRotY = this.dragStartRotY - dx * 0.005;
      this.starRotX = this.dragStartRotX + dy * 0.005;
      this.needsRedraw = true;
    }
    _onStarMouseUp() {
      this.isDragging = false;
    }

    exitStarMode() {
      if (!this.starMode || !this.stars.length) return;
      const now = performance.now();
      const gCX = Math.sin(now * 0.000033) * 15;
      const gCY = Math.cos(now * 0.000025) * 10;
      for (const s of this.stars) {
        const dx = Math.sin(now * s.dSpeed + s.dPhase) * s.dAmpX;
        const dy = Math.cos(now * s.dSpeed * 0.7 + s.dPhase) * s.dAmpY;
        s.exitX = s.x + dx + gCX;
        s.exitY = s.y + dy + gCY;
      }
      this.starTransition = { t0: now, dur: STAR_EXIT_MS, phase: 'exit' };
    }

    /** 星辰模式文字渲染 · 直接在 Canvas 上绘制 */
    _drawStarText(ctx, now, trans) {
      let textAlpha = 1;
      if (trans) {
        const elapsed = now - trans.t0;
        if (elapsed < STAR_BLOOM_MS) {
          textAlpha = 0;
        } else if (elapsed < STAR_BLOOM_MS + STAR_DISSOLVE_MS) {
          const t = (elapsed - STAR_BLOOM_MS) / STAR_DISSOLVE_MS;
          textAlpha = Math.min(1, t * 3);
        } else if (elapsed < trans.dur) {
          const t = (elapsed - STAR_BLOOM_MS - STAR_DISSOLVE_MS) / STAR_SETTLE_MS;
          textAlpha = 1;
        } else {
          textAlpha = 1;
        }
      }
      if (textAlpha <= 0.01) return;

      const cx = this.cssW / 2;
      const cy = this.cssH * 0.85; // 底部向上 15%
      const breath = 0.7 + 0.15 * Math.sin(now * 0.002);
      const alpha = textAlpha * breath;

      // 金色径向光晕（在文字背后）
      const glowR = 180;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowR);
      g.addColorStop(0, `rgba(255,209,102,${alpha * 0.08})`);
      g.addColorStop(0.5, `rgba(255,209,102,${alpha * 0.04})`);
      g.addColorStop(1, `rgba(255,209,102,0)`);
      ctx.fillStyle = g;
      ctx.fillRect(cx - glowR, cy - glowR, glowR * 2, glowR * 2);

      // 主文字
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `28px 'Noto Serif SC', 'Songti SC', serif`;
      ctx.letterSpacing = '0.4em';

      // 金色渐变
      const grad = ctx.createLinearGradient(cx - 150, cy, cx + 150, cy);
      grad.addColorStop(0, `rgba(255,209,102,${alpha})`);
      grad.addColorStop(0.5, `rgba(255,244,214,${alpha})`);
      grad.addColorStop(1, `rgba(255,209,102,${alpha})`);
      ctx.fillStyle = grad;

      // 文字阴影（光晕）
      ctx.shadowColor = `rgba(255,209,102,${alpha * 0.6})`;
      ctx.shadowBlur = 24;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;

      ctx.fillText('所有明天，皆已自由', cx, cy);

      // 英文副标题
      ctx.font = `10px 'Noto Serif SC', 'Songti SC', serif`;
      ctx.letterSpacing = '0.6em';
      ctx.fillStyle = `rgba(255,209,102,${alpha * 0.35})`;
      ctx.shadowBlur = 8;
      ctx.shadowColor = `rgba(255,209,102,${alpha * 0.3})`;
      ctx.fillText('Financial Freedom Achieved', cx, cy + 28);

      ctx.restore();
    }

    /** 星辰模式主渲染 · 含3D旋转 + 透视投影 + Z排序 + 过渡动画 */
    _drawStars(ctx, dt, phase = 'normal', phaseT = 0) {
      const now = performance.now();
      const trans = this.starTransition;
      const stars = this.stars;
      if (!stars.length) return;

      // 自动旋转（绕Y轴）· 基于 dt，不依赖帧率
      if (!this.isDragging) {
        let rotSpeed = this.starRotationSpeed;
        if (phase === 'dissolve') rotSpeed *= phaseT;
        this.starRotY += rotSpeed * dt * 1000;
      }

      const cx = this.cssW / 2, cy = this.cssH / 2;
      const fov = 600;

      // 3D旋转矩阵
      const cosX = Math.cos(this.starRotX);
      const sinX = Math.sin(this.starRotX);
      const cosY = Math.cos(this.starRotY);
      const sinY = Math.sin(this.starRotY);

      // 透视投影 + Z排序
      const projected = [];
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];

        // 3D旋转（绕X轴和Y轴）
        const y1 = s.y3d * cosX - s.z3d * sinX;
        const z1 = s.y3d * sinX + s.z3d * cosX;
        const x2 = s.x3d * cosY + z1 * sinY;
        const z2 = -s.x3d * sinY + z1 * cosY;

        // 透视投影
        const scale = fov / (fov + z2);
        const px = cx + x2 * scale;
        const py = cy + y1 * scale;
        const psize = s.size * scale;
        const pbright = s.baseBright * (0.25 + 0.75 * ((-z2 + 280) / 560));

        // 过渡阶段位置插值（与 _drawMorphDissolve 同步 stagger）
        let renderX, renderY, renderSize;
        if (phase === 'dissolve') {
          const step = this.cellSize + this.gap;
          const col = s.i % this.cols;
          const row = (s.i / this.cols) | 0;
          const cellCX = this.grid.x + col * step + this.cellSize / 2;
          const cellCY = this.grid.y + row * step + this.cellSize / 2;
          const maxDist = Math.hypot(this.grid.w / 2, this.grid.h / 2) || 1;
          const dist = Math.hypot(cellCX - cx, cellCY - cy) / maxDist;
          const stagger = 0.45;
          const localT = Math.max(0, Math.min(1, (phaseT - dist * stagger) / (1 - stagger)));
          const eased = easeOutQuart(localT);
          renderX = lerp(s.gx, px, eased);
          renderY = lerp(s.gy, py, eased);
          renderSize = lerp(this.cellSize, psize, eased);
        } else {
          renderX = px;
          renderY = py;
          renderSize = psize;
        }

        projected.push({ i, px: renderX, py: renderY, size: renderSize, bright: pbright, color: s.color, rgb: s.rgb, layer: s.layer, spike: s.spike, z: z2 });
      }

      // Z排序（远的先画）
      projected.sort((a, b) => a.z - b.z);

      // Batch render · 连续 alpha 避免闪烁
      const colorRGB = { gold: [255,209,102], asset: [156,195,255], past: [30,30,42] };

      for (const p of projected) {
        const rgb = colorRGB[p.color];
        let alpha = Math.max(0.08, Math.min(1, p.bright));
        if (phase === 'dissolve') alpha *= Math.min(1, phaseT * 2.5);
        ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`;
        const hs = p.size / 2;
        ctx.fillRect(p.px - hs, p.py - hs, p.size, p.size);
      }

      // 近层亮星十字芒
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      for (const p of projected) {
        if (!p.spike || p.z < 0) continue;
        const len = p.size * 3;
        ctx.moveTo(p.px - len, p.py); ctx.lineTo(p.px + len, p.py);
        ctx.moveTo(p.px, p.py - len); ctx.lineTo(p.px, p.py + len);
      }
      ctx.strokeStyle = 'rgba(255,244,214,0.22)';
      ctx.stroke();

      // 近层星星柔光
      ctx.globalCompositeOperation = 'lighter';
      let glowN = 0;
      for (let j = projected.length - 1; j >= 0 && glowN < 300; j--) {
        const p = projected[j];
        if (p.layer !== 2 || p.z < 0) continue;
        const glowR = p.size * 3;
        const ga = p.bright * 0.12;
        const g = ctx.createRadialGradient(p.px, p.py, 0, p.px, p.py, glowR);
        g.addColorStop(0, `rgba(${p.rgb[0]},${p.rgb[1]},${p.rgb[2]},${ga})`);
        g.addColorStop(1, `rgba(${p.rgb[0]},${p.rgb[1]},${p.rgb[2]},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(p.px - glowR, p.py - glowR, glowR * 2, glowR * 2);
        glowN++;
      }
      ctx.globalCompositeOperation = 'source-over';

      // 星辰文字
      this._drawStarText(ctx, now, trans);
    }
  }
  window.LifeGrid = LifeGrid;

  // ============================================
  // 星空背景
  // ============================================
  class Starfield {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.stars = [];
    }
    mount() {
      const resize = () => {
        const w = window.innerWidth, h = window.innerHeight;
        this.canvas.width = w * this.dpr;
        this.canvas.height = h * this.dpr;
        this.canvas.style.width = w + 'px';
        this.canvas.style.height = h + 'px';
        this.w = w; this.h = h;
        this.stars = this.makeStars(120);
      };
      window.addEventListener('resize', resize);
      resize();
      this.loop();
    }
    makeStars(n) {
      const out = [];
      for (let i = 0; i < n; i++) {
        out.push({ x: Math.random() * this.w, y: Math.random() * this.h, r: Math.random() * 1.1 + 0.2, phase: Math.random() * Math.PI * 2, speed: 0.0006 + Math.random() * 0.0012 });
      }
      return out;
    }
    loop() {
      const tick = (t) => {
        const { ctx, dpr } = this;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, this.w, this.h);
        for (const s of this.stars) {
          const a = 0.25 + 0.55 * (Math.sin(s.phase + t * s.speed) * 0.5 + 0.5);
          ctx.fillStyle = `rgba(255, 245, 220, ${a * 0.6})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }
  window.Starfield = Starfield;

  // ============================================
  // ShareCard · 分享图片离屏渲染
  // ============================================
  const ShareCard = {
    WIDTH: 1200,
    HEIGHT: 1600,

    async generate(stats) {
      const W = this.WIDTH;
      const H = this.HEIGHT;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');

      this.drawBackground(ctx, W, H);
      this.drawHeader(ctx, W);
      this.drawExportGrid(ctx, stats, { x: 80, y: 220, w: W - 160, h: 860 });
      this.drawStats(ctx, stats, W);
      this.drawWatermark(ctx, W, H);

      return new Promise(resolve => {
        canvas.toBlob(blob => resolve(blob), 'image/png', 1.0);
      });
    },

    drawBackground(ctx, W, H) {
      ctx.fillStyle = '#07070b';
      ctx.fillRect(0, 0, W, H);
      const g1 = ctx.createRadialGradient(W / 2, H * 0.4, 0, W / 2, H * 0.4, 600);
      g1.addColorStop(0, 'rgba(255, 209, 102, 0.06)');
      g1.addColorStop(1, 'rgba(255, 209, 102, 0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.lineWidth = 1;
      const inset = 40;
      const r = 24;
      ctx.beginPath();
      ctx.moveTo(inset + r, inset);
      ctx.lineTo(W - inset - r, inset);
      ctx.arcTo(W - inset, inset, W - inset, inset + r, r);
      ctx.lineTo(W - inset, H - inset - r);
      ctx.arcTo(W - inset, H - inset, W - inset - r, H - inset, r);
      ctx.lineTo(inset + r, H - inset);
      ctx.arcTo(inset, H - inset, inset, H - inset - r, r);
      ctx.lineTo(inset, inset + r);
      ctx.arcTo(inset, inset, inset + r, inset, r);
      ctx.closePath();
      ctx.stroke();
    },

    drawHeader(ctx, W) {
      // 左上角小巧品牌标识，与方格左对齐
      const brandX = 80;
      const brandY = 56;
      const iconR = 7;

      ctx.textBaseline = 'middle';

      // 金色圆点
      ctx.fillStyle = '#ffd166';
      ctx.beginPath();
      ctx.arc(brandX + iconR, brandY, iconR, 0, Math.PI * 2);
      ctx.fill();
      // 光环
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(brandX + iconR, brandY, iconR + 5, 0, Math.PI * 2);
      ctx.stroke();

      // 品牌文字（小字，在图标右侧）
      ctx.fillStyle = 'rgba(245, 241, 232, 0.35)';
      ctx.font = "500 13px 'Noto Serif SC', serif";
      ctx.textAlign = 'left';
      ctx.fillText('财富自由指南灯', brandX + iconR * 2 + 12, brandY);

      // 居中标题
      ctx.textAlign = 'center';
      const grad = ctx.createLinearGradient(W / 2 - 160, 0, W / 2 + 160, 0);
      grad.addColorStop(0, '#ffd166');
      grad.addColorStop(0.5, '#fff4d6');
      grad.addColorStop(1, '#ffd166');
      ctx.fillStyle = grad;
      ctx.font = "600 38px 'Noto Serif SC', serif";
      ctx.fillText('财富自由指南灯', W / 2, 120);
      ctx.fillStyle = 'rgba(185, 182, 168, 0.5)';
      ctx.font = "400 16px 'Noto Sans SC', sans-serif";
      ctx.fillText('每一笔收入，点亮一颗人生星辰', W / 2, 165);

      // 装饰线
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(W / 2 - 100, 205);
      ctx.lineTo(W / 2 + 100, 205);
      ctx.stroke();
    },

    drawExportGrid(ctx, stats, area) {
      const total = stats.total_cells;
      if (!total) return;
      const past = stats.past_cells || 0;
      const tracked = Math.min(stats.tracked_past_cells || 0, past);
      const trackedStart = Math.max(0, past - tracked);
      const assetLit = Math.min(stats.asset_lit || 0, stats.future_cells || total);
      const incomeLit = Math.min(stats.income_lit || 0, Math.max(0, (stats.future_cells || total) - assetLit));
      const litCount = Math.min(stats.lit_count || 0, stats.future_cells || total);
      const assetEnd = past + assetLit;
      const incomeEnd = assetEnd + incomeLit;

      let best = { cell: 2.5, cols: 1, rows: total, gap: 0 };
      for (let si = 160; si >= 6; si--) {
        const s = si / 2;
        const gap = s >= 4 ? 1.5 : (s >= 3 ? 1 : 0);
        const cols = Math.floor((area.w + gap) / (s + gap));
        if (cols < 1) continue;
        const rows = Math.ceil(total / cols);
        const totalH = rows * s + Math.max(0, rows - 1) * gap;
        if (totalH <= area.h) { best = { cell: s, cols, rows, gap }; break; }
      }

      const { cell, cols, rows, gap } = best;
      const step = cell + gap;
      const gridW = cols * cell + (cols - 1) * gap;
      const gridH = rows * cell + (rows - 1) * gap;
      const ox = area.x + (area.w - gridW) / 2;
      const oy = area.y + (area.h - gridH) / 2;

      const fillRange = (color, from, to) => {
        if (to <= from) return;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = from; i < to; i++) {
          const col = i % cols;
          const row = (i / cols) | 0;
          ctx.rect(ox + col * step, oy + row * step, cell, cell);
        }
        ctx.fill();
      };

      if (trackedStart > 0) fillRange(C.past, 0, trackedStart);
      if (tracked > 0) fillRange(C.tracked, trackedStart, past);
      if (assetLit > 0) fillRange(C.asset, past, assetEnd);
      if (incomeLit > 0) fillRange(C.gold, assetEnd, incomeEnd);
      fillRange(C.unlit, incomeEnd, total);

      if (litCount > 0 && incomeEnd > past) {
        const lastCol = Math.min(incomeEnd - 1, total - 1) % cols;
        const lastRow = (Math.min(incomeEnd - 1, total - 1) / cols) | 0;
        const firstRow = (past / cols) | 0;
        const gy1 = oy + firstRow * step;
        const gy2 = oy + lastRow * step + cell;
        const g = ctx.createLinearGradient(0, gy1, 0, gy2);
        g.addColorStop(0, 'rgba(255, 209, 102, 0.04)');
        g.addColorStop(1, 'rgba(255, 209, 102, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(ox - 8, gy1 - 8, gridW + 16, gy2 - gy1 + 16);
      }

      const todayIdx = past;
      if (todayIdx < total) {
        const tc = todayIdx % cols;
        const tr = (todayIdx / cols) | 0;
        const tx = ox + tc * step + cell / 2;
        const ty = oy + tr * step + cell / 2;
        const haloR = cell * 4;
        ctx.globalCompositeOperation = 'lighter';
        const hg = ctx.createRadialGradient(tx, ty, 0, tx, ty, haloR);
        hg.addColorStop(0, 'rgba(255, 244, 214, 0.45)');
        hg.addColorStop(0.35, 'rgba(255, 209, 102, 0.22)');
        hg.addColorStop(1, 'rgba(255, 139, 61, 0)');
        ctx.fillStyle = hg;
        ctx.fillRect(tx - haloR, ty - haloR, haloR * 2, haloR * 2);
        ctx.globalCompositeOperation = 'source-over';
        const s = cell * 1.05;
        ctx.fillStyle = C.goldBloom;
        ctx.fillRect(tx - s / 2, ty - s / 2, s, s);
      }
    },

    drawStats(ctx, stats, W) {
      const lit = stats.lit_count || 0;
      const future = stats.future_cells || stats.total_cells || 0;
      const netSaving = (stats.total_income || 0) - (stats.total_expense || 0);
      const avg = stats.avg_daily_expense || 0;

      const y1 = 1130;
      const colX = [W * 0.2, W * 0.5, W * 0.8];

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.fillStyle = '#ffd166';
      ctx.font = "600 56px 'JetBrains Mono', monospace";
      const litStr = lit.toLocaleString('zh-CN');
      ctx.fillText(litStr, colX[0], y1);
      const m = ctx.measureText(litStr);
      ctx.fillStyle = 'rgba(245, 241, 232, 0.55)';
      ctx.font = "400 20px 'Noto Serif SC', serif";
      ctx.fillText(' 天', colX[0] + m.width / 2 + 14, y1);

      ctx.fillStyle = 'rgba(185, 182, 168, 0.45)';
      ctx.font = "400 14px 'Noto Sans SC', sans-serif";
      ctx.fillText('已点亮', colX[0], y1 + 38);

      ctx.fillStyle = 'rgba(185, 182, 168, 0.3)';
      ctx.font = "400 13px 'JetBrains Mono', monospace";
      ctx.fillText('/ ' + future.toLocaleString('zh-CN') + ' 天', colX[0], y1 + 60);

      ctx.fillStyle = '#f5f1e8';
      ctx.font = "500 32px 'JetBrains Mono', monospace";
      const netStr = (netSaving >= 0 ? '¥' : '-¥') + Math.abs(netSaving).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
      ctx.fillText(netStr, colX[1], y1);
      ctx.fillStyle = 'rgba(185, 182, 168, 0.45)';
      ctx.font = "400 14px 'Noto Sans SC', sans-serif";
      ctx.fillText('净储蓄', colX[1], y1 + 38);

      ctx.fillStyle = '#f5f1e8';
      ctx.font = "500 32px 'JetBrains Mono', monospace";
      ctx.fillText('¥' + avg.toLocaleString('zh-CN', { maximumFractionDigits: 0 }), colX[2], y1);
      ctx.fillStyle = 'rgba(185, 182, 168, 0.45)';
      ctx.font = "400 14px 'Noto Sans SC', sans-serif";
      ctx.fillText('日均花销', colX[2], y1 + 38);

      if (stats.overflow > 0) {
        ctx.fillStyle = '#ff8b3d';
        ctx.font = "500 15px 'Noto Sans SC', sans-serif";
        ctx.fillText('超额 ' + stats.overflow.toLocaleString('zh-CN') + ' 天', W / 2, y1 + 85);
      }

      const barY = 1310;
      const barX = 160;
      const barW = W - 320;
      const barH = 6;
      ctx.fillStyle = 'rgba(42, 42, 58, 0.5)';
      this._roundRect(ctx, barX, barY, barW, barH, 3);
      ctx.fill();

      if (future > 0) {
        const assetPct = Math.min((stats.asset_lit || 0) / future, 1);
        const incomePct = Math.min((stats.income_lit || 0) / future, 1);
        if (assetPct > 0) {
          ctx.fillStyle = C.asset;
          this._roundRect(ctx, barX, barY, barW * assetPct, barH, 3);
          ctx.fill();
        }
        if (incomePct > 0) {
          ctx.fillStyle = C.gold;
          const ix = barX + barW * assetPct;
          const iw = barW * incomePct;
          this._roundRect(ctx, ix, barY, iw, barH, assetPct > 0 ? 0 : 3);
          ctx.fill();
        }
        const pct = Math.min(lit / future * 100, 100);
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(255, 209, 102, 0.45)';
        ctx.font = "500 13px 'JetBrains Mono', monospace";
        ctx.fillText(pct.toFixed(1) + '%', barX + barW, barY + 28);
      }
    },

    drawWatermark(ctx, W, H) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(245, 241, 232, 0.18)';
      ctx.font = "500 18px 'Noto Serif SC', serif";
      ctx.fillText('财富自由指南灯', W / 2, H - 100);
      const now = new Date();
      const ds = now.getFullYear() + '.' + String(now.getMonth() + 1).padStart(2, '0') + '.' + String(now.getDate()).padStart(2, '0');
      ctx.fillStyle = 'rgba(185, 182, 168, 0.15)';
      ctx.font = "400 13px 'JetBrains Mono', monospace";
      ctx.fillText(ds, W / 2, H - 68);
    },

    _roundRect(ctx, x, y, w, h, r) {
      if (w <= 0) return;
      r = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.arcTo(x + w, y, x + w, y + r, r);
      ctx.lineTo(x + w, y + h - r);
      ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
      ctx.lineTo(x + r, y + h);
      ctx.arcTo(x, y + h, x, y + h - r, r);
      ctx.lineTo(x, y + r);
      ctx.arcTo(x, y, x + r, y, r);
      ctx.closePath();
    },
  };
  window.ShareCard = ShareCard;

})();
