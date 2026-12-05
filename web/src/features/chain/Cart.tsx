import { useState } from 'react';
import { Link } from 'react-router-dom';
import { coin, int, money, price, signed } from '../../lib/format';
import type { Underlying } from '../../lib/options';
import { legLabel, legPnlSinceEntry, linearPnlSinceEntry, type PricedLeg } from '../../position/model';
import { normalizeQty, useWorkspace } from '../../store/workspace';
import type { OptionData } from '../../types';
import { Button } from '../../ui/primitives';
import { cx, signTone } from '../../ui/util';
import { PayoffChart } from '../builder/PayoffChart';
import { useBuilder } from '../builder/useBuilder';
import { chipDate } from './shared';

const STEP_BTN = 'grid size-5 place-items-center rounded-[4px] border border-line text-[12px] leading-none text-muted transition-colors hover:border-line-strong hover:bg-raised hover:text-fg coarse:h-[40px] coarse:w-[36px]';

/** "Analyse N legs in Builder →": opens the active book in the Builder (the legs live in the book, nothing is copied). */
export function AnalyseInBuilder() {
  const n = useBuilder().priced.length;
  return (
    <Link
      to="/builder"
      className="group inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-[5px] border border-accent bg-accent px-2.5 text-[12px] font-medium whitespace-nowrap text-accent-fg transition-[filter] hover:brightness-110 coarse:h-[40px]"
      title="Open this book in the Builder with every leg and size: payoff over time, Greeks, scenarios and hedge ideas."
    >
      Analyse {n} leg{n === 1 ? '' : 's'} in Builder
      <span>→</span>
    </Link>
  );
}

/** Size of one leg: −/+ by the click size and a box you can type in. At zero the leg is removed. */
function SizeControl({ o, qty, side }: { o: OptionData; qty: number; side: 1 | -1 }) {
  const clickSize = useWorkspace((s) => s.prefs.clickSize);
  const step = normalizeQty(o.underlying, clickSize);
  const [draft, setDraft] = useState<string | null>(null);
  const name = legLabel(o.instrument_name);
  const commit = () => {
    if (draft === null) return;
    const v = parseFloat(draft);
    setDraft(null);
    if (!Number.isFinite(v)) return;
    const ws = useWorkspace.getState();
    if (v <= 0) ws.removeLeg(o.instrument_name);
    else ws.setQty(o.instrument_name, v, o);
  };
  return (
    <span className="inline-flex items-center gap-1">
      <button type="button" className={STEP_BTN} aria-label={`Take ${step} off ${name}`} title={`Take ${step} off (at zero the leg is removed)`} onClick={() => useWorkspace.getState().reduceLeg(o.instrument_name, side, step)}>
        −
      </button>
      <input
        inputMode="decimal"
        aria-label={`Size of ${name}`}
        value={draft ?? String(+qty.toFixed(3))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setDraft(null);
        }}
        className="num h-5 w-11 rounded-[4px] border border-line bg-bg px-1 text-center text-[12px] text-fg coarse:h-[40px]"
      />
      <button type="button" className={STEP_BTN} aria-label={`Add ${step} to ${name}`} title={`Add ${step} at the current quote (simulated)`} onClick={() => useWorkspace.getState().addLeg(o, side, step)}>
        +
      </button>
    </span>
  );
}

/**
 * The click size, in the cart's header: what each click on a bid or ask, the b / s keys and the cart's −/+ buttons
 * trade. It shows once the book has a leg; before that a click trades the size set on the Settings page. Labelled with
 * the underlying of the chain on screen, since that is what a click buys. A value that is not a positive number is
 * refused and the box goes back to the current size.
 */
function ClickSize({ underlying }: { underlying: Underlying }) {
  const stored = useWorkspace((s) => s.prefs.clickSize);
  const setPref = useWorkspace((s) => s.setPref);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = parseFloat(draft);
    if (Number.isFinite(v) && v > 0) setPref('clickSize', normalizeQty(underlying, v));
    setDraft(null);
  };
  return (
    <label className="flex h-6 shrink-0 items-center gap-1 text-[11px] text-muted coarse:h-[40px]" title="Size of each simulated trade from the chain: clicks on a bid or ask, the b / s keys and the −/+ buttons here. Snapped to Deribit's step.">
      Click size
      <input
        inputMode="decimal"
        aria-label={`Click size in ${underlying}`}
        value={draft ?? String(normalizeQty(underlying, stored))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setDraft(null);
        }}
        data-no-chain-keys
        className="num h-5 w-12 rounded-[3px] border border-line bg-bg px-1 text-right text-[12px] text-fg coarse:h-[40px]"
      />
      <span>{underlying}</span>
    </label>
  );
}

const XBTN = 'grid size-5 shrink-0 place-items-center rounded text-[14px] leading-none text-muted transition-colors hover:bg-raised hover:text-neg coarse:h-[40px] coarse:w-[36px]';

function Totals() {
  const b = useBuilder();
  const net = b.netCost;
  const Row = ({ label, value, tone }: { label: string; value: string; tone?: string }) => (
    <div className="flex items-baseline justify-between gap-3 py-[3px]">
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd className={cx('num text-right text-[13px]', tone)}>{value}</dd>
    </div>
  );
  return (
    <dl className="shrink-0 border-t border-line px-3 py-1.5">
      <Row label="Net cost" value={net >= 0 ? `Debit ${money(net)}` : `Credit ${money(-net)}`} />
      <Row label="P&L since entry" value={money(b.pnl, { sign: true })} tone={signTone(b.pnl)} />
      <Row label="Delta" value={signed(b.greeks.delta)} />
      <Row label="Vega per vol pt" value={money(b.greeks.vega, { sign: true })} />
      <Row label="Theta per day" value={money(b.greeks.theta, { sign: true })} />
    </dl>
  );
}

/** One option leg. `fresh` slides it in: only legs added while the cart is open, not ones already there on arrival. */
function LegRow({ l, selected, fresh, unit, onFocusLeg }: { l: PricedLeg; selected: boolean; fresh: boolean; unit: 'usd' | 'coin'; onFocusLeg?: (o: OptionData) => void }) {
  const remove = useWorkspace((s) => s.removeLeg);
  const flip = useWorkspace((s) => s.flipLeg);
  const o = l.o;
  const pnl = legPnlSinceEntry(l);
  const kind = o.option_type === 'call' ? 'C' : 'P';
  const label = `${chipDate(o.expiration)} ${int(o.strike)} ${kind}`;
  const prem = (usd: number) => (unit === 'coin' ? coin(usd / o.underlying_price) : price(usd, o.underlying));
  return (
    <tr aria-current={selected ? 'true' : undefined} className={cx('group border-b border-line/60 align-top', fresh && 'od-row-in', selected && 'bg-raised shadow-[inset_2px_0_0_var(--accent)]')}>
      <td colSpan={4} className="px-2 py-1">
        <div className="flex h-6 items-center gap-1.5 coarse:h-[40px] coarse:gap-1">
          <button
            type="button"
            onClick={() => flip(l.instrument)}
            title={`${l.side === 1 ? 'Long' : 'Short'}: click to flip to ${l.side === 1 ? 'short' : 'long'}`}
            className={cx('w-[42px] rounded-[3px] border px-1 text-left text-[11px] font-semibold transition-colors coarse:h-[40px]', l.side === 1 ? 'border-call/50 text-call hover:bg-call/10' : 'border-put/50 text-put hover:bg-put/10')}
          >
            {l.side === 1 ? 'Long' : 'Short'}
          </button>
          <button type="button" onClick={() => onFocusLeg?.(o)} title="Show this contract in the chain" className={cx('num min-w-0 flex-1 truncate text-left text-[12px] hover:underline coarse:h-[40px]', o.option_type === 'call' ? 'text-call' : 'text-put')}>
            {label}
          </button>
          <Link
            to={`/option/${encodeURIComponent(l.instrument)}`}
            title="Open the contract page"
            aria-label={`Contract page of ${legLabel(l.instrument)}`}
            className="text-[12px] text-muted hover:text-accent md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 coarse:grid coarse:h-[40px] coarse:w-[32px] coarse:place-items-center coarse:opacity-100"
          >
            ↗
          </Link>
          <SizeControl o={o} qty={l.qty} side={l.side} />
          <button type="button" className={XBTN} aria-label={`Remove ${legLabel(l.instrument)}`} title="Remove this leg (Ctrl+Z undoes)" onClick={() => remove(l.instrument)}>
            ×
          </button>
        </div>
        <div className="num flex h-5 items-center justify-between pl-[46px] text-[11px] text-muted">
          <span title="What the leg cost when you added it, per contract">Entry {l.entryPrice !== undefined ? prem(l.entryPrice) : 'live'}</span>
          <span title="Exit price now: the bid for longs, the ask for shorts (the mark in Mark mode)">Now {prem(l.exit)}</span>
          <span className={cx('text-[12px]', signTone(pnl))}>{money(pnl, { sign: true })}</span>
        </div>
      </td>
    </tr>
  );
}

/**
 * The position cart: every leg of the active (simulated) book with its size control and a cross, the book's totals
 * and its payoff at expiry, with the click size in its header. When the book holds another underlying than
 * the chain on screen, it says so and offers the way back instead of quietly mixing the two.
 */
export function Cart({ onFocusLeg, selected, chainUnderlying }: { onFocusLeg?: (o: OptionData) => void; selected: string | null; chainUnderlying: Underlying }) {
  const b = useBuilder();
  const unit = useWorkspace((s) => s.prefs.unit);
  const book = useWorkspace((s) => s.books.find((x) => x.id === s.activeBookId));
  const remove = useWorkspace((s) => s.removeLeg);
  const clear = useWorkspace((s) => s.clearLegs);
  const setPref = useWorkspace((s) => s.setPref);
  const total = book?.legs.length ?? 0;
  const [onArrival] = useState(() => new Set(book?.legs.map((l) => l.instrument)));
  const n = b.priced.length + b.perps.length;
  const elsewhere = Math.max(0, total - n);
  const be = b.analysis?.breakevens ?? [];
  const otherUnderlying = n > 0 && b.underlying !== chainUnderlying;
  return (
    <section aria-label="Simulated position cart" data-ticket className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-line bg-panel">
      <header className="flex min-h-8 shrink-0 items-center gap-2 border-b border-line px-3">
        <h2 className="min-w-0 truncate text-[13px] font-semibold text-fg">{book?.name ?? 'Scratch'}</h2>
        <span className="num text-[11px] text-muted">
          {total} leg{total === 1 ? '' : 's'}
        </span>
        <span className="shrink-0 rounded-[3px] bg-accent/15 px-1.5 text-[10px] leading-[18px] font-semibold tracking-[0.06em] text-accent uppercase" title="Every leg here is simulated. Nothing is ever sent to Deribit.">
          Sim
        </span>
        <span className="ml-auto" />
        <ClickSize underlying={chainUnderlying} />
      </header>
      {total === 0 ? (
        <p className="px-3 py-2 text-[12px] text-muted">No legs</p>
      ) : !b.ready ? (
        <p className="px-3 py-2 text-[12px] text-muted">
          Pricing {total} leg{total === 1 ? '' : 's'}…
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {otherUnderlying && (
            <div className="flex items-center gap-2 border-b border-warn/30 bg-warn/8 px-3 py-1.5 text-[12px]">
              <span className="min-w-0 flex-1 text-fg">
                This book holds <b>{b.underlying}</b> legs; the chain shows {chainUnderlying}.
              </span>
              <Button size="sm" className="coarse:h-[40px]" onClick={() => setPref('underlying', b.underlying)}>
                Show {b.underlying}
              </Button>
            </div>
          )}
          <table className="w-full shrink-0 table-fixed border-collapse text-[12px]" aria-label="Legs in the cart">
            <colgroup>
              <col />
              <col className="w-[62px]" />
              <col className="w-[62px]" />
              <col className="w-[22px] coarse:w-[36px]" />
            </colgroup>
            <tbody>
              {b.perps.map((l) => {
                const pnl = linearPnlSinceEntry(l);
                return (
                  <tr key={l.instrument} className="border-b border-line/60">
                    <td className="truncate px-2 py-1" colSpan={2}>
                      <span className={cx('mr-1.5 font-medium', l.side === 1 ? 'text-pos' : 'text-neg')}>{l.side === 1 ? 'Long' : 'Short'}</span>
                      <span className="num mr-1.5">{+l.qty.toFixed(3)}</span>
                      {legLabel(l.instrument)}
                    </td>
                    <td className={cx('num px-1 text-right', signTone(pnl))}>{money(pnl, { sign: true })}</td>
                    <td>
                      <button type="button" className={XBTN} aria-label={`Remove ${legLabel(l.instrument)}`} onClick={() => remove(l.instrument)}>
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })}
              {b.priced.map((l) => (
                <LegRow key={l.instrument} l={l} selected={l.instrument === selected} fresh={!onArrival.has(l.instrument)} unit={unit} onFocusLeg={onFocusLeg} />
              ))}
            </tbody>
          </table>
          {elsewhere > 0 && (
            <p className="px-3 py-1 text-[12px] text-muted">
              {elsewhere} more leg{elsewhere === 1 ? '' : 's'} {b.expired > 0 ? 'expired or ' : ''}not on the {b.underlying} chain: see the Builder.
            </p>
          )}
          <Totals />
          {b.active.length > 0 && (
            <div className="flex min-h-[180px] flex-1 flex-col border-t border-line px-1 pt-1 pb-1">
              <div className="px-2 text-[11px] text-muted">
                Payoff at expiry{be.length ? ` · breakeven ${be.slice(0, 2).map((v) => int(Math.round(v))).join(' · ')}` : ''}
              </div>
              <div className="relative min-h-[150px] flex-1">
                <div className="absolute inset-0">
                  <PayoffChart legs={b.active} linear={b.linear} spot={b.spot} horizon={b.horizon} dayOffset={0} ivShift={0} breakevens={be} height="fill" compact />
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {total > 0 && (
        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-2 py-1.5">
          <Button size="sm" variant="ghost" className="coarse:h-[40px]" onClick={clear} title="Remove every leg (Ctrl+Z undoes)">
            Clear all
          </Button>
          <span className="ml-auto">
            <AnalyseInBuilder />
          </span>
        </footer>
      )}
    </section>
  );
}
