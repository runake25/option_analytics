import { useMemo } from 'react';
import { dte, expiryLabel } from '../../lib/format';
import { fitNoiseVolPts, type ModelData } from '../../lib/useModel';
import { useNow } from '../../lib/useNow';
import { useScrollFade } from '../../ui/chart';
import { Term } from '../../ui/data';
import { Empty, InfoTip, Panel, Pill } from '../../ui/primitives';
import { PIN, cx } from '../../ui/util';
import { GuideLink } from '../guide/GuideLink';
import type { ExpiryRef } from '../../lib/reference';
import { FIT_STATUS, fitByExpiry, refStatus } from './fitQuality';

const TH0 = 'px-1.5 py-1 text-[11px] font-normal text-muted whitespace-nowrap';
const TH = `${TH0} text-right`;
const vp = (v: number | null) => (v === null ? '—' : v.toFixed(v < 10 ? 2 : 1));

/**
 * Per-expiry quality of the single Bates calibration: how many strikes are inside the calibrated region and the
 * RMSE there and across every strike. Under min_days the status is the SVI reference that replaces Bates as
 * the smile reference curve, with that fit's RMSE. Click a row to focus that expiry in the smile (when it has an SVI fit).
 */
export function FitByExpiry({
  model,
  refs,
  focus,
  canFocus,
  onFocus,
  className,
}: {
  model: ModelData | null;
  refs: Map<string, ExpiryRef>;
  focus: string | null;
  canFocus: (c: string) => boolean;
  onFocus: (c: string) => void;
  className?: string;
}) {
  const now = useNow(60_000);
  const flag = fitNoiseVolPts(model?.rmse_vol_pts);
  const rows = useMemo(() => (model ? fitByExpiry(model, now, flag) : []), [model, now, flag]);
  const minDays = model?.min_days ?? 7;
  const scroller = useScrollFade<HTMLDivElement>();
  return (
    <Panel
      title="Model fit by expiry"
      className={className}
      bodyRef={scroller}
      bodyClassName="od-fade-r"
      actions={
        <>
          <InfoTip
            label="About the fit by expiry"
            text={`One Bates parameter set is calibrated across every expiry of at least ${minDays} days, on out-of-the-money strikes with |delta| of 0.05 or more and a two-sided quote, weighted by vega. "In fit" counts the strikes inside that region (one out-of-the-money contract per strike). RMSE is mark IV minus model IV in vol points, over the calibrated strikes and over every strike. A status other than Fitted means the model curve should not be read as fair value there. The noise threshold is ${flag.toFixed(1)} vol points (the larger of 1 and twice the fit's RMSE). Under ${minDays} days Bates is not calibrated: the smile shows the expiry's own SVI fit as its reference curve instead ("SVI reference", with that fit's RMSE in vol points over the strikes it is read on), and under 6 hours nothing.`}
          />
          <GuideLink anchor="bates" />
        </>
      }
    >
      {!rows.length ? (
        <Empty title="No model fit yet">The per-expiry fit appears with the first Bates calibration.</Empty>
      ) : (
        <table className="w-full border-collapse text-[12px]">
          <thead className="sticky top-0 z-[2] bg-panel">
            <tr className="border-b border-line">
              <th className={cx(PIN, TH0, 'bg-panel text-left')}>Expiry</th>
              <th className={cx(TH, 'max-sm:hidden')}>
                <Term tip="Strikes inside the calibrated region / strikes with a model value">In fit</Term>
              </th>
              <th className={TH}>
                <Term tip="RMSE over calibrated strikes, vol points">RMSE fit</Term>
              </th>
              <th className={TH}>
                <Term tip="RMSE over every strike, vol points">RMSE all</Term>
              </th>
              <th className={cx(TH0, 'text-left')}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const ref = refs.get(r.expiry);
              const status = refStatus(r.status, ref) ?? r.status;
              const st = FIT_STATUS[status];
              const statusText = status === 'short' ? `${st.label} (<${minDays}d)` : st.label;
              const clickable = canFocus(r.expiry);
              const on = r.expiry === focus;
              return (
                <tr
                  key={r.expiry}
                  onClick={clickable ? () => onFocus(r.expiry) : undefined}
                  className={cx(
                    'border-b border-line/50',
                    on ? 'bg-[color-mix(in_srgb,var(--raised)_70%,var(--panel))]' : 'bg-panel',
                    clickable && 'cursor-pointer hover:bg-[color-mix(in_srgb,var(--raised)_50%,var(--panel))]',
                  )}
                  aria-selected={on || undefined}
                >
                  <td className={cx(PIN, 'bg-inherit px-1.5 py-0.5 whitespace-nowrap')}>
                    {clickable ? (
                      <button type="button" onClick={(e) => (e.stopPropagation(), onFocus(r.expiry))} className="num text-fg hover:underline" title="Focus this expiry in the smile">
                        {expiryLabel(r.expiry)}
                      </button>
                    ) : (
                      <span className="num">{expiryLabel(r.expiry)}</span>
                    )}{' '}
                    <span className="num text-[11px] text-muted">{Number.isFinite(r.days) ? dte(r.days) : ''}</span>
                  </td>
                  <td className="num px-1.5 py-0.5 text-right max-sm:hidden">
                    {r.inFit}/{r.strikes}
                  </td>
                  <td className="num px-1.5 py-0.5 text-right">{vp(r.rmseIn)}</td>
                  <td className={cx('num px-1.5 py-0.5 text-right', (r.rmseAll ?? 0) > flag && 'text-warn')}>{vp(r.rmseAll)}</td>
                  <td className="px-1.5 py-0.5">
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <InfoTip text={st.help} label={statusText}>
                        <Pill tone={st.tone}>{statusText}</Pill>
                      </InfoTip>
                      {ref?.svi && (
                        <Term tip="SVI fit RMSE over the strikes the reference is read on, vol points" className="num text-[11px] text-muted">
                          {ref.svi.rmse.toFixed(2)}
                        </Term>
                      )}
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
