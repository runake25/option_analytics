import type { ModelState } from '../../lib/useModel';
import { utcTime } from '../../lib/time';
import { Empty, Panel } from '../../ui/primitives';
import { PARAM_BOUNDS, PARAM_INFO, atBound, orderedParams, sig } from './logic';
import { GuideLink } from '../guide/GuideLink';

export function ModelPanel({ state, underlying }: { state: ModelState; underlying: string }) {
  const { data, error, fittedAt } = state;
  const params = orderedParams(data);
  const pinned = params.filter(([k, v]) => atBound(k, v));
  return (
    <Panel title="Bates model" bodyClassName="p-3" actions={<GuideLink anchor="bates" label="How the model is fitted, and its limits" />}>
      {!data || !params.length ? (
        <Empty title="No model fit yet">{error ? `Model endpoint unreachable (${error}).` : `Waiting for the first ${underlying} fit.`}</Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="border-b border-line text-left text-[11px] text-muted">
                <th className="py-1 font-normal">Parameter</th>
                <th className="py-1 text-right font-normal">Value</th>
                <th className="py-1 pl-2 text-right font-normal">Bounds</th>
                <th className="py-1 pl-3 font-normal">Reading</th>
              </tr>
            </thead>
            <tbody>
              {params.map(([k, v]) => {
                const info = PARAM_INFO[k];
                const b = PARAM_BOUNDS[k];
                const edge = atBound(k, v);
                return (
                  <tr key={k} className="border-b border-line/60 align-top">
                    <td className="py-1 pr-2 whitespace-nowrap text-fg">
                      {info?.label ?? k} <span className="num text-[11px] text-faint">{k}</span>
                    </td>
                    <td className="num py-1 text-right whitespace-nowrap">
                      {sig(v)}
                      {info?.vol && v > 0 && <div className="text-[11px] text-muted">{(Math.sqrt(v) * 100).toFixed(1)}% vol</div>}
                      {edge && (
                        <div className="text-[11px] font-medium text-warn" title={`Pinned at its ${edge} calibration bound: the optimiser wanted to go further, so read it as a limit, not an estimate.`}>
                          at {edge} bound
                        </div>
                      )}
                    </td>
                    <td className="num py-1 pl-2 text-right text-[11px] whitespace-nowrap text-faint">{b ? `${b[0]} to ${b[1]}` : ''}</td>
                    <td className="py-1 pl-3 text-muted">{info ? info.meaning(v) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {pinned.length > 0 && (
            <p className="rounded border border-warn/40 bg-warn/10 px-2 py-1 text-[12px] text-fg">
              {pinned.length} of {params.length} at a bound ({pinned.map(([k]) => PARAM_INFO[k]?.label ?? k).join(', ')}): the fit is constrained, and those values are limits, not estimates.
            </p>
          )}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] sm:grid-cols-4">
            <div><dt className="text-[11px] text-muted">Fit RMSE</dt><dd className="num">{data.rmse_vol_pts !== undefined ? `${data.rmse_vol_pts.toFixed(2)} vol pts` : '—'}</dd></div>
            <div><dt className="text-[11px] text-muted">Points fitted</dt><dd className="num">{data.n ?? '—'}</dd></div>
            <div><dt className="text-[11px] text-muted">Shortest expiry used</dt><dd className="num">{data.min_days !== undefined ? `${data.min_days} days` : '—'}</dd></div>
            <div><dt className="text-[11px] text-muted">Fitted</dt><dd className="num">{fittedAt ? utcTime(fittedAt) : '—'}</dd></div>
          </dl>
        </div>
      )}
    </Panel>
  );
}
