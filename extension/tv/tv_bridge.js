/**
 * Plutus Companion — TradingView chart bridge. Runs in the page's MAIN world
 * (manifest "world": "MAIN") because the chart API lives on the page, not in
 * the content script's isolated world.
 *
 * It only talks to tv_drawings.js through window.postMessage and only uses
 * the chart's shape API: getAllShapes / getShapeById / createShape /
 * createMultipointShape / removeEntity / onSymbolChanged (verified on the live
 * chart 2026-11-27). No network, no storage.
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

  function remove(args) {
    const c = chart();
    if (!c) throw new Error('chart not ready');
    let removed = 0;
    ((args && args.ids) || []).forEach((id) => {
      try { c.removeEntity(id, { disableUndo: true }); removed++; } catch (e) { /* already gone */ }
    });
    return { removed };
  }

  async function create(args) {
    const c = chart();
    if (!c) throw new Error('chart not ready');
    const out = { created: 0, failed: 0, errors: [] };
    for (const sh of (args && args.shapes) || []) {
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
      try { if (typeof c.dataReady === 'function') c.dataReady(() => finish(true)); else finish(true); } catch (e) { finish(false); }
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

  const OPS = { capture, remove, create, whenReady, info };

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
