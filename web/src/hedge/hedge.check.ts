/* Self-check for the hedge module. Run:
 *   npx esbuild src/hedge/hedge.check.ts --bundle --platform=node --outfile=/tmp/hedgecheck.js && node /tmp/hedgecheck.js
 */
import type { OptionData } from '../types';
import { black76 } from '../lib/black76';
import { expiryTime } from '../lib/options';
import { black76Greeks, deltaOnly, scaleGreeks, addGreeks, YEAR_MS, ZERO_GREEKS } from './greeks';
import { solveStrategy, type StrategyKind, type StrategyResult } from './strategies';
import { recommendHedges } from './hedges';
import type { Leg } from '../position/model';

const NOW = Date.UTC(2026, 10, 17, 8);
const F = 65_000;
const EXPIRIES = ['25DEC26', '26MAR27'];

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}
const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

function smile(K: number, T: number): number {
  const m = Math.log(K / F);
  return 55 + 90 * m * m - 25 * m * Math.sqrt(T) * 4 + 3 * Math.sqrt(T); // vol points, put skew
}

/** Strikes that have no book at all, and deep puts that only have an ask. */
const noQuote = (K: number) => K % 7000 === 0 || (K >= 61_000 && K <= 62_000);
const askOnly = (K: number, put: boolean) => put && K <= 51_000;

function makeChain(): OptionData[] {
  const out: OptionData[] = [];
  for (const exp of EXPIRIES) {
    const t = expiryTime(exp);
    const T = (t - NOW) / YEAR_MS;
    for (let K = 50_000; K <= 90_000; K += 1000) {
      for (const type of ['call', 'put'] as const) {
        const iv = smile(K, T);
        const px = black76(F, K, T, iv / 100, type === 'call');
        const g = black76Greeks(F, K, T, iv / 100, type === 'call');
        const q = !noQuote(K);
        const bid = q && !askOnly(K, type === 'put') ? (px * 0.985) / F : 0;
        const ask = q ? (px * 1.015) / F : 0;
        out.push({
          instrument_name: `BTC-${exp}-${K}-${type === 'call' ? 'C' : 'P'}`,
          underlying: 'BTC',
          strike: K,
          expiration: exp,
          days_to_expiry: (t - NOW) / 86_400_000,
          option_type: type,
          mark_price: px / F,
          mark_price_usd: px,
          underlying_price: F,
          mark_iv: iv,
          bid_price: bid,
          ask_price: ask,
          bid_iv: 0,
          ask_iv: 0,
          open_interest: q ? 100 : 0,
          volume_24h: 0,
          volume_usd: q ? 1000 : 0,
          delta: g.delta,
          gamma: g.gamma,
          vega: g.vega,
          theta: g.theta,
          rho: 0,
          theoretical_price: px,
          price_deviation_pct: 0,
          price_deviation_abs: 0,
          timestamp: '',
        });
      }
    }
  }
  return out;
}

const chain = makeChain();
const byName = new Map(chain.map((o) => [o.instrument_name, o]));
const EXP = EXPIRIES[0];

const kinds: StrategyKind[] = [
  'protective-put', 'covered-call', 'collar', 'bull-call', 'bear-put', 'straddle', 'strangle',
  'short-straddle', 'short-strangle', 'butterfly', 'iron-condor', 'risk-reversal', 'calendar',
];

function unwrap(r: StrategyResult, label: string) {
  if ('error' in r) {
    ok(false, `${label}: unexpected error ${r.error}`);
    throw new Error(label);
  }
  return r;
}

// 1. Every strategy builds, and only on quoted strikes.
for (const kind of kinds) {
  const r = solveStrategy(kind, chain, 'BTC', EXP, { now: NOW, spotQty: 1 });
  if ('error' in r) {
    ok(false, `${kind}: ${r.error}`);
    continue;
  }
  ok(r.legs.length > 0, `${kind}: has legs`);
  ok(typeof r.rationale === 'string' && r.rationale.length > 20, `${kind}: rationale`);
  ok(Number.isFinite(r.metrics.netCostUsd), `${kind}: finite net cost`);
  for (const l of r.legs) {
    const o = byName.get(l.instrument);
    ok(!!o, `${kind}: ${l.instrument} exists`);
    if (o) {
      ok(o.bid_price > 0 && o.ask_price > 0, `${kind}: ${l.instrument} must have bid and ask`);
      ok(!noQuote(o.strike), `${kind}: ${l.instrument} strike is unquoted`);
      ok(!askOnly(o.strike, o.option_type === 'put'), `${kind}: ${l.instrument} is one-sided`);
    }
    ok(l.qty > 0, `${kind}: positive qty`);
  }
  ok(r.metrics.warnings.length === 0, `${kind}: no warnings on a healthy chain (${r.metrics.warnings.join('; ')})`);
  // Net cost agrees with executable prices.
  let net = 0;
  for (const l of r.legs) {
    const o = byName.get(l.instrument)!;
    net += l.side * l.qty * (l.side === 1 ? o.ask_price : o.bid_price) * F;
  }
  ok(close(net, r.metrics.netCostUsd, 1e-6), `${kind}: netCostUsd uses ask for buys and bid for sells`);
}

// Spot-backed strategies: sized from spotQty; with no spotQty they must still be sane (legs or error).
for (const kind of ['covered-call', 'protective-put'] as const) {
  const r = solveStrategy(kind, chain, 'BTC', EXP, { now: NOW });
  ok('error' in r || r.legs.length > 0, `${kind} without spotQty: legs or error`);
  const big = solveStrategy(kind, chain, 'BTC', EXP, { now: NOW, spotQty: 2.5 });
  if (!('error' in big)) ok(close(big.legs[0].qty, 2.5, 1e-9), `${kind}: sized by spotQty`);
}

// Sides and signs.
{
  for (const k of ['protective-put', 'covered-call', 'collar'] as const) {
    const r = unwrap(solveStrategy(k, chain, 'BTC', EXP, { now: NOW, spotQty: 1.5 }), `${k} holding`);
    ok(r.metrics.underlyingQty !== undefined && close(r.metrics.underlyingQty, r.legs[0].qty, 1e-9), `${k}: reports the coins held, matching the option size`);
  }
  for (const k of ['straddle', 'iron-condor', 'bull-call'] as const) {
    const r = unwrap(solveStrategy(k, chain, 'BTC', EXP, { now: NOW }), `${k} no holding`);
    ok(r.metrics.underlyingQty === undefined, `${k}: assumes no coins held`);
  }
  const pp = unwrap(solveStrategy('protective-put', chain, 'BTC', EXP, { now: NOW, spotQty: 1 }), 'pp');
  ok(pp.legs.length === 1 && pp.legs[0].side === 1 && byName.get(pp.legs[0].instrument)!.option_type === 'put', 'protective put: long put');
  ok(pp.metrics.floor! < F, 'protective put: floor below forward');
  const cc = unwrap(solveStrategy('covered-call', chain, 'BTC', EXP, { now: NOW, spotQty: 1 }), 'cc');
  ok(cc.legs[0].side === -1 && byName.get(cc.legs[0].instrument)!.option_type === 'call', 'covered call: short call');
  ok(cc.metrics.cap! > F, 'covered call: cap above forward');
  ok(cc.metrics.netCostUsd < 0, 'covered call: receives premium');
}

// Collar: zero cost within tolerance, right shape.
{
  const c = unwrap(solveStrategy('collar', chain, 'BTC', EXP, { now: NOW, spotQty: 1 }), 'collar');
  const put = c.legs.find((l) => byName.get(l.instrument)!.option_type === 'put')!;
  const call = c.legs.find((l) => byName.get(l.instrument)!.option_type === 'call')!;
  ok(put.side === 1 && call.side === -1, 'collar: long put, short call');
  ok(Math.abs(c.metrics.netCostUsd) <= 0.005 * F + 1e-6, `collar: net cost ${c.metrics.netCostUsd.toFixed(0)} within tolerance of zero`);
  ok(c.metrics.floor! < F && c.metrics.cap! > F, 'collar: floor < forward < cap');
  const fl = unwrap(solveStrategy('collar', chain, 'BTC', EXP, { now: NOW, spotQty: 1, floor: 58_000 }), 'collar floor');
  ok(fl.metrics.floor === 58_000, 'collar: explicit floor honoured');
}

// Iron condor.
{
  const ic = unwrap(solveStrategy('iron-condor', chain, 'BTC', EXP, { now: NOW }), 'ic');
  ok(ic.legs.length === 4, 'iron condor: 4 legs');
  const info = ic.legs.map((l) => ({ ...l, o: byName.get(l.instrument)! }));
  ok(new Set(info.map((i) => i.o.strike)).size === 4, 'iron condor: 4 distinct strikes');
  const puts = info.filter((i) => i.o.option_type === 'put').sort((a, b) => a.o.strike - b.o.strike);
  const calls = info.filter((i) => i.o.option_type === 'call').sort((a, b) => a.o.strike - b.o.strike);
  ok(puts.length === 2 && calls.length === 2, 'iron condor: two puts, two calls');
  ok(puts[0].o.strike < puts[1].o.strike && puts[1].o.strike < calls[0].o.strike && calls[0].o.strike < calls[1].o.strike, 'iron condor: lp < sp < sc < lc');
  ok(puts[0].side === 1 && puts[1].side === -1 && calls[0].side === -1 && calls[1].side === 1, 'iron condor: wings long, body short');
  ok(ic.metrics.netCostUsd < 0, 'iron condor: net credit');
}

// Risk reversal.
{
  const bull = unwrap(solveStrategy('risk-reversal', chain, 'BTC', EXP, { now: NOW }), 'rr');
  const bear = unwrap(solveStrategy('risk-reversal', chain, 'BTC', EXP, { now: NOW, bearish: true }), 'rr bear');
  const kindOf = (l: Leg) => byName.get(l.instrument)!.option_type;
  ok(bull.legs.find((l) => kindOf(l) === 'call')!.side === 1 && bull.legs.find((l) => kindOf(l) === 'put')!.side === -1, 'risk reversal: bullish = long call, short put');
  ok(bear.legs.find((l) => kindOf(l) === 'call')!.side === -1 && bear.legs.find((l) => kindOf(l) === 'put')!.side === 1, 'risk reversal: bearish = short call, long put');
}

// Verticals, butterfly, calendar.
{
  const bc = unwrap(solveStrategy('bull-call', chain, 'BTC', EXP, { now: NOW }), 'bc');
  const [l, s] = bc.legs.map((x) => byName.get(x.instrument)!);
  ok(bc.legs[0].side === 1 && bc.legs[1].side === -1 && s.strike > l.strike, 'bull call: long lower, short higher');
  const bp = unwrap(solveStrategy('bear-put', chain, 'BTC', EXP, { now: NOW }), 'bp');
  const [pl, ps] = bp.legs.map((x) => byName.get(x.instrument)!);
  ok(bp.legs[0].side === 1 && bp.legs[1].side === -1 && ps.strike < pl.strike, 'bear put: long higher, short lower');
  const bf = unwrap(solveStrategy('butterfly', chain, 'BTC', EXP, { now: NOW }), 'bf');
  ok(bf.legs.length === 3 && bf.legs[1].qty === 2 * bf.legs[0].qty && bf.legs[1].side === -1, 'butterfly: 1/-2/1');
  const ks = bf.legs.map((x) => byName.get(x.instrument)!.strike);
  ok(ks[0] < ks[1] && ks[1] < ks[2], 'butterfly: ordered strikes');
  const cal = unwrap(solveStrategy('calendar', chain, 'BTC', EXP, { now: NOW }), 'cal');
  const [n, f] = cal.legs.map((x) => byName.get(x.instrument)!);
  ok(cal.legs[0].side === -1 && cal.legs[1].side === 1 && n.expiration === EXP && f.expiration === EXPIRIES[1] && n.strike === f.strike, 'calendar: short near, long far, same strike');
  const st = unwrap(solveStrategy('straddle', chain, 'BTC', EXP, { now: NOW }), 'st');
  ok(st.legs.every((x) => x.side === 1) && new Set(st.legs.map((x) => byName.get(x.instrument)!.strike)).size === 1, 'straddle: long call+put same strike');
  const sg = unwrap(solveStrategy('strangle', chain, 'BTC', EXP, { now: NOW }), 'sg');
  const sc = sg.legs.map((x) => byName.get(x.instrument)!);
  ok(sc.find((o) => o.option_type === 'call')!.strike > sc.find((o) => o.option_type === 'put')!.strike, 'strangle: call strike above put strike');
}

// Errors are sensible.
{
  const r = solveStrategy('straddle', chain, 'BTC', '01JAN20', { now: NOW });
  ok('error' in r, 'unknown expiry returns an error');
  const e = solveStrategy('straddle', chain, 'ETH', EXP, { now: NOW });
  ok('error' in e, 'unknown underlying returns an error');
}

// Hedge recommendations on a naked short straddle.
{
  const call = byName.get(`BTC-${EXP}-65000-C`)!;
  const put = byName.get(`BTC-${EXP}-65000-P`)!;
  const position = { legs: [{ instrument: call.instrument_name, side: -1 as const, qty: 1 }, { instrument: put.instrument_name, side: -1 as const, qty: 1 }] };
  // Skew the book so delta is non-zero: add a short 70k call.
  position.legs.push({ instrument: `BTC-${EXP}-70000-C`, side: -1, qty: 0.5 });
  const recs = recommendHedges(position, chain, F, { now: NOW });
  ok(recs.length >= 2, `recommendations returned (${recs.length})`);
  for (let i = 1; i < recs.length; i++) ok(recs[i - 1].score >= recs[i].score, 'ranked by score');
  const top = recs[0];
  console.log('top recommendations:', recs.slice(0, 4).map((r) => `${r.id} score=${r.score.toFixed(2)} cost=${r.costUsd.toFixed(0)}`).join(' | '));
  ok(top.worstAfter > top.worstBefore, `top: worst case improves (${top.worstBefore.toFixed(0)} -> ${top.worstAfter.toFixed(0)})`);
  ok(Math.abs(top.greeksAfter.delta) < Math.abs(top.greeksBefore.delta), `top: |delta| moves toward 0 (${top.greeksBefore.delta.toFixed(3)} -> ${top.greeksAfter.delta.toFixed(3)})`);

  const S = F;
  for (const r of recs) {
    let hedge = ZERO_GREEKS;
    for (const l of r.legs) {
      if (l.kind === 'perp') hedge = addGreeks(hedge, deltaOnly(l.qty, S));
      else {
        const o = byName.get(l.leg.instrument)!;
        const T = Math.max(0, (expiryTime(o.expiration) - NOW) / YEAR_MS);
        hedge = addGreeks(hedge, scaleGreeks(black76Greeks(o.underlying_price, o.strike, T, o.mark_iv / 100, o.option_type === 'call'), l.leg.side * l.leg.qty, S));
      }
      if (l.kind === 'option') {
        const o = byName.get(l.leg.instrument)!;
        ok(o.bid_price > 0 && o.ask_price > 0, `${r.id}: hedge leg ${l.leg.instrument} is two-sided`);
      }
    }
    const sum = addGreeks(r.greeksBefore, hedge);
    for (const k of ['delta', 'deltaUsd', 'gammaUsd', 'vega', 'theta'] as const) {
      ok(close(sum[k], r.greeksAfter[k], 1e-6 * Math.max(1, Math.abs(sum[k]))), `${r.id}: greeksAfter.${k} = before + hedge (${sum[k].toFixed(4)} vs ${r.greeksAfter[k].toFixed(4)})`);
    }
    ok(r.scenario.before.length === r.scenario.spots.length && r.scenario.before[0].length === r.scenario.volShifts.length, `${r.id}: scenario grid shape`);
  }
  ok(recs.some((r) => r.legs.some((l) => l.kind === 'option') && r.worstAfter > r.worstBefore), 'an option-only hedge reduces the worst case');
  // Delta-perp should drive delta to ~0.
  const dp = recs.find((r) => r.id === 'delta-perp');
  ok(!!dp && Math.abs(dp.greeksAfter.delta) < 1e-9, 'delta-perp flattens delta');
}

// The gamma hedge matches the book's tenor: a short straddle in the far expiry is hedged in that expiry, not in the
// nearest one with over 2 days left.
{
  const far = EXPIRIES[1];
  const position = {
    legs: [
      { instrument: `BTC-${far}-65000-C`, side: -1 as const, qty: 1 },
      { instrument: `BTC-${far}-65000-P`, side: -1 as const, qty: 1 },
    ],
  };
  const dg = recommendHedges(position, chain, F, { now: NOW }).find((r) => r.id === 'delta-gamma');
  const opt = dg?.legs.find((l) => l.kind === 'option');
  ok(!!opt && opt.kind === 'option' && byName.get(opt.leg.instrument)?.expiration === far, `delta-gamma hedges a ${far} book in ${far} (got ${opt && opt.kind === 'option' ? opt.leg.instrument : 'none'})`);
}

console.log(failures === 0 ? `hedge.check: all ${passes} checks passed` : `hedge.check: ${failures} FAILED, ${passes} passed`);
if (failures) throw new Error('hedge.check failed');
