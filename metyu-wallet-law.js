'use strict';
/**
 * The wallet law (docs/WALLET-LAW.md), adopted by the owner on 3 Dec 2026.
 *
 *   Article 1. Deposits and withdrawals: the owner is the only one who may make them.
 *   Article 2. Wallet security, links between the owner's accounts and transfers from one to the
 *              other: Metyu's job (Claude, the steward), only on the owner's command and with the
 *              owner's approval.
 *
 * How the code keeps it:
 *  - Metyu holds no key that can move money and has no code that could: the preflight's
 *    `wallet-law` check fails CI the moment a withdrawal, transfer, send or agent-approval action
 *    appears in a source file (MOVE_PATTERNS below).
 *  - A transfer between the owner's accounts is a TICKET: Metyu checks it and writes the exact steps;
 *    it becomes valid only with the owner's command and the owner's approval of that ticket, and the
 *    owner then signs it in their own wallet app. Metyu never signs and never sends (`sent: 0`).
 *  - Security is watched read-only: view-only links, open token approvals, API agents, and every
 *    withdrawal on the linked perps account (the watchdog alerts the owner's phone).
 */
const crypto = require('crypto');

const WALLET_LAW = Object.freeze({
  version: 1,
  adopted: '2026-12-03',
  articles: Object.freeze([
    Object.freeze({ id: 'owner-moves-money', title: 'Deposits and withdrawals: the owner only',
      text: 'Only the owner deposits money into or withdraws money from any wallet or account. Metyu holds no key that can move money and contains no code that could.' }),
    Object.freeze({ id: 'steward-guards-links-transfers', title: 'Security, account links and transfers: Metyu, on the owner\'s command and approval',
      text: 'Metyu keeps the wallets safe, links the owner\'s accounts read-only and prepares transfers between them. A transfer happens only on the owner\'s command, after the owner approves its ticket, and the owner signs it.' })
  ])
});

/** The owner's accounts Metyu may link (read-only) and route a transfer ticket between. */
const ACCOUNTS = Object.freeze({
  fomo: Object.freeze({ label: 'Fomo wallet (Solana)', network: 'Solana' }),
  hyperliquid: Object.freeze({ label: 'Hyperliquid perps account', network: 'Hyperliquid' })
});
const ASSETS = Object.freeze(['USDC']);
// How the owner moves money between two accounts. Fomo holds the Solana wallet AND the Hyperliquid
// perps account under one login, so a send from one to the other is refused ("same account", the
// owner, 3 Dec 2026); the app's own Perps → Deposit moves it instead.
const ROUTES = Object.freeze({
  'fomo>hyperliquid': Object.freeze({ inApp: true, steps: Object.freeze([
    'Open the Fomo app yourself, on your own phone. Metyu cannot open it.',
    'Go to the Perps section and tap Deposit. Do not use Send: Fomo refuses a send to your own account.',
    'Enter {amount} {asset}, check the amount and any fee on the confirmation screen, then confirm it yourself.'
  ]) }),
  'hyperliquid>fomo': Object.freeze({ inApp: true, steps: Object.freeze([
    'Open the Fomo app yourself, on your own phone. Metyu cannot open it.',
    'Go to the Perps section and use its own option to move funds back to your wallet (often called Withdraw). Do not use Send.',
    'Enter {amount} {asset}, check the amount and any fee on the confirmation screen, then confirm it yourself.'
  ]) })
});
// Real-money plan step 8: the dedicated Hyperliquid account holds at most $100 (LIVE_LIMITS.maxOpenUsd).
const HYPERLIQUID_CAP_USD = 100;
const TICKET_TTL_MS = 24 * 3600000;

/**
 * Code that would move money. None may exist in Metyu (Article 1); `scripts/preflight-live.js`
 * runs these on every source file. The ledger types the chain verifier READS (case 'withdraw' etc.)
 * are not actions and do not match.
 */
const MOVE_PATTERNS = Object.freeze([
  // Hyperliquid /exchange action types that move funds or hand out trading rights.
  /type\s*:\s*['"`](withdraw3|usdSend|spotSend|sendAsset|usdClassTransfer|subAccountTransfer|subAccountSpotTransfer|vaultTransfer|cDeposit|cWithdraw|approveAgent|approveBuilderFee)['"`]/,
  // Solana transfers.
  /\bSystemProgram\s*\.\s*transfer\b/, /\bcreateTransferInstruction\b/, /\bcreateTransferCheckedInstruction\b/,
  // Generic wallet and exchange calls.
  /\.\s*(sendTokens|transferFunds|withdrawFunds|requestWithdrawal)\s*\(/
]);

const round2 = value => Math.round(value * 100) / 100;
const dayOf = ms => new Date(ms).toISOString().slice(0, 10);

/**
 * A transfer ticket between two of the owner's accounts: checked, with the steps, never sent.
 * `command` is the owner's request ({ text, at }); `linked` says which accounts are linked
 * (read-only). Returns { ok: false, problems } or { ok: true, ticket }.
 */
function transferTicket({ from, to, asset = 'USDC', amount, command } = {}, { linked = {}, now = Date.now() } = {}) {
  const problems = [];
  const value = Number(amount);
  if (!ACCOUNTS[from]) problems.push(`unknown source account "${from}" (known: ${Object.keys(ACCOUNTS).join(', ')})`);
  if (!ACCOUNTS[to]) problems.push(`unknown destination account "${to}" (known: ${Object.keys(ACCOUNTS).join(', ')})`);
  if (from && from === to) problems.push('source and destination are the same account');
  for (const id of [from, to]) if (ACCOUNTS[id] && !linked[id]) problems.push(`${ACCOUNTS[id].label} is not linked: only the owner's own linked accounts may be routed`);
  if (!ASSETS.includes(asset)) problems.push(`asset ${asset} is not supported (only ${ASSETS.join(', ')})`);
  if (!(Number.isFinite(value) && value > 0)) problems.push('the amount must be a positive number');
  if (to === 'hyperliquid' && value > HYPERLIQUID_CAP_USD) problems.push(`the dedicated Hyperliquid account holds at most $${HYPERLIQUID_CAP_USD} (real-money plan, step 8)`);
  if (!command || typeof command.text !== 'string' || !command.text.trim()) problems.push('no command from the owner: a ticket is only made on the owner\'s command (Article 2)');
  if (problems.length) return { ok: false, problems };
  const fields = { from, to, asset, amount: round2(value), command: command.text.trim().slice(0, 200), createdAt: new Date(now).toISOString() };
  const id = `T-${dayOf(now).replace(/-/g, '')}-${crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 6).toUpperCase()}`;
  const src = ACCOUNTS[from]; const dst = ACCOUNTS[to];
  return {
    ok: true,
    ticket: {
      id, ...fields, law: WALLET_LAW.version, expiresAt: new Date(now + TICKET_TTL_MS).toISOString(),
      status: 'awaiting-owner-approval', signer: 'owner', metyuCanSign: false, sent: 0,
      steps: [
        `Approve this ticket by writing: "onaylıyorum ${id}" (valid until ${new Date(now + TICKET_TTL_MS).toISOString().slice(0, 16).replace('T', ' ')} UTC).`,
        ...(ROUTES[`${from}>${to}`] ? ROUTES[`${from}>${to}`].steps.map(step => step.replace('{amount}', fields.amount).replace('{asset}', asset)) : [
          `Open ${src.label} yourself, on your own phone. Metyu cannot open it.`,
          `Send ${fields.amount} ${asset} to your ${dst.label}. Check that the receiving address is the one you linked to Metyu; copy it from your own app, never from a message or a web page.`,
          `Check the network (${src.network} → ${dst.network}) and the fee on the confirmation screen, then sign it yourself.`
        ]),
        'Metyu confirms the arrival read-only from the chain on its next account sync.'
      ]
    }
  };
}

/** The owner's approval of a ticket: the exact id, before it expires. The owner still signs. */
function approveTicket(ticket, approval, { now = Date.now() } = {}) {
  const problems = [];
  const text = approval && typeof approval.text === 'string' ? approval.text.trim().toLowerCase() : '';
  if (!ticket || !ticket.id) problems.push('no ticket');
  else {
    if (text !== `onaylıyorum ${ticket.id.toLowerCase()}` && text !== `approve ${ticket.id.toLowerCase()}`) problems.push(`the approval must name this ticket exactly: "onaylıyorum ${ticket.id}"`);
    if (now > Date.parse(ticket.expiresAt)) problems.push('the ticket has expired: ask for a new one');
    if (now < Date.parse(ticket.createdAt)) problems.push('the approval is older than the ticket');
  }
  if (problems.length) return { ok: false, problems };
  return { ok: true, ticket: { ...ticket, status: 'approved: the owner signs it in their own app', approvedAt: new Date(now).toISOString(), sent: 0 } };
}

/**
 * The law as the daily report and the watchdog read it: which articles hold on the published
 * account state. `codeClean` is the preflight's wallet-law check.
 */
function lawCheck({ account = null, codeClean = true, now = Date.now(), withdrawalAlertHours = 24 } = {}) {
  const alerts = [];
  const notes = [];
  if (!codeClean) alerts.push('WALLET LAW, Article 1: code that could move money appeared in Metyu. Nothing may be deployed until it is removed.');
  if (account && account.linked && account.viewOnly === false) alerts.push('WALLET LAW, Article 1: a linked account is NOT read-only.');
  const perps = account && account.perps;
  const chain = perps && perps.chain;
  const last = chain && chain.lastWithdrawalAt ? Date.parse(chain.lastWithdrawalAt) : NaN;
  if (Number.isFinite(last) && now - last < withdrawalAlertHours * 3600000) {
    alerts.push(`WALLET LAW, Article 1: money left the Hyperliquid perps account at ${new Date(last).toISOString().slice(0, 16).replace('T', ' ')} UTC. Only the owner withdraws: if it was you, nothing to do (this closes by itself after ${withdrawalAlertHours} h); if not, move the remaining funds out and revoke every API agent now.`);
  }
  if (perps && perps.agents > 0) notes.push(`${perps.agents} API agent(s) may trade for the perps account: approving one is the owner's act (Article 2); check it is yours.`);
  if (account && account.security && account.security.approvals > 0) notes.push(`${account.security.approvals} open token approval(s) on the wallet: revoke them.`);
  return { version: WALLET_LAW.version, ok: !alerts.length, alerts, notes, metyuCanMoveMoney: false };
}

module.exports = { WALLET_LAW, ACCOUNTS, ASSETS, ROUTES, HYPERLIQUID_CAP_USD, TICKET_TTL_MS, MOVE_PATTERNS, transferTicket, approveTicket, lawCheck };
