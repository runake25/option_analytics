import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { niceTicks } from '../builder/logic';
import { Button, Empty, InfoTip, Panel, Pill } from '../../ui/primitives';
import { cx } from '../../ui/util';
import { COARSE, RANGES, RANGE_MINUTES, domainOf, fetchRange, timeTick, timeTicks, valueOf, type Point, type Range, type Series } from './history';
import { IV_SD_FLOOR, RELIABLE_SAMPLES, band, statsLevel, windowStats, zOf, zText, type WindowStats } from './zscore';

/** Plot height bounds: the plot takes the height its panel gives it (taller screens get a taller chart), within these. */
const MIN_H = 280;
const MAX_H = 600;

/** Content-box size of an element, kept current with a ResizeObserver (so resizing the window redraws the chart). */
function useBoxSize(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 640, h: MIN_H });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(240, Math.floor(e.contentRect.width)), h: Math.floor(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

const usd = (v: number, d: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;

/** A level or a spread of the series, in its own unit: IV in % (spread in vol points), prices in USD. */
function seriesText(series: Series, v: number, spread = false): string {
  if (series === 'iv') return spread ? `${v.toFixed(v < 0.1 ? 3 : 2)} pts` : `${v.toFixed(1)}%`;
  if (series === 'und') return usd(v, spread && v < 10 ? 2 : 0);
  return usd(v, v >= 1 ? 2 : 4);
}

/** A signed move in the series' unit: "−0.05 pts", "+$12". */
function moveText(series: Series, d: number): string {
  const sign = d > 0 ? '+' : d < 0 ? '−' : '';
  return `${sign}${seriesText(series, Math.abs(d), true)}`;
}

/**
 * Smallest standard deviation that counts as movement: 0.10 vol pts for IV, 0.02% of the level for the
 * underlying, 0.2% for the option's mark. Below it the window reads "flat" instead of a σ grade.
 */
function sdFloor(series: Series, level: number): number {
  if (series === 'iv') return IV_SD_FLOOR;
  return Math.abs(level) * (series === 'und' ? 0.0002 : 0.002);
}

/**
 * Smallest vertical span of the chart for each window, so the axis follows the data but a tiny wiggle is
 * not stretched to full height: IV in vol points, the underlying and the mark as a share of their level.
 */
const MIN_SPAN: Record<Series, Record<Range, number>> = {
  iv: { '15m': 0.3, '1h': 0.5, '4h': 1, '24h': 2, '7d': 3 },
  und: { '15m': 0.002, '1h': 0.003, '4h': 0.006, '24h': 0.015, '7d': 0.03 },
  price: { '15m': 0.01, '1h': 0.02, '4h': 0.04, '24h': 0.08, '7d': 0.15 },
};

function minSpan(series: Series, range: Range, level: number): number {
  const m = MIN_SPAN[series][range];
  return series === 'iv' ? m : Math.abs(level) * m;
}

const BAND_LABELS: Array<[number, string]> = [
  [2, '+2σ'],
  [1, '+1σ'],
  [0, 'mean'],
  [-1, '−1σ'],
  [-2, '−2σ'],
];

const SERIES: Series[] = ['price', 'iv', 'und'];
const SERIES_LABEL: Record<Series, string> = { price: 'Mark price (USD)', iv: 'Mark IV', und: 'Underlying' };
const SERIES_NAME: Record<Series, string> = { price: 'mark price', iv: 'mark IV', und: 'underlying' };

function seriesColor(s: Series, tone: 'call' | 'put'): string {
  return s === 'iv' ? 'var(--accent)' : s === 'und' ? 'var(--muted)' : tone === 'call' ? 'var(--call)' : 'var(--put)';
}

interface Scale {
  s: Series;
  lo: number;
  hi: number;
  color: string;
}

/** Round tick values for a scale, and a formatter with just enough decimals to tell them apart. */
function axis(sc: Scale): { ticks: number[]; fmt: (v: number) => string } {
  const ticks = niceTicks(sc.lo, sc.hi, 4);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : sc.hi - sc.lo;
  const dec = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step) - 1e-9));
  return { ticks, fmt: (v) => (sc.s === 'iv' ? `${v.toFixed(dec)}%` : usd(v, dec)) };
}

/**
 * Every selected series on one time axis, each on its own vertical scale: the focused series on the left axis
 * (with its mean ± σ bands), the next one on the right axis, a third drawn to fit without labels (the hover
 * box reads all values).
 */
function Plot({
  data,
  range,
  selected,
  focus,
  end,
  tone,
  stats,
}: {
  data: Point[];
  range: Range;
  selected: Series[];
  focus: Series;
  end: number;
  tone: 'call' | 'put';
  stats: WindowStats | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const size = useBoxSize(box);
  const W = size.w;
  const H = Math.min(MAX_H, Math.max(MIN_H, size.h));
  // clip-path ids must be valid in url(#...): strip the colons React puts in useId values
  const clipId = `hc-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [hover, setHover] = useState<number | null>(null);
  const t1 = end;
  const t0 = end - RANGE_MINUTES[range] * 60_000;
  // Focused first, then the others in their fixed order: the first gets the left axis, the second the right.
  const order = useMemo(() => [focus, ...SERIES.filter((s) => s !== focus && selected.includes(s))], [focus, selected]);
  // Each domain fits the visible window (8% padding) with a per-window minimum span (MIN_SPAN). The focused one
  // also covers mean ± 2σ when bands are on, so the bands are never cut off at the plot edge.
  const scales = useMemo(
    () =>
      order.map((s): Scale => {
        const vals = data.map((p) => valueOf(p, s));
        const level = vals.find((v) => v !== null) ?? 0;
        if (s === focus && stats) vals.push(...band(stats, 2));
        const [lo, hi] = domainOf(vals, minSpan(s, range, level));
        return { s, lo, hi, color: seriesColor(s, tone) };
      }),
    [order, data, focus, stats, range, tone],
  );
  const left = scales[0];
  const right = scales[1] as Scale | undefined;
  const M = { t: 10, r: right ? 66 : 16, b: 24, l: 66 };
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;
  const x = (t: number) => M.l + ((t - t0) / (t1 - t0)) * iw;
  const yOf = (sc: Scale) => (v: number) => M.t + (1 - (v - sc.lo) / (sc.hi - sc.lo)) * ih;
  const y = yOf(left);
  const la = axis(left);
  const ra = right ? axis(right) : null;

  const paths = useMemo(
    () =>
      scales.map((sc) => {
        const ys = yOf(sc);
        let d = '';
        let open = false;
        for (const p of data) {
          const v = valueOf(p, sc.s);
          if (v === null) {
            open = false;
            continue;
          }
          d += `${open ? 'L' : 'M'}${x(p.t).toFixed(1)} ${ys(v).toFixed(1)}`;
          open = true;
        }
        return d;
      }),
    // x and yOf close over W, t0, t1 and the margins, which follow from the listed values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scales, data, W, H, t0, t1],
  );

  const xTicks = timeTicks(t0, t1, Math.max(2, Math.min(6, Math.floor(iw / 110))));

  // Hover reads only samples inside the window; a bucket stamped just before its start still draws (clipped) so the
  // line enters from the left edge instead of starting late.
  const valid = useMemo(() => data.filter((p) => p.t >= t0 && p.t <= t1 && order.some((s) => valueOf(p, s) !== null)), [data, order, t0, t1]);
  const nearest = (px: number): number | null => {
    if (!valid.length) return null;
    const t = t0 + ((px - M.l) / iw) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < valid.length; i++) if (Math.abs(valid[i].t - t) < Math.abs(valid[best].t - t)) best = i;
    return best;
  };
  const hp = hover !== null ? valid[hover] : null;
  const hv = hp ? valueOf(hp, focus) : null;
  const color = left.color;

  return (
    <div ref={box} className="relative min-h-[280px] w-full flex-1">
      <svg
        width={W}
        height={H}
        role="img"
        tabIndex={0}
        aria-label={`History chart of ${order.map((s) => SERIES_NAME[s]).join(', ')}; left axis ${SERIES_NAME[left.s]}${right ? `, right axis ${SERIES_NAME[right.s]}` : ''}. Use left and right arrow keys to read values.`}
        className="absolute top-0 left-0 block touch-pan-y rounded-[3px]"
        onPointerMove={(e) => setHover(nearest(e.clientX - e.currentTarget.getBoundingClientRect().left))}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          setHover((h) => Math.max(0, Math.min(valid.length - 1, (h ?? valid.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1))));
        }}
      >
        {la.ticks.map((v) => (
          <g key={v}>
            <line x1={M.l} x2={W - M.r} y1={y(v)} y2={y(v)} stroke="var(--line)" />
            <text x={M.l - 6} y={y(v) + 4} textAnchor="end" className="num" fontSize="11" fill={scales.length > 1 ? left.color : 'var(--muted)'}>
              {la.fmt(v)}
            </text>
          </g>
        ))}
        {right && ra && (
          <g aria-hidden="true">
            {ra.ticks.map((v) => (
              <text key={v} x={W - M.r + 6} y={yOf(right)(v) + 4} textAnchor="start" className="num" fontSize="11" fill={right.color}>
                {ra.fmt(v)}
              </text>
            ))}
          </g>
        )}
        {xTicks.map((t) => {
          const label = timeTick(t, range);
          // keep the label inside the svg: pin it to an edge when centring would clip it
          const half = (label.length * 6.8) / 2;
          const px = x(t);
          const anchor = px + half > W ? 'end' : px - half < 0 ? 'start' : 'middle';
          return (
            <text key={t} x={anchor === 'end' ? Math.min(px + half, W - 2) : anchor === 'start' ? 2 : px} y={H - 6} textAnchor={anchor} className="num" fontSize="11" fill="var(--muted)">
              {label}
            </text>
          );
        })}
        {stats && (
          <g pointerEvents="none" aria-hidden="true">
            {[2, 1].map((k) => {
              const [a, b] = band(stats, k);
              return <rect key={k} x={M.l} width={iw} y={y(b)} height={Math.max(0, y(a) - y(b))} fill={color} fillOpacity={k === 2 ? 0.06 : 0.1} />;
            })}
            <line x1={M.l} x2={W - M.r} y1={y(stats.mean)} y2={y(stats.mean)} stroke={color} strokeOpacity={0.7} strokeDasharray="5 4" />
            {BAND_LABELS.map(([k, label]) => {
              const v = stats.mean + k * stats.sd;
              // drop a label that would crowd its inner neighbour (bands only a few px apart)
              if (k !== 0 && Math.abs(y(v) - y(v - Math.sign(k) * stats.sd)) < 11) return null;
              return (
                <text key={k} x={M.l + 4} y={y(v) - 3} className="num" fontSize="10" fill="var(--faint)">
                  {label}
                </text>
              );
            })}
          </g>
        )}
        <defs>
          <clipPath id={clipId}>
            <rect x={M.l} y={M.t - 2} width={iw} height={ih + 4} />
          </clipPath>
        </defs>
        {/* "now": the right edge is the time the history was read; the gap before it is time not sampled yet */}
        <g pointerEvents="none" aria-hidden="true">
          <line x1={W - M.r} x2={W - M.r} y1={M.t} y2={H - M.b} stroke="var(--line-strong)" strokeDasharray="2 3" />
        </g>
        {/* Every series shares x(): one time-to-pixel mapping over [window start, read time], clipped to the plot area. */}
        <g clipPath={`url(#${clipId})`}>
          {/* others first, so the focused line is drawn on top */}
          {scales
            .map((sc, i) => ({ sc, d: paths[i], i }))
            .reverse()
            .map(({ sc, d, i }) => (
              <path key={sc.s} d={d} fill="none" stroke={sc.color} strokeWidth={i === 0 ? 1.9 : 1.3} strokeOpacity={i === 0 ? 1 : 0.8} strokeLinejoin="round" />
            ))}
        </g>
        {hp && (
          <g pointerEvents="none">
            <line x1={x(hp.t)} x2={x(hp.t)} y1={M.t} y2={H - M.b} stroke="var(--line-strong)" />
            {scales.map((sc) => {
              const v = valueOf(hp, sc.s);
              return v === null ? null : <circle key={sc.s} cx={x(hp.t)} cy={yOf(sc)(v)} r={3.5} fill={sc.color} stroke="var(--panel)" strokeWidth={1.5} />;
            })}
          </g>
        )}
      </svg>
      {hp && (
        <div
          className="pointer-events-none absolute top-2 z-10 rounded-md border border-line-strong bg-raised px-2 py-1.5 text-[12px] shadow-pop"
          style={{ left: Math.min(Math.max(x(hp.t) + 10, M.l), W - 200) }}
        >
          <div className="text-[11px] text-muted">{new Date(hp.t).toLocaleString()}</div>
          {hp.mark !== null && (
            <div className="num flex justify-between gap-4">
              <span className="text-muted">Mark</span>
              <span>
                {usd(hp.mark, hp.mark >= 100 ? 2 : 4)}
                {hp.und !== null && <span className="text-muted"> ({(hp.mark / hp.und).toFixed(4)})</span>}
              </span>
            </div>
          )}
          {hp.iv !== null && (
            <div className="num flex justify-between gap-4">
              <span className="text-muted">Mark IV</span>
              <span>{hp.iv.toFixed(1)}%</span>
            </div>
          )}
          {hp.und !== null && (
            <div className="num flex justify-between gap-4">
              <span className="text-muted">Underlying</span>
              <span>{usd(hp.und, 0)}</span>
            </div>
          )}
          {stats && hv !== null && (
            <div className="num flex justify-between gap-4">
              <span className="text-muted">{SERIES_LABEL[focus].replace(' (USD)', '')} vs mean</span>
              <span>
                {moveText(focus, hv - stats.mean)}
                {stats.status !== 'flat' && <span className="text-muted"> ({zText(zOf(hv, stats))})</span>}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Series chips, as on the Volatility smile: click adds a series or focuses it (the focused one owns the left
 * axis, the bands and the headline), right-click, × or Delete removes it.
 */
function SeriesChips({ selected, focus, onFocus, onRemove, tone }: { selected: Series[]; focus: Series | null; onFocus: (s: Series) => void; onRemove: (s: Series) => void; tone: 'call' | 'put' }) {
  const removeChip = (s: Series, el: HTMLElement | null) => {
    const row = el?.closest('[data-chip-row]');
    const chips = row ? Array.from(row.querySelectorAll<HTMLButtonElement>('button[data-chip]')) : [];
    const i = chips.findIndex((b) => b.dataset.chip === s);
    onRemove(s);
    if (el && document.activeElement === el) (chips[i + 1] ?? chips[i - 1])?.focus();
  };
  return (
    <div className="flex flex-wrap items-center gap-1" data-chip-row role="group" aria-label="Series on the chart">
      {SERIES.map((s) => {
        const on = selected.includes(s);
        const focused = on && s === focus;
        const label = SERIES_LABEL[s];
        return (
          <span key={s} className={cx('inline-flex h-6 items-center rounded-[5px] border', on ? (focused ? 'border-accent bg-raised text-fg' : 'border-line-strong bg-raised text-fg') : 'border-line text-muted hover:text-fg')}>
            <button
              type="button"
              data-chip={s}
              aria-pressed={on}
              aria-current={focused || undefined}
              aria-keyshortcuts={on ? 'Delete Backspace' : undefined}
              title={on ? (focused ? `${label} is focused (left axis and bands). Right-click or Delete to remove it.` : `Focus ${label}. Right-click or Delete to remove it.`) : `Add ${label} to the chart`}
              onClick={() => onFocus(s)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (on) removeChip(s, e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (on && (e.key === 'Delete' || e.key === 'Backspace')) {
                  e.preventDefault();
                  removeChip(s, e.currentTarget);
                }
              }}
              className={cx('inline-flex h-full items-center gap-1.5 px-2 text-[12px]', on && 'pr-1')}
            >
              <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: on ? seriesColor(s, tone) : 'var(--line-strong)' }} aria-hidden="true" />
              {label}
            </button>
            {on && (
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Remove ${label} from the chart`}
                title={`Remove ${label}`}
                onClick={() => onRemove(s)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onRemove(s);
                }}
                className="flex h-full items-center pr-1.5 pl-0.5 text-[13px] leading-none text-muted hover:text-fg"
              >
                ×
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

type Cache = Partial<Record<Range, Point[]>>;

/** Mark price, mark IV or underlying over time, from the backend's recorded samples. */
export default function HistoryChart({ name, tone, className }: { name: string; tone: 'call' | 'put'; className?: string }) {
  const [cache, setCache] = useState<Cache>({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [range, setRange] = useState<Range | null>(null);
  // Mark price alone by default; mark IV and the underlying are added from the chips (the focused one gets the left
  // axis and bands).
  const [selected, setSelected] = useState<Series[]>(['price']);
  const [focusRaw, setFocus] = useState<Series>('price');
  const series: Series | null = selected.includes(focusRaw) ? focusRaw : (SERIES.find((s) => selected.includes(s)) ?? null);
  const addOrFocus = (s: Series) => {
    if (!selected.includes(s)) setSelected((cur) => [...cur, s]);
    setFocus(s);
  };
  const removeSeries = (s: Series) => setSelected((cur) => cur.filter((x) => x !== s));
  const [bands, setBands] = useState(true);
  const [end, setEnd] = useState(0);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    const now = Date.now();
    // Each range is shown as soon as it arrives: the chart appears with the default 1h window instead of waiting for
    // the slowest of the five requests. Loading ends when 1h is in, or when every request has settled.
    let settled = 0;
    let failures = 0;
    for (const r of RANGES) {
      fetchRange(name, r, now, ctl.signal)
        .then((pts) => {
          if (ctl.signal.aborted) return;
          setEnd(now);
          setCache((c) => ({ ...c, [r]: pts }));
          if (r === '1h') setLoading(false);
        })
        .catch(() => {
          failures++;
        })
        .finally(() => {
          if (ctl.signal.aborted || ++settled < RANGES.length) return;
          setEnd(now);
          setFailed(failures === RANGES.length);
          setLoading(false);
        });
    }
    return () => ctl.abort();
  }, [name, reload]);

  const available = useMemo(() => new Set(RANGES.filter((r) => cache[r]?.some((p) => p.mark !== null || p.iv !== null))), [cache]);
  const active: Range | null = range && available.has(range) ? range : available.has('1h') ? '1h' : (RANGES.find((r) => available.has(r)) ?? null);
  const data = useMemo(() => (active ? (cache[active] ?? []) : []), [active, cache]);
  const firstT = data.find((p) => p.mark !== null || p.iv !== null)?.t ?? 0;
  const startsLate = active !== null && firstT > end - RANGE_MINUTES[active] * 60_000 * 0.85;
  const missing = RANGES.filter((r) => !available.has(r));
  // From the plotted points, so the headline, the bands and the line always agree.
  // `data` is the selected window's samples, so the mean, σ and n follow the range buttons.
  const stats = useMemo(() => {
    if (!series) return null;
    const vals = data.map((p) => valueOf(p, series));
    const first = vals.find((v) => v !== null) ?? 0;
    return windowStats(vals, sdFloor(series, first));
  }, [data, series]);
  const level = stats ? statsLevel(stats) : null;
  const seriesName = series ? SERIES_NAME[series] : '';

  const actions = (
    <>
      <div role="group" aria-label="Time range" className="inline-flex rounded-[5px] border border-line bg-bg p-0.5">
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={active === r}
            disabled={loading || !available.has(r)}
            aria-label={`${r}, ${COARSE[r] ? 'hourly' : '1-minute'} samples`}
            onClick={() => setRange(r)}
            className={cx('num h-5 rounded-[3px] px-1.5 text-[12px] disabled:opacity-35', active === r ? 'bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'text-muted hover:text-fg')}
          >
            {r}
          </button>
        ))}
      </div>
      <Button
        size="sm"
        variant="ghost"
        disabled={loading}
        onClick={() => {
          setLoading(true);
          setReload((n) => n + 1);
        }}
      >
        Refresh
      </Button>
    </>
  );

  let body;
  if (loading && !cache['1h']) body = <Empty title="Loading history">Fetching the recorded samples for this contract.</Empty>;
  else if (!active)
    body = (
      <Empty title={failed ? "History couldn't be loaded" : 'No history for this contract yet'}>
        {failed ? (
          <Button
            size="sm"
            onClick={() => {
              setFailed(false);
              setLoading(true);
              setReload((n) => n + 1);
            }}
          >
            Retry
          </Button>
        ) : (
          'Samples appear here as the backend records them.'
        )}
      </Empty>
    );
  else
    body = (
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <SeriesChips selected={selected} focus={series} onFocus={addOrFocus} onRemove={removeSeries} tone={tone} />
          <button
            type="button"
            aria-pressed={bands}
            onClick={() => setBands((b) => !b)}
            title="Show the window mean and ±1σ / ±2σ bands behind the line"
            className={cx('h-6 rounded-[5px] border px-2 text-[12px]', bands ? 'border-line-strong bg-raised text-fg' : 'border-line text-muted hover:text-fg')}
          >
            Mean ± σ bands
          </button>
          {stats && level && series ? (
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px]" aria-live="polite">
              <span className="text-muted">Now</span>
              <span className="num font-semibold text-fg">{seriesText(series, stats.last)}</span>
              <span className="num text-fg">
                {moveText(series, stats.last - stats.mean)}
                {stats.status !== 'flat' && ` (${zText(stats.z)})`}
              </span>
              <span className="text-muted">vs {active} mean</span>
              <Pill tone={level.tone}>{level.label}</Pill>
              <span className="num text-muted">
                (mean {seriesText(series, stats.mean)}, σ {seriesText(series, stats.sd, true)}, {stats.n} samples
                {stats.status === 'flat' && `; σ under the ${seriesText(series, stats.floor, true)} floor, not graded`}
                {stats.status === 'few' && `; graded from ${RELIABLE_SAMPLES}`})
              </span>
              <InfoTip
                label="About the deviation from the mean"
                text={
                  <>
                    z = (latest {seriesName} − window mean) / σ, where the mean and σ (sample standard deviation) are taken over the {stats.n} recorded samples in
                    this {active} window, as the history API defines its z-scores. Within 1σ reads as in line, 1–2σ above or below, 2–3σ well above or below, beyond
                    3σ extreme. Two cases are not graded: with fewer than {RELIABLE_SAMPLES} samples the z is shown but marked &ldquo;few samples&rdquo;, and when σ
                    is below a materiality floor (0.10 vol pts for IV, 0.02% of the level for the underlying, 0.2% for the mark) the window is &ldquo;flat&rdquo;:
                    a few hundredths of a point divided by an even smaller σ would read as a large z when nothing happened, so only the move in units is shown.
                    A fixed contract&apos;s IV and price drift as its moneyness and time to expiry change, so short windows are the most meaningful. The z is
                    relative to this window only: it says how unusual now is versus the recent past, not where the value will go.
                  </>
                }
              />
            </span>
          ) : (
            <span className="text-[12px] text-faint">{series ? 'Too few samples in this window for a mean and spread (needs 3).' : 'Click a series chip to chart it.'}</span>
          )}
        </div>
        {series ? (
          <Plot data={data} range={active} selected={selected} focus={series} end={end} tone={tone} stats={bands ? stats : null} />
        ) : (
          <div className="grid min-h-[280px] flex-1 place-items-center text-[12px] text-muted">No series selected. Click Mark price, Mark IV or Underlying above to add one back.</div>
        )}
        {selected.length > 1 && series && (
          <p className="text-[11px] text-faint">
            Each line has its own scale: {SERIES_NAME[series]} on the left axis
            {`, ${SERIES_NAME[SERIES.filter((s) => s !== series && selected.includes(s))[0]]} on the right`}
            {selected.length > 2 && `, ${SERIES_NAME[SERIES.filter((s) => s !== series && selected.includes(s))[1]]} scaled to fit (hover for values)`}. Click a chip to
            move it to the left axis; right-click, × or Delete removes it.
          </p>
        )}
        {startsLate && <p className="text-[12px] text-warn">Samples for {active} start {new Date(firstT).toLocaleString()}; earlier ones were not recorded or have been dropped.</p>}
      </div>
    );

  return (
    <Panel title="History" actions={actions} className={cx('min-h-[380px]', className)} bodyClassName="flex flex-col">
      {body}
      <p className="px-3 pb-3 text-[11px] text-muted">
        History is kept for 10 days: 1-minute samples for the last 4 hours, hourly before that.
        {!loading && missing.length > 0 && active && ` No samples yet for ${missing.join(', ')}.`} Bid and ask are not recorded, so only the mark, its IV and the underlying are charted. Times are local; gaps mark missing samples.
      </p>
    </Panel>
  );
}
