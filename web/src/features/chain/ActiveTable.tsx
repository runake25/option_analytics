import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { InfoTip, Pill, Button, Segmented } from '../../ui/primitives';
import { cx, heat, unit as unitOf } from '../../ui/util';
import { coin, deltaText, oiText, price } from '../../lib/format';
import { askUsd, bidUsd, markVsMidBps, shownIv, spreadPct } from '../../lib/options';
import { useThrottled } from '../../lib/useThrottled';
import type { OptionData } from '../../types';
import { WatchStar } from './ContractParts';
import { expiryShort, isCall, volumeText } from './shared';
import {
  DEFAULT_SORT,
  LIQUID_SPREAD,
  MIN_VOL_STEPS,
  NO_FILTERS,
  filtersActive,
  matches,
  nextSort,
  sortOptions,
  type Filters,
  type Side,
  type SortKey,
  type SortState,
} from './active/scan';

const PAGE = 60;

function bpsText(v: number | null): string {
  if (v === null) return '—';
  const r = Math.round(v);
  return `${r < 0 ? '−' : r > 0 ? '+' : ''}${Math.abs(r)}`;
}

interface RowProps {
  o: OptionData;
  selected: boolean;
  unit: 'usd' | 'coin';
  ivLo: number;
  ivHi: number;
  onSelect: (name: string) => void;
}

const TD = 'num px-2 text-right text-[12px]';

const ActiveRow = memo(function ActiveRow({ o, selected, unit, ivLo, ivHi, onSelect }: RowProps) {
  const bid = bidUsd(o);
  const ask = askUsd(o);
  const call = isCall(o);
  const bps = markVsMidBps(o);
  const spread = spreadPct(o);
  const iv = shownIv(o);
  return (
    <tr
      onClick={() => onSelect(o.instrument_name)}
      className={cx('group h-[28px] cursor-pointer border-b border-line/60 hover:bg-raised/70', selected && 'bg-accent/10 shadow-[inset_2px_0_0_var(--accent)]')}
      aria-selected={selected}
    >
      <th
        scope="row"
        className={cx(
          'sticky left-0 z-[1] px-2 text-left font-normal group-hover:bg-raised',
          selected ? 'bg-[color-mix(in_srgb,var(--accent)_10%,var(--panel))]' : 'bg-panel',
        )}
      >
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <Pill tone={call ? 'call' : 'put'}>{call ? 'Call' : 'Put'}</Pill>
          <Link
            to={`/option/${encodeURIComponent(o.instrument_name)}`}
            onClick={(e) => e.stopPropagation()}
            className="num text-[12px] font-medium hover:text-accent hover:underline"
            aria-label={`Open ${o.underlying} ${o.strike} ${call ? 'call' : 'put'} expiring ${o.expiration}`}
          >
            {o.underlying} {o.strike.toLocaleString('en-US')} <span className="font-normal text-muted">{expiryShort(o.expiration)}</span>
          </Link>
        </span>
      </th>
      <td className={TD}>{bid === null ? <span className="text-faint">—</span> : unit === 'usd' ? price(bid, o.underlying) : coin(o.bid_price)}</td>
      <td className={TD}>{ask === null ? <span className="text-faint">—</span> : unit === 'usd' ? price(ask, o.underlying) : coin(o.ask_price)}</td>
      <td className={cx(TD, 'text-muted')}>{spread === null ? <span className="text-faint">—</span> : `${(spread * 100).toFixed(1)}%`}</td>
      <td className={cx(TD, 'text-muted')}>{bpsText(bps)}</td>
      <td className={TD} style={{ background: iv !== null ? heat(unitOf(iv, ivLo, ivHi), 0.22) : undefined }}>
        {iv?.toFixed(1) ?? '—'}
      </td>
      <td className={cx(TD, 'text-muted')}>{deltaText(o.delta)}</td>
      <td className={cx(TD, !(o.volume_usd > 0) && 'text-faint')}>{volumeText(o.volume_usd)}</td>
      <td className={TD}>{typeof o.open_interest === 'number' ? oiText(o.open_interest, o.underlying) : <span className="text-faint">—</span>}</td>
      <td className="px-1 text-center">
        <WatchStar instrument={o.instrument_name} />
      </td>
    </tr>
  );
});

const ARIA: Record<'asc' | 'desc', 'ascending' | 'descending'> = { asc: 'ascending', desc: 'descending' };

function Th({
  k,
  sort,
  onSort,
  children,
  left,
  tip,
  sortTitle,
  sticky,
}: {
  k: SortKey;
  sort: SortState;
  onSort: (k: SortKey) => void;
  children: React.ReactNode;
  left?: boolean;
  tip?: string;
  sortTitle?: string;
  sticky?: boolean;
}) {
  const on = sort.key === k;
  return (
    <th
      scope="col"
      aria-sort={on ? ARIA[sort.dir] : 'none'}
      className={cx('px-2 py-1.5 text-[11px] font-normal whitespace-nowrap', left ? 'text-left' : 'text-right', on ? 'text-fg' : 'text-muted', sticky && 'sticky left-0 z-[2] bg-panel')}
    >
      <button
        type="button"
        onClick={() => onSort(k)}
        title={sortTitle}
        className={cx('inline-flex items-center gap-0.5 rounded-[3px] hover:text-fg focus-visible:outline-2 focus-visible:outline-accent', left ? '' : 'flex-row-reverse')}
      >
        <span aria-hidden className={cx('inline-block w-2 text-[10px] leading-none', on ? 'text-accent' : 'invisible')}>
          {sort.dir === 'asc' ? '▲' : '▼'}
        </span>
        <span>{children}</span>
      </button>
      {tip && <InfoTip text={tip} label={`About ${String(children)}`} />}
    </th>
  );
}

const MIN_VOL_LABEL = (v: number) => (v === 0 ? 'Any' : `$${v >= 1_000_000 ? `${v / 1_000_000}M` : `${v / 1000}k`}+`);

function FilterBar({
  filters,
  onChange,
  shown,
  total,
  hidden,
}: {
  filters: Filters;
  onChange: (f: Filters) => void;
  shown: number;
  total: number;
  hidden: boolean;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-2 py-1">
      <Segmented<Side>
        size="sm"
        label="Option type"
        value={filters.side}
        onChange={(side) => onChange({ ...filters, side })}
        options={[
          { value: 'both', label: 'Both' },
          { value: 'call', label: 'Calls' },
          { value: 'put', label: 'Puts' },
        ]}
      />
      <span className="inline-flex items-center">
        <Button size="sm" variant={filters.otm ? 'primary' : 'default'} aria-pressed={!!filters.otm} onClick={() => onChange({ ...filters, otm: !filters.otm })}>
          OTM only
        </Button>
        <InfoTip
          text="One contract per strike: the out-of-the-money one (puts below the expiry's forward, calls above). On Deribit a call and a put at the same strike share one implied vol, so the pair is a single observation."
          label="About OTM only"
        />
      </span>
      <span className="inline-flex items-center">
        <Button
          size="sm"
          variant={filters.liquid ? 'primary' : 'default'}
          aria-pressed={filters.liquid}
          onClick={() => onChange({ ...filters, liquid: !filters.liquid })}
        >
          Liquid only
        </Button>
        <InfoTip
          text={`Keeps contracts with both a bid and an ask and a spread of at most ${LIQUID_SPREAD * 100}% of the midpoint. Hides illiquid wings, whose marks drift furthest from the rest of the smile.`}
          label="About Liquid only"
        />
      </span>
      <label className="inline-flex items-center gap-1.5 text-[12px] text-muted">
        Min 24h prem
        <select
          value={filters.minVol}
          onChange={(e) => onChange({ ...filters, minVol: Number(e.target.value) })}
          className="num h-6 rounded-[5px] border border-line bg-raised px-1 text-[12px] text-fg hover:border-line-strong"
        >
          {MIN_VOL_STEPS.map((v) => (
            <option key={v} value={v}>
              {MIN_VOL_LABEL(v)}
            </option>
          ))}
        </select>
      </label>
      {hidden && (
        <span className="ml-auto inline-flex items-center gap-2 text-[12px] text-muted">
          <span className="num">
            {shown} of {total}
          </span>
          <button type="button" onClick={() => onChange(NO_FILTERS)} className="text-accent hover:underline">
            Reset
          </button>
        </span>
      )}
    </div>
  );
}

export function ActiveTable({
  items,
  selected,
  unit,
  onSelect,
  empty,
  footnote,
  filterable = true,
}: {
  items: OptionData[];
  selected: string | null;
  unit: 'usd' | 'coin';
  onSelect: (name: string) => void;
  empty: React.ReactNode;
  footnote?: React.ReactNode;
  /** Show the scanner filter row. The watchlist turns it off so filters can never hide a starred contract. */
  filterable?: boolean;
}) {
  const [shown, setShown] = useState(PAGE);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [chosenFilters, setFilters] = useState<Filters>(NO_FILTERS);
  const filters = filterable ? chosenFilters : NO_FILTERS;
  const [prevFirst, setPrevFirst] = useState(items[0]?.underlying);
  // A different underlying starts again from the first page.
  if (prevFirst !== items[0]?.underlying) {
    setPrevFirst(items[0]?.underlying);
    setShown(PAGE);
  }
  const onSort = (k: SortKey) => {
    setSort(nextSort(sort, k));
    setShown(PAGE);
  };
  const onFilters = (f: Filters) => {
    setFilters(f);
    setShown(PAGE);
  };

  // Order is computed from a snapshot that refreshes every 15 s (immediately when the sort, the filters change),
  // so rows do not shuffle on every tick. The cells themselves read live values.
  const throttled = useThrottled(items, 15_000);
  // After a BTC/ETH switch the throttled list still holds the old underlying for a moment: use the fresh one.
  const snapshot = throttled[0]?.underlying === items[0]?.underlying ? throttled : items;
  const order = useMemo(() => sortOptions(snapshot.filter((o) => matches(o, filters)), sort).map((o) => o.instrument_name), [snapshot, sort, filters]);
  const live = useMemo(() => new Map(items.map((o) => [o.instrument_name, o])), [items]);
  const rows = useMemo(() => order.map((n) => live.get(n)).filter((o): o is OptionData => !!o), [order, live]);
  const filtered = filtersActive(filters);

  const { lo, hi } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const o of items) {
      const iv = shownIv(o);
      if (iv !== null) {
        lo = Math.min(lo, iv);
        hi = Math.max(hi, iv);
      }
    }
    return { lo, hi };
  }, [items]);
  if (!items.length) return <>{empty}</>;
  const slice = rows.slice(0, shown);
  const th = { sort, onSort };
  return (
    <div className="flex h-full flex-col">
      {filterable && <FilterBar filters={filters} onChange={onFilters} shown={rows.length} total={items.length} hidden={filtered} />}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[760px] border-collapse">
          <thead className="sticky top-0 z-10 border-b border-line-strong bg-panel">
            <tr>
              <Th k="contract" left sticky sortTitle="Sort by expiry, then strike" {...th}>
                Contract
              </Th>
              <Th k="bid" {...th}>
                Bid
              </Th>
              <Th k="ask" {...th}>
                Ask
              </Th>
              <Th k="spread" tip="Ask minus bid as a share of the midpoint. Blank when one side of the book is empty." {...th}>
                Spread
              </Th>
              <Th
                k="mark"
                tip="Where Deribit's mark price sits relative to the middle of the bid and ask, in basis points (1 bp = 0.01%). Large values mean the book is wide or stale. Sorts by size, ignoring sign."
                {...th}
              >
                Mark vs mid, bps
              </Th>
              <Th k="iv" {...th}>
                IV
              </Th>
              <Th k="delta" sortTitle="Sort by absolute delta" {...th}>
                Delta
              </Th>
              <Th k="vol" tip="Premium traded in the last 24 hours, in USD (contracts × trade price, not notional). A dash means no trades reported. Those contracts sort last." {...th}>
                24h prem
              </Th>
              <Th k="oi" {...th}>
                OI
              </Th>
              <th scope="col" className="w-9">
                <span className="sr-only">Watchlist</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {slice.map((o) => (
              <ActiveRow key={o.instrument_name} o={o} selected={o.instrument_name === selected} unit={unit} ivLo={lo} ivHi={hi} onSelect={onSelect} />
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="flex items-center justify-center gap-2 px-3 py-8 text-[13px] text-muted">
            No contracts match these filters.
            <Button size="sm" onClick={() => onFilters(NO_FILTERS)}>
              Reset filters
            </Button>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12px] text-muted">
          <span>
            Showing <span className="num text-fg">{slice.length}</span> of <span className="num text-fg">{rows.length}</span>
            {filtered && items.length !== rows.length && (
              <>
                {' '}
                (<span className="num">{items.length - rows.length}</span> hidden by filters)
              </>
            )}
            {footnote}
          </span>
          {shown < rows.length && (
            <Button size="sm" onClick={() => setShown((n) => n + PAGE)}>
              Show {PAGE} more
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
