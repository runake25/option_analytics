import type { OptionData } from '../types';
import { parseExpiry } from './expiry';

export type Underlying = 'BTC' | 'ETH';

/** Deribit's minimum order size, in contracts. */
export const MIN_QTY: Record<string, number> = { BTC: 0.1, ETH: 1 };

// ---------- Quotes ----------

/** Bid in USD, or null when the book has no bid. */
export function bidUsd(o: OptionData): number | null {
  return o.bid_price > 0 ? o.bid_price * o.underlying_price : null;
}

/** Ask in USD, or null when the book has no ask. */
export function askUsd(o: OptionData): number | null {
  return o.ask_price > 0 ? o.ask_price * o.underlying_price : null;
}

export function midUsd(o: OptionData): number | null {
  const b = bidUsd(o);
  const a = askUsd(o);
  return b !== null && a !== null ? (a + b) / 2 : null;
}

/** Bid/ask width as a fraction of mid. */
export function spreadPct(o: OptionData): number | null {
  const b = bidUsd(o);
  const a = askUsd(o);
  if (b === null || a === null) return null;
  const mid = (a + b) / 2;
  return mid > 0 ? (a - b) / mid : null;
}

/** Where Deribit's mark sits relative to the book mid, in basis points. */
export function markVsMidBps(o: OptionData): number | null {
  const mid = midUsd(o);
  return mid ? ((o.mark_price_usd - mid) / mid) * 10_000 : null;
}

export function hasQuotes(o: OptionData): boolean {
  return o.bid_price > 0 || o.ask_price > 0;
}

/**
 * Liquidity score used for ranking, all in USD so no term swamps another: 24h premium
 * traded (Deribit's volume_usd) plus open-interest notional (contracts x underlying price). A two-sided book
 * lifts the score by 25% plus a $1,000 floor so it still separates contracts with no
 * volume or open interest.
 */
export function liquidityScore(o: OptionData): number {
  const twoSided = o.bid_price > 0 && o.ask_price > 0;
  const base = (o.volume_usd ?? 0) + (o.open_interest ?? 0) * (o.underlying_price ?? 0);
  return twoSided ? base * 1.25 + 1000 : base;
}

/** Two of Deribit's 0.0001-coin ticks: the lowest asks a dealer leaves resting in the far wings. */
const FLOOR_ASK = 0.0002 + 1e-12;

/**
 * A quote with no bid and either no ask or one within two ticks of the minimum has no market price: its mark is the
 * venue's floor value. On BTC the far wings then all print the same mark IV (91.87% on every 30NOV26 call from 64,000
 * up, on 30 Nov 2026), which reads as a capped number, not a market.
 */
export function isFloorQuote(o: OptionData): boolean {
  return !(o.bid_price > 0) && (!(o.ask_price > 0) || o.ask_price <= FLOOR_ASK);
}

/** The mark IV worth printing or plotting: null when it is missing or the quote is a floor quote. */
export function shownIv(o: OptionData): number | null {
  return o.mark_iv > 0 && !isFloorQuote(o) ? o.mark_iv : null;
}

// ---------- Display units ----------

/** Premiums are shown in USD or in the underlying coin Deribit quotes in. */
export type Unit = 'usd' | 'coin';

/** Bid, ask or mark in the chosen unit; null when the book side is empty. */
export function quoteValue(o: OptionData, kind: 'bid' | 'ask' | 'mark', unit: Unit): number | null {
  if (kind === 'mark') return unit === 'usd' ? o.mark_price_usd : o.mark_price;
  const coinPrice = kind === 'bid' ? o.bid_price : o.ask_price;
  if (!(coinPrice > 0)) return null;
  return unit === 'usd' ? coinPrice * o.underlying_price : coinPrice;
}

/** Lowest and highest strike present for an underlying, or null when there is none. */
export function strikeRange(options: OptionData[], underlying: string): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const o of options) {
    if (o.underlying !== underlying) continue;
    if (o.strike < min) min = o.strike;
    if (o.strike > max) max = o.strike;
  }
  return min <= max ? { min, max } : null;
}

/**
 * When a search asks for a strike outside everything tracked for the queried underlying
 * (or for every underlying when none is named), returns the range that is tracked.
 */
export function strikeOutsideCoverage(
  options: OptionData[],
  q: ParsedQuery,
): { underlying: string; min: number; max: number } | null {
  if (!q.strike) return null;
  const unders = q.underlying ? [q.underlying] : ['BTC', 'ETH'];
  let first: { underlying: string; min: number; max: number } | null = null;
  for (const u of unders) {
    const r = strikeRange(options, u);
    if (!r) continue;
    if (q.strike >= r.min && q.strike <= r.max) return null;
    first ??= { underlying: u, ...r };
  }
  return first;
}

// ---------- Expiries ----------

const expiryCache = new Map<string, number>();
export function expiryTime(code: string): number {
  let t = expiryCache.get(code);
  if (t === undefined) {
    t = parseExpiry(code)?.getTime() ?? 0;
    expiryCache.set(code, t);
  }
  return t;
}

export interface ExpirySummary {
  code: string;
  time: number;
  days: number;
  forward: number;
  volumeUsd: number;
  openInterest: number;
  atmIv: number;
  count: number;
}

/**
 * The expiry's forward: the median of its rows' underlying_price, so it does not depend on row order or on one stray
 * row. The vol slice fits against the same median.
 */
export function expiryForward(list: readonly OptionData[]): number {
  const px = list.map((o) => o.underlying_price).filter((v) => v > 0).sort((a, b) => a - b);
  if (!px.length) return list[0].underlying_price;
  const m = px.length >> 1;
  return px.length % 2 ? px[m] : (px[m - 1] + px[m]) / 2;
}

/** One entry per expiry for an underlying, sorted by date. */
export function summarizeExpiries(options: OptionData[], underlying: Underlying): ExpirySummary[] {
  const by = new Map<string, OptionData[]>();
  for (const o of options) {
    if (o.underlying !== underlying) continue;
    const list = by.get(o.expiration);
    if (list) list.push(o);
    else by.set(o.expiration, [o]);
  }
  const out: ExpirySummary[] = [];
  for (const [code, list] of by) {
    const forward = expiryForward(list);
    let best = list[0];
    let volumeUsd = 0;
    let openInterest = 0;
    for (const o of list) {
      volumeUsd += o.volume_usd ?? 0;
      openInterest += o.open_interest ?? 0;
      if (Math.abs(o.strike - forward) < Math.abs(best.strike - forward)) best = o;
    }
    out.push({
      code,
      time: expiryTime(code),
      days: Math.max(0, list[0].days_to_expiry),
      forward,
      volumeUsd,
      openInterest,
      atmIv: best.mark_iv,
      count: list.length,
    });
  }
  return out.sort((a, b) => a.time - b.time);
}

/**
 * Deribit lists a new daily every day, so the nearest expiry usually has hours left: deep in-the-money rows at delta 1,
 * no open interest and wing IVs over 100%. The chain opens on the first expiry at least this many days out instead,
 * which is also where the Bates fit starts (the backend's MODEL_MIN_DAYS), so the model column is filled.
 */
export const FRONT_MIN_DAYS = 7;

/** The expiry the chain opens on: the first one at least FRONT_MIN_DAYS out, else the last listed. */
export function frontExpiry(expiries: ExpirySummary[], now = Date.now()): string | null {
  return (expiries.find((e) => e.time - now >= FRONT_MIN_DAYS * 86_400_000) ?? expiries[expiries.length - 1])?.code ?? null;
}

/** Most traded expiry at least a day away: the liquid default for strategy templates and the guide's live examples. */
export function defaultExpiry(expiries: ExpirySummary[]): string | null {
  const candidates = expiries.filter((e) => e.days >= 1);
  const pool = candidates.length ? candidates : expiries;
  if (!pool.length) return null;
  return pool.reduce((best, e) => (e.volumeUsd > best.volumeUsd ? e : best)).code;
}

export interface ChainRow {
  strike: number;
  call?: OptionData;
  put?: OptionData;
}

/** Strike ladder for one expiry, ascending. */
export function buildChain(options: OptionData[], underlying: Underlying, expiry: string): ChainRow[] {
  const rows = new Map<number, ChainRow>();
  for (const o of options) {
    if (o.underlying !== underlying || o.expiration !== expiry) continue;
    const row = rows.get(o.strike) ?? { strike: o.strike };
    if (o.option_type === 'call') row.call = o;
    else row.put = o;
    rows.set(o.strike, row);
  }
  return [...rows.values()].sort((a, b) => a.strike - b.strike);
}

// ---------- Smart search ----------

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = [
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'SEPT', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
];

export interface ParsedQuery {
  underlying?: Underlying;
  type?: 'call' | 'put';
  strike?: number;
  /** Prefix of a Deribit expiry code, e.g. "DEC", "25DEC", "25DEC26". */
  expiry?: string;
  moneyness?: 'ATM' | 'ITM' | 'OTM';
  /** Leftover terms matched against the instrument name. */
  text: string[];
}

/**
 * Understands queries like "btc 70k call dec", "eth 2000 p 28nov", "atm puts".
 * Every recognised token narrows the search; anything else is a name substring.
 */
export function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { text: [] };
  // "70,000" is one strike, so drop thousands separators before splitting on whitespace and stray commas.
  const flat = q.trim().toUpperCase().replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  for (const raw of flat.split(/[\s,]+/).filter(Boolean)) {
    const tok = raw.replace(/^\$/, '');
    if (tok === 'BTC' || tok === 'ETH') out.underlying = tok;
    else if (['C', 'CALL', 'CALLS'].includes(tok)) out.type = 'call';
    else if (['P', 'PUT', 'PUTS'].includes(tok)) out.type = 'put';
    else if (['ATM', 'ITM', 'OTM'].includes(tok)) out.moneyness = tok as ParsedQuery['moneyness'];
    else if (/^\d+(\.\d+)?K$/.test(tok)) out.strike = parseFloat(tok) * 1000;
    else if (/^\d{3,}$/.test(tok)) out.strike = Number(tok);
    else if (/^(\d{1,2})?[A-Z]{3}(\d{2})?$/.test(tok) && MONTHS.includes(tok.replace(/\d/g, ''))) out.expiry = tok;
    else if (MONTH_NAMES.includes(tok)) out.expiry = tok.slice(0, 3);
    else out.text.push(tok);
  }
  return out;
}

function moneynessOf(o: OptionData): 'ATM' | 'ITM' | 'OTM' {
  const m = o.strike / o.underlying_price;
  if (Math.abs(m - 1) <= 0.03) return 'ATM';
  return (o.option_type === 'call' ? m < 1 : m > 1) ? 'ITM' : 'OTM';
}

function expiryMatches(code: string, want: string): boolean {
  // "DEC" matches any December expiry, "DEC26" that month and year; "25DEC" and "25DEC26" match from the start.
  if (/^[A-Z]{3}$/.test(want)) return code.slice(-5, -2) === want;
  if (/^[A-Z]{3}\d{2}$/.test(want)) return code.slice(-5) === want;
  return code.startsWith(want);
}

/** Filters and ranks options for a query: exact strike first, then most liquid. */
export function searchOptions(options: OptionData[], q: ParsedQuery): OptionData[] {
  const scored: { o: OptionData; dist: number; liq: number }[] = [];
  for (const o of options) {
    if (q.underlying && o.underlying !== q.underlying) continue;
    if (q.type && o.option_type !== q.type) continue;
    if (q.expiry && !expiryMatches(o.expiration, q.expiry)) continue;
    if (q.moneyness && moneynessOf(o) !== q.moneyness) continue;
    if (q.text.length && !q.text.every((t) => o.instrument_name.includes(t))) continue;
    let dist = 0;
    if (q.strike) {
      dist = Math.abs(o.strike - q.strike) / q.strike;
      if (dist > 0.1) continue;
    }
    scored.push({ o, dist, liq: liquidityScore(o) });
  }
  // The exact strike ranks first; the rest bucket by distance (2% steps) and rank by liquidity within a bucket.
  const rank = (dist: number) => (dist === 0 ? 0 : 1 + Math.round(dist * 50));
  scored.sort((a, b) => rank(a.dist) - rank(b.dist) || b.liq - a.liq);
  return scored.map((s) => s.o);
}

export function describeQuery(q: ParsedQuery): string[] {
  const chips: string[] = [];
  if (q.underlying) chips.push(q.underlying);
  if (q.type) chips.push(q.type === 'call' ? 'Calls' : 'Puts');
  if (q.strike) chips.push(`Strike ≈ ${q.strike.toLocaleString('en-US')}`);
  if (q.expiry) chips.push(`Expiry ${q.expiry}`);
  if (q.moneyness) chips.push(q.moneyness);
  for (const t of q.text) chips.push(`“${t}”`);
  return chips;
}
