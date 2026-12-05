import { bookPnlAt, chartRange, legName, payoffSeries, scenarioMatrix, type PayoffSeries } from '../../web/src/features/builder/logic';
import { decodeSharedBook, encodeSharedBook } from '../../web/src/features/builder/share';
import { expiryTime, isFloorQuote, MIN_QTY, type ChainRow, type Underlying } from '../../web/src/lib/options';
import {
  analyze,
  isLinearInstrument,
  LINEAR_STEP,
  normalizeLegQty,
  perpInstrument,
  stampEntries,
  valueBook,
  type Analysis,
  type BookSummary,
  type Leg,
  type PriceMode,
} from '../../web/src/position/model';
import type { OptionData } from '../../web/src/types';
import { belowProb, isDensitySlice } from '../../web/src/vol/density';
import { fail, type Failure, type LegError } from './contract';
import { findExpiry, type ExpiryMarket, type Snapshot, type UnderlyingMarket } from './market';

export const MAX_LEGS = 8;
export const MAX_SIZE = 100;
export const MAX_NAME = 40;

export type OptionLegSpec = { side: 'long' | 'short'; type: 'call' | 'put'; expiry: string; size: number } & ({ strike: number } | { delta: number });

export type LegSpec = OptionLegSpec | { side: 'long' | 'short'; type: 'underlying'; size: number };

export interface BookSpec {
  underlying: Underlying;
  legs: readonly LegSpec[];
  pricing: PriceMode;
  name?: string;
}

const resolved = Symbol('resolved');

export interface Book {
  readonly [resolved]: true;
  readonly name: string;
  readonly mode: PriceMode;
  readonly legs: readonly Leg[];
  readonly market: UnderlyingMarket;
  readonly deltaTargets: ReadonlyMap<string, number>;
}

export function cleanName(raw: string): string {
  const plain = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s\-_/.,()+:&']/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...plain].slice(0, MAX_NAME).join('').trim();
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

function checkSize(size: number, step: number): { ok: number } | { valid: number[] } {
  const n = size / step;
  if (Math.abs(n - Math.round(n)) < 1e-6 && Math.round(n) >= 1) return { ok: round6(Math.round(n) * step) };
  const near = [Math.floor(n), Math.ceil(n)].filter((k) => k >= 1 && k * step <= MAX_SIZE);
  return { valid: [...new Set((near.length ? near : [1]).map((k) => round6(k * step)))] };
}

const nearestStrikes = (rows: readonly ChainRow[], strike: number, n = 10): number[] =>
  rows
    .map((r) => r.strike)
    .sort((a, b) => Math.abs(a - strike) - Math.abs(b - strike))
    .slice(0, n)
    .sort((a, b) => a - b);

function nearestDelta(rows: readonly ChainRow[], type: 'call' | 'put', target: number): OptionData | null {
  let best: OptionData | null = null;
  for (const r of rows) {
    const o = type === 'call' ? r.call : r.put;
    if (o && !isFloorQuote(o) && (!best || Math.abs(o.delta - target) < Math.abs(best.delta - target))) best = o;
  }
  return best;
}

function optionAt(market: UnderlyingMarket, other: UnderlyingMarket, e: ExpiryMarket, spec: OptionLegSpec, at: string): OptionData | Failure {
  const code = e.summary.code;
  if ('delta' in spec) {
    return nearestDelta(e.rows, spec.type, spec.delta) ?? fail('no_quotes', `${at}: no ${market.underlying} ${code} ${spec.type} has a market quote to match a delta against.`);
  }
  const row = e.rows.find((r) => r.strike === spec.strike);
  if (!row) {
    const elsewhere = other.options.some((o) => o.strike === spec.strike) ? `; that strike is listed on ${other.underlying}: price each underlying in its own call` : '';
    return fail('unknown_strike', `${at}: no ${spec.strike} strike is listed for ${market.underlying} ${code}${elsewhere}.`, nearestStrikes(e.rows, spec.strike));
  }
  const o = spec.type === 'call' ? row.call : row.put;
  if (o) return o;
  const withType = e.rows.filter((r) => (spec.type === 'call' ? r.call : r.put));
  return fail('no_such_option', `${at}: ${market.underlying} ${code} ${spec.strike} is listed without a ${spec.type}.`, nearestStrikes(withType, spec.strike));
}

function resolveLeg(market: UnderlyingMarket, other: UnderlyingMarket, spec: LegSpec, at: string, now: number): Leg | Failure {
  const side = spec.side === 'long' ? 1 : -1;
  if (spec.type === 'underlying') {
    const size = checkSize(spec.size, LINEAR_STEP);
    if ('valid' in size) return fail('invalid_size', `${at}: the underlying trades in steps of ${LINEAR_STEP} coins.`, size.valid);
    return { instrument: perpInstrument(market.underlying), side, qty: size.ok, entryPrice: market.index, entryAt: now };
  }
  const e = findExpiry(market, spec.expiry);
  if ('ok' in e) return fail(e.error.code, `${at}: ${e.error.message}`, e.error.valid);
  const o = optionAt(market, other, e, spec, at);
  if ('ok' in o) return o;
  const step = MIN_QTY[market.underlying];
  const size = checkSize(spec.size, step);
  if ('valid' in size) return fail('invalid_size', `${at}: ${market.underlying} options trade in steps of ${step} contracts.`, size.valid);
  return { instrument: o.instrument_name, side, qty: normalizeLegQty(o.instrument_name, size.ok) };
}

export function resolveBook(snap: Snapshot, spec: BookSpec, now: number): Book | Failure {
  const market = snap.markets[spec.underlying];
  const other = snap.markets[spec.underlying === 'BTC' ? 'ETH' : 'BTC'];
  const accepted: Array<{ n: number; leg: Leg }> = [];
  const deltaTargets = new Map<string, number>();
  const errors: LegError[] = [];
  for (const [i, legSpec] of spec.legs.entries()) {
    const n = i + 1;
    const leg = resolveLeg(market, other, legSpec, `leg ${n}`, now);
    if ('ok' in leg) {
      errors.push({ leg: n, ...leg.error });
      continue;
    }
    const twin = accepted.find((a) => a.leg.instrument === leg.instrument);
    if (twin) {
      errors.push({ leg: n, ...fail('duplicate_leg', `leg ${n}: ${leg.instrument} is already leg ${twin.n}; give it one leg with the net size.`).error });
      continue;
    }
    accepted.push({ n, leg });
    if ('delta' in legSpec) deltaTargets.set(leg.instrument, legSpec.delta);
  }
  if (errors.length) {
    const { code, message, valid } = errors[0];
    return { ok: false, error: { code, message, ...(valid && { valid }), ...(errors.length > 1 && { legs: errors }) } };
  }
  const legs = accepted.map((a) => a.leg);
  if (legs.every((l) => isLinearInstrument(l.instrument))) {
    return fail('no_option_legs', 'A book needs at least one option leg: the underlying alone has no expiry to measure at.');
  }
  return {
    [resolved]: true,
    name: cleanName(spec.name ?? '') || `${market.underlying} strategy`,
    mode: spec.pricing,
    legs: stampEntries(legs, market.byName, spec.pricing, now),
    market,
    deltaTargets,
  };
}

/**
 * The inverse of builderLink: a Builder URL (any origin, `?share=` payload), a `share=...` query string or the bare
 * payload, back to its name and legs. The decoder is the site's own, so a link the site accepts is accepted here.
 */
export function parseBuilderLink(input: string): { name: string; legs: Leg[] } | Failure {
  const text = input.trim();
  let payload = text;
  if (URL.canParse(text)) payload = new URL(text).searchParams.get('share') ?? '';
  else if (/^\??([^=&]*&)*share=/.test(text)) payload = new URLSearchParams(text.replace(/^\?/, '')).get('share') ?? '';
  const book = decodeSharedBook(payload);
  if (!book) return fail('invalid_link', 'Not a Builder share link: expected https://optiondashboard.site/builder?share=... as the Builder or price_strategy gives it.');
  return book;
}

/** A Book from legs that already exist (a decoded link): each option must still be in the live chain. */
export function bookFromLegs(snap: Snapshot, name: string, legs: readonly Leg[], mode: PriceMode): Book | Failure {
  const underlyings = new Set(legs.map((l) => l.instrument.slice(0, 3)));
  if (underlyings.size > 1) return fail('mixed_underlyings', 'The link holds BTC and ETH legs; the payoff cannot mix them. Open each underlying as its own book.');
  const underlying: Underlying = underlyings.has('ETH') ? 'ETH' : 'BTC';
  const market = snap.markets[underlying];
  const gone = legs.filter((l) => !isLinearInstrument(l.instrument) && !market.byName.has(l.instrument)).map((l) => l.instrument);
  if (gone.length) return fail('unknown_instrument', `Not in the live ${underlying} chain (expired, or not listed): ${gone.join(', ')}.`, gone);
  if (legs.every((l) => isLinearInstrument(l.instrument))) return fail('no_option_legs', 'A book needs at least one option leg: the underlying alone has no expiry to measure at.');
  return { [resolved]: true, name: cleanName(name) || `${underlying} strategy`, mode, legs, market, deltaTargets: new Map() };
}

export interface BookReport {
  value: BookSummary;
  analysis: Analysis;
  pop: { prob: number | null; method: 'svi' | 'flat_lognormal' };
  measuredAt: string;
  payoff: PayoffSeries;
  /** The curve the chart draws: a finer grid that also holds every strike and breakeven in range, so kinks are exact. */
  chart: PayoffSeries;
  scenario: number[][];
}

export function reportBook(book: Book, now: number, points: number): BookReport {
  const m = book.market;
  const value = valueBook(book.legs, m.byName, { [m.underlying]: m.index }, book.mode, m.underlying, now);
  const analysis = analyze(value.active, value.spot, value.linear, now);
  const first = value.active.find((l) => expiryTime(l.o.expiration) === analysis?.horizon);
  if (!analysis || !first) throw new Error('a resolved book has a priced option leg');
  const [lo, hi] = chartRange(value.spot, value.active, analysis.breakevens);
  const slice = m.byExpiry.get(first.o.expiration)?.slice();
  const skewed = slice && isDensitySlice(slice) ? analyze(value.active, value.spot, value.linear, now, (S) => belowProb(slice, S)) : null;
  const inRange = (x: number) => x > lo && x < hi;
  const xs = [
    ...new Set([...Array.from({ length: 161 }, (_, i) => lo + ((hi - lo) * i) / 160), ...value.active.map((l) => l.o.strike).filter(inRange), ...analysis.breakevens.filter(inRange)]),
  ].sort((a, b) => a - b);
  const at = (S: number, t: number) => bookPnlAt(value.active, S, { spot: value.spot, at: t, ivShift: 0 }, value.linear);
  return {
    value,
    analysis,
    pop: skewed ? { prob: skewed.pop, method: 'svi' } : { prob: analysis.pop, method: 'flat_lognormal' },
    measuredAt: first.o.expiration,
    payoff: payoffSeries(value.active, value.linear, value.spot, now, analysis.horizon, 0, lo, hi, points - 1),
    chart: { xs, expiry: xs.map((S) => at(S, analysis.horizon)), today: xs.map((S) => at(S, now)) },
    scenario: scenarioMatrix(value.active, value.spot, now, value.linear),
  };
}

export function builderLink(book: Book, site: URL): string {
  const url = new URL('/builder', site);
  url.searchParams.set('share', encodeSharedBook(book.name, [...book.legs]));
  return url.href;
}

export const describeLegs = (book: Book): string => book.legs.map(legName).join(', ');
