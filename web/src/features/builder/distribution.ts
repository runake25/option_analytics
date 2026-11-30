// Market-implied (risk-neutral) distribution of the underlying at a horizon, as a lognormal.
// ln S_T ~ N(ln F - sigma^2 T / 2, sigma^2 T), so E[S_T] = F. One flat ATM vol: it ignores skew.
import { normCdf } from '../../lib/black76';

export interface Lognormal {
  /** Mean of ln S_T. */
  mu: number;
  /** Standard deviation of ln S_T, sigma * sqrt(T). */
  s: number;
}

/** null when the inputs cannot describe a distribution (no forward, no vol, no time left). */
export function lognormal(forward: number, sigma: number, years: number): Lognormal | null {
  if (!(forward > 0) || !(sigma > 0) || !(years > 0)) return null;
  const s = sigma * Math.sqrt(years);
  return { mu: Math.log(forward) - (s * s) / 2, s };
}

/** Probability density of S_T at price S (per USD). */
export function pdf(d: Lognormal, S: number): number {
  if (!(S > 0)) return 0;
  const z = (Math.log(S) - d.mu) / d.s;
  return Math.exp(-0.5 * z * z) / (S * d.s * Math.sqrt(2 * Math.PI));
}

/** P(S_T < S). */
export function cdf(d: Lognormal, S: number): number {
  if (!(S > 0)) return 0;
  return normCdf((Math.log(S) - d.mu) / d.s);
}

/** Price k standard deviations from the log-mean; k = 0 is the median. */
export function priceAtSigmas(d: Lognormal, k: number): number {
  return Math.exp(d.mu + k * d.s);
}

/**
 * Forward for a date before expiry. The forward's basis to spot decays geometrically toward the
 * expiry, the same convention the payoff valuation uses (position/model.ts pnlAt).
 */
export function forwardAt(spot: number, expiryForward: number, years: number, yearsToExpiry: number): number {
  if (!(spot > 0) || !(expiryForward > 0)) return expiryForward;
  return spot * Math.pow(expiryForward / spot, Math.min(1, Math.max(0, years) / Math.max(1e-9, yearsToExpiry)));
}

/** Slider offsets under half a day mean "Today", which has no spread, so the distribution is shown at expiry. */
export const MIN_HORIZON_DAYS = 0.5;

/** Horizon in days: the selected date when it is a real date before expiry, else the expiry. */
export function horizonDays(daysToExpiry: number, dayOffset: number): { days: number; atExpiry: boolean } {
  if (dayOffset >= MIN_HORIZON_DAYS && dayOffset < daysToExpiry) return { days: dayOffset, atExpiry: false };
  return { days: daysToExpiry, atExpiry: true };
}
