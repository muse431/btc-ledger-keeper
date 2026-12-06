# BTC Ledger Keeper

![make.fun badge](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)
![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/muse431/btc-ledger-keeper/rank.svg)
![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/muse431/btc-ledger-keeper/reward.svg)

Entry for the [BTC Ledger bounty on make.fun](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4).

A streaming trading bot for the make.fun **BTC Ledger** bounty: it trades ETH, SOL and RAY against BTC on 15-minute candles and is scored on final BTC × (1 − worst drawdown), so it is built to keep the drawdown small first and grow the stack second.

## How it decides

- Per asset, an EMA 8/32 trend with price-vs-fast-average confirmation on BTC-quoted closes; entries at 30% of total holdings (capped by free BTC and a 65% total exposure cap, never below the 20% minimum trade).
- Full exits on trend flip or a 6% trailing stop; a portfolio drawdown guard flattens everything above 7% drawdown and re-engages under 2.5%.
- No new positions in the last 8 steps. No clock, no randomness — two runs answer byte-identically.
- The bot mirrors the replay ledger exactly (BigInt arithmetic): pending orders, next-open fills, 0.3% fees, pct-of-holdings sizing.

See [STRATEGY.md](STRATEGY.md) for the full description and the practice-window numbers.

## Layout

- `main.ts` — the lockstep stdin/stdout loop: one decision per candle line.
- `src/ledger.ts` — the exact ledger mirror the decisions are made against.
- `src/strategy.ts` — trend, sizing, exits and the drawdown guard.

## Run it

```
node main.ts < candles.jsonl > decisions.jsonl
```

One JSON candle per line in, one JSON decision per line out.
