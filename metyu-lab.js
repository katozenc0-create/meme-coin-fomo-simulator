'use strict';
// Metyu strategy lab: many different strategy FAMILIES, run the same way on the 2018-2024 history
// episodes (metyu-history.js), never the training window, against one promotion rule written down
// BEFORE any run:
//
//   a candidate is PROMOTED only if, on the episodes, it has 30+ trades, a mean above +0.05R, and a
//   positive mean in at least 3 of the 4 kinds of market (crash, bear, bull, range).
//
// The agent runs the lab weekly with the history stress test (--stress-days). Promotion is only a
// screen: it never adds a strategy. A promoted family that is not in the engine is reported as a NEW
// CANDIDATE; the daily steward judges it on the training window with the evidence gate and adds it in
// a reviewed pull request only if it is not proven to lose (docs/STEWARD.md). Automatically trying
// variants and adopting the winners would be multiple testing the gate cannot see.
const X = require('./metyu-exchange.js');
const H = require('./metyu-history.js');

const PROMOTION = Object.freeze({ minTrades: 30, minMeanR: .05, minKindsPositive: 3 });

/** The same mechanics as X.backtest: signal on a closed bar, entry at the next open, all costs. */
function run(candles, signal, params, from, { useTarget = true } = {}) {
  const ind = X.computeIndicators(candles);
  const trades = [];
  let i = Math.max(from, X.WARMUP);
  while (i < candles.length - 1) {
    const s = signal(candles, ind, i, params);
    if (!s) { i += 1; continue; }
    const next = candles[i + 1];
    const shift = next.o - candles[i].c;
    const sized = X.sizePosition({ side: s.side, price: next.o, stop: s.stop + shift, target: s.target + shift, riskAmount: 100, maxMargin: 1e9, maxLeverage: 1 });
    if (!sized) { i += 1; continue; }
    const position = { ...sized, openedAt: next.t, atr: ind.atr[i] };
    const result = X.replayPosition(position, candles.slice(i + 1), { useTarget, timeStopHours: params.timeStopHours || X.RULES.timeStopHours });
    if (!result.exit) break;
    trades.push({ side: s.side, r: X.settle(position, result.exit.price, result.exit.at).r });
    i = Math.max(i + 1, candles.findIndex(c => c.t === result.exit.at) + 1);
  }
  return trades;
}

const highest = (c, from, to) => Math.max(...c.slice(from, to).map(b => b.h));
const lowest = (c, from, to) => Math.min(...c.slice(from, to).map(b => b.l));

const FAMILIES = {
  // 1. Channel breakout on slow bars (the "turtle" idea): a new N-bar high/low, any volume.
  'channel breakout': {
    timeframes: [4, 24],
    grid: [{ n: 20, stopAtr: 2, targetAtr: 6 }, { n: 55, stopAtr: 2, targetAtr: 6 }],
    signal(c, ind, i, p) {
      if (i < p.n + 1) return null;
      const hi = highest(c, i - p.n, i); const lo = lowest(c, i - p.n, i); const a = ind.atr[i];
      if (c[i].c > hi) return { side: 'LONG', stop: c[i].c - p.stopAtr * a, target: c[i].c + p.targetAtr * a };
      if (c[i].c < lo) return { side: 'SHORT', stop: c[i].c + p.stopAtr * a, target: c[i].c - p.targetAtr * a };
      return null;
    }
  },
  // 2. Volatility squeeze: Bollinger bandwidth at its lowest of the last 120 bars, then a close outside.
  'volatility squeeze': {
    timeframes: [1, 4],
    grid: [{ look: 120, stopAtr: 1.5, targetAtr: 4 }, { look: 120, stopAtr: 2.5, targetAtr: 6 }],
    signal(c, ind, i, p) {
      if (i < p.look + 2) return null;
      const width = k => (ind.bb.upper[k] - ind.bb.lower[k]) / ind.bb.mid[k];
      let minPrev = Infinity;
      for (let k = i - p.look; k < i - 1; k += 1) minPrev = Math.min(minPrev, width(k));
      if (!(width(i - 1) <= minPrev)) return null;                 // the squeeze was on the previous bar
      const a = ind.atr[i];
      if (c[i].c > ind.bb.upper[i]) return { side: 'LONG', stop: c[i].c - p.stopAtr * a, target: c[i].c + p.targetAtr * a };
      if (c[i].c < ind.bb.lower[i]) return { side: 'SHORT', stop: c[i].c + p.stopAtr * a, target: c[i].c - p.targetAtr * a };
      return null;
    }
  },
  // 3. Short-term pullback in a long-term trend (RSI-2 style): buy a deep 2-bar dip above EMA200, sell
  //    a sharp pop below it; the target is the EMA20.
  'deep pullback in trend': {
    timeframes: [1, 4],
    grid: [{ rsi2: 10, stopAtr: 2 }, { rsi2: 5, stopAtr: 3 }],
    signal(c, ind, i, p) {
      if (i < 3) return null;
      const closes = c.slice(i - 2, i + 1).map(b => b.c);
      let up = 0; let down = 0;
      for (let k = 1; k < closes.length; k += 1) { const d = closes[k] - closes[k - 1]; if (d > 0) up += d; else down -= d; }
      const rsi2 = up + down > 0 ? 100 * up / (up + down) : 50;
      const a = ind.atr[i]; const price = c[i].c;
      if (price > ind.ema200[i] && rsi2 <= p.rsi2 && ind.ema20[i] - price > .5 * a) return { side: 'LONG', stop: price - p.stopAtr * a, target: ind.ema20[i] };
      if (price < ind.ema200[i] && rsi2 >= 100 - p.rsi2 && price - ind.ema20[i] > .5 * a) return { side: 'SHORT', stop: price + p.stopAtr * a, target: ind.ema20[i] };
      return null;
    }
  },
  // 4. Moving-average cross on slow bars: EMA20 crosses EMA50, in the direction of EMA200.
  'EMA cross': {
    timeframes: [4, 24],
    grid: [{ stopAtr: 2.5, targetAtr: 6 }, { stopAtr: 3.5, targetAtr: 9 }],
    signal(c, ind, i, p) {
      if (i < 2) return null;
      const a = ind.atr[i]; const price = c[i].c;
      const crossUp = ind.ema20[i - 1] <= ind.ema50[i - 1] && ind.ema20[i] > ind.ema50[i];
      const crossDown = ind.ema20[i - 1] >= ind.ema50[i - 1] && ind.ema20[i] < ind.ema50[i];
      if (crossUp && price > ind.ema200[i]) return { side: 'LONG', stop: price - p.stopAtr * a, target: price + p.targetAtr * a };
      if (crossDown && price < ind.ema200[i]) return { side: 'SHORT', stop: price + p.stopAtr * a, target: price - p.targetAtr * a };
      return null;
    }
  },
  // 5. Exhaustion fade: a bar of 3+ ATR range closing near its extreme after a long run, faded back
  //    toward the EMA20 (capitulation/blow-off).
  'exhaustion fade': {
    timeframes: [1, 4],
    grid: [{ rangeAtr: 3, stopAtr: 1.5 }, { rangeAtr: 4, stopAtr: 2 }],
    signal(c, ind, i, p) {
      const a = ind.atr[i - 1]; const b = c[i];
      if (!(a > 0) || b.h - b.l < p.rangeAtr * a) return null;
      const closePos = (b.c - b.l) / (b.h - b.l);
      if (closePos < .25 && b.c < ind.ema50[i] - 2 * a) return { side: 'LONG', stop: b.l - p.stopAtr * a, target: ind.ema20[i] };
      if (closePos > .75 && b.c > ind.ema50[i] + 2 * a) return { side: 'SHORT', stop: b.h + p.stopAtr * a, target: ind.ema20[i] };
      return null;
    }
  },
  // Added 3 Dec 2026 (the owner asked to widen strategy development before the 14 Dec decision).
  // 6. MACD momentum: the MACD histogram turns positive (negative) while ADX shows a real trend, in
  //    the direction of EMA200.
  'MACD momentum': {
    timeframes: [4, 24],
    grid: [{ minAdx: 25, stopAtr: 2.5, targetAtr: 6 }, { minAdx: 20, stopAtr: 3, targetAtr: 8 }],
    signal(c, ind, i, p) {
      if (i < 2) return null;
      const h0 = ind.macd.hist[i - 1], h1 = ind.macd.hist[i], a = ind.atr[i], price = c[i].c;
      if (!Number.isFinite(h0) || !Number.isFinite(h1) || !(ind.adx.adx[i] >= p.minAdx)) return null;
      if (h0 <= 0 && h1 > 0 && price > ind.ema200[i]) return { side: 'LONG', stop: price - p.stopAtr * a, target: price + p.targetAtr * a };
      if (h0 >= 0 && h1 < 0 && price < ind.ema200[i]) return { side: 'SHORT', stop: price + p.stopAtr * a, target: price - p.targetAtr * a };
      return null;
    }
  },
  // 7. Narrow-range breakout (NR7): the narrowest bar of the last 7, then a close beyond its high/low,
  //    in the direction of EMA50 (a quiet bar before a move).
  'narrow-range breakout': {
    timeframes: [4, 24],
    grid: [{ look: 7, stopAtr: 1.5, targetAtr: 4 }, { look: 7, stopAtr: 2.5, targetAtr: 6 }],
    signal(c, ind, i, p) {
      if (i < p.look + 2) return null;
      const prev = c[i - 1], range = b => b.h - b.l;
      for (let k = i - p.look; k < i - 1; k += 1) if (range(c[k]) <= range(prev)) return null;
      const a = ind.atr[i], price = c[i].c;
      if (price > prev.h && price > ind.ema50[i]) return { side: 'LONG', stop: price - p.stopAtr * a, target: price + p.targetAtr * a };
      if (price < prev.l && price < ind.ema50[i]) return { side: 'SHORT', stop: price + p.stopAtr * a, target: price - p.targetAtr * a };
      return null;
    }
  },
  // 8. Keltner trend ride: a close beyond EMA20 +/- k ATR while EMA50 is on the same side of EMA200
  //    (a strong push inside an established trend).
  'Keltner trend': {
    timeframes: [4, 24],
    grid: [{ k: 1.5, stopAtr: 2.5, targetAtr: 6 }, { k: 2, stopAtr: 3, targetAtr: 8 }],
    signal(c, ind, i, p) {
      if (i < 2) return null;
      const a = ind.atr[i], price = c[i].c, prevPrice = c[i - 1].c;
      const upper = j => ind.ema20[j] + p.k * ind.atr[j], lower = j => ind.ema20[j] - p.k * ind.atr[j];
      if (ind.ema50[i] > ind.ema200[i] && price > upper(i) && prevPrice <= upper(i - 1)) return { side: 'LONG', stop: price - p.stopAtr * a, target: price + p.targetAtr * a };
      if (ind.ema50[i] < ind.ema200[i] && price < lower(i) && prevPrice >= lower(i - 1)) return { side: 'SHORT', stop: price + p.stopAtr * a, target: price - p.targetAtr * a };
      return null;
    }
  },
  // Added 14 Dec 2026, written down before any run (the owner asked to speed up the search for an edge,
  // without loosening the gate). The 4 families promoted so far were all trend followers, and all 4
  // lost on the training window, so these three are deliberately not trend entries.
  // 9. Volume-climax reversal: a liquidation-style bar (range 2.5+ ATR on 3x+ the 20-bar mean volume)
  //    closing near its extreme, then the NEXT bar closes back past its midpoint; trade the reversal
  //    toward the EMA20.
  'volume climax reversal': {
    timeframes: [1, 4],
    grid: [{ volMult: 3, stopAtr: 1 }, { volMult: 4, stopAtr: 1.5 }],
    signal(c, ind, i, p) {
      if (i < 22) return null;
      const k = i - 1, b = c[k], a = ind.atr[k - 1];
      if (!(a > 0) || b.h - b.l < 2.5 * a) return null;
      let vol = 0;
      for (let j = k - 20; j < k; j += 1) vol += c[j].v;
      if (!(vol > 0) || b.v < p.volMult * vol / 20) return null;
      const mid = (b.h + b.l) / 2, closePos = (b.c - b.l) / (b.h - b.l), price = c[i].c, target = ind.ema20[i];
      if (closePos < .25 && price > mid && target > price) return { side: 'LONG', stop: Math.min(b.l, c[i].l) - p.stopAtr * a, target };
      if (closePos > .75 && price < mid && target < price) return { side: 'SHORT', stop: Math.max(b.h, c[i].h) + p.stopAtr * a, target };
      return null;
    }
  },
  // 10. UTC-day range breakout: the high/low of the first 8 hours of the UTC day (Asia), then the first
  //     hourly close beyond it before 20:00 UTC, in the direction of EMA200 (hourly bars only).
  'UTC-day range breakout': {
    timeframes: [1],
    grid: [{ hours: 8, stopAtr: 1.5, targetAtr: 3 }, { hours: 8, stopAtr: 2, targetAtr: 5 }],
    signal(c, ind, i, p) {
      const t = c[i].t, hour = new Date(t).getUTCHours();
      if (hour < p.hours || hour >= 20 || i < 24) return null;
      const dayStart = t - hour * 3600000;
      const box = c.slice(i - hour, i - hour + p.hours);
      if (box.length !== p.hours || box[0].t !== dayStart) return null;
      const hi = Math.max(...box.map(b => b.h)), lo = Math.min(...box.map(b => b.l));
      const before = c.slice(i - hour + p.hours, i);                 // already broken out today: no second entry
      if (before.some(b => b.c > hi || b.c < lo)) return null;
      const a = ind.atr[i], price = c[i].c;
      if (price > hi && price > ind.ema200[i]) return { side: 'LONG', stop: price - p.stopAtr * a, target: price + p.targetAtr * a };
      if (price < lo && price < ind.ema200[i]) return { side: 'SHORT', stop: price + p.stopAtr * a, target: price - p.targetAtr * a };
      return null;
    }
  },
  // 11. Failed breakout: a new 20-bar high (low) that closes back inside the range on the next bar is a
  //     trap; trade the other way toward the middle of the range.
  'failed breakout': {
    timeframes: [1, 4],
    grid: [{ n: 20, stopAtr: 1 }, { n: 50, stopAtr: 1.5 }],
    signal(c, ind, i, p) {
      if (i < p.n + 3) return null;
      const k = i - 1, hi = highest(c, k - p.n, k), lo = lowest(c, k - p.n, k), a = ind.atr[i], price = c[i].c, mid = (hi + lo) / 2;
      if (c[k].h > hi && c[k].c > hi && price < hi && mid < price) return { side: 'SHORT', stop: Math.max(c[k].h, c[i].h) + p.stopAtr * a, target: mid };
      if (c[k].l < lo && c[k].c < lo && price > lo && mid > price) return { side: 'LONG', stop: Math.min(c[k].l, c[i].l) - p.stopAtr * a, target: mid };
      return null;
    }
  }
};

function evaluate(data, family, tf, params, episodes = H.EPISODES) {
  const byKind = {};
  for (const e of episodes) {
    for (const hourly of Object.values(data[e.id] || {})) {
      const bars = X.aggregateCandles(hourly, tf);
      const start = bars.findIndex(b => b.t >= Date.parse(e.from));
      if (start < X.WARMUP) continue;                                  // e.g. daily bars need 210 days of warm-up
      (byKind[e.kind] = byKind[e.kind] || []).push(...run(bars, family.signal, params, start));
    }
  }
  const mean = rs => rs.reduce((s, t) => s + t.r, 0) / (rs.length || 1);
  const all = Object.values(byKind).flat();
  const kinds = Object.fromEntries(H.KINDS.map(k => [k, byKind[k] ? { trades: byKind[k].length, meanR: mean(byKind[k]) } : { trades: 0, meanR: 0 }]));
  const positive = H.KINDS.filter(k => kinds[k].trades >= 5 && kinds[k].meanR > 0).length;
  const promoted = all.length >= PROMOTION.minTrades && mean(all) > PROMOTION.minMeanR && positive >= PROMOTION.minKindsPositive;
  return { trades: all.length, meanR: mean(all), kinds, positive, promoted };
}


/** Every family x timeframe x params on the episodes. `engine` maps a lab family to a strategy name already in the engine. */
function runLab(data, { families = FAMILIES, engine = ENGINE, episodes = H.EPISODES, now = Date.now() } = {}) {
  const variants = [];
  for (const [name, family] of Object.entries(families)) {
    for (const tf of family.timeframes) {
      for (const params of family.grid) {
        const r = evaluate(data, family, tf, params, episodes);
        variants.push({ family: name, timeframe: tf, params, trades: r.trades, meanR: Math.round(r.meanR * 1000) / 1000, positive: r.positive, promoted: r.promoted,
          kinds: Object.fromEntries(Object.entries(r.kinds).map(([k, v]) => [k, { trades: v.trades, meanR: Math.round(v.meanR * 1000) / 1000 }])) });
      }
    }
  }
  const promoted = variants.filter(v => v.promoted);
  const inEngine = v => Object.prototype.hasOwnProperty.call(engine, `${v.family}@${v.timeframe}`) && Object.prototype.hasOwnProperty.call(X.STRATEGIES, engine[`${v.family}@${v.timeframe}`]);
  const rejected = v => Object.prototype.hasOwnProperty.call(REJECTED, `${v.family}@${v.timeframe}`);
  return {
    at: new Date(now).toISOString(), rule: PROMOTION, families: Object.keys(families).length, variants,
    promoted: promoted.map(v => ({ family: v.family, timeframe: v.timeframe, params: v.params, meanR: v.meanR, status: inEngine(v) ? `in the engine (${engine[`${v.family}@${v.timeframe}`]})` : rejected(v) ? `rejected on the training window (${REJECTED[`${v.family}@${v.timeframe}`]})` : 'NEW CANDIDATE: needs the gate check' }))
  };
}
// Lab families already in the engine, and promoted ones the gate already rejected (research/README.md).
const ENGINE = Object.freeze({ 'EMA cross@4': 'emaCross4h' });
const REJECTED = Object.freeze({
  'channel breakout@4': '26 Nov 2026: core -0.11R, satellite -0.13R',
  // 3 Dec 2026: promoted on the episodes, negative in both tiers on the training window (out of sample).
  'Keltner trend@4': '3 Dec 2026: core -0.12R, satellite -0.09R',
  'narrow-range breakout@4': '3 Dec 2026: core -0.11R, satellite -0.10R',
  'MACD momentum@4': '3 Dec 2026: core -0.05R, satellite -0.01R'
});

module.exports = { FAMILIES, PROMOTION, ENGINE, REJECTED, evaluate, run, runLab };
