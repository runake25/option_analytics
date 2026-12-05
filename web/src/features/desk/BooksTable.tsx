import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { money, signed } from '../../lib/format';
import { useNow } from '../../lib/useNow';
import { useShallow } from 'zustand/react/shallow';
import { MAX_BOOKS, useWorkspace } from '../../store/workspace';
import { RowMenu } from '../../ui/Menu';
import { Button, Dialog, Empty, Panel, Pill } from '../../ui/primitives';
import { PIN, cx, signTone } from '../../ui/util';
import type { BookStats } from './bookStats';
import { relTime } from './logic';
import { useChartSize, useScrollFade } from '../../ui/chart';
import { useCsvExport } from './useCsvExport';

/** Below this panel width the books stack as cards instead of a wide table. */
const TABLE_MIN = 720;

const TH = 'px-2 py-1 text-[11px] font-normal text-muted whitespace-nowrap';

function NameCell({ s, onOpen, editing, stop, wide }: { s: BookStats; onOpen: () => void; editing: boolean; stop: () => void; wide?: boolean }) {
  const rename = useWorkspace((w) => w.renameBook);
  const [v, setV] = useState(s.book.name);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) {
      setV(s.book.name);
      ref.current?.select();
    }
  }, [editing, s.book.name]);
  if (!editing)
    return (
      <button type="button" onClick={onOpen} className={cx('truncate text-left font-medium text-fg hover:text-accent hover:underline', wide ? 'min-w-0' : 'max-w-[200px]')}>
        {s.book.name}
      </button>
    );
  const done = () => {
    if (v.trim()) rename(s.book.id, v);
    stop();
  };
  return (
    <input
      ref={ref}
      aria-label="Book name"
      value={v}
      maxLength={80}
      onChange={(e) => setV(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done();
        if (e.key === 'Escape') stop();
      }}
      className={cx('h-6 min-w-0 rounded-[5px] border border-accent bg-bg px-1.5 text-[13px] outline-none', wide ? 'w-full' : 'w-40')}
    />
  );
}

/** Note input that keeps unsaved text while focused and saves on blur or Enter. */
function NoteCell({ id, name, note, wide }: { id: string; name: string; note: string; wide?: boolean }) {
  const setBookNote = useWorkspace((w) => w.setBookNote);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft !== note) setBookNote(id, draft);
    setDraft(null);
  };
  // Removing a focused input fires no blur (route change, the table switching to cards): save the draft on unmount too.
  const latest = useRef({ id, note, draft });
  useEffect(() => {
    latest.current = { id, note, draft };
  });
  useEffect(
    () => () => {
      const l = latest.current;
      if (l.draft !== null && l.draft !== l.note) useWorkspace.getState().setBookNote(l.id, l.draft);
    },
    [],
  );
  return (
    <input
      aria-label={`Note for ${name}`}
      value={draft ?? note}
      placeholder="Add a note"
      maxLength={2000}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      className={cx('h-6 rounded-[5px] border border-transparent bg-transparent px-1.5 text-[12px] text-muted placeholder:text-faint hover:border-line focus:border-accent focus:text-fg focus:outline-none', wide ? 'w-full border-line' : 'w-44')}
    />
  );
}

/** Open stays a visible button (it is the main thing to do with a book); everything else lives in one ⋯ menu. */
function BookActions({ s, onOpen, onRename, onDuplicate, onExport, onDelete, className }: { s: BookStats; onOpen: () => void; onRename: () => void; onDuplicate: () => void; onExport: () => void; onDelete: () => void; className?: string }) {
  return (
    <span className={cx('flex items-center gap-1', className ?? 'justify-end')}>
      <Button size="sm" onClick={onOpen}>
        Open
      </Button>
      <RowMenu
        label={`More actions for ${s.book.name}`}
        items={[
          { label: 'Rename', onSelect: onRename },
          { label: 'Duplicate', hint: 'A copy with the same legs and entry prices', onSelect: onDuplicate },
          { label: 'Download CSV', hint: s.legs ? `This book only, one row per leg (${s.legs})` : 'No legs to export yet', onSelect: onExport, disabled: !s.legs },
          { label: 'Delete', onSelect: onDelete, danger: true },
        ]}
      />
    </span>
  );
}

const netCostText = (s: BookStats) => (s.netCost >= 0 ? `Debit ${money(s.netCost)}` : `Credit ${money(-s.netCost)}`);

function Mini({ label, children, tone }: { label: string; children: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={cx('num truncate text-[13px]', tone)}>{children}</div>
    </div>
  );
}

/** One book as a stacked card, for panels too narrow for the full table. */
function BookCard({ s, active, now, editing, onOpen, onRename, onStopRename, onDuplicate, onExport, onDelete }: { s: BookStats; active: boolean; now: number; editing: boolean; onOpen: () => void; onRename: () => void; onStopRename: () => void; onDuplicate: () => void; onExport: () => void; onDelete: () => void }) {
  const has = s.legs > 0 && s.underlying !== null && s.missing < s.legs;
  return (
    <li className={cx('flex flex-col gap-2 border-b border-line/60 px-3 py-2.5', active && 'bg-raised/40')}>
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <NameCell s={s} onOpen={onOpen} editing={editing} stop={onStopRename} wide />
          {active && <Pill tone="accent">Active</Pill>}
        </span>
        <span className={cx('num shrink-0 text-[14px] font-medium', has ? signTone(s.pnl) : 'text-muted')}>{has ? money(s.pnl, { sign: true }) : s.legs > 0 && !s.ready ? 'pricing…' : '—'}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
        <span>{s.underlying ?? 'No underlying'}</span>
        <span aria-hidden>·</span>
        <span>
          {s.legs} {s.legs === 1 ? 'leg' : 'legs'}
        </span>
        {s.missing > 0 && <span className="text-warn">{s.missing} not priced</span>}
        <span aria-hidden>·</span>
        <span>Updated {relTime(s.book.updatedAt, now)}</span>
      </div>
      {has && (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 min-[420px]:grid-cols-4">
          <Mini label="Net cost">{netCostText(s)}</Mini>
          <Mini label="Delta">{signed(s.greeks.delta)}</Mini>
          <Mini label="Vega">{money(s.greeks.vega, { sign: true })}</Mini>
          <Mini label="Theta">{money(s.greeks.theta, { sign: true })}</Mini>
        </div>
      )}
      <NoteCell key={s.book.id} id={s.book.id} name={s.book.name} note={s.book.note ?? ''} wide />
      <BookActions s={s} onOpen={onOpen} onRename={onRename} onDuplicate={onDuplicate} onExport={onExport} onDelete={onDelete} className="justify-start" />
    </li>
  );
}

export function BooksTable({ stats }: { stats: BookStats[] }) {
  const { activeBookId, setActiveBook, createBook, duplicateBook, deleteBook } = useWorkspace(
    useShallow((w) => ({
      activeBookId: w.activeBookId,
      setActiveBook: w.setActiveBook,
      createBook: w.createBook,
      duplicateBook: w.duplicateBook,
      deleteBook: w.deleteBook,
    })),
  );
  const nav = useNavigate();
  const now = useNow(5000);
  const [editing, setEditing] = useState<string | null>(null);
  const [del, setDel] = useState<BookStats | null>(null);
  const [wrap, { w: width }] = useChartSize<HTMLDivElement>();
  const scroller = useScrollFade<HTMLDivElement>();
  const csv = useCsvExport();
  const cards = width > 0 && width < TABLE_MIN;
  const open = (id: string) => {
    setActiveBook(id);
    nav('/builder');
  };
  return (
    <Panel
      title="Books"
      actions={
        <>
          <span className="text-[12px] text-muted max-sm:hidden">All simulated, stored in this browser</span>
          <Button size="sm" disabled={!stats.length} onClick={() => csv.summary(stats)} title="The books table as a spreadsheet: one row per book with net cost, P&L, Greeks and max profit and loss at expiry. Opens in Excel.">
            Download CSV
          </Button>
          <Button size="sm" variant="primary" onClick={() => {
            // At the limit createBook only shows a toast and returns the active book; stay on the desk.
            const atLimit = useWorkspace.getState().books.length >= MAX_BOOKS;
            const id = createBook();
            if (!atLimit) open(id);
          }}>
            New book
          </Button>
        </>
      }
    >
      {stats.length === 0 ? (
        <Empty title="No books" />
      ) : (
        <div ref={wrap} className="relative">
          {cards ? (
            <ul>
              {stats.map((s) => (
                <BookCard
                  key={s.book.id}
                  s={s}
                  active={s.book.id === activeBookId}
                  now={now}
                  editing={editing === s.book.id}
                  onOpen={() => open(s.book.id)}
                  onRename={() => setEditing(s.book.id)}
                  onStopRename={() => setEditing(null)}
                  onDuplicate={() => duplicateBook(s.book.id)}
                  onExport={() => csv.positions([s.book])}
                  onDelete={() => setDel(s)}
                />
              ))}
            </ul>
          ) : (
          <div ref={scroller} className="od-fade-r overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse whitespace-nowrap text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={cx(PIN, TH, 'bg-panel text-left')}>Name</th>
                <th className={cx(TH, 'text-left')}>Underlying</th>
                <th className={cx(TH, 'text-right')}>Legs</th>
                <th className={cx(TH, 'text-right')}>Net cost</th>
                <th className={cx(TH, 'text-right')}>P&L since entry</th>
                <th className={cx(TH, 'text-right')}>Delta</th>
                <th className={cx(TH, 'text-right')}>Vega</th>
                <th className={cx(TH, 'text-right')}>Theta</th>
                <th className={cx(TH, 'text-right')}>Updated</th>
                <th className={cx(TH, 'text-left')}>Note</th>
                <th className={cx(TH, 'text-right')}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => {
                const active = s.book.id === activeBookId;
                const has = s.legs > 0 && s.underlying !== null && s.missing < s.legs;
                return (
                  <tr key={s.book.id} className={cx('border-b border-line/60 hover:bg-[color-mix(in_srgb,var(--raised)_50%,var(--panel))]', active ? 'bg-[color-mix(in_srgb,var(--raised)_40%,var(--panel))]' : 'bg-panel')}>
                    <td className={cx(PIN, 'bg-inherit px-2 py-1')}>
                      <span className="flex items-center gap-1.5">
                        <NameCell s={s} onOpen={() => open(s.book.id)} editing={editing === s.book.id} stop={() => setEditing(null)} />
                        {active && <Pill tone="accent">Active</Pill>}
                      </span>
                    </td>
                    <td className="px-2 py-1 text-muted">{s.underlying ?? '—'}</td>
                    <td className="num px-2 py-1 text-right">
                      {s.legs}
                      {s.missing > 0 && <span className="ml-1.5 font-sans text-[11px] text-warn">({s.missing} not priced)</span>}
                    </td>
                    <td className="num px-2 py-1 text-right">{has ? (s.netCost >= 0 ? `Debit ${money(s.netCost)}` : `Credit ${money(-s.netCost)}`) : '—'}</td>
                    <td className={cx('num px-2 py-1 text-right', has ? signTone(s.pnl) : 'text-muted')}>{has ? money(s.pnl, { sign: true }) : s.legs > 0 && !s.ready ? 'pricing…' : '—'}</td>
                    <td className="num px-2 py-1 text-right">{has ? signed(s.greeks.delta) : '—'}</td>
                    <td className="num px-2 py-1 text-right">{has ? money(s.greeks.vega, { sign: true }) : '—'}</td>
                    <td className="num px-2 py-1 text-right">{has ? money(s.greeks.theta, { sign: true }) : '—'}</td>
                    <td className="px-2 py-1 text-right text-[12px] text-muted">{relTime(s.book.updatedAt, now)}</td>
                    <td className="px-2 py-1">
                      <NoteCell key={s.book.id} id={s.book.id} name={s.book.name} note={s.book.note ?? ''} />
                    </td>
                    <td className="px-2 py-1">
                      <BookActions
                        s={s}
                        onOpen={() => open(s.book.id)}
                        onRename={() => setEditing(s.book.id)}
                        onDuplicate={() => duplicateBook(s.book.id)}
                        onExport={() => csv.positions([s.book])}
                        onDelete={() => setDel(s)}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          )}
        </div>
      )}
      <Dialog open={!!del} onClose={() => setDel(null)} title={`Delete ${del?.book.name ?? ''}?`}>
        <p className="mb-3 text-[13px] text-muted">This removes the book and its {del?.legs ?? 0} legs from this browser. It cannot be undone.</p>
        <div className="flex justify-end gap-2">
          <Button onClick={() => setDel(null)}>Cancel</Button>
          <Button variant="danger" onClick={() => { if (del) deleteBook(del.book.id); setDel(null); }}>Delete book</Button>
        </div>
      </Dialog>
    </Panel>
  );
}
