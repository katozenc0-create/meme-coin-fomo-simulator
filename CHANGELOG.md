# Changelog

## 2.45.0: the learning book stops starving its own candidates

- **Signal order.** One coin holds one position, and the hourly strategies used to act first, so a 4h strategy, and a filtered variant against its own base, almost never got a coin. Since 24 Dec none of the four sequential-gate candidates had a forward trade. Now each coin's fresh signals compete in `signalOrder`: open gates, then this tier's candidates, then filtered variants (`FILTERED_OF`, most filters first), then the rest in their usual order. No parameter fitted.
- **Retired from the learning book:** a strategy with `RULES.learnRetireTrades` (300) out-of-sample trades whose doubled-cost 95% interval lies entirely below zero. On 26 Dec this retires the 1h trend pullback in both tiers (training window: 2,798 trades, doubled-cost upper bounds -0.071R and -0.036R; live learning book: 191 trades, -12.7R), freeing margin that turned away about 10 signals a day. A retraining that passes the test brings it back.
- Only the learning book changes. The evidence gate, `gateMode`, the gated book, `LIVE_LIMITS` and real money are untouched.

## 2.44.1: the daily report shows the sequential gate

- `scripts/daily-report.js` adds a "Sequential gate" line: the registered candidates' forward trades, weeks and e-value against the bar, and whether the mode decides (it does not while `gateMode` is `'classic'`). Information only; no rule changed.

## 2.44.0: an opt-in sequential evidence gate

- **`RULES.gateMode`** (default `'classic'`: nothing changes). The `'sequential'` mode opens a gate from forward trades only, for a small pre-registered family (at most 4, frozen once in `state.sequential`), with a betting e-process per candidate (one observation per completed week, anytime-valid, so checking every tick does not inflate the error) and Holm's step-down across the family (family-wise error ≤ 5%). The 30-trade and 12-week bars stay.
- In classic mode the result is information only, as `gate.sequential` on each strategy in the status. New engine functions: `registerCandidates`, `weeklyMeans`, `eProcess`, `sequentialGate`, `applySequentialGate`; tests in `tests/sequential-gate.test.js` (a known edge opens, no-edge series stay closed).

## 2.43.2: the gate's description matches its test count

- README and the comment on `evidenceOfTrades` still said 5 strategies × 2 tiers (10 tests, 99.5%). The code has used `familySize: 18` (9 × 2, about 99.7%) since the last candidates joined. Text only; no rule changed.

## 2.43.1: the always-on machine reads the owner override

- `scripts/realtime.sh` read `METYU_LIVE_APPROVED` but not `METYU_OWNER_OVERRIDE`, so with `METYU_RUNNER=external` the override (2.43.0) never reached the agent. It now reads and passes it the same way. Nothing changes while the variable is unset.

## 2.43.0: the owner's evidence override

- **`METYU_OWNER_OVERRIDE`.** A repository variable only the owner sets (`2026-12-03..2026-12-16 evidence hyperliquid`, at most 14 days). While current it waives the `trades` and `edge` real-money conditions, shown as "WAIVED" with the measured value. Risk, the read-only account, the approval record, `LIVE_LIMITS` and the training days still apply. Read by `autopilot.yml` and `repo-vars.js`; in the status as `override`.

## 2.42.0: the board says why there are so few normal-book trades

- The exchange agent closed 6 normal-book trades in its first 38 days, all between 13 and 16 Nov, while the real-money lock needs 30. The cause: since 16 Nov none of the strategies has passed its evidence gate (the corrected interval's lower end stays below 0R), so every signal goes to the learning book or is only watched.
- The agent now counts, per UTC day for 30 days, the signals it saw and what stopped each one: a closed evidence gate, the risk rules (grouped by reason), or the FOMC rule, and the positions opened per book. `exchange-status.json` publishes the sum as `entryFunnel`, with the last normal-book trade and the three strategies nearest their gate.
- The Live Board shows it above the strategies list. Information only: no rule, gate or size changed.
- Numbers on the board follow one format (en-US) on every phone. On a Turkish phone, money used the phone's format ($10.145 for ten thousand, -$53,27) while prices used a dot ($1.004 for one dollar), so the same line mixed both and a price could read as a thousand.

## 2.41.2: the report says why the tone is missing

- When GDELT answers but has no tone points from the last 24 h (its timeline lags or thins out), the daily report printed `tone n/a over 24 h ()`. It now says `(GDELT has no tone points from the last 24 h)`.

## 2.41.1: a GDELT 503 is busy, not down

- On 14 Dec, after five 429s, GDELT answered once with `HTTP 503`. That counted as "down", and with six failures in a row the back-off sent the next try 12 h away, so the news went unread overnight. Like a 429, a 502, 503 or 504 from GDELT's front end now means busy: it is asked again in 10 minutes. Other failures (DNS, 500, 404) still back off.
- The engine and the daily report now share one rule (`NEWS_BUSY` in `metyu-exchange.js`), so the report's wording cannot drift from what the agent does.

## 2.41.0: three non-trend lab families

- The weekly strategy lab gains three families, written down before any run (the owner asked to speed up the search for an edge): volume-climax reversal (1h, 4h), UTC-day range breakout (1h) and failed breakout (1h, 4h). The promotion rule is unchanged.
- On the 2018–2024 episodes none is promoted (best: UTC-day breakout −0.02R over 1,082 trades; failed breakout 4h −0.13R). Nothing goes to the gate check. Details in `research/README.md`.
- The lab now runs 42 variants of 11 families. A new test checks that each family fires on its pattern and only then.

## 2.40.0: forward vs backtest

- New, information only: `forwardVsBacktest` compares each tier x strategy's live trades (both books) with its walk-forward expectation. The rule was fixed in advance: 10+ trades over 2+ weeks, then the weekly block-bootstrap 95% interval reads `consistent`, `below` or `above`; fewer trades read `collecting`. It appears in the status (`forwardCheck`) and the daily report. The evidence gate is unchanged.
- On the live state (14 Dec): 4 consistent, 1 above (core breakout +0.22R live vs −0.12R tested, which shows how unsure one backtest is), 0 below, 5 collecting.

## 2.39.4: Pages deploy on Node 24

- The Pages workflow pinned `actions/configure-pages` v5.0.0 and `actions/upload-pages-artifact` v3.0.1, which still target Node.js 20; GitHub warned on every deploy that it forces them onto Node 24. Pinned to v6.0.0 and v5.0.0 (both Node 24, by commit SHA). The site has no dotfiles to publish, so v5 leaving hidden files out of the artifact changes nothing.

## 2.39.3: the report says why the news is missing

- The daily report's news line said "asked less often until it answers" for every failure. Since 2.39.2 a busy GDELT (429 or a connect timeout) is asked again every 10 minutes, so the line now says "busy, not down: asked again every 10 minutes" for those, and keeps the old words for real failures.

## 2.39.2: GDELT busy is not GDELT down

- The news (GDELT, information only) had not been read since 4 Dec 2026: 20 failures in a row, all `HTTP 429`. GDELT allows one request every 5 s per address. The runner shares its address with other GDELT users, so a 429 means "busy right now", not "down". From a shared address, 1 try in 6 spaced by 7 s got through.
- After a failure Metyu waited longer and longer (at most 12 h), so it almost never tried. The timeline covers only 3 days, so 8 days of the day history for the June 2027 news test are lost.
- A 429, or a connection GDELT does not accept within 10 s (`fetch failed (UND_ERR_CONNECT_TIMEOUT)`: the same load; the 429s themselves take 10–12 s to arrive), is now tried again in **10 minutes**, as often as needed. Network errors now name their cause in the log (`fetch failed (CODE)`) instead of a bare "fetch failed". Any other failure (GDELT down, a changed API) still backs off as before (1 h, 2 h, 4 h, at most 12 h).
- If only the headlines request is refused, the tone still counts and the last headlines are kept.
- Information only: nothing Metyu trades depends on the news.

## 2.39.1: one header, not three

- The board said "Metyu Live Board" three times on the iPhone: Safari's title, the top bar and a large heading with a sentence under it. Half of the first screen went to it (the owner's screenshot, 11 Dec 2026). Now there is one slim bar ("Metyu" and three short links: Lab, FOMO, Portfolio ↗), and the live overview starts right under it. The heading stays in the page for screen readers only.
- Then the top bar went too (the owner: "hide what I circled, it says Metyu everywhere"). The page starts with the live overview; the three links (Prediction lab, FOMO simulator, Portfolio) are in a quiet footer at the bottom. The terminal is titled "Terminal", and its window-bar title is hidden.
- Cache `metyu-shell-v17`.

## 2.39.0: a professional look for the Live Board

- The board has a new theme, modelled on the dense dark terminals of exchanges (Hyperliquid, Binance) and on Linear and Vercel:
  - **Colour:** one accent (mint) for actions and live state; green and red only for gains and losses; amber only for real money. The neon lime glow is gone.
  - **Type:** the system sans-serif (SF Pro on the iPhone) for text, and tabular monospace figures for prices, balances and P&L. It replaces four mixed fonts (Georgia, Impact, Consolas and the system font).
  - **Surfaces:** hairline borders, soft radii, black shadows, pill badges.
- On the iPhone the six overview tiles sit in two columns instead of three, so no figure wraps, and the top links scroll sideways in one line.
- CSS only: every panel, figure and control is where it was, and the page scripts are unchanged. The service-worker cache is `metyu-shell-v16`, so the home-screen app picks up the new look.

## 2.38.0: a live window long enough for the 4-hour EMA200

- The live tick now reads **2,700 hourly bars** (675 four-hour bars) instead of 900. With 900, the 4-hour EMA200 was still 78% the average it starts from, so a live signal could differ from the backtest's. The bias check (2.37.0) found it: ALGO-USD's 4-hour EMA cross on 10 Dec 2026, where the backtest saw a SHORT signal (price below an EMA200 of 0.09276) and the live window saw none (0.09025). With 2,700 bars the two EMA200 values agree to 0.003%.
- The older bars are kept in `bars.json` next to the state (local, never published). Each tick fetches only the newest page of 300 bars, so Coinbase gets 1 request per coin a minute instead of 3. A new machine, a file more than 200 hours old, or a fallback source fetches the whole window again.
- The bias check now compares against the 2,700-bar window.
- The gate, the risk rules and the strategies are unchanged: live signals now match the backtest that earned the strategies their record.

## 2.37.0: the bias check (lookahead and warm-up)

- Each training now checks the two backtest traps that freqtrade's `lookahead-analysis` and `recursive-analysis` tools look for, with Metyu's own code:
  - **Lookahead:** at 12 recent decision points per coin, every strategy and parameter set must give the same signal when the bars after that point are removed. A strategy that peeks at the future cannot trade live.
  - **Warm-up:** the live tick reads only 900 hourly bars (225 four-hour bars), while training reads two years. Recursive indicators such as EMA200 depend on where they start, so the same bar must give the same signal from both windows.
- The daily report has a "Bias check" line, and `model.biasCheck` is in the status. On live data (8 coins, 300 hours) both counts were 0: the live window agrees with the backtest's history.
- **Information only.** The gate and the risk rules are unchanged.

## 2.36.0: the data check

- Each training now checks the hourly bars it learned from: missing bars (the longest gap and its coin), timestamps out of order, and **suspected bad prints**: a close beyond 10 robust standard deviations (median absolute deviation) that the next close undoes by at least 75%. The daily report has a "Data check" line, and `model.dataCheck` is in the status.
- Why not every 10σ move: crypto has fat tails. On the live data, 563 hourly moves were beyond 10σ, real ones such as the 3 Feb 2025 fall. Those are only counted. A spike that undoes itself an hour later is the mark of a bad print.
- **Information only.** Nothing is removed, and nothing Metyu trades changes. From the owner's paper ("How to Build a One-Person Hedge Fund on Claude", Section IV-B).

## 2.35.0: the deflated Sharpe ratio

- Training computes the **deflated Sharpe ratio** (Bailey & López de Prado 2014) of every strategy's unseen trades: the probability that its Sharpe ratio beats the best of N worthless trials. N is every parameter set tried in both tiers (48). The spread of the unseen Sharpe ratios across the tier's strategies stands in for the spread of the trials.
- The daily report shows how many pass (0.95 would be evidence) and the best one. From the owner's paper ("How to Build a One-Person Hedge Fund on Claude", Table IV, "Selection bias").
- **Information only.** The gate (weekly block bootstrap, corrected for 18 tests) is unchanged. Per-trade Sharpe ratios ignore that trades of one week move together, so this figure is, if anything, optimistic.

## 2.34.0: the cost stress test (2x costs)

- Training now also settles every unseen (out-of-sample) trade at **twice** its fees, slippage and funding: same entry, same exit, sized at the heavier costs. Each gate gets `costs2x` (mean R, weekly 95% interval, `survives`).
- The daily report says how many strategies still earn at 2x costs, and adds it to "Closest to a gate". An edge that disappears when costs double is too thin to trust (Novy-Marx & Velikov 2016; the owner's paper "How to Build a One-Person Hedge Fund on Claude", Table IV, "Costs").
- **Information only.** The gate, the risk rules and the costs Metyu trades with are unchanged.

## 2.33.5: the overview shows only the trading wallet

- As the owner asked (4 Dec 2026), the Live Board's overview now shows only the wallet Metyu would trade with: the Fomo perps account on Hyperliquid.
- The Fomo main wallet (Solana) and the two-wallet total are no longer on the overview. The main wallet stays in the wallet panel under "All panels", and the server keeps checking it read-only for wallet security.
- Service worker cache `metyu-shell-v15`.

## 2.33.4: the watchdog runs hourly again, started by the runner

- **The problem.** GitHub's hourly watchdog schedule is best-effort, and from late November 2026 it ran about once a day. The first wallet-law alert, a withdrawal from the perps account at 21:14 UTC on 3 Dec, was in the published state but did not reach the owner's phone overnight.
- **The fix.** The always-on runner (`scripts/realtime.sh`) now starts the watchdog workflow once an hour (`scripts/watchdog-dispatch.js`, `workflow_dispatch`). The token goes only to that call and is never printed.
- This needs the runner's GitHub token to have **Actions: read and write** on this repository. Without it GitHub answers 403: the runner logs the reason, and GitHub's schedule remains the fallback.

## 2.33.3: the crowding filter survives a deploy, the preflight counts costs on the venue's coins, and GDELT backs off

- **GDELT** answered 429 every hour from Railway's shared address, and each answer was logged as an alarm. A news failure is now information only, not an alarm. After a failure GDELT is asked less often (1, 2, 4 … at most 12 h) until it answers. `status.news` and the daily report say "unavailable".

- The preflight's "costs measured" item counted QNT, which Hyperliquid does not list and so has no order book to measure. It read 30/31 for good. It now counts the venue's listed coins (30/30). The unlisted coin is still reported under "venue executable".

- **The problem.** Railway starts every deploy with an empty disk, so the 2-year funding history (`funding.json`) was fetched again from scratch, which takes about 2 hours. The crowding filter read 0/30 coins after each push to `main`.
- **The fix.** Once every coin is filled, the agent writes `funding-snapshot.json`, at most every 6 hours. It is the same history in a lossless compact form: millisecond time deltas and rates in integer 1e-10 units, about 8 MB, about 1.7 MB compressed. `publish-state.sh` saves it to `autopilot-data` and `restore-state.sh` brings it back. A fresh machine starts from it and fetches only the hours since it, one request per coin.

## 2.33.2: wallet law: the owner moves money between accounts by hand

- The owner decided (3 Dec 2026) to make transfers between their own accounts by hand, without tickets. Both tickets from that evening were cancelled unused.
- Metyu keeps the rest of the law: wallet security and read-only links, no key and no code that can move money (the preflight's `wallet-law` check), and the watchdog's withdrawal alert.
- The ticket tool stays, and is used only if the owner asks for it again.

## 2.33.1: wallet law: Fomo transfer tickets use Perps → Deposit

- On the first real ticket (3 Dec), Fomo refused a send from the wallet to the perps account: both are the same Fomo account.
- The tickets between Fomo and Hyperliquid now give the app's own steps: Perps → Deposit, and the Perps section's move back for the reverse. There is no address to copy. The first ticket was cancelled unused.

## 2.33.0: the wallet law

The owner adopted the wallet law for the whole ecosystem (`docs/WALLET-LAW.md`):
1. Deposits and withdrawals are the owner's only.
2. Wallet security, links between accounts, and transfers from one to another are Metyu's job, on the owner's command and approval.

- **`metyu-wallet-law.js`:** the law's two articles, `MOVE_PATTERNS`, `transferTicket`, `approveTicket` and `lawCheck`.
- **Preflight:** a new code check, `wallet-law`. CI fails if code that could move money appears: Hyperliquid fund actions, `approveAgent`, Solana transfer instructions or wallet send calls.
- **Transfer tickets** (`scripts/transfer-ticket.js`):
  - only between the owner's linked accounts (Fomo ↔ Hyperliquid), in USDC, at most $100 into the dedicated Hyperliquid account;
  - made only on the owner's command, approved only by `onaylıyorum <id>` within 24 h;
  - always `sent: 0`: the owner signs in their own app.
- **Chain verifier:** it now publishes the time of the last deposit and the last withdrawal (times, never amounts).
- **Watchdog:** it alerts the owner for 24 h after any withdrawal from the perps account.
- **Daily report:** a "Wallet law" line.
- CLAUDE.md, SECURITY.md, STEWARD.md and the readiness page record the law.

## 2.32.0: Polymarket hold check: early exits against holding to resolution (information only)

- Every Polymarket position closed before its market resolved (stop, edge gone, kill-switch, liquidation) is now remembered. When its market resolves, the agent records what holding would have paid next to what the exit made, and logs a `HOLD-CHECK` line.
- `status.holdCheck` and the daily report show the totals and a bootstrap 95% interval of the difference per $1 of margin. The verdict stays `collecting` until 30 early exits have resolved.
- Nothing trades on it: the exit rules are unchanged, and a test checks that the check moves no money and no position. The pre-registered test is in `research/README.md`.
- Polymarket history entries now carry the market `id`.
- **Why.** A one-off look on 3 Dec 2026 found 10 resolved early exits: −$593 as exited, −$400 had they been held. The difference came from 3 trades, and the exits also cut 4 losers that got worse. That is too few to decide, so the agent now collects the evidence itself.

## 2.31.0: super agent, phase 5: news (GDELT), information only, recorded for a future test

- The agent reads GDELT every hour, with two requests spaced 6 s apart, as GDELT asks: the average tone of English crypto news over 24 h, and the five latest headlines.
- `status.news` and the daily report show them. Nothing trades on them, and a test checks that news never changes a trade.
- Headlines are untrusted data. They are kept as plain, trimmed text with markup and control characters removed, and only https links are kept. Their text is never followed.
- **Why information only.** GDELT's search covers just the last 3 months, so no news rule can be tested on 2 years now. The agent records each complete day's tone (`news.days`, up to 400) to build its own history. The test is pre-registered now, in `research/README.md`, to run once 180 days exist.
- This sandbox's shared address is rate-limited by GDELT, so the live read is verified on the server (Railway) after deploy.

## 2.30.1: the Live Board always opens on two screens

- The board now opens on exactly two screens, as the owner asked:
  - the live overview: the two wallets, the market line, the six tiles and the open positions;
  - the terminal.
- The last 24 hours, the real-money path and all other panels are hidden.
- **All panels** now lasts for one visit only and is never remembered. A device that had saved the full layout opens simple again.
- Service worker cache `metyu-shell-v14`.

## 2.30.0: super agent, phase 4: macro (the dollar and gold), information only

- **Sources.** FRED, Stooq and CoinGecko refuse automated readers from cloud addresses (FRED returns an empty reply), so the S&P 500, the VIX and oil have no source yet. Kraken's public daily bars work: EUR/USD (the dollar) and PAXG/USD (tokenised gold), 720 days each.
- **Research** (`research/macro.js`, pre-registered and committed before any result). A strong dollar is risk-off: no long while EUR/USD fell more than 2% over 20 complete days. A weak dollar is risk-on: no short while it rose more than 2%. The adoption rule was set in advance: at least 4 of the 5 positive strategies better in both tiers, and none worse by more than 0.01R.
- **Result: not adopted.** Only 3 of the 5 improved in both tiers, and the worst change was −0.028R (`emaCross4hMood`, core). The satellite tier improved a lot (+0.02 to +0.08R) and the core tier was mixed. The rule is the rule.
- **Information only.** The agent reads both pairs every 6 hours. `status.macro` and the daily report show the dollar's and gold's 20-day change. Nothing trades on them, and a test checks that a strong dollar does not stop a long.

## 2.29.0: super agent, phase 3: the economic calendar (quiet around the Fed)

- **Research** (`research/events.js`, pre-registered and committed before any result). The source is the Federal Reserve's own FOMC calendar. No new position is taken from 24 h before a statement to 6 h after it. The rule was run once over 2 years: 16 statements, 30 coins, both tiers, through the engine's walk-forward.
- **Result.** Every positive strategy improved in both tiers, but only slightly (+0.004 to +0.009R). Out of sample, the trades that were held through a statement averaged **−0.21R** (191 trades), against −0.06R for all the others.
- **Adopted as one shared entry rule**, applied the same way in training (`backtest`, `events: true`) and live. The rule's own wording would have added five filtered copies of the strategies, which would have grown the gate's family from 18 to 28 tests. That bloat is avoided, so `familySize` stays 18.
- `FOMC_STATEMENTS` holds 2021–2027 from the Fed page, in UTC with US daylight saving. `eventNear` and `nextEvent` are new. Live signals inside the window are logged as WATCH and skipped. `status.events` shows `next`, `quietNow` and `knownUntil`, and so does the daily report. The steward adds each new year when the Fed publishes it (docs/STEWARD.md).
- **CPI is not covered.** bls.gov refuses automated readers (HTTP 403), so CPI release dates have no checkable source yet.

## 2.28.1: a simpler Live Board (the owner's choice)

- The simple board, which is the default, now shows only:
  - the two real wallets;
  - the live figures: equity, today and open/unrealized;
  - the open positions;
  - the terminal.
- The market line, the evidence gates, the real-money status and path, health and the last 24 hours moved under **All panels**. They are still on the page, one tap away.
- Service worker cache `metyu-shell-v13`.

## 2.28.0: super agent, phase 2: never join a crowded side (Hyperliquid funding)

- **Research** (`research/crowding.js`, pre-registered and committed before any result). The crowd is read from each coin's mean hourly Hyperliquid funding over the previous 24 hours. A long is skipped above 0.00375%/h (crowded, paying longs). A short is skipped below 0 (crowded, paying shorts). The filter was run once over 2 years, 30 coins and both tiers. It lifted 6 of 7 strategies in at least one tier.
- **Adopted by the pre-registered rule** (better than plain AND positive in both tiers), as two **learning candidates**:
  - `emaCross4hCrowd`: core +0.042R (220 trades), satellite +0.068R (226);
  - `trend4hCalmCrowd`: core +0.034R (228), satellite +0.075R (220).

  Both intervals include zero, so only forward trades can prove them. `familySize` goes to 18 (9 × 2), and every gate is corrected for the larger family. The gate itself is unchanged.
- **Agent.** It fills the funding history in a local `data/funding.json` file (several MB, never published): 10 read-only requests per tick, then one per coin per hour. It retrains as soon as every coin is filled. Until then, the filter stays out of the way. The status and the daily report show `crowd` (coins ready out of total).
- The research script had a bug: it filtered `trend4hCalm` twice, the second time at the 1h timeframe of its inner call. This was fixed before adoption. The corrected run matches the engine's own numbers exactly.

## 2.27.0: the Live Board shows both real wallets

- The overview now always shows both real wallets: **1 · Main wallet (Solana)** and **2 · Fomo perps (Hyperliquid)**. When both are read, it also shows their combined total. A line that is not linked has a **Link →** button. It opens all panels and puts the cursor in the right field.
- **One-step linking.** The sealed account snapshot now carries the two public addresses, inside the encrypted box only. Unlocking **My account** with the board passphrase links both wallets on the device. They are kept in that browser only, as with linking by hand.
- Before the perps account is linked on the device, its line shows what the server sees: the open-position count and the chain check (for example "0 open · chain ✓ reconciled"). The status carries `accountPerps` for this, with counts and the chain status only: no address and no amount.
- Service worker cache `metyu-shell-v12`.

## 2.26.1: lesson of 3 Dec: the profit lock gets a 0.5R step, and the incident becomes a test

- Replaying the real 3 Dec incident showed that the 0.75R/1R lock saved only 2 of the 5 trades. The other three peaked at 0.62–0.73R on closes.
- The lock now has a first step: at 0.5R the stop goes to +0.1R. On the 2-year training window this changed the mean by +0.013R per strategy against the two-step lock.
- `docs/LESSONS.md` is new. Each incident gets its numbers, its root cause, its fix and a test.
- `tests/fixtures/incident-2026-12-03.json` holds the five trades' real 5-minute bars. A test replays them and fails if a later change lets them close at zero again.
- `backtest` and `train` accept `profitLock`, so tests can isolate other effects.

## 2.26.0: market mood (Fear & Greed), and a mood-filtered strategy

- The crypto agent now reads the crypto Fear & Greed index: public, read-only, refreshed every 6 h, with a full history since 2018 for training. A day's value is used only after the day has ended.
- `status.mood` publishes the current reading, and the daily report shows it and what it blocks.
- New learning candidate `emaCross4hMood`: the 4h EMA cross, but no short below 25 (extreme fear) and no long above 75 (extreme greed).
  - On the 2-year training window: core +0.10R and satellite +0.07R. The unfiltered cross: +0.02R and +0.04R.
- `familySize` 12 → 14. The gate is unchanged. Details in `research/README.md`.
- Equity, dollar, gold and oil sources refuse cloud readers. News (GDELT) has no cheap history. Both come later, as information first.

## 2.25.0: profit lock

- New exit rule `RULES.profitLock`. When a trade's best close reaches +0.75R in profit, the stop moves to +0.25R; at +1R it moves to +0.5R. A trade that was well in profit no longer closes at zero.
- On 3 Dec, five shorts that had been $18–32 in profit closed at about zero. The ATR trail kept the stop at the entry price until a trade gained more than 2.5 ATR.
- On the 2-year training window the lock changed the mean by −0.001R (neutral). It applies the same way in backtests, the gate and live paper trading, and the ATR trail still runs on top of it. Details in `research/README.md`.

## 2.24.1: profit given back, measured

- Every closed crypto trade records `peakR`: its best close while open, in R.
- The daily report adds a line: how many trades that were 0.5R or more in profit ended at or below zero, with the mean peak and the mean exit.
- Research (owner's observation, 3 Dec):
  - On the last 142 live trades, 35% of those that reached +0.5R ended at or below zero.
  - On the 2-year training window, capping targets at +1R in a range changed the mean by +0.007R, which is noise. A break-even stop at +0.5R changed it by −0.016R.
  - The exits are unchanged. The problem is the edge of the entries. Details in `research/README.md`.

## 2.24.0: a market-regime filter for the 4h trend (learning candidate)

- New strategy `trend4hCalm`: the 4h trend pullback, skipped while Bitcoin's 4-hour trend reads "range".
- On the training window it improved the 4h trend in both tiers: core −0.06 → −0.02R, satellite −0.04 → +0.05R. The same filter made the breakout worse and the 1h trend only less negative; both stay unfiltered.
- It was chosen after seeing that window, so it trades in the learning book only, until its own gate decides on forward trades.
- `familySize` 10 → 12: the gate's correction now covers 6 strategies in 2 tiers. Details in `research/README.md`.

## 2.23.1: one-page real-money readiness

- `docs/REAL-MONEY-READINESS.md` lists:
  - where each of the 10 plan steps stands, and what has already been built read-only;
  - the two missing conditions, with the earliest possible date;
  - what the decision day (7 Dec) tests;
  - the owner's decisions on record from the conversations.

## 2.23.0: chain verifier, read-only (real-money plan §7)

- `metyu-verify.js` reads the linked Hyperliquid account's own records through the public `/info` endpoint only, never `/exchange` and never a key:
  - the clearinghouse state, spot balances, fills, funding, and the deposit and withdrawal ledger.
- It checks that account value = net deposits + realized P&L − fees + funding + unrealized P&L, to the cent, with perp and spot USDC together.
- It counts the fills that came from Metyu, by client order id. There are none until step 9, so it runs in "observe" mode.
- A history longer than Hyperliquid returns, or a ledger entry it cannot classify, makes the result "partial", never a guess.
- The account sync runs it on every sync: amounts stay sealed, and the status and counts are public (`perps.chain`). The daily report shows them.

## 2.22.0: the strategy lab grows to 8 families

- The weekly strategy lab (`metyu-lab.js`) now tests 8 families, 32 variants: MACD momentum, narrow-range breakout and Keltner trend are new.
- All three new families passed the promotion rule on the 2018–2024 episodes, then lost in both tiers on the training window. They are recorded as rejected (`REJECTED`, `research/README.md`), and the engine and the evidence gate are unchanged.

## 2.21.6: fewer rate-limit errors from Hyperliquid

- A 429 from the venue now waits as asked before its one retry: `Retry-After`, capped at 10 s, or 3 s when the header is missing. Before, it waited 0.8 s, which is too short for a rate limit.
- On Railway the tick runs every minute, so the 4 order-book probes now run on every 5th tick only. That is the same coverage as the GitHub 5-minute tick, with a fifth of the requests from a shared cloud address.

## 2.21.5: range research, round 2 (none formed)

- `research/range-v2.js` tests two new ideas for flat markets on the 2018–2024 episodes: reversion gated by Bitcoin's range regime, and a cross-sectional, market-neutral long-short.
- Neither earns after costs, so nothing changes in the engine or the gate. Results are in `research/README.md`.

## 2.21.4: why the account sync failed, where the owner can see it

- Since the runner moved to Railway (1 Dec 2026, 19:31 UTC), the wallet has not been re-verified. The reason was only in Railway's log, out of sight.
- A failed sync now keeps the last verified `account-public.json`, so its `verifiedAt` ages and the lock stops counting it after 24 h as before.
- The failure now also adds `lastError` and `lastErrorAt` to that file. The reason is redacted and short, with no secrets.
- The daily report shows it ("⚠ last sync failed: …"). So does the watchdog once the link is stale.

## 2.21.3: settings pasted on a phone

- `scripts/realtime.sh` trims spaces and line breaks around `GH_TOKEN` and `GITHUB_REPOSITORY`.
- `scripts/repo-vars.js` refuses a token that holds characters a GitHub token never has, and says so: "paste the token alone". This happened on Railway on 1 Dec 2026: a word typed after the token ended in a Turkish "ı", and the result was a cryptic ByteString error.
- `docs/PHONE-SETUP.md` records the Railway runner and where its setup stands.

## 2.21.3: a link to the Railway portfolio

- **The board links to the 24/7 metyu portfolio.** Its top navigation gains "Metyu portfolio (Railway)", which opens https://metyu-production.up.railway.app in a new tab (`noopener noreferrer`). The board itself is unchanged.

## 2.21.2: a forgiving installer for Termius

Lessons from the owner's first Termius install (30 Nov 2026):
- **A wrong paste is caught.** A paste that does not start with `github_pat_` or `ghp_` gets a plain message before GitHub is asked.
- **Three tries.** The installer no longer exits on a refused token; it asks again, up to three times.
- **The rest of a refused block is discarded.** The address, empty line and passphrase never reach the shell, where they would have run as commands and stayed in its history.
- **`metyu` comes first.** The command is installed with the code, before the settings, so `metyu ayar` exists even when the settings step fails.
- **Clearer errors.** `repo-vars.js` explains HTTP 401: the token is wrong, expired or deleted.

## 2.21.1: `metyu` commands for the phone (Termius)

- The owner runs the server from Termius on an iPhone, so the installer now adds a short command, `/usr/local/bin/metyu`:
  - `metyu durum`: running or not, last tick and publish, equity, the real-money lock;
  - `metyu log`;
  - `metyu guncelle`: pull the latest code and restart;
  - `metyu yeniden`, `metyu dur`, `metyu basla`;
  - `metyu ayar`: enter the settings again, hidden.
- It never reads or prints the settings.
- `docs/PHONE-SETUP.md` records what works in Termius: short typed commands and one paste.

## 2.21.0: Metyu from a phone only

- The owner runs Metyu from an iPhone, with no computer. Installing a server from the phone's terminal leaked a token twice, so the phone setup now has **no terminal**:
  - `Dockerfile` and `.do/deploy.template.yaml` run the real-time runner as a DigitalOcean **App Platform worker**, created from a web form;
  - each setting is pasted into its own encrypted field;
  - updates are one "Deploy" button.
- `docs/PHONE-SETUP.md` covers:
  - the phone architecture: control by repository variables, the board, runner 1 = GitHub + cron-job.org, runner 2 = App Platform;
  - the rule that secrets go only into their own form field.
- Virtual money only. The container runs as a non-root user, holds no state, and contains no secret values.

## 2.20.2: install from the phone (DigitalOcean user data)

- `deploy/install-vps.sh` also runs **unattended**: with `METYU_GH_TOKEN` (and optionally `METYU_SOLANA_ADDRESS`, `METYU_PERPS_ADDRESS`, `METYU_PASSPHRASE`) in the environment it asks nothing. A Droplet's "User data" box, a normal web form where pasting works on a phone, can install everything with no terminal typing. The token is still checked before it is saved, and the variables are unset afterwards.
- The service cannot reach the cloud metadata address (`IPAddressDeny=169.254.169.254/32`), where the user data stays.

## 2.20.1: one-line VPS install

- `deploy/install-vps.sh` sets up the real-time runner on a fresh Ubuntu 24.04 server with one `curl … | bash` line, for example from DigitalOcean's Web Console. It installs:
  - packages, Node 22 and a firewall (SSH only);
  - the code in `/opt`.
- It asks for the settings and starts the hardened service.
  - Settings are typed hidden and stored only in `/etc/metyu/secrets.env`, mode 600.
  - The GitHub token is checked before it is saved.
  - It never asks for a seed phrase or a private key.

## 2.20.0: the real-time runner catches up (VPS)

- `scripts/realtime.sh` now runs the crypto tick with **the same settings as the GitHub workflow**: Hyperliquid prices, 2 years of training data, retraining every 12 h, the weekly history test and strategy lab, and 4 order-book probes a tick. Before, it ran the old defaults.
- **The phone controls work on the server.** `scripts/repo-vars.js` reads `METYU_PAUSE`, `METYU_LIVE_APPROVED`, `METYU_RESET_HALT` and `METYU_RUNNER` from the repository variables every 5 minutes. Only those names are read, and only values with safe characters are kept. Deleting the approval variable withdraws the approval on the server too.
- **One writer.** The runner waits until `METYU_RUNNER=external` is set, gives a running GitHub tick 5 minutes to finish, then takes the published state. It stops when the variable is removed.
- The ticks never see the account settings (`HYPERLIQUID_ADDRESS` added to the list kept from them).
- `docs/VPS-SETUP.md`: the steps for the owner's Hetzner server. The token is fine-grained: this repository only, with Contents read-write and Variables read-only. Secrets stay in `/etc/metyu/secrets.env`.

## 2.19.2: chain verification design

- `docs/LIVE-TRADING-ARCHITECTURE.md` §7: the real-money record must equal the chain. Every tick:
  - every order has a matching fill on Hyperliquid's chain, and every fill has an order;
  - equity equals net deposits + realized P&L − fees ± funding + unrealized P&L, to the cent;
  - Metyu's P&L equals the chain's;
  - every deposit is matched to the Fomo wallet on Solana, and every withdrawal arrives back there;
  - positions agree.
- On any mismatch, new orders stop, the board shows a red banner, and only the owner can resume.
- Design only. The read-only verifier is built with step 8, and the first real order waits until it passes on the funded account.

## 2.19.1: money flow design

- `docs/LIVE-TRADING-ARCHITECTURE.md` §6: the owner's Fomo wallet (its Solana address) is the main wallet (treasury). Deposits go from it to the dedicated Hyperliquid account and withdrawals come back to it, **only by the owner's hand**. Metyu holds no key that can move funds, and no deposit, withdrawal or bridge code is added. Design only; the read-only funding ledger (real P&L net of deposits, the amount above the $100 cap) is built with step 8.
- Board: the real wallet line and panel are labelled **Main wallet · Fomo (Solana)**.

## 2.19.0: the owner's approval record (step 6)

- Step 6 of the real-money path: a **checkable approval record that expires**. It is the repository variable `METYU_LIVE_APPROVED`, which only the owner can set (Settings → Secrets and variables → Actions → Variables); a chat message never counts. Format: `2026-11-27..2026-12-27 25/100/50/1x hyperliquid`.
- `liveApproval` checks it on every tick. It counts only while it is current (UTC, through the until day), at most 31 days long, and only with limits that equal `LIVE_LIMITS` exactly (raising a limit is a reviewed PR, not a new variable). The venue must be Hyperliquid.
- It is one of the six conditions only. It sends nothing, it is not an approval for the order adapter (step 9 still waits for 6/6 and the owner's separate approval), and the evidence gate is unchanged. The status publishes the dates and limits (`status.approval`), and the board's path shows step 6 as done or why it is not valid.

## 2.18.1: the board follows the venue

- When the agent trades on Hyperliquid (`status.execution.venue`), the board re-marks open positions every 10 s at **Hyperliquid's own prices**: one public `allMids` read for every coin, with `kPEPE` divided by 1,000. It falls back to Coinbase's ticker only for a coin Hyperliquid does not list (QNT) or when Hyperliquid cannot be reached.
- The overview's heading says where the prices come from, for example "live Hyperliquid + Coinbase prices". The crypto panel's status line says "live Hyperliquid prices".
- The execution line adds the median price gap to Coinbase.
- The disclaimer lists Hyperliquid among the read-only sources. Service worker cache `metyu-shell-v11`.

## 2.18.0: paper trading at Hyperliquid's own prices

- Until real money is allowed (6/6 and the owner's separate approval), organic trading stays virtual, on the target venue. With `--venue hyperliquid`, **entries and marks now use Hyperliquid's own prices** (`allMids`, one request a tick). The paper record becomes a rehearsal of trading there.
- `kPEPE` is quoted per 1,000 PEPE and is divided by 1,000. QNT, which Hyperliquid does not list, keeps its Coinbase price.
- Signals and exit replays still read the Coinbase bars. The basis between the two is recorded per coin (`status.execution.coins[*].basis`, median of the last 48).
- If Hyperliquid's prices fail, the tick uses the Coinbase prices and logs it. Read-only: `POST /info`, never `/exchange`.

## 2.17.1: a Polymarket plan, parked; Hyperliquid stays the target (design only)

- `docs/LIVE-TRADING-ARCHITECTURE.md` gets **Part B: the Polymarket agent**. Asked to choose between the two, Claude kept **Hyperliquid (Part A) as the target**: it has a trade-only agent key that cannot withdraw, while Polymarket has none, and its evidence builds faster. Polymarket is parked. Fomo stays a read-only wallet and data view.
- **Facts from Polymarket's docs:**
  - CLOB orders need a wallet's private key (L1 EIP-712 for credentials, a wallet signature on every order);
  - there is **no trade-only key**;
  - one API key per wallet;
  - there are geoblock tiers (blocked, close-only).
- **Design:**
  - a dedicated small EOA wallet (≤ $100 USDC on Polygon), with its key only on the VPS;
  - a separate, reviewed order adapter that checks the geoblock before every order (never used to get around the owner's own country rules), re-checks readiness, enforces `LIVE_LIMITS` and reconciles every tick;
  - Fomo stays a read-only wallet and data view.
- **Steps B1–B9.** B3–B5 only compute and can be built now: Polymarket readiness, tickets and a Polymarket strategy lab. Nothing is built yet; no order code.

## 2.17.0: the strategy lab runs every week

- As the owner asked, strategy development is now part of the automation. **`metyu-lab.js`** (moved out of `research/strategy-lab.js`, which is now a thin command-line tool) runs every week with the history stress test, on the same episode bars. It costs about 2 seconds.
- It runs 5 families and 20 variants against the pre-registered promotion rule. Each promoted variant is labelled: in the engine, rejected on the training window, or **NEW CANDIDATE**.
- The results appear on the board (crypto panel, "Strategy lab"), in the log (`LAB`) and in the daily report.
- **Adoption stays reviewed.** The lab never adds a strategy by itself: trying variants automatically and keeping the winners would be multiple testing the gate cannot see. The daily steward judges a new candidate on the training window and adds it only if it is not proven to lose (`docs/STEWARD.md`).

## 2.16.0: the strategy lab; the 4h EMA cross joins as a learning candidate

- **`research/strategy-lab.js`**: 5 different strategy families (20 variants: channel breakout, volatility squeeze, RSI-2 deep pullback, EMA cross, exhaustion fade), run on the 2018–2024 episodes against a promotion rule written down before the run. Two families were promoted.
- **On the training window**, the 4h channel breakout lost (−0.11R / −0.13R) and was dropped. The 4h EMA 20/50 cross came out undecided (−0.01R / +0.03R). It is added as `emaCross4h`, the first new family since the start. It trades the learning book only until its own gate opens.
- The gate's family is now 5 × 2 = 10 (a slightly stricter correction). Written up in `research/README.md`.

## 2.15.1: research: exits and profit-taking (rejected); the 4-year test

- **Exits.** `research/exit-study.js` compares seven exit rules on the same entries over the 2018–2024 episodes.
  - Letting winners run (no fixed target) looked best there: +0.127R vs +0.070R, better or equal in every kind of market. Taking profit earlier always hurt.
  - On the training window it did not replicate: 2 strategies improved, 4 got worse, no gate opened, and satellite trend would have left the learning book.
  - The engine keeps its exits. Written up in `research/README.md`.
- **The 4-year test** (owner-approved, then declined by the owner after seeing it): training on about 4 years opened no gate and proved core trend a loser (95% interval below zero). That would have cut the learning book's experience, and one training took 10.5 minutes. The data window stays at about 2 years.

## 2.15.0: more experience for the learning book

- As the owner asked, the agents should gain experience faster. Over the last 134 hours the learning book opened 36 trades and skipped **116 signals only because its 8 slots were full**.
- The learning book now holds up to **16** positions, with its side-risk budget raised from 2% to **4%**. Risk per trade is unchanged at 0.25%.
- **New:** the learning book gets its own margin budget, **30% of equity**, inside the shared 60%. Research trades can never take the margin a proven strategy needs.
- Virtual money only. The evidence gate, the normal book's limits and the real-money lock are unchanged; learning trades still never count toward the lock.

## 2.14.2: research: range-market strategies (none formed)

- To speed up the evidence honestly, two range-market ideas were tried on the 2018–2024 episodes only: failed-breakout fades and range reversion, each on 1h and 4h bars, with and without a trailing stop (`research/range-hypotheses.js`). None earned across the episodes (best overall −0.04R). The one positive cell rests on 7 trades. None was sent to the gate, which stays unchanged. Written up in `research/README.md`.

## 2.14.1: the state push is retried

- One tick in the last 24 h (25 Nov 16:00 UTC) failed to publish: GitHub answered the push with a transient "fatal error in commit_refs_rules". When the push fails, the next tick restores the previous state, so that tick's work is lost. `scripts/publish-state.sh` now retries the push up to 4 times, pausing 5, 10 and 15 s between attempts, before failing (`METYU_PUSH_ATTEMPTS`, `METYU_PUSH_DELAY`).

## 2.14.0: the path to real money on the board (steps 4 and 5)

- **Tickets** (`ticketOf`): each shadow order (a normal-book signal under `LIVE_LIMITS`) becomes the order the future adapter would send. A ticket holds the Hyperliquid coin, side, dollars, an IOC limit 0.3% from the signal price, stop, target and a 15-minute expiry, plus **what blocks it**: the real-money lock, an unlisted coin, and always "no order adapter (step 9)". It is computed only, and `sent` is always false.
- **The ten steps** (`realMoneyPath`) from `docs/LIVE-TRADING-ARCHITECTURE.md`, with where things stand: done, the owner's step, waiting for the evidence, or later.
- Step 2 (legality of perps where the owner lives) is marked **skipped by the owner**: the responsibility stays with the owner.
- Step 3: the owner chose **a small cloud VPS** as the host. It is rented only when step 8 comes (nothing runs there before a gate opens).
- **Board overview:** "Real money · orders that would be sent" lists the latest tickets marked NOT SENT with their reasons, or says why there are none. A "Path to real money" line names the current step and expands to the ten steps. Both are on the simple board.

## 2.13.1: the real-money plan without manual entry

- As the owner chose, `docs/LIVE-TRADING-ARCHITECTURE.md` drops the manual-entry stage. Stage 1 is now supervised automation on a dedicated Hyperliquid account: one trade-only, expiring agent key on the owner's computer or a small VPS, and a separate, reviewed order adapter that enforces `LIVE_LIMITS` itself. Stage 2 is scaling, on a new approval.
- §3 lists the 10 steps in order, saying who does each and what it needs. Steps 4–6 (tickets, the board panel, the approval record) only compute and can be built now; the adapter waits for 6/6 and the owner's separate approval.

## 2.13.0: research: the funding carry passes the gate, but it is small

- `research/funding-carry.js` reads 2 years of Hyperliquid's real hourly funding for 30 coins and tests a delta-neutral carry: hold the coin, short its perp, collect the funding. Costs are expensive on purpose (0.59% per round trip).
- **Always holding** earned 5.6%/yr on notional across all coins, and 6.7%/yr on BTC/ETH/SOL. The corrected weekly interval is above zero in both calendar years. It is the first return source here that passes the gate.
- **It is small:** about 3%/yr on capital at 1x, and year 2 was half of year 1. It is written up in `research/README.md` as a low-risk way to prove the real-money pipeline, not a way to high profits. Nothing trades it yet.

## 2.12.1: the real-money architecture (design only)

- `docs/LIVE-TRADING-ARCHITECTURE.md`: how real trading through Fomo would work, in three stages. Stage 1: order tickets on the board, placed by hand in Fomo and reconciled read-only, with no keys. Stage 2: supervised automation on a dedicated Hyperliquid account, with a trade-only, expiring agent key on the owner's own machine and a separate, reviewed order adapter. Stage 3: scale. It lists the exit criteria for each stage and the decisions only the owner can make. Nothing is built; no order code.

## 2.12.0: link the Fomo perps account on the board

- As the owner asked, the perps account can be linked **on the Live Board**, without a GitHub secret, just like the Solana wallet.
  - Paste the public 0x address in the wallet panel ("Fomo perps account").
  - It stays in that browser only (`localStorage`). The board reads Hyperliquid's public `POST /info` directly: account value, open positions, spot USDC, approved API agents.
  - The overview shows a "Fomo perps" line next to the wallet.
- **Shared code.** The address check and the reader moved to `metyu-wallet.js`, so the board and `account-sync.js` (the optional `HYPERLIQUID_ADDRESS` secret) use the same code.
- **Safety:**
  - a Solana address is refused with the reason;
  - `looksLikeSecret` now also catches an EVM private key (64 hex), which any board field wipes at once with a loud warning;
  - the address only ever goes to Hyperliquid;
  - the order endpoint `/exchange` is never called (the preflight also guards this).
- CSP `connect-src` adds `https://api.hyperliquid.xyz`. Service worker cache `metyu-shell-v10`.

## 2.11.1: a bad perps address never breaks the wallet link

- The first `HYPERLIQUID_ADDRESS` value was refused as "not a 0x address" (the value itself is never shown). Because the refusal happened while choosing the provider, it also stopped the Solana wallet sync, and the account link went stale.
- `checkHyperliquidAddress` now:
  - forgives surrounding spaces, newlines, quotes and a missing `0x`;
  - names what is wrong without ever repeating the value: empty, a Solana address, a wrong length, not hex, or loudly a **private key** or **recovery phrase**, with the advice to delete the secret and move the funds;
  - lets a bad perps value only mark the perps part as not linked (`account-public.json` → `perps: { linked: false, error: "address <kind>" }`); the wallet keeps syncing.
- The daily report shows the Fomo perps account line.

## 2.11.0: Fomo integration: the perps account, read-only

- Fomo has no public trading API. Its perps trade on Hyperliquid, from the owner's account with a public 0x address. Metyu now **reads** that account, as it reads the Solana wallet: by its public address, with no key and no signing.
- **`account-sync.js`:**
  - With the new secret `HYPERLIQUID_ADDRESS`, `hyperliquidAccount` reads `clearinghouseState` (account value, withdrawable, open positions with side, size, entry, P&L, leverage and liquidation), `spotClearinghouseState` (USDC) and `extraAgents` (API agents allowed to trade for the account).
  - It uses only `POST /info`.
  - The perps account rides along with the Solana provider, or stands alone.
- **Private by default:** the detail is sealed with the board passphrase. `account-public.json` gets only counts (`perps: { linked, positions, agents }`). The address is redacted from every log, and a 64-hex private key is refused as an address.
- **Board:** the unlocked account panel shows a "Fomo perps (Hyperliquid account)" block: account value, withdrawable, spot USDC, each position, and a warning when API agents may trade for the account.
- Still no order code. Metyu cannot place a trade in Fomo or on Hyperliquid.

## 2.10.0: the venue: Hyperliquid perps (read-only)

- The owner chose the short-selling path, on a venue reachable from where they live (not Turkey: Turkish rules ban crypto derivatives and shorts for residents). Hyperliquid perps are the venue the Fomo app's perps route to, and they publish their data openly.
- **`--venue hyperliquid`:**
  - **Order books.** The execution check reads Hyperliquid's own order books (`l2Book`) instead of Coinbase spot.
  - **Funding.** One `metaAndAssetCtxs` request per tick records every coin's funding rate. After 6 readings, the median absolute rate times 8 replaces the 0.01% per 8 h floor when higher. Received funding is never credited.
  - **Listing.** QNT is not listed on Hyperliquid. It is never asked for, and the board, `status.execution.unlisted` and the preflight name it.
  - **Venue switch.** Samples from another venue are dropped when the venue changes.
- **Transport:** `getJson(url, body)` POSTs a JSON body, used only for the read-only `/info` endpoint.
- **Preflight:**
  - fails the build if `hyperliquid.xyz/exchange` (the order endpoint) appears in the source;
  - on a perps venue, replaces the spot check with venue coverage: how many recent trades were on coins the venue lists.
- **Shadow orders** record whether the venue lists the coin (`venueOk`) next to the old spot flag.
- **First reading (25 Nov 2026):**
  - Hyperliquid's books are deeper than Coinbase spot for most coins; every coin fills a $5,000 order within 20 levels.
  - Only RENDER and ALGO (~0.10%), ZRO and TIA (0.06–0.07%) cost more than the 0.05% floor.
  - Funding is mostly 0.00125% an hour (0.01% per 8 h, which shorts receive); ZRO is at 0.021% per 8 h.

## 2.9.1: the real-money preflight

- **`scripts/preflight-live.js`**: one checklist for a real-money release, run against the code and the published state; it sends nothing.
- **Code checks (must always pass):**
  - no order, cancel, withdraw or signing call in any source file;
  - `LIVE_LIMITS` ($25 / $100 / $50 / 1x), the cost floors, the gate's bars (30 trades, 12 weeks, the multiple-testing correction) and the kill-switch unchanged;
  - no key, token or recovery phrase in the repository.
  - `tests/preflight.test.js` runs these on every CI run, so order code or a committed key fails the build.
- **Readiness checks:** the six conditions, shadow orders never sent (exit 1 if one ever was), the linked account read-only, fresh and without token approvals, and order-book costs measured for every coin.
- **Spot reality.** The first run found that 82 of the last 84 trades were SHORT (+$574.80). A spot account could have placed only the 2 LONG trades (−$27.85). A real-money release needs a venue that allows shorts, or the strategies' long side must pass the gate on its own. The owner has to decide this (SECURITY.md, go-live checklist step 2).
- The daily steward runs the preflight every morning (docs/STEWARD.md).

## 2.9.0: execution realism: costs from real order books

- Real-money preparation: the paper results must not be better than real trading could be. A first measurement of all 31 Coinbase order books, for a $5,000 paper-size order, found:
  - the core coins cost at most about 0.08% per side;
  - several newer coins cost 0.10–0.30% (PEPE 0.14–0.30%, ZRO 0.20%, RENDER 0.16–0.19%, ALGO 0.15%, FET 0.15%), against the 0.05% the agent assumed.
- **Measured costs.** Every tick the agent reads 4 order books in turn (`--exec-probes 4`; about every 2 hours per coin): half the spread, plus the depth a $5,000 order walks. After 6 samples, the median of the last 48 replaces the 0.05% slippage floor when it is higher. It is used for sizing, marks, exits and the walk-forward training, so the evidence gate judges each coin at its real cost. A book too thin to fill counts at the 1% cap.
- Costs never go below the floor, so the gate can only get stricter. Shown on the board (crypto panel, "Execution check") and in the daily report; `status.execution` lists every coin.

## 2.8.1: the market at a glance; a hypothesis tested and rejected

- **Market reader.** `marketTrendSeries`, `marketTrendAt` and `marketSummary` read Bitcoin's 4-hour trend, each known only at its bar's close, plus breadth (coins trending up, down or sideways). The overview shows one line, for example "Market: BTC 4h downtrend for 3 days · coins 29 down · 2 range · 0 up". Strategies can read the market through the backtest and live context.
- **Tested and rejected: the market-aligned breakout.** The range breakout taken only in BTC's 4h direction looked better on the 2018–2024 episodes (+0.19R vs +0.08R). On the training window it lost more than the plain breakout (core −0.17R over 773 trades, 95% interval below zero), so it was not added; the gate's family stays 4 × 2. Written up in `research/README.md`.
- Test fix: the vault test's "ciphertext only" check now looks for quoted keys that base64 cannot contain. The old check (the text "BTC") could match a random ciphertext.

## 2.8.0: market history: the strategies tested in 13 past episodes

- **`metyu-history.js`**: a catalogue of the crypto market's big past episodes (2018 to mid-2024), each dated and typed as a crash, bear market, bull run or flat range, with a short factual note. Examples: the 2018 bubble burst, the COVID crash, May 2021, Terra/LUNA, Celsius/3AC, FTX, the USDC depeg, the 2023 range, the spot ETF rally and the 2024 yen carry unwind.
- **Stress test**: every week, and whenever training picks new parameters, the agent replays its current strategies through each episode on real Coinbase hourly bars (BTC, ETH, LTC, BCH, LINK), all costs included. Only trades opened inside an episode count. All episodes lie before the 2-year training window, so this is out-of-sample.
- **First result** (current parameters): the trend and breakout strategies earn in crashes and bear markets (crash: breakout +0.41R over 185 trades, trend +0.24R over 128) and lose in flat ranges (trend −0.20R, breakout −0.23R); range reversion loses in most kinds. The edge Metyu shows today comes from falling markets, which explains why it is mostly short now.
- Shown on the board (crypto panel, "History test"), in the daily report and in the log (`STRESS`). Information only: no gate, size or rule changes.
- Training every 12 hours instead of 24 (`--retrain 12`).

## 2.7.0: fresh data on the board

- **No stale CDN copy.** raw.githubusercontent.com serves the branch files with `max-age=300` and ignores the query string, so the board could show the agent's state up to 5 minutes late. `metyu-fresh.js` asks the GitHub API which commit `autopilot-data` points at (the SHA only, revalidated by its ETag) and reads the files at that commit, an immutable URL that is never stale. The board now sees a publish within about 90 seconds.
- **Within GitHub's limits.** At most one API check every 90 s (≤ 40 an hour, under the 60/hour unauthenticated limit), shared by every file; a rate limit pauses the checks until GitHub resets it. Any failure falls back to the branch URL, as before.
- **Less mobile data.** A file at a commit never changes, so the browser may keep it; only a new publish downloads again.
- CSP `connect-src` adds `https://api.github.com` (read-only, nothing but the public repository name is sent). Service worker cache `metyu-shell-v9`.

## 2.6.1: the simple board

- As the owner asked, the board opens with **only two panels**: the live overview and the Metyu terminal, right under it.
- Every other panel moves behind one **"All panels ▾"** button: the wallet link, the crypto and prediction-market agents, the account and the demo simulator. They stay in the page, so the wallet check, the account and the agents keep running. The choice is remembered.
- Service worker cache `metyu-shell-v8`.

## 2.6.0: security: wallet protection and a strict CSP

- **Open token approvals detected.** `solanaApprovals` (read-only RPC) lists SPL token accounts with a delegate, another address allowed to move tokens. The account sync runs it on every tick. The details are sealed; only the count is published (`account-public.json` → `security.approvals`). An open approval:
  - raises a red alert on the board;
  - shows in the wallet panel ("✓ no open token approvals" when clean) and is listed in the unlocked account panel;
  - is reported by the watchdog and the daily report;
  - stops the real-money lock from counting the wallet.
- **Secrets wiped on sight.** `looksLikeSecret` recognises a recovery phrase (12–24 words) or a private key (base58 of 64 bytes, or a JSON key file). The board wipes it from any field at once and explains why. Password fields are left alone.
- **Strict CSP for scripts.** `script-src` allows only this repository's inline scripts by SHA-256 hash; `'unsafe-inline'` is gone for scripts. `scripts/csp.js --write` updates the pages and `server.py`, and `--check` (run by the tests) fails when a hash is stale. An end-to-end test injects a script and shows the browser refuses it.
- SECURITY.md: wallet protection, and what only the owner can do. Service worker cache `metyu-shell-v7`.

## 2.5.2: a wallet link must stay verified

- **Real-money lock:** the account condition counts only while the link is **re-verified within 24 hours**. The account sync re-verifies every tick. When it failed (a key revoked, a source down), the last `account-public.json` stayed published, and an old "linked" record kept counting.
- **Watchdog:** it reports a linked account not verified for 24+ hours, and a refused (not view-only) key.
- **Daily report:** a "Real wallet/account" line with the provider, read-only access and the last verification.
- **Display fix:** the lock's edge condition no longer shows a degenerate interval when all trades fall in one week. It says "all N trades in 1 week: no interval yet".

## 2.5.1: simpler still

- **Wallet:** no holdings list on the board, as the owner asked. The panel shows the verified total, the address, read-only access, "✓ verified on-chain" with its source, and the Solscan link for the details. Impostor tokens are still warned about.
- **Terminal:** a simple view with the balance, trades, wins and losses, the current trade, the **last 8 trades** (market, P&L, time, side and book) and the result. The agent cards, the flow strip, the stage boxes and the raw log are out of sight.
- **Forward test:** trades that all fall in one week no longer show a meaningless interval (`[+0.68R, +0.68R]`). The board says "all in 1 week: no interval yet".
- Service worker cache `metyu-shell-v6`.

## 2.5.0: a professional live board, and a wallet verified on-chain

- **Layout:**
  - a compact header with a one-line summary, then the live overview;
  - the live panels next: wallet, crypto agent, prediction-market agent, account, terminal;
  - the **demo simulator** in its own section at the bottom. Its controls used to sit above the live data.
- **Real vs virtual, everywhere.** Every panel carries a label: `REAL · READ-ONLY` (the wallet), `VIRTUAL · 24/7` (the agents) or `DEMO`. The overview opens with a separate **real wallet strip**: the balance, the short address and "✓ verified on-chain N s ago". Under it come the virtual paper-trading figures.
- **Wallet verified on-chain:**
  - a verification line: "✓ verified on-chain at HH:MM", the source (Solana blockchain via Jupiter or the Solana RPC), and a **Verify on Solscan ↗** link for an independent check;
  - the list shows the 5 largest holdings and anything worth $1+, at most 12 rows; airdrop dust is summed up in one line.
- **Security fix: impostor tokens.** Anyone can mint a token named "USDC". A scam airdrop ("USDC (usdc-earn.xyz - claim)") was priced at $1 a token and added thousands of dollars to a wallet's total. A token that takes a protected name (SOL, WSOL, USDC, USDT, USD, PYUSD, USDS, DAI) without the real mint is now an **impostor**: never priced, never counted, and flagged on the board ("⚠ … likely a scam airdrop, not counted. Never interact with it."). This covers the browser wallet and the account sync.
- Service worker cache `metyu-shell-v5`, so the new board replaces the old copy.

## 2.4.2: 50-50 resolutions settle

- **Fix: a Polymarket position could stay open forever.** A cancelled game or a tie resolves at 0.5/0.5 (`umaResolutionStatus: resolved`), and Polymarket pays $0.50 a share to both sides. `parseGammaResolution` only knew YES (≥0.99) and NO (≤0.01), so it treated such a market as "resolution pending" for ever. A learning position on Louisiana-Lafayette vs. UNCW (ended 15 Nov) kept its margin locked for a week. Such a market now resolves as `SPLIT`, and `settlePosition` pays $0.50 a share. A dry run on the live state settled it: −$6.04.
- 50-50 markets are left out of the training data: they teach no probability.
- **Watchdog:** a Polymarket position still open 3+ days after its market ended is reported. The published positions carry their market's `endDate`.

## 2.4.1

- **Watchdog:** the Polymarket agent's model age is checked too. 48+ hours old means its daily self-training keeps failing; until now only the crypto model was checked.

## 2.4.0: a daily steward routine

- **`CLAUDE.md`:** a guide that every Claude session reads.
  - The hard rules: virtual money only, the evidence gate never loosened, no secrets, no Actions server, no deletions or force-pushes.
  - The layout, the checks and the conventions.
- **`docs/STEWARD.md`:** the daily routine. Look at the published state, the scheduler and the health; fix real problems first (root cause, one PR each, green CI); then make at most one small improvement; report to the owner in Turkish. Anything about real money, the gate or the risk rules waits for the owner.
- **`scripts/daily-report.js`:** a short, reproducible Markdown report of the published state. It covers health, equity and the last 24 hours, the gates and the closest one, the forward test, the real-money lock, shadow orders, alarms and the prediction markets.

## 2.3.0: a live overview first on the board

- **Metyu · live overview** opens the board, right under the title:
  - crypto equity at live prices, today's P&L since 00:00 UTC, and open positions with their unrealized P&L (normal or learning);
  - the evidence gates and the current risk tier;
  - the real-money lock and the next condition to meet;
  - health, with data freshness ("agent 4 min ago · prices 5 s ago").
- **Live prices between the agent's runs.** Every 10 seconds the board reads Coinbase's public ticker for the coins with an open position. It moves each position's P&L from the agent's mark by the price change since. Before, P&L was up to ~20 minutes old: the 15-minute agent plus the 5-minute data cache.
- **The last 24 hours** in plain lines: trades closed and their P&L, best and worst, what was opened, skipped and watched, training and alarms, and the prediction markets.
- **Fresh on return.** When the iPhone app comes back from the background, everything is fetched at once. The exchange status is checked every 30 s (it was 60 s).
- **The agent retrains at once** when its model comes from the older evidence gate (no weekly blocks), instead of waiting up to 24 hours.
- **Fix:** the demo's stat tiles have their own id. The view switch hid "the first `.stats` on the page", which is now the overview.

## 2.2.0: an honest evidence gate, and ready for the API switch-offs

Research for this release covered the APIs Metyu depends on and the statistics of backtests.

**The evidence gate no longer fools itself.** This follows Bailey and López de Prado on backtest overfitting and the deflated Sharpe ratio:
- **Weekly block bootstrap.** Crypto moves together: one week's shorts across 16 coins are close to one observation, not 16. The gate's interval now resamples whole weeks (`blockBootstrapCI`, `evidenceOfTrades`).
- **Multiple testing.** 8 hypotheses (4 strategies × 2 tiers) are judged at once, so the interval that must clear zero is Bonferroni-corrected (99.4%).
- **12+ different weeks** are needed, besides 30+ trades.
- **About 2 years of training data** (`--train-bars 17520`, cap raised to 20000), so the test window spans ~40 weeks instead of ~14. The retrain takes about 4 minutes once a day.
- **The forward test and the real-money lock** use the same weekly bootstrap, over 4+ different weeks.
- **Result:** no gate is open. The 4-hour trend's +0.24R on 157 trades came from 12 weeks of one downtrend; over 2 years it is −0.02R. The normal book (and its leverage tier) stays idle until a strategy truly proves itself. The learning book keeps testing the 6 undecided strategy–tier pairs at 0.25% risk.

**Ready for the API switch-offs:**
- **Jupiter** is retiring `lite-api.jup.ag` for `api.jup.ag` (same paths). Every Jupiter call (balances, prices, token names) now tries `lite-api.jup.ag` first, then `api.jup.ag`. Checked live with lite-api blocked: 143 assets read through api.jup.ag.
- **Polymarket** is moving price history from the CLOB's `/prices-history` to the Data API's `/v2/prices-history` (`{ data: [{ timestamp, price }] }`). Training, the momentum tracker and the `server.py` proxy fall back to it. Checked live with the CLOB blocked: 82 markets loaded through the Data API.
- The CSP allows both successor hosts, in the header and in every page.

## 2.1.0: Metyu learns from its own live results

- **Separate budgets for the two books.** The learning book's small research trades no longer count toward the normal book's 4 positions or its 3% side-risk cap. They have their own limits: 8 positions and 2% side risk. A strategy that passed the evidence gate is never blocked by research trades. Margin stays shared.
- **Live watchdog.** `liveReview()` looks at each strategy's last 20 closed trades (both books, in R). If they average below −0.25R, an open-gate strategy is demoted to the learning book and the log shows `DEMOTE`. It is promoted again as soon as the window recovers.
- **Board.** Each strategy shows its live record next to its out-of-sample evidence, and is marked when it has been demoted.
- **Stale data guard.** `fetchCandles` refuses a feed whose newest bar is older than 3 intervals (at least 30 minutes). Coinbase falls back to Kraken; if both are stale, the coin is not traded.
- **No hung ticks.** Polymarket requests now time out after 15 seconds like every other request.
- **Health in the status.** `health` lists stale prices, errors in the last hour and the model's age. The board shows `⚠ stale prices` and `⚠ SILENT` when the agent stops reporting.
- **Live board review** (iPhone 13, live data):
  - On GitHub Pages the board no longer asks for the local-server addresses (`/api/...`). It fetches the sealed account file only when an account is linked. This removes all 4 failed requests on every load.
  - The crypto panel's forward test now shows the **normal book** first (what real money would copy), then the learning book. Before, only the learning book was shown.
  - The gates line counts the newer coins' own gates.
  - The terminal's Sizer shows the evidence-based risk tier (for example 1.50%, 1.5x).
  - Trades are marked NORMAL BOOK or learning, and new coin.
  - Chart price labels at the same price share one label ("in/stop"); close labels are spaced so they never overlap.
  - The top banner says what is true today: Coinbase and Polymarket prices, a read-only wallet, no orders.
- **Evidence-based leverage.** The normal book's risk per trade now grows only with proof, from 1% to 1.5% and then 2% (`leverageTier`). It needs both the out-of-sample lower bound and the strategy's live record in the same tier, and falls back to 1% by itself after a demotion, a losing live record or a 5% drawdown from the peak. The leverage ceiling is 5x (it was 3x); sizing still keeps the liquidation price well beyond the stop. The normal book's side-risk cap is 4% (it was 3%), so larger trades still fit. The learning book is never scaled. The shadow orders and real money stay at $25 per order and 1x. On the live data of 19 November the 4-hour trend qualifies for 1.5x: lower bound +0.09R, 6 live trades at +0.68R.
- **The real-money lock counts normal-book trades only.** Until now its trade count and interval included the learning book's research trades, which real money would never copy.
- **Shadow orders, the rehearsal for real money.** Every normal-book entry is mirrored as the order the first real-money release would send ($25 per order, $100 open, $50 daily loss, 1x). Each one is settled at the same exit and marked when a spot account could not place it (shorts). Nothing is sent.
- **A go-live checklist** in SECURITY.md covers the venue, a separate trading key (no withdrawals, IP-restricted), your own machine instead of GitHub Actions, and a reviewed order adapter.
- **31 coins in two tiers.** 15 Coinbase USD pairs join the pool: ZEC, TAO, QNT, INJ, PEPE, UNI, ENA, ONDO, ZRO, ICP, WLD, FET, TIA, RENDER and ALGO. Each has 300+ days of history, about $1M+ a day of volume and a Kraken fallback. They form a **satellite** tier with its own model and evidence gate, next to the 16 large **core** coins. The tiers were set by size and liquidity, not by results. The honest reason for the split: pooled over all 31 coins, the 4-hour trend's interval fell to [−0.02, +0.21] and its gate would close. On the core it is +0.17R [+0.04, +0.29]; on the new coins alone it is −0.02R [−0.18, +0.16]. Satellite strategies trade only the learning book (0.25% risk) until their own gate opens. The live watchdog also reviews each tier separately.
- **Up to 6 normal-book positions** (was 4). The 3% open-risk cap per side still binds first.
- **Immediate retrain after a release.** A model outdated by new coins or strategies no longer waits the one-hour retry interval meant for failed attempts.
- **Side-risk filter counts the risk still open.** A position whose stop has trailed to break-even can no longer lose its 1R, but it used to keep filling the 3% side-risk budget. On 14 November three such shorts blocked a proven 4-hour signal on AVAX. `openRisk()` now uses the current stop, never more than the risk at entry.
- **Polymarket training saw ~60 events, so its gate could never open.** Resolved markets are fetched as whole events, and one election with 329 candidates filled most of the 1500-market budget. That left 59 independent events, and every walk-forward produced 0 out-of-sample trades. Worse, the model learned "nearly everything ends NO" (it read 30% where the market said 57%), so every live learning trade was a NO. `sampleEventMarkets` now keeps at most 3 markets per event, drawn at random (an unbiased YES rate). That gives about 650 events for the same budget. The model then comes out close to the market (no systematic NO), and the honest result is no edge after costs, so no trades. Models from the old sampling are retrained at once.
- **Restart after a kill-switch halt.** Until now a halted agent stayed stopped for good. A new value of the repository variable `METYU_RESET_HALT` now clears the halt once, in both agents, and the drawdown is counted again from the current equity. Every value is remembered, so a variable left in place never clears a later halt.
- **Watchdog.** `.github/workflows/watchdog.yml` and `scripts/watchdog.js` check the published state hourly and keep one `metyu-watchdog` issue open while something is wrong. That issue is a phone notification, and it closes itself when everything is healthy again.

## 2.0.0: real time, real data, virtual money

Metyu now runs on live Coinbase and Polymarket data. It can link your real exchange account read-only, and it trades in real time on an always-on machine. **All trading uses virtual money.** Real orders stay locked behind a 3-day training period and the evidence bar.

**Real time**
- **Exits on 1-minute bars.** `exchange-autopilot.js` checks open positions on 1-minute bars and walks each finished minute once. Positions remember their progress (`checkedUntil`, `best`, `stop`).
- **Forming minute.** A stop, target or liquidation hit inside the still-forming minute closes the position at once, without trailing on that minute's unfinished close.
- **Gaps.** If the autopilot was away longer than the 5 hours of 1-minute history, 15-minute bars cover the gap first.
- **Always-on machine.** `scripts/realtime.sh` runs Metyu on a home server, a Raspberry Pi or a VPS:
  - a crypto tick every minute;
  - Polymarket, the account sync and publishing to the board every 5 minutes.

  Install it with `deploy/metyu-realtime.service` (a hardened systemd unit). Each process gets only the secrets it needs.
- **Liveness on the board.** The board shows "Live · real time", "Running 24/7 · every 15 min" or "Last seen N min ago".

**Training period and real-money lock**
- **3 days.** The training period is 3 days (`TRAINING_DAYS`), as the owner chose. The board shows "Training · day N/3".
- **The evidence bar still applies:** 30+ closed trades and a 95% interval above zero, however long that takes. The real-money lock lists all six conditions.

**Owner controls**
- **Emergency pause from the phone.** Setting the repository variable `METYU_PAUSE=true` (or `--pause`) stops new positions in both autopilots. Open positions are still managed to their exits. The pause is logged once, and the board shows "PAUSED by the owner".
- **One writer.** `METYU_RUNNER=external` makes the GitHub workflow stand aside while an always-on machine publishes, so two writers never fight over the state.

**Security and supply chain**
- **Pinned actions.** Every GitHub Action is pinned to a commit SHA, and `persist-credentials: false` is set everywhere.
- **Updates and scanning.** Dependabot keeps the pinned actions and the test tooling up to date. CodeQL (`security-extended`) scans the JavaScript and Python code.
- **Shared state scripts.** Publishing and restoring now live in `scripts/publish-state.sh` and `scripts/restore-state.sh`, used by both the workflow and the always-on runner:
  - the token travels in a header, never in a URL;
  - publishing refuses unsealed balances and anything that looks like a secret;
  - restoring never overwrites a newer local state unless asked (`--all`).
- **Earlier in 2.0:**
  - view-only account linking (`account-sync.js`);
  - end-to-end encryption (`metyu-vault.js`);
  - a strict CSP on every page;
  - a repository secret scan;
  - `SECURITY.md`.

**Also in this line (1.x → 2.0)**
- **Crypto exchange paper trading** (`metyu-exchange.js`):
  - chart reading;
  - three strategies;
  - leverage with liquidation;
  - walk-forward training with an out-of-sample evidence gate.
- **24/7 GitHub Actions autopilot** with learning books and a forward test.
- **Metyu Terminal view**, and the iPhone home-screen app (PWA).
