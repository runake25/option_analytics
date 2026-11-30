import { expiryTime, markVsMidBps, spreadPct } from '../../../lib/options';
import type { OptionData } from '../../../types';
import { hasVolume } from '../shared';

/** Sorting and filtering for the Most active / watchlist scanner. Pure, so the table stays presentational. */

export type SortKey = 'contract' | 'bid' | 'ask' | 'spread' | 'mark' | 'iv' | 'delta' | 'vol' | 'oi';
export type SortDir = 'asc' | 'desc';
export interface SortState {
  key: SortKey;
  dir: SortDir;
}

export const DEFAULT_SORT: SortState = { key: 'vol', dir: 'desc' };

/** Direction a column sorts in on its first click. Spread and contract read best ascending. */
const FIRST_DIR: Record<SortKey, SortDir> = {
  contract: 'asc',
  bid: 'desc',
  ask: 'desc',
  spread: 'asc',
  mark: 'desc',
  iv: 'desc',
  delta: 'desc',
  vol: 'desc',
  oi: 'desc',
};

/** The sort after clicking `key`'s header: its first direction, then flipping. */
export function nextSort(s: SortState, key: SortKey): SortState {
  if (s.key !== key) return { key, dir: FIRST_DIR[key] };
  return { key, dir: s.dir === 'asc' ? 'desc' : 'asc' };
}

/** Sort value for one contract; null means missing and always sorts last. */
function valueOf(o: OptionData, s: SortState): number | null {
  switch (s.key) {
    case 'contract':
      return expiryTime(o.expiration) * 1e7 + o.strike;
    case 'bid':
      return o.bid_price > 0 ? o.bid_price * o.underlying_price : null;
    case 'ask':
      return o.ask_price > 0 ? o.ask_price * o.underlying_price : null;
    case 'spread':
      return spreadPct(o);
    case 'mark': {
      const b = markVsMidBps(o);
      return b === null ? null : Math.abs(b);
    }
    case 'iv':
      return o.mark_iv > 0 ? o.mark_iv : null;
    case 'delta':
      return Number.isFinite(o.delta) ? Math.abs(o.delta) : null;
    case 'vol':
      return hasVolume(o.volume_usd) ? o.volume_usd : null;
    case 'oi':
      return o.open_interest ?? null;
  }
}

export function sortOptions(items: OptionData[], s: SortState): OptionData[] {
  const keyed = items.map((o) => ({ o, v: valueOf(o, s), t: hasVolume(o.volume_usd) ? o.volume_usd : 0 }));
  const sign = s.dir === 'asc' ? 1 : -1;
  keyed.sort((a, b) => {
    if (a.v === null || b.v === null) return a.v === b.v ? b.t - a.t : a.v === null ? 1 : -1;
    return (a.v - b.v) * sign || b.t - a.t || (a.o.instrument_name < b.o.instrument_name ? -1 : 1);
  });
  return keyed.map((k) => k.o);
}

export type Side = 'both' | 'call' | 'put';
export interface Filters {
  side: Side;
  liquid: boolean;
  /** Minimum 24h volume in USD; 0 = any. */
  minVol: number;
  /**
   * One contract per strike: the out-of-the-money one (puts below the forward, calls at or above it). A call and a
   * put at the same strike share one IV on Deribit, so the pair is a single observation.
   */
  otm?: boolean;
}

export const NO_FILTERS: Filters = { side: 'both', liquid: false, minVol: 0 };
export const MIN_VOL_STEPS = [0, 10_000, 100_000, 1_000_000];
/** "Liquid": a bid and an ask, and a spread no wider than this share of mid. */
export const LIQUID_SPREAD = 0.1;

export const filtersActive = (f: Filters) => f.side !== 'both' || f.liquid || f.minVol > 0 || !!f.otm;

/** Out of the money against the expiry's forward (an option's underlying_price on Deribit). */
export function isOtm(o: Pick<OptionData, 'option_type' | 'strike' | 'underlying_price'>): boolean {
  return o.option_type === 'call' ? o.strike >= o.underlying_price : o.strike < o.underlying_price;
}

export function matches(o: OptionData, f: Filters): boolean {
  if (f.side !== 'both' && o.option_type !== f.side) return false;
  if (f.minVol > 0 && !(hasVolume(o.volume_usd) && o.volume_usd >= f.minVol)) return false;
  if (f.otm && !isOtm(o)) return false;
  if (f.liquid) {
    const sp = spreadPct(o);
    if (sp === null || sp > LIQUID_SPREAD) return false;
  }
  return true;
}
