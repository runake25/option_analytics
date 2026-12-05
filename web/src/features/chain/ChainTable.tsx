import { memo, useEffect, useRef, type ReactNode } from 'react';
import { int } from '../../lib/format';
import { shownIv, type ChainRow } from '../../lib/options';
import { legLabel } from '../../position/model';
import { normalizeQty, useWorkspace, type ChainColumn } from '../../store/workspace';
import type { OptionData } from '../../types';
import { cx, heat, unit as unitOf } from '../../ui/util';
import { COLUMN_DEFS, columnText, halfOrder, templateFor, usePulse, type CellKey } from './columns';
import { quoteCell } from './shared';

export type Side = 'both' | 'call' | 'put';
type Kind = 'call' | 'put';
type QuoteMode = 'price' | 'iv';
type Unit = 'usd' | 'coin';

const ROW_H = 26;

/** Second line under a column label: which price is yours, in plain words. */
const SUBLABEL: Partial<Record<CellKey, { text: string; tone: string }>> = {
  bid: { text: 'you sell', tone: 'text-bid' },
  ask: { text: 'you buy', tone: 'text-ask' },
};
const CELL = 'relative flex h-full items-center justify-end px-2 num text-[12px]';

interface HalfProps {
  o: OptionData | undefined;
  kind: Kind;
  order: CellKey[];
  template: string;
  itm: boolean;
  selected: boolean;
  unit: Unit;
  quoteMode: QuoteMode;
  ivLo: number;
  ivHi: number;
  maxOi: number;
  single: boolean;
  /** A click on a bid or ask trades (mouse). Off on touch, where a tap anywhere in the row selects instead. */
  trade: boolean;
  onSelect: (name: string) => void;
  onAdd: (o: OptionData, side: 1 | -1) => void;
  /** Right-click: take one unit off the long (ask) or short (bid). */
  onReduce: (o: OptionData, side: 1 | -1) => unknown;
}

function QuoteButton({ o, kind, mode, unit, selected, trade, onAdd, onReduce }: { o: OptionData; kind: 'bid' | 'ask'; mode: QuoteMode; unit: Unit; selected: boolean; trade: boolean; onAdd: HalfProps['onAdd']; onReduce: HalfProps['onReduce'] }) {
  const { text, value } = quoteCell(o, kind, mode, unit);
  const ref = useRef<HTMLButtonElement & HTMLDivElement>(null);
  const size = useWorkspace((st) => normalizeQty(o.underlying, st.prefs.clickSize));
  usePulse(ref, text, value);
  // Selected contract: an inset accent ring and a faint wash on its bid and ask cells (the other side of the row stays plain).
  const sel = selected && 'shadow-[inset_0_0_0_1.5px_var(--accent)] bg-accent/8';
  if (text === '—') return <div role="cell" className={cx(CELL, 'text-faint', sel)}>—</div>;
  if (!trade) {
    return (
      <div role="cell" ref={ref} className={cx(CELL, kind === 'bid' ? 'text-bid' : 'text-ask', sel)} data-selected-quote={selected || undefined} data-quote={kind}>
        {text}
      </div>
    );
  }
  const side = kind === 'ask' ? 1 : -1;
  const what = side === 1 ? 'long' : 'short';
  const label = `Add a simulated ${what} of ${size} ${legLabel(o.instrument_name)} at ${text}. Nothing is sent to Deribit.`;
  return (
    <div role="cell" className={cx('h-full', sel)} data-selected-quote={selected || undefined} data-quote={kind}>
      <button
        ref={ref}
        type="button"
        tabIndex={-1}
        aria-label={label}
        title={`Click: simulated ${side === 1 ? 'buy' : 'sell'} of ${size} at ${text}, added to your book (no order is sent) · Right-click: −${size} from your ${what}`}
        onClick={(e) => {
          e.stopPropagation();
          onAdd(o, side);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onReduce(o, side);
        }}
        className={cx(
          CELL,
          'w-full rounded-none hover:bg-raised',
          kind === 'bid' ? 'text-bid hover:shadow-[inset_0_0_0_1px_var(--bid)]' : 'text-ask hover:shadow-[inset_0_0_0_1px_var(--ask)]',
        )}
      >
        {text}
      </button>
    </div>
  );
}

function MarkCell({ o, unit, children }: { o: OptionData; unit: Unit; children?: ReactNode }) {
  const { text, value } = columnText('mark', o, unit);
  const ref = useRef<HTMLDivElement>(null);
  usePulse(ref, text, value);
  return (
    <div role="cell" ref={ref} className={CELL}>
      {text}
      {children}
    </div>
  );
}

const Half = memo(function Half(p: HalfProps) {
  const { o, kind, order, template, itm, selected } = p;
  if (!o) return <div style={{ gridTemplateColumns: template }} className="grid h-full" />;
  const tint = kind === 'call' ? 'bg-call/[0.07]' : 'bg-put/[0.07]';
  const edge = kind === 'call' ? 'shadow-[inset_2px_0_0_var(--call)]' : p.single ? 'shadow-[inset_2px_0_0_var(--put)]' : 'shadow-[inset_-2px_0_0_var(--put)]';
  return (
    <div
      style={{ gridTemplateColumns: template }}
      onClick={() => p.onSelect(o.instrument_name)}
      // Selected: the bid and ask cells carry the ring (QuoteButton). The keyboard-only marker sits on the strike cell; see Row.
      className={cx(
        'grid h-full cursor-pointer transition-colors duration-100 hover:bg-raised/50',
        itm && tint,
        itm && edge,
      )}
      data-selected={selected || undefined}
    >
      {order.map((k, i) => {
        const sr = i === 0 && itm ? <span className="sr-only">in the money</span> : null;
        if (k === 'bid' || k === 'ask') {
          return (
            <div key={k} role="presentation" className="contents">
              <QuoteButton o={o} kind={k} mode={p.quoteMode} unit={p.unit} selected={selected} trade={p.trade} onAdd={p.onAdd} onReduce={p.onReduce} />
              {sr}
            </div>
          );
        }
        if (k === 'mark') {
          return (
            <MarkCell key={k} o={o} unit={p.unit}>
              {sr}
            </MarkCell>
          );
        }
        const { text } = columnText(k, o, p.unit);
        if (k === 'iv') {
          const iv = shownIv(o);
          const shade = iv !== null ? heat(unitOf(iv, p.ivLo, p.ivHi), 0.22) : undefined;
          return (
            <div key={k} role="cell" className={CELL} style={{ background: shade }}>
              {text}
              {sr}
            </div>
          );
        }
        if (k === 'oi') {
          const w = p.maxOi > 0 ? Math.min(100, ((o.open_interest ?? 0) / p.maxOi) * 100) : 0;
          return (
            <div key={k} role="cell" className={CELL}>
              <span aria-hidden="true" className={cx('absolute inset-y-[4px] left-0', kind === 'call' ? 'bg-call/20' : 'bg-put/20')} style={{ width: `${w}%` }} />
              <span className="relative">{text}</span>
              {sr}
            </div>
          );
        }
        return (
          <div key={k} role="cell" className={cx(CELL, 'text-muted')}>
            {text}
            {sr}
          </div>
        );
      })}
    </div>
  );
});

/**
 * Position marker beside the strike: "L1" / "S0.5" in the call or put colour, solid for a long and outlined for a
 * short,
 */
export function PositionTag({ q, kind }: { q: number | undefined; kind: Kind }) {
  if (!q) return <span />;
  const long = q > 0;
  const size = +Math.abs(q).toFixed(3);
  return (
    <span
      role="img"
      aria-label={`${long ? 'Long' : 'Short'} ${size} ${kind}`}
      title={`${long ? 'Long' : 'Short'} ${size} ${kind} in the active book`}
      className={cx(
        'num inline-flex h-[15px] items-center rounded-[2px] border px-[3px] text-[10px] leading-none font-semibold',
        kind === 'call' ? 'border-call' : 'border-put',
        long ? (kind === 'call' ? 'bg-call text-bg' : 'bg-put text-bg') : kind === 'call' ? 'text-call' : 'text-put',
      )}
    >
      {long ? 'L' : 'S'}
      {size}
    </span>
  );
}

interface RowProps extends Omit<HalfProps, 'o' | 'kind' | 'order' | 'template' | 'itm' | 'selected'> {
  strike: number;
  call: OptionData | undefined;
  put: OptionData | undefined;
  forward: number;
  callOrder: CellKey[];
  putOrder: CellKey[];
  callTemplate: string;
  putTemplate: string;
  selectedName: string | null;
  holdCall: number | undefined;
  holdPut: number | undefined;
  side: Side;
  outer: string;
}

const Row = memo(function Row(p: RowProps) {
  const { call, put, forward } = p;
  const strike = p.strike;
  const showCall = p.side !== 'put';
  const showPut = p.side !== 'call';
  const base = { unit: p.unit, quoteMode: p.quoteMode, ivLo: p.ivLo, ivHi: p.ivHi, maxOi: p.maxOi, single: p.single, trade: p.trade, onSelect: p.onSelect, onAdd: p.onAdd, onReduce: p.onReduce };
  const selCall = showCall && !!call && call.instrument_name === p.selectedName;
  const selPut = showPut && !!put && put.instrument_name === p.selectedName;
  // Keyboard-only selection marker: an accent bar on the strike cell's edge facing the selected side. It shows only
  // while the root carries data-chain-kbd (set by useChainKeys on a key press, cleared on any pointer press), so mouse
  // clicks never show it, and it never overlaps a price cell.
  const kbdBar =
    selPut && !p.single
      ? '[:root[data-chain-kbd]_&]:shadow-[inset_-3px_0_0_var(--accent)]'
      : selCall || selPut
        ? '[:root[data-chain-kbd]_&]:shadow-[inset_3px_0_0_var(--accent)]'
        : undefined;
  // The strike selects the side on screen; with both sides shown, the side already selected (calls by default).
  const strikeKind: Kind = p.side === 'both' ? (p.selectedName?.endsWith('-P') ? 'put' : 'call') : p.side;
  const strikePick = p.side === 'both' ? (strikeKind === 'put' ? (put ?? call) : (call ?? put)) : strikeKind === 'put' ? put : call;
  const strikeCell = (
    <div
      role="rowheader"
      data-kbd-selected={selCall || selPut || undefined}
      onClick={strikePick ? () => p.onSelect(strikePick.instrument_name) : undefined}
      className={cx('flex h-full items-center justify-between gap-1 border-x border-line bg-raised/50 px-1.5', strikePick && 'cursor-pointer', kbdBar)}
    >
      <PositionTag q={p.holdCall} kind="call" />
      <span className="num text-[12px] font-semibold">{int(strike)}</span>
      <PositionTag q={p.holdPut} kind="put" />
    </div>
  );
  return (
    <div role="row" id={`chain-row-${strike}`} style={{ gridTemplateColumns: p.outer }} className="chain-row grid h-[26px] border-b border-line/60">
      {p.single && strikeCell}
      {showCall && <Half {...base} o={call} kind="call" order={p.callOrder} template={p.callTemplate} itm={strike < forward} selected={!!call && call.instrument_name === p.selectedName} />}
      {!p.single && strikeCell}
      {showPut && <Half {...base} o={put} kind="put" order={p.putOrder} template={p.putTemplate} itm={strike > forward} selected={!!put && put.instrument_name === p.selectedName} />}
    </div>
  );
});

export interface ChainTableProps {
  rows: ChainRow[];
  forward: number;
  expiryLabel: string;
  scrollKey: string;
  columns: ChainColumn[];
  unit: Unit;
  quoteMode: QuoteMode;
  ivLo: number;
  ivHi: number;
  maxOi: number;
  selected: string | null;
  holdings: Map<string, number>;
  side: Side;
  trade: boolean;
  onSelect: (name: string) => void;
  onAdd: (o: OptionData, side: 1 | -1) => void;
  onReduce: (o: OptionData, side: 1 | -1) => unknown;
}

/** Calls | strike | puts ladder. Rows are memoised per contract so only changed quotes re-render. */
export function ChainTable(p: ChainTableProps) {
  const single = p.side !== 'both';
  const callOrder = halfOrder('call', p.columns, single);
  const putOrder = halfOrder('put', p.columns, single);
  const callTemplate = templateFor(callOrder);
  const putTemplate = templateFor(putOrder);
  const strikeW = single ? 92 : 108;
  const outer = p.side === 'both' ? `minmax(0,1fr) ${strikeW}px minmax(0,1fr)` : `${strikeW}px minmax(0,1fr)`;
  const minWidth = (single ? orderWidth(p.side === 'call' ? callOrder : putOrder) : orderWidth(callOrder) + orderWidth(putOrder)) + strikeW;

  const scroller = useRef<HTMLDivElement>(null);
  // On expiry or window change, put the forward marker at the vertical centre of the area below the sticky
  // header. While the user has not scrolled, keep it there as the panel is resized (dock opens, window changes).
  // A strike joining or leaving the ±2σ window as the forward moves does not re-centre: the view stays put.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let moved = false;
    const center = () => {
      const mark = box.querySelector<HTMLElement>('#chain-forward');
      if (!mark) return;
      const head = box.querySelector<HTMLElement>('[data-chain-head]')?.offsetHeight ?? 0;
      const target = mark.offsetTop + mark.offsetHeight / 2 - head - (box.clientHeight - head) / 2;
      // Snap to whole rows so the first visible row is never half cut by the header (at most half a row off centre).
      box.scrollTop = Math.round(target / ROW_H) * ROW_H;
    };
    center();
    // Only real scrolling counts as the user moving the view (wheel, touch, keys, dragging the scrollbar).
    const stop = () => {
      moved = true;
    };
    const stopOnBar = (e: PointerEvent) => {
      if (e.target === box) moved = true;
    };
    const events = ['wheel', 'touchmove', 'keydown'] as const;
    for (const e of events) box.addEventListener(e, stop, { passive: true });
    box.addEventListener('pointerdown', stopOnBar, { passive: true });
    const ro = new ResizeObserver(() => {
      if (!moved) center();
    });
    ro.observe(box);
    return () => {
      for (const e of events) box.removeEventListener(e, stop);
      box.removeEventListener('pointerdown', stopOnBar);
      ro.disconnect();
    };
  }, [p.scrollKey]);

  const cells: ReactNode[] = [];
  let markerDone = p.forward <= 0;
  for (const r of p.rows) {
    if (!markerDone && r.strike > p.forward) {
      markerDone = true;
      cells.push(<ForwardMarker key="forward" forward={p.forward} />);
    }
    cells.push(
      <Row
        key={r.strike}
        strike={r.strike}
        call={r.call}
        put={r.put}
        forward={p.forward}
        unit={p.unit}
        quoteMode={p.quoteMode}
        ivLo={p.ivLo}
        ivHi={p.ivHi}
        maxOi={p.maxOi}
        single={single}
        trade={p.trade}
        onSelect={p.onSelect}
        onAdd={p.onAdd}
        onReduce={p.onReduce}
        callOrder={callOrder}
        putOrder={putOrder}
        callTemplate={callTemplate}
        putTemplate={putTemplate}
        selectedName={p.selected}
        holdCall={r.call ? p.holdings.get(r.call.instrument_name) : undefined}
        holdPut={r.put ? p.holdings.get(r.put.instrument_name) : undefined}
        side={p.side}
        outer={outer}
      />,
    );
  }
  if (!markerDone) cells.push(<ForwardMarker key="forward" forward={p.forward} />);

  const header = (k: Kind) => {
    const order = k === 'call' ? callOrder : putOrder;
    const template = k === 'call' ? callTemplate : putTemplate;
    return (
      <div style={{ gridTemplateColumns: template }} className="grid h-[30px]">
        {order.map((c) => {
          const sub = SUBLABEL[c];
          const how = p.trade ? (c === 'bid' ? ' Click to add a simulated short; right-click to take one off your short.' : ' Click to add a simulated long; right-click to take one off your long.') : '';
          const help = c === 'bid' ? `Best bid: what you would sell at.${how}` : c === 'ask' ? `Best offer: what you would buy at.${how}` : COLUMN_DEFS[c].help;
          return (
            <div key={c} role="columnheader" title={help} className="flex flex-col items-end justify-center px-2 text-[11px] leading-[13px] font-normal text-muted">
              <span>{c === 'bid' ? 'Bid' : c === 'ask' ? 'Ask' : COLUMN_DEFS[c].label}</span>
              {sub ? <span className={cx('text-[10px]', sub.tone)}>{sub.text}</span> : c === 'oi' ? <span className="text-[10px] text-faint">bar = size</span> : null}
            </div>
          );
        })}
      </div>
    );
  };
  const strikeHead = <div role="columnheader" className="flex h-[30px] items-center justify-center px-2 text-[11px] font-normal text-muted">Strike</div>;
  const groupLabel = (k: Kind) => (
    <div className={cx('flex h-5 items-end justify-center px-2 text-[11px] font-semibold', k === 'call' ? 'text-call' : 'text-put')}>{k === 'call' ? 'Calls' : 'Puts'}</div>
  );

  return (
    // Focusable only by pointer (tabIndex -1): no focus ring, the keyboard marker is on the selected row instead.
    // Absolutely filling its panel, so the ladder is always its own bounded scroll box: the sticky header and the
    // horizontal scrollbar stay on screen whatever the surrounding layout does with percentage heights.
    <div ref={scroller} data-chain-scroller className="absolute inset-0 overflow-auto overscroll-contain outline-none" tabIndex={-1}>
      <div
        role="table"
        aria-label={`${p.expiryLabel} option chain. Strikes run down the middle; calls on the left, puts on the right.`}
        aria-rowcount={p.rows.length + 2}
        style={{ minWidth }}
      >
        <div role="rowgroup" data-chain-head className="sticky top-0 z-10 border-b border-line-strong bg-panel">
          <div role="row" style={{ gridTemplateColumns: outer }} className="grid">
            {single && <div role="presentation" />}
            {p.side !== 'put' && groupLabel('call')}
            {!single && <div role="presentation" />}
            {p.side !== 'call' && groupLabel('put')}
          </div>
          <div role="row" style={{ gridTemplateColumns: outer }} className="grid">
            {single && strikeHead}
            {p.side !== 'put' && header('call')}
            {!single && strikeHead}
            {p.side !== 'call' && header('put')}
          </div>
        </div>
        <div role="rowgroup">{cells}</div>
      </div>
    </div>
  );
}

function orderWidth(order: CellKey[]): number {
  return order.reduce((s, k) => s + (k === 'bid' || k === 'ask' ? 72 : COLUMN_DEFS[k].width), 0);
}

function ForwardMarker({ forward }: { forward: number }) {
  return (
    <div role="row" id="chain-forward" className="relative h-[18px]">
      <div role="cell" className="h-full">
        <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px bg-accent/50" />
        <span className="num absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[3px] bg-accent px-1.5 text-[10px] leading-[14px] font-medium text-accent-fg">
          Forward {int(Math.round(forward))}
        </span>
      </div>
    </div>
  );
}
