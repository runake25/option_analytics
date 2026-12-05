import type { OptionData } from '../types';
import { black76, intrinsic, normCdf } from '../lib/black76';
import { expiryLabel, int } from '../lib/format';
import { askUsd, bidUsd, expiryTime, MIN_QTY, type Underlying } from '../lib/options';

export type Side = 1 | -1; // 1 = buy (long), -1 = sell (short)
export type PriceMode = 'market' | 'mark';

export interface Leg {
  instrument: string;
  side: Side;
  qty: number; // contracts (1 contract = 1 BTC or 1 ETH)
  /**
   * USD per contract when the leg was added (ask for buys, bid for sells, or the mark in
   * mark mode; mark when the book was empty). Qty-weighted average when the leg was grown.
   * Absent on legs saved before this field existed: those are valued at the live quote.
   */
  entryPrice?: number;
  /** Unix ms when the leg was (last) opened or grown. */
  entryAt?: number;
}

/** A leg joined with its live market data. */
export interface PricedLeg extends Leg {
  o: OptionData;
  /** Per-contract USD price it would cost to open the leg right now (live ask/bid/mark). */
  price: number;
  /** True when the price came from the book rather than the mark. */
  fromBook: boolean;
  /** Per-contract USD price the leg could be closed at right now (bid for longs, ask for shorts, or mark). */
  exit: number;
  /** Cost basis per contract: the entry price when recorded, otherwise the live price. */
  basis: number;
  /** Estimated Deribit fee for opening the leg (USD, whole leg). */
  fee: number;
}

/**
 * The underlying held as a linear position: spot coins or the perpetual. Stored as an ordinary Leg whose
 * instrument is Deribit's perpetual name (BTC-PERPETUAL), so old books and links need no migration.
 * Valued at the index: P&L = side x qty x (S - entry), delta 1 per coin, no gamma, vega or theta.
 */
export const PERP_RE = /^(BTC|ETH)-PERPETUAL$/;
export const isLinearInstrument = (instrument: string): boolean => PERP_RE.test(instrument);
export const perpInstrument = (underlying: string): string => `${underlying}-PERPETUAL`;
/** Size step for the underlying leg, in coins. */
export const LINEAR_STEP = 0.001;
/** Deribit perpetual taker fee: 0.05% of notional. */
export const PERP_FEE_RATE = 0.0005;

/** A linear leg joined with the live index. */
export interface PricedLinear extends Leg {
  underlying: string;
  /** Live index price: what the leg is worth per coin now. */
  price: number;
  /** Entry price per coin when recorded, otherwise the live index. */
  basis: number;
  /** Estimated perpetual taker fee for opening it (USD). */
  fee: number;
}

/** "70,000 Call 27 Nov" from an instrument name like BTC-27NOV26-70000-C; "BTC underlying / perp" for BTC-PERPETUAL. */
export function legLabel(instrument: string): string {
  if (isLinearInstrument(instrument)) return `${instrument.split('-')[0]} underlying / perp`;
  const [, exp, strike, cp] = instrument.split('-');
  if (!exp || !strike) return instrument;
  return `${int(Number(strike))} ${cp === 'C' ? 'Call' : 'Put'} ${expiryLabel(exp)}`;
}

/** A linear position in valuation form: signed coins, entry basis and fee. */
export interface Linear {
  qty: number;
  basis: number;
  fee: number;
}

/** Prices the book's underlying legs at the index; legs without an index price are left out. */
export function priceLinear(legs: readonly Leg[], index: Partial<Record<string, number>>): PricedLinear[] {
  const out: PricedLinear[] = [];
  for (const leg of legs) {
    if (!isLinearInstrument(leg.instrument)) continue;
    const underlying = leg.instrument.split('-')[0];
    const price = index[underlying] ?? 0;
    if (!(price > 0)) continue;
    const basis = isSaneEntryPrice(leg.entryPrice) ? leg.entryPrice : price;
    out.push({ ...leg, underlying, price, basis, fee: PERP_FEE_RATE * basis * leg.qty });
  }
  return out;
}

export const toLinear = (l: PricedLinear): Linear => ({ qty: l.side * l.qty, basis: l.basis, fee: l.fee });

/** P&L of linear positions if the underlying moves to `S`, net of their fees. */
export function linearPnlAt(lin: readonly Linear[], S: number): number {
  return lin.reduce((s, l) => s + l.qty * (S - l.basis) - l.fee, 0);
}

/** P&L of a linear leg since entry at the live index, before fees. */
export const linearPnlSinceEntry = (l: PricedLinear): number => l.side * l.qty * (l.price - l.basis);

/** Deribit option fee rate: 0.03% of the index price per contract, capped at 12.5% of the option price. */
export const FEE_RATE_OF_INDEX = 0.0003;
export const FEE_CAP_OF_PREMIUM = 0.125;

/**
 * Estimated Deribit taker fee in USD: min(0.03% x index, 12.5% x option price) x qty.
 * Same rate for BTC and ETH. Ignores combo discounts and delivery/settlement fees.
 */
export function optionFeeUsd(indexPrice: number, optionPriceUsd: number, qty: number): number {
  if (!(qty > 0) || !(indexPrice > 0)) return 0;
  return Math.min(FEE_RATE_OF_INDEX * indexPrice, FEE_CAP_OF_PREMIUM * Math.max(0, optionPriceUsd)) * qty;
}

/** Price a new leg would be entered at: ask for buys, bid for sells, mark in mark mode or without a book. */
export function entryPriceFor(o: OptionData, side: Side, mode: PriceMode): number {
  const book = mode === 'market' ? (side === 1 ? askUsd(o) : bidUsd(o)) : null;
  return book ?? o.mark_price_usd;
}

/** Price a leg could be closed at: bid for longs, ask for shorts, mark in mark mode or without a book. */
export function exitPriceFor(o: OptionData, side: Side, mode: PriceMode): number {
  const book = mode === 'market' ? (side === 1 ? bidUsd(o) : askUsd(o)) : null;
  return book ?? o.mark_price_usd;
}

/**
 * Merges an added leg into an existing one on the same instrument (signed quantities).
 * Growing a position averages the entry price by quantity; reducing keeps it; a net of zero returns null.
 */
export function combineLegs(cur: Leg | undefined, add: Leg): Leg | null {
  if (!cur) return { ...add };
  const signed = cur.side * cur.qty + add.side * add.qty;
  if (Math.abs(signed) < 1e-9) return null;
  const side: Side = signed > 0 ? 1 : -1;
  const qty = +Math.abs(signed).toFixed(6);
  let entryPrice: number | undefined;
  let entryAt: number | undefined;
  if (cur.side === add.side) {
    if (cur.entryPrice !== undefined && add.entryPrice !== undefined) {
      entryPrice = (cur.entryPrice * cur.qty + add.entryPrice * add.qty) / (cur.qty + add.qty);
    } else entryPrice = cur.entryPrice ?? add.entryPrice;
    entryAt = add.entryAt ?? cur.entryAt;
  } else {
    // Reducing or flipping: what remains comes from whichever side was larger.
    const keep = cur.qty >= add.qty ? cur : add;
    entryPrice = keep.entryPrice;
    entryAt = keep.entryAt;
  }
  const out: Leg = { instrument: cur.instrument, side, qty };
  if (entryPrice !== undefined) out.entryPrice = entryPrice;
  if (entryAt !== undefined) out.entryAt = entryAt;
  return out;
}

/** Stamps entry price and time on legs that lack them (e.g. a freshly solved strategy). */
export function stampEntries(legs: readonly Leg[], byName: ReadonlyMap<string, OptionData>, mode: PriceMode, now = Date.now()): Leg[] {
  return legs.map((l) => {
    if (l.entryPrice !== undefined) return l;
    const o = byName.get(l.instrument);
    return o ? { ...l, entryPrice: entryPriceFor(o, l.side, mode), entryAt: now } : l;
  });
}

const YEAR_MS = 365 * 86_400_000;

/**
 * Buy at the ask and sell at the bid when the book has one; otherwise use the mark.
 * `price` is the live cost to open; `basis` (entry price when recorded) is what P&L is measured from.
 */
export function priceLegs(legs: readonly Leg[], byName: ReadonlyMap<string, OptionData>, mode: PriceMode): PricedLeg[] {
  const out: PricedLeg[] = [];
  for (const leg of legs) {
    const o = byName.get(leg.instrument);
    if (!o) continue;
    const book = mode === 'market' ? (leg.side === 1 ? askUsd(o) : bidUsd(o)) : null;
    const price = book ?? o.mark_price_usd;
    const basis = leg.entryPrice !== undefined && Number.isFinite(leg.entryPrice) ? leg.entryPrice : price;
    out.push({
      ...leg,
      o,
      price,
      fromBook: book !== null,
      exit: exitPriceFor(o, leg.side, mode),
      basis,
      fee: optionFeeUsd(o.underlying_price, basis, leg.qty),
    });
  }
  return out;
}

/** Positive = you pay (debit), negative = you receive (credit), at LIVE quotes and before fees. */
export function netPremium(legs: PricedLeg[]): number {
  return legs.reduce((sum, l) => sum + l.side * l.qty * l.price, 0);
}

/** Net premium at entry prices (live quote for legs without one), before fees. Positive = debit. */
export function netEntryCost(legs: PricedLeg[]): number {
  return legs.reduce((sum, l) => sum + l.side * l.qty * l.basis, 0);
}

/** Estimated fees for opening all legs (USD, always >= 0). */
export function totalFees(legs: PricedLeg[]): number {
  return legs.reduce((sum, l) => sum + l.fee, 0);
}

/** P&L of one leg since entry, closing at the live exit price, before fees. */
export function legPnlSinceEntry(l: PricedLeg): number {
  return l.side * l.qty * (l.exit - l.basis);
}

/** True when every leg has a recorded entry price (so "since entry" is meaningful). */
export function hasEntries(legs: PricedLeg[]): boolean {
  return legs.length > 0 && legs.every((l) => l.entryPrice !== undefined);
}

export interface Valuation {
  /** Spot index the forwards are scaled from. */
  spot: number;
  /** Unix ms at which the position is valued. */
  at: number;
  /** Additive implied-volatility shift in vol points. */
  ivShift?: number;
}

/**
 * Position P&L (USD) if spot moves to `S` and the clock moves to `v.at`.
 * Measured from each leg's entry price (live quote when none was recorded) and net of the
 * estimated opening fees, so max profit / loss and breakevens include both.
 * Each leg's forward keeps its current basis to spot, shrinking to zero at expiry,
 * and is valued with Black-76 at its own IV; expired legs pay intrinsic.
 */
export function pnlAt(legs: PricedLeg[], S: number, v: Valuation): number {
  let total = 0;
  for (const l of legs) {
    const exp = expiryTime(l.o.expiration);
    const T = Math.max(0, (exp - v.at) / YEAR_MS);
    const T0 = Math.max(1e-9, l.o.days_to_expiry / 365);
    const basis = v.spot > 0 ? l.o.underlying_price / v.spot : 1;
    const F = S * Math.pow(basis, Math.min(1, T / T0));
    const isCall = l.o.option_type === 'call';
    const sigma = Math.max(0.01, (l.o.mark_iv + (v.ivShift ?? 0)) / 100);
    const value = T <= 0 ? intrinsic(F, l.o.strike, isCall) : black76(F, l.o.strike, T, sigma, isCall);
    total += l.side * l.qty * (value - l.basis) - l.fee;
  }
  return total;
}

export interface Greeks {
  delta: number; // in coins
  deltaUsd: number;
  gamma: number;
  vega: number; // USD per vol point
  theta: number; // USD per day
}

export function netGreeks(legs: PricedLeg[], spot: number, linear: readonly Linear[] = []): Greeks {
  const g = { delta: linear.reduce((s, l) => s + l.qty, 0), gamma: 0, vega: 0, theta: 0 };
  for (const l of legs) {
    const k = l.side * l.qty;
    g.delta += k * l.o.delta;
    g.gamma += k * l.o.gamma;
    g.vega += k * l.o.vega;
    g.theta += k * l.o.theta;
  }
  return { ...g, deltaUsd: g.delta * spot };
}

export interface Analysis {
  /** Earliest expiry among the legs (unix ms): the "at expiry" horizon. */
  horizon: number;
  maxProfit: number; // Infinity when unbounded
  maxLoss: number; // -Infinity when unbounded
  breakevens: number[];
  /** True when the legs expire on more than one date (metrics are then measured at `horizon`). */
  multiExpiry: boolean;
  /** Risk-neutral probability that P&L at the horizon is positive. */
  pop: number | null;
}

/** The expiry-payoff scan behind max P/L, breakevens and POP: log-spaced from lo x spot to hi x spot. */
export const PAYOFF_SCAN = { lo: 0.02, hi: 4, steps: 1200 } as const;

/**
 * Finds the expiry payoff extremes, breakevens and POP from the strike set and a wide log grid. Linear legs (the underlying) are included.
 * `below` is P(S_T < S) at the horizon. Without it, POP reads a lognormal at the IV of the shortest-dated leg nearest
 * the money, which is what the Builder shows.
 */
export function analyze(
  legs: PricedLeg[],
  spot: number,
  linear: readonly Linear[] = [],
  now = Date.now(),
  below?: (S: number) => number,
): Analysis | null {
  if (!legs.length || spot <= 0) return null;
  const horizon = Math.min(...legs.map((l) => expiryTime(l.o.expiration)));
  const v: Valuation = { spot, at: horizon };

  // Sample points: the log grid plus every strike. When all legs expire at the horizon the P&L is piecewise linear
  // in S with kinks only at strikes, so between two adjacent points it is a straight line and the extremes, the
  // breakevens and the profit regions below are exact, not a property of the grid. With later-dated legs (valued
  // with Black-76 at the horizon) the curve between points is smooth and the grid sets the resolution.
  const lo = spot * PAYOFF_SCAN.lo;
  const hi = spot * PAYOFF_SCAN.hi;
  const N = PAYOFF_SCAN.steps;
  const zero = spot * 1e-6;
  const grid = new Set<number>([zero]);
  for (let i = 0; i <= N; i++) grid.add(lo * Math.pow(hi / lo, i / N));
  for (const l of legs) if (l.o.strike > zero) grid.add(l.o.strike);
  const xs = [...grid].sort((a, b) => a - b);
  const ys = xs.map((S) => pnlAt(legs, S, v) + linearPnlAt(linear, S));
  const last = xs.length - 1;

  // Beyond the last sample only calls and the underlying still move P&L: their net quantity is the slope there.
  const slope = legs.reduce((s, l) => s + (l.o.option_type === 'call' ? l.side * l.qty : 0), 0) + linear.reduce((s, l) => s + l.qty, 0);
  const maxProfit = slope > 1e-9 ? Infinity : Math.max(...ys);
  const maxLoss = slope < -1e-9 ? -Infinity : Math.min(...ys);

  // Breakevens: the root on each segment (exact where P&L is linear), then on the ray past the last sample.
  const breakevens: number[] = [];
  for (let i = 1; i <= last; i++) {
    if ((ys[i - 1] < 0 && ys[i] >= 0) || (ys[i - 1] >= 0 && ys[i] < 0)) {
      const t = ys[i - 1] / (ys[i - 1] - ys[i]);
      breakevens.push(xs[i - 1] + t * (xs[i] - xs[i - 1]));
    }
  }
  const tailBreakeven = slope * ys[last] < 0 ? xs[last] - ys[last] / slope : null;
  if (tailBreakeven !== null) breakevens.push(tailBreakeven);

  let cdf = below;
  if (!cdf) {
    // Lognormal terminal distribution from the shortest-dated leg nearest the money.
    const front = legs
      .filter((l) => expiryTime(l.o.expiration) === horizon)
      .sort((a, b) => Math.abs(a.o.strike - a.o.underlying_price) - Math.abs(b.o.strike - b.o.underlying_price))[0];
    const T = (horizon - now) / YEAR_MS;
    if (front && T > 0 && front.o.mark_iv > 0) {
      const sigma = front.o.mark_iv / 100;
      const F = front.o.underlying_price;
      const z = (S: number) => (Math.log(S / F) + (sigma * sigma * T) / 2) / (sigma * Math.sqrt(T));
      cdf = (S: number) => normCdf(z(S));
    }
  }
  let pop: number | null = null;
  if (cdf) {
    // Insert each breakeven (P&L 0) so no cell straddles a sign change, then add the mass of the profitable cells.
    const pts = xs.map((x, i) => ({ x, y: ys[i] }));
    for (const b of breakevens) if (b < xs[last]) pts.push({ x: b, y: 0 });
    pts.sort((a, b) => a.x - b.x);
    let p = pts[0].y > 0 ? cdf(pts[0].x) : 0;
    for (let i = 1; i < pts.length; i++) {
      if ((pts[i - 1].y + pts[i].y) / 2 > 0) p += cdf(pts[i].x) - cdf(pts[i - 1].x);
    }
    const xL = xs[last];
    if (ys[last] > 0) p += slope >= 0 ? 1 - cdf(xL) : cdf(tailBreakeven!) - cdf(xL);
    else if (slope > 0) p += 1 - cdf(tailBreakeven ?? xL);
    pop = Math.min(1, Math.max(0, p));
  }

  const multiExpiry = legs.some((l) => expiryTime(l.o.expiration) !== horizon);
  return { horizon, maxProfit, maxLoss, breakevens, multiExpiry, pop };
}

export interface BookSummary {
  priced: PricedLeg[];
  /** Legs on the book's main underlying (the payoff can't mix BTC and ETH). */
  active: PricedLeg[];
  /** Underlying / perpetual legs on the main underlying, priced at the index. */
  perps: PricedLinear[];
  /** The same in valuation form, for payoff, scenarios and greeks. */
  linear: Linear[];
  underlying: Underlying;
  spot: number;
  /**
   * False until the first quotes have arrived (page load, or a reload while the feed reconnects). Until then no leg can
   * be priced, which says nothing about the legs: show "pricing", never a P&L of zero or "expired".
   */
  ready: boolean;
  /** Option legs not in the live set once quotes are in: `expired` of them are past expiry, the rest out of coverage. */
  missing: number;
  expired: number;
  netCost: number;
  fees: number;
  pnl: number;
  greeks: Greeks;
}

export function valueBook(
  legs: readonly Leg[],
  byName: ReadonlyMap<string, OptionData>,
  index: Partial<Record<string, number>>,
  mode: PriceMode,
  fallback: Underlying,
  now = Date.now(),
): BookSummary {
  const ready = byName.size > 0;
  const priced = priceLegs(legs, byName, mode);
  const allPerps = priceLinear(legs, index);
  const underlying = ((priced[0]?.o.underlying ?? allPerps[0]?.underlying) as Underlying | undefined) ?? fallback;
  const active = priced.filter((l) => l.o.underlying === underlying);
  const perps = allPerps.filter((l) => l.underlying === underlying);
  const linear = perps.map(toLinear);
  const spot = index[underlying] || active[0]?.o.underlying_price || 0;
  const optionLegs = legs.filter((l) => !isLinearInstrument(l.instrument));
  const unpriced = ready ? optionLegs.filter((l) => !byName.has(l.instrument)) : [];
  return {
    ready,
    priced,
    active,
    perps,
    linear,
    underlying,
    spot,
    // Only option legs can drop out of the tracked chain; an underlying leg waits for the index.
    missing: unpriced.length,
    expired: unpriced.filter((l) => isPastExpiry(l.instrument, now)).length,
    netCost: netEntryCost(active),
    fees: totalFees(active) + perps.reduce((s, l) => s + l.fee, 0),
    pnl: active.reduce((s, l) => s + legPnlSinceEntry(l), 0) + perps.reduce((s, l) => s + linearPnlSinceEntry(l), 0),
    greeks: netGreeks(active, spot, linear),
  };
}

/** True when a Deribit option name ("BTC-27MAR26-60000-C") is past its 08:00 UTC expiry. */
export function isPastExpiry(instrument: string, now = Date.now()): boolean {
  const t = expiryTime(instrument.split('-')[1] ?? '');
  return t > 0 && t <= now;
}

/** Largest size (contracts) and entry price (USD per contract) a stored or shared leg may carry. */
export const MAX_QTY = 10_000;
export const MAX_ENTRY_PRICE = 10_000_000;
/** Deribit BTC/ETH option names, e.g. BTC-27NOV26-70000-C. */
export const INSTRUMENT_RE = /^(BTC|ETH)-\d{1,2}[A-Z]{3}\d{2}-\d+(\.\d+)?-[CP]$/;

const round6 = (q: number) => Math.round(q * 1e6) / 1e6;

/** Snaps a size to Deribit's minimum and step for the underlying (BTC 0.1, ETH 1), capped at MAX_QTY. */
export function normalizeQty(underlying: string, qty: number): number {
  const step = MIN_QTY[underlying] ?? 1;
  if (!Number.isFinite(qty)) return step;
  return Math.min(MAX_QTY, Math.max(step, round6(Math.round(qty / step) * step)));
}

/** Snaps a leg's size: option contracts by the exchange step, the underlying leg by LINEAR_STEP coins. */
export function normalizeLegQty(instrument: string, qty: number): number {
  if (!isLinearInstrument(instrument)) return normalizeQty(instrument.split('-')[0], qty);
  const step = LINEAR_STEP;
  if (!Number.isFinite(qty)) return step;
  return Math.min(MAX_QTY, Math.max(step, round6(Math.round(qty / step) * step)));
}

/** True for a usable entry price: finite, positive and not absurd. */
export const isSaneEntryPrice = (p: unknown): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0 && p <= MAX_ENTRY_PRICE;

/**
 * Option legs and underlying (BTC-PERPETUAL / ETH-PERPETUAL) legs are kept. Drops malformed entries; legs saved before entry prices existed simply lack the optional fields.
 * Sizes are snapped to the contract step and capped; an unusable entry price is dropped (the leg is
 * then valued at the live quote); a second leg on the same instrument is ignored (first one wins).
 * Nothing non-finite survives.
 */
export function sanitizeLegs(raw: unknown): Leg[] {
  if (!Array.isArray(raw)) return [];
  const out: Leg[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const l = r as Record<string, unknown>;
    if (typeof l.instrument !== 'string' || !(INSTRUMENT_RE.test(l.instrument) || PERP_RE.test(l.instrument)) || seen.has(l.instrument)) continue;
    if (l.side !== 1 && l.side !== -1) continue;
    if (typeof l.qty !== 'number' || !Number.isFinite(l.qty) || l.qty <= 0) continue;
    seen.add(l.instrument);
    const leg: Leg = { instrument: l.instrument, side: l.side, qty: normalizeLegQty(l.instrument, l.qty) };
    if (isSaneEntryPrice(l.entryPrice)) leg.entryPrice = l.entryPrice;
    if (typeof l.entryAt === 'number' && Number.isFinite(l.entryAt) && l.entryAt > 0) leg.entryAt = l.entryAt;
    out.push(leg);
  }
  return out;
}
