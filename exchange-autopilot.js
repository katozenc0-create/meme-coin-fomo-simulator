#!/usr/bin/env node
// Metyu on a real crypto exchange, with VIRTUAL money, around the clock. Live public prices from
// Coinbase (Kraken as a fallback); no account, no keys, no orders. Every tick:
//   1. retrain every --retrain hours: walk-forward on --train-bars hourly bars per coin; the evidence
//      gate opens per strategy only on out-of-sample proof after all costs (metyu-exchange.js);
//   2. manage open positions on 15-minute bars: liquidation, stop, take profit, trailing stop,
//      time stop, funding; drawdown kill-switch and the daily loss limit;
//   3. read the chart of every coin once per new hourly bar and act on the strategies' signals:
//      a gate-approved strategy trades the normal book (1% risk, up to 3x); with --learn, the
//      others trade a clearly tagged LEARNING book (0.25% risk, up to 2x) as a forward test.
// State is a JSON file; --status-out writes the public summary the Live Board shows.
//
//   node exchange-autopilot.js [--once] [--learn] [--state data/exchange.json]
//        [--status-out data/exchange-status.json] [--interval 900] [--bankroll 10000]
//        [--train-bars 3000] [--retrain 24] [--symbols BTC-USD,ETH-USD]
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const X = require('./metyu-exchange.js');
const History = require('./metyu-history.js');
const Lab = require('./metyu-lab.js');

const HOUR = X.HOUR;
const DEFAULTS = Object.freeze({
  bankroll: 10000, symbols: X.SYMBOLS, trainBars: 3000, retrainHours: 24, trainRetryMs: HOUR, stressDays: 0, stressRetryMs: 6 * HOUR, execProbes: 0, venue: 'coinbase',
  learn: false, pause: false, resetHalt: '', fundingFile: null, fundingSnapshot: null, fundingSnapshotMs: 6 * 3600000, fundingCalls: 0, macro: false, news: false, newsGapMs: 6000, newsBusyRetryMs: 10 * 60000, liveBars: 2700, barFile: null, historyLimit: 2000, logLimit: 400, chartBars: 120, maxSignalDriftAtr: 1
});
const MINUTE = 60000;
const QUARTER = 15 * MINUTE;

function freshState(options = {}) {
  const bankroll = options.bankroll || DEFAULTS.bankroll;
  return {
    version: 1, kind: 'exchange', createdAt: null, lastTick: null,
    account: { bankroll, cash: bankroll, peak: bankroll, halted: false, realized: 0, trades: 0, wins: 0, day: null, dayStartEquity: bankroll },
    positions: {}, history: [], log: [], model: null, trainings: [], lastTrainAttempt: 0, stress: null, lastStressAttempt: 0, execution: {}, executionCursor: 0,
    lastSignalBar: {}, lastLossAt: {}, marks: {}, nextId: 1, funnel: {},
    shadow: freshShadow()
  };
}

// ---------- entry funnel: why signals did or did not become trades ----------
// Counts per UTC day, kept 30 days: signals seen, those stopped by the FOMC rule, by a closed
// evidence gate, or by the risk rules (`admit`), and positions opened per book. Information only.
const FUNNEL_DAYS = 30;
function reasonKey(text) {
  return String(text).replace(/\([^)]*\)/g, '').replace(/\$?[\d.,]+%?/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'other';
}
function funnelCount(state, at, field, reason) {
  const day = new Date(at).toISOString().slice(0, 10);
  const funnel = state.funnel || (state.funnel = {});
  const row = funnel[day] || (funnel[day] = { signals: 0, fomc: 0, gateClosed: 0, risk: 0, gated: 0, learning: 0, reasons: {} });
  row[field] = (row[field] || 0) + 1;
  if (reason) row.reasons[reasonKey(reason)] = (row.reasons[reasonKey(reason)] || 0) + 1;
  for (const old of Object.keys(funnel).sort().slice(0, -FUNNEL_DAYS)) delete funnel[old];
}
/** The funnel summed over its days, the last normal-book trade, and the strategy nearest its gate. */
function funnelSummary(state, { now = Date.now() } = {}) {
  const days = Object.entries(state.funnel || {}).sort(([a], [b]) => a.localeCompare(b));
  const totals = { signals: 0, fomc: 0, gateClosed: 0, risk: 0, gated: 0, learning: 0, reasons: {} };
  for (const [, row] of days) {
    for (const key of ['signals', 'fomc', 'gateClosed', 'risk', 'gated', 'learning']) totals[key] += row[key] || 0;
    for (const [reason, n] of Object.entries(row.reasons || {})) totals.reasons[reason] = (totals.reasons[reason] || 0) + n;
  }
  const lastGated = (state.history || []).filter(trade => !trade.learning).map(trade => trade.openedAt).sort().pop() || null;
  const candidates = [];
  for (const [tier, model] of [['core', state.model], ['satellite', state.model && state.model.satellite]]) {
    for (const [name, s] of Object.entries((model && model.strategies) || {})) {
      const gate = s && s.gate;
      if (!gate || !Array.isArray(gate.ci)) continue;
      candidates.push({ tier, strategy: name, open: !!gate.open, trades: gate.trades, weeks: gate.weeks, meanR: gate.meanR, ciLow: gate.ci[0] });
    }
  }
  candidates.sort((a, b) => (b.open - a.open) || (b.ciLow - a.ciLow));
  return {
    since: days.length ? days[0][0] : null, days: days.length, totals,
    lastGatedAt: lastGated, daysSinceGated: lastGated ? Math.floor((now - Date.parse(lastGated)) / X.DAY) : null,
    openGates: candidates.filter(c => c.open).length, strategies: candidates.length, nearest: candidates.slice(0, 3)
  };
}

/**
 * The shadow order book: the dress rehearsal for real money. Every NORMAL-book entry is mirrored as
 * the order the first real-money release would send, under X.LIVE_LIMITS ($25 per order, $100
 * open, $50 loss per day, no leverage), and settled at the same exit. NOTHING is sent anywhere:
 * there is no order code in Metyu. It shows what the limits would have done, and whether each
 * order could even be placed on a spot account (a SHORT needs futures or margin).
 */
function freshShadow() { return { open: {}, closed: [], day: null, dayPnl: 0 }; }
const SHADOW_MIN_ORDER_USD = 10;                                     // below an exchange's minimum order size

function shadowOpen(state, held, at, say, fmt) {
  const limits = X.LIVE_LIMITS;
  const shadow = state.shadow || (state.shadow = freshShadow());
  const day = new Date(at).toISOString().slice(0, 10);
  if (shadow.day !== day) { shadow.day = day; shadow.dayPnl = 0; }
  const openUsd = Object.values(shadow.open).reduce((sum, order) => sum + order.usd, 0);
  const usd = Math.min(limits.maxOrderUsd, limits.maxOpenUsd - openUsd);
  const spotOk = held.side === 'LONG';
  // On a perps venue (the owner's choice: shorts allowed) an order can be placed when the venue lists the coin.
  const venue = X.VENUES[state.executionVenue];
  const perps = !!(venue && venue.coins);
  const venueOk = perps ? !!X.venueCoin(venue, held.symbol) : spotOk;
  let skip = null;
  if (shadow.dayPnl <= -limits.maxDailyLossUsd) skip = `daily loss limit ($${limits.maxDailyLossUsd}) reached`;
  else if (usd < SHADOW_MIN_ORDER_USD) skip = `open limit ($${limits.maxOpenUsd}) full`;
  if (skip) { say('SHADOW', `${held.symbol} ${held.side}: not mirrored · ${skip}`); return null; }
  const order = { id: held.id, symbol: held.symbol, side: held.side, usd, qty: usd / held.entry, entry: held.entry, stop: held.initialStop, target: held.target, openedAt: new Date(at).toISOString(), spotOk, venueOk, venue: perps ? venue.id : 'spot' };
  shadow.open[held.id] = order;
  say('SHADOW', `${held.symbol} ${held.side} $${usd.toFixed(2)} @ ${fmt(held.entry)} 1x (not sent) · ${perps ? `${venue.name}: ${venueOk ? 'executable' : 'NOT listed'}` : spotOk ? 'spot: executable' : 'spot: NOT executable (a short needs futures or margin)'}`);
  return order;
}

function shadowClose(state, id, exit, at, reason, feeRate) {
  const shadow = state.shadow;
  const order = shadow && shadow.open[id];
  if (!order) return null;
  delete shadow.open[id];
  const direction = order.side === 'LONG' ? 1 : -1;
  const pnl = order.qty * (exit - order.entry) * direction - feeRate * order.qty * (order.entry + exit);
  const riskUsd = order.qty * Math.abs(order.entry - order.stop);
  const day = new Date(at).toISOString().slice(0, 10);
  if (shadow.day !== day) { shadow.day = day; shadow.dayPnl = 0; }
  shadow.dayPnl += pnl;
  const trade = { ...order, exit, pnl, r: riskUsd > 0 ? pnl / riskUsd : 0, reason, closedAt: new Date(at).toISOString() };
  shadow.closed.unshift(trade);
  shadow.closed.length = Math.min(shadow.closed.length, 500);
  return trade;
}

function shadowSummary(shadow) {
  const s = shadow || freshShadow();
  const closed = s.closed || [];
  const all = closed.concat(Object.values(s.open || {}));
  return {
    limits: X.LIVE_LIMITS, sent: 0,
    open: Object.values(s.open || {}), openUsd: Object.values(s.open || {}).reduce((sum, order) => sum + order.usd, 0),
    trades: closed.length, wins: closed.filter(trade => trade.pnl > 0).length, pnl: closed.reduce((sum, trade) => sum + trade.pnl, 0),
    dayPnl: s.dayPnl || 0, orders: all.length, spotExecutable: all.filter(order => order.spotOk).length, venueExecutable: all.filter(order => order.venueOk ?? order.spotOk).length,
    recent: closed.slice(0, 20)
  };
}

// ---------- the path to real money: tickets (computed, never sent) and the ten steps ----------
// docs/LIVE-TRADING-ARCHITECTURE.md. A TICKET is the order the future order adapter would send for a
// shadow order: venue coin, side, dollars, a max price (IOC limit), the stop and target, an expiry.
// It is computed only. Nothing here can send anything: there is no order code in Metyu.
const TICKET_MAX_SLIPPAGE = .003;                                    // IOC limit 0.3% from the signal price
const TICKET_TTL_MS = 15 * MINUTE;
function ticketOf(order, { live = null, venue = X.VENUES.hyperliquid } = {}) {
  const coin = X.venueCoin(venue, order.symbol);
  const maxPrice = order.side === 'LONG' ? order.entry * (1 + TICKET_MAX_SLIPPAGE) : order.entry * (1 - TICKET_MAX_SLIPPAGE);
  const blockedBy = [];
  if (!live || !live.ready) blockedBy.push(live ? `real-money lock ${live.met}/${live.total}` : 'no readiness check');
  if (!coin) blockedBy.push(`${order.symbol} not listed on ${venue.name}`);
  blockedBy.push('no order adapter (step 9)');
  return {
    id: order.id, symbol: order.symbol, venue: venue.id, venueCoin: coin, side: order.side, usd: Math.round(order.usd * 100) / 100,
    maxPrice, stop: order.stop, target: Number.isFinite(order.target) ? order.target : null,
    createdAt: order.openedAt, expiresAt: new Date(Date.parse(order.openedAt) + TICKET_TTL_MS).toISOString(),
    closed: !!order.closedAt, sent: false, blockedBy
  };
}
/** The ten steps of the plan, with where things stand. owner: the owner's own action, unknown to the code. */
function realMoneyPath({ live = null, model = null, tickets = [], approval = null } = {}) {
  const gates = model ? Object.values(model.strategies || {}).concat(model.satellite ? Object.values(model.satellite.strategies || {}) : []) : [];
  const openGate = gates.some(s => s.gate && s.gate.open && !s.demoted);
  const steps = [
    { n: 1, text: 'Design (docs/LIVE-TRADING-ARCHITECTURE.md)', state: 'done' },
    // The owner chose to skip this check (25 Nov 2026): legality stays the owner's own responsibility.
    { n: 2, text: 'Legality of perps where you live: skipped by the owner (the owner\'s responsibility)', state: 'skipped' },
    // The owner chose a small cloud VPS (25 Nov 2026); it is rented only when step 8 comes.
    { n: 3, text: 'Host: a small cloud VPS, a few dollars a month (the owner\'s choice; rented at step 8)', state: 'done' },
    { n: 4, text: 'Tickets: the orders that would be sent (computed only)', state: 'done' },
    { n: 5, text: 'Board panel for the tickets', state: 'done' },
    { n: 6, text: `A checkable approval record that expires (${!approval ? 'owner: set the variable METYU_LIVE_APPROVED' : approval.ok ? `approved until ${approval.until}` : `not valid: ${approval.problem}`})`, state: approval && approval.ok ? 'done' : 'todo' },
    { n: 7, text: `A strategy passes the evidence gate, and 6/6 conditions (now ${live ? `${live.met}/${live.total}` : '?'})`, state: openGate && live && live.ready ? 'done' : 'waiting' },
    { n: 8, text: 'Owner: a dedicated Hyperliquid account (≤ $100) with one trade-only agent', state: 'later' },
    { n: 9, text: 'The order adapter (its own review, tested on a mock exchange)', state: 'later' },
    { n: 10, text: 'Deploy on the host; the first real order at $25', state: 'later' }
  ];
  const current = steps.find(step => step.state === 'waiting' || step.state === 'todo') || steps.find(step => step.state === 'later');
  return { stage: 'paper', current: current ? current.n : null, steps, tickets, openGate };
}

/** Node transport: JSON over fetch with a timeout and one retry. */
function makeGetJson({ fetchImpl = fetch, timeoutMs = 15000, retries = 1, retryDelayMs = 800 } = {}) {
  // A body makes it a POST: only for read-only query endpoints (Hyperliquid's /info). Metyu never
  // calls an order endpoint; scripts/preflight-live.js fails the build if one appears.
  return async function getJson(url, body) {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const request = body === undefined
          ? { headers: { Accept: 'application/json', 'User-Agent': 'metyu-paper-trader' }, signal: AbortSignal.timeout(timeoutMs) }
          : { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'metyu-paper-trader' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) };
        const response = await fetchImpl(url, request);
        if (!response.ok) {
          const error = new Error(`HTTP ${response.status} from ${new URL(url).host}`);
          // A rate limit (429) asks for a pause: honour Retry-After (capped), else wait a few seconds.
          if (response.status === 429) error.waitMs = Math.min(10000, 1000 * (Number(response.headers && response.headers.get && response.headers.get('retry-after')) || 3));
          throw error;
        }
        return await response.json();
      } catch (error) {
        // Node says only "fetch failed": add the cause's code (UND_ERR_CONNECT_TIMEOUT, ENOTFOUND ...).
        const code = error && error.cause && (error.cause.code || error.cause.name);
        if (code && error.message === 'fetch failed') error.message = `fetch failed (${code})`;
        lastError = error;
        if (attempt < retries) await new Promise(resolve => setTimeout(resolve, error.waitMs || retryDelayMs));
      }
    }
    throw lastError;
  };
}

/**
 * The learning book trades a strategy only while the evidence is undecided: not enough
 * out-of-sample trades yet, or a 95% interval that still includes zero. A strategy whose interval
 * lies entirely below zero is proven to lose after costs; trading it would teach nothing new.
 */
function learnable(trained) {
  if (!trained) return true;
  const gate = trained.gate;
  // Undecided by the plain 95% weekly interval (not the corrected one, which would make almost
  // anything look undecided): too few trades or weeks, or an interval that still reaches above 0.
  const ci = gate.ci95 || gate.ci;
  // Retired (26 Dec 2026): enough out-of-sample trades and a loss even the doubled-cost interval
  // cannot rescue. Live, the 1h trend pullback lost 12.7R over 191 learning trades while its training
  // window (2,798 trades, both tiers) failed the doubled-cost test. A later retraining can bring it back.
  const stressed = gate.costs2x && (gate.costs2x.ci95 || gate.costs2x.ci);
  if (gate.trades >= X.RULES.learnRetireTrades && Array.isArray(stressed) && stressed[1] < 0) return false;
  return gate.trades < X.RULES.minTrades || (gate.weeks !== undefined && gate.weeks < X.RULES.minWeeks) || ci[1] > 0;
}

/**
 * The order in which one coin's strategies may take its single slot (26 Dec 2026). Before, the 1h
 * strategies always went first and a filtered variant never beat its base, so the sequential gate's
 * pre-registered candidates collected no forward trades at all. Now: open gates first, then the
 * candidates of this tier, then the more specific filtered variants, then the rest in their usual order.
 * `entries` are [timeframe, name] pairs; it returns them sorted. No parameter is fitted here.
 */
function signalOrder(entries, { tierModel, tier = 'core', sequential } = {}) {
  const candidates = new Set(((sequential && sequential.candidates) || []).filter(c => (c.tier || 'core') === tier).map(c => c.strategy));
  const rank = ([, name], index) => {
    const trained = tierModel && tierModel.strategies && tierModel.strategies[name];
    return [trained && trained.gate && trained.gate.open ? 0 : 1, candidates.has(name) ? 0 : 1, -X.filterDepth(name), index];
  };
  return entries.map((entry, index) => ({ entry, key: rank(entry, index) }))
    .sort((a, b) => { for (let k = 0; k < a.key.length; k++) if (a.key[k] !== b.key[k]) return a.key[k] - b.key[k]; return 0; })
    .map(row => row.entry);
}

/**
 * The owner's deliberate restart after the kill-switch: a NEW value of METYU_RESET_HALT (any text,
 * for example today's date) clears the halt ONCE and restarts the drawdown from the current equity.
 * Every value is remembered, so a variable left in place never clears a later halt by itself.
 */
function applyHaltReset(state, token, equityNow, say) {
  const value = typeof token === 'string' ? token.trim().slice(0, 64) : '';
  if (!value || state.lastHaltReset === value) return false;
  state.lastHaltReset = value;
  if (!state.account.halted) return false;
  state.account.halted = false;
  state.account.peak = equityNow;
  say('RESET', `kill-switch cleared by the owner (METYU_RESET_HALT=${value}); the drawdown counts again from ${equityNow.toFixed(2)}`);
  return true;
}

function createExchangeAutopilot({ getJson, now = () => Date.now(), state = freshState(), options = {} }) {
  const opts = { ...DEFAULTS, ...options };
  const rules = { ...X.RULES, ...(options.rules || {}) };
  const costs = { ...X.COSTS, ...(options.costs || {}) };
  const strategies = options.strategies || X.STRATEGIES;
  const say = (kind, text) => {
    state.log.unshift({ at: new Date(now()).toISOString(), kind, text });
    state.log.length = Math.min(state.log.length, opts.logLimit);
  };
  const fmt = value => (value >= 100 ? value.toFixed(2) : value >= 1 ? value.toFixed(4) : value.toPrecision(4));
  const money = value => `${value < 0 ? '-' : '+'}$${Math.abs(value).toFixed(2)}`;

  // Each coin's costs: the fixed ones, with slippage raised to its measured order book (never lowered).
  const costsOf = symbol => X.costsFor(symbol, state.execution || {}, costs);
  const priceOf = symbol => (state.marks[symbol] ? state.marks[symbol].price : NaN);
  const markOf = held => {
    const price = priceOf(held.symbol);
    return Number.isFinite(price) ? X.markPosition(held, price, now(), costsOf(held.symbol)).equity : held.margin;
  };
  const equity = () => state.account.cash + Object.values(state.positions).reduce((sum, held) => sum + Math.max(0, markOf(held)), 0);

  function peakROf(held) {
    const unit = Math.abs(held.entry - held.initialStop);
    if (!(unit > 0) || !Number.isFinite(held.best)) return null;
    return Math.round(1000 * Math.max(0, (held.side === 'LONG' ? held.best - held.entry : held.entry - held.best) / unit)) / 1000;
  }
  function close(id, price, reason, at = now()) {
    const held = state.positions[id];
    if (!held) return null;
    const result = X.settle(held, price, at, costsOf(held.symbol));
    const shadowTrade = shadowClose(state, id, result.exitFill, at, reason, costs.feeRate);
    if (shadowTrade) say('SHADOW', `${held.symbol} ${held.side} closed (not sent) · ${reason} · ${shadowTrade.pnl >= 0 ? '+' : '-'}$${Math.abs(shadowTrade.pnl).toFixed(2)}`);
    state.account.cash += held.margin + result.pnl;
    state.account.realized += result.pnl;
    state.account.trades += 1;
    if (result.pnl > 0) state.account.wins += 1;
    else state.lastLossAt[held.symbol] = now();
    delete state.positions[id];
    const trade = {
      id, symbol: held.symbol, tier: held.tier || 'core', strategy: held.strategy, side: held.side, book: held.book, learning: held.book === 'learning',
      leverage: held.leverage, entry: held.entry, exit: result.exitFill, qty: held.qty, notional: held.notional, margin: held.margin,
      risk: held.risk, pnl: result.pnl, r: result.r, fees: result.fees, funding: result.funding, reason,
      // The best close while open, in R: how much profit was there before the exit (giveback = peakR - r).
      peakR: peakROf(held),
      openedAt: new Date(held.openedAt).toISOString(), closedAt: new Date(at).toISOString()
    };
    state.history.unshift(trade);
    state.history.length = Math.min(state.history.length, opts.historyLimit);
    say(held.book === 'learning' ? 'LEARN-CLOSE' : 'CLOSE', `${held.symbol} ${held.side} ${held.leverage.toFixed(1)}x · ${reason} @ ${fmt(result.exitFill)} · ${money(result.pnl)} (${result.r >= 0 ? '+' : ''}${result.r.toFixed(2)}R)`);
    return trade;
  }

  // ---------- market mood: the crypto Fear & Greed index (read-only, public; refreshed every 6 h) ----------
  const MOOD_URL = 'https://api.alternative.me/fng/?limit=0';
  const moodSeries = () => (state.mood && Array.isArray(state.mood.days) ? state.mood.days.map(([t, value]) => ({ t, value })) : null);
  async function refreshMood(force = false) {
    if (!force && state.mood && now() - state.mood.fetchedAt < 6 * HOUR) return;
    if (state.mood && now() - (state.mood.triedAt || 0) < 15 * 60000 && !force) return;
    state.mood = { ...(state.mood || {}), triedAt: now() };
    try {
      const series = X.parseFearGreed(await getJson(MOOD_URL));
      if (!series.length) throw new Error('empty');
      state.mood = { fetchedAt: now(), triedAt: now(), days: series.map(row => [row.t, row.value]) };
    } catch (error) {
      say('ERROR', `Fear & Greed index: ${error.message} (the mood filter stays out of the way)`);
    }
  }

  // ---------- macro, information only: the dollar and gold (Kraken daily, read-only; every 6 h) ----------
  async function refreshMacro() {
    if (!opts.macro) return;
    if (state.macro && now() - (state.macro.triedAt || 0) < (state.macro.fetchedAt ? 6 * HOUR : 15 * 60000)) return;
    state.macro = { ...(state.macro || {}), triedAt: now() };
    try {
      const read = async pair => X.parseKrakenDaily(await getJson(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1440`));
      const eurusd = await read('EURUSD');
      const gold = await read('PAXGUSD');
      const pct = value => (value === null ? null : Math.round(value * 10000) / 100);
      const lastDay = rows => { const done = rows.filter(([t]) => t + X.DAY <= now()); return done.length ? done[done.length - 1] : null; };
      const euro = X.changeOverDays(eurusd, now());
      state.macro = {
        triedAt: now(), fetchedAt: now(),
        dollar20d: euro === null ? null : pct(1 / (1 + euro) - 1),        // EUR/USD down = the dollar up
        gold20d: pct(X.changeOverDays(gold, now())),
        eurusd: lastDay(eurusd) ? lastDay(eurusd)[1] : null,
        gold: lastDay(gold) ? lastDay(gold)[1] : null,
        day: lastDay(eurusd) ? new Date(lastDay(eurusd)[0]).toISOString().slice(0, 10) : null
      };
    } catch (error) {
      say('ERROR', `macro (Kraken EUR/USD, PAXG): ${error.message} (information only, nothing depends on it)`);
    }
  }

  // ---------- news, information only: GDELT tone and headlines about crypto (read-only; hourly) ----------
  // GDELT asks for at most one request every 5 s: the two reads are spaced by newsGapMs.
  const NEWS_QUERY = encodeURIComponent('(bitcoin OR crypto OR cryptocurrency) sourcelang:english');
  // Busy, not down: a 429, or a connection GDELT did not accept within 10 s (the same load: from a
  // shared address, the 429s themselves take 10-12 s to arrive).
  // A bare "fetch failed" is a state written before the cause was logged (10 Dec 2026: the same timeouts).
  const NEWS_BUSY = X.NEWS_BUSY;
  async function refreshNews() {
    if (!opts.news) return;
    // GDELT allows one request every 5 s PER ADDRESS, and a cloud runner shares its address with
    // other GDELT users: a 429 means "busy right now", not "down" (11 Dec 2026: from a shared
    // address, 1 try in 6 spaced by 7 s got through). So a 429 is tried again in 10 minutes, as
    // often as needed: the exponential back-off (at most 12 h) had left the day history without a
    // single answer for 8 days, and the timeline covers only 3 days, so those days are lost. Any
    // other failure (GDELT down, a changed API) still backs off: 1 h, 2 h, 4 h ... at most 12 h.
    const busy = !!(state.news && state.news.failures && NEWS_BUSY.test(state.news.lastError || ''));
    const wait = busy ? opts.newsBusyRetryMs : HOUR * Math.min(12, 2 ** Math.max(0, ((state.news && state.news.failures) || 0) - 1));
    if (state.news && now() - (state.news.triedAt || 0) < (state.news.failures ? wait : HOUR)) return;
    state.news = { ...(state.news || {}), triedAt: now() };
    try {
      const tone = X.parseGdeltTone(await getJson(`https://api.gdeltproject.org/api/v2/doc/doc?query=${NEWS_QUERY}&mode=timelinetone&timespan=3d&format=json`));
      if (opts.newsGapMs > 0) await new Promise(resolve => setTimeout(resolve, opts.newsGapMs));
      // The headlines are a second request: if only it is refused, the tone still counts and the
      // last headlines are kept.
      let articles = null;
      try { articles = X.parseGdeltArticles(await getJson(`https://api.gdeltproject.org/api/v2/doc/doc?query=${NEWS_QUERY}&mode=artlist&maxrecords=5&sort=datedesc&format=json`)); } catch (error) { /* keep the last ones */ }
      const recent = tone.filter(([t]) => t > now() - X.DAY);
      // The day history grows over time (GDELT keeps only 3 months): complete days only, the last 400.
      const days = new Map((state.news.days || []).map(([d, v]) => [d, v]));
      for (const [d, v] of X.dailyTone(tone)) if (d + X.DAY <= now()) days.set(d, v);
      state.news = {
        triedAt: now(), fetchedAt: now(), failures: 0,
        tone24h: recent.length ? Math.round(recent.reduce((sum, [, v]) => sum + v, 0) / recent.length * 100) / 100 : null,
        headlines: articles ? articles.slice(0, 5) : (state.news.headlines || []),
        days: [...days.entries()].sort((a, b) => a[0] - b[0]).slice(-400)
      };
    } catch (error) {
      // Information only: not an alarm. The status and the daily report say it is unavailable.
      state.news.failures = (state.news.failures || 0) + 1;
      state.news.lastError = String(error.message || error).slice(0, 120);
      const retry = NEWS_BUSY.test(state.news.lastError) ? `${Math.round(opts.newsBusyRetryMs / 60000)} min (busy, not down)` : `${Math.min(12, 2 ** (state.news.failures - 1))} h`;
      say('INFO', `news (GDELT) unavailable: ${state.news.lastError} (information only; next try in ${retry})`);
    }
  }

  // ---------- the crowd: Hyperliquid's hourly funding history (read-only) ----------
  // Kept in a local file next to the state (several MB, never published) and filled a few requests per
  // tick: the whole training window first, then one request per coin per hour. Until a coin is filled,
  // the crowding filter stays out of the way for it.
  const fundingCoins = () => opts.symbols.map(symbol => [symbol, X.VENUES.hyperliquid.coins[symbol]]).filter(([, coin]) => coin);
  let fundingStore = null;
  function fundingData() {
    if (fundingStore) return fundingStore;
    fundingStore = { coins: {} };
    if (opts.fundingFile) {
      try { const saved = JSON.parse(fs.readFileSync(opts.fundingFile, 'utf8')); if (saved && saved.coins && typeof saved.coins === 'object') fundingStore = saved; } catch (error) { /* first run: nothing yet */ }
    }
    // A fresh machine (every Railway deploy starts with an empty disk): start from the published
    // snapshot, so only the hours since it are fetched again instead of two years.
    if (!Object.keys(fundingStore.coins).length && opts.fundingSnapshot) {
      try {
        const restored = X.decodeFundingSnapshot(JSON.parse(fs.readFileSync(opts.fundingSnapshot, 'utf8')));
        if (restored) { fundingStore = restored; say('INFO', `funding history restored from the snapshot: ${Object.keys(restored.coins).length} coins`); }
      } catch (error) { /* no snapshot yet */ }
    }
    return fundingStore;
  }
  // The snapshot is published with the state (scripts/publish-state.sh), at most every 6 hours, once
  // every coin is filled: it changes rarely, so the minute-by-minute publish does not resend it.
  function saveFundingSnapshot(store) {
    if (!opts.fundingSnapshot || !crowdReady()) return;
    let age = Infinity;
    try { age = now() - fs.statSync(opts.fundingSnapshot).mtimeMs; } catch (error) { /* none yet */ }
    if (age < opts.fundingSnapshotMs) return;
    try {
      const temp = `${opts.fundingSnapshot}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(X.encodeFundingSnapshot(store, now())));
      fs.renameSync(temp, opts.fundingSnapshot);
      fs.utimesSync(opts.fundingSnapshot, new Date(now()), new Date(now()));
    } catch (error) { say('ERROR', `funding snapshot: ${error.message}`); }
  }
  const fundingRowsOf = symbol => {
    const coin = X.VENUES.hyperliquid.coins[symbol];
    const entry = coin && fundingData().coins[coin];
    return entry && entry.rows && entry.rows.length ? entry.rows : null;
  };
  const crowdReady = () => !!(state.crowd && state.crowd.coins > 0 && state.crowd.ready === state.crowd.coins);
  async function refreshFunding() {
    if (!(opts.fundingCalls > 0)) return;
    const store = fundingData();
    const from = now() - (opts.trainBars + 48) * HOUR;
    let calls = 0;
    let changed = false;
    const queue = fundingCoins().map(([, coin]) => coin)
      .map(coin => [coin, store.coins[coin] || (store.coins[coin] = { cursor: from, rows: [] })])
      .filter(([, entry]) => entry.cursor < now() - HOUR)
      .sort((a, b) => a[1].cursor - b[1].cursor);
    for (const [coin, entry] of queue) {
      if (calls >= opts.fundingCalls) break;
      calls += 1;
      try {
        const rows = X.parseFundingHistory(await getJson(X.VENUES.hyperliquid.info, { type: 'fundingHistory', coin, startTime: Math.max(entry.cursor, from), endTime: now() }));
        const last = entry.rows.length ? entry.rows[entry.rows.length - 1][0] : -Infinity;
        const fresh = rows.filter(([t]) => t > last);
        entry.rows.push(...fresh);
        // Paging forward: an answer shorter than a full page reached the present.
        entry.cursor = rows.length >= 500 ? rows[rows.length - 1][0] + 1 : now();
        const keepFrom = entry.rows.findIndex(([t]) => t >= from);
        if (keepFrom > 0) entry.rows.splice(0, keepFrom);
        changed = true;
      } catch (error) {
        say('ERROR', `funding history for ${coin}: ${error.message} (the crowding filter stays out of the way for it)`);
        break;
      }
    }
    const entries = fundingCoins().map(([, coin]) => store.coins[coin]).filter(Boolean);
    state.crowd = { coins: fundingCoins().length, ready: entries.filter(entry => entry.cursor >= now() - 2 * HOUR).length, at: new Date(now()).toISOString() };
    if (changed && opts.fundingFile) {
      try {
        const temp = `${opts.fundingFile}.${process.pid}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(store));
        fs.renameSync(temp, opts.fundingFile);
      } catch (error) { say('ERROR', `funding history file: ${error.message}`); }
    }
    saveFundingSnapshot(store);
  }

  async function retrainIfDue() {
    const model = state.model;
    // Also due when the strategies or coins changed since the last training (a new release).
    // A model from an older evidence gate (no weekly blocks: gate.weeks missing) is outdated too.
    const stale = !!model && (Object.keys(strategies).some(name => !model.strategies[name]) || (Array.isArray(model.symbols) && opts.symbols.some(symbol => !model.symbols.includes(symbol)))
      || Object.values(model.strategies).some(s => s.gate && s.gate.weeks === undefined)
      // The funding history has just been filled: the crowd-filtered strategies are retrained on it.
      || (opts.fundingCalls > 0 && model.crowdReady !== true && crowdReady()));
    const due = !model || stale || now() - model.trainedAt >= opts.retrainHours * HOUR;
    // The retry wait is for FAILED attempts: a model outdated by a new release (new coins or
    // strategies) is retrained at once unless an attempt already failed since the last training.
    const failedSince = state.lastTrainAttempt > (model ? model.trainedAt : 0);
    if (!due || ((!stale || failedSince) && now() - state.lastTrainAttempt < opts.trainRetryMs)) return false;
    state.lastTrainAttempt = now();
    try {
      const bySymbol = {};
      for (const symbol of opts.symbols) {
        try {
          const { candles } = await X.fetchCandles(getJson, symbol, { granularity: 3600, bars: opts.trainBars, now: now() });
          bySymbol[symbol] = X.closedCandles(candles, HOUR, now());
        } catch (error) { say('ERROR', `training data for ${symbol}: ${error.message}`); }
      }
      const tierBars = tier => Object.fromEntries(Object.entries(bySymbol).filter(([symbol]) => X.tierOf(symbol) === tier));
      const core = tierBars('core');
      const satellite = tierBars('satellite');
      if (Object.keys(core).length < 2) throw new Error('not enough coins with history');
      // Both tiers read the market's direction from Bitcoin (a core coin).
      const market = bySymbol['BTC-USD'] || null;
      // Each coin is judged at its own measured costs (when known): thin books cost more.
      const costsBySymbol = Object.fromEntries(Object.keys(bySymbol).map(symbol => [symbol, costsOf(symbol)]));
      await refreshMood(true);
      const mood = moodSeries();
      const fundingBySymbol = Object.fromEntries(Object.keys(bySymbol).map(symbol => [symbol, fundingRowsOf(symbol)]).filter(([, rows]) => rows));
      const trained = X.train(core, { costs, now: now(), market, costsBySymbol, mood, fundingBySymbol });
      trained.satellite = Object.keys(satellite).length >= 2 ? X.train(satellite, { costs, now: now(), market, costsBySymbol, mood, fundingBySymbol }) : null;
      trained.crowdReady = crowdReady();
      trained.dataCheck = X.dataCheck(bySymbol);              // information only: gaps and jumps in the training bars
      // Information only: lookahead and warm-up bias (live reads opts.liveBars bars, training years).
      try { trained.biasCheck = X.biasChecks(bySymbol, { liveBars: opts.liveBars }); } catch (error) { say('ERROR', `bias check: ${error.message} (information only)`); }
      trained.symbols = Object.keys(bySymbol);
      state.model = trained;
      const summaryOf = model => Object.entries(model.strategies).map(([name, s]) => `${name} ${s.gate.open ? 'OPEN' : 'closed'} (${s.gate.trades} trades, mean ${s.gate.meanR >= 0 ? '+' : ''}${s.gate.meanR.toFixed(2)}R [${s.gate.ci[0].toFixed(2)}, ${s.gate.ci[1].toFixed(2)}])`).join(' · ');
      const gatesOf = model => Object.fromEntries(Object.entries(model.strategies).map(([name, s]) => [name, { open: s.gate.open, trades: s.gate.trades, meanR: s.gate.meanR, ci: s.gate.ci }]));
      state.trainings.unshift({ at: new Date(now()).toISOString(), bars: trained.bars, symbols: trained.symbols.length, strategies: gatesOf(trained), satellite: trained.satellite ? gatesOf(trained.satellite) : null });
      state.trainings.length = Math.min(state.trainings.length, 60);
      say('TRAIN', `walk-forward on ${trained.bars} hourly bars of ${Object.keys(core).length} core coins · ${summaryOf(trained)}`);
      if (trained.satellite) say('TRAIN', `satellite tier (${trained.satellite.symbols.length} newer coins, own gate) · ${summaryOf(trained.satellite)}`);
      return true;
    } catch (error) {
      say('ERROR', `training failed: ${error.message}`);
      return false;
    }
  }

  /**
   * Exits in real time. Finished 1-minute bars are walked once each (the position remembers how
   * far it got: checkedUntil, best, stop); if the autopilot was away longer than the 5 hours of
   * 1-minute history, 15-minute bars cover the gap first. The still-forming minute is checked
   * for stop / target / liquidation hits too, without trailing on its unfinished close.
   */
  async function manage(held) {
    const t = now();
    const apply = (result, intervalMs) => {
      if (result.stop !== held.stop) {
        say('TRAIL', `${held.symbol} ${held.side}: stop moved ${fmt(held.stop)} → ${fmt(result.stop)}`);
        held.stop = result.stop;
      }
      held.best = result.best;
      if (result.exit) { close(held.id, result.exit.price, result.exit.reason, Math.min(t, result.exit.at + intervalMs)); return true; }
      return false;
    };
    let minutes = null;
    try { minutes = (await X.fetchCandles(getJson, held.symbol, { granularity: 60, bars: 300, now: t })).candles; } catch (error) { say('ERROR', `1-minute bars for ${held.symbol}: ${error.message}`); }
    const resumeAt = Math.max(held.openedAt, held.checkedUntil || 0);
    const finished = (minutes || []).filter(bar => bar.t + MINUTE <= t);
    // A gap older than the 1-minute history (or no 1-minute data at all): 15-minute bars first.
    if (!finished.length || finished[0].t > resumeAt) {
      try {
        const quarters = (await X.fetchCandles(getJson, held.symbol, { granularity: 900, bars: 300, now: t })).candles
          .filter(bar => bar.t + QUARTER <= (finished.length ? finished[0].t : t));
        const result = X.replayPosition(held, quarters, { now: t, costs: costsOf(held.symbol), timeStopHours: rules.timeStopHours });
        if (quarters.length) held.checkedUntil = Math.max(resumeAt, quarters[quarters.length - 1].t + QUARTER);
        if (apply(result, QUARTER)) return;
      } catch (error) {
        say('ERROR', `15-minute bars for ${held.symbol}: ${error.message}`);
        if (!finished.length) return;
      }
    }
    if (finished.length) {
      const result = X.replayPosition(held, finished, { now: t, costs: costsOf(held.symbol), timeStopHours: rules.timeStopHours });
      held.checkedUntil = Math.max(held.checkedUntil || 0, finished[finished.length - 1].t + MINUTE);
      if (apply(result, MINUTE)) return;
    }
    const forming = (minutes || []).filter(bar => bar.t + MINUTE > t && bar.t >= (held.checkedUntil || 0));
    if (forming.length) apply(X.replayPosition(held, forming, { now: t, costs: costsOf(held.symbol), trail: false }), MINUTE);
  }

  function admitAndOpen({ symbol, tier = 'core', strategy, label, signal, bar, atrValue, price, book, reading, leverage = { scale: 1, reason: 'base risk' } }) {
    const eq = equity();
    const riskScale = book === 'gated' ? leverage.scale : 1;
    const verdict = X.admit({ account: state.account, positions: state.positions, symbol, side: signal.side, book, now: now(), lastLossAt: state.lastLossAt, rules, equity: eq, riskScale });
    if (!verdict.ok) {
      funnelCount(state, now(), 'risk', verdict.reasons[0]);
      say('SKIP', `${symbol} ${signal.side} (${strategy}): ${verdict.reasons.join('; ')}`); return null;
    }
    // The signal was priced off the bar's close; the fill is the live price. Too far away: stale.
    if (Math.abs(price - bar.c) > opts.maxSignalDriftAtr * atrValue) { funnelCount(state, now(), 'risk', 'price moved more than 1 ATR since the signal bar'); say('SKIP', `${symbol} ${signal.side} (${strategy}): price moved more than 1 ATR since the signal bar`); return null; }
    const shift = price - bar.c;
    const sized = X.sizePosition({ side: signal.side, price, stop: signal.stop + shift, target: signal.target + shift, riskAmount: verdict.riskAmount, maxMargin: verdict.maxMargin, maxLeverage: verdict.maxLeverage, costs: costsOf(symbol) });
    if (!sized) { say('SKIP', `${symbol} ${signal.side} (${strategy}): cannot size within the margin and liquidation limits`); return null; }
    const id = `x${state.nextId}`;
    state.nextId += 1;
    const held = { id, symbol, tier, strategy, book, ...sized, stop: sized.initialStop, atr: atrValue, openedAt: now(), reason: signal.reason, chart: reading.notes.slice(0, 3) };
    state.positions[id] = held;
    if (book === 'gated') shadowOpen(state, held, now(), say, fmt);
    state.account.cash -= held.margin;
    held.riskScale = riskScale;
    say(book === 'learning' ? 'LEARN' : 'OPEN', `${symbol} ${signal.side} ${held.leverage.toFixed(1)}x @ ${fmt(held.entry)} · ${label}: ${signal.reason} · stop ${fmt(held.stop)} · target ${fmt(held.target)} · liq ${fmt(held.liquidation)} · margin $${held.margin.toFixed(2)} · risk $${held.risk.toFixed(2)}${riskScale > 1 ? ` (${riskScale}x risk tier · ${leverage.reason})` : ''}`);
    return held;
  }

  /**
   * The history stress test (metyu-history.js): the current strategies replayed through the big
   * past episodes (2018-2024). Information only: it never opens a gate or sizes a trade. Due every
   * `stressDays` days, or at once when the training chose other parameters; never in the same tick
   * as a training (one heavy job per tick).
   */
  const paramsKey = model => JSON.stringify(Object.entries(model.strategies).map(([name, s]) => [name, s.params]));
  async function stressIfDue(trainedThisTick) {
    const model = state.model;
    if (!opts.stressDays || !model || trainedThisTick) return false;
    const stress = state.stress;
    const due = !stress || stress.paramsKey !== paramsKey(model) || now() - Date.parse(stress.at) >= opts.stressDays * X.DAY;
    if (!due || now() - (state.lastStressAttempt || 0) < opts.stressRetryMs) return false;
    state.lastStressAttempt = now();
    try {
      const errors = [];
      let lab = null;
      // The weekly strategy lab runs on the same episode bars (information only: it adds nothing).
      const result = await History.runStressTest(getJson, model.strategies, { costs, now: now(), onError: text => errors.push(text), onCandles: candles => { try { lab = Lab.runLab(candles, { now: now() }); } catch (error) { errors.push(`lab: ${error.message}`); } } });
      if (!result.coins.length) throw new Error(`no history data${errors.length ? ` (${errors[0]})` : ''}`);
      state.stress = { ...result, paramsKey: paramsKey(model), errors: errors.length };
      const verdict = Object.entries(result.verdicts).map(([name, v]) => `${name}: earns in ${v.earnsIn.join('/') || '—'}, loses in ${v.losesIn.join('/') || '—'}`).join(' · ');
      say('STRESS', `history test: ${result.episodes.length} past episodes (2018-2024) on ${result.coins.length} coins · ${verdict}`);
      if (lab) {
        state.lab = lab;
        const fresh = lab.promoted.filter(p => p.status.startsWith('NEW CANDIDATE'));
        say('LAB', `strategy lab: ${lab.variants.length} variants of ${lab.families} families · ${lab.promoted.length} promoted${fresh.length ? ` · NEW CANDIDATE(S) for the gate check: ${fresh.map(p => `${p.family} ${p.timeframe}h`).join(', ')}` : ' · no new candidate'}`);
      }
      return true;
    } catch (error) {
      say('ERROR', `history stress test failed: ${error.message}`);
      return false;
    }
  }

  /**
   * Execution realism: a few coins' Coinbase order books per tick, in turn (each coin about every
   * 2 hours with 4 per tick and 31 coins). Public data, read-only; the samples set each coin's costs.
   */
  async function sampleBooks() {
    if (!opts.execProbes) return 0;
    const venue = X.VENUES[opts.venue] || X.VENUES.coinbase;
    // Samples from another venue say nothing about this one: start again when the venue changes.
    if (state.executionVenue !== venue.id) { state.execution = {}; state.executionVenue = venue.id; state.executionCursor = 0; }
    state.execution = state.execution || {};
    // Funding: one request gives every coin's current rate (perps only).
    if (venue.id === 'hyperliquid') {
      try {
        const rates = X.parseHyperliquidFunding(await getJson(venue.info, { type: 'metaAndAssetCtxs' }));
        for (const symbol of opts.symbols) {
          const coin = X.venueCoin(venue, symbol);
          if (!coin || !(coin in rates)) continue;
          const entry = state.execution[symbol] || (state.execution[symbol] = { samples: [] });
          entry.funding = [rates[coin], ...(entry.funding || [])].slice(0, X.EXECUTION.samples);
        }
      } catch (error) { say('ERROR', `funding rates from ${venue.name}: ${error.message}`); }
    }
    const listed = opts.symbols.filter(symbol => X.venueCoin(venue, symbol));
    let done = 0;
    for (let k = 0; k < Math.min(opts.execProbes, listed.length); k += 1) {
      const symbol = listed[(state.executionCursor || 0) % listed.length];
      state.executionCursor = ((state.executionCursor || 0) + 1) % listed.length;
      try {
        const book = venue.id === 'hyperliquid'
          ? X.parseHyperliquidBook(await getJson(venue.info, { type: 'l2Book', coin: X.venueCoin(venue, symbol) }))
          : X.parseBook(await getJson(`https://api.exchange.coinbase.com/products/${symbol}/book?level=2`));
        const entry = state.execution[symbol] || { samples: [] };
        entry.samples = entry.samples || [];
        entry.samples.unshift(X.bookSample(book, new Date(now()).toISOString()));
        entry.samples.length = Math.min(entry.samples.length, X.EXECUTION.samples);
        state.execution[symbol] = entry;
        done += 1;
      } catch (error) { say('ERROR', `order book for ${symbol}: ${error.message}`); }
    }
    return done;
  }

  // ---------- the live window's hourly bars, kept between ticks (a local file, never published) ----------
  // The 4-hour EMA200 needs about 675 four-hour bars (2,700 hours) to forget the average it starts
  // from: with 900 hours it was still 78% that average, and the bias check found live signals that
  // differed from the backtest's (ALGO-USD, 10 Dec 2026). 2,700 bars are 9 Coinbase pages, so the
  // older bars are kept in a file and a tick fetches only the newest page (fewer requests than
  // before). A new machine, a stale file or a fallback source fetches the whole window again.
  let barStore = null;
  function keptBars() {
    if (barStore) return barStore;
    barStore = {};
    if (opts.barFile) {
      try { const saved = JSON.parse(fs.readFileSync(opts.barFile, 'utf8')); if (saved && saved.coins && typeof saved.coins === 'object') barStore = saved.coins; } catch (error) { /* first run: nothing yet */ }
    }
    return barStore;
  }
  async function liveCandles(symbol, t) {
    const kept = keptBars()[symbol];
    const usable = Array.isArray(kept) && kept.length >= opts.liveBars - 300 && t - kept[kept.length - 1][0] <= 200 * HOUR;
    const { source, candles } = await X.fetchCandles(getJson, symbol, { granularity: 3600, bars: usable ? 300 : opts.liveBars, now: t });
    if (source !== 'coinbase') { delete barStore[symbol]; return { source, candles }; }
    let merged = candles;
    if (usable) {
      const first = candles[0].t;
      merged = kept.filter(row => row[0] < first).map(([bt, o, h, l, c, v]) => ({ t: bt, o, h, l, c, v })).concat(candles).slice(-opts.liveBars);
    }
    barStore[symbol] = merged.map(bar => [bar.t, bar.o, bar.h, bar.l, bar.c, bar.v]);
    return { source, candles: merged };
  }
  function saveBars() {
    if (!opts.barFile || !barStore) return;
    try {
      const temp = `${opts.barFile}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ coins: barStore }));
      fs.renameSync(temp, opts.barFile);
    } catch (error) { say('ERROR', `bar cache: ${error.message} (the next tick fetches the whole window)`); }
  }

  let lastSeries = {};
  async function tick() {
    const t = now();
    if (!state.createdAt) state.createdAt = new Date(t).toISOString();
    await sampleBooks();
    await refreshFunding();
    const trained = await retrainIfDue();
    await stressIfDue(trained);

    // 1. Fresh hourly bars and live prices for every coin.
    const series = {};
    const coinbaseClose = {};
    for (const symbol of opts.symbols) {
      try {
        // 2,700 hourly bars (675 four-hour bars): the 4-hour EMA200 has converged, as in the backtest.
        const { source, candles } = await liveCandles(symbol, t);
        const last = candles[candles.length - 1];
        state.marks[symbol] = { price: last.c, at: new Date(t).toISOString(), source };
        coinbaseClose[symbol] = last.c;
        series[symbol] = X.closedCandles(candles, HOUR, t);
      } catch (error) { say('ERROR', `prices for ${symbol}: ${error.message}`); }
    }
    saveBars();
    // On the target venue, entries and marks use ITS prices (Hyperliquid mids): the paper record is then
    // a rehearsal of real trading there. Signals and exits still read the Coinbase bars; the basis
    // between the two (usually a few hundredths of a percent) is recorded per coin.
    if (opts.venue === 'hyperliquid') {
      try {
        const mids = X.parseHyperliquidMids(await getJson(X.VENUES.hyperliquid.info, { type: 'allMids' }));
        state.execution = state.execution || {};
        for (const [symbol, price] of Object.entries(mids)) {
          if (!state.marks[symbol] || !coinbaseClose[symbol]) continue;          // no fresh Coinbase bar: keep it out
          state.marks[symbol] = { price, at: new Date(t).toISOString(), source: 'hyperliquid' };
          const entry = state.execution[symbol] || (state.execution[symbol] = { samples: [] });
          entry.basis = [price / coinbaseClose[symbol] - 1, ...(entry.basis || [])].slice(0, X.EXECUTION.samples);
        }
      } catch (error) { say('ERROR', `Hyperliquid prices: ${error.message} (Coinbase prices used this tick)`); }
    }

    // 2. Open positions: exits on 15-minute bars.
    for (const held of Object.values(state.positions)) await manage(held);

    // 3. Account guards: the day's starting equity, the peak and the drawdown kill-switch.
    let eq = equity();
    if (applyHaltReset(state, opts.resetHalt, eq, say)) state.account.dayStartEquity = eq;
    const day = new Date(t).toISOString().slice(0, 10);
    if (state.account.day !== day) { state.account.day = day; state.account.dayStartEquity = eq; }
    if (!state.account.halted && eq <= state.account.peak * (1 - rules.killDrawdown)) {
      // No fresh price for a coin (data outage): close at its stop, the conservative assumption.
      for (const held of Object.values(state.positions)) close(held.id, Number.isFinite(priceOf(held.symbol)) ? priceOf(held.symbol) : held.stop, 'kill-switch');
      state.account.halted = true;
      say('HALT', `equity ${eq.toFixed(2)} is ${(rules.killDrawdown * 100).toFixed(0)}% below the peak ${state.account.peak.toFixed(2)}: everything closed, no new trades`);
      eq = equity();
    }
    state.account.peak = Math.max(state.account.peak, eq);

    // 4. New signals, once per closed hourly bar per coin.
    if (!!opts.pause !== !!state.paused) {
      state.paused = !!opts.pause;
      say(state.paused ? 'PAUSE' : 'RESUME', state.paused ? 'paused by the owner: no new positions; open ones are still managed to their exits' : 'resumed by the owner: new positions allowed again');
    }
    let signals = 0;
    // The market's direction (Bitcoin's 4-hour trend) for strategies that trade only with it.
    await refreshMood();
    await refreshMacro();
    await refreshNews();
    const marketSeries = X.marketTrendSeries(series['BTC-USD'], t);
    const mood = moodSeries();
    // The sequential evidence gate (opt-in, rules.gateMode): the family is frozen once, then forward
    // trades are scored every tick. In 'classic' mode it is information only (gate.sequential).
    if (state.model && state.model.strategies) {
      if (!state.sequential) state.sequential = X.registerCandidates(state.model, { now: t });
      X.applySequentialGate(state.model, X.sequentialGate(state.history, state.sequential, { now: t }), { mode: rules.gateMode });
    }
    // Strategies grouped by timeframe: each group acts once per closed bar of its own timeframe.
    const groups = {};
    for (const name of Object.keys(strategies)) (groups[X.timeframeOf(name, strategies)] = groups[X.timeframeOf(name, strategies)] || []).push(name);
    for (const [symbol, hourly] of Object.entries(series)) {
      if (state.account.halted || state.paused || Object.values(state.positions).some(held => held.symbol === symbol)) continue;
      // Each timeframe with a new closed bar is read once; then all its strategies compete for the coin's
      // one slot in signalOrder (candidates and filtered variants first), not timeframe by timeframe.
      const fresh = {};
      for (const tf of Object.keys(groups).sort((a, b) => a - b)) {
        const candles = Number(tf) === 1 ? hourly : X.aggregateCandles(hourly, Number(tf), t);
        if (candles.length < X.WARMUP) continue;
        const bar = candles[candles.length - 1];
        const key = Number(tf) === 1 ? symbol : `${symbol}@${tf}h`;
        if (state.lastSignalBar[key] === bar.t) continue;
        state.lastSignalBar[key] = bar.t;
        const ind = X.computeIndicators(candles);
        fresh[tf] = { candles, bar, ind, reading: X.readChart(candles, ind) };
      }
      if (!Object.keys(fresh).length) continue;
      const context = X.marketContext(marketSeries, mood, fundingRowsOf(symbol));
      const tier = X.tierOf(symbol);
      const tierModel = tier === 'core' ? state.model : state.model && state.model.satellite;
      const entries = Object.keys(fresh).sort((a, b) => a - b).flatMap(tf => groups[tf].map(name => [tf, name]));
      for (const [tf, name] of signalOrder(entries, { tierModel, tier, sequential: state.sequential })) {
        const { candles, bar, ind, reading } = fresh[tf];
        const trained = tierModel && tierModel.strategies[name];
        const params = trained ? trained.params : strategies[name].grid[0];
        const signal = strategies[name].signal(candles, ind, candles.length - 1, params, context);
        if (!signal) continue;
        // The economic calendar: no new position around an FOMC statement (the same rule as in training).
        const event = X.eventNear(bar.t + Number(tf) * HOUR);
        if (event !== null) {
          funnelCount(state, t, 'fomc');
          say('WATCH', `${symbol} ${signal.side} (${name}): FOMC statement ${new Date(event).toISOString().slice(0, 16).replace('T', ' ')} UTC, no new positions from 24 h before to 6 h after`);
          continue;
        }
        signals += 1;
        funnelCount(state, t, 'signals');
        const review = X.liveReview(state.history, name, rules, tier);
        const gateOpen = !!(trained && trained.gate.open) && !review.demoted;
        const book = gateOpen ? 'gated' : opts.learn && learnable(trained) ? 'learning' : null;
        if (review.demoted && trained && trained.gate.open) say('DEMOTE', `${name}: last ${review.trades} live trades average ${review.meanR >= 0 ? '+' : ''}${review.meanR.toFixed(2)}R (below ${rules.liveDemoteR}R) · ${book ? 'learning book only' : 'not traded'} until they recover`);
        if (!book) {
          funnelCount(state, t, 'gateClosed');
          say('WATCH', `${symbol} ${signal.side} (${name}${tier === 'core' ? '' : `, ${tier}`}): ${signal.reason} · ${!opts.learn ? 'evidence gate closed' : 'out-of-sample evidence says this strategy loses after costs'}, not traded`);
          continue;
        }
        const drawdown = state.account.peak > 0 ? Math.max(0, 1 - equity() / state.account.peak) : 0;
        const leverage = book === 'gated' ? X.leverageTier({ gate: trained.gate, live: review, drawdown }) : undefined;
        const opened = admitAndOpen({ leverage, symbol, tier, strategy: name, label: `${strategies[name].label}${tier === 'core' ? '' : ` [${tier}]`}`, signal, bar, atrValue: ind.atr[candles.length - 1], price: priceOf(symbol), book, reading });
        if (opened) { funnelCount(state, t, book); break; }             // one position per coin
      }
    }

    state.lastTick = new Date(t).toISOString();
    lastSeries = series;
    return { prices: Object.keys(series).length, open: Object.keys(state.positions).length, signals, equity: equity(), halted: state.account.halted };
  }

  return { tick, state, equity, series: () => lastSeries };
}

// ---------- forward evidence and public status ----------
/**
 * Forward test of closed trades in R (P&L / risk at entry): a weekly block-bootstrap 95% interval
 * (trades of one week move together), convincing only with 30+ trades over 4+ different weeks.
 */
const FORWARD_MIN_WEEKS = 4;
function forwardEvidence(history, { learning, now = Date.now() } = {}) {
  const trades = (history || []).filter(trade => trade.risk > 0 && (learning === undefined || !!trade.learning === learning));
  const ev = X.evidenceOfTrades(trades, { tests: 1, minWeeks: FORWARD_MIN_WEEKS });
  const first = trades.length ? Math.min(...trades.map(trade => Date.parse(trade.openedAt))) : null;
  return {
    trades: ev.trades, weeks: ev.weeks, wins: ev.wins, pnl: trades.reduce((sum, trade) => sum + trade.pnl, 0), meanR: ev.meanR, ci: ev.ci,
    days: first ? (now - first) / X.DAY : 0, convincing: ev.open
  };
}

/** Each strategy of one tier's model with its live record, demotion and learning-book status. */
function strategiesStatus(model, history, tier, drawdown = 0) {
  return Object.fromEntries(Object.entries(model.strategies).map(([name, s]) => {
    const live = X.liveReview(history, name, X.RULES, tier);
    return [name, { ...s, live, demoted: s.gate.open && live.demoted, learnable: (!s.gate.open || live.demoted) && learnable(s), leverage: X.leverageTier({ gate: s.gate, live, drawdown }) }];
  }));
}

/**
 * Self-check for the board and the watchdog: coins whose price has not refreshed for 30 minutes
 * (their feed failed; no signal is taken on them), errors in the last hour, and the model's age.
 */
function healthOf(state, now = Date.now()) {
  const staleMarks = Object.entries(state.marks || {}).filter(([, mark]) => !(now - Date.parse(mark.at) < 30 * 60000)).map(([symbol]) => symbol);
  const errorsLastHour = (state.log || []).filter(entry => entry.kind === 'ERROR' && now - Date.parse(entry.at) < X.HOUR).length;
  const modelAgeHours = state.model && Number.isFinite(state.model.trainedAt) ? (now - state.model.trainedAt) / X.HOUR : null;
  return { staleMarks, errorsLastHour, modelAgeHours, ok: !staleMarks.length && errorsLastHour < 30 && modelAgeHours !== null && modelAgeHours < 48 };
}

/** What the Live Board shows: account, model gates, positions, trades, log, forward test, charts. */
/** Per coin: the measured book (medians) and the slippage the agent now charges. */
function executionOf(state, costs = X.COSTS, symbols = X.SYMBOLS) {
  const venue = X.VENUES[state.executionVenue] || X.VENUES.coinbase;
  const out = {};
  for (const [symbol, entry] of Object.entries(state.execution || {})) {
    const samples = entry.samples || [];
    const funding = entry.funding || [];
    if (!samples.length && !funding.length && !(entry.basis && entry.basis.length)) continue;
    const charged = X.costsFor(symbol, state.execution, costs);
    out[symbol] = {
      samples: samples.length, at: samples.length ? samples[0].at : null,
      halfSpread: samples.length ? X.median(samples.map(x => x.halfSpread)) : null, slippage: samples.length ? X.median(samples.map(x => x.slippage)) : null, live: samples.length ? X.median(samples.map(x => x.live)) : null,
      charged: charged.slippage,
      ...(funding.length ? { fundingSamples: funding.length, funding: X.median(funding), fundingPer8h: charged.fundingPer8h } : {}),
      ...(entry.basis && entry.basis.length ? { basis: X.median(entry.basis) } : {})
    };
  }
  return {
    venue: venue.id, venueName: venue.name, floor: costs.slippage, fundingFloor: costs.fundingPer8h, probeUsd: X.EXECUTION.probeUsd, liveProbeUsd: X.EXECUTION.liveProbeUsd, minSamples: X.EXECUTION.minSamples,
    unlisted: symbols.filter(symbol => !X.venueCoin(venue, symbol)), coins: out
  };
}

function statusOf(state, { now = Date.now(), series = {}, chartBars = DEFAULTS.chartBars, costs = X.COSTS, accountLink = null, approvalText = null, overrideText = null } = {}) {
  // The owner's approval record (the METYU_LIVE_APPROVED variable): checked here, only ever a condition.
  const approval = X.liveApproval(approvalText, { now });
  // The owner's evidence override (METYU_OWNER_OVERRIDE): waives only the trades/edge conditions.
  const override = X.ownerOverride(overrideText, { now });
  const positions = Object.values(state.positions).map(held => {
    const mark = state.marks[held.symbol] ? X.markPosition(held, state.marks[held.symbol].price, now, X.costsFor(held.symbol, state.execution || {}, costs)) : null;
    return { ...held, openedAt: new Date(held.openedAt).toISOString(), mark: mark ? mark.price : null, pnl: mark ? mark.pnl : 0 };
  });
  const charts = {};
  for (const [symbol, candles] of Object.entries(series)) {
    if (!candles.length) continue;
    const ind = X.computeIndicators(candles);
    const from = Math.max(0, candles.length - chartBars);
    const reading = X.readChart(candles, ind);
    charts[symbol] = {
      bars: candles.slice(from).map(c => [c.t, c.o, c.h, c.l, c.c]),
      ema20: ind.ema20.slice(from).map(v => (Number.isFinite(v) ? +v.toPrecision(7) : null)),
      ema50: ind.ema50.slice(from).map(v => (Number.isFinite(v) ? +v.toPrecision(7) : null)),
      trend: reading.trend || null, rsi: reading.rsi || null, support: reading.support || null, resistance: reading.resistance || null, notes: reading.notes
    };
  }
  // The market at a glance: Bitcoin's 4-hour direction and how many coins trend up, down or sideways.
  const market = series['BTC-USD'] && series['BTC-USD'].length
    ? X.marketSummary(series['BTC-USD'], Object.fromEntries(Object.entries(charts).map(([symbol, chart]) => [symbol, chart.trend])), now) : null;
  const equity = state.account.cash + positions.reduce((sum, held) => sum + Math.max(0, held.margin + held.pnl), 0);
  const drawdownNow = state.account.peak > 0 ? Math.max(0, 1 - equity / state.account.peak) : 0;
  return {
    available: true, virtualMoney: true, kind: 'exchange', generatedAt: new Date(now).toISOString(), createdAt: state.createdAt, lastTick: state.lastTick,
    account: { ...state.account, equity }, paused: !!state.paused, trainingDays: X.TRAINING_DAYS, costs, rules: X.RULES,
    model: state.model ? {
      trainedAt: state.model.trainedAt, bars: state.model.bars, symbols: state.model.symbols, dataCheck: state.model.dataCheck || null, biasCheck: state.model.biasCheck || null,
      strategies: strategiesStatus(state.model, state.history, 'core', drawdownNow),
      satellite: state.model.satellite ? { symbols: state.model.satellite.symbols, strategies: strategiesStatus(state.model.satellite, state.history, 'satellite', drawdownNow) } : null
    } : null,
    // Forward vs backtest (information only): each strategy's live trades against its walk-forward expectation.
    forwardCheck: state.model ? X.forwardVsBacktest(state.history, { core: state.model.strategies, satellite: state.model.satellite ? state.model.satellite.strategies : {} }, { now }) : null,
    health: healthOf(state, now),
    market: market ? { ...market, since: market.since ? new Date(market.since).toISOString() : null } : null,
    // Macro, information only: the dollar's and gold's change over 20 complete days (percent).
    macro: state.macro && state.macro.fetchedAt ? { dollar20d: state.macro.dollar20d, gold20d: state.macro.gold20d, eurusd: state.macro.eurusd, gold: state.macro.gold, day: state.macro.day, fetchedAt: new Date(state.macro.fetchedAt).toISOString() } : null,
    // News, information only: GDELT's average tone about crypto over 24 h, the latest headlines, and how many days are recorded.
    news: state.news && (state.news.fetchedAt || state.news.failures) ? {
      tone24h: state.news.fetchedAt ? state.news.tone24h : null, headlines: (state.news.headlines || []).slice(0, 3), days: (state.news.days || []).length,
      fetchedAt: state.news.fetchedAt ? new Date(state.news.fetchedAt).toISOString() : null,
      unavailable: !!state.news.failures, failures: state.news.failures || 0, lastError: state.news.failures ? state.news.lastError || null : null
    } : null,
    // The economic calendar: the next FOMC statement, whether entries are paused now, and how far the calendar goes.
    events: (() => {
      const next = X.nextEvent(now);
      const last = X.FOMC_STATEMENTS[X.FOMC_STATEMENTS.length - 1];
      return { next: next ? new Date(next).toISOString() : null, quietNow: X.eventNear(now) !== null, knownUntil: new Date(last).toISOString().slice(0, 10) };
    })(),
    // The crowding filter's data: how many coins have their funding history filled.
    crowd: state.crowd || null,
    // The crypto Fear & Greed index: the last complete day (what the strategies use) and its date.
    mood: (() => {
      const days = state.mood && Array.isArray(state.mood.days) ? state.mood.days : [];
      const value = X.fearGreedAt(days.map(([t0, v]) => ({ t: t0, value: v })), now);
      const last = days.filter(([t0]) => t0 + X.DAY <= now).slice(-1)[0];
      return value === null ? null : { value, label: value < X.MOOD_FEAR ? 'extreme fear' : value < 45 ? 'fear' : value <= 55 ? 'neutral' : value <= X.MOOD_GREED ? 'greed' : 'extreme greed', day: last ? new Date(last[0]).toISOString().slice(0, 10) : null, fetchedAt: state.mood.fetchedAt ? new Date(state.mood.fetchedAt).toISOString() : null };
    })(),
    execution: executionOf(state, costs),
    marks: state.marks, positions, history: state.history.slice(0, 100), log: state.log.slice(0, 100), trainings: state.trainings.slice(0, 30),
    forward: { learning: forwardEvidence(state.history, { learning: true, now }), gated: forwardEvidence(state.history, { learning: false, now }) },
    entryFunnel: funnelSummary(state, { now }),
    // Real money stays locked; this is how far away the conditions are (all trades, both books).
    // Real money would only ever copy the NORMAL book (strategies past their evidence gate), so the
    // lock counts those trades only; the learning book's research trades never count toward it.
    live: X.liveReadiness({ forward: forwardEvidence(state.history, { learning: false, now }), createdAt: state.createdAt, account: { ...state.account, equity }, accountLink, now, approval, override }),
    approval,
    override,
    shadow: shadowSummary(state.shadow),
    // The path to real money (computed only): the tickets the future adapter would send, and the plan's steps.
    realMoney: (() => {
      const live = X.liveReadiness({ forward: forwardEvidence(state.history, { learning: false, now }), createdAt: state.createdAt, account: { ...state.account, equity }, accountLink, now, approval, override });
      const s = state.shadow || freshShadow();
      const orders = Object.values(s.open || {}).concat(s.closed || []).sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt)).slice(0, 10);
      return realMoneyPath({ live, model: state.model, approval, tickets: orders.map(order => ticketOf(order, { live })) });
    })(),
    // How the current strategies did in the big past episodes (information only; see metyu-history.js).
    stress: state.stress ? { at: state.stress.at, coins: state.stress.coins, episodes: state.stress.episodes, kinds: state.stress.kinds, verdicts: state.stress.verdicts } : null,
    // The weekly strategy lab (metyu-lab.js): promoted families and whether each is new (information only).
    lab: state.lab ? { at: state.lab.at, rule: state.lab.rule, families: state.lab.families, variants: state.lab.variants.length, promoted: state.lab.promoted } : null,
    // The linked wallet's security check (counts only, no address): the board warns from it.
    accountSecurity: accountLink && accountLink.linked ? { ...(accountLink.security || {}), verifiedAt: accountLink.verifiedAt } : null,
    // The perps account as the server sees it: counts and the chain check only (never an address or an amount).
    accountPerps: accountLink && accountLink.perps ? (({ linked, positions, agents, checkedAt, chain, error }) => ({ linked: !!linked, positions: Number.isFinite(positions) ? positions : null, agents: Number.isFinite(agents) ? agents : null, checkedAt: checkedAt || null, chain: chain ? { status: chain.status, checkedAt: chain.checkedAt || null } : null, ...(error ? { error: String(error).slice(0, 80) } : {}) }))(accountLink.perps) : null,
    charts
  };
}

// ---------- persistence ----------
function loadState(file, options) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && saved.version === 1 && saved.kind === 'exchange' && saved.account && Number.isFinite(saved.account.cash)) return saved;
  } catch (error) { /* missing or corrupt: start fresh */ }
  return freshState(options);
}
function saveState(file, state) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state));
  fs.renameSync(temp, file);
}

// ---------- CLI ----------
function parseArgs(argv) {
  const args = { state: 'data/exchange.json', 'status-out': null, interval: 900, bankroll: undefined, once: false, learn: false, 'train-bars': 3000, retrain: 24, 'stress-days': 0, 'exec-probes': 0, venue: 'coinbase', symbols: null, 'account-public': null, pause: false, 'funding-calls': 10 };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '');
    if (key === 'once') args.once = true;
    else if (key === 'learn') args.learn = true;
    else if (key === 'pause') args.pause = true;
    else if (key in args) { args[key] = argv[i + 1]; i += 1; }
    else throw new Error(`unknown option ${argv[i]}`);
  }
  args.interval = Math.max(60, Number(args.interval) || 900);
  if (args.bankroll !== undefined) args.bankroll = Math.max(100, Number(args.bankroll) || DEFAULTS.bankroll);
  // Up to ~2 years of hourly bars: the gate needs many independent weeks, not just many trades.
  args['train-bars'] = Math.max(600, Math.min(20000, Math.round(Number(args['train-bars']) || 3000)));
  args.retrain = Math.max(1, Number(args.retrain) || 24);
  if (args.symbols) {
    args.symbols = String(args.symbols).split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    const unknown = args.symbols.filter(s => !/^[A-Z0-9]+-USD$/.test(s));
    if (unknown.length) throw new Error(`symbols must look like BTC-USD: ${unknown.join(', ')}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const state = loadState(args.state, { bankroll: args.bankroll });
  const getJson = makeGetJson();
  const pause = args.pause || /^(1|true|yes|on)$/i.test(process.env.METYU_PAUSE || '');
  const pilot = createExchangeAutopilot({ getJson, state, options: { bankroll: args.bankroll, learn: args.learn, pause, resetHalt: process.env.METYU_RESET_HALT || '', trainBars: args['train-bars'], retrainHours: args.retrain, stressDays: Math.max(0, Number(args['stress-days']) || 0), execProbes: Math.max(0, Math.min(10, Number(args['exec-probes']) || 0)), venue: X.VENUES[args.venue] ? args.venue : 'coinbase', fundingFile: path.join(path.dirname(path.resolve(args.state)), 'funding.json'), fundingSnapshot: path.join(path.dirname(path.resolve(args.state)), 'funding-snapshot.json'), barFile: path.join(path.dirname(path.resolve(args.state)), 'bars.json'), fundingCalls: Math.max(0, Math.min(30, Number(args['funding-calls']) || 0)), macro: true, news: true, ...(args.symbols ? { symbols: args.symbols } : {}) } });
  console.log(`Metyu exchange autopilot · virtual money only · ${Object.keys(state.positions).length} open · learning book ${args.learn ? 'on' : 'off'} · state ${args.state}`);
  for (;;) {
    try {
      const result = await pilot.tick();
      console.log(`${new Date().toISOString()} · ${result.prices} coins · ${result.signals} signals · ${result.open} open · equity ${result.equity.toFixed(2)}${result.halted ? ' · HALTED' : ''}`);
    } catch (error) { console.error(`tick failed: ${error.message}`); }
    saveState(args.state, state);
    if (args['status-out']) {
      let accountLink = null;
      try { if (args['account-public']) accountLink = JSON.parse(fs.readFileSync(args['account-public'], 'utf8')); } catch (error) { /* no account linked */ }
      saveState(args['status-out'], statusOf(state, { series: pilot.series(), accountLink, approvalText: process.env.METYU_LIVE_APPROVED || null, overrideText: process.env.METYU_OWNER_OVERRIDE || null }));
    }
    if (args.once) break;
    await new Promise(resolve => setTimeout(resolve, args.interval * 1000));
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exit(1); });

module.exports = {
  ticketOf, realMoneyPath,
  executionOf, shadowOpen, shadowClose, shadowSummary, freshShadow, funnelCount, funnelSummary, createExchangeAutopilot, learnable, signalOrder, healthOf, applyHaltReset, freshState, makeGetJson, forwardEvidence, statusOf, loadState, saveState, parseArgs, DEFAULTS };
