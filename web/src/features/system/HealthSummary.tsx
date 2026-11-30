import { SectionHead, Term } from '../../ui/data';
import { Button } from '../../ui/primitives';
import { cx } from '../../ui/util';
import { TIER_LABEL, TIER_MEANING, type Check, type Health, type Tier } from './health';

/** Text colour per tier. Watch and Degraded share amber; the word and the dot shape tell them apart. */
const TIER_TEXT: Record<Tier, string> = { ok: 'text-pos', watch: 'text-warn', degraded: 'text-warn', down: 'text-neg', unknown: 'text-muted' };

/** Filled dot for a settled state, hollow ring for Watch (early signal) and Unknown (no reading). */
const DOT: Record<Tier, string> = {
  ok: 'bg-pos',
  watch: 'border-2 border-warn',
  degraded: 'bg-warn',
  down: 'bg-neg',
  unknown: 'border-2 border-faint',
};

function TierDot({ tier, size = 'sm' }: { tier: Tier; size?: 'sm' | 'lg' }) {
  return <span className={cx('inline-block shrink-0 rounded-full', size === 'lg' ? 'size-3' : 'size-2', DOT[tier])} aria-hidden />;
}

const TIERS: Tier[] = ['ok', 'watch', 'degraded', 'down', 'unknown'];

const HOW = (
  <span className="block space-y-1.5 text-left">
    <span className="block">
      The overall state is the <b>worst</b> state among the critical checks, never an average: one critical check at Down makes the whole system Down even if every other
      check is Healthy.
    </span>
    <span className="block">Supporting checks can raise it to Watch or Degraded, never to Down. Unknown shows while a critical check has no reading yet.</span>
    {TIERS.map((t) => (
      <span key={t} className="flex items-baseline gap-1.5">
        <TierDot tier={t} />
        <span>
          <b>{TIER_LABEL[t]}</b>: {TIER_MEANING[t]}
        </span>
      </span>
    ))}
  </span>
);

/** Figures in the number face; a phrase that merely contains a number stays in the label face. */
const isFigure = (s: string) => /^[\d—]/.test(s);

function CheckRows({ checks }: { checks: Check[] }) {
  return (
    <table className="w-full text-[13px]">
      <thead className="sr-only">
        <tr>
          <th scope="col">Check and threshold</th>
          <th scope="col">State</th>
          <th scope="col">Now</th>
        </tr>
      </thead>
      <tbody>
        {checks.map((c) => (
          <tr key={c.id} className="border-t border-line/60 align-top">
            <th scope="row" className="max-w-0 py-1 pr-2 pl-3 text-left font-normal">
              <span className="flex min-w-0 items-center gap-2">
                <TierDot tier={c.tier} />
                <Term tip={c.about}>{c.label}</Term>
              </span>
              <span className="block pl-4 text-[11px] text-muted sm:truncate" title={c.rule}>
                {c.rule}
              </span>
            </th>
            <td className={cx('w-[1%] py-1 pr-2 text-[12px] whitespace-nowrap', TIER_TEXT[c.tier])}>{TIER_LABEL[c.tier]}</td>
            <td className="w-[1%] py-1 pr-3 text-right whitespace-nowrap">
              <span className={cx(isFigure(c.value) && 'num')}>{c.value}</span>
              {c.note && <span className={'block max-w-[24ch] truncate text-[11px] text-muted sm:max-w-[34ch]'} title={c.note}>{c.note}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The page's one status display: the overall tier, a sentence, and the checks behind it (worst first).
 * Tiles further down take their colour from the same checks.
 */
export function HealthSummary({ health, onRetry, retrying }: { health: Health; onRetry: () => void; retrying: boolean }) {
  const { tier, counts } = health;
  const metricsFailing = health.critical.some((c) => c.id === 'metrics' && (c.tier === 'down' || c.tier === 'degraded'));
  const total = health.critical.length + health.supporting.length;
  const tally = TIERS.filter((t) => counts[t])
    .map((t) => `${counts[t]} ${TIER_LABEL[t].toLowerCase()}`)
    .join(', ');
  return (
    <section aria-labelledby="sys-health-h" className="overflow-hidden rounded-md border border-line bg-panel">
      <div className="grid gap-px bg-line/60 lg:grid-cols-2 xl:grid-cols-[minmax(260px,0.8fr)_1fr_1fr]">
        <div className="flex min-w-0 flex-col gap-1.5 bg-panel px-3 pt-1.5 pb-3 lg:col-span-2 xl:col-span-1">
          <SectionHead id="sys-health-h" title="System health" aside={<Term tip={HOW} className="text-muted">How it is judged</Term>} />
          <div role="status" aria-live="polite" className="flex min-w-0 flex-col gap-1.5">
            <div className={cx('flex items-center gap-2 text-[22px] leading-none font-semibold', TIER_TEXT[tier])}>
              <TierDot tier={tier} size="lg" />
              {TIER_LABEL[tier]}
            </div>
            <p className="text-[13px] leading-snug text-fg">{health.sentence}</p>
          </div>
          <p className="text-[12px] text-muted">
            {total} checks: {tally}.
          </p>
          {metricsFailing && (
            <Button size="sm" variant="danger" onClick={onRetry} disabled={retrying} className="self-start">
              Retry now
            </Button>
          )}
        </div>
        <div className="min-w-0 bg-panel">
          <SectionHead title="Critical" note="the worst one sets the overall state" className="px-3 pt-1.5" />
          <CheckRows checks={health.critical} />
        </div>
        <div className="min-w-0 bg-panel">
          <SectionHead title="Supporting" note="raise it to Watch or Degraded, never Down" className="px-3 pt-1.5" />
          <CheckRows checks={health.supporting} />
        </div>
      </div>
    </section>
  );
}
