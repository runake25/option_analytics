import { useChartSize, useScrub } from '../../ui/chart';
import { cx } from '../../ui/util';
import type { Point } from './format';

/** Horizontal space per reading: a 3px bar and a 1px gap. */
const PITCH = 4;

/**
 * Recent readings as bars from zero, oldest left and newest on the right edge, one bar per poll and as many as fit
 * the width. A new reading grows in at the right. Hover, drag or arrow keys read a bar's value and age.
 */
export function Bars({ points, fmt, label, className }: { points: Point[]; fmt: (v: number) => string; label: string; className?: string }) {
  const [box, size] = useChartSize<HTMLDivElement>();
  const slots = Math.max(1, Math.floor(size.w / PITCH));
  const shown = points.slice(-slots);
  const n = shown.length;
  const hi = Math.max(0, ...shown.map((p) => p.v));
  const scrub = useScrub(n, (x) => {
    const i = n - 1 - Math.floor((size.w - x) / PITCH);
    return i >= 0 && i < n ? i : null;
  });
  const read = scrub.i === null ? null : shown[scrub.i];
  const newest = shown[n - 1];
  const description =
    n < 2 ? `${label}: bars appear after a few readings` : `${label}: last ${n} readings, now ${fmt(newest.v)}, highest ${fmt(hi)}, lowest ${fmt(Math.min(...shown.map((p) => p.v)))}`;

  return (
    <div ref={box} {...scrub.plot} className={cx('relative h-6 outline-none focus-visible:ring-1 focus-visible:ring-accent', className)} role="img" aria-label={description}>
      <div className="absolute inset-0 flex items-end justify-end gap-px border-b border-line" aria-hidden>
        {shown.map((p, i) => (
          <span
            key={p.at}
            className={cx('od-bar w-[3px] shrink-0 rounded-t-[1px] bg-accent', i === scrub.i ? 'opacity-100' : i === n - 1 ? 'opacity-90' : 'opacity-45')}
            // A reading of zero still shows a 1px stub so the row reads as "measured, nothing happened".
            style={{ height: hi > 0 ? `max(1px, ${(p.v / hi) * 100}%)` : '1px' }}
          />
        ))}
      </div>
      {read && (
        <span
          className={cx(
            'num pointer-events-none absolute -top-6 z-10 rounded border border-line-strong bg-pop px-1.5 text-[11px] whitespace-nowrap text-fg shadow-pop',
            scrub.i! > n / 2 ? '-translate-x-full' : '',
          )}
          style={{ left: size.w - (n - 1 - scrub.i!) * PITCH - 2 }}
        >
          {fmt(read.v)} <span className="text-muted">{newest.at === read.at ? 'now' : `${Math.round((newest.at - read.at) / 1000)}s ago`}</span>
        </span>
      )}
    </div>
  );
}
