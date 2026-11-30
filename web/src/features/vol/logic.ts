import { normCdf } from '../../lib/black76';
import type { ModelData } from '../../lib/useModel';
import { sviIv, sviW, type SviParams } from '../../vol/svi';
import type { Slice } from '../../vol/smile';

export type ColumnMode = 'moneyness' | 'delta' | 'strike';

export const COLS = 15;
export const ATM_COL = 7;

export function sviAt(s: Slice, k: number): number {
  return s.fit ? sviIv(s.fit.params, k, s.T) * 100 : NaN;
}

/** log-moneyness where a Black-76 call has delta `target` under the fitted smile (call delta falls as k rises). */
export function kForCallDelta(p: SviParams, target: number): number | null {
  const f = (k: number) => {
    const w = sviW(p, k);
    return normCdf((-k + w / 2) / Math.sqrt(Math.max(w, 1e-12))) - target;
  };
  let lo = -3;
  let hi = 3;
  if (f(lo) < 0 || f(hi) > 0) return null;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Call deltas for the delta-mode columns, from deep ITM call (put 10 delta) to OTM call (call 10 delta). */
export const DELTA_COLS = Array.from({ length: COLS }, (_, i) => 0.9 - (0.8 * i) / (COLS - 1));
export const RATIO_COLS = Array.from({ length: COLS }, (_, i) => 0.6 + (0.8 * i) / (COLS - 1));

export function deltaLabel(callDelta: number): string {
  const d = Math.round(callDelta * 100);
  if (d === 50) return '50Δ';
  return d > 50 ? `${100 - d}Δ P` : `${d}Δ C`;
}

export interface HeatCell {
  k: number;
  strike: number;
  iv: number;
  /** Outside the strikes that were quoted: the SVI curve is extrapolating. */
  extrap: boolean;
}
export interface HeatRow {
  slice: Slice;
  cells: HeatCell[];
}

export interface HeatGrid {
  rows: HeatRow[];
  /** Colour-scale domain (percent): roughly the 5th to 95th percentile of the displayed cells, so a few extreme wing cells do not wash out the rest. */
  lo: number;
  hi: number;
  /** True when at least one cell lies beyond the domain and is drawn in the end colour. */
  loClipped: boolean;
  hiClipped: boolean;
}

function percentile(sorted: number[], q: number): number {
  const x = (sorted.length - 1) * q;
  const i = Math.floor(x);
  return sorted[i] + (sorted[Math.min(sorted.length - 1, i + 1)] - sorted[i]) * (x - i);
}

export function buildGrid(slices: Slice[], mode: ColumnMode): HeatGrid {
  const rows: HeatRow[] = [];
  const all: number[] = [];
  const quoted: number[] = [];
  for (const s of slices) {
    if (!s.fit) continue;
    const p = s.fit.params;
    const cells: HeatCell[] = [];
    for (let j = 0; j < COLS; j++) {
      let k: number;
      if (mode === 'delta') k = kForCallDelta(p, DELTA_COLS[j]) ?? Math.log(RATIO_COLS[j]);
      else k = Math.log(RATIO_COLS[j]);
      const iv = sviAt(s, k);
      const extrap = k < s.kLo - 0.005 || k > s.kHi + 0.005;
      if (Number.isFinite(iv)) {
        all.push(iv);
        if (!extrap) quoted.push(iv);
      }
      cells.push({ k, strike: s.forward * Math.exp(k), iv, extrap });
    }
    rows.push({ slice: s, cells });
  }
  if (!all.length) return { rows, lo: 0, hi: 1, loClipped: false, hiClipped: false };
  // Scale from the cells that sit inside quoted strikes when there are enough of them: the extrapolated wings
  // (a 0-day expiry can read 190%) are not market data and would otherwise set the colour range.
  const basis = quoted.length >= 20 ? quoted : all;
  basis.sort((a, b) => a - b);
  all.sort((a, b) => a - b);
  const lo = Math.floor(percentile(basis, 0.05));
  const hi = Math.max(lo + 1, Math.ceil(percentile(basis, 0.95)));
  return { rows, lo, hi, loClipped: all[0] < lo - 0.5, hiClipped: all[all.length - 1] > hi + 0.5 };
}

/** Round tick values for a small chart, plus the round domain they span (three to five ticks, whole-number steps where possible). */
export function axisTicks(lo: number, hi: number): { ticks: number[]; lo: number; hi: number } {
  if (!(hi > lo)) return { ticks: [lo], lo: lo - 1, hi: hi + 1 };
  const mag = Math.pow(10, Math.floor(Math.log10((hi - lo) / 4)));
  let best = { ticks: [lo, hi], lo, hi };
  let bestScore = Infinity;
  for (const m of [1, 2, 5, 10, 20, 50]) {
    const step = m * mag;
    const a = Math.floor(lo / step + 1e-9);
    const b = Math.ceil(hi / step - 1e-9);
    const n = b - a + 1;
    const waste = ((b - a) * step) / (hi - lo) - 1; // how much empty range the round bounds add
    const score = Math.abs(n - 4) + (n < 3 ? 5 : 0) + (n > 5 ? 3 : 0) + waste * 3;
    if (score < bestScore) {
      bestScore = score;
      const ticks = Array.from({ length: n }, (_, i) => +((a + i) * step).toPrecision(12) + 0);
      best = { ticks, lo: ticks[0], hi: ticks[n - 1] };
    }
  }
  return best;
}

/** Days-to-expiry ticks for a sqrt(days) axis that reaches `maxDays`: round values spaced so labels do not collide. */
export function dayTicks(maxDays: number): number[] {
  const all = [0, 1, 2, 3, 7, 14, 30, 60, 90, 120, 180, 270, 365, 540, 730];
  return all.filter((d) => d <= maxDays * 1.001);
}

const csvCell = (v: unknown) => (typeof v === 'string' && /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v ?? ''));

/** Surface export: dense SVI curve per expiry plus every market point. */
export function surfaceRows(slices: Slice[]) {
  const out: Array<Record<string, string | number | null>> = [];
  for (const s of slices) {
    if (!s.fit) continue;
    const kLo = Math.min(s.kLo, Math.log(0.6));
    const kHi = Math.max(s.kHi, Math.log(1.4));
    for (let i = 0; i <= 40; i++) {
      const k = kLo + ((kHi - kLo) * i) / 40;
      out.push({ kind: 'svi', expiry: s.expiry, days: +s.days.toFixed(4), forward: +s.forward.toFixed(2), k: +k.toFixed(5), strike: +(s.forward * Math.exp(k)).toFixed(2), svi_iv: +sviAt(s, k).toFixed(4), mark_iv: null, bid_iv: null, ask_iv: null, instrument: null });
    }
    for (const p of s.points) {
      out.push({ kind: 'market', expiry: s.expiry, days: +s.days.toFixed(4), forward: +s.forward.toFixed(2), k: +p.k.toFixed(5), strike: p.strike, svi_iv: +sviAt(s, p.k).toFixed(4), mark_iv: p.markIv, bid_iv: p.bidIv, ask_iv: p.askIv, instrument: p.instrument });
    }
  }
  return out;
}

export function surfaceCsv(slices: Slice[]): string {
  const rows = surfaceRows(slices);
  const cols = ['kind', 'expiry', 'days', 'forward', 'k', 'strike', 'svi_iv', 'mark_iv', 'bid_iv', 'ask_iv', 'instrument'];
  return [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n');
}

export function surfaceJson(underlying: string, slices: Slice[]): string {
  return JSON.stringify(
    {
      underlying,
      generated_at: new Date().toISOString(),
      note: 'IV in percent. k = ln(K/F). svi params are raw SVI total variance w = IV^2 * T.',
      expiries: slices
        .filter((s) => s.fit)
        .map((s) => ({ expiry: s.expiry, days: s.days, forward: s.forward, svi: s.fit!.params, rmse_vol_pts: s.fit!.rmseVolPts, points: surfaceRows([s]).filter((r) => r.kind === 'market') })),
    },
    null,
    1,
  );
}

export function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const PARAM_INFO: Record<string, { label: string; meaning: string; vol?: boolean }> = {
  v0: { label: 'v0', meaning: 'Current variance. Its square root is the instantaneous vol today.', vol: true },
  kappa: { label: 'kappa', meaning: 'Speed at which variance reverts to its long-run level. Higher means shocks fade faster.' },
  theta: { label: 'theta', meaning: 'Long-run variance. Its square root is the vol the model drifts toward.', vol: true },
  sigma_v: { label: 'sigma_v (xi)', meaning: 'Volatility of volatility. Higher means more curvature in the smile.' },
  xi: { label: 'xi', meaning: 'Volatility of volatility. Higher means more curvature in the smile.' },
  rho: { label: 'rho', meaning: 'Correlation between spot and vol. Negative means vol rises when spot falls (put skew).' },
  lambda: { label: 'lambda', meaning: 'Jump intensity: expected number of jumps per year.' },
  mu_j: { label: 'mu_j', meaning: 'Average jump size (log). Negative means jumps tend to be down moves.' },
  sigma_j: { label: 'sigma_j', meaning: 'Spread of jump sizes (log standard deviation).' },
};
export const PARAM_ORDER = ['v0', 'kappa', 'theta', 'sigma_v', 'xi', 'rho', 'lambda', 'mu_j', 'sigma_j'];

export function orderedParams(m: ModelData | null): Array<[string, number]> {
  const p = m?.params;
  if (!p) return [];
  const known = PARAM_ORDER.filter((k) => k in p).map((k): [string, number] => [k, p[k]]);
  const rest = Object.entries(p).filter(([k]) => !PARAM_ORDER.includes(k));
  return [...known, ...rest];
}

export function sig(v: number): string {
  if (!Number.isFinite(v)) return '—';
  return String(Number(v.toPrecision(4)));
}
