import type { ModelState } from '../../lib/useModel';
import { Empty, Panel } from '../../ui/primitives';
import { PARAM_INFO, orderedParams, sig } from './logic';
import { GuideLink } from '../guide/GuideLink';

export function ModelPanel({ state, underlying }: { state: ModelState; underlying: string }) {
  const { data, error, fittedAt } = state;
  const params = orderedParams(data);
  return (
    <Panel title="Bates model" bodyClassName="p-3" actions={<GuideLink anchor="bates" />}>
      {!data || !params.length ? (
        <Empty title="No model fit yet">{error ? `The model endpoint is not reachable (${error}). It refits about once a minute.` : `Waiting for the first ${underlying} fit.`}</Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="border-b border-line text-left text-[11px] text-muted">
                <th className="py-1 font-normal">Parameter</th>
                <th className="py-1 text-right font-normal">Value</th>
                <th className="py-1 pl-3 font-normal">Meaning</th>
              </tr>
            </thead>
            <tbody>
              {params.map(([k, v]) => {
                const info = PARAM_INFO[k];
                return (
                  <tr key={k} className="border-b border-line/60 align-top">
                    <td className="py-1 pr-2 text-fg">{info?.label ?? k}</td>
                    <td className="num py-1 text-right">
                      {sig(v)}
                      {info?.vol && v > 0 && <div className="text-[11px] text-muted">{(Math.sqrt(v) * 100).toFixed(1)}% vol</div>}
                    </td>
                    <td className="py-1 pl-3 text-muted">{info?.meaning ?? 'Not documented here.'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] sm:grid-cols-4">
            <div><dt className="text-[11px] text-muted">Fit RMSE</dt><dd className="num">{data.rmse_vol_pts !== undefined ? `${data.rmse_vol_pts.toFixed(2)} vol pts` : '—'}</dd></div>
            <div><dt className="text-[11px] text-muted">Points fitted</dt><dd className="num">{data.n ?? '—'}</dd></div>
            <div><dt className="text-[11px] text-muted">Shortest expiry used</dt><dd className="num">{data.min_days !== undefined ? `${data.min_days} days` : '—'}</dd></div>
            <div><dt className="text-[11px] text-muted">Fitted</dt><dd className="num">{fittedAt ? fittedAt.toLocaleTimeString() : '—'}</dd></div>
          </dl>
          <p className="text-[12px] text-muted">
            Treat the model as a smile interpolator, not a forecast of dynamics.{' '}
            <GuideLink anchor="bates" label="How the model is fitted, and its limits" always className="align-baseline" />
          </p>
        </div>
      )}
    </Panel>
  );
}
