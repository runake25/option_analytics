import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { money, price, signed } from '../../lib/format';
import { legLabel } from '../../position/model';
import { useWorkspace, type Book } from '../../store/workspace';
import { Button, Empty, Panel } from '../../ui/primitives';
import { PIN, cx, signTone } from '../../ui/util';
import { useChartSize, useScrollFade } from '../../ui/chart';
import { positionRows, type PositionRow } from './exportCsv';
import { useCsvExport, usePriceContext } from './useCsvExport';

/** Below this panel width each leg is a compact two-line item instead of a table row. */
const TABLE_MIN = 640;
const TH = 'px-2 py-1 text-[11px] font-normal text-muted whitespace-nowrap';
const TD = 'num px-2 py-1 text-right';

const dash = <span className="text-faint">—</span>;
const qtyText = (r: PositionRow) => `${r.side === 'long' ? '+' : '−'}${+r.qty.toFixed(6)}`;
const tone = (r: PositionRow) => (r.type === 'call' ? 'text-call' : r.type === 'put' ? 'text-put' : 'text-fg');

function Contract({ r }: { r: PositionRow }) {
  if (r.type === 'underlying') return <span className={tone(r)}>{legLabel(r.instrument)}</span>;
  return (
    <Link to={`/option/${encodeURIComponent(r.instrument)}`} className={cx('hover:underline', tone(r))}>
      {r.underlying} {legLabel(r.instrument)}
    </Link>
  );
}

function BookLink({ r, onOpen }: { r: PositionRow; onOpen: (id: string) => void }) {
  return (
    <button type="button" onClick={() => onOpen(r.bookId)} className="max-w-full truncate text-left font-medium text-fg hover:text-accent hover:underline">
      {r.book}
    </button>
  );
}

/** Every leg of every book, valued live: the same rows the Positions CSV exports. */
export function PositionsTable({ books, className }: { books: Book[]; className?: string }) {
  const ctx = usePriceContext();
  const csv = useCsvExport();
  const setActiveBook = useWorkspace((s) => s.setActiveBook);
  const nav = useNavigate();
  const rows = useMemo(() => positionRows(books, ctx), [books, ctx]);
  const [wrap, { w: width }] = useChartSize<HTMLDivElement>();
  const scroller = useScrollFade<HTMLDivElement>();
  const cards = width > 0 && width < TABLE_MIN;
  const nBooks = books.filter((b) => b.legs.length).length;
  const open = (id: string) => {
    setActiveBook(id);
    nav('/builder');
  };

  return (
    <Panel
      title="Positions"
      className={className}
      actions={
        <>
          <span className="text-[12px] text-muted max-sm:hidden">
            {rows.length} {rows.length === 1 ? 'leg' : 'legs'} across {nBooks} {nBooks === 1 ? 'book' : 'books'}, USD per contract
          </span>
          <Button size="sm" disabled={!rows.length} onClick={() => csv.positions(books)} title="Every leg of every book as a spreadsheet, one row per leg. Opens in Excel.">
            Download CSV
          </Button>
        </>
      }
    >
      <div ref={wrap} className="relative">
        {rows.length === 0 ? (
          <Empty title="No positions" />
        ) : cards ? (
          <ul>
            {rows.map((r, i) => (
              <li key={`${r.bookId}:${r.instrument}`} className={cx('flex flex-col gap-0.5 px-3 py-1.5', i > 0 && rows[i - 1].bookId !== r.bookId ? 'border-t border-line' : 'border-t border-line/40 first:border-0')}>
                {(i === 0 || rows[i - 1].bookId !== r.bookId) && (
                  <div className="text-[12px]">
                    <BookLink r={r} onOpen={open} />
                  </div>
                )}
                <div className="flex items-baseline gap-2 text-[13px]">
                  <span className="num shrink-0 text-muted">{qtyText(r)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    <Contract r={r} />
                  </span>
                  <span className={cx('num shrink-0', r.pnl === null ? 'text-muted' : signTone(r.pnl))}>{r.pnl === null ? 'No quote' : money(r.pnl, { sign: true })}</span>
                </div>
                <div className="num flex flex-wrap gap-x-3 text-[11px] text-muted">
                  <span>Entry {price(r.entry, r.underlying)}</span>
                  <span>Mark {price(r.mark, r.underlying)}</span>
                  {r.iv !== null && <span>IV {r.iv.toFixed(1)}%</span>}
                  {r.delta !== null && <span>Δ {signed(r.delta)}</span>}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div ref={scroller} className="od-fade-r overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse whitespace-nowrap text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={cx(PIN, TH, 'bg-panel text-left')}>Book</th>
                <th className={cx(TH, 'text-left')}>Contract</th>
                <th className={cx(TH, 'text-right')}>Qty</th>
                <th className={cx(TH, 'text-right')}>Entry</th>
                <th className={cx(TH, 'text-right')}>Mark</th>
                <th className={cx(TH, 'text-right')}>P&L since entry</th>
                <th className={cx(TH, 'text-right')}>IV</th>
                <th className={cx(TH, 'text-right')}>Delta</th>
                <th className={cx(TH, 'text-right')}>Vega</th>
                <th className={cx(TH, 'text-right')}>Theta</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const first = i === 0 || rows[i - 1].bookId !== r.bookId;
                return (
                  <tr
                    key={`${r.bookId}:${r.instrument}`}
                    className={cx('bg-panel hover:bg-[color-mix(in_srgb,var(--raised)_50%,var(--panel))]', first && i > 0 ? 'border-t border-line' : 'border-t border-line/40 first:border-0')}>
                      <td className={cx(PIN, 'max-w-[220px] bg-inherit px-2 py-1')}>{first ? <BookLink r={r} onOpen={open} /> : null}</td>
                      <td className="px-2 py-1">
                        <Contract r={r} />
                      </td>
                      <td className={TD}>{qtyText(r)}</td>
                      <td className={TD}>{r.entry === null ? dash : price(r.entry, r.underlying)}</td>
                      <td className={TD}>{r.mark === null ? dash : price(r.mark, r.underlying)}</td>
                      <td className={cx(TD, r.pnl === null ? 'text-muted' : signTone(r.pnl))}>{r.pnl === null ? <span className="text-[12px] text-warn">No live quote</span> : money(r.pnl, { sign: true })}</td>
                      <td className={TD}>{r.iv === null ? dash : `${r.iv.toFixed(1)}%`}</td>
                      <td className={TD}>{r.delta === null ? dash : signed(r.delta)}</td>
                      <td className={TD}>{r.vega === null ? dash : money(r.vega, { sign: true })}</td>
                      <td className={TD}>{r.theta === null ? dash : money(r.theta, { sign: true })}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </Panel>
  );
}
