import type { OptionData } from '../types';
import type { Leg } from '../position/model';
import { expiryTime, liquidityScore, type Underlying } from '../lib/options';
import { black76Greeks, DAY_MS } from './greeks';
import {
  DEFAULT_SCREEN,
  execPrice,
  fmtDelta,
  fmtNum,
  fmtUsd,
  isCall,
  minQty,
  roundQty,
  screenOptions,
  yearsToExpiry,
  type Screen,
} from './common';

export type StrategyKind =
  | 'protective-put'
  | 'covered-call'
  | 'collar'
  | 'bull-call'
  | 'bear-put'
  | 'straddle'
  | 'strangle'
  | 'short-straddle'
  | 'short-strangle'
  | 'butterfly'
  | 'iron-condor'
  | 'risk-reversal'
  | 'calendar';

export interface StrategyOpts {
  /** Contracts per leg (1 contract = 1 coin). Default: 1 coin, or the minimum order size if larger. */
  qty?: number;
  /** Coins held; sizes protective puts, covered calls and collars instead of qty. */
  spotQty?: number;
  /** Valuation time in unix ms. Default: Date.now(). */
  now?: number;
  /** Liquidity screen: widest bid/ask spread as a fraction of mid. Default 0.25. */
  maxSpreadPct?: number;
  /** Liquidity screen: minimum open interest. Default: any. */
  minOpenInterest?: number;
  /** Put strike floor (protective put, collar). */
  floor?: number;
  /** Call strike cap (covered call, collar). */
  cap?: number;
  /** Price target: short leg of a vertical, butterfly centre. */
  target?: number;
  /** Absolute delta of the main leg: put/call/strangle/risk reversal (default 0.25), long leg of a vertical (default 0.5). */
  delta?: number;
  /** Absolute delta of the short leg of a vertical (0.25) or condor body (0.16). */
  shortDelta?: number;
  /** Absolute delta of the iron condor wings (0.05). */
  wingDelta?: number;
  /** Collar: accept a net cost within this many USD per coin of zero. Default 0.5% of the forward. */
  collarTolerance?: number;
  /** Risk reversal: long put / short call instead of long call / short put. */
  bearish?: boolean;
  /** Calendar: option type. Default call. */
  optionType?: 'call' | 'put';
}

export interface StrategyMetrics {
  forward: number;
  atmIv: number;
  expectedMove: number;
  yearsToExpiry: number;
  /** Premium of the whole package, signed, crossing the book: positive = you pay. */
  netCostUsd: number;
  /** Absolute delta of each leg, keyed by instrument. */
  legDeltas: Record<string, number>;
  floor?: number;
  cap?: number;
  wingWidths?: { lower: number; upper: number };
  /**
   * Coins of the underlying the strategy assumes you hold (protective put, covered call, collar).
   * Not in `legs`, which are options only: the builder adds it as an "underlying / perpetual" leg.
   */
  underlyingQty?: number;
  warnings: string[];
}

export type StrategyResult = { legs: Leg[]; rationale: string; metrics: StrategyMetrics } | { error: string };

interface Ctx {
  F: number;
  T: number;
  atmIv: number;
  em: number;
  underlying: Underlying;
  expiry: string;
  all: OptionData[];
  calls: OptionData[];
  puts: OptionData[];
  delta: Map<string, number>;
  warnings: string[];
  opts: StrategyOpts;
  now: number;
}

type Pick = { o: OptionData; side: 1 | -1; qty: number };

function buildCtx(chain: OptionData[], underlying: Underlying, expiry: string, opts: StrategyOpts): Ctx | { error: string } {
  const now = opts.now ?? Date.now();
  const all = chain.filter((o) => o.underlying === underlying && o.expiration === expiry);
  if (!all.length) return { error: `No ${underlying} options listed for ${expiry}.` };
  const F = all[0].underlying_price;
  const T = yearsToExpiry(all[0], now);
  if (!(F > 0) || !(T > 0)) return { error: `${expiry} has expired or has no forward price.` };

  let atmStrike = NaN;
  for (const o of all) {
    if (o.mark_iv > 0 && (Number.isNaN(atmStrike) || Math.abs(o.strike - F) < Math.abs(atmStrike - F))) atmStrike = o.strike;
  }
  const atm = all.filter((o) => o.strike === atmStrike && o.mark_iv > 0);
  if (!atm.length) return { error: `${expiry} has no implied volatility data.` };
  const atmIv = atm.reduce((s, o) => s + o.mark_iv, 0) / atm.length / 100;

  const screen: Screen = {
    maxSpreadPct: opts.maxSpreadPct ?? DEFAULT_SCREEN.maxSpreadPct,
    minOpenInterest: opts.minOpenInterest ?? DEFAULT_SCREEN.minOpenInterest,
  };
  const screened = screenOptions(all, screen);
  const delta = new Map<string, number>();
  for (const o of all) {
    if (o.mark_iv > 0) delta.set(o.instrument_name, black76Greeks(F, o.strike, T, o.mark_iv / 100, isCall(o)).delta);
  }
  return {
    F,
    T,
    atmIv,
    em: F * atmIv * Math.sqrt(T),
    underlying,
    expiry,
    all,
    calls: screened.list.filter(isCall).sort((a, b) => a.strike - b.strike),
    puts: screened.list.filter((o) => !isCall(o)).sort((a, b) => a.strike - b.strike),
    delta,
    warnings: [...screened.warnings],
    opts,
    now,
  };
}

function byDelta(list: OptionData[], ctx: Ctx, target: number, keep: (o: OptionData) => boolean = () => true): OptionData | undefined {
  let best: OptionData | undefined;
  let bestD = Infinity;
  for (const o of list) {
    if (!keep(o)) continue;
    const d = Math.abs((ctx.delta.get(o.instrument_name) ?? NaN) - target);
    if (Number.isNaN(d)) continue;
    if (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && best && liquidityScore(o) > liquidityScore(best))) {
      best = o;
      bestD = d;
    }
  }
  return best;
}

function byStrike(list: OptionData[], price: number, keep: (o: OptionData) => boolean = () => true): OptionData | undefined {
  let best: OptionData | undefined;
  for (const o of list) {
    if (keep(o) && (!best || Math.abs(o.strike - price) < Math.abs(best.strike - price))) best = o;
  }
  return best;
}

function dOf(ctx: Ctx, o: OptionData): number {
  return ctx.delta.get(o.instrument_name) ?? 0;
}

function finish(ctx: Ctx, picks: Pick[], rationaleFor: (netCost: number) => string, extra: Partial<StrategyMetrics> = {}): StrategyResult {
  const warnings = [...ctx.warnings];
  let net = 0;
  for (const p of picks) {
    const q = execPrice(p.o, p.side);
    if (!q.fromBook) warnings.push(`${p.o.instrument_name} has no ${p.side === 1 ? 'ask' : 'bid'}; priced at the mark.`);
    net += p.side * p.qty * q.price;
  }
  const legDeltas: Record<string, number> = {};
  for (const p of picks) legDeltas[p.o.instrument_name] = Math.abs(dOf(ctx, p.o));
  const legs: Leg[] = picks.map((p) => ({ instrument: p.o.instrument_name, side: p.side, qty: p.qty }));
  const all = [...warnings, ...(extra.warnings ?? [])];
  return {
    legs,
    rationale: rationaleFor(net),
    metrics: {
      forward: ctx.F,
      atmIv: ctx.atmIv,
      expectedMove: ctx.em,
      yearsToExpiry: ctx.T,
      netCostUsd: net,
      legDeltas,
      ...extra,
      warnings: all,
    },
  };
}

function sizeOf(ctx: Ctx, useSpot: boolean): number {
  const raw = useSpot && ctx.opts.spotQty ? ctx.opts.spotQty : (ctx.opts.qty ?? 1);
  const q = roundQty(raw, ctx.underlying);
  return q > 0 ? q : minQty(ctx.underlying);
}

const pct = (x: number) => `${(Math.abs(x) * 100).toFixed(1)}%`;
const none = (what: string): { error: string } => ({ error: `No suitable ${what} found for this expiry.` });
const sigmas = (ctx: Ctx, k: number) => `${(Math.abs(k - ctx.F) / ctx.em).toFixed(1)}σ`;
const nearest = (list: number[], x: number): number | undefined =>
  list.reduce<number | undefined>((b, v) => (b === undefined || Math.abs(v - x) < Math.abs(b - x) ? v : b), undefined);

function protectivePut(ctx: Ctx): StrategyResult {
  const { opts } = ctx;
  const put = opts.floor ? byStrike(ctx.puts, opts.floor) : byDelta(ctx.puts, ctx, -(opts.delta ?? 0.25));
  if (!put) return none('put');
  const qty = sizeOf(ctx, true);
  return finish(
    ctx,
    [{ o: put, side: 1, qty }],
    (net) =>
      `Buy the ${fmtNum(put.strike)} put (${opts.floor ? `nearest listed strike to your ${fmtNum(opts.floor)} floor` : `target ${fmtDelta(-(opts.delta ?? 0.25))}, got ${fmtDelta(dOf(ctx, put))}`}) as the floor, ` +
      `${pct(1 - put.strike / ctx.F)} below the forward or ${sigmas(ctx, put.strike)} of the expected move (±$${fmtNum(ctx.em)}); premium ${fmtUsd(net)}.`,
    { floor: put.strike, underlyingQty: qty },
  );
}

function coveredCall(ctx: Ctx): StrategyResult {
  const { opts } = ctx;
  const call = opts.cap ? byStrike(ctx.calls, opts.cap) : byDelta(ctx.calls, ctx, opts.delta ?? 0.25);
  if (!call) return none('call');
  const qty = sizeOf(ctx, true);
  return finish(
    ctx,
    [{ o: call, side: -1, qty }],
    (net) =>
      `Sell the ${fmtNum(call.strike)} call (${opts.cap ? `nearest listed strike to your ${fmtNum(opts.cap)} cap` : `target ${fmtDelta(opts.delta ?? 0.25)}, got ${fmtDelta(dOf(ctx, call))}`}) against held coins: ` +
      `upside is capped ${pct(call.strike / ctx.F - 1)} above the forward (${sigmas(ctx, call.strike)} of the expected move) in exchange for ${fmtUsd(-net)} of premium.`,
    { cap: call.strike, underlyingQty: qty },
  );
}

function collar(ctx: Ctx): StrategyResult {
  const { opts } = ctx;
  const put = opts.floor ? byStrike(ctx.puts, opts.floor) : byDelta(ctx.puts, ctx, -(opts.delta ?? 0.25));
  if (!put) return none('put');
  const putAsk = execPrice(put, 1).price;
  const qty = sizeOf(ctx, true);
  let call: OptionData | undefined;
  if (opts.cap) {
    call = byStrike(ctx.calls, opts.cap, (o) => o.strike > put.strike);
  } else {
    const tol = opts.collarTolerance ?? 0.005 * ctx.F;
    let bestScore = Infinity;
    for (const o of ctx.calls) {
      if (o.strike < ctx.F || o.strike <= put.strike || o.bid_price <= 0) continue;
      const net = putAsk - execPrice(o, -1).price;
      const score = Math.abs(net) + (net > 0 ? 0.1 * tol : 0);
      if (score < bestScore) {
        bestScore = score;
        call = o;
      }
    }
  }
  if (!call) return none('call to fund the put');
  const net1 = putAsk - execPrice(call, -1).price;
  const tol = opts.collarTolerance ?? 0.005 * ctx.F;
  const extra: string[] = [];
  if (Math.abs(net1) > tol) extra.push(`Closest listed call still leaves a net ${fmtUsd(net1)} per coin; the collar is not zero-cost.`);
  return finish(
    ctx,
    [
      { o: put, side: 1, qty },
      { o: call, side: -1, qty },
    ],
    (net) =>
      `Put at ${fmtDelta(dOf(ctx, put))} (strike ${fmtNum(put.strike)}${opts.floor ? ', your floor' : ''}), ` +
      `${opts.cap ? 'call at your cap of' : 'call at'} ${fmtNum(call.strike)} ${opts.cap ? '' : "so the bid offsets the put's ask "}(${fmtDelta(dOf(ctx, call))}); net cost ${fmtUsd(net)}. ` +
      `Coins are protected below ${fmtNum(put.strike)} and capped above ${fmtNum(call.strike)}.`,
    { floor: put.strike, cap: call.strike, underlyingQty: qty, warnings: extra },
  );
}

function vertical(ctx: Ctx, bull: boolean): StrategyResult {
  const { opts } = ctx;
  const list = bull ? ctx.calls : ctx.puts;
  const sgn = bull ? 1 : -1;
  const long = byDelta(list, ctx, sgn * (opts.delta ?? 0.5));
  if (!long) return none(bull ? 'call' : 'put');
  const beyond = (o: OptionData) => (bull ? o.strike > long.strike : o.strike < long.strike);
  const short = opts.target
    ? byStrike(list, opts.target, beyond)
    : byDelta(list, ctx, sgn * (opts.shortDelta ?? 0.25), beyond);
  if (!short) return none(`${bull ? 'higher' : 'lower'} strike for the short leg`);
  const qty = sizeOf(ctx, false);
  return finish(
    ctx,
    [
      { o: long, side: 1, qty },
      { o: short, side: -1, qty },
    ],
    (net) =>
      `Buy the ${fmtNum(long.strike)} ${bull ? 'call' : 'put'} at ${fmtDelta(dOf(ctx, long))} and sell the ${fmtNum(short.strike)} at ${fmtDelta(dOf(ctx, short))}` +
      `${opts.target ? ` (nearest listed strike to your ${fmtNum(opts.target)} target)` : ''}. ` +
      `Max profit is $${fmtNum(Math.abs(short.strike - long.strike) * qty - net)} if ${bull ? 'above' : 'below'} the short strike; net debit ${fmtUsd(net)}.`,
  );
}

function straddle(ctx: Ctx, short = false): StrategyResult {
  const putStrikes = new Set(ctx.puts.map((o) => o.strike));
  const strike = nearest(
    ctx.calls.map((o) => o.strike).filter((k) => putStrikes.has(k)),
    ctx.F,
  );
  if (strike === undefined) return none('strike with both a call and a put');
  const call = ctx.calls.find((o) => o.strike === strike)!;
  const put = ctx.puts.find((o) => o.strike === strike)!;
  const qty = sizeOf(ctx, false);
  const side: 1 | -1 = short ? -1 : 1;
  return finish(
    ctx,
    [
      { o: call, side, qty },
      { o: put, side, qty },
    ],
    (net) =>
      short
        ? `Sell the ${fmtNum(strike)} call and put, the listed strike closest to the forward (${fmtNum(ctx.F)}). ` +
          `Net credit ${fmtUsd(-net)}; it keeps the premium if spot ends near the strike, and loss is unlimited beyond about ±$${fmtNum(ctx.em)}, the move the market prices to expiry.`
        : `Buy the ${fmtNum(strike)} call and put, the listed strike closest to the forward (${fmtNum(ctx.F)}). ` +
          `Net debit ${fmtUsd(net)}; the market prices a move of about ±$${fmtNum(ctx.em)} to expiry, which is roughly the breakeven distance.`,
  );
}

function strangle(ctx: Ctx, short = false): StrategyResult {
  const d = ctx.opts.delta ?? 0.25;
  const call = byDelta(ctx.calls, ctx, d);
  const put = byDelta(ctx.puts, ctx, -d);
  if (!call || !put) return none('wing');
  if (call.strike <= put.strike) return { error: 'Call and put strikes overlap for this expiry.' };
  const qty = sizeOf(ctx, false);
  const side: 1 | -1 = short ? -1 : 1;
  return finish(
    ctx,
    [
      { o: call, side, qty },
      { o: put, side, qty },
    ],
    (net) =>
      `${short ? 'Sell' : 'Buy'} the ${fmtNum(call.strike)} call (${fmtDelta(dOf(ctx, call))}) and the ${fmtNum(put.strike)} put (${fmtDelta(dOf(ctx, put))}), ` +
      `${sigmas(ctx, call.strike)} and ${sigmas(ctx, put.strike)} of the expected move from the forward; ${short ? `net credit ${fmtUsd(-net)}, unlimited loss outside the strikes` : `net debit ${fmtUsd(net)}`}.`,
  );
}

function butterfly(ctx: Ctx): StrategyResult {
  const strikes = ctx.calls.map((o) => o.strike);
  const centre = nearest(strikes, ctx.opts.target ?? ctx.F);
  if (centre === undefined) return none('centre strike');
  const eps = 1e-6 * centre;
  const has = (k: number) => strikes.some((s) => Math.abs(s - k) < eps);
  let width: number | undefined;
  for (const lo of strikes) {
    if (lo >= centre - eps) break;
    const w = centre - lo;
    if (has(centre + w) && (width === undefined || Math.abs(w - ctx.em) < Math.abs(width - ctx.em))) width = w;
  }
  let lo: number;
  let hi: number;
  const extra: string[] = [];
  if (width !== undefined) {
    lo = centre - width;
    hi = centre + width;
  } else {
    const below = nearest(strikes.filter((s) => s < centre - eps), centre - ctx.em);
    const above = nearest(strikes.filter((s) => s > centre + eps), centre + ctx.em);
    if (below === undefined || above === undefined) return none('wing strikes');
    lo = below;
    hi = above;
    extra.push(`No symmetric wings on the listed strikes; wings are ${fmtNum(centre - lo)} below and ${fmtNum(hi - centre)} above the centre.`);
  }
  const get = (k: number) => ctx.calls.find((o) => Math.abs(o.strike - k) < eps)!;
  const qty = sizeOf(ctx, false);
  return finish(
    ctx,
    [
      { o: get(lo), side: 1, qty },
      { o: get(centre), side: -1, qty: +(2 * qty).toFixed(6) },
      { o: get(hi), side: 1, qty },
    ],
    (net) => {
      // The legs' payoff is piecewise linear with kinks at the strikes and flat beyond the upper wing, so the worst
      // case is the lowest payoff at 0 or a strike, less what was paid.
      const payoff = (S: number) => Math.max(S - lo, 0) - 2 * Math.max(S - centre, 0) + Math.max(S - hi, 0);
      const worst = net - Math.min(...[0, lo, centre, hi].map(payoff)) * qty;
      const paid = `Net ${net >= 0 ? 'debit' : 'credit'} ${fmtUsd(Math.abs(net))}`;
      const risk =
        Math.abs(worst - net) < 0.5
          ? `${paid}${net >= 0 ? ', the most you can lose' : ''}.`
          : `${paid}, but the wider upper wing means the worst loss at expiry is $${fmtNum(worst)}.`;
      return (
        `Centre at ${fmtNum(centre)}${ctx.opts.target ? ' (listed strike nearest your target)' : ', the strike nearest the forward'}; ` +
        `wings at ${fmtNum(lo)} and ${fmtNum(hi)}, ${width !== undefined ? `symmetric ±${fmtNum(width)}` : 'asymmetric'} versus the expected move of ±$${fmtNum(ctx.em)} ` +
        `(F x ATM IV x √T). ${risk}`
      );
    },
    { wingWidths: { lower: centre - lo, upper: hi - centre }, warnings: extra },
  );
}

function ironCondor(ctx: Ctx): StrategyResult {
  const sd = ctx.opts.shortDelta ?? 0.16;
  const wd = ctx.opts.wingDelta ?? 0.05;
  const sp = byDelta(ctx.puts, ctx, -sd);
  const sc = byDelta(ctx.calls, ctx, sd);
  if (!sp || !sc) return none('short strikes');
  const lp = byDelta(ctx.puts, ctx, -wd, (o) => o.strike < sp.strike);
  const lc = byDelta(ctx.calls, ctx, wd, (o) => o.strike > sc.strike);
  if (!lp || !lc) return none('wing strikes outside the short strikes');
  const qty = sizeOf(ctx, false);
  return finish(
    ctx,
    [
      { o: lp, side: 1, qty },
      { o: sp, side: -1, qty },
      { o: sc, side: -1, qty },
      { o: lc, side: 1, qty },
    ],
    (net) =>
      `Short put ${fmtNum(sp.strike)} (${fmtDelta(dOf(ctx, sp))}) and short call ${fmtNum(sc.strike)} (${fmtDelta(dOf(ctx, sc))}) bracket the forward, ` +
      `with wings at ${fmtNum(lp.strike)} (${fmtDelta(dOf(ctx, lp))}) and ${fmtNum(lc.strike)} (${fmtDelta(dOf(ctx, lc))}). Net credit ${fmtUsd(-net)}; ` +
      `the body spans ${sigmas(ctx, sp.strike)} to ${sigmas(ctx, sc.strike)} of the expected move.`,
  );
}

function riskReversal(ctx: Ctx): StrategyResult {
  const d = ctx.opts.delta ?? 0.25;
  const bear = !!ctx.opts.bearish;
  const call = byDelta(ctx.calls, ctx, d);
  const put = byDelta(ctx.puts, ctx, -d);
  if (!call || !put) return none('wing');
  const qty = sizeOf(ctx, false);
  const picks: Pick[] = bear
    ? [
        { o: put, side: 1, qty },
        { o: call, side: -1, qty },
      ]
    : [
        { o: call, side: 1, qty },
        { o: put, side: -1, qty },
      ];
  return finish(
    ctx,
    picks,
    (net) =>
      `${bear ? 'Buy' : 'Sell'} the ${fmtNum(put.strike)} put (${fmtDelta(dOf(ctx, put))}) and ${bear ? 'sell' : 'buy'} the ${fmtNum(call.strike)} call (${fmtDelta(dOf(ctx, call))}): ` +
      `a ${bear ? 'bearish' : 'bullish'} view financed by the skew, net ${net >= 0 ? 'debit' : 'credit'} $${fmtNum(Math.abs(net))}.`,
  );
}

function calendar(ctx: Ctx, chain: OptionData[]): StrategyResult {
  const type = ctx.opts.optionType ?? 'call';
  const nearT = expiryTime(ctx.expiry);
  const farCode = chain
    .filter((o) => o.underlying === ctx.underlying && expiryTime(o.expiration) - nearT > 7 * DAY_MS)
    .sort((a, b) => expiryTime(a.expiration) - expiryTime(b.expiration))[0]?.expiration;
  if (!farCode) return { error: `No expiry more than 7 days after ${ctx.expiry} to buy.` };
  const farCtx = buildCtx(chain, ctx.underlying, farCode, ctx.opts);
  if ('error' in farCtx) return farCtx;
  const nearList = type === 'call' ? ctx.calls : ctx.puts;
  const farList = type === 'call' ? farCtx.calls : farCtx.puts;
  const farStrikes = new Set(farList.map((o) => o.strike));
  const strike = nearest(
    nearList.map((o) => o.strike).filter((k) => farStrikes.has(k)),
    ctx.F,
  );
  if (strike === undefined) return none(`strike listed in both ${ctx.expiry} and ${farCode}`);
  const near = nearList.find((o) => o.strike === strike)!;
  const far = farList.find((o) => o.strike === strike)!;
  const qty = sizeOf(ctx, false);
  const res = finish(
    ctx,
    [
      { o: near, side: -1, qty },
      { o: far, side: 1, qty },
    ],
    (net) =>
      `Sell the ${ctx.expiry} and buy the ${farCode} ${fmtNum(strike)} ${type}, the common strike nearest the forward (${fmtNum(ctx.F)}). ` +
      `Front IV ${(ctx.atmIv * 100).toFixed(0)}% vs back ${(farCtx.atmIv * 100).toFixed(0)}%; net debit ${fmtUsd(net)}, profit if spot stays near the strike as the front decays faster.`,
  );
  if ('error' in res) return res;
  res.metrics.legDeltas[far.instrument_name] = Math.abs(farCtx.delta.get(far.instrument_name) ?? 0);
  res.metrics.warnings.push(...farCtx.warnings);
  return res;
}

/** Picks strikes for a named strategy from deltas, the ATM-implied expected move and liquidity. */
export function solveStrategy(
  kind: StrategyKind,
  chain: OptionData[],
  underlying: Underlying,
  expiry: string,
  opts: StrategyOpts = {},
): StrategyResult {
  const ctx = buildCtx(chain, underlying, expiry, opts);
  if ('error' in ctx) return ctx;
  switch (kind) {
    case 'protective-put':
      return protectivePut(ctx);
    case 'covered-call':
      return coveredCall(ctx);
    case 'collar':
      return collar(ctx);
    case 'bull-call':
      return vertical(ctx, true);
    case 'bear-put':
      return vertical(ctx, false);
    case 'straddle':
      return straddle(ctx);
    case 'strangle':
      return strangle(ctx);
    case 'short-straddle':
      return straddle(ctx, true);
    case 'short-strangle':
      return strangle(ctx, true);
    case 'butterfly':
      return butterfly(ctx);
    case 'iron-condor':
      return ironCondor(ctx);
    case 'risk-reversal':
      return riskReversal(ctx);
    case 'calendar':
      return calendar(ctx, chain);
  }
}
