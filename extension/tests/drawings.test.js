// Plutus Companion — tests for the pure drawings helpers (shared/drawings.js).
// Run:  node --test extension/tests
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
  const ctx = {}; ctx.self = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'shared', 'drawings.js'), 'utf8'), ctx);
  return ctx.PlutusDrawings;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const line = (id, symbol, price, extra) => Object.assign({ id, name: 'horizontal_line', symbol, points: [{ time: 1790000000, price }], props: { linecolor: '#f00' } }, extra || {});
const keys = (D, list) => list.map(D.shapeKey).sort();

test('symbols: delayed-feed prefix and case are normalised', () => {
  const D = load();
  assert.equal(D.normSymbol('NSE_DLY:TCS'), 'NSE:TCS');
  assert.equal(D.normSymbol(' nasdaq:nvda '), 'NASDAQ:NVDA');
  assert.equal(D.normSymbol(null), '');
  assert.equal(D.storeKey('nse:tcs'), 'plutus_draw:NSE:TCS');
});

test('merge and sameSet go by shape and position, not style', () => {
  const D = load();
  const a = line('1', 'NSE:TCS', 2600), b = line('2', 'NSE:TCS', 2600, { props: { linecolor: '#0f0' } }), c = line('3', 'NSE:TCS', 2700);
  assert.equal(D.merge([a], [b, c]).length, 2);
  assert.equal(D.sameSet([a, c], [c, b]), true);
  assert.equal(D.sameSet([a], [a, c]), false);
  assert.notEqual(D.signature([a]), D.signature([b]));      // a restyle still counts as a change to save
  assert.equal(D.merge([{ name: '', points: [] }], [a]).length, 1);
});

test('arriving at a symbol with nothing on the chart: draw the saved set', () => {
  const D = load();
  const saved = [D.clean(line(null, 'NSE:TCS', 2600)), D.clean(line(null, 'NSE:TCS', 2700))];
  const p = D.plan({ current: 'NSE_DLY:TCS', lastReady: 'NSE:INFY', chart: [], stored: { 'NSE:TCS': saved } });
  assert.deepEqual(plain(p.removeIds), []);
  assert.equal(p.create.length, 2);
  assert.deepEqual(plain(p.saves), {});
});

test('drawings left on the chart for the symbol we came from are saved, then removed', () => {
  const D = load();
  const chart = [line('a', 'NSE:INFY', 1500), line('b', 'NSE:INFY', 1600)];
  const old = [D.clean(line(null, 'NSE:INFY', 1400))];            // deleted by the user since the last save
  const p = D.plan({ current: 'NSE:TCS', lastReady: 'NSE:INFY', chart, stored: { 'NSE:INFY': old } });
  assert.deepEqual(plain(p.removeIds), ['a', 'b']);
  assert.equal(p.saves['NSE:INFY'].length, 2);                    // complete working copy replaces the old set
  assert.equal(p.create.length, 0);
});

test('drawings of a symbol we were not tracking are merged into its saved set, never dropped', () => {
  const D = load();
  const chart = [line('a', 'NSE:WIPRO', 300)];
  const old = [D.clean(line(null, 'NSE:WIPRO', 250))];
  const p = D.plan({ current: 'NSE:TCS', lastReady: 'NSE:INFY', chart, stored: { 'NSE:WIPRO': old } });
  assert.equal(p.saves['NSE:WIPRO'].length, 2);
  assert.deepEqual(plain(p.removeIds), ['a']);
});

test('same symbol already on the chart: adopted as is, or rebuilt when the saved set has more', () => {
  const D = load();
  const chart = [line('a', 'NSE:TCS', 2600)];
  const adopt = D.plan({ current: 'NSE:TCS', lastReady: '', chart, stored: {} });
  assert.deepEqual(plain(adopt.removeIds), []);
  assert.equal(adopt.create.length, 0);
  assert.equal(adopt.saves['NSE:TCS'].length, 1);

  // nothing saved + repeats on the chart: adopted once
  const dup = D.plan({ current: 'NSE:TCS', lastReady: '', chart: [line('a', 'NSE:TCS', 2600), line('b', 'NSE:TCS', 2600)], stored: {} });
  assert.equal(dup.saves['NSE:TCS'].length, 1);
  assert.equal(dup.create.length, 1);
  assert.deepEqual(plain(dup.removeIds), ['a', 'b']);

  const stored = { 'NSE:TCS': [D.clean(line(null, 'NSE:TCS', 2600)), D.clean(line(null, 'NSE:TCS', 2900))] };
  const rebuild = D.plan({ current: 'NSE:TCS', lastReady: '', chart, stored });
  assert.deepEqual(plain(rebuild.removeIds), ['a']);
  assert.deepEqual(plain(keys(D, rebuild.create)), plain(keys(D, stored['NSE:TCS'])));
  assert.equal(rebuild.saves['NSE:TCS'], undefined);              // saved set already complete
});

test('a drawing whose symbol cannot be read blocks every move', () => {
  const D = load();
  const p = D.plan({ current: 'NSE:TCS', chart: [line('a', null, 2600)], stored: {} });
  assert.equal(p.blocked, 'unknown-symbol');
  assert.equal(D.plan({ current: '', chart: [], stored: {} }).blocked, 'no-symbol');
});

test('export file round trip; a wrong file is rejected', () => {
  const D = load();
  const rec = D.record('nse:tcs', [D.clean(line('x', 'NSE:TCS', 2600))], 1);
  const out = D.parseExport(JSON.stringify({ version: 1, drawings: { 'NSE:TCS': rec, 'NSE:EMPTY': { shapes: [] } } }));
  assert.deepEqual(Object.keys(out), ['NSE:TCS']);
  assert.equal(out['NSE:TCS'][0].id, undefined);
  assert.throws(() => D.parseExport('{"foo":1}'));
});

test('a redrawn line (time snapped to another bar) is the same drawing; the saved set is never merged with the chart', () => {
  const D = load();
  const saved = [D.clean(line(null, 'NSE:TCS', 2557.8))];
  const snapped = line('n1', 'NSE:TCS', 2557.8, { points: [{ time: 1791234567, price: 2557.8 }] });
  assert.equal(D.shapeKey(saved[0]), D.shapeKey(snapped));
  // an interrupted restore left the line on the chart: nothing to do, and certainly nothing to add
  const again = D.plan({ current: 'NSE:TCS', lastReady: '', chart: [snapped], stored: { 'NSE:TCS': saved } });
  assert.equal(again.create.length, 0);
  assert.deepEqual(plain(again.removeIds), []);
  // a saved set that already holds repeats is collapsed, and a chart full of repeats is rebuilt clean
  const dirty = [saved[0], saved[0], saved[0]];
  const fix = D.plan({ current: 'NSE:TCS', lastReady: '', chart: [snapped, Object.assign({}, snapped, { id: 'n2' })], stored: { 'NSE:TCS': dirty } });
  assert.equal(fix.create.length, 1);
  assert.deepEqual(plain(fix.removeIds), ['n1', 'n2']);
  assert.equal(fix.saves['NSE:TCS'].length, 1);
  // trend lines still differ by where they start
  const t1 = { name: 'trend_line', points: [{ time: 1790000000, price: 10 }, { time: 1795000000, price: 20 }] };
  const t2 = { name: 'trend_line', points: [{ time: 1780000000, price: 10 }, { time: 1795000000, price: 20 }] };
  assert.notEqual(D.shapeKey(t1), D.shapeKey(t2));
});
