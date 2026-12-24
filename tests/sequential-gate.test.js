'use strict';
// The sequential evidence gate (opt-in): pre-registered family, forward trades only, Holm.
const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../metyu-exchange.js');

const W = 7 * X.DAY;
const START = Date.UTC(2027, 0, 4); // a Monday
function rng(seed) { return X.createRng(seed); }
/** Forward trades of one strategy: `perWeek` trades a week (varying), each +2R or -1R with mean `edge`. */
function forward(strategy, edge, seed, weeks, { perWeek = 8, tier = 'core' } = {}) {
  const r = rng(seed); const p = (edge + 1) / 3; const out = [];
  for (let k = 0; k < weeks; k += 1) {
    const n = Math.max(1, Math.round(perWeek * (.5 + r())));
    for (let i = 0; i < n; i += 1) {
      const opened = START + k * W + (i + 1) * 3600000;
      out.push({ strategy, tier, r: r() < p ? 2 : -1, risk: 100, openedAt: new Date(opened).toISOString(), closedAt: new Date(opened + 6 * 3600000).toISOString() });
    }
  }
  return out;
}
const registry = names => ({ registeredAt: new Date(START).toISOString(), candidates: names.map(strategy => ({ tier: 'core', strategy })) });
/** The first completed week after which the candidate's gate is open, or null within `weeks`. */
function weeksToOpen(history, reg, name, weeks) {
  for (let k = 12; k <= weeks; k += 1) {
    const result = X.sequentialGate(history, reg, { now: START + k * W + 1 });
    if (result.rows.find(row => row.strategy === name).open) return k;
  }
  return null;
}

test('sequential gate: the default mode stays classic', () => {
  assert.equal(X.RULES.gateMode, 'classic');
  assert.equal(X.SEQUENTIAL_GATE.minTrades, X.RULES.minTrades, 'the same 30-trade bar');
  assert.equal(X.SEQUENTIAL_GATE.minWeeks, X.RULES.minWeeks, 'the same 12-week bar');
  assert.equal(X.SEQUENTIAL_GATE.alpha, .05);
});

test('sequential gate: a known edge opens within a year in most runs', () => {
  const reg = registry(['edge', 'nullA', 'nullB']);
  const times = [];
  for (let seed = 1; seed <= 20; seed += 1) {
    const history = [...forward('edge', .3, seed, 60), ...forward('nullA', 0, 1000 + seed, 60), ...forward('nullB', 0, 2000 + seed, 60)];
    times.push(weeksToOpen(history, reg, 'edge', 52));
  }
  const opened = times.filter(t => t !== null);
  assert.ok(opened.length >= 15, `+0.3R at ~8 trades a week opened in ${opened.length}/20 runs within 52 weeks`);
  assert.ok(opened.every(t => t >= 12), 'never before the 12-week bar');
});

test('sequential gate: series without an edge stay closed (family-wise error <= 5%)', () => {
  const reg = registry(['a', 'b', 'c']);
  let falseOpen = 0;
  const runs = 100;
  for (let seed = 1; seed <= runs; seed += 1) {
    const history = [...forward('a', 0, seed, 104), ...forward('b', 0, 500 + seed, 104), ...forward('c', -.05, 900 + seed, 104)];
    const result = X.sequentialGate(history, reg, { now: START + 104 * W + 1 });
    // The running peak makes the last check cover every earlier one.
    if (result.rows.some(row => row.rejected)) falseOpen += 1;
  }
  assert.ok(falseOpen <= 5, `${falseOpen}/${runs} runs falsely rejected a no-edge null over two years of checks`);
});

test('sequential gate: only trades opened after registration and weeks already over count', () => {
  const reg = registry(['s']);
  const before = forward('s', 1, 7, 10).map(t => ({ ...t, openedAt: new Date(Date.parse(t.openedAt) - 20 * W).toISOString(), closedAt: new Date(Date.parse(t.closedAt) - 20 * W).toISOString() }));
  const after = forward('s', 0, 8, 3);
  const result = X.sequentialGate([...before, ...after], reg, { now: START + 2 * W + 1 });
  assert.equal(result.rows[0].weeks, 2, 'the third week is still running');
  assert.equal(result.rows[0].trades, after.filter(t => Date.parse(t.closedAt) < START + 2 * W).length);
});

test('sequential gate: Holm opens the second candidate at alpha / (m - 1) after the first', () => {
  const reg = registry(['x', 'y', 'z']);
  const history = [...forward('x', 1, 1, 40), ...forward('y', 1, 2, 40), ...forward('z', 0, 3, 40)];
  const result = X.sequentialGate(history, reg, { now: START + 40 * W + 1 });
  const [x, y, z] = result.rows;
  assert.equal(x.open && y.open, true, 'two strong edges both open');
  assert.equal(z.open, false);
  assert.deepEqual([x.threshold, y.threshold].sort((a, b) => a - b), [.05 / 3, .05 / 2]);
});

test('sequential gate: a week below the floor retires the candidate', () => {
  const e = X.eProcess([.5, .5, -2, 2, 2, 2]);
  assert.equal(e.retired, true);
  assert.equal(e.wealth, 0);
});

test('registration: small family, ranked by the training lower bound, proven losers left out', () => {
  const g = (lo, hi, trades = 200) => ({ gate: { open: false, trades, weeks: 40, ci: [lo - .2, hi + .2], ci95: [lo, hi] } });
  const model = { strategies: { a: g(-.05, .2), b: g(-.3, -.01), c: g(-.02, .3), d: g(-.4, .1, 10) }, satellite: { strategies: { a: g(-.1, .15), e: g(-.2, .05) } } };
  const reg = X.registerCandidates(model, { now: START });
  assert.deepEqual(reg.candidates, [{ tier: 'core', strategy: 'c' }, { tier: 'core', strategy: 'a' }, { tier: 'satellite', strategy: 'a' }, { tier: 'satellite', strategy: 'e' }]);
  assert.equal(reg.registeredAt, new Date(START).toISOString());
});

test('apply: classic mode only adds information; sequential mode decides and keeps the classic verdict', () => {
  const model = () => ({ strategies: { edge: { gate: { open: false, trades: 300, ci: [-.1, .4] } }, other: { gate: { open: true, trades: 300, ci: [.05, .5] } } } });
  const reg = registry(['edge']);
  const result = X.sequentialGate(forward('edge', 1, 4, 30), reg, { now: START + 30 * W + 1 });
  assert.equal(result.rows[0].open, true);
  const classic = X.applySequentialGate(model(), result, { mode: 'classic' });
  assert.equal(classic.strategies.edge.gate.open, false);
  assert.equal(classic.strategies.edge.gate.sequential.open, true);
  const sequential = X.applySequentialGate(model(), result, { mode: 'sequential' });
  assert.equal(sequential.strategies.edge.gate.open, true);
  assert.equal(sequential.strategies.other.gate.open, false, 'not registered: closed in sequential mode');
  assert.equal(sequential.strategies.other.gate.classicOpen, true);
  X.applySequentialGate(sequential, result, { mode: 'sequential' });
  assert.equal(sequential.strategies.other.gate.classicOpen, true, 'applying twice keeps the original verdict');
  assert.equal(X.sequentialGate([], { candidates: [] }), null);
});
