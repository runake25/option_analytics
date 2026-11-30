import { useMemo } from 'react';
import { useActiveBookSummary } from '../../data/hooks';
import { analyze } from '../../position/model';
import { firstExpiryMs, DAY_MS } from './logic';

/** Live valuation of the active book plus the expiry-payoff analysis (max profit/loss, breakevens, PoP). */
export function useBuilder() {
  const s = useActiveBookSummary();
  const analysis = useMemo(() => analyze(s.active, s.spot, s.linear), [s.active, s.spot, s.linear]);
  // With only the underlying in the book there is no expiry: value a week out so the chart still has a horizon.
  const horizon = useMemo(() => (s.active.length ? firstExpiryMs(s.active) : Date.now() + 7 * DAY_MS), [s.active]);
  const maxDays = Math.max(0, Math.floor((horizon - Date.now()) / DAY_MS));
  return { ...s, analysis, horizon, maxDays };
}
