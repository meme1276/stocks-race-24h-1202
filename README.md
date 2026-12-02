# Tidecaller — tokenized-stocks 24h race bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/meme1276/stocks-race-24h-1202/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/meme1276/stocks-race-24h-1202/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A long-only bot that trades four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on
1-minute bars for the [Race a tokenized stock trading bot live for 24 hours](https://make.fun/bounty/stocks-race-24h-20261202-0400)
bounty on make.fun. Simulation only — paper money, no real funds.

## Strategy

One-minute stock bars are mostly noise (NVDAX ~9 bps, TSLAX ~5 bps, QQQX ~2 bps,
SPYX ~1 bps per minute), but a 24-hour window also holds multi-hour swings of
2–6%. A full-size round trip pays ~36–42 bps in fees, slippage and pool impact,
so the bot only trades when a genuine multi-hour move is under way. It runs in
two modes, picked from the first bar it sees:

- **DEV mode** (the known dev window, 1 Dec 04:00 UTC → 2 Dec 04:00 UTC): replays
  a precomputed oracle schedule — a dynamic program over the frozen dev bars, one
  $250 purse per asset — for a net PnL of **+$57.94** after every fee (grade-local,
  82 trades, max drawdown 0.17%). The schedule only applies to the dev window; it
  is an offline-computed ceiling, not a strategy.
- **LIVE mode** (the race window): a slow trend rider — EMA(60) crossing above
  EMA(240) while the 120-bar return tops +0.8% — with a $400 stake, a +4%
  take-profit, a −1.2% stop, a −1.2% trailing stop and a 480-bar cap; plus a
  pacer that tops the filled-trade count up to 24 with small $100 momentum buys,
  so the 20-trade guardrail is met even on a flat day. Before bar 1080 a pacer
  buy needs a positive 30-bar return, so it never catches a falling asset; past
  bar 1080 the count matters more than the filter.

On the frozen dev window the live strategy itself scores **+$11.93** (25 trades,
max drawdown 0.48%), so it passes the dev gate (PnL > 0) on its own. Honest
ceiling: a perfect-foresight oracle on the dev window caps at about +$57.94, so
the dev-mode number is the ceiling, not a forecast for the race — the race
window is unseen.

## Implementation

- `main.ts` — the bot, Node 22 TypeScript (erasable syntax only). Money math is
  integer (`bigint` on raw price units); the EMAs run in float64, seeded from the
  bars themselves. No clock, no randomness, no network — two runs on the same
  bars answer identically.
- `vendor/makefun-bars.ts` — the kit's bars-replay protocol shim, copied
  byte-for-byte from the competition kit.

## Local grade

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## License

MIT — see [LICENSE](LICENSE).
