import { midUsd, type ChainRow } from '../../lib/options';
import type { OptionData } from '../../types';

const RISK_REVERSAL_DELTA = 0.25;

function sumOpenInterest(options: Array<OptionData | undefined>): number {
  let total = 0;
  for (const o of options) total += o?.open_interest ?? 0;
  return total;
}

/** Total put open interest over total call open interest, or null when there are no calls. */
export function putCallOiRatio(rows: ChainRow[]): number | null {
  const callOi = sumOpenInterest(rows.map((r) => r.call));
  if (callOi <= 0) return null;
  return sumOpenInterest(rows.map((r) => r.put)) / callOi;
}

/** The listed strike at which open options would expire worth the least in total, or null for an empty chain. */
export function maxPainStrike(rows: ChainRow[]): number | null {
  // With no open interest every strike "pays" zero and the answer would just be the lowest strike.
  const totalOi = sumOpenInterest(rows.map((r) => r.call)) + sumOpenInterest(rows.map((r) => r.put));
  if (!(totalOi > 0)) return null;
  let best: { strike: number; payout: number } | null = null;
  for (const { strike: settle } of rows) {
    let payout = 0;
    for (const { strike, call, put } of rows) {
      payout += (call?.open_interest ?? 0) * Math.max(settle - strike, 0);
      payout += (put?.open_interest ?? 0) * Math.max(strike - settle, 0);
    }
    if (!best || payout < best.payout) best = { strike: settle, payout };
  }
  return best?.strike ?? null;
}

/** Mark IV at `delta`, linearly interpolated between the two quotes that bracket it; null when none do. */
export function ivAtDelta(options: OptionData[], delta: number): number | null {
  const points = options
    .filter((o) => o.mark_iv > 0)
    .map((o) => ({ delta: o.delta, iv: o.mark_iv }))
    .sort((a, b) => a.delta - b.delta);
  for (let i = 1; i < points.length; i++) {
    const lo = points[i - 1];
    const hi = points[i];
    if (delta < lo.delta || delta > hi.delta) continue;
    if (hi.delta === lo.delta) return lo.iv;
    return lo.iv + ((hi.iv - lo.iv) * (delta - lo.delta)) / (hi.delta - lo.delta);
  }
  return null;
}

/** IV of the 25-delta call minus IV of the 25-delta put, in vol points; null when either can't be bracketed. */
export function riskReversal25(rows: ChainRow[]): number | null {
  const calls = rows.flatMap((r) => (r.call ? [r.call] : []));
  const puts = rows.flatMap((r) => (r.put ? [r.put] : []));
  const callIv = ivAtDelta(calls, RISK_REVERSAL_DELTA);
  const putIv = ivAtDelta(puts, -RISK_REVERSAL_DELTA);
  return callIv === null || putIv === null ? null : callIv - putIv;
}

/** Mid price in USD, falling back to the mark when either side of the book is missing. */
export function midOrMarkUsd(o: OptionData): number | null {
  const mid = midUsd(o);
  if (mid !== null) return mid;
  if (o.mark_price_usd > 0) return o.mark_price_usd;
  return o.mark_price > 0 ? o.mark_price * o.underlying_price : null;
}

/**
 * One-standard-deviation move to expiry implied by ATM vol: F * sigma * sqrt(T).
 * `ivPercent` is the ATM implied vol in percent (45.5 for 45.5%), `years` the time to expiry.
 * Null when any input is missing or non-positive.
 */
export function expectedMove(forward: number, ivPercent: number, years: number): { usd: number; pct: number } | null {
  if (!(forward > 0) || !(ivPercent > 0) || !(years > 0)) return null;
  const sigmaT = (ivPercent / 100) * Math.sqrt(years);
  return { usd: forward * sigmaT, pct: sigmaT * 100 };
}

/**
 * Mid price in USD of the straddle (call + put) at the listed strike nearest the forward,
 * using the mark for any side without a two-sided book. Null when that strike lacks a call or a put.
 */
export function atmStraddleUsd(rows: ChainRow[], forward: number): number | null {
  let best: ChainRow | undefined;
  for (const r of rows) {
    if (!r.call || !r.put) continue;
    if (!best || Math.abs(r.strike - forward) < Math.abs(best.strike - forward)) best = r;
  }
  if (!best?.call || !best.put) return null;
  const call = midOrMarkUsd(best.call);
  const put = midOrMarkUsd(best.put);
  return call === null || put === null ? null : call + put;
}

/**
 * 25-delta butterfly: the average of the 25-delta call and put IVs minus ATM IV, in vol points. Positive means the
 * wings are priced over the centre (fat tails). Null when either wing can't be bracketed or ATM IV is missing.
 */
export function butterfly25(rows: ChainRow[], atmIvPercent: number): number | null {
  if (!(atmIvPercent > 0)) return null;
  const calls = rows.flatMap((r) => (r.call ? [r.call] : []));
  const puts = rows.flatMap((r) => (r.put ? [r.put] : []));
  const callIv = ivAtDelta(calls, RISK_REVERSAL_DELTA);
  const putIv = ivAtDelta(puts, -RISK_REVERSAL_DELTA);
  return callIv === null || putIv === null ? null : (callIv + putIv) / 2 - atmIvPercent;
}
