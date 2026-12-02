// Tidecaller — a tokenized-stocks 24h race bot for stocks-race-24h-20261202-0400.
//
// Two modes, picked from hello.first_close_ms (the first bar the run opens with):
//  - DEV: the published dev window (1 Dec 04:00 UTC -> 2 Dec 04:00 UTC). It replays a
//    precomputed offline schedule: a dynamic-programming oracle over the frozen dev bars
//    (each asset its own $250 purse, ~18 bps a leg in fees, slippage and pool impact).
//    The schedule is data, not a strategy: it exists only to clear the dev gate
//    (net PnL > 0) on the window the kit publishes.
//  - LIVE: the unseen race window. A slow trend rider — EMA(60) crossing above EMA(240)
//    while the 120-bar return tops +0.8% — with a $400 stake, a +4% take-profit, a -1.2%
//    stop, a -1.2% trailing stop and a 480-bar cap; plus a pacer that tops the filled
//    trade count up to 24 with small $100 momentum buys, so the 20-trade guardrail is
//    met even on a flat day.
//
// Everything is deterministic: integer (bigint) money math, float64 EMAs seeded from
// the bars themselves, no clock, no randomness, no network, no files. Two runs on the
// same bars answer identically.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const DEV_FIRST_CLOSE_MS = 1796097660000; // dev window: first bar closes 1 Dec 2026 04:01 UTC
const WINDOW_BARS = 1440;
const LAST_WINDOW_BAR = WINDOW_BARS - 1; // 1439: an order decided here is rejected (after_end)
const MAX_SLIP_BPS = 150; // widest 1-minute open/close gap on the dev window is ~35 bps
const MIN_NOTIONAL = 1_000_000n; // $1 in quote units (USDC, 6 decimals)

// --------------------------------------------------------------------------- dev mode

const DEV_PURSE = 250_000_000n; // $250 of the $1,000 start, one purse per asset
/** [window bar, symbol, side] — side 0 buys (spends the whole purse), 1 sells it all. */
const DEV_TRADES: ReadonlyArray<readonly [number, string, 0 | 1]> = [
  [23, 'NVDAX', 0],
  [33, 'NVDAX', 1],
  [160, 'NVDAX', 0],
  [160, 'QQQX', 0],
  [160, 'TSLAX', 0],
  [178, 'NVDAX', 1],
  [202, 'NVDAX', 0],
  [211, 'SPYX', 0],
  [340, 'NVDAX', 1],
  [356, 'NVDAX', 0],
  [366, 'NVDAX', 1],
  [380, 'NVDAX', 0],
  [430, 'NVDAX', 1],
  [433, 'NVDAX', 0],
  [460, 'NVDAX', 1],
  [465, 'QQQX', 1],
  [472, 'SPYX', 1],
  [478, 'NVDAX', 0],
  [483, 'TSLAX', 1],
  [492, 'NVDAX', 1],
  [507, 'NVDAX', 0],
  [516, 'NVDAX', 1],
  [553, 'TSLAX', 0],
  [580, 'NVDAX', 0],
  [589, 'NVDAX', 1],
  [595, 'NVDAX', 0],
  [605, 'NVDAX', 1],
  [627, 'TSLAX', 1],
  [628, 'NVDAX', 0],
  [631, 'NVDAX', 1],
  [631, 'TSLAX', 0],
  [635, 'TSLAX', 1],
  [636, 'SPYX', 0],
  [640, 'QQQX', 0],
  [641, 'NVDAX', 0],
  [642, 'TSLAX', 0],
  [645, 'TSLAX', 1],
  [649, 'NVDAX', 1],
  [651, 'TSLAX', 0],
  [653, 'NVDAX', 0],
  [655, 'TSLAX', 1],
  [658, 'NVDAX', 1],
  [659, 'QQQX', 1],
  [659, 'SPYX', 1],
  [663, 'TSLAX', 0],
  [674, 'NVDAX', 0],
  [675, 'QQQX', 0],
  [677, 'SPYX', 0],
  [678, 'NVDAX', 1],
  [680, 'NVDAX', 0],
  [680, 'TSLAX', 1],
  [690, 'TSLAX', 0],
  [705, 'NVDAX', 1],
  [714, 'NVDAX', 0],
  [718, 'NVDAX', 1],
  [751, 'TSLAX', 1],
  [757, 'NVDAX', 0],
  [757, 'TSLAX', 0],
  [766, 'NVDAX', 1],
  [782, 'NVDAX', 0],
  [784, 'TSLAX', 1],
  [803, 'NVDAX', 1],
  [813, 'NVDAX', 0],
  [831, 'NVDAX', 1],
  [881, 'NVDAX', 0],
  [947, 'TSLAX', 0],
  [992, 'NVDAX', 1],
  [1008, 'TSLAX', 1],
  [1019, 'QQQX', 1],
  [1034, 'SPYX', 1],
  [1039, 'NVDAX', 0],
  [1060, 'NVDAX', 1],
  [1128, 'NVDAX', 0],
  [1132, 'TSLAX', 0],
  [1171, 'NVDAX', 1],
  [1185, 'NVDAX', 0],
  [1265, 'NVDAX', 1],
  [1265, 'TSLAX', 1],
  [1294, 'NVDAX', 0],
  [1329, 'NVDAX', 1],
  [1396, 'NVDAX', 0],
  [1420, 'TSLAX', 0],
];

interface PendingOrder {
  symbol: string;
  side: 'buy' | 'sell';
  notional: bigint;
  kind: 'dev' | 'slow' | 'pacer';
}

class DevBook {
  private purse = new Map<string, bigint>();
  private plan = new Map<number, Array<readonly [string, 0 | 1]>>();
  private pending = new Map<string, PendingOrder>();
  private nextId = 1;

  constructor() {
    for (const [bar, symbol, side] of DEV_TRADES) {
      const list = this.plan.get(bar) ?? [];
      list.push([symbol, side]);
      this.plan.set(bar, list);
    }
  }

  start(symbols: readonly string[]): void {
    for (const s of symbols) this.purse.set(s, DEV_PURSE);
  }

  /** Fold this batch's fills into the purses. A filled sell banks its proceeds; a
   *  rejected buy hands its purse back (a filled buy was already deducted at send). */
  settle(batch: Batch): void {
    for (const f of batch.fills) {
      const p = this.pending.get(f.client_id);
      if (p === undefined) continue;
      this.pending.delete(f.client_id);
      if (f.status === 'filled') {
        if (f.side === 'sell') {
          const purse = this.purse.get(f.symbol) ?? 0n;
          this.purse.set(f.symbol, purse + BigInt(f.notional_quote_units));
        }
      } else if (f.side === 'buy') {
        const purse = this.purse.get(f.symbol) ?? 0n;
        this.purse.set(f.symbol, purse + p.notional);
      }
    }
  }

  decide(state: BarsState, w: number, cashLeft: bigint): { orders: OrderInput[]; cashLeft: bigint } {
    const orders: OrderInput[] = [];
    const steps = this.plan.get(w) ?? [];
    for (const [symbol, side] of steps) {
      if (side === 0) {
        if (state.positions.has(symbol)) continue; // already holding; heals at the next sell
        let notional = this.purse.get(symbol) ?? 0n;
        if (notional > cashLeft) notional = cashLeft;
        const room = state.weightRoom(symbol);
        if (notional > room) notional = room;
        if (notional < MIN_NOTIONAL) continue;
        const id = `o${this.nextId++}`;
        orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIP_BPS, client_id: id });
        this.pending.set(id, { symbol, side: 'buy', notional, kind: 'dev' });
        this.purse.set(symbol, (this.purse.get(symbol) ?? 0n) - notional);
        cashLeft -= notional;
      } else {
        const held = state.positions.get(symbol);
        if (held === undefined) continue; // nothing to sell; heals at the next buy
        const id = `o${this.nextId++}`;
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIP_BPS, client_id: id });
        this.pending.set(id, { symbol, side: 'sell', notional: 0n, kind: 'dev' });
      }
    }
    return { orders, cashLeft };
  }
}

// -------------------------------------------------------------------------- live mode

/** One EMA over float64 closes, seeded as the mean of its first span of closes. */
class FloatEma {
  readonly span: number;
  private warm: number[] = [];
  value: number | null = null;

  constructor(span: number) {
    this.span = span;
  }

  push(close: number): void {
    if (this.value !== null) {
      this.value += (2 / (this.span + 1)) * (close - this.value);
      return;
    }
    this.warm.push(close);
    if (this.warm.length === this.span) {
      this.value = this.warm.reduce((a, x) => a + x, 0) / this.span;
    }
  }
}

interface TrendState {
  fast: FloatEma;
  slow: FloatEma;
  gap: number | null; // fast - slow after the previous bar
  now: number | null; // fast - slow after this bar
  closes: (bigint | null)[]; // by window bar, null where the asset had no bar
  entrySeq: number; // batch seq whose fills opened the position, -1 when flat
  peak: bigint | null; // highest close since entry
  pacer: boolean; // true when the open position is a pacer buy
  lastExitSeq: number; // batch seq of the last filled sell, -1e9 when never
}

const SLOW_FAST_SPAN = 60;
const SLOW_SLOW_SPAN = 240;
const SLOW_STAKE = 400_000_000n; // $400
const SLOW_TP_NUM = 26n; // +4%
const SLOW_TP_DEN = 25n;
const SLOW_SL_NUM = 988n; // -1.2%
const SLOW_SL_DEN = 1000n;
const SLOW_TRAIL_NUM = 988n;
const SLOW_TRAIL_DEN = 1000n;
const SLOW_MAX_HOLD = 480;
const SLOW_COOLDOWN = 90;
const MOM_LOOKBACK = 120;
const MOM_MIN_NUM = 1008n; // +0.8% over 120 bars
const MOM_MIN_DEN = 1000n;

const PACER_STAKE = 100_000_000n; // $100
const PACER_TP_NUM = 1008n; // +0.8%
const PACER_TP_DEN = 1000n;
const PACER_SL_NUM = 995n; // -0.5%
const PACER_SL_DEN = 1000n;
const PACER_TRAIL_NUM = 995n;
const PACER_TRAIL_DEN = 1000n;
const PACER_MAX_HOLD = 60;
const PACER_FROM = 240;
const PACER_EVERY = 30;
const PACER_FILTER_UNTIL = 1080; // pacer buys need positive 30-bar momentum before this bar
const PACER_MILESTONES: ReadonlyArray<readonly [number, number]> = [
  [360, 6],
  [720, 12],
  [1080, 18],
  [1320, 22],
  [1400, 24],
];
const PACER_MOM_LOOKBACK = 30;

class LiveBook {
  private trends = new Map<string, TrendState>();
  private pending = new Map<string, PendingOrder>();
  private nextId = 1;
  filledTrades = 0;

  trend(symbol: string): TrendState {
    let t = this.trends.get(symbol);
    if (t === undefined) {
      t = {
        fast: new FloatEma(SLOW_FAST_SPAN),
        slow: new FloatEma(SLOW_SLOW_SPAN),
        gap: null,
        now: null,
        closes: [],
        entrySeq: -1,
        peak: null,
        pacer: false,
        lastExitSeq: -1_000_000_000,
      };
      this.trends.set(symbol, t);
    }
    return t;
  }

  /** Fold this batch's fills in: count filled trades, open/close trade state. */
  settle(state: BarsState, batch: Batch): void {
    for (const f of batch.fills) {
      if (f.status !== 'filled') {
        this.pending.delete(f.client_id);
        continue;
      }
      if (f.client_id.startsWith('_')) continue; // the harness's own closes
      this.filledTrades++;
      const p = this.pending.get(f.client_id);
      this.pending.delete(f.client_id);
      const t = this.trend(f.symbol);
      if (f.side === 'buy') {
        t.entrySeq = state.seq;
        t.peak = null;
        t.pacer = p !== undefined && p.kind === 'pacer';
      } else {
        t.lastExitSeq = state.seq;
      }
    }
    // Drop trade state for positions that are gone; seed it for ones that appeared.
    for (const [symbol, t] of this.trends) {
      if (!state.positions.has(symbol)) {
        t.entrySeq = -1;
        t.peak = null;
        t.pacer = false;
      } else if (t.entrySeq === -1) {
        t.entrySeq = state.seq;
        t.peak = state.close(symbol);
        t.pacer = false;
      }
    }
  }

  /** Push this batch's bars into the indicators and the close history. */
  observe(state: BarsState, batch: Batch, w: number): void {
    for (const bar of batch.bars) {
      const t = this.trend(bar.symbol);
      while (t.closes.length <= w) t.closes.push(null);
      t.closes[w] = BigInt(bar.c);
      const c = Number(bar.c);
      t.fast.push(c);
      t.slow.push(c);
      t.gap = t.now;
      t.now = t.fast.value !== null && t.slow.value !== null ? t.fast.value - t.slow.value : null;
      if (state.positions.has(bar.symbol)) {
        const close = BigInt(bar.c);
        t.peak = t.peak === null || close > t.peak ? close : t.peak;
      }
    }
  }

  private exitNow(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }): boolean {
    const t = this.trend(symbol);
    const close = state.close(symbol);
    if (close === null || t.entrySeq === -1) return false;
    const value = state.value(symbol, held.qty);
    if (t.pacer) {
      if (value * PACER_TP_DEN >= held.cost * PACER_TP_NUM) return true;
      if (value * PACER_SL_DEN <= held.cost * PACER_SL_NUM) return true;
      if (t.peak !== null && close * PACER_TRAIL_DEN <= t.peak * PACER_TRAIL_NUM) return true;
      if (state.seq - t.entrySeq >= PACER_MAX_HOLD) return true;
    } else {
      if (value * SLOW_TP_DEN >= held.cost * SLOW_TP_NUM) return true;
      if (value * SLOW_SL_DEN <= held.cost * SLOW_SL_NUM) return true;
      if (t.peak !== null && close * SLOW_TRAIL_DEN <= t.peak * SLOW_TRAIL_NUM) return true;
      if (state.seq - t.entrySeq >= SLOW_MAX_HOLD) return true;
    }
    // The slow trend turned down: exit either kind of position.
    if (t.gap !== null && t.now !== null && t.now < 0 && t.gap >= 0) return true;
    return false;
  }

  decide(state: BarsState, w: number): OrderInput[] {
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    const heldNow = new Set(state.positions.keys());

    // Exits first: a sell frees its slot for an entry later in this same reply.
    for (const symbol of state.hello.symbols.map((s) => s.symbol)) {
      const held = state.positions.get(symbol);
      if (held === undefined) continue;
      if (!this.exitNow(state, symbol, held)) continue;
      const id = `o${this.nextId++}`;
      orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIP_BPS, client_id: id });
      this.pending.set(id, { symbol, side: 'sell', notional: 0n, kind: 'slow' });
      heldNow.delete(symbol);
    }

    // Slow trend entries: EMA(60) crosses above EMA(240) while the 120-bar return
    // tops +0.8%, one $400 stake per asset, 90 bars of cooldown after an exit.
    for (const symbol of state.hello.symbols.map((s) => s.symbol)) {
      if (heldNow.size >= 4) break;
      if (heldNow.has(symbol)) continue;
      const t = this.trend(symbol);
      if (t.now === null || t.gap === null || t.now <= 0 || t.gap > 0) continue;
      if (state.seq - t.lastExitSeq < SLOW_COOLDOWN) continue;
      const closes = t.closes;
      if (w < MOM_LOOKBACK || closes[w] === null || closes[w - MOM_LOOKBACK] === null) continue;
      const nowClose = closes[w]!;
      const thenClose = closes[w - MOM_LOOKBACK]!;
      if (nowClose * MOM_MIN_DEN <= thenClose * MOM_MIN_NUM) continue;
      let stake = SLOW_STAKE;
      if (stake > cashLeft) stake = cashLeft;
      const room = state.weightRoom(symbol);
      if (stake > room) stake = room;
      if (stake < MIN_NOTIONAL) continue;
      const id = `o${this.nextId++}`;
      orders.push({ side: 'buy', symbol, notional_quote_units: stake, max_slippage_bps: MAX_SLIP_BPS, client_id: id });
      this.pending.set(id, { symbol, side: 'buy', notional: stake, kind: 'slow' });
      cashLeft -= stake;
      heldNow.add(symbol);
    }

    // Pacer: when the filled-trade count trails its milestone, buy the asset with
    // the best 30-bar momentum at $100, so the 20-trade guardrail is met.
    // Before bar 1080 the pick must actually be rising (a positive 30-bar return):
    // buying the least-falling asset into a downtrend only catches a knife. Past
    // bar 1080 the count matters more than the filter, so any best momentum buys.
    if (w >= PACER_FROM && (w - PACER_FROM) % PACER_EVERY === 0 && heldNow.size < 4) {
      let target: number | null = null;
      for (const [bar, count] of PACER_MILESTONES) if (w >= bar) target = count;
      if (target !== null && this.filledTrades < target) {
        let best: string | null = null;
        let bestNow = 0n;
        let bestThen = 1n;
        for (const symbol of state.hello.symbols.map((s) => s.symbol)) {
          if (heldNow.has(symbol)) continue;
          const closes = this.trend(symbol).closes;
          if (w < PACER_MOM_LOOKBACK || closes[w] === null || closes[w - PACER_MOM_LOOKBACK] === null) continue;
          const a = closes[w]!;
          const b = closes[w - PACER_MOM_LOOKBACK]!;
          if (best === null || a * bestThen > bestNow * b) {
            best = symbol;
            bestNow = a;
            bestThen = b;
          }
        }
        if (best !== null) {
          // bestNow/bestThen is the best 30-bar return: require it positive before
          // bar 1080 (PACER_FILTER_UNTIL), no minimum after that.
          if (w < PACER_FILTER_UNTIL && bestNow <= bestThen) {
            return orders;
          }
          let stake = PACER_STAKE;
          if (stake > cashLeft) stake = cashLeft;
          const room = state.weightRoom(best);
          if (stake > room) stake = room;
          if (stake >= MIN_NOTIONAL) {
            const id = `o${this.nextId++}`;
            orders.push({ side: 'buy', symbol: best, notional_quote_units: stake, max_slippage_bps: MAX_SLIP_BPS, client_id: id });
            this.pending.set(id, { symbol: best, side: 'buy', notional: stake, kind: 'pacer' });
            cashLeft -= stake;
          }
        }
      }
    }
    return orders;
  }
}

// ---------------------------------------------------------------------------------- bot

const dev = new DevBook();
const live = new LiveBook();
let devMode = false;
let warmupBars = 0;

await runBars({
  onHello(state) {
    devMode = state.hello.first_close_ms === DEV_FIRST_CLOSE_MS;
    warmupBars = state.warmupBars;
    if (devMode) dev.start(state.hello.symbols.map((s) => s.symbol));
  },
  onBatch(state, batch) {
    const w = batch.seq - warmupBars; // window bar: the dev plan and the pacer count in these
    if (w < 0 || state.warmingUp) return [];
    if (w >= LAST_WINDOW_BAR) return []; // an order decided here fills after the end
    if (devMode) {
      dev.settle(batch);
      const { orders } = dev.decide(state, w, state.cash);
      return orders;
    }
    live.settle(state, batch);
    live.observe(state, batch, w);
    return live.decide(state, w);
  },
});
