import { useLayoutEffect, useRef, type RefObject } from 'react';
import { coin, compactQty, price, greek } from '../../lib/format';
import type { ChainColumn } from '../../store/workspace';
import type { OptionData } from '../../types';
import { volumeText } from './shared';

export interface ColumnDef {
  label: string;
  /** Minimum width in px. */
  width: number;
  help: string;
}

export const COLUMN_DEFS: Record<ChainColumn, ColumnDef> = {
  oi: { label: 'OI', width: 62, help: 'Open interest: contracts outstanding. The bar behind it is relative to the busiest strike in this expiry.' },
  vol: { label: '24h vol', width: 62, help: 'Traded notional in the last 24 hours, in USD. A dash means no trades reported.' },
  delta: { label: 'Delta', width: 52, help: 'Change in the option price for a $1 move in the underlying.' },
  gamma: { label: 'Gamma', width: 60, help: 'Change in delta for a $1 move in the underlying.' },
  vega: { label: 'Vega', width: 56, help: 'Change in the option price, in USD, for one volatility point.' },
  theta: { label: 'Theta', width: 56, help: 'Change in the option price, in USD, from one day passing.' },
  mark: { label: 'Mark', width: 70, help: "Deribit's fair-value price for the contract." },
  iv: { label: 'IV', width: 72, help: 'Mark implied volatility. Shading runs from the lowest to the highest IV in this expiry.' },
};

/** Text for a non-quote column. */
export function columnText(col: ChainColumn, o: OptionData, unit: 'usd' | 'coin'): { text: string; value: number } {
  switch (col) {
    case 'oi':
      return { text: compactQty(o.open_interest ?? 0), value: o.open_interest ?? 0 };
    case 'vol':
      return { text: volumeText(o.volume_usd), value: o.volume_usd ?? 0 };
    case 'delta':
      return { text: o.delta.toFixed(2).replace('-', '−'), value: o.delta };
    case 'gamma':
      return { text: greek(o.gamma), value: o.gamma };
    case 'vega':
      return { text: greek(o.vega), value: o.vega };
    case 'theta':
      return { text: greek(o.theta), value: o.theta };
    case 'mark':
      return unit === 'usd' ? { text: price(o.mark_price_usd), value: o.mark_price_usd } : { text: coin(o.mark_price), value: o.mark_price };
    case 'iv':
      return { text: o.mark_iv > 0 ? o.mark_iv.toFixed(1) : '—', value: o.mark_iv };
  }
}

export type CellKey = ChainColumn | 'bid' | 'ask';

/** Left-to-right cell order of one half. Mirrored halves put bid/ask next to the strike. */
export function halfOrder(kind: 'call' | 'put', cols: ChainColumn[], single: boolean): CellKey[] {
  if (single) return ['bid', 'ask', ...cols];
  return kind === 'call' ? [...cols, 'bid', 'ask'] : ['bid', 'ask', ...[...cols].reverse()];
}

export function cellWidth(k: CellKey): number {
  return k === 'bid' || k === 'ask' ? 72 : COLUMN_DEFS[k].width;
}

export function templateFor(order: CellKey[]): string {
  return order.map((k) => `minmax(${cellWidth(k)}px,1fr)`).join(' ');
}

/**
 * Pulses a cell when the text it shows changed since the previous render, in the direction the
 * number moved. Mount and underlying changes never pulse.
 */
export function usePulse(ref: RefObject<HTMLElement | null>, text: string, value: number) {
  const prev = useRef<{ text: string; value: number } | null>(null);
  useLayoutEffect(() => {
    const p = prev.current;
    prev.current = { text, value };
    const el = ref.current;
    if (!p || !el || p.text === text || !p.value || !value) return;
    el.classList.remove('tick-up', 'tick-down');
    void el.offsetWidth;
    el.classList.add(value > p.value ? 'tick-up' : 'tick-down');
  });
}

function cellsWidth(order: CellKey[]): number {
  return order.reduce((s, k) => s + cellWidth(k), 0);
}

/** Narrowest the ladder can be drawn with these columns, both sides plus the strike. */
export function chainMinWidth(columns: ChainColumn[], side: 'both' | 'call' | 'put'): number {
  const single = side !== 'both';
  const strikeW = single ? 92 : 108;
  if (single) return cellsWidth(halfOrder(side === 'put' ? 'put' : 'call', columns, true)) + strikeW;
  return cellsWidth(halfOrder('call', columns, false)) + cellsWidth(halfOrder('put', columns, false)) + strikeW;
}

/**
 * Scroll the ladder (and only the ladder) so a strike row is fully visible below the sticky header. Element
 * scrollIntoView would also scroll the clipped panels around the chain, pushing the header out of sight.
 */
export function revealChainRow(strike: number) {
  const row = document.getElementById(`chain-row-${strike}`);
  const box = row?.closest<HTMLElement>('[data-chain-scroller]');
  if (!row || !box) return;
  const head = box.querySelector<HTMLElement>('[data-chain-head]')?.offsetHeight ?? 0;
  const top = row.offsetTop;
  if (top < box.scrollTop + head) box.scrollTop = top - head;
  else if (top + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + row.offsetHeight - box.clientHeight;
}
