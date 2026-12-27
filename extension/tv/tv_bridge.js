/**
 * Plutus Companion — TradingView chart bridge. Runs in the page's MAIN world
 * (manifest "world": "MAIN") because the chart API lives on the page, not in
 * the content script's isolated world.
 *
 * It only talks to tv_drawings.js through window.postMessage and only uses
 * the chart's shape API: getAllShapes / getShapeById / createShape /
 * createMultipointShape / removeEntity / onSymbolChanged (verified on the live
 * chart 2026-11-27), plus a guarded read of the chart's drawings counter and
 * line-tool saver (verified 2026-12-23) so a removal is saved before the
 * symbol changes. No network of its own, no storage.
 *
 *   in : {source:'plutus-cs', id, op, args}
 *   out: {source:'plutus-bridge', id, ok, result|error}
 *        {source:'plutus-bridge', event:'symbol', symbol}
 */
(function () {
  'use strict';
  if (window.__plutusTvBridge) return;
  window.__plutusTvBridge = true;

  const IN = 'plutus-cs', OUT = 'plutus-bridge';

  function chart() {
    try {
      const api = window.TradingViewApi;
      return api && typeof api.activeChart === 'function' ? api.activeChart() : null;
    } catch (e) { return null; }
  }
  function chartSymbol(c) {
    try {
      const ext = typeof c.symbolExt === 'function' ? c.symbolExt() : null;
      if (ext) {
        if (ext.pro_name) return String(ext.pro_name);
        if (ext.full_name) return String(ext.full_name);
        if (ext.exchange && ext.symbol) return ext.exchange + ':' + ext.symbol;
      }
      if (typeof c.symbol === 'function') return String(c.symbol() || '');
    } catch (e) { /* fall through */ }
    return '';
  }
  function json(v) { try { return JSON.parse(JSON.stringify(v)); } catch (e) { return null; } }

  /** Which symbol a drawing belongs to: its own property first, the chart model as a fallback. */
  function shapeSymbol(c, id, props) {
    if (props && typeof props.symbol === 'string' && props.symbol) return props.symbol;
    try {
      const model = c._chartWidget.model().model();
      const tool = model.getLineToolById ? model.getLineToolById(id) : model.dataSourceForId(id);
      if (tool) {
        if (typeof tool.symbol === 'function') { const s = tool.symbol(); if (typeof s === 'string' && s) return s; }
        const st = typeof tool.state === 'function' ? tool.state(false) : null;
        const s2 = st && st.state && st.state.symbol;
        if (typeof s2 === 'string' && s2) return s2;
      }
    } catch (e) { /* unknown */ }
    return null;
  }

  function capture() {
    const c = chart();
    if (!c) throw new Error('chart not ready');
    const shapes = [];
    (c.getAllShapes() || []).forEach((item) => {
      if (!item || item.id == null || !item.name) return;
      try {
        const api = c.getShapeById(item.id);
        const props = json(api.getProperties()) || {};
        const points = (json(api.getPoints()) || []).map((p) => ({ time: p.time, price: p.price }));
        shapes.push({ id: String(item.id), name: String(item.name), symbol: shapeSymbol(c, item.id, props), points, props });
      } catch (e) { /* a shape that cannot be read is left alone */ }
    });
    return { symbol: chartSymbol(c), shapes };
  }

  // ---- TradingView's own bookkeeping (private fields: every read is guarded) ------------
  // The drawings cap is NOT counted from what is on the chart. TradingView counts the drawings
  // on the chart PLUS the drawings its server still stores for the layout's other symbols, and
  // that stored list only shrinks when a removal has actually been saved. Saving is skipped
  // while autosave is off and for 5 minutes after the server refused a save (too many changes).
  function internals(c) {
    try {
      const model = c._chartWidget.model().model();
      const sync = typeof model.lineToolsSynchronizer === 'function' ? model.lineToolsSynchronizer() : null;
      const lim = typeof model.drawingsLimit === 'function' ? model.drawingsLimit() : null;
      return { model, sync: sync || null, counter: (lim && lim.counter) || null };
    } catch (e) { return { model: null, sync: null, counter: null }; }
  }
  const COOL_MS = 300000;
  function cooling(sync) {
    try {
      if (!sync || sync._lastBanTime == null) return 0;
      return Math.max(0, Math.round(COOL_MS - (performance.now() - sync._lastBanTime)));
    } catch (e) { return 0; }
  }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  function within(promise, ms) { return Promise.race([Promise.resolve(promise).then(() => true, () => false), sleep(ms).then(() => false)]); }

  /** Push pending drawing changes (our removals) to TradingView now instead of at its next autosave. */
  async function settle(c, ms) {
    const { sync } = internals(c);
    if (!sync) return { saved: null, cooling: 0 };
    let saved = null;
    try {
      const p = typeof sync.flushPendingSavings === 'function' ? sync.flushPendingSavings() : null;
      saved = p ? await within(p, ms || 2500) : true;
      if (saved && typeof sync.hasPendingSaveRequests === 'function') {
        const until = Date.now() + 1500;
        while (sync._pendingSaveRequestsCounter > 0 && Date.now() < until) await sleep(60);
      }
    } catch (e) { saved = false; }
    const cool = cooling(sync);
    return { saved: cool ? false : saved, cooling: cool };
  }

  /** What TradingView counts against the cap, and which other symbols still hold drawings. */
  function usage() {
    const c = chart();
    if (!c) return { known: false };
    const { model, sync, counter } = internals(c);
    if (!counter) return { known: false, cooling: cooling(sync) };
    const out = { known: true, count: null, others: {}, cooling: cooling(sync), autosave: null };
    try { out.count = Number(counter.count()); } catch (e) { out.known = false; }
    try { out.autosave = sync && typeof sync._isAutosaveEnabled === 'function' ? !!sync._isAutosaveEnabled() : null; } catch (e) { /* unknown */ }
    try {
      const series = model.mainSeries();
      counter._storageDrawings.forEach((v) => {
        const sym = v && v.symbol;
        if (!sym) return;
        let same = false;
        try { same = !!series.symbolSameAsCurrent(sym); } catch (e) { /* treat as another symbol */ }
        if (!same) out.others[sym] = (out.others[sym] || 0) + 1;
      });
    } catch (e) { /* list unavailable: the total is still useful */ }
    return out;
  }

  let createGen = 0;   // bumped by remove(): a restore still running must stop, or it re-adds what was just cleared

  async function remove(args) {
    const c = chart();
    if (!c) throw new Error('chart not ready');
    createGen++;
    let removed = 0;
    ((args && args.ids) || []).forEach((id) => {
      try { c.removeEntity(id, { disableUndo: true }); removed++; } catch (e) { /* already gone */ }
    });
    const res = (args && args.settle === false) ? { saved: null, cooling: 0 } : await settle(c, args && args.ms);
    return { removed, saved: res.saved, cooling: res.cooling };
  }

  async function create(args) {
    const c = chart();
    if (!c) throw new Error('chart not ready');
    const out = { created: 0, failed: 0, errors: [], stopped: false };
    const gen = ++createGen, startSymbol = chartSymbol(c);
    for (const sh of (args && args.shapes) || []) {
      // The stock was left (or cleared) while restoring: anything drawn now would be left behind.
      if (gen !== createGen || chartSymbol(c) !== startSymbol) { out.stopped = true; break; }
      try {
        const props = sh.props && typeof sh.props === 'object' ? sh.props : {};
        const points = (sh.points || []).map((p) => ({ time: Number(p.time), price: Number(p.price) }));
        if (!points.length) throw new Error('no points');
        const opts = { shape: sh.name, overrides: props, disableUndo: true, disableSelection: true, filled: props.filled === undefined ? true : !!props.filled };
        if (typeof props.text === 'string' && props.text) opts.text = props.text;
        const id = points.length === 1 ? await c.createShape(points[0], opts) : await c.createMultipointShape(points, opts);
        if (id == null) throw new Error('not created');
        try { c.getShapeById(id).setProperties(props); } catch (e) { /* overrides already applied most of it */ }
        out.created++;
      } catch (e) {
        out.failed++;
        if (out.errors.length < 5) out.errors.push(String(sh.name) + ': ' + String((e && e.message) || e));
      }
    }
    return out;
  }

  /** Resolves once the chart has bars for the current symbol (or after `ms`). */
  function whenReady(args) {
    const ms = Math.max(200, Number(args && args.ms) || 4000);
    return new Promise((resolve) => {
      const c = chart();
      if (!c) { resolve({ ready: false }); return; }
      let done = false;
      const finish = (ready) => { if (!done) { done = true; resolve({ ready, symbol: chartSymbol(c) }); } };
      // Bars first, then the symbol's own drawings: TradingView loads those separately, and a
      // capture taken before they arrive would miss them (and a restore would then double them).
      const drawingsLoaded = async () => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          const { sync } = internals(c);
          let waiting = false;
          try { waiting = !!(sync && typeof sync.hasPendingLoadRequests === 'function' && sync.hasPendingLoadRequests()); } catch (e) { waiting = false; }
          if (!waiting) break;
          await sleep(80);
        }
        finish(true);
      };
      try { if (typeof c.dataReady === 'function') c.dataReady(() => { drawingsLoaded(); }); else drawingsLoaded(); } catch (e) { finish(false); }
      setTimeout(() => finish(false), ms);
    });
  }

  function info() {
    const c = chart();
    if (!c) return { ready: false };
    let count = null;
    try { count = (c.getAllShapes() || []).length; } catch (e) { /* ignore */ }
    return { ready: true, symbol: chartSymbol(c), count };
  }

  const OPS = { capture, remove, create, whenReady, info, usage };

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.source !== IN || !m.op) return;
    const reply = (ok, payload) => window.postMessage(Object.assign({ source: OUT, id: m.id, ok }, ok ? { result: payload } : { error: payload }), location.origin);
    const fn = OPS[m.op];
    if (!fn) { reply(false, 'unknown op'); return; }
    try {
      Promise.resolve(fn(m.args)).then((r) => reply(true, r), (e) => reply(false, String((e && e.message) || e)));
    } catch (e) { reply(false, String((e && e.message) || e)); }
  });

  // Symbol changes, straight from the chart (the active chart object changes with multi-chart layouts).
  let subscribed = null;
  function watch() {
    const c = chart();
    if (!c || c === subscribed || typeof c.onSymbolChanged !== 'function') return;
    try {
      c.onSymbolChanged().subscribe(null, () => window.postMessage({ source: OUT, event: 'symbol', symbol: chartSymbol(c) }, location.origin));
      subscribed = c;
      window.postMessage({ source: OUT, event: 'ready', symbol: chartSymbol(c) }, location.origin);
    } catch (e) { /* retry on the next tick */ }
  }
  watch();
  setInterval(watch, 2000);
})();
