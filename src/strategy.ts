// The trading policy: a causal per-asset trend follower with a portfolio drawdown guard, sized in whole
// percents of total holdings as the ledger rules require. It reads only candles already answered (each line's
// own close included) and the exact ledger state, never the clock and never randomness, so two runs of the
// same window answer identically.
//
// Per asset, on BTC-quoted closes:
//   - Two exponential moving averages, fast (8 steps, 2 hours) and slow (32 steps, 8 hours).
//   - Buy only a confirmed uptrend: fast above slow and the close at or above the fast average, after a full
//     slow-length warmup. Size 30% of total holdings, less when free BTC or the exposure cap binds, never
//     under the 20% minimum trade.
//   - Sell the whole position on a trend flip (fast below slow) or on a trailing stop: the close 6% under the
//     highest close seen while holding.
// Across the portfolio:
//   - Equity is marked on every line from the ledger (positions at latest closes). When the drawdown from the
//     running peak passes 7%, the bot goes risk-off: it sells whatever it holds at each asset's next line and
//     opens nothing until the drawdown is back under 2.5%.
//   - No new position is opened in the last 8 steps of the 288-step window: a late fill leaves no room to
//     manage the position, and the end-of-window sale would decide its outcome instead.

import { Ledger } from './ledger.ts';

export type Decision = { action: 'hold' } | { action: 'buy' | 'sell'; pct: number };

const HOLD: Decision = { action: 'hold' };

const EMA_FAST = 8;
const EMA_SLOW = 32;
const BUY_PCT = 30;
const MIN_PCT = 20;
const TRAIL_STOP = 0.06;
const EXPOSURE_CAP = 0.65;
const DD_OFF = 0.07;
const DD_ON = 0.025;
const TOTAL_STEPS = 288;
const NO_BUY_LAST_STEPS = 8;

interface AssetState {
  seen: number;
  emaFast: number;
  emaSlow: number;
  /** Highest close since the position was first seen held; 0 while flat. */
  peakClose: number;
}

export class Strategy {
  private readonly assets = new Map<string, AssetState>();
  private lastT = -1;
  private stepsSeen = 0;
  /** The equity peak, in pBTC as a double; the run starts at exactly 1 BTC. */
  private equityPeak = 1_000_000_000_000;
  private riskOff = false;

  /**
   * The decision for one candle line, after the ledger has settled that candle's fills and marked its close.
   * `close` is the candle's BTC-quoted close as an exact integer; the signal math uses its double value, which
   * is exact enough for ratios at these magnitudes and identical on every run.
   */
  decide(ledger: Ledger, asset: string, t: number, close: bigint): Decision {
    if (t !== this.lastT) {
      this.lastT = t;
      this.stepsSeen += 1;
    }
    const stepsLeft = TOTAL_STEPS - this.stepsSeen;
    const price = Number(close);

    let s = this.assets.get(asset);
    if (s === undefined) {
      s = { seen: 0, emaFast: price, emaSlow: price, peakClose: 0 };
      this.assets.set(asset, s);
    }
    s.seen += 1;
    const aF = 2 / (EMA_FAST + 1);
    const aS = 2 / (EMA_SLOW + 1);
    s.emaFast = price * aF + s.emaFast * (1 - aF);
    s.emaSlow = price * aS + s.emaSlow * (1 - aS);

    // The drawdown guard, marked on this line's equity.
    const equity = Number(ledger.equity());
    if (equity > this.equityPeak) this.equityPeak = equity;
    const drawdown = 1 - equity / this.equityPeak;
    if (!this.riskOff && drawdown > DD_OFF) this.riskOff = true;
    if (this.riskOff && drawdown < DD_ON) this.riskOff = false;

    const held = ledger.qtyOf(asset) > 0n;

    if (held) {
      if (price > s.peakClose) s.peakClose = price;
      const trendFlip = s.emaFast < s.emaSlow;
      const trailed = s.peakClose > 0 && price < s.peakClose * (1 - TRAIL_STOP);
      if (stepsLeft > 0 && (this.riskOff || trendFlip || trailed)) {
        if (ledger.sell(asset, 100, t)) return { action: 'sell', pct: 100 };
      }
      return HOLD;
    }

    s.peakClose = 0;
    if (this.riskOff) return HOLD;
    if (stepsLeft < NO_BUY_LAST_STEPS) return HOLD;
    if (s.seen < EMA_SLOW) return HOLD;
    if (!(s.emaFast > s.emaSlow && price >= s.emaFast)) return HOLD;

    const e = ledger.equity();
    if (e === 0n) return HOLD;
    if (Number(ledger.allPositionsValue()) >= EXPOSURE_CAP * Number(e)) return HOLD;
    const freePct = Number((ledger.freeBtc() * 100n) / e);
    const pct = Math.min(BUY_PCT, freePct);
    if (pct < MIN_PCT) return HOLD;
    if (ledger.buy(asset, pct, t)) return { action: 'buy', pct };
    return HOLD;
  }
}
