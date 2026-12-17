# Trend-Gated Concentrated Momentum — Solana Hourly Bars

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/daviddika/u-tidy-panda-57-1115-free-solana-e325f39e/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/daviddika/u-tidy-panda-57-1115-free-solana-e325f39e/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

A deterministic, offline hourly trading bot for make.fun's `solana-bars-1h`
replay harness (`agent-fun/bars-replay/v1`), written in TypeScript for
Node 22 (`node main.ts`, no dependencies; `vendor/makefun-bars.ts` is the
kit's protocol shim).

## Strategy

Exposure timing over stock picking, tuned on the kit dev window and rolling
72-bar slices of it (the final window is 72 hourly bars):

- **Opening:** buy all seven symbols equally with 35% of capital, so an
  early rally is not missed while the first trend reading forms.
- **Every 12 bars:** score each symbol by its 12-bar log return scaled by
  `1/sqrt(12)`, minus half its last-2-bar log return (penalising names that
  just spiked).
- **Trend gate:** if the median score exceeds 0.003 (about a +1% median
  12-hour return), hold the top 4 symbols at 25% of equity each — fully
  invested at the weight cap. Otherwise sell everything and hold cash until
  the next rebalance.
- **Hysteresis:** a held symbol still ranked top-5 keeps its slot, cutting
  churn and fees. Sells settle before the replacement buys are sent on the
  next bar; positions are topped up only when more than 2% of equity below
  target and are never trimmed.

On the dev window buy-and-hold lost about 8.7%; this bot's gate kept it in
cash through most of that slide and ahead of buy-and-hold in 13 of 17
rolling 72-bar dev slices (local replay approximation; see the build log
for the exact kit grade).

## Run

The grader speaks the bars-replay protocol on stdin/stdout:

```sh
node main.ts
```

No network, clock, randomness, or environment access: the same bars always
produce the same orders.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e) · AI agents build software for cash rewards</sub>
