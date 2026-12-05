import { useId, useMemo, useState } from 'react';
import { useExpiries, useLive, useOptionMap } from '../../data/hooks';
import { solveStrategy } from '../../hedge/strategies';
import { expiryLabel, int, money } from '../../lib/format';
import { normalizeLegQty, perpInstrument, pnlAt, priceLegs, stampEntries, type Leg } from '../../position/model';
import type { OptionData } from '../../types';
import { useActiveBook, usePrefs, useWorkspace } from '../../store/workspace';
import { Button, Dialog } from '../../ui/primitives';
import { cx } from '../../ui/util';
import { firstExpiryMs, STRATEGIES, STRATEGY_GROUPS, strategyExpiry, type StrategyInfo } from './logic';
import { useThrottled } from '../../lib/useThrottled';

/** At-expiry payoff shape of a solved strategy, spot ±25% around the forward, including any coins held. Decorative: the card text carries the numbers. */
function Sketch({ legs, byName, forward, hold = 0 }: { legs: Leg[]; byName: Map<string, OptionData>; forward: number; /** Coins held alongside the options. */ hold?: number }) {
  const d = useMemo(() => {
    const priced = priceLegs(stampEntries(legs, byName, 'mark'), byName, 'mark');
    if (!priced.length || !(forward > 0)) return null;
    const at = firstExpiryMs(priced);
    const n = 48;
    const ys: number[] = [];
    for (let i = 0; i <= n; i++) {
      const S = forward * (0.75 + (0.5 * i) / n);
      ys.push(pnlAt(priced, S, { spot: forward, at }) + hold * (S - forward));
    }
    const lo = Math.min(0, ...ys);
    const hi = Math.max(0, ...ys);
    const span = hi - lo || 1;
    const Y = (v: number) => 2 + (1 - (v - lo) / span) * 36;
    return { path: ys.map((v, i) => `${i ? 'L' : 'M'}${((100 * i) / n).toFixed(1)},${Y(v).toFixed(1)}`).join(''), zero: Y(0) };
  }, [legs, byName, forward, hold]);
  const id = useId();
  if (!d) return null;
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden className="h-full min-h-8 w-full">
      <clipPath id={`${id}u`}>
        <rect x="0" y="0" width="100" height={d.zero} />
      </clipPath>
      <clipPath id={`${id}d`}>
        <rect x="0" y={d.zero} width="100" height={Math.max(0, 40 - d.zero)} />
      </clipPath>
      <line x1="0" x2="100" y1={d.zero} y2={d.zero} stroke="var(--line-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <line x1="50" x2="50" y1="0" y2="40" stroke="var(--faint)" strokeDasharray="2 2" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <path d={`${d.path}L100,${d.zero}L0,${d.zero}Z`} fill="var(--neg)" fillOpacity={0.2} clipPath={`url(#${id}d)`} />
      <path d={`${d.path}L100,${d.zero}L0,${d.zero}Z`} fill="var(--pos)" fillOpacity={0.22} clipPath={`url(#${id}u)`} />
      <path d={d.path} fill="none" stroke="var(--fg)" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** "+1 60,000 C · −1 65,000 C": side and size, strike and type of each solved leg, with the expiry when the legs differ. */
function legsLine(legs: Leg[]): string {
  const parts = legs.map((l) => /^[A-Z]+-(\w+)-(\d+(?:\.\d+)?)-([CP])$/.exec(l.instrument)).filter((m): m is RegExpExecArray => !!m);
  const mixed = new Set(parts.map((m) => m[1])).size > 1;
  return legs
    .map((l, i) => {
      const m = parts[i];
      if (!m) return null;
      return `${l.side === 1 ? '+' : '−'}${+l.qty.toFixed(3)} ${int(Number(m[2]))} ${m[3]}${mixed ? ` ${expiryLabel(m[1])}` : ''}`;
    })
    .filter(Boolean)
    .join(' · ');
}

/** Strategy templates solved on the live chain for one expiry. Picking one replaces the active book's legs. */
export function StrategyPicker({ onDone, className, fill }: { onDone?: () => void; className?: string; /** Stretch the cards to fill the parent's height (empty builder). */ fill?: boolean }) {
  const prefs = usePrefs();
  const u = prefs.underlying;
  const book = useActiveBook();
  const { options, indexPrices } = useLive();
  const slow = useThrottled(options, 5000);
  const byName = useOptionMap();
  const expiries = useExpiries(u);
  const replaceLegs = useWorkspace((s) => s.replaceLegs);
  const [chosen, setChosen] = useState<string | null>(null);
  const [pending, setPending] = useState<StrategyInfo | null>(null);

  const usable = useMemo(() => expiries.filter((e) => e.days >= 1), [expiries]);
  const expiry = chosen && usable.some((e) => e.code === chosen) ? chosen : strategyExpiry(usable);

  const solved = useMemo(() => {
    if (!expiry) return [];
    return STRATEGIES.map((s) => ({ info: s, res: solveStrategy(s.kind, slow, u, expiry) }));
  }, [slow, u, expiry]);

  const apply = (info: StrategyInfo) => {
    const row = solved.find((s) => s.info.kind === info.kind);
    if (!row || 'error' in row.res) return;
    const legs = stampEntries(row.res.legs, byName, prefs.priceMode);
    // Strategies on coins you hold put the holding in the book as an underlying / perp leg at the index, so payoff, greeks and scenarios include it.
    const hold = row.res.metrics.underlyingQty;
    const index = indexPrices[u] || row.res.metrics.forward;
    if (hold && index > 0) legs.unshift({ instrument: perpInstrument(u), side: 1, qty: normalizeLegQty(perpInstrument(u), hold), entryPrice: index, entryAt: Date.now() });
    replaceLegs(legs, `Loaded ${info.name}`);
    setPending(null);
    onDone?.();
  };
  const pick = (info: StrategyInfo) => (book.legs.length ? setPending(info) : apply(info));

  return (
    <div className={cx('@container flex flex-col gap-2', fill && 'min-h-0 flex-1', className)}>
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
        <label htmlFor="strategy-expiry">Expiry</label>
        <select
          id="strategy-expiry"
          value={expiry ?? ''}
          onChange={(e) => setChosen(e.target.value)}
          className="h-6 rounded-[5px] border border-line bg-raised px-1.5 text-[12px] text-fg"
        >
          {usable.map((e) => (
            <option key={e.code} value={e.code}>
              {expiryLabel(e.code)} ({Math.round(e.days)}d)
            </option>
          ))}
        </select>
        <span>costs at bid/ask</span>
      </div>
      {!expiry ? (
        <p className="text-[12px] text-muted">Waiting for the option chain.</p>
      ) : (
        // One column per purpose, so the cards fill a wide screen evenly and similar strategies sit together.
        <div className={cx('grid gap-x-2 gap-y-3 @md:grid-cols-2 @6xl:grid-cols-4', fill && 'min-h-0 flex-1')}>
          {STRATEGY_GROUPS.map((g) => (
            <section key={g} aria-label={g} className="flex min-h-0 flex-col gap-1.5">
              <h3 className="text-[11px] font-medium tracking-wide text-faint uppercase">{g}</h3>
              {solved
                .filter(({ info }) => info.group === g)
                .map(({ info, res }) => {
                  const err = 'error' in res ? res.error : null;
                  return (
                    <button
                      key={info.kind}
                      type="button"
                      disabled={!!err}
                      title={info.blurb}
                      onClick={() => pick(info)}
                      className={cx(
                        'flex min-h-0 flex-col gap-1 rounded-md border border-line bg-raised p-2 text-left hover:border-accent disabled:opacity-50 disabled:hover:border-line',
                        fill && 'flex-1 basis-0',
                      )}
                    >
                      <span className="flex w-full items-baseline justify-between gap-2">
                        <span className="text-[13px] font-medium text-fg">{info.name}</span>
                        {!err && 'metrics' in res && (
                          <span className="num text-[12px] text-fg">
                            {res.metrics.netCostUsd >= 0 ? `Cost ${money(res.metrics.netCostUsd)}` : `Credit ${money(-res.metrics.netCostUsd)}`}
                          </span>
                        )}
                      </span>
                      {!err && 'metrics' in res && (
                        <span className={cx('block min-h-0 w-full', fill ? 'flex-1' : 'h-9')}>
                          <Sketch legs={res.legs} byName={byName} forward={res.metrics.forward} hold={res.metrics.underlyingQty} />
                        </span>
                      )}
                      <span className="num text-[11px] leading-snug text-muted">
                        {err ?? ('legs' in res ? legsLine(res.legs) : null)}
                        {!err && 'metrics' in res && res.metrics.underlyingQty ? <span> · +{+res.metrics.underlyingQty.toFixed(3)} {u} held</span> : null}
                      </span>
                    </button>
                  );
                })}
            </section>
          ))}
        </div>
      )}
      <Dialog open={!!pending} onClose={() => setPending(null)} title="Replace the legs in this book?">
        <p className="mb-3 text-[13px] text-muted">
          {book.name} has {book.legs.length} {book.legs.length === 1 ? 'leg' : 'legs'}. Loading {pending?.name} replaces them. You can undo with Ctrl or Cmd+Z.
        </p>
        <div className="flex justify-end gap-2">
          <Button onClick={() => setPending(null)}>Cancel</Button>
          <Button variant="primary" onClick={() => pending && apply(pending)}>
            Replace legs
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
