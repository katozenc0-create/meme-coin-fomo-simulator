# Does Metyu have an edge on Polymarket?

This folder holds the research behind Metyu's **evidence gate**. It uses virtual money only and reads Polymarket's public APIs only.

```bash
python research/collect.py data/dataset.json 6000 [SHIFT_DAYS] [EVENTS_PER_WINDOW]   # ≈20–30 min
node research/evaluate.js data/dataset.json    # walk-forward, same code as the Prediction lab
```

`data/` is git-ignored.

## Answer

**No.** After fixing every leak found so far, and with Polymarket's real fee schedule, a pre-registered replication on four new samples failed (see below). Earlier, two independent multi-month samples gave **no evidence of an edge** after costs. They span about 19 and 29 months. On those samples Metyu makes almost no trades, and its evidence gate stays closed for every model, horizon and spread tried.

What is real is small. A recalibrated forecast is slightly better calibrated than the crowd: its Brier score improves by about 0.003–0.004, and not every test shows it. That is far too little to pay the spread and fees.

## Method

| Choice | Why |
|---|---|
| Whole **events** per window of scheduled end dates: 5 events per day, one day every six days, going back from yesterday | Taking "the first N markets" of a window can keep an event's losers and drop its winner, which biases the sample toward NO. Big events hold dozens of markets, so 5 events per window spreads 6,000 markets over many months (19–29 months in the samples below). |
| Samples: the YES price 1, 3, 7, 14 and 30 days before the **scheduled** end (`endDate`), dropped if the market had already closed | `closedTime` leaks the outcome: "by <date>" markets close early once the event happens. |
| Prices at ≤1¢ or ≥99¢ are skipped | These markets are effectively resolved. |
| Each event carries a total weight of 1 | Candidates of an event, and horizons of one market, share an outcome. |
| Walk-forward over 6 time blocks. Each block trains only on events that had **actually resolved** (`closedTime`) before the block's **earliest decision** (each sample's end minus its horizon) | A test trade is placed up to 30 days before its market ends. Training on events that resolved after it, including date ladders and late or disputed resolutions, uses outcomes unknown at trade time. |
| Trades go through Metyu's own `advise()`, at most one per event, and pay half the spread plus the taker fee | The fee per share is `rate × (p × (1 − p))^exponent` from the market's Gamma `feeSchedule` (rate 0.03–0.07, exponent 1). `takerBaseFee` is 1000 on every fee-enabled market and is not the rate. |
| Gate: the 95% bootstrap interval of the per-$1 return must be above 0, with at least 30 trades | |

## Results with the corrected method

| Sample | Markets / events (span) | Best 2¢ result | Gate |
|---|---|---|---|
| Sample A: `collect.py 6000 0 5` | 4,542 / 478 (Apr 2025 – Nov 2026) | no trades at any horizon or model | closed |
| Sample B: `collect.py 6000 3 5` | 4,617 / 716 (Jun 2024 – Nov 2026) | 4 trades at most | closed |
| Old discovery sample, re-evaluated | 5,998 / 1,265 | calibration, 7 d: 1 trade (was 330); at most 3 trades anywhere | closed |
| Old replication sample, re-evaluated | 5,999 / 1,309 | calibration, 7 d: 1 trade; at most 2 anywhere | closed |

### Re-run with the correct fee (November 2026)

Until November 2026 the fee was modelled as `takerBaseFee / 10,000 × min(p, 1 − p)`, i.e. 10%, which overstated costs 2–4×. Two fresh samples were collected with each market's `feeSchedule` and evaluated three ways on the same data (calibration model, 2¢ spread):

| Sample | Markets / events | Fee model | 1 d | 7 d | 30 d |
|---|---|---|---|---|---|
| A: `collect.py 6000 0 5` | 4,465 / 699 | old 10% × min(p, 1−p) | 56 trades, −7.9% | 69, +8.3% [−9.9%, +26.7%] | 30, +11.2% |
| | | **correct `feeSchedule`** | 62, −2.1% | **85, +14.1% [−2.1%, +29.8%]** | 45, +14.5% [−7.6%, +35.9%] |
| | | no fee (not real) | 92, +3.5% | 116, +18.2% [+5.6%, +30.8%] | 77, +20.8% |
| B: `collect.py 6000 3 5` | 4,333 / 524 | any, even no fee | 0 trades | 0 | 0 |

With the correct fee the gate is still **closed** everywhere. Sample A comes close at 7 days, but the interval still includes a loss, and the independent Sample B produces no trades at all, so the near-miss does not replicate. The rich model is closed on both samples (Sample A: 24 trades at 7 d, −17.5%).

### Pre-registered replication (November 2026)

Sample A's 7-day near-miss was tested on four new independent samples, with the hypothesis fixed **before** looking at them: calibration model, 7-day horizon, 2¢ spread, real `feeSchedule` fees; success = gate open (95% interval above 0, at least 30 trades).

| Sample | Markets / events (span) | Trades | Mean per $1 | 95% interval | Gate |
|---|---|---|---|---|---|
| `collect.py 6000 1 5` | 4,519 / 422 (Mar 2025 – Dec 2026) | 1 | — | — | closed |
| `collect.py 6000 2 5` | 4,394 / 480 (Dec 2024 – Nov 2026) | 0 | — | — | closed |
| `collect.py 6000 4 5` | 4,617 / 813 (Nov 2023 – Nov 2026) | 102 | +5.9% | [−4.8%, +15.3%] | closed |
| `collect.py 6000 5 5` | 4,470 / 424 (Apr 2025 – Dec 2026) | 0 | — | — | closed |
| The four pooled | 17,997 / 2,138 | 0 | — | — | closed |
| All six pooled, incl. A (biased upward: A is where the idea came from) | 26,795 / 3,361 | 588 | +4.4% | [−0.8%, +9.6%] | closed |

**The replication failed.** Even with the corrected fees there is no reliable edge, and Metyu correctly keeps the gate closed.

Brier scores of the earlier samples, crowd → model (calibration / rich): Sample A 0.1642 → 0.1614 / 0.1606, Sample B 0.1524 → 0.1498 / 0.1491. At a 4¢ spread there are no trades anywhere.

## Crypto: the strategy lab (26 Nov 2026): one new learning candidate

**Why.** The owner asked to diversify the strategy research.

**How.** `research/strategy-lab.js` runs 5 families that differ from today's strategies, 20 variants in all, on the 2018–2024 episodes only. Every variant is judged against a promotion rule written down before the run: 30+ trades, a mean above +0.05R, and a positive mean in 3+ of the 4 kinds of market.

| Family (best variant) | Crash | Bear | Bull | Range | All | Lab |
|---|---|---|---|---|---|---|
| Channel breakout 4h (55 bars) | +0.76R | +0.81R | +0.17R | +0.06R | +0.35R (313) | promoted |
| EMA 20/50 cross 4h | +0.74R | +0.43R | +0.20R | +0.05R | +0.27R (114) | promoted |
| Volatility squeeze 4h | — | — | +0.59R | −0.51R | +0.30R (44, too few in 2 kinds) | no |
| Deep pullback in trend (RSI-2) | | | | | −0.07R … −0.15R | no |
| Exhaustion fade | | | | | −0.27R … −0.58R | no |

Daily-bar variants could not be measured: the episodes carry 40 days of warm-up, and daily bars need 210.

**Judged on the training window** (gate, ~2 years):

| Candidate | Core | Satellite | Decision |
|---|---|---|---|
| Channel breakout 4h | −0.109R (628 trades) | −0.125R (560) | **dropped**: it did not replicate |
| EMA 20/50 cross 4h | −0.013R (279) | +0.032R (253) | **kept as a learning candidate**: undecided, its own gate stays closed |

No gate opened. The EMA cross is the first new family that holds near zero on the training window instead of losing. As the owner asked for diversity and experience, it trades the learning book (0.25% risk) and builds its own forward evidence. The gate's family grows to 5 × 2 = 10, so its correction is a little stricter for every strategy (99.5% instead of 99.4%).

## Crypto: exits and profit-taking (26 Nov 2026, rejected)

**Why.** The owner asked to teach the agents better profit-taking and exits.

**Formed on the episodes** (`research/exit-study.js`). The same entries as today's trend, breakout and trend4h strategies, with seven exit rules, on the 2018–2024 episodes only:

| Exit rule | Crash | Bear | Bull | Range | All |
|---|---|---|---|---|---|
| current (target, break-even at 1.5 ATR, 2.5 ATR trail, 72 h) | +0.34R | +0.30R | +0.02R | −0.20R | +0.070R |
| **no target, let the winner run** | +0.51R | +0.30R | +0.07R | −0.18R | **+0.127R** |
| no trail | +0.40R | +0.39R | +0.03R | −0.21R | +0.094R |
| half at 1R | +0.27R | +0.25R | −0.01R | −0.19R | +0.042R |
| tight trail (1.5 ATR) | +0.27R | +0.27R | 0.00R | −0.20R | +0.048R |
| break-even at 1 ATR | +0.26R | +0.25R | 0.00R | −0.19R | +0.044R |
| time stop 24 h | +0.24R | +0.29R | 0.00R | −0.21R | +0.039R |

On the episodes, taking profit earlier always hurt. Letting winners run was better or equal in every kind of market.

**A fixed $20 take-profit (owner's idea, 30 Nov 2026): rejected.** The learning book risks about $26 per trade, so $20 is about 0.75R. The study was rerun on the same episodes and entries, with today's trained parameters:

| Exit rule | Crash | Bear | Bull | Range | All |
|---|---|---|---|---|---|
| current | +0.33R | +0.29R | +0.01R | −0.21R | +0.062R (1,872 trades) |
| take all at 0.75R (~$20) | +0.17R | +0.13R | −0.04R | −0.15R | **+0.002R** (2,257) |
| take all at 1R (~$26) | +0.20R | +0.16R | −0.03R | −0.18R | +0.010R (2,090) |

- A $20 cap removes almost all of the edge. It halves the crash and bear results, where the strategies earn, and helps only a little in range markets, where they lose anyway.
- In the live record, the last 100 closed trades total −$97. The 20 trades that closed above $20 brought +$699. Capping them at $20 would have cost about $300.
- The strategies' targets, break-even stop and trailing stop stay as they are.

**Judged on the training window** (the gate, last ~2 years, letting winners run on trend, breakout and trend4h):

| Strategy | Current | Let it run |
|---|---|---|
| core trend | −0.085R | −0.085R |
| core breakout | −0.106R | −0.117R |
| core trend4h | −0.065R | −0.021R |
| satellite trend | −0.056R | −0.095R (95% interval below zero: no longer learnable) |
| satellite breakout | −0.104R | −0.125R |
| satellite trend4h | +0.015R | +0.026R |

**Verdict.** It did not replicate: two strategies improved, four got worse, and no gate opened. It would also have taken satellite trend out of the learning book, so the agents would gain less experience. The engine keeps its current exits.

The lesson is the same as for the market-aligned breakout. An exit rule that looks clearly better on one set of years is a new hypothesis, and on the next set it was not.

## Crypto: range-market strategies (26 Nov 2026, none formed)

**Why.** The history test showed that the strategies earn in crashes and bear markets and lose in flat ranges. The owner asked to speed up the evidence. The only honest way is a strategy with a real edge where the current ones lose.

**How.** Hypotheses were formed only on the 2018–2024 episodes (`research/range-hypotheses.js`), never on the training window. All costs were included, with next-bar entry, as in `backtest`. Each was tried with and without a trailing stop.

| Hypothesis | Best variant on the episodes | Range episodes | All episodes |
|---|---|---|---|
| Failed breakout, faded to the middle of the range (1h) | stop 1 ATR, no trail | −0.27R (34) | −0.18R (243) |
| Failed breakout (4h) | stop 1 ATR, no trail | +0.23R (7) | −0.08R (39) |
| Range reversion (1h, Bollinger + RSI) | stop 2.5 ATR, no trail | −0.41R (33) | −0.19R (155) |
| Range reversion (4h) | stop 2.5 ATR, no trail | −0.04R (10) | −0.04R (38) |

**Verdict.** No hypothesis earned across the episodes. The only positive cell (4h failed breakout in ranges, +0.23R) rests on 7 trades. None was sent to the evidence gate: a hypothesis that already fails where it was formed would only make the gate's multiple-testing correction stricter for the other strategies.

### Round 2 (2 Dec 2026, decision day, the owner's choice: none formed)
Formed only on the episodes (`research/range-v2.js`), with all costs included: fees, slippage and funding.

**H-A: regime-gated reversion (1h).**
- The rule: trade back to the Bollinger middle, only while Bitcoin's 4-hour trend reads "range" and the coin's ADX is low.
- 16 variants were tested. Every one is negative over all the episodes. The best is −0.10R (133 trades), and in range markets −0.03R (42).
- The market-regime filter that round 1 lacked does not create an edge.

**H-B: cross-sectional, market-neutral (5 coins).**
- The rule: long the weakest and short the strongest coin (reversal), or the reverse (momentum), with equal dollars on each side.
- Reversal loses at every lookback. With daily rebalancing it loses significantly (t ≈ −2.7 to −4.6), because the costs of a daily round trip are larger than the effect.
- The only positive cell is 7-day momentum held 7 days: +0.12% a day, t = 0.97, over 53 periods. In range markets it is −0.01%. That is not significant, and not a range edge.
- With only 5 coins in the episodes, the test is thin either way.

**Verdict.** None of these is sent to the evidence gate. The trend strategies keep losing in flat markets, and the honest answer for now is to trade less there, not to add a strategy that loses too.

There is no shortcut to the real-money lock here. The normal book trades again only when a strategy's gate opens on its own evidence.

## Crypto: the funding carry on Hyperliquid (25 Nov 2026, passes; small)

**Idea.** Hold a coin and short the same amount of its perpetual. Price moves cancel, and the position collects the funding that longs pay shorts. There is no price prediction. Hyperliquid's funding has a built-in positive baseline of 0.00125% an hour (about 11% a year on notional) whenever the market is calm.

**Data and model** (`research/funding-carry.js`):
- 2 years of Hyperliquid's real hourly funding for the 30 listed coins.
- Costs are expensive on purpose: a full round trip is 0.59% of notional (perp taker 0.045% + Fomo builder fee 0.05% per side, spot 0.10% per side, 0.05% basis/slippage per leg per side).
- Evidence: one observation per week (the mean across coins); the interval is from a weekly block bootstrap, corrected for the 4 rules tried.

| Rule (30 coins) | Year 1 | Year 2 | Both years | Corrected interval (%/week) | Weeks up |
|---|---|---|---|---|---|
| always hold | 7.4%/yr | 3.2%/yr | **5.6%/yr** | [0.065, 0.155] | 78/105 |
| enter above 0.0010%/h | 6.3% | 1.4% | 4.0% | [0.040, 0.122] | 66/105 |
| enter above 0.0015%/h | 6.0% | 1.2% | 3.7% | [0.041, 0.112] | 76/105 |
| enter above 0.0025%/h | 4.1% | 0.7% | 2.4% | [0.022, 0.083] | 60/105 |

- **BTC, ETH and SOL** (the deepest books), always hold: 6.7%/yr; corrected interval [0.087, 0.172]%/week; 88 of 105 weeks up; worst week −0.30%.
- Per coin it ranges from about 11% (AAVE, LINK) down to −3.3% (ICP).

**Verdict.** This is the first return source in this repository that passes the gate in **both** calendar years after costs. It is a structural premium, not a forecast.

It is also **small and shrinking**:
- The returns above are on notional. The capital needed is the spot leg plus the perp margin, about 2× notional at 1x (LIVE_LIMITS). So on capital it is about 2.8%/yr for all coins and about 3.4%/yr for BTC/ETH/SOL.
- Year 2 was about half of year 1.
- Its risks are an exchange failure, a long negative-funding regime, and the perp leg's liquidation if it is run with leverage.

It is a low-risk way to prove the real-money pipeline. It is not a way to high profits.

## Crypto: the market-aligned breakout (26 Nov 2026, rejected)

The history stress test (`metyu-history.js`) replayed the current crypto strategies through 13 past episodes (2018 to mid-2024) on BTC, ETH, LTC, BCH and LINK. The trend and breakout strategies earned in crashes and bear markets and lost in flat ranges.

On those episodes only, two filters were compared using Bitcoin's 4-hour trend: "not in a range" and "in the market's direction". The aligned filter helped the range breakout most:

| Range breakout on the episodes | Trades | Mean R |
|---|---|---|
| plain | 984 | +0.08 |
| only with BTC's 4h trend | 453 | +0.19 |

The hypothesis was fixed **before** looking at the training window and then judged by the evidence gate on the last ~2 years (out-of-sample part), as every strategy is:

| Tier | Trades | Weeks | Mean R | 95% weekly interval |
|---|---|---|---|---|
| core (16 coins) | 773 | 33 | −0.17 | [−0.33, −0.01] |
| satellite (15 coins) | 598 | 36 | −0.12 | [−0.25, 0.00] |

On the core coins the aligned breakout lost more than the plain one (−0.11R), and its interval lies below zero. **It did not replicate.** It was removed rather than kept, because every extra strategy makes the gate's multiple-testing correction stricter for all the others. The lesson matches the Polymarket one: a filter that looks good on one set of years is a new hypothesis, and most do not survive a second, independent set.

## How the earlier "edges" fell apart

Each of these looked significant at first, and each was an artifact:

1. **Final volume as a feature:** +10.7% per $1. A market's total volume is only known after it closes, so this was look-ahead.
2. **Horizons counted from `closedTime`:** markets that close early reveal their outcome. Fixed by counting from `endDate`.
3. **Over-confidence:** one market's horizons were counted as independent, making the model about 5× too sure of itself.
4. **Walk-forward without a purge:** +14.4% per $1 over 330 trades, with the gate open. The model learned from events that resolved after its test trades were placed, for example results from the same league in the following weeks. With the purge, the same data gives one trade. A first version of the purge still leaked through date ladders (it keyed on an event's last end) and late resolutions (scheduled instead of actual close); the current one keys on each sample's decision time and actual resolution.
   - Before this was found, a fixed-hypothesis replication had already failed (+6.2%, 95% [−1.5%, +13.4%]), and the lab's own sample gave −13.6%.
5. **Split events:** in the old market-based samples, 3% of grouped events were missing their winner. That is a small bias toward NO, now removed by sampling whole events.

The lesson: on prediction markets, apparent edges are easy to manufacture with subtle look-ahead. Metyu's gate, together with these checks, keeps it from trading on them.

No result here guarantees future profit. Polymarket access is restricted in some countries.

## Crypto: three new lab families (3 Dec 2026, rejected on the training window)

The owner asked to widen strategy development before the 14 Dec decision, so three new families joined the lab (`metyu-lab.js`): MACD momentum, narrow-range (NR7) breakout and Keltner trend, each on 4h and 24h bars.

**On the 2018–2024 episodes**, all three passed the pre-registered promotion rule on 4h bars:

| Family (4h) | Trades | Mean R | Kinds positive |
|---|---|---|---|
| Keltner trend (k 1.5) | 298 | +0.40 | 4 of 4 |
| narrow-range breakout (stop 2.5) | 426 | +0.17 | 3 |
| MACD momentum (ADX 25) | 153 | +0.15 | 4 |

The 24h variants had no trades, because daily bars need about 210 days of warm-up and the episodes are shorter.

**On the training window** (the last ~2 years, out-of-sample part), the steward's gate check (docs/STEWARD.md) added all three to the engine in a scratch branch, set `familySize` to 16 and ran a forced retrain on the live state:

| Strategy | Core trades | Core mean R | Satellite trades | Satellite mean R |
|---|---|---|---|---|
| Keltner trend 4h | 585 | −0.12 [−0.35, 0.16] | 535 | −0.09 [−0.29, 0.15] |
| narrow-range breakout 4h | 871 | −0.11 [−0.29, 0.09] | 808 | −0.10 [−0.24, 0.05] |
| MACD momentum 4h | 281 | −0.05 [−0.28, 0.23] | 368 | −0.01 [−0.16, 0.16] |

**Verdict.** All three are negative in both tiers, so none was added; the engine is unchanged. They are recorded in `REJECTED`, and the weekly lab reports them as such, not as new candidates. This is the same lesson as the channel breakout on 26 Nov: the 2018–2024 episodes favour trend-following, and the last two years do not reward it after costs.

## Crypto: three non-trend lab families (14 Dec 2026, none promoted)

**Why.** The owner asked to speed up the search for an edge without loosening the gate. All 4 families promoted so far (channel breakout, Keltner trend, NR7 breakout, MACD momentum) were trend followers, and all 4 lost on the training window. So the three families written down this time are deliberately not trend entries. They and their grids were fixed in `metyu-lab.js` before any run, under the unchanged promotion rule.

| Family | Best variant | Crash | Bear | Bull | Range | All |
|---|---|---|---|---|---|---|
| Volume-climax reversal (2.5 ATR bar, 3x volume, then a close back past its middle) | 4h, 3x | +0.28R (4) | — | +0.03R (4) | +0.05R (1) | +0.14R (9 trades: too few) |
| UTC-day range breakout (00–08 UTC box, with the EMA200) | 1h, stop 2 / target 5 ATR | +0.26R | +0.22R | −0.08R | −0.21R | −0.02R (1,082) |
| Failed breakout (a new 20/50-bar extreme that closes back inside) | 4h, 20 bars | −0.20R | +0.21R | −0.18R | −0.13R | −0.13R (265) |

**Verdict.** None is promoted, and the other variants are worse (the 1h climax and failed-breakout variants lose −0.20R to −0.33R). Nothing goes to the gate check, and the families are not tuned after the fact: that would be the multiple testing the gate cannot see. They stay in the weekly lab, which now runs 42 variants of 11 families. The UTC-day breakout repeats the pattern seen before: it earns in crashes and bear markets and loses in bull runs and ranges.

## Crypto: "skip trend trades while Bitcoin is in a range" (3 Dec 2026, one learning candidate)

**Why.** The history test shows trend-following losing in flat markets, and the market had been in a range for days. The hypothesis was written down before the run: skip any signal while Bitcoin's 4-hour trend reads "range", known at the bar's close.

**How.** The filtered trend (1h), breakout (1h) and trend4h were added in a scratch branch with `familySize` 16. Then a forced retrain on the live state gave each the gate's out-of-sample result on the training window, next to the unfiltered originals from the same run:

| Strategy | Core: plain → filtered | Satellite: plain → filtered |
|---|---|---|
| trend (1h) | −0.09R → −0.05R (822 trades) | −0.07R → −0.05R |
| breakout (1h) | −0.11R → −0.15R | −0.11R → −0.14R (interval below 0) |
| trend4h | −0.06R → **−0.02R** (298) | −0.04R → **+0.05R** (245) |

**Verdict.**
- The filter helps the pullback strategies by about +0.04R.
- It hurts the breakout, which needs fresh moves out of ranges.
- No filtered variant passes the gate.

The filtered 4h trend is the only one not negative in both tiers. Following the steward's rule, it joins as a **learning candidate**, `trend4hCalm`, and `familySize` goes from 10 to 12. It was chosen after seeing this window, so only fresh forward trades can prove it, and its own gate decides. The 1h trend and the breakout keep their unfiltered form.

## Crypto: taking profit, re-examined on the live record (3 Dec 2026)

**The owner's observation** after three weeks of watching: trades reach a profit, do not sell, and then close at the low or at a loss.

**Measured on the live record.** For the last 142 closed trades, the best price while open was read from 15-minute Coinbase bars:

| Best point while open | Trades | Ended ≤ 0 | Mean exit |
|---|---|---|---|
| reached +0.5R | 89 (63%) | **31 (35%)** | +0.51R |
| reached +1R | 55 (39%) | 3 | +0.93R (peak +1.48R: 0.55R given back) |
| reached +1.5R | 21 | 0 | +1.34R |

On these three weeks, closing everything at +1R would have moved the mean from −0.014R to +0.013R. The observation is right for this period, which was mostly a flat market.

**Tested on the training window** (the last ~2 years, out of sample, all 6 strategies in both tiers, each an A/B dry run on the same data):

| Exit rule | Mean change in R per strategy |
|---|---|
| In a Bitcoin range, cap the target at +1R | +0.007 (from −0.013 to +0.035; noise) |
| Move the stop to break-even at +0.5R | −0.016 (worse; satellite reversion −0.22) |

**Verdict.**
- Over two years, profit-taking rules barely change the result, and the break-even rule hurts.
- This matches the 2018–2024 exit study.
- Losers outweigh winners because the entries have no edge after costs; the exits are not the main cause.
- The exits stay as they are. The edge has to come from entries, which the gate judges, for example the new `trend4hCalm`.

**Now measured on every trade.** Each closed trade records `peakR`, its best close while open. The daily report shows "profit given back", so this can be followed forward instead of judged from a few weeks.

## Crypto: why last night's winners closed at zero, and the profit lock (3 Dec 2026, adopted)

**What happened.** Five shorts had been $18–32 in profit (0.7–1.25R) at 12:00 UTC on 3 Dec, when the market bottomed. A rally between 12:00 and 14:30 closed them at about zero: PEPE +$5, ADA +$5, INJ −$1.5, SOL −$0.4, UNI −$0.8.

**Two causes.**
1. All five positions were shorts, so one move against them hit them all at once.
2. The ATR trail moved the stop to break-even at +1.5 ATR, but trailed 2.5 ATR behind the best close. Until a trade gained more than 2.5 ATR, its stop stayed at the entry price, so the whole profit could be given back.

**A/B on the 2-year training window** (forced retrains on the same data, 6 strategies × 2 tiers):

| Rule | Mean change in R per strategy |
|---|---|
| Profit lock: at a best close of +0.75R the stop goes to +0.25R; at +1R it goes to +0.5R | −0.001 (neutral) |
| Tighter trail: 1.5 ATR instead of 2.5 | −0.005 (neutral) |

**Verdict.** Neither rule changes the long-run expectation. The profit lock does exactly what the owner asked for: a trade that was well in profit keeps part of it instead of closing at zero, at no cost to the expectation. It is **adopted** as `RULES.profitLock`, and the ATR trail still runs on top of it. The evidence gate is unchanged: the strategies are now judged with this exit.

## Crypto: market mood, "never with the crowd at an extreme" (3 Dec 2026, one learning candidate)

**Why.** The owner asked for agents that read the wider world, not only prices. The first such input that is free and has a full history is the crypto Fear & Greed index (alternative.me, daily since Feb 2018). Equity, dollar, gold and oil sources (Stooq, CoinGecko) refuse automated readers from cloud addresses. GDELT news works but has no cheap history to test against. Those come later, as information first.

**Pre-registered hypothesis.** Do not join the crowd at an extreme: no short while the index is below 25 (extreme fear), no long above 75 (extreme greed). The day's value is used only after the day has ended. Over the last two years the index was below 25 on 28% of days and above 75 on 3%. On 3 Dec it read 12, while the agents were mostly short, and the next day's rally stopped them out.

**Training window** (out of sample; filtered variants added in a scratch branch, `familySize` 20):

| Strategy | Core: plain → mood-filtered | Satellite: plain → mood-filtered |
|---|---|---|
| trend 1h | −0.09 → −0.12R | −0.06 → −0.08R |
| breakout 1h | −0.12 → −0.13R | −0.11 → −0.10R |
| trend4h | −0.05 → **+0.06R** | −0.05 → −0.03R |
| emaCross4h | +0.02 → **+0.10R** (193) | +0.04 → **+0.07R** (201) |

**Verdict.**
- The mood filter helps the slower 4h strategies and hurts the fast 1h ones.
- The filtered EMA cross is the best result so far: positive in both tiers, with an interval that still includes zero. It joins as a learning candidate, `emaCross4hMood`, and `familySize` goes to 14.
- It was chosen after seeing this window, so only fresh forward trades can prove it.
- The agent reads the index every 6 hours. If the read fails, the filter stays out of the way.

**Follow-up (same day).** Replaying the incident showed the 0.75R/1R lock saved only PEPE (+0.51R) and ADA (+0.26R). INJ, SOL and UNI peaked at 0.73, 0.69 and 0.62R on closes. A third step at +0.5R → +0.1R was tested on the training window: +0.013R per strategy against the two-step lock. A +0.6R → +0.15R step gave +0.004R. The 0.5R step was adopted. See `docs/LESSONS.md`.

## Crypto: never join a crowded side: Hyperliquid funding (4 Dec 2026, two learning candidates)

**Why.** This is the super-agent roadmap, phase 2: read where the crowd is positioned, not only prices. Hyperliquid publishes every coin's hourly funding with years of history. Positive funding means longs pay shorts, and negative means shorts pay longs.

**Pre-registered** (`research/crowding.js`, committed before any result):
- The signal is the coin's mean funding over the 24 hours before the decision.
- A LONG is skipped above 0.00375%/h (3× the 0.00125%/h baseline). This was true in 3.6% of coin-hours.
- A SHORT is skipped below 0. This was true in 21.8% of coin-hours.
- Each strategy is run plain and filtered through the engine's own walk-forward, on the same 2 years, 30 coins, costs and mood.
- Adoption rule: the filtered strategy must beat the plain one AND be positive in both tiers.

**Out of sample, plain → filtered:**

| Strategy | Core | Satellite |
|---|---|---|
| trend 1h | −0.091 → −0.082R | −0.055 → −0.042R |
| breakout 1h | −0.117 → −0.117R | −0.099 → −0.079R |
| reversion 1h | −0.240 → −0.269R | +0.192 (69) → −0.118R (297) |
| trend4h | −0.020 → −0.003R | −0.041 → −0.011R |
| emaCross4h | +0.025 → **+0.042R** (220) | +0.048 → **+0.068R** (226) |
| trend4hCalm | +0.001 → **+0.034R** (228) | +0.037 → **+0.075R** (220) |
| emaCross4hMood | +0.098 → +0.067R | +0.076 → +0.077R |

**Verdict.**
- The filter helps the trend-following strategies in almost every cell. It does not help mean reversion, and it does not stack with the mood filter (that filter already avoids the same extremes).
- Two filtered strategies met the rule and join as learning candidates: `emaCross4hCrowd` and `trend4hCalmCrowd`. Every interval still includes zero.
- The first run had a bug: `trend4hCalm` calls `trend`, and the research wrapper filtered both. It was fixed, and the corrected numbers above match the engine's own `X.train` exactly. The candidates were the same both times.
- Open interest has no public history on Hyperliquid, so it cannot be tested this way. It stays out until it has a record.

## Crypto: the economic calendar: quiet around FOMC statements (4 Dec 2026, adopted as one entry rule)

**Why.** This is the super-agent roadmap, phase 3: the macro calendar. The Federal Reserve publishes its meeting dates a year ahead (federalreserve.gov, read 4 Dec 2026: 2021–2027). The CPI schedule on bls.gov refuses automated readers (HTTP 403), so CPI is not covered.

**Pre-registered** (`research/events.js`, committed before any result):
- No new position whose decision falls from 24 h before an FOMC statement to 6 h after it. The statement is at 14:00 New York time on the meeting's last day.
- Each strategy is run plain and filtered, with the same bars, costs, mood and funding.
- Adoption rule: better AND positive in both tiers.
- A descriptive comparison of trades held through a statement.
- Low power was expected: 16 statements in the window, about 3% of the hours.

**Out of sample, plain → filtered:**

| Strategy | Core | Satellite |
|---|---|---|
| emaCross4h | +0.025 → +0.029R | +0.048 → +0.052R |
| trend4hCalm | +0.001 → +0.008R | +0.037 → +0.041R |
| emaCross4hMood | +0.098 → +0.107R | +0.076 → +0.082R |
| emaCross4hCrowd | +0.042 → +0.043R | +0.068 → +0.073R |
| trend4hCalmCrowd | +0.034 → +0.043R | +0.075 → +0.080R |
| trend / breakout / reversion / trend4h | 13 of 16 other cells better, 2 equal, 1 worse (trend4h core −0.001R) | |

**Held through a statement (plain run):**
- 191 trades, mean **−0.21R**, and 31% were stopped near −1R;
- all others: 10,379 trades, mean −0.06R, and 37% were stopped near −1R.

**Verdict.**
- All five positive strategies passed the rule. The gain is small but consistent, and holding through the Fed is clearly costly.
- The rule was adopted as **one shared entry rule** instead of five filtered copies. Five copies would have grown the gate's family to 28 tests, a large cost for a +0.005R effect. Training and live apply the identical rule (`events: true` in `backtest`), and the engine reproduces the filtered column above exactly.
- Open positions are not closed before a statement. That would be a new exit rule, and it needs its own pre-registered test.

## Crypto: macro: the dollar (4 Dec 2026, rejected; information only)

**Why.** This is the super-agent roadmap, phase 4: macro. FRED (the S&P 500, the VIX and oil), Stooq and CoinGecko refuse automated readers from cloud addresses. Kraken's public daily bars work, 720 days each: EUR/USD for the dollar and PAXG/USD for gold.

**Pre-registered** (`research/macro.js`, committed before any result):
- Signal: EUR/USD's change over 20 complete days.
- Rule: no LONG while EUR/USD fell more than 2% (the dollar strong, 6.7% of days). No SHORT while it rose more than 2% (the dollar weak, 10.2% of days).
- Adoption, as one shared entry rule: at least 4 of the 5 positive strategies better in both tiers, and none worse by more than 0.01R.

**Out of sample, plain → dollar-filtered** (the FOMC calendar, mood and funding as in the agent):

| Strategy | Core | Satellite |
|---|---|---|
| emaCross4h | +0.029 → +0.005R | +0.052 → +0.099R |
| trend4hCalm | +0.008 → +0.030R | +0.041 → +0.064R |
| emaCross4hMood | +0.107 → +0.079R | +0.082 → +0.157R |
| emaCross4hCrowd | +0.043 → +0.062R | +0.073 → +0.120R |
| trend4hCalmCrowd | +0.043 → +0.070R | +0.080 → +0.099R |
| trend4h | −0.021 → +0.002R | −0.041 → −0.005R |

**Verdict: rejected by its own rule.**
- 3 of 5 improved in both tiers, and the worst change was −0.028R.
- The satellite tier gains a lot, but the core tier is mixed. Splitting the rule by tier now would be fitting to this one window.
- The dollar and gold are shown in the daily report as information only.
- If a later, fresh window repeats the satellite gain, a tier-specific rule can be pre-registered then.

## News: GDELT tone (4 Dec 2026): pre-registered, to be run once 180 days are recorded

**Why later.** GDELT's DOC API searches only the last 3 months, so a news rule cannot be tested on the 2-year window. From 2.31.0 the agent records each complete day's average tone of English crypto news (`state.news.days`).

**Pre-registered now, before any of that history exists:**
- **Signal:** the mean tone of the last complete day, ranked against the previous 90 recorded days.
- **Rule:** no LONG on a day whose tone is in the bottom 10% (news clearly worse than usual). No SHORT on a day in the top 10%.
- **Run:** once, when 180 days are recorded (about June 2027), on the forward trades and the training window of that time, plain against filtered.
- **Adoption:** as for macro. One shared entry rule only if at least 4 of the strategies positive at that time improve in both tiers and none loses more than 0.01R. Otherwise information only.

## Polymarket hold check (3 Dec 2026): pre-registered, to be read at 30 resolved early exits

**Why.** A one-off look found 10 resolved early exits: −$593 as exited against −$400 held to resolution. Three trades made the difference, and the exits also cut 4 losers that got worse. That is too few to decide anything. From 2.32.0 the agent records every early exit and, once its market resolves, what holding would have paid (`status.holdCheck`).

**Pre-registered now:**
- **Measure:** per early exit, (held P&L − exit P&L) / margin; the mean, with a seeded bootstrap 95% interval.
- **Read once:** when 30 early exits have resolved.
- **If the interval is above zero** (`holding-better`): the steward proposes ONE looser exit variant (for example: no stop-loss, close only when the edge is gone). It is tested on the walk-forward of resolved markets and needs the usual gate. It is never switched on from this check alone.
- **If it is below zero** (`exits-better`) **or straddles zero:** the exits stay as they are, and the check keeps running as information.
