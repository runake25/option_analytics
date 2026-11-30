/**
 * The reference curve drawn under a smile: which curve an expiry's market IV is compared with. Pure (no fetch, no React).
 *
 * - At least `min_days` to expiry (7, from /api/model): the Bates model, drawn from the per-instrument model IVs.
 * - Under `min_days` but at least MIN_DAYS (6 hours): that expiry's own SVI fit (vol/smile.ts). One Bates parameter set
 *   cannot bend into the steep 1-6 day smiles, so its curve is meaningless there. The SVI IV at strike K is
 *   sqrt(w(k) / T) with k = ln(K / F). It is drawn only within the quoted strikes, and solid only where the
 *   out-of-the-money |delta| under the fitted smile is at least 0.05 (the cut the Bates calibration uses).
 * - Under MIN_DAYS (6 hours), or no usable SVI fit: no reference curve, a notice instead.
 */
import { MIN_DAYS, kForCallDelta, type SmilePoint } from '../vol/smile';
import { butterflyCheck, sviIv, type SviFit, type SviParams } from '../vol/svi';

/** Out-of-the-money |delta| below which the SVI reference has no opinion (mirrors the backend's fitMinDelta). */
export const SVI_MIN_DELTA = 0.05;
/** Default shortest Bates expiry, days, when the model has not said (internal/model/calibrate.go defaultMinDays). */
export const DEFAULT_MIN_DAYS = 7;
/** Under this many days to expiry there is no reference at all (the smile builder's minimum, 6 hours). */
export const REF_MIN_DAYS = MIN_DAYS;

export type RefSource = 'bates' | 'svi' | 'none';

/**
 * Per-expiry state: `bates`; `svi` (short-dated, usable fit); `svi-arb` (fit allows a butterfly arbitrage inside its
 * band: curve shown, flagged); `expiring` (under 6 hours); `no-svi` (short-dated, too few quotes for a fit).
 */
export type RefState = 'bates' | 'svi' | 'svi-arb' | 'expiring' | 'no-svi';

export interface SviRef {
  params: SviParams;
  /** Years to expiry the fit used. */
  T: number;
  forward: number;
  /** Quoted strike range of the slice, log-moneyness. The curve is never drawn or read beyond it (no extrapolated wings). */
  kLo: number;
  kHi: number;
  /** Where the reference has an opinion: the quoted range cut to out-of-the-money |delta| >= SVI_MIN_DELTA. */
  bandLo: number;
  bandHi: number;
  /** RMSE of mark IV minus SVI IV over the strikes inside the band, vol points. */
  rmse: number;
  /** Strikes (one out-of-the-money quote each) inside the band, and in the whole slice. */
  n: number;
  points: number;
  /** First butterfly-arbitrage interval inside the band, as strikes; null when the band is arbitrage-free. */
  arb: [number, number] | null;
}

export interface ExpiryRef {
  expiry: string;
  days: number;
  /** Shortest Bates expiry, days. */
  minDays: number;
  source: RefSource;
  state: RefState;
  svi: SviRef | null;
}

/** The parts of a vol/smile Slice the reference needs. */
export interface SliceLike {
  T: number;
  forward: number;
  points: Array<Pick<SmilePoint, 'k' | 'markIv' | 'strike'>>;
  fit: Pick<SviFit, 'params'> | null;
  kLo: number;
  kHi: number;
}

/** SVI reference of one slice, or null without a fit or without a strike inside the band. Pure. */
export function sviRef(slice: SliceLike): SviRef | null {
  if (!slice.fit || !slice.points.length) return null;
  const P = slice.fit.params;
  // OTM |delta| >= 0.05: put side call-delta <= 0.95, call side call-delta >= 0.05 (k for a call delta is decreasing).
  const kPut = kForCallDelta(P, 1 - SVI_MIN_DELTA);
  const kCall = kForCallDelta(P, SVI_MIN_DELTA);
  const bandLo = Math.max(slice.kLo, kPut ?? slice.kLo);
  const bandHi = Math.min(slice.kHi, kCall ?? slice.kHi);
  if (!(bandHi > bandLo)) return null;
  let ss = 0;
  let n = 0;
  for (const p of slice.points) {
    if (p.k < bandLo || p.k > bandHi) continue;
    const r = p.markIv - sviIv(P, p.k, slice.T) * 100;
    ss += r * r;
    n++;
  }
  if (n === 0) return null;
  const bf = butterflyCheck(P, bandLo, bandHi, 121);
  const v = bf.ok ? null : bf.violations[0];
  return {
    params: P,
    T: slice.T,
    forward: slice.forward,
    kLo: slice.kLo,
    kHi: slice.kHi,
    bandLo,
    bandHi,
    rmse: Math.sqrt(ss / n),
    n,
    points: slice.points.length,
    arb: v ? [slice.forward * Math.exp(v[0]), slice.forward * Math.exp(v[1])] : null,
  };
}

export interface ExpiryRefInput {
  expiry: string;
  /** Days to expiry now. */
  days: number;
  /** model.min_days; DEFAULT_MIN_DAYS when unknown. */
  minDays?: number;
  /** The expiry's SVI slice (only read under minDays). */
  slice: SliceLike | null;
}

/** Which reference an expiry uses. Pure. */
export function expiryRef({ expiry, days, minDays = DEFAULT_MIN_DAYS, slice }: ExpiryRefInput): ExpiryRef {
  const base = { expiry, days, minDays };
  if (!(days < minDays)) return { ...base, source: 'bates', state: 'bates', svi: null };
  if (!(days >= REF_MIN_DAYS)) return { ...base, source: 'none', state: 'expiring', svi: null };
  const svi = slice ? sviRef(slice) : null;
  if (!svi) return { ...base, source: 'none', state: 'no-svi', svi: null };
  if (svi.arb) return { ...base, source: 'svi', state: 'svi-arb', svi };
  return { ...base, source: 'svi', state: 'svi', svi };
}

/** SVI IV (percent) at a strike, or null outside the quoted range (no extrapolated wings). */
export function sviRefIv(svi: SviRef, strike: number): number | null {
  if (!(strike > 0)) return null;
  const k = Math.log(strike / svi.forward);
  if (k < svi.kLo - 1e-9 || k > svi.kHi + 1e-9) return null;
  return sviIv(svi.params, k, svi.T) * 100;
}

/** Whether a strike sits inside the band where the SVI reference has an opinion. */
export function inSviBand(svi: SviRef, strike: number): boolean {
  if (!(strike > 0)) return false;
  const k = Math.log(strike / svi.forward);
  return k >= svi.bandLo - 1e-9 && k <= svi.bandHi + 1e-9;
}

/** Why an expiry has no (or a doubtful) reference curve, or null when it has one. */
export function noReferenceText(er: ExpiryRef | undefined): string | null {
  if (!er) return null;
  switch (er.state) {
    case 'expiring':
      return 'No model reference (under 6h to expiry)';
    case 'no-svi':
      return `No model reference: too few quotes for an SVI fit (under ${er.minDays}d, Bates not calibrated)`;
    case 'svi-arb':
      return 'SVI reference allows a butterfly arbitrage here: read it as a shape only';
    default:
      return null;
  }
}
