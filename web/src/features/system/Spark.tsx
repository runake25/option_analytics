import { useId, useState } from 'react';
import { cx } from '../../ui/util';

const W = 120;
const H = 24;

/**
 * A small trend line of recent readings (oldest left, newest right), one reading per poll.
 * Hovering shows the value at that point. Until there are two readings it draws a faint dashed baseline.
 */
export function Spark({ values, fmt, stepSeconds, label, className }: { values: number[]; fmt: (v: number) => string; stepSeconds: number; label: string; className?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId();
  if (values.length < 2) {
    // Same footprint as the chart, so tiles do not jump when it arrives. The page says once that trends are filling in.
    return (
      <div className={cx('flex h-6 items-center min-[1800px]:h-10', className)} role="img" aria-label={`${label}: trend appears after a few readings`}>
        <span className="h-0 w-full border-t border-dashed border-line" />
      </div>
    );
  }
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < Math.abs(hi) * 1e-6 || hi === lo) {
    // A flat series sits mid-height instead of hugging an edge.
    const pad = Math.abs(hi) * 0.05 || 1;
    lo -= pad;
    hi += pad;
  }
  const n = values.length;
  const x = (i: number) => (i / (n - 1)) * W;
  const y = (v: number) => H - 2 - ((v - lo) / (hi - lo)) * (H - 4);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join('');
  const area = `${line}L${W},${H}L0,${H}Z`;
  const i = hover ?? n - 1;
  const ago = (n - 1 - i) * stepSeconds;
  return (
    <div
      className={cx('relative h-6 text-accent min-[1800px]:h-10', className)}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
      }}
      onPointerLeave={() => setHover(null)}
      role="img"
      aria-label={`${label}: last ${n} readings, from ${fmt(values[0])} to ${fmt(values[n - 1])}, range ${fmt(Math.min(...values))} to ${fmt(Math.max(...values))}`}
    >
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-full w-full overflow-visible" aria-hidden>
        <defs>
          <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#${gid})`} />
        <path d={line} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        {hover !== null && <line x1={x(i)} x2={x(i)} y1={0} y2={H} stroke="var(--line-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
      <span className="pointer-events-none absolute size-[6px] -translate-1/2 rounded-full bg-accent ring-2 ring-panel" style={{ left: `${(x(i) / W) * 100}%`, top: `${(y(values[i]) / H) * 100}%` }} aria-hidden />
      {hover !== null && (
        <span
          className={cx('num pointer-events-none absolute -top-5 z-10 rounded border border-line-strong bg-raised px-1.5 text-[11px] whitespace-nowrap text-fg shadow-pop', i > (n - 1) / 2 ? '-translate-x-full' : '')}
          style={{ left: `${(x(i) / W) * 100}%` }}
        >
          {fmt(values[i])} <span className="text-muted">{ago ? `${ago}s ago` : 'now'}</span>
        </span>
      )}
    </div>
  );
}
