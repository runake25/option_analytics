import { useMemo, useRef, useState, useEffect } from 'react';
import { InfoTip, Panel } from '../../ui/primitives';
import { cx, heat, unit as unitOf } from '../../ui/util';
import type { OptionData } from '../../types';
import { int } from '../../lib/format';
import { buildChain, shownIv, type Underlying } from '../../lib/options';
import { niceTicks } from '../builder/logic';

/** Chart height bounds: it takes the height its panel gives it (taller screens get a taller chart), within these. */
const MIN_H = 230;
const MAX_H = 460;
const M = { t: 12, r: 24, b: 26, l: 46 };

/** This expiry's mark IV by strike (out-of-the-money side of each strike), with the contract highlighted. */
export function SmileChart({ options, o, className }: { options: OptionData[]; o: OptionData; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 480, h: MIN_H + 8 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(240, Math.floor(e.contentRect.width)), h: Math.floor(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const W = size.w;
  // the body pads 4px top and bottom, as it does at the sides
  const H = Math.min(MAX_H, Math.max(MIN_H, size.h - 8));

  const forward = o.underlying_price;
  const pts = useMemo(() => {
    const out: Array<{ strike: number; iv: number }> = [];
    for (const r of buildChain(options, o.underlying as Underlying, o.expiration)) {
      const q = r.strike >= forward ? r.call : r.put;
      const iv = q ? shownIv(q) : null;
      if (iv !== null) out.push({ strike: r.strike, iv });
    }
    return out;
  }, [options, o.underlying, o.expiration, forward]);

  let body;
  if (pts.length < 3) body = <p className="p-3 text-[13px] text-muted">Not enough priced strikes in this expiry to draw a smile.</p>;
  else {
    const ivs = [...pts.map((p) => p.iv), o.mark_iv].filter((v) => v > 0);
    const lo0 = Math.min(...ivs);
    const hi0 = Math.max(...ivs);
    const pad = Math.max((hi0 - lo0) * 0.1, 0.5);
    const lo = lo0 - pad;
    const hi = hi0 + pad;
    const s0 = pts[0].strike;
    const s1 = pts[pts.length - 1].strike;
    const SW = W - 8; // svg width: the panel body pads 4px each side
    const iw = SW - M.l - M.r;
    const ih = H - M.t - M.b;
    const x = (s: number) => M.l + ((s - s0) / (s1 - s0)) * iw;
    const y = (v: number) => M.t + (1 - (v - lo) / (hi - lo)) * ih;
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.strike).toFixed(1)} ${y(p.iv).toFixed(1)}`).join('');
    const yTicks = niceTicks(lo, hi, 3);
    // round strikes inside the quoted range, so a label never sits on (and past) the edge of the chart
    const xTicks = niceTicks(s0, s1, Math.max(2, Math.min(6, Math.floor(iw / 90))));
    const me = o.mark_iv > 0 && o.strike >= s0 && o.strike <= s1;
    body = (
      <div className="p-1">
        <svg width={SW} height={H} role="img" aria-label={`Mark IV by strike for the ${o.expiration} expiry. This contract is at strike ${int(o.strike)} with ${o.mark_iv.toFixed(1)}% implied volatility.`}>
          {yTicks.map((v) => (
            <g key={v}>
              <line x1={M.l} x2={SW - M.r} y1={y(v)} y2={y(v)} stroke="var(--line)" />
              <text x={M.l - 6} y={y(v) + 4} textAnchor="end" className="num" fontSize="11" fill="var(--muted)">
                {v.toFixed(0)}%
              </text>
            </g>
          ))}
          {xTicks.map((s) => (
            <text key={s} x={x(s)} y={H - 8} textAnchor="middle" className="num" fontSize="11" fill="var(--muted)">
              {int(s)}
            </text>
          ))}
          {forward >= s0 && forward <= s1 && (
            <g>
              <line x1={x(forward)} x2={x(forward)} y1={M.t} y2={H - M.b} stroke="var(--accent)" strokeDasharray="3 3" opacity={0.6} />
              <text x={x(forward) + 4} y={M.t + 9} fontSize="10" fill="var(--accent)">
                Forward
              </text>
            </g>
          )}
          <path d={line} fill="none" stroke="var(--line-strong)" strokeWidth={1.5} />
          {pts.map((p) => (
            <circle key={p.strike} cx={x(p.strike)} cy={y(p.iv)} r={2.5} fill={heat(unitOf(p.iv, lo0, hi0))} />
          ))}
          {me && (
            <g>
              <line x1={x(o.strike)} x2={x(o.strike)} y1={y(o.mark_iv)} y2={H - M.b} stroke="var(--accent)" strokeWidth={1} />
              <circle cx={x(o.strike)} cy={y(o.mark_iv)} r={6} fill="none" stroke="var(--accent)" strokeWidth={2} />
              <text x={x(o.strike)} y={Math.max(M.t + 8, y(o.mark_iv) - 11)} textAnchor="middle" className="num" fontSize="11" fontWeight="600" fill="var(--fg)">
                {o.mark_iv.toFixed(1)}%
              </text>
            </g>
          )}
        </svg>
      </div>
    );
  }
  return (
    <Panel
      title={
        <span className="inline-flex items-center">
          Smile context
          <InfoTip text="Mark IV at each strike of this expiry, using puts below the forward and calls above it. The ringed point is this contract; if it sits off the line it is either in the money or priced away from its neighbours." />
        </span>
      }
      className={cx('min-h-[290px]', className)}
      bodyClassName="flex flex-col"
    >
      {/* The svg is absolutely placed, so the box's height comes from the panel and not from the chart drawn in it. */}
      <div ref={box} className="relative min-h-[238px] w-full flex-1">
        <div className="absolute inset-0">{body}</div>
      </div>
    </Panel>
  );
}
