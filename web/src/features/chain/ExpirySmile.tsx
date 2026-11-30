import { useId, useMemo, useState } from 'react';
import { int } from '../../lib/format';
import type { ChainRow } from '../../lib/options';
import { inSviBand, noReferenceText, sviRefIv, type ExpiryRef, type RefSource } from '../../lib/reference';
import type { ModelInstrument } from '../../lib/useModel';
import { useNow } from '../../lib/useNow';
import type { OptionData } from '../../types';
import { InfoTip, Panel } from '../../ui/primitives';
import { niceTicks } from '../builder/logic';
import { GuideLink } from '../guide/GuideLink';
import { expectedMove } from './expiryStats';
import { useSize } from './useSize';
import { modelRuns, notCalibratedText, type ModelPt } from '../vol/fitQuality';

const PAD = { l: 40, r: 12, t: 14, b: 20 };
const MS_PER_YEAR = 365 * 86_400_000;

interface Pt {
  strike: number;
  name: string;
  isCall: boolean;
  iv: number;
  /** Reference IV (Bates, or the SVI fit under 7 days), calibrated or extrapolated (see inFit). */
  model: number | null;
  /** The strike is inside the range the reference has an opinion on. */
  inFit: boolean;
}

function Legend({ source, minDays }: { source: RefSource; minDays: number }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted">
      <span className="inline-flex items-center gap-1">
        <svg width="14" height="8" aria-hidden="true">
          <line x1="0" x2="14" y1="4" y2="4" stroke="var(--fg)" strokeWidth="1.6" />
          <circle cx="7" cy="4" r="2.5" fill="var(--fg)" />
        </svg>
        Market mark IV
      </span>
      <span className="inline-flex items-center gap-1">
        <svg width="14" height="8" aria-hidden="true">
          <line x1="0" x2="14" y1="4" y2="4" stroke="var(--accent)" strokeWidth="1.6" />
        </svg>
        {source === 'svi' ? `SVI reference (<${minDays}d)` : 'Bates model'}
        <svg width="14" height="8" aria-hidden="true" className="ml-1">
          <line x1="0" x2="14" y1="4" y2="4" stroke="var(--accent)" strokeOpacity="0.5" strokeDasharray="3 3" />
        </svg>
        {source === 'svi' ? 'no call' : 'extrapolated'}
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="h-2 w-3 rounded-[1px] bg-accent/15 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent)_35%,transparent)]" aria-hidden="true" />
        ±1σ move
      </span>
    </span>
  );
}

export interface ExpirySmileProps {
  rows: ChainRow[];
  forward: number;
  atmIv: number;
  time: number;
  expiryLabel: string;
  models: Record<string, ModelInstrument> | undefined;
  /** The expiry's model reference: Bates, or its own SVI fit under min_days, or none under 6 hours. */
  expRef: ExpiryRef | undefined;
  /** Shortest expiry (days) the model was calibrated on. */
  minDays?: number;
  selected: OptionData | null;
  onSelect: (name: string) => void;
}

/**
 * The selected expiry's smile: market mark IV by strike (puts below the forward, calls above) against the model
 * reference curve (Bates from min_days out, the expiry's own SVI fit below). Click a point to select that contract.
 */
export function ExpirySmile({ rows, forward, atmIv, time, expiryLabel, models, expRef, minDays = 7, selected, onSelect }: ExpirySmileProps) {
  const clipId = `xsmile-clip${useId().replace(/:/g, '')}`;
  const [ref, size] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<Pt | null>(null);
  const now = useNow(60_000);
  const move = expectedMove(forward, atmIv, (time - now) / MS_PER_YEAR);

  // Plot the strikes within 3 expected moves of the forward (all of them for long expiries), so the far wings don't
  // flatten the part of the smile the chain is showing.
  const span = move ? 3 * move.usd : Infinity;
  const pts = useMemo(() => {
    const out: Pt[] = [];
    const near = rows.filter((r) => Math.abs(r.strike - forward) <= span);
    for (const r of near.length >= 7 ? near : rows) {
      const q = r.strike >= forward ? (r.call ?? r.put) : (r.put ?? r.call);
      if (!q || !(q.mark_iv > 0)) continue;
      const inst = models?.[q.instrument_name];
      // Reference IV, and whether the strike is inside the range the reference is calibrated on.
      let model: number | null = null;
      let inFit = false;
      if (expRef?.source === 'bates') {
        const m = inst?.model_iv;
        model = typeof m === 'number' && Number.isFinite(m) ? m : null;
        inFit = model !== null && inst?.in_range !== false && typeof inst?.iv_residual === 'number' && Number.isFinite(inst.iv_residual);
      } else if (expRef?.source === 'svi' && expRef.svi) {
        model = sviRefIv(expRef.svi, r.strike);
        inFit = model !== null && inSviBand(expRef.svi, r.strike);
      }
      out.push({ strike: r.strike, name: q.instrument_name, isCall: q.option_type === 'call', iv: q.mark_iv, model, inFit });
    }
    return out;
  }, [rows, forward, models, expRef, span]);

  const source: RefSource = expRef?.source ?? 'bates';
  const svi = source === 'svi' ? (expRef?.svi ?? null) : null;
  const anyFit = pts.some((p) => p.inFit && p.model !== null);
  const hasModel = pts.some((p) => p.model !== null);
  // Under min_days the notice names the SVI reference (or why there is none); otherwise why Bates draws no line.
  const notice =
    expRef && expRef.source !== 'bates'
      ? (noReferenceText(expRef) ?? notCalibratedText(undefined, minDays, expRef))
      : hasModel && !anyFit
        ? (time - now) / 86_400_000 < minDays
          ? `Bates not calibrated for expiries under ${minDays} days`
          : 'No strike of this expiry is in the Bates fit range'
        : null;

  const W = size.w;
  const H = size.h;
  let chart = null;
  if (pts.length >= 3 && W > 120 && H > 60) {
    // Scale to the market and the calibrated model only; an extrapolated model wing can sit far off and is clipped.
    const ivs = pts.flatMap((p) => (p.model === null || !p.inFit ? [p.iv] : [p.iv, p.model]));
    const lo0 = Math.min(...ivs);
    const hi0 = Math.max(...ivs);
    const pad = Math.max((hi0 - lo0) * 0.08, 0.5);
    const lo = lo0 - pad;
    const hi = hi0 + pad;
    const s0 = pts[0].strike;
    const s1 = pts[pts.length - 1].strike;
    const iw = W - PAD.l - PAD.r;
    const ih = H - PAD.t - PAD.b;
    const x = (s: number) => PAD.l + ((s - s0) / (s1 - s0)) * iw;
    const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * ih;
    const market = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.strike).toFixed(1)} ${y(p.iv).toFixed(1)}`).join('');
    // Solid over calibrated strikes, faint dashed where the model extrapolates; nothing when no strike is calibrated.
    // The SVI reference is a smooth curve: sampled finely, within the quoted strikes only, dashed outside its delta band.
    const refPts: ModelPt[] = svi
      ? (() => {
          const a = Math.max(s0, svi.forward * Math.exp(svi.kLo));
          const b = Math.min(s1, svi.forward * Math.exp(svi.kHi));
          const out: ModelPt[] = [];
          for (let i = 0; i <= 80 && b > a; i++) {
            const K = a + ((b - a) * i) / 80;
            const v = sviRefIv(svi, K);
            if (v !== null) out.push({ x: K, iv: v, inFit: inSviBand(svi, K) });
          }
          return out;
        })()
      : pts.flatMap((p) => (p.model === null ? [] : [{ x: p.strike, iv: p.model, inFit: p.inFit }]));
    const runs = anyFit ? modelRuns(refPts) : [];
    const runPath = (r: ModelPt[]) => r.map((m, i) => `${i ? 'L' : 'M'}${x(m.x).toFixed(1)} ${y(m.iv).toFixed(1)}`).join('');
    const yTicks = niceTicks(lo, hi, Math.max(2, Math.min(5, Math.floor(ih / 34))));
    const xTicks = niceTicks(s0, s1, Math.max(2, Math.min(10, Math.floor(iw / 90))));
    const fx = forward >= s0 && forward <= s1 ? x(forward) : null;
    const band = move ? { a: x(Math.max(s0, forward - move.usd)), b: x(Math.min(s1, forward + move.usd)) } : null;
    const sel = selected ? pts.find((p) => p.strike === selected.strike) : undefined;
    const nearest = (px: number) => pts.reduce((b, p) => (Math.abs(x(p.strike) - px) < Math.abs(x(b.strike) - px) ? p : b), pts[0]);
    chart = (
      <>
        <svg
          width={W}
          height={H}
          role="img"
          aria-label={`Volatility smile for ${expiryLabel}: mark IV from ${lo0.toFixed(1)}% to ${hi0.toFixed(1)}% across strikes ${int(s0)} to ${int(s1)}.${source === 'none' ? ' No model reference for this expiry.' : ''}`}
          className="block cursor-crosshair select-none"
          onPointerMove={(e) => setHover(nearest(e.clientX - e.currentTarget.getBoundingClientRect().left))}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => onSelect(nearest(e.clientX - e.currentTarget.getBoundingClientRect().left).name)}
        >
          {band && band.b > band.a && (
            <g>
              <rect x={band.a} y={PAD.t} width={band.b - band.a} height={ih} fill="var(--accent)" fillOpacity={0.07} />
              <line x1={band.a} x2={band.a} y1={PAD.t} y2={PAD.t + ih} stroke="var(--accent)" strokeOpacity={0.25} />
              <line x1={band.b} x2={band.b} y1={PAD.t} y2={PAD.t + ih} stroke="var(--accent)" strokeOpacity={0.25} />
            </g>
          )}
          {yTicks.map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth={0.7} />
              <text x={PAD.l - 6} y={y(v) + 3.5} textAnchor="end" className="num" fontSize="10.5" fill="var(--muted)">
                {v.toFixed(0)}%
              </text>
            </g>
          ))}
          {xTicks.map((s) => (
            <text key={s} x={Math.min(W - PAD.r - 18, Math.max(PAD.l + 18, x(s)))} y={H - 5} textAnchor="middle" className="num" fontSize="10.5" fill="var(--muted)">
              {int(s)}
            </text>
          ))}
          {fx !== null && (
            <g>
              <line x1={fx} x2={fx} y1={PAD.t} y2={PAD.t + ih} stroke="var(--accent)" strokeDasharray="3 3" strokeOpacity={0.7} />
              <text x={fx} y={PAD.t - 4} textAnchor="middle" className="num" fontSize="10" fill="var(--accent)">
                Fwd {int(Math.round(forward))}
              </text>
            </g>
          )}
          {sel && (
            <line x1={x(sel.strike)} x2={x(sel.strike)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--fg)" strokeOpacity={0.4} strokeWidth={1.5} />
          )}
          <defs>
            <clipPath id={clipId}>
              <rect x={PAD.l} y={PAD.t} width={iw} height={ih} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipId})`}>
            {runs.map((r, i) =>
              r.pts.length > 1 ? (
                <path key={i} d={runPath(r.pts)} fill="none" stroke="var(--accent)" strokeWidth={r.inFit ? 1.6 : 1.1} strokeOpacity={r.inFit ? 0.9 : 0.45} strokeDasharray={r.inFit ? undefined : '3 3'} />
              ) : null,
            )}
          </g>
          <path d={market} fill="none" stroke="var(--fg)" strokeOpacity={0.75} strokeWidth={1.5} />
          {pts.map((p) => (
            <circle
              key={p.strike}
              cx={x(p.strike)}
              cy={y(p.iv)}
              r={2.5}
              fill="var(--fg)"
              stroke="var(--panel)"
              strokeWidth={1}
            />
          ))}
          {sel && <circle cx={x(sel.strike)} cy={y(sel.iv)} r={6} fill="none" stroke="var(--fg)" strokeWidth={1.5} />}
          {hover && <circle cx={x(hover.strike)} cy={y(hover.iv)} r={6} fill="none" stroke="var(--accent)" strokeWidth={1.5} pointerEvents="none" />}
        </svg>
        {hover && (
          <div
            className="pointer-events-none absolute top-1 z-10 w-[188px] rounded-md border border-line-strong bg-raised px-2 py-1.5 text-[12px] shadow-pop"
            style={{ left: x(hover.strike) + 200 > W ? Math.max(PAD.l, x(hover.strike) - 200) : x(hover.strike) + 12 }}
          >
            <div className="num font-medium text-fg">
              {int(hover.strike)} <span className={hover.isCall ? 'text-call' : 'text-put'}>{hover.isCall ? 'call' : 'put'}</span>
            </div>
            <div className="num flex justify-between gap-3">
              <span className="text-muted">Market IV</span>
              {hover.iv.toFixed(1)}%
            </div>
            <div className="num flex justify-between gap-3">
              <span className="text-muted">{source === 'svi' ? 'SVI IV' : 'Model IV'}</span>
              {hover.model === null || !anyFit ? '—' : `${hover.model.toFixed(1)}%`}
            </div>
            {!hover.inFit && (
              <div className="text-[11px] text-muted">
                {!anyFit ? notice : source === 'svi' ? 'Outside the SVI reference range (|delta| under 0.05)' : 'Outside the calibrated range: model extrapolated'}
              </div>
            )}
            <div className="mt-0.5 text-[11px] text-faint">Click to select</div>
          </div>
        )}
      </>
    );
  }

  return (
    <Panel
      className="h-full"
      title={
        <span className="inline-flex items-center">
          Smile <span className="ml-1.5 font-normal text-muted">{expiryLabel}</span>
          <InfoTip
            label="About the smile"
            text={`Mark IV at each strike of this expiry, from puts below the forward and calls above it, against the model reference. From ${minDays} days out that is the Bates model: one parameter set calibrated on those expiries and strikes with out-of-the-money |delta| of 0.05 or more; its line is solid over those strikes and faint dashed where it extrapolates. Under ${minDays} days Bates is not calibrated, so the line is this expiry's own SVI fit ("SVI reference"), drawn only across the quoted strikes and solid where |delta| is 0.05 or more; it shows the shape of the quotes, not a model view. Under 6 hours there is no reference. The shaded band is the 1σ (one standard deviation) expected move.`}
          />
        </span>
      }
      actions={<GuideLink anchor="smile" label="How to read it" />}
      bodyClassName="overflow-hidden flex flex-col"
    >
      <div className="shrink-0 px-2 pt-1.5">
        <Legend source={source} minDays={minDays} />
      </div>
      {/* The notice sits above the plot, never over a point. */}
      {notice && (
        <p data-smile-notice className="shrink-0 truncate px-2 pt-1 text-[11px] text-muted" title={notice}>
          {notice}
        </p>
      )}
      <div className="relative min-h-0 flex-1">
        <div ref={ref} className="absolute inset-0">
          {chart ?? <p className="p-3 text-[12px] text-muted">{pts.length < 3 ? 'Not enough priced strikes in this expiry to draw a smile.' : ''}</p>}
        </div>
      </div>
    </Panel>
  );
}
