import type { OptionData } from '../types';
import { black76 } from '../lib/black76';
import { expiryTime, liquidityScore } from '../lib/options';
import { addGreeks, black76Greeks, DAY_MS, deltaOnly, scaleGreeks, type UnitGreeks } from './greeks';
import {
  DEFAULT_SCREEN,
  execPrice,
  fmtNum,
  fmtUsd,
  isCall,
  roundQty,
  screenOptions,
  sigmaOf,
  yearsToExpiry,
} from './common';
import type { HedgeLeg, Position, PositionGreeks, Recommendation, Scenario } from './types';

export const SCENARIO_MULTIPLIERS = [0.8, 0.9, 0.95, 1, 1.05, 1.1, 1.2];
export const SCENARIO_VOL_SHIFTS = [-10, 0, 10];

export interface HedgeOpts {
  /** Valuation time in unix ms. Default: Date.now(). */
  now?: number;
  /** Underlying to hedge. Default: inferred from the position legs, else the chain. */
  underlying?: string;
  /** Calibrated model delta per instrument; overrides Black-76 delta where present. */
  modelDelta?: Map<string, number>;
  maxSpreadPct?: number;
  minOpenInterest?: number;
  /** Tail protection: largest acceptable loss at -20% spot, in USD (positive). Default: half the current loss. */
  tailLossCap?: number;
}

interface Held {
  o: OptionData;
  q: number;
}

interface Fresh extends Held {
  price: number;
}

interface Env {
  S: number;
  now: number;
  underlying: string;
  model?: Map<string, number>;
  byName: Map<string, OptionData>;
  chain: OptionData[];
  held: Held[];
  linear: number;
  warnings: string[];
  modelUsed: boolean;
}

function unitGreeks(o: OptionData, env: Pick<Env, 'now' | 'model'>): { g: UnitGreeks; model: boolean } {
  const T = yearsToExpiry(o, env.now);
  const g = black76Greeks(o.underlying_price, o.strike, T, o.mark_iv / 100, isCall(o));
  const m = env.model?.get(o.instrument_name);
  return m !== undefined && Number.isFinite(m) ? { g: { ...g, delta: m }, model: true } : { g, model: false };
}

function greeksOf(held: Held[], linear: number, env: Env): PositionGreeks {
  let out = deltaOnly(linear, env.S);
  for (const h of held) out = addGreeks(out, scaleGreeks(unitGreeks(h.o, env).g, h.q, env.S));
  return out;
}

function value(o: OptionData, m: number, shift: number, now: number): number {
  return black76(o.underlying_price * m, o.strike, yearsToExpiry(o, now), sigmaOf(o, shift), isCall(o));
}

function grid(held: Held[], fresh: Fresh[], linear: number, env: Env): number[][] {
  const base = held.map((h) => value(h.o, 1, 0, env.now));
  return SCENARIO_MULTIPLIERS.map((m) =>
    SCENARIO_VOL_SHIFTS.map((shift) => {
      let pnl = linear * env.S * (m - 1);
      held.forEach((h, i) => (pnl += h.q * (value(h.o, m, shift, env.now) - base[i])));
      for (const f of fresh) pnl += f.q * (value(f.o, m, shift, env.now) - f.price);
      return pnl;
    }),
  );
}

const worst = (g: number[][]): number => Math.min(...g.flat());

function expiriesOf(env: Env): { code: string; time: number }[] {
  const seen = new Map<string, number>();
  for (const o of env.chain) if (!seen.has(o.expiration)) seen.set(o.expiration, expiryTime(o.expiration));
  return [...seen].map(([code, time]) => ({ code, time })).filter((e) => e.time > 0).sort((a, b) => a.time - b.time);
}

function liquid(env: Env, expiry: string, opts: HedgeOpts): { list: OptionData[]; warnings: string[] } {
  return screenOptions(env.chain.filter((o) => o.expiration === expiry), {
    maxSpreadPct: opts.maxSpreadPct ?? DEFAULT_SCREEN.maxSpreadPct,
    minOpenInterest: opts.minOpenInterest ?? DEFAULT_SCREEN.minOpenInterest,
  });
}

function atmPick(list: OptionData[]): OptionData | undefined {
  if (!list.length) return undefined;
  const F = list[0].underlying_price;
  const dist = Math.min(...list.map((o) => Math.abs(o.strike - F)));
  const near = list.filter((o) => Math.abs(o.strike - F) - dist < 1e-9);
  return near.reduce((b, o) => (liquidityScore(o) > liquidityScore(b) ? o : b));
}

function describeLeg(o: OptionData, side: 1 | -1, qty: number): string {
  return `${side === 1 ? 'buy' : 'sell'} ${qty} ${o.instrument_name}`;
}

function assemble(
  env: Env,
  id: string,
  title: string,
  rationale: (cost: number) => string,
  hedgeLegs: HedgeLeg[],
  extraWarnings: string[] = [],
): Recommendation {
  const warnings = [...env.warnings, ...extraWarnings];
  const fresh: Fresh[] = [];
  let perp = 0;
  let cost = 0;
  for (const hl of hedgeLegs) {
    if (hl.kind === 'perp') {
      perp += hl.qty;
      continue;
    }
    const o = env.byName.get(hl.leg.instrument);
    if (!o) continue;
    const q = execPrice(o, hl.leg.side);
    if (!q.fromBook) warnings.push(`${o.instrument_name} has no ${hl.leg.side === 1 ? 'ask' : 'bid'}; costed at the mark.`);
    fresh.push({ o, q: hl.leg.side * hl.leg.qty, price: q.price });
    cost += hl.leg.side * hl.leg.qty * q.price;
  }
  if (hedgeLegs.some((l) => l.kind === 'perp')) warnings.push('Perpetual funding and fees are not included in the cost.');

  const before = grid(env.held, [], env.linear, env);
  const after = grid(env.held, fresh, env.linear + perp, env);
  const greeksBefore = greeksOf(env.held, env.linear, env);
  const greeksAfter = greeksOf([...env.held, ...fresh], env.linear + perp, env);
  const worstBefore = worst(before);
  const worstAfter = worst(after);
  const removed = Math.max(0, -worstBefore) - Math.max(0, -worstAfter);
  const floor = Math.max(1, 0.01 * Math.max(0, -worstBefore));
  if (removed <= 0) warnings.push('Does not reduce the worst case on the scenario grid.');
  const scenario: Scenario = {
    before,
    after,
    spots: SCENARIO_MULTIPLIERS.map((m) => env.S * m),
    volShifts: SCENARIO_VOL_SHIFTS,
  };
  const note = env.modelUsed ? ' Deltas use the calibrated model where it covers the instrument, Black-76 otherwise.' : '';
  return {
    id,
    title,
    rationale: rationale(cost) + note,
    legs: hedgeLegs,
    costUsd: cost,
    greeksBefore,
    greeksAfter,
    scenario,
    warnings,
    worstBefore,
    worstAfter,
    score: removed / (Math.max(cost, 0) + floor),
  };
}

const perpLeg = (qty: number): HedgeLeg[] => (Math.abs(qty) > 1e-9 ? [{ kind: 'perp', qty }] : []);
const optLeg = (o: OptionData, side: 1 | -1, qty: number): HedgeLeg => ({
  kind: 'option',
  leg: { instrument: o.instrument_name, side, qty },
});

function deltaPerp(env: Env): Recommendation | null {
  const g = greeksOf(env.held, env.linear, env);
  if (Math.abs(g.delta) < 1e-6) return null;
  const qty = -g.delta;
  return assemble(
    env,
    'delta-perp',
    `${qty < 0 ? 'Short' : 'Long'} ${Math.abs(qty).toFixed(3)} perpetual`,
    () =>
      `Net delta is ${g.delta >= 0 ? '+' : ''}${g.delta.toFixed(3)} coins (${fmtUsd(g.deltaUsd)}); ${qty < 0 ? 'selling' : 'buying'} ${Math.abs(qty).toFixed(3)} of the perpetual flattens it with no option premium. ` +
      `Gamma and vega stay unhedged, so re-hedge after large moves.`,
    perpLeg(qty),
  );
}

/**
 * The expiry to hedge gamma in: the one carrying most of the book's net dollar gamma, so the hedge decays with the
 * position instead of expiring under it. A 2-day option against a 25-day book flattens gamma today, hands it all back
 * two days later, and adds a vega and theta mismatch meanwhile. Expiries 2 days out or less are skipped; when the book
 * holds none beyond that, the listed expiry nearest its gamma-weighted expiry time.
 */
function gammaExpiry(env: Env): { code: string; time: number; matched: boolean } | null {
  const exps = expiriesOf(env).filter((e) => (e.time - env.now) / DAY_MS > 2);
  if (!exps.length) return null;
  const net = new Map<string, number>();
  let weight = 0;
  let weightedTime = 0;
  for (const h of env.held) {
    const gu = scaleGreeks(unitGreeks(h.o, env).g, h.q, env.S).gammaUsd;
    net.set(h.o.expiration, (net.get(h.o.expiration) ?? 0) + gu);
    weight += Math.abs(gu);
    weightedTime += Math.abs(gu) * expiryTime(h.o.expiration);
  }
  let best: { code: string; time: number } | null = null;
  let top = 0;
  for (const e of exps) {
    const a = Math.abs(net.get(e.code) ?? 0);
    if (a > top) {
      top = a;
      best = e;
    }
  }
  if (best) return { ...best, matched: true };
  const target = weight > 0 ? weightedTime / weight : env.now;
  const near = exps.reduce((b, e) => (Math.abs(e.time - target) < Math.abs(b.time - target) ? e : b));
  return { ...near, matched: false };
}

function deltaGamma(env: Env, opts: HedgeOpts): Recommendation | null {
  const g = greeksOf(env.held, env.linear, env);
  if (Math.abs(g.gammaUsd) < 1e-9) return null;
  const exp = gammaExpiry(env);
  if (!exp) return null;
  const { list, warnings } = liquid(env, exp.code, opts);
  const cands = list.filter((o) => {
    const d = Math.abs(unitGreeks(o, env).g.delta);
    return d >= 0.3 && d <= 0.7;
  });
  const opt = cands.length ? cands.reduce((b, o) => (liquidityScore(o) > liquidityScore(b) ? o : b)) : atmPick(list);
  if (!opt) return null;
  const unit = unitGreeks(opt, env);
  const unitGamma = scaleGreeks(unit.g, 1, env.S).gammaUsd;
  if (unitGamma <= 0) return null;
  const raw = -g.gammaUsd / unitGamma;
  const qty = roundQty(Math.abs(raw), env.underlying);
  if (qty <= 0) return null;
  const side: 1 | -1 = raw > 0 ? 1 : -1;
  const hedgedDelta = g.delta + side * qty * unit.g.delta;
  const perp = -hedgedDelta;
  const extra = [...warnings];
  const residual = Math.abs(g.gammaUsd + side * qty * unitGamma) / Math.abs(g.gammaUsd);
  if (residual > 0.05) extra.push(`Minimum order size leaves ${(residual * 100).toFixed(0)}% of the gamma unhedged.`);
  if (unit.model) env.modelUsed = true;
  return assemble(
    env,
    'delta-gamma',
    `Gamma-neutral with ${side === 1 ? 'long' : 'short'} ${qty} ${opt.instrument_name}, delta via perpetual`,
    (cost) =>
      `Net dollar gamma is ${fmtUsd(g.gammaUsd)} per 1% move. ${describeLeg(opt, side, qty)} (${exp.code}, ${exp.matched ? 'the expiry carrying most of the book’s gamma' : 'the expiry nearest the book’s, with over 2 days left'}; most liquid near the money) cancels it at a cost of ${fmtUsd(cost)}; ` +
      `the perpetual (${perp >= 0 ? 'long' : 'short'} ${Math.abs(perp).toFixed(3)}) then removes the ${hedgedDelta >= 0 ? '+' : ''}${hedgedDelta.toFixed(3)} coins of delta the option adds.`,
    [optLeg(opt, side, qty), ...perpLeg(perp)],
    extra,
  );
}

function vegaNeutral(env: Env, opts: HedgeOpts): Recommendation | null {
  const g = greeksOf(env.held, env.linear, env);
  if (Math.abs(g.vega) < 1e-9) return null;
  const byExp = new Map<string, number>();
  for (const h of env.held) byExp.set(h.o.expiration, (byExp.get(h.o.expiration) ?? 0) + h.q * unitGreeks(h.o, env).g.vega);
  let code = '';
  let top = 0;
  for (const [c, v] of byExp) {
    if (Math.abs(v) > top && (expiryTime(c) - env.now) / DAY_MS > 0) {
      top = Math.abs(v);
      code = c;
    }
  }
  if (!code) return null;
  const { list, warnings } = liquid(env, code, opts);
  const opt = atmPick(list);
  if (!opt) return null;
  const unit = unitGreeks(opt, env);
  if (unit.g.vega <= 0) return null;
  const raw = -g.vega / unit.g.vega;
  const qty = roundQty(Math.abs(raw), env.underlying);
  if (qty <= 0) return null;
  const side: 1 | -1 = raw > 0 ? 1 : -1;
  const perp = -(g.delta + side * qty * unit.g.delta);
  if (unit.model) env.modelUsed = true;
  return assemble(
    env,
    'vega-neutral',
    `Vega-neutral with ${side === 1 ? 'long' : 'short'} ${qty} ${opt.instrument_name}`,
    (cost) =>
      `Net vega is ${fmtUsd(g.vega)} per vol point and ${code} carries most of it. ${describeLeg(opt, side, qty)} (at the money, most liquid there) offsets it for ${fmtUsd(cost)}; ` +
      `the perpetual (${perp >= 0 ? 'long' : 'short'} ${Math.abs(perp).toFixed(3)}) then returns delta to zero.`,
    [optLeg(opt, side, qty), ...perpLeg(perp)],
    warnings,
  );
}

function tail(env: Env, opts: HedgeOpts, before: number[][], dir: 'down' | 'up'): Recommendation[] {
  const mult = dir === 'down' ? 0.8 : 1.2;
  const loss = -before[SCENARIO_MULTIPLIERS.indexOf(mult)][SCENARIO_VOL_SHIFTS.indexOf(0)];
  if (loss <= 0) return [];
  const cap = Math.min(loss, Math.max(0, opts.tailLossCap ?? loss * 0.5));
  const need = loss - cap;
  if (need <= 1e-9) return [];
  const label = dir === 'down' ? '-20%' : '+20%';
  const word = dir === 'down' ? 'put' : 'call';
  const title = dir === 'down' ? 'Crash protection' : 'Rally protection';

  const exps = expiriesOf(env).filter((e) => (e.time - env.now) / DAY_MS > 2);
  let code: string | undefined;
  let top = 0;
  const byExp = new Map<string, number>();
  for (const h of env.held) byExp.set(h.o.expiration, (byExp.get(h.o.expiration) ?? 0) + Math.abs(h.q * unitGreeks(h.o, env).g.vega));
  for (const [c, v] of byExp) {
    if (v > top && exps.some((e) => e.code === c)) {
      top = v;
      code = c;
    }
  }
  code ??= (exps.find((e) => (e.time - env.now) / DAY_MS >= 14) ?? exps[exps.length - 1])?.code;
  if (!code) return [];

  const { list, warnings } = liquid(env, code, opts);
  const wantCall = dir === 'up';
  // Long strikes within 15% of the forward on the protected side; short strikes up to 30% out.
  const pool = list
    .filter((o) => isCall(o) === wantCall)
    .filter((o) => (wantCall ? o.strike >= o.underlying_price && o.strike <= 1.3 * o.underlying_price : o.strike >= 0.7 * o.underlying_price && o.strike <= o.underlying_price))
    .sort((a, b) => a.strike - b.strike);
  const nearEnough = (o: OptionData) => (wantCall ? o.strike <= 1.15 * o.underlying_price : o.strike >= 0.85 * o.underlying_price);
  const farther = (a: OptionData, b: OptionData) => (wantCall ? b.strike > a.strike : b.strike < a.strike);
  const payoff = (o: OptionData) => value(o, mult, 0, env.now);

  type Cand = { legs: [OptionData, 1 | -1][]; unitCost: number; unitPayoff: number; kind: 'single' | 'spread' };
  const cands: Cand[] = [];
  for (const p of pool) {
    if (!nearEnough(p)) continue;
    cands.push({ legs: [[p, 1]], unitCost: execPrice(p, 1).price, unitPayoff: payoff(p), kind: 'single' });
  }
  for (const long of pool) {
    if (!nearEnough(long)) continue;
    for (const short of pool) {
      if (!farther(long, short)) continue;
      const c = execPrice(long, 1).price - execPrice(short, -1).price;
      if (c <= 0) continue;
      cands.push({ legs: [[long, 1], [short, -1]], unitCost: c, unitPayoff: payoff(long) - payoff(short), kind: 'spread' });
    }
  }

  const out: Recommendation[] = [];
  for (const kind of ['single', 'spread'] as const) {
    let best: Cand | undefined;
    for (const c of cands) {
      if (c.kind !== kind || c.unitPayoff - c.unitCost <= 0) continue;
      if (!best || c.unitCost / c.unitPayoff < best.unitCost / best.unitPayoff) best = c;
    }
    if (!best) continue;
    const qty = roundQty(need / (best.unitPayoff - best.unitCost), env.underlying, 'up');
    if (qty <= 0) continue;
    const legs = best.legs.map(([o, side]) => optLeg(o, side, qty));
    const desc = best.legs.map(([o, side]) => describeLeg(o, side, qty)).join(', ');
    const strikes = best.legs.map(([o]) => fmtNum(o.strike)).join('/');
    const b = best;
    out.push(
      assemble(
        env,
        `tail-${dir}-${kind}`,
        `${title}: ${word}${kind === 'spread' ? ' spread' : ''} ${strikes}`,
        (cost) =>
          `The position loses $${fmtNum(loss)} in a ${label} move; ${opts.tailLossCap !== undefined ? `your cap is $${fmtNum(cap)}` : 'the target is half of that'}. ` +
          `${desc} (${code}) was the cheapest ${kind === 'single' ? word : `${word} spread`} per dollar of payoff at ${label} (${((b.unitCost / b.unitPayoff) * 100).toFixed(0)}c per $1) and costs ${fmtUsd(cost)}.`,
        legs,
        warnings,
      ),
    );
  }
  return out;
}

/** Ranked hedge ideas for a position. Highest risk removed per dollar of cost first. */
export function recommendHedges(position: Position, chain: OptionData[], spotIndex: number, opts: HedgeOpts = {}): Recommendation[] {
  const now = opts.now ?? Date.now();
  const byName = new Map(chain.map((o) => [o.instrument_name, o]));
  const warnings: string[] = [];
  const held: Held[] = [];
  for (const l of position.legs) {
    const o = byName.get(l.instrument);
    if (!o) warnings.push(`${l.instrument} is not in the chain and was ignored.`);
    else held.push({ o, q: l.side * l.qty });
  }
  const underlying = opts.underlying ?? held[0]?.o.underlying ?? chain[0]?.underlying;
  if (!underlying || !(spotIndex > 0)) return [];
  const scoped = chain.filter((o) => o.underlying === underlying);
  const env: Env = {
    S: spotIndex,
    now,
    underlying,
    model: opts.modelDelta,
    byName,
    chain: scoped,
    held,
    linear: (position.perpQty ?? 0) + (position.spotQty ?? 0),
    warnings,
    modelUsed: false,
  };
  env.modelUsed = !!opts.modelDelta && held.some((h) => opts.modelDelta!.has(h.o.instrument_name));

  const recs: Recommendation[] = [];
  const push = (r: Recommendation | null) => r && recs.push(r);
  push(deltaPerp(env));
  push(deltaGamma(env, opts));
  push(vegaNeutral(env, opts));
  const base = grid(held, [], env.linear, env);
  recs.push(...tail(env, opts, base, 'down'), ...tail(env, opts, base, 'up'));

  return recs.sort((a, b) => b.score - a.score);
}
