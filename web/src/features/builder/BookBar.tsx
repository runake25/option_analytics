import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { useLive, useOptionMap } from '../../data/hooks';
import { money } from '../../lib/format';
import { useBookStats } from '../desk/bookStats';
import { useActiveBook, useWorkspace } from '../../store/workspace';
import { RowMenu } from '../../ui/Menu';
import { Button, Dialog, Pill, Popover, Segmented } from '../../ui/primitives';
import { cx, signTone } from '../../ui/util';
import { encodeSharedBookChecked, MAX_SHARED_LEGS } from './share';
import { StrategyPicker } from './StrategyPicker';

/** One book or all of them: the two views of the Builder, kept in the URL (?view=books). */
export function BuilderViews() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'books' ? 'books' : 'book';
  return (
    <Segmented
      size="sm"
      label="Builder view"
      value={view}
      onChange={(v) =>
        setParams(
          (p) => {
            const n = new URLSearchParams(p);
            if (v === 'books') n.set('view', 'books');
            else n.delete('view');
            return n;
          },
          { replace: true },
        )
      }
      options={[
        { value: 'book', label: 'This book', title: 'Payoff, risk, scenarios and hedges of the open book' },
        { value: 'books', label: 'All books', title: 'Every book with its P&L, every position, and the combined risk' },
      ]}
    />
  );
}

export function BookBar() {
  const book = useActiveBook();
  const { renameBook, setActiveBook, createBook, duplicateBook, deleteBook, repriceEntries, clearLegs } = useWorkspace(
    useShallow((s) => ({
      renameBook: s.renameBook,
      setActiveBook: s.setActiveBook,
      createBook: s.createBook,
      duplicateBook: s.duplicateBook,
      deleteBook: s.deleteBook,
      repriceEntries: s.repriceEntries,
      clearLegs: s.clearLegs,
    })),
  );
  const priceMode = useWorkspace((s) => s.prefs.priceMode);
  const stats = useBookStats();
  const byName = useOptionMap();
  const { indexPrices } = useLive();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [strategiesOpen, setStrategiesOpen] = useState(false);
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renaming) input.current?.select();
  }, [renaming]);

  const startRename = () => {
    setName(book.name);
    setRenaming(true);
  };
  const commit = () => {
    if (name.trim()) renameBook(book.id, name);
    setRenaming(false);
  };

  // An empty book has nothing to share, re-price or clear, and the page already shows the strategies: those controls wait for a first leg.
  const empty = book.legs.length === 0;
  const priceLabel = priceMode === 'market' ? 'Bid/Ask' : 'Mark';
  const priceTip =
    priceMode === 'market'
      ? 'Legs are priced at the ask when bought and the bid when sold. Change this in Settings: it also drives book P&L and CSV exports.'
      : 'Legs are valued at the exchange mark. Change this in Settings: it also drives book P&L and CSV exports.';
  const reprice = () => repriceEntries(byName, { ...indexPrices });

  const copyLink = async (toastIt = false) => {
    const { payload, truncated } = encodeSharedBookChecked(book.name, book.legs);
    const link = `${location.origin}/builder?share=${payload}`;
    let msg: string;
    try {
      await navigator.clipboard.writeText(link);
      msg = truncated ? `Copied first ${MAX_SHARED_LEGS} legs` : 'Copied';
    } catch {
      msg = 'Copy failed';
    }
    setCopied(msg);
    // The phone menu closes on pick, so it has no label to carry the result.
    if (toastIt) useWorkspace.setState({ toast: { id: Date.now(), text: msg, undo: false } });
    window.setTimeout(() => setCopied(null), truncated ? 3500 : 1800);
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-1.5">
      <BuilderViews />
      {renaming ? (
        <input
          ref={input}
          aria-label="Book name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setRenaming(false);
          }}
          className="h-7 w-48 rounded-[5px] border border-accent bg-bg px-2 text-[13px] outline-none"
        />
      ) : (
        // Explicit book switcher: which book is open, how big it is, and every other book one click away.
        <Popover
          label={`Book: ${book.name}, ${book.legs.length} ${book.legs.length === 1 ? 'leg' : 'legs'}. Switch book or create one`}
          trigger={
            <>
              <span className="text-[12px] text-muted max-sm:hidden">Book</span>
              <span className="max-w-[16ch] truncate font-semibold max-sm:max-w-[12ch]">{book.name}</span>
              <span className="num text-[11px] text-muted">
                {book.legs.length} {book.legs.length === 1 ? 'leg' : 'legs'}
              </span>
              <svg width={10} height={10} viewBox="0 0 10 10" aria-hidden className="text-muted">
                <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </>
          }
          panelClassName="w-[320px] p-1"
        >
          {(close) => (
            <div className="flex flex-col">
              <p className="px-2 pt-1 pb-0.5 text-[11px] font-medium tracking-wide text-faint uppercase">Books in this browser</p>
              <ul className="max-h-[300px] overflow-auto">
                {stats.map((s) => (
                  <li key={s.book.id}>
                    <button
                      type="button"
                      aria-current={s.book.id === book.id}
                      onClick={() => {
                        setActiveBook(s.book.id);
                        close();
                      }}
                      className={cx('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-raised', s.book.id === book.id && 'bg-raised')}
                    >
                      <span className="min-w-0 flex-1 truncate">{s.book.name}</span>
                      <span className="text-[11px] text-muted">
                        {s.legs} {s.legs === 1 ? 'leg' : 'legs'}
                      </span>
                      <span className={cx('num w-20 text-right text-[12px]', signTone(s.pnl))}>{s.legs ? money(s.pnl, { sign: true }) : '—'}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-1 flex flex-wrap gap-1 border-t border-line pt-1.5">
                <Button size="sm" onClick={() => { duplicateBook(book.id); close(); }}>Duplicate</Button>
                <Button size="sm" onClick={() => { close(); startRename(); }}>Rename</Button>
                <Button size="sm" variant="danger" onClick={() => { close(); setConfirmDelete(true); }}>Delete</Button>
              </div>
            </div>
          )}
        </Popover>
      )}
      {!renaming && (
        <Button size="sm" variant="ghost" className="max-sm:hidden" onClick={() => createBook()} title="Start an empty book; the current one is kept">
          + New book
        </Button>
      )}
      <Pill tone="accent" title="Nothing here is sent to an exchange." className="max-sm:hidden">Simulated</Pill>
      {!empty && (
        <Button size="sm" variant="ghost" className="max-sm:hidden" onClick={() => copyLink()} aria-live="polite" title="Copy a link that opens this book in another browser">
          {copied ?? 'Copy link'}
        </Button>
      )}
      <span className="ml-auto" />
      {!empty && (
        <>
          <Link to="/settings#pricing" className="inline-flex h-7 items-center rounded-[5px] border border-line px-2 text-[12px] text-muted hover:border-line-strong hover:text-fg max-sm:hidden" title={priceTip}>
            Priced at <span className="ml-1 font-medium text-fg">{priceLabel}</span>
          </Link>
          <Button className="max-sm:hidden" onClick={reprice} title="Set every leg's entry price to today's quote">
            Re-price at current quotes
          </Button>
          <Button className="max-sm:hidden" onClick={() => clearLegs()} title="Remove every leg from this book">
            Clear
          </Button>
          <span className="max-sm:hidden">
            <Popover label="Strategies" trigger="Strategies" align="end" panelClassName="w-[min(640px,calc(100vw-24px))]">
              {(close) => <StrategyPicker onDone={close} />}
            </Popover>
          </span>
        </>
      )}
      {/* On a phone the actions fold into one menu so the bar stays a single row. */}
      <RowMenu
        label="Book actions"
        className="sm:hidden coarse:h-9 coarse:w-9"
        items={[
          { label: 'Simulated', hint: 'Nothing here is sent to an exchange', onSelect: () => undefined, disabled: true },
          { label: 'New book', hint: 'Start an empty book; this one is kept', onSelect: () => createBook() },
          ...(empty
            ? []
            : [
                { label: 'Add a strategy', hint: 'Start from a ready-made combination', onSelect: () => setStrategiesOpen(true) },
                { label: 'Copy link', hint: 'Opens this book in another browser', onSelect: () => void copyLink(true) },
                { label: 'Re-price at current quotes', hint: "Set every leg's entry price to today's quote", onSelect: reprice },
                { label: `Priced at ${priceLabel}`, hint: 'Change this in Settings', onSelect: () => nav('/settings#pricing') },
                { label: 'Clear', hint: 'Remove every leg from this book', onSelect: () => clearLegs(), danger: true },
              ]),
        ]}
      />
      <Dialog open={strategiesOpen} onClose={() => setStrategiesOpen(false)} title="Strategies" className="max-h-[90dvh] w-[min(640px,calc(100vw-16px))]">
        <StrategyPicker onDone={() => setStrategiesOpen(false)} />
      </Dialog>
      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete ${book.name}?`}>
        <p className="mb-3 text-[13px] text-muted">This removes the book and its {book.legs.length} {book.legs.length === 1 ? 'leg' : 'legs'} from this browser. It cannot be undone.</p>
        <div className="flex justify-end gap-2">
          <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button variant="danger" onClick={() => { deleteBook(book.id); setConfirmDelete(false); }}>Delete book</Button>
        </div>
      </Dialog>
    </div>
  );
}
