import { useEffect, useRef } from 'react';
import type { ExpirySummary } from '../../lib/options';
import { useIndicator } from '../../ui/motion';
import { cx } from '../../ui/util';
import { expiryShort, tenorTag, timeLeft } from './shared';

/** "29 Nov" without the year, for chips; the year shows only when it is not this one. */
function chipDate(code: string, time: number): string {
  const full = expiryShort(code);
  return new Date(time).getUTCFullYear() === new Date().getUTCFullYear() ? full.replace(/ '\d\d$/, '') : full;
}

/**
 * One chip per expiry, front first, each just its date: the selected expiry's time left, forward and vol are on the
 * line below, so the chips need not repeat them. When the row is wider than the space it scrolls and fades at the edge
 * that has more, rather than cutting a chip in half.
 */
export function ExpiryStrip({ expiries, value, now, onChange }: { expiries: ExpirySummary[]; value: string | null; now: number; onChange: (code: string) => void }) {
  const [box, thumb] = useIndicator<HTMLDivElement>(`${value}|${expiries.length}`);
  const scroller = useRef<HTMLDivElement>(null);

  // Keep the selected chip in view, and mark which edges have more chips beyond them (for the fade).
  useEffect(() => {
    const c = scroller.current;
    if (!c) return;
    const el = c.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (el && (el.offsetLeft < c.scrollLeft || el.offsetLeft + el.offsetWidth > c.scrollLeft + c.clientWidth)) {
      c.scrollLeft = el.offsetLeft - c.clientWidth / 2 + el.offsetWidth / 2;
    }
  }, [value, expiries.length]);
  useEffect(() => {
    const c = scroller.current;
    if (!c) return;
    const edges = () => {
      c.toggleAttribute('data-more-left', c.scrollLeft > 2);
      c.toggleAttribute('data-more-right', c.scrollLeft + c.clientWidth < c.scrollWidth - 2);
    };
    edges();
    c.addEventListener('scroll', edges, { passive: true });
    const ro = new ResizeObserver(edges);
    ro.observe(c);
    return () => {
      c.removeEventListener('scroll', edges);
      ro.disconnect();
    };
  }, [expiries.length]);

  return (
    <div ref={scroller} className="od-fade-x min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div ref={box} role="group" aria-label="Expiry" className="relative flex w-max gap-0.5">
        <span ref={thumb} aria-hidden="true" className="od-ind rounded-[5px] border border-accent bg-accent/10" />
        {expiries.map((e) => {
          const on = e.code === value;
          const tenor = tenorTag(e.days);
          const left = e.time - now;
          return (
            <button
              key={e.code}
              type="button"
              aria-pressed={on}
              aria-label={`${expiryShort(e.code)}, ${timeLeft(left)} left${tenor ? ` (about ${tenor})` : ''}`}
              title={`${expiryShort(e.code)} 08:00 UTC · ${timeLeft(left)} left`}
              onClick={() => onChange(e.code)}
              className={cx(
                'relative h-7 shrink-0 rounded-[5px] border border-transparent px-2.5 text-[13px] whitespace-nowrap',
                on ? 'font-semibold text-fg' : 'text-muted hover:border-line hover:text-fg',
              )}
            >
              {chipDate(e.code, e.time)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
