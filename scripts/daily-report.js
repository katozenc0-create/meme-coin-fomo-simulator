#!/usr/bin/env node
'use strict';
// Metyu daily report: one short, reproducible summary of the published state (the autopilot-data
// branch), for the daily steward routine (docs/STEWARD.md) and for the owner.
//
//   git fetch origin autopilot-data && git worktree add /tmp/state origin/autopilot-data   (or any copy)
//   node scripts/daily-report.js <dir with exchange-status.json and status.json> [--now ISO]
//
// Prints Markdown. Reads only; trades nothing. Exit code 0 always (problems are in the text; the
// watchdog is the alarm).
const fs = require('fs');
const path = require('path');
const Law = require('../metyu-wallet-law.js');
const X = require('../metyu-exchange.js');
const { assess } = require('./watchdog.js');

const HOUR = 3600000;
const money = value => `${value < 0 ? '−' : '+'}$${Math.abs(value).toFixed(2)}`;
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function gatesOf(model) {
  if (!model || !model.strategies) return [];
  const row = (tier, name, s) => ({ tier, name, open: !!s.gate.open, dsr: s.gate.dsr || null, weeks: s.gate.weeks, meanR: s.gate.meanR, ci: s.gate.ci, costs2x: s.gate.costs2x || null, learnable: s.learnable, demoted: !!s.demoted, leverage: s.leverage ? s.leverage.scale : 1 });
  return Object.entries(model.strategies).map(([name, s]) => row('core', name, s))
    .concat(model.satellite ? Object.entries(model.satellite.strategies).map(([name, s]) => row('satellite', name, s)) : []);
}

/** The report as Markdown lines. Pure: parsed status files and `now` in. */
function report({ exchange, polymarket, account = null, now = Date.now() }) {
  const lines = [];
  const since = now - 24 * HOUR;
  lines.push(`# Metyu daily report · ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC`, '');
  const problems = assess({ exchange, polymarket, account, now });
  lines.push(`**Health:** ${problems.length ? `${problems.length} problem(s)` : 'OK'}`);
  for (const problem of problems) lines.push(`- ${problem}`);
  const security = account && account.security;
  const approvalsText = !security || security.approvals === null || security.approvals === undefined ? 'approvals not checked' : security.approvals ? `⚠ ${security.approvals} OPEN TOKEN APPROVAL(S)` : 'no open token approvals';
  lines.push(`**Real wallet/account:** ${!account ? 'not linked' : account.linked ? `${account.provider}, read-only, verified ${Math.round((now - Date.parse(account.verifiedAt)) / HOUR)} h ago, ${approvalsText}${account.lastError && Date.parse(account.lastErrorAt) > Date.parse(account.verifiedAt) ? ` · ⚠ last sync failed: ${account.lastError}` : ''}` : `refused (${account.reason || 'not view-only'})`}`);
  const perps = account && account.perps;
  const law = Law.lawCheck({ account, now });
  lines.push(`**Wallet law v${law.version}:** ${law.ok ? 'kept' : 'ALERT (see Health)'}: only the owner deposits and withdraws; Metyu cannot move money${perps && perps.chain && perps.chain.lastWithdrawalAt ? ` · last withdrawal ${perps.chain.lastWithdrawalAt.slice(0, 16).replace('T', ' ')} UTC` : ''}${law.notes.map(t => `\n- ${t}`).join('')}`);
  if (perps) lines.push(`**Fomo perps account:** ${perps.linked ? `linked, ${perps.positions} open position(s)${perps.agents ? `, ⚠ ${perps.agents} API agent(s) may trade for it` : ''}${perps.chain ? ` · chain check: ${perps.chain.status}${perps.chain.status === 'unavailable' ? '' : ` (${perps.chain.fills} fills, ${perps.chain.fromMetyu} from Metyu, ${perps.chain.transfers} transfers${perps.chain.reasons && perps.chain.reasons.length ? `; ${perps.chain.reasons.join('; ')}` : ''})`}` : ''}` : `NOT linked (${perps.error})`}`);
  lines.push('');
  if (exchange && exchange.account) {
    const a = exchange.account;
    const closed = (exchange.history || []).filter(t => Date.parse(t.closedAt) >= since);
    const pnl = closed.reduce((sum, t) => sum + t.pnl, 0);
    const normal = closed.filter(t => !t.learning);
    lines.push('## Crypto (virtual money)');
    lines.push(`- Equity ${a.equity.toFixed(2)} (${money(a.equity - a.bankroll)} since start, peak ${a.peak.toFixed(2)}), ${exchange.positions.length} open (${exchange.positions.filter(p => p.book !== 'learning').length} normal book)`);
    lines.push(`- Last 24 h: ${closed.length} closed (${closed.filter(t => t.pnl > 0).length} won), ${money(pnl)}; normal book ${normal.length} (${money(normal.reduce((s, t) => s + t.pnl, 0))})`);
    const gates = gatesOf(exchange.model);
    const open = gates.filter(g => g.open && !g.demoted);
    lines.push(`- Evidence gates: ${open.length}/${gates.length} open${open.length ? ` (${open.map(g => `${g.tier} ${g.name} ${g.leverage}x`).join(', ')})` : ''}; learning: ${gates.filter(g => g.learnable).map(g => `${g.tier} ${g.name}`).join(', ') || 'none'}`);
    const best = gates.slice().sort((x, y) => y.ci[0] - x.ci[0])[0];
    if (best) lines.push(`- Closest to a gate: ${best.tier} ${best.name}, mean ${best.meanR.toFixed(2)}R, gate interval [${best.ci[0].toFixed(2)}, ${best.ci[1].toFixed(2)}], ${best.weeks ?? '?'} weeks${best.costs2x ? ` · at 2x costs ${best.costs2x.meanR >= 0 ? '+' : ''}${best.costs2x.meanR.toFixed(2)}R` : ''}`);
    // The cost stress (information only, never part of the gate): does an edge survive twice the costs?
    const stressed = gates.filter(g => g.costs2x);
    if (stressed.length) lines.push(`- Cost stress (2x fees, slippage and funding; information only): ${stressed.filter(g => g.costs2x.survives).length} of ${stressed.length} strategies still earn on unseen data${stressed.some(g => g.costs2x.survives) ? ` (${stressed.filter(g => g.costs2x.survives).map(g => `${g.tier} ${g.name} ${g.costs2x.meanR >= 0 ? '+' : ''}${g.costs2x.meanR.toFixed(2)}R`).join(', ')})` : ''}`);
    const dc = exchange.model && exchange.model.dataCheck;
    if (dc) lines.push(`- Data check (training bars, information only): ${dc.coins} coins, ${dc.bars} bars · ${dc.missing} missing hour(s)${dc.longestGap ? ` (longest gap ${dc.longestGap.hours} h on ${dc.longestGap.symbol})` : ''} · ${dc.jumps} suspected bad print(s) (a 10σ spike that undoes itself the next hour)${dc.flagged.length ? ` (${dc.flagged.filter(f => f.count).map(f => `${f.symbol} ${f.count}`).join(', ')})` : ''}${dc.backwards ? ` · ⚠ ${dc.backwards} timestamp(s) out of order` : ''} · ${dc.bigMoves ?? 0} real-looking 10σ moves kept`);
    const bc = exchange.model && exchange.model.biasCheck;
    if (bc) lines.push(`- Bias check (information only; ${bc.signals} signals at ${bc.points} recent decision points on ${bc.coins} coins): ${bc.lookahead ? `⚠ ${bc.lookahead}` : '0'} change when later bars are removed (lookahead) · ${bc.warmup ? `⚠ ${bc.warmup}` : '0'} differ between the live ${bc.liveBars}-bar window and the full training history (warm-up)${bc.flagged.length ? ` (${bc.flagged.map(f => `${f.symbol} ${f.lookahead}/${f.warmup}`).join(', ')})` : ''}`);
    // The deflated Sharpe ratio (information only, never part of the gate): luck charged for every trial.
    const deflated = gates.filter(g => g.dsr).sort((x, y) => y.dsr.probability - x.dsr.probability);
    if (deflated.length) {
      const top = deflated[0];
      lines.push(`- Deflated Sharpe (information only; ${top.dsr.trials} trials charged, 0.95 would be evidence): ${deflated.filter(g => g.dsr.passes).length} of ${deflated.length} pass; best ${top.tier} ${top.name} ${top.dsr.probability.toFixed(2)} (Sharpe ${top.dsr.sharpe.toFixed(3)} per trade vs ${top.dsr.sr0.toFixed(3)} expected from luck)`);
    }
    const f = exchange.forward && exchange.forward.gated;
    // Profit taken or given back: trades whose best close was 0.5R+ in profit, and how they ended.
    const peaked = (exchange.history || []).filter(trade => Number.isFinite(trade.peakR) && trade.peakR >= .5);
    if (peaked.length) lines.push(`- Profit given back: ${peaked.filter(trade => trade.r <= 0).length} of ${peaked.length} trades that were 0.5R+ in profit (on closes) ended at or below zero; mean peak ${(peaked.reduce((s, x) => s + x.peakR, 0) / peaked.length).toFixed(2)}R, mean exit ${(peaked.reduce((s, x) => s + x.r, 0) / peaked.length).toFixed(2)}R`);
    if (exchange.mood) lines.push(`- Market mood: Fear & Greed ${exchange.mood.value} (${exchange.mood.label}, ${exchange.mood.day}); the mood filter blocks ${exchange.mood.value < 25 ? 'new shorts' : exchange.mood.value > 75 ? 'new longs' : 'nothing'} today`);
    if (exchange.macro) {
      const signed = v => (v === null || v === undefined ? 'n/a' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`);
      lines.push(`- Macro (information only, decides nothing): dollar ${signed(exchange.macro.dollar20d)} and gold ${signed(exchange.macro.gold20d)} over 20 days (EUR/USD ${exchange.macro.eurusd}, gold $${Math.round(exchange.macro.gold || 0)}, ${exchange.macro.day})`);
    }
    if (exchange.news) {
      const tone = exchange.news.tone24h;
      if (exchange.news.unavailable) lines.push(`- News (GDELT, information only): unavailable for ${exchange.news.failures} tries in a row (${exchange.news.lastError}); ${X.NEWS_BUSY.test(exchange.news.lastError || '') ? 'busy, not down: asked again every 10 minutes' : 'asked less often until it answers'} · ${exchange.news.days} days recorded for the future test`);
      else lines.push(`- News (GDELT, information only, decides nothing): tone ${tone === null ? 'n/a' : `${tone >= 0 ? '+' : ''}${tone.toFixed(2)}`} over 24 h (${tone === null ? 'GDELT has no tone points from the last 24 h' : tone <= -2 ? 'clearly negative' : tone < -.5 ? 'negative' : tone <= .5 ? 'neutral' : 'positive'}) · ${exchange.news.days} days recorded for the future test`);
      for (const h of exchange.news.headlines || []) lines.push(`  - ${h.title} (${h.domain})`);
    }
    if (exchange.events) lines.push(`- Economic calendar: ${exchange.events.quietNow ? 'FOMC quiet window NOW (no new positions)' : exchange.events.next ? `next FOMC statement ${exchange.events.next.slice(0, 16).replace('T', ' ')} UTC (no new positions from 24 h before to 6 h after)` : 'no FOMC date known'} · calendar known until ${exchange.events.knownUntil}`);
    if (exchange.crowd) lines.push(`- Crowding filter (Hyperliquid funding): ${exchange.crowd.ready}/${exchange.crowd.coins} coins have their funding history filled${exchange.crowd.ready < exchange.crowd.coins ? ' (the filter stays out of the way for the rest until they are)' : ''}`);
    // Forward vs backtest (information only): does each strategy's live record match its walk-forward test?
    const fc = exchange.forwardCheck;
    if (fc && fc.strategies) {
      const pct = r => `${r >= 0 ? '+' : ''}${r.toFixed(2)}R`;
      const judged = fc.rows.filter(r => r.verdict !== 'collecting');
      lines.push(`- Forward vs backtest (information only; a verdict needs ${fc.rule.minTrades}+ trades over ${fc.rule.minWeeks}+ weeks): ${fc.consistent} consistent, ${fc.below} below, ${fc.above} above, ${fc.collecting} collecting${judged.length ? ` · ${judged.map(r => `${r.tier} ${r.strategy} ${pct(r.meanR)} live [${r.ci95[0].toFixed(2)}, ${r.ci95[1].toFixed(2)}] vs ${pct(r.expected)} tested: ${r.verdict}`).join(' · ')}` : ''}`);
    }
    // Sequential gate (information only while rules.gateMode is 'classic'): the pre-registered family's forward evidence.
    const seqRows = [];
    for (const [tier, tm] of [['core', exchange.model], ['satellite', exchange.model && exchange.model.satellite]]) {
      for (const [name, s] of Object.entries((tm && tm.strategies) || {})) if (s && s.gate && s.gate.sequential) seqRows.push({ tier, name, ...s.gate.sequential });
    }
    if (seqRows.length) {
      const mode = (exchange.rules && exchange.rules.gateMode) || 'classic';
      lines.push(`- Sequential gate (${mode === 'sequential' ? 'DECIDES' : 'information only; the classic gate decides'}): ${seqRows.filter(r => r.open).length} of ${seqRows.length} registered open · ${seqRows.map(r => `${r.tier} ${r.name} ${r.trades} trades/${r.weeks} wk, e ${r.eValue.toFixed(1)} of ${r.needE}${r.retired ? ' (retired)' : ''}`).join(' · ')}`);
    }
    if (f) lines.push(`- Forward test (normal book): ${f.trades} trades over ${f.weeks ?? '?'} weeks, mean ${f.meanR.toFixed(2)}R`);
    if (exchange.live) lines.push(`- Real money: LOCKED, ${exchange.live.met}/${exchange.live.total}; next: ${(exchange.live.conditions.find(c => !c.ok) || { text: 'all met: owner decides' }).text}`);
    const execution = exchange.execution && exchange.execution.coins ? exchange.execution : null;
    if (execution) {
      const measured = Object.entries(execution.coins).filter(([, c]) => c.samples >= execution.minSamples);
      const dearer = measured.filter(([, c]) => c.charged > execution.floor).sort((x, y) => y[1].charged - x[1].charged);
      lines.push(`- Execution check: ${measured.length} coins measured, ${dearer.length} charged above the ${(execution.floor * 100).toFixed(2)}% floor${dearer.length ? ` (worst ${dearer.slice(0, 3).map(([symbol, c]) => `${symbol} ${(c.charged * 100).toFixed(2)}%`).join(', ')})` : ''}`);
    }
    if (exchange.lab) {
      const fresh = exchange.lab.promoted.filter(p => p.status.startsWith('NEW CANDIDATE'));
      lines.push(`- Strategy lab (weekly, ${exchange.lab.variants} variants of ${exchange.lab.families} families): ${exchange.lab.promoted.length} promoted; ${fresh.length ? `**NEW CANDIDATE(S) for the gate check: ${fresh.map(p => `${p.family} ${p.timeframe}h ${JSON.stringify(p.params)}`).join('; ')}**` : 'no new candidate'}`);
    }
    if (exchange.stress && exchange.stress.verdicts) {
      const v = Object.entries(exchange.stress.verdicts).map(([name, x]) => `${name} earns in ${x.earnsIn.join('/') || '—'}, loses in ${x.losesIn.join('/') || '—'}`).join('; ');
      lines.push(`- History test (${exchange.stress.episodes.length} episodes 2018–2024, ${Math.round((now - Date.parse(exchange.stress.at)) / (24 * HOUR))} d ago): ${v}`);
    }
    if (exchange.shadow) lines.push(`- Shadow orders: ${exchange.shadow.orders} mirrored, ${exchange.shadow.trades} closed, ${money(exchange.shadow.pnl)}, sent ${exchange.shadow.sent}`);
    const alarms = (exchange.log || []).filter(e => Date.parse(e.at) >= since && ['ERROR', 'HALT', 'DEMOTE', 'RESET'].includes(e.kind));
    if (alarms.length) lines.push(`- Alarms (24 h): ${alarms.length}; latest: ${alarms[0].kind} ${alarms[0].text.slice(0, 120)}`);
    lines.push('');
  }
  if (polymarket && polymarket.account) {
    const closed = (polymarket.history || []).filter(t => Date.parse(t.closedAt) >= since);
    const gate = polymarket.model && polymarket.model.gate;
    lines.push('## Prediction markets (virtual money)');
    lines.push(`- Realized ${money(polymarket.account.realized)}, ${polymarket.positions.length} open, ${closed.length} closed in 24 h`);
    if (gate) lines.push(`- Evidence gate ${gate.open ? 'OPEN' : 'closed'}: ${gate.trades} out-of-sample trades, mean ${(gate.meanReturn * 100).toFixed(1)}%`);
    const hold = polymarket.holdCheck;
    if (hold) lines.push(`- Hold check (information only): ${hold.resolved}/${hold.needed} early exits resolved${hold.resolved ? `, exits ${money(hold.actualPnl)} vs held ${money(hold.holdPnl)}` : ''}, ${hold.pending} waiting · ${hold.verdict}`);
    lines.push('');
  }
  return lines.join('\n');
}

function main(argv = process.argv.slice(2)) {
  const dir = argv[0] || 'data';
  const at = argv.indexOf('--now');
  const now = at >= 0 ? Date.parse(argv[at + 1]) : Date.now();
  process.stdout.write(`${report({ exchange: readJson(path.join(dir, 'exchange-status.json')), polymarket: readJson(path.join(dir, 'status.json')), account: readJson(path.join(dir, 'account-public.json')), now })}\n`);
  return 0;
}

if (require.main === module) process.exitCode = main();
module.exports = { report, gatesOf };
