import { useMemo } from 'react';
import type { Recommendation } from '../../hedge/types';
import { signed } from '../../lib/format';
import { legLabel } from '../../store/workspace';
import { Button, InfoTip } from '../../ui/primitives';
import { cx, signTone } from '../../ui/util';
import { GuideLink } from '../guide/GuideLink';
import { scenarioMatrix, usd, worstOf, type BookPart } from './logic';
import type { HedgeIdea } from './useHedgeIdeas';

interface Props {
  ideas: HedgeIdea[];
  /** The whole book: options and the underlying held. */
  whole: BookPart;
  spot: number;
  /** Valuation time of the scenario grid, so "worst on grid" matches it. */
  at: number;
  /** scenarioMatrix of the whole book at `at`. */
  book: number[][];
  /** Idea being previewed in the scenario grid and on the payoff, if any. */
  previewId: string | null;
  /** Starts previewing an idea, or stops (null). */
  onPreview: (id: string | null) => void;
  onAdd: (rec: Recommendation) => void;
  /** False while the book has no option legs. */
  hasBook: boolean;
}

const TH = 'px-1.5 py-1 text-[11px] font-normal text-muted whitespace-nowrap';

/** "Long 0.4 55,000 Put 27 Nov · Underlying / perp +0.23": what adding the idea puts in the book. */
export function HedgeLegsLine({ rec, className }: { rec: Recommendation; className?: string }) {
  return (
    <span className={cx('flex flex-wrap gap-x-2 text-[11px]', className)}>
      {rec.legs.map((l, i) =>
        l.kind === 'option' ? (
          <span key={i} className="whitespace-nowrap">
            <span className={l.leg.side === 1 ? 'text-call' : 'text-put'}>{l.leg.side === 1 ? 'Long' : 'Short'}</span> <span className="num">{+l.leg.qty.toFixed(3)}</span>{' '}
            <span className="text-muted">{legLabel(l.leg.instrument)}</span>
          </span>
        ) : (
          <span key={i} className="whitespace-nowrap">
            <span className="text-fg">{l.qty > 0 ? 'Long' : 'Short'}</span> <span className="num">{+Math.abs(l.qty).toFixed(3)}</span> <span className="text-muted">underlying / perp</span>
          </span>
        ),
      )}
    </span>
  );
}

/** Ranked hedges as one dense table: each idea's numbers after adding it, a Preview toggle and Add. */
export function HedgeIdeas({ ideas, whole, spot, at, book, previewId, onPreview, onAdd, hasBook }: Props) {
  const worstBook = worstOf(book);
  const worstAfter = useMemo(
    () => ideas.map((h) => worstOf(scenarioMatrix([...whole.legs, ...h.legs], spot, at, [...whole.linear, ...h.linear]))),
    [ideas, whole, spot, at],
  );

  if (!hasBook) return <p className="p-2.5 text-[12px] text-muted">Add option legs to see hedge ideas for this book.</p>;
  if (!ideas.length) return <p className="p-2.5 text-[12px] text-muted">No hedge ideas for this book right now.</p>;

  return (
    <div className="@container">
      <p className="flex items-center gap-x-1.5 px-2.5 pt-1.5 pb-1 text-[11px] text-muted">
        <span className="min-w-0 flex-1">Ranked by risk removed per dollar. Numbers are the book's after adding each idea. Preview to see one in Scenarios and on the payoff.</span>
        <InfoTip text="Ideas come from the live chain with Black-76 greeks, or the calibrated model's deltas when available. Worst is the lowest P&L in the scenario grid on the date set under the payoff. Underlying / perp legs are added to the book as a perpetual position at the index." />
        <GuideLink anchor="hedges" />
      </p>
      <p className="px-2.5 pb-1.5 text-[11px] text-muted">
        Sizes are computed, not fixed lots: delta, gamma and vega hedges are sized to cancel that exposure of the whole book (rounded to the exchange minimum). Crash and rally protection is sized so the
        loss in a 20% move falls to half of the current loss (or your cap), so a small book can need a fractional size. Open the i beside an idea for its arithmetic.
      </p>
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr className="border-y border-line">
            <th className={cx(TH, 'w-full pl-2.5 text-left')}>Idea</th>
            <th className={cx(TH, 'text-right')}>Cost</th>
            <th className={cx(TH, 'hidden text-right @min-[460px]:table-cell')}>Delta</th>
            <th className={cx(TH, 'hidden text-right @min-[540px]:table-cell')}>Vega</th>
            <th className={cx(TH, 'text-right')} title={`Worst on the scenario grid; the book alone: ${usd(worstBook)}`}>
              Worst <span className={cx('num', signTone(worstBook))}>({usd(worstBook)})</span>
              <span className="sr-only"> for the book alone</span>
            </th>
            <th className={cx(TH, 'pr-2.5 text-right')}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {ideas.map((h, i) => {
            const on = h.rec.id === previewId;
            return (
              <tr key={h.rec.id} className={cx('border-b border-line/60 align-top', on ? 'bg-warn/10' : 'hover:bg-raised/50')}>
                <td className={cx('max-w-0 py-1 pr-1.5 pl-2.5', on && 'shadow-[inset_3px_0_0_var(--warn)]')}>
                  <div className="flex items-center gap-1">
                    <span className="truncate font-medium text-fg" title={h.rec.title}>
                      {h.rec.title}
                    </span>
                    <InfoTip
                      label={`Why: ${h.rec.title}`}
                      text={
                        <>
                          {h.rec.rationale}
                          {h.rec.warnings.length > 0 && <span className="mt-1 block text-warn">{h.rec.warnings.join(' ')}</span>}
                        </>
                      }
                    />
                    {h.rec.warnings.length > 0 && <span className="hidden shrink-0 text-[11px] text-warn @min-[460px]:inline">{h.rec.warnings.length === 1 ? '1 note' : `${h.rec.warnings.length} notes`}</span>}
                  </div>
                  <HedgeLegsLine rec={h.rec} />
                </td>
                <td className="num px-1.5 py-1 text-right whitespace-nowrap">{h.rec.costUsd >= 0 ? usd(h.rec.costUsd, false) : <span className="text-pos">Cr {usd(-h.rec.costUsd, false)}</span>}</td>
                <td className="num hidden px-1.5 py-1 text-right whitespace-nowrap @min-[460px]:table-cell">{signed(h.rec.greeksAfter.delta)}</td>
                <td className="num hidden px-1.5 py-1 text-right whitespace-nowrap @min-[540px]:table-cell">{usd(h.rec.greeksAfter.vega)}</td>
                <td className={cx('num px-1.5 py-1 text-right whitespace-nowrap', signTone(worstAfter[i]))}>{usd(worstAfter[i])}</td>
                <td className="py-1 pr-2.5 pl-1.5">
                  <div className="flex flex-col items-end gap-1 @min-[460px]:flex-row @min-[460px]:justify-end">
                    <Button
                      size="sm"
                      variant={on ? 'default' : 'ghost'}
                      aria-pressed={on}
                      onClick={() => onPreview(on ? null : h.rec.id)}
                      title={on ? 'Stop previewing this hedge' : 'Show this hedge in Scenarios and on the payoff without changing the book'}
                      className={on ? 'border-warn/50 text-warn' : undefined}
                    >
                      {on ? 'Previewing' : 'Preview'}
                    </Button>
                    <Button size="sm" variant="primary" disabled={!h.canAdd} onClick={() => onAdd(h.rec)} title="Add this hedge's legs to the book">
                      Add
                    </Button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
