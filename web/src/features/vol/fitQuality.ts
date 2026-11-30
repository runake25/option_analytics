/**
 * How well the one Bates parameter set fits each expiry. The backend calibrates a single set across expiries of
 * at least `min_days` and out-of-the-money |delta| >= 0.05 (internal/model/calibrate.go) and marks every
 * instrument `in_range` accordingly; outside that region the model IV is an extrapolation. This module turns the
 * per-instrument residuals into per-expiry RMSEs and a status. Pure, no React.
 */
import { expiryTime } from '../../lib/options';
import { expiryRef, type ExpiryRef, type SliceLike } from '../../lib/reference';
import type { ModelData, ModelInstrument } from '../../lib/modelTypes';

/** Bates statuses (fitByExpiry). */
export type FitStatus = 'fitted' | 'partial' | 'poor' | 'short' | 'none';
/** What an expiry's reference curve rests on: a Bates status, or under min_days the SVI reference (lib/reference). */
export type RefFitStatus = FitStatus | 'svi' | 'svi-arb' | 'expiring' | 'no-svi';

export const FIT_STATUS: Record<RefFitStatus, { label: string; tone: 'pos' | 'accent' | 'warn' | 'muted'; help: string }> = {
  fitted: { label: 'Fitted', tone: 'pos', help: 'Calibrated strikes fit within the noise threshold and the extrapolated wings stay close too.' },
  partial: { label: 'Partly fitted', tone: 'accent', help: 'Calibrated strikes fit well; the wings outside the calibrated delta range miss by more than the noise threshold.' },
  poor: { label: 'Poor fit', tone: 'warn', help: 'Even the calibrated strikes miss by more than the noise threshold: the single parameter set cannot match this expiry.' },
  short: { label: 'Not calibrated', tone: 'muted', help: 'Expiries under the minimum days are left out of the calibration; the model IV here is an extrapolation.' },
  none: { label: 'Not in fit range', tone: 'muted', help: 'No strike of this expiry is inside the calibrated region.' },
  svi: {
    label: 'SVI reference',
    tone: 'accent',
    help: "Bates is not calibrated under 7 days, so the curve drawn here is this expiry's own SVI fit, read only on quoted strikes with out-of-the-money |delta| of 0.05 or more. The number is the SVI fit error (RMSE, vol points) on those strikes.",
  },
  'svi-arb': {
    label: 'SVI: arbitrage',
    tone: 'warn',
    help: "This expiry's SVI fit allows a butterfly arbitrage inside the strikes it is read on, so treat it as a shape only.",
  },
  expiring: { label: 'No reference (<6h)', tone: 'muted', help: 'Under 6 hours to expiry neither model is meaningful: no reference curve.' },
  'no-svi': { label: 'No reference', tone: 'muted', help: 'Under 7 days and too few quotes for an SVI fit: no reference curve.' },
};

/** The status an expiry's read-out shows: the SVI reference state under min_days, the Bates status otherwise. */
export function refStatus(bates: FitStatus | undefined, ref: Pick<ExpiryRef, 'state'> | undefined): RefFitStatus | null {
  if (ref && ref.state !== 'bates') return ref.state;
  return bates ?? null;
}

export interface ExpiryFit {
  /** Deribit expiry code, e.g. "27NOV26". */
  expiry: string;
  days: number;
  /** Strikes with a model value (one out-of-the-money instrument per strike). */
  strikes: number;
  /** Of those, strikes inside the calibrated region. */
  inFit: number;
  /** RMSE of mark IV minus model IV over the calibrated strikes, vol points. */
  rmseIn: number | null;
  /** The same over every strike, vol points. */
  rmseAll: number | null;
  /** Lowest and highest calibrated strike. */
  fitLo: number | null;
  fitHi: number | null;
  status: FitStatus;
}

const rms = (v: number[]): number | null => (v.length ? Math.sqrt(v.reduce((s, x) => s + x * x, 0) / v.length) : null);

/** Expiry code and strike of a Deribit option name ("BTC-27NOV26-66000-C"), or null. */
export function parseName(name: string): { expiry: string; strike: number; isCall: boolean } | null {
  const [, expiry, strike, cp] = name.split('-');
  const k = Number(strike);
  if (!expiry || !(k > 0) || (cp !== 'C' && cp !== 'P')) return null;
  return { expiry, strike: k, isCall: cp === 'C' };
}

/**
 * Per-expiry fit quality from the model output, one out-of-the-money instrument per strike (the one with the
 * smaller |model delta|, as the calibration uses OTM quotes only). `flag` is the fit-noise threshold
 * (fitNoiseVolPts): an expiry whose RMSE stays under it fits as well as the model can tell.
 */
export function fitByExpiry(model: Pick<ModelData, 'instruments' | 'min_days'>, now: number, flag: number): ExpiryFit[] {
  const minDays = model.min_days ?? 7;
  const byStrike = new Map<string, Map<number, ModelInstrument>>();
  for (const [name, inst] of Object.entries(model.instruments)) {
    const p = parseName(name);
    if (!p || typeof inst.iv_residual !== 'number' || !Number.isFinite(inst.iv_residual)) continue;
    let m = byStrike.get(p.expiry);
    if (!m) byStrike.set(p.expiry, (m = new Map()));
    const cur = m.get(p.strike);
    const d = (x: ModelInstrument | undefined) => (typeof x?.model_delta === 'number' ? Math.abs(x.model_delta) : 0.5);
    if (!cur || d(inst) < d(cur)) m.set(p.strike, inst);
  }
  const out: ExpiryFit[] = [];
  for (const [expiry, m] of byStrike) {
    const t = expiryTime(expiry);
    const days = Number.isFinite(t) ? Math.max(0, (t - now) / 86_400_000) : NaN;
    const all: number[] = [];
    const inn: number[] = [];
    let fitLo: number | null = null;
    let fitHi: number | null = null;
    for (const [k, inst] of m) {
      const r = inst.iv_residual as number;
      all.push(r);
      if (inst.in_range !== false) {
        inn.push(r);
        fitLo = fitLo === null ? k : Math.min(fitLo, k);
        fitHi = fitHi === null ? k : Math.max(fitHi, k);
      }
    }
    const rmseIn = rms(inn);
    const rmseAll = rms(all);
    let status: FitStatus;
    if (!inn.length) status = days < minDays ? 'short' : 'none';
    else if ((rmseIn ?? 0) > flag) status = 'poor';
    else if ((rmseAll ?? 0) > flag) status = 'partial';
    else status = 'fitted';
    out.push({ expiry, days, strikes: all.length, inFit: inn.length, rmseIn, rmseAll, fitLo, fitHi, status });
  }
  return out.sort((a, b) => a.days - b.days || a.expiry.localeCompare(b.expiry));
}

export interface ModelPt {
  x: number;
  iv: number;
  inFit: boolean;
}

/**
 * Splits a model curve (sorted by x) into runs inside and outside the calibrated region. Neighbouring runs share
 * their boundary point so the drawn curve stays continuous where solid turns to dashed.
 */
export function modelRuns(pts: ModelPt[]): Array<{ inFit: boolean; pts: ModelPt[] }> {
  const runs: Array<{ inFit: boolean; pts: ModelPt[] }> = [];
  for (const p of pts) {
    const last = runs[runs.length - 1];
    if (last && last.inFit === p.inFit) last.pts.push(p);
    else {
      const prev = last?.pts[last.pts.length - 1];
      // the extrapolated run carries the joint, so the solid (calibrated) part never reaches past its strikes
      if (prev && !p.inFit) runs.push({ inFit: false, pts: [prev, p] });
      else {
        if (prev && last) last.pts.push(p);
        runs.push({ inFit: p.inFit, pts: [p] });
      }
    }
  }
  return runs;
}

/**
 * Notice for a smile with no calibrated Bates strike, or null when it has some. Under min_days it names the SVI
 * reference that replaces Bates there (or why there is none).
 */
export function notCalibratedText(fit: Pick<ExpiryFit, 'inFit' | 'status'> | undefined, minDays: number | undefined, ref?: Pick<ExpiryRef, 'state'>): string | null {
  const d = minDays ?? 7;
  if (ref && ref.state !== 'bates') {
    if (ref.state === 'svi') return `SVI reference (<${d}d): Bates is not calibrated under ${d} days`;
    if (ref.state === 'svi-arb') return `SVI reference (<${d}d) allows a butterfly arbitrage: a shape only`;
    if (ref.state === 'expiring') return 'No model reference (under 6h to expiry)';
    return `No model reference: Bates is not calibrated under ${d} days and the quotes are too few for an SVI fit`;
  }
  if (!fit || fit.inFit > 0) return null;
  return fit.status === 'short' ? `Bates not calibrated for expiries under ${d} days` : 'No strike of this expiry is in the Bates fit range';
}

/**
 * Every expiry's model reference from slices a page already built (the Volatility page's useSlices), so the SVI fits
 * are not built twice. Pure.
 */
export function refsBySlice(slices: Array<SliceLike & { expiry: string }>, model: Pick<ModelData, 'min_days'> | null, now: number): Map<string, ExpiryRef> {
  const out = new Map<string, ExpiryRef>();
  for (const s of slices) {
    const t = expiryTime(s.expiry);
    const days = Number.isFinite(t) ? (t - now) / 86_400_000 : NaN;
    out.set(s.expiry, expiryRef({ expiry: s.expiry, days, minDays: model?.min_days, slice: s }));
  }
  return out;
}
