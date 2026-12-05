import { Link } from 'react-router-dom';
import { useLive } from '../data/hooks';
import { STALE_AFTER_S, statusText, statusTone } from '../lib/connection';
import { BOOK_STALE_S, useBookAge } from '../lib/useBookAge';
import { useNow } from '../lib/useNow';
import { useUi } from '../store/ui';
import { Kbd } from '../ui/primitives';
import { cx } from '../ui/util';

function ago(s: number | null): string {
  if (s === null) return '—';
  if (s < 2) return 'now';
  if (s < 90) return `${s}s`;
  return `${Math.round(s / 60)}m`;
}

/**
 * Feed health at a glance: where the data comes from, whether it is live, and how old the latest update and the latest bid or ask change are.
 * Model diagnostics live on the Volatility and System pages, next to the expiries they describe.
 */
export function StatusBar() {
  const { status, updatedAt, gaps, options } = useLive();
  const now = useNow();
  const bookAge = useBookAge();
  const setShortcuts = useUi((s) => s.setShortcuts);
  const age = updatedAt ? Math.max(0, Math.round((now - updatedAt) / 1000)) : null;
  const stale = age !== null && age > STALE_AFTER_S;
  const tone = statusTone(status, stale);
  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 overflow-hidden border-t border-line bg-panel px-3 text-[12px] text-muted max-md:hidden">
      <span className="flex items-center gap-1.5 text-fg">
        <span className={cx('size-2 rounded-full', tone)} aria-hidden="true" />
        <span role="status">
          Deribit · {statusText(status, options.length > 0)}
        </span>
      </span>
      <span title="Time since the last update from the live stream reached this tab. Marks, IV, quotes and sizes arrive together.">
        Marks <span className="num text-fg">{ago(age)}</span>
      </span>
      <span title="Time since any contract's bid or ask last changed on the live stream">
        Bid/ask <span className={cx('num', bookAge !== null && bookAge > BOOK_STALE_S ? 'text-warn' : 'text-fg')}>{ago(bookAge)}</span>
      </span>
      {gaps > 0 && (
        <span title="Missed updates on the socket that were recovered with a fresh snapshot">
          Resynced <span className="num text-fg">{gaps}</span>×
        </span>
      )}
      <span className="ml-auto">Simulated positions only · no orders are ever sent · not investment advice</span>
      <Link to="/system" className="hover:text-fg">
        System
      </Link>
      <button type="button" onClick={() => setShortcuts(true)} className="flex items-center gap-1 hover:text-fg">
        Shortcuts <Kbd>?</Kbd>
      </button>
    </footer>
  );
}
