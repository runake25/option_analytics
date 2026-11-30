import type { ReactNode } from 'react';
import { expiryLabel, int, money, pct, signed } from '../../lib/format';
import type { Analysis, Greeks, PricedLeg } from '../../position/model';
import { InfoTip, Stat } from '../../ui/primitives';
import { cx, signTone } from '../../ui/util';
import { GuideLink } from '../guide/GuideLink';
import { usd } from './logic';

/** Label-value row for the secondary groups: label left, number right. */
function Row({ label, hint, guide, children, tone }: { label: string; hint?: string; guide?: string; children: ReactNode; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 py-px">
      <dt className="flex shrink-0 items-center gap-1 text-[12px] text-muted">
        <span>
          {label}
          {hint && <InfoTip text={hint} label={`About ${label}`} />}
        </span>
        {guide && <GuideLink anchor={guide} label={`How ${label.toLowerCase()} are computed`} className="[&>span]:hidden" />}
      </dt>
      <dd className={cx('num text-right text-[13px]', tone)}>{children}</dd>
    </div>
  );
}

function Group({ title, guide, children }: { title: string; guide?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-0.5 flex items-center justify-between gap-2 text-[11px] font-medium tracking-wide text-faint uppercase">
        {title}
        {guide}
      </h3>
      <dl>{children}</dl>
    </div>
  );
}

/**
 * Risk and return of the book in three tiers: the outcome at the first expiry (headline numbers),
 * then what it costs and the greeks as compact label-value groups.
 */
export function Summary({
  analysis,
  netCost,
  fees,
  pnl,
  spot,
  active,
  greeks,
  tails,
}: {
  analysis: Analysis | null;
  netCost: number;
  fees: number;
  pnl: number;
  spot: number;
  active: PricedLeg[];
  greeks: Greeks;
  /** P&L at the first expiry with spot 20% lower and higher: a practical bound when max loss is unlimited. */
  tails?: { down: number; up: number } | null;
}) {
  const first = active.length ? active.reduce((a, l) => (l.o.days_to_expiry < a.o.days_to_expiry ? l : a)) : null;
  const gammaUsd = (greeks.gamma * spot * spot) / 100;
  return (
    <div className="@container flex flex-col gap-2.5 p-2.5">
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 @md:grid-cols-4">
        <Stat label="Max profit" value={analysis ? money(analysis.maxProfit, { sign: true }) : '—'} tone={analysis ? 'text-pos' : undefined} hint="Best P&L at the first expiry across all spot prices, net of fees." />
        <Stat
          label="Max loss"
          value={
            <span className="flex flex-col">
              <span className={analysis ? 'text-neg' : undefined}>{analysis ? money(analysis.maxLoss, { sign: true }) : '—'}</span>
              {tails && (
                <span className="text-[12px] text-muted">
                  −20% <span className={signTone(tails.down)}>{usd(tails.down)}</span>
                  <br />
                  +20% <span className={signTone(tails.up)}>{usd(tails.up)}</span>
                </span>
              )}
            </span>
          }
          hint="Worst P&L at the first expiry across all spot prices, net of fees. Below it: P&L at that expiry if spot ends 20% lower / 20% higher, a practical figure when the loss is unlimited."
        />
        <Stat
          label="Breakevens"
          value={
            analysis ? (
              analysis.breakevens.length ? (
                <span className="flex flex-col">
                  {analysis.breakevens.map((b) => (
                    <span key={b}>
                      {int(b)} <span className="text-[12px] text-muted">{signed((b / spot - 1) * 100, 1)}%</span>
                    </span>
                  ))}
                </span>
              ) : (
                'None'
              )
            ) : (
              '—'
            )
          }
          hint="Spot prices where the position's P&L at the first expiry crosses zero. Percentages are distance from the current spot."
        />
        <Stat
          label={
            <span className="flex items-center gap-1">
              Implied PoP
              <GuideLink anchor="distribution" label="How the implied distribution is computed" className="[&>span]:hidden" />
            </span>
          }
          value={analysis?.pop != null ? pct(analysis.pop * 100, 0) : '—'}
          hint="Chance of finishing in profit at the first expiry, under the options market's own pricing (risk-neutral, lognormal at the front leg's IV). It is not a forecast."
        />
      </div>
      {analysis?.multiExpiry && first && (
        <p className="rounded border border-line bg-raised px-2 py-1 text-[12px] text-muted">
          Measured at the first expiry, {expiryLabel(first.o.expiration)}; later legs valued at model price then.
        </p>
      )}
      <div className="grid gap-x-5 gap-y-2 border-t border-line pt-2 @md:grid-cols-2">
        <Group title="Cost">
          <Row label="Net cost" hint="What the legs cost at their entry prices (the live quote for legs without one), before fees. Debit means you pay, credit means you receive.">
            {netCost >= 0 ? `Debit ${money(netCost)}` : `Credit ${money(-netCost)}`}
          </Row>
          <Row
            label="Est. fees"
            guide="fees"
            hint="Opening fees: min(0.03% of index, 12.5% of option price) per option contract on Deribit, and 0.05% of notional for an underlying / perp leg. Max profit, max loss and breakevens already include them."
          >
            {money(fees)}
          </Row>
          <Row label="P&L since entry" tone={signTone(pnl)} hint="Closing every leg at today's exit prices versus its entry price, before fees.">
            {money(pnl, { sign: true })}
          </Row>
        </Group>
        <Group title="Greeks" guide={<GuideLink anchor="black76" label="Black-76" className="normal-case tracking-normal" />}>
          <Row label="Delta" hint="Coins of exposure: how many BTC or ETH the book behaves like. The dollar figure is that times spot.">
            {signed(greeks.delta, 2)} <span className="text-[12px] text-muted">{money(greeks.deltaUsd, { sign: true })}</span>
          </Row>
          <Row label="Gamma per 1%" hint="How much the dollar delta changes if spot moves 1%: gamma × spot² / 100, summed over the book.">
            {money(gammaUsd, { sign: true })}
          </Row>
          <Row label="Vega per vol pt" hint="P&L if implied volatility rises by one point.">
            {money(greeks.vega, { sign: true })}
          </Row>
          <Row label="Theta per day" tone={signTone(greeks.theta)} hint="P&L from one day passing with nothing else changing.">
            {money(greeks.theta, { sign: true })}
          </Row>
        </Group>
      </div>
    </div>
  );
}
