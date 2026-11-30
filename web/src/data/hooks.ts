import { useMemo } from 'react';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import type { OptionData } from '../types';
import { expiryTime, summarizeExpiries, type ExpirySummary, type Underlying } from '../lib/options';
import { analyze, isLinearInstrument, linearPnlSinceEntry, netEntryCost, netGreeks, priceLegs, priceLinear, toLinear, totalFees, legPnlSinceEntry, type Linear, type PricedLeg, type PricedLinear } from '../position/model';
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

export interface BookSummary {
  priced: PricedLeg[];
  /** Legs on the book's main underlying (the payoff can't mix BTC and ETH). */
  active: PricedLeg[];
  /** Underlying / perpetual legs on the main underlying, priced at the index. */
  perps: PricedLinear[];
  /** The same in valuation form, for payoff, scenarios and greeks. */
  linear: Linear[];
  underlying: Underlying;
  spot: number;
  /**
   * False until the first quotes have arrived (page load, or a reload while the feed reconnects). Until then no leg can
   * be priced, which says nothing about the legs: show "pricing", never a P&L of zero or "expired".
   */
  ready: boolean;
  /** Option legs not in the live set once quotes are in: `expired` of them are past expiry, the rest out of coverage. */
  missing: number;
  expired: number;
  netCost: number;
  fees: number;
  pnl: number;
  greeks: ReturnType<typeof netGreeks>;
}

/** Live valuation of the active book's legs. */
export function useActiveBookSummary(): BookSummary {
  const book = useActiveBook();
  const mode = useWorkspace((s) => s.prefs.priceMode);
  const fallback = useWorkspace((s) => s.prefs.underlying);
  const byName = useOptionMap();
  const { indexPrices } = useLive();
  const ready = byName.size > 0;
  return useMemo(() => {
    const priced = priceLegs(book.legs, byName, mode);
    const allPerps = priceLinear(book.legs, { ...indexPrices });
    const underlying = ((priced[0]?.o.underlying ?? allPerps[0]?.underlying) as Underlying | undefined) ?? fallback;
    const active = priced.filter((l) => l.o.underlying === underlying);
    const perps = allPerps.filter((l) => l.underlying === underlying);
    const linear = perps.map(toLinear);
    const spot = indexPrices[underlying] || active[0]?.o.underlying_price || 0;
    const optionLegs = book.legs.filter((l) => !isLinearInstrument(l.instrument));
    const unpriced = ready ? optionLegs.filter((l) => !byName.has(l.instrument)) : [];
    return {
      ready,
      priced,
      active,
      perps,
      linear,
      underlying,
      spot,
      // Only option legs can drop out of the tracked chain; an underlying leg waits for the index.
      missing: unpriced.length,
      expired: unpriced.filter((l) => isPastExpiry(l.instrument)).length,
      netCost: netEntryCost(active),
      fees: totalFees(active) + perps.reduce((s, l) => s + l.fee, 0),
      pnl: active.reduce((s, l) => s + legPnlSinceEntry(l), 0) + perps.reduce((s, l) => s + linearPnlSinceEntry(l), 0),
      greeks: netGreeks(active, spot, linear),
    };
  }, [book.legs, byName, mode, fallback, indexPrices, ready]);
}

/** True when a Deribit option name ("BTC-27MAR26-60000-C") is past its 08:00 UTC expiry. */
export function isPastExpiry(instrument: string, now = Date.now()): boolean {
  const t = expiryTime(instrument.split('-')[1] ?? '');
  return t > 0 && t <= now;
}

export { analyze };
