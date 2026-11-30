import type { OptionData } from '../../types';
import type { Book } from '../../store/workspace';
import type { BookStats } from './bookStats';
import { parseExpiry } from '../../lib/expiry';
import { isoDate, isoDateTime, toCsv, type CsvColumn } from '../../lib/csv';
import { analyze, isLinearInstrument, linearPnlSinceEntry, legPnlSinceEntry, priceLegs, priceLinear, toLinear, type Leg, type PriceMode } from '../../position/model';

/*
 * Spreadsheet exports of the desk: one row per leg (positions) or one row per book (summary).
 * Values are the ones the Desk shows: live quotes from the feed, priced with the user's
 * "price legs at" preference. A value the feed cannot supply right now is an empty cell, never 0.
 * Position greeks are for the whole leg (side x quantity), in the units the UI uses.
 */

export interface PriceContext {
  byName: Map<string, OptionData>;
  mode: PriceMode;
  /** Live index price per underlying (BTC, ETH). */
  index: Record<string, number>;
}

/** What a leg is, for the export. New leg kinds get their own case; anything unknown is treated as a listed option. */
export type LegKind = 'option' | 'underlying';
export const legKind = (leg: Leg): LegKind => (isLinearInstrument(leg.instrument) ? 'underlying' : 'option');

export interface PositionRow {
  bookId: string;
  book: string;
  instrument: string;
  underlying: string;
  /** ISO date (YYYY-MM-DD); empty for the underlying. */
  expiry: string;
  strike: number | null;
  type: 'call' | 'put' | 'underlying';
  side: 'long' | 'short';
  qty: number;
  entry: number | null;
  mark: number | null;
  close: number | null;
  pnl: number | null;
  iv: number | null;
  delta: number | null;
  deltaUsd: number | null;
  gamma1pct: number | null;
  vega: number | null;
  theta: number | null;
  enteredAt: number | null;
  note: string;
}

const finite = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const sideText = (side: number): 'long' | 'short' => (side === 1 ? 'long' : 'short');

function optionRow(book: Book, leg: Leg, ctx: PriceContext): PositionRow {
  const [u = '', exp = '', strike = '', cp = ''] = leg.instrument.split('-');
  const base: PositionRow = {
    bookId: book.id,
    book: book.name,
    instrument: leg.instrument,
    underlying: u,
    expiry: isoDate(parseExpiry(exp)?.getTime()),
    strike: finite(Number(strike)),
    type: cp === 'P' ? 'put' : 'call',
    side: sideText(leg.side),
    qty: leg.qty,
    entry: finite(leg.entryPrice),
    mark: null,
    close: null,
    pnl: null,
    iv: null,
    delta: null,
    deltaUsd: null,
    gamma1pct: null,
    vega: null,
    theta: null,
    enteredAt: finite(leg.entryAt),
    note: book.note ?? '',
  };
  const p = priceLegs([leg], ctx.byName, ctx.mode)[0];
  if (!p) return base; // expired or no longer in the live set: identity and entry only
  const o = p.o;
  const k = leg.side * leg.qty;
  const spot = ctx.index[u] || o.underlying_price;
  return {
    ...base,
    entry: finite(p.basis),
    mark: finite(o.mark_price_usd),
    close: finite(p.exit),
    pnl: finite(legPnlSinceEntry(p)),
    iv: o.mark_iv > 0 ? o.mark_iv : null,
    delta: finite(k * o.delta),
    deltaUsd: spot > 0 ? finite(k * o.delta * spot) : null,
    gamma1pct: spot > 0 ? finite((k * o.gamma * spot * spot) / 100) : null,
    vega: finite(k * o.vega),
    theta: finite(k * o.theta),
  };
}

function underlyingRow(book: Book, leg: Leg, ctx: PriceContext): PositionRow {
  const u = leg.instrument.split('-')[0];
  const p = priceLinear([leg], ctx.index)[0];
  const k = leg.side * leg.qty;
  return {
    bookId: book.id,
    book: book.name,
    instrument: leg.instrument,
    underlying: u,
    expiry: '',
    strike: null,
    type: 'underlying',
    side: sideText(leg.side),
    qty: leg.qty,
    entry: finite(p ? p.basis : leg.entryPrice),
    mark: p ? p.price : null,
    close: p ? p.price : null,
    pnl: p ? finite(linearPnlSinceEntry(p)) : null,
    iv: null,
    // The underlying is linear: 1 delta per coin and no gamma, vega or theta (true zeros, not missing data).
    delta: k,
    deltaUsd: p ? k * p.price : null,
    gamma1pct: 0,
    vega: 0,
    theta: 0,
    enteredAt: finite(leg.entryAt),
    note: book.note ?? '',
  };
}

export function positionRows(books: Book[], ctx: PriceContext): PositionRow[] {
  const rows: PositionRow[] = [];
  for (const book of books) {
    for (const leg of book.legs) {
      switch (legKind(leg)) {
        case 'underlying':
          rows.push(underlyingRow(book, leg, ctx));
          break;
        case 'option':
        default:
          rows.push(optionRow(book, leg, ctx));
      }
    }
  }
  return rows;
}

const USD = 2;

export const POSITION_COLUMNS: CsvColumn<PositionRow>[] = [
  { header: 'book', kind: 'text', value: (r) => r.book },
  { header: 'instrument', kind: 'text', value: (r) => r.instrument },
  { header: 'underlying', kind: 'text', value: (r) => r.underlying },
  { header: 'expiry', kind: 'date', value: (r) => r.expiry },
  { header: 'strike_usd', kind: 'number', decimals: USD, value: (r) => r.strike },
  { header: 'type', kind: 'text', value: (r) => r.type },
  { header: 'side', kind: 'text', value: (r) => r.side },
  { header: 'quantity', kind: 'number', decimals: 6, value: (r) => r.qty },
  { header: 'entry_price_usd', kind: 'number', decimals: 4, value: (r) => r.entry },
  { header: 'mark_price_usd', kind: 'number', decimals: 4, value: (r) => r.mark },
  { header: 'close_price_usd', kind: 'number', decimals: 4, value: (r) => r.close },
  { header: 'pnl_usd', kind: 'number', decimals: USD, value: (r) => r.pnl },
  { header: 'iv_pct', kind: 'number', decimals: 2, value: (r) => r.iv },
  { header: 'delta_coins', kind: 'number', decimals: 6, value: (r) => r.delta },
  { header: 'delta_usd', kind: 'number', decimals: USD, value: (r) => r.deltaUsd },
  { header: 'gamma_usd_per_1pct', kind: 'number', decimals: USD, value: (r) => r.gamma1pct },
  { header: 'vega_usd_per_vol_pt', kind: 'number', decimals: USD, value: (r) => r.vega },
  { header: 'theta_usd_per_day', kind: 'number', decimals: USD, value: (r) => r.theta },
  { header: 'entered_at_utc', kind: 'date', value: (r) => isoDateTime(r.enteredAt) },
  { header: 'note', kind: 'text', value: (r) => r.note },
];

/** Every leg of `books` (pass one book for a per-book file). */
export function positionsCsv(books: Book[], ctx: PriceContext): string {
  return toCsv(POSITION_COLUMNS, positionRows(books, ctx));
}

export interface BookRow {
  name: string;
  underlying: string;
  legs: number;
  unpriced: number;
  /** True when the book has priced legs, so its totals mean something. */
  has: boolean;
  netCost: number | null;
  pnl: number | null;
  delta: number | null;
  deltaUsd: number | null;
  gamma1pct: number | null;
  vega: number | null;
  theta: number | null;
  /** Number, Infinity (unlimited) or null (not computable). */
  maxProfit: number | null;
  maxLoss: number | null;
  spot: number | null;
  updatedAt: number;
  note: string;
}

/** Max profit / loss at the first expiry (net of estimated fees), only when every leg is priced. */
function extremes(s: BookStats, ctx: PriceContext): { maxProfit: number | null; maxLoss: number | null } {
  const none = { maxProfit: null, maxLoss: null };
  if (!s.underlying || s.missing > 0 || !(s.spot > 0)) return none;
  const legs = s.book.legs;
  const options = priceLegs(legs, ctx.byName, ctx.mode).filter((l) => l.o.underlying === s.underlying);
  const linear = priceLinear(legs, ctx.index)
    .filter((l) => l.underlying === s.underlying)
    .map(toLinear);
  const a = analyze(options, s.spot, linear);
  return a ? { maxProfit: a.maxProfit, maxLoss: a.maxLoss } : none;
}

export function bookRows(stats: BookStats[], ctx: PriceContext): BookRow[] {
  return stats.map((s) => {
    const has = s.legs > 0 && s.underlying !== null && s.missing < s.legs;
    const n = (v: number) => (has ? finite(v) : null);
    return {
      name: s.book.name,
      underlying: s.legs > 0 ? (s.underlying ?? '') : '',
      legs: s.legs,
      unpriced: s.missing,
      has,
      netCost: n(s.netCost),
      pnl: n(s.pnl),
      delta: n(s.greeks.delta),
      deltaUsd: n(s.greeks.deltaUsd),
      gamma1pct: has && s.spot > 0 ? finite((s.greeks.gamma * s.spot * s.spot) / 100) : null,
      vega: n(s.greeks.vega),
      theta: n(s.greeks.theta),
      ...(has ? extremes(s, ctx) : { maxProfit: null, maxLoss: null }),
      spot: has && s.spot > 0 ? s.spot : null,
      updatedAt: s.book.updatedAt,
      note: s.book.note ?? '',
    };
  });
}

/** Unbounded payoffs are written as the word "unlimited" so they are never mistaken for a number. */
const bound = (v: number | null) => (v === null ? null : Number.isFinite(v) ? v : 'unlimited');

export const BOOK_COLUMNS: CsvColumn<BookRow>[] = [
  { header: 'book', kind: 'text', value: (r) => r.name },
  { header: 'underlying', kind: 'text', value: (r) => r.underlying },
  { header: 'legs', kind: 'number', decimals: 0, value: (r) => r.legs },
  { header: 'legs_unpriced', kind: 'number', decimals: 0, value: (r) => r.unpriced },
  { header: 'net_cost_usd', kind: 'number', decimals: USD, value: (r) => r.netCost },
  { header: 'pnl_usd', kind: 'number', decimals: USD, value: (r) => r.pnl },
  { header: 'delta_coins', kind: 'number', decimals: 6, value: (r) => r.delta },
  { header: 'delta_usd', kind: 'number', decimals: USD, value: (r) => r.deltaUsd },
  { header: 'gamma_usd_per_1pct', kind: 'number', decimals: USD, value: (r) => r.gamma1pct },
  { header: 'vega_usd_per_vol_pt', kind: 'number', decimals: USD, value: (r) => r.vega },
  { header: 'theta_usd_per_day', kind: 'number', decimals: USD, value: (r) => r.theta },
  { header: 'max_profit_at_expiry_usd', kind: 'number', decimals: USD, value: (r) => bound(r.maxProfit) },
  { header: 'max_loss_at_expiry_usd', kind: 'number', decimals: USD, value: (r) => bound(r.maxLoss) },
  { header: 'spot_usd', kind: 'number', decimals: USD, value: (r) => r.spot },
  { header: 'updated_at_utc', kind: 'date', value: (r) => isoDateTime(r.updatedAt) },
  { header: 'note', kind: 'text', value: (r) => r.note },
];

export function booksCsv(stats: BookStats[], ctx: PriceContext): string {
  return toCsv(BOOK_COLUMNS, bookRows(stats, ctx));
}

/** File-name-safe slug of a book name ("Covered call #2" -> "covered-call-2"). */
export function slug(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'book'
  );
}
