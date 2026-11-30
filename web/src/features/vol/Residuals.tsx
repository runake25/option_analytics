import { expiryLabel, int, signed } from '../../lib/format';
import type { ExpiryRef } from '../../lib/reference';
import { Empty, InfoTip, Panel } from '../../ui/primitives';
import { cx } from '../../ui/util';
import { FAIR_BAND_VP, type Slice } from '../../vol/smile';
import { sviAt } from './logic';
import { GuideLink } from '../guide/GuideLink';

const TH = 'px-1.5 py-1 text-right text-[11px] font-normal text-muted whitespace-nowrap';
const TD = 'num px-1.5 py-0.5 text-right';

/**
 * Mark IV against the focused expiry's SVI curve, one row per quoted strike. Numbers are right-aligned with fixed
 * decimals so they compare down a column; residuals inside the on-fit band are muted.
 */
export function Residuals({ slice, expRef, className }: { slice: Slice | undefined; expRef: ExpiryRef | undefined; className?: string }) {
  const rows = slice?.fit ? slice.points : [];
  const max = Math.max(1, ...rows.map((p) => Math.abs(p.residual ?? 0)));
  return (
    <Panel
      title={slice ? `Residuals, ${expiryLabel(slice.expiry)}` : 'Residuals'}
      className={className}
      actions={
        <>
          <InfoTip
            text={`Residual = market mark IV minus the SVI curve, in vol points. It shows how well one smooth curve describes the quotes. It is shape, not tradable edge: the fit is made from the same quotes. Residuals within ±${FAIR_BAND_VP} vol pts are "on fit" and shown muted; the bar is scaled to the largest residual. Under ${expRef?.minDays ?? 7} days this SVI curve is also the reference line on the Markets smile.`}
          />
          <GuideLink anchor="smile" />
        </>
      }
    >
      {!slice || !rows.length ? (
        <Empty title="No fitted expiry selected">Select a row in the surface or a chip in the smile.</Empty>
      ) : (
        <table className="w-full border-collapse text-[12px]">
          <thead className="sticky top-0 z-[1] bg-panel">
            <tr className="border-b border-line">
              <th className={cx(TH, 'text-left')}>Strike</th>
              <th className={TH}>Mark IV %</th>
              <th className={TH}>SVI IV %</th>
              <th className={TH} colSpan={2}>
                Residual, vol pts
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const r = p.residual ?? 0;
              const onFit = Math.abs(r) < FAIR_BAND_VP;
              const label = onFit ? 'on fit' : r > 0 ? 'above fit' : 'below fit';
              const w = (Math.min(max, Math.abs(r)) / max) * 50;
              return (
                <tr key={p.instrument} className="border-b border-line/50 hover:bg-raised/50">
                  <td className={cx('num px-1.5 py-0.5 whitespace-nowrap', p.isCall ? 'text-call' : 'text-put')}>
                    {int(p.strike)} {p.isCall ? 'C' : 'P'}
                  </td>
                  <td className={TD}>{p.markIv.toFixed(2)}</td>
                  <td className={cx(TD, 'text-muted')}>{sviAt(slice, p.k).toFixed(2)}</td>
                  <td className={cx(TD, onFit ? 'text-muted' : 'text-fg')} title={label}>
                    {signed(r)}
                    <span className="sr-only"> ({label})</span>
                  </td>
                  <td className="w-[52px] py-0.5 pr-1.5" aria-hidden="true">
                    <span className="relative block h-2.5">
                      <span className="absolute inset-y-0 left-1/2 w-px bg-line-strong" />
                      <span className={cx('absolute inset-y-0.5 rounded-[1px]', r >= 0 ? 'bg-accent/70' : 'bg-muted/60')} style={{ left: r >= 0 ? '50%' : `${50 - w}%`, width: `${w}%` }} />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
