import { useMemo, useState } from 'react';
import { useExpiries, useLive } from '../../data/hooks';
import { black76 } from '../../lib/black76';
import { expiryLabel, int, money, pct, signed } from '../../lib/format';
import { buildChain, defaultExpiry, type Underlying } from '../../lib/options';
import { useBookAge } from '../../lib/useBookAge';
import { useModel } from '../../lib/useModel';
import { useNow } from '../../lib/useNow';
import { black76Greeks } from '../../hedge/greeks';
import { optionFeeUsd } from '../../position/model';
import { usePrefs } from '../../store/workspace';
import { Segmented } from '../../ui/primitives';
import { sviAt } from '../vol/logic';
import { useSlices } from '../vol/useSlices';
import { atmStraddleUsd, expectedMove } from '../chain/expiryStats';
import { KV, LiveBox } from './parts';

/*
 * Live values shown beside the methods. Each box reads the same hooks the pages use, so the numbers
 * here match what the Markets and Volatility pages show at the same moment.
 */

const YEAR_MS = 365 * 86_400_000;
const EXPIRY_HOUR_UTC = 8;

/** BTC / ETH switch local to one box, starting from the user's underlying. */
function useLocalUnderlying(): [Underlying, (u: Underlying) => void] {
  const pref = usePrefs().underlying;
  const [u, setU] = useState<Underlying | null>(null);
  return [u ?? pref, setU];
}

function UnderlyingSwitch({ value, onChange }: { value: Underlying; onChange: (u: Underlying) => void }) {
  return (
    <Segmented
      size="sm"
      label="Underlying for this box"
      value={value}
      onChange={onChange}
      options={[
        { value: 'BTC', label: 'BTC' },
        { value: 'ETH', label: 'ETH' },
      ]}
    />
  );
}

function Waiting({ children = 'Waiting for live data…' }: { children?: string }) {
  return <p className="py-2 text-[12px] text-muted">{children}</p>;
}

/** The expiry a page would open on, and its at-the-money row. */
function useDefaultExpiry(u: Underlying) {
  const { options } = useLive();
  const expiries = useExpiries(u);
  return useMemo(() => {
    const code = defaultExpiry(expiries);
    const summary = expiries.find((e) => e.code === code);
    if (!code || !summary) return null;
    const rows = buildChain(options, u, code);
    return { code, summary, rows };
  }, [options, expiries, u]);
}

// ---------------------------------------------------------------- data

export function LiveFeed() {
  const { status } = useLive();
  const btc = useExpiries('BTC');
  const eth = useExpiries('ETH');
  const age = useBookAge();
  const count = (l: typeof btc) => l.reduce((s, e) => s + e.count, 0);
  return (
    <LiveBox title="Live now">
      <KV
        rows={[
          ['Connection', status],
          ['BTC contracts', btc.length ? `${int(count(btc))} in ${btc.length} expiries` : '—'],
          ['ETH contracts', eth.length ? `${int(count(eth))} in ${eth.length} expiries` : '—'],
          ['Last bid/ask change', age === null ? '—' : `${age}s ago`],
        ]}
      />
    </LiveBox>
  );
}

// ---------------------------------------------------------------- Black-76

export function LiveBlack76() {
  const [u, setU] = useLocalUnderlying();
  const d = useDefaultExpiry(u);
  const row = d?.rows.reduce<(typeof d.rows)[number] | null>((b, r) => (r.call && (!b || Math.abs(r.strike - d.summary.forward) < Math.abs(b.strike - d.summary.forward)) ? r : b), null);
  const o = row?.call;
  return (
    <LiveBox title="Worked example" actions={<UnderlyingSwitch value={u} onChange={setU} />}>
      {!o || !(o.mark_iv > 0) ? (
        <Waiting />
      ) : (
        (() => {
          const F = o.underlying_price;
          const T = o.days_to_expiry / 365;
          const s = o.mark_iv / 100;
          const g = black76Greeks(F, o.strike, T, s, true);
          return (
            <>
              <p className="mb-2 text-[12px] text-muted">
                The at-the-money call of the {expiryLabel(o.expiration)} expiry, priced with the formulas on the left from Deribit's mark IV:
              </p>
              <KV
                rows={[
                  ['Forward F', int(Math.round(F))],
                  ['Strike K', int(o.strike)],
                  ['Time T', `${o.days_to_expiry.toFixed(2)} d / 365`],
                  ['Mark IV σ', pct(o.mark_iv, 2)],
                  ['Black-76 price', money(black76(F, o.strike, T, s, true))],
                  ['Deribit mark', money(o.mark_price_usd)],
                  ['Delta', g.delta.toFixed(3)],
                  ['Gamma per 1%', money((g.gamma * F * F) / 100)],
                  ['Vega per vol pt', money(g.vega)],
                  ['Theta per day', money(g.theta)],
                ]}
              />
              <p className="mt-2 text-[11px] text-faint">The two prices agree up to Deribit's rounding of price and IV.</p>
            </>
          );
        })()
      )}
    </LiveBox>
  );
}

// ---------------------------------------------------------------- smile

const W = 320;
const H = 170;
const P = { l: 30, r: 8, t: 8, b: 22 };

export function LiveSmile() {
  const [u, setU] = useLocalUnderlying();
  const { slices } = useSlices(u);
  const model = useModel(u).data;
  // Same default as the Volatility page: the fitted expiry with the most points.
  const s = useMemo(() => [...slices].filter((x) => x.fit).sort((a, b) => b.points.length - a.points.length)[0], [slices]);

  let chart = null;
  if (s) {
    const pts = s.points;
    const kLo = s.kLo - 0.02;
    const kHi = s.kHi + 0.02;
    const ivs = pts.map((p) => p.markIv);
    const yLo = Math.max(0, Math.min(...ivs) - 3);
    const yHi = Math.max(...ivs) + 3;
    const X = (k: number) => P.l + ((k - kLo) / (kHi - kLo)) * (W - P.l - P.r);
    const Y = (v: number) => P.t + (1 - (v - yLo) / (yHi - yLo)) * (H - P.t - P.b);
    let d = '';
    for (let i = 0; i <= 60; i++) {
      const k = kLo + ((kHi - kLo) * i) / 60;
      d += `${i ? 'L' : 'M'}${X(k).toFixed(1)},${Y(sviAt(s, k)).toFixed(1)}`;
    }
    const bates = pts
      .map((p) => ({ k: p.k, m: model?.instruments[p.instrument] }))
      .filter((x) => x.m && x.m.in_range !== false && typeof x.m.model_iv === 'number')
      .map((x) => ({ k: x.k, iv: x.m!.model_iv as number }))
      .filter((x) => x.iv >= yLo && x.iv <= yHi);
    const mid = Math.round((yLo + yHi) / 2);
    chart = (
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Smile of the ${expiryLabel(s.expiry)} expiry: market mark IVs as dots, the SVI fit as a line, the Bates model as diamonds.`} className="block">
        {[Math.ceil(yLo), mid, Math.floor(yHi)].map((t) => (
          <g key={t}>
            <line x1={P.l} x2={W - P.r} y1={Y(t)} y2={Y(t)} stroke="var(--line)" strokeWidth={0.6} />
            <text x={P.l - 4} y={Y(t) + 3} textAnchor="end" fontSize="9" fill="var(--muted)" className="num">
              {t}%
            </text>
          </g>
        ))}
        <line x1={X(0)} x2={X(0)} y1={P.t} y2={H - P.b} stroke="var(--line-strong)" strokeDasharray="3 3" />
        <text x={X(0)} y={H - 8} textAnchor="middle" fontSize="9" fill="var(--muted)">
          ATM (k = 0)
        </text>
        <text x={P.l} y={H - 8} fontSize="9" fill="var(--faint)">
          puts
        </text>
        <text x={W - P.r} y={H - 8} textAnchor="end" fontSize="9" fill="var(--faint)">
          calls
        </text>
        {pts.map((p) => (
          <circle key={p.instrument} cx={X(p.k)} cy={Y(p.markIv)} r={2.2} fill={p.isCall ? 'var(--call)' : 'var(--put)'} />
        ))}
        <path d={d} fill="none" stroke="var(--fg)" strokeWidth={1.4} />
        {bates.map((b) => (
          <rect key={b.k} x={X(b.k) - 2.2} y={Y(b.iv) - 2.2} width={4.4} height={4.4} transform={`rotate(45 ${X(b.k)} ${Y(b.iv)})`} fill="var(--panel)" stroke="var(--accent)" strokeWidth={1} />
        ))}
      </svg>
    );
  }

  return (
    <LiveBox title={s ? `${u} smile, ${expiryLabel(s.expiry)}` : `${u} smile`} actions={<UnderlyingSwitch value={u} onChange={setU} />}>
      <div className="min-h-[300px]">
        {!s ? (
          <Waiting>Waiting for enough quotes to fit a smile…</Waiting>
        ) : (
          <>
            {chart}
            <div className="mt-1 mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
              <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-put" />Put mark IV</span>
              <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-call" />Call mark IV</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-3 bg-fg" />SVI fit</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block size-2 rotate-45 border border-accent" />Bates</span>
            </div>
            <KV
              rows={[
                ['Forward', int(Math.round(s.forward))],
                ['OTM points fitted', String(s.points.length)],
                ['SVI fit RMSE', s.fit ? `${s.fit.rmseVolPts.toFixed(2)} vol pts` : '—'],
                ['ATM IV (SVI at k = 0)', s.atmIv !== null ? pct(s.atmIv) : '—'],
                ['25Δ risk reversal', s.rr25 !== null ? `${signed(s.rr25, 1)} vol pts` : '—'],
                ['25Δ butterfly', s.bf25 !== null ? `${signed(s.bf25, 1)} vol pts` : '—'],
                ['Butterfly arbitrage', s.arb ? (s.arb.ok ? 'none' : 'present') : '—'],
              ]}
            />
          </>
        )}
      </div>
    </LiveBox>
  );
}

// ---------------------------------------------------------------- Bates

/** Calibration bounds, copied from internal/model/calibrate.go (lo/hi). Used only to flag a parameter pinned at a bound. */
const BOUNDS: Record<string, [number, number]> = {
  v0: [0.01, 4],
  kappa: [0.1, 8],
  theta: [0.01, 4],
  sigma_v: [0.05, 3],
  rho: [-0.9, 0.5],
  lambda: [0, 10],
  mu_j: [-0.5, 0.5],
  sigma_j: [0.03, 1],
};
const SYMBOL: Record<string, string> = { v0: 'v₀', kappa: 'κ', theta: 'θ', sigma_v: 'σᵥ', rho: 'ρ', lambda: 'λ', mu_j: 'μ_J', sigma_j: 'σ_J' };
const ORDER = ['v0', 'kappa', 'theta', 'sigma_v', 'rho', 'lambda', 'mu_j', 'sigma_j'];

const sig4 = (v: number) => String(Number(v.toPrecision(4)));

export function LiveBates() {
  const [u, setU] = useLocalUnderlying();
  const { data, error, fittedAt } = useModel(u);
  const p = data?.params;
  return (
    <LiveBox title={`${u} fit now`} actions={<UnderlyingSwitch value={u} onChange={setU} />}>
      <div className="min-h-[330px]">
        {!p ? (
          <Waiting>{error ? `The model endpoint is not reachable (${error}).` : 'Waiting for the first fit…'}</Waiting>
        ) : (
          <>
            <table className="w-full text-[12px]">
              <thead>
                <tr className="border-b border-line text-left text-[11px] text-muted">
                  <th className="py-1 font-normal">Parameter</th>
                  <th className="py-1 text-right font-normal">Value</th>
                  <th className="py-1 pl-2 text-right font-normal">Bounds</th>
                </tr>
              </thead>
              <tbody>
                {ORDER.filter((k) => k in p).map((k) => {
                  const v = p[k];
                  const b = BOUNDS[k];
                  const pinned = b && (Math.abs(v - b[0]) < 1e-3 * (b[1] - b[0]) || Math.abs(v - b[1]) < 1e-3 * (b[1] - b[0]));
                  return (
                    <tr key={k} className="border-b border-line/60">
                      <td className="py-0.5 pr-2">
                        <span className="text-fg">{SYMBOL[k]}</span> <span className="num text-[11px] text-faint">{k}</span>
                      </td>
                      <td className="num py-0.5 text-right">
                        {sig4(v)}
                        {(k === 'v0' || k === 'theta') && v > 0 && <span className="text-muted"> ({(Math.sqrt(v) * 100).toFixed(0)}% vol)</span>}
                        {pinned && <span className="ml-1 text-warn" title="At the edge of its calibration range">at bound</span>}
                      </td>
                      <td className="num py-0.5 pl-2 text-right text-[11px] text-faint">{b ? `${b[0]} to ${b[1]}` : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="mt-2">
              <KV
                rows={[
                  ['Fit RMSE', data?.rmse_vol_pts !== undefined ? `${data.rmse_vol_pts.toFixed(2)} vol pts` : '—'],
                  ['Points in the fit', data?.n ?? '—'],
                  ['Shortest expiry used', data?.min_days !== undefined ? `${data.min_days} days` : '—'],
                  ['Feller 2κθ vs σᵥ²', p.kappa !== undefined && p.theta !== undefined && p.sigma_v !== undefined ? `${(2 * p.kappa * p.theta).toFixed(2)} vs ${(p.sigma_v * p.sigma_v).toFixed(2)}` : '—'],
                  ['Fitted at', fittedAt ? fittedAt.toLocaleTimeString() : '—'],
                  ['Optimiser time', data?.duration_ms !== undefined ? `${data.duration_ms} ms` : '—'],
                ]}
              />
            </div>
          </>
        )}
      </div>
    </LiveBox>
  );
}

// ---------------------------------------------------------------- expiry facts

export function LiveExpiry() {
  const [u, setU] = useLocalUnderlying();
  const d = useDefaultExpiry(u);
  const now = useNow(1000);
  return (
    <LiveBox title="Worked example" actions={<UnderlyingSwitch value={u} onChange={setU} />}>
      {!d ? (
        <Waiting />
      ) : (
        (() => {
          const T = Math.max(0, (d.summary.time - now) / YEAR_MS);
          const move = expectedMove(d.summary.forward, d.summary.atmIv, T);
          const straddle = atmStraddleUsd(d.rows, d.summary.forward);
          return (
            <>
              <p className="mb-2 text-[12px] text-muted">
                The {expiryLabel(d.code)} expiry ({EXPIRY_HOUR_UTC}:00 UTC), the one Markets opens on:
              </p>
              <KV
                rows={[
                  ['Forward F', int(Math.round(d.summary.forward))],
                  ['ATM IV σ', pct(d.summary.atmIv)],
                  ['T (years)', T.toFixed(4)],
                  ['F·σ·√T', move ? `±${money(move.usd)} (±${move.pct.toFixed(1)}%)` : '—'],
                  ['ATM straddle', straddle !== null ? money(straddle) : '—'],
                  ['Straddle / 1σ move', straddle !== null && move ? (straddle / move.usd).toFixed(2) : '—'],
                ]}
              />
              <p className="mt-2 text-[11px] text-faint">Theory says about √(2/π) ≈ 0.80 for an at-the-money straddle.</p>
            </>
          );
        })()
      )}
    </LiveBox>
  );
}

// ---------------------------------------------------------------- fees

export function LiveFees() {
  const [u, setU] = useLocalUnderlying();
  const d = useDefaultExpiry(u);
  const row = d?.rows.reduce<(typeof d.rows)[number] | null>((b, r) => (r.call && (!b || Math.abs(r.strike - d.summary.forward) < Math.abs(b.strike - d.summary.forward)) ? r : b), null);
  const o = row?.call;
  return (
    <LiveBox title="Fee on one contract" actions={<UnderlyingSwitch value={u} onChange={setU} />}>
      {!o ? (
        <Waiting />
      ) : (
        <KV
          rows={[
            ['Contract', `${u} ${int(o.strike)} call, ${expiryLabel(o.expiration)}`],
            ['0.03% × underlying', money(0.0003 * o.underlying_price)],
            ['12.5% × mark', money(0.125 * o.mark_price_usd)],
            ['Fee (the smaller)', money(optionFeeUsd(o.underlying_price, o.mark_price_usd, 1))],
          ]}
        />
      )}
    </LiveBox>
  );
}
