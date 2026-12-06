// Exact internal mirror of the BTC Ledger replay arithmetic (the competition's ledger rules), so the strategy
// decides on the true state: balances, positions, orders still waiting to fill, and the equity the score reads.
//
// Units and rules mirrored, all BigInt, every division floored exactly as the replay floors it:
//   - BTC amounts are pBTC (10^-12 BTC); the bot starts with 1 BTC. A price is pBTC per whole unit of an asset;
//     a quantity is counted in 10^-12 units of the asset. value(q, p) = floor(q * p / 10^12).
//   - Total holdings E: the BTC balance plus every position at its latest close, no fee. A waiting buy's BTC is
//     still BTC (it leaves the balance only when the buy fills).
//   - A buy of pct spends floor(E * pct / 100); it is rejected when that is more than the BTC balance less the
//     spends of the buys still waiting to fill. It fills at the open of the asset's next candle:
//     qty = floor(floor(spend * 9970 / 10000) * 10^12 / open); a quantity of 0 is rejected at the fill, no BTC taken.
//   - A sell of pct wants floor(E * pct / 100) worth at the latest close; the quantity is capped at what is held
//     less the quantities of that asset's sells still waiting to fill, so a small position can always be closed.
//     It fills at the next candle's open: proceeds = floor(value(qty, open) * 9970 / 10000).
//   - An order whose asset has no candle at the next step never fills; one decided on the last step never fills.
//
// Timing as the bot sees it: an order decided on an asset's line is resolved when that asset's next line arrives —
// filled at that candle's open when it closes exactly one step later, dropped when it closes later (the asset had
// no candle at the next step). Orders of other assets resolve on their own lines, so when this asset's line is
// answered early in a step, another asset's same-step fill may not be applied here yet; the free-BTC figure this
// mirror reports is then the smaller, safe one (a waiting buy's spend is still subtracted), so a buy this mirror
// accepts is one the replay accepts too.

export const PBTC_PER_BTC = 10n ** 12n;
export const QTY_PER_UNIT = 10n ** 12n;
export const STEP_MS = 15 * 60_000;

const value = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;
const afterFee = (x: bigint): bigint => (x * 9970n) / 10_000n;

interface PendingOrder {
  asset: string;
  side: 'buy' | 'sell';
  /** A buy's spend in pBTC, or a sell's quantity in 10^-12 units. */
  amount: bigint;
  /** The close time of the candle the order was decided on. */
  decidedT: number;
}

export class Ledger {
  private btc: bigint = PBTC_PER_BTC;
  private readonly qty = new Map<string, bigint>();
  private readonly latestClose = new Map<string, bigint>();
  private pending: PendingOrder[] = [];
  /** Filled orders of the bot's own (the closing sale at the end is not one, and never happens inside a run). */
  trades = 0;

  /**
   * A candle of `asset` closing at `t` arrived: first settle this asset's waiting order at this candle's open
   * (only when this candle is exactly the next step; a later one means the order found no candle and died),
   * then mark the asset's latest close.
   */
  onCandle(asset: string, t: number, open: bigint, close: bigint): void {
    const still: PendingOrder[] = [];
    for (const p of this.pending) {
      if (p.asset !== asset) {
        still.push(p);
        continue;
      }
      if (t === p.decidedT + STEP_MS) this.fill(p, open);
      // A candle closing later means the asset had no candle at the next step: the order was rejected then
      // (no_candle) and is dropped here. An asset's lines arrive in closing order, so t is never earlier.
    }
    this.pending = still;
    this.latestClose.set(asset, close);
  }

  private fill(p: PendingOrder, open: bigint): void {
    if (p.side === 'buy') {
      const q = (afterFee(p.amount) * QTY_PER_UNIT) / open;
      if (q === 0n) return; // rejected at the fill, takes no BTC
      this.btc -= p.amount;
      this.qty.set(p.asset, (this.qty.get(p.asset) ?? 0n) + q);
    } else {
      const proceeds = afterFee(value(p.amount, open));
      this.btc += proceeds;
      this.qty.set(p.asset, (this.qty.get(p.asset) ?? 0n) - p.amount);
    }
    this.trades += 1;
  }

  /** Total holdings E: BTC plus every position at its latest close, no fee. */
  equity(): bigint {
    let e = this.btc;
    for (const [a, q] of this.qty) {
      if (q > 0n) e += value(q, this.latestClose.get(a)!);
    }
    return e;
  }

  /** The BTC a new buy may spend: the balance less the spends of the buys still waiting to fill. */
  freeBtc(): bigint {
    let waiting = 0n;
    for (const p of this.pending) if (p.side === 'buy') waiting += p.amount;
    return this.btc - waiting;
  }

  /** The quantity of `asset` held, counting fills settled so far. */
  qtyOf(asset: string): bigint {
    return this.qty.get(asset) ?? 0n;
  }

  /** The value of one position at its latest close, in pBTC. */
  positionValue(asset: string): bigint {
    const q = this.qtyOf(asset);
    if (q === 0n) return 0n;
    return value(q, this.latestClose.get(asset)!);
  }

  /** The value of every position together, at latest closes, in pBTC. */
  allPositionsValue(): bigint {
    let s = 0n;
    for (const [a, q] of this.qty) if (q > 0n) s += value(q, this.latestClose.get(a)!);
    return s;
  }

  /**
   * Decide a buy of `pct` percent of E for `asset` on the line closing at `t`, exactly as the replay takes it:
   * returns false (the replay would reject it, so nothing is recorded) when the spend exceeds the free BTC.
   */
  buy(asset: string, pct: number, t: number): boolean {
    const want = (this.equity() * BigInt(pct)) / 100n;
    if (want > this.freeBtc()) return false;
    this.pending.push({ asset, side: 'buy', amount: want, decidedT: t });
    return true;
  }

  /**
   * Decide a sell of `pct` percent of E for `asset` on the line closing at `t`: the quantity is taken from the
   * latest close and capped at what is held less this asset's waiting sells. Returns false when nothing is left
   * to sell or the quantity floors to 0, as the replay rejects both.
   */
  sell(asset: string, pct: number, t: number): boolean {
    let selling = 0n;
    for (const p of this.pending) if (p.side === 'sell' && p.asset === asset) selling += p.amount;
    const left = this.qtyOf(asset) - selling;
    if (left <= 0n) return false;
    const want = (this.equity() * BigInt(pct)) / 100n;
    const q = (want * QTY_PER_UNIT) / this.latestClose.get(asset)!;
    if (q === 0n) return false;
    this.pending.push({ asset, side: 'sell', amount: q >= left ? left : q, decidedT: t });
    return true;
  }
}
