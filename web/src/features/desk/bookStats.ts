import { useMemo } from 'react';
import { useLive, useOptionMap } from '../../data/hooks';
import type { Underlying } from '../../lib/options';
import { isLinearInstrument, legPnlSinceEntry, linearPnlSinceEntry, netEntryCost, netGreeks, priceLegs, priceLinear, toLinear, type Greeks, type PriceMode } from '../../position/model';
import type { OptionData } from '../../types';
import { useWorkspace, type Book } from '../../store/workspace';

export interface BookStats {
  book: Book;
  underlying: Underlying | null;
  spot: number;
  legs: number;
  /** Quotes have arrived. Before that nothing is priced and nothing is "missing" either. */
  ready: boolean;
  missing: number;
  netCost: number;
  pnl: number;
  greeks: Greeks;
}

const ZERO: Greeks = { delta: 0, deltaUsd: 0, gamma: 0, vega: 0, theta: 0 };

export function computeBookStats(book: Book, byName: Map<string, OptionData>, mode: PriceMode, index: Record<string, number>, fallback: Underlying): BookStats {
  const priced = priceLegs(book.legs, byName, mode);
  // Underlying / perpetual legs are valued at the index (position/model priceLinear).
  const perpsAll = priceLinear(book.legs, index);
  const optionLegs = book.legs.filter((l) => !isLinearInstrument(l.instrument)).length;
  const ready = byName.size > 0;
  if (!priced.length && !perpsAll.length) return { book, underlying: book.legs.length ? null : fallback, spot: 0, legs: book.legs.length, ready, missing: ready ? book.legs.length : 0, netCost: 0, pnl: 0, greeks: ZERO };
  const underlying = (priced[0]?.o.underlying ?? perpsAll[0].underlying) as Underlying;
  const active = priced.filter((l) => l.o.underlying === underlying);
  const perps = perpsAll.filter((l) => l.underlying === underlying);
  const spot = index[underlying] || active[0]?.o.underlying_price || 0;
  return {
    book,
    underlying,
    spot,
    legs: book.legs.length,
    ready,
    missing: ready ? optionLegs - priced.length : 0,
    netCost: netEntryCost(active),
    pnl: active.reduce((s, l) => s + legPnlSinceEntry(l), 0) + perps.reduce((s, l) => s + linearPnlSinceEntry(l), 0),
    greeks: netGreeks(active, spot, perps.map(toLinear)),
  };
}

/** Live numbers for every book (recomputed with the feed; cheap for tens of books). */
export function useBookStats(): BookStats[] {
  const books = useWorkspace((s) => s.books);
  const mode = useWorkspace((s) => s.prefs.priceMode);
  const fallback = useWorkspace((s) => s.prefs.underlying);
  const byName = useOptionMap();
  const { indexPrices } = useLive();
  return useMemo(() => books.map((b) => computeBookStats(b, byName, mode, indexPrices as unknown as Record<string, number>, fallback)), [books, byName, mode, indexPrices, fallback]);
}
