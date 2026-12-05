const usd0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const num1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

/** "$1,234.56" for small values, "$12,345" once the cents stop mattering. */
export function money(v: number, opts: { sign?: boolean } = {}): string {
  if (Number.isNaN(v)) return '—';
  if (!Number.isFinite(v)) return v > 0 ? 'Unlimited' : '−Unlimited';
  const abs = Math.abs(v);
  const body = abs >= 10_000 ? usd0.format(abs) : usd2.format(abs);
  // A value that rounds to $0.00 is unsigned, never "−$0.00".
  const sign = abs < 0.005 ? '' : v < 0 ? '−' : opts.sign && v > 0 ? '+' : '';
  return `${sign}$${body}`;
}

export function moneyCompact(v: number): string {
  if (Number.isNaN(v)) return '—';
  const body = compact.format(Math.abs(v));
  return `${v < 0 && body !== '0' ? '−' : ''}$${body}`;
}

/** "1.2K", "35", "0.5" — for contract counts and volumes in tight cells. */
export function compactQty(v: number): string {
  // Decide on the rounded value, so 999.96 (which prints "1,000" at one decimal) reads "1K" like 1000 does.
  return Math.abs(Math.round(v * 10) / 10) < 1000 ? num1.format(v) : compact.format(v);
}

/**
 * Decimals per column, the same in every row, chosen per underlying. USD premiums follow Deribit's 0.0001-coin tick:
 * about $6 on BTC, so whole dollars, and under $1 on ETH, so cents. Gamma is per $1 of the underlying, so BTC needs
 * one more place than ETH for the same two significant figures at the money. Open interest follows the minimum
 * size: 0.1 BTC, 1 ETH.
 */
const DP: Record<string, { premium: number; gamma: number; oi: number }> = {
  BTC: { premium: 0, gamma: 5, oi: 1 },
  ETH: { premium: 2, gamma: 4, oi: 0 },
};
const dpOf = (underlying: string) => DP[underlying] ?? DP.ETH;

const fixedFormats = new Map<number, Intl.NumberFormat>();
/**
 * `v` at exactly `dp` decimals with thousands separators and a true minus sign. Anything that rounds to zero prints
 * unsigned ("0.00", never "−0.00").
 */
export function fixed(v: number, dp: number, opts: { sign?: boolean } = {}): string {
  if (!Number.isFinite(v)) return '—';
  let f = fixedFormats.get(dp);
  if (!f) fixedFormats.set(dp, (f = new Intl.NumberFormat('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })));
  const body = f.format(Math.abs(v));
  const zero = Number(body.replace(/,/g, '')) === 0;
  return `${zero ? '' : v < 0 ? '−' : opts.sign && v > 0 ? '+' : ''}${body}`;
}

/** A USD premium (or index price) at the fixed decimals of its underlying's column: "1,086" on BTC, "12.56" on ETH. */
export function price(v: number | null | undefined, underlying: string): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return fixed(v, dpOf(underlying).premium);
}

/** Delta at two decimals. */
export const deltaText = (v: number): string => fixed(v, 2);
/** Gamma per $1 of the underlying, at its underlying's fixed decimals. */
export const gammaText = (v: number, underlying: string): string => fixed(v, dpOf(underlying).gamma);
/** Open interest in contracts, at the decimals of the minimum size. */
export const oiText = (v: number, underlying: string): string => fixed(v, dpOf(underlying).oi);

export function int(v: number): string {
  return usd0.format(v);
}

/** "12.3%", with a true minus, and "0.0%" rather than "−0.0%". */
export function pct(v: number, digits = 1): string {
  return Number.isFinite(v) ? `${fixed(v, digits)}%` : '—';
}

/** Explicit sign at fixed decimals ("+1.25", "−0.40"); a value that rounds to zero is "0.00". */
export function signed(v: number, digits = 2): string {
  return fixed(v, digits, { sign: true });
}

export function dte(days: number): string {
  if (!Number.isFinite(days)) return '—';
  if (days < 1) return `${Math.max(0, Math.round(days * 24))}h`;
  return `${Math.floor(days)}d`;
}

/** "25 Dec" from a Deribit code such as "25DEC26"; "25 Dec '27" when the year is not the current one. */
export function expiryLabel(code: string): string {
  const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(code);
  if (!m) return code;
  const base = `${m[1]} ${m[2][0]}${m[2].slice(1).toLowerCase()}`;
  const thisYear = new Date().getFullYear() % 100;
  return Number(m[3]) === thisYear ? base : `${base} '${m[3]}`;
}

/** Premium in the underlying coin, always 4 decimals ("0.0123"). */
export function coin(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toFixed(4);
}
