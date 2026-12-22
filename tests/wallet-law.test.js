// The wallet law (docs/WALLET-LAW.md): only the owner moves money; Metyu guards, links and prepares
// transfers between the owner's accounts, on the owner's command and approval, never signing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Law = require('../metyu-wallet-law.js');
const P = require('../scripts/preflight-live.js');
const V = require('../metyu-verify.js');
const T = require('../scripts/transfer-ticket.js');
const { assess } = require('../scripts/watchdog.js');
const { report } = require('../scripts/daily-report.js');

const NOW = Date.parse('2026-12-04T09:00:00Z');
const LINKED = { fomo: true, hyperliquid: true };
const COMMAND = { text: 'Fomo cüzdanından Hyperliquid hesabına 50 USDC aktar' };

test('wallet law: two articles, adopted by the owner, frozen', () => {
  assert.deepEqual(Law.WALLET_LAW.articles.map(a => a.id), ['owner-moves-money', 'steward-guards-links-transfers']);
  assert.ok(Object.isFrozen(Law.WALLET_LAW) && Object.isFrozen(Law.WALLET_LAW.articles[0]));
  assert.equal(Law.lawCheck({}).metyuCanMoveMoney, false);
});

test('Article 1: code that could move money fails the preflight (CI), the ledger types Metyu reads do not', () => {
  const run = text => P.codeChecks({ files: { 'x.js': text } }).find(c => c.id === 'wallet-law');
  for (const bad of [
    "const action = { type: 'withdraw3', destination, amount };",
    'post(exchange, { type: "usdSend", destination, amount })',
    "const a = { type: `spotSend`, token: 'USDC' };",
    "({ type: 'approveAgent', agentAddress })",
    "({ type : 'usdClassTransfer', amount, toPerp: true })",
    'tx.add(SystemProgram.transfer({ fromPubkey, toPubkey, lamports }))',
    'const ix = createTransferCheckedInstruction(src, mint, dst, owner, amount, 6);',
    'await wallet.sendTokens(to, amount)'
  ]) assert.equal(run(bad).ok, false, bad);
  for (const fine of [
    "case 'withdraw': net -= num(d.usdc); break;",
    "case 'internalTransfer': case 'subAccountTransfer': case 'send': {",
    "post('https://api.hyperliquid.xyz/info', { type: 'userNonFundingLedgerUpdates', user })",
    "const withdrawable = num(state.withdrawable);"
  ]) assert.equal(run(fine).ok, true, fine);
  assert.match(run('x\n{ type: "withdraw3" }').text, /WALLET LAW, Article 1: .*x\.js:2/);
  // And the repository itself is clean.
  const own = P.codeChecks().find(c => c.id === 'wallet-law');
  assert.ok(own.ok, own.text);
});

test('Article 2: a transfer ticket needs the owner\'s command and linked accounts, and is never sent', () => {
  const good = Law.transferTicket({ from: 'fomo', to: 'hyperliquid', amount: 50, command: COMMAND }, { linked: LINKED, now: NOW });
  assert.ok(good.ok, JSON.stringify(good.problems));
  const t = good.ticket;
  assert.match(t.id, /^T-20261204-[0-9A-F]{6}$/);
  assert.equal(t.sent, 0);
  assert.equal(t.metyuCanSign, false);
  assert.equal(t.signer, 'owner');
  assert.equal(t.status, 'awaiting-owner-approval');
  assert.equal(Date.parse(t.expiresAt) - NOW, Law.TICKET_TTL_MS);
  assert.match(t.steps.join(' '), /Perps section and tap Deposit/, 'Fomo holds both: the in-app deposit, never a send');
  assert.match(t.steps.join(' '), /Enter 50 USDC/);
  assert.ok(!/receiving address/.test(t.steps.join(' ')), 'no address to copy on the in-app route');
  assert.match(Law.transferTicket({ from: 'hyperliquid', to: 'fomo', amount: 20, command: COMMAND }, { linked: LINKED, now: NOW }).ticket.steps.join(' '), /move funds back to your wallet/);
  assert.equal(Law.transferTicket({ from: 'fomo', to: 'hyperliquid', amount: 50, command: COMMAND }, { linked: LINKED, now: NOW }).ticket.id, t.id, 'the id is deterministic');
  const no = (req, linked = LINKED) => { const r = Law.transferTicket(req, { linked, now: NOW }); assert.equal(r.ok, false); return r.problems.join(' | '); };
  assert.match(no({ from: 'fomo', to: 'hyperliquid', amount: 50 }), /no command from the owner/);
  assert.match(no({ from: 'fomo', to: 'hyperliquid', amount: 50, command: { text: '  ' } }), /no command from the owner/);
  assert.match(no({ from: 'fomo', to: 'fomo', amount: 50, command: COMMAND }), /same account/);
  assert.match(no({ from: 'fomo', to: 'some-exchange', amount: 50, command: COMMAND }), /unknown destination/);
  assert.match(no({ from: 'fomo', to: 'hyperliquid', amount: 50, command: COMMAND }, { fomo: true }), /Hyperliquid perps account is not linked/);
  assert.match(no({ from: 'fomo', to: 'hyperliquid', amount: -5, command: COMMAND }), /positive/);
  assert.match(no({ from: 'fomo', to: 'hyperliquid', amount: 'abc', command: COMMAND }), /positive/);
  assert.match(no({ from: 'fomo', to: 'hyperliquid', amount: 150, command: COMMAND }), /at most \$100/);
  assert.match(no({ from: 'fomo', to: 'hyperliquid', asset: 'SOL', amount: 5, command: COMMAND }), /not supported/);
  assert.ok(Law.transferTicket({ from: 'hyperliquid', to: 'fomo', amount: 500, command: COMMAND }, { linked: LINKED, now: NOW }).ok, 'money back to the treasury has no cap');
});

test('Article 2: the owner\'s approval must name the ticket exactly, before it expires', () => {
  const { ticket } = Law.transferTicket({ from: 'fomo', to: 'hyperliquid', amount: 50, command: COMMAND }, { linked: LINKED, now: NOW });
  const ok = Law.approveTicket(ticket, { text: `Onaylıyorum ${ticket.id}` }, { now: NOW + 3600000 });
  assert.ok(ok.ok, JSON.stringify(ok.problems));
  assert.match(ok.ticket.status, /^approved: the owner signs it/);
  assert.equal(ok.ticket.sent, 0, 'approved is still not sent: the owner signs');
  assert.match(Law.approveTicket(ticket, { text: 'onaylıyorum' }, { now: NOW }).problems[0], /must name this ticket exactly/);
  assert.match(Law.approveTicket(ticket, { text: 'onaylıyorum T-20261204-000000' }, { now: NOW }).problems[0], /exactly/);
  assert.match(Law.approveTicket(ticket, { text: `onaylıyorum ${ticket.id}` }, { now: NOW + Law.TICKET_TTL_MS + 1 }).problems.join(), /expired/);
});

test('the ticket script: steps from the published link state, approval by id, nothing sent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metyu-law-'));
  const account = path.join(dir, 'account-public.json');
  fs.writeFileSync(account, JSON.stringify({ linked: true, provider: 'solana', viewOnly: true, perps: { linked: true } }));
  const saved = path.join(dir, 'ticket.json');
  let text = '';
  const out = value => { text = value; };
  assert.equal(T.main(['--from', 'fomo', '--to', 'hyperliquid', '--amount', '25', '--command', COMMAND.text, '--account', account, '--save', saved, '--now', '2026-12-04T09:00:00Z'], { out }), 0);
  assert.match(text, /# Transfer ticket T-20261204-\w{6}/);
  assert.match(text, /25 USDC: Fomo wallet \(Solana\) → Hyperliquid perps account/);
  assert.match(text, /Metyu can sign: no · sent: 0/);
  assert.match(text, /Perps section and tap Deposit/);
  const id = JSON.parse(fs.readFileSync(saved, 'utf8')).id;
  assert.equal(T.main(['--approve', saved, '--text', `onaylıyorum ${id}`, '--now', '2026-12-04T10:00:00Z'], { out }), 0);
  assert.match(text, /Approved\. Now sign it yourself/);
  assert.equal(T.main(['--approve', saved, '--text', 'evet', '--now', '2026-12-04T10:00:00Z'], { out }), 1);
  assert.equal(T.main(['--from', 'fomo', '--to', 'hyperliquid', '--amount', '25', '--account', account], { out }), 1, 'no command, no ticket');
  assert.deepEqual(T.linkedFrom(null), { fomo: false, hyperliquid: false });
});

test('Article 1 watch: a withdrawal from the perps account alerts the owner for 24 h; only times are public', () => {
  const address = '0x' + 'cd'.repeat(20);
  const ledger = [
    { time: Date.parse('2026-12-01T08:00:00Z'), delta: { type: 'deposit', usdc: '100' } },
    { time: Date.parse('2026-12-04T07:30:00Z'), delta: { type: 'withdraw', usdc: '40', fee: '1' } }
  ];
  const result = V.verify({ address, state: { marginSummary: { accountValue: '59' }, assetPositions: [] }, spot: null, fills: [], funding: [], ledger });
  const pub = V.publicSummary(result, '2026-12-04T08:00:00Z');
  assert.equal(pub.lastWithdrawalAt, '2026-12-04T07:30:00.000Z');
  assert.equal(pub.lastDepositAt, '2026-12-01T08:00:00.000Z');
  assert.ok(!/\b(40|59|100)\b/.test(JSON.stringify(pub).replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '')), 'no amount in public');
  const account = { linked: true, provider: 'solana', viewOnly: true, verifiedAt: '2026-12-04T08:00:00Z', security: { approvals: 0 }, perps: { linked: true, positions: 0, agents: 0, chain: pub } };
  const problems = assess({ exchange: null, polymarket: null, account, now: NOW });
  assert.ok(problems.some(p => /WALLET LAW, Article 1: money left the Hyperliquid perps account at 2026-12-04 07:30 UTC/.test(p)), problems.join('\n'));
  assert.ok(!assess({ exchange: null, polymarket: null, account, now: NOW + 25 * 3600000 }).some(p => /WALLET LAW/.test(p)), 'closes by itself after 24 h');
  const daily = report({ exchange: null, polymarket: null, account, now: NOW });
  assert.match(daily, /\*\*Wallet law v1:\*\* ALERT \(see Health\): only the owner deposits and withdraws; Metyu cannot move money · last withdrawal 2026-12-04 07:30 UTC/);
  const quiet = report({ exchange: null, polymarket: null, account: { ...account, perps: { ...account.perps, agents: 1, chain: { ...pub, lastWithdrawalAt: null } } }, now: NOW });
  assert.match(quiet, /\*\*Wallet law v1:\*\* kept/);
  assert.match(quiet, /1 API agent\(s\) may trade for the perps account: approving one is the owner's act/);
});
