import { memo, useMemo, useState } from 'react';
import type { Linear, PricedLeg } from '../../position/model';
import { useExpiries } from '../../data/hooks';
import { expiryTime, type Underlying } from '../../lib/options';
import { money } from '../../lib/format';
import { InfoTip } from '../../ui/primitives';
import { GuideLink } from '../guide/GuideLink';
import { signTone } from '../../ui/util';
import { cx } from '../../ui/util';
import { cdf, forwardAt, horizonDays, lognormal, pdf, priceAtSigmas, type Lognormal } from './distribution';
import { axisNum, axisSigned, bookPnlAt, chartRange, niceTicks, payoffSeries, DAY_MS } from './logic';
import { useElementSize } from './useElementWidth';

const NO_LINEAR: readonly Linear[] = [];

interface Props {
  legs: PricedLeg[];
  /** Underlying / perpetual held alongside the options. */
  linear?: readonly Linear[];
  spot: number;
  /** Earliest expiry, unix ms. */
  horizon: number;
  /** Days from now for the "today" curve. */
  dayOffset: number;
  ivShift: number;
  breakevens: number[];
  /** Pixel height, or 'fill' to take the height of the parent (which must have one). */
  height?: number | 'fill';
  compact?: boolean;
  /** A second at-expiry curve drawn over the book's: a hedged book or a single leg. */
  overlay?: PayoffOverlay | null;
  /** Called with the hovered spot price, or null when the pointer leaves the plot. Pass a stable function. */
  onHoverSpot?: (spot: number | null) => void;
}

export interface PayoffOverlay {
  legs: PricedLeg[];
  /** Underlying / perpetual positions in the overlaid book. */
  linear?: readonly Linear[];
  label: string;
  /** CSS colour, a token such as var(--warn). */
  color: string;
  /** Widen the y-axis to show the whole curve (a hedged book). Otherwise it is clipped to the book's range (a single leg). */
  fit?: boolean;
}

const PAD = { l: 46, r: 10, t: 8, b: 20 };
/** The implied-distribution area never rises above this share of the plot height. */
const DIST_SHARE = 0.22;
const SIGMA_GUIDES = [-2, -1, 1, 2] as const;

interface ImpliedDist {
  d: Lognormal;
  /** ATM vol used (decimal), after the IV shift. */
  sigma: number;
  atExpiry: boolean;
  days: number;
}

/** "<1%", "34%", ">99%": a probability for the hover readout. */
function pct(p: number): string {
  const v = p * 100;
  return v < 1 ? '<1%' : v > 99 ? '>99%' : `${Math.round(v)}%`;
}

function PayoffChartImpl({ legs, linear = NO_LINEAR, spot, horizon, dayOffset, ivShift, breakevens, height: heightProp = 260, compact, overlay, onHoverSpot }: Props) {
  const [ref, size] = useElementSize<HTMLDivElement>();
  const width = size.w;
  const fill = heightProp === 'fill';
  const height = fill ? Math.max(160, size.h) : heightProp;
  const [hover, setHover] = useState<number | null>(null);
  const expiries = useExpiries((legs[0]?.o.underlying ?? 'BTC') as Underlying);

  // Lognormal on the earliest expiry's forward and ATM IV, at the slider date (or expiry).
  const dist = useMemo((): ImpliedDist | null => {
    if (!legs.length || !(spot > 0)) return null;
    const first = legs.reduce((a, l) => (expiryTime(l.o.expiration) < expiryTime(a.o.expiration) ? l : a));
    const daysToExpiry = (expiryTime(first.o.expiration) - Date.now()) / DAY_MS;
    if (!(daysToExpiry > 0)) return null;
    const row = expiries.find((e) => e.code === first.o.expiration);
    const atmIv = row && row.atmIv > 0 ? row.atmIv : first.o.mark_iv;
    const { days, atExpiry } = horizonDays(daysToExpiry, dayOffset);
    const forward = forwardAt(spot, row?.forward ?? first.o.underlying_price, days / 365, daysToExpiry / 365);
    const sigma = Math.max(0.01, (atmIv + ivShift) / 100);
    const d = lognormal(forward, sigma, days / 365);
    return d && { d, sigma, atExpiry, days };
  }, [legs, spot, expiries, dayOffset, ivShift]);

  const model = useMemo(() => {
    if ((!legs.length && !linear.length) || !(spot > 0)) return null;
    const [lo, hi] = chartRange(spot, legs, breakevens);
    const at = Date.now() + dayOffset * DAY_MS;
    const s = payoffSeries(legs, linear, spot, Math.min(at, horizon), horizon, ivShift, lo, hi, compact ? 90 : 140);
    const over = overlay ? s.xs.map((S) => bookPnlAt(overlay.legs, S, { spot, at: horizon, ivShift }, overlay.linear)) : null;
    const fitOver = over && overlay?.fit ? over : [];
    let yLo = Math.min(0, ...s.expiry, ...s.today, ...fitOver);
    let yHi = Math.max(0, ...s.expiry, ...s.today, ...fitOver);
    const padY = (yHi - yLo) * 0.08 || 1;
    yLo -= padY;
    yHi += padY;
    return { ...s, over, lo, hi, yLo, yHi };
  }, [legs, linear, spot, horizon, dayOffset, ivShift, breakevens, compact, overlay]);

  const w = Math.max(200, width);
  const iw = w - PAD.l - PAD.r;
  const ih = height - PAD.t - PAD.b;

  const box = fill ? { height: '100%' } : { height };
  if (!model) return <div ref={ref} style={box} />;
  const { xs, expiry, today, over, lo, hi, yLo, yHi } = model;
  const X = (v: number) => PAD.l + ((v - lo) / (hi - lo)) * iw;
  const Y = (v: number) => PAD.t + (1 - (v - yLo) / (yHi - yLo)) * ih;
  const line = (ys: number[]) => ys.map((y, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(y).toFixed(1)}`).join('');
  const y0 = Y(0);
  const area = `${line(expiry)}L${X(xs[xs.length - 1]).toFixed(1)},${y0.toFixed(1)}L${X(xs[0]).toFixed(1)},${y0.toFixed(1)}Z`;
  const xt = niceTicks(lo, hi, compact ? 4 : Math.max(3, Math.floor(iw / 90)));
  const yt = niceTicks(yLo, yHi, compact ? 3 : 5);
  const todayLabel = dayOffset < 0.5 ? 'Today' : `In ${Math.round(dayOffset)} days`;
  const hi_ = hover === null ? null : Math.max(0, Math.min(xs.length - 1, hover));
  const clipId = `po-${compact ? 'c' : 'f'}`;

  // Density area along the bottom of the plot, scaled so its peak is DIST_SHARE of the plot height.
  const base = PAD.t + ih;
  let distArea = '';
  let distTop = '';
  if (dist) {
    const n = Math.max(60, Math.min(300, Math.round(iw / 3)));
    const px: number[] = [];
    const py: number[] = [];
    let peak = 0;
    for (let i = 0; i <= n; i++) {
      const S = lo + ((hi - lo) * i) / n;
      const p = pdf(dist.d, S);
      px.push(X(S));
      py.push(p);
      if (p > peak) peak = p;
    }
    if (peak > 0) {
      const pts = py.map((p, i) => `${px[i].toFixed(1)},${(base - (p / peak) * ih * DIST_SHARE).toFixed(1)}`);
      distTop = `M${pts.join('L')}`;
      distArea = `${distTop}L${px[n].toFixed(1)},${base}L${px[0].toFixed(1)},${base}Z`;
    }
  }
  const sigmaGuides = dist && distArea ? SIGMA_GUIDES.map((k) => ({ k, x: X(priceAtSigmas(dist.d, k)) })).filter((g) => g.x > PAD.l + 8 && g.x < PAD.l + iw - 8) : [];

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left - PAD.l;
    const v = lo + (px / iw) * (hi - lo);
    if (px < 0 || px > iw) {
      onHoverSpot?.(null);
      return setHover(null);
    }
    const idx = Math.round(((v - lo) / (hi - lo)) * (xs.length - 1));
    setHover(idx);
    onHoverSpot?.(xs[Math.max(0, Math.min(xs.length - 1, idx))]);
  };

  const be = breakevens.filter((b) => b > lo && b < hi);
  const summary = `Payoff chart. ${be.length ? `Breakevens at ${be.map((b) => axisNum(b)).join(', ')}.` : 'No breakeven in range.'} Spot ${axisNum(spot)}.`;

  return (
    <div ref={ref} className="relative overflow-hidden select-none" style={box}>
      <svg width={w} height={height} role="img" aria-label={summary} onPointerMove={onMove} onPointerLeave={() => {
          setHover(null);
          onHoverSpot?.(null);
        }} className="block touch-pan-y">
        <defs>
          <clipPath id={`${clipId}-up`}>
            <rect x={PAD.l} y={PAD.t} width={iw} height={Math.max(0, y0 - PAD.t)} />
          </clipPath>
          <clipPath id={`${clipId}-plot`}>
            <rect x={PAD.l} y={PAD.t} width={iw} height={ih} />
          </clipPath>
          <clipPath id={`${clipId}-dn`}>
            <rect x={PAD.l} y={y0} width={iw} height={Math.max(0, PAD.t + ih - y0)} />
          </clipPath>
        </defs>
        {yt.map((t) => (
          <g key={`y${t}`}>
            <line x1={PAD.l} x2={PAD.l + iw} y1={Y(t)} y2={Y(t)} stroke="var(--line)" strokeWidth={t === 0 ? 1.2 : 0.6} />
            <text x={PAD.l - 6} y={Y(t) + 3.5} textAnchor="end" className="num" fontSize="10.5" fill="var(--muted)">
              {axisSigned(t)}
            </text>
          </g>
        ))}
        {xt.map((t) => (
          <text key={`x${t}`} x={X(t)} y={height - 5} textAnchor="middle" className="num" fontSize="10.5" fill="var(--muted)">
            {axisNum(t)}
          </text>
        ))}
        {distArea && (
          <g pointerEvents="none" aria-hidden>
            <path d={distArea} fill="var(--muted)" fillOpacity={0.2} />
            <path d={distTop} fill="none" stroke="var(--muted)" strokeOpacity={0.55} strokeWidth={1} />
            {sigmaGuides.map((g) => (
              <g key={g.k}>
                <line x1={g.x} x2={g.x} y1={PAD.t} y2={base} stroke="var(--faint)" strokeOpacity={0.4} strokeDasharray="1 3" />
                {!compact && (
                  <text x={g.x} y={base - 3} textAnchor="middle" className="num" fontSize="9.5" fill="var(--muted)">
                    {g.k < 0 ? '−' : '+'}
                    {Math.abs(g.k)}σ
                  </text>
                )}
              </g>
            ))}
          </g>
        )}
        <path d={area} fill="var(--pos)" fillOpacity={0.16} clipPath={`url(#${clipId}-up)`} />
        <path d={area} fill="var(--neg)" fillOpacity={0.16} clipPath={`url(#${clipId}-dn)`} />
        <line x1={X(spot)} x2={X(spot)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--muted)" strokeDasharray="3 3" />
        {!compact && (
          <text x={X(spot) + 4} y={distArea ? base - ih * DIST_SHARE - 5 : PAD.t + 9} fontSize="10.5" fill="var(--muted)">
            Spot
          </text>
        )}
        <path d={line(expiry)} fill="none" stroke="var(--fg)" strokeWidth={1.6} />
        <path d={line(today)} fill="none" stroke="var(--accent)" strokeWidth={1.6} strokeDasharray="5 3" />
        {over && overlay && <path d={line(over)} fill="none" stroke={overlay.color} strokeWidth={1.8} clipPath={`url(#${clipId}-plot)`} />}
        {be.map((b) => (
          <circle key={b} cx={X(b)} cy={y0} r={3.5} fill="var(--panel)" stroke="var(--fg)" strokeWidth={1.5} />
        ))}
        {hi_ !== null && (
          <g pointerEvents="none">
            <line x1={X(xs[hi_])} x2={X(xs[hi_])} y1={PAD.t} y2={PAD.t + ih} stroke="var(--line-strong)" />
            <circle cx={X(xs[hi_])} cy={Y(expiry[hi_])} r={3} fill="var(--fg)" />
            <circle cx={X(xs[hi_])} cy={Y(today[hi_])} r={3} fill="var(--accent)" />
            {over && overlay && Y(over[hi_]) >= PAD.t && Y(over[hi_]) <= PAD.t + ih && <circle cx={X(xs[hi_])} cy={Y(over[hi_])} r={3} fill={overlay.color} />}
          </g>
        )}
      </svg>
      {hi_ !== null && (
        <div
          className="pointer-events-none absolute top-1 z-10 rounded-md border border-line-strong bg-raised px-2 py-1.5 text-[12px] shadow-pop"
          style={{ left: Math.min(w - 170, Math.max(PAD.l, X(xs[hi_]) + 10)) }}
        >
          <div className="num text-fg">
            {money(xs[hi_])} <span className="text-muted">({((xs[hi_] / spot - 1) * 100 >= 0 ? '+' : '−') + Math.abs((xs[hi_] / spot - 1) * 100).toFixed(1)}%)</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-muted">At expiry</span>
            <span className={cx('num', signTone(expiry[hi_]))}>{money(expiry[hi_], { sign: true })}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-muted">{todayLabel}</span>
            <span className={cx('num', signTone(today[hi_]))}>{money(today[hi_], { sign: true })}</span>
          </div>
          {over && overlay && (
            <div className="flex justify-between gap-4">
              <span className="max-w-[9rem] truncate text-muted">{overlay.label}</span>
              <span className={cx('num', signTone(over[hi_]))}>{money(over[hi_], { sign: true })}</span>
            </div>
          )}
          {dist && distArea && (
            <div className="flex justify-between gap-4">
              <span className="text-muted">P(S&lt;x)</span>
              <span className="num text-fg">{pct(cdf(dist.d, xs[hi_]))}</span>
            </div>
          )}
        </div>
      )}
      <div className={cx('pointer-events-none absolute right-3 left-12 flex flex-wrap justify-end gap-x-3 text-[11px] text-muted', compact ? 'top-0' : 'top-1')}>
        <span className="inline-flex items-center gap-1">
          <svg width="14" height="6" aria-hidden>
            <line x1="0" x2="14" y1="3" y2="3" stroke="var(--fg)" strokeWidth="2" />
          </svg>
          At expiry
        </span>
        <span className="inline-flex items-center gap-1">
          <svg width="14" height="6" aria-hidden>
            <line x1="0" x2="14" y1="3" y2="3" stroke="var(--accent)" strokeWidth="2" strokeDasharray="4 2" />
          </svg>
          {todayLabel}
        </span>
        {overlay && (
          <span className="inline-flex max-w-[16rem] items-center gap-1">
            <svg width="14" height="6" aria-hidden className="shrink-0">
              <line x1="0" x2="14" y1="3" y2="3" stroke={overlay.color} strokeWidth="2" />
            </svg>
            <span className="truncate">{overlay.label}</span>
          </span>
        )}
        {dist && distArea && (
          <span className="inline-flex items-center gap-1">
            <svg width="14" height="8" aria-hidden>
              <rect x="0.5" y="0.5" width="13" height="7" fill="var(--muted)" fillOpacity={0.25} stroke="var(--muted)" strokeOpacity={0.6} />
            </svg>
            {compact ? 'Implied dist.' : 'Market-implied distribution'}
            <span className="pointer-events-auto">
              <InfoTip
                label="About the market-implied distribution"
                text={`Where the options market puts the ${dist.atExpiry ? 'expiry' : `price in ${Math.round(dist.days)} days`}: a lognormal centred on the forward, using the ATM implied vol of the book's earliest expiry (${(dist.sigma * 100).toFixed(1)}% with your IV shift), shown ${dist.atExpiry ? 'at that expiry' : 'on the date you picked'}. Dotted lines mark ±1σ and ±2σ. It is a simplification that ignores skew: the real distribution has a fatter left tail for BTC. If the book mixes expiries, the earliest is used, like the At expiry line. On hover, P(S<x) is the chance of finishing below that price.`}
              />
            </span>
            {!compact && <GuideLink anchor="distribution" label="How the implied distribution is computed" className="pointer-events-auto [&>span]:hidden" />}
          </span>
        )}
      </div>
    </div>
  );
}

export const PayoffChart = memo(PayoffChartImpl);
