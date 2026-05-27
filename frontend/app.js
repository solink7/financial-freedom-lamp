/* ============================================
   财富自由指南灯 · 主控
   [POS] frontend/app.js — UI 状态机 + API 网关 + 仪式编排
   [INPUT] window.LifeGrid · backend REST
   [PROTOCOL] 接口契约见 设计方案.md §4
   ============================================ */

(() => {
  'use strict';

  const API = '/api';
  const $ = (sel) => document.querySelector(sel);
  const fmtCNY = (n) => '¥' + Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const fmtInt = (n) => Number(n || 0).toLocaleString('zh-CN');

  // ---------- Toast · 轻量错误/成功反馈 ----------
  const toastRoot = document.createElement('div');
  toastRoot.className = 'toast-root';
  toastRoot.setAttribute('aria-live', 'polite');
  document.body.appendChild(toastRoot);
  function showToast(msg, type = 'error') {
    const el = document.createElement('div');
    el.className = `toast toast--${type}`;
    el.textContent = msg;
    toastRoot.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-visible'));
    setTimeout(() => {
      el.classList.remove('is-visible');
      setTimeout(() => el.remove(), 260);
    }, 3800);
  }
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };

  // ---------- API client ----------
  const api = {
    state:    () => fetch(`${API}/state`).then(r => r.json()),
    settings: (body) => post(`${API}/settings`, body),
    addTx:    (body) => post(`${API}/transactions`, body),
    delTx:    (id) => fetch(`${API}/transactions/${id}`, { method: 'DELETE' }).then(r => r.json()),
    waypoints: () => fetch(`${API}/waypoints`).then(r => r.json()),
    addWaypoint: (body) => post(`${API}/waypoints`, body),
    delWaypoint: (id) => fetch(`${API}/waypoints/${id}`, { method: 'DELETE' }).then(r => r.json()),
  };
  async function post(url, body) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return r.json();
  }

  // ---------- 全局 state ----------
  const state = {
    settings: null,
    stats: { total_income: 0, total_expense: 0, tracking_days: 0, avg_daily_expense: 0,
             freedom_days_bought: 0, total_cells: 0, lit_count: 0, overflow: 0 },
    transactions: [],
    waypoints: [],
    txType: 'income',
    busy: false,
  };

  // ---------- 引用 ----------
  const els = {
    overlay: $('#overlay'),
    btnSettings: $('#btn-settings'),
    cfgBirth: $('#cfg-birth'),
    cfgTargetAge: $('#cfg-target-age'),
    cfgShowPast: $('#cfg-show-past'),
    cfgUseAssets: $('#cfg-use-assets'),
    cfgInitialAssets: $('#cfg-initial-assets'),
    cfgAssetsField: $('#cfg-assets-field'),
    cfgTrackingDays: $('#cfg-tracking-days'),
    cfgAvgExpense: $('#cfg-avg-expense'),
    cfgSave: $('#cfg-save'),
    cfgCancel: $('#cfg-cancel'),
    modalTargetAgeDisplay: $('#modal-target-age-display'),

    ringPct: $('#ring-pct'),
    litCount: $('#lit-count'),
    remainingDays: $('#remaining-days'),
    countdownLine: $('#countdown-line'),
    freedomDate: $('#freedom-date'),
    countdownSuffix: $('#countdown-suffix'),
    barAsset: $('#bar-asset'),
    barIncome: $('#bar-income'),
    rowAsset: $('#row-asset'),
    assetDays: $('#asset-days'),
    assetAmount: $('#asset-amount'),
    incomeDays: $('#income-days'),
    netSaving: $('#net-saving'),

    segBtns: document.querySelectorAll('.tx-form .seg__btn'),
    txAmount: $('#tx-amount'),
    txDate: $('#tx-date'),
    txNote: $('#tx-note'),
    btnSubmit: $('#btn-submit'),

    stIncome: $('#st-income'),
    stExpense: $('#st-expense'),
    stAvg: $('#st-avg'),
    stDays: $('#st-days'),

    txList: $('.tx-list'),
    txItems: $('#tx-items'),
    txCount: $('#tx-count'),

    legendOverflow: $('#legend-overflow'),
    milestoneStrip: $('#milestone-strip'),
    stageFooter: $('#stage-footer-text'),
    freedomBanner: $('#freedom-banner'),

    canvas: $('#grid'),
    starfield: $('#starfield'),
    btnSkip: $('#btn-skip'),

    btnShare: $('#btn-share'),
    shareOverlay: $('#share-overlay'),
    shareClose: $('#share-close'),
    shareImage: $('#share-image'),
    shareLoading: $('#share-loading'),
    shareDownload: $('#share-download'),
    shareCopy: $('#share-copy'),

    waypointList: $('#waypoint-list'),
    waypointEmpty: $('#waypoint-empty'),
    btnAddWaypoint: $('#btn-add-waypoint'),
    waypointOverlay: $('#waypoint-overlay'),
    wpClose: $('#wp-close'),
    wpCancel: $('#wp-cancel'),
    wpSave: $('#wp-save'),
    wpTitle: $('#wp-title'),
    wpValue: $('#wp-value'),
    wpValueLabel: $('#wp-value-label'),
    wpValueSuffix: $('#wp-value-suffix'),
    wpDate: $('#wp-date'),
    wpTypeBtns: document.querySelectorAll('[data-wp-type]'),
    waypointCelebrate: $('#waypoint-celebrate'),
    waypointCelebrateTitle: $('#waypoint-celebrate-title'),

  };

  // ---------- 引擎 ----------
  const audio = new window.RitualAudio();
  const grid = new window.LifeGrid(els.canvas, audio);
  const stars = new window.Starfield(els.starfield);

  // 首次点击任意按钮即解锁 AudioContext（autoplay policy）
  const primeAudio = () => audio.ensure();
  document.addEventListener('pointerdown', primeAudio, { once: true });

  // ============================================
  // DatePicker · cinematic dark calendar
  //   - 包装 input[type=hidden] · 暴露 .value / change 事件
  //   - 每个 .date-input[data-picker] 实例化一次
  // ============================================
  class DatePicker {
    constructor(root) {
      this.root = root;
      this.hidden = root.querySelector('input[type=hidden]');
      this.trigger = root.querySelector('.date-input__trigger');
      this.valueEl = root.querySelector('.date-input__value');
      this.popover = root.querySelector('.date-popover');
      this.titleEl = root.querySelector('.date-popover__title');
      this.gridEl  = root.querySelector('.date-popover__grid');
      this.viewYear = new Date().getFullYear();
      this.viewMonth = new Date().getMonth();
      this._bind();
      this._sync();
    }
    get value() { return this.hidden.value || ''; }
    setValue(iso) {
      this.hidden.value = iso || '';
      if (iso) {
        const d = this._parse(iso);
        this.viewYear = d.getFullYear();
        this.viewMonth = d.getMonth();
      }
      this._sync();
      this.root.dispatchEvent(new CustomEvent('change', { detail: this.value }));
    }
    open() {
      const v = this.value;
      if (v) {
        const d = this._parse(v);
        this.viewYear = d.getFullYear();
        this.viewMonth = d.getMonth();
      }
      this._render();
      document.body.appendChild(this.popover);
      this.popover.hidden = false;
      this.root.classList.add('is-open');
      requestAnimationFrame(() => this._position());
      setTimeout(() => document.addEventListener('pointerdown', this._outside, true), 0);
      document.addEventListener('keydown', this._onEsc);
    }
    close() {
      this.popover.hidden = true;
      this.root.appendChild(this.popover);
      this.root.classList.remove('is-open');
      document.removeEventListener('pointerdown', this._outside, true);
      document.removeEventListener('keydown', this._onEsc);
    }
    _position() {
      const rect = this.trigger.getBoundingClientRect();
      const ph = this.popover.offsetHeight;
      const gap = 8;
      let top = rect.top;
      let left = rect.right + gap;
      if (left + 280 > window.innerWidth) {
        left = rect.left - 280 - gap;
      }
      if (left < 8) left = 8;
      if (top + ph > window.innerHeight - 8) {
        top = window.innerHeight - ph - 8;
      }
      if (top < 8) top = 8;
      this.popover.style.top = top + 'px';
      this.popover.style.left = left + 'px';
    }
    _bind() {
      this.trigger.addEventListener('click', () => this.popover.hidden ? this.open() : this.close());
      this.popover.addEventListener('click', (e) => {
        const nav = e.target.closest('[data-nav]');
        const action = e.target.closest('[data-action]');
        const day = e.target.closest('[data-day]');
        if (nav) {
          const dir = nav.dataset.nav;
          if (dir === 'prev')      { if (--this.viewMonth < 0) { this.viewMonth = 11; this.viewYear--; } }
          else if (dir === 'next') { if (++this.viewMonth > 11) { this.viewMonth = 0; this.viewYear++; } }
          else if (dir === 'prev-year') this.viewYear--;
          else if (dir === 'next-year') this.viewYear++;
          this._render();
        } else if (action === null && day) {
          if (!day.classList.contains('is-disabled')) {
            this.setValue(day.dataset.day);
            this.close();
          }
        } else if (action) {
          if (action.dataset.action === 'today')  { this.setValue(this._iso(new Date())); this.close(); }
          else if (action.dataset.action === 'clear') { this.setValue(''); this.close(); }
        }
      });
      this._outside = (e) => { if (!this.root.contains(e.target) && !this.popover.contains(e.target)) this.close(); };
      this._onEsc = (e) => { if (e.key === 'Escape') this.close(); };
    }
    _sync() {
      const v = this.value;
      if (v) {
        const d = this._parse(v);
        this.valueEl.textContent = `${d.getFullYear()} 年 ${d.getMonth()+1} 月 ${d.getDate()} 日`;
        this.root.classList.remove('is-empty');
      } else {
        this.valueEl.textContent = this.valueEl.dataset.placeholder || '选择日期';
        this.root.classList.add('is-empty');
      }
    }
    _render() {
      this.titleEl.textContent = `${this.viewYear} 年 ${this.viewMonth + 1} 月`;
      const y = this.viewYear, m = this.viewMonth;
      const todayISO = this._iso(new Date());
      const valueISO = this.value;
      const first = new Date(y, m, 1);
      const daysIn = new Date(y, m + 1, 0).getDate();
      const prevLast = new Date(y, m, 0).getDate();
      const startDow = first.getDay();
      const cells = [];
      for (let i = startDow - 1; i >= 0; i--) {
        const d = new Date(y, m - 1, prevLast - i);
        cells.push({ d, day: prevLast - i, other: true });
      }
      for (let day = 1; day <= daysIn; day++) {
        cells.push({ d: new Date(y, m, day), day, other: false });
      }
      while (cells.length < 42) {
        const k = cells.length - startDow - daysIn + 1;
        cells.push({ d: new Date(y, m + 1, k), day: k, other: true });
      }
      this.gridEl.innerHTML = cells.map(c => {
        const iso = this._iso(c.d);
        const cls = ['date-day'];
        if (c.other) cls.push('is-other');
        if (iso === todayISO) cls.push('is-today');
        if (iso === valueISO) cls.push('is-selected');
        return `<button type="button" class="${cls.join(' ')}" data-day="${iso}">${c.day}</button>`;
      }).join('');
    }
    _iso(d) {
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${d.getFullYear()}-${m}-${day}`;
    }
    _parse(iso) {
      // 避免时区误差，按本地零点解析
      const [y, m, d] = iso.split('-').map(Number);
      return new Date(y, m - 1, d);
    }
  }

  // 实例化所有 date-input
  const datePickers = new Map();
  document.querySelectorAll('.date-input[data-picker]').forEach(root => {
    const id = root.querySelector('input[type=hidden]').id;
    datePickers.set(id, new DatePicker(root));
  });
  const txDP = datePickers.get('tx-date');
  const birthDP = datePickers.get('cfg-birth');

  // ============================================
  // 渲染
  // ============================================
  function renderProgress() {
    const s = state.stats;
    const future = s.future_cells || s.total_cells || 1;
    const lit = s.lit_count || 0;
    // 百分比 = 已点亮 / 从今天到终结日 · 与 show_past 无关
    const ratio = Math.min(lit / future, 1);

    // 标题百分比
    els.ringPct.textContent = (ratio * 100).toFixed(1);

    // 大数字 + 副标
    els.litCount.textContent = fmtInt(lit);
    els.remainingDays.textContent = fmtInt(Math.max(0, future - lit));

    // 自由日倒计时
    if (s.freedom_date) {
      const todayISO = new Date().toISOString().slice(0, 10);
      if (s.freedom_date === todayISO) {
        els.freedomDate.textContent = '今天！';
        els.countdownSuffix.textContent = ' 已达成财富自由';
        els.countdownLine.classList.add('is-achieved');
      } else {
        els.freedomDate.textContent = s.freedom_date;
        els.countdownSuffix.textContent = ` 达成自由（还有 ${fmtInt(s.days_to_freedom)} 天）`;
        els.countdownLine.classList.remove('is-achieved');
      }
    } else {
      els.freedomDate.textContent = '—';
      els.countdownSuffix.textContent = ' 暂无足够数据预测';
      els.countdownLine.classList.remove('is-achieved');
    }

    // 双段进度条（按未来格 future_cells 算比例，避免 show_past 模式下被 past 段稀释）
    const denom = (s.future_cells || s.total_cells) || 1;
    const assetPct = Math.min(100, (s.asset_lit / denom) * 100);
    const incomePct = Math.min(100 - assetPct, (s.income_lit / denom) * 100);
    els.barAsset.style.width = assetPct.toFixed(2) + '%';
    els.barIncome.style.width = incomePct.toFixed(2) + '%';

    // 分项
    const showAsset = !!s.use_initial_assets && s.initial_assets > 0;
    els.rowAsset.hidden = !showAsset;
    els.assetDays.textContent = fmtInt(s.asset_lit || 0);
    els.assetAmount.textContent = fmtCNY(s.initial_assets || 0);
    els.incomeDays.textContent = fmtInt(s.income_lit || 0);
    els.netSaving.textContent = fmtCNY(Math.max(0, (s.total_income || 0) - (s.total_expense || 0)));

    els.legendOverflow.hidden = !s.overflow;
    renderMilestones();
  }

  function renderStats() {
    const s = state.stats;
    els.stIncome.textContent = fmtCNY(s.total_income);
    els.stExpense.textContent = fmtCNY(s.total_expense);
    els.stAvg.textContent = fmtCNY(s.avg_daily_expense);
    els.stDays.textContent = fmtInt(s.tracking_days);

    if (s.tracking_days > 0) {
      els.stageFooter.textContent =
        `已记账 ${s.tracking_days} 天 · 平均日花销 ${fmtCNY(s.avg_daily_expense)} · 已买 ${fmtInt(s.lit_count)} 天自由`;
    } else {
      els.stageFooter.textContent = '设置生日后开始你的财富自由之旅';
    }
  }

  function renderTxList() {
    const items = state.transactions;
    els.txCount.textContent = items.length;
    els.txList.classList.toggle('is-empty', items.length === 0);
    els.txItems.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const t of items) {
      const li = document.createElement('li');
      li.className = `tx-item tx-item--${t.type}`;
      li.innerHTML = `
        <span class="tx-item__bar"></span>
        <div class="tx-item__main">
          <div class="tx-item__note">${escapeHtml(t.note) || (t.type === 'income' ? '收入' : '支出')}</div>
          <div class="tx-item__date">${t.occurred_on}</div>
        </div>
        <div class="tx-item__amount">${t.type === 'income' ? '+' : '−'}${fmtCNY(t.amount)}</div>
        <button class="tx-item__del" title="删除" aria-label="删除交易">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
        </button>
      `;
      li.querySelector('.tx-item__del').addEventListener('click', () => onDelete(t.id));
      frag.appendChild(li);
    }
    els.txItems.appendChild(frag);
  }

  const escapeHtml = (s) => String(s || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);

  function renderMilestones() {
    const s = state.stats;
    const future = s.future_cells || 0;
    const lit = s.lit_count || 0;
    const strip = els.milestoneStrip;
    if (!strip) return;
    if (!future || future < 20) { strip.innerHTML = ''; return; }

    const pcts = [10, 25, 50, 75, 100];
    strip.innerHTML = pcts.map(p => {
      const threshold = Math.floor(future * p / 100);
      const reached = lit >= threshold;
      const daysLeft = Math.max(0, threshold - lit);
      return `<div class="milestone-item ${reached ? 'is-reached' : ''}" title="${reached ? '已达成' : `还差 ${fmtInt(daysLeft)} 天`}">
        <span class="milestone-dot"></span>
        <span class="milestone-label">${p}%</span>
        <span class="milestone-days">${reached ? '✓' : fmtInt(daysLeft)}</span>
      </div>`;
    }).join('');
  }

  function renderWaypoints() {
    const container = els.waypointList;
    const empty = els.waypointEmpty;
    if (!container) return;
    const wps = state.waypoints;
    if (!wps || !wps.length) {
      container.innerHTML = '';
      if (empty) empty.style.display = '';
      return;
    }
    if (empty) empty.style.display = 'none';
    container.innerHTML = wps.map(wp => {
      const pct = Math.min(100, (wp.progress || 0) * 100);
      const reached = !!wp.achieved;
      let targetLabel = '';
      if (wp.target_type === 'percent') targetLabel = `${wp.target_value}%`;
      else if (wp.target_type === 'amount') targetLabel = fmtCNY(wp.target_value);
      else targetLabel = `${fmtInt(wp.target_value)} 天`;
      let currentLabel = '';
      if (wp.target_type === 'percent') currentLabel = `${(wp.current_value || 0).toFixed(1)}%`;
      else if (wp.target_type === 'amount') currentLabel = fmtCNY(wp.current_value);
      else currentLabel = `${fmtInt(wp.current_value)} 天`;
      return `<div class="waypoint-item ${reached ? 'is-reached' : ''}" data-id="${wp.id}" data-title="${escapeHtml(wp.title)}">
        <div class="waypoint-item__head">
          <span class="waypoint-item__title">${escapeHtml(wp.title)}</span>
          <span class="waypoint-item__badge">${reached ? '✓ 已达成' : targetLabel}</span>
        </div>
        <div class="waypoint-item__bar"><div class="waypoint-item__fill" style="width:${pct.toFixed(1)}%"></div></div>
        <div class="waypoint-item__foot">
          <span>${currentLabel}</span>
          ${wp.target_date ? `<span class="waypoint-item__deadline">截止 ${wp.target_date}</span>` : ''}
        </div>
        <button class="waypoint-item__del" title="删除">✕</button>
      </div>`;
    }).join('');
    container.querySelectorAll('.waypoint-item__del').forEach(btn => {
      btn.addEventListener('click', () => onDeleteWaypoint(parseInt(btn.closest('.waypoint-item').dataset.id)));
    });
    grid.setWaypoints(state.waypoints);
  }

  function renderAll() {
    renderProgress();
    renderMilestones();
    renderWaypoints();
    renderStats();
    renderTxList();
  }

  // ============================================
  // 交互编排
  // ============================================
  async function loadAndPaint() {
    const data = await api.state();
    state.settings = data.settings;
    state.stats = data.stats;
    state.transactions = data.transactions;
    state.waypoints = data.waypoints || [];
    grid.setData(state.stats);
    grid.setWaypoints(state.waypoints);
    renderAll();
    els.btnShare.hidden = !state.settings;
    if (!state.settings) showOverlay();
    // 已达成财富自由 → 直接进入星辰模式（无过渡）
    const future = state.stats?.future_cells || 0;
    if (future > 0 && (state.stats?.lit_count || 0) >= future) {
      grid.enterStarMode(true);
    }
  }

  function showOverlay() {
    els.overlay.hidden = false;
    birthDP.setValue(state.settings?.birth_date || '');
    els.cfgTargetAge.value = state.settings?.target_age || 80;
    els.cfgShowPast.checked = !!state.settings?.show_past;
    els.cfgUseAssets.checked = !!state.settings?.use_initial_assets;
    els.cfgInitialAssets.value = state.settings?.initial_assets || '';
    els.cfgTrackingDays.value = state.settings?.tracking_days_override || '';
    els.cfgAvgExpense.value = state.settings?.avg_daily_expense_override || '';
    els.cfgAssetsField.hidden = !els.cfgUseAssets.checked;
    els.modalTargetAgeDisplay.textContent = els.cfgTargetAge.value;
    setTimeout(() => birthDP.trigger.focus(), 80);
  }
  function hideOverlay() { els.overlay.hidden = true; }

  // 设置面板
  els.btnSettings.addEventListener('click', showOverlay);
  els.cfgCancel.addEventListener('click', () => { if (state.settings) hideOverlay(); });
  els.cfgTargetAge.addEventListener('input', e => {
    els.modalTargetAgeDisplay.textContent = e.target.value || '80';
  });
  els.cfgUseAssets.addEventListener('change', () => {
    els.cfgAssetsField.hidden = !els.cfgUseAssets.checked;
    if (els.cfgUseAssets.checked) setTimeout(() => els.cfgInitialAssets.focus(), 60);
  });

  els.cfgSave.addEventListener('click', async () => {
    if (state.busy) return;
    const birth = birthDP.value;
    const age = parseInt(els.cfgTargetAge.value, 10) || 80;
    if (!birth) { birthDP.open(); return; }
    state.busy = true;
    try {
      const r = await api.settings({
        birth_date: birth,
        target_age: age,
        currency: 'CNY',
        show_past: !!els.cfgShowPast.checked,
        use_initial_assets: !!els.cfgUseAssets.checked,
        initial_assets: parseFloat(els.cfgInitialAssets.value) || 0,
        tracking_days_override: parseInt(els.cfgTrackingDays.value, 10) || 0,
        avg_daily_expense_override: parseFloat(els.cfgAvgExpense.value) || 0,
      });
      state.settings = r.settings;
      state.stats = r.stats;
      grid.setData(state.stats);
      renderAll();
      hideOverlay();
    } catch (e) {
      console.error(e);
      showToast('设置保存失败，请重试');
    } finally { state.busy = false; }
  });

  // 类型分段切换
  els.segBtns.forEach(b => {
    b.addEventListener('click', () => {
      els.segBtns.forEach(x => {
        x.classList.toggle('is-active', x === b);
        x.setAttribute('aria-selected', x === b ? 'true' : 'false');
      });
      state.txType = b.dataset.type;
      els.btnSubmit.querySelector('.btn__text').textContent =
        state.txType === 'income' ? '点亮人生' : '记下花销';
    });
  });

  txDP.setValue(todayISO());
  els.txAmount.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); onSubmitTx(); }
  });
  els.btnSubmit.addEventListener('click', onSubmitTx);

  async function onSubmitTx() {
    if (state.busy) return;
    if (!state.settings) { showOverlay(); return; }
    const amount = parseFloat(els.txAmount.value);
    if (!(amount > 0)) { els.txAmount.focus(); return; }
    audio.ensure(); // 在 user gesture 同步路径里抓 audio context
    state.busy = true;
    els.btnSubmit.disabled = true;
    try {
      const res = await api.addTx({
        type: state.txType,
        amount,
        note: els.txNote.value.trim(),
        occurred_on: txDP.value || todayISO(),
      });
      state.transactions.push(res.transaction);
      state.transactions.sort((a, b) => b.occurred_on.localeCompare(a.occurred_on) || b.id - a.id);
      state.transactions = state.transactions.slice(0, 50);
      state.stats = res.stats;
      renderStats(); renderProgress(); renderTxList();
      // 清表单
      els.txAmount.value = '';
      els.txNote.value = '';
      // 启动仪式
      await playAnimation(res);
      // 仪式结束后把 grid 状态对齐到 server（pastCells / totalCells 等字段）
      grid.setData(state.stats);
      renderProgress();
    } catch (e) {
      console.error(e);
      showToast('交易提交失败，请检查网络或稍后重试');
    } finally {
      state.busy = false;
      els.btnSubmit.disabled = false;
      els.btnSkip.hidden = true;
    }
  }

  async function onDelete(id) {
    if (state.busy) return;
    audio.ensure();
    state.busy = true;
    try {
      const res = await api.delTx(id);
      state.transactions = state.transactions.filter(t => t.id !== id);
      state.stats = res.stats;
      renderStats(); renderProgress(); renderTxList();
      await playAnimation(res);
      grid.setData(state.stats);
      renderProgress();
    } catch (e) {
      console.error(e);
      showToast('删除失败，请重试');
    } finally {
      state.busy = false;
      els.btnSkip.hidden = true;
    }
  }

  // 跳过按钮
  els.btnSkip.addEventListener('click', () => { grid.skip(); });

  /** 根据后端返回 lit_count_before/lit_count_after/animation 编排 grid 动画 */
  async function playAnimation(res) {
    const before = res.lit_count_before ?? 0;
    const after  = res.lit_count_after  ?? 0;
    els.btnSkip.hidden = false;
    try {
      if (after > before) {
        await grid.lightUp(before, after);
      } else if (after < before) {
        await grid.extinguish(after, before);
      }
      // 阶段目标达成庆祝
      if (res.newly_achieved_waypoints?.length) {
        for (const wp of res.newly_achieved_waypoints) {
          await celebrateWaypoint(wp);
        }
        const wpData = await api.waypoints();
        state.waypoints = wpData.waypoints;
        grid.setWaypoints(state.waypoints);
        renderWaypoints();
      }
      // 达成财富自由（最后一格被点亮 · 首次跨越 future_cells）
      const future = state.stats.future_cells || 0;
      if (future > 0 && after >= future && before < future) {
        await celebrateFreedom();
      }
    } finally {
      els.btnSkip.hidden = true;
    }
  }

  async function celebrateFreedom() {
    grid.pause();
    els.freedomBanner.hidden = false;
    if (audio && audio.celebrateChord) audio.celebrateChord();
    await new Promise(r => setTimeout(r, 5100));
    els.freedomBanner.hidden = true;
    // 烟花结束 → 进入星辰化过渡
    grid.enterStarMode(false);
  }

  async function celebrateWaypoint(wp) {
    const future = state.stats.future_cells || 0;
    let targetIdx, cx, cy;

    if (future > 0) {
      if (wp.target_type === 'percent') targetIdx = Math.floor(future * wp.target_value / 100);
      else if (wp.target_type === 'days') targetIdx = Math.min(Math.floor(wp.target_value), future);
      else targetIdx = state.stats.lit_count || 0;
      if (targetIdx >= 0 && targetIdx < future) {
        const realIdx = (state.stats.past_cells || 0) + targetIdx;
        ({ cx, cy } = grid.cellCenter(realIdx));
      }
    }

    if (cx != null) {
      grid.setCameraToCell((state.stats.past_cells || 0) + targetIdx, 2.5);
      await new Promise(r => setTimeout(r, 600));
    }

    if (cx != null) {
      grid.triggerWaypointCelebration(cx, cy);
    }
    if (audio && audio.waypointCelebration) audio.waypointCelebration();

    showWaypointOverlay(wp.title);
    flashWaypointCard(wp.title);

    await new Promise(r => setTimeout(r, 2800));

    grid.resetCamera();
    await new Promise(r => setTimeout(r, 400));
  }

  function showWaypointOverlay(title) {
    const el = els.waypointCelebrate;
    if (!el) return;
    els.waypointCelebrateTitle.textContent = title;
    el.hidden = false;
    el.querySelector('.waypoint-celebrate__veil').style.animation = 'none';
    el.querySelector('.waypoint-celebrate__inner').style.animation = 'none';
    void el.offsetWidth;
    el.querySelector('.waypoint-celebrate__veil').style.animation = '';
    el.querySelector('.waypoint-celebrate__inner').style.animation = '';
    setTimeout(() => { el.hidden = true; }, 2500);
  }

  function flashWaypointCard(title) {
    const items = document.querySelectorAll('.waypoint-item');
    for (const item of items) {
      if (item.dataset.title === title) {
        item.classList.add('is-celebrating', 'is-reached');
        item.addEventListener('animationend', () => item.classList.remove('is-celebrating'), { once: true });
        break;
      }
    }
  }

  // ============================================
  // 拖拽调整宽度
  // ============================================
  const WIDTH_KEY = 'ledger-width';
  const W_MIN = 240;
  const W_MAX = 600;
  const W_DEFAULT = 360;
  const layoutEl = document.querySelector('.layout');
  const ledgerEl = document.querySelector('.ledger');

  function setWidth(w) {
    layoutEl.style.setProperty('--ledger-w', Math.round(w) + 'px');
  }

  const resizeHandle = ledgerEl.querySelector('.ledger__resize');
  let dragging = false;
  let dragStartX = 0;
  let dragStartW = 0;

  resizeHandle.addEventListener('mousedown', (e) => {
    dragging = true;
    dragStartX = e.clientX;
    dragStartW = parseInt(getComputedStyle(layoutEl).getPropertyValue('--ledger-w')) || W_DEFAULT;
    layoutEl.classList.add('is-dragging');
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const delta = e.clientX - dragStartX;
    const newW = Math.max(W_MIN, Math.min(W_MAX, dragStartW + delta));
    setWidth(newW);
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    layoutEl.classList.remove('is-dragging');
    const currentW = parseInt(getComputedStyle(layoutEl).getPropertyValue('--ledger-w')) || W_DEFAULT;
    localStorage.setItem(WIDTH_KEY, String(currentW));
  });

  // 恢复上次保存的宽度
  const savedWidth = localStorage.getItem(WIDTH_KEY);
  if (savedWidth) {
    const w = parseInt(savedWidth);
    if (w >= W_MIN && w <= W_MAX) setWidth(w);
  }

  // ============================================
  // 账本管理
  // ============================================
  const LEDGER_PER_PAGE = 30;
  const ledger = { open: false, page: 1, all: [], editing: null, from: '', to: '' };

  const ledgerEls = {
    overlay: $('#ledger-overlay'), close: $('#ledger-close'), clear: $('#ledger-filter-clear'),
    list: $('#ledger-list'), empty: $('#ledger-empty'), info: $('#ledger-info'),
    page: $('#ledger-page'), prev: $('#ledger-prev'), next: $('#ledger-next'),
  };

  // 实例化日期选择器（复用 DatePicker 自动初始化）
  const fromDP = datePickers.get('ledger-from');
  const toDP = datePickers.get('ledger-to');

  // PUT 封装
  api.editTx = (id, body) => put(`${API}/transactions/${id}`, body);
  async function put(url, body) {
    const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return r.json();
  }

  function openLedger() {
    ledger.open = true; ledger.page = 1; ledger.editing = null;
    ledgerEls.overlay.hidden = false;
    loadLedgerData();
  }
  function closeLedger() {
    ledger.open = false; ledgerEls.overlay.hidden = true; ledger.editing = null;
  }

  async function loadLedgerData() {
    const data = await fetch(`${API}/transactions?limit=1000`).then(r => r.json());
    ledger.all = data.transactions;
    renderLedger();
  }

  function ledgerFiltered() {
    let items = ledger.all;
    if (ledger.from) items = items.filter(t => t.occurred_on >= ledger.from);
    if (ledger.to) items = items.filter(t => t.occurred_on <= ledger.to);
    return items;
  }
  function ledgerPaged() {
    const items = ledgerFiltered();
    const start = (ledger.page - 1) * LEDGER_PER_PAGE;
    return items.slice(start, start + LEDGER_PER_PAGE);
  }
  function ledgerTotalPages() {
    return Math.max(1, Math.ceil(ledgerFiltered().length / LEDGER_PER_PAGE));
  }

  function renderLedger() {
    const items = ledgerPaged();
    const total = ledgerFiltered().length;
    const totalPages = ledgerTotalPages();
    ledgerEls.list.innerHTML = '';
    if (items.length === 0) {
      ledgerEls.empty.hidden = false; ledgerEls.list.hidden = true;
    } else {
      ledgerEls.empty.hidden = true; ledgerEls.list.hidden = false;
      const frag = document.createDocumentFragment();
      for (const t of items) frag.appendChild(createLedgerItem(t));
      ledgerEls.list.appendChild(frag);
    }
    ledgerEls.info.textContent = `共 ${total} 笔`;
    ledgerEls.page.textContent = `${ledger.page} / ${totalPages}`;
    ledgerEls.prev.disabled = ledger.page <= 1;
    ledgerEls.next.disabled = ledger.page >= totalPages;
  }

  function createLedgerItem(t) {
    const li = document.createElement('li');
    li.className = `ledger-item ledger-item--${t.type}`;
    li.dataset.id = t.id;

    if (ledger.editing === t.id) {
      li.classList.add('ledger-item--edit');
      li.innerHTML = `
        <div class="ledger-edit__row">
          <div class="seg" role="tablist">
            <button class="seg__btn ${t.type==='income'?'is-active':''}" data-type="income" role="tab">收入</button>
            <button class="seg__btn ${t.type==='expense'?'is-active':''}" data-type="expense" role="tab">支出</button>
          </div>
          <div class="field">
            <span class="field__label">日期</span>
            <div class="date-input" data-picker>
              <input type="hidden" class="ledger-edit-date">
              <button type="button" class="date-input__trigger">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
                <span class="date-input__value">选择日期</span>
              </button>
              <div class="date-popover" hidden role="dialog">
                <header class="date-popover__head">
                  <button type="button" class="date-popover__nav" data-nav="prev-year">«</button>
                  <button type="button" class="date-popover__nav" data-nav="prev"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>
                  <span class="date-popover__title"></span>
                  <button type="button" class="date-popover__nav" data-nav="next"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg></button>
                  <button type="button" class="date-popover__nav" data-nav="next-year">»</button>
                </header>
                <div class="date-popover__weekdays"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
                <div class="date-popover__grid"></div>
                <footer class="date-popover__foot">
                  <button type="button" class="date-popover__btn" data-action="today">今天</button>
                  <button type="button" class="date-popover__btn" data-action="clear">清除</button>
                </footer>
              </div>
            </div>
          </div>
          <label class="field">
            <span class="field__label">金额</span>
            <input type="number" class="ledger-edit-amount" value="${t.amount}" min="0" step="0.01">
          </label>
          <label class="field">
            <span class="field__label">备注</span>
            <input type="text" class="ledger-edit-note" value="${escapeHtml(t.note)}" maxlength="40">
          </label>
        </div>
        <div class="ledger-edit__foot">
          <button class="btn btn--ghost btn--sm ledger-edit-cancel">取消</button>
          <button class="btn btn--primary btn--sm ledger-edit-save"><span class="btn__text">保存</span></button>
        </div>
      `;
      const editDP = new DatePicker(li.querySelector('.date-input'));
      editDP.setValue(t.occurred_on);
      li._editDP = editDP; li._type = t.type;
      const segBtns = li.querySelectorAll('.seg__btn');
      segBtns.forEach(b => b.addEventListener('click', () => {
        segBtns.forEach(x => x.classList.toggle('is-active', x === b));
        li._type = b.dataset.type;
      }));
      li.querySelector('.ledger-edit-cancel').addEventListener('click', () => { ledger.editing = null; renderLedger(); });
      li.querySelector('.ledger-edit-save').addEventListener('click', () => onSaveEdit(t.id, li));
    } else {
      li.innerHTML = `
        <span class="ledger-item__bar"></span>
        <div class="ledger-item__date">${t.occurred_on}</div>
        <div class="ledger-item__note">${escapeHtml(t.note) || (t.type==='income'?'收入':'支出')}</div>
        <div class="ledger-item__amount">${t.type==='income'?'+':'−'}${fmtCNY(t.amount)}</div>
        <div class="ledger-item__actions">
          <button class="ledger-item__btn ledger-item__btn--edit" title="编辑">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button class="ledger-item__btn ledger-item__btn--del" title="删除">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
          </button>
        </div>
      `;
      li.querySelector('.ledger-item__btn--edit').addEventListener('click', () => { ledger.editing = t.id; renderLedger(); });
      li.querySelector('.ledger-item__btn--del').addEventListener('click', () => onLedgerDelete(t.id));
    }
    return li;
  }

  async function onSaveEdit(id, li) {
    if (state.busy) return;
    const amount = parseFloat(li.querySelector('.ledger-edit-amount').value);
    if (!(amount > 0)) { li.querySelector('.ledger-edit-amount').focus(); return; }
    const note = li.querySelector('.ledger-edit-note').value.trim();
    const occurred_on = li._editDP.value;
    const type = li._type;
    state.busy = true;
    try {
      const res = await api.editTx(id, { type, amount, note, occurred_on });
      const idx = ledger.all.findIndex(t => t.id === id);
      if (idx >= 0) ledger.all[idx] = res.transaction;
      state.stats = res.stats;
      state.transactions = state.transactions.map(t => t.id === id ? res.transaction : t);
      renderStats(); renderProgress(); renderTxList();
      grid.setData(state.stats); renderProgress();
      ledger.editing = null; renderLedger();
    } finally { state.busy = false; }
  }

  async function onLedgerDelete(id) {
    if (state.busy) return;
    state.busy = true;
    try {
      const res = await api.delTx(id);
      ledger.all = ledger.all.filter(t => t.id !== id);
      state.stats = res.stats;
      state.transactions = state.transactions.filter(t => t.id !== id);
      renderStats(); renderProgress(); renderTxList();
      grid.setData(state.stats); renderProgress();
      renderLedger();
    } finally { state.busy = false; }
  }

  $('#btn-ledger').addEventListener('click', openLedger);
  ledgerEls.close.addEventListener('click', closeLedger);
  ledgerEls.prev.addEventListener('click', () => { if (ledger.page > 1) { ledger.page--; renderLedger(); } });
  ledgerEls.next.addEventListener('click', () => { if (ledger.page < ledgerTotalPages()) { ledger.page++; renderLedger(); } });
  ledgerEls.clear.addEventListener('click', () => {
    ledger.from = ''; ledger.to = '';
    if (fromDP) fromDP.setValue(''); if (toDP) toDP.setValue('');
    ledger.page = 1; renderLedger();
  });
  if (fromDP) fromDP.root.addEventListener('change', () => { ledger.from = fromDP.value; ledger.page = 1; renderLedger(); });
  if (toDP) toDP.root.addEventListener('change', () => { ledger.to = toDP.value; ledger.page = 1; renderLedger(); });

  // ============================================
  // 导入导出 · 开发中占位
  // ============================================
  $('#btn-import')?.addEventListener('click', () => showToast('功能开发中…', 'info'));
  $('#btn-export')?.addEventListener('click', () => showToast('功能开发中…', 'info'));

  // ============================================
  // Share · 分享人生方格
  // ============================================
  let shareBlobUrl = null;

  els.btnShare.addEventListener('click', async () => {
    if (state.busy || !state.settings) return;
    els.btnShare.classList.add('is-loading');
    els.shareOverlay.hidden = false;
    els.shareLoading.hidden = false;
    els.shareImage.style.opacity = '0';

    await new Promise(r => requestAnimationFrame(r));

    try {
      const blob = await window.ShareCard.generate(state.stats);
      if (shareBlobUrl) URL.revokeObjectURL(shareBlobUrl);
      shareBlobUrl = URL.createObjectURL(blob);
      els.shareImage.src = shareBlobUrl;
      els.shareImage.style.opacity = '1';
      els.shareLoading.hidden = true;
    } catch (e) {
      console.error(e);
      showToast('生成分享图片失败');
      els.shareOverlay.hidden = true;
    } finally {
      els.btnShare.classList.remove('is-loading');
    }
  });

  els.shareClose.addEventListener('click', () => { els.shareOverlay.hidden = true; });
  els.shareOverlay.addEventListener('click', e => {
    if (e.target === els.shareOverlay) els.shareOverlay.hidden = true;
  });

  els.shareDownload.addEventListener('click', () => {
    if (!shareBlobUrl) return;
    const a = document.createElement('a');
    a.href = shareBlobUrl;
    const ds = new Date().toISOString().slice(0, 10);
    a.download = `人生方格-${ds}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  });

  els.shareCopy.addEventListener('click', async () => {
    if (!shareBlobUrl) return;
    if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
      try {
        const blob = await fetch(shareBlobUrl).then(r => r.blob());
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast('已复制到剪贴板');
      } catch {
        showToast('复制失败，请手动保存图片');
      }
    } else {
      showToast('当前浏览器不支持复制，请保存图片');
    }
  });

  // 社交平台分享按钮（占位）
  document.querySelectorAll('.share-social').forEach(btn => {
    btn.addEventListener('click', () => {
      showToast('分享功能即将上线');
    });
  });
  // ============================================
  // Waypoints · 阶段目标
  // ============================================
  let wpType = 'percent';
  const wpDatePicker = datePickers.get('wp-date');

  function updateWpTypeUI() {
    if (wpType === 'percent') {
      els.wpValueLabel.textContent = '目标百分比';
      els.wpValueSuffix.textContent = '%';
      els.wpValue.placeholder = '30';
    } else if (wpType === 'amount') {
      els.wpValueLabel.textContent = '目标金额';
      els.wpValueSuffix.textContent = '元';
      els.wpValue.placeholder = '1000000';
    } else {
      els.wpValueLabel.textContent = '目标天数';
      els.wpValueSuffix.textContent = '天';
      els.wpValue.placeholder = '5000';
    }
  }

  els.wpTypeBtns.forEach(b => {
    b.addEventListener('click', () => {
      els.wpTypeBtns.forEach(x => {
        x.classList.toggle('is-active', x === b);
        x.setAttribute('aria-selected', x === b ? 'true' : 'false');
      });
      wpType = b.dataset.wpType;
      updateWpTypeUI();
    });
  });

  function showWpOverlay() {
    els.waypointOverlay.hidden = false;
    els.wpTitle.value = '';
    els.wpValue.value = '';
    if (wpDatePicker) wpDatePicker.setValue('');
    wpType = 'percent';
    els.wpTypeBtns.forEach(x => {
      x.classList.toggle('is-active', x.dataset.wpType === 'percent');
      x.setAttribute('aria-selected', x.dataset.wpType === 'percent' ? 'true' : 'false');
    });
    updateWpTypeUI();
    setTimeout(() => els.wpTitle.focus(), 80);
  }
  function hideWpOverlay() { els.waypointOverlay.hidden = true; }

  els.btnAddWaypoint.addEventListener('click', showWpOverlay);
  els.wpClose.addEventListener('click', hideWpOverlay);
  els.wpCancel.addEventListener('click', hideWpOverlay);
  els.waypointOverlay.addEventListener('click', e => {
    if (e.target === els.waypointOverlay) hideWpOverlay();
  });

  els.wpSave.addEventListener('click', async () => {
    if (state.busy) return;
    const title = els.wpTitle.value.trim();
    if (!title) { els.wpTitle.focus(); return; }
    const value = parseFloat(els.wpValue.value);
    if (!(value > 0)) { els.wpValue.focus(); return; }
    state.busy = true;
    try {
      const res = await api.addWaypoint({
        title,
        target_type: wpType,
        target_value: value,
        target_date: wpDatePicker?.value || null,
      });
      const wpData = await api.waypoints();
      state.waypoints = wpData.waypoints;
      grid.setWaypoints(state.waypoints);
      renderWaypoints();
      hideWpOverlay();
      if (res.newly_achieved?.length) {
        for (const wp of res.newly_achieved) {
          await celebrateWaypoint(wp);
        }
      }
    } catch (e) {
      console.error(e);
      showToast('添加阶段目标失败');
    } finally { state.busy = false; }
  });

  async function onDeleteWaypoint(id) {
    if (state.busy) return;
    state.busy = true;
    try {
      await api.delWaypoint(id);
      const wpData = await api.waypoints();
      state.waypoints = wpData.waypoints;
      grid.setWaypoints(state.waypoints);
      renderWaypoints();
    } catch (e) {
      console.error(e);
      showToast('删除失败');
    } finally { state.busy = false; }
  }

  // ============================================
  grid.mount();
  stars.mount();
  loadAndPaint();

})();
