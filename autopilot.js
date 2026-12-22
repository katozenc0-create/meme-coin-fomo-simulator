#!/usr/bin/env node
// Metyu autopilot: trades live Polymarket markets with VIRTUAL money, around the clock, without a
// browser. Read-only market data; no wallet, no keys, no orders. It applies exactly the rules of the
// Live Board and the live advisor (metyu-agent.js): only an open evidence gate may open positions;
// fees, order-book fills, gap guard, portfolio / category limits, kill-switch, position management
// and settlement at resolution. State is a JSON file, so a restart continues where it left off.
//
//   node autopilot.js [--model model.json] [--train 1500 --retrain 24] [--state data/autopilot.json]
//                     [--interval 300] [--api http://127.0.0.1:8000] [--bankroll 10000] [--once]
// --train N retrains on N resolved markets every --retrain hours with the Prediction Lab's own
// pipeline (walk-forward + evidence gate); the gate alone decides whether the model may trade.
// --learn adds a separate, clearly tagged LEARNING book while the gate is closed: small (1% of
// equity), unlevered positions where the model sees an edge after costs, with every other rule on.
// Its closed trades are a forward test on unseen data (forwardEvidence). --status-out writes a
// public summary (no model parameters) for the Live Board after every tick.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const M = require('./metyu-agent.js');

const DAY = 86400000;
// Real markets: no simulator-calibrated momentum/fade; a model estimate is never "stale".
const LIVE_RULES = Object.freeze({ momentumWeight: 0, fadeWeight: 0, stalenessWeight: 0 });
const DEFAULTS = Object.freeze({
  bankroll: 10000, slots: 12, maxGross: 1.5, maxOpen: 6, maxPerCluster: 2, maxLeverage: 3,
  maxPositionPct: .1, refreshMarketsMs: 3600000, historyLimit: 1000, logLimit: 300,
  train: 0, retrainHours: 24, trainKind: 'calib', trainSpread: .02, tradeHorizon: 7, trainRetryMs: 3600000,
  learn: false, learnStake: .01, learnMinEdge: .01, pause: false, resetHalt: ''
});

// The hold check (information only): how many early exits are remembered, checked per tick, and for how long.
const HOUR = 3600000;
const HOLD_CHECK_LIMIT = 300;
const HOLD_CHECKS_PER_TICK = 3;
const HOLD_CHECK_GIVE_UP = 180 * 86400000;
const HOLD_CHECK_MIN = 30;

function freshState(options = {}) {
  const bankroll = options.bankroll || DEFAULTS.bankroll;
  return {
    version: 1, createdAt: null, lastTick: null, lastMarketsRefresh: 0,
    account: { bankroll, cash: bankroll, peak: bankroll, halted: false, realized: 0, trades: 0, wins: 0 },
    watch: [], positions: {}, history: [], log: [], model: null, trainings: [], lastTrainAttempt: 0
  };
}

/** Data access for Node: '/api/...' proxy URLs go to `api` (the local server) or are skipped. */
function makeFetchJson({ api = null, fetchImpl = (typeof fetch === 'function' ? fetch : null) } = {}) {
  const client = M.createDataClient(fetchImpl);
  return urls => client.fetchJson(urls.map(url => (url.startsWith('/api/') ? (api ? `${api.replace(/\/$/, '')}${url}` : null) : url)).filter(Boolean));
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

// How the resolved markets are sampled for training. Before 'event-cap-3', a few huge events (an
// election with 300 candidates, one winner) filled the budget: ~60 independent events, a model
// that believed nearly everything ends NO, and 0 out-of-sample trades. Now <= 3 random markets per event.
const TRAINING_SAMPLING = 'event-cap-3';

function createAutopilot({ fetchJson, now = () => Date.now(), state = freshState(), options = {} }) {
  const opts = { ...DEFAULTS, ...options };
  const config = { maxLeverage: opts.maxLeverage, maxPositionPct: opts.maxPositionPct, ...LIVE_RULES, ...(options.config || {}) };
  const tracker = M.createMomentumTracker(fetchJson, { now });
  const say = (kind, text) => {
    state.log.unshift({ at: new Date(now()).toISOString(), kind, text });
    state.log.length = Math.min(state.log.length, opts.logLimit);
  };

  const getMarket = id => fetchJson([`/api/polymarket/market?id=${encodeURIComponent(id)}`, `https://gamma-api.polymarket.com/markets/${encodeURIComponent(id)}`]).then(data => data.market || data);
  const getBook = tokenId => fetchJson([`/api/polymarket/book?token_id=${encodeURIComponent(tokenId)}`, `https://clob.polymarket.com/book?token_id=${encodeURIComponent(tokenId)}`]).then(data => data.book || data);

  async function refreshWatchlist() {
    const data = await fetchJson(['/api/polymarket/markets?limit=40', 'https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=40&order=volume24hr&ascending=false']);
    const rows = Array.isArray(data) ? data : data.markets || [];
    const seen = new Set();
    const fresh = rows.map(M.parseGammaMarket).filter(Boolean)
      .filter(market => market.yesPrice > .03 && market.yesPrice < .97)
      .filter(market => { if (seen.has(market.eventId)) return false; seen.add(market.eventId); return true; })   // one market per event
      .slice(0, opts.slots);
    // Markets with an open position always stay watched.
    const held = state.watch.filter(market => state.positions[market.id]);
    const ids = new Set(held.map(market => market.id));
    state.watch = [...held, ...fresh.filter(market => !ids.has(market.id))];
    state.lastMarketsRefresh = now();
    say('INFO', `watching ${state.watch.length} markets`);
  }

  const daysLeftOf = market => (Number.isFinite(Date.parse(market.endDate)) ? Math.max(0, (Date.parse(market.endDate) - now()) / DAY) : 30);
  const markOf = held => Math.max(0, M.markPosition(held.position, held.lastYes, { spread: held.spread }).equity);
  const equity = () => state.account.cash + Object.values(state.positions).reduce((sum, held) => sum + markOf(held), 0);

  function close(id, payout, reason, outcome = 'CLOSED') {
    const held = state.positions[id];
    if (!held) return;
    const pnl = payout - held.position.margin;
    state.account.cash += payout;
    state.account.realized += pnl;
    state.account.trades += 1;
    if (pnl > 0) state.account.wins += 1;
    if (outcome === 'CLOSED') rememberForHoldCheck(id, held, pnl);
    state.history.unshift({ id, openedAt: held.openedAt, closedAt: new Date(now()).toISOString(), market: held.question, side: held.position.side, leverage: held.position.leverage, entry: held.position.entry, exitYes: held.lastYes, outcome, margin: held.position.margin, pnl, reason, learning: !!held.learning });
    state.history.length = Math.min(state.history.length, opts.historyLimit);
    delete state.positions[id];
    say(outcome === 'CLOSED' ? (held.learning ? 'LEARN-CLOSE' : 'CLOSE') : 'SETTLE', `${held.question} — ${held.position.side} ${outcome === 'CLOSED' ? 'closed' : `resolved ${outcome}`} · ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} · ${reason}`);
  }

  // ---------- hold check, information only: what an early exit would have made held to resolution ----------
  // Every position closed before its market resolved (stop, edge gone, kill-switch, liquidation) is
  // remembered; once its market resolves, the payout it would have had is recorded next to what the
  // exit made. Nothing trades on it. The pre-registered test (research/README.md) runs at 30 resolved.
  function rememberForHoldCheck(id, held, pnl) {
    const market = state.watch.find(item => item.id === id) || {};
    const p = held.position;
    state.holdCheck = state.holdCheck || [];
    state.holdCheck.unshift({
      id, question: held.question, side: p.side, learning: !!held.learning, closedAt: now(), endDate: market.endDate || null,
      margin: p.margin, actualPnl: pnl, position: { side: p.side, shares: p.shares, borrowed: p.borrowed || 0, interest: p.interest || 0, margin: p.margin },
      checkedAt: 0, outcome: null, holdPnl: null
    });
    state.holdCheck.length = Math.min(state.holdCheck.length, HOLD_CHECK_LIMIT);
  }

  async function checkHolds() {
    const pending = (state.holdCheck || []).filter(item => !item.outcome
      && now() - item.checkedAt >= HOUR
      && (!item.endDate || !(Date.parse(item.endDate) > now())));
    for (const item of pending.slice(0, HOLD_CHECKS_PER_TICK)) {
      item.checkedAt = now();
      if (now() - item.closedAt > HOLD_CHECK_GIVE_UP) { item.outcome = 'UNKNOWN'; continue; }
      let resolution;
      try { resolution = M.parseGammaResolution(await getMarket(item.id)); } catch (error) { continue; }
      if (!resolution || !resolution.outcome) continue;
      item.outcome = resolution.outcome;
      item.holdPnl = M.settlePosition(item.position, resolution.outcome).pnl;
      const diff = item.holdPnl - item.actualPnl;
      say('HOLD-CHECK', `${item.question} — resolved ${resolution.outcome}: the exit made ${item.actualPnl >= 0 ? '+' : ''}${item.actualPnl.toFixed(2)}, holding would have made ${item.holdPnl >= 0 ? '+' : ''}${item.holdPnl.toFixed(2)} (${diff >= 0 ? 'holding better by' : 'the exit saved'} ${Math.abs(diff).toFixed(2)}; information only)`);
    }
  }

  function prediction(market, mom) {
    const model = state.model;
    return M.predictModel(model, { p: market.yesPrice, horizon: Math.max(1, daysLeftOf(market)), mom, neg: market.negRisk ? 1 : 0, cat: M.marketCategory(`${market.question} ${market.slug || ''}`) });
  }

  // Self-training: the Prediction Lab's pipeline on fresh resolved markets, every retrainHours.
  async function retrainIfDue(started) {
    if (!(opts.train > 0)) return;
    const model = state.model;
    const age = model && Number.isFinite(model.trainedAt) ? started - model.trainedAt : Infinity;
    // A model trained with an older sampling of the resolved markets is retrained at once.
    const outdated = !!model && model.sampling !== TRAINING_SAMPLING;
    if (age < opts.retrainHours * 3600000 && !outdated) return;
    if (started - (state.lastTrainAttempt || 0) < opts.trainRetryMs) return;   // a failed attempt waits
    state.lastTrainAttempt = started;
    try {
      const markets = await M.loadResolvedMarkets(fetchJson, { count: opts.train, now: started });
      if (markets.length < 20) throw new Error(`only ${markets.length} resolved markets with price history`);
      const { model: trained } = M.trainModel(markets, { kind: opts.trainKind, tradeHorizon: opts.tradeHorizon, spread: opts.trainSpread, config, source: `autopilot · ${markets.length} resolved markets`, now: started });
      state.model = { ...trained, sampling: TRAINING_SAMPLING };
      const gate = trained.gate;
      state.trainings.unshift({ at: new Date(started).toISOString(), markets: markets.length, open: gate.open, robust: gate.robust, meanReturn: gate.meanReturn, ci: gate.ci, trades: gate.trades });
      state.trainings.length = Math.min(state.trainings.length, 60);
      say('TRAIN', `retrained on ${markets.length} resolved markets · evidence gate ${gate.open ? 'OPEN' : 'closed'} · ${gate.trades} out-of-sample trades, mean ${(gate.meanReturn * 100).toFixed(1)}% [${(gate.ci[0] * 100).toFixed(1)}%, ${(gate.ci[1] * 100).toFixed(1)}%]`);
    } catch (error) {
      say('ERROR', `training failed: ${error.message} (retry in ${Math.round(opts.trainRetryMs / 60000)} min)`);
    }
  }

  async function tick() {
    const started = now();
    if (!state.createdAt) state.createdAt = new Date(started).toISOString();
    await retrainIfDue(started);
    await checkHolds();
    if (!state.watch.length || started - state.lastMarketsRefresh > opts.refreshMarketsMs) {
      try { await refreshWatchlist(); } catch (error) { say('ERROR', `market list unavailable: ${error.message}`); }
    }
    const usable = M.isValidSavedModel(state.model) && !state.account.halted;
    const gateOpen = usable && M.modelMayTrade(state.model);
    const learning = usable && !gateOpen && opts.learn;          // forward test while the gate is closed
    if (!!opts.pause !== !!state.paused) {
      state.paused = !!opts.pause;
      say(state.paused ? 'PAUSE' : 'RESUME', state.paused ? 'paused by the owner: no new positions; open ones are still managed and settled' : 'resumed by the owner: new positions allowed again');
    }
    const mayOpen = (gateOpen || learning) && !state.paused;
    // Learning trades: no leverage, a small edge after costs is enough (it is a test, not a bet).
    const rules = learning ? { ...config, maxLeverage: 1, minEdge: opts.learnMinEdge, uncertaintyMultiple: 0 } : config;
    let refreshed = 0;
    for (const market of state.watch.slice()) {
      let raw;
      try { raw = await getMarket(market.id); } catch (error) { say('ERROR', `${market.question}: ${error.message}`); continue; }
      const resolution = M.parseGammaResolution(raw);
      if (resolution) {
        if (!resolution.outcome) continue;                                  // closed, resolution pending
        const held = state.positions[market.id];
        if (held) close(market.id, M.settlePosition(held.position, resolution.outcome).payout, 'market resolved', resolution.outcome);
        state.watch = state.watch.filter(item => item.id !== market.id);
        continue;
      }
      const fresh = M.parseGammaMarket(raw);
      if (!fresh) continue;
      Object.assign(market, fresh);
      refreshed += 1;
      const held = state.positions[market.id];
      // Raw spread: the position carries its taker rate, which markPosition deducts itself.
      if (held) { held.lastYes = fresh.yesPrice; held.spread = fresh.spread; }
    }

    // Account: interest, liquidations, kill-switch (flatten everything).
    for (const [id, held] of Object.entries(state.positions)) {
      M.accrueInterest(held.position, Math.max(0, started - (held.lastAccrual || started)) / (365 * DAY), M.DEFAULT_CONFIG.annualInterest);
      held.lastAccrual = started;
      const liq = M.liquidationPrice(held.position, M.DEFAULT_CONFIG.maintenanceMargin);
      if (liq > 0 && M.sidePriceOf(held.position, held.lastYes) <= liq) close(id, 0, `liquidated at ${(M.sidePriceOf(held.position, held.lastYes) * 100).toFixed(1)}c`);
    }
    const eq = equity();
    applyHaltReset(state, opts.resetHalt, eq, say);
    state.account.peak = Math.max(state.account.peak, eq);
    const maxDd = (options.config && options.config.maxDrawdownPct) || M.DEFAULT_CONFIG.maxDrawdownPct;
    if (!state.account.halted && state.account.peak > 0 && 1 - eq / state.account.peak >= maxDd) {
      state.account.halted = true;
      Object.keys(state.positions).forEach(id => close(id, markOf(state.positions[id]), 'kill-switch'));
      say('HALT', `kill-switch: drawdown ${((1 - eq / state.account.peak) * 100).toFixed(1)}% — flattened; no new trades until reset`);
    }

    for (const market of state.watch) {
      const held = state.positions[market.id];
      if (!held && !mayOpen) continue;
      const history = market.tokenIds ? await tracker.recentPrices(market.tokenIds.YES, market.yesPrice) : [];
      if (held) {
        // Manage: the current model's view when it may trade, else the belief held at entry.
        const view = mayOpen ? prediction(market, market.tokenIds && state.model.kind === 'rich' ? await tracker(market.tokenIds.YES, market.yesPrice) : 0) : { probability: held.belief, variance: held.beliefVariance };
        const review = M.reviewPosition({ ...held.position, takerRate: market.feeRate || 0, takerExponent: market.feeExponent ?? 1, lastYes: market.yesPrice, spread: market.spread, belief: view.probability, beliefVariance: view.variance, endTs: Date.parse(market.endDate) }, { now: started, config });
        if (review && review.action === 'CLOSE') close(market.id, markOf(held), review.reason);
        continue;
      }
      const mom = market.tokenIds && state.model.kind === 'rich' ? await tracker(market.tokenIds.YES, market.yesPrice) : 0;
      const view = prediction(market, mom);
      const openList = Object.values(state.positions);
      const cluster = M.marketCluster(market);
      if (cluster && openList.filter(item => item.cluster === cluster).length >= opts.maxPerCluster) continue;
      const request = {
        yesPrice: market.yesPrice, spread: market.spread, feeRate: market.feeRate || 0, feeExponent: market.feeExponent ?? 1,
        // The learning book tests the model's direction: it acts on the model's view at medium
        // confidence (a young model reports itself very uncertain, which would leave nothing to test).
        belief: view.probability, beliefVariance: learning ? Math.min(view.variance, M.CONFIDENCE_VARIANCE.medium) : view.variance,
        bankroll: Math.max(1, eq), peakEquity: state.account.peak, daysLeft: daysLeftOf(market),
        history, staleBelief: false,
        portfolio: { openNotional: openList.reduce((sum, item) => sum + item.position.notional, 0), openCount: openList.length, maxGross: opts.maxGross, maxOpen: opts.maxOpen }
      };
      let advice = M.advise(request, rules);
      if (advice.action !== 'OPEN') continue;
      if (market.tokenIds && market.tokenIds[advice.side]) {
        try { advice = M.advise({ ...request, book: { [advice.side]: (await getBook(market.tokenIds[advice.side])).asks || [] } }, rules); }
        catch (error) { say('INFO', `${market.question}: order book unavailable (${error.message}), quote used`); }
        if (advice.action !== 'OPEN') continue;
      }
      const margin = learning ? Math.min(advice.maxLoss, opts.learnStake * eq, state.account.cash) : Math.min(advice.maxLoss, state.account.cash);
      if (margin < 1) continue;
      const position = M.openPosition({ side: advice.side, yesPrice: market.yesPrice, margin, leverage: advice.leverage, spread: market.spread, takerRate: market.feeRate || 0, takerExponent: market.feeExponent ?? 1 });
      if (advice.bookFill && Number.isFinite(advice.entry)) { position.entry = advice.entry; position.shares = position.notional / position.entry; }
      state.account.cash -= margin;
      state.positions[market.id] = {
        question: market.question, cluster, url: M.polymarketUrl(market), openedAt: new Date(started).toISOString(), lastAccrual: started,
        position, belief: view.probability, beliefVariance: view.variance, lastYes: market.yesPrice, spread: market.spread, learning
      };
      say(learning ? 'LEARN' : 'OPEN', `${market.question} — ${advice.side} ${advice.leverage}x @ ${(position.entry * 100).toFixed(1)}c · margin ${margin.toFixed(2)} · ${advice.reasons[advice.reasons.length - 1]}`);
    }
    state.lastTick = new Date(now()).toISOString();
    return { refreshed, open: Object.keys(state.positions).length, equity: equity(), halted: state.account.halted, mayOpen, learning };
  }

  return { tick, state, equity };
}

// ---------- forward evidence and public status ----------
/**
 * Forward test: closed trades as returns per $1 of margin, with a seeded bootstrap 95% interval.
 * `learning` picks the learning book (true), the gate-approved book (false) or both (undefined).
 */
function forwardEvidence(history, { learning, now = Date.now() } = {}) {
  const trades = (history || []).filter(trade => trade.margin > 0 && (learning === undefined || !!trade.learning === learning));
  const returns = trades.map(trade => trade.pnl / trade.margin);
  const mean = returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : 0;
  const rng = M.createRng(20261112);
  const boots = [];
  for (let rep = 0; rep < 2000 && returns.length; rep += 1) {
    let total = 0;
    for (let i = 0; i < returns.length; i += 1) total += returns[Math.floor(rng() * returns.length)];
    boots.push(total / returns.length);
  }
  boots.sort((a, b) => a - b);
  const ci = boots.length ? [boots[Math.floor(.025 * boots.length)], boots[Math.ceil(.975 * boots.length) - 1]] : [0, 0];
  const first = trades.length ? Math.min(...trades.map(trade => Date.parse(trade.openedAt || trade.closedAt))) : null;
  return {
    trades: trades.length, wins: trades.filter(trade => trade.pnl > 0).length,
    pnl: trades.reduce((sum, trade) => sum + trade.pnl, 0), meanReturn: mean, ci,
    days: first ? (now - first) / 86400000 : 0,
    // The same bar as the evidence gate: enough trades and a 95% interval above zero.
    convincing: trades.length >= 30 && ci[0] > 0
  };
}

/**
 * The hold check: early exits whose markets have resolved, what the exits made against holding to
 * resolution, and a seeded bootstrap 95% interval of the per-$1-margin difference (hold − exit).
 * Information only; the verdict stays 'collecting' until HOLD_CHECK_MIN exits have resolved.
 */
function holdCheckSummary(list) {
  const all = list || [];
  const done = all.filter(item => item.outcome && item.outcome !== 'UNKNOWN' && Number.isFinite(item.holdPnl));
  const diffs = done.map(item => (item.holdPnl - item.actualPnl) / item.margin);
  const mean = diffs.length ? diffs.reduce((sum, value) => sum + value, 0) / diffs.length : 0;
  const rng = M.createRng(20261203);
  const boots = [];
  for (let rep = 0; rep < 2000 && diffs.length; rep += 1) {
    let total = 0;
    for (let i = 0; i < diffs.length; i += 1) total += diffs[Math.floor(rng() * diffs.length)];
    boots.push(total / diffs.length);
  }
  boots.sort((a, b) => a - b);
  const ci = boots.length ? [boots[Math.floor(.025 * boots.length)], boots[Math.ceil(.975 * boots.length) - 1]] : [0, 0];
  const round = value => Math.round(value * 100) / 100;
  const verdict = done.length < HOLD_CHECK_MIN ? 'collecting' : ci[0] > 0 ? 'holding-better' : ci[1] < 0 ? 'exits-better' : 'no-difference';
  return {
    resolved: done.length, pending: all.filter(item => !item.outcome).length, unknown: all.filter(item => item.outcome === 'UNKNOWN').length,
    actualPnl: round(done.reduce((sum, item) => sum + item.actualPnl, 0)), holdPnl: round(done.reduce((sum, item) => sum + item.holdPnl, 0)),
    meanDiff: round(mean * 1000) / 1000, ci: ci.map(value => Math.round(value * 1000) / 1000), needed: HOLD_CHECK_MIN, verdict
  };
}

/** Public summary of the state (what the Live Board shows): no model parameters. */
function statusOf(state, { now = Date.now() } = {}) {
  const model = state.model;
  return {
    available: true, virtualMoney: true, generatedAt: new Date(now).toISOString(),
    createdAt: state.createdAt, lastTick: state.lastTick, account: state.account, paused: !!state.paused,
    model: model ? { source: model.source, trainedAt: model.trainedAt, kind: model.kind, gate: model.gate } : null,
    // endDate from the watched market: the watchdog flags a position still open days after it.
    positions: Object.entries(state.positions).map(([id, held]) => ({ id, ...held, endDate: (state.watch.find(market => market.id === id) || {}).endDate || null })),
    watching: state.watch.length,
    history: state.history.slice(0, 100), log: state.log.slice(0, 100), trainings: (state.trainings || []).slice(0, 30),
    forward: { learning: forwardEvidence(state.history, { learning: true, now }), gated: forwardEvidence(state.history, { learning: false, now }) },
    // Information only: early exits against holding to resolution (research/README.md, pre-registered).
    holdCheck: holdCheckSummary(state.holdCheck)
  };
}

// ---------- persistence ----------
function loadState(file, options) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && saved.version === 1 && saved.account && Number.isFinite(saved.account.cash)) return saved;
  } catch (error) { /* missing or corrupt: start fresh */ }
  return freshState(options);
}
function saveState(file, state) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state, null, 1));
  fs.renameSync(temp, file);                                               // atomic: never a half-written state
}

// ---------- CLI ----------
function parseArgs(argv) {
  const args = { state: 'data/autopilot.json', interval: 300, api: null, model: null, bankroll: undefined, once: false, train: 0, retrain: 24, learn: false, 'status-out': null, pause: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, '');
    if (key === 'once') args.once = true;
    else if (key === 'learn') args.learn = true;
    else if (key === 'pause') args.pause = true;
    else if (key in args) { args[key] = argv[i + 1]; i += 1; }
    else throw new Error(`unknown option ${argv[i]}`);
  }
  args.interval = Math.max(30, Number(args.interval) || 300);
  if (args.bankroll !== undefined) args.bankroll = Math.max(100, Number(args.bankroll) || DEFAULTS.bankroll);
  args.train = Math.max(0, Math.min(6000, Math.round(Number(args.train) || 0)));
  args.retrain = Math.max(1, Number(args.retrain) || 24);
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const state = loadState(args.state, { bankroll: args.bankroll });
  if (args.model) {
    const model = JSON.parse(fs.readFileSync(args.model, 'utf8'));
    if (!M.isValidSavedModel(model)) throw new Error(`${args.model} is not a valid Metyu model`);
    state.model = model;
  }
  const pilot = createAutopilot({ fetchJson: makeFetchJson({ api: args.api }), state, options: { bankroll: args.bankroll, train: args.train, retrainHours: args.retrain, learn: args.learn, pause: args.pause || /^(1|true|yes|on)$/i.test(process.env.METYU_PAUSE || ''), resetHalt: process.env.METYU_RESET_HALT || '' } });
  const gate = (M.modelMayTrade(state.model) ? 'evidence gate OPEN: may trade' : state.model ? 'evidence gate CLOSED: watch only' : 'no model: watch only')
    + (args.train ? ` · self-training on ${args.train} resolved markets every ${args.retrain} h` : '')
    + (args.learn ? ' · learning book on (1% unlevered forward test while the gate is closed)' : '');
  console.log(`Metyu autopilot · virtual money only · ${gate} · state ${args.state} · every ${args.interval}s`);
  let stopping = false;
  const stop = () => { stopping = true; saveState(args.state, state); console.log('state saved, stopping'); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  for (;;) {
    try {
      const result = await pilot.tick();
      console.log(`${new Date().toISOString()} · ${result.refreshed} prices · ${result.open} open · equity ${result.equity.toFixed(2)}${result.learning ? ' · learning' : ''}${result.halted ? ' · HALTED' : ''}`);
    } catch (error) { console.error(`tick failed: ${error.message}`); }
    saveState(args.state, state);
    if (args['status-out']) saveState(args['status-out'], statusOf(state));
    if (args.once || stopping) break;
    await new Promise(resolve => setTimeout(resolve, args.interval * 1000));
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exit(1); });

module.exports = { TRAINING_SAMPLING, createAutopilot, freshState, makeFetchJson, loadState, saveState, parseArgs, forwardEvidence, holdCheckSummary, statusOf, LIVE_RULES };
