import { useId, useMemo } from 'react';
import { expiryLabel, int, signed } from '../../lib/format';
import { fitNoiseVolPts, type ModelData } from '../../lib/useModel';
import { ChartTip, Chip, Empty, InfoTip, Panel, Pill } from '../../ui/primitives';
import type { Slice } from '../../vol/smile';
import { niceTicks } from '../builder/logic';
import { nearest, useChartSize, useScrub } from '../../ui/chart';
import { sviAt, sig } from './logic';
import { fitByExpiry, modelRuns, notCalibratedText, type ModelPt } from './fitQuality';
import type { ExpiryRef } from '../../lib/reference';
import { useNow } from '../../lib/useNow';
import { GuideLink } from '../guide/GuideLink';

const PAD = { l: 44, r: 12, t: 10, b: 38 };
/**
 * Minimum chart height on a phone, where the panel is as tall as its content. From md the box's min-height is 300px,
 * and on wide layouts the chart grows to fill its panel so the grid row has no blank band.
 */
const MIN_H = 220;
const DASH = ['', '6 3', '2 3'];

function Chart({ slices, focus, model, focusRef }: { slices: Slice[]; focus: Slice; model: ModelData | null; focusRef: ExpiryRef | undefined }) {
  const [ref, size] = useChartSize<HTMLDivElement>();
  const width = size.w;
  const H = Math.max(MIN_H, size.h);
  const clipId = `smile-clip${useId().replace(/:/g, '')}`;
  const w = Math.max(280, width);
  const iw = w - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;

  const dom = useMemo(() => {
    let kLo = Infinity;
    let kHi = -Infinity;
    let yLo = Infinity;
    let yHi = -Infinity;
    for (const s of slices) {
      kLo = Math.min(kLo, s.kLo);
      kHi = Math.max(kHi, s.kHi);
      for (const p of s.points) {
        yLo = Math.min(yLo, p.markIv, p.bidIv ?? Infinity);
        yHi = Math.max(yHi, p.markIv, p.askIv ?? -Infinity);
      }
    }
    const pad = (kHi - kLo) * 0.04;
    kLo -= pad;
    kHi += pad;
    const yp = (yHi - yLo) * 0.08 || 1;
    return { kLo, kHi, yLo: Math.max(0, yLo - yp), yHi: yHi + yp };
  }, [slices]);

  const X = (k: number) => PAD.l + ((k - dom.kLo) / (dom.kHi - dom.kLo)) * iw;
  const Y = (v: number) => PAD.t + (1 - (v - dom.yLo) / (dom.yHi - dom.yLo)) * ih;
  const yt = niceTicks(dom.yLo, dom.yHi, 5);
  const kt = niceTicks(dom.kLo, dom.kHi, Math.max(3, Math.floor(iw / 80)));
  const strikeAt = (k: number) => focus.forward * Math.exp(k);

  const curves = slices.map((s, idx) => {
    if (!s.fit) return { s, d: '', idx };
    const n = 80;
    let d = '';
    for (let i = 0; i <= n; i++) {
      const k = s.kLo - 0.03 + ((s.kHi - s.kLo + 0.06) * i) / n;
      d += `${i ? 'L' : 'M'}${X(k).toFixed(1)},${Y(sviAt(s, k)).toFixed(1)}`;
    }
    return { s, d, idx };
  });

  // Model IV at the focused expiry's strikes: solid where the strike was calibrated, faint dashed where the model
  // extrapolates (sub-week expiries, far wings). With no calibrated strike at all, nothing is drawn.
  const modelPts = focus.points
    .map((p) => ({ p, m: model?.instruments[p.instrument] }))
    .filter((x) => x.m && typeof x.m.model_iv === 'number' && Number.isFinite(x.m.model_iv))
    .map((x) => ({ x: x.p.k, iv: x.m!.model_iv as number, inFit: x.m!.in_range !== false }));
  const anyFit = modelPts.some((m) => m.inFit);
  const runs = anyFit ? modelRuns(modelPts) : [];
  const runPath = (pts: ModelPt[]) => pts.map((m, i) => `${i ? 'L' : 'M'}${X(m.x).toFixed(1)},${Y(m.iv).toFixed(1)}`).join('');
  const inY = (v: number) => v >= dom.yLo && v <= dom.yHi;

  const scrub = useScrub(focus.points.length, (px) => nearest(focus.points.length, (i) => X(focus.points[i].k), px));
  const near = scrub.i === null ? null : (focus.points[scrub.i] ?? null);
  const nearInst = near && anyFit ? model?.instruments[near.instrument] : undefined;
  const nearModel = nearInst?.model_iv;
  // Under min_days the focused expiry's own SVI curve is the reference curve: labelled on the curve.
  const sviRefOn = focusRef?.source === 'svi';
  const labelK = focus.kHi;

  return (
    <div ref={ref} className="relative min-h-[220px] flex-1 select-none md:min-h-[300px]">
      <svg
        className="absolute inset-0"
        width={w}
        height={H}
        role="img"
        aria-label={`Volatility smile for ${slices.map((s) => expiryLabel(s.expiry)).join(', ')}`}
        {...scrub.plot}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={PAD.l} y={PAD.t} width={iw} height={ih} />
          </clipPath>
        </defs>
        {yt.map((t) => (
          <g key={`y${t}`}>
            <line x1={PAD.l} x2={PAD.l + iw} y1={Y(t)} y2={Y(t)} stroke="var(--line)" strokeWidth={0.6} />
            <text x={PAD.l - 6} y={Y(t) + 3.5} textAnchor="end" className="num chart-tick">
              {t.toFixed(0)}%
            </text>
          </g>
        ))}
        {kt.map((k) => (
          <g key={`k${k}`}>
            <text x={X(k)} y={H - 20} textAnchor="middle" className="num chart-tick">
              {int(Math.round(strikeAt(k) / 100) * 100)}
            </text>
            <text x={X(k)} y={H - 6} textAnchor="middle" className="num chart-tick">
              {k === 0 ? 'ATM' : signed(k, 2)}
            </text>
          </g>
        ))}
        <line x1={X(0)} x2={X(0)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--line-strong)" strokeDasharray="3 3" />
        {slices.map((s) => {
          const isFocus = s.expiry === focus.expiry;
          return s.points.map((p) => {
            const col = p.isCall ? 'var(--call)' : 'var(--put)';
            return (
              <g key={`${s.expiry}${p.instrument}`} opacity={isFocus ? 1 : 0.3}>
                {isFocus && p.bidIv !== null && p.askIv !== null && <line x1={X(p.k)} x2={X(p.k)} y1={Y(p.bidIv)} y2={Y(p.askIv)} stroke={col} strokeWidth={1.2} strokeOpacity={0.6} />}
                <circle cx={X(p.k)} cy={Y(p.markIv)} r={isFocus ? 2.8 : 2} fill={col} />
              </g>
            );
          });
        })}
        {curves.map(({ s, d, idx }) => (
          <path key={s.expiry} d={d} fill="none" stroke={s.expiry === focus.expiry ? 'var(--fg)' : 'var(--muted)'} strokeWidth={s.expiry === focus.expiry ? 1.8 : 1.2} strokeDasharray={s.expiry === focus.expiry ? '' : DASH[(idx % 2) + 1]} />
        ))}
        <g clipPath={`url(#${clipId})`}>
          {runs.map((r, i) =>
            r.pts.length > 1 ? (
              <path
                key={i}
                d={runPath(r.pts)}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={r.inFit ? 1.4 : 1}
                strokeOpacity={r.inFit ? 0.8 : 0.4}
                strokeDasharray={r.inFit ? undefined : '3 3'}
              />
            ) : null,
          )}
          {anyFit &&
            modelPts
              .filter((m) => m.inFit)
              .map((m) => (
                <rect key={m.x} x={X(m.x) - 2.5} y={Y(m.iv) - 2.5} width={5} height={5} transform={`rotate(45 ${X(m.x)} ${Y(m.iv)})`} fill="var(--panel)" stroke="var(--accent)" strokeWidth={1.2} />
              ))}
          {runs
            .filter((r) => !r.inFit && r.pts.length > 1)
            .map((r, i) => {
              // label the extrapolated run at its outer end, inside the plot
              const end = r.pts[0].inFit ? r.pts[r.pts.length - 1] : r.pts[0];
              if (!inY(end.iv)) return null;
              const left = X(end.x) < PAD.l + iw / 2;
              return (
                <text key={`l${i}`} x={X(end.x) + (left ? 4 : -4)} y={Y(end.iv) - 5} textAnchor={left ? 'start' : 'end'} fill="var(--accent)" fillOpacity={0.7} className="chart-tick">
                  extrapolated
                </text>
              );
            })}
        </g>
        {sviRefOn && focus.fit && Y(sviAt(focus, labelK)) > PAD.t + 10 && (
          <text x={X(labelK) - 4} y={Y(sviAt(focus, labelK)) - 6} textAnchor="end" fill="var(--fg)" fillOpacity={0.8} pointerEvents="none" className="chart-tick">
            SVI reference (&lt;{focusRef?.minDays ?? 7}d)
          </text>
        )}
        {near && (
          <g pointerEvents="none">
            <line x1={X(near.k)} x2={X(near.k)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--line-strong)" />
            <circle cx={X(near.k)} cy={Y(near.markIv)} r={5} fill="none" stroke="var(--fg)" />
          </g>
        )}
      </svg>
      {near && (
        <ChartTip x={X(near.k)} width={w} min={PAD.l} top={8}>
          <div className="num text-fg">
            {int(near.strike)} {near.isCall ? 'call' : 'put'} <span className="text-muted">({expiryLabel(focus.expiry)})</span>
          </div>
          <div className="num flex justify-between gap-4">
            <span className="text-muted">Mark IV</span>
            {near.markIv.toFixed(2)}%
          </div>
          {near.bidIv !== null && near.askIv !== null && (
            <div className="num flex justify-between gap-4">
              <span className="text-muted">Bid to ask IV</span>
              {near.bidIv.toFixed(1)}% to {near.askIv.toFixed(1)}%
            </div>
          )}
          <div className="num flex justify-between gap-4">
            <span className="text-muted">{sviRefOn ? 'SVI fit (reference)' : 'SVI fit'}</span>
            {sviAt(focus, near.k).toFixed(2)}%
          </div>
          {typeof nearModel === 'number' && (
            <div className="num flex justify-between gap-4">
              <span className="text-muted">Bates model{nearInst?.in_range === false ? ' (extrapolated)' : ''}</span>
              {nearModel.toFixed(2)}%
            </div>
          )}
        </ChartTip>
      )}
    </div>
  );
}

export function SmilePanel({
  all,
  selected,
  focus,
  setFocus,
  remove,
  model,
  refs,
}: {
  all: Slice[];
  selected: string[];
  focus: string | null;
  setFocus: (c: string) => void;
  remove: (c: string) => void;
  model: ModelData | null;
  /** Model reference per expiry (fitQuality refsBySlice). */
  refs: Map<string, ExpiryRef>;
}) {
  const chosen = all.filter((s) => selected.includes(s.expiry) && s.fit);
  const f = chosen.find((s) => s.expiry === focus) ?? chosen[0];
  const arb = f?.arb;
  const v = arb && !arb.ok ? arb.violations[0] : null;
  const now = useNow(60_000);
  const flag = fitNoiseVolPts(model?.rmse_vol_pts);
  const fits = useMemo(() => (model ? fitByExpiry(model, now, flag) : []), [model, now, flag]);
  const ef = f ? fits.find((x) => x.expiry === f.expiry) : undefined;
  const fRef = f ? refs.get(f.expiry) : undefined;
  const notice = notCalibratedText(ef, model?.min_days, fRef);
  return (
    <Panel
      className="h-full"
      bodyClassName="flex flex-col"
      title="Smile"
      actions={
        <span className="flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-[12px] text-muted">
          <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-call" />Calls</span>
          <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-put" />Puts</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-3 bg-fg" />SVI fit</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block size-2 rotate-45 border border-accent" />Bates</span>
          <span className="inline-flex items-center gap-1 max-md:hidden">
            <svg width="14" height="6" aria-hidden="true">
              <line x1="0" x2="14" y1="3" y2="3" stroke="var(--accent)" strokeOpacity="0.5" strokeDasharray="3 3" />
            </svg>
            extrapolated
          </span>
          <GuideLink anchor="smile" />
        </span>
      }
    >
      <div className="flex flex-wrap items-center gap-1 px-2.5 pt-2" data-chip-row role="group" aria-label="Expiries on the chart">
        {all
          .filter((s) => s.fit)
          .map((s) => {
            const on = selected.includes(s.expiry);
            const focused = on && s.expiry === f?.expiry;
            const label = expiryLabel(s.expiry);
            return (
              <Chip
                key={s.expiry}
                id={s.expiry}
                on={on}
                focused={focused}
                title={on ? (focused ? `${label} is focused. Right-click or Delete to remove it.` : `Focus ${label}. Right-click or Delete to remove it.`) : `Add ${label} to the chart`}
                removeLabel={`Remove ${label} from the chart`}
                onClick={() => setFocus(s.expiry)}
                onRemove={() => remove(s.expiry)}
                className="num"
              >
                {label}
              </Chip>
            );
          })}
        <span className="text-[11px] text-faint">Quotes: focused expiry</span>
      </div>
      {!f ? (
        <Empty title="No expiry selected" />
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col px-1 pt-1">
            {/* Above the plot, so it never covers a point. */}
            {notice && (
              <p data-smile-notice className="px-2 pb-0.5 text-[11px] text-muted md:truncate" title={notice}>
                {notice}
              </p>
            )}
            <Chart slices={chosen} focus={f} model={model} focusRef={fRef} />
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-[12px]">
            {v ? (
              <Pill tone="warn">
                Fit allows a butterfly arbitrage between strikes {int(Math.round(f.forward * Math.exp(v[0])))} and {int(Math.round(f.forward * Math.exp(v[1])))}
              </Pill>
            ) : (
              <Pill tone="pos">No butterfly arbitrage in the fit</Pill>
            )}
            <InfoTip text="A butterfly arbitrage means the fitted curve implies a negative probability density between two strikes, so the fit there is not a valid price surface." />
          </div>
          {f.fit && (
            <details className="border-t border-line px-3 py-2 text-[12px]">
              <summary className="cursor-pointer text-muted">Fit details</summary>
              <table className="num mt-1.5 text-[12px]">
                <tbody>
                  {Object.entries(f.fit.params).map(([k, val]) => (
                    <tr key={k}>
                      <td className="pr-4 text-muted">{k}</td>
                      <td className="text-right">{sig(val)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1.5 text-muted">Raw SVI: total variance w(k) = a + b (rho (k - m) + sqrt((k - m)^2 + sigma^2)), with k = ln(K/F) and w = IV^2 x T.</p>
            </details>
          )}
        </>
      )}
    </Panel>
  );
}
