#!/usr/bin/env node
'use strict';
// Research round 2 for flat (range) markets, owner's choice on decision day (2 Dec 2026).
// Formed ONLY on the 2018-2024 history episodes (cached), never on the training window. All costs.
//   node research/range-v2.js <episodes.json>   ({ episodeId: { symbol: hourly candles } })
//
// H-A  Regime-gated reversion (1h): trade back to the middle of the Bollinger band only while
//      BITCOIN's 4-hour trend reads "range" and the coin's own ADX is low. Round 1 (range-hypotheses.js)
//      had no market-regime filter; this tests whether the filter is what was missing.
// H-B  Cross-sectional, market-neutral (daily): every day at 00:00 UTC rank the coins by their past
//      return; long the weakest and short the strongest (reversal) or the reverse (momentum), equal
//      dollars, held 24 h. Direction-free by construction, so a flat market should not hurt it.
const fs = require('fs');
const X = require('../metyu-exchange.js');
const H = require('../metyu-history.js');

const HOUR = X.HOUR;
const COST = 2 * (X.COSTS.feeRate + X.COSTS.slippage);         // one leg, in and out, per unit notional
const FUNDING_DAY = 3 * X.COSTS.fundingPer8h;                   // conservative: always paid

function runReversion(candles, btcTrend, params, from) {
  const ind = X.computeIndicators(candles);
  const trades = [];
  let i = Math.max(from, X.WARMUP);
  while (i < candles.length - 1) {
    const c = candles[i];
    const a = ind.atr[i], adx = ind.adx.adx[i], up = ind.bb.upper[i], lo = ind.bb.lower[i], mid = ind.bb.mid[i], r = ind.rsi[i];
    const regime = params.regime ? X.marketTrendAt(btcTrend, c.t + HOUR) : 'range';
    let s = null;
    if (regime === 'range' && Number.isFinite(a) && adx < params.maxAdx) {
      if (c.c < lo && r < params.rsiLow) s = { side: 'LONG', stop: c.c - params.stopAtr * a, target: mid };
      else if (c.c > up && r > 100 - params.rsiLow) s = { side: 'SHORT', stop: c.c + params.stopAtr * a, target: mid };
    }
    if (!s) { i += 1; continue; }
    const next = candles[i + 1];
    const shift = next.o - c.c;
    const sized = X.sizePosition({ side: s.side, price: next.o, stop: s.stop + shift, target: s.target + shift, riskAmount: 100, maxMargin: 1e9, maxLeverage: 1 });
    if (!sized) { i += 1; continue; }
    const position = { ...sized, openedAt: next.t, atr: a };
    const result = X.replayPosition(position, candles.slice(i + 1), { trail: false });
    if (!result.exit) break;
    trades.push({ r: X.settle(position, result.exit.price, result.exit.at).r });
    i = Math.max(i + 1, candles.findIndex(k => k.t === result.exit.at) + 1);
  }
  return trades;
}

/** Daily long-short: returns per day (fraction of the gross notional, after costs and funding). */
function runCrossSection(coins, btcTrend, { lookbackDays, holdDays = 1, mode, regimeOnly, from }) {
  const byTime = coins.map(candles => new Map(candles.map(k => [k.t, k])));
  const days = [];
  const start = Math.max(...coins.map(c => c[0].t)) + lookbackDays * 24 * HOUR;
  const end = Math.min(...coins.map(c => c[c.length - 1].t)) - holdDays * 24 * HOUR;
  for (let t = Math.ceil(Math.max(start, from) / (24 * HOUR)) * 24 * HOUR; t <= end; t += holdDays * 24 * HOUR) {
    if (regimeOnly && X.marketTrendAt(btcTrend, t) !== 'range') continue;
    const rows = byTime.map(m => ({ now: m.get(t), past: m.get(t - lookbackDays * 24 * HOUR), later: m.get(t + holdDays * 24 * HOUR) })).filter(x => x.now && x.past && x.later);
    if (rows.length < 4) continue;
    rows.forEach(x => { x.past_ret = x.now.o / x.past.o - 1; x.fwd = x.later.o / x.now.o - 1; });
    rows.sort((p, q) => p.past_ret - q.past_ret);
    const weak = rows[0], strong = rows[rows.length - 1];
    const [long, short] = mode === 'reversal' ? [weak, strong] : [strong, weak];
    // Half the gross notional each side; one round trip per holding period, funding every day.
    days.push(((long.fwd - short.fwd) / 2 - COST) / holdDays - FUNDING_DAY);
  }
  return days;
}

const mean = xs => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
const tstat = xs => { const m = mean(xs); const sd = Math.sqrt(mean(xs.map(x => (x - m) ** 2))); return xs.length > 1 && sd > 0 ? m / (sd / Math.sqrt(xs.length)) : 0; };

function main(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const episodes = H.EPISODES.filter(e => data[e.id]);
  console.log('H-A regime-gated reversion (1h), mean R by kind of market (trades)');
  for (const regime of [false, true]) for (const maxAdx of [20, 25]) for (const rsiLow of [25, 30]) for (const stopAtr of [1.5, 2.5]) {
    const params = { regime, maxAdx, rsiLow, stopAtr };
    const byKind = {};
    for (const e of episodes) {
      const btc = data[e.id]['BTC-USD'];
      const trend = btc ? X.marketTrendSeries(btc) : [];
      for (const candles of Object.values(data[e.id])) {
        const start = candles.findIndex(k => k.t >= Date.parse(e.from));
        (byKind[e.kind] = byKind[e.kind] || []).push(...runReversion(candles, trend, params, start));
      }
    }
    const all = Object.values(byKind).flat();
    const mr = ts => mean((ts || []).map(t => t.r));
    console.log(`  ${JSON.stringify(params).padEnd(56)} ${H.KINDS.map(k => `${k} ${mr(byKind[k]).toFixed(2)}R(${(byKind[k] || []).length})`).join('  ')}  ALL ${mr(all).toFixed(3)}R(${all.length})`);
  }
  console.log('H-B cross-sectional long-short (after costs), mean % per day by kind (periods), t-stat over periods');
  for (const mode of ['reversal', 'momentum']) for (const [lookbackDays, holdDays] of [[1, 1], [3, 1], [7, 1], [7, 7], [14, 7]]) for (const regimeOnly of [false, true]) {
    const byKind = {};
    for (const e of episodes) {
      const coins = Object.values(data[e.id]);
      const btc = data[e.id]['BTC-USD'];
      const trend = btc ? X.marketTrendSeries(btc) : [];
      (byKind[e.kind] = byKind[e.kind] || []).push(...runCrossSection(coins, trend, { lookbackDays, holdDays, mode, regimeOnly, from: Date.parse(e.from) }));
    }
    const all = Object.values(byKind).flat();
    console.log(`  ${mode.padEnd(8)} lookback ${lookbackDays}d hold ${holdDays}d${regimeOnly ? ' (BTC range only)' : '                 '} ${H.KINDS.map(k => `${k} ${(100 * mean(byKind[k] || [])).toFixed(2)}%(${(byKind[k] || []).length})`).join('  ')}  ALL ${(100 * mean(all)).toFixed(3)}%(${all.length}) t=${tstat(all).toFixed(2)}`);
  }
}

if (require.main === module) main(process.argv[2]);
module.exports = { runReversion, runCrossSection };
