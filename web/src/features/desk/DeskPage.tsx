import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Empty, Panel } from '../../ui/primitives';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { BooksTable } from './BooksTable';
import { PortfolioRisk } from './PortfolioRisk';
import { PositionsTable } from './PositionsTable';
import { useBookStats } from './bookStats';

/**
 * Every book at once, as a view of the Builder (it used to be its own Desk page): the books on top, full width. Below
 * them the positions with the combined risk beside them as a side column (stacked below lg); that row takes the rest
 * of the screen so both panels share a bottom edge. Preferences and backup live on the Settings page.
 */
export function AllBooks({ bar }: { bar: ReactNode }) {
  useDocumentTitle('All books · Builder');
  const stats = useBookStats();
  const books = useMemo(() => stats.map((s) => s.book), [stats]);
  const hasLegs = books.some((b) => b.legs.length > 0);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {bar}
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        <div className="flex min-h-full flex-col gap-1.5">
          <BooksTable stats={stats} />
          {hasLegs ? (
            <div className="grid flex-1 grid-cols-1 gap-1.5 lg:grid-cols-[minmax(0,1fr)_var(--side-w)]">
              <PositionsTable books={books} />
              <PortfolioRisk stats={stats} />
            </div>
          ) : (
            // Nothing to list or add up yet: one panel with the next step, not two empty ones.
            <Panel title="Positions and risk" className="flex-1">
              <Empty title="No positions yet">
                Positions you add from a contract show up here, with the risk of all your books added up.
                <Link to="/" className="mt-2 block font-medium text-accent hover:underline">
                  Pick a contract in Markets →
                </Link>
              </Empty>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
