#!/usr/bin/env node
'use strict';
// Research: the economic calendar (super-agent roadmap, phase 3). Reads public data only and trades
// nothing.
//
//   NODE_USE_ENV_PROXY=1 node research/events.js --cache <dir of research/crowding.js>
//
// Source: the Federal Reserve's own FOMC calendar (federalreserve.gov/monetarypolicy/fomccalendars.htm).
// The CPI release schedule (bls.gov) refuses automated readers (HTTP 403), so CPI is not tested here.
//
// PRE-REGISTERED before any result was seen (4 Dec 2026):
//  - Event time: the FOMC statement, at 14:00 New York time on the meeting's last day (US daylight
//    saving applied). Notation votes are not meetings.
//  - Rule A, entry filter: no new position whose decision time falls in [statement − 24h,
//    statement + 6h]. Every engine strategy is run plain and filtered through the engine's own
//    walk-forward (X.train), with the same bars, costs, mood and funding as the agent.
//  - Adoption rule: a filtered strategy becomes a LEARNING CANDIDATE only if its out-of-sample
//    mean is
//    - above the plain one in BOTH tiers, and
//    - positive in BOTH tiers.
//  - Descriptive, not a rule: out-of-sample trades of the plain run that were OPEN at a statement,
//    compared with all the others (mean R, count). This shows whether holding through the Fed costs
//    anything.
//  - Expected power is low: about 16 statements in 2 years cover about 3% of the hours. A null
//    result is the likely outcome and will be reported as such.
const fs = require('fs');
const path = require('path');
const X = require('../metyu-exchange.js');

const HOUR = 3600000;
const FED = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const BEFORE = 24 * HOUR;
const AFTER = 6 * HOUR;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const args = { cache: 'research-cache' };
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const read = name => JSON.parse(fs.readFileSync(path.join(args.cache, name), 'utf8'));

/** US daylight saving: from the second Sunday of March to the first Sunday of November. */
function nySummer(y, m, d) {
  const nthSunday = (month, n) => { const first = new Date(Date.UTC(y, month, 1)).getUTCDay(); return 1 + ((7 - first) % 7) + 7 * (n - 1); };
  const start = Date.UTC(y, 2, nthSunday(2, 2));
  const end = Date.UTC(y, 10, nthSunday(10, 1));
  const t = Date.UTC(y, m, d);
  return t >= start && t < end;
}
/** Statement times (ms, UTC) parsed from the Fed's calendar page. */
function parseFomc(html) {
  const out = [];
  const years = [...html.matchAll(/>(\d{4}) FOMC Meetings</g)].map(m => ({ at: m.index, year: Number(m[1]) }));
  years.forEach(({ at, year }, k) => {
    const chunk = html.slice(at, k + 1 < years.length ? years[k + 1].at : html.length);
    for (const m of chunk.matchAll(/fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)</g)) {
      const monthText = m[1].trim();
      const dateText = m[2].trim();
      if (/notation|unscheduled/i.test(dateText)) continue;
      const lastMonth = monthText.includes('/') ? monthText.split('/')[1] : monthText;
      const month = MONTHS.findIndex(name => name.startsWith(lastMonth.slice(0, 3)));
      const day = Number((dateText.match(/(\d+)\D*$/) || [])[1]);
      if (month < 0 || !day) continue;
      const hourUtc = nySummer(year, month, day) ? 18 : 19;            // 14:00 EDT / EST
      out.push(Date.UTC(year, month, day, hourUtc));
    }
  });
  return [...new Set(out)].sort((a, b) => a - b);
}

async function main() {
  const by = {};
  for (const symbol of X.SYMBOLS) { try { by[symbol] = read(`candles-${symbol}-17520.json`); } catch (error) { /* not cached */ } }
  const fundingBySymbol = {};
  for (const symbol of Object.keys(by)) { const coin = X.VENUES.hyperliquid.coins[symbol]; try { if (coin) fundingBySymbol[symbol] = read(`funding-${coin}.json`); } catch (error) { /* none */ } }
  const mood = read('fear-greed.json');
  let html;
  try { html = fs.readFileSync(path.join(args.cache, 'fomc.html'), 'utf8'); } catch (error) {
    const response = await fetch(FED, { headers: { 'User-Agent': 'Mozilla/5.0 (metyu-research)' } });
    if (!response.ok) throw new Error(`Fed calendar HTTP ${response.status}`);
    html = await response.text();
    fs.writeFileSync(path.join(args.cache, 'fomc.html'), html);
  }
  const first = Math.min(...Object.values(by).map(c => c[0].t));
  const last = Math.max(...Object.values(by).map(c => c[c.length - 1].t));
  const statements = parseFomc(html).filter(t => t >= first && t <= last + HOUR);
  console.log(`FOMC statements in the window: ${statements.length} (${statements.map(t => new Date(t).toISOString().slice(0, 16)).join(', ')})`);
  const near = t => statements.some(s => t >= s - BEFORE && t <= s + AFTER);

  // The filter around every strategy (once per strategy, at its own timeframe).
  let filterOn = false;
  let depth = 0;
  let skipped = 0;
  for (const [name, strategy] of Object.entries(X.STRATEGIES)) {
    const plain = strategy.signal;
    const tf = X.timeframeOf(name);
    strategy.signal = function filtered(candles, ind, i, params, context) {
      depth += 1;
      let signal;
      try { signal = plain.call(this, candles, ind, i, params, context); } finally { depth -= 1; }
      if (!signal || !filterOn || depth > 0) return signal;
      if (near(candles[i].t + tf * HOUR)) { skipped += 1; return null; }
      return signal;
    };
  }

  const now = last + HOUR;
  const market = by['BTC-USD'];
  const tier = name => Object.fromEntries(Object.entries(by).filter(([symbol]) => X.tierOf(symbol) === name));
  const runs = {};
  for (const on of [false, true]) {
    filterOn = on;
    for (const name of ['core', 'satellite']) runs[`${name}-${on ? 'event' : 'plain'}`] = X.train(tier(name), { now, market, mood, fundingBySymbol });
  }
  console.log(`Signals skipped by the filter (all grid points, in and out of sample): ${skipped}\n`);
  const fmt = g => `${g.meanR >= 0 ? '+' : ''}${g.meanR.toFixed(3)}R (${g.trades})`;
  const candidates = [];
  console.log('Strategy           | core: plain → event-filtered | satellite: plain → event-filtered');
  for (const name of Object.keys(X.STRATEGIES)) {
    const cells = ['core', 'satellite'].map(t => [runs[`${t}-plain`].strategies[name].gate, runs[`${t}-event`].strategies[name].gate]);
    console.log(`${name.padEnd(18)} | ${cells.map(([p, c]) => `${fmt(p)} → ${fmt(c)}`).join(' | ')}`);
    if (cells.every(([p, c]) => c.meanR > p.meanR && c.meanR > 0)) candidates.push(name);
  }
  console.log(`\nPre-registered rule (better than plain AND positive in both tiers): ${candidates.length ? candidates.join(', ') : 'no candidate'}`);

  // Descriptive: out-of-sample trades (plain run, chosen params) open at a statement vs the rest.
  filterOn = false;
  const across = []; const others = [];
  for (const t of ['core', 'satellite']) {
    const model = runs[`${t}-plain`];
    for (const [name, s] of Object.entries(model.strategies)) {
      const tf = X.timeframeOf(name);
      for (const [symbol, candles1h] of Object.entries(tier(t))) {
        const candles = tf === 1 ? candles1h : X.aggregateCandles(candles1h, tf);
        if (candles.length <= X.WARMUP + 50) continue;
        const cut = Math.floor(X.WARMUP + (candles.length - X.WARMUP) * .6);
        const trades = X.backtest(candles, name, s.params, { from: cut, to: candles.length, symbol, market: X.marketTrendSeries(market), mood, funding: fundingBySymbol[symbol] || null });
        for (const trade of trades) (statements.some(st => st >= trade.openedAt && st < trade.closedAt) ? across : others).push(trade.r);
      }
    }
  }
  const mean = rs => rs.reduce((a, b) => a + b, 0) / Math.max(1, rs.length);
  const share = rs => rs.filter(r => r <= -.9).length / Math.max(1, rs.length);
  console.log(`Out-of-sample trades open at a statement: ${across.length}, mean ${mean(across).toFixed(3)}R, stopped near -1R ${(100 * share(across)).toFixed(0)}% · all others: ${others.length}, mean ${mean(others).toFixed(3)}R, near -1R ${(100 * share(others)).toFixed(0)}%`);
}

main().catch(error => { console.error(error); process.exit(1); });
