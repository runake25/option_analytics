const usd0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const num1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const num2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "$1,234.56" for small values, "$12,345" once the cents stop mattering. */
export function money(v: number, opts: { sign?: boolean } = {}): string {
  if (!Number.isFinite(v)) return v > 0 ? 'Unlimited' : '−Unlimited';
  const abs = Math.abs(v);
  const body = abs >= 10_000 ? usd0.format(abs) : usd2.format(abs);
  const sign = v < 0 ? '−' : opts.sign && v > 0 ? '+' : '';
  return `${sign}$${body}`;
}

export function moneyCompact(v: number): string {
  return `$${compact.format(v)}`;
}

/** "1.2K", "35", "0.5" — for contract counts and volumes in tight cells. */
export function compactQty(v: number): string {
  return v < 1000 ? num1.format(v) : compact.format(v);
}

export function price(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v >= 1000 ? usd0.format(v) : usd2.format(v);
}

export function int(v: number): string {
  return usd0.format(v);
}

export function pct(v: number, digits = 1): string {
  return `${v.toFixed(digits)}%`;
}

export function signed(v: number, digits = 2): string {
  const s = digits === 1 ? num1.format(Math.abs(v)) : num2.format(Math.abs(v));
  return `${v < 0 ? '−' : v > 0 ? '+' : ''}${s}`;
}

export function dte(days: number): string {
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

/** Greeks of very different magnitude in one narrow cell: gamma is tiny, vega/theta are not. */
export function greek(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  if (a < 0.001) return `${sign}${a.toExponential(1)}`;
  if (a < 1) return `${sign}${a.toFixed(4)}`;
  return `${sign}${a >= 100 ? a.toFixed(0) : a.toFixed(2)}`;
}
