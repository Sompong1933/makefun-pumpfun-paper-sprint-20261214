// Pump.fun paper sprint — "bank half, trail the rest" momentum bot.
//
// Design notes (written for this entry):
//  * Two tape windows: a fast 16-slot window must show broad, accelerating
//    buy pressure, and the slower 48-slot window must agree (net inflow
//    positive), which filters one-slot wash spikes.
//  * Concentration guards: no single buyer may account for more than 40% of
//    fast-window buy SOL, and sell SOL may not exceed 35% of buy SOL — a
//    curve being exited by its early holders is not bought.
//  * Candidates in a batch are scored (buyer breadth, inflow relative to
//    reserves, rise in the healthy band) and only the best fill the free
//    position slots; size follows the score tier (0.045 / 0.07 / 0.10 SOL).
//  * Exits bank profits mechanically: sell half at +35%, trail 13% below the
//    peak once up 8%, with a 17% stop-loss, a +55% hard take-profit and a
//    300-slot hold cap. (A momentum-decay exit was tested and removed: it
//    cut winners that were merely pausing.)
//  * Buyer breadth is load-bearing: at >=14 distinct fast-window buyers
//    the dev window turns solidly positive; looser tapes lose.
//  * Capital preservation: if marked equity falls below 9.70 SOL no new
//    entries open; a mint that was exited cools down for 300 slots.
//
// Deterministic: no clock, no randomness, no network. Iteration only over
// insertion-ordered maps fed by the batch stream; candidate ranking uses a
// total order (score, then mint) so ties cannot flip between runs.

import {
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

export interface Params {
  fastWindow: number;
  slowWindow: number;
  minAgeSlots: number;
  minReservesSol: number;
  maxReservesSol: number;
  minFastInflowSol: number;
  minBuyers: number;
  minBuys: number;
  maxSellRatio: number; // sell SOL / buy SOL in fast window
  maxBuyerShare: number; // largest single buyer / buy SOL
  minRiseBps: number;
  maxRiseBps: number;
  maxOffHighBps: number;
  sizeLowSol: number;
  sizeMidSol: number;
  sizeHighSol: number;
  maxPositions: number;
  stopLossBps: number;
  bankAtBps: number; // partial take-profit trigger
  bankFraction: number; // fraction of tokens sold at bankAtBps
  trailArmBps: number; // peak gain that arms the trailing stop
  trailDropBps: number; // drop from peak that exits once armed
  hardTakeProfitBps: number;
  holdCapSlots: number;
  cooldownSlots: number;
  equityFloorSol: number; // stop opening below this marked equity
  slippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  fastWindow: 16,
  slowWindow: 48,
  minAgeSlots: 80,
  minReservesSol: 1.5,
  maxReservesSol: 80,
  minFastInflowSol: 1.6,
  minBuyers: 14,
  minBuys: 6,
  maxSellRatio: 0.35,
  maxBuyerShare: 0.4,
  minRiseBps: 2500,
  maxRiseBps: 9000,
  maxOffHighBps: 1200,
  sizeLowSol: 0.045,
  sizeMidSol: 0.07,
  sizeHighSol: 0.1,
  maxPositions: 5,
  stopLossBps: 1700,
  bankAtBps: 3500,
  bankFraction: 0.5,
  trailArmBps: 800,
  trailDropBps: 1300,
  hardTakeProfitBps: 5500,
  holdCapSlots: 300,
  cooldownSlots: 300,
  equityFloorSol: 9.7,
  slippageBps: 500,
};

const SOL = 1_000_000_000;
const MIN_ENTRY_LAMPORTS = 11_000_000n; // guardrail round trip is 0.01 SOL

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Held {
  entrySlot: number;
  peakPrice: number;
  banked: boolean;
}

interface WindowStats {
  buys: number;
  buyers: number;
  buySol: number;
  sellSol: number;
  netInflow: number;
  maxBuyerShare: number;
  riseBps: number;
  offHighBps: number;
}

function curvePrice(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  if (c === undefined) return 0;
  const vt = Number(c.virtual_token_reserves);
  const vq = Number(c.virtual_quote_reserves);
  if (vt <= 0 || vq <= 0) return 0;
  return vq / vt;
}

function statsFor(tape: TapeTrade[], nowSlot: number, window: number): WindowStats | null {
  const cutoff = nowSlot - window;
  let buys = 0;
  let buySol = 0;
  let sellSol = 0;
  let firstPrice = 0;
  let lastPrice = 0;
  let high = 0;
  const perBuyer = new Map<string, number>();
  for (const t of tape) {
    if (t.slot <= cutoff) continue;
    if (t.buy) {
      buys++;
      buySol += t.sol;
      perBuyer.set(t.user, (perBuyer.get(t.user) ?? 0) + t.sol);
    } else {
      sellSol += t.sol;
    }
    if (firstPrice === 0) firstPrice = t.price;
    lastPrice = t.price;
    if (t.price > high) high = t.price;
  }
  if (firstPrice <= 0 || lastPrice <= 0 || high <= 0 || buySol <= 0) return null;
  let biggest = 0;
  for (const v of perBuyer.values()) if (v > biggest) biggest = v;
  return {
    buys,
    buyers: perBuyer.size,
    buySol,
    sellSol,
    netInflow: buySol - sellSol,
    maxBuyerShare: biggest / buySol,
    riseBps: ((lastPrice - firstPrice) / firstPrice) * 10_000,
    offHighBps: ((high - lastPrice) / high) * 10_000,
  };
}

/** Score a passing candidate; higher is better. Pure function of the tape. */
function scoreOf(fast: WindowStats, reservesSol: number): number {
  const breadth = Math.min(fast.buyers, 30) / 30; // 0..1
  const pressure = Math.min(fast.netInflow / Math.max(reservesSol, 1), 1); // 0..1
  // Rise is healthiest near +50%; penalise both timid and parabolic tapes.
  const riseFit = 1 - Math.min(Math.abs(fast.riseBps - 5000) / 5000, 1);
  const clean = 1 - Math.min(fast.sellSol / fast.buySol, 1);
  return 3 * breadth + 2.5 * pressure + 2 * riseFit + 1.5 * clean;
}

export function createStrategy(params: Params): Bot {
  const tapes = new Map<string, TapeTrade[]>();
  const held = new Map<string, Held>();
  const cooldownUntil = new Map<string, number>();

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const orders: OrderInput[] = [];

      // Fold trades into tapes (retain slow window plus a margin).
      const traded = new Set<string>();
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent') continue;
        traded.add(e.mint);
        const vt = Number(BigInt(e.virtual_token_reserves));
        const vq = Number(BigInt(e.virtual_quote_reserves));
        const tape = tapes.get(e.mint) ?? [];
        tape.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(BigInt(e.sol_amount)) / SOL,
          user: e.user,
          price: vt > 0 && vq > 0 ? vq / vt : 0,
        });
        const cutoff = now - params.slowWindow - 8;
        let drop = 0;
        while (drop < tape.length && tape[drop]!.slot <= cutoff) drop++;
        if (drop > 0) tape.splice(0, drop);
        tapes.set(e.mint, tape);
      }

      const pendingSell = new Set<string>();
      const pendingBuy = new Set<string>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'sell') pendingSell.add(p.order.mint);
        else pendingBuy.add(p.order.mint);
      }
      // Forget positions that are gone; start their cooldown.
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !pendingBuy.has(mint) && !pendingSell.has(mint)) {
          held.delete(mint);
          if (!cooldownUntil.has(mint)) cooldownUntil.set(mint, now + params.cooldownSlots);
        }
      }

      // ---- Exits -------------------------------------------------------
      for (const [mint, pos] of state.positions) {
        if (pendingSell.has(mint)) continue;
        const price = curvePrice(state, mint);
        if (price <= 0 || pos.token_amount <= 0n) continue;
        const costPrice = Number(pos.cost_lamports) / Number(pos.token_amount);
        if (costPrice <= 0) continue;
        let h = held.get(mint);
        if (h === undefined) {
          h = { entrySlot: now, peakPrice: price, banked: false };
          held.set(mint, h);
        }
        if (price > h.peakPrice) h.peakPrice = price;
        const gainBps = ((price - costPrice) / costPrice) * 10_000;
        const age = now - h.entrySlot;

        let sellAll = false;
        if (gainBps <= -params.stopLossBps) sellAll = true;
        if (gainBps >= params.hardTakeProfitBps) sellAll = true;
        if (age >= params.holdCapSlots) sellAll = true;
        if (
          h.peakPrice >= costPrice * (1 + params.trailArmBps / 10_000) &&
          price <= h.peakPrice * (1 - params.trailDropBps / 10_000)
        ) {
          sellAll = true;
        }

        if (sellAll) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: pos.token_amount,
            max_slippage_bps: params.slippageBps,
          });
          cooldownUntil.set(mint, now + params.cooldownSlots);
        } else if (!h.banked && gainBps >= params.bankAtBps) {
          const part = (pos.token_amount * BigInt(Math.round(params.bankFraction * 1000))) / 1000n;
          if (part > 0n && part < pos.token_amount) {
            orders.push({
              side: 'sell',
              mint,
              token_amount: part,
              max_slippage_bps: params.slippageBps,
            });
            h.banked = true;
          }
        }
      }

      // ---- Entries -----------------------------------------------------
      // Marked equity guard: cash plus positions at curve price.
      let equitySol = Number(state.cash) / SOL;
      for (const [mint, pos] of state.positions) {
        equitySol += (Number(pos.token_amount) * curvePrice(state, mint)) / SOL;
      }
      if (equitySol < params.equityFloorSol) return orders;

      interface Candidate {
        mint: string;
        score: number;
        price: number;
      }
      const candidates: Candidate[] = [];
      for (const mint of traded) {
        if (state.positions.has(mint) || pendingBuy.has(mint) || pendingSell.has(mint)) continue;
        const cool = cooldownUntil.get(mint);
        if (cool !== undefined && now < cool) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.created_slot === null || now - curve.created_slot < params.minAgeSlots) continue;
        const reservesSol = Number(curve.real_quote_reserves) / SOL;
        if (reservesSol < params.minReservesSol || reservesSol > params.maxReservesSol) continue;
        const tape = tapes.get(mint);
        if (tape === undefined) continue;
        const fast = statsFor(tape, now, params.fastWindow);
        const slow = statsFor(tape, now, params.slowWindow);
        if (fast === null || slow === null) continue;
        if (fast.buys < params.minBuys || fast.buyers < params.minBuyers) continue;
        if (fast.netInflow < params.minFastInflowSol) continue;
        if (slow.netInflow <= 0) continue;
        // Acceleration: fast inflow rate must beat the older part of slow.
        const olderRate = (slow.netInflow - fast.netInflow) / (params.slowWindow - params.fastWindow);
        if (fast.netInflow / params.fastWindow <= olderRate) continue;
        if (fast.sellSol > params.maxSellRatio * fast.buySol) continue;
        if (fast.maxBuyerShare > params.maxBuyerShare) continue;
        if (fast.riseBps < params.minRiseBps || fast.riseBps > params.maxRiseBps) continue;
        if (fast.offHighBps > params.maxOffHighBps) continue;
        const price = curvePrice(state, mint);
        if (price <= 0) continue;
        candidates.push({ mint, score: scoreOf(fast, reservesSol), price });
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

      const txFee = state.txFeeLamports();
      for (const c of candidates) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= params.maxPositions) break;
        const sizeSol =
          c.score >= 6.5 ? params.sizeHighSol : c.score >= 5 ? params.sizeMidSol : params.sizeLowSol;
        const want = BigInt(Math.round(sizeSol * SOL));
        const cap = state.maxBuyLamports(c.mint);
        const size = want < cap ? want : cap;
        if (size < MIN_ENTRY_LAMPORTS) continue;
        if (state.freeCashLamports() <= size + txFee) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: size,
          max_slippage_bps: params.slippageBps,
        });
        held.set(c.mint, { entrySlot: now, peakPrice: c.price, banked: false });
      }

      return orders;
    },
  };
}
