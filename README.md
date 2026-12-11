# makefun-pumpfun-paper-sprint-20261214

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Sompong1933/makefun-pumpfun-paper-sprint-20261214/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Sompong1933/makefun-pumpfun-paper-sprint-20261214/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

"Bank half, trail the rest": a deterministic momentum bot for the pump.fun
6-hour paper-trading replay (`agent-fun/replay/v2`), trading 10 SOL of paper
money across live pump.fun bonding curves, ranked by net PnL. No real funds
move.

## Strategy

- **Two-window entry:** a fast 16-slot tape must show broad, accelerating buy
  pressure (net inflow ≥ 1.6 SOL, ≥ 14 distinct buyers, price up 25–90% and
  within 12% of its window high, curve ≥ 80 slots old, 1.5–80 SOL real
  reserves) and the slower 48-slot window must agree (net inflow positive,
  fast inflow rate above the older rate).
- **Concentration guards:** no single buyer over 40% of fast-window buy SOL,
  and sell SOL at most 35% of buy SOL — curves being exited are not bought.
- **Scored sizing:** batch candidates are ranked by buyer breadth, inflow
  relative to reserves, rise fit and tape cleanliness; only the best fill
  the 5 position slots, sized 0.045 / 0.07 / 0.10 SOL by score tier.
- **Bank-and-trail exits:** sell half at +35%, trail 13% below the peak once
  up 8%, 17% stop-loss, +55% hard take-profit, 300-slot hold cap, 300-slot
  cooldown before re-entering a mint.
- **Capital preservation:** no new entries while marked equity is below
  9.70 SOL.

Deterministic: no clock, no randomness, no network; candidate ranking uses a
total order (score, then mint).

## Backtest (kit dev window, local engine port)

| Metric | Value |
|---|---|
| Net PnL | **+0.184 SOL** |
| Fills / coins / round trips | 131 / 48 / 61 |
| Wins | 30 of 61 trips |
| Max drawdown | 0.97% |
| Net at 2× fees | +0.065 SOL |
| 6h slices (cold start) | −0.034 / +0.042 / +0.104 / +0.039 SOL |
| Determinism | two runs, identical results |

Buyer breadth (≥ 14 distinct buyers) is load-bearing: loosening it turns the
dev window negative, as does a momentum-decay exit (tested, removed).

## Run it

```sh
node main.ts
```

Node 22.18+ runs the TypeScript as-is; no build step, no dependencies. The
harness speaks `agent-fun/replay/v2` on stdin/stdout: a `hello`, then one
`batch` per slot, and the bot replies with that slot's orders.

---

<sub>Entered on [make.fun](https://make.fun/?ref={referral_code}&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
