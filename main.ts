// BTC Ledger bot: a streaming trend follower over ETH, SOL and RAY quoted in BTC.
//
// The wire (agent-fun/btc-ledger/v1): one JSON candle per line on stdin, exactly one JSON decision per line
// back on stdout, nothing before the first line and nothing after the last. Each line is one closed 15-minute
// candle, {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}, prices
// decimal integer strings in pBTC per whole unit. A decision is {"action":"hold"}, {"action":"buy","pct":N}
// or {"action":"sell","pct":N} with N a whole number from 20 to 100; anything else counts as a hold, so a
// line this program cannot read is answered with a hold and the lockstep is kept whatever arrives.
//
// The state lives in src/ledger.ts, an exact BigInt mirror of the replay's arithmetic (pending orders, fills
// at the next candle's open, the 0.3% fee, percent-of-holdings sizing), and the policy in src/strategy.ts
// (per-asset EMA trend and momentum, trailing-stop and trend-flip exits, a portfolio drawdown guard). Both
// are pure functions of the lines read: no clock, no randomness, so the two graded runs answer identically.

import { Ledger } from './src/ledger.ts';
import { Strategy, type Decision } from './src/strategy.ts';

const HOLD_LINE = '{"action":"hold"}';
const PRICE = /^[0-9]{1,20}$/;

const ledger = new Ledger();
const strategy = new Strategy();

/** The answer for one input line: settle the ledger on it, ask the strategy, print its decision. */
function answer(line: string): string {
  try {
    return decide(line);
  } catch {
    // A line that breaks the state machine is still owed an answer: a hold keeps the lockstep, where an
    // exception would end the run unscored.
    return HOLD_LINE;
  }
}

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD_LINE;
  }
  if (c === null || typeof c !== 'object') return HOLD_LINE;
  const { asset, t, open, close } = c;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t) || typeof open !== 'string' || typeof close !== 'string') return HOLD_LINE;
  if (!PRICE.test(open) || !PRICE.test(close)) return HOLD_LINE;
  const openP = BigInt(open);
  const closeP = BigInt(close);
  if (openP <= 0n || closeP <= 0n) return HOLD_LINE;
  ledger.onCandle(asset, t as number, openP, closeP);
  const d: Decision = strategy.decide(ledger, asset, t as number, closeP);
  return JSON.stringify(d);
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: an empty line is a line, and a last line
 * with no newline is yielded too. Each is answered before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${answer(line)}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
