import { useCallback, useMemo } from 'react';
import { useLive, useOptionMap } from '../../data/hooks';
import { MIME_CSV } from '../../lib/csv';
import { useWorkspace, type Book } from '../../store/workspace';
import { download } from '../vol/logic';
import type { BookStats } from './bookStats';
import { booksCsv, positionsCsv, slug, type PriceContext } from './exportCsv';
import { today } from './logic';

/** Live quotes, index prices and the "price legs at" preference: everything a leg is valued with. */
export function usePriceContext(): PriceContext {
  const byName = useOptionMap();
  const { indexPrices } = useLive();
  const mode = useWorkspace((s) => s.prefs.priceMode);
  return useMemo(() => ({ byName, mode, index: indexPrices as unknown as Record<string, number> }), [byName, mode, indexPrices]);
}

/** Download handlers for the spreadsheet exports, valued with the live feed at click time. */
export function useCsvExport() {
  const ctx = usePriceContext();
  const positions = useCallback(
    (books: Book[]) => {
      const name = books.length === 1 ? `${slug(books[0].name)}-positions` : 'options-desk-positions';
      download(`${name}-${today()}.csv`, positionsCsv(books, ctx), MIME_CSV);
    },
    [ctx],
  );
  const summary = useCallback((stats: BookStats[]) => download(`options-desk-books-${today()}.csv`, booksCsv(stats, ctx), MIME_CSV), [ctx]);
  return { positions, summary };
}
