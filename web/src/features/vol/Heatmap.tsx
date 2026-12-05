import { useMemo, useState } from 'react';
import { expiryLabel, int } from '../../lib/format';
import { useMedia } from '../../lib/useMedia';
import { usePrefs } from '../../store/workspace';
import { Empty, InfoTip, Panel, Segmented } from '../../ui/primitives';
import { useCellReadout, useScrollFade } from '../../ui/chart';
import { PIN, cx, heat, unit } from '../../ui/util';
import type { Slice } from '../../vol/smile';
import { ATM_COL, COLS, DELTA_COLS, RATIO_COLS, buildGrid, deltaLabel, type ColumnMode } from './logic';
import { GuideLink } from '../guide/GuideLink';

/**
 * Extrapolated cells (beyond the strikes quoted for that expiry): the heat colour faded into the panel, plus a corner
 * marker, so they read apart without relying on colour and the number stays unobstructed.
 */
const fade = (c: string) => `color-mix(in oklab, ${c} 38%, var(--panel))`;

/** Small triangle in a cell's top-left corner: the shape cue for an extrapolated value. */
function ExtrapMark() {
  return <span aria-hidden="true" className="pointer-events-none absolute top-0 left-0 size-0 border-t-[8px] border-r-[8px] border-t-fg/70 border-r-transparent" />;
}

const ALL = Array.from({ length: COLS }, (_, j) => j);
/** On a phone every other column, keeping ATM (odd), so the whole surface fits without scrolling sideways. */
const PHONE = ALL.filter((j) => j % 2 === ATM_COL % 2);

export function Heatmap({ slices, focus, onSelect, u }: { slices: Slice[]; focus: string | null; onSelect: (code: string) => void; u: string }) {
  const [mode, setMode] = useState<ColumnMode>('moneyness');
  const read = useCellReadout<[number, number]>();
  const scroller = useScrollFade<HTMLDivElement>();
  const dark = usePrefs().theme === 'dark';
  const phone = useMedia('(max-width: 639px)');
  const cols = phone ? PHONE : ALL;
  const grid = `${phone ? '68px' : '104px'} repeat(${cols.length}, minmax(36px, 1fr))`;
  const { rows, lo, hi, loClipped, hiClipped } = useMemo(() => buildGrid(slices, mode), [slices, mode]);
  const focusRow = rows.find((r) => r.slice.expiry === focus) ?? rows[0];

  const header = (j: number): string => {
    if (mode === 'delta') return deltaLabel(DELTA_COLS[j]);
    if (mode === 'strike') return focusRow ? int(Math.round(focusRow.cells[j].strike / 100) * 100) : '';
    return `${Math.round(RATIO_COLS[j] * 100)}%`;
  };

  const hc = read.at ? rows[read.at[0]]?.cells[read.at[1]] : null;
  const hs = read.at ? rows[read.at[0]]?.slice : null;

  return (
    <Panel
      title="Implied volatility surface"
      actions={
        <>
          <Segmented
            label="Column labels"
            size="sm"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'moneyness', label: 'Moneyness', title: 'Strike as a percent of the forward (K/F)' },
              { value: 'delta', label: 'Delta-ish', title: 'Columns at fixed deltas, e.g. 25Δ put and call' },
              { value: 'strike', label: 'Strike labels', title: 'Strike levels for the selected expiry' },
            ]}
          />
          <InfoTip text="Each cell is the SVI fitted implied vol at that point for that expiry. Faded cells with a corner marker lie beyond the strikes actually quoted for that expiry, so the curve is extrapolating there and the number is not a market quote. The colour scale spans roughly the 5th to 95th percentile of the cells inside quoted strikes; values beyond it show in the end colour, but every cell prints its exact number. Click a row to inspect it below." />
          <GuideLink anchor="surface" />
        </>
      }
    >
      {rows.length === 0 ? (
        <Empty title="No fitted expiries yet" />
      ) : (
        <div className="p-2.5">
          <div ref={scroller} className="od-fade-r overflow-x-auto pb-1">
            <div ref={read.grid} role="table" aria-label={`${u} implied volatility surface`} className="sm:min-w-[640px]">
              <div role="row" className="grid gap-px pb-1" style={{ gridTemplateColumns: grid }}>
                <div role="columnheader" className={cx(PIN, 'bg-panel text-[11px] text-muted')}>
                  Expiry
                </div>
                {cols.map((j) => (
                  <div key={j} role="columnheader" className={cx('num text-center text-[11px]', j === ATM_COL ? 'font-semibold text-fg' : 'text-muted')}>
                    {j === ATM_COL && mode === 'moneyness' ? 'ATM' : header(j)}
                  </div>
                ))}
              </div>
              {rows.map((r, i) => (
                <div key={r.slice.expiry} role="row" className="grid gap-px" style={{ gridTemplateColumns: grid }}>
                  <button
                    type="button"
                    role="rowheader"
                    aria-pressed={r.slice.expiry === focus}
                    onClick={() => onSelect(r.slice.expiry)}
                    className={cx(PIN, 'flex items-center justify-between gap-1 whitespace-nowrap rounded-[3px] px-1.5 text-left text-[12px] hover:bg-raised', r.slice.expiry === focus ? 'bg-raised text-fg ring-1 ring-accent' : 'bg-panel text-muted')}
                  >
                    <span>{expiryLabel(r.slice.expiry)}</span>
                    <span className="num text-[11px] text-faint max-sm:hidden">{r.slice.days < 1 ? `${Math.max(1, Math.round(r.slice.days * 24))}h` : `${Math.round(r.slice.days)}d`}</span>
                  </button>
                  {cols.map((j) => {
                    const c = r.cells[j];
                    const t = unit(c.iv, lo, hi);
                    const light = dark && t < 0.72;
                    return (
                      <button
                        key={j}
                        type="button"
                        role="cell"
                        tabIndex={-1}
                        onClick={() => onSelect(r.slice.expiry)}
                        {...read.cell([i, j])}
                        title={c.extrap ? `${c.iv.toFixed(2)}%, extrapolated beyond quoted strikes` : undefined}
                        aria-label={c.extrap ? `${c.iv.toFixed(0)}%, extrapolated` : undefined}
                        className={cx('num relative h-6 text-center text-[11px] lg:h-8 lg:text-[12px] 2xl:h-9 coarse:min-h-[24px]', j === ATM_COL && 'shadow-[inset_1px_0_0_var(--fg),inset_-1px_0_0_var(--fg)]', r.slice.expiry === focus && 'brightness-110')}
                        style={
                          c.extrap
                            ? { backgroundColor: fade(heat(t)), color: 'var(--muted)' }
                            : { backgroundColor: heat(t), color: light ? 'var(--fg)' : dark ? 'var(--bg)' : 'var(--fg)', textShadow: light ? '0 0 3px rgb(0 0 0 / 0.55)' : 'none' }
                        }
                      >
                        {c.extrap && <ExtrapMark />}
                        {c.iv.toFixed(0)}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted">
              <span className="num">
                {loClipped && '≤'}
                {lo}%
              </span>
              <span className="heat-ramp h-2.5 w-40 rounded-sm" aria-hidden />
              <span className="num">
                {hi}%{hiClipped && '+'}
              </span>
              <span>IV, scale clipped to the 5th to 95th percentile of quoted cells</span>
            </span>
            <span className="flex items-center gap-1.5 text-muted">
              <span className="relative inline-block h-3.5 w-6 rounded-[2px]" style={{ backgroundColor: fade(heat(0.5)) }} aria-hidden>
                <ExtrapMark />
              </span>
              <span>extrapolated, outside quoted strikes</span>
            </span>
          </div>
          <div className="num mt-1 min-h-[36px] text-[12px] text-muted sm:min-h-[18px]" aria-live="off">
            <span>
              {hc && hs ? (
                <>
                  <span className="text-fg">{expiryLabel(hs.expiry)}</span>, {hs.days.toFixed(1)} days, strike <span className="text-fg">{int(Math.round(hc.strike))}</span> ({(Math.exp(hc.k) * 100).toFixed(1)}% of forward), SVI IV <span className="text-fg">{hc.iv.toFixed(2)}%</span>
                  {hc.extrap && <span className="text-warn">, extrapolated beyond quoted strikes ({int(Math.round(hs.forward * Math.exp(hs.kLo)))} to {int(Math.round(hs.forward * Math.exp(hs.kHi)))} quoted)</span>}
                </>
              ) : (
                '\u00a0'
              )}
            </span>
          </div>
        </div>
      )}
    </Panel>
  );
}
