import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useExpiries, useLive, useOptionMap } from '../../data/hooks';
import { getExpiryRef } from '../../lib/referenceStore';
import { useModel } from '../../lib/useModel';
import { buildChain, frontExpiry, liquidityScore, shownIv, type Underlying } from '../../lib/options';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useMedia } from '../../lib/useMedia';
import { useNow } from '../../lib/useNow';
import { ALL_COLUMNS, DEFAULT_COLUMNS, normalizeQty, useActiveBook, usePrefs, useWorkspace, type ChainColumn } from '../../store/workspace';
import { IconColumns } from '../../ui/icons';
import { Button, Empty, Kbd, Popover, Segmented, Panel } from '../../ui/primitives';
import { cx } from '../../ui/util';
import type { OptionData } from '../../types';
import { ActiveTable } from './ActiveTable';
import { ChainTable, type Side } from './ChainTable';
import { ExpiryFacts } from './ExpiryFacts';
import { ExpirySmile } from './ExpirySmile';
import { useChartSize } from '../../ui/chart';
import { chainMinWidth, COLUMN_DEFS } from './columns';
import { deltaText, int, price } from '../../lib/format';
import { ExpiryStrip } from './ExpiryStrip';
import { expectedMove } from './expiryStats';
import { chipDate, expiryDate, expiryShort, ivText, NEAR_DEFAULT, NEAR_SIGMAS, nearTheMoney, quoteCell, strikesWithin } from './shared';
import { legLabel } from '../../position/model';
import { Cart } from './Cart';
import { useChainKeys } from './useChainKeys';

type View = 'chain' | 'active' | 'watch';

/**
 * Most active and the watchlist are lists you visit, not peers of the chain: quiet links at the end of the chain's
 * toolbar, and a way back when one is open.
 */
function ViewLinks({ view, onChange, watchCount }: { view: View; onChange: (v: View) => void; watchCount: number }) {
  const link = (v: View, label: ReactNode) => (
    <button
      type="button"
      aria-current={view === v ? 'page' : undefined}
      onClick={() => onChange(v)}
      className={cx('h-6 rounded-[4px] px-1.5 text-[12px] coarse:h-[40px] coarse:px-2', view === v ? 'font-medium text-fg' : 'text-muted hover:text-fg')}
    >
      {label}
    </button>
  );
  return (
    <nav aria-label="Markets lists" className="flex items-center gap-0.5">
      {view !== 'chain' && link('chain', '← Chain')}
      {link('active', 'Most active')}
      {link(
        'watch',
        <>
          Watchlist{watchCount > 0 && <span className="num ml-1 text-[11px] text-muted">{watchCount}</span>}
        </>,
      )}
    </nav>
  );
}

function ColumnsPopover({ hidden }: { hidden: ChainColumn[] }) {
  const columns = usePrefs().columns;
  const setPref = useWorkspace((s) => s.setPref);
  const toggle = (c: ChainColumn) => {
    const on = columns.includes(c);
    setPref('columns', ALL_COLUMNS.filter((x) => (x === c ? !on : columns.includes(x))));
  };
  return (
    <Popover
      label="Choose chain columns"
      align="end"
      trigger={
        <>
          <IconColumns />
          Columns
          {hidden.length > 0 && <span className="num rounded-[3px] bg-warn/15 px-1 text-[11px] text-warn">−{hidden.length}</span>}
        </>
      }
      panelClassName="w-[280px]"
    >
      <fieldset>
        <legend className="mb-1 px-1 text-[11px] text-muted">Shown on each side of the strike</legend>
        {hidden.length > 0 && (
          <p className="mb-1 rounded bg-warn/10 px-1.5 py-1 text-[11px] text-fg">Hidden to fit the width: {hidden.map((c) => COLUMN_DEFS[c].label).join(', ')}</p>
        )}
        <ul className="flex flex-col">
          {ALL_COLUMNS.map((c) => (
            <li key={c}>
              <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 hover:bg-raised">
                <input type="checkbox" checked={columns.includes(c)} onChange={() => toggle(c)} className="mt-0.5 accent-[var(--accent)]" />
                <span className="min-w-0">
                  <span className="block text-[13px]">{COLUMN_DEFS[c].label}</span>
                  <span className="block text-[11px] leading-snug text-muted">{COLUMN_DEFS[c].help}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <Button size="sm" variant="ghost" className="mt-1" onClick={() => setPref('columns', DEFAULT_COLUMNS)}>
          Reset to default
        </Button>
      </fieldset>
    </Popover>
  );
}

/** A boolean remembered across visits when storage is available; `fallback` applies until the user chooses. */
function useStoredFlag(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const [stored, setStored] = useState<boolean | null>(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? null : v !== '0';
    } catch {
      return null;
    }
  });
  const set = useCallback(
    (v: boolean) => {
      setStored(v);
      try {
        localStorage.setItem(key, v ? '1' : '0');
      } catch {
        /* storage unavailable: the choice lasts for this visit only */
      }
    },
    [key],
  );
  return [stored ?? fallback, set];
}

const MS_PER_YEAR = 365 * 86_400_000;

const UNDERLYING_NAME: Record<Underlying, string> = { BTC: 'Bitcoin', ETH: 'Ether' };

/** Columns given up first when the ladder is too narrow to show them all; delta, the one a trader reads, goes last. */
const DROP_ORDER: ChainColumn[] = ['gamma', 'theta', 'vega', 'vol', 'mark', 'oi', 'iv', 'delta'];
/** Room for a vertical scrollbar beside the ladder. */
const SCROLLBAR_W = 14;

/** The chosen columns minus the fewest needed for the ladder to fit `width` without scrolling sideways. */
function fitColumns(columns: ChainColumn[], side: Side, width: number): ChainColumn[] {
  if (!(width > 0)) return columns;
  let cols = columns;
  for (const c of DROP_ORDER) {
    if (chainMinWidth(cols, side) + SCROLLBAR_W <= width) break;
    cols = cols.filter((x) => x !== c);
  }
  return cols;
}

/** The last Markets query (expiry, view) of this visit, restored when the page is reopened from the rail. */
let lastSearch: URLSearchParams | null = null;

/** Smile toggle glyph. */
function SmileGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M2 4c2 6 8 6 10 0" />
    </svg>
  );
}

/** Placeholder shaped like the ladder: calls, strike, puts. */
function ChainSkeleton() {
  return (
    <div className="flex flex-col gap-[7px] p-2" aria-busy="true" aria-label="Loading the chain">
      {Array.from({ length: 16 }, (_, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_108px_minmax(0,1fr)] gap-2" style={{ opacity: 1 - Math.abs(i - 8) / 12 }}>
          <div className="od-skeleton h-[18px] rounded" />
          <div className="od-skeleton h-[18px] rounded" />
          <div className="od-skeleton h-[18px] rounded" />
        </div>
      ))}
    </div>
  );
}

/**
 * Touch: a tap on the chain only selects, so the bar carries the trades: sell at the bid, buy at the ask, and the
 * contract page, as three equal buttons under the contract's name.
 */
function TouchSelectionBar({ o, unit, onAdd }: { o: OptionData | null; unit: 'usd' | 'coin'; onAdd: (o: OptionData, side: 1 | -1) => void }) {
  const size = useWorkspace((s) => (o ? normalizeQty(o.underlying, s.prefs.clickSize) : 1));
  if (!o) return <div className="flex h-9 shrink-0 items-center border-t border-line px-2 text-[12px] text-muted">No contract selected</div>;
  const qty = size === 1 ? '' : ` ${size}`;
  const trade = (side: 1 | -1) => {
    const kind = side === 1 ? 'ask' : 'bid';
    const { text } = quoteCell(o, kind, 'price', unit);
    const verb = side === 1 ? 'Buy' : 'Sell';
    return (
      <Button
        disabled={text === '—'}
        onClick={() => onAdd(o, side)}
        aria-label={`Simulated ${verb.toLowerCase()} of ${size} ${legLabel(o.instrument_name)} at ${text}. Nothing is sent to Deribit.`}
        className="h-[44px] min-w-0 gap-1 px-1"
      >
        {verb}
        {qty} at <span className={cx('num', side === 1 ? 'text-ask' : 'text-bid')}>{text}</span>
      </Button>
    );
  };
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-line px-2 pt-1 pb-1.5">
      <div className="flex h-5 min-w-0 items-center gap-3 overflow-hidden text-[12px] whitespace-nowrap text-muted">
        <span className={cx('num font-medium', o.option_type === 'call' ? 'text-call' : 'text-put')}>
          {chipDate(o.expiration)} {int(o.strike)} {o.option_type === 'call' ? 'Call' : 'Put'}
        </span>
        <span className="num">
          Mark <span className="text-fg">{price(o.mark_price_usd, o.underlying)}</span>
        </span>
        <span className="num">
          IV <span className="text-fg">{ivText(shownIv(o))}</span>
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {trade(-1)}
        {trade(1)}
        <Link
          to={`/option/${encodeURIComponent(o.instrument_name)}`}
          className="inline-flex h-[44px] items-center justify-center gap-1 rounded-[5px] border border-line bg-raised text-[13px] font-medium text-fg"
          title="History, Greeks and smile context for this contract"
        >
          Contract page <span aria-hidden="true">→</span>
        </Link>
      </div>
    </div>
  );
}

/**
 * The focused contract under the chain: what it is and what it costs, the way to its contract page, and the keys
 * that drive the ladder. It replaces a separate ticket panel, so the chain keeps the width.
 */
function SelectionBar({ o, isMobile }: { o: OptionData | null; isMobile: boolean }) {
  return (
    <div className="flex h-7 shrink-0 items-center gap-3 border-t border-line px-2 text-[12px] text-muted">
      {o ? (
        <>
          <span className="text-[11px] tracking-[0.06em] uppercase">Selected</span>
          <span className={cx('num font-medium', o.option_type === 'call' ? 'text-call' : 'text-put')}>
            {expiryShort(o.expiration)} {int(o.strike)} {o.option_type === 'call' ? 'Call' : 'Put'}
          </span>
          <span className="num max-sm:hidden">
            Mark <span className="text-fg">{price(o.mark_price_usd, o.underlying)}</span>
          </span>
          <span className="num max-sm:hidden">
            IV <span className="text-fg">{ivText(shownIv(o))}</span>
          </span>
          <span className="num max-md:hidden">
            Δ <span className="text-fg">{deltaText(o.delta)}</span>
          </span>
          <Link to={`/option/${encodeURIComponent(o.instrument_name)}`} className="group inline-flex items-center gap-1 text-accent hover:underline" title="History, Greeks and smile context for this contract">
            Contract page <span>→</span>
          </Link>
        </>
      ) : (
        <span>No contract selected</span>
      )}
      {!isMobile && (
        <span className="ml-auto flex items-center gap-2 whitespace-nowrap max-xl:hidden">
          <span>
            <Kbd>↑</Kbd>
            <Kbd className="ml-0.5">↓</Kbd> strike
          </span>
          <span>
            <Kbd>b</Kbd>/<Kbd>s</Kbd> sim buy/sell
          </span>
          <span>
            <Kbd>[</Kbd>
            <Kbd className="ml-0.5">]</Kbd> expiry
          </span>
          <span>
            <Kbd>↵</Kbd> contract
          </span>
        </span>
      )}
    </div>
  );
}

export function MarketsPage() {
  const { options, status, indexPrices } = useLive();
  const prefs = usePrefs();
  const u = prefs.underlying;
  useDocumentTitle(`${u} options`);
  const setPref = useWorkspace((s) => s.setPref);
  const select = useWorkspace((s) => s.select);
  const selected = useWorkspace((s) => s.selected);
  const watchlist = useWorkspace((s) => s.watchlist);
  const book = useActiveBook();
  const byName = useOptionMap();
  const isMobile = useMedia('(max-width: 767px)');
  // A touch tap on the chain selects; trades go through the selection bar's buttons. A mouse click on a price trades.
  const touch = useMedia('(pointer: coarse)');
  const [params, setParams] = useSearchParams();
  const now = useNow(30_000);

  // ---- URL state ----
  const setParam = useCallback(
    (k: string, v: string) =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          n.set(k, v);
          return n;
        },
        { replace: true },
      ),
    [setParams],
  );
  const urlU = params.get('u');
  const synced = useRef<{ init: boolean; pref: Underlying }>({ init: false, pref: u });
  useEffect(() => {
    const s = synced.current;
    const valid = urlU === 'BTC' || urlU === 'ETH';
    if (!s.init) {
      s.init = true;
      if (valid && urlU !== u) {
        s.pref = urlU as Underlying;
        setPref('underlying', urlU as Underlying);
        return;
      }
      s.pref = u;
      if (!valid) setParam('u', u);
      return;
    }
    if (u !== s.pref) {
      s.pref = u;
      const sel = useWorkspace.getState().selected;
      if (sel && !sel.startsWith(`${u}-`) && params.get('view') !== 'watch') select(null);
      if (urlU !== u) setParam('u', u);
    } else if (valid && urlU !== u) {
      s.pref = urlU as Underlying;
      setPref('underlying', urlU as Underlying);
    } else if (!valid) setParam('u', u);
  }, [urlU, u, setPref, setParam, select, params]);

  // Leaving Markets (for the Builder, say) and coming back by the rail lands on a bare URL. The focused contract lives
  // in the store; the expiry and view are remembered here and put back whenever the URL carries neither.
  useEffect(() => {
    if (params.has('exp') || params.has('view')) {
      lastSearch = new URLSearchParams(params);
      return;
    }
    if (!lastSearch) return;
    const n = new URLSearchParams(lastSearch);
    n.set('u', u);
    setParams(n, { replace: true });
  }, [params, setParams, u]);

  const rawView = params.get('view');
  const view: View = rawView === 'active' || rawView === 'watch' ? rawView : 'chain';

  // ---- Expiry: the front one unless the URL picks another ----
  const expiries = useExpiries(u);
  const wanted = params.get('exp');
  const expiry = expiries.some((e) => e.code === wanted) ? wanted : frontExpiry(expiries, now);
  const summary = expiries.find((e) => e.code === expiry);
  const stepExpiry = useCallback(
    (dir: 1 | -1) => {
      const i = expiries.findIndex((e) => e.code === expiry);
      const next = expiries[Math.max(0, Math.min(expiries.length - 1, i + dir))];
      if (next) setParam('exp', next.code);
    },
    [expiries, expiry, setParam],
  );

  // ---- Chain data (rebuilt per update, rows stay memoised) ----
  const chainAll = useMemo(() => (expiry ? buildChain(options, u, expiry) : []), [options, u, expiry]);
  const forward = useMemo(() => {
    const row = chainAll.find((r) => r.call ?? r.put);
    return (row?.call ?? row?.put)?.underlying_price ?? 0;
  }, [chainAll]);
  // "Near ATM" is sized by the market, not the panel: strikes within ±2σ of the forward, 1σ being this expiry's
  // ATM-implied move. A 4-hour daily shows a handful of strikes, a quarterly most of the ladder.
  const [tabRef, tabSize] = useChartSize<HTMLDivElement>();
  const move = summary ? expectedMove(forward, summary.atmIv, (summary.time - now) / MS_PER_YEAR) : null;
  const nearHalf = move ? NEAR_SIGMAS * move.usd : 0;
  const rows = useMemo(() => {
    if (prefs.strikeWindow !== 'near') return chainAll;
    return nearHalf > 0 ? strikesWithin(chainAll, forward, nearHalf) : nearTheMoney(chainAll, forward, NEAR_DEFAULT);
  }, [chainAll, forward, prefs.strikeWindow, nearHalf]);
  const { ivLo, ivHi, maxOi } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    let oi = 0;
    for (const r of chainAll) {
      for (const o of [r.call, r.put]) {
        if (!o) continue;
        const iv = shownIv(o);
        if (iv !== null) {
          lo = Math.min(lo, iv);
          hi = Math.max(hi, iv);
        }
        oi = Math.max(oi, o.open_interest ?? 0);
      }
    }
    return { ivLo: lo, ivHi: hi, maxOi: oi };
  }, [chainAll]);
  const holdings = useMemo(() => new Map(book.legs.map((l) => [l.instrument, l.side * l.qty])), [book.legs]);

  const selectedOpt = selected ? byName.get(selected) : undefined;

  // ---- Interaction ----
  const [sheetOpen, setSheetOpen] = useState(false);
  const [mobileSide, setMobileSide] = useState<'call' | 'put'>('call');
  // The sheet is a phone-only surface: drop it when the viewport grows so it doesn't reappear later.
  if (sheetOpen && !isMobile) setSheetOpen(false);
  const onPick = useCallback(
    (name: string) => {
      select(name);
    },
    [select],
  );
  // Chain clicks trade the click size (read at click time, so rows need not re-render on change).
  const onAdd = useCallback(
    (o: OptionData, side: 1 | -1) => {
      select(o.instrument_name);
      const ws = useWorkspace.getState();
      ws.addLeg(o, side, normalizeQty(o.underlying, ws.prefs.clickSize));
    },
    [select],
  );
  const onReduce = useCallback(
    (o: OptionData, side: 1 | -1) => {
      select(o.instrument_name);
      const ws = useWorkspace.getState();
      return ws.reduceLeg(o.instrument_name, side, normalizeQty(o.underlying, ws.prefs.clickSize));
    },
    [select],
  );
  // A leg row in the cart focuses its contract: the chain moves to the leg's expiry when it is this underlying's.
  const onFocusLeg = useCallback(
    (o: OptionData) => {
      select(o.instrument_name);
      if (o.underlying === u && params.get('view') !== 'watch' && params.get('view') !== 'active') setParam('exp', o.expiration);
    },
    [select, u, params, setParam],
  );
  useEffect(() => {
    if (!sheetOpen) return;
    // Escape meant for a popover or dialog stacked above the sheet should close that, not the sheet.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) setSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen]);
  useChainKeys({ active: view === 'chain', rows, forward, selected: selectedOpt ?? null, select, stepExpiry });

  // ---- Most active / watchlist ----
  const bucket = useNow(15_000);
  const rankBucket = Math.floor(bucket / 15_000);
  const rankedNames = useMemo(() => {
    if (view !== 'active') return [];
    return options
      .filter((o) => o.underlying === u)
      .sort((a, b) => liquidityScore(b) - liquidityScore(a))
      .map((o) => o.instrument_name);
    // Re-rank every 15 s so rows do not shuffle on each tick; options are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, u, rankBucket, options.length > 0]);
  const activeItems = useMemo(() => rankedNames.map((n) => byName.get(n)).filter((o): o is OptionData => !!o), [rankedNames, byName]);
  const watchItems = useMemo(() => watchlist.map((n) => byName.get(n)).filter((o): o is OptionData => !!o), [watchlist, byName]);

  // ---- Model reference curve of this expiry (Bates from min_days out, its own SVI fit below) ----
  const model = useModel(u).data;
  const chainRef = useMemo(() => (expiry ? getExpiryRef(options, u, expiry, model) : undefined), [options, u, expiry, model]);

  // The smile is opt-in context: the first frame is the underlying, the expiry and the ladder.
  const [smileOpen, setSmileOpen] = useStoredFlag('od.markets.smile.v3', false);

  const loading = options.length === 0;
  const offline = loading && status === 'offline';

  // The side panel (smile, then the book) exists only when it has something to show: a chain that does not need the
  // room gets it all.
  const hasLegs = book.legs.length > 0;
  const chainReady = view === 'chain' && !loading && !!expiry && rows.length > 0;
  const showSmile = !isMobile && chainReady && smileOpen && !!summary;
  const showSide = !isMobile && (hasLegs || showSmile);

  // Columns that fit the ladder's width; the rest are named in the Columns menu, never cut off at the edge.
  const side: Side = isMobile ? mobileSide : 'both';
  // A phone leaves Delta out: the price columns get the room, and the selection bar names the contract.
  const shownColumns = useMemo(() => fitColumns(isMobile ? prefs.columns.filter((c) => c !== 'delta') : prefs.columns, side, tabSize.w), [prefs.columns, side, tabSize.w, isMobile]);
  const hiddenColumns = useMemo(() => prefs.columns.filter((c) => !shownColumns.includes(c)), [prefs.columns, shownColumns]);

  const lo = chainAll[0]?.strike;
  const hi = chainAll[chainAll.length - 1]?.strike;
  const tracked = `Strikes tracked for this expiry: ${lo !== undefined && hi !== undefined ? `${int(lo)}–${int(hi)}` : 'none yet'}. This site follows every strike and expiry Deribit lists.`;
  const setView = (v: View) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.set('view', v);
        return n;
      },
      { replace: true },
    );
  const toolbar = (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-2 py-1">
      {view === 'chain' && isMobile && (
        <Segmented<'call' | 'put'>
          size="sm"
          label="Side"
          value={mobileSide}
          onChange={setMobileSide}
          options={[
            { value: 'call', label: 'Calls' },
            { value: 'put', label: 'Puts' },
          ]}
        />
      )}
      {view === 'chain' && (
        <Segmented
          size="sm"
          label="Strikes shown"
          value={prefs.strikeWindow}
          onChange={(v) => setPref('strikeWindow', v)}
          options={[
            { value: 'near', label: 'Near ATM', title: `Strikes within ±${NEAR_SIGMAS}σ of the forward${move ? ` (±${int(Math.round(NEAR_SIGMAS * move.usd))})` : ''}. ${tracked}` },
            { value: 'all', label: 'All strikes', title: tracked },
          ]}
        />
      )}
      <Segmented
        size="sm"
        label="Premium unit"
        value={prefs.unit}
        onChange={(v) => setPref('unit', v)}
        options={[
          { value: 'usd', label: 'USD' },
          { value: 'coin', label: 'Coin', title: `Premiums in ${u}, 4 decimals` },
        ]}
      />
      {view === 'chain' && (
        <Segmented
          size="sm"
          label="Bid and ask show"
          value={prefs.quoteMode}
          onChange={(v) => setPref('quoteMode', v)}
          options={[
            { value: 'price', label: 'Price' },
            { value: 'iv', label: 'IV' },
          ]}
        />
      )}
      {/* On a phone the switches fill the first row, so the list links start the second on the left. */}
      {!isMobile && <span className="ml-auto" />}
      {view === 'chain' && !isMobile && <ColumnsPopover hidden={hiddenColumns} />}
      {view === 'chain' && !isMobile && (
        <Button size="sm" variant="ghost" aria-pressed={smileOpen} onClick={() => setSmileOpen(!smileOpen)} title={smileOpen ? 'Hide the smile' : 'Show this expiry’s smile beside the chain'} className="aria-pressed:text-accent">
          <SmileGlyph />
          Smile
        </Button>
      )}
      {view === 'chain' && !isMobile && <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />}
      <ViewLinks view={view} onChange={setView} watchCount={watchlist.length} />
      {isMobile && hasLegs && (
        <Button size="sm" variant="primary" className="ml-auto coarse:h-[40px]" data-book-chip aria-haspopup="dialog" onClick={() => setSheetOpen(true)} title="The simulated book: nothing is sent to Deribit">
          Sim book ({book.legs.length})
        </Button>
      )}
    </div>
  );

  let content: ReactNode;
  if (offline) {
    content = (
      <Empty title="Can't reach the market feed">No data yet. Retrying.</Empty>
    );
  } else if (loading) {
    content = <ChainSkeleton />;
  } else if (view === 'chain') {
    content =
      !expiry || !rows.length ? (
        <Empty title={`No ${u} contracts`}>The feed has no listed expiries for {u} right now.</Empty>
      ) : (
        <ChainTable
          rows={rows}
          forward={forward}
          expiryLabel={`${u} ${expiryDate(expiry)}`}
          scrollKey={`${u}|${expiry}|${prefs.strikeWindow}`}
          columns={shownColumns}
          unit={prefs.unit}
          quoteMode={prefs.quoteMode}
          ivLo={ivLo}
          ivHi={ivHi}
          maxOi={maxOi}
          selected={selected}
          holdings={holdings}
          side={side}
          trade={!touch}
          onSelect={onPick}
          onAdd={onAdd}
          onReduce={onReduce}
        />
      );
  } else if (view === 'active') {
    content = (
      <ActiveTable
        items={activeItems}
        selected={selected}
        unit={prefs.unit}
        onSelect={onPick}
        empty={<Empty title={`No ${u} contracts`}>The feed has no contracts for {u} right now.</Empty>}
        footnote={<span>. By 24h premium traded; re-ranked every 15 s.</span>}
      />
    );
  } else {
    const missing = watchlist.length - watchItems.length;
    content = (
      <ActiveTable
        items={watchItems}
        selected={selected}
        unit={prefs.unit}
        onSelect={onPick}
        filterable={false}
        empty={
          <Empty title="Watchlist empty">Star contracts in Most active.</Empty>
        }
        footnote={missing > 0 ? <span>. {missing} watched contract{missing === 1 ? ' has' : 's have'} expired or fallen out of coverage.</span> : undefined}
      />
    );
  }

  const chainPanel = (
    <Panel className="h-full" bodyClassName="flex flex-col overflow-clip">
      {toolbar}
      <div ref={tabRef} id="markets-view" className="relative min-h-0 flex-1">
        {content}
      </div>
      {view === 'chain' &&
        !loading &&
        (touch ? (
          <TouchSelectionBar o={selectedOpt?.underlying === u ? selectedOpt : null} unit={prefs.unit} onAdd={onAdd} />
        ) : (
          <SelectionBar o={selectedOpt?.underlying === u ? selectedOpt : null} isMobile={isMobile} />
        ))}
    </Panel>
  );

  // The header answers "which expiry, and what is it doing" in two quiet lines: the expiry strip, then its key numbers.
  const header =
    view === 'chain' ? (
      <div className="flex shrink-0 flex-col gap-1.5 rounded-md border border-line bg-panel px-3 py-2">
        {summary && (
          <p className="text-[12px] text-muted">
            {UNDERLYING_NAME[u]} options for {chipDate(summary.code)}. {touch ? 'Tap a row to trade' : 'Click a bid or ask to trade'} (simulated).
          </p>
        )}
        {expiries.length > 0 ? (
          <ExpiryStrip expiries={expiries} value={expiry} now={now} onChange={(c) => setParam('exp', c)} />
        ) : (
          <div className="flex gap-1" aria-hidden="true">
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} className="od-skeleton h-8 w-[84px] rounded-[6px]" />
            ))}
          </div>
        )}
        {summary && chainAll.length > 0 ? (
          <ExpiryFacts
            rows={chainAll}
            expiry={summary.code}
            forward={forward}
            index={indexPrices[u]}
            atmIv={summary.atmIv}
            volumeUsd={summary.volumeUsd}
            oi={summary.openInterest}
            underlying={u}
            time={summary.time}
          />
        ) : (
          <div className="od-skeleton h-5 w-2/3 rounded" aria-hidden="true" />
        )}
      </div>
    ) : (
      <div className="flex shrink-0 items-baseline gap-2 rounded-md border border-line bg-panel px-3 py-2">
        <h1 className="text-[13px] font-semibold">{view === 'watch' ? 'Watchlist' : `Most active ${u}`}</h1>
        <p className="text-[12px] text-muted">{view === 'watch' ? 'BTC and ETH' : 'All expiries'}</p>
      </div>
    );

  if (isMobile) {
    return (
      <div className="flex h-full flex-col gap-1.5 p-1.5">
        {header}
        <div className="min-h-0 flex-1">{chainPanel}</div>
        {sheetOpen && (
          <>
            <div className="od-fade-in fixed inset-0 z-30 bg-bg/70" onClick={() => setSheetOpen(false)} aria-hidden="true" />
            <div role="dialog" aria-label="Simulated position cart" className="od-sheet-in fixed inset-x-0 bottom-0 z-30 flex h-[72dvh] flex-col gap-1.5 rounded-t-lg border-t border-line-strong bg-bg p-1.5 shadow-pop">
              <div className="mx-auto h-1 w-10 shrink-0 rounded-full bg-line-strong" aria-hidden="true" />
              <Button size="sm" className="self-end coarse:h-[40px] coarse:px-4" onClick={() => setSheetOpen(false)}>
                Close
              </Button>
              <div className="min-h-0 flex-1">
                <Cart onFocusLeg={onFocusLeg} selected={selected} chainUnderlying={u} />
              </div>
            </div>
          </>
        )}
      </div>
    );
  }

  // Desktop: the chain owns the page. A narrow side column appears for the smile (when asked for) and the simulated
  // book (once it has a leg), and goes again when neither is needed.
  return (
    <div className="flex h-full flex-col gap-1.5 p-1.5">
      {header}
      <div className={cx('grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-1.5', showSide ? 'grid-cols-[minmax(0,1fr)_clamp(300px,24vw,var(--side-w))]' : 'grid-cols-[minmax(0,1fr)]')}>
        <div className="min-h-0 min-w-0">{chainPanel}</div>
        {showSide && (
          <aside aria-label="Smile and simulated book" className="min-h-0 min-w-0">
            <div className="flex h-full min-h-0 flex-col gap-1.5">
              {showSmile && summary && (
                <div className={cx('min-h-0', hasLegs ? 'h-[clamp(200px,38%,320px)] shrink-0' : 'flex-1')}>
                  <ExpirySmile
                    rows={chainAll}
                    forward={forward}
                    atmIv={summary.atmIv}
                    time={summary.time}
                    expiryLabel={expiryShort(summary.code)}
                    models={model?.instruments}
                    expRef={chainRef}
                    minDays={model?.min_days}
                    selected={selectedOpt?.expiration === summary.code ? selectedOpt : null}
                    onSelect={select}
                  />
                </div>
              )}
              {hasLegs && (
                <div className="min-h-0 flex-1">
                  <Cart onFocusLeg={onFocusLeg} selected={selected} chainUnderlying={u} />
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
