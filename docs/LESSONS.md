# Lessons: incidents we lived, and the code that keeps them from coming back

Each entry records:
- what happened, with numbers;
- the root cause;
- the fix;
- the test that replays the real incident, so a later change cannot bring it back unnoticed.

The evidence gate still decides about strategies. A lesson here fixes mechanics, not edge.

## 1. 3 Dec 2026: profits given back to zero

**What happened.** On 3 Dec 2026 at 12:00 UTC, five shorts were well in profit. A rally between 12:00 and 14:31 closed all of them at about zero:

| Trade | Peak profit at 12:00 | Best close | Closed |
|---|---|---|---|
| PEPE (emaCross4h) | +$32 | +1.16R | +$5 (+0.21R) |
| ADA (emaCross4h) | +$25 | +0.90R | +$5 (+0.18R) |
| INJ (trend) | +$24 | +0.73R | −$1.5 (−0.06R) |
| SOL (emaCross4h) | +$20 | +0.69R | −$0.4 (−0.01R) |
| UNI (emaCross4h) | +$18 | +0.62R | −$0.8 (−0.03R) |

The owner saw them in profit at night and at about zero the next day.

**Root cause.**
1. The ATR trail moved the stop to the entry price at +1.5 ATR and then trailed 2.5 ATR behind the best close. Until a trade gained more than 2.5 ATR, its stop stayed at the entry price. A profit of 0.6–1.2R could be given back entirely.
2. All five positions were shorts, in the same market, so one rally hit them together.

**Fix.** The profit lock, `RULES.profitLock` in `metyu-exchange.js`. On a best close of:
- +0.5R, the stop goes to +0.1R;
- +0.75R, to +0.25R;
- +1R, to +0.5R.

The ATR trail still runs on top of it. The first version had only the 0.75R and 1R steps. Replaying this incident showed that three of the five trades peaked just below 0.75R on closes, so the 0.5R step was added.

On the 2-year training window, the lock changed the mean by −0.001R (two steps) and then +0.013R (three steps), so it is neutral or slightly better. It holds the profit without costing expectation. Details are in `research/README.md`.

**Test.** `tests/exchange.test.js`, "lesson 3 Dec 2026". It replays the real 5-minute Coinbase bars of the five trades (`tests/fixtures/incident-2026-12-03.json`) and checks two things:
- each trade now exits at or above its lock level;
- each exit is better than what actually happened.

**Still open.** The concentration of positions on one side.
- The side-risk cap held, because five learning trades risk about 1.3% of equity.
- The day still showed how correlated same-side positions move together.
- The market-mood filter (no shorts in extreme fear, `emaCross4hMood`) and the Bitcoin-range filter (`trend4hCalm`) address the entries that took these trades.
- A tighter same-side limit is a risk rule. It needs evidence it helps, not just a single day.
