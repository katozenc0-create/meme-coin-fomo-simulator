# Real-money readiness: one page

*Status on 3 Dec 2026. Updated by the steward. The design is in `docs/LIVE-TRADING-ARCHITECTURE.md`. This page lists what is ready, what is missing, and what the decision day (Monday 7 Dec, 20:13 Istanbul) tests.*

## The rule that decides
Real money needs **both** of these:
- **6/6 conditions** on the board (`liveReadiness`);
- the owner's **separate, explicit approval** of the order adapter.

The owner's approval alone is not enough, and the evidence gate is never loosened (CLAUDE.md, hard rules). Until both hold, Metyu trades virtual money only and contains no order code.

## Where things stand
| # | Plan step | Status |
|---|---|---|
| 1 | Design | ✅ done |
| 2 | Legality where the owner lives | skipped by the owner (the owner's responsibility) |
| 3 | Host | ✅ **Railway** worker, phone-managed, every minute (since 1 Dec). The VPS and Droplet paths are retired. |
| 4 | Tickets, the orders that would be sent | ✅ computed, never sent (`sent: 0`) |
| 5 | Board panel for the tickets | ✅ |
| 6 | Expiring approval record | ✅ `METYU_LIVE_APPROVED`, valid until 27 Dec |
| 7 | A strategy passes the evidence gate, and 6/6 | ⏳ **waiting**: 4/6; 0 of 10 gates open |
| 8 | Dedicated Hyperliquid account (≤ $100), one trade-only agent | later (owner) |
| 9 | Order adapter: separate review, mock-exchange tests | later: needs 6/6 and the owner's separate approval |
| 10 | First real order at $25 | later |

**Built ahead, read-only:**
- **Chain verifier** (`metyu-verify.js`, §7). It runs on every sync of the owner's Fomo perps account. It returned **reconciled** on 3 Dec: 13 fills, 3 transfers, 0 from Metyu.
- **Money flow** (§6): the Fomo wallet (Solana) is the treasury, and only the owner moves funds.
- **Venue execution check:** each coin's costs come from measured Hyperliquid order books and funding.
- **Paper trading at Hyperliquid's own prices:** entries and marks use them.

## The two missing conditions
- **Trades:** the gate needs 30+ closed normal-book trades over 4+ different weeks. There are 6, all from one week in November.
- **Edge:** the gate needs a 95% interval of the mean R above zero. Today no strategy has one.
  - Best placed are emaCross4h (core 0.00R, satellite +0.04R) and satellite reversion (+0.11R on only 67 trades).
  - The learning book over 4 weeks: 136 trades, mean −0.04R, interval including zero.

**Earliest possible date.** A gate would have to open and then collect 30 trades over 4+ weeks, so 6/6 cannot come before mid-January 2027, even if a gate opened today.

## What the decision day tests (7 Dec)
It is a **readiness test**, not a first order:
1. `node scripts/preflight-live.js` on the published state: the code checks (including `wallet-law`) and the readiness items.
2. The chain verifier on the linked perps account: reconciled, partial or difference.
3. The six conditions one by one, the closest gate, and the forward test.
4. Railway health: last publish, account verification, `lastError`.
5. The shadow tickets: what would have been sent, with limits and expiry.

**If 6/6 holds**, the next step is 8: the owner opens the dedicated account. **If not**, the report says exactly what is missing and the earliest date.

## Owner decisions on record (from the conversations)
- **Virtual money only**, until 6/6 and a separate approval. Leveraged real trading now was declined (25 Nov).
- **Venue:** Hyperliquid perps, chosen by Claude on the owner's delegation (26 Nov). Polymarket is parked; Fomo is a read-only wallet and data view.
- **No manual order entry.** Stage 1 is supervised automation with a trade-only, expiring agent key (25 Nov).
- **Evidence window:** stays at about 2 years. Tested at 4 years on 27 Nov, then reverted.
- **Exits:** a fixed $20 take-profit was tested and rejected; the strategies' exits stay (30 Nov).
- **Main wallet:** Fomo (Solana). Every deposit and withdrawal is done by hand by the owner (28 Nov).
- **Chain verification:** required before any real order (28 Nov). Built on 3 Dec.
- **Phone only:** no computer and no terminal. The host is Railway, managed from the browser (1 Dec).
- **Approval record:** given on 27 Nov, valid until 27 Dec.
- **Decision day:** moved to Monday 7 Dec, 20:13 Istanbul (3 Dec).
- **Wallet law (3 Dec):** only the owner deposits and withdraws. Metyu guards the wallets, links the accounts read-only and prepares transfer tickets, only on the owner's command and approval; the owner signs (`docs/WALLET-LAW.md`). The same evening the owner chose to move money between their own accounts by hand, without tickets.
- **Keep collecting evidence (7 and 14 Dec):** after both weekly reviews, the owner chose to stay on virtual money. On 14 Dec the owner asked whether they could loosen their own rule. The answer: yes, by an explicit decision of their own. Three options were set out: (1) keep the rules; (2) a separately approved real-money pilot at fixed LIVE_LIMITS, with the evidence gate unchanged and no larger limits until a gate opens; (3) loosen the gate (advised against). The owner chose to keep collecting evidence until they approve, and to consult again in mid-January (15 Jan 2027, 20:13 Istanbul). The approval record may lapse on 27 Dec; the owner renews it when they decide.
- **Override code merged, not switched on (22–23 Dec):** the owner merged PR #100 (`METYU_OWNER_OVERRIDE`) on 22 Dec, and on 23 Dec said it was to keep the infrastructure ready, not to start real money. The variable is not set, so the board stays at 4/6 and virtual money continues. Even when set, it mirrors only gated-book entries (0 of 18 gates open today), and there is still no account, agent key or order adapter. The mid-January consultation stands.
