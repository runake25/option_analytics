import { int, price, coin } from '../../lib/format';
import { parseExpiry } from '../../lib/expiry';
import { askUsd, bidUsd } from '../../lib/options';
import type { OptionData } from '../../types';

/** "12d 4h", "5h 12m" or "42m" until `ms` milliseconds from now. */
export function timeLeft(ms: number): string {
  if (ms <= 0) return 'expired';
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d >= 1) return `${d}d ${h}h`;
  if (h >= 1) return `${h}h ${m % 60}m`;
  return `${Math.max(1, m)}m`;
}

export const isCall = (o: OptionData) => o.option_type === 'call';

/** "BTC 70,000 Call". */
export function contractTitle(o: OptionData): string {
  return `${o.underlying} ${int(o.strike)} ${isCall(o) ? 'Call' : 'Put'}`;
}

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "27 Nov", spelled the same on every engine (ICU spells September "Sept" in en-GB). */
const shortDate = (d: Date): string => `${d.getUTCDate()} ${MONTH_ABBR[d.getUTCMonth()]}`;

/** "27 Nov 2026" from a Deribit code. */
export function expiryDate(code: string): string {
  const d = parseExpiry(code);
  return d ? `${shortDate(d)} ${d.getUTCFullYear()}` : code;
}

/** "27 Nov '26". */
export function expiryShort(code: string): string {
  const d = parseExpiry(code);
  if (!d) return code;
  return `${shortDate(d)} '${String(d.getUTCFullYear()).slice(2)}`;
}

/** "29 Nov" without the year, for chips and labels; the year shows only when it is not this one. */
const chipDates = new Map<string, string>();
export function chipDate(code: string): string {
  const year = new Date().getUTCFullYear();
  const key = `${code}|${year}`;
  let out = chipDates.get(key);
  if (out === undefined) {
    const full = expiryShort(code);
    out = parseExpiry(code)?.getUTCFullYear() === year ? full.replace(/ '\d\d$/, '') : full;
    chipDates.set(key, out);
  }
  return out;
}

/**
 * The feed has no "missing" marker: a contract Deribit reports no 24h trades for arrives as 0 (the wire field has no
 * omitempty), the same as one that really traded nothing. A zero or absent volume is therefore treated as unknown.
 */
export function hasVolume(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

const compact1 = new Intl.NumberFormat('en-US', { notation: 'compact', minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** "$640", "$1.2K", "$12.0K", "$1.2M": one decimal on every K or M, or "—" when there is no volume figure. */
export function volumeText(v: number | null | undefined): string {
  if (!hasVolume(v)) return '—';
  return Math.round(v) < 1000 ? `$${Math.round(v)}` : `$${compact1.format(Math.max(v, 1000))}`;
}

export function ivText(v: number | null | undefined): string {
  return v && v > 0 ? `${v.toFixed(1)}%` : '—';
}

/** Signed holding: "+1" / "−0.5". */
export function holdingText(q: number): string {
  return `${q < 0 ? '−' : '+'}${+Math.abs(q).toFixed(3)}`;
}

export type QuoteKind = 'bid' | 'ask';

/** Text a bid/ask cell shows, and the number behind it (for tick direction). */
export function quoteCell(o: OptionData, kind: QuoteKind, mode: 'price' | 'iv', unit: 'usd' | 'coin'): { text: string; value: number } {
  if (mode === 'iv') {
    const v = kind === 'bid' ? o.bid_iv : o.ask_iv;
    return v > 0 ? { text: v.toFixed(1), value: v } : { text: '—', value: 0 };
  }
  const usd = kind === 'bid' ? bidUsd(o) : askUsd(o);
  if (usd === null) return { text: '—', value: 0 };
  const cn = kind === 'bid' ? o.bid_price : o.ask_price;
  return unit === 'usd' ? { text: price(usd, o.underlying), value: usd } : { text: coin(cn), value: cn };
}

import type { ChainRow } from '../../lib/options';

/**
 * Rows within `n` strikes either side of the strike nearest the forward. `count` overrides the window size
 * (an even count puts the extra row above the forward), so a window can fill a panel exactly.
 */
export function nearTheMoney(rows: ChainRow[], forward: number, n = 10, count = 2 * n + 1): ChainRow[] {
  if (rows.length <= count) return rows;
  let best = 0;
  for (let i = 1; i < rows.length; i++) if (Math.abs(rows[i].strike - forward) < Math.abs(rows[best].strike - forward)) best = i;
  const start = Math.max(0, Math.min(rows.length - count, best - Math.floor((count - 1) / 2)));
  return rows.slice(start, start + count);
}

/** "Near ATM" spans this many 1σ moves either side of the forward: about 95% of lognormal outcomes. */
export const NEAR_SIGMAS = 2;

/** Strikes either side of the forward that "Near ATM" shows when the expiry has no ATM IV to size the window by. */
export const NEAR_DEFAULT = 10;

/**
 * Rows whose strike lies within `half` of the forward, plus enough to keep at least `minSide` strikes on each side of
 * it, so a short expiry's tight range still reads as a ladder.
 */
export function strikesWithin(rows: ChainRow[], forward: number, half: number, minSide = 3): ChainRow[] {
  let mid = rows.findIndex((r) => r.strike > forward);
  if (mid < 0) mid = rows.length;
  let lo = mid;
  let hi = mid;
  while (lo > 0 && (forward - rows[lo - 1].strike <= half || mid - lo < minSide)) lo--;
  while (hi < rows.length && (rows[hi].strike - forward <= half || hi - mid < minSide)) hi++;
  return rows.slice(lo, hi);
}

/**
 * Tenor in the words traders use, for expiries a week or more out: "1w", "2w", then months ("1m", "4m"). Rounded,
 * so it orients rather than replaces the exact days shown beside it.
 */
export function tenorTag(days: number): string | null {
  if (!(days >= 7)) return null;
  if (days < 28) return `${Math.round(days / 7)}w`;
  return `${Math.max(1, Math.round(days / 30.44))}m`;
}
