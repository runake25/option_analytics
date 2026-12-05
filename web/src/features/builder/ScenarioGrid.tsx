import { useMemo } from 'react';
import { int } from '../../lib/format';
import { Pill, Segmented } from '../../ui/primitives';
import { useCellReadout, useScrollFade } from '../../ui/chart';
import { PIN, cx, signTone } from '../../ui/util';
import { scenarioMatrix, usd, worstOf, SCENARIO_MOVES, SCENARIO_SHIFTS, type BookPart } from './logic';

/** What the scenario grid values when no hedge is being previewed: the whole book or one of its legs. */
export type ScenarioScope = 'book' | 'leg';

const volLabel = (s: number) => `${s > 0 ? '+' : s < 0 ? '−' : ''}${Math.abs(s)} vol`;
const moveLabel = (m: number) => (m === 0 ? 'Spot' : `${m < 0 ? '−' : '+'}${Math.round(Math.abs(m) * 100)}%`);

interface Props {
  /** The whole book: options and the underlying held. */
  whole: BookPart;
  spot: number;
  /** Valuation time (unix ms): the date set under the payoff. */
  at: number;
  /** scenarioMatrix of the whole book at `at`, shared with the hedge list. */
  book: number[][];
  /** IV shift set under the payoff: its column is marked so slider and grid read as one control. */
  ivShift: number;
  /** Spot under the pointer on the payoff chart, if any: its nearest row is marked. */
  hoverSpot: number | null;
  scope: ScenarioScope;
  setScope: (s: ScenarioScope) => void;
  /** Each leg of the book on its own (options and the underlying). */
  parts: BookPart[];
  part: BookPart | null;
  setPart: (id: string) => void;
  /** The book with the hedge idea being previewed from the Hedge ideas list, if any. It takes over the grid. */
  preview: BookPart | null;
  /** While previewing: show the change versus the unhedged book instead of the hedged P&L. */
  diff: boolean;
  setDiff: (v: boolean) => void;
}

const SELECT = 'h-6 min-w-0 max-w-full flex-1 truncate rounded-[5px] border border-line bg-bg px-1.5 text-[12px] text-fg';

/**
 * The one spot-move x vol-shift grid of the builder. It values the whole book or one leg; while a hedge idea is
 * previewed (an explicit act in the Hedge ideas list) it values the book with that hedge instead. Every case goes
 * through scenarioMatrix, so they are directly comparable.
 */
export function ScenarioGrid({ whole, spot, at, book, ivShift, hoverSpot, scope, setScope, parts, part, setPart, preview, diff, setDiff }: Props) {
  const read = useCellReadout<[number, number], HTMLTableElement>();
  const scroller = useScrollFade<HTMLDivElement>();
  const shown = useMemo(() => {
    if (preview) return scenarioMatrix([...whole.legs, ...preview.legs], spot, at, [...whole.linear, ...preview.linear]);
    if (scope === 'leg' && part) return scenarioMatrix(part.legs, spot, at, part.linear);
    return book;
  }, [preview, scope, part, whole, spot, at, book]);
  const hedged = preview !== null;
  const cells = hedged && diff ? shown.map((r, i) => r.map((v, j) => v - book[i][j])) : shown;
  const max = Math.max(1, ...cells.flat().map(Math.abs));
  const worstBook = worstOf(book);
  const worstShown = worstOf(shown);
  // Nearest grid column to the slider's IV shift, when the shift is on the grid.
  const nearest = (xs: number[], x: number) => xs.reduce((b, v, i) => (Math.abs(v - x) < Math.abs(xs[b] - x) ? i : b), 0);
  const ivCol = ivShift >= SCENARIO_SHIFTS[0] - 2.5 && ivShift <= SCENARIO_SHIFTS[SCENARIO_SHIFTS.length - 1] + 2.5 ? nearest(SCENARIO_SHIFTS, ivShift) : -1;
  const move = hoverSpot !== null && spot > 0 ? hoverSpot / spot - 1 : null;
  const hoverRow = move !== null && move >= SCENARIO_MOVES[0] - 0.025 && move <= SCENARIO_MOVES[SCENARIO_MOVES.length - 1] + 0.025 ? nearest(SCENARIO_MOVES, move) : -1;
  const legView = !hedged && scope === 'leg' && part !== null;

  const tip = (i: number, j: number): string => {
    const where = `${moveLabel(SCENARIO_MOVES[i])}, ${volLabel(SCENARIO_SHIFTS[j])}`;
    if (hedged) return `${where}: book ${usd(book[i][j])}, with the previewed hedge ${usd(shown[i][j])}, change ${usd(shown[i][j] - book[i][j])}`;
    if (legView) return `${where}: this leg ${usd(shown[i][j])} of the book's ${usd(book[i][j])}`;
    return `${where}: ${usd(shown[i][j])}`;
  };

  const caption = hedged ? (diff ? 'Change in P&L from adding the previewed hedge' : 'P&L of the book with the previewed hedge') : legView ? `P&L of ${part.name} alone` : 'P&L of the whole book';

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5 p-2">
      {hedged ? (
        // Previewing: no subject picker here. The hedge was chosen in the Hedge ideas list and is ended there or in the preview bar.
        <div className="flex flex-wrap items-center gap-1.5 rounded-[5px] border border-warn/40 bg-warn/10 px-1.5 py-1">
          <Pill tone="warn">Book + previewed hedge</Pill>
          <span className="min-w-0 flex-1 truncate text-[12px] text-fg" title={preview.name}>
            {preview.name}
          </span>
          <Segmented
            size="sm"
            label="Previewed hedge values"
            value={diff ? 'diff' : 'pnl'}
            onChange={(v) => setDiff(v === 'diff')}
            options={[
              { value: 'pnl', label: 'Hedged P&L' },
              { value: 'diff', label: 'Change', title: 'Hedged minus unhedged P&L in each cell' },
            ]}
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Segmented<ScenarioScope>
            size="sm"
            label="Scenario subject"
            value={scope}
            onChange={setScope}
            options={[
              { value: 'book', label: 'Whole book' },
              { value: 'leg', label: 'One leg', title: 'One leg of the book on its own' },
            ]}
          />
          {legView && (
            <select aria-label="Leg" className={SELECT} value={part.id} onChange={(e) => setPart(e.target.value)}>
              {parts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-[11px] text-muted">
        <span>
          {caption}
          {ivCol >= 0 ? <span className="text-accent"> · IV-shift column marked</span> : <span className="text-warn"> · IV shift {volLabel(ivShift)} is off the grid</span>}
        </span>
        {(hedged || legView) && (
          <span className="num">
            Worst on grid{' '}
            {hedged && (
              <>
                <span className={signTone(worstBook)}>{usd(worstBook)}</span> <span aria-hidden>→</span>
                <span className="sr-only">to</span>{' '}
              </>
            )}
            <span className={signTone(worstShown)}>{usd(worstShown)}</span>
          </span>
        )}
      </div>
      <div ref={scroller} className="od-fade-r min-h-0 flex-1 overflow-auto">
        <table ref={read.grid} className="h-full w-full border-separate border-spacing-0.5 text-[12px]">
          <caption className="sr-only">{caption}, by spot move and implied volatility shift</caption>
          <thead>
            <tr>
              <th className={cx(PIN, 'h-5 bg-panel text-right text-[11px] font-normal text-muted')}>Spot move</th>
              {SCENARIO_SHIFTS.map((s, j) => (
                <th
                  key={s}
                  scope="col"
                  aria-current={j === ivCol ? 'true' : undefined}
                  title={j === ivCol ? 'Matches the IV shift set under the payoff' : undefined}
                  className={cx('num h-5 rounded-t-[3px] px-1.5 text-right text-[11px] font-normal', j === ivCol ? 'bg-accent/15 text-accent' : 'text-muted')}
                >
                  {volLabel(s)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cells.map((r, i) => (
              <tr key={SCENARIO_MOVES[i]}>
                <th
                  scope="row"
                  className={cx(
                    PIN,
                    'num rounded-l-[3px] pr-1.5 text-right font-normal whitespace-nowrap',
                    i === hoverRow ? 'bg-[color-mix(in_srgb,var(--accent)_15%,var(--panel))] text-accent' : cx('bg-panel', SCENARIO_MOVES[i] === 0 ? 'text-fg' : 'text-muted'),
                  )}
                >
                  {moveLabel(SCENARIO_MOVES[i])}
                  {SCENARIO_MOVES[i] !== 0 && <span className="sr-only"> {spot > 0 ? int(spot * (1 + SCENARIO_MOVES[i])) : ''}</span>}
                </th>
                {r.map((p, j) => (
                  <td
                    key={j}
                    title={tip(i, j)}
                    {...read.cell([i, j])}
                    className={cx(
                      'num rounded-[3px] px-1.5 py-0.5 text-right whitespace-nowrap',
                      signTone(p),
                      SCENARIO_MOVES[i] === 0 && SCENARIO_SHIFTS[j] === 0 && 'outline outline-1 outline-line-strong',
                      (j === ivCol || i === hoverRow) && 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_55%,transparent)]',
                    )}
                    style={{ background: `color-mix(in oklab, var(${p >= 0 ? '--pos' : '--neg'}) ${Math.round(Math.min(1, Math.abs(p) / max) * 35)}%, transparent)` }}
                  >
                    {usd(p)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* A touch has no title tooltip: the tapped cell's comparison shows here instead. */}
      {read.touch && read.at && <p className="num text-[12px] text-fg">{tip(read.at[0], read.at[1])}</p>}
    </div>
  );
}
