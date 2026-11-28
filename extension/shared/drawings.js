/**
 * Plutus Companion — per-symbol chart drawings: pure helpers (no DOM, no chrome.*).
 *
 * The saved set in chrome.storage is the truth; the chart holds a working
 * copy of ONE symbol's drawings at a time. `plan()` decides, on arriving at a
 * symbol, what to save, what to take off the chart and what to draw.
 *
 * A shape is {id?, name, symbol, points:[{time, price}], props}. `name` is
 * TradingView's shape name ("trend_line", "horizontal_line", …).
 */
(function (root) {
  'use strict';

  const PREFIX = 'plutus_draw:';
  const BACKUP_PREFIX = 'plutus_drawbak:';

  /** "NSE_DLY:TCS" / " nse:tcs " -> "NSE:TCS". */
  function normSymbol(s) {
    if (s == null) return '';
    return String(s).trim().toUpperCase().replace(/^([A-Z0-9]+)_DLY:/, '$1:');
  }
  function storeKey(sym) { return PREFIX + normSymbol(sym); }
  function backupKey(sym) { return BACKUP_PREFIX + normSymbol(sym); }

  // A redrawn shape comes back with its points snapped to a bar, so identity must not depend on
  // the exact second: time is compared by day, and not at all where it means nothing.
  const TIMELESS = { horizontal_line: true };
  function pointKey(p, timeless) {
    const t = timeless || !p || p.time == null ? '' : Math.round(Number(p.time) / 86400);
    const v = p && p.price != null ? Number(Number(p.price).toPrecision(7)) : '';
    return t + ':' + v;
  }
  /** Identity of a drawing: what it is and where it sits (style is not part of it). */
  function shapeKey(sh) {
    const name = String((sh && sh.name) || '');
    return name + '|' + ((sh && sh.points) || []).map((p) => pointKey(p, !!TIMELESS[name])).join(';');
  }
  /** Drop repeats of the same drawing (first one wins). */
  function dedupe(list) { return merge(list, []); }
  /** What gets stored: no chart id, plain JSON only. */
  function clean(sh, symbol) {
    return {
      name: String(sh.name || ''),
      symbol: normSymbol(sh.symbol || symbol),
      points: (sh.points || []).map((p) => ({ time: Number(p.time), price: Number(p.price) })).filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price)),
      props: sh.props && typeof sh.props === 'object' ? sh.props : {},
    };
  }
  function usable(sh) { return !!(sh && sh.name && sh.points && sh.points.length); }

  /** Union by shapeKey; entries of `a` win. */
  function merge(a, b) {
    const seen = new Set(), out = [];
    (a || []).concat(b || []).forEach((sh) => {
      if (!usable(sh)) return;
      const k = shapeKey(sh);
      if (seen.has(k)) return;
      seen.add(k); out.push(sh);
    });
    return out;
  }
  function sameSet(a, b) {
    const ka = (a || []).filter(usable).map(shapeKey).sort();
    const kb = (b || []).filter(usable).map(shapeKey).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
  }
  /** Changes when a drawing is added, moved, removed or restyled. */
  function signature(shapes) {
    return (shapes || []).filter(usable).map((sh) => shapeKey(sh) + '#' + JSON.stringify(sh.props || {})).sort().join('\n');
  }

  /**
   * Arriving at `current`.
   *   chart    every drawing on the chart, each with its own symbol
   *   stored   {SYMBOL: [shapes]} for `current` and every symbol seen on the chart
   *   lastReady the symbol whose working copy on the chart is known to be complete
   * Returns {blocked} when a drawing's symbol is unknown (nothing may be moved),
   * else {saves:{SYMBOL:[shapes]}, removeIds:[], create:[], final:[]}.
   */
  function plan(args) {
    const current = normSymbol(args.current);
    const lastReady = normSymbol(args.lastReady);
    const stored = args.stored || {};
    const chart = (args.chart || []).filter(usable);
    if (!current) return { blocked: 'no-symbol' };
    if (chart.some((sh) => !normSymbol(sh.symbol))) return { blocked: 'unknown-symbol' };

    const groups = {};
    chart.forEach((sh) => { const k = normSymbol(sh.symbol); (groups[k] = groups[k] || []).push(sh); });

    const saves = {}, removeIds = [];
    Object.keys(groups).forEach((sym) => {
      if (sym === current) return;
      const mine = groups[sym].map((sh) => clean(sh, sym));
      // The symbol we just left carries its complete working copy; anything else is merged in, never dropped.
      saves[sym] = sym === lastReady ? mine : merge(stored[sym] || [], mine);
      groups[sym].forEach((sh) => { if (sh.id != null) removeIds.push(sh.id); });
    });

    // The saved set is the truth for the symbol being shown: the chart is rebuilt from it and never
    // merged into it (a merge doubles every line whenever a restore is interrupted). Only when
    // nothing is saved yet are the chart's own drawings adopted.
    const onChart = groups[current] || [];
    const have = dedupe(stored[current] || []);
    const final = have.length ? have : dedupe(onChart.map((sh) => clean(sh, current)));
    let create = [];
    if (!sameSet(final, onChart)) {
      onChart.forEach((sh) => { if (sh.id != null) removeIds.push(sh.id); });
      create = final;
    }
    if (!sameSet(final, stored[current] || [])) saves[current] = final;
    return { saves, removeIds, create, final };
  }

  /** Record written to storage. */
  function record(sym, shapes, now) {
    return { symbol: normSymbol(sym), shapes: (shapes || []).filter(usable), at: now || Date.now() };
  }
  /** Accepts an exported file ({version, drawings:{SYMBOL: record|[shapes]}}) -> {SYMBOL: [shapes]}; throws on a wrong shape. */
  function parseExport(json) {
    const obj = typeof json === 'string' ? JSON.parse(json) : json;
    const src = obj && obj.drawings;
    if (!src || typeof src !== 'object' || Array.isArray(src)) throw new Error('Not a Plutus drawings file');
    const out = {};
    Object.keys(src).forEach((k) => {
      const sym = normSymbol(k);
      const list = Array.isArray(src[k]) ? src[k] : (src[k] && src[k].shapes);
      if (!sym || !Array.isArray(list)) return;
      const shapes = list.map((sh) => clean(sh, sym)).filter(usable);
      if (shapes.length) out[sym] = shapes;
    });
    return out;
  }

  root.PlutusDrawings = {
    PREFIX, BACKUP_PREFIX, normSymbol, storeKey, backupKey,
    shapeKey, clean, merge, dedupe, sameSet, signature, plan, record, parseExport,
  };
})(typeof self !== 'undefined' ? self : this);
