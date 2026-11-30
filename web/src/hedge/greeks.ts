import type { PositionGreeks } from './types';

export const DAY_MS = 86_400_000;
export const YEAR_MS = 365 * DAY_MS;

const INV_SQRT_2PI = 0.3989422804014327;

function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

function normCdf(x: number): number {
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return x < 0 ? 0.5 * (1 - y) : 0.5 * (1 + y);
}

/**
 * Per-unit Black-76 Greeks on the forward with zero rates.
 *   delta: dV/dF, in coins per coin of the underlying (call 0..1, put -1..0)
 *   gamma: d2V/dF2, per USD
 *   vega:  USD per +1 vol point (0.01 of sigma)
 *   theta: USD per calendar day (V decays with time at constant F and sigma)
 */
export interface UnitGreeks {
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
}

export function black76Greeks(F: number, K: number, T: number, sigma: number, isCall: boolean): UnitGreeks {
  if (F <= 0 || K <= 0) return { delta: 0, gamma: 0, vega: 0, theta: 0 };
  if (T <= 0 || sigma <= 0) {
    const itm = isCall ? F > K : F < K;
    return { delta: itm ? (isCall ? 1 : -1) : 0, gamma: 0, vega: 0, theta: 0 };
  }
  const sd = sigma * Math.sqrt(T);
  const d1 = (Math.log(F / K) + (sd * sd) / 2) / sd;
  const pdf = normPdf(d1);
  return {
    delta: isCall ? normCdf(d1) : normCdf(d1) - 1,
    gamma: pdf / (F * sd),
    vega: (F * pdf * Math.sqrt(T)) / 100,
    theta: (-F * pdf * sigma) / (2 * Math.sqrt(T)) / 365,
  };
}

/**
 * Desk convention used throughout the hedge module, for a signed quantity q in coins and spot index S:
 *   delta     = q x delta                      (coins)
 *   deltaUsd  = delta x S                      (forward and spot are treated as one under zero rates)
 *   gammaUsd  = q x gamma x S^2 / 100          (change in deltaUsd for a 1% spot move)
 *   vega      = q x vega                       (USD per vol point)
 *   theta     = q x theta                      (USD per calendar day)
 */
export const ZERO_GREEKS: PositionGreeks = { delta: 0, deltaUsd: 0, gammaUsd: 0, vega: 0, theta: 0 };

export function scaleGreeks(g: UnitGreeks, q: number, S: number): PositionGreeks {
  const delta = g.delta * q;
  return { delta, deltaUsd: delta * S, gammaUsd: (g.gamma * q * S * S) / 100, vega: g.vega * q, theta: g.theta * q };
}

export function deltaOnly(coins: number, S: number): PositionGreeks {
  return { delta: coins, deltaUsd: coins * S, gammaUsd: 0, vega: 0, theta: 0 };
}

export function addGreeks(a: PositionGreeks, b: PositionGreeks): PositionGreeks {
  return {
    delta: a.delta + b.delta,
    deltaUsd: a.deltaUsd + b.deltaUsd,
    gammaUsd: a.gammaUsd + b.gammaUsd,
    vega: a.vega + b.vega,
    theta: a.theta + b.theta,
  };
}
