#!/usr/bin/env node
'use strict';
// Research: macro (super-agent roadmap, phase 4). Reads public data only and trades nothing.
//
//   NODE_USE_ENV_PROXY=1 node research/macro.js --cache <dir of research/crowding.js>
//
// Sources: Kraken's public daily bars (api.kraken.com OHLC, 720 days):
//  - EUR/USD, the dollar's strength (the dollar is about 58% of the DXY basket against the euro);
//  - PAXG/USD, tokenised gold, shown for information only.
// FRED (fred.stlouisfed.org), Stooq and CoinGecko refuse automated readers from cloud addresses, so
// the S&P 500, VIX and oil are not available. FRED returns an empty reply.
//
// PRE-REGISTERED before any result was seen (4 Dec 2026):
//  - Signal: EUR/USD's change over the last 20 complete days. A day's bar is used only after that
//    day has ended (no look-ahead).
//  - Rule: a strong dollar is risk-off for crypto, and a weak dollar is risk-on.
//    - No LONG while EUR/USD fell more than 2% over 20 days (the dollar strengthening).
//    - No SHORT while EUR/USD rose more than 2% (the dollar weakening).
//    Without data, the rule stays out of the way.
//  - Every engine strategy is run plain and filtered through the engine's own walk-forward
//    (X.train), with the same bars, costs, mood, funding and FOMC calendar as the agent.
//  - Adoption rule, written with phase 3's lesson in mind (one shared rule, no strategy copies).
//    The rule becomes ONE shared entry rule only if, across the 5 strategies that are positive
//    today (emaCross4h, trend4hCalm, emaCross4hMood, emaCross4hCrowd, trend4hCalmCrowd):
//    - at least 4 improve in BOTH tiers, and
//    - none loses more than 0.01R in either tier.
//    Otherwise the dollar is information only (the daily report).
const fs = require('fs');
const path = require('path');
const X = require('../metyu-exchange.js');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const LOOKBACK = 20;
const MOVE = .02;
const POSITIVE = ['emaCross4h', 'trend4hCalm', 'emaCross4hMood', 'emaCross4hCrowd', 'trend4hCalmCrowd'];

const args = { cache: 'research-cache' };
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const read = name => JSON.parse(fs.readFileSync(path.join(args.cache, name), 'utf8'));

async function kraken(pair) {
  const file = path.join(args.cache, `kraken-${pair}.json`);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1440`, { headers: { 'User-Agent': 'metyu-research' } });
  const body = await response.json();
  if (!response.ok || (body.error && body.error.length)) throw new Error(`Kraken ${pair}: ${response.status} ${body.error}`);
  const key = Object.keys(body.result).find(k => k !== 'last');
  const rows = body.result[key].map(r => [Number(r[0]) * 1000, Number(r[4])]).filter(([t, c]) => Number.isFinite(t) && c > 0);
  fs.writeFileSync(file, JSON.stringify(rows));
  return rows;
}
/** The change over the last `n` COMPLETE days at time t, from daily [start, close] rows; null if unknown. */
function changeAt(rows, t, n = LOOKBACK) {
  let k = -1;
  for (let lo = 0, hi = rows.length - 1; lo <= hi;) { const mid = (lo + hi) >> 1; if (rows[mid][0] + DAY <= t) { k = mid; lo = mid + 1; } else hi = mid - 1; }
  if (k < n) return null;
  return rows[k][1] / rows[k - n][1] - 1;
}

async function main() {
  const by = {};
  for (const symbol of X.SYMBOLS) { try { by[symbol] = read(`candles-${symbol}-17520.json`); } catch (error) { /* not cached */ } }
  const fundingBySymbol = {};
  for (const symbol of Object.keys(by)) { const coin = X.VENUES.hyperliquid.coins[symbol]; try { if (coin) fundingBySymbol[symbol] = read(`funding-${coin}.json`); } catch (error) { /* none */ } }
  const mood = read('fear-greed.json');
  const eurusd = await kraken('EURUSD');
  const gold = await kraken('PAXGUSD');
  const first = Math.min(...Object.values(by).map(c => c[0].t));
  const last = Math.max(...Object.values(by).map(c => c[c.length - 1].t));
  let known = 0; let strong = 0; let weak = 0;
  for (let t = first; t <= last; t += DAY) { const c = changeAt(eurusd, t); if (c === null) continue; known += 1; if (c < -MOVE) strong += 1; if (c > MOVE) weak += 1; }
  console.log(`EUR/USD: ${eurusd.length} days · signal known on ${known} days of the window · dollar strong (no longs) ${(100 * strong / known).toFixed(1)}% · dollar weak (no shorts) ${(100 * weak / known).toFixed(1)}%`);
  console.log(`Gold (PAXG) now: 20-day change ${(100 * changeAt(gold, last + DAY)).toFixed(1)}% · EUR/USD now: ${(100 * changeAt(eurusd, last + DAY)).toFixed(1)}% (information)`);

  let filterOn = false;
  let depth = 0;
  const skipped = { long: 0, short: 0 };
  for (const [name, strategy] of Object.entries(X.STRATEGIES)) {
    const plain = strategy.signal;
    const tf = X.timeframeOf(name);
    strategy.signal = function filtered(candles, ind, i, params, context) {
      depth += 1;
      let signal;
      try { signal = plain.call(this, candles, ind, i, params, context); } finally { depth -= 1; }
      if (!signal || !filterOn || depth > 0) return signal;
      const change = changeAt(eurusd, candles[i].t + tf * HOUR);
      if (change === null) return signal;
      if (signal.side === 'LONG' && change < -MOVE) { skipped.long += 1; return null; }
      if (signal.side === 'SHORT' && change > MOVE) { skipped.short += 1; return null; }
      return signal;
    };
  }
  const now = last + HOUR;
  const market = by['BTC-USD'];
  const tier = name => Object.fromEntries(Object.entries(by).filter(([symbol]) => X.tierOf(symbol) === name));
  const runs = {};
  for (const on of [false, true]) {
    filterOn = on;
    for (const name of ['core', 'satellite']) runs[`${name}-${on ? 'macro' : 'plain'}`] = X.train(tier(name), { now, market, mood, fundingBySymbol });
  }
  console.log(`Signals skipped (all grid points): ${skipped.long} longs, ${skipped.short} shorts\n`);
  const fmt = g => `${g.meanR >= 0 ? '+' : ''}${g.meanR.toFixed(3)}R (${g.trades})`;
  console.log('Strategy           | core: plain → dollar-filtered | satellite: plain → dollar-filtered');
  let improved = 0; let worstLoss = 0;
  for (const name of Object.keys(X.STRATEGIES)) {
    const cells = ['core', 'satellite'].map(t => [runs[`${t}-plain`].strategies[name].gate, runs[`${t}-macro`].strategies[name].gate]);
    console.log(`${name.padEnd(18)} | ${cells.map(([p, c]) => `${fmt(p)} → ${fmt(c)}`).join(' | ')}`);
    if (POSITIVE.includes(name)) {
      if (cells.every(([p, c]) => c.meanR > p.meanR)) improved += 1;
      for (const [p, c] of cells) worstLoss = Math.min(worstLoss, c.meanR - p.meanR);
    }
  }
  const adopt = improved >= 4 && worstLoss >= -.01;
  console.log(`\nPre-registered rule: ${improved}/5 positive strategies better in both tiers, worst change ${worstLoss.toFixed(3)}R → ${adopt ? 'ADOPT as one shared entry rule' : 'information only'}`);
}

main().catch(error => { console.error(error); process.exit(1); });
