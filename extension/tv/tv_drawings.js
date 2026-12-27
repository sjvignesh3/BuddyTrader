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
    usage: null,          // {count, others:[{symbol,count}], cooling} — what TradingView itself counts
    sweep: null,          // {done, total, symbol} while a sweep walks the stocks
  };
  let lastSig = null, runSeq = 0, saveTimer = null, reconcileTimer = null, started = false;
  let preCleared = '';   // symbol whose drawings beforeSwitch() just took off the chart
  let leftBehind = null; // {symbol, count}: drawings still in TradingView because the symbol changed outside the panel
  let partial = '';      // symbol whose restore was cut short: its chart copy is incomplete, so saves only ADD to the saved set
  let retryTimer = null; const retries = {};
  let sweepOn = false, sweepStop = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const short = (sym) => String(sym || '').split(':').pop();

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
  function schedule(ms) { if (sweepOn) return; clearTimeout(reconcileTimer); reconcileTimer = setTimeout(reconcile, ms == null ? 150 : ms); }

  /** Ask TradingView what it counts against the cap (the chart plus what its server stores for other symbols). */
  async function readUsage() {
    try {
      const u = await call('usage', null, 1500);
      if (!u || !u.known) { state.usage = null; return null; }
      const by = {};
      Object.keys(u.others || {}).forEach((k) => { const n = D.normSymbol(k); if (n) by[n] = (by[n] || 0) + u.others[k]; });
      const others = Object.keys(by).map((k) => ({ symbol: k, count: by[k] })).sort((a, b) => b.count - a.count);
      state.usage = { count: u.count, others, cooling: u.cooling || 0, autosave: u.autosave };
    } catch (e) { state.usage = null; }
    return state.usage;
  }
  function heldText() {
    const o = (state.usage && state.usage.others) || [];
    if (!o.length) return '';
    return o.slice(0, 3).map((x) => short(x.symbol) + ' ' + x.count).join(', ') + (o.length > 3 ? ' +' + (o.length - 3) + ' more' : '');
  }
  function coolText() {
    const ms = (state.usage && state.usage.cooling) || 0;
    return ms > 0 ? 'TradingView paused saving for ~' + Math.max(1, Math.ceil(ms / 60000)) + ' min (too many changes), so drawings cleared meanwhile still count' : '';
  }
  /** A restore that TradingView cut short is tried again once the reason is gone (not while other stocks hold the room). */
  function retryLater(cur) {
    clearTimeout(retryTimer);
    const n = retries[cur] || 0;
    const cool = (state.usage && state.usage.cooling) || 0;
    if (n >= 3 || (!cool && heldText())) return;
    retries[cur] = n + 1;
    retryTimer = setTimeout(() => { if (state.symbol === cur && partial === cur && !sweepOn) schedule(0); }, cool ? cool + 4000 : 30000);
  }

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
      const bad = res.failed > 0 || !!res.stopped;
      if (!bad && !D.sameSet(now, p.final)) await saveSets({ [cur]: now.map((sh) => D.clean(sh, cur)) }, { [cur]: p.final });
      partial = bad ? cur : '';
      state.saved = bad ? p.final.length : now.length;
      state.onChart = now.length;
      lastSig = D.signature(now);
      state.ready = cur; state.lastReady = cur;
      await readUsage();
      if (stale()) return;
      const held = heldText();
      if (bad) {
        const why = coolText() || (held ? 'TradingView still holds ' + held + ' for other stocks — press Sweep' : (res.errors[0] || 'TradingView refused the rest'));
        emit(res.created + ' of ' + p.create.length + ' drawings restored: ' + why, 'warn');
        retryLater(cur);
      } else {
        retries[cur] = 0;
        if (held && coolText()) emit(coolText() + ' (' + held + ')', 'warn');
        else if (held) emit('TradingView still holds ' + held + ' — press Sweep to save and clear them', 'warn');
        else if (leftBehind && !state.usage) emit(leftBehind.symbol + ' still holds ' + leftBehind.count + ' on TradingView — switch stocks from this panel so they are cleared', 'warn');
        else emit(p.create.length ? p.create.length + ' restored' : '', p.create.length ? 'ok' : '');
      }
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
  function beforeSwitch() { return leave(false); }
  async function leave(force) {
    if ((!force && !auto()) || !state.available || (sweepOn && !force)) return { cleared: 0 };
    clearTimeout(saveTimer); clearTimeout(reconcileTimer); clearTimeout(retryTimer);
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
      // One whose restore TradingView cut short only ADDS to the saved set (what was drawn meanwhile).
      if (partial === cur) await saveSets({ [cur]: D.merge(before[cur], cleaned) }, before);
      else if (state.ready === cur || !before[cur].length) await saveSets({ [cur]: D.dedupe(cleaned) }, before);   // storage first
      // The bridge waits until TradingView has SAVED the removal: its cap counts what its server
      // stores for other symbols, so a removal that is not saved before the switch keeps counting.
      const r = await call('remove', { ids: list.map((sh) => sh.id) }, 6000);
      preCleared = cur; state.ready = ''; lastSig = null; state.onChart = 0; partial = '';
      if (leftBehind && leftBehind.symbol === cur) leftBehind = null;
      return { cleared: list.length, saved: r && r.saved, cooling: (r && r.cooling) || 0 };
    } catch (e) {
      emit('Could not clear before switching: ' + String(e.message || e), 'error');
      return { cleared: 0 };
    } finally { state.busy = false; }
  }

  // ---- while on a symbol ---------------------------------------------------------
  function touch(ms) { clearTimeout(saveTimer); saveTimer = setTimeout(() => autosave().catch(() => {}), ms == null ? 800 : ms); }

  async function autosave() {
    if (!auto() || !state.ready || state.busy || state.blocked || sweepOn) return;
    const cap = await call('capture');
    const cur = D.normSymbol(cap.symbol);
    if (cur !== state.ready) { schedule(50); return; }       // the symbol moved under us: reconcile handles it
    const now = mine(cap, cur);
    const sig = D.signature(now);
    state.onChart = now.length;
    if (sig === lastSig) return;
    const before = await loadSets([cur]);
    const cleaned = now.map((sh) => D.clean(sh, cur));
    const next = partial === cur ? D.merge(before[cur], cleaned) : cleaned;
    await saveSets({ [cur]: next }, before);
    lastSig = sig; state.saved = next.length;
    await readUsage();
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

  // ---- sweep: walk stocks, save what TradingView holds for each, take it off -----------
  async function waitSymbol(sym, ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      try {
        const got = D.normSymbol((await call('info', null, 800)).symbol);
        if (got === sym || (got && short(got) === short(sym))) return true;
      } catch (e) { /* keep waiting */ }
      await sleep(150);
    }
    return false;
  }
  /** On a stock during a sweep: keep its drawings (the saved set wins, the chart copy becomes the Undo set), then clear them. */
  async function collect() {
    await call('whenReady', { ms: 4000 }, 6000);
    const cap = await call('capture');
    const cur = D.normSymbol(cap.symbol);
    const list = (cap.shapes || []).filter((sh) => { const s = D.normSymbol(sh.symbol); return !s || s === cur; });
    if (!cur || !list.length) return { symbol: cur, onChart: 0, adopted: false, cooling: 0 };
    const before = await loadSets([cur]);
    const cleaned = D.dedupe(list.map((sh) => D.clean(sh, cur)));
    const adopted = !before[cur].length;
    if (adopted) await saveSets({ [cur]: cleaned }, before);
    else if (!D.sameSet(cleaned, before[cur])) await sset({ [D.backupKey(cur)]: D.record(cur, cleaned) });
    const r = await call('remove', { ids: list.map((sh) => sh.id) }, 6000);
    return { symbol: cur, onChart: list.length, adopted, cooling: (r && r.cooling) || 0 };
  }
  /**
   * Visit stocks one by one so nothing is left on TradingView but the current stock's drawings.
   *   o.go(symbol)  switches the chart (the panel's own switcher)
   *   o.symbols     stocks to visit; omitted = every stock TradingView says still holds drawings
   * Returns {visited, cleared, adopted, skipped[], stopped, total}.
   */
  async function sweep(o) {
    const res = { visited: 0, cleared: 0, adopted: 0, skipped: [], stopped: '', total: 0 };
    if (sweepOn || !state.available || !o || typeof o.go !== 'function') { res.stopped = 'unavailable'; return res; }
    sweepOn = true; sweepStop = false;
    clearTimeout(saveTimer); clearTimeout(reconcileTimer); clearTimeout(retryTimer); runSeq++;
    let origin = '';
    try {
      origin = D.normSymbol((await call('info', null, 1500)).symbol);
      const first = await leave(true);                     // the stock on screen: saved and cleared like any switch
      state.busy = true;
      let list = o.symbols;
      if (!list) { await readUsage(); list = ((state.usage && state.usage.others) || []).map((x) => x.symbol); }
      list = Array.from(new Set(list.map(D.normSymbol).filter(Boolean))).filter((x) => x !== origin);
      res.total = list.length;
      if (first.cooling) res.stopped = 'cooling';
      for (let i = 0; i < list.length && !res.stopped; i++) {
        if (sweepStop) { res.stopped = 'stopped'; break; }
        state.sweep = { done: i, total: list.length, symbol: list[i] };
        emit('Sweep ' + (i + 1) + '/' + list.length + ' · ' + short(list[i]), '');
        o.go(list[i]);
        if (!(await waitSymbol(list[i], 8000))) { res.skipped.push(list[i]); continue; }
        const r = await collect();
        res.visited++; res.cleared += r.onChart; if (r.adopted && r.onChart) res.adopted++;
        if (r.cooling) res.stopped = 'cooling';             // TradingView stopped saving: going on would only pile up unsaved removals
        await sleep(200);
      }
    } catch (e) { res.error = String(e.message || e); }
    try {
      if (origin && res.total) { o.go(origin); await waitSymbol(origin, 8000); }
    } catch (e) { /* stay where we are */ }
    sweepOn = false; state.sweep = null; state.busy = false; preCleared = ''; leftBehind = null; state.ready = '';
    await readUsage();
    emit(res.error ? 'Sweep stopped: ' + res.error : (res.stopped === 'cooling' ? coolText() || 'TradingView paused saving — try the sweep again in a few minutes' : ''), res.error || res.stopped === 'cooling' ? 'warn' : '');
    schedule(200);                                         // redraw the stock we came back to
    return res;
  }
  function stopSweep() { sweepStop = true; }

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

  root.PlutusTvDrawings = { init, refresh, state: () => Object.assign({}, state), saveNow, restoreNow, clearChart, beforeSwitch, sweep, stopSweep, exportAll, importText, summary, flush: () => autosave().catch(() => {}) };
})(typeof self !== 'undefined' ? self : this);
