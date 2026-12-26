/*
 * Metyu on a real exchange, with VIRTUAL money only.
 *
 * Live, read-only public market data (Coinbase Exchange candles, Kraken as a fallback); no account,
 * no API keys, no orders. Everything here is pure and deterministic so the browser, the Node
 * autopilot and the tests run the very same rules:
 *
 *   indicators   ema, sma, rsi, atr, bollinger, macd, donchian, adx (Wilder)
 *   readChart    "chart reading": trend regime, momentum, volatility, breakout, support/resistance,
 *                volume, as numbers plus plain-language notes
 *   strategies   trend (pullback in a trend), breakout (Donchian + volume), reversion (range only)
 *   positions    long/short, isolated margin, leverage, liquidation, fees, slippage, funding,
 *                ATR stop, target, break-even and chandelier trailing stop, time stop, gaps
 *   backtest     the same position code walked over history (next-bar entries, stop-first when a
 *                bar touches both stop and target)
 *   train        walk-forward: parameters chosen on the first 60% of the history, judged only on
 *                the last 40%; the evidence gate opens per strategy with 30+ out-of-sample trades
 *                and a 95% bootstrap interval of the mean R above zero, after all costs
 *   portfolio    risk-based size, leverage cap, one position per coin, correlated-crypto risk cap,
 *                margin cap, daily loss stop, cool-down after a loss, drawdown kill-switch
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MetyuExchange = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HOUR = 3600000;
  const DAY = 24 * HOUR;

  // Coins with deep USD markets on both Coinbase and Kraken.
  const SYMBOLS = Object.freeze(['BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD', 'DOGE-USD', 'ADA-USD', 'AVAX-USD', 'LINK-USD',
    'LTC-USD', 'BCH-USD', 'DOT-USD', 'NEAR-USD', 'SUI-USD', 'AAVE-USD', 'XLM-USD', 'HBAR-USD',
    // Added 14 Nov 2026: Coinbase USD pairs with 300+ days of history and about $1M+ a day of volume.
    'ZEC-USD', 'TAO-USD', 'QNT-USD', 'INJ-USD', 'PEPE-USD', 'UNI-USD', 'ENA-USD', 'ONDO-USD', 'ZRO-USD', 'ICP-USD', 'WLD-USD', 'FET-USD', 'TIA-USD', 'RENDER-USD', 'ALGO-USD']);
  // Two tiers, set by size and liquidity BEFORE looking at any result: the 16 large coins (core) and
  // the 15 added later (satellite). Each tier has its own model and evidence gate, so a weaker
  // tier can neither borrow the other's evidence nor shut down a strategy proven on the other.
  // A satellite strategy trades the learning book until its own gate opens.
  const SATELLITE = Object.freeze(SYMBOLS.slice(16));
  const tierOf = symbol => (SATELLITE.includes(symbol) ? 'satellite' : 'core');
  const KRAKEN_PAIRS = Object.freeze({ 'BTC-USD': 'XBTUSD', 'ETH-USD': 'ETHUSD', 'SOL-USD': 'SOLUSD', 'XRP-USD': 'XRPUSD', 'DOGE-USD': 'XDGUSD', 'ADA-USD': 'ADAUSD', 'AVAX-USD': 'AVAXUSD', 'LINK-USD': 'LINKUSD',
    'LTC-USD': 'LTCUSD', 'BCH-USD': 'BCHUSD', 'DOT-USD': 'DOTUSD', 'NEAR-USD': 'NEARUSD', 'SUI-USD': 'SUIUSD', 'AAVE-USD': 'AAVEUSD', 'XLM-USD': 'XLMUSD', 'HBAR-USD': 'HBARUSD',
    'ZEC-USD': 'ZECUSD', 'TAO-USD': 'TAOUSD', 'QNT-USD': 'QNTUSD', 'INJ-USD': 'INJUSD', 'PEPE-USD': 'PEPEUSD', 'UNI-USD': 'UNIUSD', 'ENA-USD': 'ENAUSD', 'ONDO-USD': 'ONDOUSD', 'ZRO-USD': 'ZROUSD', 'ICP-USD': 'ICPUSD', 'WLD-USD': 'WLDUSD', 'FET-USD': 'FETUSD', 'TIA-USD': 'TIAUSD', 'RENDER-USD': 'RENDERUSD', 'ALGO-USD': 'ALGOUSD' });

  // Costs are deliberately on the expensive side of a retail perpetual-futures account.
  const COSTS = Object.freeze({
    feeRate: .001,            // 0.10% taker fee per side, on notional
    slippage: .0005,          // 0.05% worse than the quote, per side
    fundingPer8h: .0001,      // 0.01% of notional every 8 hours, always paid (conservative)
    maintenance: .005         // 0.5% maintenance margin: liquidation when equity falls below it
  });

  // Execution realism: the fixed slippage above is a FLOOR. The agent measures each coin's real
  // Coinbase order book (half the spread plus the depth walked by an order of `probeUsd`, the size
  // of a paper trade) and charges the median of its recent samples when that is higher. Costs can
  // only go up from the floor, so the evidence gate can only get stricter, never looser.
  const EXECUTION = Object.freeze({
    probeUsd: 5000,           // a paper trade's notional, roughly
    liveProbeUsd: 100,        // a first real order would be far smaller ($25, LIVE_LIMITS)
    samples: 48,              // recent book samples kept per coin
    minSamples: 6,            // the measured cost is used once a coin has this many samples
    maxSlippage: .01,         // a sanity cap per side (a broken book never makes a coin look free or absurd)
    maxFundingPer8h: .005     // a sanity cap on the measured funding (0.5% per 8 hours)
  });
  // Where real money would trade: the owner chose a venue that allows shorts. Hyperliquid perpetuals
  // (which the Fomo app routes its perps to) publish their order books and funding rates openly.
  // Metyu READS them (POST /info); it has no order code, and /exchange is never called.
  const HL_COINS = Object.freeze(Object.fromEntries(SYMBOLS.filter(symbol => symbol !== 'QNT-USD')
    .map(symbol => [symbol, symbol === 'PEPE-USD' ? 'kPEPE' : symbol.replace('-USD', '')])));
  const VENUES = Object.freeze({
    coinbase: { id: 'coinbase', name: 'Coinbase spot', coins: null },
    hyperliquid: { id: 'hyperliquid', name: 'Hyperliquid perps', info: 'https://api.hyperliquid.xyz/info', coins: HL_COINS }
  });
  /** The venue's name for a coin, or null when the venue does not list it. */
  const venueCoin = (venue, symbol) => (!venue || !venue.coins ? symbol : venue.coins[symbol] || null);
  /** Hyperliquid's l2Book answer ({ levels: [bids, asks] } of { px, sz }) as a parsed book. */
  function parseHyperliquidBook(data) {
    const levels = data && Array.isArray(data.levels) ? data.levels : [[], []];
    const rows = side => (Array.isArray(side) ? side.map(level => [level.px, level.sz]) : []);
    return parseBook({ bids: rows(levels[0]), asks: rows(levels[1]) });
  }
  /**
   * Hyperliquid's allMids answer ({ coin: "price" }) as { symbol: USD price } for the coins the venue
   * lists. A "k" contract (kPEPE) is quoted per 1,000 units, so its price is divided by 1,000.
   */
  function parseHyperliquidMids(data, venue = VENUES.hyperliquid) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('unexpected Hyperliquid answer');
    const out = {};
    for (const [symbol, coin] of Object.entries(venue.coins || {})) {
      const price = Number(data[coin]);
      if (!(price > 0)) continue;
      out[symbol] = /^k[A-Z]/.test(coin) && !/^K/.test(symbol) ? price / 1000 : price;
    }
    return out;
  }
  /** Hyperliquid's metaAndAssetCtxs answer as { venueCoin: hourly funding rate }. */
  function parseHyperliquidFunding(data) {
    if (!Array.isArray(data) || !data[0] || !Array.isArray(data[0].universe) || !Array.isArray(data[1])) throw new Error('unexpected Hyperliquid answer');
    const out = {};
    data[0].universe.forEach((asset, i) => {
      const rate = Number(data[1][i] && data[1][i].funding);
      if (asset && asset.name && !asset.isDelisted && Number.isFinite(rate)) out[asset.name] = rate;
    });
    return out;
  }

  const RULES = Object.freeze({
    riskPct: .01,             // a stop-out loses ~1% of equity (gated book), times the leverage tier below
    learnRiskPct: .0025,      // ~0.25% in the learning book
    maxLeverage: 5,           // a ceiling: sizing still keeps the liquidation well beyond the stop
    learnMaxLeverage: 2,
    maxPositionPct: .25,      // margin of one position <= 25% of equity
    maxMarginPct: .6,         // all margins together <= 60% of equity
    maxOpen: 6,               // positions open at once (normal book); the 3% open-risk cap per side binds first
    learnMaxOpen: 16,         // the learning book's tiny trades (16 x 0.25% = 4% risk); doubled 26 Nov 2026, as the owner asked, for more experience: 8 was full most of the time
    maxSideRiskPct: .04,      // crypto moves together: open risk in one direction <= 4% of equity (normal book)
    learnSideRiskPct: .04,    // the learning book's own side budget (16 x 0.25%), so research trades never crowd out proven ones
    learnMaxMarginPct: .3,    // ...and its own margin budget: research never uses more than 30% of equity, so a proven strategy always finds margin
    dailyLossPct: .04,        // after -4% in a UTC day, no new positions that day
    killDrawdown: .15,        // -15% from the peak: close everything and halt
    cooldownHours: 6,         // no re-entry on a coin for 6 h after a losing trade on it
    timeStopHours: 72,
    // Profit lock (owner's request, 3 Dec 2026; docs/LESSONS.md): once the best close is 0.5R in profit
    // the stop goes to +0.1R, at 0.75R to +0.25R, at 1R to +0.5R, so a trade that was in profit never
    // closes at zero. The 0.5R step came from replaying the 3 Dec incident (3 of 5 trades peaked at
    // 0.62-0.73R on closes, below the first 0.75R step); on the 2-year training window the three steps
    // changed the mean by +0.013R against the two-step lock. The ATR trail still runs on top.
    profitLock: Object.freeze([Object.freeze({ atR: 1, lockR: .5 }), Object.freeze({ atR: .75, lockR: .25 }), Object.freeze({ atR: .5, lockR: .1 })]),
    minTrades: 30,            // the evidence gate's bar, the same as the Prediction Lab's
    minWeeks: 12,             // ...and at least 12 different weeks with trades: trades in one week move together
    familySize: 18,           // strategies x tiers tested at once (9 x 2): the gate's interval is corrected for them
    gateMode: 'classic',      // 'classic': the training-window gate above decides. 'sequential' (opt-in, see sequentialGate): pre-registered candidates, forward trades only, Holm
    // The learning book retires a strategy that is proven to lose once costs double (26 Dec 2026): at least
    // learnRetireTrades out-of-sample trades and a doubled-cost 95% interval entirely below zero. It only
    // narrows the learning book; the evidence gate, the gated book and real money are untouched.
    learnRetireTrades: 300,
    liveReviewTrades: 20,     // live watchdog: the last 20 closed trades of a strategy (both books, in R)...
    liveDemoteR: -.25         // ...averaging below -0.25R demote it to the learning book until they recover
  });

  // ---------- execution realism ----------
  /** A Coinbase level-2 book ({ bids: [[price, size, n]], asks }) as numbers, best first. */
  function parseBook(data) {
    const side = rows => (Array.isArray(rows) ? rows.map(row => [Number(row[0]), Number(row[1])]).filter(([price, size]) => price > 0 && size > 0) : []);
    const book = { bids: side(data && data.bids).sort((a, b) => b[0] - a[0]), asks: side(data && data.asks).sort((a, b) => a[0] - b[0]) };
    if (!book.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0]) throw new Error('empty or crossed order book');
    return book;
  }
  /**
   * What an order of `usd` would really pay against the book: its average fill versus the mid
   * price, as a fraction (half the spread included). `filled` is false when the book is too thin.
   */
  function bookImpact(book, side, usd) {
    const mid = (book.bids[0][0] + book.asks[0][0]) / 2;
    const levels = side === 'buy' ? book.asks : book.bids;
    let left = usd; let cost = 0; let qty = 0;
    for (const [price, size] of levels) {
      const take = Math.min(size, left / price);
      qty += take; cost += take * price; left -= take * price;
      if (left <= usd * 1e-9) break;
    }
    const average = qty > 0 ? cost / qty : mid;
    return { mid, halfSpread: (book.asks[0][0] - book.bids[0][0]) / 2 / mid, slippage: Math.abs(average - mid) / mid, filled: left <= usd * 1e-6 };
  }
  /** One book sample: the paper-size cost (buy and sell averaged) and the small live-size one. */
  function bookSample(book, at, execution = EXECUTION) {
    const buy = bookImpact(book, 'buy', execution.probeUsd);
    const sell = bookImpact(book, 'sell', execution.probeUsd);
    const live = bookImpact(book, 'buy', execution.liveProbeUsd);
    // A book too thin to fill the probe counts at the cap: the paper trade could not be done there.
    const paper = buy.filled && sell.filled ? (buy.slippage + sell.slippage) / 2 : execution.maxSlippage;
    const keep = value => Math.round(value * 1e7) / 1e7;   // 0.00001% steps: plenty, and a small state file
    return { at, halfSpread: keep(buy.halfSpread), slippage: keep(Math.min(execution.maxSlippage, paper)), live: keep(Math.min(execution.maxSlippage, live.slippage)) };
  }
  const median = values => {
    if (!values.length) return NaN;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  /**
   * The costs of one coin: the fixed ones, with slippage raised to its measured median book cost and
   * funding to its measured median rate (either sign: whichever side pays, assume it is ours). Never
   * lowered: received funding is not credited, so the model stays on the expensive side.
   */
  function costsFor(symbol, execution = {}, base = COSTS, rules = EXECUTION) {
    const entry = execution[symbol] || {};
    const samples = entry.samples || [];
    const funding = entry.funding || [];
    let costs = base;
    if (samples.length >= rules.minSamples) {
      const measured = median(samples.map(sample => sample.slippage));
      if (Number.isFinite(measured) && measured > costs.slippage) costs = { ...costs, slippage: Math.min(rules.maxSlippage, measured) };
    }
    if (funding.length >= rules.minSamples) {
      const per8h = median(funding.map(rate => Math.abs(rate))) * 8;
      if (Number.isFinite(per8h) && per8h > costs.fundingPer8h) costs = { ...costs, fundingPer8h: Math.min(rules.maxFundingPer8h, per8h) };
    }
    return costs;
  }

  // ---------- small helpers ----------
  const finite = value => Number.isFinite(value);
  const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
  function createRng(seed) {                                         // mulberry32
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function bootstrapCI(values, { seed = 20261112, reps = 2000 } = {}) {
    if (!values.length) return [0, 0];
    const rng = createRng(seed);
    const boots = [];
    for (let rep = 0; rep < reps; rep += 1) {
      let total = 0;
      for (let i = 0; i < values.length; i += 1) total += values[Math.floor(rng() * values.length)];
      boots.push(total / values.length);
    }
    boots.sort((a, b) => a - b);
    return [boots[Math.floor(.025 * reps)], boots[Math.ceil(.975 * reps) - 1]];
  }

  /**
   * Block bootstrap: resamples whole GROUPS (here the trades of one calendar week) instead of single
   * trades. Crypto moves together, so the shorts of one week across 16 coins are close to ONE
   * observation, not 16; an ordinary bootstrap treats them as 16 and overstates the confidence.
   * `alpha` is two-sided (0.05 = a 95% interval).
   */
  function blockBootstrapCI(groups, { alpha = .05, seed = 20261112, reps = 4000 } = {}) {
    const nonEmpty = groups.filter(group => group.length);
    const n = nonEmpty.reduce((sum, group) => sum + group.length, 0);
    if (!n) return [0, 0];
    const rng = createRng(seed);
    const boots = [];
    for (let rep = 0; rep < reps; rep += 1) {
      let total = 0;
      let count = 0;
      while (count < n) {
        const group = nonEmpty[Math.floor(rng() * nonEmpty.length)];
        for (const value of group) { total += value; count += 1; }
      }
      boots.push(total / count);
    }
    boots.sort((a, b) => a - b);
    const lo = Math.min(reps - 1, Math.max(0, Math.floor(alpha / 2 * reps)));
    return [boots[lo], boots[Math.max(0, Math.ceil((1 - alpha / 2) * reps) - 1)]];
  }
  const WEEK = 7 * 24 * 3600000;
  const weekOf = time => Math.floor(Number(time) / WEEK);

  // ---------- market data ----------
  /** Candles, oldest first: { t (open time, ms), o, h, l, c, v }. Drops bad rows and duplicates. */
  function normaliseCandles(rows) {
    const byTime = new Map();
    for (const row of rows || []) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const c = { t: +row.t, o: +row.o, h: +row.h, l: +row.l, c: +row.c, v: +row.v || 0 };
      if (!finite(c.t) || ![c.o, c.h, c.l, c.c].every(x => finite(x) && x > 0)) continue;
      c.h = Math.max(c.h, c.o, c.c);
      c.l = Math.min(c.l, c.o, c.c);
      byTime.set(c.t, c);
    }
    return [...byTime.values()].sort((a, b) => a.t - b.t);
  }
  /** Coinbase Exchange: [time(s), low, high, open, close, volume], newest first. */
  function parseCoinbaseCandles(rows) {
    return normaliseCandles((Array.isArray(rows) ? rows : []).map(row => (Array.isArray(row) ? { t: row[0] * 1000, l: row[1], h: row[2], o: row[3], c: row[4], v: row[5] } : null)));
  }
  /** Kraken: { result: { PAIR: [[time(s), open, high, low, close, vwap, volume, count], ...] } }. */
  function parseKrakenCandles(data) {
    const result = data && data.result ? data.result : {};
    const key = Object.keys(result).find(name => name !== 'last');
    return normaliseCandles((key ? result[key] : []).map(row => ({ t: row[0] * 1000, o: row[1], h: row[2], l: row[3], c: row[4], v: row[6] })));
  }
  /** Only candles that have finished by `now` (signals never use a half-formed bar). */
  function closedCandles(candles, intervalMs, now) {
    return candles.filter(candle => candle.t + intervalMs <= now);
  }

  /**
   * Fetches candles for one coin. `getJson(url)` is the transport (fetch in the browser, Node's
   * fetch in the autopilot). Coinbase serves 300 bars per request; `bars` above that pages back.
   * Kraken (720 most recent bars) is the fallback when Coinbase fails.
   */
  async function fetchCandles(getJson, symbol, { granularity = 3600, bars = 300, now = Date.now(), maxAgeMs } = {}) {
    const intervalMs = granularity * 1000;
    // Stale data is refused: a newest bar older than 3 intervals (at least 30 min) means the feed
    // stalled, and a signal or a mark from it would trade on a price that no longer exists.
    const maxAge = maxAgeMs ?? Math.max(3 * intervalMs, 30 * 60000);
    const fresh = (candles, source) => {
      const last = candles[candles.length - 1];
      if (now - last.t > maxAge) throw new Error(`stale ${source} data (newest bar ${Math.round((now - last.t) / 60000)} min old)`);
      return candles;
    };
    try {
      const pages = Math.max(1, Math.ceil(bars / 300));
      const rows = [];
      let end = Math.floor(now / intervalMs) * intervalMs + intervalMs;
      for (let page = 0; page < pages; page += 1) {
        const start = end - 300 * intervalMs;
        const url = `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=${granularity}&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
        const data = await getJson(url);
        if (!Array.isArray(data)) throw new Error((data && data.message) || 'unexpected Coinbase answer');
        rows.push(...data);
        if (data.length === 0) break;
        end = start;
      }
      const candles = parseCoinbaseCandles(rows);
      if (!candles.length) throw new Error('no Coinbase candles');
      return { source: 'coinbase', candles: fresh(candles, 'Coinbase').slice(-bars) };
    } catch (error) {
      const pair = KRAKEN_PAIRS[symbol];
      if (!pair) throw error;
      const data = await getJson(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${granularity / 60}`);
      if (data && Array.isArray(data.error) && data.error.length) throw new Error(`Coinbase: ${error.message}; Kraken: ${data.error.join(', ')}`);
      const candles = parseKrakenCandles(data);
      if (!candles.length) throw new Error(`Coinbase: ${error.message}; Kraken: no candles`);
      try { fresh(candles, 'Kraken'); } catch (stale) { throw new Error(`Coinbase: ${error.message}; ${stale.message}`); }
      return { source: 'kraken', candles: candles.slice(-bars) };
    }
  }

  // ---------- indicators (arrays aligned with the candles; NaN until warmed up) ----------
  function sma(values, period) {
    const out = new Array(values.length).fill(NaN);
    let sum = 0;
    for (let i = 0; i < values.length; i += 1) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function ema(values, period) {
    const out = new Array(values.length).fill(NaN);
    const k = 2 / (period + 1);
    let prev = NaN;
    for (let i = 0; i < values.length; i += 1) {
      if (i === period - 1) prev = mean(values.slice(0, period));
      else if (i >= period) prev = values[i] * k + prev * (1 - k);
      if (i >= period - 1) out[i] = prev;
    }
    return out;
  }
  /** Wilder smoothing (RSI, ATR, ADX). */
  function wilder(values, period, start = 0) {
    const out = new Array(values.length).fill(NaN);
    if (values.length - start < period) return out;
    let prev = mean(values.slice(start, start + period));
    out[start + period - 1] = prev;
    for (let i = start + period; i < values.length; i += 1) {
      prev = (prev * (period - 1) + values[i]) / period;
      out[i] = prev;
    }
    return out;
  }
  function rsi(closes, period = 14) {
    const gains = [0];
    const losses = [0];
    for (let i = 1; i < closes.length; i += 1) {
      const change = closes[i] - closes[i - 1];
      gains.push(Math.max(change, 0));
      losses.push(Math.max(-change, 0));
    }
    const up = wilder(gains, period, 1);
    const down = wilder(losses, period, 1);
    return up.map((u, i) => (finite(u) ? (down[i] === 0 ? 100 : 100 - 100 / (1 + u / down[i])) : NaN));
  }
  function trueRanges(candles) {
    return candles.map((candle, i) => (i === 0 ? candle.h - candle.l
      : Math.max(candle.h - candle.l, Math.abs(candle.h - candles[i - 1].c), Math.abs(candle.l - candles[i - 1].c))));
  }
  function atr(candles, period = 14) { return wilder(trueRanges(candles), period); }
  function bollinger(closes, period = 20, width = 2) {
    const mid = sma(closes, period);
    const upper = [];
    const lower = [];
    for (let i = 0; i < closes.length; i += 1) {
      if (!finite(mid[i])) { upper.push(NaN); lower.push(NaN); continue; }
      const window = closes.slice(i - period + 1, i + 1);
      const sd = Math.sqrt(mean(window.map(value => (value - mid[i]) ** 2)));
      upper.push(mid[i] + width * sd);
      lower.push(mid[i] - width * sd);
    }
    return { mid, upper, lower };
  }
  function macd(closes, fast = 12, slow = 26, signal = 9) {
    const fastLine = ema(closes, fast);
    const slowLine = ema(closes, slow);
    const line = closes.map((_, i) => fastLine[i] - slowLine[i]);
    const firstValid = line.findIndex(finite);
    const signalLine = new Array(closes.length).fill(NaN);
    if (firstValid >= 0) ema(line.slice(firstValid), signal).forEach((value, i) => { signalLine[firstValid + i] = value; });
    return { line, signal: signalLine, hist: line.map((value, i) => value - signalLine[i]) };
  }
  /** Highest high / lowest low of the `period` bars BEFORE bar i (a breakout compares against it). */
  function donchian(candles, period = 20) {
    const high = new Array(candles.length).fill(NaN);
    const low = new Array(candles.length).fill(NaN);
    for (let i = period; i < candles.length; i += 1) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - period; j < i; j += 1) { hi = Math.max(hi, candles[j].h); lo = Math.min(lo, candles[j].l); }
      high[i] = hi;
      low[i] = lo;
    }
    return { high, low };
  }
  function adx(candles, period = 14) {
    const plusDM = [0];
    const minusDM = [0];
    for (let i = 1; i < candles.length; i += 1) {
      const up = candles[i].h - candles[i - 1].h;
      const down = candles[i - 1].l - candles[i].l;
      plusDM.push(up > down && up > 0 ? up : 0);
      minusDM.push(down > up && down > 0 ? down : 0);
    }
    const tr = wilder(trueRanges(candles), period, 1);
    const plus = wilder(plusDM, period, 1).map((value, i) => 100 * value / tr[i]);
    const minus = wilder(minusDM, period, 1).map((value, i) => 100 * value / tr[i]);
    const dx = plus.map((p, i) => (finite(p) && p + minus[i] > 0 ? 100 * Math.abs(p - minus[i]) / (p + minus[i]) : NaN));
    const firstValid = dx.findIndex(finite);
    const out = new Array(candles.length).fill(NaN);
    if (firstValid >= 0) wilder(dx.slice(firstValid), period).forEach((value, i) => { out[firstValid + i] = value; });
    return { adx: out, plus, minus };
  }

  /** All indicators for a candle series, computed once and shared by readChart and the strategies. */
  function computeIndicators(candles) {
    const closes = candles.map(candle => candle.c);
    const volumes = candles.map(candle => candle.v);
    const volumeMean = sma(volumes, 20);
    const volumeSd = volumes.map((_, i) => (i < 19 ? NaN : Math.sqrt(mean(volumes.slice(i - 19, i + 1).map(v => (v - volumeMean[i]) ** 2)))));
    return {
      closes,
      ema20: ema(closes, 20), ema50: ema(closes, 50), ema200: ema(closes, 200),
      rsi: rsi(closes, 14), atr: atr(candles, 14), bb: bollinger(closes, 20, 2), macd: macd(closes),
      donchian: donchian(candles, 20), adx: adx(candles, 14),
      volumeZ: volumes.map((v, i) => (volumeSd[i] > 0 ? (v - volumeMean[i]) / volumeSd[i] : 0))
    };
  }
  const WARMUP = 210;                                                  // EMA200 + a few bars

  /** Recent swing pivots (a bar higher/lower than `span` bars on each side) as support/resistance. */
  function swingLevels(candles, { span = 3, lookback = 120 } = {}) {
    const from = Math.max(span, candles.length - lookback);
    const highs = [];
    const lows = [];
    for (let i = from; i < candles.length - span; i += 1) {
      const around = candles.slice(i - span, i + span + 1);
      if (around.every(candle => candle.h <= candles[i].h)) highs.push(candles[i].h);
      if (around.every(candle => candle.l >= candles[i].l)) lows.push(candles[i].l);
    }
    const price = candles.length ? candles[candles.length - 1].c : NaN;
    const resistance = highs.filter(level => level > price).sort((a, b) => a - b)[0];
    const support = lows.filter(level => level < price).sort((a, b) => b - a)[0];
    return { support: finite(support) ? support : null, resistance: finite(resistance) ? resistance : null };
  }

  /**
   * Chart reading for bar `i` (default: the last closed bar): the regime and the evidence behind it,
   * as numbers and as short notes a person can check against the chart.
   */
  function readChart(candles, ind = computeIndicators(candles), i = candles.length - 1) {
    if (i < WARMUP - 1) return { ready: false, notes: [`needs ${WARMUP} bars of history, has ${i + 1}`] };
    const price = candles[i].c;
    const e20 = ind.ema20[i]; const e50 = ind.ema50[i]; const e200 = ind.ema200[i];
    const slope50 = (e50 - ind.ema50[i - 10]) / ind.ema50[i - 10];
    const strength = ind.adx.adx[i];
    let trend = 'range';
    if (strength >= 20 && e20 > e50 && e50 > e200 && slope50 > 0) trend = 'up';
    else if (strength >= 20 && e20 < e50 && e50 < e200 && slope50 < 0) trend = 'down';
    const breakout = candles[i].c > ind.donchian.high[i] ? 'up' : candles[i].c < ind.donchian.low[i] ? 'down' : null;
    const band = ind.bb.upper[i] - ind.bb.lower[i];
    const bbPos = band > 0 ? (price - ind.bb.lower[i]) / band : .5;
    const levels = swingLevels(candles.slice(0, i + 1));
    const reading = {
      ready: true, at: candles[i].t, price, trend, adx: strength, rsi: ind.rsi[i], atr: ind.atr[i], atrPct: ind.atr[i] / price,
      ema20: e20, ema50: e50, ema200: e200, slope50, macdHist: ind.macd.hist[i], bbPos, breakout, volumeZ: ind.volumeZ[i], ...levels, notes: []
    };
    const pct = value => `${(value * 100).toFixed(1)}%`;
    reading.notes.push(trend === 'up' ? `uptrend: EMA20 > EMA50 > EMA200, ADX ${strength.toFixed(0)}`
      : trend === 'down' ? `downtrend: EMA20 < EMA50 < EMA200, ADX ${strength.toFixed(0)}`
        : `no clear trend (ADX ${strength.toFixed(0)}${strength >= 20 ? ', EMAs not aligned' : ' < 20'})`);
    reading.notes.push(`RSI ${reading.rsi.toFixed(0)}${reading.rsi >= 70 ? ' overbought' : reading.rsi <= 30 ? ' oversold' : ''} · MACD ${reading.macdHist >= 0 ? 'positive' : 'negative'}`);
    reading.notes.push(`volatility ${pct(reading.atrPct)} per hour (ATR) · Bollinger position ${(bbPos * 100).toFixed(0)}%`);
    if (breakout) reading.notes.push(`${breakout === 'up' ? 'broke above' : 'broke below'} the 20-bar range${reading.volumeZ > 1 ? ' on high volume' : ''}`);
    if (levels.support) reading.notes.push(`support ~${levels.support.toPrecision(5)} (${pct((price - levels.support) / price)} below)`);
    if (levels.resistance) reading.notes.push(`resistance ~${levels.resistance.toPrecision(5)} (${pct((levels.resistance - price) / price)} above)`);
    return reading;
  }

  // ---------- strategies ----------
  // Each looks only at bars up to i and returns null or { side, stop, target, reason } priced off the
  // close of bar i. Parameters are a small grid; train() picks them on the first part of the history.
  const BASE_STRATEGIES = {
    trend: {
      label: 'Trend pullback',
      grid: [{ stopAtr: 2, targetAtr: 3 }, { stopAtr: 2, targetAtr: 4 }, { stopAtr: 3, targetAtr: 4.5 }],
      signal(candles, ind, i, params) {
        const r = readChart(candles, ind, i);
        if (!r.ready) return null;
        const a = r.atr;
        // Long: an uptrend, momentum still positive, but the last bars pulled back (RSI 40-60).
        if (r.trend === 'up' && r.macdHist > 0 && r.rsi >= 40 && r.rsi <= 60 && r.price > r.ema50)
          return { side: 'LONG', stop: r.price - params.stopAtr * a, target: r.price + params.targetAtr * a, reason: `uptrend pullback: RSI ${r.rsi.toFixed(0)}, ADX ${r.adx.toFixed(0)}, above EMA50` };
        if (r.trend === 'down' && r.macdHist < 0 && r.rsi >= 40 && r.rsi <= 60 && r.price < r.ema50)
          return { side: 'SHORT', stop: r.price + params.stopAtr * a, target: r.price - params.targetAtr * a, reason: `downtrend pullback: RSI ${r.rsi.toFixed(0)}, ADX ${r.adx.toFixed(0)}, below EMA50` };
        return null;
      }
    },
    breakout: {
      label: 'Range breakout',
      grid: [{ stopAtr: 1.5, targetAtr: 3 }, { stopAtr: 2, targetAtr: 4 }, { stopAtr: 2.5, targetAtr: 5 }],
      signal(candles, ind, i, params) {
        const r = readChart(candles, ind, i);
        if (!r.ready || !r.breakout || r.volumeZ < 1 || !(ind.adx.adx[i] > ind.adx.adx[i - 3])) return null;
        const a = r.atr;
        if (r.breakout === 'up' && r.price > r.ema200)
          return { side: 'LONG', stop: r.price - params.stopAtr * a, target: r.price + params.targetAtr * a, reason: `20-bar breakout up on volume (z ${r.volumeZ.toFixed(1)}), ADX rising` };
        if (r.breakout === 'down' && r.price < r.ema200)
          return { side: 'SHORT', stop: r.price + params.stopAtr * a, target: r.price - params.targetAtr * a, reason: `20-bar breakout down on volume (z ${r.volumeZ.toFixed(1)}), ADX rising` };
        return null;
      }
    },
    reversion: {
      label: 'Range reversion',
      grid: [{ stopAtr: 1.5, rsiEdge: 30 }, { stopAtr: 2, rsiEdge: 25 }, { stopAtr: 2.5, rsiEdge: 30 }],
      signal(candles, ind, i, params) {
        const r = readChart(candles, ind, i);
        if (!r.ready || r.trend !== 'range' || r.adx >= 20) return null;
        const a = r.atr;
        const mid = ind.bb.mid[i];
        // Only in a range: buy below the lower band when oversold, aim for the middle band.
        if (r.bbPos < 0 && r.rsi <= params.rsiEdge && mid - r.price > a)
          return { side: 'LONG', stop: r.price - params.stopAtr * a, target: mid, reason: `range: below the lower Bollinger band, RSI ${r.rsi.toFixed(0)}` };
        if (r.bbPos > 1 && r.rsi >= 100 - params.rsiEdge && r.price - mid > a)
          return { side: 'SHORT', stop: r.price + params.stopAtr * a, target: mid, reason: `range: above the upper Bollinger band, RSI ${r.rsi.toFixed(0)}` };
        return null;
      }
    }
  };
  // The same trend pullback on 4-hour bars (built from the hourly ones). Tested on 8 coins the
  // hypothesis was not chosen on, it held out of sample (63 trades, +0.23R, 95% [+0.04, +0.43]);
  // over the whole history it is undecided. The evidence gate decides, as for every strategy.
  // Tried and rejected (26 Nov 2026, research/README.md): the range breakout only WITH the market
  // (Bitcoin's 4-hour trend). On the 2018-2024 history episodes it looked better (+0.19R over 453
  // trades vs +0.08R), but on the training window it lost more than the plain breakout (core
  // -0.17R over 773 trades, 95% interval below zero). It was removed rather than kept: every extra
  // strategy makes the gate's correction stricter for all the others. The market reader below
  // stays: the board shows the market's direction, and later hypotheses can use it.
  // From the strategy lab (research/strategy-lab.js, 26 Nov 2026). Two slower families passed the
  // lab's pre-registered promotion rule on the 2018-2024 episodes (30+ trades, mean above +0.05R,
  // positive in 3+ of the 4 kinds of market). On the training window the 4h channel breakout lost
  // (core -0.11R, satellite -0.13R) and was dropped. The 4h EMA cross came out undecided (core -0.01R,
  // satellite +0.03R): it stays as a new hypothesis, traded only by the learning book until its own
  // gate opens. The family is now 5 x 2.
  const emaCross4h = {
    label: 'EMA 20/50 cross (4h)', timeframe: 4,
    grid: [{ stopAtr: 2.5, targetAtr: 6 }, { stopAtr: 3.5, targetAtr: 9 }],
    signal(candles, ind, i, params) {
      if (i < 2 || !(ind.atr[i] > 0)) return null;
      const price = candles[i].c; const a = ind.atr[i];
      const up = ind.ema20[i - 1] <= ind.ema50[i - 1] && ind.ema20[i] > ind.ema50[i];
      const down = ind.ema20[i - 1] >= ind.ema50[i - 1] && ind.ema20[i] < ind.ema50[i];
      if (up && price > ind.ema200[i]) return { side: 'LONG', stop: price - params.stopAtr * a, target: price + params.targetAtr * a, reason: 'EMA20 crossed above EMA50, above EMA200 (4h)' };
      if (down && price < ind.ema200[i]) return { side: 'SHORT', stop: price + params.stopAtr * a, target: price - params.targetAtr * a, reason: 'EMA20 crossed below EMA50, below EMA200 (4h)' };
      return null;
    }
  };
  // Market-regime filter (3 Dec 2026, research/README.md): the 4h trend pullback, skipped while
  // Bitcoin's 4-hour trend reads "range" (known at the bar's close). On the training window it was
  // the only regime-filtered variant not negative in both tiers (core -0.02R, satellite +0.05R; the
  // unfiltered trend4h: -0.06R / -0.04R). Chosen after seeing that window, so it is a learning
  // candidate only: the learning book collects fresh, forward evidence; its own gate decides.
  const trend4h = { label: 'Trend pullback (4h)', timeframe: 4, grid: BASE_STRATEGIES.trend.grid, signal: BASE_STRATEGIES.trend.signal };
  const trend4hCalm = {
    label: 'Trend pullback (4h), skips BTC ranges', timeframe: 4, grid: BASE_STRATEGIES.trend.grid,
    signal(candles, ind, i, params, context) {
      if (context && typeof context.market === 'function' && context.market(candles[i].t + 4 * HOUR) === 'range') return null;
      return BASE_STRATEGIES.trend.signal(candles, ind, i, params, context);
    }
  };
  // Market-mood filter (3 Dec 2026, research/README.md): the 4h EMA cross, but never with the crowd at an
  // extreme: no SHORT while the Fear & Greed index is below 25 (extreme fear), no LONG above 75 (extreme
  // greed). Pre-registered and run once on the training window: core +0.10R, satellite +0.07R (the
  // unfiltered cross: +0.02R / +0.04R), the only filtered variant positive in both tiers. Chosen after
  // seeing that window, so a learning candidate; its own gate decides on forward trades. Without the
  // index (a failed read) the filter stays out of the way.
  const MOOD_FEAR = 25;
  const MOOD_GREED = 75;
  const emaCross4hMood = {
    label: 'EMA 20/50 cross (4h), not with the crowd at an extreme', timeframe: 4, grid: emaCross4h.grid,
    signal(candles, ind, i, params, context) {
      const signal = emaCross4h.signal(candles, ind, i, params, context);
      if (!signal || !context || typeof context.mood !== 'function') return signal;
      const mood = context.mood(candles[i].t + 4 * HOUR);
      if (mood === null) return signal;
      if (signal.side === 'SHORT' && mood < MOOD_FEAR) return null;
      if (signal.side === 'LONG' && mood > MOOD_GREED) return null;
      return signal;
    }
  };
  // Crowding filter (4 Dec 2026, research/crowding.js, pre-registered): never join a crowded side.
  // A LONG is skipped while the coin's 24h mean funding is above 0.00375%/h (3x Hyperliquid's baseline:
  // longs crowded and paying heavily); a SHORT while it is below 0 (shorts crowded and paying). On the
  // 2-year training window it lifted 6 of 7 strategies in at least one tier; by the pre-registered rule
  // (better AND positive in both tiers) two filtered strategies qualified: the EMA cross (core +0.04R,
  // satellite +0.07R) and the calm trend pullback (+0.03R / +0.08R). Learning candidates only: their
  // own gates decide on forward trades. Without funding data the filter stays out of the way.
  const CROWD_LONG = .0000375;
  const CROWD_SHORT = 0;
  const crowded = (signal, context, t) => {
    if (!signal || !context || typeof context.crowd !== 'function') return false;
    const funding = context.crowd(t);
    if (funding === null) return false;
    return (signal.side === 'LONG' && funding > CROWD_LONG) || (signal.side === 'SHORT' && funding < CROWD_SHORT);
  };
  const withCrowdFilter = (base, label) => ({
    label, timeframe: 4, grid: base.grid,
    signal(candles, ind, i, params, context) {
      const signal = base.signal(candles, ind, i, params, context);
      return crowded(signal, context, candles[i].t + 4 * HOUR) ? null : signal;
    }
  });
  const emaCross4hCrowd = withCrowdFilter(emaCross4h, 'EMA 20/50 cross (4h), never with a crowded side (funding)');
  const trend4hCalmCrowd = withCrowdFilter(trend4hCalm, 'Trend pullback (4h), skips BTC ranges and crowded sides');
  // Filtered variants and the strategy each one narrows (same signal, one more filter). When both fire on a
  // coin, the learning book takes the more specific one first (signalOrder), so a variant can collect its
  // own forward trades instead of always losing the coin's one slot to its base.
  const FILTERED_OF = Object.freeze({ trend4hCalm: 'trend4h', trend4hCalmCrowd: 'trend4hCalm', emaCross4hMood: 'emaCross4h', emaCross4hCrowd: 'emaCross4h' });
  const filterDepth = name => { let depth = 0; for (let n = name; FILTERED_OF[n] && depth < 10; n = FILTERED_OF[n]) depth += 1; return depth; };
  const TIMEFRAMES = Object.freeze({ trend: 1, breakout: 1, reversion: 1, trend4h: 4, emaCross4h: 4, trend4hCalm: 4, emaCross4hMood: 4, emaCross4hCrowd: 4, trend4hCalmCrowd: 4 });
  const STRATEGIES = Object.freeze({ ...BASE_STRATEGIES, trend4h, emaCross4h, trend4hCalm, emaCross4hMood, emaCross4hCrowd, trend4hCalmCrowd });

  /**
   * The market's direction: Bitcoin's trend (readChart) on 4-hour bars, each known at its bar's
   * close. `marketTrendAt(series, t)` is the reading of the last 4-hour bar closed by time t.
   */
  function marketTrendSeries(btcHourly, now = Infinity) {
    if (!Array.isArray(btcHourly) || !btcHourly.length) return [];
    const bars = aggregateCandles(btcHourly, 4, now);
    const ind = computeIndicators(bars);
    return bars.map((bar, i) => ({ closeAt: bar.t + 4 * HOUR, trend: i >= WARMUP - 1 ? readChart(bars, ind, i).trend : null }));
  }
  function marketTrendAt(series, t) {
    let lo = 0;
    let hi = series.length - 1;
    let found = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (series[mid].closeAt <= t) { found = series[mid].trend; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
  }
  // ---------- market mood: the crypto Fear & Greed index (alternative.me, daily since Feb 2018) ----------
  /** [{ t, value }] sorted by day, from alternative.me's answer ({ data: [{ value, timestamp }] }). */
  function parseFearGreed(answer) {
    const rows = answer && Array.isArray(answer.data) ? answer.data : null;
    if (!rows) throw new Error('unexpected Fear & Greed answer');
    return rows.map(row => ({ t: Number(row.timestamp) * 1000, value: Number(row.value) }))
      .filter(row => finite(row.t) && finite(row.value) && row.value >= 0 && row.value <= 100)
      .sort((a, b) => a.t - b.t);
  }
  /** The index of the last day that was COMPLETE at time t (a day's value is used only after it ends: no look-ahead). */
  function fearGreedAt(series, t) {
    if (!Array.isArray(series) || !series.length) return null;
    let lo = 0; let hi = series.length - 1; let found = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (series[mid].t + DAY <= t) { found = series[mid].value; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
  }
  // ---------- the economic calendar: FOMC statements (research/events.js) ----------
  // The Federal Reserve's own calendar (federalreserve.gov/monetarypolicy/fomccalendars.htm): the
  // statement at 14:00 New York time on each meeting's last day, in UTC. Published about a year ahead:
  // the steward adds the next year when the Fed posts it (status.events.knownUntil says how far it goes).
  const FOMC_STATEMENTS = Object.freeze([
    '2021-01-27T19:00Z', '2021-03-17T18:00Z', '2021-04-28T18:00Z', '2021-06-16T18:00Z', '2021-07-28T18:00Z', '2021-09-22T18:00Z', '2021-11-03T18:00Z', '2021-12-15T19:00Z',
    '2022-01-26T19:00Z', '2022-03-16T18:00Z', '2022-05-04T18:00Z', '2022-06-15T18:00Z', '2022-07-27T18:00Z', '2022-09-21T18:00Z', '2022-11-02T18:00Z', '2022-12-14T19:00Z',
    '2023-02-01T19:00Z', '2023-03-22T18:00Z', '2023-05-03T18:00Z', '2023-06-14T18:00Z', '2023-07-26T18:00Z', '2023-09-20T18:00Z', '2023-11-01T18:00Z', '2023-12-13T19:00Z',
    '2024-01-31T19:00Z', '2024-03-20T18:00Z', '2024-05-01T18:00Z', '2024-06-12T18:00Z', '2024-07-31T18:00Z', '2024-09-18T18:00Z', '2024-11-07T19:00Z', '2024-12-18T19:00Z',
    '2025-01-29T19:00Z', '2025-03-19T18:00Z', '2025-05-07T18:00Z', '2025-06-18T18:00Z', '2025-07-30T18:00Z', '2025-09-17T18:00Z', '2025-10-29T18:00Z', '2025-12-10T19:00Z',
    '2026-01-28T19:00Z', '2026-03-18T18:00Z', '2026-04-29T18:00Z', '2026-06-17T18:00Z', '2026-07-29T18:00Z', '2026-09-16T18:00Z', '2026-10-28T18:00Z', '2026-12-09T19:00Z',
    '2027-01-27T19:00Z', '2027-03-17T18:00Z', '2027-04-28T18:00Z', '2027-06-09T18:00Z', '2027-07-28T18:00Z', '2027-09-15T18:00Z', '2027-10-27T18:00Z', '2027-11-17T19:00Z'
  ].map(iso => Date.parse(iso)));
  // No new position from 24 h before a statement to 6 h after (pre-registered, 4 Dec 2026). Over 2
  // years it lifted all five positive strategies in both tiers, slightly (+0.004 to +0.009R), and
  // trades held through a statement averaged -0.21R against -0.06R for the rest (191 vs 10,379).
  const EVENT_WINDOW = Object.freeze({ before: 24 * HOUR, after: 6 * HOUR });
  /** The FOMC statement whose quiet window contains t (ms), or null. */
  function eventNear(t) {
    for (const at of FOMC_STATEMENTS) if (t >= at - EVENT_WINDOW.before && t <= at + EVENT_WINDOW.after) return at;
    return null;
  }
  const nextEvent = t => FOMC_STATEMENTS.find(at => at + EVENT_WINDOW.after >= t) || null;

  // ---------- macro, information only (research/macro.js) ----------
  // The dollar (Kraken EUR/USD) and gold (Kraken PAXG/USD), daily. A dollar filter was tested on 4 Dec
  // 2026 and did NOT meet its pre-registered rule (3 of 5 positive strategies better in both tiers, worst
  // -0.028R), so these figures are shown in the report and never decide a trade.
  /** Kraken's OHLC answer as sorted [dayStart ms, close] rows. */
  function parseKrakenDaily(answer) {
    const result = answer && answer.result;
    const key = result && Object.keys(result).find(k => k !== 'last');
    if (!key || !Array.isArray(result[key]) || (answer.error && answer.error.length)) throw new Error('unexpected Kraken OHLC answer');
    return result[key].map(row => [Number(row[0]) * 1000, Number(row[4])]).filter(([t, c]) => finite(t) && c > 0).sort((a, b) => a[0] - b[0]);
  }
  /** The change over the last n COMPLETE days at time t (a day counts only after it has ended), or null. */
  function changeOverDays(rows, t, n = 20) {
    if (!Array.isArray(rows)) return null;
    let k = -1;
    for (let lo = 0, hi = rows.length - 1; lo <= hi;) { const mid = (lo + hi) >> 1; if (rows[mid][0] + DAY <= t) { k = mid; lo = mid + 1; } else hi = mid - 1; }
    return k >= n ? rows[k][1] / rows[k - n][1] - 1 : null;
  }

  // ---------- news, information only: GDELT (super-agent roadmap, phase 5) ----------
  // GDELT's DOC API covers only the last 3 months, so a news rule cannot be tested on 2 years yet.
  // The agent records each day's average news tone to build that history; the pre-registered test
  // (research/README.md) runs once 180 days exist. Headlines are untrusted text: kept as plain,
  // trimmed strings and never interpreted.
  const GDELT_TIME = s => { const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(s || '')); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN; };
  const plainText = (value, max) => String(value || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  /** GDELT timelinetone JSON as sorted [time ms, tone] rows. */
  function parseGdeltTone(answer) {
    const series = answer && Array.isArray(answer.timeline) ? answer.timeline[0] : null;
    if (!series || !Array.isArray(series.data)) throw new Error('unexpected GDELT tone answer');
    return series.data.map(row => [GDELT_TIME(row.date), Number(row.value)]).filter(([t, v]) => finite(t) && finite(v)).sort((a, b) => a[0] - b[0]);
  }
  /** GDELT artlist JSON as [{ title, domain, url, at }] (plain text, https links only). */
  function parseGdeltArticles(answer) {
    if (!answer || !Array.isArray(answer.articles)) throw new Error('unexpected GDELT article answer');
    return answer.articles.map(a => ({ title: plainText(a.title, 140), domain: plainText(a.domain, 60), url: /^https:\/\/[^\s"'<>]+$/.test(String(a.url || '')) ? String(a.url).slice(0, 300) : null, at: GDELT_TIME(a.seendate) }))
      .filter(a => a.title && finite(a.at));
  }
  /**
   * A GDELT failure that means "busy right now", not "down": a 429 (one request per 5 s per shared
   * address), a 502/503/504 from its overloaded front end (15 Dec 2026: one 503 after five 429s sent
   * the back-off to 12 h), or a connection it did not accept in time. Asked again in 10 minutes.
   */
  const NEWS_BUSY = /\bHTTP (429|502|503|504)\b|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|TimeoutError|aborted due to timeout|^fetch failed$/;
  /** Daily mean tone: [[dayStart, mean]] for the days in the rows. */
  function dailyTone(rows) {
    const days = new Map();
    for (const [t, v] of rows) { const d = Math.floor(t / DAY) * DAY; const e = days.get(d) || [0, 0]; days.set(d, [e[0] + v, e[1] + 1]); }
    return [...days.entries()].sort((a, b) => a[0] - b[0]).map(([d, [sum, n]]) => [d, Math.round(sum / n * 1000) / 1000]);
  }

  // ---------- the funding snapshot: the history in a compact, lossless form ----------
  // Times as millisecond deltas, rates as integers of 1e-10 (Hyperliquid quotes at most 10 decimals):
  // about half the size of the plain rows, and decoded back exactly.
  const FUNDING_SCALE = 1e10;
  function encodeFundingSnapshot(store, at) {
    const coins = {};
    for (const [coin, entry] of Object.entries((store && store.coins) || {})) {
      let previous = 0;
      coins[coin] = { cursor: entry.cursor, t: entry.rows.map(([t]) => { const d = t - previous; previous = t; return d; }), r: entry.rows.map(([, rate]) => Math.round(rate * FUNDING_SCALE)) };
    }
    return { kind: 'funding-snapshot', version: 1, at, coins };
  }
  function decodeFundingSnapshot(snapshot) {
    if (!snapshot || snapshot.kind !== 'funding-snapshot' || snapshot.version !== 1 || !snapshot.coins || typeof snapshot.coins !== 'object') return null;
    const coins = {};
    for (const [coin, entry] of Object.entries(snapshot.coins)) {
      if (!entry || !Array.isArray(entry.t) || !Array.isArray(entry.r) || entry.t.length !== entry.r.length || !finite(entry.cursor)) return null;
      let t = 0;
      const rows = entry.t.map((d, i) => { t += d; return [t, entry.r[i] / FUNDING_SCALE]; });
      if (rows.some(([time, rate]) => !finite(time) || !finite(rate))) return null;
      coins[coin] = { cursor: entry.cursor, rows };
    }
    return { coins };
  }

  // ---------- the crowd: Hyperliquid's hourly funding (research/crowding.js) ----------
  /** Mean hourly funding over the 24 hours before t, from sorted [time, rate] rows; null with fewer than 12 hours. */
  function fundingMeanAt(rows, t) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const lowerBound = x => { let lo = 0; let hi = rows.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid][0] < x) lo = mid + 1; else hi = mid; } return lo; };
    const a = lowerBound(t - DAY);
    const b = lowerBound(t);
    if (b - a < 12) return null;
    let sum = 0;
    for (let k = a; k < b; k += 1) sum += rows[k][1];
    return sum / (b - a);
  }
  /** Hyperliquid's fundingHistory answer as sorted [time, rate] rows. */
  function parseFundingHistory(answer) {
    if (!Array.isArray(answer)) throw new Error('unexpected fundingHistory answer');
    return answer.map(row => [Number(row && row.time), Number(row && row.fundingRate)]).filter(([t, rate]) => finite(t) && finite(rate)).sort((a, b) => a[0] - b[0]);
  }
  const marketContext = (series, mood = null, funding = null) => {
    const hasMarket = !!(series && series.length);
    const hasMood = !!(mood && mood.length);
    const hasFunding = !!(funding && funding.length);
    if (!hasMarket && !hasMood && !hasFunding) return null;
    return { market: hasMarket ? t => marketTrendAt(series, t) : () => null, mood: hasMood ? t => fearGreedAt(mood, t) : () => null, crowd: hasFunding ? t => fundingMeanAt(funding, t) : () => null };
  };

  /**
   * The market at a glance: Bitcoin's 4-hour trend (and since when), plus breadth, the number of
   * coins whose own hourly chart reads up, down or range. `trends` is { symbol: 'up'|'down'|'range' }.
   */
  function marketSummary(btcHourly, trends = {}, now = Infinity) {
    const series = marketTrendSeries(btcHourly, now);
    const last = series.length ? series[series.length - 1] : null;
    let since = null;
    if (last && last.trend) {
      since = last.closeAt;
      for (let i = series.length - 2; i >= 0 && series[i].trend === last.trend; i -= 1) since = series[i].closeAt;
    }
    const breadth = { up: 0, down: 0, range: 0 };
    for (const trend of Object.values(trends)) if (trend in breadth) breadth[trend] += 1;
    return { btc4h: last ? last.trend : null, since, breadth, coins: breadth.up + breadth.down + breadth.range };
  }
  const timeframeOf = (name, strategies = STRATEGIES) => (strategies[name] && strategies[name].timeframe) || TIMEFRAMES[name] || 1;

  /** Hourly bars -> N-hour bars aligned to UTC (only complete buckets when `now` is given). */
  function aggregateCandles(candles, hours, now = Infinity) {
    if (hours <= 1) return candles;
    const size = hours * HOUR;
    const out = [];
    for (const bar of candles) {
      const t = Math.floor(bar.t / size) * size;
      const last = out[out.length - 1];
      if (last && last.t === t) { last.h = Math.max(last.h, bar.h); last.l = Math.min(last.l, bar.l); last.c = bar.c; last.v += bar.v; last.n += 1; }
      else out.push({ t, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v, n: 1 });
    }
    return out.filter(bar => bar.n === hours && bar.t + size <= now).map(({ n, ...bar }) => bar);
  }

  // ---------- positions ----------
  /** Fill price after slippage: buying costs more, selling gets less. */
  const fillPrice = (price, buying, costs = COSTS) => price * (buying ? 1 + costs.slippage : 1 - costs.slippage);
  /** Liquidation price of an isolated-margin position (before fees and funding). */
  function liquidationPrice(side, entry, leverage, costs = COSTS) {
    return side === 'LONG' ? entry * (1 - 1 / leverage + costs.maintenance) : entry * (1 + 1 / leverage - costs.maintenance);
  }

  /**
   * Sizes a trade so that a stop-out costs `riskAmount` including fees and slippage, then picks the
   * smallest leverage that keeps the margin within `maxMargin`, never above `maxLeverage`, and
   * always with the liquidation price safely beyond the stop. Returns null if it cannot be done.
   */
  function sizePosition({ side, price, stop, target, riskAmount, maxMargin, maxLeverage, costs = COSTS }) {
    if (!(price > 0 && stop > 0 && riskAmount > 0 && maxMargin > 0)) return null;
    if ((side === 'LONG' && stop >= price) || (side === 'SHORT' && stop <= price)) return null;
    const entry = fillPrice(price, side === 'LONG', costs);
    const exitAtStop = fillPrice(stop, side !== 'LONG', costs);
    const lossPerUnit = Math.abs(entry - exitAtStop) + costs.feeRate * (entry + exitAtStop);
    let qty = riskAmount / lossPerUnit;
    let notional = qty * entry;
    let leverage = Math.max(1, notional / maxMargin);
    if (leverage > maxLeverage) { leverage = maxLeverage; notional = maxMargin * maxLeverage; qty = notional / entry; }
    // The stop must sit well inside the liquidation price (gaps): at least half the distance again.
    const stopDistance = Math.abs(entry - stop) / entry;
    const maxSafeLeverage = 1 / (1.5 * stopDistance + costs.maintenance + 2 * costs.feeRate);
    if (leverage > maxSafeLeverage) {
      if (maxSafeLeverage < 1) return null;
      leverage = maxSafeLeverage;
      notional = Math.min(notional, maxMargin * leverage);
      qty = notional / entry;
    }
    const margin = notional / leverage;
    if (!(qty > 0 && margin > 0)) return null;
    return {
      side, entry, qty, notional, margin, leverage, stop, initialStop: stop, target,
      liquidation: liquidationPrice(side, entry, leverage, costs), entryFee: costs.feeRate * notional,
      risk: qty * lossPerUnit
    };
  }

  /** Profit of a position closed at `exitPrice` (before slippage), after fees and funding. */
  function settle(position, exitPrice, exitTime, costs = COSTS) {
    const exitFill = fillPrice(exitPrice, position.side !== 'LONG', costs);
    const gross = (position.side === 'LONG' ? exitFill - position.entry : position.entry - exitFill) * position.qty;
    const hours = Math.max(0, (exitTime - position.openedAt) / HOUR);
    const funding = position.notional * costs.fundingPer8h * Math.floor(hours / 8);
    const exitFee = costs.feeRate * exitFill * position.qty;
    // Isolated margin: the loss can never exceed the margin put up.
    const pnl = Math.max(-position.margin, gross - position.entryFee - exitFee - funding);
    return { exitFill, pnl, fees: position.entryFee + exitFee, funding, r: position.risk > 0 ? pnl / position.risk : 0 };
  }

  /**
   * Replays a position over the bars that came after its entry (any interval) and decides its fate:
   * liquidation, stop, target, time stop, or still open with a (possibly trailed) stop. A bar that
   * opens beyond the stop fills at its open (a gap); a bar that touches both stop and target is
   * counted as a stop (conservative). After +1.5 ATR the stop moves to break-even, and after that it
   * trails 2.5 ATR behind the best close (chandelier). Deterministic.
   * It resumes from the position's saved progress (`stop`, `best`, `checkedUntil`), so the live
   * autopilot can walk 1-minute bars incrementally. `trail: false` checks a still-forming bar for
   * stop / target / liquidation hits without trailing on its unfinished close.
   */
  function replayPosition(position, bars, { now = Infinity, costs = COSTS, timeStopHours = RULES.timeStopHours, trail = true, profitLock = RULES.profitLock } = {}) {
    const long = position.side === 'LONG';
    const atrValue = position.atr;
    let stop = finite(position.stop) ? position.stop : position.initialStop;
    let best = finite(position.best) ? position.best : position.entry;
    let lastPrice = position.entry;
    const from = Math.max(position.openedAt, finite(position.checkedUntil) ? position.checkedUntil : -Infinity);
    for (const bar of bars) {
      if (bar.t < from) continue;
      lastPrice = bar.c;
      const liq = position.liquidation;
      const hitStop = long ? bar.l <= stop : bar.h >= stop;
      const hitLiq = long ? bar.l <= liq : bar.h >= liq;
      const hitTarget = finite(position.target) && (long ? bar.h >= position.target : bar.l <= position.target);
      if (hitLiq && (long ? liq >= stop : liq <= stop)) return { exit: { price: liq, at: bar.t, reason: 'liquidated' }, stop, best, lastPrice };
      if (hitStop) {
        const gap = long ? bar.o < stop : bar.o > stop;
        const price = gap ? bar.o : stop;
        const reason = stop === position.initialStop ? 'stop loss' : 'trailing stop';
        return { exit: { price, at: bar.t, reason: gap ? `${reason} (gap)` : reason }, stop, best, lastPrice };
      }
      if (hitTarget) {
        const gap = long ? bar.o > position.target : bar.o < position.target;
        return { exit: { price: gap ? bar.o : position.target, at: bar.t, reason: 'take profit' }, stop, best, lastPrice };
      }
      if (!trail) continue;
      // Trail only on closes, after the bar is done.
      best = long ? Math.max(best, bar.c) : Math.min(best, bar.c);
      // Profit lock (RULES.profitLock): keep part of a profit the trade already had on a close.
      if (finite(position.initialStop) && Math.abs(position.entry - position.initialStop) > 0) {
        const unit = Math.abs(position.entry - position.initialStop);
        const peakR = (long ? best - position.entry : position.entry - best) / unit;
        const step = profitLock.find(level => peakR >= level.atR);
        if (step) {
          const lock = long ? position.entry + step.lockR * unit : position.entry - step.lockR * unit;
          stop = long ? Math.max(stop, lock) : Math.min(stop, lock);
        }
      }
      if (finite(atrValue) && atrValue > 0) {
        const moved = long ? best - position.entry : position.entry - best;
        if (moved >= 1.5 * atrValue) {
          const trail = long ? Math.max(position.entry, best - 2.5 * atrValue) : Math.min(position.entry, best + 2.5 * atrValue);
          stop = long ? Math.max(stop, trail) : Math.min(stop, trail);
        }
      }
      if ((bar.t - position.openedAt) / HOUR >= timeStopHours && bar.t <= now) return { exit: { price: bar.c, at: bar.t, reason: 'time stop' }, stop, best, lastPrice };
    }
    return { exit: null, stop, best, lastPrice };
  }
  /** Unrealised result at `price`, after costs as if closed now. */
  function markPosition(position, price, now, costs = COSTS) {
    const result = settle(position, price, now, costs);
    return { price, pnl: result.pnl, equity: position.margin + result.pnl, returnOnMargin: result.pnl / position.margin };
  }

  // ---------- backtest and training ----------
  /**
   * Walks one strategy over one coin's bars with fixed risk per trade: a signal on bar i's close
   * enters at bar i+1's open; then replayPosition decides the exit on the bars after that. One
   * position at a time. Returns the trades with their R multiple (P&L / risk) after costs.
   */
  /** Every cost (fee, slippage, funding) times `k`: the cost stress test asks whether an edge survives 2x costs. */
  const COST_STRESS = 2;
  function stressedCosts(costs = COSTS, k = COST_STRESS) {
    return { ...costs, feeRate: costs.feeRate * k, slippage: costs.slippage * k, fundingPer8h: costs.fundingPer8h * k };
  }

  function backtest(candles, strategyName, params, { from = WARMUP, to = candles.length, costs = COSTS, ind = computeIndicators(candles), symbol = '', market = null, mood = null, funding = null, profitLock = RULES.profitLock, events = true, stress = null } = {}) {
    const strategy = STRATEGIES[strategyName];
    const context = marketContext(market, mood, funding);
    const tfMs = timeframeOf(strategyName) * HOUR;
    const trades = [];
    let i = Math.max(from, WARMUP);
    while (i < to - 1) {
      const signal = strategy.signal(candles, ind, i, params, context);
      if (!signal || (events && eventNear(candles[i].t + tfMs) !== null)) { i += 1; continue; }
      const next = candles[i + 1];
      // Re-anchor the stop and target to the next bar's open (the real entry), keeping the distances.
      const shift = next.o - candles[i].c;
      const sized = sizePosition({ side: signal.side, price: next.o, stop: signal.stop + shift, target: signal.target + shift, riskAmount: 100, maxMargin: 1e9, maxLeverage: 1, costs });
      if (!sized) { i += 1; continue; }
      const position = { ...sized, openedAt: next.t, atr: ind.atr[i] };
      // The entry bar itself can stop out or hit the target after the open.
      const result = replayPosition(position, candles.slice(i + 1, to), { costs, profitLock });
      if (!result.exit) break;                                          // still open at the end: not counted
      const outcome = settle(position, result.exit.price, result.exit.at, costs);
      const trade = { symbol, strategy: strategyName, side: signal.side, openedAt: next.t, closedAt: result.exit.at, entry: position.entry, exit: outcome.exitFill, reason: result.exit.reason, r: outcome.r };
      // The cost stress (information only): the same trade, same exit, sized and settled at `stress` costs.
      if (stress) {
        const heavy = sizePosition({ side: signal.side, price: next.o, stop: signal.stop + shift, target: signal.target + shift, riskAmount: 100, maxMargin: 1e9, maxLeverage: 1, costs: stress });
        trade.rStress = heavy ? settle({ ...heavy, openedAt: next.t }, result.exit.price, result.exit.at, stress).r : -1;
      }
      trades.push(trade);
      const exitIndex = candles.findIndex(candle => candle.t === result.exit.at);
      i = Math.max(i + 1, exitIndex + 1);
    }
    return trades;
  }

  function evidence(rs, minTrades = RULES.minTrades) {
    const ci = bootstrapCI(rs);
    return { trades: rs.length, wins: rs.filter(r => r > 0).length, meanR: mean(rs), ci, open: rs.length >= minTrades && ci[0] > 0 };
  }

  /**
   * The evidence gate, honest about two things (Bailey & Lopez de Prado on backtest overfitting):
   *  - dependence: the interval comes from a WEEKLY block bootstrap (see blockBootstrapCI);
   *  - multiple testing: `tests` hypotheses are judged at once (RULES.familySize: 9 strategies x 2
   *    tiers = 18), so the interval that must clear zero is Bonferroni-corrected (95% -> ~99.7%).
   * trades: [{ r, openedAt (ms or ISO) }]. `ci95` (weekly, uncorrected) says whether a strategy is
   * still undecided (learning book) or proven to lose; `ci` (corrected) opens the gate.
   */
  function evidenceOfTrades(trades, { tests = RULES.familySize, minTrades = RULES.minTrades, minWeeks = RULES.minWeeks } = {}) {
    const rs = trades.map(trade => trade.r);
    const byWeek = new Map();
    for (const trade of trades) {
      const week = weekOf(typeof trade.openedAt === 'string' ? Date.parse(trade.openedAt) : trade.openedAt);
      if (!byWeek.has(week)) byWeek.set(week, []);
      byWeek.get(week).push(trade.r);
    }
    const groups = [...byWeek.values()];
    const ci95 = blockBootstrapCI(groups, { alpha: .05 });
    const ci = tests > 1 ? blockBootstrapCI(groups, { alpha: .05 / tests }) : ci95;
    const enough = rs.length >= minTrades && groups.length >= minWeeks;
    return { trades: rs.length, weeks: groups.length, wins: rs.filter(r => r > 0).length, meanR: mean(rs), ci, ci95, tests, open: enough && ci[0] > 0 };
  }

  // ---------- forward vs backtest (information only): does each strategy live up to its test? ----------
  /**
   * For each tier x strategy, the forward trades (both books: the learning book trades the same
   * signals at small stakes, and R is per unit of risk) against what the walk-forward test expects
   * (`gate.meanR`, out of sample). Rules fixed in advance (14 Dec 2026): a verdict needs
   * FORWARD_CHECK.minTrades trades over FORWARD_CHECK.minWeeks weeks; then the weekly block-
   * bootstrap 95% interval of the live mean either holds the expectation ('consistent'), lies wholly
   * under it ('below': the test promised more than the market gives) or wholly over it ('above').
   * It decides nothing: the gate stays the only way into the normal book.
   * models: { core: { name: strategyStatus }, satellite: {...} } with gate.meanR (and gate.costs2x).
   */
  const FORWARD_CHECK = Object.freeze({ minTrades: 10, minWeeks: 2 });
  function forwardVsBacktest(history, models, { now = Date.now() } = {}) {
    const rows = [];
    for (const [tier, strategies] of Object.entries(models || {})) {
      for (const [name, s] of Object.entries(strategies || {})) {
        if (!s || !s.gate || !finite(s.gate.meanR)) continue;
        const trades = (history || []).filter(t => t.strategy === name && (t.tier || 'core') === tier && finite(t.r) && t.risk > 0 && Date.parse(t.closedAt || t.openedAt) <= now);
        if (!trades.length) continue;
        const ev = evidenceOfTrades(trades, { tests: 1, minTrades: FORWARD_CHECK.minTrades, minWeeks: FORWARD_CHECK.minWeeks });
        const expected = s.gate.meanR;
        const enough = ev.trades >= FORWARD_CHECK.minTrades && ev.weeks >= FORWARD_CHECK.minWeeks;
        const verdict = !enough ? 'collecting' : ev.ci95[1] < expected ? 'below' : ev.ci95[0] > expected ? 'above' : 'consistent';
        rows.push({ tier, strategy: name, trades: ev.trades, weeks: ev.weeks, learning: trades.filter(t => t.learning).length, meanR: ev.meanR, ci95: ev.ci95, expected, expected2x: s.gate.costs2x && finite(s.gate.costs2x.meanR) ? s.gate.costs2x.meanR : null, gateOpen: !!s.gate.open, verdict });
      }
    }
    rows.sort((a, b) => b.trades - a.trades);
    const count = v => rows.filter(r => r.verdict === v).length;
    return { rule: FORWARD_CHECK, strategies: rows.length, consistent: count('consistent'), below: count('below'), above: count('above'), collecting: count('collecting'), rows };
  }

  // ---------- sequential evidence gate (opt-in: RULES.gateMode 'sequential') ----------
  /**
   * A second way to open the gate, built to show a real edge sooner WITHOUT a looser error rate.
   * Rules fixed before any result is seen (24 Dec 2026):
   *  - Pre-registration: once, a small family of candidates is frozen (registerCandidates): at most
   *    `maxCandidates`, ranked by the training window's weekly 95% lower bound, never one that the
   *    training window already proves to lose. Only trades OPENED after that moment count.
   *  - Forward trades only (both books, in R): no backtest trade, so no choice made on the
   *    training window can leak into the test.
   *  - One observation per COMPLETED calendar week (the mean R of the trades closed that week): trades
   *    of one week move together, and a week still running is never looked at.
   *  - A test that may be checked every tick: a betting e-process (Waudby-Smith & Ramdas 2023) for
   *    "mean weekly R <= 0". Its running peak gives an anytime-valid p-value = 1 / peak, so checking
   *    it again and again does not inflate the error rate (repeated bootstrap looks would).
   *  - Holm's step-down across the family (family-wise error <= alpha, as Bonferroni, never larger).
   *  - The bars of the classic gate stay: 30+ trades over 12+ weeks before a gate can open.
   *  - Assumption: no week's mean R is below `rFloor` (-1.5R; a stop costs about -1R). A week below
   *    it retires that candidate for good: its gate can no longer open.
   * The cost: forward evidence starts from zero at registration, so it takes calendar time.
   */
  const SEQUENTIAL_GATE = Object.freeze({ alpha: .05, maxCandidates: 4, rFloor: -1.5, lambdaMax: .5, minTrades: RULES.minTrades, minWeeks: RULES.minWeeks });

  /** Freezes the family once: model = { strategies, satellite: { strategies } } as `train` returns. */
  function registerCandidates(model, { now = Date.now(), config = SEQUENTIAL_GATE } = {}) {
    const rows = [];
    for (const [tier, tierModel] of [['core', model], ['satellite', model && model.satellite]]) {
      for (const [name, s] of Object.entries((tierModel && tierModel.strategies) || {})) {
        const gate = s && s.gate;
        const ci = gate && (gate.ci95 || gate.ci);
        if (!Array.isArray(ci)) continue;
        const proven = gate.trades >= config.minTrades && (gate.weeks === undefined || gate.weeks >= config.minWeeks) && ci[1] <= 0;
        if (!proven) rows.push({ tier, strategy: name, lower: ci[0] });
      }
    }
    rows.sort((a, b) => (b.lower - a.lower) || a.tier.localeCompare(b.tier) || a.strategy.localeCompare(b.strategy));
    return {
      registeredAt: new Date(now).toISOString(),
      rule: `top ${config.maxCandidates} by the training window's weekly 95% lower bound, none proven to lose; forward trades opened after registeredAt`,
      candidates: rows.slice(0, config.maxCandidates).map(({ tier, strategy }) => ({ tier, strategy }))
    };
  }

  /** Mean R per completed calendar week of closing, oldest first: [{ week, n, mean }]. */
  function weeklyMeans(trades, { now = Date.now() } = {}) {
    const current = weekOf(now);
    const byWeek = new Map();
    for (const trade of trades) {
      const week = weekOf(Date.parse(trade.closedAt));
      if (!(week < current)) continue;
      if (!byWeek.has(week)) byWeek.set(week, []);
      byWeek.get(week).push(trade.r);
    }
    return [...byWeek.entries()].sort(([a], [b]) => a - b).map(([week, rs]) => ({ week, n: rs.length, mean: mean(rs) }));
  }

  /**
   * Betting e-process against "mean <= 0" on weekly means x_1, x_2, ...: wealth *= 1 + lambda_t x_t,
   * with lambda_t in [0, lambdaMax] chosen from the earlier weeks only (a predictable plug-in of
   * mean / variance, starting from a prior of mean 0, variance 1). Under the null its wealth is a
   * nonnegative supermartingale, so P(peak ever >= 1/a) <= a (Ville's inequality).
   */
  function eProcess(xs, { rFloor = SEQUENTIAL_GATE.rFloor, lambdaMax = SEQUENTIAL_GATE.lambdaMax } = {}) {
    let wealth = 1; let peak = 1; let n = 0; let sum = 0; let sumSq = 0; let retired = false;
    for (const x of xs) {
      if (!(x >= rFloor)) { retired = true; wealth = 0; break; }
      const mu = sum / (n + 1);
      const variance = Math.max(.01, (sumSq + 1) / (n + 1) - mu * mu);
      const lambda = Math.min(lambdaMax, Math.max(0, mu / variance));
      wealth *= 1 + lambda * x;
      peak = Math.max(peak, wealth);
      n += 1; sum += x; sumSq += x * x;
    }
    return { wealth, peak, weeks: n, retired };
  }

  /**
   * The sequential gate for a registered family. history: closed trades { strategy, tier, r, risk,
   * openedAt, closedAt }. Returns null without a registry; else one row per candidate with its
   * e-value, anytime-valid p, Holm decision and `open` (Holm AND 30+ trades AND 12+ weeks AND not retired).
   */
  function sequentialGate(history, registry, { now = Date.now(), config = SEQUENTIAL_GATE } = {}) {
    if (!registry || !Array.isArray(registry.candidates) || !registry.candidates.length) return null;
    const since = Date.parse(registry.registeredAt);
    if (!finite(since)) return null;
    const rows = registry.candidates.map(({ tier, strategy }) => {
      const trades = (history || []).filter(t => t.strategy === strategy && (t.tier || 'core') === tier && finite(t.r) && t.risk > 0 && t.closedAt && Date.parse(t.openedAt) >= since && Date.parse(t.closedAt) <= now);
      const weeks = weeklyMeans(trades, { now });
      const e = eProcess(weeks.map(w => w.mean), config);
      const counted = weeks.reduce((sum, w) => sum + w.n, 0);
      return {
        tier, strategy, trades: counted, weeks: weeks.length, meanR: counted ? weeks.reduce((sum, w) => sum + w.mean * w.n, 0) / counted : 0,
        eValue: e.peak, p: e.retired ? 1 : Math.min(1, 1 / e.peak), retired: e.retired,
        enough: counted >= config.minTrades && weeks.length >= config.minWeeks
      };
    });
    // Holm: the k-th smallest p (k = 0, 1, ...) must be <= alpha / (m - k), stopping at the first failure.
    const m = rows.length;
    const order = rows.map((row, i) => i).sort((a, b) => rows[a].p - rows[b].p);
    for (const row of rows) row.rejected = false;
    for (let k = 0; k < m; k += 1) {
      const row = rows[order[k]];
      row.threshold = config.alpha / (m - k);
      if (row.p <= row.threshold) row.rejected = true; else break;
    }
    for (const row of rows) row.open = row.rejected && row.enough && !row.retired;
    return { registeredAt: registry.registeredAt, alpha: config.alpha, family: m, needE: m / config.alpha, rows };
  }

  /**
   * Puts the sequential result on each strategy's gate (`gate.sequential`, information). Only in
   * mode 'sequential' does it decide: gate.open becomes the sequential decision and the training
   * window's own verdict is kept as gate.classicOpen.
   */
  function applySequentialGate(model, result, { mode = RULES.gateMode } = {}) {
    const rowOf = (tier, name) => result && result.rows.find(row => row.tier === tier && row.strategy === name);
    for (const [tier, tierModel] of [['core', model], ['satellite', model && model.satellite]]) {
      for (const [name, s] of Object.entries((tierModel && tierModel.strategies) || {})) {
        if (!s || !s.gate) continue;
        const row = rowOf(tier, name);
        s.gate.sequential = row ? { trades: row.trades, weeks: row.weeks, meanR: row.meanR, eValue: row.eValue, needE: result.needE, p: row.p, rejected: row.rejected, retired: row.retired, open: row.open } : null;
        if (mode !== 'sequential') continue;
        if (!('classicOpen' in s.gate)) s.gate.classicOpen = !!s.gate.open;
        s.gate.open = !!(row && row.open);
        s.gate.mode = 'sequential';
      }
    }
    return model;
  }

  // ---------- data check (information only): what a single bad print could do to a backtest ----------
  /**
   * Checks one coin's bars (oldest first, already normalised): missing bars (a gap longer than one
   * interval), timestamps out of order, and SPIKES: a close beyond `sigmas` robust standard
   * deviations of the bar-to-bar log return (median absolute deviation x 1.4826) that comes back
   * at once (the next close undoes at least 75% of it). That is the mark of a bad print. A real
   * crash also moves 10 sigma, since crypto has fat tails, but it does not undo itself an hour
   * later; plain big moves are only counted. Flagged for a look, never removed.
   */
  function checkCandles(candles, { intervalMs = HOUR, sigmas = 10 } = {}) {
    const result = { bars: candles.length, missing: 0, longestGapMs: 0, bigMoves: 0, jumps: [], backwards: 0 };
    if (candles.length < 3) return result;
    const returns = [];
    for (let i = 1; i < candles.length; i += 1) {
      const gap = candles[i].t - candles[i - 1].t;
      if (gap <= 0) { result.backwards += 1; continue; }
      if (gap > intervalMs) { result.missing += Math.round(gap / intervalMs) - 1; result.longestGapMs = Math.max(result.longestGapMs, gap - intervalMs); }
      returns.push({ t: candles[i].t, r: Math.log(candles[i].c / candles[i - 1].c) });
    }
    const center = median(returns.map(x => x.r));
    const spread = 1.4826 * median(returns.map(x => Math.abs(x.r - center)));
    if (spread > 0) {
      const big = x => Math.abs((x.r - center) / spread) > sigmas;
      for (let i = 0; i < returns.length; i += 1) {
        const x = returns[i];
        if (!big(x)) continue;
        result.bigMoves += 1;
        const back = returns[i + 1];
        if (back && big(back) && Math.sign(back.r) !== Math.sign(x.r) && Math.abs(x.r + back.r) <= .25 * Math.abs(x.r)) {
          result.jumps.push({ t: x.t, sigmas: Math.round((x.r - center) / spread * 10) / 10 });
          i += 1;                                                     // its return is the same event
        }
      }
    }
    return result;
  }
  /** The data check over every coin's training bars: totals and the coins worth a look. */
  function dataCheck(candlesBySymbol, options = {}) {
    const rows = Object.entries(candlesBySymbol).map(([symbol, candles]) => ({ symbol, ...checkCandles(candles, options) }));
    const worst = rows.slice().sort((a, b) => b.longestGapMs - a.longestGapMs)[0];
    return {
      coins: rows.length, bars: rows.reduce((s, r) => s + r.bars, 0), missing: rows.reduce((s, r) => s + r.missing, 0),
      longestGap: worst && worst.longestGapMs > 0 ? { symbol: worst.symbol, hours: Math.round(worst.longestGapMs / HOUR) } : null,
      jumps: rows.reduce((s, r) => s + r.jumps.length, 0), bigMoves: rows.reduce((s, r) => s + r.bigMoves, 0), backwards: rows.reduce((s, r) => s + r.backwards, 0),
      flagged: rows.filter(r => r.jumps.length || r.backwards).map(r => ({ symbol: r.symbol, jumps: r.jumps.slice(0, 3).map(j => ({ at: new Date(j.t).toISOString(), sigmas: j.sigmas })), count: r.jumps.length, backwards: r.backwards })).slice(0, 8)
    };
  }

  // ---------- bias check (information only): the two backtest traps freqtrade's analysis tools look for ----------
  /**
   * LOOKAHEAD: a strategy's signal at bar i must not change when the bars after i are removed. A
   * strategy or indicator that peeks at the future looks brilliant in a backtest and cannot trade.
   * WARM-UP: the live tick computes indicators on only `liveBars` hourly bars, while training had
   * years of them. Recursive indicators (EMA200 above all) depend on where they start, so the same
   * bar could read differently live than in the backtest that earned the strategy its record.
   * Both compare every strategy and parameter set at `samples` recent decision points, each on its
   * own timeframe, without market context (the mood, BTC-trend and crowding filters stay out of the
   * way; they read their own series). Any difference is counted, with a few examples.
   */
  function biasCheck(candles, { liveBars = 900, samples = 12, strategies = STRATEGIES } = {}) {
    const result = { points: 0, signals: 0, lookahead: 0, warmup: 0, examples: [] };
    // Decision points end on a closed 4-hour bar, so both timeframes decide there.
    let e = candles.length - 1;
    while (e >= 0 && (candles[e].t + HOUR) % (4 * HOUR) !== 0) e -= 1;
    const timeframes = [...new Set(Object.keys(strategies).map(name => timeframeOf(name, strategies)))];
    const whole = Object.fromEntries(timeframes.map(tf => [tf, aggregateCandles(candles, tf)]));
    const wholeInd = Object.fromEntries(timeframes.map(tf => [tf, computeIndicators(whole[tf])]));
    const same = (a, b) => (!a && !b) || (!!a && !!b && a.side === b.side);
    for (let k = 0; k < samples && e - liveBars >= 0; k += 1, e -= 4) {
      const now = candles[e].t + HOUR;
      const upTo = candles.slice(0, e + 1);
      const live = candles.slice(e + 1 - liveBars, e + 1);
      let counted = false;
      for (const tf of timeframes) {
        const cut = aggregateCandles(upTo, tf, now);
        const short = aggregateCandles(live, tf, now);
        if (short.length < WARMUP || !cut.length) continue;
        const last = cut[cut.length - 1];
        const j = whole[tf].findIndex(bar => bar.t === last.t);
        if (j < 0 || short[short.length - 1].t !== last.t) continue;
        const cutInd = computeIndicators(cut);
        const shortInd = computeIndicators(short);
        counted = true;
        for (const [name, strategy] of Object.entries(strategies)) {
          if (timeframeOf(name, strategies) !== tf) continue;
          for (const params of strategy.grid) {
            const future = strategy.signal(whole[tf], wholeInd[tf], j, params, null);
            const honest = strategy.signal(cut, cutInd, cut.length - 1, params, null);
            const fresh = strategy.signal(short, shortInd, short.length - 1, params, null);
            if (future || honest || fresh) result.signals += 1;
            const at = new Date(last.t).toISOString();
            if (!same(future, honest)) { result.lookahead += 1; if (result.examples.length < 5) result.examples.push({ kind: 'lookahead', strategy: name, at }); }
            if (!same(honest, fresh)) { result.warmup += 1; if (result.examples.length < 5) result.examples.push({ kind: 'warm-up', strategy: name, at }); }
          }
        }
      }
      if (counted) result.points += 1;
    }
    return result;
  }
  /** The bias check over several coins: totals, and the coins with a difference. */
  function biasChecks(candlesBySymbol, options = {}) {
    const rows = Object.entries(candlesBySymbol).map(([symbol, candles]) => ({ symbol, ...biasCheck(candles, options) }));
    const sum = key => rows.reduce((s, r) => s + r[key], 0);
    return {
      coins: rows.length, liveBars: options.liveBars || 900, points: sum('points'), signals: sum('signals'), lookahead: sum('lookahead'), warmup: sum('warmup'),
      flagged: rows.filter(r => r.lookahead || r.warmup).map(r => ({ symbol: r.symbol, lookahead: r.lookahead, warmup: r.warmup, examples: r.examples })).slice(0, 8)
    };
  }

  // ---------- the deflated Sharpe ratio (Bailey & Lopez de Prado 2014), information only ----------
  // Standard normal CDF (Abramowitz-Stegun 7.1.26 erf, |error| < 1.5e-7) and its inverse (Acklam).
  function normCdf(x) {
    const z = Math.abs(x) / Math.SQRT2;
    const t = 1 / (1 + .3275911 * z);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-z * z);
    return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
  }
  function normInv(p) {
    if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    const c = [-.007784894002430293, -.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [.007784695709041462, .3224671290700398, 2.445134137142996, 3.754408661907416];
    const lo = .02425;
    if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - lo) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    const q = p - .5; const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  /** The Sharpe ratio per trade (mean R / standard deviation) with the skewness and (non-excess) kurtosis. */
  function sharpeOf(rs) {
    const n = rs.length;
    if (n < 3) return null;
    const m = mean(rs);
    const sd = Math.sqrt(rs.reduce((s, r) => s + (r - m) ** 2, 0) / (n - 1));
    if (!(sd > 0)) return null;
    const m2 = rs.reduce((s, r) => s + (r - m) ** 2, 0) / n;
    const skew = rs.reduce((s, r) => s + (r - m) ** 3, 0) / n / m2 ** 1.5;
    const kurt = rs.reduce((s, r) => s + (r - m) ** 4, 0) / n / m2 ** 2;
    return { sharpe: m / sd, skew, kurt, n };
  }
  /**
   * The probability that the true Sharpe ratio beats the best of `trials` worthless strategies, whose
   * Sharpe ratios spread with `srVariance`. 0.95 or more would be evidence; most are far below.
   * It charges every trial, so a search that tried many ideas must clear a higher bar.
   */
  const EULER_GAMMA = .5772156649;
  function deflatedSharpe(rs, { trials, srVariance }) {
    const s = sharpeOf(rs);
    if (!s || !(trials >= 2) || !(srVariance >= 0)) return null;
    const sr0 = Math.sqrt(srVariance) * ((1 - EULER_GAMMA) * normInv(1 - 1 / trials) + EULER_GAMMA * normInv(1 - 1 / (trials * Math.E)));
    const denominator = 1 - s.skew * s.sharpe + (s.kurt - 1) / 4 * s.sharpe ** 2;
    if (!(denominator > 0)) return null;
    const probability = normCdf((s.sharpe - sr0) * Math.sqrt(s.n - 1) / Math.sqrt(denominator));
    return { sharpe: s.sharpe, sr0, probability, trials, passes: probability >= .95 };
  }
  /** Every parameter set the training tries, in both tiers: the N the deflated Sharpe ratio charges for. */
  const trialsTried = () => Object.values(STRATEGIES).reduce((n, strategy) => n + strategy.grid.length, 0) * 2;

  /**
   * Walk-forward training over several coins. For each strategy: the parameter set with the best
   * mean R on the first `split` of every coin's history (needs 10+ trades), then the evidence gate
   * judged ONLY on the trades in the remaining, unseen part.
   */
  function train(candlesBySymbol, { split = .6, costs = COSTS, now = Date.now(), tests = RULES.familySize, market = null, costsBySymbol = null, mood = null, fundingBySymbol = null, profitLock = RULES.profitLock } = {}) {
    const fundingOf = symbol => (fundingBySymbol && fundingBySymbol[symbol]) || null;
    // Each coin's own costs when they are known (measured order books), else the common ones.
    const costOf = symbol => (costsBySymbol && costsBySymbol[symbol]) || costs;
    // The market's direction from Bitcoin's hourly bars (given, or found among the coins).
    const marketSeries = marketTrendSeries(market || candlesBySymbol['BTC-USD']);
    const seriesByTf = {};
    const seriesFor = tf => {
      if (!seriesByTf[tf]) {
        seriesByTf[tf] = Object.entries(candlesBySymbol).map(([symbol, candles]) => [symbol, aggregateCandles(candles, tf)])
          .filter(([, candles]) => candles.length > WARMUP + 50)
          .map(([symbol, candles]) => ({ symbol, candles, ind: computeIndicators(candles), cut: Math.floor(WARMUP + (candles.length - WARMUP) * split) }));
      }
      return seriesByTf[tf];
    };
    const series = seriesFor(1);
    const strategies = {};
    for (const name of Object.keys(STRATEGIES)) {
      const series = seriesFor(timeframeOf(name));
      if (!series.length) continue;
      let chosen = null;
      for (const params of STRATEGIES[name].grid) {
        const rs = series.flatMap(s => backtest(s.candles, name, params, { from: WARMUP, to: s.cut, costs: costOf(s.symbol), ind: s.ind, symbol: s.symbol, market: marketSeries, mood, funding: fundingOf(s.symbol), profitLock })).map(trade => trade.r);
        const score = rs.length >= 10 ? mean(rs) : -Infinity;
        if (!chosen || score > chosen.score) chosen = { params, score, inSample: rs.length };
      }
      const outTrades = series.flatMap(s => backtest(s.candles, name, chosen.params, { from: s.cut, to: s.candles.length, costs: costOf(s.symbol), ind: s.ind, symbol: s.symbol, market: marketSeries, mood, funding: fundingOf(s.symbol), profitLock, stress: stressedCosts(costOf(s.symbol)) }));
      const gate = evidenceOfTrades(outTrades, { tests });
      // Information only, never part of the gate: the unseen trades again at 2x every cost.
      if (outTrades.length) {
        const heavy = evidenceOfTrades(outTrades.map(trade => ({ r: trade.rStress, openedAt: trade.openedAt })), { tests: 1 });
        gate.costs2x = { meanR: heavy.meanR, ci95: heavy.ci95, survives: heavy.meanR > 0 };
      }
      strategies[name] = { label: STRATEGIES[name].label, timeframe: timeframeOf(name), params: chosen.params, inSampleTrades: chosen.inSample, inSampleMeanR: finite(chosen.score) ? chosen.score : null, gate, unseen: outTrades.map(trade => trade.r) };
    }
    // The deflated Sharpe ratio (information only, never part of the gate): the spread of the unseen
    // Sharpe ratios across this tier's strategies stands in for the spread of worthless trials.
    const sharpes = Object.values(strategies).map(s => s.unseen && sharpeOf(s.unseen)).filter(Boolean).map(s => s.sharpe);
    const srVariance = sharpes.length >= 2 ? sharpes.reduce((sum, x) => sum + (x - mean(sharpes)) ** 2, 0) / (sharpes.length - 1) : null;
    for (const s of Object.values(strategies)) {
      const dsr = srVariance === null ? null : deflatedSharpe(s.unseen || [], { trials: trialsTried(), srVariance });
      if (dsr) s.gate.dsr = dsr;
      delete s.unseen;
    }
    const bars = series.reduce((sum, s) => sum + s.candles.length, 0);
    return { trainedAt: now, symbols: series.map(s => s.symbol), bars, split, strategies };
  }

  // ---------- portfolio decisions ----------
  /**
   * Whether a new trade may open, and with what limits. `book` is 'gated' (the strategy's evidence
   * gate is open) or 'learning'. Returns { ok, reasons, riskAmount, maxMargin, maxLeverage }.
   */
  /** What a position can still lose if its current stop is hit (never more than its risk at entry). */
  function openRisk(held) {
    const atEntry = held.risk || 0;
    if (!(held.qty > 0) || !Number.isFinite(held.stop) || !Number.isFinite(held.entry)) return atEntry;
    const distance = held.side === 'LONG' ? held.entry - held.stop : held.stop - held.entry;
    return Math.min(atEntry, Math.max(0, distance * held.qty));
  }

  /**
   * Evidence-based leverage: the normal book's risk per trade grows only with proof, and falls
   * back on its own. `gate` is the strategy's out-of-sample gate (same tier), `live` its liveReview,
   * `drawdown` the account's fall from its peak (0..1).
   *   1x  gate open                                                        -> 1% risk
   *   1.5x lower 95% bound >= +0.05R and >= 5 live trades averaging > 0R  -> 1.5%
   *   2x  lower 95% bound >= +0.10R and >= 10 live trades averaging >= +0.20R -> 2%
   * A drawdown of 5%+ from the peak, or a demotion, brings it back to 1x. Real money is not
   * affected: LIVE_LIMITS stay at $25 per order and no leverage.
   */
  const LEVERAGE_TIERS = Object.freeze([
    { scale: 2, minLower: .10, minLive: 10, minLiveR: .2 },
    { scale: 1.5, minLower: .05, minLive: 5, minLiveR: 1e-9 }
  ]);
  function leverageTier({ gate, live, drawdown = 0 }) {
    const base = { scale: 1, reason: 'base risk' };
    if (!gate || !gate.open) return base;
    if (live && live.demoted) return { scale: 1, reason: 'demoted by live results' };
    if (drawdown >= .05) return { scale: 1, reason: `account ${(drawdown * 100).toFixed(1)}% below its peak` };
    for (const tier of LEVERAGE_TIERS) {
      if (gate.ci[0] >= tier.minLower && live && live.trades >= tier.minLive && live.meanR >= tier.minLiveR) {
        return { scale: tier.scale, reason: `proven: out-of-sample lower bound ${gate.ci[0] >= 0 ? '+' : ''}${gate.ci[0].toFixed(2)}R, live ${live.meanR >= 0 ? '+' : ''}${live.meanR.toFixed(2)}R over ${live.trades} trades` };
      }
    }
    return { scale: 1, reason: 'not enough evidence for more' };
  }

  function admit({ account, positions, symbol, side, book, now, lastLossAt = {}, rules = RULES, equity, riskScale = 1 }) {
    const reasons = [];
    const open = Object.values(positions);
    if (account.halted) reasons.push('kill-switch: account halted');
    // Each book has its own budget: the learning book's small research trades never take the
    // place (count or side risk) of a strategy that passed the evidence gate. Margin is shared.
    const learningBook = book === 'learning';
    const inBook = open.filter(held => (held.book === 'learning') === learningBook);
    const maxOpen = learningBook ? (rules.learnMaxOpen ?? rules.maxOpen) : rules.maxOpen;
    if (inBook.length >= maxOpen) reasons.push(`already ${inBook.length} open ${learningBook ? 'learning' : 'normal-book'} positions (max ${maxOpen})`);
    if (open.some(held => held.symbol === symbol)) reasons.push('already a position on this coin');
    const lastLoss = lastLossAt[symbol];
    if (lastLoss && now - lastLoss < rules.cooldownHours * HOUR) reasons.push(`cool-down after a loss (${rules.cooldownHours} h)`);
    const day = new Date(now).toISOString().slice(0, 10);
    if (account.day === day && account.dayStartEquity > 0 && (equity - account.dayStartEquity) / account.dayStartEquity <= -rules.dailyLossPct) reasons.push(`daily loss limit (-${rules.dailyLossPct * 100}%) reached`);
    const riskPct = book === 'gated' ? rules.riskPct * Math.min(2, Math.max(1, riskScale)) : rules.learnRiskPct;
    const riskAmount = riskPct * equity;
    const sideCap = learningBook ? (rules.learnSideRiskPct ?? rules.maxSideRiskPct) : rules.maxSideRiskPct;
    // Risk still open, not risk at entry: once a stop has trailed to break-even (or beyond), that
    // position can no longer lose its 1R, and it must not keep blocking new trades in its direction.
    const sideRisk = inBook.filter(held => held.side === side).reduce((sum, held) => sum + openRisk(held), 0);
    if (sideRisk + riskAmount > sideCap * equity) reasons.push(`too much ${side.toLowerCase()} risk at once (crypto moves together)`);
    const usedMargin = open.reduce((sum, held) => sum + held.margin, 0);
    // The learning book also has its own margin budget, inside the shared one.
    const learnRoom = learningBook && rules.learnMaxMarginPct !== undefined ? rules.learnMaxMarginPct * equity - inBook.reduce((sum, held) => sum + held.margin, 0) : Infinity;
    const maxMargin = Math.min(rules.maxPositionPct * equity, rules.maxMarginPct * equity - usedMargin, account.cash, learnRoom);
    if (!(maxMargin > 0)) reasons.push('no free margin');
    return { ok: reasons.length === 0, reasons, riskAmount, maxMargin, maxLeverage: book === 'gated' ? rules.maxLeverage : rules.learnMaxLeverage };
  }

  /**
   * The live watchdog. The evidence gate judges a strategy on history; this judges it on what it
   * actually did since: its last `liveReviewTrades` closed trades (either book, in R, newest first in
   * `history`). A full window averaging below `liveDemoteR` demotes it to the learning book (tiny
   * risk, still collecting evidence); it is promoted again as soon as the window recovers.
   */
  function liveReview(history, strategy, rules = RULES, tier = 'core') {
    const recent = (history || []).filter(trade => trade.strategy === strategy && (trade.tier || 'core') === tier && Number.isFinite(trade.r)).slice(0, rules.liveReviewTrades);
    const meanR = mean(recent.map(trade => trade.r));
    return { trades: recent.length, window: rules.liveReviewTrades, meanR, wins: recent.filter(trade => trade.r > 0).length, demoted: recent.length >= rules.liveReviewTrades && meanR < rules.liveDemoteR };
  }

  // ---------- the real-money lock ----------
  /**
   * Real orders are locked. This lists what must ALL be true before the owner may even decide to
   * unlock them, so the board can show the honest distance. There is no order code in Metyu: when
   * every condition holds, the next step is still a deliberate, reviewed change by the owner,
   * starting at LIVE_LIMITS. `forward` is forwardEvidence() over the closed trades (in R).
   */
  const LIVE_LIMITS = Object.freeze({ maxOrderUsd: 25, maxDailyLossUsd: 50, maxOpenUsd: 100, maxLeverage: 1 });
  // The training period before real money may even be considered (the owner chose 3 days); the
  // trade count and the confidence interval still have to be met, however long it takes.
  const TRAINING_DAYS = 3;
  const ACCOUNT_FRESH_HOURS = 24;
  /** A linked, view-only account whose last verification is at most ACCOUNT_FRESH_HOURS old. */
  function accountFresh(link, now = Date.now()) {
    if (!link || !link.linked || !link.viewOnly) return false;
    const at = Date.parse(link.verifiedAt);
    return Number.isFinite(at) && now - at <= ACCOUNT_FRESH_HOURS * HOUR && now - at >= -HOUR;
  }
  const openApprovals = link => !!(link && link.security && link.security.approvals > 0);

  /**
   * The owner's approval record (step 6 of docs/LIVE-TRADING-ARCHITECTURE.md): the GitHub repository
   * variable METYU_LIVE_APPROVED, which only the owner can set; a chat message never counts. Format:
   *   2026-11-27..2026-12-27 25/100/50/1x hyperliquid
   * (from..until in UTC, $ per order / $ open / $ a day / leverage, venue). It counts only while it is
   * current (from <= now < the end of the until day), at most APPROVAL_MAX_DAYS long, and only if its
   * limits equal LIVE_LIMITS exactly: raising a limit needs a new reviewed PR, not a new variable.
   * It is one of the six conditions; it never sends anything and is no approval for the order adapter.
   */
  const APPROVAL_MAX_DAYS = 31;
  function liveApproval(text, { now = Date.now(), limits = LIVE_LIMITS } = {}) {
    if (text === undefined || text === null || !String(text).trim()) return null;
    const m = /^\s*(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})\s+(\d+)\/(\d+)\/(\d+)\/(\d+)x\s+([a-z]+)\s*$/.exec(String(text));
    if (!m) return { ok: false, problem: 'unreadable: expected e.g. 2026-11-27..2026-12-27 25/100/50/1x hyperliquid' };
    const from = Date.parse(`${m[1]}T00:00:00Z`);
    const end = Date.parse(`${m[2]}T00:00:00Z`) + DAY;
    const record = { from: m[1], until: m[2], venue: m[7], limits: { maxOrderUsd: +m[3], maxOpenUsd: +m[4], maxDailyLossUsd: +m[5], maxLeverage: +m[6] } };
    const bad = problem => ({ ok: false, ...record, problem });
    if (!Number.isFinite(from) || !Number.isFinite(end) || end <= from) return bad('the dates are not valid');
    if ((end - from) / DAY > APPROVAL_MAX_DAYS) return bad(`longer than ${APPROVAL_MAX_DAYS} days`);
    if (!Object.keys(limits).every(key => record.limits[key] === limits[key])) return bad(`the limits differ from the code's (${limits.maxOrderUsd}/${limits.maxOpenUsd}/${limits.maxDailyLossUsd}/${limits.maxLeverage}x)`);
    if (!VENUES[record.venue] || record.venue === 'coinbase') return bad(`unknown venue ${record.venue}`);
    if (now < from) return bad(`starts on ${m[1]}`);
    if (now >= end) return bad(`expired on ${m[2]}`);
    return { ok: true, ...record, daysLeft: Math.ceil((end - now) / DAY) };
  }

  /**
   * The owner's override of the forward-evidence conditions (decided by the owner on 3 Dec 2026, who
   * accepted the risk of trading before 30 trades and a positive interval exist). The repository variable
   * METYU_OWNER_OVERRIDE, which only the owner can set; a chat message never counts. Format:
   *   2026-12-03..2026-12-16 evidence hyperliquid
   * It waives ONLY the 'trades' and 'edge' conditions, for at most OVERRIDE_MAX_DAYS, so the decision is
   * renewed by hand every two weeks. Days, risk, the read-only account and the approval record (with
   * LIVE_LIMITS) still apply, and only gated-book entries (strategies whose backtest gate is open) are
   * ever mirrored: the learning book never trades real money.
   */
  const OVERRIDE_MAX_DAYS = 14;
  const OVERRIDE_WAIVES = ['trades', 'edge'];
  function ownerOverride(text, { now = Date.now() } = {}) {
    if (text === undefined || text === null || !String(text).trim()) return null;
    const m = /^\s*(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})\s+evidence\s+([a-z]+)\s*$/.exec(String(text));
    if (!m) return { ok: false, problem: 'unreadable: expected e.g. 2026-12-03..2026-12-16 evidence hyperliquid' };
    const from = Date.parse(`${m[1]}T00:00:00Z`);
    const end = Date.parse(`${m[2]}T00:00:00Z`) + DAY;
    const record = { from: m[1], until: m[2], venue: m[3], waives: OVERRIDE_WAIVES };
    const bad = problem => ({ ok: false, ...record, problem });
    if (!Number.isFinite(from) || !Number.isFinite(end) || end <= from) return bad('the dates are not valid');
    if ((end - from) / DAY > OVERRIDE_MAX_DAYS) return bad(`longer than ${OVERRIDE_MAX_DAYS} days`);
    if (record.venue !== 'hyperliquid') return bad(`unknown venue ${record.venue}`);
    if (now < from) return bad(`starts on ${m[1]}`);
    if (now >= end) return bad(`expired on ${m[2]}`);
    return { ok: true, ...record, daysLeft: Math.ceil((end - now) / DAY) };
  }

  function liveReadiness({ forward, createdAt, account, accountLink, now = Date.now(), approval = null, override = null, minDays = TRAINING_DAYS }) {
    const days = createdAt ? (now - Date.parse(createdAt)) / DAY : 0;
    const drawdown = account && account.peak > 0 ? 1 - (account.equity ?? account.cash) / account.peak : 0;
    const conditions = [
      { id: 'days', ok: days >= minDays, text: `forward test ran ${minDays}+ days (now ${Math.floor(days)})` },
      { id: 'trades', ok: !!forward && forward.trades >= RULES.minTrades, text: `${RULES.minTrades}+ closed normal-book forward-test trades (now ${forward ? forward.trades : 0}; learning trades do not count)` },
      // Weekly block bootstrap (trades of one week move together) over at least 4 different weeks.
      { id: 'edge', ok: !!forward && forward.trades >= RULES.minTrades && (forward.weeks === undefined || forward.weeks >= 4) && forward.ci[0] > 0, text: `95% interval of the mean R above zero, over 4+ different weeks (now ${!forward || !forward.trades ? 'no trades' : forward.weeks !== undefined && forward.weeks < 2 ? `all ${forward.trades} trades in ${forward.weeks} week: no interval yet` : `[${forward.ci[0].toFixed(2)}, ${forward.ci[1].toFixed(2)}]${forward.weeks !== undefined ? ` · ${forward.weeks} weeks` : ''}`})` },
      { id: 'risk', ok: !!account && !account.halted && drawdown < .1, text: `no kill-switch and drawdown under 10% (now ${(drawdown * 100).toFixed(1)}%)` },
      // A link counts only while it is re-verified: an old "linked" record (the sync failing since) does not.
      // ...and with no open token approval: a wallet another address can drain is not ready for anything.
      { id: 'account', ok: accountFresh(accountLink, now) && !openApprovals(accountLink), text: `a real account or wallet linked read-only, verified within ${ACCOUNT_FRESH_HOURS} h, no open token approvals (${!accountLink || !accountLink.linked ? 'not linked' : !accountLink.viewOnly ? 'the key is not view-only' : openApprovals(accountLink) ? `${accountLink.security.approvals} OPEN TOKEN APPROVAL(S): revoke them` : `last verified ${Math.round((now - Date.parse(accountLink.verifiedAt)) / HOUR)} h ago`})` },
      { id: 'approval', ok: !!approval && approval.ok === true, text: `the owner's explicit approval, with the limits below (${!approval ? 'no record' : approval.ok ? `until ${approval.until}, ${approval.daysLeft} day(s) left` : approval.problem})` }
    ];
    // The owner's override turns the evidence conditions green, and says so: the measured text stays.
    if (override && override.ok === true) {
      for (const c of conditions) if (OVERRIDE_WAIVES.includes(c.id) && !c.ok) { c.ok = true; c.waived = true; c.text = `WAIVED by the owner until ${override.until} (measured: ${c.text})`; }
    }
    const met = conditions.filter(c => c.ok).length;
    const waived = conditions.filter(c => c.waived).map(c => c.id);
    return { locked: true, met, total: conditions.length, ready: met === conditions.length, waived, conditions, limits: LIVE_LIMITS };
  }

  return {
    LIVE_LIMITS, liveReadiness, TRAINING_DAYS, liveApproval, APPROVAL_MAX_DAYS, ownerOverride, OVERRIDE_MAX_DAYS, OVERRIDE_WAIVES,
    ACCOUNT_FRESH_HOURS, accountFresh,
    EXECUTION, parseBook, bookImpact, bookSample, costsFor, median, VENUES, venueCoin, parseHyperliquidBook, parseHyperliquidFunding, parseHyperliquidMids,
    TIMEFRAMES, FILTERED_OF, filterDepth, timeframeOf, aggregateCandles, marketTrendSeries, marketTrendAt, marketContext, parseFearGreed, fearGreedAt, MOOD_FEAR, MOOD_GREED, fundingMeanAt, parseFundingHistory, CROWD_LONG, CROWD_SHORT, FOMC_STATEMENTS, EVENT_WINDOW, eventNear, nextEvent, parseKrakenDaily, changeOverDays, encodeFundingSnapshot, decodeFundingSnapshot, parseGdeltTone, parseGdeltArticles, NEWS_BUSY, dailyTone, marketSummary, liveReview, openRisk, SATELLITE, tierOf, leverageTier, LEVERAGE_TIERS, blockBootstrapCI, evidenceOfTrades, FORWARD_CHECK, forwardVsBacktest, SEQUENTIAL_GATE, registerCandidates, weeklyMeans, eProcess, sequentialGate, applySequentialGate, checkCandles, dataCheck, biasCheck, biasChecks, normCdf, normInv, sharpeOf, deflatedSharpe, trialsTried, COST_STRESS, stressedCosts,
    HOUR, DAY, SYMBOLS, KRAKEN_PAIRS, COSTS, RULES, WARMUP, STRATEGIES,
    createRng, bootstrapCI, mean,
    normaliseCandles, parseCoinbaseCandles, parseKrakenCandles, closedCandles, fetchCandles,
    sma, ema, rsi, atr, bollinger, macd, donchian, adx, computeIndicators, swingLevels, readChart,
    fillPrice, liquidationPrice, sizePosition, settle, replayPosition, markPosition,
    backtest, evidence, train, admit
  };
}));
