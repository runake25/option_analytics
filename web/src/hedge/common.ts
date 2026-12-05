import type { OptionData } from '../types';
import { askUsd, bidUsd, expiryTime, liquidityScore, MIN_QTY, spreadPct } from '../lib/options';
import { fixed } from '../lib/format';
import { YEAR_MS } from './greeks';

export const isCall = (o: OptionData): boolean => o.option_type === 'call';

export function yearsToExpiry(o: OptionData, now: number): number {
  const t = expiryTime(o.expiration);
  return t > 0 ? Math.max(0, (t - now) / YEAR_MS) : Math.max(0, o.days_to_expiry / 365);
}

export function sigmaOf(o: OptionData, shift = 0): number {
  return Math.max(0.01, (o.mark_iv + shift) / 100);
}

export interface ExecQuote {
  price: number;
  fromBook: boolean;
}

/** Buy at the ask, sell at the bid; the mark when that side of the book is empty. */
export function execPrice(o: OptionData, side: 1 | -1): ExecQuote {
  const book = side === 1 ? askUsd(o) : bidUsd(o);
  return book !== null ? { price: book, fromBook: true } : { price: o.mark_price_usd, fromBook: false };
}

/** The smallest order size for an underlying. */
export function minQty(underlying: string): number {
  return MIN_QTY[underlying] ?? 0.1;
}

export function roundQty(q: number, underlying: string, mode: 'nearest' | 'up' = 'nearest'): number {
  const min = minQty(underlying);
  const steps = mode === 'up' ? Math.ceil(q / min - 1e-9) : Math.round(q / min);
  return +(Math.max(0, steps) * min).toFixed(6);
}

export interface Screen {
  maxSpreadPct: number;
  minOpenInterest: number;
}

export const DEFAULT_SCREEN: Screen = { maxSpreadPct: 0.25, minOpenInterest: 0.0001 };

/**
 * Options fit to trade: two-sided book, spread under the threshold, some open interest, usable IV.
 * When no strict set has both a call and a put, falls back to quoted options, then to anything with an IV.
 */
export function screenOptions(list: OptionData[], screen: Screen): { list: OptionData[]; warnings: string[] } {
  const priced = list.filter((o) => o.mark_iv > 0);
  const strict = priced.filter((o) => {
    const s = spreadPct(o);
    return s !== null && s <= screen.maxSpreadPct && o.open_interest >= screen.minOpenInterest;
  });
  const both = (l: OptionData[]) => l.some(isCall) && l.some((o) => !isCall(o));
  if (both(strict)) return { list: strict, warnings: [] };
  const quoted = priced.filter((o) => o.bid_price > 0 || o.ask_price > 0);
  if (both(quoted)) {
    return {
      list: quoted,
      warnings: [`No strikes met the liquidity screen (spread <= ${(screen.maxSpreadPct * 100).toFixed(0)}%, open interest > 0); using any quoted strike.`],
    };
  }
  return { list: priced, warnings: ['No quoted strikes available; strikes were chosen from marks and may not be tradable.'] };
}

export function bestLiquidity<T extends OptionData>(list: T[]): T | undefined {
  let best: T | undefined;
  for (const o of list) if (!best || liquidityScore(o) > liquidityScore(best)) best = o;
  return best;
}

export function fmtNum(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function fmtUsd(n: number): string {
  const rounded = Math.round(Math.abs(n));
  return `${n < 0 && rounded > 0 ? '-' : '+'}$${rounded.toLocaleString('en-US')}`;
}

export function fmtDelta(d: number): string {
  return `${fixed(d, 2, { sign: true })}Δ`;
}
