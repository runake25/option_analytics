// Breeden-Litzenberger at zero rates: P(S_T < K) = dPut/dK = N(-d2) + φ(d2)·w'(k)/(2√w), k = ln(K/F), w the SVI total
// variance. The second term is the skew the flat lognormal leaves out. The CDF is monotone only where Gatheral's g(k) >= 0,
// so a DensitySlice has g >= 0 over the quoted band (Slice.arb) and over every log-moneyness this module evaluates
// (|k| <= DENSITY_K, the range quantile() searches and wider than the payoff scan).
import { normCdf } from '../lib/black76';
import type { Slice } from './smile';
import { butterflyCheck, sviDerivs, sviW, type ButterflyCheck, type SviFit } from './svi';

export type DensitySlice = Slice & { fit: SviFit; arb: ButterflyCheck & { ok: true } };

/** Half-width of the log-moneyness range over which a density slice has a non-negative density. */
export const DENSITY_K = 5;

const wideCheck = new WeakMap<Slice, boolean>();

export function isDensitySlice(s: Slice): s is DensitySlice {
  if (s.fit === null || s.arb?.ok !== true) return false;
  let ok = wideCheck.get(s);
  if (ok === undefined) {
    ok = butterflyCheck(s.fit.params, -DENSITY_K, DENSITY_K, 2001).ok;
    wideCheck.set(s, ok);
  }
  return ok;
}

const phi = (x: number): number => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

export function belowProb(s: DensitySlice, K: number): number {
  if (!(K > 0)) return 0;
  const k = Math.log(K / s.forward);
  const w = sviW(s.fit.params, k);
  if (!(w > 0)) return k < 0 ? 0 : 1;
  const sd = Math.sqrt(w);
  const d2 = (-k - w / 2) / sd;
  const { w1 } = sviDerivs(s.fit.params, k);
  return Math.min(1, Math.max(0, normCdf(-d2) + (phi(d2) * w1) / (2 * sd)));
}

export function quantile(s: DensitySlice, p: number): number {
  let lo = -DENSITY_K;
  let hi = DENSITY_K;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (belowProb(s, s.forward * Math.exp(mid)) < p) lo = mid;
    else hi = mid;
  }
  return s.forward * Math.exp((lo + hi) / 2);
}

export function isExtrapolated(s: Slice, K: number): boolean {
  const k = Math.log(K / s.forward);
  return k < s.kLo || k > s.kHi;
}
