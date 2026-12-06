# Strategy — BTC Ledger Keeper

A causal trend follower over ETH, SOL and RAY quoted in BTC, built for this contest's score:
final BTC × (1 − worst drawdown). Because the drawdown multiplies the result, the bot treats capital
preservation as return: it trades only confirmed trends, sizes moderately, and flattens when the
portfolio's drawdown says the market has turned hostile.

## State it keeps

- An exact internal mirror of the ledger (`src/ledger.ts`, BigInt throughout): BTC balance, positions,
  orders still waiting to fill, and total holdings E. Pending orders settle on the asset's next candle —
  filled at its open when it closes exactly one step later, dropped when the asset had no candle at the
  next step — with the 0.3% fee and percent-of-holdings sizing applied exactly as the replay applies
  them. Decisions are therefore made on the true balances, and a buy the mirror accepts is one the
  replay accepts.
- Per asset (`src/strategy.ts`): two exponential moving averages of the BTC-quoted closes, fast
  (8 steps = 2 hours) and slow (32 steps = 8 hours), plus the highest close seen while a position is held.
- The portfolio equity marked on every line (positions at latest closes) and its running peak.

## Entries

An asset is bought only when all of these hold:

- a full slow-length warmup has passed (32 of its candles seen);
- the fast average is above the slow average and the close is at or above the fast average — a confirmed
  uptrend, not a single candle's bounce;
- the bot is flat in that asset and not risk-off (below);
- total positions are under 65% of total holdings;
- at least 8 steps of the 288-step window remain.

Size is 30% of total holdings, reduced to whatever the free BTC (balance less waiting buys' spends)
allows, and skipped when that falls under the 20% minimum trade.

## Exits

A position is sold in full (100%) on the first of:

- a trend flip: the fast average crosses below the slow average;
- a trailing stop: the close falls 6% under the highest close seen while holding;
- the drawdown guard firing.

## The drawdown guard

When the marked equity falls more than 7% under its running peak, the bot goes risk-off: it sells
whatever it holds at each asset's next line and opens nothing new. It stands down until the drawdown
recovers under 2.5%. This caps the score's multiplier damage in a hostile window at the cost of
missing the first leg of a recovery.

## Discipline

- Few parameters, all round numbers (8/32 EMAs, 30% size, 6% trail, 7%/2.5% guard, 65% cap, 8-step
  end rule), chosen for robustness on an unseen window rather than fitted to the practice window.
- Fully deterministic: no clock, no randomness, no state beyond the candles answered. Two runs over
  the same window answer identically, as the rules require.
- Every line is answered, a malformed one with a hold, and the program exits at end of input.

## Practice window (2026-12-01 → 2026-12-04, graded locally with the kit's harness)

| run | score (BTC) | final BTC | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| this bot, full window | 0.977771 | 1.025707 | 4.67% | 33 |
| house momentum baseline, full window | 0.620892 | 0.787967 | 21.20% | 440 |
| this bot, first half only | 0.955977 | 0.977741 | 2.23% | 16 |
| this bot, second half only | 1.038317 | 1.057185 | 1.78% | 13 |
