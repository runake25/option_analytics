// Turns the live option list into per-expiry smile slices: OTM points, SVI fit,
// butterfly check and 25-delta statistics. Pure, no React.

import { normCdf } from '../lib/black76';
import { butterflyCheck, fitSvi, sviIv, sviW, type ButterflyCheck, type SviFit } from './svi';

/** Minimal shape of OptionData this module needs (structurally compatible). */
export interface QuoteIn {
  instrument_name: string;
  underlying: string;
  expiration: string;
  strike: number;
  option_type: string;
  underlying_price: number; // the expiry's forward
  mark_iv: number; // percent
  bid_iv: number; // percent
  ask_iv: number; // percent
  vega: number;
  days_to_expiry: number;
}

/** Bid/ask IV is shown only if vega >= this fraction of the expiry's ATM vega. */
export const MIN_VEGA_FRAC = 0.05;
/** ...and only if it lies within [LO, HI] x mark IV (rejects garbage quotes). */
export const BID_ASK_BAND: [number, number] = [0.4, 2.5];
export const MIN_DAYS = 0.25;
export const MIN_POINTS = 5;
export const FAIR_BAND_VP = 0.25;

export interface SmilePoint {
  instrument: string;
  strike: number;
  k: number;
  isCall: boolean;
  markIv: number; // percent
  bidIv: number | null; // percent, null if rejected
  askIv: number | null;
  vega: number;
  /** Market mark IV minus SVI IV, vol points. Set after the fit. */
  residual: number | null;
}

export interface Slice {
  expiry: string;
  T: number;
  days: number;
  forward: number;
  points: SmilePoint[];
  fit: SviFit | null;
  arb: ButterflyCheck | null;
  kLo: number;
  kHi: number;
  /** SVI quantities, percent / vol points. Null if no fit. */
  atmIv: number | null;
  rr25: number | null;
  bf25: number | null;
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Strike (log-moneyness) where Black-76 delta of a call equals `target` under the fitted smile. */
export function kForCallDelta(p: Parameters<typeof sviW>[0], target: number): number | null {
  // call delta = N(d1), d1 = (-k + w/2)/sqrt(w); decreasing in k.
  const f = (k: number) => {
    const w = sviW(p, k);
    return normCdf((-k + w / 2) / Math.sqrt(Math.max(w, 1e-12))) - target;
  };
  let lo = -3;
  let hi = 3;
  if (f(lo) < 0 || f(hi) > 0) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** One expiry's slice from its quotes (all of one underlying and expiry); null under MIN_DAYS or without a forward. */
export function buildSlice(expiry: string, quotes: QuoteIn[]): Slice | null {
  const F = median(quotes.map((q) => q.underlying_price).filter((v) => v > 0));
  const days = median(quotes.map((q) => q.days_to_expiry));
  if (!(F > 0) || !(days >= MIN_DAYS)) return null;
  const T = days / 365;

  // OTM only: puts below the forward, calls at or above it.
  const otm = quotes.filter((q) => q.mark_iv > 0 && q.vega > 0 && q.strike > 0 && (q.option_type === 'call' ? q.strike >= F : q.strike < F));
  if (otm.length === 0) return null;
  const atm = otm.reduce((b, q) => (Math.abs(Math.log(q.strike / F)) < Math.abs(Math.log(b.strike / F)) ? q : b));
  const atmVega = atm.vega;

  const points: SmilePoint[] = otm
    .map((q) => {
      const okVega = q.vega >= MIN_VEGA_FRAC * atmVega;
      const okBA = (v: number) => okVega && v > 0 && v >= BID_ASK_BAND[0] * q.mark_iv && v <= BID_ASK_BAND[1] * q.mark_iv;
      return {
        instrument: q.instrument_name,
        strike: q.strike,
        k: Math.log(q.strike / F),
        isCall: q.option_type === 'call',
        markIv: q.mark_iv,
        bidIv: okBA(q.bid_iv) ? q.bid_iv : null,
        askIv: okBA(q.ask_iv) ? q.ask_iv : null,
        vega: q.vega,
        residual: null,
      };
    })
    .sort((a, b) => a.k - b.k);

  const slice: Slice = {
    expiry, T, days, forward: F, points, fit: null, arb: null,
    kLo: points[0].k, kHi: points[points.length - 1].k,
    atmIv: null, rr25: null, bf25: null,
  };
  if (points.length < MIN_POINTS) return slice;

  const fit = fitSvi({
    k: points.map((p) => p.k),
    w: points.map((p) => (p.markIv / 100) ** 2 * T),
    weight: points.map((p) => p.vega),
    T,
  });
  if (!fit) return slice;
  const P = fit.params;
  slice.fit = fit;
  for (const p of points) p.residual = p.markIv - sviIv(P, p.k, T) * 100;
  const pad = 0.1;
  slice.arb = butterflyCheck(P, slice.kLo - pad, slice.kHi + pad);
  slice.atmIv = sviIv(P, 0, T) * 100;
  const kc = kForCallDelta(P, 0.25);
  const kp = kForCallDelta(P, 0.75); // put delta -0.25  <=>  call delta 0.75
  if (kc !== null && kp !== null) {
    const ivc = sviIv(P, kc, T) * 100;
    const ivp = sviIv(P, kp, T) * 100;
    slice.rr25 = ivc - ivp;
    slice.bf25 = (ivc + ivp) / 2 - slice.atmIv;
  }
  return slice;
}

/** Memo cache: one entry per (underlying, expiry), reused while the inputs are unchanged. */
export class SliceCache {
  private m = new Map<string, { key: string; slice: Slice | null }>();

  build(underlying: string, quotes: QuoteIn[]): Slice[] {
    const byExp = new Map<string, QuoteIn[]>();
    for (const q of quotes) {
      if (q.underlying !== underlying) continue;
      const a = byExp.get(q.expiration);
      if (a) a.push(q); else byExp.set(q.expiration, [q]);
    }
    const out: Slice[] = [];
    const live = new Set<string>();
    for (const [exp, qs] of byExp) {
      const id = `${underlying}:${exp}`;
      live.add(id);
      // Key on rounded inputs so tiny float noise and clock drift do not trigger refits.
      let key = `${Math.round(median(qs.map((q) => q.underlying_price)))}|${Math.round(median(qs.map((q) => q.days_to_expiry)) * 24)}`;
      for (const q of [...qs].sort((a, b) => a.instrument_name.localeCompare(b.instrument_name))) {
        key += `|${q.strike}${q.option_type[0]}${q.mark_iv.toFixed(1)},${q.bid_iv.toFixed(0)},${q.ask_iv.toFixed(0)},${q.vega.toFixed(0)}`;
      }
      let hit = this.m.get(id);
      if (!hit || hit.key !== key) {
        hit = { key, slice: buildSlice(exp, qs) };
        this.m.set(id, hit);
      }
      if (hit.slice) out.push(hit.slice);
    }
    for (const id of this.m.keys()) if (id.startsWith(underlying + ':') && !live.has(id)) this.m.delete(id);
    return out.sort((a, b) => a.days - b.days);
  }
}
