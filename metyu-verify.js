'use strict';
/**
 * Chain verification, READ-ONLY (docs/LIVE-TRADING-ARCHITECTURE.md §7): Metyu's record must equal
 * Hyperliquid's own records. Built before any real order exists, so that on the first real-money
 * day the check is already proven on the owner's linked perps account.
 *
 * It reads public /info endpoints only (never /exchange, never a key):
 *   clearinghouseState, spotClearinghouseState   what the account holds now
 *   userFills                                    every fill: coin, side, size, price, fee, closed P&L
 *   userFunding                                  every funding payment
 *   userNonFundingLedgerUpdates                  deposits, withdrawals, transfers
 * and checks the money identity
 *   account value = net deposits + realized P&L - fees + funding + unrealized P&L
 * (perp and spot USDC together, so moves between the two cancel), and which fills came from Metyu.
 * Until the order adapter exists (step 9) Metyu has sent no order, so every fill is the owner's own:
 * the mode is "observe". The amounts stay sealed; publicly only the status and counts.
 */
const FILLS_CAP = 2000;          // Hyperliquid returns at most the 2000 most recent fills
const PAGE = 500;                // funding and ledger answers come in pages of up to 500
const TOLERANCE_USD = 0.01;      // the identity must hold to the cent

const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);

/** All pages of a time-ordered /info answer, from `startTime` on (at most `maxPages`). */
async function pages(info, body, { startTime = 0, maxPages = 20 } = {}) {
  const out = [];
  let from = startTime;
  for (let page = 0; page < maxPages; page += 1) {
    const rows = await info({ ...body, startTime: from });
    if (!Array.isArray(rows) || !rows.length) return { rows: out, complete: true };
    out.push(...rows);
    if (rows.length < PAGE) return { rows: out, complete: true };
    from = Math.max(...rows.map(r => num(r.time))) + 1;
  }
  return { rows: out, complete: false };
}

/**
 * Net USDC that came into the account from outside (+) or left it (-), from the non-funding ledger.
 * Moves between the account's own perp and spot sides cancel and are ignored. Types it does not know
 * are counted, and make the result "partial" rather than guessed.
 */
function externalFlows(ledger, address) {
  const me = String(address).toLowerCase();
  let net = 0; let deposits = 0; let withdrawals = 0; const unknown = [];
  // The newest time money came in and went out (the wallet law: only the owner withdraws).
  let lastIn = 0; let lastOut = 0;
  const seen = (row, incoming) => { const t = num(row.time); if (incoming) lastIn = Math.max(lastIn, t); else lastOut = Math.max(lastOut, t); };
  for (const row of ledger) {
    const d = row && row.delta;
    if (!d || typeof d.type !== 'string') continue;
    switch (d.type) {
      case 'deposit': net += num(d.usdc); deposits += 1; seen(row, true); break;
      case 'withdraw': net -= num(d.usdc) + num(d.fee); withdrawals += 1; seen(row, false); break;
      case 'accountClassTransfer': break;                            // perp <-> spot inside the account
      case 'internalTransfer': case 'subAccountTransfer': case 'send': {
        const incoming = String(d.destination || '').toLowerCase() === me;
        const amount = num(d.usdc !== undefined ? d.usdc : d.amount) + (incoming ? 0 : num(d.fee));
        net += incoming ? amount : -amount;
        incoming ? deposits += 1 : withdrawals += 1;
        seen(row, incoming);
        break;
      }
      default: unknown.push(d.type);
    }
  }
  return { net, deposits, withdrawals, unknown, lastIn, lastOut };
}

/**
 * The verification, from the raw /info answers (pure: tested with recorded answers).
 * `metyuOrders` are the client order ids Metyu sent (none before step 9).
 */
function verify({ address, state, spot, fills, fillsComplete = true, funding, fundingComplete = true, ledger, ledgerComplete = true, metyuOrders = [] }) {
  const flows = externalFlows(ledger || [], address);
  const realized = (fills || []).reduce((sum, f) => sum + num(f.closedPnl), 0);
  const fees = (fills || []).reduce((sum, f) => sum + num(f.fee), 0);
  const fundingUsd = (funding || []).reduce((sum, f) => sum + num(f.delta && f.delta.usdc), 0);
  const positions = (state && state.assetPositions || []).map(p => p && p.position).filter(Boolean);
  const unrealized = positions.reduce((sum, p) => sum + num(p.unrealizedPnl), 0);
  const spotBalances = spot && Array.isArray(spot.balances) ? spot.balances : [];
  const spotUsdc = spotBalances.filter(b => b.coin === 'USDC').reduce((sum, b) => sum + num(b.total), 0);
  const otherSpot = spotBalances.filter(b => b.coin !== 'USDC' && num(b.total) > 0).length;
  const accountValue = num(state && state.marginSummary && state.marginSummary.accountValue) + spotUsdc;
  const expected = flows.net + realized - fees + fundingUsd + unrealized;
  const difference = accountValue - expected;
  const ids = new Set(metyuOrders.map(String));
  const fromMetyu = (fills || []).filter(f => f.cloid && ids.has(String(f.cloid))).length;
  const reasons = [];
  if (!fillsComplete || (fills || []).length >= FILLS_CAP) reasons.push('fill history longer than Hyperliquid returns');
  if (!fundingComplete || !ledgerComplete) reasons.push('funding or ledger history cut off');
  if (flows.unknown.length) reasons.push(`unclassified ledger entries: ${[...new Set(flows.unknown)].join(', ')}`);
  if (otherSpot) reasons.push(`${otherSpot} non-USDC spot balance(s), not priced here`);
  const status = reasons.length ? 'partial' : Math.abs(difference) <= TOLERANCE_USD ? 'reconciled' : 'difference';
  return {
    status, mode: metyuOrders.length ? 'enforce' : 'observe', reasons,
    counts: { fills: (fills || []).length, fromMetyu, notFromMetyu: (fills || []).length - fromMetyu, deposits: flows.deposits, withdrawals: flows.withdrawals, funding: (funding || []).length },
    // Times, not amounts: the watchdog alerts the owner after any withdrawal (wallet law, Article 1).
    lastDepositAt: flows.lastIn ? new Date(flows.lastIn).toISOString() : null,
    lastWithdrawalAt: flows.lastOut ? new Date(flows.lastOut).toISOString() : null,
    // Sealed only (amounts): the identity's terms.
    amounts: { accountValue, netDeposits: flows.net, realized, fees, funding: fundingUsd, unrealized, expected, difference }
  };
}

/** Reads the four answers for `address` and verifies. `info(body)` POSTs to Hyperliquid /info. */
async function chainCheck(info, address, { metyuOrders = [] } = {}) {
  const user = address;
  const ask = body => info({ ...body, user });
  const state = await ask({ type: 'clearinghouseState' });
  let spot = null;
  try { spot = await ask({ type: 'spotClearinghouseState' }); } catch (error) { spot = null; }
  const fills = await ask({ type: 'userFills' });
  const funding = await pages(ask, { type: 'userFunding' });
  const ledger = await pages(ask, { type: 'userNonFundingLedgerUpdates' });
  return verify({ address, state, spot, fills: Array.isArray(fills) ? fills : [], funding: funding.rows, fundingComplete: funding.complete, ledger: ledger.rows, ledgerComplete: ledger.complete, metyuOrders });
}

/** What may be published: the status, counts and times, never an amount or an address. */
function publicSummary(result, checkedAt) {
  return { status: result.status, mode: result.mode, fills: result.counts.fills, fromMetyu: result.counts.fromMetyu, transfers: result.counts.deposits + result.counts.withdrawals, lastDepositAt: result.lastDepositAt || null, lastWithdrawalAt: result.lastWithdrawalAt || null, reasons: result.reasons.map(r => r.replace(/[0-9a-fx]{40,}/gi, '')), checkedAt };
}

module.exports = { FILLS_CAP, TOLERANCE_USD, externalFlows, verify, chainCheck, publicSummary, pages };
