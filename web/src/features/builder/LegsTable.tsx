import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { coin, money, price, signed } from '../../lib/format';
import { MIN_QTY } from '../../lib/options';
import { legLabel, LINEAR_STEP, linearPnlSinceEntry, type Leg, type PricedLeg, type PricedLinear } from '../../position/model';
import type { OptionData } from '../../types';
import { normalizeQty, underlyingOf, useWorkspace } from '../../store/workspace';
import { Button, HIT_40, InfoTip, Pill } from '../../ui/primitives';
import { cx, signTone } from '../../ui/util';
import { useChartSize } from '../../ui/chart';

function prem(usd: number, o: PricedLeg['o'], unit: 'usd' | 'coin'): string {
  return unit === 'coin' ? coin(usd / o.underlying_price) : price(usd, o.underlying);
}

/** Size stepper. Option legs step by the exchange minimum; the underlying leg by 0.1 coin (typed sizes keep 0.001). */
function QtyCell({ leg, o }: { leg: Leg; o?: OptionData }) {
  const setQty = useWorkspace((s) => s.setQty);
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const step = o ? (MIN_QTY[o.underlying] ?? 1) : 0.1;
  const min = o ? step : LINEAR_STEP;
  const apply = (raw: number) => {
    const asked = Number.isFinite(raw) ? raw : leg.qty;
    const applied = setQty(leg.instrument, asked, o);
    setNote(Math.abs(applied - asked) > 1e-9 ? `Adjusted to ${+applied.toFixed(3)}` : null);
    setDraft(null);
  };
  return (
    <div className="flex flex-col items-end">
      <div className="inline-flex items-center rounded-[5px] border border-line bg-bg">
        <button type="button" aria-label={`Decrease size of ${legLabel(leg.instrument)}`} className={cx('h-6 w-6 shrink-0 text-muted hover:text-fg', HIT_40)} onClick={() => apply(o ? normalizeQty(o.underlying, leg.qty - step) : Math.max(min, +(leg.qty - step).toFixed(3)))}>
          −
        </button>
        <input
          aria-label={`Size of ${legLabel(leg.instrument)} in contracts`}
          inputMode="decimal"
          className="num h-6 w-11 bg-transparent text-center text-[13px] outline-none focus-visible:outline-accent"
          value={draft ?? String(+leg.qty.toFixed(3))}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft !== null && apply(parseFloat(draft))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') setDraft(null);
          }}
        />
        <button type="button" aria-label={`Increase size of ${legLabel(leg.instrument)}`} className={cx('h-6 w-6 shrink-0 text-muted hover:text-fg', HIT_40)} onClick={() => apply(leg.qty + step)}>
          +
        </button>
      </div>
      {note && (
        <span className="text-[11px] text-warn" role="status">
          {note}
        </span>
      )}
    </div>
  );
}

const TH = 'px-1.5 py-1 text-[11px] font-normal text-muted whitespace-nowrap';
const TD = 'px-1.5 py-1';

const FEE_TIP = 'Deribit option fee: the smaller of 0.03% of the index price and 12.5% of the option price, per contract. Combo discounts are ignored.';
const ENTRY_TIP = 'What the leg cost when you added it, per contract. Legs without a recorded entry are valued at the live quote.';
const EXIT_TIP = 'What you could close the leg for right now: the bid for longs, the ask for shorts (or the mark in Mark mode).';

/** Widths (of the Legs panel body) at which the table sheds its lowest-value columns. */
const SHOW_FEE = 700;
const SHOW_IV = 620;
const CARDS_BELOW = 540;

function SideButton({ l, flip }: { l: Leg; flip: (i: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => flip(l.instrument)}
      aria-label={`${l.side === 1 ? 'Long' : 'Short'} ${legLabel(l.instrument)}. Click to flip.`}
      className={cx('h-6 rounded-[5px] border px-2 text-[12px] font-medium', l.side === 1 ? 'border-call/40 bg-call/12 text-call' : 'border-put/40 bg-put/12 text-put')}
    >
      {l.side === 1 ? 'Long' : 'Short'}
    </button>
  );
}

function ContractLink({ l, withUnderlying }: { l: PricedLeg; withUnderlying: boolean }) {
  return (
    <>
      <Link to={`/option/${encodeURIComponent(l.instrument)}`} className={cx('hover:underline', l.o.option_type === 'call' ? 'text-call' : 'text-put')}>
        {legLabel(l.instrument)}
      </Link>
      {withUnderlying && <span className="ml-1.5 text-[11px] text-faint">{l.instrument.split('-')[0]}</span>}
    </>
  );
}

function Mini({ label, tip, children, tone }: { label: string; tip?: string; children: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center text-[11px] text-muted">
        {label}
        {tip && <InfoTip text={tip} />}
      </div>
      <div className={cx('num truncate text-[13px]', tone)}>{children}</div>
    </div>
  );
}

const UNDERLYING_TIP =
  'Coins you hold, or the perpetual: linear exposure valued at the index. Delta 1 per coin, no time decay or vega. Strategies on coins you hold (covered call, protective put, collar) add it, and so do hedges that use the perpetual. Fee: perpetual taker 0.05% of notional.';

function UnderlyingName({ l }: { l: PricedLinear }) {
  return (
    <span className="whitespace-nowrap text-fg">
      {l.underlying} <span className="text-muted">underlying / perp</span>
      <InfoTip text={UNDERLYING_TIP} label="About the underlying leg" />
    </span>
  );
}

export function LegsTable({
  legs,
  perps = [],
  unit,
  missing,
  expired = 0,
  ready = true,
  mixed,
  underlying,
}: {
  legs: PricedLeg[];
  /** Underlying / perpetual legs, listed first. */
  perps?: PricedLinear[];
  unit: 'usd' | 'coin';
  missing: number;
  /** Of `missing`, legs that are past expiry (the rest are outside the tracked chain). */
  expired?: number;
  /** Quotes have arrived; until then the legs are listed as waiting, not as missing. */
  ready?: boolean;
  mixed: boolean;
  underlying: string;
}) {
  const flip = useWorkspace((s) => s.flipLeg);
  const remove = useWorkspace((s) => s.removeLeg);
  const [ref, { w }] = useChartSize<HTMLDivElement>();
  const cards = w > 0 && w < CARDS_BELOW;
  const showFee = w === 0 || w >= SHOW_FEE;
  const showIv = w === 0 || w >= SHOW_IV;
  // The underlying only matters when the book mixes BTC and ETH; otherwise the footnote already says which.
  const tagUnderlying = mixed;
  return (
    <div ref={ref}>
      {cards ? (
        <ul>
          {perps.map((l) => {
            const pnl = linearPnlSinceEntry(l);
            return (
              <li key={l.instrument} className="flex flex-col gap-2 border-b border-line/60 px-3 py-2">
                <div className="flex items-center gap-2">
                  <SideButton l={l} flip={flip} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">
                    <UnderlyingName l={l} />
                  </span>
                  <span className={cx('num text-[13px] font-medium', signTone(pnl))}>{money(pnl, { sign: true })}</span>
                  <Button variant="ghost" className="w-7 px-0 text-[16px]" aria-label={`Remove ${legLabel(l.instrument)}`} onClick={() => remove(l.instrument)}>
                    ×
                  </Button>
                </div>
                <div className="flex items-start gap-3">
                  <QtyCell leg={l} />
                  <div className="grid min-w-0 flex-1 grid-cols-4 gap-x-2">
                    <Mini label="Entry">{price(l.basis, underlyingOf(l.instrument))}</Mini>
                    <Mini label="Index now">{price(l.price, underlyingOf(l.instrument))}</Mini>
                    <Mini label="Notional">{money(l.qty * l.price)}</Mini>
                    <Mini label="Delta">{signed(l.side * l.qty)}</Mini>
                  </div>
                </div>
              </li>
            );
          })}
          {legs.map((l) => {
            const pnl = l.side * l.qty * (l.exit - l.basis);
            return (
              <li key={l.instrument} className="flex flex-col gap-2 border-b border-line/60 px-3 py-2">
                <div className="flex items-center gap-2">
                  <SideButton l={l} flip={flip} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">
                    <ContractLink l={l} withUnderlying={tagUnderlying} />
                  </span>
                  <span className={cx('num text-[13px] font-medium', signTone(pnl))}>{money(pnl, { sign: true })}</span>
                  <Button variant="ghost" className="w-7 px-0 text-[16px]" aria-label={`Remove ${legLabel(l.instrument)}`} onClick={() => remove(l.instrument)}>
                    ×
                  </Button>
                </div>
                <div className="flex items-start gap-3">
                  <QtyCell leg={l} o={l.o} />
                  <div className="grid min-w-0 flex-1 grid-cols-4 gap-x-2">
                    <Mini label="Entry" tip={ENTRY_TIP}>{l.entryPrice !== undefined ? prem(l.entryPrice, l.o, unit) : <span className="text-faint">live</span>}</Mini>
                    <Mini label="Exit now" tip={EXIT_TIP}>{prem(l.exit, l.o, unit)}</Mini>
                    <Mini label="IV">{l.o.mark_iv.toFixed(1)}%</Mini>
                    <Mini label="Delta">{signed(l.side * l.qty * l.o.delta)}</Mini>
                  </div>
                </div>
                <div className="text-[11px] text-muted">
                  Est. fee <span className="num">{money(l.fee)}</span>
                  <InfoTip text={FEE_TIP} />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={cx(TH, 'text-left')}>Side</th>
                <th className={cx(TH, 'text-right')}>Size</th>
                <th className={cx(TH, 'text-left')}>Contract</th>
                <th className={cx(TH, 'text-right')}>
                  Entry
                  <InfoTip text={ENTRY_TIP} />
                </th>
                <th className={cx(TH, 'text-right')}>
                  Exit now
                  <InfoTip text={EXIT_TIP} />
                </th>
                <th className={cx(TH, 'text-right')}>P&L</th>
                {showIv && <th className={cx(TH, 'text-right')}>IV</th>}
                <th className={cx(TH, 'text-right')}>Delta</th>
                {showFee && (
                  <th className={cx(TH, 'text-right')}>
                    Fee
                    <InfoTip text={FEE_TIP} />
                  </th>
                )}
                <th className={cx(TH, 'w-8 text-right')}>
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {perps.map((l) => {
                const pnl = linearPnlSinceEntry(l);
                return (
                  <tr key={l.instrument} className="border-b border-line/60 hover:bg-raised/50">
                    <td className={TD}>
                      <SideButton l={l} flip={flip} />
                    </td>
                    <td className={cx(TD, 'text-right')}>
                      <QtyCell leg={l} />
                    </td>
                    <td className={TD}>
                      <UnderlyingName l={l} />
                    </td>
                    <td className={cx(TD, 'num text-right')}>{l.entryPrice !== undefined ? price(l.basis, underlyingOf(l.instrument)) : <span className="text-faint">live</span>}</td>
                    <td className={cx(TD, 'num text-right')} title="Index price">
                      {price(l.price, underlyingOf(l.instrument))}
                    </td>
                    <td className={cx(TD, 'num text-right', signTone(pnl))}>{money(pnl, { sign: true })}</td>
                    {showIv && <td className={cx(TD, 'num text-right text-faint')}>—</td>}
                    <td className={cx(TD, 'num text-right')}>{signed(l.side * l.qty)}</td>
                    {showFee && <td className={cx(TD, 'num text-right text-muted')}>{money(l.fee)}</td>}
                    <td className={cx(TD, 'text-right')}>
                      <Button variant="ghost" size="sm" aria-label={`Remove ${legLabel(l.instrument)}`} onClick={() => remove(l.instrument)}>
                        ×
                      </Button>
                    </td>
                  </tr>
                );
              })}
              {legs.map((l) => {
                const pnl = l.side * l.qty * (l.exit - l.basis);
                return (
                  <tr key={l.instrument} className="border-b border-line/60 hover:bg-raised/50">
                    <td className={TD}>
                      <SideButton l={l} flip={flip} />
                    </td>
                    <td className={cx(TD, 'text-right')}>
                      <QtyCell leg={l} o={l.o} />
                    </td>
                    <td className={cx(TD, 'whitespace-nowrap')}>
                      <ContractLink l={l} withUnderlying={tagUnderlying} />
                    </td>
                    <td className={cx(TD, 'num text-right')}>{l.entryPrice !== undefined ? prem(l.entryPrice, l.o, unit) : <span className="text-faint">live</span>}</td>
                    <td className={cx(TD, 'num text-right')}>{prem(l.exit, l.o, unit)}</td>
                    <td className={cx(TD, 'num text-right', signTone(pnl))}>{money(pnl, { sign: true })}</td>
                    {showIv && <td className={cx(TD, 'num text-right')}>{l.o.mark_iv.toFixed(1)}%</td>}
                    <td className={cx(TD, 'num text-right')}>{signed(l.side * l.qty * l.o.delta)}</td>
                    {showFee && <td className={cx(TD, 'num text-right text-muted')}>{money(l.fee)}</td>}
                    <td className={cx(TD, 'text-right')}>
                      <Button variant="ghost" size="sm" aria-label={`Remove ${legLabel(l.instrument)}`} onClick={() => remove(l.instrument)}>
                        ×
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-col gap-1 px-3 py-2 text-[12px] text-muted">
        <span>
          1 contract = 1 {underlying === 'ETH' ? 'ETH' : 'BTC'} (min {MIN_QTY[underlying] ?? 1}). Premiums are USD per contract{perps.length ? '; the underlying leg is in coins at the index' : ''}.
        </span>
        {!ready && (
          <span className="flex items-center gap-1.5">
            <Pill tone="muted">Waiting for quotes</Pill> The live feed is connecting. Your legs are saved in this browser and will be priced as soon as quotes arrive.
          </span>
        )}
        {expired > 0 && (
          <span className="text-warn">
            <Pill tone="warn">Expired</Pill> {expired} {expired === 1 ? 'leg has' : 'legs have'} passed {expired === 1 ? 'its' : 'their'} 08:00 UTC expiry and {expired === 1 ? 'is' : 'are'} left out of the numbers. Remove {expired === 1 ? 'it' : 'them'} to tidy the book.
          </span>
        )}
        {missing - expired > 0 && (
          <span className="text-warn">
            <Pill tone="warn">Not quoted</Pill> {missing - expired} {missing - expired === 1 ? 'leg is' : 'legs are'} outside the strikes this site tracks right now, so {missing - expired === 1 ? 'it is' : 'they are'} left out of the numbers.
          </span>
        )}
        {mixed && <span className="text-warn">This book mixes BTC and ETH. The payoff and risk numbers use {underlying} legs only.</span>}
      </div>
    </div>
  );
}
