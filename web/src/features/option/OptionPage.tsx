import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useLive, useOptionMap } from '../../data/hooks';
import { int, money, moneyCompact, compactQty, pct } from '../../lib/format';
import { expiryTime, spreadPct } from '../../lib/options';
import { BOOK_STALE_S, useBookAge } from '../../lib/useBookAge';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useNow } from '../../lib/useNow';
import { legLabel } from '../../store/workspace';
import type { OptionData } from '../../types';
import { Empty, InfoTip, Panel, Pill, SkeletonRows, Stat } from '../../ui/primitives';
import { AddControls, QuoteTable, WatchStar } from '../chain/ContractParts';
import { expiryDate, isCall, timeLeft } from '../chain/shared';
import HistoryChart from './HistoryChart';
import { SmileChart } from './SmileChart';
import { useTopOfBook } from './useTopOfBook';

function decode(raw: string | undefined): string {
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function BackLink() {
  return (
    <Link to="/" className="text-[13px] text-accent hover:underline">
      Back to markets
    </Link>
  );
}

/** A small coin-denominated number without scientific notation: three significant digits, e.g. 0.000400. */
function plain(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  const d = a >= 1 ? 3 : Math.min(8, 2 - Math.floor(Math.log10(a)));
  return `${v < 0 ? '−' : ''}${a.toFixed(Math.max(0, d))}`;
}

function GreeksPanel({ o, className }: { o: OptionData; className?: string }) {
  const f = o.underlying_price;
  const u = o.underlying;
  // Same units as the strategy builder: dollar gamma = gamma x S^2 / 100, the change in dollar delta for a 1% move.
  const gammaUsd = (o.gamma * f * f) / 100;
  const rows: Array<{ name: string; main: string; unit: string; sub?: string; tip: string }> = [
    {
      name: 'Delta (Black-76, mark IV)',
      main: `${o.delta < 0 ? '−' : '+'}${Math.abs(o.delta).toFixed(3)} ${u}`,
      unit: 'delta',
      sub: `${money(o.delta * f, { sign: true })} of exposure`,
      tip: `Black-76 delta at the market's mark IV, a flat-vol delta. Price change per $1 move in ${u} (in ${u}), and that times the forward in dollars: how much ${u} this contract behaves like owning.`,
    },
    {
      name: 'Gamma per 1%',
      main: `${money(gammaUsd, { sign: true })}`,
      unit: 'dollar delta change',
      sub: `${plain(o.gamma)} ${u} per $1`,
      tip: `How much the dollar delta changes if ${u} moves 1%: gamma × forward² / 100. Below it, the raw gamma: change in coin delta for a $1 move.`,
    },
    { name: 'Vega', main: money(o.vega, { sign: true }), unit: 'per vol point', tip: 'Price change in dollars for a one point rise in implied volatility (for example 50% to 51%). Deribit reports vega already in USD.' },
    { name: 'Theta', main: money(o.theta, { sign: true }), unit: 'per day', tip: 'Price change in dollars from one day passing, other things equal. Deribit reports theta already in USD.' },
  ];
  return (
    <Panel title="Greeks" className={className} actions={<span className="text-[11px] text-muted">per 1 {u} contract</span>}>
      <dl className="divide-y divide-line px-3">
        {rows.map((r) => (
          <div key={r.name} className="flex items-start justify-between gap-3 py-1.5">
            <dt className="flex items-center pt-px text-[12px] text-muted">
              {r.name}
              <InfoTip text={r.tip} label={`About ${r.name}`} />
            </dt>
            <dd className="text-right">
              <div className="text-[13px]">
                <span className="num">{r.main}</span>
                <span className="ml-1.5 text-[11px] text-muted">{r.unit}</span>
              </div>
              {r.sub && <div className="num text-[11px] text-muted">{r.sub}</div>}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function Detail({ o }: { o: OptionData }) {
  const { options, updatedAt } = useLive();
  const now = useNow();
  const bookAge = useBookAge();
  const call = isCall(o);
  const exp = useMemo(() => expiryTime(o.expiration), [o.expiration]);
  const spread = spreadPct(o);
  const markAge = updatedAt ? Math.max(0, Math.round((now - updatedAt) / 1000)) : null;
  const stale = bookAge !== null && bookAge > BOOK_STALE_S;
  const { top, failed } = useTopOfBook(o.instrument_name);
  const sizeAge = top ? Math.max(0, Math.round((now - top.at) / 1000)) : null;
  const sizeTip = `Contracts at Deribit's best bid and ask (1 contract = 1 ${o.underlying}), read from Deribit's public ticker every 5 seconds while this page is open. It can be a few seconds newer than the prices above, which come from the site's own feed.`;
  return (
    <div className="flex h-full flex-col overflow-auto p-1.5">
      <div className="mb-1.5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-panel px-3 py-2">
        <div className="flex min-w-0 flex-col">
          <BackLink />
          <div className="mt-0.5 flex items-center gap-2">
            <h1 className="num truncate text-[16px] font-semibold">{o.instrument_name}</h1>
            <Pill tone={call ? 'call' : 'put'}>{call ? 'Call' : 'Put'}</Pill>
            <WatchStar instrument={o.instrument_name} />
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-x-5 gap-y-1">
          <Stat label="Strike" value={int(o.strike)} />
          <Stat label="Expires" value={`${expiryDate(o.expiration)} 08:00 UTC, ${timeLeft(exp - now)}`} />
          <Stat label="Forward" value={int(Math.round(o.underlying_price))} hint="The price the market implies for the underlying on the expiry date." />
        </div>
      </div>
      {/*
        From lg the grid takes the rest of the viewport height (or its content's, whichever is taller): the sidebar keeps
        its natural height, and the charts share the right column 3:2, each within its own min and max height, so tall
        screens get taller charts rather than empty space, and short ones scroll as before.
      */}
      <div className="grid gap-1.5 lg:flex-1 lg:grid-cols-[var(--side-w)_minmax(0,1fr)] lg:items-start">
        <div className="flex flex-col gap-1.5 lg:self-stretch">
          <Panel title="Live quote" actions={<span className="num text-[11px] text-muted">marks {markAge === null ? '—' : `${markAge}s`} ago</span>}>
            <div className="px-3 pt-1 pb-2">
              <QuoteTable o={o} sizes={top ? { bid: top.bidSize, ask: top.askSize } : null} sizeTip={sizeTip} />
              <div className="mt-2 grid grid-cols-3 gap-2">
                <Stat label="Spread" value={spread === null ? '—' : pct(spread * 100)} tone={spread !== null && spread >= 0.05 ? 'text-warn' : undefined} hint="Ask minus bid as a share of the midpoint. Shown in amber from 5%." />
                <Stat label="Open interest" value={`${compactQty(o.open_interest)} ${o.underlying}`} />
                <Stat label="24h volume" value={moneyCompact(o.volume_usd ?? 0)} />
              </div>
              <p className={`mt-2 truncate text-[11px] ${stale ? 'text-warn' : 'text-muted'}`} title="The order book refreshes about every 10 seconds; marks stream continuously.">
                Bid/ask {bookAge === null ? '—' : bookAge < 2 ? 'just updated' : `${bookAge}s old`} · book refreshes every ~10 s
              </p>
              <p className={`truncate text-[11px] ${failed ? 'text-warn' : 'text-muted'}`} title={sizeTip}>
                {failed && !top ? "Size: Deribit's ticker didn't answer; retrying every 5 s" : top ? `Size from Deribit's ticker, ${sizeAge}s old${failed ? ' (last try failed)' : ''}` : 'Size: asking Deribit…'}
              </p>
            </div>
            <div className="border-t border-line px-3 py-2.5">
              <AddControls o={o} />
            </div>
          </Panel>
          <GreeksPanel o={o} className="lg:flex-1" />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5 lg:self-stretch">
          <HistoryChart key={o.instrument_name} name={o.instrument_name} tone={call ? 'call' : 'put'} className="lg:flex-[3]" />
          <SmileChart options={options} o={o} className="lg:flex-[2]" />
        </div>
      </div>
    </div>
  );
}

export default function OptionPage() {
  const { instrumentName } = useParams();
  const name = decode(instrumentName);
  const { options, status } = useLive();
  const o = useOptionMap().get(name);
  useDocumentTitle(o ? `${o.underlying} ${legLabel(o.instrument_name)}` : 'Contract');
  if (o) return <Detail o={o} />;
  if (!options.length && status !== 'offline') {
    return (
      <div className="h-full p-3">
        <div className="mb-2">
          <BackLink />
        </div>
        <p className="mb-2 text-[13px] text-muted">Waiting for the first market snapshot.</p>
        <SkeletonRows rows={8} />
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col p-3">
      <BackLink />
      <Empty title={options.length ? 'Contract not found' : "Can't reach the market feed"}>
        {options.length ? (
          <>
            <span className="num">{name || 'This contract'}</span> is not in the live set. It may have expired, or sit outside the strikes and expiries this site tracks.
          </>
        ) : (
          'The live connection is down and nothing has loaded yet. This page retries on its own.'
        )}
      </Empty>
    </div>
  );
}
