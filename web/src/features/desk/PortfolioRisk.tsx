import { useMemo } from 'react';
import { int, money, signed } from '../../lib/format';
import { InfoTip, Panel, Stat } from '../../ui/primitives';
import { PIN, cx, signTone } from '../../ui/util';
import type { BookStats } from './bookStats';
import { useChartSize, useScrollFade } from '../../ui/chart';

/** Below this panel width each underlying is a block of stats instead of a table row. */
const TABLE_MIN = 600;

const TH = 'px-2 py-1 text-[11px] font-normal text-muted whitespace-nowrap';

export function PortfolioRisk({ stats, className }: { stats: BookStats[]; className?: string }) {
  const [wrap, { w: width }] = useChartSize<HTMLDivElement>();
  const scroller = useScrollFade<HTMLDivElement>();
  const compact = width > 0 && width < TABLE_MIN;
  const rows = useMemo(() => {
    const by = new Map<string, { u: string; books: number; spot: number; delta: number; deltaUsd: number; gammaUsd: number; vega: number; theta: number; pnl: number }>();
    for (const s of stats) {
      if (!s.underlying || s.missing >= s.legs) continue;
      const r = by.get(s.underlying) ?? { u: s.underlying, books: 0, spot: s.spot, delta: 0, deltaUsd: 0, gammaUsd: 0, vega: 0, theta: 0, pnl: 0 };
      r.books += 1;
      r.delta += s.greeks.delta;
      r.deltaUsd += s.greeks.deltaUsd;
      r.gammaUsd += (s.greeks.gamma * s.spot * s.spot) / 100;
      r.vega += s.greeks.vega;
      r.theta += s.greeks.theta;
      r.pnl += s.pnl;
      by.set(s.underlying, r);
    }
    return [...by.values()].sort((a, b) => a.u.localeCompare(b.u));
  }, [stats]);
  return (
    <Panel
      title="Portfolio risk"
      className={className}
      actions={<InfoTip text="Books are independent simulations. This view adds them up per underlying as if you held every leg at once. BTC and ETH are never mixed." />}
    >
      <div ref={wrap}>
        {rows.length === 0 ? (
          <p className="p-3 text-[13px] text-muted">No priced legs in any book yet.</p>
        ) : compact ? (
          <div className="flex flex-col">
            {rows.map((r) => (
              <div key={r.u} className="border-b border-line/60 px-3 py-2 last:border-0">
                <div className="mb-1.5 flex items-baseline gap-2">
                  <span className="text-[13px] font-semibold">{r.u}</span>
                  <span className="text-[11px] text-muted">
                    {r.books} {r.books === 1 ? 'book' : 'books'}, spot {int(Math.round(r.spot))}
                  </span>
                  <span className={cx('num ml-auto text-[14px]', signTone(r.pnl))}>{money(r.pnl, { sign: true })}</span>
                </div>
                <div className="grid grid-cols-3 gap-x-3 gap-y-1.5">
                  <Stat label="Delta (coins)" value={signed(r.delta)} />
                  <Stat label="Delta (USD)" value={money(r.deltaUsd, { sign: true })} />
                  <Stat label="Gamma per 1%" value={money(r.gammaUsd, { sign: true })} />
                  <Stat label="Vega per vol pt" value={money(r.vega, { sign: true })} />
                  <Stat label="Theta per day" value={money(r.theta, { sign: true })} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div ref={scroller} className="od-fade-r relative overflow-x-auto">
            <table className="w-full min-w-[620px] border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={cx(PIN, TH, 'bg-panel text-left')}>Underlying</th>
                  <th className={cx(TH, 'text-right')}>Books</th>
                  <th className={cx(TH, 'text-right')}>Delta (coins)</th>
                  <th className={cx(TH, 'text-right')}>Delta (USD)</th>
                  <th className={cx(TH, 'text-right')}>Gamma per 1%</th>
                  <th className={cx(TH, 'text-right')}>Vega per vol pt</th>
                  <th className={cx(TH, 'text-right')}>Theta per day</th>
                  <th className={cx(TH, 'text-right')}>P&L since entry</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.u} className="border-b border-line/60">
                    <td className={cx(PIN, 'bg-panel px-2 py-1 font-medium')}>{r.u}</td>
                    <td className="num px-2 py-1 text-right text-muted">{r.books}</td>
                    <td className="num px-2 py-1 text-right">{signed(r.delta)}</td>
                    <td className="num px-2 py-1 text-right">{money(r.deltaUsd, { sign: true })}</td>
                    <td className="num px-2 py-1 text-right">{money(r.gammaUsd, { sign: true })}</td>
                    <td className="num px-2 py-1 text-right">{money(r.vega, { sign: true })}</td>
                    <td className="num px-2 py-1 text-right">{money(r.theta, { sign: true })}</td>
                    <td className={cx('num px-2 py-1 text-right', signTone(r.pnl))}>{money(r.pnl, { sign: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="px-3 py-2 text-[12px] text-muted">Spot used: {rows.map((r) => `${r.u} ${int(Math.round(r.spot))}`).join(', ')}.</p>
          </div>
        )}
      </div>
    </Panel>
  );
}
