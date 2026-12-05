import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useOptionMap } from '../../data/hooks';
import { IconStar } from '../../ui/icons';
import { Term } from '../../ui/data';
import { Button, HIT_40, InfoTip } from '../../ui/primitives';
import { cx, signTone } from '../../ui/util';
import { coin, compactQty, money, price } from '../../lib/format';
import { MIN_QTY, askUsd, bidUsd, shownIv, spreadPct } from '../../lib/options';
import { entryPriceFor, legLabel, legPnlSinceEntry, priceLegs } from '../../position/model';
import { normalizeQty, useActiveBook, useWorkspace } from '../../store/workspace';
import type { OptionData } from '../../types';
import { ivText } from './shared';

/** Star toggle for the watchlist. */
export function WatchStar({ instrument, className }: { instrument: string; className?: string }) {
  const on = useWorkspace((s) => s.watchlist.includes(instrument));
  const toggle = useWorkspace((s) => s.toggleWatch);
  const label = on ? `Remove ${legLabel(instrument)} from watchlist` : `Add ${legLabel(instrument)} to watchlist`;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        toggle(instrument);
      }}
      className={cx('grid size-6 place-items-center rounded-[4px] hover:bg-raised', HIT_40, on ? 'text-warn' : 'text-faint hover:text-fg', className)}
    >
      <IconStar filled={on} />
    </button>
  );
}

const dash = <span className="text-faint">—</span>;

/** Contracts quoted at the best bid and ask; `undefined` hides the row, `null` a side with nothing quoted. */
export interface QuoteSizes {
  bid: number | null;
  ask: number | null;
}

/** Bid / mark / ask in USD, coin and implied vol, and the size at each side when it is known. */
export const QuoteTable = memo(function QuoteTable({ o, sizes, sizeTip }: { o: OptionData; sizes?: QuoteSizes | null; sizeTip?: string }) {
  const bid = bidUsd(o);
  const ask = askUsd(o);
  const sz = (v: number | null | undefined) => (v === null || v === undefined ? null : compactQty(v));
  const rows: Array<{ label: string; cells: Array<string | null>; tip?: string }> = [
    { label: 'USD', cells: [bid === null ? null : price(bid, o.underlying), price(o.mark_price_usd, o.underlying), ask === null ? null : price(ask, o.underlying)] },
    { label: o.underlying, cells: [o.bid_price > 0 ? coin(o.bid_price) : null, coin(o.mark_price), o.ask_price > 0 ? coin(o.ask_price) : null] },
    { label: 'IV', cells: [o.bid_iv > 0 ? ivText(o.bid_iv) : null, ivText(shownIv(o)), o.ask_iv > 0 ? ivText(o.ask_iv) : null] },
  ];
  if (sizes !== undefined) rows.push({ label: 'Size', cells: [sz(sizes?.bid), '', sz(sizes?.ask)], tip: sizeTip });
  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr className="text-[11px] text-muted">
          <th scope="col" className="w-12 py-1 text-left font-normal">
            <span className="sr-only">Unit</span>
          </th>
          {['Bid', 'Mark', 'Ask'].map((h) => (
            <th key={h} scope="col" className="py-1 text-right font-normal">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className="border-t border-line">
            <th scope="row" className="py-1 text-left text-[12px] font-normal text-muted">
              <span className="inline-flex items-center">
                {r.label}
                {r.label === 'IV' && <InfoTip text="Deribit's mark IV is the exchange's fair-value estimate, not the midpoint of the bid and ask IVs, so it can sit off-centre." label="About mark IV" />}
                {r.tip && <InfoTip text={r.tip} label={`About ${r.label.toLowerCase()}`} />}
              </span>
            </th>
            {r.cells.map((c, i) => (
              <td key={i} className="num py-1 text-right">
                {c ?? dash}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
});

/**
 * Size input plus the two simulated-trade buttons. The size is the workspace's click size, so it also applies to
 * clicks on the chain's bid and ask, the b / s keys and the −/+ steppers.
 */
export function AddControls({ o, big = true, footnote = true, label = 'Size' }: { o: OptionData; big?: boolean; footnote?: boolean; label?: string }) {
  const addLeg = useWorkspace((s) => s.addLeg);
  const mode = useWorkspace((s) => s.prefs.priceMode);
  const stored = useWorkspace((s) => s.prefs.clickSize);
  const setPref = useWorkspace((s) => s.setPref);
  const book = useActiveBook();
  const step = MIN_QTY[o.underlying] ?? 1;
  const qty = normalizeQty(o.underlying, stored);
  const [draft, setDraft] = useState<string | null>(null);
  const name = legLabel(o.instrument_name);
  const longPx = entryPriceFor(o, 1, mode);
  const shortPx = entryPriceFor(o, -1, mode);
  const mark = o.mark_price_usd;
  const spread = spreadPct(o);
  const commit = () => {
    if (draft === null) return;
    const v = parseFloat(draft);
    if (Number.isFinite(v) && v > 0) setPref('clickSize', normalizeQty(o.underlying, v));
    setDraft(null);
  };
  const make = (side: 1 | -1) => {
    commit();
    const v = draft === null ? qty : normalizeQty(o.underlying, parseFloat(draft));
    addLeg(o, side, v);
  };
  return (
    <div className="flex flex-col gap-2">
      <HeldLine o={o} />
      <label className="flex h-7 items-center justify-between gap-2 text-[12px] text-muted">
        <Term
          tip={`Size of each simulated trade: these buttons, clicks on the chain's bid and ask, the b / s keys and the −/+ steppers. Smallest ${step} ${o.underlying}, in steps of ${step}.`}
        >
          {`${label} (${o.underlying})`}
        </Term>
        <input
          inputMode="decimal"
          value={draft ?? String(qty)}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = parseFloat(e.target.value);
            if (Number.isFinite(v) && v > 0) setPref('clickSize', v);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
          aria-label={`${label} in ${o.underlying}`}
          className="num h-7 w-24 rounded-[5px] border border-line bg-bg px-2 text-right text-[13px] text-fg"
        />
      </label>
      <SpreadLine spread={spread} mode={mode} bid={bidUsd(o)} ask={askUsd(o)} underlying={o.underlying} />
      <div className="grid grid-cols-2 gap-x-2 gap-y-1">
        <Button
          variant="buy"
          className={cx('h-auto! flex-col gap-0 py-1 leading-tight', big ? 'min-h-11' : 'min-h-9')}
          onClick={() => make(1)}
          title={`Simulated buy at ${price(longPx, o.underlying)} to ${book.name}`}
          aria-label={`Simulated buy of ${qty} ${name} at ${price(longPx, o.underlying)} to ${book.name}`}
        >
          <span>Buy</span>
          <span className="num text-[12px] opacity-80">at {price(longPx, o.underlying)}</span>
        </Button>
        <Button
          variant="sell"
          className={cx('h-auto! flex-col gap-0 py-1 leading-tight', big ? 'min-h-11' : 'min-h-9')}
          onClick={() => make(-1)}
          title={`Simulated sell at ${price(shortPx, o.underlying)} to ${book.name}`}
          aria-label={`Simulated sell of ${qty} ${name} at ${price(shortPx, o.underlying)} to ${book.name}`}
        >
          <span>Sell</span>
          <span className="num text-[12px] opacity-80">at {price(shortPx, o.underlying)}</span>
        </Button>
        <VsMark px={longPx} mark={mark} side={1} underlying={o.underlying} />
        <VsMark px={shortPx} mark={mark} side={-1} underlying={o.underlying} />
      </div>
      {footnote && <p className="text-[11px] text-faint">Simulated, nothing is sent to Deribit. Adds to {book.name}.</p>}
    </div>
  );
}

/**
 * The bid-ask spread, said where the trade is made: in dollars and as a share of mid, flagged when it is wide (5% or
 * more of mid), so a big Add button cannot hide what crossing it costs.
 */
function SpreadLine({ spread, mode, bid, ask, underlying }: { spread: number | null; mode: 'market' | 'mark'; bid: number | null; ask: number | null; underlying: string }) {
  if (spread === null || bid === null || ask === null) {
    return <p className="text-[12px] text-muted">One side of the book is empty: adds are priced at the mark.</p>;
  }
  const wide = spread >= 0.05;
  return (
    <p className="flex items-baseline justify-between gap-2 text-[12px]">
      <span className="text-muted">
        Spread{' '}
        <span className={cx('num font-medium', wide ? 'text-warn' : 'text-fg')}>
          {price(ask - bid, underlying)} · {(spread * 100).toFixed(1)}%
        </span>{' '}
        of mid
      </span>
      {wide && <span className="rounded-[3px] bg-warn/15 px-1.5 text-[11px] font-medium text-warn">wide</span>}
      {mode === 'mark' && <span className="text-[11px] text-muted">adds priced at mark (Settings)</span>}
    </p>
  );
}

/** What this side pays or receives against the mark: crossing the spread, in dollars and percent. */
function VsMark({ px, mark, side, underlying }: { px: number; mark: number; side: 1 | -1; underlying: string }) {
  if (!(mark > 0)) return <span />;
  const d = px - mark;
  if (Math.abs(d) < 0.005) return <span className="text-center text-[11px] text-muted">at mark</span>;
  // A long pays above the mark, a short receives below it: both are a cost of trading now.
  const cost = side === 1 ? d : -d;
  return (
    <span className={cx('num text-center text-[11px]', cost / mark >= 0.025 ? 'text-warn' : 'text-muted')} title={side === 1 ? 'What the ask costs over the mark, per contract' : 'What the bid gives up under the mark, per contract'}>
      {side === 1 ? 'pays' : 'gives up'} {price(Math.abs(d), underlying)} ({((Math.abs(d) / mark) * 100).toFixed(1)}%) vs mark
    </span>
  );
}

/**
 * The position this contract already has in the open book (and how many other books hold it), so adding more is a
 * decision about a position, not a blind click.
 */
function HeldLine({ o }: { o: OptionData }) {
  const book = useActiveBook();
  const mode = useWorkspace((s) => s.prefs.priceMode);
  const others = useWorkspace((s) => s.books.filter((b) => b.id !== s.activeBookId && b.legs.some((l) => l.instrument === o.instrument_name)).length);
  const byName = useOptionMap();
  const leg = book.legs.find((l) => l.instrument === o.instrument_name);
  const priced = useMemo(() => (leg ? priceLegs([leg], byName, mode)[0] : undefined), [leg, byName, mode]);
  if (!leg && !others) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-[5px] border border-accent/40 bg-accent/8 px-2 py-1.5 text-[12px]">
      {leg ? (
        <>
          <span className="text-muted">In {book.name}:</span>
          <span className={cx('font-semibold', leg.side === 1 ? 'text-call' : 'text-put')}>
            {leg.side === 1 ? 'Long' : 'Short'} <span className="num">{+leg.qty.toFixed(3)}</span>
          </span>
          {priced && (
            <>
              <span className="num text-muted">entry {price(priced.basis, o.underlying)}</span>
              <span className={cx('num font-medium', signTone(legPnlSinceEntry(priced)))}>{money(legPnlSinceEntry(priced), { sign: true })}</span>
            </>
          )}
          <Link to="/builder" className="ml-auto text-accent hover:underline">
            Builder →
          </Link>
        </>
      ) : (
        <span className="text-muted">Not in {book.name}.</span>
      )}
      {others > 0 && (
        <Link to="/builder?view=books" className="text-muted hover:text-fg hover:underline">
          {leg ? 'Also in' : 'Held in'} {others} other book{others === 1 ? '' : 's'}
        </Link>
      )}
    </div>
  );
}
