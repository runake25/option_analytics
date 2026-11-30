// Black-76 on the forward with zero discounting, matching how Deribit prices options.

const SQRT2 = Math.SQRT2;

/** Error function, Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7). */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}

/** Standard normal CDF. */
export function normCdf(x: number): number {
  return 0.5 * (1 + erf(x / SQRT2));
}

export function intrinsic(F: number, K: number, isCall: boolean): number {
  return Math.max(isCall ? F - K : K - F, 0);
}

/** USD value of one option on forward F with T years left and volatility sigma (decimal). */
export function black76(F: number, K: number, T: number, sigma: number, isCall: boolean): number {
  if (F <= 0 || K <= 0) return 0;
  if (T <= 0 || sigma <= 0) return intrinsic(F, K, isCall);
  const sd = sigma * Math.sqrt(T);
  const d1 = (Math.log(F / K) + (sd * sd) / 2) / sd;
  const d2 = d1 - sd;
  return isCall ? F * normCdf(d1) - K * normCdf(d2) : K * normCdf(-d2) - F * normCdf(-d1);
}
