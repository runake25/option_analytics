import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { MAX_BOOKS, usePrefs, useActiveBook, useWorkspace } from '../../store/workspace';
import type { Recommendation } from '../../hedge/types';
import { Button, InfoTip, Panel, Pill, Segmented } from '../../ui/primitives';
import { cx } from '../../ui/util';
import { GuideLink } from '../guide/GuideLink';
import { AllBooks } from '../desk/DeskPage';
import { BookBar, BuilderViews } from './BookBar';
import { PayoffControls } from './Controls';
import { HedgeIdeas, HedgeLegsLine } from './HedgeIdeas';
import { LegsTable } from './LegsTable';
import { bookParts, bookPnlAt, DAY_MS, scenarioMatrix, usd, type BookPart } from './logic';
import { PayoffChart, type PayoffOverlay } from './PayoffChart';
import { ScenarioGrid, type ScenarioScope } from './ScenarioGrid';
import { decodeSharedBook } from './share';
import { StrategyPicker } from './StrategyPicker';
import { Summary } from './Summary';
import { useBuilder } from './useBuilder';
import { useHedgeIdeas } from './useHedgeIdeas';
import { useMedia } from '../../lib/useMedia';


type Slot = 'scenarios' | 'hedges';

const EMPTY_STEPS: [string, string][] = [
  ['Pick a strategy below', 'or click a bid or ask in Markets. Strikes are solved on the live chain for the expiry you choose.'],
  ['Shape it', 'in the legs table: flip a side, change sizes, remove legs. Payoff, risk and scenarios update live.'],
  ['Stress and hedge it', 'with the scenario grid and hedge ideas. Preview an idea on the payoff before adding it.'],
];

/**
 * The Builder has two views of the same workspace: one book (payoff, risk, scenarios, hedges) and every book at once
 * (what was the Desk). `?view=books` picks the second.
 */
export default function BuilderPage() {
  const [params] = useSearchParams();
  return params.get('view') === 'books' ? <AllBooks bar={<AllBooksBar />} /> : <BookView />;
}

/** The bar of the All books view: the same view switch as the book bar, and a new book. */
function AllBooksBar() {
  const createBook = useWorkspace((s) => s.createBook);
  const [, setParams] = useSearchParams();
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-1.5">
      <BuilderViews />
      <Pill tone="accent" title="Nothing here is sent to an exchange.">Simulated</Pill>
      <span className="ml-auto" />
      <Button
        size="sm"
        onClick={() => {
          createBook();
          setParams({}, { replace: true });
        }}
        title="Start an empty book and open it"
      >
        + New book
      </Button>
    </div>
  );
}

function BookView() {
  const b = useBuilder();
  const book = useActiveBook();
  const prefs = usePrefs();
  useDocumentTitle(`${book.name} · Builder`);
  const createBook = useWorkspace((s) => s.createBook);
  const [params, setParams] = useSearchParams();
  const sharePayload = params.get('share');
  const shared = useMemo(() => (sharePayload ? decodeSharedBook(sharePayload) : null), [sharePayload]);
  const clearShare = () =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete('share');
        return next;
      },
      { replace: true },
    );
  const openShared = () => {
    if (!shared) return;
    // At the book limit createBook only shows a toast: keep the link so it can be opened after deleting a book.
    const atLimit = useWorkspace.getState().books.length >= MAX_BOOKS;
    createBook(shared.name, shared.legs);
    if (!atLimit) clearShare();
  };
  const [day, setDay] = useState(0);
  const [iv, setIv] = useState(0);
  const desktop = useMedia('(min-width: 1024px)');
  const empty = book.legs.length === 0;
  const dayOffset = Math.min(day, b.maxDays);
  // The scenario grid and hedge list share one valuation time: the date set under the payoff.
  // Rounded to the minute so live ticks don't recompute the grids every second.
  const minute = Math.floor(Date.now() / 60_000) * 60_000;
  const at = Math.min(b.horizon, minute + dayOffset * DAY_MS);

  // The whole book (options plus the underlying held) and each of its legs, as parts the views can value.
  const whole = useMemo((): BookPart => ({ id: 'book', name: 'Whole book', legs: b.active, linear: b.linear, color: 'var(--fg)' }), [b.active, b.linear]);
  const parts = useMemo(() => bookParts(b.active, b.perps), [b.active, b.perps]);
  // One valuation of the whole book on the grid, shared by Scenarios and Hedge ideas.
  const bookGrid = useMemo(() => scenarioMatrix(b.active, b.spot, at, b.linear), [b.active, b.spot, at, b.linear]);
  // Practical companions to max loss: P&L at expiry if spot is 20% lower or higher.
  const tails = useMemo(() => {
    if (!(b.active.length || b.linear.length) || !(b.spot > 0)) return null;
    const v = { spot: b.spot, at: b.horizon };
    return { down: bookPnlAt(b.active, b.spot * 0.8, v, b.linear), up: bookPnlAt(b.active, b.spot * 1.2, v, b.linear) };
  }, [b.active, b.linear, b.spot, b.horizon]);
  const [hoverSpot, setHoverSpot] = useState<number | null>(null);
  const { ideas, add } = useHedgeIdeas(b.spot, b.underlying);
  const [scope, setScope] = useState<ScenarioScope>('book');
  const [partId, setPartId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [diff, setDiff] = useState(false);
  const part = parts.find((p) => p.id === partId) ?? parts[0] ?? null;
  // A hedge is previewed only when the user picks it in Hedge ideas; it ends with Stop, Add, Escape or when the idea goes away.
  const idea = ideas.find((h) => h.rec.id === previewId) ?? null;
  const previewPart = useMemo((): BookPart | null => (idea ? { id: idea.rec.id, name: idea.rec.title, legs: idea.legs, linear: idea.linear, color: 'var(--warn)' } : null), [idea]);
  const tall = useMedia('(min-height: 1000px)');
  const [slot, setSlot] = useState<Slot>('scenarios');
  const preview = (id: string | null) => {
    setPreviewId(id);
    // In the tabbed slot, show the grid the preview fills; the chart overlay shows it too.
    if (id) setSlot('scenarios');
  };
  const addIdea = (rec: Recommendation) => {
    add(rec);
    setPreviewId(null);
  };
  useEffect(() => {
    if (!idea) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPreviewId(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [idea]);
  const overlay = useMemo((): PayoffOverlay | null => {
    if (idea) return { legs: [...b.active, ...idea.legs], linear: [...b.linear, ...idea.linear], label: 'Book + previewed hedge, at expiry', color: 'var(--warn)', fit: true };
    if (scope === 'leg' && part) return { legs: part.legs, linear: part.linear, label: `${part.name} at expiry`, color: part.color };
    return null;
  }, [idea, scope, part, b.active, b.linear]);

  const legsPanel: ReactNode = (
    <Panel className="shrink-0 lg:max-h-[42%]" title="Legs" bodyClassName={desktop ? undefined : 'overflow-visible'}>
      <LegsTable legs={b.priced} perps={b.perps} unit={prefs.unit} missing={b.missing} expired={b.expired} ready={b.ready} mixed={b.priced.length !== b.active.length} underlying={b.underlying} />
    </Panel>
  );
  const summaryPanel: ReactNode = (
    <Panel className="shrink-0" title="Risk and return" bodyClassName="overflow-visible">
      <Summary analysis={b.analysis} netCost={b.netCost} fees={b.fees} pnl={b.pnl} spot={b.spot} active={b.active} greeks={b.greeks} tails={tails} />
    </Panel>
  );
  const payoffPanel: ReactNode = (
    <Panel
      className={desktop ? 'min-h-[260px] flex-1' : 'shrink-0'}
      title="Payoff"
      bodyClassName="flex flex-col overflow-hidden"
      actions={
        <span className="text-[12px] text-muted">
          Hover for P&L
          <InfoTip text="The solid line is P&L at the first expiry. The dashed line is P&L on the date you pick with the slider, at the IV shift you pick. Both are net of estimated fees. Choosing One leg in Scenarios, or previewing a hedge idea, draws its at-expiry P&L as a third line." />
        </span>
      }
    >
      <div className={desktop ? 'min-h-0 flex-1 px-2 pt-2' : 'px-2 pt-2'}>
        <PayoffChart legs={b.active} linear={b.linear} spot={b.spot} horizon={b.horizon} dayOffset={dayOffset} ivShift={iv} breakevens={b.analysis?.breakevens ?? []} height={desktop ? 'fill' : 300} overlay={overlay} onHoverSpot={setHoverSpot} />
      </div>
      <PayoffControls day={dayOffset} setDay={setDay} maxDays={b.maxDays} iv={iv} setIv={setIv} active={b.active} />
    </Panel>
  );
  const scenarioActions: ReactNode = (
    <span className="flex items-center gap-2 text-[12px] text-muted">
      <span>
        On the payoff date
        <InfoTip text="P&L by spot move (rows) and implied-vol shift (columns), valued on the date set under the payoff, net of fees. The column nearest the payoff's IV shift is marked, and hovering the payoff marks the nearest spot row. One leg shows a single leg here and on the payoff; previewing a hedge idea shows the book with that hedge. Hover a cell for the comparison with the whole book." />
      </span>
      <GuideLink anchor="scenarios" />
    </span>
  );
  const scenarioBody: ReactNode = (
    <ScenarioGrid
      whole={whole}
      spot={b.spot}
      at={at}
      book={bookGrid}
      ivShift={iv}
      hoverSpot={hoverSpot}
      scope={scope}
      setScope={setScope}
      parts={parts}
      part={part}
      setPart={setPartId}
      preview={previewPart}
      diff={diff}
      setDiff={setDiff}
    />
  );
  const hedgeBody: ReactNode = (
    <HedgeIdeas ideas={ideas} whole={whole} spot={b.spot} at={at} book={bookGrid} previewId={idea?.rec.id ?? null} onPreview={preview} onAdd={addIdea} hasBook={b.active.length > 0} />
  );
  // One unmistakable state for a preview: grid, payoff line and list row all point back to this bar.
  const previewBar: ReactNode = idea && (
    <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warn/40 bg-warn/10 px-3 py-1.5 text-[12px]">
      <Pill tone="warn">Previewing hedge idea</Pill>
      <span className="font-medium text-fg">{idea.rec.title}</span>
      <HedgeLegsLine rec={idea.rec} />
      <span className="num text-muted">
        {idea.rec.costUsd >= 0 ? 'cost' : 'credit'} <span className="text-fg">{usd(Math.abs(idea.rec.costUsd), false)}</span>
      </span>
      <span className="text-muted max-xl:hidden">Shown in Scenarios and as the amber payoff line. The book is unchanged until you add it.</span>
      <span className="ml-auto flex gap-1.5">
        <Button size="sm" variant="primary" disabled={!idea.canAdd} onClick={() => addIdea(idea.rec)}>
          Add to book
        </Button>
        <Button size="sm" onClick={() => setPreviewId(null)} title="Stop previewing (Esc)">
          Stop preview
        </Button>
      </span>
    </div>
  );
  // Tall desktops show Scenarios and Hedge ideas stacked; shorter ones give them one tabbed slot so the grid keeps its height.
  const slotTabs: ReactNode = (
    <Segmented<Slot>
      size="sm"
      label="Scenarios or hedge ideas"
      value={slot}
      onChange={setSlot}
      options={[
        { value: 'scenarios', label: 'Scenarios' },
        { value: 'hedges', label: ideas.length ? `Hedge ideas (${ideas.length})` : 'Hedge ideas' },
      ]}
    />
  );
  const rightColumn: ReactNode = tall ? (
    <>
      <Panel className="min-h-[340px] flex-1" title="Scenarios" bodyClassName="overflow-hidden" actions={scenarioActions}>
        {scenarioBody}
      </Panel>
      <Panel className="max-h-[42%] shrink-0" title="Hedge ideas">
        {hedgeBody}
      </Panel>
    </>
  ) : (
    <Panel className="min-h-[340px] flex-1" title={slotTabs} bodyClassName={slot === 'scenarios' ? 'overflow-hidden' : undefined} actions={slot === 'scenarios' ? scenarioActions : undefined}>
      {slot === 'scenarios' ? scenarioBody : hedgeBody}
    </Panel>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {sharePayload && !shared && (
        <div role="status" className="flex flex-wrap items-center gap-2 border-b border-line bg-raised px-3 py-1.5 text-[13px]">
          <span className="min-w-0 flex-1">This share link is invalid, damaged or too large, so nothing was loaded.</span>
          <Button size="sm" variant="ghost" onClick={clearShare}>
            Dismiss
          </Button>
        </div>
      )}
      {shared && (
        <div role="status" className="flex flex-wrap items-center gap-2 border-b border-line bg-raised px-3 py-1.5 text-[13px]">
          <span className="min-w-0 flex-1 truncate">
            Shared book “{shared.name}” with {shared.legs.length} {shared.legs.length === 1 ? 'leg' : 'legs'}.
          </span>
          <Button size="sm" variant="primary" onClick={openShared}>
            Open as new book
          </Button>
          <Button size="sm" variant="ghost" onClick={clearShare}>
            Dismiss
          </Button>
        </div>
      )}
      <BookBar />
      {!empty && previewBar}
      {!empty && !b.ready ? (
        // A reload while the feed connects: the legs are safe, they just have no prices yet. Say so instead of drawing
        // a book that looks expired with a P&L of zero.
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 p-1.5">
          <Panel title="Waiting for live quotes" className="flex-1" bodyClassName="flex flex-col gap-3 p-3">
            <p className="text-[13px] text-muted">
              {book.legs.length} simulated {book.legs.length === 1 ? 'leg' : 'legs'} in {book.name}, saved in this browser. Payoff, risk and scenarios appear as soon as the Deribit feed delivers its first snapshot.
            </p>
            <div className="grid flex-1 grid-cols-[minmax(0,1fr)_var(--side-w)] gap-3 max-lg:grid-cols-1" aria-hidden="true">
              <div className="od-skeleton min-h-[240px] rounded-md" />
              <div className="flex flex-col gap-2">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="od-skeleton h-6 rounded" style={{ opacity: 1 - i / 7 }} />
                ))}
              </div>
            </div>
          </Panel>
        </div>
      ) : empty ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto p-1.5">
          <Panel title="This book is empty" className={desktop ? 'min-h-[520px] flex-1' : undefined} bodyClassName={desktop ? 'flex flex-col' : 'overflow-visible'}>
            <div className={cx('flex flex-col gap-3 p-3', desktop && 'min-h-0 flex-1')}>
              <ol className="grid gap-2 text-[12px] text-muted sm:grid-cols-3">
                {EMPTY_STEPS.map(([title, text], i) => (
                  <li key={title} className="flex gap-2 rounded-md border border-line px-2.5 py-2">
                    <span className="num grid size-5 shrink-0 place-items-center rounded-full bg-accent/15 text-[11px] font-semibold text-accent">{i + 1}</span>
                    <span>
                      <span className="font-medium text-fg">{title}</span> {text}
                    </span>
                  </li>
                ))}
              </ol>
              <GuideLink anchor="builder" label="How the builder works" className="self-start" />
              <StrategyPicker fill={desktop} />
            </div>
          </Panel>
        </div>
      ) : desktop ? (
        // Desktop: what you edit and what it does on the left, the payoff growing into the remaining height;
        // numbers, the one scenario grid and the hedge list that drives it on the right.
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_var(--side-w)] grid-rows-[minmax(0,1fr)] gap-1.5 p-1.5">
          <div className="flex min-h-0 min-w-0 flex-col gap-1.5">
            {legsPanel}
            {payoffPanel}
          </div>
          <div className="flex min-h-0 min-w-0 flex-col gap-1.5 overflow-y-auto">
            {summaryPanel}
            {rightColumn}
          </div>
        </div>
      ) : (
        // Phones and tablets: the legs you edit first, then what they do, then suggestions.
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-1.5">
          {legsPanel}
          {summaryPanel}
          {payoffPanel}
          <Panel className="h-[400px] shrink-0" title="Scenarios" bodyClassName="overflow-hidden" actions={scenarioActions}>
            {scenarioBody}
          </Panel>
          <Panel className="shrink-0" title="Hedge ideas" bodyClassName="overflow-visible">
            {hedgeBody}
          </Panel>
        </div>
      )}
    </div>
  );
}
