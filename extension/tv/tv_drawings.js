/**
 * Plutus Companion — per-symbol chart drawings (content-script side).
 *
 * TradingView's free plan caps how many drawings an account may hold. This
 * keeps every symbol's drawings in chrome.storage.local and leaves only the
 * current symbol's drawings on the chart:
 *
 *   leave a symbol     -> its drawings are saved, then taken off the chart
 *                         (beforeSwitch — TradingView stops listing a symbol's
 *                         drawings once the chart shows another symbol, so
 *                         they can only be removed BEFORE the switch)
 *   arrive at a symbol -> this symbol's saved drawings are drawn   (reconcile)
 *   while on a symbol  -> whatever is on the chart is saved a moment after
 *                         each change                              (autosave)
 *
 * Nothing is removed from the chart before it is written to storage, and an
 * overwrite that shrinks a symbol's set keeps the previous set as a backup.
 * The chart itself is reached through tv_bridge.js (MAIN world).
 */
(function (root) {
  'use strict';
  const D = root.PlutusDrawings;
  const IN = 'plutus-bridge', OUT = 'plutus-cs';

  let opts = { enabled: () => true, auto: () => true, onChange() {}, onSymbol() {} };
  const state = {
    available: false,     // bridge answered
    symbol: '',           // chart symbol, normalised
    ready: '',            // symbol whose chart copy is complete (autosave allowed)
    lastReady: '',
    saved: 0,             // drawings stored for `symbol`
    onChart: 0,
    busy: false,
    msg: '', tone: '',    // tone: '' | ok | warn | error
    blocked: false,
  };
  let lastSig = null, runSeq = 0, saveTimer = null, reconcileTimer = null, started = false;
  let preCleared = '';   // symbol whose drawings beforeSwitch() just took off the chart
  let leftBehind = null; // {symbol, count}: drawings still in TradingView because the symbol changed outside the panel

  // ---- bridge ------------------------------------------------------------------
  let callId = 0;
  const pending = new Map();
  function call(op, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = 'px' + (++callId);
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('chart bridge did not answer')); }, timeoutMs || 4000);
      pending.set(id, { resolve, reject, timer });
      window.postMessage({ source: OUT, id, op, args: args || null }, location.origin);
    });
  }
  function onMessage(ev) {
    const m = ev.data;
    if (ev.source !== window || !m || m.source !== IN) return;
    if (m.event) {
      if (m.event === 'ready') state.available = true;
      try { opts.onSymbol(m.symbol); } catch (e) { /* ignore */ }
      schedule(m.event === 'ready' ? 50 : 150);
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id); clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error || 'chart bridge error'));
  }

  // ---- storage -----------------------------------------------------------------
  function alive() { try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch (e) { return false; } }
  function sget(keys) { return new Promise((res) => { if (!alive()) return res({}); try { chrome.storage.local.get(keys, (o) => res(o || {})); } catch (e) { res({}); } }); }
  function sset(obj) { return new Promise((res, rej) => { if (!alive()) return rej(new Error('extension was reloaded — refresh this tab')); try { chrome.storage.local.set(obj, () => { const err = chrome.runtime.lastError; if (err) rej(new Error(err.message)); else res(); }); } catch (e) { rej(e); } }); }
  function sremove(keys) { return new Promise((res) => { if (!alive()) return res(); try { chrome.storage.local.remove(keys, () => res()); } catch (e) { res(); } }); }

  async function loadSets(symbols) {
    const keys = symbols.map(D.storeKey);
    const got = await sget(keys);
    const out = {};
    symbols.forEach((s) => { const r = got[D.storeKey(s)]; out[D.normSymbol(s)] = (r && Array.isArray(r.shapes)) ? D.dedupe(r.shapes) : []; });
    return out;
  }
  /** Write sets; when a set shrinks, the previous one is kept as the backup for Undo. */
  async function saveSets(sets, before) {
    const obj = {};
    Object.keys(sets).forEach((sym) => {
      const prev = before && before[sym];
      if (prev && prev.length > sets[sym].length) obj[D.backupKey(sym)] = D.record(sym, prev);
      obj[D.storeKey(sym)] = D.record(sym, sets[sym]);
    });
    if (Object.keys(obj).length) await sset(obj);
  }

  function emit(msg, tone) {
    if (msg !== undefined) { state.msg = msg; state.tone = tone || ''; }
    try { opts.onChange(Object.assign({}, state)); } catch (e) { /* ignore */ }
  }
  const on = () => { try { return !!opts.enabled(); } catch (e) { return false; } };
  const auto = () => { try { return on() && !!opts.auto(); } catch (e) { return false; } };
  const mine = (cap, sym) => (cap.shapes || []).filter((sh) => D.normSymbol(sh.symbol) === sym);

  // ---- arrive at a symbol --------------------------------------------------------
  function schedule(ms) { clearTimeout(reconcileTimer); reconcileTimer = setTimeout(reconcile, ms == null ? 150 : ms); }

  async function reconcile() {
    if (!on()) { emit('', ''); return; }
    const my = ++runSeq;
    const stale = () => my !== runSeq;
    state.ready = ''; state.busy = true; emit();
    try {
      await call('whenReady', { ms: 4000 }, 6000);
      if (stale()) return;
      const cap = await call('capture');
      if (stale()) return;
      state.available = true;
      const cur = D.normSymbol(cap.symbol);
      state.symbol = cur;
      if (!cur) { emit('No chart symbol yet', 'warn'); return; }

      if (!auto()) {
        const sets = await loadSets([cur]);
        state.saved = sets[cur].length; state.onChart = (cap.shapes || []).length; state.blocked = false;
        emit('', '');
        return;
      }

      // The symbol changed without beforeSwitch() (TradingView's own search, a link, …): the
      // previous symbol's drawings are still in the TradingView layout and still count.
      if (state.lastReady && state.lastReady !== cur && preCleared !== state.lastReady && state.onChart > 0) leftBehind = { symbol: state.lastReady, count: state.onChart };
      if (leftBehind && leftBehind.symbol === cur) leftBehind = null;
      // After our own clear the chart was empty, so a drawing without a readable symbol can only be this symbol's.
      const chartShapes = (cap.shapes || []).map((sh) => (!D.normSymbol(sh.symbol) && preCleared && preCleared !== cur) ? Object.assign({}, sh, { symbol: cur }) : sh);
      preCleared = '';
      const syms = Array.from(new Set([cur].concat(chartShapes.map((sh) => D.normSymbol(sh.symbol)).filter(Boolean))));
      const stored = await loadSets(syms);
      const p = D.plan({ current: cur, lastReady: state.lastReady, chart: chartShapes, stored });
      if (p.blocked) {
        state.blocked = true; state.saved = stored[cur].length; state.onChart = (cap.shapes || []).length;
        emit(p.blocked === 'unknown-symbol' ? 'Auto paused: cannot tell which symbol some drawings belong to. Use Save / Restore.' : 'No chart symbol yet', 'warn');
        return;
      }
      state.blocked = false;

      await saveSets(p.saves, stored);                 // 1. storage first
      if (stale()) return;
      if (p.removeIds.length) await call('remove', { ids: p.removeIds });   // 2. only then take anything off the chart
      let res = { created: 0, failed: 0, errors: [] };
      if (p.create.length) res = await call('create', { shapes: p.create }, 20000);   // 3. draw this symbol's set
      if (stale()) return;

      // 4. the chart snaps points to bars: store what it now holds so later comparisons match exactly.
      const after = await call('capture');
      if (stale() || D.normSymbol(after.symbol) !== cur) return;
      const now = mine(after, cur);
      if (!res.failed && !D.sameSet(now, p.final)) await saveSets({ [cur]: now.map((sh) => D.clean(sh, cur)) }, { [cur]: p.final });
      state.saved = res.failed ? p.final.length : now.length;
      state.onChart = now.length;
      lastSig = D.signature(now);
      state.ready = cur; state.lastReady = cur;
      if (res.failed) emit(res.created + ' of ' + p.create.length + ' drawings restored (' + (res.errors[0] || 'TradingView refused the rest') + ')', 'warn');
      else if (leftBehind) emit(leftBehind.symbol + ' still holds ' + leftBehind.count + ' on TradingView — switch stocks from this panel so they are cleared', 'warn');
      else emit(p.create.length ? p.create.length + ' restored' : '', p.create.length ? 'ok' : '');
    } catch (e) {
      if (!stale()) emit(String(e.message || e), 'error');
    } finally {
      if (!stale()) { state.busy = false; emit(); }
    }
  }

  // ---- leave a symbol -----------------------------------------------------------
  /**
   * Called by the panel just before it switches the chart: save this symbol's drawings, then
   * take them off so they stop counting against TradingView's cap. Resolves quickly when there
   * is nothing to do; never rejects (a failure must not block the switch).
   */
  async function beforeSwitch() {
    if (!auto() || !state.available) return { cleared: 0 };
    clearTimeout(saveTimer); clearTimeout(reconcileTimer);
    runSeq++;                                              // cancel a reconcile that is still running
    state.busy = true;
    try {
      const cap = await call('capture', null, 1500);
      const cur = D.normSymbol(cap.symbol);
      if (!cur) return { cleared: 0 };
      const list = (cap.shapes || []).filter((sh) => { const s = D.normSymbol(sh.symbol); return !s || s === cur; });
      if (!list.length) { preCleared = cur; state.ready = ''; return { cleared: 0 }; }
      const before = await loadSets([cur]);
      const cleaned = list.map((sh) => D.clean(sh, cur));
      // A complete working copy replaces the saved set. A half-restored one (the stock was left
      // while its drawings were still being redrawn) is NOT saved: the saved set is already whole.
      if (state.ready === cur || !before[cur].length) await saveSets({ [cur]: D.dedupe(cleaned) }, before);   // storage first
      await call('remove', { ids: list.map((sh) => sh.id) }, 4000);
      preCleared = cur; state.ready = ''; lastSig = null; state.onChart = 0;
      if (leftBehind && leftBehind.symbol === cur) leftBehind = null;
      return { cleared: list.length };
    } catch (e) {
      emit('Could not clear before switching: ' + String(e.message || e), 'error');
      return { cleared: 0 };
    } finally { state.busy = false; }
  }

  // ---- while on a symbol ---------------------------------------------------------
  function touch(ms) { clearTimeout(saveTimer); saveTimer = setTimeout(() => autosave().catch(() => {}), ms == null ? 800 : ms); }

  async function autosave() {
    if (!auto() || !state.ready || state.busy || state.blocked) return;
    const cap = await call('capture');
    const cur = D.normSymbol(cap.symbol);
    if (cur !== state.ready) { schedule(50); return; }       // the symbol moved under us: reconcile handles it
    const now = mine(cap, cur);
    const sig = D.signature(now);
    state.onChart = now.length;
    if (sig === lastSig) return;
    const before = await loadSets([cur]);
    await saveSets({ [cur]: now.map((sh) => D.clean(sh, cur)) }, before);
    lastSig = sig; state.saved = now.length;
    emit('Saved', 'ok');
  }

  // ---- manual actions ------------------------------------------------------------
  async function guarded(fn) {
    if (state.busy) return;
    state.busy = true; emit();
    try { await fn(); } catch (e) { emit(String(e.message || e), 'error'); } finally { state.busy = false; emit(); }
  }
  /** Save what is on the chart for the current symbol (drawings with an unreadable symbol count as this symbol's). */
  function saveNow() {
    return guarded(async () => {
      const cap = await call('capture');
      const cur = D.normSymbol(cap.symbol);
      if (!cur) throw new Error('No chart symbol');
      const now = (cap.shapes || []).filter((sh) => { const s = D.normSymbol(sh.symbol); return !s || s === cur; });
      const before = await loadSets([cur]);
      await saveSets({ [cur]: now.map((sh) => D.clean(sh, cur)) }, before);
      state.symbol = cur; state.saved = now.length; state.onChart = now.length; lastSig = D.signature(now);
      emit(now.length + ' saved for ' + cur, 'ok');
    });
  }
  /** Replace this symbol's drawings on the chart with the saved set. */
  function restoreNow(fromBackup) {
    return guarded(async () => {
      const cap = await call('capture');
      const cur = D.normSymbol(cap.symbol);
      if (!cur) throw new Error('No chart symbol');
      let shapes;
      if (fromBackup) {
        const got = await sget([D.backupKey(cur)]);
        shapes = ((got[D.backupKey(cur)] || {}).shapes) || [];
        if (!shapes.length) throw new Error('No earlier set kept for ' + cur);
      } else {
        shapes = (await loadSets([cur]))[cur];
        if (!shapes.length) throw new Error('Nothing saved for ' + cur);
      }
      const ids = (cap.shapes || []).filter((sh) => { const s = D.normSymbol(sh.symbol); return !s || s === cur; }).map((sh) => sh.id);
      if (ids.length) await call('remove', { ids });
      const res = await call('create', { shapes }, 20000);
      if (fromBackup) await saveSets({ [cur]: shapes }, null);
      const after = await call('capture');
      const now = mine(after, cur);
      lastSig = res.failed ? lastSig : D.signature(now);
      if (!res.failed && auto()) await saveSets({ [cur]: now.map((sh) => D.clean(sh, cur)) }, null);
      state.symbol = cur; state.saved = shapes.length; state.onChart = now.length;
      emit(res.failed ? res.created + ' of ' + shapes.length + ' restored (' + (res.errors[0] || '') + ')' : res.created + ' restored', res.failed ? 'warn' : 'ok');
    });
  }
  /** Take this symbol's drawings off the chart; the saved set is untouched (manual mode only). */
  function clearChart() {
    return guarded(async () => {
      const cap = await call('capture');
      const cur = D.normSymbol(cap.symbol);
      const ids = (cap.shapes || []).filter((sh) => { const s = D.normSymbol(sh.symbol); return !s || s === cur; }).map((sh) => sh.id);
      if (ids.length) await call('remove', { ids });
      state.onChart = 0;
      emit(ids.length + ' taken off the chart', 'ok');
    });
  }

  async function allSets() {
    const all = await sget(null);
    const out = {};
    Object.keys(all).forEach((k) => { if (k.indexOf(D.PREFIX) === 0 && all[k] && Array.isArray(all[k].shapes) && all[k].shapes.length) out[k.slice(D.PREFIX.length)] = all[k]; });
    return out;
  }
  async function summary() {
    const sets = await allSets();
    const symbols = Object.keys(sets);
    return { symbols: symbols.length, drawings: symbols.reduce((n, s) => n + sets[s].shapes.length, 0) };
  }
  async function exportAll() {
    const sets = await allSets();
    const blob = new Blob([JSON.stringify({ app: 'plutus-companion', kind: 'drawings', version: 1, exported_at: new Date().toISOString(), drawings: sets }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'plutus-drawings-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    const n = Object.keys(sets).length;
    emit('Exported ' + n + ' symbol' + (n === 1 ? '' : 's'), 'ok');
    return n;
  }
  /** Merge a previously exported file into storage (existing drawings are kept). */
  async function importText(text) {
    const incoming = D.parseExport(text);
    const syms = Object.keys(incoming);
    const have = await loadSets(syms);
    const sets = {};
    syms.forEach((s) => { sets[s] = D.merge(have[s], incoming[s]); });
    await saveSets(sets, null);
    emit('Imported ' + syms.length + ' symbol' + (syms.length === 1 ? '' : 's'), 'ok');
    schedule(50);
    return syms.length;
  }

  // ---- lifecycle -----------------------------------------------------------------
  function init(o) {
    opts = Object.assign(opts, o || {});
    if (started) { schedule(50); return; }
    started = true;
    window.addEventListener('message', onMessage);
    // A drawing is finished with the mouse or the keyboard (Delete, text edits): look a moment later.
    document.addEventListener('pointerup', () => touch(800), true);
    document.addEventListener('keyup', () => touch(1200), true);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') touch(0); });
    setInterval(() => { if (document.visibilityState === 'visible') touch(0); }, 10000);
    // The bridge may have announced itself before this script ran: ask until it answers.
    let tries = 0;
    const poll = setInterval(() => {
      if (state.available || ++tries > 40) { clearInterval(poll); return; }
      call('info', null, 800).then((r) => { if (r && r.ready && !state.available) { state.available = true; clearInterval(poll); schedule(50); } }).catch(() => {});
    }, 750);
  }
  /** Settings changed (enabled / auto). */
  function refresh() { schedule(50); }

  root.PlutusTvDrawings = { init, refresh, state: () => Object.assign({}, state), saveNow, restoreNow, clearChart, beforeSwitch, exportAll, importText, summary, flush: () => autosave().catch(() => {}) };
})(typeof self !== 'undefined' ? self : this);
