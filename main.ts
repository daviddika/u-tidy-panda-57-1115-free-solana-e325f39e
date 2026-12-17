// Trend-gated concentrated momentum for hourly Solana bars (bars-replay/v1).
//
// Idea, tuned on the kit's dev window and on rolling 72-bar slices of it
// (the final window is 72 hourly bars, long only, 25% max weight):
// exposure timing mattered far more than stock picking. Buy-and-hold lost
// about 8.7% on dev; staying in cash while the median asset's 12-hour trend
// was weak, and concentrating in the strongest names only when that trend
// was clearly positive, finished ahead of buy-and-hold in 13 of 17 rolling
// 72-bar dev slices.
//
// Rules (all deterministic, no clock / randomness / network):
//  - First tradable bar (no warm-up history): buy every symbol equally with
//    35% of capital in total, so a rally in the first 12 hours is not missed
//    entirely while enough cash remains to concentrate afterwards. With a
//    warm-up of 12+ bars, skip this and rebalance immediately instead.
//  - Every 12 bars, score each symbol by its 12-bar log return scaled by
//    1/sqrt(12), minus half its last-2-bar log return (a penalty on names
//    that just spiked, which tended to give the move back).
//  - Trend gate: if the median score is above 0.003 (roughly a +1% median
//    12-hour return), target the top 4 symbols at 25% of equity each
//    (fully invested, at the weight cap). Otherwise target cash: sell
//    everything and wait for the next rebalance.
//  - Hysteresis: a held symbol still ranked in the top 5 keeps its slot
//    ahead of a marginally higher-ranked newcomer, cutting churn/fees.
//  - Sells go first; buys for the new target set are sent on the next bar,
//    once sale proceeds are in cash. Buys only top a position up when it is
//    more than 2% of equity below target. Positions are never trimmed.
//  - Slippage tolerance is wide open: these are hourly decisions and a
//    rejected rotation costs more than the modelled slippage.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_BARS = 12;
const LOOKBACK_BARS = 12;
const TOP_N = 4;
const KEEP_RANK = 5;
const GATE = 0.003;
const SPIKE_PENALTY = 0.5;
const INITIAL_FRACTION_DENOM = 20n; // per symbol: cash/20, i.e. 35% over 7 symbols
const MAX_SLIPPAGE_BPS = 10_000;

/** Latest close per symbol as of every batch so far, by seq (null before its first bar). */
const history = new Map<string, (bigint | null)[]>();
let started = false;
let nextRebalance = REBALANCE_BARS;
/** Target symbols to buy on this batch, chosen on the rebalance bar before it. */
let pending: string[] | null = null;

function score(symbol: string, seq: number): number | null {
  const closes = history.get(symbol);
  if (!closes) return null;
  const now = closes[seq];
  if (now === null || now === undefined) return null;
  const h = Math.min(LOOKBACK_BARS, seq);
  if (h <= 0) return null;
  const then = closes[seq - h];
  const recent = closes[Math.max(0, seq - 2)];
  if (then === null || then === undefined || recent === null || recent === undefined) return null;
  const trend = Math.log(Number(now) / Number(then)) / Math.sqrt(h);
  const spike = Math.log(Number(now) / Number(recent));
  return trend - SPIKE_PENALTY * spike;
}

function buys(state: BarsState, targets: string[]): OrderInput[] {
  const orders: OrderInput[] = [];
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const want = state.equity / BigInt(TOP_N); // 25% each: at the max-weight cap
  let cashLeft = state.cash;
  for (const symbol of targets) {
    const held = state.positions.get(symbol);
    const current = held ? state.value(symbol, held.qty) : 0n;
    let amount = want - current;
    if (amount <= state.equity / 50n) continue; // within 2% of equity of target
    const room = state.weightRoom(symbol);
    if (amount > room) amount = room;
    if (amount > cashLeft) amount = cashLeft;
    if (amount < minNotional) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cashLeft -= amount;
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(state.close(symbol));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];

    if (!started) {
      started = true;
      if (state.warmupBars >= LOOKBACK_BARS) {
        nextRebalance = batch.seq; // enough history: decide now, below
      } else {
        nextRebalance = batch.seq + REBALANCE_BARS;
        const slice = state.cash / INITIAL_FRACTION_DENOM;
        const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
        if (slice < minNotional) return [];
        return state.hello.symbols
          .filter(({ symbol }) => state.close(symbol) !== null)
          .map(({ symbol }): OrderInput => ({
            side: 'buy',
            symbol,
            notional_quote_units: slice,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          }));
      }
    }

    if (pending !== null) {
      const targets = pending;
      pending = null;
      return buys(state, targets);
    }
    if (batch.seq < nextRebalance) return [];
    nextRebalance = batch.seq + REBALANCE_BARS;

    const scored: { symbol: string; value: number }[] = [];
    for (const { symbol } of state.hello.symbols) {
      const value = score(symbol, batch.seq);
      if (value !== null) scored.push({ symbol, value });
    }
    if (scored.length === 0) return [];
    scored.sort((a, b) => b.value - a.value);
    // Middle score of the universe (index 3 of 7): the typical asset's trend,
    // robust to one name mooning or crashing on its own.
    const median = scored[Math.floor(scored.length / 2)]!.value;

    if (median <= GATE) {
      // Weak median trend: go to cash until the next rebalance.
      return [...state.positions].map(([symbol, p]): OrderInput => ({
        side: 'sell',
        symbol,
        qty: p.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }

    const targets: string[] = [];
    for (const { symbol } of scored.slice(0, KEEP_RANK)) {
      if (state.positions.has(symbol) && targets.length < TOP_N) targets.push(symbol);
    }
    for (const { symbol } of scored) {
      if (targets.length >= TOP_N) break;
      if (!targets.includes(symbol)) targets.push(symbol);
    }

    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => !targets.includes(symbol))
      .map(([symbol, p]): OrderInput => ({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    if (sells.length > 0) {
      pending = targets;
      return sells;
    }
    return buys(state, targets);
  },
});
