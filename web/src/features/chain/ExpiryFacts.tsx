import { useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { compactQty, int, signed } from '../../lib/format';
import type { ChainRow } from '../../lib/options';
import { useNow } from '../../lib/useNow';
import { Term } from '../../ui/data';
import { Collapse } from '../../ui/animated';
import { cx } from '../../ui/util';
import { atmStraddleUsd, butterfly25, expectedMove, maxPainStrike, putCallOiRatio, riskReversal25 } from './expiryStats';
import { expiryShort, timeLeft } from './shared';

const MS_PER_YEAR = 365 * 86_400_000;
const MORE_KEY = 'od.markets.factsMore';

/** Open/closed state of "More", remembered across visits when storage works. */
function useMoreFlag(): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(MORE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const set = useCallback((v: boolean) => {
    setOpen(v);
    try {
      localStorage.setItem(MORE_KEY, v ? '1' : '0');
    } catch {
      /* storage unavailable: lasts for this visit */
    }
  }, []);
  return [open, set];
}

/** Plain reading of the 25-delta risk reversal, so the sign needs no trading background. */
function rrReading(rr: number): string {
  if (rr <= -0.5) return 'puts dearer';
  if (rr >= 0.5) return 'calls dearer';
  return 'balanced';
}

/** One label and value on the key line. The label is a dotted term that explains itself on hover or tap. */
function Fact({ label, tip, children, sub, strong, className }: { label: ReactNode; tip: ReactNode; children: ReactNode; sub?: ReactNode; strong?: boolean; className?: string }) {
  return (
    <div className={cx('flex min-w-0 items-baseline gap-1.5 whitespace-nowrap', className)}>
      <span className="text-[12px] text-muted">
        <Term tip={tip}>{label}</Term>
      </span>
      <span className={cx('num', strong ? 'text-[15px] font-medium' : 'text-[13px] text-fg')}>{children}</span>
      {sub !== undefined && sub !== null && <span className="num text-[11px] text-muted">{sub}</span>}
    </div>
  );
}

const Sep = () => <span aria-hidden="true" className="h-3.5 w-px shrink-0 self-center bg-line max-md:hidden" />;

export interface ExpiryFactsProps {
  rows: ChainRow[];
  expiry: string;
  forward: number;
  /** The underlying's index (spot), as in the top bar: the forward is quoted against it. */
  index: number;
  atmIv: number;
  volumeUsd: number;
  oi: number;
  underlying: string;
  time: number;
}

/**
 * The selected expiry on one line, read left to right the way the chain is used: how long it has, where the strikes
 * are measured from (the forward, and how far it sits from the index in the top bar), what vol costs at the money for
 * this expiry and what that means as a move. Skew and positioning wait behind "More".
 */
export function ExpiryFacts({ rows, expiry, forward, index, atmIv, volumeUsd, oi, underlying, time }: ExpiryFactsProps) {
  const now = useNow();
  const [more, setMore] = useMoreFlag();
  const moreId = useId();
  const oiRatio = useMemo(() => putCallOiRatio(rows), [rows]);
  const maxPain = useMemo(() => maxPainStrike(rows), [rows]);
  const rr = useMemo(() => riskReversal25(rows), [rows]);
  const fly = useMemo(() => butterfly25(rows, atmIv), [rows, atmIv]);
  const straddle = useMemo(() => atmStraddleUsd(rows, forward), [rows, forward]);
  const move = expectedMove(forward, atmIv, (time - now) / MS_PER_YEAR);
  const basis = index > 0 ? forward - index : null;

  return (
    <div data-expiry-facts className="flex min-w-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="num text-[12px] whitespace-nowrap text-muted" title={`${expiryShort(expiry)}, settles 08:00 UTC`}>
          {timeLeft(time - now)} left
        </span>
        <Sep />
        <Fact
          label="Forward"
          strong
          tip={`The price the market implies for ${underlying} on this expiry date. The chain is centred on it and in-the-money is judged against it, not against the index. The difference to the index in the top bar is the basis (funding and carry to expiry).`}
          sub={basis === null ? undefined : `${basis >= 0 ? '+' : '−'}${int(Math.round(Math.abs(basis)))} vs index`}
        >
          <span className="text-accent">{int(Math.round(forward))}</span>
        </Fact>
        <Sep />
        <Fact
          label="ATM IV"
          tip="Mark implied volatility of the strike nearest this expiry's forward: what vol costs at the money for this expiry only. Other expiries have their own; the Volatility page lays them out as a term structure."
        >
          {atmIv > 0 ? `${atmIv.toFixed(1)}%` : '—'}
        </Fact>
        <Sep />
        <Fact
          label="1σ move"
          tip="The one-standard-deviation move to this expiry implied by ATM vol: forward × ATM IV × √(time to expiry). About 68% of outcomes land inside it if prices are lognormal. A market-implied range, not a forecast; the shaded band on the smile is this range."
          sub={move ? `±${move.pct.toFixed(1)}%` : undefined}
        >
          {move ? `±${int(Math.round(move.usd))}` : '—'}
        </Fact>
        <button
          type="button"
          aria-expanded={more}
          aria-controls={moreId}
          onClick={() => setMore(!more)}
          title={more ? 'Hide the secondary stats' : 'Risk reversal, butterfly, straddle, volume, open interest, put/call OI and max pain'}
          className="ml-auto inline-flex h-6 items-center gap-1 rounded-[4px] px-1.5 text-[12px] text-muted transition-colors hover:bg-raised hover:text-fg"
        >
          {more ? 'Less' : 'More'}
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={cx(more && 'rotate-180')}>
            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <Collapse open={more} id={moreId}>
        <div role="group" aria-label="More stats for this expiry" className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-1.5">
          <Fact
            label="25Δ RR"
            tip="25-delta risk reversal: IV of the 25-delta call minus IV of the 25-delta put, in vol points. Negative means downside protection (puts) costs more; within ±0.5 reads as balanced."
            sub={rr === null ? undefined : rrReading(rr)}
          >
            {rr === null ? '—' : signed(rr, 1)}
          </Fact>
          <Fact label="ATM straddle" tip="Mid price of the call plus the put at the strike nearest the forward, in USD: the market's price for a move either way, about 0.8× the 1σ move.">
            {straddle === null ? '—' : int(Math.round(straddle))}
          </Fact>
          <Fact label="25Δ fly" tip="Average IV of the 25-delta call and put minus ATM IV, in vol points. Positive means the wings are priced over the centre.">
            {fly === null ? '—' : signed(fly, 1)}
          </Fact>
          <Fact label="24h volume" tip="Traded notional in this expiry over the last 24 hours, in USD." sub="USD">
            {compactQty(volumeUsd)}
          </Fact>
          <Fact label="Open interest" tip="Contracts outstanding in this expiry, in units of the underlying." sub={underlying}>
            {compactQty(oi)}
          </Fact>
          <Fact label="Put/call OI" tip="Open interest in puts divided by open interest in calls for this expiry. Above 1 means more puts are outstanding.">
            {oiRatio === null ? '—' : oiRatio.toFixed(2)}
          </Fact>
          <Fact label="Max pain" tip="Strike at which open options would expire worth the least in total. Some traders watch it into expiry; it is not a forecast.">
            {maxPain === null ? '—' : int(maxPain)}
          </Fact>
        </div>
      </Collapse>
    </div>
  );
}
