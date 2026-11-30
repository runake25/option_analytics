import { expiryLabel } from '../../lib/format';
import { InfoTip, Panel } from '../../ui/primitives';
import type { Slice } from '../../vol/smile';
import { useElementWidth } from '../builder/useElementWidth';
import { axisTicks, dayTicks } from './logic';
import { GuideLink } from '../guide/GuideLink';

interface Series {
  label: string;
  color: string;
  dash?: string;
  values: Array<number | null>;
}

/** Right padding leaves room for half of the last day label so it is never clipped. */
const PAD = { l: 38, r: 22, t: 8, b: 26 };
const MIN_TICK_GAP = 30;

function TermChart({ slices, series, selected, onToggle, fmt, title, h = 150 }: { slices: Slice[]; series: Series[]; selected: string[]; onToggle: (c: string) => void; fmt: (v: number) => string; title: string; h?: number }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const w = Math.max(200, width);
  const iw = w - PAD.l - PAD.r;
  const ih = h - PAD.t - PAD.b;
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null && Number.isFinite(v));
  if (!all.length) return <div ref={ref} />;
  const min = Math.min(...all);
  const max = Math.max(...all);
  const pad = (max - min) * 0.08 || 1;
  const { ticks: yt, lo, hi } = axisTicks(min - pad, max + pad);
  // sqrt(days) axis anchored at 0 days: spreads the crowded front end without hiding the back.
  const xs = slices.map((s) => Math.sqrt(s.days));
  const x1 = Math.max(...xs, 1);
  const XD = (d: number) => PAD.l + (Math.sqrt(d) / x1) * iw;
  const X = (i: number) => XD(slices[i].days);
  const Y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * ih;
  const xt: number[] = [];
  for (const d of dayTicks(x1 * x1)) if (!xt.length || XD(d) - XD(xt[xt.length - 1]) >= MIN_TICK_GAP) xt.push(d);
  return (
    <div ref={ref}>
      <div className="px-3 pt-1.5 text-[12px] text-muted">
        {title}
        <span className="ml-2 inline-flex gap-2">
          {series.length > 1 &&
            series.map((s) => (
              <span key={s.label} className="inline-flex items-center gap-1">
                <svg width="14" height="6" aria-hidden>
                  <line x1="0" x2="14" y1="3" y2="3" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} />
                </svg>
                {s.label}
              </span>
            ))}
        </span>
      </div>
      <svg width={w} height={h} role="group" aria-label={title}>
        {yt.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={PAD.l + iw} y1={Y(t)} y2={Y(t)} stroke="var(--line)" strokeWidth={t === 0 ? 1 : 0.6} />
            <text x={PAD.l - 5} y={Y(t) + 3.5} textAnchor="end" className="num" fontSize="10.5" fill="var(--muted)">
              {fmt(t)}
            </text>
          </g>
        ))}
        {series.map((s) => {
          const pts = s.values.map((v, i) => (v === null || !Number.isFinite(v) ? null : ([X(i), Y(v)] as const)));
          const d = pts.filter(Boolean).map((q, i) => `${i ? 'L' : 'M'}${q![0].toFixed(1)},${q![1].toFixed(1)}`).join('');
          return (
            <g key={s.label}>
              <path d={d} fill="none" stroke={s.color} strokeWidth={1.5} strokeDasharray={s.dash} />
              {pts.map((q, i) =>
                q ? (
                  <g
                    key={i}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected.includes(slices[i].expiry)}
                    aria-label={`${expiryLabel(slices[i].expiry)} ${s.label} ${fmt(s.values[i]!)}. Toggle in smile.`}
                    onClick={() => onToggle(slices[i].expiry)}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onToggle(slices[i].expiry))}
                    className="cursor-pointer"
                  >
                    <circle cx={q[0]} cy={q[1]} r={9} fill="transparent" />
                    <circle cx={q[0]} cy={q[1]} r={selected.includes(slices[i].expiry) ? 4 : 2.5} fill={selected.includes(slices[i].expiry) ? s.color : 'var(--panel)'} stroke={s.color} strokeWidth={1.4} />
                  </g>
                ) : null,
              )}
            </g>
          );
        })}
        {xt.map((d) => (
          <g key={d}>
            <line x1={XD(d)} x2={XD(d)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--line)" strokeWidth={0.5} strokeDasharray="2 3" />
            <text x={XD(d)} y={h - 6} textAnchor="middle" className="num" fontSize="10" fill="var(--muted)">
              {d}d
            </text>
          </g>
        ))}
        {/* rug: one small tick per listed expiry, so the spacing of the data is visible */}
        {slices.map((s) => (
          <line key={s.expiry} x1={XD(s.days)} x2={XD(s.days)} y1={PAD.t + ih} y2={PAD.t + ih + 3} stroke="var(--faint)" strokeWidth={1} />
        ))}
      </svg>
    </div>
  );
}

export function TermStructure({ slices, selected, onToggle }: { slices: Slice[]; selected: string[]; onToggle: (c: string) => void }) {
  const fitted = slices.filter((s) => s.fit);
  return (
    <Panel
      title="Term structure"
      actions={
        <>
          <InfoTip text="Fitted values across expiries. Click a point to add or remove that expiry in the smile. The x axis is days to expiry on a square-root scale, with a tick under each listed expiry." />
          <GuideLink anchor="term" />
        </>
      }
    >
      <TermChart slices={fitted} selected={selected} onToggle={onToggle} title="ATM IV" fmt={(v) => `${v.toFixed(0)}%`} series={[{ label: 'ATM IV', color: 'var(--fg)', values: fitted.map((s) => s.atmIv) }]} />
      <TermChart
        slices={fitted}
        selected={selected}
        onToggle={onToggle}
        title="25Δ skew and wings, vol pts"
        fmt={(v) => String(+v.toFixed(1))}
        series={[
          { label: 'Risk reversal', color: 'var(--accent)', values: fitted.map((s) => s.rr25) },
          { label: 'Butterfly', color: 'var(--muted)', dash: '4 3', values: fitted.map((s) => s.bf25) },
        ]}
      />
    </Panel>
  );
}
