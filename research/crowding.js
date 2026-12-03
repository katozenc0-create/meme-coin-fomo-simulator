#!/usr/bin/env node
'use strict';
// Research: "never join a crowded side" (super-agent roadmap, phase 2). Reads public data only and
// trades nothing.
//
//   NODE_USE_ENV_PROXY=1 node research/crowding.js [--cache dir] [--bars 17520]
//
// PRE-REGISTERED before any result was seen (4 Dec 2026):
//  - The crowd is read from Hyperliquid's real hourly funding:
//    - positive funding: longs pay shorts;
//    - negative funding: shorts pay longs.
//    The signal is the coin's mean hourly funding over the 24 hours that ended BEFORE the decision
//    (no look-ahead).
//  - A LONG is skipped when that mean is above 0.00375%/h, three times Hyperliquid's 0.00125%/h
//    baseline: longs are crowded and paying heavily.
//  - A SHORT is skipped when that mean is below 0: shorts are crowded and paying.
//  - Without funding data (a coin not listed yet), the filter stays out of the way.
//  - Every engine strategy is run twice, plain and filtered, through the engine's own walk-forward
//    (X.train) on the same bars, costs and mood. The two tiers are trained separately, as in the
//    agent.
//  - Adoption rule: a filtered strategy becomes a LEARNING CANDIDATE only if its out-of-sample
//    mean is
//    - above the plain one in BOTH tiers, and
//    - positive in BOTH tiers.
//    Otherwise the filter is information only. The evidence gate is never changed.
const fs = require('fs');
const path = require('path');
const X = require('../metyu-exchange.js');
const { makeGetJson } = require('../exchange-autopilot.js');

const HOUR = 3600000;
const INFO = 'https://api.hyperliquid.xyz/info';
const CROWDED_LONG = .0000375;
const CROWDED_SHORT = 0;

const args = { cache: 'research-cache', bars: 17520 };
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
fs.mkdirSync(args.cache, { recursive: true });
const cached = async (name, load) => {
  const file = path.join(args.cache, name);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const value = await load();
  fs.writeFileSync(file, JSON.stringify(value));
  return value;
};

async function post(body, tries = 6) {
  for (let k = 0; k < tries; k += 1) {
    const response = await fetch(INFO, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.ok) return response.json();
    await new Promise(resolve => setTimeout(resolve, 2000 * (k + 1)));
  }
  throw new Error(`Hyperliquid info failed for ${JSON.stringify(body)}`);
}
async function fundingHistory(coin, from, to) {
  const out = [];
  let start = from;
  while (start < to) {
    const rows = await post({ type: 'fundingHistory', coin, startTime: start, endTime: to });
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) out.push([Number(row.time), Number(row.fundingRate)]);
    const last = Number(rows[rows.length - 1].time);
    if (last <= start) break;
    start = last + 1;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  const seen = new Set();
  return out.filter(([t, r]) => Number.isFinite(r) && !seen.has(t) && seen.add(t)).sort((a, b) => a[0] - b[0]);
}

/** Mean hourly funding over [t - 24h, t) from sorted [time, rate] rows (prefix sums), or null. */
function fundingReader(rows) {
  const times = rows.map(r => r[0]);
  const prefix = [0];
  for (const [, rate] of rows) prefix.push(prefix[prefix.length - 1] + rate);
  const lowerBound = t => { let lo = 0; let hi = times.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; } return lo; };
  return t => {
    const a = lowerBound(t - 24 * HOUR);
    const b = lowerBound(t);
    return b - a >= 12 ? (prefix[b] - prefix[a]) / (b - a) : null;
  };
}

async function main() {
  const getJson = makeGetJson({ retries: 3 });
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const bySymbol = {};
  for (const symbol of X.SYMBOLS) {
    try {
      bySymbol[symbol] = await cached(`candles-${symbol}-${args.bars}.json`, async () => X.closedCandles((await X.fetchCandles(getJson, symbol, { granularity: 3600, bars: Number(args.bars), now })).candles, HOUR, now));
      process.stderr.write(`${symbol} ${bySymbol[symbol].length} bars\n`);
    } catch (error) { process.stderr.write(`${symbol}: ${error.message}\n`); }
  }
  const from = Math.min(...Object.values(bySymbol).map(c => c[0].t));
  const readers = {};
  for (const symbol of Object.keys(bySymbol)) {
    const coin = X.VENUES.hyperliquid.coins[symbol];
    if (!coin) continue;
    const rows = await cached(`funding-${coin}.json`, () => fundingHistory(coin, from - 2 * 24 * HOUR, now));
    readers[symbol] = fundingReader(rows);
    process.stderr.write(`${coin} ${rows.length} funding hours\n`);
  }
  const mood = await cached('fear-greed.json', async () => X.parseFearGreed(await getJson('https://api.alternative.me/fng/?limit=0')));

  // Which coin is a candle array? (Train aggregates 4h bars into new arrays: match the first bar.)
  const owner = new Map();
  for (const [symbol, candles] of Object.entries(bySymbol)) for (const c of candles) owner.set(`${c.t}|${c.o}`, symbol);
  const arraySymbol = new WeakMap();
  const symbolOf = candles => {
    if (!arraySymbol.has(candles)) arraySymbol.set(candles, owner.get(`${candles[0].t}|${candles[0].o}`) || null);
    return arraySymbol.get(candles);
  };

  // The filter, wrapped around every strategy (switched on for the second run only).
  let filterOn = false;
  let depth = 0;   // a strategy that calls another (trend4hCalm -> trend) is filtered once, at its own timeframe
  const blocked = { long: 0, short: 0, passed: 0 };
  const studied = Object.keys(X.STRATEGIES).filter(name => !name.endsWith('Crowd'));   // the engine's own filtered copies are not re-studied
  for (const [name, strategy] of Object.entries(X.STRATEGIES).filter(([name]) => studied.includes(name))) {
    const plain = strategy.signal;
    const tf = X.timeframeOf(name);
    strategy.signal = function filtered(candles, ind, i, params, context) {
      depth += 1;
      let signal;
      try { signal = plain.call(this, candles, ind, i, params, context); } finally { depth -= 1; }
      if (!signal || !filterOn || depth > 0) return signal;
      const symbol = symbolOf(candles);
      const read = symbol && readers[symbol];
      const funding = read ? read(candles[i].t + tf * HOUR) : null;
      if (funding === null) return signal;
      if (signal.side === 'LONG' && funding > CROWDED_LONG) { blocked.long += 1; return null; }
      if (signal.side === 'SHORT' && funding < CROWDED_SHORT) { blocked.short += 1; return null; }
      blocked.passed += 1;
      return signal;
    };
  }

  const market = bySymbol['BTC-USD'];
  const tier = name => Object.fromEntries(Object.entries(bySymbol).filter(([symbol]) => X.tierOf(symbol) === name));
  const runs = {};
  for (const on of [false, true]) {
    filterOn = on;
    for (const name of ['core', 'satellite']) runs[`${name}-${on ? 'crowd' : 'plain'}`] = X.train(tier(name), { now, market, mood });
  }

  // How often is a coin "crowded"? (Share of hours, all coins.)
  let hours = 0; let longCrowd = 0; let shortCrowd = 0;
  for (const [symbol, read] of Object.entries(readers)) {
    for (const c of bySymbol[symbol]) { const f = read(c.t); if (f === null) continue; hours += 1; if (f > CROWDED_LONG) longCrowd += 1; if (f < CROWDED_SHORT) shortCrowd += 1; }
  }
  console.log(`Funding coverage: ${Object.keys(readers).length} coins, ${hours} coin-hours · crowded long ${(100 * longCrowd / hours).toFixed(1)}% · crowded short ${(100 * shortCrowd / hours).toFixed(1)}%`);
  console.log(`Signals in the filtered run: ${blocked.passed} passed · ${blocked.long} longs and ${blocked.short} shorts skipped (in-sample and out-of-sample, all grid points)\n`);
  const fmt = g => `${g.meanR >= 0 ? '+' : ''}${g.meanR.toFixed(3)}R (${g.trades}) [${g.ci[0].toFixed(2)}, ${g.ci[1].toFixed(2)}]`;
  const candidates = [];
  console.log('Strategy           | core: plain → crowd-filtered                          | satellite: plain → crowd-filtered');
  for (const name of studied) {
    const cells = ['core', 'satellite'].map(t => [runs[`${t}-plain`].strategies[name].gate, runs[`${t}-crowd`].strategies[name].gate]);
    console.log(`${name.padEnd(18)} | ${cells.map(([p, c]) => `${fmt(p)} → ${fmt(c)}`).join(' | ')}`);
    if (cells.every(([p, c]) => c.meanR > p.meanR && c.meanR > 0)) candidates.push(name);
  }
  console.log(`\nPre-registered rule (better than plain AND positive in both tiers): ${candidates.length ? candidates.join(', ') : 'no candidate'}`);
}

main().catch(error => { console.error(error); process.exit(1); });
