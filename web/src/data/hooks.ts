import { useMemo } from 'react';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import type { OptionData } from '../types';
import { summarizeExpiries, type ExpirySummary, type Underlying } from '../lib/options';
import { analyze, valueBook, type BookSummary } from '../position/model';
import { useActiveBook, useWorkspace } from '../store/workspace';

/** Live feed: options, index prices, connection status, freshness. */
export const useLive = useWebSocketContext;

const optionMaps = new WeakMap<OptionData[], Map<string, OptionData>>();
const expiryTables = new WeakMap<OptionData[], Map<Underlying, ExpirySummary[]>>();

/** instrument_name -> option, built once per option list and shared by every caller. */
export function useOptionMap(): Map<string, OptionData> {
  const { options } = useLive();
  let map = optionMaps.get(options);
  if (!map) {
    map = new Map(options.map((o) => [o.instrument_name, o]));
    optionMaps.set(options, map);
  }
  return map;
}

export function useSpot(u: Underlying): number {
  return useLive().indexPrices[u] ?? 0;
}

export function useExpiries(u: Underlying): ExpirySummary[] {
  const { options } = useLive();
  let byUnderlying = expiryTables.get(options);
  if (!byUnderlying) {
    byUnderlying = new Map();
    expiryTables.set(options, byUnderlying);
  }
  let summary = byUnderlying.get(u);
  if (!summary) {
    summary = summarizeExpiries(options, u);
    byUnderlying.set(u, summary);
  }
  return summary;
}

/** ATM IV of the listed expiry closest to `days` (default 30d), for headline stats. */
export function useAtmIv(u: Underlying, days = 30): number | null {
  const expiries = useExpiries(u);
  if (!expiries.length) return null;
  const best = expiries.reduce((a, e) => (Math.abs(e.days - days) < Math.abs(a.days - days) ? e : a));
  return best.atmIv > 0 ? best.atmIv : null;
}

/** Live valuation of the active book's legs. */
export function useActiveBookSummary(): BookSummary {
  const book = useActiveBook();
  const mode = useWorkspace((s) => s.prefs.priceMode);
  const fallback = useWorkspace((s) => s.prefs.underlying);
  const byName = useOptionMap();
  const { indexPrices } = useLive();
  return useMemo(() => valueBook(book.legs, byName, { ...indexPrices }, mode, fallback), [book.legs, byName, mode, fallback, indexPrices]);
}

export { analyze };
