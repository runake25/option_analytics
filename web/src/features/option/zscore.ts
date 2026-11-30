/**
 * Deviation from the window mean, for the history chart and the ticket. Same definition as the backend's
 * /api/history z columns (internal/api/history.go): the mean and the sample standard deviation (STDDEV_SAMP,
 * n - 1) over the window's non-empty buckets, and z = (value - mean) / sd. Pure, no React.
 *
 * Two cases are flagged rather than scored, so a z is never shown with more confidence than it has:
 * - few:  fewer than RELIABLE_SAMPLES samples. Mean, sd and z are still given, but not graded.
 * - flat: the sd is below a materiality floor (e.g. 0.10 vol pts for IV). Dividing a 0.05-pt wiggle by a
 *         0.02-pt sd reads as "-2.5σ, well below" when nothing happened; the move is reported in units instead.
 */

export interface WindowStats {
  /** Non-empty samples in the window. */
  n: number;
  mean: number;
  /** Sample standard deviation (n - 1 denominator). */
  sd: number;
  /** The latest sample in the window ("now"). */
  last: number;
  /** z of the latest sample; 0 when the sd is 0. */
  z: number;
  /** ok: grade the z; few: too few samples to grade; flat: the spread is below the materiality floor. */
  status: 'ok' | 'few' | 'flat';
  /** The materiality floor the sd was compared with, in the series' units (0 when none was given). */
  floor: number;
}

/** Fewest samples for which a mean and spread are computed at all. */
export const MIN_SAMPLES = 3;
/** Fewest samples for which the z is graded (in line / above / well above ...). */
export const RELIABLE_SAMPLES = 10;
/** Smallest IV standard deviation, in vol points, that counts as real movement. */
export const IV_SD_FLOOR = 0.1;

/**
 * Mean, sample sd and the z of the last value over the non-null values, in order. Null when there are fewer
 * than MIN_SAMPLES values. `floor` is the smallest sd that counts as movement, in the values' units.
 */
export function windowStats(vals: ReadonlyArray<number | null | undefined>, floor = 0): WindowStats | null {
  let n = 0;
  let sum = 0;
  let last = NaN;
  for (const v of vals) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    n++;
    sum += v;
    last = v;
  }
  if (n < MIN_SAMPLES) return null;
  const mean = sum / n;
  let ss = 0;
  for (const v of vals) if (typeof v === 'number' && Number.isFinite(v)) ss += (v - mean) ** 2;
  let sd = Math.sqrt(ss / (n - 1));
  // A spread at float-noise level is no spread: z would be noise divided by noise.
  if (!(sd > Math.abs(mean) * 1e-9)) sd = 0;
  const flat = sd === 0 || sd < floor;
  return { n, mean, sd, last, z: sd > 0 ? (last - mean) / sd : 0, status: flat ? 'flat' : n < RELIABLE_SAMPLES ? 'few' : 'ok', floor };
}

export const zOf = (v: number, s: Pick<WindowStats, 'mean' | 'sd'>): number => (s.sd > 0 ? (v - s.mean) / s.sd : 0);

/** Mean +/- k standard deviations, for the chart bands. */
export function band(s: Pick<WindowStats, 'mean' | 'sd'>, k: number): [number, number] {
  return [s.mean - k * s.sd, s.mean + k * s.sd];
}

export type ZTone = 'muted' | 'accent' | 'warn';

/**
 * Plain-language reading of a z-score: within 1σ "in line", 1-2σ "above"/"below", 2-3σ "well above"/"well
 * below", 3σ or more "extreme high"/"extreme low". Bounds are inclusive at the upper level (exactly 2σ is
 * "well above").
 */
export function zLevel(z: number): { label: string; tone: ZTone } {
  const a = Math.abs(z);
  const up = z > 0;
  if (a < 1) return { label: 'in line', tone: 'muted' };
  if (a < 2) return { label: up ? 'above' : 'below', tone: 'accent' };
  if (a < 3) return { label: up ? 'well above' : 'well below', tone: 'warn' };
  return { label: up ? 'extreme high' : 'extreme low', tone: 'warn' };
}

/**
 * The label a window gets: the z level when it can be graded, "flat" when the spread is below the floor and
 * "few samples" when there are too few points. Ungraded readings are always muted.
 */
export function statsLevel(s: WindowStats): { label: string; tone: ZTone } {
  if (s.status === 'flat') return { label: 'flat', tone: 'muted' };
  if (s.status === 'few') return { label: 'few samples', tone: 'muted' };
  return zLevel(s.z);
}

/** "+1.4σ" / "−0.3σ" (true minus sign), one decimal. */
export function zText(z: number): string {
  const r = Math.round(z * 10) / 10;
  if (r === 0) return '0.0σ';
  return `${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}σ`;
}
