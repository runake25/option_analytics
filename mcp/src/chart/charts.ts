import { sviIv } from '../../../web/src/vol/svi';
import type { Slice } from '../../../web/src/vol/smile';
import { dollars } from '../contract';
import { COLORS, niceTicks, renderChart, type ChartModel, type Series, type VLine } from './svg';

/** A picture plus the numbers it was drawn from. `model` is what the checks compare to the tool's text. */
export interface Chart {
  kind: 'payoff' | 'vol_smile' | 'implied_distribution' | 'history';
  alt: string;
  svg: string;
  model: ChartModel;
}

const fmtUsd = (v: number): string => {
  const abs = Math.abs(v);
  const body = abs.toLocaleString('en-US', { maximumFractionDigits: abs < 10 && abs % 1 !== 0 ? 2 : 0 });
  return `${v < 0 && body !== '0' ? '−' : ''}$${body}`;
};

export interface PayoffInput {
  title: string;
  legs: string;
  spot: number;
  xs: number[];
  expiry: number[];
  today: number[];
  breakevens: number[];
  maxProfit: number;
  maxLoss: number;
  /** "27 Mar 26" style label of the expiry the curve is measured at. */
  expiryLabel: string;
  popText: string | null;
}

export function payoffChart(p: PayoffInput): Chart {
  const vlines: VLine[] = [
    ...p.breakevens.map((x): VLine => ({ kind: 'breakeven', x, label: `breakeven ${fmtUsd(x)}`, color: COLORS.purple, dash: '3 4' })),
    { kind: 'spot', x: p.spot, label: `spot ${fmtUsd(p.spot)}`, color: COLORS.grey, dash: '7 4' },
  ];
  const { svg, model } = renderChart({
    title: p.title,
    subtitle: `Max profit ${dollars(p.maxProfit)}, max loss ${dollars(p.maxLoss)}${p.popText ? `, ${p.popText}` : ''}.`,
    xLabel: 'Underlying price (USD)',
    xFormat: fmtUsd,
    panels: [
      {
        yLabel: 'Profit / loss (USD, net of fees)',
        yFormat: fmtUsd,
        zeroLine: true,
        series: [
          { name: `At expiry (${p.expiryLabel})`, xs: p.xs, ys: p.expiry, color: COLORS.blue, fillZero: true },
          { name: 'Today', xs: p.xs, ys: p.today, color: COLORS.orange, dash: '8 5' },
        ],
      },
    ],
    vlines,
  });
  return { kind: 'payoff', alt: `Payoff of ${p.title} (${p.legs}): P&L at expiry and today against the underlying price, with breakevens and spot marked.`, svg, model };
}

const SMILE_COLORS = [COLORS.blue, COLORS.orange, COLORS.green, COLORS.purple];

/** Up to `max` fitted expiries spread across the term structure, nearest first. */
export function pickSlices(slices: readonly Slice[], max = 4): Slice[] {
  const fitted = slices.filter((s) => s.fit && s.points.length >= 5);
  if (fitted.length <= max) return [...fitted];
  return Array.from({ length: max }, (_, i) => fitted[Math.round((i * (fitted.length - 1)) / (max - 1))]);
}

export function smileChart(underlying: string, slices: readonly Slice[], labelOf: (expiry: string) => string): Chart | null {
  const picked = pickSlices(slices);
  if (!picked.length) return null;
  const series: Series[] = [];
  picked.forEach((s, i) => {
    const color = SMILE_COLORS[i % SMILE_COLORS.length];
    const label = `${labelOf(s.expiry)} (${Math.round(s.days)}d)`;
    const pts = [...s.points].sort((a, b) => a.strike - b.strike);
    series.push({ name: label, xs: pts.map((q) => q.strike / s.forward), ys: pts.map((q) => q.markIv), color, dots: true });
    const lo = Math.min(...pts.map((q) => q.k)) - 0.03;
    const hi = Math.max(...pts.map((q) => q.k)) + 0.03;
    const ks = Array.from({ length: 81 }, (_, j) => lo + ((hi - lo) * j) / 80);
    const fit = s.fit;
    if (!fit) return;
    series.push({ name: '', xs: ks.map((k) => Math.exp(k)), ys: ks.map((k) => sviIv(fit.params, k, s.T) * 100), color });
  });
  const { svg, model } = renderChart({
    title: `${underlying} implied volatility smile`,
    subtitle: 'dots: market mark IV by strike; lines: SVI fit. Strike as a multiple of the expiry forward.',
    xLabel: 'Strike / forward',
    xFormat: (v) => v.toFixed(2),
    xTicks: niceTicks(Math.min(...series.flatMap((x) => x.xs)), Math.max(...series.flatMap((x) => x.xs)), 8),
    panels: [{ yLabel: 'Implied volatility (%)', yFormat: (v) => `${Math.round(v)}%`, series }],
    vlines: [{ kind: 'atm', x: 1, label: 'at the forward', color: COLORS.grey, dash: '7 4' }],
  });
  return { kind: 'vol_smile', alt: `${underlying} implied volatility smiles for ${picked.length} expiries: market mark IV points and the SVI fit.`, svg, model };
}

export interface DensityInput {
  title: string;
  /** P(settlement below K). */
  below: (K: number) => number;
  forward: number;
  median: number;
  range: [number, number];
  levels: Array<{ level: number; below: number }>;
}

/** The K where below(K) = p, by bisection in log space. */
export function quantileOf(below: (K: number) => number, forward: number, p: number): number {
  let lo = -3;
  let hi = 3;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (below(forward * Math.exp(mid)) < p) lo = mid;
    else hi = mid;
  }
  return forward * Math.exp((lo + hi) / 2);
}

export function densityChart(d: DensityInput): Chart {
  const lo = quantileOf(d.below, d.forward, 0.002);
  const hi = quantileOf(d.below, d.forward, 0.998);
  const n = 160;
  const h = (hi - lo) / 400;
  const xs = Array.from({ length: n + 1 }, (_, i) => lo + ((hi - lo) * i) / n);
  // Density = d/dK of the CDF; per $1,000 of price so the axis reads as a probability.
  const ys = xs.map((x) => Math.max(0, ((d.below(x + h) - d.below(x - h)) / (2 * h)) * 1000));
  const vlines: VLine[] = [
    { kind: 'median', x: d.median, label: `median ${fmtUsd(d.median)}`, color: COLORS.blue, dash: '7 4' },
    { kind: 'range_low', x: d.range[0], label: `−1σ ${fmtUsd(d.range[0])}`, color: COLORS.grey, dash: '3 4' },
    { kind: 'range_high', x: d.range[1], label: `+1σ ${fmtUsd(d.range[1])}`, color: COLORS.grey, dash: '3 4' },
    ...d.levels.slice(0, 3).map((l): VLine => ({ kind: 'level', x: l.level, label: `P(below ${fmtUsd(l.level)}) ${(l.below * 100).toFixed(1)}%`, color: COLORS.orange, dash: '2 4' })),
  ];
  const { svg, model } = renderChart({
    title: d.title,
    subtitle: 'The options market\'s risk-neutral distribution of the settlement price, not a forecast.',
    xLabel: 'Settlement price (USD)',
    xFormat: fmtUsd,
    panels: [{ yLabel: 'Probability per $1,000 of price', yFormat: (v) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`, series: [{ name: 'Implied density', xs, ys, color: COLORS.blue, fillZero: false }] }],
    vlines,
  });
  return { kind: 'implied_distribution', alt: `${d.title}: implied density of the settlement price with the median and 1σ range marked.`, svg, model };
}

export interface HistoryInput {
  title: string;
  times: number[];
  priceUsd: number[];
  ivPct: number[];
}

function timeTicks(lo: number, hi: number): number[] {
  const H = 3_600_000;
  const steps = [H, 2 * H, 3 * H, 6 * H, 12 * H, 24 * H, 48 * H];
  const step = steps.find((s) => (hi - lo) / s <= 7) ?? 48 * H;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(t);
  return out;
}

export function historyChart(h: HistoryInput, spanMs: number): Chart {
  const lo = Math.min(...h.times);
  const hi = Math.max(...h.times);
  const stamp = (t: number): string => {
    const d = new Date(t);
    const hhmm = d.toISOString().slice(11, 16);
    return spanMs > 36 * 3_600_000 ? `${d.toISOString().slice(5, 10)} ${hhmm}` : hhmm;
  };
  const { svg, model } = renderChart({
    title: h.title,
    subtitle: 'Mark price and mark IV of one option, bucketed by the backend. Times are UTC.',
    xLabel: 'Time (UTC)',
    xFormat: stamp,
    xTicks: timeTicks(lo, hi),
    panels: [
      { yLabel: 'Mark price (USD)', yFormat: fmtUsd, series: [{ name: 'Mark price', xs: h.times, ys: h.priceUsd, color: COLORS.blue }] },
      { yLabel: 'Mark IV (%)', yFormat: (v) => `${v.toFixed(1)}%`, series: [{ name: 'Mark IV', xs: h.times, ys: h.ivPct, color: COLORS.orange }] },
    ],
  });
  return { kind: 'history', alt: `${h.title}: mark price and mark IV over time.`, svg, model };
}
