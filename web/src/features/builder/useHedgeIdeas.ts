import { useCallback, useMemo } from 'react';
import { useLive, useOptionMap } from '../../data/hooks';
import { recommendHedges } from '../../hedge/hedges';
import type { Recommendation } from '../../hedge/types';
import { useModelDelta } from '../../hedge/useModelDelta';
import { useThrottled } from '../../lib/useThrottled';
import { combineLegs, isLinearInstrument, normalizeLegQty, perpInstrument, PERP_FEE_RATE, priceLegs, stampEntries, type Leg, type Linear, type PricedLeg } from '../../position/model';
import { useActiveBook, usePrefs, useWorkspace } from '../../store/workspace';
import { humanizeTickers } from './logic';

/** Most ideas listed. The guide (features/guide/MethodsSections.tsx) quotes this number. */
export const MAX_IDEAS = 5;

/** A ranked hedge plus its legs priced exactly as "Add to book" would enter them. */
export interface HedgeIdea {
  rec: Recommendation;
  /** The hedge's option legs as priced legs: entry at the live ask/bid (or mark), with fees. */
  legs: PricedLeg[];
  /** Its underlying / perpetual leg, opened at the current index with the perp taker fee. */
  linear: Linear[];
  /** Perpetual leg in coins (positive = long), 0 when none. */
  perp: number;
  /** True when every option leg is in the live chain and the idea has at least one leg. */
  canAdd: boolean;
}

/** Ranked hedge ideas for the active book (options plus any underlying held), recomputed at most every 5 seconds. */
export function useHedgeIdeas(spot: number, underlying: string): { ideas: HedgeIdea[]; add: (rec: Recommendation) => void } {
  const book = useActiveBook();
  const mode = usePrefs().priceMode;
  const { options } = useLive();
  const byName = useOptionMap();
  const slow = useThrottled(options, 5000);
  const slowSpot = useThrottled(spot, 5000);
  const replaceLegs = useWorkspace((s) => s.replaceLegs);
  const modelDelta = useModelDelta(underlying, true);

  const recs = useMemo(() => {
    const mine = book.legs.filter((l) => l.instrument.startsWith(underlying + '-'));
    const legs = mine.filter((l) => !isLinearInstrument(l.instrument));
    // The underlying leg is linear exposure the hedges must account for (a covered call is not short delta).
    const perpQty = mine.filter((l) => isLinearInstrument(l.instrument)).reduce((s, l) => s + l.side * l.qty, 0);
    if (!legs.length || !(slowSpot > 0)) return [];
    try {
      return recommendHedges({ legs, perpQty }, slow, slowSpot, { underlying, modelDelta }).slice(0, MAX_IDEAS);
    } catch {
      return [];
    }
  }, [book.legs, slow, slowSpot, underlying, modelDelta]);

  const ideas = useMemo(
    () =>
      recs.map((rec): HedgeIdea => {
        const opt = rec.legs.flatMap((l) => (l.kind === 'option' ? [l.leg] : []));
        const perp = rec.legs.reduce((s, l) => s + (l.kind === 'perp' ? l.qty : 0), 0);
        return {
          // Titles and notes name contracts the way the rest of the app does ("65,000 Put 20 Nov").
          rec: { ...rec, title: humanizeTickers(rec.title), rationale: humanizeTickers(rec.rationale), warnings: rec.warnings.map(humanizeTickers) },
          legs: priceLegs(stampEntries(opt, byName, mode), byName, mode),
          linear: perp && spot > 0 ? [{ qty: perp, basis: spot, fee: PERP_FEE_RATE * spot * Math.abs(perp) }] : [],
          perp,
          canAdd: opt.every((l) => byName.has(l.instrument)) && (opt.length > 0 || perp !== 0),
        };
      }),
    [recs, byName, mode, spot],
  );

  const add = useCallback(
    (rec: Recommendation) => {
      let next: Leg[] = [...book.legs];
      const merge = (incoming: Leg) => {
        const cur = next.find((l) => l.instrument === incoming.instrument);
        const merged = combineLegs(cur, incoming);
        next = cur ? next.map((l) => (l === cur ? merged : l)).filter((l): l is Leg => l !== null) : [...next, incoming];
      };
      for (const hl of rec.legs) {
        if (hl.kind === 'option') merge(stampEntries([hl.leg], byName, mode)[0]);
        else if (Math.abs(hl.qty) > 1e-9 && spot > 0) {
          const instrument = perpInstrument(underlying);
          merge({ instrument, side: hl.qty > 0 ? 1 : -1, qty: normalizeLegQty(instrument, Math.abs(hl.qty)), entryPrice: spot, entryAt: Date.now() });
        }
      }
      replaceLegs(next, `Added hedge: ${rec.title}`);
    },
    [book.legs, byName, mode, replaceLegs, spot, underlying],
  );

  return { ideas, add };
}
