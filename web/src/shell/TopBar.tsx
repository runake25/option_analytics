import { Link, useLocation } from 'react-router-dom';
import { useActiveBookSummary, useLive } from '../data/hooks';
import { STALE_AFTER_S, statusText, statusTone } from '../lib/connection';
import { useNow } from '../lib/useNow';
import { money } from '../lib/format';
import { useUi } from '../store/ui';
import { useActiveBook, useWorkspace } from '../store/workspace';
import { BrandMark, IconMoon, IconSearch, IconSun } from '../ui/icons';
import { modShortcut } from '../ui/platform';
import { HIT_40 } from '../ui/primitives';
import { cx, signTone } from '../ui/util';

const usd = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/**
 * Which underlying every page is on, with its Deribit index price, labelled once on the same line. The chain shows
 * each expiry's forward and its basis to this index.
 */
function UnderlyingSwitch() {
  const underlying = useWorkspace((s) => s.prefs.underlying);
  const setPref = useWorkspace((s) => s.setPref);
  const { indexPrices } = useLive();
  return (
    <div role="group" aria-label="Underlying, with its Deribit index price" className="flex items-center gap-1">
      {(['BTC', 'ETH'] as const).map((u, i) => {
        const on = underlying === u;
        return (
          <button
            key={u}
            type="button"
            aria-pressed={on}
            title={`Switch to ${u} (key ${i + 1}). ${u} index price on Deribit.`}
            onClick={() => setPref('underlying', u)}
            className={cx('flex h-8 items-center gap-2 rounded-md border px-2.5', HIT_40, on ? 'border-line-strong bg-raised text-fg' : 'border-transparent text-muted hover:text-fg')}
          >
            <span className="text-[13px] font-semibold">{u}</span>
            <span className={cx('num text-[14px]', on && 'font-medium')}>{indexPrices[u] > 0 ? usd.format(indexPrices[u]) : '—'}</span>
          </button>
        );
      })}
      <span className="ml-1 text-[12px] text-muted max-md:hidden">Deribit index</span>
    </div>
  );
}

/** Connection status for phones, where the status bar is hidden. */
function StatusDot() {
  const { status, updatedAt, options } = useLive();
  const now = useNow();
  const stale = updatedAt ? (now - updatedAt) / 1000 > STALE_AFTER_S : false;
  const tone = statusTone(status, stale);
  const label = `${statusText(status, options.length > 0)}${stale ? ', data is stale' : ''}`;
  return (
    <span role="status" title={label} className="grid size-8 place-items-center md:hidden">
      <span className={cx('size-2 rounded-full', tone)} aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/**
 * The active book, once it has a leg: its size and P&L, linking to the Builder. Until then there is nothing to show,
 * so nothing is shown. Until the first quotes arrive it says so instead of showing a P&L of zero.
 */
function BookChip() {
  const book = useActiveBook();
  const s = useActiveBookSummary();
  const here = useLocation().pathname.startsWith('/builder');
  const n = book.legs.length;
  if (!n || here) return null;
  return (
    <Link
      to="/builder"
      className="flex h-8 items-center gap-2.5 rounded-md border border-line px-2.5 text-[12px] hover:border-line-strong max-md:hidden"
      title={`Open ${book.name} (${n} simulated leg${n === 1 ? '' : 's'}) in the Builder. Nothing is ever sent to Deribit.`}
    >
      <span className="rounded-[3px] bg-accent/15 px-1 text-[10px] font-semibold tracking-[0.06em] text-accent uppercase">Sim</span>
      <span className="max-w-[18ch] truncate text-muted">
        {book.name} · {n} leg{n === 1 ? '' : 's'}
      </span>
      {s.ready ? <span className={cx('num text-[13px]', signTone(s.pnl))}>{money(s.pnl, { sign: true })}</span> : <span className="text-muted">pricing…</span>}
    </Link>
  );
}

export function TopBar() {
  const setPalette = useUi((s) => s.setPalette);
  const theme = useWorkspace((s) => s.prefs.theme);
  const setPref = useWorkspace((s) => s.setPref);
  const icon = cx('grid size-8 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg', HIT_40);
  return (
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-line bg-panel px-3">
      <Link to="/" className={cx('flex items-center gap-2', HIT_40)} aria-label="Options Desk home">
        <BrandMark />
        <span className="text-[14px] font-semibold tracking-tight max-lg:hidden">Options Desk</span>
      </Link>
      <UnderlyingSwitch />
      <div className="ml-auto flex items-center gap-1">
        <StatusDot />
        <BookChip />
        <button type="button" onClick={() => setPalette(true)} className={icon} aria-label="Search contracts or run a command" title={`Search contracts (${modShortcut('K')})`}>
          <IconSearch />
        </button>
        <button type="button" onClick={() => setPref('theme', theme === 'dark' ? 'light' : 'dark')} className={icon} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}>
          {theme === 'dark' ? <IconSun /> : <IconMoon />}
        </button>
      </div>
    </header>
  );
}
