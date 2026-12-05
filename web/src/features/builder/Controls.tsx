import { useId } from 'react';
import { expiryLabel } from '../../lib/format';
import type { PricedLeg } from '../../position/model';
import { cx } from '../../ui/util';

/** Date and IV-shift sliders under the payoff chart. */
export function PayoffControls({ day, setDay, maxDays, iv, setIv, active }: { day: number; setDay: (n: number) => void; maxDays: number; iv: number; setIv: (n: number) => void; active: PricedLeg[] }) {
  const first = active.length ? active.reduce((a, l) => (l.o.days_to_expiry < a.o.days_to_expiry ? l : a)) : null;
  const d = Math.min(day, maxDays);
  const ivId = useId();
  return (
    <div className="grid gap-x-6 gap-y-2 px-3 pt-1 pb-3 sm:grid-cols-2">
      <label className="flex flex-col gap-0.5 text-[12px] text-muted">
        <span className="flex justify-between">
          <span>Date</span>
          <span className="num text-fg">{d === 0 ? 'Today' : d >= maxDays && first ? `At expiry, ${expiryLabel(first.o.expiration)}` : `In ${d} days`}</span>
        </span>
        <input type="range" min={0} max={Math.max(1, maxDays)} step={1} value={d} disabled={maxDays < 1} onChange={(e) => setDay(Number(e.target.value))} className="accent-[var(--accent)]" />
      </label>
      <div className="flex flex-col gap-0.5 text-[12px] text-muted">
        <span className="flex items-center justify-between gap-2">
          <label htmlFor={ivId}>IV shift</label>
          <span className="flex items-center gap-2">
            <button type="button" aria-label="Reset the IV shift to 0" onClick={() => setIv(0)} className={cx('text-accent hover:underline coarse:min-h-[24px] coarse:px-1', iv === 0 && 'invisible')}>
              Reset
            </button>
            <span className="num text-fg">{iv > 0 ? '+' : iv < 0 ? '−' : ''}{Math.abs(iv)} vol pts</span>
          </span>
        </span>
        <input id={ivId} type="range" min={-30} max={30} step={1} value={iv} onChange={(e) => setIv(Number(e.target.value))} onDoubleClick={() => setIv(0)} className="accent-[var(--accent)]" />
      </div>
    </div>
  );
}
