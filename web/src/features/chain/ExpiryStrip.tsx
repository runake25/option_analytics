import { useEffect } from 'react';
import type { ExpirySummary } from '../../lib/options';
import { useScrollFade } from '../../ui/chart';
import { useIndicator } from '../../ui/motion';
import { cx } from '../../ui/util';
import { expiryShort, tenorTag, timeLeft } from './shared';

/** "29 Nov" without the year, for chips; the year shows only when it is not this one. */
const chipDates = new Map<string, string>();
function chipDate(code: string, time: number): string {
  const year = new Date().getUTCFullYear();
  const key = `${code}|${year}`;
  let out = chipDates.get(key);
  if (out === undefined) {
    const full = expiryShort(code);
    out = new Date(time).getUTCFullYear() === year ? full.replace(/ '\d\d$/, '') : full;
    chipDates.set(key, out);
  }
  return out;
}

/**
 * One chip per expiry, front first, each just its date: the selected expiry's time left, forward and vol are on the
 * line below, so the chips need not repeat them. When the row is wider than the space it scrolls and fades at the edge
 * that has more, rather than cutting a chip in half.
 */
export function ExpiryStrip({ expiries, value, now, onChange }: { expiries: ExpirySummary[]; value: string | null; now: number; onChange: (code: string) => void }) {
  const [box, thumb] = useIndicator<HTMLDivElement>(`${value}|${expiries.length}`);
  const fade = useScrollFade<HTMLDivElement>();

  useEffect(() => {
    const c = box.current?.parentElement;
    if (!c) return;
    const el = c.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (el && (el.offsetLeft < c.scrollLeft || el.offsetLeft + el.offsetWidth > c.scrollLeft + c.clientWidth)) {
      c.scrollLeft = el.offsetLeft - c.clientWidth / 2 + el.offsetWidth / 2;
    }
  }, [box, value, expiries.length]);

  return (
    <div ref={fade} className="od-fade-x min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
