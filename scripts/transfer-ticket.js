#!/usr/bin/env node
'use strict';
// The wallet law, Article 2: a transfer between the owner's own accounts, as a TICKET.
// Metyu checks it and writes the steps; the owner approves it by its id and signs it in their own
// app. This script sends nothing, signs nothing and holds no key.
//
//   node scripts/transfer-ticket.js --from fomo --to hyperliquid --amount 50 --command "owner's words" [--account data/account-public.json]
//   node scripts/transfer-ticket.js --approve ticket.json --text "onaylıyorum T-20261203-ABC123"
const fs = require('fs');
const Law = require('../metyu-wallet-law.js');

function arg(argv, name) { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; }

function linkedFrom(account) {
  return { fomo: !!(account && account.linked && account.provider === 'solana'), hyperliquid: !!(account && account.perps && account.perps.linked) };
}

function render(ticket) {
  return [`# Transfer ticket ${ticket.id} (wallet law, Article 2)`, '',
    `${ticket.amount} ${ticket.asset}: ${Law.ACCOUNTS[ticket.from].label} → ${Law.ACCOUNTS[ticket.to].label}`,
    `Status: ${ticket.status} · signer: the owner · Metyu can sign: no · sent: ${ticket.sent}`, '',
    ...ticket.steps.map((step, i) => `${i + 1}. ${step}`)].join('\n');
}

function main(argv = process.argv.slice(2), { now = Date.now(), out = text => process.stdout.write(`${text}\n`) } = {}) {
  const at = arg(argv, 'now');
  const when = at ? Date.parse(at) : now;
  const approve = arg(argv, 'approve');
  if (approve) {
    const result = Law.approveTicket(JSON.parse(fs.readFileSync(approve, 'utf8')), { text: arg(argv, 'text') }, { now: when });
    out(result.ok ? `${render(result.ticket)}\n\nApproved. Now sign it yourself in your own app; Metyu confirms the arrival from the chain.` : `Not approved:\n${result.problems.map(p => `- ${p}`).join('\n')}`);
    return result.ok ? 0 : 1;
  }
  let account = null;
  try { account = JSON.parse(fs.readFileSync(arg(argv, 'account') || 'data/account-public.json', 'utf8')); } catch { account = null; }
  const result = Law.transferTicket({ from: arg(argv, 'from'), to: arg(argv, 'to'), asset: arg(argv, 'asset') || 'USDC', amount: arg(argv, 'amount'), command: { text: arg(argv, 'command') || '' } }, { linked: linkedFrom(account), now: when });
  if (!result.ok) { out(`No ticket:\n${result.problems.map(p => `- ${p}`).join('\n')}`); return 1; }
  const file = arg(argv, 'save');
  if (file) fs.writeFileSync(file, `${JSON.stringify(result.ticket, null, 2)}\n`);
  out(render(result.ticket));
  return 0;
}

if (require.main === module) process.exitCode = main();
module.exports = { main, linkedFrom, render };
